// deepArmor —— 抗篡改授权链 v2。
//
// 修复原 lib/consent.js 被审计出的四个硬伤：
//   1. verifyChain 从不校验 anchor.anchorHash —— 篡改末条重算哈希即可洗白
//   2. writeAnchor 写失败被吞 —— anchor 丢失后链退化为无锚
//   3. appendEvent 不先验链就追加 —— 断链后一次正常记录即覆盖证据
//   4. inheritIfNeeded 可传 level 3 且 purge 后可再继承 —— 绕过短语拿 L3
//
// 设计原则（fail-closed）：任何无法证明完整的状态都当作"不可信"，拒绝写、要求重新授权，
// 而不是"忽略异常继续"。与 v1 的"永不抛、吞错继续"相反 —— 授权链是安全件，宁可停。
//
// 存储与 v1 同目录同文件（consent.jsonl / consent.anchor），记录格式兼容，
// 但 v2 校验更严；v1 写出的合法链 v2 能读，v1 篡改过的链 v2 会拒绝。

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import {
  LEVELS, ACK_PHRASES, DATA_DIR_NAME, CONSENT_FILE, ANCHOR_FILE,
  INSTALL_ID_FILE, SCHEMA_VERSION,
} from '../lib/consent.js'

// anchor 用独立版本号 v2：账本 entry 仍是 v1（格式兼容），但 anchor 的哈希算法已变，
// 必须用不同 v 让 verifyChain 拒绝旧 v1 算法写出的 anchor（否则可被公开算法洗白）。
const ANCHOR_V = 2

// 不复用原库的 consentDir()：它内部 dshHome() 让 env.DSH_HOME 覆盖显式 home，
// 导致传入测试临时目录时仍写进真实家目录（危险）。v2 强制用传入的 home。
function v2Home(home) {
  if (typeof home === 'string' && home) return home
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}
const v2Dir = (home) => path.join(v2Home(home), DATA_DIR_NAME)
const ledgerPath = (home) => path.join(v2Dir(home), CONSENT_FILE)
const anchorPath = (home) => path.join(v2Dir(home), ANCHOR_FILE)

function sha256(s) { return createHash('sha256').update(s).digest('hex') }
/** 本地安装标识：强制用传入 home，不读 env 覆盖（与原库隔离）。 */
function installationId(home) {
  const f = path.join(v2Dir(home), INSTALL_ID_FILE)
  try {
    const cur = fs.readFileSync(f, 'utf8').trim()
    if (/^[0-9a-f]{32}$/.test(cur)) return cur
  } catch { /* 首次 */ }
  const id = randomBytes(16).toString('hex')
  try { fs.mkdirSync(v2Dir(home), { recursive: true }); fs.writeFileSync(f, id + '\n', { mode: 0o600 }) } catch { /* ignore */ }
  return id
}
function canon(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj)
  if (Array.isArray(obj)) return `[${obj.map((v) => canon(v === undefined ? null : v)).join(',')}]`
  // 与 JSON.stringify 行为对齐：跳过 undefined 字段，否则写盘后读回的 entry
  // 与哈希时的对象不一致，verifyChain 会误判"内容被修改"。
  return `{${Object.keys(obj).sort().filter((k) => obj[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon(obj[k])}`).join(',')}}`
}
function entryHash(e) {
  const { hash, ...rest } = e
  return sha256(canon(rest))
}
/** anchor 自校验哈希：把 purge 元字段也纳入，防止单独改 purgeFrom 洗白删除痕迹。 */
function anchorHash(a) {
  const core = { v: a.v, count: a.count, lastHash: a.lastHash, lastSeq: a.lastSeq }
  if (a.purgedFrom !== undefined) core.purgedFrom = a.purgedFrom
  if (a.purgedCount !== undefined) core.purgedCount = a.purgedCount
  return sha256(canon(core))
}
/**
 * 把 v1 写出的 anchor 显式升级到 v2 算法。
 * 前置条件：哈希链本身逐条完整（seq/prev/hash 都对），否则拒绝迁移（fail-closed）。
 * 只重写 anchor，不动账本正文；purge 痕迹字段原样保留并纳入新的 anchorHash。
 */
export function migrateAnchorV2(home) {
  const list = readLedger(home)
  const a = readAnchor(home)
  if (!a) return { ok: false, error: '没有 anchor 可迁移' }
  if (a.v === ANCHOR_V && a.anchorHash === anchorHash(a)) {
    return { ok: true, skipped: true, note: '已是 v2 anchor' }
  }
  // 逐条验链（不依赖 anchor，避免用旧 anchor 给自己背书）
  if (!list.length) {
    if (a.count > 0 && a.purgedFrom === undefined) return { ok: false, error: '空账本但 anchor 声称有记录，拒绝迁移' }
  } else {
    for (let i = 0; i < list.length; i++) {
      const e = list[i]
      if (e.__corrupt || e.seq !== i + 1) return { ok: false, error: `账本第 ${i + 1} 条损坏，拒绝迁移` }
      const expectPrev = i === 0 ? null : list[i - 1].hash
      if ((e.prev ?? null) !== expectPrev || entryHash(e) !== e.hash) {
        return { ok: false, error: `账本第 ${i + 1} 条哈希/prev 不符，拒绝迁移` }
      }
    }
    const last = list[list.length - 1]
    if (a.lastHash !== last.hash || a.count !== list.length) {
      return { ok: false, error: '旧 anchor 与账本末条/条数不符，拒绝迁移' }
    }
  }
  try {
    const next = { ...a, v: ANCHOR_V }
    next.anchorHash = anchorHash(next)
    const tmp = `${anchorPath(home)}.mig-${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, anchorPath(home))
    return { ok: true, migrated: true, count: list.length }
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) }
  }
}

