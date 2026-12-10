/**
 * thinking-breaker 的两个纯检测器（从 dsh-thinking-breaker 上游移植）。
 *
 * 为什么移植：本机原来的 detectDegeneration 用「字符集合 Jaccard + 滑窗」，
 * 正是上游 detector.js 明确标注 measurably broken 的思路变体——中文短句的
 * 字符集合重叠天然就高，干净推理会被误判成循环。上游改用「不相交分块 +
 * 128-bit 全块指纹 + 4-gram shingle 重叠」，每块按位置不共享任何字符，
 * 重叠即真实重复，信号干净。第二个检测器（退化）用「有意义内容硬门控」，
 * 保证含文字的块永不被判退化，markdown / 代码 / base64 天然免疫。
 *
 * 两个检测器同 contract：push(delta) 命中返回 trip 描述符，否则 null。
 * maxReasoningChars 由调用方自己数——检测器不猜「多长算太长」。
 * 纯函数、无 DSH 依赖、无 I/O，可单独测试。
 */

// ── lens A：重复检测（detector.js） ────────────────────────────────────────

const FNV_OFFSET = 0x811c9dc5
const SHINGLE = 4
const SHINGLE_STEP = 2
const FP_WORDS = 4
const FP_SEEDS = [0x9e3779b1, 0x85ebca77, 0xc2b2ae3d, 0x27d4eb2f]

function nextCp(str, i) {
  const cp = str.codePointAt(i)
  if (cp === undefined) return i + 1
  return i + (cp > 0xffff ? 2 : 1)
}

/** 128-bit 全块指纹 = 4 个独立 FNV-1a pass，避免长公共前缀碰撞。 */
export function fingerprint(str, base, blockChars) {
  const words = new Array(FP_WORDS).fill(0)
  const limit = Math.min(base + blockChars, str.length)
  for (let s = 0; s < FP_WORDS; s++) {
    let h = (FNV_OFFSET ^ FP_SEEDS[s]) >>> 0
    for (let i = base; i < limit; ) {
      h ^= str.codePointAt(i) ?? 0
      h = Math.imul(h, 0x01000193) >>> 0
      i = nextCp(str, i)
    }
    words[s] = h >>> 0
  }
  return words
}

/** 块内 distinct 4-code-point shingle 哈希集（按 code point 边界切）。 */
export function shingleSet(str, base, blockChars) {
  const set = new Set()
  const limit = Math.min(base + blockChars, str.length)
  const offsets = []
  for (let i = base; i < limit; ) {
    offsets.push(i)
    i = nextCp(str, i)
  }
  for (let k = 0; k + SHINGLE <= offsets.length; k += SHINGLE_STEP) {
    let h = FNV_OFFSET
    for (let j = k; j < k + SHINGLE; j++) {
      h ^= str.codePointAt(offsets[j]) ?? 0
      h = Math.imul(h, 0x01000193) >>> 0
    }
    set.add(h)
  }
  return set
}

/** Jaccard 重叠 |A∩B| / |A∪B|。 */
export function setOverlap(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  const [small, big] = a.size <= b.size ? [a, b] : [b, a]
  for (const v of small) if (big.has(v)) inter++
  return inter / (a.size + b.size - inter)
}

export const REPETITION_DEFAULTS = Object.freeze({
  blockChars: 128,   // 上游实测 96/128/192/256 里唯一能分开循环与干净语料的块长
  historyBlocks: 32,
  minRepeatGap: 3,
  noveltyOverlap: 0.7,
  noveltyStreak: 10, // 10 块 = 1280 code units 确认重复才中止
})

function num(v, fb) {
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fb
}
function ratio(v, fb) {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fb
}

