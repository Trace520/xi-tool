// 推理融合栈：四层各自独立 + 两段桥接 + 早停协调 + thinking-breaker 流层熔断。
// 跑法：node --test test/reasoning-stack.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  REASONING_DEFAULTS,
  EARLY_EXIT,
  DEEPCONF_MODES,
  isStarFlood,
  isEmojiFlood,
  detectDegeneration,
  withReasoningOff,
  streamWithThinkingBreaker,
  syraTreeToTraces,
  analyzeChain,
  normalizeTrace,
  confidenceOf,
  vote,
  shouldEarlyStop,
  deepConfAggregate,
  fuse,
  coordinateEarlyExit,
  deploymentPlan,
  estimateLatency,
  collectLatency,
  latencyPercentile,
  newTraceId,
  traceEvent,
  breakerTripLog,
  degrade,
  CircuitBreaker,
  CostGuard,
  withTimeout,
  guardedCall,
  cascadeFallback,
  ruleFallback,
  semanticCacheHit,
} from '../lib/reasoning-stack.js'

const delta = (text) => ({ type: 'text-delta', text })
const reason = (text) => ({ type: 'reasoning-delta', text })
const finish = () => ({ type: 'finish', reason: { kind: 'stop' } })
async function* fromChunks(chunks) { for (const c of chunks) yield c }
const collect = async (it) => { const o = []; for await (const c of it) o.push(c); return o }
const textOf = (cs) => cs.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')

// ── thinking-breaker ──────────────────────────────────────────────────────
test('1) 星号洪水检测：连续星号 + 高密度', () => {
  assert.equal(isStarFlood('**********'), true)
  assert.equal(isStarFlood('重********要'), true)
  assert.equal(isStarFlood('这是一段正常的技术说明文字'), false)
  assert.equal(isStarFlood('a*b*c'), false)
})

test('1b) emoji 洪水检测：表情刷屏触发，正常 emoji 不误判', () => {
  assert.equal(isEmojiFlood('😀😀😀😀😀😀😀😀'), true)
  assert.equal(isEmojiFlood('这个方案不错 👍'), false)
})

test('2) 退化检测：重复循环 / 跑飞 / 星号洪水都触发，正常不触发', () => {
  const cfg = { minChars: 10 }
  // window=2 需要至少两段（recent.length>=2）才比较
  const loop = detectDegeneration(['分析问题然后解决它', '分析问题然后解决它'], 300, { ...cfg, window: 2, similarity: 0.5 })
  assert.equal(loop.why, 'loop')
  assert.equal(detectDegeneration([], 30000, cfg).why, 'runaway')
  assert.equal(detectDegeneration(['**********'], 100, cfg).why, 'star-flood')
  assert.equal(detectDegeneration(['😀😀😀😀😀😀😀😀'], 100, cfg).why, 'emoji-flood')
  // 同一块连续重复 ≥repeatRun(默认10) 次触发
  assert.equal(detectDegeneration(['同样的话'], 500, { repeatRun: 10 }, 10).why, 'repeat-run')
  assert.equal(detectDegeneration(['同样的话'], 500, { repeatRun: 10 }, 9).trip, false)
  assert.equal(detectDegeneration(['正常的推理'], 50, cfg).trip, false)
})

test('3) withReasoningOff 打标记：传给 provider 的各层字段', () => {
  const o = withReasoningOff({ model: 'x', llmOptions: { temperature: 0 }, extraBody: { top_p: 1 } })
  assert.equal(o.reasoningEffort, 'off')
  assert.equal(o.llmOptions.reasoningEffort, 'off')
  assert.equal(o.extraBody.reasoningEffort, 'off')
  assert.equal(o.llmOptions.temperature, 0)
})

