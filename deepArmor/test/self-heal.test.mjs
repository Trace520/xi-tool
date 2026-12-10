// 自我修复：限频、新会话判定、修复动作的幂等与兜底。
import test from 'node:test'
import assert from 'node:assert/strict'
import * as H from '../self-heal.js'

test('限频：刚修过就不再修', () => {
  H.resetThrottle()
  assert.equal(H.due('agents'), true)
  H.stamp('agents')
  assert.equal(H.due('agents'), false)
})

test('限频按类别独立', () => {
  H.resetThrottle()
  H.stamp('agents')
  assert.equal(H.due('config'), true)
})

test('新会话判定：首次不触发，空闲超阈值才触发', () => {
  H.resetSessionClock()
  const now = Date.now()
  assert.equal(H.noteAssemble(now), false, '首次调用不算新会话')
  assert.equal(H.noteAssemble(now + 1000), false, '连续调用不是新会话')
  assert.equal(H.noteAssemble(now + H.NEW_SESSION_IDLE_MS + 2000), true, '空闲超过阈值算新会话')
})

test('新会话后立即再调用不重复触发', () => {
  H.resetSessionClock()
  const now = Date.now()
  H.noteAssemble(now)
  assert.equal(H.noteAssemble(now + H.NEW_SESSION_IDLE_MS + 1), true)
  assert.equal(H.noteAssemble(now + H.NEW_SESSION_IDLE_MS + 2), false, '触发后马上再调不重复')
})

test('自愈日志可写可读，字段完整', async () => {
  const home = '/tmp/heal-test-' + process.pid
  H.logHeal({ kind: 'test', ok: true, changed: true, note: '单元测试' }, home)
  const rows = H.readHealLog(home, 5)
  assert.ok(rows.length >= 1)
  const last = rows[rows.length - 1]
  assert.equal(last.kind, 'test')
  assert.equal(last.ok, true)
  assert.equal(last.changed, true)
  assert.ok(last.at)
})

test('readHealLog 对不存在的目录安全返回空数组', () => {
  assert.deepEqual(H.readHealLog('/tmp/definitely-not-exist-' + process.pid, 5), [])
})

test('healAgents 尊重限频（force 才绕过）', async () => {
  H.resetThrottle()
  H.stamp('agents')
  const r = await H.healAgents({ force: false })
  assert.equal(r.skipped, true)
  assert.equal(r.changed, false)
})
