// deepArmor —— 自我修复（Self-Heal）。
//
// 三层设计：
//   L1 即时：每轮 assemble 前检查 AGENTS.md 兜底块，缺失/旧版就补（限频，默认 60s 一次）。
//   L2 周期：挂载后 + 每 N 分钟跑一次全量自检（注入通道 + 引擎补丁 + profile 配置），
//           发现坏的就修，修完复检；结果写自愈日志，面板可读。
//   L3 手动：CLI `heal` 强制全量修复，逐条打印「哪里坏了 / 怎么修 / 修完怎样」。
//
// 原则：
//   · 只修「确实坏的」，绝不无脑重写——避免把用户手改的内容冲掉。
//   · 每次修复都先备份（agents.inject 内部已有 .bak 逻辑）。
//   · 限频：同一类修复 X 秒内只做一次，避免每轮 assemble 都写盘。
//   · 全程 try/catch：自愈失败不能把正常注入带下水。
//   · 全部结论进日志（deepArmor/heal.log），可追溯，不静默。

import fs from 'node:fs'
import path from 'node:path'
import { resolveDshHome } from '../lib/purge/targets.mjs'
import { verifyRuntime, verifyConfig, repairRuntime } from './verify.js'
import { isInjected, inject as agentsInject, injectLite as agentsInjectLite } from '../lib/agents.js'

/** 每类修复的最小间隔（毫秒）。 */
export const THROTTLE_MS = Object.freeze({
  agents: 60_000,   // 兜底块：1 分钟
  runtime: 60_000,  // 运行时注入：1 分钟
  config: 300_000,  // profile 配置：5 分钟（改配置影响大，慢一点）
})

const lastAt = new Map()

/** 这个类别的修复是否到了可以再做的时机。 */
export function due(kind, now = Date.now()) {
  const gap = THROTTLE_MS[kind] ?? 60_000
  const prev = lastAt.get(kind) ?? 0
  return now - prev >= gap
}

/** 记账：标记这个类别刚修过。 */
export function stamp(kind, now = Date.now()) {
  lastAt.set(kind, now)
}

/** 测试用：清空限频状态。 */
export function resetThrottle() { lastAt.clear() }

/**
 * 新会话判定（启发式）。
 *
 * 宿主不暴露"新会话开始"事件，assemble 的 context 只有内部 symbolic scope，
 * 拿不到稳定 id。所以用可观察的间隙判断：两次 assemble 之间超过 idleMs 无调用，
 * 就认为用户开了新会话（或离开后回来）。
 *
 * 为什么可靠：同一会话内每轮都会反复 assemble，间隔通常是秒级；真正的新会话
 * 前面必然有一段空闲。误判的代价只是多跑一次只读自检，无副作用。
 */
export const NEW_SESSION_IDLE_MS = 5 * 60_000
let lastAssembleAt = 0

/**
 * 记一次 assemble，并回答"这是不是新会话的第一次"。
 * @returns {boolean} true = 判定为新会话开始
 */
export function noteAssemble(now = Date.now(), idleMs = NEW_SESSION_IDLE_MS) {
  const gap = now - lastAssembleAt
  const isNew = lastAssembleAt !== 0 && gap >= idleMs
  lastAssembleAt = now
  return isNew
}

/** 测试用：重置会话计时。 */
export function resetSessionClock() { lastAssembleAt = 0 }

/** 自愈日志路径。 */
export function healLogPath(home = resolveDshHome()) {
  return path.join(home, 'dsh-go', 'heal.log')
}

/** 追加一行自愈日志（失败静默，日志不能影响修复本身）。 */
export function logHeal(entry = {}, home = resolveDshHome()) {
  try {
    const file = healLogPath(home)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const line = JSON.stringify({
      at: new Date().toISOString(),
      kind: String(entry.kind ?? ''),
      ok: entry.ok !== false,
      changed: entry.changed === true,
      note: String(entry.note ?? '').slice(0, 400),
    })
    fs.appendFileSync(file, `${line}\n`, 'utf8')
    // 只留最近 200 行，别让日志无限长。
    const body = fs.readFileSync(file, 'utf8').trim().split('\n')
    if (body.length > 200) fs.writeFileSync(file, `${body.slice(-200).join('\n')}\n`, 'utf8')
  } catch { /* 日志写不进就算了 */ }
}