test('4) 流层熔断：退化 reasoning → 中止并用 reasoningEffort=off 重试一次', async () => {
  // 新检测器按 128 code units 分块、noveltyStreak=10，循环要足够长才 trip。
  // 一次给整段长文本（等价于一个超长 reasoning-delta），检测器内部自行切块。
  const unit = '这个问题需要仔细分析第一步拆解约束条件然后逐步求解得到答案。'
  const loopText = unit.repeat(40) // ≈ 1200 code units → ≥10 块，触发 low-novelty
  const first = [reason(loopText), delta('不该看到'), finish()]
  const second = [delta('这是关闭推理后的正常交付内容。'), finish()]
  const seen = []
  const out = await collect(
    streamWithThinkingBreaker(
      () => fromChunks(first),
      { model: 'x', messages: [] },
      {
        blockChars: 128, noveltyStreak: 6, noveltyOverlap: 0.7,
        retryStream: (opts) => { seen.push(opts); return fromChunks(second) },
      },
    ),
  )
  assert.equal(seen.length, 1, '应重试一次')
  assert.equal(seen[0].reasoningEffort, 'off')
  assert.equal(textOf(out), '这是关闭推理后的正常交付内容。')
})

test('5) 流层正常推理：原样透传，不触发熔断', async () => {
  const chunks = [reason('第一步做侦察'), reason('第二步列端口'), delta('扫描结果如下'), finish()]
  let retried = 0
  const out = await collect(
    streamWithThinkingBreaker(() => fromChunks(chunks), {}, {
      minChars: 20, retryStream: () => { retried += 1; return fromChunks([]) },
    }),
  )
  assert.equal(retried, 0)
  assert.equal(textOf(out), '扫描结果如下')
})

test('5b) 正文实时透传：不等流结束就 yield，TTFT 不被缓冲到末尾', async () => {
  // 用一个永不自主结束、靠外部信号才 finish 的流，验证正文 chunk 在内层 next() 后立即可读。
  const gate = { open: false }
  async function* slowStream() {
    yield reason('思考中')
    yield delta('正文第一段')
    // 等门打开才继续（模拟慢速生成的后续 chunk）
    while (!gate.open) await new Promise((r) => setTimeout(r, 5))
    yield delta('正文第二段')
    yield finish()
  }
  const it = streamWithThinkingBreaker(() => slowStream(), {}, { minChars: 99999 })
  // reasoning 被缓冲不 yield；第一个 yield 出来的就是正文第一段，且在 gate 打开前就到达。
  const first = await it.next()
  assert.equal(first.done, false)
  assert.equal(textOf([first.value]), '正文第一段')
  gate.open = true
  for await (const _ of it) { /* drain */ }
})

test('5c) 正文已透传后才熔断：不重试，避免叠加两段正文', async () => {
  const unit = '这个问题需要仔细分析第一步拆解约束条件然后逐步求解得到答案。'
  const loopText = unit.repeat(40)
  // 先吐正文，再吐退化 reasoning 触发熔断
  const chunks = [delta('先给出的正文'), reason(loopText), delta('不该被重试覆盖')]
  let retried = 0
  const out = []
  for await (const c of streamWithThinkingBreaker(
    () => fromChunks(chunks),
    {},
    { blockChars: 128, noveltyStreak: 6, noveltyOverlap: 0.7, retryStream: () => { retried += 1; return fromChunks([delta('重试正文')]) } },
  )) out.push(c)
  assert.equal(retried, 0, '正文已透传后不能重试')
  assert.ok(textOf(out).includes('先给出的正文'))
  assert.ok(out.some((c) => c.type === 'finish' && c.reason?.failure?.code === 'DSH_THINKING_DEGENERATE'))
})

test('6) 已标记的请求不再包装（防自递归）', async () => {
  const marked = { model: 'x' }
  const retried = new WeakSet([marked])
  let called = 0
  await collect(streamWithThinkingBreaker(() => { called += 1; return fromChunks([delta('ok')]) }, marked, { retried }))
  assert.equal(called, 1)
})

// ── syra tree → shortcut ───────────────────────────────────────────────────
test('7) syraTreeToTraces：树摊平成根到叶的多条线性轨迹', () => {
  const tree = {
    text: '根节点', children: [
      { text: '分支A-1', children: [{ text: '分支A-2', children: [] }] },
      { text: '分支B-1', children: [] },
    ],
  }
  const traces = syraTreeToTraces(tree)
  assert.equal(traces.length, 2)
  assert.deepEqual(traces[0].steps.map((s) => s.text), ['根节点', '分支A-1', '分支A-2'])
  assert.deepEqual(traces[1].steps.map((s) => s.text), ['根节点', '分支B-1'])
})

