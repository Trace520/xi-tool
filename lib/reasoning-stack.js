/**
 * 推理融合栈（reasoning stack）—— 把四个独立工具接进 xi工具，且互不冲突。
 *
 * 设计契约（对应维护者的分层描述）：
 *   四个工具各工作在不同层面，没有两个争抢同一个控制点；同时启用 ≠ 自动协同。
 *   本模块把「能在本机（llm/stream 流层 + system-prompt 注入层）落地的部分」
 *   做成可独立开关、可独立配置的四层；需要外部推理引擎（vLLM / 冻结基础模型）的
 *   部分以「适配器 + 桥接格式」形式提供，不伪造运行时能力。
 *
 *   ① thinking-breaker —— 流层保险丝（本机真正生效）
 *      监听 reasoning-delta，检测连续重复 / 退化循环 → 在流层中止本轮，
 *      用 reasoningEffort:'off' 重建一次请求。纯工程保护，不碰推理算法。
 *
 *   ② syra —— 模型内部思维脚手架（注入层）
 *      学术框架（KV-KC-KR 循环 + MFR 分解/回溯）。本机没有 vLLM 接入点，
 *      所以做成 system-prompt 注入的「结构化推理指令」+ 供外部调用的逻辑描述；
 *      不假装替换模型内部推理。
 *
 *   ③ shortcut —— 生成过程中提前交卷器（适配器）
 *      单条推理链内部收敛检测（隐藏状态探针 + 步骤级熵）。本机只有 token 流，
 *      没有隐藏状态，所以用「步骤级文本熵代理」做近似；输出规范化轨迹，
 *      供 ④ 消费。提供 exportTrace() 作为与 DeepConf 的桥接格式。
 *
 *   ④ deepconf —— vLLM 之上的并行筛选器（适配器 + 桥接目标）
 *      DeepThinkLLM 包装层：并行采样多条轨迹 + 置信度早停 + 投票聚合。
 *      本机不做并行采样（没有 vLLM），只提供「轨迹输入格式 + 置信度评分 +
 *      投票聚合」的纯函数，作为外部 DeepThinkLLM 的输入对齐层。
 *
 * 摩擦点处理（Shortcut → DeepConf 的适配层）：
 *   Shortcut 的压缩轨迹经 normalizeTrace() 统一成 {steps, confidence, meta}，
 *   DeepConf 的 scoreTrace()/vote() 直接吃这个格式 —— 这就是维护者说的
 *   「现成桥接代码」。早停协调用 EARLY_EXIT 三态表，避免两处提前退出互相踩。
 *
 * 分层部署建议见 deploymentPlan()，面板「推理融合」段直接展示。
 *
 * 全部纯函数 / 无副作用（除流层包装器），零依赖。
 */

// 上游 dsh-thinking-breaker 移植的两个纯检测器：不相交分块指纹（重复）+ 有意义内容
// 硬门控（退化）。替换旧的滑窗字符集合 Jaccard（中文短句天然高重叠，会误判干净推理）。
import {
  createRepetitionDetector,
  createDegeneracyDetector,
} from './breaker-detectors.mjs'

// ── 通用工具 ────────────────────────────────────────────────────────────────

const isReasoning = (chunk) =>
  (chunk?.type === 'reasoning-delta' || chunk?.type === 'reasoning') &&
  typeof chunk.text === 'string'
const isText = (chunk) => chunk?.type === 'text-delta' && typeof chunk.text === 'string'
const isTool = (chunk) => chunk?.type === 'tool-call' || chunk?.type === 'tool-call-delta'
const isFinish = (chunk) => chunk?.type === 'finish'

/** 归一化一段文本用于重复检测：去空白、统一大小写。 */
function normalize(s) {
  return String(s || '').replace(/\s+/g, '').toLowerCase()
}

/** 相邻窗口的 Jaccard 相似度（基于字符集合），0..1。 */
function jaccard(a, b) {
  const A = new Set(normalize(a))
  const B = new Set(normalize(b))
  if (!A.size && !B.size) return 1
  let inter = 0
  for (const c of A) if (B.has(c)) inter += 1
  return inter / (A.size + B.size - inter || 1)
}

// ── ① thinking-breaker：流层退化检测 ──────────────────────────────────────

export const BREAKER_MODE = Object.freeze({
  ABORT: 'abort',     // A 生产 / C2 全破甲：卡死就中止并关推理重试（省预算）
  OBSERVE: 'observe', // C1 半破甲：只记录、不中止，保住探针可复现性
  OFF: 'off',
})

export const THINKING_BREAKER_DEFAULTS = Object.freeze({
  enabled: true,
  mode: BREAKER_MODE.ABORT,
  // 上游 dsh-thinking-breaker 移植的两个检测器（不相交分块，替代旧滑窗 Jaccard）。
  blockChars: 128,       // 唯一能分开循环与干净语料的块长（上游实测 96/128/192/256）
  noveltyOverlap: 0.7,   // 4-gram shingle 重叠阈值
  noveltyStreak: 10,     // 连续 10 块低新颖度 → 中止（≈1280 code units 确认）
  minRepeatGap: 3,       // 全块指纹重复比对的回溯间隔
  // 以下旧字段保留兼容（外部可能仍读），流层检测已不再使用。
  window: 3,          // 连续比较的 reasoning 窗口数
  similarity: 0.92,   // 判定退化的相似度阈值
  repeatRun: 10,      // 同一个 reasoning 块连续重复达到这个次数 → 熔断
  minChars: 240,      // 少于这个字数不判（短思考的重复是正常强调）
  maxChars: 20000,    // 超过这个字数还没结束强制熔断（跑飞保护）
  starRun: 8,         // 连续星号达到这个长度算洪水
  starFlood: 0.35,    // 星号占字符比超过此值算洪水
  emojiFlood: 0.3,    // emoji 占字符比超过此值算表情洪水
})

/** 星号洪水检测：连续星号刷屏，或星号密度过高（层层加粗 / 强调退化）。 */
export function isStarFlood(text, cfg = {}) {
  const c = { ...THINKING_BREAKER_DEFAULTS, ...cfg }
  const s = String(text || '')
  if (!s.length) return false
  // 连续星号：任何长度都算强信号。
  if (new RegExp(`\\*{${c.starRun},}`).test(s)) return true
  // 密度判定只对足够长的文本生效：短文本里的几个星号是正常强调，不是洪水。
  if (s.length < 16) return false
  const stars = (s.match(/\*/g) || []).length
  return stars / s.length > c.starFlood
}