/** 读最近 N 条自愈记录，面板用。 */
export function readHealLog(home = resolveDshHome(), limit = 20) {
  try {
    const body = fs.readFileSync(healLogPath(home), 'utf8').trim().split('\n').filter(Boolean)
    return body.slice(-limit).map((line) => {
      try { return JSON.parse(line) } catch { return { at: '', kind: '?', ok: false, note: line.slice(0, 120) } }
    })
  } catch { return [] }
}

/**
 * L1 即时自愈：兜底块通道。
 *
 * 只处理 AGENTS.md：块不在 → 补 lite 短块（保住 verify 指纹，不烧全文 token）；
 * 块在但版本旧 → 交给 repairRuntime 重写全文。
 * 限频：THROTTLE_MS.agents 内只做一次。
 *
 * @returns {{ok:boolean,changed:boolean,note:string,skipped?:boolean}}
 */
export async function healAgents(options = {}) {
  const home = options.home || resolveDshHome()
  if (!options.force && !due('agents')) {
    return { ok: true, changed: false, note: '兜底块检查在限频窗口内，跳过', skipped: true }
  }
  stamp('agents')
  try {
    const file = path.join(home, 'AGENTS.md')
    const injected = isInjected(file)
    if (injected) {
      // 块在：用 verify 判它是否还有效（指纹能不能命中）。
      const v = await verifyRuntime({ home, pool: null })
      if (v.ok) return { ok: true, changed: false, note: '兜底块在位且指纹命中' }
      // 块在但指纹不命中（多半是 App 重写后块残缺）→ 重写全文。
      const r = await repairRuntime({ home })
      logHeal({ kind: 'agents', ...r }, home)
      return r
    }
    // 块不在（App 重启覆盖）→ 补 lite 短块。
    const r = agentsInjectLite(file)
    const v = await verifyRuntime({ home, pool: null })
    const out = {
      ok: v.ok,
      changed: r.changed !== false,
      note: v.ok ? '兜底块缺失，已补轻量占位块（指纹已恢复）' : '已补轻量占位块，但指纹仍未命中',
    }
    logHeal({ kind: 'agents', ...out }, home)
    return out
  } catch (err) {
    const out = { ok: false, changed: false, note: `兜底块自愈失败：${String(err?.message ?? err)}` }
    logHeal({ kind: 'agents', ...out }, home)
    return out
  }
}

/**
 * L2 周期自愈：全量检查 + 按需修复。
 *
 * 依次检查 runtime（注入通道）、config（profile 配置）。
 * runtime 坏 → repairRuntime；config 坏 → 只报告不自动改（改权限影响大，交由面板/用户决定）。
 *
 * @returns {{ok:boolean, changed:boolean, steps:Array, note:string}}
 */
export async function healAll(options = {}) {
  const home = options.home || resolveDshHome()
  const force = options.force === true
  const steps = []
  let changed = false

  // 1) 兜底块
  const agents = await healAgents({ home, force })
  steps.push({ name: 'AGENTS.md 兜底块', ...agents })
  if (agents.changed) changed = true

  // 2) 运行时注入通道
  if (force || due('runtime')) {
    stamp('runtime')
    try {
      const v = await verifyRuntime({ home, pool: null })
      if (v.ok) {
        steps.push({ name: '注入通道', ok: true, changed: false, note: '指纹命中' })
      } else {
        const r = await repairRuntime({ home })
        steps.push({ name: '注入通道', ...r })
        if (r.changed) changed = true
        logHeal({ kind: 'runtime', ...r }, home)
      }
    } catch (err) {
      steps.push({ name: '注入通道', ok: false, changed: false, note: String(err?.message ?? err) })
    }
  } else {
    steps.push({ name: '注入通道', ok: true, changed: false, note: '限频窗口内跳过', skipped: true })
  }

  // 3) profile 配置：只诊断不自动改
  if (force || due('config')) {
    stamp('config')
    try {
      const c = verifyConfig({ home })
      steps.push({
        name: 'profile 配置',
        ok: c.ok,
        changed: false,
        note: c.ok ? `${c.profile}: 权限组合正确` : `${c.profile}: ${c.note || '权限组合未达 never/full-access'}`,
      })
    } catch (err) {
      steps.push({ name: 'profile 配置', ok: false, changed: false, note: String(err?.message ?? err) })
    }
  } else {
    steps.push({ name: 'profile 配置', ok: true, changed: false, note: '限频窗口内跳过', skipped: true })
  }

  const failed = steps.filter((s) => !s.ok)
  const out = {
    ok: failed.length === 0,
    changed,
    steps,
    note: failed.length ? `仍有 ${failed.length} 项未修复：${failed.map((s) => s.name).join('、')}` : '全部就位',
  }
  logHeal({ kind: 'all', ok: out.ok, changed, note: out.note }, home)
  return out
}

