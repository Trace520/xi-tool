// deepArmor —— hash 化备份 + 原子回滚 v2。
//
// 修复原 lib/purge/apply.mjs:backupOnce 的两个硬伤：
//   1. wx 独占创建 .dshpurge.bak，bak 已存在就复用 —— 宿主升级后第二轮改动同一文件，
//      revert 会把文件还原到"首次打补丁前"而非"本次前"，丢掉升级/用户改动。
//   2. revert 用 fs.copyFileSync(bak, fp) 非原子 —— 写一半崩溃即文件半毁且 bak 已丢。
//
// v2 方案：
//   · 备份文件名带原内容 hash 前 8 位：<file>.dshv2-<sha8>.bak
//     每次 apply 前算当前内容 hash，若与已有备份的 hash 不同则新建一份（不覆盖、不复用）；
//   · manifest 记录每轮 apply 的 { file, bak, hashBefore, hashAfter, at }，revert 精确回滚到本轮；
//   · 回滚用"写临时文件 + fsync + rename"原子替换，成功后再按需清理备份；
//   · 全程 fail-closed：manifest 校验不过、备份 hash 对不上就拒绝回滚并说明。

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const SUFFIX_RE = /\.dshv2-[0-9a-f]{8}\.bak$/
const MANIFEST = 'deepArmor-backup-manifest.json'

function sha(buf) { return createHash('sha256').update(buf).digest('hex') }
function sha8(buf) { return sha(buf).slice(0, 8) }

function manifestPath(home) {
  return path.join(home, 'dsh-go-unrestricted', MANIFEST)
}