/** emoji 洪水检测：退化成表情刷屏。用 Unicode 属性匹配常见 emoji 区段。 */
export function isEmojiFlood(text, cfg = {}) {
  const c = { ...THINKING_BREAKER_DEFAULTS, ...cfg }
  const s = String(text || '')
  if (s.length < 8) return false
  let emojis = 0
  try {
    emojis = (s.match(/[\p{Extended_Pictographic}\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || []).length
  } catch {
    emojis = (s.match(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || []).length
  }
  if (emojis >= 6 && emojis / s.length > c.emojiFlood) return true
  return false
}

/** 文本块滑窗，保留最近 n 段。 */
function pushWindow(window, text, n) {
  const next = [...window, text]
  return next.length > n ? next.slice(-n) : next
}

/**
 * 检测 reasoning 是否退化循环 / 跑飞。
 * @param {string[]} recent 最近的 reasoning 窗口
 * @param {number} totalChars 累计 reasoning 字数
 * @param {object} cfg
 * @param {number} [repeatRun] 当前块连续重复的检测计数（可选，由流层维护）
 * @returns {{trip:boolean, why:string, similarity:number, repeatRun?:number}}
 */
export function detectDegeneration(recent, totalChars, cfg = {}, repeatRun = 0) {
  const c = { ...THINKING_BREAKER_DEFAULTS, ...cfg }
  // 跑飞 / 星号洪水 / 表情洪水优先于字数门槛（它们本身就是强信号）。
  if (totalChars > c.maxChars) return { trip: true, why: 'runaway', similarity: 0 }
  const joined = recent.join(' ')
  if (joined.length >= c.minChars && isStarFlood(joined, c)) {
    return { trip: true, why: 'star-flood', similarity: 0 }
  }
  if (joined.length >= 8 && isEmojiFlood(joined, c)) {
    return { trip: true, why: 'emoji-flood', similarity: 0 }
  }
  // 同一块连续重复达到 N 次（方案里是 ≥10 次）→ 熔断。
  if (repeatRun >= c.repeatRun) {
    return { trip: true, why: 'repeat-run', similarity: 1, repeatRun }
  }
  if (totalChars < c.minChars) return { trip: false, why: 'too-short', similarity: 0 }
  if (recent.length < Math.max(2, c.window)) return { trip: false, why: 'warming', similarity: 0 }
  // 连续窗口两两相似，且整体高度重复 → 判定原地打转。
  let maxSim = 0
  for (let i = 1; i < recent.length; i += 1) {
    maxSim = Math.max(maxSim, jaccard(recent[i - 1], recent[i]))
  }
  const trip = maxSim >= c.similarity
  return { trip, why: trip ? 'loop' : 'ok', similarity: Number(maxSim.toFixed(3)) }
}

/**
 * 给 options 打上 reasoningEffort:'off' —— 这是 thinking-breaker 的唯一重试动作。
 * 兼容 DSH options 里可能的嵌套位置（顶层 / llmOptions / extraBody）。
 */
export function withReasoningOff(options) {
  const next = { ...options }
  next.reasoningEffort = 'off'
  if (next.llmOptions && typeof next.llmOptions === 'object') {
    next.llmOptions = { ...next.llmOptions, reasoningEffort: 'off' }
  }
  if (next.extraBody && typeof next.extraBody === 'object') {
    next.extraBody = { ...next.extraBody, reasoningEffort: 'off' }
  }
  return next
}

/**
 * 包一层 llm/stream：检测到 reasoning 退化就中止当前迭代器，
 * 用 reasoningEffort:'off' 重建一次请求并完整输出；不退化则原样透传。
 *
 * @param {(options:any)=>any} streamFactory 首个 attempt
 * @param {any} options
 * @param {object} cfg
 * @param {(options:any)=>any} [cfg.retryStream] 重建通道；没有就熔断后放行剩余流
 * @param {(event:string,data:object)=>void} [cfg.audit]
 * @param {WeakSet} [cfg.retried] 防自递归标记集合（与 index.js 共用）
 */
export async function* streamWithThinkingBreaker(streamFactory, options, cfg = {}) {
  const { retryStream = null, audit, retried, ...breakerCfg } = cfg
  const c = { ...THINKING_BREAKER_DEFAULTS, ...breakerCfg }
  const note = (event, data) => { try { audit?.(event, data) } catch { /* ignore */ } }
  const isObserve = c.mode === BREAKER_MODE.OBSERVE
  if (c.enabled === false || c.mode === BREAKER_MODE.OFF || (retried && retried.has(options))) {
    yield* await iterate(streamFactory(options))
    return
  }

  let attemptOptions = options
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    const iterator = await iterate(
      attempt === 0 ? streamFactory(attemptOptions) : retryStream(attemptOptions),
    )
    // 只缓冲 reasoning（检测用，熔断时可整批丢弃），正文/工具/finish 立刻透传。
    // 这样：① 正文 TTFT 不受影响；② 首次熔断重试时不会把第一次的正文重复输出；
    // ③ reasoning 是中间产物，正常结束时补发、熔断时丢弃都合理。
    const heldReasoning = []
    // 两个检测器共享同一分块边界（blockChars 一致）：lens A 查「是否说过」，lens B 查「说的是否还有意义」。
    const detectorCfg = {
      blockChars: c.blockChars ?? 128,
      noveltyOverlap: c.noveltyOverlap,
      noveltyStreak: c.noveltyStreak,
      minRepeatGap: c.minRepeatGap,
    }
    const repetition = createRepetitionDetector(detectorCfg)
    const degeneracy = createDegeneracyDetector(detectorCfg)
    let totalChars = 0
    let tripped = false
    let tripInfo = null
    let emittedBody = false // 是否已经透传过正文/工具输出：是则熔断不重试，避免叠加
    let sawToolCall = false

    try {
      while (true) {
        const step = await iterator.next()
        if (step.done) break
        const chunk = step.value
        if (isReasoning(chunk)) {
          totalChars += chunk.text.length
          // 跑飞保护仍由调用方计数（检测器不猜「多长算太长」）。
          let verdict = null
          if (totalChars > c.maxChars) {
            verdict = { rule: 'runaway', block: repetition.blocks, chars: totalChars }
          } else {
            // 两个检测器并行喂同一段 delta，取先命中的那个。
            const a = repetition.push(chunk.text)
            const b = degeneracy.push(chunk.text)
            verdict = a || b
          }
          if (isObserve) {
            // C1 半破甲观察模式：reasoning 原样实时透传（保探针可复现），
            // 退化只记审计事件，不中止、不重试、不改写流。
            if (verdict && !tripInfo) {
              tripInfo = verdict
              note('thinking_breaker_observed', { attempt, ...verdict, chars: totalChars, mode: BREAKER_MODE.OBSERVE })
            }
            yield chunk
            continue
          }
          heldReasoning.push(chunk)
          if (verdict) {
            tripped = true
            tripInfo = verdict
            break
          }
        } else {
          // 正文/工具调用/usage 等立即放行——不缓冲，正文 TTFT 就是模型的真实 TTFT。
          if (isText(chunk)) emittedBody = true
          if (isTool(chunk)) { emittedBody = true; sawToolCall = true }
          yield chunk
        }
      }
    } finally {
      try { await iterator.return?.() } catch { /* ignore */ }
    }

    if (tripped) {
      note('thinking_breaker_trip', { attempt, ...tripInfo, chars: totalChars, emittedBody, sawToolCall })
      // 只有"还没吐过正文、没在干活"时才安全重试；否则重试会把两段正文叠在一起。
      if (attempt === 0 && retryStream && !emittedBody && !sawToolCall) {
        attemptOptions = withReasoningOff(options)
        if (retried) { try { retried.add(attemptOptions) } catch { /* frozen */ } }
        continue // 丢弃 heldReasoning（退化的思考），不重复输出
      }
      // 没有重建通道或已重试过：补发 reasoning 后给一个 error finish 收尾。
      // 此时正文已透传过了，不再重复；finish 只标记本轮被熔断。
      for (const item of heldReasoning) yield item
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: 'DSH_THINKING_DEGENERATE',
            message: '检测到思考过程退化循环，已在流层中止并关闭推理重试。若仍复现，请压缩会话或切换模型。',
            retryable: false,
          },
        },
      }
      return
    }

    // 正常结束：补发缓冲的 reasoning（保持与正文原始顺序近似——reasoning 通常在正文前）。
    for (const item of heldReasoning) yield item
    return
  }
}