// ── shortcut / trace 格式 ──────────────────────────────────────────────────
test('8) analyzeChain：启用时在收敛步骤截断，输出 xi-trace/v1', () => {
  const chain = ['均匀分布abcdefghij', 'xyzzyx 密码重复', 'aaa aaa aaa', 'xxxxxxxxxxxx'].join('\n')
  const enabled = analyzeChain(chain, { enabled: true, entropyFloor: 0.9, minSteps: 3 })
  assert.equal(enabled.normalized.format, 'xi-trace/v1')
  assert.ok(enabled.normalized.stepCount >= 3)
  const disabled = analyzeChain(chain, { enabled: false })
  assert.equal(disabled.convergedAt, null)
})

test('9) normalizeTrace 置信度：低熵轨迹更可信', () => {
  const lowEntropy = normalizeTrace({ steps: [{ text: 'aaaaaa' }, { text: 'aaaaaa' }] })
  const highEntropy = normalizeTrace({ steps: [{ text: 'abcdefghijklmnop' }, { text: 'qwertyuiopasdfgh' }] })
  assert.ok(lowEntropy.confidence > highEntropy.confidence)
  assert.equal(confidenceOf(lowEntropy), lowEntropy.confidence)
})

// ── deepconf ───────────────────────────────────────────────────────────────
test('10) vote 按置信度加权：一条高置信胜过两条低置信，但输给三条', () => {
  const t1 = normalizeTrace({ steps: [{ text: 'aaaa' }] })      // 高置信 ≈1.0
  const t2 = normalizeTrace({ steps: [{ text: 'abcdefghij' }] }) // 低置信 ≈0.36
  const oneVsTwo = vote([
    { trace: t1, answer: 'A' },
    { trace: t2, answer: 'B' },
    { trace: t2, answer: 'B' },
  ])
  assert.equal(oneVsTwo.answer, 'A') // 1.0 > 0.36*2=0.72
  const oneVsThree = vote([
    { trace: t1, answer: 'A' },
    { trace: t2, answer: 'B' },
    { trace: t2, answer: 'B' },
    { trace: t2, answer: 'B' },
  ])
  assert.equal(oneVsThree.answer, 'B') // 0.36*3=1.08 > 1.0
  assert.ok(oneVsThree.winnerConfidence > 0)
})

test('11) deepConfAggregate 在线早停 vs 离线投票', () => {
  const strong = normalizeTrace({ steps: [{ text: 'aaaaaa' }] }) // conf≈1
  const results = [
    { trace: strong, answer: 'X' },
    { trace: normalizeTrace({ steps: [{ text: 'abcdef' }] }), answer: 'Y' },
  ]
  const online = deepConfAggregate(results, { mode: DEEPCONF_MODES.ONLINE, threshold: 0.8, minTraces: 2 })
  assert.equal(online.mode, 'online')
  assert.equal(online.earlyStopped, true)
  assert.equal(online.answer, 'X')
  const offline = deepConfAggregate(results, { mode: DEEPCONF_MODES.OFFLINE })
  assert.equal(offline.earlyStopped, false)
  assert.ok(offline.votes)
})

test('12) shouldEarlyStop：轨迹不足或置信度不够都不停', () => {
  const strong = normalizeTrace({ steps: [{ text: 'aaaaaa' }] })
  assert.equal(shouldEarlyStop([strong], 0.8, 2), false)
  assert.equal(shouldEarlyStop([strong, strong], 0.8, 2), true)
  const weak = normalizeTrace({ steps: [{ text: 'abcdefghijklmno' }] })
  assert.equal(shouldEarlyStop([weak, weak], 0.99, 2), false)
})

// ── fuse：两段适配串起来 ──────────────────────────────────────────────────
test('13) fuse：SyRA 树 → Shortcut 压缩 → DeepConf 聚合全链', () => {
  const tree = {
    text: '问题', children: [
      { text: '分支甲', children: [{ text: '结论甲' }] },
      { text: '分支乙', children: [{ text: '结论乙' }] },
    ],
  }
  const out = fuse(tree, {
    cfg: { enabled: true, entropyFloor: 0.95, minSteps: 3 },
    answers: { 'root.0': '答案A', 'root.1': '答案B' },
    deepconf: { mode: DEEPCONF_MODES.OFFLINE },
  })
  assert.equal(out.traces.length, 2)
  assert.equal(out.traces[0].trace.format, 'xi-trace/v1')
  assert.equal(out.decision.mode, 'offline')
  assert.ok(out.decision.answer)
})