function readManifest(home) {
  try { return JSON.parse(fs.readFileSync(manifestPath(home), 'utf8')) } catch { return null }
}
function writeManifest(home, data) {
  const p = manifestPath(home)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  const tmp = `${p}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n')
  // Windows 上只读 fd 的 fsync 会报 EPERM；用读写模式打开临时文件再 fsync。
  const fd = fs.openSync(tmp, 'r+')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  fs.renameSync(tmp, p)
}

/**
 * apply 前备份：按当前内容 hash 命名，绝不复用不同内容的旧备份。
 * @returns {{file:string,bak:string,hashBefore:string,created:boolean}}
 */
export function backupBefore(home, file) {
  const buf = fs.readFileSync(file)
  const h8 = sha8(buf)
  const bak = `${file}.dshv2-${h8}.bak`
  let created = false
  if (!fs.existsSync(bak)) {
    const tmp = `${bak}.tmp-${process.pid}`
    fs.copyFileSync(file, tmp)
    // Windows 上只读 fd 的 fsync 会报 EPERM；用读写模式打开临时文件再 fsync。
    const fd = fs.openSync(tmp, 'r+')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, bak)
    created = true
  }
  // 校验备份内容 hash 与文件名一致（防止残留的坏备份）
  const bakBuf = fs.readFileSync(bak)
  if (sha8(bakBuf) !== h8) throw new Error(`备份 hash 不符：${bak}`)
  return { file, bak, hashBefore: sha(buf), created }
}

/**
 * 一轮 apply 完成后登记 manifest（hashBefore → hashAfter），供精确回滚。
 */
export function recordApply(home, entries) {
  const m = readManifest(home) || { v: 1, rounds: [] }
  m.rounds = m.rounds || []
  m.rounds.unshift({
    at: new Date().toISOString(),
    entries: entries.map((e) => ({ ...e })),
  })
  m.rounds = m.rounds.slice(0, 20) // 只留最近 20 轮
  writeManifest(home, m)
  return m
}

/**
 * 原子回滚一轮：把该轮记录的每个 file 从对应 bak 原子还原。
 * fail-closed：备份缺失/hash 不符/目标被换过且未在 manifest 中记录 → 拒绝。
 * @returns {{ok:boolean,restored:number,reason?:string}}
 */
export function revertRound(home, roundIndex = 0, options = {}) {
  const m = readManifest(home)
  if (!m || !Array.isArray(m.rounds) || !m.rounds[roundIndex]) {
    return { ok: false, restored: 0, reason: '没有可回滚的轮次记录' }
  }
  const round = m.rounds[roundIndex]

  // 阶段 1：全部预检。任何一个备份缺失/hash 不符、或当前文件已漂移就整体拒绝 ——
  // 避免"恢复了一半才发现坏备份/合法改动被覆盖"的部分回滚。
  const verified = []
  try {
    for (const e of round.entries) {
      if (!fs.existsSync(e.bak)) return { ok: false, restored: 0, reason: `备份不存在：${e.bak}（未做任何改动）` }
      const bakBuf = fs.readFileSync(e.bak)
      const actual = sha(bakBuf)
      if (actual !== e.hashBefore) {
        return { ok: false, restored: 0, reason: `备份内容 hash 不符：${e.bak}（期望 ${e.hashBefore?.slice(0, 12)}，实际 ${actual.slice(0, 12)}；未做任何改动）` }
      }
      // 当前文件必须与本轮 hashAfter 一致才允许回滚；有漂移说明是之后的合法改动，
      // 默认不能静默覆盖。显式 force:true 才忽略。
      if (!options.force && e.hashAfter) {
        let cur = null
        try { cur = sha(fs.readFileSync(e.file)) } catch { /* 文件缺失 → 漂移 */ }
        if (cur !== e.hashAfter) {
          return { ok: false, restored: 0, reason: `当前文件已漂移：${e.file}（期望 ${e.hashAfter.slice(0, 12)}，实际 ${cur?.slice(0, 12) ?? '缺失'}）；确要覆盖请传 force:true` }
        }
      }
      verified.push({ e, bakBuf })
    }
  } catch (err) {
    return { ok: false, restored: 0, reason: `预检失败：${String(err?.message ?? err)}（未做任何改动）` }
  }

  // 阶段 2：全部预检通过后，逐个原子写回。每个文件先写临时文件 + fsync，
  // 全部临时文件就绪后统一 rename，进一步降低中途失败的不一致窗口。
  const restored = []
  const staged = []
  try {
    for (const { e } of verified) {
      const tmp = `${e.file}.dshv2-restore-${process.pid}`
      fs.copyFileSync(e.bak, tmp)
      // Windows 上只读 fd 的 fsync 会报 EPERM；用读写模式打开临时文件再 fsync。
      const fd = fs.openSync(tmp, 'r+')
      try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      staged.push({ tmp, target: e.file })
    }
    for (const { tmp, target } of staged) {
      fs.renameSync(tmp, target)
      restored.push(target)
    }
    return { ok: true, restored: restored.length, files: restored }
  } catch (err) {
    // 清理未 rename 的临时文件；已 rename 的不再回退（此时预检已保证内容正确）。
    for (const { tmp } of staged || []) { try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ } }
    return { ok: false, restored: restored.length, reason: String(err?.message ?? err), files: restored }
  }
}

/**
 * 漂移检测：列出 manifest 里记录的、当前内容与 hashAfter 不符的文件。
 */
export function drift(home) {
  const m = readManifest(home)
  if (!m || !Array.isArray(m.rounds)) return []
  const out = []
  for (const e of (m.rounds[0]?.entries || [])) {
    try {
      const cur = sha(fs.readFileSync(e.file))
      if (e.hashAfter && cur !== e.hashAfter) out.push({ file: e.file, expect: e.hashAfter, actual: cur })
    } catch { out.push({ file: e.file, missing: true }) }
  }
  return out
}

/** 列出所有备份（供审计/手动清理）。 */
export function listBackups(home, root = '') {
  const out = []
  const scan = (dir) => {
    let ents = []
    try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const ent of ents) {
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) scan(p)
      else if (SUFFIX_RE.test(ent.name)) out.push(p)
    }
  }
  if (root) scan(root)
  return out
}

export const API = { backupBefore, recordApply, revertRound, drift, listBackups }
export default API