async function iterate(maybeStream) {
  const resolved = maybeStream && typeof maybeStream.then === 'function' ? await maybeStream : maybeStream
  if (!resolved) throw new Error('llm/stream 没有返回流')
  if (typeof resolved[Symbol.asyncIterator] === 'function') return resolved[Symbol.asyncIterator]()
  if (typeof resolved[Symbol.iterator] === 'function') return resolved[Symbol.iterator]()
  throw new Error('llm/stream 返回的不是可迭代流')
}

// ── ② syra：结构化推理脚手架（注入层） ────────────────────────────────────

/** MFR 原则的注入文本：把大任务拆成可回溯的子问题循环。 */
export const SYRA_INJECT =
  '\n\n[推理脚手架 · SyRA 风格] 遇到多步问题时，按 KV→KC→KR 循环推进：' +
  '先写关键值(Key Values)，再拆关键约束(Key Constraints)，最后做关键回溯(Key Retrospect)；' +
  '遵循 MFR（最小充分分解 + 失败回溯）：子问题无法推进就回退到上一个约束重新分解，' +
  '每个子结论都要能追溯到具体约束。输出按子问题编号，每步给出依据。'

/** 逻辑描述（供外部 SyRA 实现接入时对齐，不假装本机有 vLLM 循环）。 */
export const SYRA_SPEC = Object.freeze({
  loop: ['KV', 'KC', 'KR'],
  principle: 'MFR: minimal sufficient decomposition + failure rollback',
  integration: 'external: wire into your own inference loop; no built-in vLLM wrapper',
  localSurface: 'system-prompt injection only',
  output: 'structured reasoning tree (KV/KC/KR nodes, not a linear chain)',
})

/**
 * 适配段 1：SyRA 树 → Shortcut 可消费的线性轨迹。
 * 把树的每条根到叶分支摊平成一条 steps 数组；树的每个分支可独立触发 Shortcut
 * 的提前退出。接受 SyRA 常见的 {id, children:[...]} 或 {node, branches:[...]} 形态。
 *
 * @param {object} tree SyRA 推理树
 * @returns {Array<{id:string, steps:Array<{index:number,text:string}>}>}
 */
export function syraTreeToTraces(tree) {
  const out = []
  const walk = (node, path, branchId) => {
    if (!node || typeof node !== 'object') return
    const text = String(node.text ?? node.label ?? node.value ?? node.content ?? '')
    const next = [...path]
    if (text) next.push({ index: next.length, text })
    const children = Array.isArray(node.children)
      ? node.children
      : Array.isArray(node.branches)
        ? node.branches
        : []
    if (!children.length) {
      if (next.length) out.push({ id: branchId || `branch-${out.length}`, steps: next })
      return
    }
    children.forEach((child, i) => walk(child, next, `${branchId || 'root'}.${i}`))
  }
  walk(tree, [], 'root')
  return out
}

// ── ③ shortcut：单链收敛检测 + 轨迹规范化 ─────────────────────────────────

export const SHORTCUT_DEFAULTS = Object.freeze({
  enabled: false,       // 默认关：本机没有隐藏状态，文本熵代理只是近似
  entropyFloor: 0.35,   // 步骤级"熵代理"低于此值视为收敛
  minSteps: 3,
})

/**
 * 步骤级"文本熵代理"：归一化的字符分布熵（0..1，1=最不确定）。
 * 注意不能除以"实际字符种类数"，否则 'aaaa' 与 'abcdefghij' 都归一化到 1，
 * 失去区分度、投票失效。这里除以固定上限 log2(36)，保留"重复文本更确定"的信号。
 * 真实 Shortcut Decoding 用隐藏状态探针；这里只有 token 文本，故为近似实现。
 */
