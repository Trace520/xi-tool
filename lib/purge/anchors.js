// 本地重锚覆盖（anchor overrides）。
//
// 问题：宿主升级会把补丁要匹配的原文改掉，锚点对不上 → 补丁判 drifted，
// 只能等插件作者更新。社区版 dsh-purge 的做法是给用户一个"就地重锚"的入口：
// 把某条补丁的某个 pattern 换成"从当前宿主里取出来的真实片段"，不改插件源码。
//
// 存储：$DSH_HOME/dsh-go-unrestricted/anchors.json
//   { "40": { "0": { "pattern": "...", "at": "...", "host": "0.2.2-rc.1" } } }
//
// 与社区版 anchors.js 的区别：我们数据目录用 dsh-go-unrestricted（不抢它的 dsh-purge），
// 字段名与叠加速度保持一致，方便两边互相参照。
import fs from 'node:fs'
import path from 'node:path'
import { resolveDshHome } from './targets.mjs'

export const OVERRIDES_FILE = 'anchors.json'

/** 覆盖文件路径。 */
export function overridesPath(home = resolveDshHome()) {
  if (!home) return ''
  return path.join(home, 'dsh-go-unrestricted', OVERRIDES_FILE)
}

/** 读全部覆盖；坏文件当作空（重锚数据损坏不该拦住补丁流程）。 */
export function readOverrides(home = resolveDshHome()) {
  const fp = overridesPath(home)
  if (!fp) return {}
  try {
    const data = JSON.parse(fs.readFileSync(fp, 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

/**
 * 写一条覆盖。
 * @param {string} home
 * @param {number|string} patchId
 * @param {number} index replacements 下标
 * @param {string} pattern 新 pattern
 * @param {object} extra 附加信息（host 版本等）
 */
export function writeOverride(home, patchId, index, pattern, extra = {}) {
  const fp = overridesPath(home)
  if (!fp) throw new Error('未定位 DSH 数据目录，无法写重锚覆盖')
  if (typeof pattern !== 'string' || !pattern.trim()) throw new Error('pattern 不能为空')
  const all = readOverrides(home)
  const key = String(patchId)
  const idx = String(Number(index))
  if (!Number.isInteger(Number(idx)) || Number(idx) < 0) throw new Error('index 必须是非负整数')
  all[key] = all[key] || {}
  all[key][idx] = { pattern, at: new Date().toISOString(), ...extra }
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 })
  fs.writeFileSync(fp, JSON.stringify(all, null, 2), { mode: 0o600 })
  return all
}

/** 清一条覆盖；不传 index 就清整条补丁的全部覆盖。 */
export function clearOverride(home, patchId, index) {
  const all = readOverrides(home)
  const key = String(patchId)
  if (!all[key]) return all
  if (index === undefined) delete all[key]
  else delete all[key][String(Number(index))]
  if (all[key] && Object.keys(all[key]).length === 0) delete all[key]
  const fp = overridesPath(home)
  if (fp) {
    try { fs.writeFileSync(fp, JSON.stringify(all, null, 2), { mode: 0o600 }) } catch { /* 只读家目录 */ }
  }
  return all
}

/**
 * 把覆盖叠到一条补丁的 replacements 上（不改原对象）。
 * 返回带 `overridden: true` 标记的新对象，便于自检区分"改过的"。
 */
export function applyOverrides(patch, overrides) {
  if (!patch) return patch
  const all = overrides || {}
  const mine = all[String(patch.id)]
  if (!mine) return patch
  const list = Array.isArray(patch.replacements) ? patch.replacements.slice() : []
  if (!list.length) return patch
  let changed = false
  for (const [index, entry] of Object.entries(mine)) {
    const i = Number(index)
    if (!Number.isInteger(i) || i < 0 || i >= list.length) continue
    if (!entry || typeof entry.pattern !== 'string' || !entry.pattern) continue
    list[i] = { ...list[i], pattern: entry.pattern }
    changed = true
  }
  if (!changed) return patch
  return { ...patch, replacements: list, overridden: true }
}

/** 把覆盖应用到整张补丁表。 */
export function applyAllOverrides(patches, overrides) {
  if (!Array.isArray(patches)) return patches
  const all = overrides || readOverrides()
  if (!all || !Object.keys(all).length) return patches
  return patches.map((p) => applyOverrides(p, all))
}

export const API = {
  OVERRIDES_FILE, overridesPath, readOverrides,
  writeOverride, clearOverride, applyOverrides, applyAllOverrides,
}
export default API