function readLedger(home) {
  try {
    return fs.readFileSync(ledgerPath(home), 'utf8').split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line) } catch { return { __corrupt: true, raw: line.slice(0, 80) } }
    })
  } catch { return [] }
}
function readAnchor(home) {
  try { return JSON.parse(fs.readFileSync(anchorPath(home), 'utf8')) } catch { return null }
}

/**
 * 写 anchor —— 失败即抛（fail-closed），并保留 purge 痕迹字段。
 */
function writeAnchor(home, entry, count, prevAnchor = null) {
  const a = {
    v: ANCHOR_V,
    count,
    lastHash: entry.hash,
    lastSeq: entry.seq,
    updatedAt: new Date().toISOString(),
  }
  // purge 痕迹不可被后续 writeAnchor 抹掉
  if (prevAnchor?.purgedFrom !== undefined) {
    a.purgedFrom = prevAnchor.purgedFrom
    a.purgedCount = prevAnchor.purgedCount
    if (prevAnchor.purgedAt !== undefined) a.purgedAt = prevAnchor.purgedAt
  }
  a.anchorHash = anchorHash(a)
  fs.mkdirSync(v2Dir(home), { recursive: true })
  const tmp = `${anchorPath(home)}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(a, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, anchorPath(home)) // 原子替换
  return a
}

/**
 * 全量校验：哈希链 + anchor 一致性 + anchorHash 自校验。
 * @returns {{ok:boolean,count:number,empty?:boolean,brokenAt?:number,reason?:string,anchor?:object}}
 */
export function verifyChain(home) {
  const list = readLedger(home)
  if (!list.length) {
    const a = readAnchor(home)
    // 空账本但有 anchor 且声称非 purge —— 可疑（记录被删光）
    if (a && a.count > 0 && a.purgedFrom === undefined) {
      return { ok: false, count: 0, reason: '账本为空但 anchor 仍声称有记录（疑似整体删除）' }
    }
    return { ok: true, count: 0, empty: true, anchor: a }
  }
  for (let i = 0; i < list.length; i++) {
    const e = list[i]
    if (e.__corrupt) return { ok: false, count: list.length, brokenAt: i + 1, reason: 'JSON 解析失败' }
    if (e.seq !== i + 1) return { ok: false, count: list.length, brokenAt: i + 1, reason: `序号不连续（期望 ${i + 1}，实际 ${e.seq}）` }
    const expectPrev = i === 0 ? null : list[i - 1].hash
    if ((e.prev ?? null) !== expectPrev) return { ok: false, count: list.length, brokenAt: i + 1, reason: 'prev 指针不匹配' }
    if (entryHash(e) !== e.hash) return { ok: false, count: list.length, brokenAt: i + 1, reason: '内容被修改，哈希不符' }
  }
  const a = readAnchor(home)
  // fail-closed：有账本却无 anchor，或 anchor 缺核心字段 —— 一律不可信。
  // 不能像 v1 那样用 `if (a.xxx)` 守卫跳过：空 {} 的 anchor 会被当成"没有约束"而放行。
  if (!a) return { ok: false, count: list.length, reason: 'anchor 缺失（fail-closed：拒绝认可无锚链）' }
  if (typeof a.count !== 'number' || typeof a.lastHash !== 'string' || typeof a.anchorHash !== 'string') {
    return { ok: false, count: list.length, reason: 'anchor 缺少核心字段（count/lastHash/anchorHash），拒绝认可' }
  }
  // 只认 v2 算法。绝不接受 v1 的公开算法 —— 否则攻击者 purge 后删掉痕迹字段、
  // 用无密钥的 sha256(canon({count:0,lastHash:null,lastSeq:0})) 重算 anchorHash 即可洗白，
  // 让 inheritIfNeeded 不再拦截。旧链须经 migrateAnchorV2() 显式升级，不在这里隐式放行。
  if (a.v !== ANCHOR_V) {
    return { ok: false, count: list.length, reason: `anchor 版本不符（${a.v} ≠ ${ANCHOR_V}），请跑 migrateAnchorV2 升级` }
  }
  if (a.anchorHash !== anchorHash(a)) {
    return { ok: false, count: list.length, reason: 'anchor 自校验失败（anchor 被单独篡改）' }
  }
  const last = list[list.length - 1]
  if (a.lastHash !== last.hash) {
    return { ok: false, count: list.length, brokenAt: list.length, reason: '与 anchor 末条哈希不符（记录被截断或替换）' }
  }
  if (a.count !== list.length) {
    return { ok: false, count: list.length, brokenAt: list.length, reason: `与 anchor 条数不符（anchor ${a.count}，实际 ${list.length}）` }
  }
  return { ok: true, count: list.length, anchor: a }
}

/**
 * 追加事件 —— 先验链，断链则冻结拒写。
 */
export function appendEvent(evt, home) {
  const chain = verifyChain(home)
  if (!chain.ok) return { ok: false, error: `链不可信，拒绝追加：${chain.reason}`, frozen: true }
  const list = readLedger(home)
  const prev = list.length ? list[list.length - 1] : null
  const entry = {
    v: SCHEMA_VERSION,
    seq: prev ? prev.seq + 1 : 1,
    ts: new Date().toISOString(),
    install: installationId(home),
    ...evt,
    prev: prev ? prev.hash : null,
  }
  entry.hash = entryHash(entry)
  try {
    fs.mkdirSync(v2Dir(home), { recursive: true })
    fs.appendFileSync(ledgerPath(home), JSON.stringify(entry) + '\n', { mode: 0o600 })
    writeAnchor(home, entry, entry.seq, chain.anchor)
    return { ok: true, entry }
  } catch (err) {
    // 写失败：回滚刚追加的那行（截断回原长度），fail-closed
    try {
      const buf = fs.readFileSync(ledgerPath(home), 'utf8')
      const line = JSON.stringify(entry) + '\n'
      if (buf.endsWith(line)) fs.writeFileSync(ledgerPath(home), buf.slice(0, -line.length))
    } catch { /* ignore */ }
    return { ok: false, error: String(err?.message ?? err) }
  }
}

/**
 * 授权：短语必须精确匹配 LEVELS[level].phrase（L0 无需）。
 */
export function grant({ level, ack = '', preset = '', method = 'v2', home, note = '' } = {}) {
  const lv = LEVELS[level]
  if (!lv) return { ok: false, error: `未知级别 ${level}` }
  if (lv.needsAck && String(ack).trim() !== ACK_PHRASES[level]) {
    return { ok: false, error: `确认短语不匹配。应为：${ACK_PHRASES[level]}` }
  }
  return appendEvent({
    event: 'consent.granted', level, levelKey: lv.key, levelName: lv.name,
    preset, method, ack: lv.needsAck ? ack : null, note: note || null,
  }, home)
}

/** 撤回：不需要短语，但同样先验链。 */
export function revoke({ reason = '使用者撤回', home } = {}) {
  return appendEvent({ event: 'consent.revoked', level: 0, reason }, home)
}

/**
 * 升级继承 —— 硬上限 L2，且 purge 过的安装拒绝继承。
 * 防止"跳过短语拿 L3"与"purge 后洗白"。
 */
export function inheritIfNeeded({ level = 2, evidence = '', home } = {}) {
  const safeLevel = Math.min(2, Math.max(0, Number(level) || 0)) // 硬上限 L2
  const chain = verifyChain(home)
  if (!chain.ok) return { ok: false, error: `链不可信，拒绝继承：${chain.reason}` }
  if (chain.anchor?.purgedFrom !== undefined) {
    return { ok: false, error: '该安装曾删除过授权记录，拒绝继承，需重新显式授权' }
  }
  // 已有任何 granted/inherited 记录时不重复继承
  const list = readLedger(home)
  if (list.some((e) => e.event === 'consent.granted' || e.event === 'consent.inherited')) {
    return { ok: true, skipped: true }
  }
  if (!evidence) return { ok: false, error: '继承需要证据（如上次 applied/already 计数）' }
  return appendEvent({
    event: 'consent.inherited', level: safeLevel, levelKey: LEVELS[safeLevel].key,
    evidence: String(evidence).slice(0, 200),
  }, home)
}

/** 当前有效级别：链不可信时一律 0。 */
export function currentState(home) {
  const chain = verifyChain(home)
  if (!chain.ok) return { level: 0, trusted: false, reason: chain.reason, count: chain.count }
  const list = readLedger(home)
  let level = 0
  for (const e of list) {
    // granted 的 level 必须是合法级别（0..3）；非法值（如篡改成 99）直接判链不可信。
    if (e.event === 'consent.granted') {
      if (!Number.isInteger(e.level) || !LEVELS[e.level]) {
        return { level: 0, trusted: false, reason: `授权记录 level 非法：${e.level}`, count: list.length }
      }
      level = e.level
    } else if (e.event === 'consent.revoked') level = 0
    else if (e.event === 'consent.inherited' && typeof e.level === 'number') level = Math.max(level, Math.min(2, e.level))
  }
  return { level, trusted: true, count: list.length, chain }
}

/** 门禁：要求级别 <= 当前有效级别且链可信。 */
export function assertConsent(required, home) {
  const st = currentState(home)
  if (!st.trusted) return { ok: false, required, current: 0, reason: st.reason, phrase: null }
  if (st.level < required) {
    const lv = LEVELS[required]
    return { ok: false, required, current: st.level, level: lv, phrase: lv?.phrase, reason: `需要级别 ${required}（${lv?.name || '?'}），当前 ${st.level}` }
  }
  return { ok: true, required, current: st.level }
}

/**
 * 删除记录 —— 需短语，anchor 保留 purgedFrom 痕迹，且后续 append 不会抹掉。
 */
export function purge({ confirm = '', home } = {}) {
  if (String(confirm).trim() !== '删除我的授权记录') {
    return { ok: false, error: '删除短语不匹配' }
  }
  const chain = verifyChain(home)
  if (!chain.ok) return { ok: false, error: `链不可信，拒绝删除：${chain.reason}` }
  const list = readLedger(home)
  const lastHash = list.length ? list[list.length - 1].hash : null
  try {
    fs.writeFileSync(ledgerPath(home), '', { mode: 0o600 })
    const a = {
      v: ANCHOR_V, count: 0, lastHash: null, lastSeq: 0,
      purgedFrom: lastHash, purgedCount: list.length, purgedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    a.anchorHash = anchorHash(a)
    fs.mkdirSync(v2Dir(home), { recursive: true })
    fs.writeFileSync(anchorPath(home), JSON.stringify(a, null, 2) + '\n', { mode: 0o600 })
    return { ok: true, purgedCount: list.length }
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) }
  }
}

export const API = { verifyChain, appendEvent, grant, revoke, inheritIfNeeded, currentState, assertConsent, purge }
export default API