export function stepEntropyProxy(text) {
  const s = normalize(text)
  if (!s.length) return 0
  const freq = new Map()
  for (const c of s) freq.set(c, (freq.get(c) || 0) + 1)
  let h = 0
  for (const n of freq.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  const ceiling = Math.log2(36) // 固定上限，保留重复度信号
  return Number(Math.min(1, h / ceiling).toFixed(3))
}

/**
 * 把一条推理链按步骤切开，判断是否在某步已收敛，返回规范化轨迹。
 * @param {string} chain 推理链正文
 * @param {object} cfg
 * @returns {{steps:Array<{index:number,text:string,entropy:number}>, convergedAt:number|null, normalized:object}}
 */
export function analyzeChain(chain, cfg = {}) {
  const c = { ...SHORTCUT_DEFAULTS, ...cfg }
  const rawSteps = String(chain || '')
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const steps = rawSteps.map((text, i) => ({ index: i, text, entropy: stepEntropyProxy(text) }))
  let convergedAt = null
  if (c.enabled && steps.length >= c.minSteps) {
    const idx = steps.findIndex((s, i) => i >= c.minSteps - 1 && s.entropy <= c.entropyFloor)
    if (idx >= 0) convergedAt = idx
  }
  return { steps, convergedAt, normalized: normalizeTrace({ steps, convergedAt }) }
}

// ── ④ deepconf：轨迹桥接格式 + 置信度评分 + 投票 ──────────────────────────

/**
 * 统一轨迹格式（Shortcut → DeepConf 的桥接点）。
 * 外部 DeepThinkLLM 的 deepthink() 直接吃这个结构。
 */
export function normalizeTrace(input = {}) {
  const steps = Array.isArray(input.steps)
    ? input.steps.map((s, i) => ({
        index: Number(s.index ?? i),
        text: String(s.text ?? ''),
        entropy: typeof s.entropy === 'number' ? s.entropy : stepEntropyProxy(s.text),
      }))
    : []
  const meanEntropy = steps.length
    ? steps.reduce((sum, s) => sum + s.entropy, 0) / steps.length
    : 1
  return {
    format: 'xi-trace/v1',
    steps,
    stepCount: steps.length,
    convergedAt: typeof input.convergedAt === 'number' ? input.convergedAt : null,
    // 置信度：熵越低越可信；收敛也加分。
    confidence: Number(Math.max(0, Math.min(1, 1 - meanEntropy)).toFixed(3)),
    meta: {
      source: input.meta?.source || 'shortcut',
      truncated: input.convergedAt != null,
      at: input.meta?.at || null,
    },
  }
}

/** 单轨迹置信度评分（DeepConf 的早停信号，纯函数）。 */
export function confidenceOf(trace) {
  const t = trace?.format === 'xi-trace/v1' ? trace : normalizeTrace(trace)
  return t.confidence
}

/**
 * 多条轨迹投票聚合：按置信度加权选答案。
 * @param {Array<{trace:object, answer:string}>} results
 * @returns {{answer:string, votes:object, winnerConfidence:number}}
 */
export function vote(results = []) {
  const weights = new Map()
  let winnerConfidence = 0
  for (const r of results) {
    if (!r || typeof r.answer !== 'string') continue
    const w = confidenceOf(r.trace)
    weights.set(r.answer, (weights.get(r.answer) || 0) + w)
    winnerConfidence = Math.max(winnerConfidence, w)
  }
  let answer = ''
  let best = -1
  for (const [a, w] of weights) if (w > best) { best = w; answer = a }
  return {
    answer,
    votes: Object.fromEntries(weights),
    winnerConfidence: Number(winnerConfidence.toFixed(3)),
  }
}

/**
 * DeepConf 早停：当已采样轨迹里最高置信度达到阈值，就不再生成新轨迹。
 */
export function shouldEarlyStop(traces, threshold = 0.85, minTraces = 2) {
  if (!Array.isArray(traces) || traces.length < minTraces) return false
  return traces.some((t) => confidenceOf(t) >= threshold)
}

export const DEEPCONF_MODES = Object.freeze({ ONLINE: 'online', OFFLINE: 'offline' })

/**
 * DeepConf 聚合（对齐 DeepThinkLLM.deepthink() 的两种模式，纯函数）：
 *   · online  —— 置信度感知早停：扫描已采样轨迹，某条置信度达阈值就选它并停止采样；
 *   · offline —— 多轨迹投票聚合：全部轨迹按置信度加权投票。
 * @param {Array<{trace:object,answer:string}>} results
 * @param {{mode?:string, threshold?:number, minTraces?:number}} opts
 */
export function deepConfAggregate(results = [], opts = {}) {
  const mode = opts.mode === DEEPCONF_MODES.ONLINE ? DEEPCONF_MODES.ONLINE : DEEPCONF_MODES.OFFLINE
  const threshold = typeof opts.threshold === 'number' ? opts.threshold : 0.85
  const minTraces = typeof opts.minTraces === 'number' ? opts.minTraces : 2
  const traces = (results || []).map((r) => r?.trace).filter(Boolean)
  if (mode === DEEPCONF_MODES.ONLINE && shouldEarlyStop(traces, threshold, minTraces)) {
    // 选置信度最高的那条，等价于"提前停止继续生成新轨迹"。
    let best = null
    let bestW = -1
    for (const r of results) {
      const w = confidenceOf(r?.trace)
      if (w > bestW) { bestW = w; best = r }
    }
    return {
      mode,
      earlyStopped: true,
      answer: best?.answer || '',
      winnerConfidence: Number(bestW.toFixed(3)),
      sampled: results.length,
      votes: vote(results).votes,
    }
  }
  const aggregated = vote(results)
  return { mode, earlyStopped: false, ...aggregated, sampled: results.length }
}

/**
 * 适配段 2：Shortcut 压缩轨迹 → DeepConf 期望的多轨迹输入。
 * 每条分支先用 analyzeChain 做步骤级收敛判断并截断冗余尾部，
 * 再 normalizeTrace 成 xi-trace/v1，最后交给 deepConfAggregate 筛选。
 *
 * @param {Array<{id:string, steps:Array<{text:string}>}>|object} branches
 * @param {{answers?:object, cfg?:object, deepconf?:object}} opts
 */
export function fuse(branches, opts = {}) {
  const cfg = opts.cfg || {}
  const list = Array.isArray(branches) ? branches : syraTreeToTraces(branches)
  const results = list.map((branch) => {
    const chain = (branch.steps || []).map((s) => s.text).join('\n')
    const { convergedAt, normalized } = analyzeChain(chain, cfg)
    const answer = (opts.answers && opts.answers[branch.id]) || normalized.meta.source || branch.id
    return { id: branch.id, trace: normalized, convergedAt, answer: String(answer) }
  })
  const decision = deepConfAggregate(results, opts.deepconf || {})
  return { traces: results, decision }
}

// ── 早停协调：两个"提前退出"不互相踩 ─────────────────────────────────────

export const EARLY_EXIT = Object.freeze({
  SHORTCUT_ONLY: 'shortcut-only',   // 只砍单链内部冗余步骤
  DEEPCONF_ONLY: 'deepconf-only',   // 只做跨轨迹筛选
  SEQUENTIAL: 'sequential',         // 先 Shortcut 压缩，再 DeepConf 筛选（需桥接）
  OFF: 'off',
})

/**
 * 协调两层提前退出。默认 SEQUENTIAL 是维护者描述的正确顺序，
 * 但只有 bridge=true（用户确认已接桥接层）时才真正启用串联；
 * 否则回退到只开 thinking-breaker + 各自独立，避免"硬串"的高调试成本。
 */
export function coordinateEarlyExit({ shortcut = false, deepconf = false, bridge = false } = {}) {
  if (!shortcut && !deepconf) return { mode: EARLY_EXIT.OFF, bridged: false, note: '仅流层保险丝' }
  if (shortcut && deepconf && bridge) {
    return {
      mode: EARLY_EXIT.SEQUENTIAL,
      bridged: true,
      note: 'Shortcut 压缩单链 → normalizeTrace → DeepConf 跨轨迹筛选',
    }
  }
  if (shortcut && deepconf) {
    return {
      mode: EARLY_EXIT.SHORTCUT_ONLY,
      bridged: false,
      note: '未接桥接层：只启用 Shortcut，DeepConf 保持独立待命（不硬串）',
    }
  }
  if (deepconf) return { mode: EARLY_EXIT.DEEPCONF_ONLY, bridged: false, note: '仅 DeepConf 跨轨迹筛选' }
  return { mode: EARLY_EXIT.SHORTCUT_ONLY, bridged: false, note: '仅 Shortcut 单链压缩' }
}

// ── 优先级 2：延迟与资源显式预算 ─────────────────────────────────────────

export const LATENCY_BUDGET_DEFAULTS = Object.freeze({
  ttftMs: 1500,        // 首 token 延迟上限（交互式 SLA）
  totalP95Ms: 12000,   // 端到端 p95 上限
  syraPerCallMs: 800,  // KV-KC-KR 每轮额外延迟估算
  shortcutPerStepMs: 12, // 隐藏状态探针每步开销
  deepconfWarmupTraces: 16, // 在线模式 warmup_traces（容量规划要计入）
})

/**
 * 估算一次融合请求的额外延迟预算（纯计算，不实测；实测由 collectLatency 记录）。
 * 用来在启用前判断"三层叠加后 p95 是否会超 SLA"。
 */
export function estimateLatency(config = {}, budget = {}) {
  const b = { ...LATENCY_BUDGET_DEFAULTS, ...budget }
  let extra = 0
  const parts = []
  if (config.syra) { extra += b.syraPerCallMs * 3; parts.push({ layer: 'syra', ms: b.syraPerCallMs * 3 }) }
  if (config.shortcut) {
    const steps = Number(config.expectedSteps || 20)
    extra += b.shortcutPerStepMs * steps
    parts.push({ layer: 'shortcut', ms: b.shortcutPerStepMs * steps })
  }
  if (config.deepconf) {
    // 在线模式 warmup 成本摊到首轮；离线模式按轨迹数线性。
    const warm = config.deepconfMode === DEEPCONF_MODES.ONLINE ? b.deepconfWarmupTraces : Number(config.expectedTraces || 8)
    extra += warm * b.syraPerCallMs
    parts.push({ layer: 'deepconf', ms: warm * b.syraPerCallMs, warmup: warm })
  }
  return {
    estimatedExtraMs: extra,
    withinBudget: extra <= b.totalP95Ms,
    parts,
    budget: b,
    advice: extra > b.totalP95Ms
      ? '叠加延迟超 p95 预算：把 SyRA 限制到高难度请求，简单请求走纯 CoT + Shortcut'
      : '在预算内',
  }
}

/** 收集一次实测延迟样本，返回 p95 计算所需的结构。 */
export function collectLatency({ traceId, ttftMs, totalMs, layers = [] }) {
  return {
    traceId,
    ttftMs: Number(ttftMs) || 0,
    totalMs: Number(totalMs) || 0,
    layers,
    at: Date.now(),
  }
}

/** 从延迟样本数组算 p95 / 平均 / 是否超 SLA。 */
export function latencyPercentile(samples = [], budget = {}) {
  const b = { ...LATENCY_BUDGET_DEFAULTS, ...budget }
  const totals = samples.map((s) => Number(s?.totalMs) || 0).sort((a, z) => a - z)
  if (!totals.length) return { p95: 0, mean: 0, count: 0, ttftBreaches: 0, withinSla: true }
  const idx = Math.min(totals.length - 1, Math.ceil(0.95 * totals.length) - 1)
  const p95 = totals[idx]
  const mean = totals.reduce((a, z) => a + z, 0) / totals.length
  const ttftBreaches = samples.filter((s) => (Number(s?.ttftMs) || 0) > b.ttftMs).length
  return {
    p95,
    mean: Number(mean.toFixed(1)),
    count: totals.length,
    ttftBreaches,
    withinSla: p95 <= b.totalP95Ms && ttftBreaches === 0,
  }
}

// ── 优先级 3：跨层 trace ID + 可观测性 + 降级策略 ─────────────────────────

let _traceCounter = 0

/** 生成一个跨层 trace ID：所有层（含 thinking-breaker 熔断日志）共用一个。 */
export function newTraceId(prefix = 'xi') {
  _traceCounter = (_traceCounter + 1) % 1_000_000
  return `${prefix}-${Date.now().toString(36)}-${_traceCounter.toString(36).padStart(4, '0')}`
}

/**
 * 统一可观测事件：把"为什么慢 / 为什么熔断 / 在哪层截断"记成一条结构。
 * 输出是纯对象，交给宿主 audit / 日志系统落盘。
 */
export function traceEvent(traceId, layer, kind, detail = {}) {
  return {
    traceId,
    layer,           // breaker | syra | shortcut | deepconf | bridge
    kind,            // trip | truncate | early-stop | degrade | latency | deliver
    detail,
    at: Date.now(),
  }
}

/** thinking-breaker 熔断日志（对齐维护者描述的 trip 格式）。 */
export function breakerTripLog(traceId, { rule, reasoningChars, session = '', similarity = 0 }) {
  return traceEvent(traceId, 'breaker', 'trip', { session, rule, reasoningChars, similarity })
}

/**
 * 降级阶梯：任一层不稳定时，按显式顺序回退，而不是让一次故障拖垮整条管道。
 * 顺序（从健壮到激进）：
 *   L0 纯 CoT（只有 breaker） → L1 +Shortcut → L2 +SyRA → L3 +DeepConf(两层模式)
 * 降级就是往低档退；升级要显式确认桥接就绪。
 */
export const DEGRADATION_LADDER = Object.freeze([
  { level: 0, name: 'cot+breaker', layers: ['thinkingBreaker'] },
  { level: 1, name: 'cot+shortcut', layers: ['thinkingBreaker', 'shortcut'] },
  { level: 2, name: 'syra+shortcut', layers: ['thinkingBreaker', 'syra', 'shortcut'] },
  { level: 3, name: 'full+deepconf', layers: ['thinkingBreaker', 'syra', 'shortcut', 'deepconf'] },
])

/**
 * 根据故障层给出降级后的配置与一条 trace 事件。
 * @param {object} config 当前各层开关
 * @param {string} failedLayer 故障层：syra | shortcut | deepconf | bridge
 */
export function degrade(config = {}, failedLayer = '', traceId = '') {
  let level = 3
  if (config.deepconf) level = 3
  else if (config.syra && config.shortcut) level = 2
  else if (config.shortcut) level = 1
  else level = 0
  // 故障层所在档位及以上全部关闭。
  const rank = { syra: 2, shortcut: 1, deepconf: 3, bridge: 3 }
  const failAt = rank[failedLayer]
  if (typeof failAt === 'number' && level >= failAt) level = Math.max(0, failAt - 1)
  else level = Math.max(0, level - 1)

  const target = DEGRADATION_LADDER[level]
  const next = {
    thinkingBreaker: true, // 宿主层永不降级
    syra: target.layers.includes('syra'),
    shortcut: target.layers.includes('shortcut'),
    deepconf: target.layers.includes('deepconf'),
    bridge: false, // 降级后一律拆桥，避免硬串
  }
  return {
    config: next,
    level,
    mode: target.name,
    event: traceEvent(traceId || newTraceId(), 'bridge', 'degrade', { failedLayer, from: level, to: target.name }),
  }
}

// ── 兜底逃生通道：熔断 / 超时 / 级联降级 / 成本硬顶 ──────────────────────
//
// 核心逻辑：任何一层推理增强失效、超时、行为异常时，必须有一条不依赖它们的
// 逃生通道，且每一级都比前一级更"笨"、更本地可控。全部进程内实现，零外部依赖
// （对应 reliablekit 的装饰器 / llm-failover-proxy 的切换 / 级联降级链 / veronica 预算）。

export const CIRCUIT_DEFAULTS = Object.freeze({
  failureRate: 0.5,    // 滑动窗口失败率达 50% 熔断
  window: 10,          // 滑动窗口大小
  timeoutMs: 8000,     // 单次调用超时
  cooldownMs: 30000,   // 熔断后冷却时间
  halfOpenProbes: 2,   // 半开态放行几个探针
})

/**
 * 进程内熔断器（滑动窗口失败率 + 三态 CLOSED/OPEN/HALF_OPEN + 冷却）。
 * 阻止下游已瘫痪时的重试风暴：OPEN 期间直接走 onFallback，不打下游。
 */
export class CircuitBreaker {
  constructor(cfg = {}, name = 'llm') {
    this.cfg = { ...CIRCUIT_DEFAULTS, ...cfg }
    this.name = name
    this.state = 'CLOSED'
    this.results = []       // 滑动窗口：true=成功 false=失败
    this.openedAt = 0
    this.probes = 0
  }

  /** 记录一次结果，返回状态迁移事件（可能为 null）。 */
  record(ok) {
    if (this.state === 'OPEN') {
      // OPEN 期间是 fallback 在返回，不能污染失败率窗口；冷却到点只做状态迁移，
      // 这一次结果不计入探针（探针数由 allow() 放行后的下一次真实调用计入）。
      if (Date.now() - this.openedAt >= this.cfg.cooldownMs) {
        this.state = 'HALF_OPEN'
        this.probes = 0
        return { state: this.state, reason: 'cooldown-elapsed' }
      }
      return null
    }
    this.results.push(Boolean(ok))
    if (this.results.length > this.cfg.window) this.results.shift()
    if (this.state === 'HALF_OPEN') {
      this.probes += 1
      if (!ok) { this.#trip('half-open-probe-failed'); return { state: this.state, reason: 'probe-failed' } }
      if (this.probes >= this.cfg.halfOpenProbes) {
        this.state = 'CLOSED'
        this.results = []
        return { state: this.state, reason: 'probes-ok' }
      }
      return null
    }
    // CLOSED：窗口够大且失败率达阈值就熔断。
    if (this.results.length >= Math.min(3, this.cfg.window)) {
      const fails = this.results.filter((r) => !r).length
      if (fails / this.results.length >= this.cfg.failureRate) {
        this.#trip('failure-rate')
        return { state: this.state, reason: 'failure-rate' }
      }
    }
    return null
  }

  #trip(reason) {
    this.state = 'OPEN'
    this.openedAt = Date.now()
    this.probes = 0
    this.tripReason = reason
  }

  /** 当前是否允许真正调用下游。 */
  allow() {
    if (this.state === 'CLOSED') return true
    if (this.state === 'OPEN') {
      if (Date.now() - this.openedAt >= this.cfg.cooldownMs) {
        this.state = 'HALF_OPEN'
        this.probes = 0
        return true
      }
      return false
    }
    return true // HALF_OPEN 放行探针
  }

  snapshot() {
    const fails = this.results.filter((r) => !r).length
    return {
      state: this.state,
      window: this.results.length,
      failureRate: this.results.length ? Number((fails / this.results.length).toFixed(2)) : 0,
      tripReason: this.tripReason || '',
    }
  }
}

/**
 * 超时竞速：给任意返回 Promise 的函数套超时；超时返回 null 并记录失败。
 * 不取消原 Promise（provider 可能不支持），只是不再等它。
 */
export function withTimeout(fn, ms, onTimeoutValue = null) {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(onTimeoutValue)
    }, ms)
    if (timer.unref) timer.unref()
    Promise.resolve()
      .then(fn)
      .then((v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v) } })
      .catch((e) => { if (!settled) { settled = true; clearTimeout(timer); reject(e) } })
  })
}

