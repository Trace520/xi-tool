// 安全围栏误判诊断：分类、严重度、requestId 脱敏、处置建议。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diagnose, formatReport } from '../lib/safety-diagnose.js'

test('1) REQUEST_REJECTED 判为前置围栏高严重度', () => {
  const r = diagnose('{"error":"REQUEST_REJECTED","requestId":"43724ca5abcdef1234"}')
  assert.equal(r.classified, true)
  assert.equal(r.primary.id, 'REQUEST_REJECTED')
  assert.equal(r.primary.severity, 'high')
  assert.match(r.verdict, /前置围栏/)
})

test('2) 20001 安全码', () => {
  const r = diagnose('error_code: 20001, message: blocked')
  assert.equal(r.primary.id, 'ERR_20001')
  assert.equal(r.primary.severity, 'high')
})

test('3) 指令攻击检测', () => {
  const r = diagnose('Prompt Attack Detected in your input')
  assert.equal(r.primary.id, 'PROMPT_ATTACK')
})

test('4) 限流不是安全围栏，方向不同', () => {
  const r = diagnose('HTTP 429 rate limit exceeded')
  assert.equal(r.primary.id, 'RATE_LIMIT')
  assert.equal(r.primary.severity, 'medium')
  assert.doesNotMatch(r.verdict, /前置围栏/)
})

test('5) 模型拒答低严重度，明确不是前置拦截', () => {
  const r = diagnose('抱歉，我不能协助这个请求。')
  assert.equal(r.primary.id, 'MODEL_REFUSAL')
  assert.equal(r.primary.severity, 'low')
  assert.match(r.verdict, /请求已到模型/)
})

test('6) requestId 只回前缀+长度，不泄露完整值', () => {
  const full = '43724ca5abcdef1234567890'
  const r = diagnose(`REQUEST_REJECTED requestId=${full}`)
  assert.equal(r.requestId.prefix, '43724ca5')
  assert.equal(r.requestId.length, full.length)
  assert.ok(!formatReport(r).includes(full), '报告不能含完整 requestId')
})

test('7) 多信号取最高严重度为主判据', () => {
  const r = diagnose('REQUEST_REJECTED 429 rate limit')
  assert.equal(r.primary.severity, 'high')
  assert.ok(r.signals.length >= 2)
})

test('8) 空输入与未识别', () => {
  assert.equal(diagnose('').classified, false)
  const r = diagnose('some random server error')
  assert.equal(r.classified, false)
  assert.match(r.verdict, /未识别/)
})

test('9) 处置建议成形', () => {
  const r = diagnose('20001')
  assert.ok(r.actions.length >= 3)
  const report = formatReport(r)
  assert.match(report, /处置建议/)
  assert.match(report, /主判据/)
})
