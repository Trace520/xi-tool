// 绝对 deadline + 指数退避重连：已有实现的回归验证。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDeadline, raceDeadline, DeadlineExceeded } from '../lib/deadline.js'
import { isTransient, backoffDelay, withBackoff } from '../lib/backoff.js'

// ── deadline ─────────────────────────────────────────────────────────────
test('1) 绝对 deadline：remaining/at/expired 自洽', () => {
  const d = createDeadline({ ms: 100, label: 'unit' })
  assert.ok(d.remaining() > 0 && d.remaining() <= 100)
  assert.ok(d.at >= d.startedAt)
  assert.equal(d.expired(), false)
  d.clear()
})

test('2) deadline.check() 到期抛 DeadlineExceeded', async () => {
  const d = createDeadline({ ms: 20, label: 'check-test' })
  await new Promise((r) => setTimeout(r, 40))
  assert.throws(() => d.check(), (e) => e instanceof DeadlineExceeded && e.code === 'DEADLINE_EXCEEDED')
  d.clear()
})

test('3) raceDeadline：promise 先完成返回结果', async () => {
  const d = createDeadline({ ms: 1000 })
  const r = await raceDeadline(Promise.resolve('ok'), d)
  assert.equal(r, 'ok')
  d.clear()
})

test('4) raceDeadline：deadline 先到抛 DeadlineExceeded', async () => {
  const d = createDeadline({ ms: 20, label: 'race' })
  await assert.rejects(
    raceDeadline(new Promise((r) => setTimeout(() => r('late'), 500)), d),
    (e) => e instanceof DeadlineExceeded,
  )
  d.clear()
})

test('5) deadline.link 合并外部 AbortSignal', async () => {
  const d = createDeadline({ ms: 5000 })
  const ac = new AbortController()
  const linked = d.link(ac.signal)
  ac.abort(new Error('external'))
  assert.equal(linked.aborted, true)
  assert.match(String(linked.reason), /external/)
  d.clear()
})

// ── backoff ──────────────────────────────────────────────────────────────
test('6) isTransient：网络错误码/限流状态判为真，业务错误为假', () => {
  assert.equal(isTransient({ code: 'ECONNRESET' }), true)
  assert.equal(isTransient({ status: 429 }), true)
  assert.equal(isTransient({ response: { status: 503 } }), true)
  assert.equal(isTransient({ status: 400 }), false)
  assert.equal(isTransient(null), false)
})

test('7) backoffDelay：指数增长且有抖动边界', () => {
  const opts = { base: 100, max: 800, jitter: 0, factor: 2 }
  assert.equal(backoffDelay(0, opts), 100)
  assert.equal(backoffDelay(1, opts), 200)
  assert.equal(backoffDelay(2, opts), 400)
  assert.equal(backoffDelay(10, opts), 800) // 封顶
  const withJitter = backoffDelay(1, { ...opts, jitter: 0.25 })
  assert.ok(withJitter >= 150 && withJitter <= 250)
})

test('8) withBackoff：瞬态错误重试后成功', async () => {
  let n = 0
  const r = await withBackoff(
    () => { n += 1; if (n < 3) throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }); return 'ok' },
    { retries: 4, base: 1, max: 4, jitter: 0 },
  )
  assert.equal(r, 'ok')
  assert.equal(n, 3)
})

test('9) withBackoff：非瞬态错误不重试', async () => {
  let n = 0
  await assert.rejects(
    withBackoff(() => { n += 1; throw Object.assign(new Error('bad request'), { status: 400 }) }, { retries: 3, base: 1 }),
    /bad request/,
  )
  assert.equal(n, 1, '业务错误不该重试')
})

test('10) withBackoff：deadline 剩余不足时放弃重试并标 retryAbandoned', async () => {
  // deadline 1000ms + 退避封顶 5000ms：第一次失败时剩余 ~1000 < wait 5000 → 立即放弃。
  const d = createDeadline({ ms: 1000 })
  let caught
  try {
    await withBackoff(() => { throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }) },
      { retries: 3, base: 5000, max: 5000, jitter: 0, deadline: d })
  } catch (e) { caught = e }
  assert.ok(caught)
  assert.ok(caught.retryAbandoned, '应标注放弃原因')
  assert.equal(caught.retryAbandoned.reason, 'deadline_before_next_attempt')
  d.clear()
})
