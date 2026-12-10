import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import * as b2 from '../backup-v2.js'

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'b2-'))
  const target = path.join(home, 'hostfile.js')
  fs.writeFileSync(target, 'ORIGINAL\n')
  return { home, target }
}

test('backupBefore 按内容 hash 命名，同内容不重复建', () => {
  const { home, target } = setup()
  const a = b2.backupBefore(home, target)
  const b = b2.backupBefore(home, target)
  assert.equal(a.created, true)
  assert.equal(b.created, false)
  assert.equal(a.bak, b.bak)
  assert.ok(/.dshv2-[0-9a-f]{8}.bak$/.test(a.bak))
})

test('文件改动后 backupBefore 建新备份，不复用旧备份（修备份倒退核心）', () => {
  const { home, target } = setup()
  const r1 = b2.backupBefore(home, target)
  fs.writeFileSync(target, 'AFTER-UPGRADE\n')
  const r2 = b2.backupBefore(home, target)
  assert.equal(r2.created, true)
  assert.notEqual(r1.bak, r2.bak, '不同内容必须是不同备份')
  assert.equal(fs.readFileSync(r1.bak, 'utf8'), 'ORIGINAL\n')
  assert.equal(fs.readFileSync(r2.bak, 'utf8'), 'AFTER-UPGRADE\n')
})

test('recordApply + revertRound 精确回滚到本轮', () => {
  const { home, target } = setup()
  const r1 = b2.backupBefore(home, target)
  fs.writeFileSync(target, 'PATCHED\n')
  const hashAfter = require$sha(fs.readFileSync(target))
  b2.recordApply(home, [{ file: target, bak: r1.bak, hashBefore: r1.hashBefore, hashAfter }])
  const rev = b2.revertRound(home, 0)
  assert.equal(rev.ok, true)
  assert.equal(rev.restored, 1)
  assert.equal(fs.readFileSync(target, 'utf8'), 'ORIGINAL\n')
})

test('备份被篡改时 revertRound fail-closed 拒绝', () => {
  const { home, target } = setup()
  const r1 = b2.backupBefore(home, target)
  fs.writeFileSync(target, 'PATCHED\n')
  b2.recordApply(home, [{ file: target, bak: r1.bak, hashBefore: r1.hashBefore, hashAfter: require$sha(fs.readFileSync(target)) }])
  fs.writeFileSync(r1.bak, 'TAMPERED\n')
  const rev = b2.revertRound(home, 0)
  assert.equal(rev.ok, false)
  assert.match(rev.reason, /hash 不符/)
  // 目标文件不该被半改
  assert.equal(fs.readFileSync(target, 'utf8'), 'PATCHED\n')
})

test('多文件回滚时任一备份损坏 → 整体拒绝，不部分回滚', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'b2multi-'))
  const f1 = path.join(home, 'a.js'), f2 = path.join(home, 'b.js')
  fs.writeFileSync(f1, 'A0\n'); fs.writeFileSync(f2, 'B0\n')
  const b1 = b2.backupBefore(home, f1), b2r = b2.backupBefore(home, f2)
  fs.writeFileSync(f1, 'A1\n'); fs.writeFileSync(f2, 'B1\n')
  const h = (s) => createHash('sha256').update(Buffer.from(s)).digest('hex')
  b2.recordApply(home, [
    { file: f1, bak: b1.bak, hashBefore: b1.hashBefore, hashAfter: h('A1\n') },
    { file: f2, bak: b2r.bak, hashBefore: b2r.hashBefore, hashAfter: h('B1\n') },
  ])
  // 破坏第二个备份
  fs.writeFileSync(b2r.bak, 'CORRUPT\n')
  const r = b2.revertRound(home, 0)
  assert.equal(r.ok, false)
  assert.equal(r.restored, 0, '预检失败时不能恢复任何文件')
  assert.equal(fs.readFileSync(f1, 'utf8'), 'A1\n', '第一个文件也不能被碰')
  assert.equal(fs.readFileSync(f2, 'utf8'), 'B1\n')
})

test('当前文件已漂移时 revertRound 拒绝覆盖，force 才允许', () => {
  const { home, target } = setup()
  const r1 = b2.backupBefore(home, target)
  fs.writeFileSync(target, 'PATCHED\n')
  b2.recordApply(home, [{ file: target, bak: r1.bak, hashBefore: r1.hashBefore, hashAfter: require$sha(fs.readFileSync(target)) }])
  // 之后又有合法改动
  fs.writeFileSync(target, 'LATER-EDIT\n')
  const r = b2.revertRound(home, 0)
  assert.equal(r.ok, false)
  assert.match(r.reason, /漂移/)
  assert.equal(fs.readFileSync(target, 'utf8'), 'LATER-EDIT\n')
  const forced = b2.revertRound(home, 0, { force: true })
  assert.equal(forced.ok, true)
  assert.equal(fs.readFileSync(target, 'utf8'), 'ORIGINAL\n')
})

test('drift 检测当前内容偏离 hashAfter', () => {
  const { home, target } = setup()
  const r1 = b2.backupBefore(home, target)
  fs.writeFileSync(target, 'PATCHED\n')
  b2.recordApply(home, [{ file: target, bak: r1.bak, hashBefore: r1.hashBefore, hashAfter: require$sha(fs.readFileSync(target)) }])
  assert.deepEqual(b2.drift(home), [])
  fs.writeFileSync(target, 'DRIFTED\n')
  assert.equal(b2.drift(home).length, 1)
})

// 测试内的小工具：用 node:crypto 算 sha256
function require$sha(buf) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return createHashSync(buf)
}
import { createHash } from 'node:crypto'
function createHashSync(buf) { return createHash('sha256').update(buf).digest('hex') }
