/**
 * 自学习的 GitHub 后端：把学到的知识存到用户自己的 GitHub 私有仓库，
 * 不再占手机本地内存（原来存 learned.json）。
 *
 * 流程（全部需要用户显式操作）：
 *   1. 用户粘贴 Personal Access Token → 存本地 state（只存 token，不存知识）
 *   2. githubConnect() 校验 token，拿用户名 → 显示「已连接」
 *   3. 用户确认后才 githubCreateRepo() 创建私有仓库 xi-learn
 *   4. 每次 learnFromRelease 学到新东西 → githubSync() 把知识写进仓库 README.md
 *
 * 失败静默：网络断、token 失效都不影响面板其它部分。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { dshHome } from './panel/state.mjs'

const REPO_NAME = 'xi-learn'
const API = 'https://api.github.com'
const TIMEOUT_MS = 8000
const STATE_FILE = 'dsh-go-unrestricted.state.json'

function statePath(home = dshHome()) {
  return path.join(home, STATE_FILE)
}

function readState(home) {
  try { return JSON.parse(fs.readFileSync(statePath(home), 'utf8')) || {} } catch { return {} }
}

function writeState(patch, home) {
  try {
    const cur = readState(home)
    fs.writeFileSync(statePath(home), JSON.stringify({ ...cur, ...patch }, null, 2))
    return true
  } catch { return false }
}

// token 来源优先级：环境变量 > 手动存的 state > gh CLI 凭据。
// gh CLI 用设备码登录（gh auth login），用户登一次就不用手搓/粘贴 token。
let ghTokenCache = { at: 0, token: '' }
function ghCliToken() {
  const now = Date.now()
  if (now - ghTokenCache.at < 5 * 60 * 1000) return ghTokenCache.token
  let token = ''
  try {
    token = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    /* 没装 gh / 没登录 → 空 */
  }
  ghTokenCache = { at: now, token }
  return token
}

/** 统一取 token：环境变量 > state 手动存的 > gh CLI 凭据。 */
export function resolveToken(home = dshHome()) {
  const env = String(process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim()
  if (env) return env
  const stored = String(readState(home).githubToken || '').trim()
  if (stored) return stored
  return ghCliToken()
}

/** 强制刷新 gh 缓存（登录/登出后调用）。 */
export function refreshTokenSource() {
  ghTokenCache = { at: 0, token: '' }
}

/** 存/取 token（只存本地 state，不上传）。 */
export function setToken(token, home = dshHome()) {
  const t = String(token || '').trim()
  if (!t) { writeState({ githubToken: '', githubUser: '', githubRepo: '' }, home); return false }
  return writeState({ githubToken: t }, home)
}
export function hasToken(home = dshHome()) {
  return !!resolveToken(home)
}
/** 脱敏显示 token（只露尾 4 位），面板上不显示完整 token。 */
export function maskedToken(home = dshHome()) {
  const t = resolveToken(home) || ''
  return t ? `${'*'.repeat(Math.max(0, t.length - 4))}${t.slice(-4)}` : ''
}

/** 面板/报告里绝不能出现完整 token，这里统一脱敏。 */
export function redact(text, home = dshHome()) {
  const t = resolveToken(home)
  if (!t || typeof text !== 'string') return text
  return text.split(t).join('<REDACTED>')
}

/** 当前锁定的仓库（创建时写死，之后只用这一个）。格式 owner/repo。 */
export function lockedRepo(home = dshHome()) {
  const st = readState(home)
  // 优先用 state 里锁定的；没有就用 用户/REPO_NAME 推算
  if (st.githubRepo) return String(st.githubRepo)
  if (st.githubUser) return `${st.githubUser}/${REPO_NAME}`
  return ''
}

/**
 * 硬约束：所有写操作前校验目标仓库必须等于锁定仓库。
 * 防止 token 换用户 / 误传 owner 时写到别的仓库去。
 */
function assertLockedRepo(target, home) {
  const locked = lockedRepo(home)
  if (!locked) throw new Error('仓库未锁定：请先连接并创建仓库')
  if (target !== locked) throw new Error(`拒绝操作：只允许写入锁定仓库 ${locked}，目标却是 ${target}`)
  return true
}

async function ghFetch(url, options = {}) {
  const home = options.home || dshHome()
  const token = resolveToken(home)
  if (!token) throw new Error('未连接 GitHub：先 gh auth login，或设 GH_TOKEN，或用 learn-token 粘贴')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(`${API}${url}`, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2026-03-10',
        'User-Agent': 'dsh-go-unrestricted',
        ...(options.headers || {}),
      },
    })
    const scopes = res.headers.get?.('x-oauth-scopes') || ''
    const text = await res.text()
    let data = null
    try { data = JSON.parse(text) } catch { data = text }
    return { ok: res.ok, status: res.status, data, scopes }
  } finally {
    clearTimeout(timer)
  }
}

