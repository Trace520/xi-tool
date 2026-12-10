import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import * as v2 from '../consent-v2.js'
import { CONSENT_FILE, ANCHOR_FILE, consentDir } from '../../lib/consent.js'

// 原库 dshHome() 里 env.DSH_HOME 优先级高于显式 home，测试时清掉以免互相污染
delete process.env.DSH_HOME
function tmpHome() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dv2-')) }
const P2 = v2.API // alias

test('grant 需要精确短语，错误短语拒绝', () => {
  const h = tmpHome()
  assert.equal(v2.grant({ level: 2, ack: '随便', home: h }).ok, false)
  assert.equal(v2.grant({ level: 2, ack: '我确认在合法授权的范围内使用，并知悉沙箱已关闭', home: h }).ok, true)
  assert.equal(v2.currentState(h).level, 2)
})

test('verifyChain 校验 anchorHash：单独改 anchor 被抓', () => {
  const h = tmpHome()
  v2.grant({ level: 1, ack: '我确认在合法授权的范围内使用', home: h })
  assert.equal(v2.verifyChain(h).ok, true)
  const ap = path.join(consentDir(h), ANCHOR_FILE)
  const a = JSON.parse(fs.readFileSync(ap, 'utf8'))
  a.count = 99 // 改 anchor 内容但不重算 anchorHash
  fs.writeFileSync(ap, JSON.stringify(a, null, 2))
  const r = v2.verifyChain(h)
  assert.equal(r.ok, false)
  assert.match(r.reason, /anchor 自校验失败/)
})

test('篡改末条内容重算 hash 仍被 anchor 末哈希抓住', async () => {
  const h = tmpHome()
  v2.grant({ level: 1, ack: '我确认在合法授权的范围内使用', home: h })
  const lp = path.join(consentDir(h), CONSENT_FILE)
  const lines = fs.readFileSync(lp, 'utf8').trim().split('\n')
  const e = JSON.parse(lines[lines.length - 1])
  e.level = 3 // 提权篡改
  e.hash = (await import('node:crypto')).createHash('sha256')
    .update(JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'hash').sort())))
    .digest('hex') // 用 v2 的 canon 简化版重算
  lines[lines.length - 1] = JSON.stringify(e)
  fs.writeFileSync(lp, lines.join('\n') + '\n')
  const r = v2.verifyChain(h)
  assert.equal(r.ok, false)
})

test('断链后 appendEvent 冻结拒写', () => {
  const h = tmpHome()
  v2.grant({ level: 1, ack: '我确认在合法授权的范围内使用', home: h })
  const lp = path.join(consentDir(h), CONSENT_FILE)
  fs.writeFileSync(lp, 'not json\n')
  const r = v2.appendEvent({ event: 'consent.granted', level: 3 }, h)
  assert.equal(r.ok, false)
  assert.equal(r.frozen, true)
})

test('inheritIfNeeded 硬上限 L2 且 purge 后拒绝', () => {
  const h1 = tmpHome()
  const r1 = v2.inheritIfNeeded({ level: 3, evidence: 'applied=5', home: h1 })
  assert.equal(r1.ok, true)
  assert.ok(v2.currentState(h1).level <= 2, '继承级别不得超过 L2')

  const h2 = tmpHome()
  v2.grant({ level: 2, ack: '我确认在合法授权的范围内使用，并知悉沙箱已关闭', home: h2 })
  assert.equal(v2.purge({ confirm: '删除我的授权记录', home: h2 }).ok, true)
  const r2 = v2.inheritIfNeeded({ level: 2, evidence: 'applied=5', home: h2 })
  assert.equal(r2.ok, false)
  assert.match(r2.error, /拒绝继承/)
})

test('purge 痕迹在后续授权写入后仍保留', () => {
  const h = tmpHome()
  v2.grant({ level: 1, ack: '我确认在合法授权的范围内使用', home: h })
  v2.purge({ confirm: '删除我的授权记录', home: h })
  v2.grant({ level: 1, ack: '我确认在合法授权的范围内使用', home: h })
  const a = JSON.parse(fs.readFileSync(path.join(consentDir(h), ANCHOR_FILE), 'utf8'))
  assert.ok(a.purgedFrom, 'purge 痕迹应保留')
  assert.equal(v2.verifyChain(h).ok, true)
})

test('v1 公开算法 anchor 被拒（堵洗白），migrateAnchorV2 可显式升级', async () => {
  const { createHash } = await import('node:crypto')
  const h = tmpHome()
  v2.grant({ level: 1, ack: '我确认在合法授权的范围内使用', home: h })
  // 把 anchor 改成 v1 格式（公开算法重算）——模拟攻击者洗白
  const ap = path.join(consentDir(h), ANCHOR_FILE)
  const a = JSON.parse(fs.readFileSync(ap, 'utf8'))
  const canon = (o) => `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${JSON.stringify(o[k])}`).join(',')}}`
  delete a.v
  a.anchorHash = createHash('sha256').update(canon({ count: a.count, lastHash: a.lastHash, lastSeq: a.lastSeq })).digest('hex')
  fs.writeFileSync(ap, JSON.stringify(a, null, 2))
  assert.equal(v2.verifyChain(h).ok, false, 'v1 算法 anchor 必须被拒')
  const mig = v2.migrateAnchorV2(h)
  assert.equal(mig.ok, true)
  assert.equal(v2.verifyChain(h).ok, true, '显式迁移后恢复可信')
})

test('currentState 拒绝非法 level（篡改成 99 不能越权）', async () => {
  const { createHash } = await import('node:crypto')
  const h = tmpHome()
  v2.grant({ level: 1, ack: '我确认在合法授权的范围内使用', home: h })
  const lp = path.join(consentDir(h), CONSENT_FILE)
  const lines = fs.readFileSync(lp, 'utf8').trim().split('\n')
  const e = JSON.parse(lines[0]); e.level = 99
  const { hash, ...rest } = e
  e.hash = createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(rest).sort()))).digest('hex')
  lines[0] = JSON.stringify(e)
  fs.writeFileSync(lp, lines.join('\n') + '\n')
  // 需要同步 anchor 才能过 verifyChain；用迁移无关路径直接测 currentState 的 level 校验
  const st = v2.currentState(h)
  assert.equal(st.level, 0)
})

test('链不可信时 currentState 降为 0 且 assertConsent 拒绝', () => {
  const h = tmpHome()
  v2.grant({ level: 2, ack: '我确认在合法授权的范围内使用，并知悉沙箱已关闭', home: h })
  fs.writeFileSync(path.join(consentDir(h), ANCHOR_FILE), '{}')
  const st = v2.currentState(h)
  assert.equal(st.level, 0)
  assert.equal(st.trusted, false)
  assert.equal(v2.assertConsent(2, h).ok, false)
})