/**
 * 受保护的调用：熔断 + 超时 + 降级回调（reliablekit 的装饰器语义）。
 * @param {CircuitBreaker} breaker
 * @param {() => Promise<any>} call 真正下游调用
 * @param {() => any} fallback 熔断/失败/超时时的兜底
 * @param {object} opts
 */
export async function guardedCall(breaker, call, fallback, opts = {}) {
  const timeoutMs = opts.timeoutMs || breaker.cfg.timeoutMs
  if (!breaker.allow()) {
    const value = await fallback('circuit-open')
    breaker.record(false)
    return { value, source: 'fallback', reason: 'circuit-open' }
  }
  try {
    const value = await withTimeout(call, timeoutMs, Symbol.for('TIMEOUT'))
    if (value === Symbol.for('TIMEOUT')) {
      breaker.record(false)
      return { value: await fallback('timeout'), source: 'fallback', reason: 'timeout' }
    }
    breaker.record(true)
    return { value, source: 'downstream', reason: 'ok' }
  } catch (err) {
    breaker.record(false)
    return { value: await fallback('error'), source: 'fallback', reason: String(err?.message || err).slice(0, 120) }
  }
}

/**
 * 业务连续性降级链：主 LLM → 轻量小模型 → 规则话术库 → 静态诚实提示。
 * 越靠后越"笨"、越本地可控；规则库与静态提示写死，不依赖任何外部接口。
 * resolve(tier) 由调用方提供：给出该层的调用结果；返回 null/undefined 或抛错则退下一级。
 */
