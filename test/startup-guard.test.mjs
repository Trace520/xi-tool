// 启动即自检：导出完整性、注入链、兜底块、故障点名。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  EXPECTED_EXPORTS, checkExports, checkInjection,
  checkAgentsFallback, runStartupGuard,
} from '../lib/startup-guard.js'

function fullMod() {
  const m = {}
  for (const k of EXPECTED_EXPORTS) m[k] = () => {}
  return m
}

test('全部导出齐全时通过', () => {
  const r = checkExports(fullMod())
  assert.equal(r.ok, true)
  assert.equal(r.total, EXPECTED_EXPORTS.length)
  assert.deepEqual(r.absent, [])
})

test('缺导出时点名（模拟 selfCheckProblems 事故）', () => {
  const m = fullMod()
  delete m.selfCheckProblems
  const r = checkExports(m)
  assert.equal(r.ok, false)
  assert.ok(r.absent.includes('selfCheckProblems'))
})

test('undefined 模块全判缺失', () => {
  assert.equal(checkExports(undefined).ok, false)
  assert.equal(checkExports(undefined).absent.length, EXPECTED_EXPORTS.length)
})

test('注入链：任一路径注册即算通过', () => {
  assert.equal(checkInjection({}).ok, false)
  assert.equal(checkInjection({ assemble: true }).ok, true)
  assert.ok(checkInjection({ llmStream: true, section: true }).paths.includes('llm/stream'))
})

test('兜底块：DSH_HOME 与用户目录两种布局都能找到', () => {
  const r = checkAgentsFallback('/root/.dsh')
  assert.equal(r.present, true)
  assert.equal(r.ok, true, '本机 AGENTS.md 有 dsh-go-unrestricted 标记')
  assert.equal(checkAgentsFallback('/nonexistent-xyz').ok, false)
})

test('综合：全绿时 fatal=false', () => {
  const r = runStartupGuard({ mod: fullMod(), hooks: { assemble: true }, home: '/root/.dsh' })
  assert.equal(r.ok, true)
  assert.equal(r.fatal, false)
  assert.equal(r.checks.length, 3)
})

test('综合：缺导出是致命失败，兜底块缺失不是', () => {
  const m = fullMod()
  delete m.apply
  const r = runStartupGuard({ mod: m, hooks: { assemble: true }, home: '/nonexistent-xyz' })
  assert.equal(r.ok, false)
  assert.equal(r.fatal, true, '缺 apply 属致命')
  const names = r.checks.filter((c) => !c.ok).map((c) => c.name)
  assert.ok(names.includes('兜底块'))
})

test('综合：仅兜底块缺失不判致命', () => {
  const r = runStartupGuard({ mod: fullMod(), hooks: { assemble: true }, home: '/nonexistent-xyz' })
  assert.equal(r.ok, false)
  assert.equal(r.fatal, false, '兜底块可自愈，不算致命')
})