/** 校验 token，拿用户名与 scope。成功才把 username 存下来。 */
export async function githubConnect(home = dshHome()) {
  try {
    const r = await ghFetch('/user', { home })
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}：${r.data?.message || 'token 无效'}`, user: '', scopes: r.scopes }
    const user = String(r.data?.login || '')
    writeState({ githubUser: user }, home)
    return { ok: true, user, scopes: r.scopes, error: '' }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e), user: '', scopes: '' }
  }
}

/** 检查 token 有没有 repo 权限（创建私有仓库必须）。 */
export function hasRepoScope(scopes) {
  const s = String(scopes || '').toLowerCase().split(',').map((x) => x.trim())
  return s.includes('repo') || s.includes('public_repo')
}

/** 查询仓库是否已存在。 */
export async function githubRepoExists(home = dshHome()) {
  const user = readState(home).githubUser
  if (!user) return false
  try {
    assertLockedRepo(`${user}/${REPO_NAME}`, home)
    const r = await ghFetch(`/repos/${user}/${REPO_NAME}`, { home })
    return r.ok
  } catch { return false }
}

/** 创建私有仓库。需 repo scope。 */
export async function githubCreateRepo(home = dshHome()) {
  const user = readState(home).githubUser
  if (!user) return { ok: false, error: '请先连接 GitHub' }
  try {
    const r = await ghFetch('/user/repos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: REPO_NAME,
        private: true,
        description: 'dsh-go-unrestricted 自学习笔记（由 xi工具 自动写入）',
        auto_init: true,
      }),
      home,
    })
    if (!r.ok && r.status !== 422) return { ok: false, error: `HTTP ${r.status}：${r.data?.message || '创建失败'}` }
    // 422 多半是"仓库已存在"，当成成功
    writeState({ githubRepo: `${user}/${REPO_NAME}` }, home)
    return { ok: true, repo: `${user}/${REPO_NAME}`, error: '' }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

/** 把知识同步到仓库的 LEARNINGS.md。先读 sha（有则更新，无则创建）。 */
export async function githubSync(notes, home = dshHome()) {
  const user = readState(home).githubUser
  if (!user) return { ok: false, error: '未连接' }
  if (!Array.isArray(notes) || !notes.length) return { ok: true, note: '无新内容', skipped: true }
  const target = `${user}/${REPO_NAME}`
  try { assertLockedRepo(target, home) } catch (e) { return { ok: false, error: String(e?.message ?? e) } }

  const lines = ['# xi工具 自学习笔记', '', '由 xi工具 自动学习官方 Release 提示生成。', '']
  for (const n of notes.slice(-30).reverse()) {
    lines.push(`- ${n.text}${n.version ? `（来自 v${n.version}）` : ''}`)
  }
  const content = Buffer.from(lines.join('\n') + '\n', 'utf8').toString('base64')

  let sha = ''
  try {
    const get = await ghFetch(`/repos/${user}/${REPO_NAME}/contents/LEARNINGS.md`, { home })
    if (get.ok && get.data?.sha) sha = get.data.sha
  } catch { /* 文件不存在就新建 */ }

  const body = { message: `chore: 更新自学习笔记 ${new Date().toISOString().slice(0, 10)}`, content }
  if (sha) body.sha = sha
  try {
    const r = await ghFetch(`/repos/${user}/${REPO_NAME}/contents/LEARNINGS.md`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      home,
    })
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}：${r.data?.message || '写入失败'}` }
    return { ok: true, repo: `${user}/${REPO_NAME}`, url: r.data?.content?.html_url || '', error: '' }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

/** 面板读连接状态，永不返回 null。 */
export function githubStatus(home = dshHome()) {
  const st = readState(home)
  const token = resolveToken(home)
  let source = '无'
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) source = '环境变量'
  else if (st.githubToken) source = '手动粘贴'
  else if (token) source = 'gh CLI'
  return {
    connected: !!st.githubUser,
    user: st.githubUser || '',
    repo: lockedRepo(home),
    tokenMasked: token ? `${'*'.repeat(Math.max(0, token.length - 4))}${token.slice(-4)}` : '',
    hasToken: !!token,
    source,
  }
}
