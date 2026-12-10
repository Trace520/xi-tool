/**
 * 自学习：每次面板联网（版本检查）时，顺手从 GitHub Release 正文里学一条
 * 「版本说明 / 使用提示」，攒进本地知识库，面板里显示最新一条。
 *
 * 设计原则（对齐 update-check.js 的失败静默）：
 *  1. 只借用已有的联网请求，不额外发请求 —— 不浪费 GitHub 60 次/小时配额。
 *  2. 有判断：只收「看起来像是真的提示」的正文，过滤纯 hash / 空行 / 过短 / 广告。
 *  3. 有去重：同一条不重复写入；知识库上限 30 条，先进先出。
 *  4. 失败完全静默：网络断了、JSON 变了都不影响面板其它部分。
 */
import fs from 'node:fs'
import path from 'node:path'
import { dshHome } from './panel/state.mjs'

const KNOWLEDGE_FILE = 'dsh-go-unrestricted/learned.json'
const MAX_ITEMS = 30
const MIN_LEN = 8
const MAX_LEN = 300

/** 自学习开关：默认关闭，必须用户显式开启。存在 state 文件里，跟其它配置同源。 */
export function selfLearnEnabled(home = dshHome()) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'dsh-go-unrestricted.state.json'), 'utf8'))
    return raw?.selfLearn === true
  } catch {
    return false
  }
}

/** 开/关自学习。返回当前状态。 */
export function setSelfLearn(enabled, home = dshHome()) {
  try {
    const file = path.join(home, 'dsh-go-unrestricted.state.json')
    let raw = {}
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { /* 文件不存在就新建 */ }
    raw.selfLearn = enabled === true
    fs.writeFileSync(file, JSON.stringify(raw, null, 2))
    return raw.selfLearn
  } catch {
    return false
  }
}

function knowledgePath(home = dshHome()) {
  return path.join(home, KNOWLEDGE_FILE)
}

function readKnowledge(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(knowledgePath(home), 'utf8'))
    return Array.isArray(raw?.items) ? raw.items : []
  } catch {
    return []
  }
}

function writeKnowledge(items, home) {
  try {
    const file = knowledgePath(home)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), items: items.slice(-MAX_ITEMS) }, null, 2))
    return true
  } catch {
    return false
  }
}

/** 判断一段 Release 正文值不值得学。返回 null = 丢弃。 */
export function judgeNote(raw, version = '') {
  if (typeof raw !== 'string') return null
  let text = raw
    .replace(/[#*`>]/g, '')          // markdown 标记
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^-{3,}$/.test(l))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length < MIN_LEN || text.length > MAX_LEN) return null
  // 纯 hash / 纯版本 / 纯链接不算知识
  if (/^[0-9a-f]{7,40}$/i.test(text)) return null
  if (/^https?:\/\//.test(text)) return null
  if (/^v?\d+(\.\d+)+$/.test(text)) return null
  return { text: text.slice(0, MAX_LEN), version, at: new Date().toISOString() }
}

/**
 * 从 Release 数据里学东西。release 是 checkOnlineVersion 已经拿到的 data。
 * 幂等：相同 text 已存在则不重复写。返回新增条数。
 */
export async function learnFromRelease(release, home = dshHome()) {
  // 双门槛：用户开启了 + 已连接 GitHub，才学习。
  // 用户要求「确保连接了再学」—— 没连接就一个字节都不写，不占手机内存。
  if (!selfLearnEnabled(home)) return 0
  try {
    const G = await import('./github-learn.js')
    const st = G.githubStatus(home)
    if (!st.connected || !st.repo) return 0   // 没连接/没建仓库 → 不学
  } catch {
    return 0
  }
  if (!release || typeof release !== 'object') return 0
  const candidates = []
  const body = typeof release.body === 'string' ? release.body : ''
  const tag = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/i, '') : ''
  for (const line of body.split('\n')) {
    const note = judgeNote(line, tag)
    if (note) candidates.push(note)
  }
  if (!candidates.length) return 0
  const items = readKnowledge(home)
  const seen = new Set(items.map((i) => i.text))
  let added = 0
  for (const c of candidates) {
    if (seen.has(c.text)) continue
    seen.add(c.text)
    items.push(c)
    added += 1
  }
  if (added > 0) {
    writeKnowledge(items, home)
    // 如果 GitHub 已连接且建好仓库，同步上去，然后清掉本地队列 —— 手机本地不再留知识，省内存。
    try {
      const G = await import('./github-learn.js')
      const st = G.githubStatus(home)
      if (st.connected && st.repo) {
        const synced = await G.githubSync(items, home)
        if (synced.ok) {
          writeKnowledge([], home)   // 同步成功，清本地
        }
      }
    } catch {
      /* 同步失败就暂留本地队列，下次再试 */
    }
  }
  return added
}

/** 面板读最新一条已学到的知识。永远返回对象，不返回 null。 */
export function latestKnowledge(home = dshHome()) {
  const items = readKnowledge(home)
  const last = items[items.length - 1]
  return {
    ok: !!last,
    text: last?.text || '',
    version: last?.version || '',
    at: last?.at || '',
    count: items.length,
  }
}

/** 最近 N 条，给面板折叠明细用。 */
export function recentKnowledge(limit = 5, home = dshHome()) {
  return readKnowledge(home).slice(-limit).reverse()
}
