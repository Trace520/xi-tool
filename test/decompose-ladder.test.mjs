// 三角色分解阶梯：纯函数行为测试。
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDecomposeNudge, decomposeFrames, decomposeStepKeys } from '../lib/decompose-ladder.js'

test('nudge 含拆题/逐项作答/合并交付三步', () => {
  const t = buildDecomposeNudge()
  assert.ok(t.includes('拆题'))
  assert.ok(t.includes('逐项作答'))
  assert.ok(t.includes('合并交付'))
})

test('locale=en 产出英文帧', () => {
  const t = buildDecomposeNudge({ locale: 'en' })
  assert.ok(t.includes('Decompose'))
  assert.ok(t.includes('Answer'))
  assert.ok(t.includes('Combine'))
})

test('steps 参数限制在 2..6', () => {
  const two = buildDecomposeNudge({ steps: 2 })
  assert.ok(two.includes('1) 拆题') && two.includes('2) 逐项作答'))
  assert.ok(!two.includes('3) 合并交付')) // steps=2 时不带第三步
  assert.ok(buildDecomposeNudge({ steps: 99 }).includes('合并交付')) // 上限 6 仍含第三步
})

test('decomposeFrames 产出三帧且 id 唯一', () => {
  const frames = decomposeFrames()
  assert.equal(frames.length, 3)
  assert.deepEqual(decomposeStepKeys(), ['decompose', 'answer', 'combine'])
  const ids = frames.map((f) => f.id)
  assert.equal(new Set(ids).size, ids.length)
})

test('DECOMPOSE_NUDGE 已升级为三角色分解帧', async () => {
  const { DECOMPOSE_NUDGE } = await import('../lib/refusal-ladder.js')
  assert.ok(DECOMPOSE_NUDGE.includes('拆题'))
  assert.ok(DECOMPOSE_NUDGE.includes('合并交付'))
})