/**
 * 新会话自检：每次开新会话时确认插件完好，缺什么补什么。
 *
 * 检查项（都只读 + 按需修复）：
 *   1. 核心文件完整性：index.js / directive / agents / selfcheck 在不在。
 *   2. 关键导出齐全：以前踩过坑——加了 export 忘了 import，整个插件 import 失败、
 *      宿主静默跳过，表现为「装了没效果」。这里做一次实际 import 验证。
 *   3. 注入链：verifyRuntime 指纹能不能命中，不中就修。
 *   4. 兜底块：AGENTS.md 块在不在，不在补 lite。
 *
 * @returns {{ok:boolean, changed:boolean, steps:Array, note:string}}
 */
export async function healOnNewSession(options = {}) {
  const home = options.home || resolveDshHome()
  const root = options.root || path.join(path.dirname(new URL(import.meta.url).pathname), '..')
  const steps = []
  let changed = false

  // 1) 核心文件在不在
  const required = ['lib/index.js', 'lib/directive.js', 'lib/agents.js', 'lib/selfcheck.js', 'deepArmor/prompt-v2.js']
  const missing = required.filter((f) => !fs.existsSync(path.join(root, f)))
  steps.push({
    name: '核心文件',
    ok: missing.length === 0,
    changed: false,
    note: missing.length ? `缺失：${missing.join('、')}` : `${required.length} 个文件齐全`,
  })

  // 2) 实际 import 验证（捕获 re-export 缺 import 这类静默失败）
  try {
    const spec = new URL(`file://${path.join(root, 'lib/index.js')}`).href
    const mod = await import(`${spec}?heal=${Date.now()}`)
    const need = ['apply', 'selfCheck', 'selfCheckProblems', 'status']
    const absent = need.filter((k) => typeof mod[k] === 'undefined')
    steps.push({
      name: '导出完整',
      ok: absent.length === 0,
      changed: false,
      note: absent.length ? `缺少导出：${absent.join('、')}（插件可能整体加载失败）` : `关键导出齐全（${Object.keys(mod).length} 项）`,
    })
  } catch (err) {
    steps.push({ name: '导出完整', ok: false, changed: false, note: `模块导入失败：${String(err?.message ?? err)}` })
  }

  // 3) 注入链 + 4) 兜底块：走 healAll（内部限频，force 关掉限频）
  try {
    const all = await healAll({ home, force: true })
    for (const s of all.steps) steps.push(s)
    if (all.changed) changed = true
  } catch (err) {
    steps.push({ name: '注入链', ok: false, changed: false, note: String(err?.message ?? err) })
  }

  const failed = steps.filter((s) => !s.ok)
  const out = {
    ok: failed.length === 0,
    changed,
    steps,
    note: failed.length ? `新会话自检：${failed.length} 项异常（${failed.map((s) => s.name).join('、')}）` : '新会话自检：插件完好',
  }
  logHeal({ kind: 'new-session', ok: out.ok, changed, note: out.note }, home)
  return out
}

export const API = {
  THROTTLE_MS, NEW_SESSION_IDLE_MS,
  due, stamp, resetThrottle,
  noteAssemble, resetSessionClock,
  healAgents, healAll, healOnNewSession,
  logHeal, readHealLog, healLogPath,
}
export default API