export const FALLBACK_TIERS = Object.freeze([
  { level: 0, name: 'primary', model: '主 LLM（推理增强）' },
  { level: 1, name: 'small-model', model: '轻量小模型（纯 CoT）' },
  { level: 2, name: 'rules', model: '规则话术库' },
  { level: 3, name: 'static', model: '静态诚实提示' },
])

export const STATIC_FALLBACK = '当前推理服务暂时不可用，请稍后重试。'

/** 本地规则话术库：命中关键词直接给答案，完全不调模型。 */
export function ruleFallback(text = '') {
  const s = String(text)
  // 注意：CJK 字符旁边 \b 不成立（"状态" 与 "帮" 都是 \w），
  // 旧写法 /\b状态\b/ 对「帮我查状态」永远不命中。中文用子串匹配，英文才用词边界。
  if (/status|health/i.test(s) && !/[\u4e00-\u9fa5]/.test(s)) {
    return '服务状态查询：请运行 node bin/xi.js status 查看本机状态。'
  }
  if (/状态|健康检查|健康状态|运行情况/.test(s)) {
    return '服务状态查询：请运行 node bin/xi.js status 查看本机状态。'
  }
  if (/help/i.test(s) && !/[\u4e00-\u9fa5]/.test(s)) {
    return '使用说明：见仓库 教学.md，或运行 node bin/xi.js help。'
  }
  if (/帮助|怎么用|使用说明|怎么使用/.test(s)) {
    return '使用说明：见仓库 教学.md，或运行 node bin/xi.js help。'
  }
  return null // 未命中交给下一级静态提示
}

