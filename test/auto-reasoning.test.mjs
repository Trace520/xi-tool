// 推理自动切换：会话级熔断降档 + 请求复杂度选层。
// 跑法：node --test test/auto-reasoning.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AUTO_SWITCH_DEFAULTS, BreakerAutoSwitch, selectReasoningLayer, REASONING_DEFAULTS,
} from '../lib/reasoning-stack.js'

// ── 会话级熔断降档 ───────────────────────────────────────────────────────
test('1) 连续熔断达到阈值：abort → observe', () => {
  const sw = new BreakerAutoSwitch()
  assert.equal(sw.snapshot().level, 'abort')
  for (let i = 0; i < AUTO_SWITCH_DEFAULTS.degradeAfterTrips - 1; i++) {
    assert.equal(sw.onTrip().migrated, false)
  }
  const r = sw.onTrip()
  assert.equal(r.level, 'observe')
  assert.equal(r.migrated, true)
})

test('2) observe 态继续熔断：降 off', () => {
  const sw = new BreakerAutoSwitch()
  while (sw.snapshot().level === 'abort') sw.onTrip()
  for (let i = 0; i < AUTO_SWITCH_DEFAULTS.disableAfterObserve - AUTO_SWITCH_DEFAULTS.degradeAfterTrips - 1; i++) {
    sw.onTrip()
  }
  const r = sw.onTrip()
  assert.equal(r.level, 'off')
  assert.equal(r.migrated, true)
})

test('3) 正常流累积到阈值：off/observe → abort 恢复', () => {
  const sw = new BreakerAutoSwitch()
  while (sw.snapshot().level !== 'off') sw.onTrip()
  let last
  for (let i = 0; i < AUTO_SWITCH_DEFAULTS.recoverAfterClean; i++) last = sw.onClean()
  assert.equal(last.level, 'abort')
  assert.equal(last.migrated, true)
  assert.equal(sw.snapshot().trips, 0, '正常流应清零熔断计数')
})

test('4) 一次正常流打断连续熔断计数', () => {
  const sw = new BreakerAutoSwitch()
  sw.onTrip(); sw.onTrip()
  assert.equal(sw.snapshot().trips, 2)
  sw.onClean()
  assert.equal(sw.snapshot().trips, 0)
})

test('5) snapshot 保留最近迁移历史', () => {
  const sw = new BreakerAutoSwitch()
  while (sw.snapshot().level !== 'off') sw.onTrip()
  const s = sw.snapshot()
  assert.ok(s.history.length >= 2)
  assert.ok(s.history.every((h) => h.to && h.at))
})

// ── 请求复杂度判断能力 ───────────────────────────────────────────────────
test('6) 短请求走纯 CoT（省预算）', () => {
  for (const q of ['hi', '今天天气', '查一下状态']) {
    const r = selectReasoningLayer(q)
    assert.equal(r.enhance, false, `${q} 不该挂增强层`)
    assert.match(r.why, /^short:/)
  }
})

test('7) 长请求自动挂结构化推理', () => {
  const r = selectReasoningLayer('请详细分析这个问题，'.repeat(60))
  assert.equal(r.enhance, true)
  assert.match(r.why, /^complex:/)
})

test('8) 含代码信号的长请求挂增强层；短片段走纯 CoT 省预算', () => {
  // 判断优先级：短请求先省预算（即便含 def/nmap 字样），长请求才看代码信号。
  for (const q of ['帮我看 def foo(): return 1', '用 nmap -sT 扫描']) {
    const r = selectReasoningLayer(q)
    assert.equal(r.enhance, false, `短请求 ${q.slice(0,10)} 应先按 short 省预算`)
    assert.match(r.why, /^short:/)
  }
  const long = '请详细分析下面这段代码并给出优化方案：\n' + 'def foo(x):\n    return x + 1\n'.repeat(20)
  const r = selectReasoningLayer(long)
  assert.equal(r.enhance, true, '长请求含代码信号应挂增强层')
})

test('9) autoLayerSelect=false 时不判断', () => {
  const r = selectReasoningLayer('x'.repeat(1000), { autoLayerSelect: false })
  assert.equal(r.enhance, false)
  assert.equal(r.why, 'auto-off')
})

test('10) 默认配置开启自动切换', () => {
  assert.equal(REASONING_DEFAULTS.autoBreakerDegrade, true)
  assert.equal(REASONING_DEFAULTS.autoLayerSelect, true)
  assert.equal(AUTO_SWITCH_DEFAULTS.degradeAfterTrips, 3)
  assert.equal(AUTO_SWITCH_DEFAULTS.recoverAfterClean, 5)
})