// ── 早停协调 & 部署建议 ───────────────────────────────────────────────────
test('14) coordinateEarlyExit：只有 bridge=true 才真正串联', () => {
  assert.equal(coordinateEarlyExit({}).mode, EARLY_EXIT.OFF)
  assert.equal(coordinateEarlyExit({ shortcut: true, deepconf: true }).mode, EARLY_EXIT.SHORTCUT_ONLY)
  const bridged = coordinateEarlyExit({ shortcut: true, deepconf: true, bridge: true })
  assert.equal(bridged.mode, EARLY_EXIT.SEQUENTIAL)
  assert.equal(bridged.bridged, true)
  assert.equal(coordinateEarlyExit({ deepconf: true }).mode, EARLY_EXIT.DEEPCONF_ONLY)
})

test('15) deploymentPlan：三层分阶段建议齐全', () => {
  const plan = deploymentPlan()
  assert.ok(plan.some((p) => p.tool === 'thinking-breaker' && p.layer === 1))
  assert.ok(plan.filter((p) => p.layer === 2).length === 3)
  assert.ok(plan.some((p) => p.tool === 'bridge' && p.layer === 3))
  assert.equal(REASONING_DEFAULTS.thinkingBreaker, true)
  assert.equal(REASONING_DEFAULTS.syra, false)
})

// ── 优先级 2：延迟预算 ───────────────────────────────────────────────────
test('16) estimateLatency：三层叠加超预算时给出拆分建议', () => {
  const light = estimateLatency({ syra: false, shortcut: true, deepconf: false })
  assert.equal(light.withinBudget, true)
  const heavy = estimateLatency({ syra: true, shortcut: true, deepconf: true, expectedSteps: 40, expectedTraces: 16 })
  assert.equal(heavy.parts.length, 3)
  assert.ok(heavy.estimatedExtraMs > 0)
  if (!heavy.withinBudget) assert.ok(heavy.advice.includes('SyRA'))
})

test('17) latencyPercentile：p95 与 TTFT 越界统计', () => {
  const samples = [
    collectLatency({ traceId: 'a', ttftMs: 800, totalMs: 5000 }),
    collectLatency({ traceId: 'b', ttftMs: 2000, totalMs: 15000 }),
    collectLatency({ traceId: 'c', ttftMs: 900, totalMs: 6000 }),
  ]
  const s = latencyPercentile(samples)
  assert.equal(s.count, 3)
  assert.equal(s.ttftBreaches, 1) // 2000 > 1500
  assert.ok(s.p95 > 0)
  assert.equal(s.withinSla, false)
})

// ── 优先级 3：trace / 降级 ────────────────────────────────────────────────
test('18) trace ID 与可观测事件：跨层共用同一 ID', () => {
  const id = newTraceId()
  assert.ok(id.startsWith('xi-'))
  const ev = breakerTripLog(id, { rule: 'loop', reasoningChars: 3200, session: 's1' })
  assert.equal(ev.traceId, id)
  assert.equal(ev.layer, 'breaker')
  assert.equal(ev.kind, 'trip')
  assert.equal(ev.detail.rule, 'loop')
  assert.equal(traceEvent(id, 'shortcut', 'truncate', { step: 5 }).layer, 'shortcut')
})

test('19) degrade：DeepConf 故障回退到 syra+shortcut，breaker 永不关', () => {
  const full = { thinkingBreaker: true, syra: true, shortcut: true, deepconf: true, bridge: true }
  const d = degrade(full, 'deepconf', 'xi-test')
  assert.equal(d.config.deepconf, false)
  assert.equal(d.config.syra, true)
  assert.equal(d.config.shortcut, true)
  assert.equal(d.config.thinkingBreaker, true)
  assert.equal(d.config.bridge, false) // 降级必拆桥
  assert.equal(d.event.kind, 'degrade')
})