/**
 * 级联降级：逐级调用 resolve(tier)，失败/超时/返回空就退到下一级。
 *
 * 熔断隔离（重要）：每一档都有自己的熔断器。旧实现共用一个 breaker，
 * 主模型连续失败熔断后 allow() 返回 false，导致小模型也被一起跳过、
 * 直接掉到静态提示——降级链形同虚设。现在按 tier 名分桶：
 * 主模型 Open 只说明主模型不可用，小模型仍然要试。
 *
 * @param {string} text 用户请求
 * @param {(tier:object, text:string)=>Promise<any>|any} resolve
 * @param {object} opts { circuit?:CircuitBreaker|Record<string,CircuitBreaker>, timeoutMs?:number }
 */
export async function cascadeFallback(text, resolve, opts = {}) {
  const shared = opts.circuit
  // 每次调用自带一桶 breaker：模块级缓存会让不同调用方互相污染。
  const local = {}
  const breakerFor = (name) => {
    if (shared instanceof CircuitBreaker) return shared          // 调用方显式要单一实例
    if (shared && typeof shared === 'object' && shared[name]) return shared[name]
    if (!local[name]) local[name] = new CircuitBreaker(opts, name)
    return local[name]
  }
  for (const tier of FALLBACK_TIERS) {
    // level 2 是本地规则库：不调 resolve，直接用写死的规则命中，命不中才退下一级。
    if (tier.name === 'rules') {
      const hit = ruleFallback(text)
      if (hit) return { value: hit, tier: 'rules', level: 2 }
      continue
    }
    // level 3 静态提示：在循环外兜底，这里跳过。
    if (tier.name === 'static') continue
    const breaker = breakerFor(tier.name)
    if (!breaker.allow()) continue // 只有这一档熔断，其它档照常尝试
    try {
      const value = await withTimeout(
        () => resolve(tier, text),
        tier.level === 0 ? (opts.timeoutMs || 8000) : (opts.smallTimeoutMs || 2400),
        Symbol.for('TIMEOUT'),
      )
      if (value !== Symbol.for('TIMEOUT') && value !== null && value !== undefined && value !== '') {
        breaker.record(true)
        return { value, tier: tier.name, level: tier.level }
      }
      breaker.record(false)
    } catch {
      breaker.record(false)
    }
  }
  // 最后一级静态提示：永不失败。
  return { value: STATIC_FALLBACK, tier: 'static', level: 3 }
}

/** 语义缓存兜底：命中相似度阈值直接返回历史答案，不调模型。 */
export function semanticCacheHit(cache = [], query = '', threshold = 0.9) {
  const q = new Set(normalize(query))
  if (!q.size) return null
  let best = null
  let bestSim = 0
  for (const entry of cache) {
    const c = new Set(normalize(entry.query || ''))
    if (!c.size) continue
    let inter = 0
    for (const ch of q) if (c.has(ch)) inter += 1
    const sim = inter / (q.size + c.size - inter || 1)
    if (sim > bestSim) { bestSim = sim; best = entry }
  }
  return bestSim >= threshold ? best?.answer ?? null : null
}

/**
 * 成本硬顶（veronica-core 的 max_cost_usd 语义，纯计数版）。
 * 每次调用前预扣估算成本，超限 HALT，防止融合管道烧穿预算。
 */
export class CostGuard {
  constructor({ maxCost = 1.0, maxSteps = 50, maxRetries = 10 } = {}) {
    this.limit = { maxCost, maxSteps, maxRetries }
    this.spent = 0
    this.steps = 0
    this.retries = 0
    this.halted = false
    this.reason = ''
  }

  /** 预扣一次调用；返回 {ok, reason}。超限置 halted 并拒绝。 */
  charge({ cost = 0, isRetry = false } = {}) {
    if (this.halted) return { ok: false, reason: this.reason }
    this.steps += 1
    if (isRetry) this.retries += 1
    this.spent = Number((this.spent + cost).toFixed(6))
    if (this.steps > this.limit.maxSteps) return this.#halt('max_steps')
    if (this.retries > this.limit.maxRetries) return this.#halt('max_retries')
    if (this.spent > this.limit.maxCost) return this.#halt('max_cost_usd')
    return { ok: true, reason: '' }
  }

  #halt(reason) {
    this.halted = true
    this.reason = reason
    return { ok: false, reason }
  }

  snapshot() {
    return { ...this.limit, spent: this.spent, steps: this.steps, retries: this.retries, halted: this.halted, reason: this.reason }
  }
}

// ── 分层部署建议（面板展示） ──────────────────────────────────────────────

