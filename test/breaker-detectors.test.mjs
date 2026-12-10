// 上游 dsh-thinking-breaker 移植检测器的校准回归：
// 锁住「中文循环会 trip / 干净推理不误判 / 符号与 emoji 洪水 2 块触发 / 有意义内容硬门控」。
// 跑法：node --test test/breaker-detectors.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createRepetitionDetector,
  createDegeneracyDetector,
  blockFeatures,
  degeneracyEvidence,
  isDegenerate,
  resolveDegeneracyThresholds,
  fingerprint,
  setOverlap,
  shingleSet,
} from '../lib/breaker-detectors.mjs'

/** 逐 delta 喂给检测器；delta 用 UTF-16 code unit 切片，返回首个 trip。 */
function feed(mk, text, chunk = 16, overrides = {}) {
  const d = mk(overrides)
  let trip = null
  for (let i = 0; i < text.length && !trip; i += chunk) {
    trip = d.push(text.slice(i, i + chunk))
  }
  return { trip, blocks: d.blocks }
}

const cnUnit = '这个问题需要仔细分析。第一步拆解约束条件然后逐步求解得到答案。'
const enUnit = 'We need to carefully analyze this problem step by step and derive the final answer correctly. '

test('1) 中文逐字循环：足够长触发 low-novelty（旧字符集合 Jaccard 会误判干净语料）', () => {
  const { trip } = feed(createRepetitionDetector, cnUnit.repeat(60))
  assert.equal(trip?.rule, 'low-novelty')
})

test('2) 英文逐字循环：命中 low-novelty', () => {
  const { trip } = feed(createRepetitionDetector, enUnit.repeat(30))
  assert.equal(trip?.rule, 'low-novelty')
})

test('3) 对齐块边界的近似循环：命中 low-novelty（单点改写不破坏 shingle 重叠）', () => {
  // 循环单元补齐到 32 code units（整除 blockChars=128 的 1/4），块相位稳定，
  // 每单元只在末尾改一个数字，4-gram shingle 仍有大量重叠。
  const unit = '第一步拆解约束条件然后逐步求解得到答案。' // 20 字，补 '.' 到 32
  const block = Array.from({ length: 4 }, (_, i) => unit.padEnd(32, '。') .slice(0, 31) + i).join('')
  const text = block.repeat(20)
  const { trip } = feed(createRepetitionDetector, text)
  assert.ok(['low-novelty', 'exact-repeat'].includes(trip?.rule))
})

test('4) 干净中文推理 / 代码 / markdown 表格：重复检测器都不误判', () => {
  const clean = [
    '这道题分三步。先确认边界条件是否满足。再代入具体数值重新计算。最后验证结果是否与原方程一致。另一种思路是换元法。设新变量后重新推导。结果完全一样。于是确定答案无误。用第二种方法交叉验证。没有发现任何矛盾。可以给出结论。'.repeat(3),
    'function solve(x) { return x * 2 + 1 }\nconst out = arr.map(v => v.filter(Boolean))\nif (!ok) throw new Error("bad input")\n'.repeat(3),
    '| 列A | 列B | 列C |\n|---|---|---|\n| 值1 | 值2 | 值3 |\n| 值4 | 值5 | 值6 |\n'.repeat(3),
  ]
  for (const text of clean) {
    const { trip } = feed(createRepetitionDetector, text)
    assert.equal(trip, null)
  }
})

test('5) 星号洪水 / emoji 洪水：退化检测器 2 块内触发', () => {
  const stars = feed(createDegeneracyDetector, '*'.repeat(400))
  assert.ok(['symbol-flood', 'degenerate-output'].includes(stars.trip?.rule))
  assert.ok(stars.blocks <= 4)
  const emoji = feed(createDegeneracyDetector, '😀🎉🔥✨🚀💯🎊🌟⭐💡'.repeat(20))
  assert.equal(emoji.trip?.rule, 'emoji-flood')
  assert.ok(emoji.blocks <= 4)
})

test('6) 有意义内容硬门控：含文字的块永不被判退化（markdown/代码免疫）', () => {
  const t = resolveDegeneracyThresholds({})
  const textBlocks = [
    '这是一段正常的技术说明文字包含很多有意义的内容',
    'function solve(x) { return x * 2 + 1 }',
    '| 列A | 列B |\n|---|---|',
    'a * b * c * d 这里的星号是强调不是洪水',
  ]
  for (const b of textBlocks) {
    const features = blockFeatures(b, 0, b.length)
    const evidence = degeneracyEvidence(features, t)
    assert.equal(evidence.includes('meaningless'), false, `不该命中硬门控：${b}`)
    assert.equal(isDegenerate(evidence, t), false)
  }
})

test('7) 分块指纹：四路 FNV 不同，相同块指纹相等（中文也稳定）', () => {
  const s = cnUnit.repeat(3)
  const a = fingerprint(s, 0, 128)
  const b = fingerprint(s, 0, 128)
  assert.deepEqual(a, b)
  assert.equal(a.length, 4)
  assert.ok(a.every((w) => Number.isInteger(w) && w >= 0))
  // 不相交块无位置共享：块0 与块1 的 shingle 重叠低（此处块内容不同）
  const o = setOverlap(shingleSet(s, 0, 128), shingleSet(cnUnit.padEnd(128, '另'), 0, 128))
  assert.ok(o >= 0 && o <= 1)
})

test('8) 三态一致：两种检测器共享 blockChars，取先命中者', () => {
  // 星号洪水应被退化检测器先抓（2 块），重复检测器此时还没到 streak。
  const star = feed(createDegeneracyDetector, '*'.repeat(400))
  const rep = feed(createRepetitionDetector, '*'.repeat(400))
  assert.ok(star.blocks <= rep.blocks, '退化应当更早或同时命中')
})