test('20) degrade：SyRA 延迟过高 → 回退到纯 CoT+Shortcut', () => {
  const d = degrade({ thinkingBreaker: true, syra: true, shortcut: true, deepconf: false }, 'syra')
  assert.equal(d.config.syra, false)
  assert.equal(d.config.shortcut, true)
  assert.equal(d.config.thinkingBreaker, true)
})

// ── 兜底逃生通道 ─────────────────────────────────────────────────────────
test('21) CircuitBreaker：失败率达阈值熔断，冷却后半开恢复', async () => {
  const cb = new CircuitBreaker({ failureRate: 0.5, window: 4, cooldownMs: 50, halfOpenProbes: 1 })
  cb.record(false); cb.record(true); const trip = cb.record(false)
  assert.equal(trip.state, 'OPEN')
  assert.equal(cb.allow(), false)
  assert.equal(cb.snapshot().state, 'OPEN')
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(cb.allow(), true)       // 冷却后放行
  assert.equal(cb.state, 'HALF_OPEN')
  cb.record(true)                       // 探针成功
  assert.equal(cb.state, 'CLOSED')
})

test('22) withTimeout：慢调用超时返回兜底值，快调用正常返回', async () => {
  const slow = await withTimeout(() => new Promise((r) => setTimeout(() => r('late'), 200)), 20, 'TIMEOUT')
  assert.equal(slow, 'TIMEOUT')
  const fast = await withTimeout(() => Promise.resolve('ok'), 100, 'TIMEOUT')
  assert.equal(fast, 'ok')
})

test('23) guardedCall：熔断期间直接走 fallback，不打下游', async () => {
  const cb = new CircuitBreaker({ failureRate: 0.5, window: 2 })
  cb.record(false); cb.record(false)
  assert.equal(cb.allow(), false)
  let called = 0
  const r = await guardedCall(cb, () => { called += 1; return Promise.resolve('down') }, () => 'fallback')
  assert.equal(called, 0)
  assert.equal(r.value, 'fallback')
  assert.equal(r.reason, 'circuit-open')
})

test('24) cascadeFallback：主模型抛错→小模型→规则库逐级降级', async () => {
  const out = await cascadeFallback('帮我查 status', async (tier) => {
    if (tier.level === 0) throw new Error('primary down')
    if (tier.level === 1) return '小模型答案'
    return '不该到这'
  })
  assert.equal(out.value, '小模型答案')
  assert.equal(out.tier, 'small-model')
})

test('25) cascadeFallback：全部模型挂掉 → 规则库命中 → 静态提示兜底', async () => {
  const byRules = await cascadeFallback('status 状态 health', async () => { throw new Error('down') })
  assert.ok(byRules.value.includes('status'))
  assert.equal(byRules.level, 2)
  const byStatic = await cascadeFallback('随便什么请求', async () => { throw new Error('down') })
  assert.ok(byStatic.value.length > 0)
  assert.equal(byStatic.level, 3)
})

test('26) ruleFallback / semanticCacheHit：本地规则与语义缓存不调模型', () => {
  assert.ok(ruleFallback('help 帮助'))
  assert.equal(ruleFallback('无关请求 xyz'), null)
  const cache = [{ query: '怎么扫描端口', answer: '用 nmap -sT' }]
  assert.equal(semanticCacheHit(cache, '怎么扫描端口'), '用 nmap -sT')
  assert.equal(semanticCacheHit(cache, '完全不相干的问法'), null)
})

test('26b) ruleFallback 中文必须命中（\\b 在 CJK 旁不成立，旧实现全失效）', () => {
  // 回归：旧写法 /\b(status|状态|health)\b/ 对「帮我查状态」返回 null，L2 规则库等于没有。
  assert.ok(ruleFallback('帮我查状态'), '「帮我查状态」应命中')
  assert.ok(ruleFallback('查看健康检查'), '「查看健康检查」应命中')
  assert.ok(ruleFallback('请帮助我'), '「请帮助我」应命中')
  assert.ok(ruleFallback('status'), '纯英文 status 应命中')
  assert.equal(ruleFallback('今天天气怎么样'), null, '无关请求不该命中')
})