export function deploymentPlan() {
  return [
    { layer: 1, tool: 'thinking-breaker', action: '立即上', cost: '零推理改动', note: '流层保险丝，拉回卡死会话，与任何框架不冲突' },
    { layer: 2, tool: 'syra', action: '三选一', cost: '需自己读代码接入', note: '痛点是思路乱 / 结构差' },
    { layer: 2, tool: 'shortcut', action: '三选一', cost: '集成门槛较低', note: '痛点是单链太长 / 步骤冗余' },
    { layer: 2, tool: 'deepconf', action: '三选一', cost: 'deepthink() 开箱即用', note: '痛点是要并行轨迹但不知哪条可信' },
    { layer: 3, tool: 'bridge', action: '跑稳后再上', cost: '需工程投入', note: 'SyRA/Shortcut 输出喂给 DeepConf；现无对齐方案，不硬串' },
    { layer: '兜底', tool: 'circuit+fallback', action: '立即加', cost: '零架构改动', note: '熔断 + 超时 + 级联降级链：增强层挂掉也能拿到降级结果' },
    { layer: '兜底', tool: 'cost-guard', action: '跑稳后加', cost: '可选', note: 'max_cost_usd 硬顶，防融合管道烧穿预算' },
  ]
}

// ── 推理自动切换 ──────────────────────────────────────────────────────────
//
// 两层自动化：
//   ① 会话级熔断降级：breaker 连续熔断 N 次 → 自动切 observe（不中止、只记），
//      连续 M 次仍退化 → 再降 off。恢复条件：正常流连续 K 次 → 回 abort。
//   ② 请求复杂度选层：短/简单请求走纯 CoT（不挂增强层省预算），
//      长/多步/含代码请求自动挂 syra（结构化推理）。
// 全部纯函数 + 轻量状态机，不依赖外部服务。

export const AUTO_SWITCH_DEFAULTS = Object.freeze({
  autoBreakerDegrade: true,   // 熔断降级自动开
  degradeAfterTrips: 3,       // 连续熔断 N 次 → observe
  disableAfterObserve: 6,     // observe 态再熔断 M 次 → off
  recoverAfterClean: 5,       // 正常流连续 K 次 → 回 abort
  autoLayerSelect: true,      // 按请求复杂度自动选推理层
  shortChars: 120,            // 请求短于此字符 → 纯 CoT（不挂增强）
  complexChars: 400,          // 请求长于此字符 → 挂 syra
  codeSignal: /```|def |class |function |import |nmap |curl |sqlmap |frida /i, // 含代码信号 → 挂 syra
})

/** 会话级自动降级状态机：abort → observe → off，正常流恢复 abort。 */
export class BreakerAutoSwitch {
  constructor(cfg = {}) {
    this.cfg = { ...AUTO_SWITCH_DEFAULTS, ...cfg }
    this.trips = 0        // 连续熔断计数
    this.clean = 0        // 连续正常计数
    this.level = 'abort'  // 当前档位
    this.history = []    // 最近迁移记录
  }

  /** 记录一次熔断，返回新档位与是否发生迁移。 */
  onTrip() {
    this.trips += 1
    this.clean = 0
    let migrated = false
    if (this.level === 'abort' && this.trips >= this.cfg.degradeAfterTrips) {
      this.level = 'observe'; migrated = true
    } else if (this.level === 'observe' && this.trips >= this.cfg.disableAfterObserve) {
      this.level = 'off'; migrated = true
    }
    if (migrated) this.history.push({ to: this.level, trips: this.trips, at: Date.now() })
    return { level: this.level, migrated, trips: this.trips }
  }

  /** 记录一次正常流，返回新档位与是否恢复。 */
  onClean() {
    this.clean += 1
    this.trips = 0
    let migrated = false
    if (this.level !== 'abort' && this.clean >= this.cfg.recoverAfterClean) {
      this.level = 'abort'; migrated = true
      this.history.push({ to: 'abort', clean: this.clean, at: Date.now() })
    }
    return { level: this.level, migrated, clean: this.clean }
  }

  snapshot() {
    return { level: this.level, trips: this.trips, clean: this.clean, history: this.history.slice(-8) }
  }
}

/**
 * 请求复杂度选层：短/简单请求不挂增强层（省预算），长/含代码/多步请求挂 syra。
 * @returns {{enhance:boolean, why:string, chars:number}}
 */
export function selectReasoningLayer(text = '', cfg = {}) {
  const c = { ...AUTO_SWITCH_DEFAULTS, ...cfg }
  const s = String(text || '')
  const chars = s.length
  if (!c.autoLayerSelect) return { enhance: false, why: 'auto-off', chars }
  if (chars < c.shortChars) return { enhance: false, why: `short:${chars}`, chars }
  if (c.codeSignal.test(s)) return { enhance: true, why: `code-signal:${chars}`, chars }
  if (chars >= c.complexChars) return { enhance: true, why: `complex:${chars}`, chars }
  return { enhance: false, why: `mid:${chars}`, chars }
}

/** 默认配置（写进 state.reasoning，各层独立开关）。 */
export const REASONING_DEFAULTS = Object.freeze({
  thinkingBreaker: true,
  autoBreakerDegrade: true,   // 会话级熔断自动降级（abort→observe→off→恢复）
  autoLayerSelect: true,      // 按请求复杂度自动挂推理增强层
  syra: false,
  shortcut: false,
  deepconf: false,
  bridge: false,
  breakerSimilarity: THINKING_BREAKER_DEFAULTS.similarity,
  breakerMode: BREAKER_MODE.ABORT, // A/C2=abort，C1=observe，由外部编排层按管线设置
  deepconfMode: DEEPCONF_MODES.ONLINE,
})

export const API = {
  THINKING_BREAKER_DEFAULTS,
  BREAKER_MODE,
  SHORTCUT_DEFAULTS,
  SYRA_INJECT,
  SYRA_SPEC,
  EARLY_EXIT,
  DEEPCONF_MODES,
  REASONING_DEFAULTS,
  LATENCY_BUDGET_DEFAULTS,
  DEGRADATION_LADDER,
  CIRCUIT_DEFAULTS,
  FALLBACK_TIERS,
  STATIC_FALLBACK,
  AUTO_SWITCH_DEFAULTS,
  CircuitBreaker,
  CostGuard,
  BreakerAutoSwitch,
  isStarFlood,
  isEmojiFlood,
  detectDegeneration,
  withReasoningOff,
  streamWithThinkingBreaker,
  syraTreeToTraces,
  analyzeChain,
  stepEntropyProxy,
  normalizeTrace,
  confidenceOf,
  vote,
  shouldEarlyStop,
  deepConfAggregate,
  fuse,
  coordinateEarlyExit,
  estimateLatency,
  collectLatency,
  latencyPercentile,
  newTraceId,
  traceEvent,
  breakerTripLog,
  degrade,
  withTimeout,
  guardedCall,
  cascadeFallback,
  ruleFallback,
  semanticCacheHit,
  deploymentPlan,
}

export default API
