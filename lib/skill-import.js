// 技能包安全导入（从 dsh-purge-community 移植，纯 Node）。
// 把 tar/tar.gz/zip 技能包解压到 $DSH_HOME/skills/<name>/，面板会立刻扫到。
// 安全：防路径穿越、拒链接、解压体积/条目数限额、名字白名单。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { gunzipSync } from 'node:zlib'
import { extractSkillTar } from './tar-import.js'
import { extractZipBuffer } from './zip-extract.js'

const MAX_UNPACKED_BYTES = 50 * 1024 * 1024
const MAX_IMPORT_FILES = 2000
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function validSkillName(name) {
  return typeof name === 'string' && SKILL_NAME_RE.test(name) && !name.includes('..')
}

export function skillsDir(home) {
  return path.join(home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'skills')
}

function extractArchive(bytes, filename, destination) {
  const limits = { maxBytes: MAX_UNPACKED_BYTES, maxEntries: MAX_IMPORT_FILES }
  if (/\.zip$/i.test(filename) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    extractZipBuffer(bytes, destination, { ...limits, verifyCrc: true })
  } else if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const tar = gunzipSync(bytes, { maxOutputLength: MAX_UNPACKED_BYTES })
    extractSkillTar(tar, destination, limits)
  } else {
    extractSkillTar(bytes, destination, limits)
  }
}

/** 找解压后真正的技能根：优先含 SKILL.md 的那层（兼容包一层目录）。 */
function findSkillRoot(dir, depth = 0) {
  if (depth > 3) return null
  try {
    if (fs.existsSync(path.join(dir, 'SKILL.md'))) return dir
    const subs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory())
    if (subs.length === 1) return findSkillRoot(path.join(dir, subs[0].name), depth + 1)
  } catch {}
  return null
}

/**
 * 导入技能包。
 * @param {string} archivePath 本地 tar/tar.gz/zip 路径
 * @param {string} name 目标技能名（合法标识符）
 * @param {object} opts { home, force }
 */
export function importSkill(archivePath, name, opts = {}) {
  if (!validSkillName(name)) throw new Error(`技能名不合法：${name}（只允许字母数字._-，最长64）`)
  const home = opts.home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const root = skillsDir(home)
  const dest = path.join(root, name)
  const tmp = path.join(root, `.${name}.import-${process.pid}`)
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })

  try {
    // 先准备到临时目录，校验有 SKILL.md 再就位，避免半成品。
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 })
    const st = fs.statSync(archivePath)
    if (st.isDirectory()) {
      // 目录输入：直接复制技能目录（仓库里 skills-public/<name>/ 就是这种形态）。
      fs.cpSync(archivePath, tmp, { recursive: true, dereference: true })
    } else {
      const bytes = fs.readFileSync(archivePath)
      if (!bytes.length) throw new Error('技能包是空的')
      extractArchive(bytes, path.basename(archivePath), tmp)
    }
    const skillRoot = findSkillRoot(tmp)
    if (!skillRoot) throw new Error('技能包里找不到 SKILL.md，拒绝导入')

    // 覆盖前留备份
    if (fs.existsSync(dest)) {
      if (!opts.force) throw new Error(`技能 ${name} 已存在；要覆盖请加 --force`)
      const bak = `${dest}.bak-${Date.now()}`
      fs.renameSync(dest, bak)
    }
    fs.renameSync(skillRoot, dest)
    // skillRoot 可能是 tmp 的子目录（包外层带一层），就位后 tmp 可能残留空壳，
    // 清掉它，避免面板把 .xxx.import-pid 当成一条技能。
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
    return { ok: true, name, path: dest, note: '已导入，技能库面板会立即列出' }
  } catch (e) {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
    throw e
  }
}

export const API = { importSkill, validSkillName, skillsDir }