test('26c) 熔断隔离：主模型熔断不能连带跳过小模型', async () => {
  // 回归：旧实现共用一个 breaker，主模型 Open 后整条降级链被跳过直达静态提示。
  const primary = new CircuitBreaker({ failureRate: 0.5, window: 2 }, 'primary')
  primary.record(false); primary.record(false)
  assert.equal(primary.allow(), false, '主模型应已熔断')
  const tried = []
  const out = await cascadeFallback('普通请求', async (tier) => {
    tried.push(tier.name)
    return tier.name === 'small-model' ? '小模型答' : null
  }, { circuit: { primary } })
  assert.equal(out.tier, 'small-model', '主模型熔断后应降级到小模型，而不是直达静态提示')
  assert.equal(out.value, '小模型答')
  assert.ok(!tried.includes('primary'), '已熔断的主模型不应再被调用')
  assert.ok(tried.includes('small-model'), '小模型必须被尝试')
})

test('27) CostGuard：成本/steps/retries 超限 HALT', () => {
  const g = new CostGuard({ maxCost: 0.5, maxSteps: 3, maxRetries: 1 })
  assert.equal(g.charge({ cost: 0.2 }).ok, true)
  assert.equal(g.charge({ cost: 0.2 }).ok, true)
  const over = g.charge({ cost: 0.2 })  // 累计 0.6 > 0.5
  assert.equal(over.ok, false)
  assert.equal(over.reason, 'max_cost_usd')
  assert.equal(g.halted, true)
  assert.equal(g.charge({ cost: 0.01 }).ok, false) //  halt 后一律拒绝
})

// ── 面板 action 契约 ─────────────────────────────────────────────────────
test('28) 面板 action 归一化：thinking-breaker / SyRA 等 display 名都能映射到开关', async () => {
  const { ACTION_IDS } = await import('../lib/panel/actions.mjs')
  const keyMap = { thinkingbreaker: 'thinkingBreaker', syra: 'syra', shortcut: 'shortcut', deepconf: 'deepconf', bridge: 'bridge' }
  function split(raw) {
    if (ACTION_IDS.includes(raw)) return { base: raw, suffix: '' }
    for (const b of ACTION_IDS) if (raw.startsWith(`${b}.`)) return { base: b, suffix: raw.slice(b.length + 1) }
    return { base: raw, suffix: '' }
  }
  // 面板发出的正是这些显示名（build.mjs reasoningSection 的 key）
  for (const display of ['thinking-breaker', 'SyRA', 'Shortcut', 'DeepConf', 'bridge']) {
    const { base, suffix } = split(`reasoning.on.${display}`)
    assert.equal(base, 'reasoning.on', `${display} 应解析到 reasoning.on`)
    const norm = String(suffix).toLowerCase().replace(/[-_\s]/g, '')
    assert.ok(keyMap[norm], `${display} → 归一化 ${norm} 必须命中 keyMap`)
  }
})

test('29) 面板开关写盘回归：开一个层不能被默认值覆盖、不能抹掉其它层', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'xi-sw-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { readRuntimeSync } = await import('../lib/panel/state.mjs')
    const { dispatch } = await import('../lib/panel/actions.mjs')
    // 回归：旧实现 spreading 默认值在后，导致「开成功」但盘上是 false
    await dispatch('reasoning.on.shortcut', {}, {})
    assert.equal(readRuntimeSync().reasoning.shortcut, true, 'shortcut 必须真的写成 true')
    await dispatch('reasoning.on.deepconf', {}, {})
    assert.equal(readRuntimeSync().reasoning.shortcut, true, '开 deepconf 不能抹掉 shortcut')
    await dispatch('reasoning.off.shortcut', {}, {})
    assert.equal(readRuntimeSync().reasoning.deepconf, true, '关 shortcut 不能抹掉 deepconf')
    // display 名（thinking-breaker）必须能用
    const r = await dispatch('reasoning.on.thinking-breaker', {}, {})
    assert.equal(r.ok, true, 'thinking-breaker 应能识别')
    assert.equal(readRuntimeSync().reasoning.thinkingBreaker, true)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    fs.rmSync(home, { recursive: true, force: true })
  }
})