/** 重复流检测器：exact-repeat（零误判）+ low-novelty（近似逐字循环）。 */
export function createRepetitionDetector(overrides = {}) {
  const blockChars = num(overrides.blockChars, REPETITION_DEFAULTS.blockChars)
  const historyBlocks = num(overrides.historyBlocks, REPETITION_DEFAULTS.historyBlocks)
  const minRepeatGap = num(overrides.minRepeatGap, REPETITION_DEFAULTS.minRepeatGap)
  const noveltyOverlap = ratio(overrides.noveltyOverlap, REPETITION_DEFAULTS.noveltyOverlap)
  const noveltyStreak = num(overrides.noveltyStreak, REPETITION_DEFAULTS.noveltyStreak)

  let text = ''
  let nextBase = 0
  let idx = 0
  const blocks = [] // ring buffer，oldest → newest
  let lowNovelty = 0
  let repeatCooldownUntil = 0

  function push(delta) {
    if (typeof delta !== 'string' || delta.length === 0) return null
    text += delta

    while (text.length - nextBase >= blockChars) {
      const here = idx++
      const words = fingerprint(text, nextBase, blockChars)
      const shingles = shingleSet(text, nextBase, blockChars)

      let exact = false
      let bestOverlap = 0
      for (let j = blocks.length - 1; j >= 0; j--) {
        const b = blocks[j]
        const gap = here - b.index
        if (gap < minRepeatGap) continue
        if (gap > historyBlocks) break
        if (b.words[0] === words[0] && b.words[1] === words[1] &&
            b.words[2] === words[2] && b.words[3] === words[3]) {
          exact = true
          break
        }
        const ov = setOverlap(shingles, b.shingles)
        if (ov > bestOverlap) bestOverlap = ov
      }

      blocks.push({ words, shingles, index: here })
      if (blocks.length > historyBlocks) blocks.shift()
      lowNovelty = bestOverlap >= noveltyOverlap ? lowNovelty + 1 : 0

      let trip = null
      if (exact && here >= repeatCooldownUntil) {
        repeatCooldownUntil = here + minRepeatGap
        trip = { rule: 'exact-repeat', blockChars, block: here, offset: nextBase + 1 }
      } else if (lowNovelty >= noveltyStreak) {
        lowNovelty = 0
        trip = {
          rule: 'low-novelty', blockChars, block: here,
          streak: noveltyStreak, overlap: Math.round(bestOverlap * 1000) / 1000,
          offset: nextBase + 1,
        }
      }

      nextBase += blockChars
      if (trip) return trip
    }
    if (nextBase >= blockChars) { text = text.slice(nextBase); nextBase = 0 }
    return null
  }

  return {
    push,
    get consumed() { return nextBase },
    get blocks() { return idx },
  }
}

// ── lens B：退化检测（degeneracy.js） ──────────────────────────────────────

const VARIETY_WINDOW = 48
const RUN_MIN = 3
const KIND_SPACE = 0
const KIND_MEANING = 1
const KIND_EMOJI = 2
const KIND_SYMBOL = 3

const EMOJI_RE = (() => {
  try { return /\p{Extended_Pictographic}/u } catch { return null }
})()
const LETTER_OR_NUMBER_RE = /[\p{L}\p{N}]/u
const SPACE_RE = /\s/u

// 技术正文当文字用的图形字符（箭头 / © / ® / ™），不当 emoji 计。
const TEXT_PICTOGRAPH_RANGES = [
  [0x2190, 0x21ff], // arrows
  [0x00a9, 0x00ae], // © ®
  [0x2122, 0x2122], // ™
]
function isTechPictograph(cp) {
  return TEXT_PICTOGRAPH_RANGES.some(([a, b]) => cp >= a && cp <= b)
}

/** 对齐上游 classifyCodePoint：space → emoji → meaning → space → symbol。 */
export function kindOf(cp) {
  const ch = String.fromCodePoint(cp)
  if (cp === 0x20 || (cp >= 0x09 && cp <= 0x0d)) return KIND_SPACE
  if (EMOJI_RE && EMOJI_RE.test(ch) && !isTechPictograph(cp)) return KIND_EMOJI
  if (LETTER_OR_NUMBER_RE.test(ch)) return KIND_MEANING
  if (SPACE_RE.test(ch)) return KIND_SPACE
  return KIND_SYMBOL
}

/** 测一个块的组成特征（与重复检测器用同一分块边界）。 */
export function blockFeatures(str, base, blockChars) {
  const limit = Math.min(base + blockChars, str.length)
  let n = 0, spaces = 0, meaning = 0, emoji = 0, symbol = 0
  let maxRun = 0, runCount = 0, runCp = -1, runLen = 0
  const distinct = new Set()
  let i = base
  while (i < limit) {
    const cp = str.codePointAt(i)
    if (cp === undefined) break
    i += cp > 0xffff ? 2 : 1
    n += 1
    distinct.add(cp)
    const kind = kindOf(cp)
    if (kind === KIND_SPACE) {
      if (runLen >= RUN_MIN) runCount += 1
      runCp = -1; runLen = 0; spaces += 1
      continue
    }
    if (kind === KIND_MEANING) {
      if (runLen >= RUN_MIN) runCount += 1
      runCp = -1; runLen = 0; meaning += 1
      continue
    }
    if (kind === KIND_EMOJI) emoji += 1
    else symbol += 1
    if (cp === runCp) runLen += 1
    else {
      if (runLen >= RUN_MIN) runCount += 1
      runCp = cp; runLen = 1
    }
    if (runLen > maxRun) maxRun = runLen
  }
  if (runLen >= RUN_MIN) runCount += 1
  const nonSpace = n - spaces
  const denom = Math.max(1, nonSpace)
  return {
    n, nonSpace, meaning, emoji, symbol, maxRun, runCount, distinct: distinct.size,
    meaningRatio: meaning / denom,
    noiseRatio: (symbol + emoji) / denom,
    variety: distinct.size / Math.max(1, Math.min(nonSpace, VARIETY_WINDOW)),
    emojiRatio: emoji / denom,
  }
}

