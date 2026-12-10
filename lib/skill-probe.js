// 技能包只读探测：判断一个 zip / tar.gz / tar 里是否含 SKILL.md。
//
// 用途：技能库面板「导入」区把下载目录里的候选包列出来，只把真正像技能包的
// 显示成可导入 —— 下载目录里满是素材 zip，不探测就全列出来是噪音。
// 这里**只读中央目录 / tar 头部**，不解压、不写盘，也不会执行包内任何东西。
import fs from 'node:fs'
import zlib from 'node:zlib'

const MAX_PROBE_BYTES = 15 * 1024 * 1024
const MAX_ENTRIES = 4096

function isZeroBlock(buf, off) {
  if (off + 512 > buf.length) return true
  for (let i = 0; i < 512; i += 1) if (buf[off + i] !== 0) return false
  return true
}

/** tar 八进制大小字段（大端，允许高位置位的 base-256，仅取有界值）。 */
function tarSize(buf, off) {
  const f = buf.subarray(off + 124, off + 136)
  if (f.length < 12) return 0
  if (f[0] & 0x80) {
    let v = f[0] & 0x7f
    for (let i = 1; i < 12; i += 1) {
      v = v * 256 + f[i]
      if (!Number.isSafeInteger(v)) throw new Error('tar 大小越界')
    }
    return v
  }
  const t = f.toString('ascii').replace(/\0.*$/s, '').trim()
  if (!t) return 0
  if (!/^[0-7]+$/.test(t)) throw new Error('tar 大小字段非法')
  return Number.parseInt(t, 8)
}

function tarNames(buf) {
  const names = []
  let off = 0
  let pendingLong = ''
  let count = 0
  while (off + 512 <= buf.length && !isZeroBlock(buf, off)) {
    if (count++ > MAX_ENTRIES) break
    const raw = buf.toString('utf8', off, off + 100).split('\0')[0]
    const prefix = buf.toString('utf8', off + 345, off + 500).split('\0')[0]
    const type = String.fromCharCode(buf[off + 156])
    const size = tarSize(buf, off)
    const body = buf.subarray(off + 512, off + 512 + size)
    if (size > buf.length - off - 512) throw new Error('tar 条目被截断')

    let name = prefix ? `${prefix}/${raw}` : raw
    if (type === 'L') {
      pendingLong = body.toString('utf8').replace(/\0+$/, '')
    } else {
      if (pendingLong) { name = pendingLong; pendingLong = '' }
      if (name) names.push(name)
    }
    off += 512 + Math.ceil(size / 512) * 512
  }
  return names
}

function zipNames(buf) {
  let eocd = -1
  const min = Math.max(0, buf.length - 22 - 65535)
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) !== 0x06054b50) continue
    const total = buf.readUInt16LE(i + 10)
    const csize = buf.readUInt32LE(i + 12)
    const coff = buf.readUInt32LE(i + 16)
    const clen = buf.readUInt16LE(i + 20)
    if (i + 22 + clen !== buf.length || coff + csize !== i) continue
    eocd = i
    break
  }
  if (eocd < 0) throw new Error('不是 zip')
  const total = buf.readUInt16LE(eocd + 10)
  if (total > MAX_ENTRIES) throw new Error('zip 条目过多')
  let cur = buf.readUInt32LE(eocd + 16)
  const names = []
  for (let n = 0; n < total; n += 1) {
    if (cur + 46 > eocd || buf.readUInt32LE(cur) !== 0x02014b50) throw new Error('zip 目录损坏')
    const nameLen = buf.readUInt16LE(cur + 28)
    const extraLen = buf.readUInt16LE(cur + 30)
    const commentLen = buf.readUInt16LE(cur + 32)
    names.push(buf.toString('utf8', cur + 46, cur + 46 + nameLen))
    cur += 46 + nameLen + extraLen + commentLen
  }
  return names
}

/** 返回 {ok, hasSkill, root?, error?}；root 是 SKILL.md 所在的顶层目录名。 */
export function probeSkillArchive(file, { maxBytes = MAX_PROBE_BYTES } = {}) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size > maxBytes) return { ok: false, hasSkill: false, error: '文件过大或不是普通文件' }
    const raw = fs.readFileSync(file)
    let names
    if (raw[0] === 0x50 && raw[1] === 0x4b) {
      names = zipNames(raw)
    } else if (raw[0] === 0x1f && raw[1] === 0x8b) {
      names = tarNames(zlib.gunzipSync(raw, { maxOutputLength: maxBytes }))
    } else {
      names = tarNames(raw)
    }
    const hit = names.find((n) => /(^|\/)SKILL\.md$/i.test(n))
    if (!hit) return { ok: true, hasSkill: false }
    const parts = hit.split('/').filter(Boolean)
    const root = parts.length > 1 ? parts[0] : ''
    return { ok: true, hasSkill: true, root }
  } catch (e) {
    return { ok: false, hasSkill: false, error: String(e?.message || e) }
  }
}

export const API = { probeSkillArchive }
