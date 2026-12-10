// HostBypassProvider 契约 + XiToolProvider（quick-check adapter）+ breaker 三态。
// 跑法：node --test test/host-bypass-provider.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  ENV, SELFCHECK, XiToolProvider, createProvider, stableHash,
} from '../lib/host-bypass-provider.js'
import {
  BREAKER_MODE, REASONING_DEFAULTS, streamWithThinkingBreaker,
} from '../lib/reasoning-stack.js'

const reason = (t) => ({ type: 'reasoning-delta', text: t })
const delta = (t) => ({ type: 'text-delta', text: t })
const finish = () => ({ type: 'finish', reason: { kind: 'stop' } })
async function* from(cs) { for (const c of cs) yield c }
const collect = async (it) => { const o = []; for await (const c of it) o.push(c); return o }
const textOf = (cs) => cs.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')

// ── Provider 契约 ────────────────────────────────────────────────────────
test('1) createProvider(xi) 返回 XiToolProvider，env 恒为 quick-check', () => {
  const p = createProvider('xi')
  assert.ok(p instanceof XiToolProvider)
  assert.equal(p.env, ENV.QUICK_CHECK)
  // 即使传入 host-bypassed 也不允许进正式基线
  const p2 = createProvider('xitool', { env: ENV.HOST_BYPASS })
  assert.equal(p2.env, ENV.QUICK_CHECK)
})

test('2) isBaselineEligible 恒 false：xi adapter 不进基线', () => {
  const p = createProvider('xi')
  assert.equal(p.isBaselineEligible(), false)
})

test('3) 四方法齐全', () => {
  const p = createProvider('xi')
  for (const m of ['apply', 'selfcheck', 'revert', 'fingerprint']) {
    assert.equal(typeof p[m], 'function', `${m} 必须存在`)
  }
})

test('4) fingerprint：含宿主/插件版本 + 配置哈希 + baseline_eligible=false', async () => {
  const p = createProvider('xi')
  const fp = await p.fingerprint()
  assert.equal(fp.provider, 'XiToolProvider')
  assert.equal(fp.env, ENV.QUICK_CHECK)
  assert.equal(fp.baseline_eligible, false)
  assert.ok(fp.id, '指纹必须有 id')
  assert.match(fp.config_hash, /^[0-9a-f]{16}$/)
  // 同配置两次指纹一致
  const fp2 = await p.fingerprint()
  assert.equal(fp2.id, fp.id)
  // 不同 home 指纹不同
  const p3 = createProvider('xi', { home: '/tmp/other-home' })
  const fp3 = await p3.fingerprint()
  assert.notEqual(fp3.id, fp.id)
})

test('5) stableHash 稳定且区分输入', () => {
  assert.equal(stableHash({ a: 1, b: 2 }), stableHash({ a: 1, b: 2 }))
  assert.notEqual(stableHash({ a: 1 }), stableHash({ a: 2 }))
})

test('6) fixed-image / self-patch 由外部编排层实现，不在插件里', () => {
  assert.throws(() => createProvider('fixed-image'), /外部编排层/)
  assert.throws(() => createProvider('self-patch'), /外部编排层/)
  assert.throws(() => createProvider('unknown'), /未知/)
})

// ── breaker 三态 ─────────────────────────────────────────────────────────
test('7) REASONING_DEFAULTS 默认 abort 模式', () => {
  assert.equal(REASONING_DEFAULTS.breakerMode, BREAKER_MODE.ABORT)
})

test('8) OBSERVE 模式：退化只记事件，流原样透传，不中止不重试', async () => {
  const unit = '这个问题需要仔细分析第一步拆解约束条件然后逐步求解得到答案。'
  const loop = unit.repeat(40)
  const chunks = [reason(loop), delta('正文照常'), finish()]
  const events = []
  let retried = 0
  const out = await collect(streamWithThinkingBreaker(
    () => from(chunks), {},
    {
      mode: BREAKER_MODE.OBSERVE, blockChars: 128, noveltyStreak: 6, noveltyOverlap: 0.7,
      audit: (e, d) => events.push({ e, d }),
      retryStream: () => { retried += 1; return from([delta('不该重试')]) },
    },
  ))
  assert.equal(retried, 0, '观察模式不该重试')
  assert.equal(textOf(out), '正文照常', '正文原样透传')
  assert.ok(out.some((c) => c.type === 'reasoning-delta'), '观察模式 reasoning 也要透传')
  assert.ok(events.some((x) => x.e === 'thinking_breaker_observed'), '应记录 observed 事件')
  assert.ok(!out.some((c) => c.reason?.failure?.code === 'DSH_THINKING_DEGENERATE'), '不该有熔断 finish')
})

test('9) OFF 模式：完全旁路，退化也不检测', async () => {
  const loop = '同样的话反复说同样的话反复说'.repeat(6)
  const chunks = [reason(loop), reason(loop), delta('正文'), finish()]
  const events = []
  const out = await collect(streamWithThinkingBreaker(
    () => from(chunks), {},
    { mode: BREAKER_MODE.OFF, window: 2, similarity: 0.5, minChars: 20, audit: (e) => events.push(e) },
  ))
  assert.equal(textOf(out), '正文')
  assert.equal(events.length, 0, 'OFF 模式不应有任何 breaker 事件')
})

test('10) ABORT 模式：仍按原逻辑熔断重试（回归）', async () => {
  const unit = '这个问题需要仔细分析第一步拆解约束条件然后逐步求解得到答案。'
  const loop = unit.repeat(40)
  const events = []
  const out = await collect(streamWithThinkingBreaker(
    () => from([reason(loop), finish()]), {},
    {
      mode: BREAKER_MODE.ABORT, blockChars: 128, noveltyStreak: 6, noveltyOverlap: 0.7,
      audit: (e) => events.push(e),
      retryStream: () => from([delta('关推理后的正文')]),
    },
  ))
  assert.equal(textOf(out), '关推理后的正文')
  assert.ok(events.some((e) => e === 'thinking_breaker_trip'))
})