export const DEGENERACY_DEFAULTS = Object.freeze({
  blockChars: 128,
  evidenceMin: 2,       // meaningless 硬门控之外还要 ≥2 个次要信号
  streak: 2,            // 连续 2 块才中止 = 256 code units
  meaningRatioMax: 0.08,
  noiseRatioMin: 0.65,
  varietyRatioMax: 0.3,
  runLenMin: 24,
  runCountMin: 3,
  emojiMin: 8,
  emojiRatioMin: 0.4,
})

export function resolveDegeneracyThresholds(overrides = {}) {
  const o = overrides ?? {}
  const d = DEGENERACY_DEFAULTS
  return {
    evidenceMin: num(o.evidenceMin, d.evidenceMin),
    streak: num(o.streak, d.streak),
    meaningRatioMax: ratio(o.meaningRatioMax, d.meaningRatioMax),
    noiseRatioMin: ratio(o.noiseRatioMin, d.noiseRatioMin),
    varietyRatioMax: ratio(o.varietyRatioMax, d.varietyRatioMax),
    runLenMin: num(o.runLenMin, d.runLenMin),
    runCountMin: num(o.runCountMin, d.runCountMin),
    emojiMin: num(o.emojiMin, d.emojiMin),
    emojiRatioMin: ratio(o.emojiRatioMin, d.emojiRatioMin),
  }
}

export function degeneracyEvidence(f, t) {
  const out = []
  if (f.meaningRatio <= t.meaningRatioMax) out.push('meaningless')
  if (f.noiseRatio >= t.noiseRatioMin) out.push('noisy')
  if (f.variety <= t.varietyRatioMax) out.push('low-variety')
  if (f.maxRun >= t.runLenMin || f.runCount >= t.runCountMin) out.push('run-heavy')
  if (f.emoji >= t.emojiMin && f.emojiRatio >= t.emojiRatioMin) out.push('emoji-flood')
  return out
}

export function isDegenerate(evidence, t) {
  let secondary = 0, gate = false
  for (const f of evidence) {
    if (f === 'meaningless') gate = true
    else secondary += 1
  }
  return gate && secondary >= t.evidenceMin
}

function degeneracyRule(evidence) {
  if (evidence.includes('emoji-flood')) return 'emoji-flood'
  if (evidence.includes('run-heavy')) return 'symbol-flood'
  return 'degenerate-output'
}

function hash32(s) {
  let h = FNV_OFFSET
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}
const r3 = (v) => Math.round(v * 1000) / 1000

/** 退化流检测器：符号洪水 / emoji 洪水 / 无意义输出。 */
export function createDegeneracyDetector(overrides = {}) {
  const o = overrides ?? {}
  const blockChars = num(o.blockChars, DEGENERACY_DEFAULTS.blockChars)
  const thresholds = resolveDegeneracyThresholds(o)
  let text = '', nextBase = 0, idx = 0, streak = 0

  function push(delta) {
    if (typeof delta !== 'string' || delta.length === 0) return null
    text += delta
    while (text.length - nextBase >= blockChars) {
      const here = idx++
      const features = blockFeatures(text, nextBase, blockChars)
      const evidence = degeneracyEvidence(features, thresholds)
      streak = isDegenerate(evidence, thresholds) ? streak + 1 : 0
      const offset = nextBase + 1
      const fp = hash32(text.slice(nextBase, nextBase + blockChars))
      nextBase += blockChars
      if (streak >= thresholds.streak) {
        return {
          rule: degeneracyRule(evidence), blockChars, block: here, offset,
          streak: thresholds.streak, evidence, fingerprint: fp,
          stats: {
            meaningRatio: r3(features.meaningRatio), noiseRatio: r3(features.noiseRatio),
            variety: r3(features.variety), emojiRatio: r3(features.emojiRatio),
            maxRun: features.maxRun, runCount: features.runCount,
            emoji: features.emoji, nonSpace: features.nonSpace,
          },
        }
      }
    }
    if (nextBase >= blockChars) { text = text.slice(nextBase); nextBase = 0 }
    return null
  }

  return {
    push,
    get consumed() { return nextBase },
    get blocks() { return idx },
    get streak() { return streak },
  }
}
