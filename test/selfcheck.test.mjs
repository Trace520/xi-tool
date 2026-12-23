// 自检问题定位说明：固定 why/where/fix 字段，防止移植/改名时把说明悄悄丢掉。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  selfCheckProblems, selfCheckLine, isSupportedHost,
  QUALIFIED_HOST_VERSIONS, VERIFIED_HOST_VERSIONS, COMPAT_HOST_VERSIONS,
} from '../lib/selfcheck.js'

function layer(state, extra = {}) {
  return {
    title: '沙箱 confine 直通',
    why: 'read-only 也不再把命令包进 bwrap，denial 签名为空',
    kind: 'host',
    state,
    ids: [15],
    broken: [],
    pending: [],
    note: '',
    ...extra,
  }
}

test('每层都带 why 影响说明（原项目契约）', () => {
  const l = layer('broken')
  assert.ok(l.why && l.why.length > 5, '层定义必须有 why 字段说明这层没了会发生什么')
})

test('问题清单只列非 ok/na 层', () => {
  const result = {
    state: 'broken',
    layers: [layer('ok'), layer('na'), layer('broken', { broken: [{ id: 15, status: 'unlocated' }] })],
    hints: [],
  }
  const problems = selfCheckProblems(result)
  assert.equal(problems.length, 1)
  assert.equal(problems[0].state, 'broken')
})

test('where 指到层名与补丁编号', () => {
  const result = {
    layers: [layer('pending', { pending: [15, 16], ids: [15, 16, 17] })],
    hints: [],
  }
  const p = selfCheckProblems(result)[0]
  assert.ok(p.where.includes('沙箱 confine 直通'))
  assert.ok(p.where.includes('#15/#16'))
  assert.ok(p.where.includes('pending'))
})

test('why 用层说明，fix 优先取 hints 的 action', () => {
  const result = {
    layers: [layer('broken', { ids: [15] })],
    hints: [{ title: '沙箱 confine 直通', action: '跑 status 核对 #15 锚点' }],
  }
  const p = selfCheckProblems(result)[0]
  assert.ok(p.why.includes('bwrap'))
  assert.equal(p.fix, '跑 status 核对 #15 锚点')
})

test('无 hints 时按 kind 给默认修复动作', () => {
  const rt = selfCheckProblems({ layers: [layer('unknown', { kind: 'runtime', ids: [] })], hints: [] })[0]
  assert.ok(rt.fix.includes('兜底块'))
  const host = selfCheckProblems({ layers: [layer('pending', { kind: 'host', ids: [7, 8] })], hints: [] })[0]
  assert.ok(host.fix.includes('engine.js status'))
})

test('空结果与非对象安全返回', () => {
  assert.deepEqual(selfCheckProblems(null), [])
  assert.deepEqual(selfCheckProblems({}), [])
})

test('selfCheckLine 仍给单行汇总', () => {
  const line = selfCheckLine({ summary: { host: { total: 22, passed: 20 } }, state: 'degraded' })
  assert.ok(line.includes('自检'))
  assert.ok(line.includes('引擎降级'))
})

// ── 宿主版本兼容：0.3.0 系列纳入，但要区分"实测"与"同系列兼容" ──────────
test('本机 0.3.0-rc.1 判为兼容（本机实测补丁全过）', () => {
  const r = isSupportedHost('0.3.0-rc.1')
  assert.equal(r.known, true)
  assert.equal(r.supported, true)
  assert.equal(r.verified, false, 'rc.1 属同系列兼容档，非逐版实测档')
})

test('官网最新 0.3.0-rc.4 判为兼容', () => {
  const r = isSupportedHost('0.3.0-rc.4')
  assert.equal(r.supported, true)
  assert.equal(r.verified, false)
})

test('0.3.0-rc.3 仍判为兼容', () => {
  assert.equal(isSupportedHost('0.3.0-rc.3').supported, true)
})

test('0.3.0 正式版与 alpha 纳入白名单', () => {
  for (const v of ['0.3.0', '0.3.0-alpha.1']) {
    assert.equal(isSupportedHost(v).supported, true, `${v} 应在白名单`)
  }
})

test('旧 0.2.x 仍判为逐版实测', () => {
  const r = isSupportedHost('0.2.3-alpha.4')
  assert.equal(r.supported, true)
  assert.equal(r.verified, true)
})

test('超出范围的 0.4+ 与未知版本不假装支持', () => {
  assert.equal(isSupportedHost('0.4.0').supported, false)
  assert.equal(isSupportedHost('').known, false)
  assert.equal(isSupportedHost('unknown').known, false)
})

test('白名单三档关系：VERIFIED ⊂ QUALIFIED，COMPAT ⊂ QUALIFIED', () => {
  for (const v of VERIFIED_HOST_VERSIONS) assert.ok(QUALIFIED_HOST_VERSIONS.includes(v))
  for (const v of COMPAT_HOST_VERSIONS) assert.ok(QUALIFIED_HOST_VERSIONS.includes(v))
  assert.equal(isSupportedHost('9.9.9').verified, false)
})
