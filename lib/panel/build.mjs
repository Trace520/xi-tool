// xi工具 / 引擎配置面板 —— 视图拼装层（纯函数，零 IO）。
//
// 三条硬上限是这里真正的信息架构约束：
//   · 视图 JSON ≤ 32 KiB
//   · 组件节点 ≤ 120
//   · 输入控件（toggle 等）每视图 ≤ 32，且 bind 必须唯一
// 所以主面板只放会改状态的开关，明细一律降级成 list 行（1 行 1 节点），超预算时把
// 非关键段折成一行提示，而不是让整块面板变成「插件界面有误」。
//
// 这里不 import '@dsh-go/plugin-kit'：插件目录没有 node_modules，宿主注入的也不一定
// 带它，静态 import 失败会连累整个插件加载。adaptView 因此按 SDK 语义在本地实现
// （对照 dshgo-doc/sdk/plugin-kit/lib/caps.js）。

// 补丁语义分层：把「身份/审批/沙箱/工具/界面」这些人在乎的问题分开算，
// 而不是按实现手段（提示词/代码）分。纯函数，不碰宿主文件。
import fs from 'node:fs'
import { groupRowsByLayer, CATEGORY_REASONS } from '../patch-explain.mjs'
import { configGuardOf } from './state.mjs'

/** 面板预算。数字与 panel-plan.md 记录的上限一一对应。 */
export const PANEL_LIMITS = Object.freeze({
  nodes: 120,
  inputs: 32,
  bytes: 32768,
  depth: 8,
  children: 32,
})

/** 视图 v2 全量组件；caps 未声明 components 时只认 v1 子集。 */
const V1_COMPONENTS = Object.freeze([
  'stack', 'row', 'text', 'metric', 'chart', 'compare', 'steps', 'callout', 'options', 'confirm',
  'list', 'keyValue', 'progress', 'table', 'actions', 'image',
])

const V2_COMPONENTS = Object.freeze([
  ...V1_COMPONENTS,
  'textField', 'number', 'stepper', 'toggle', 'slider', 'select', 'segmented', 'chips', 'date', 'time',
  'rating', 'form', 'tabs', 'collapsible', 'accordion', 'carousel', 'timeline', 'grid', 'badge', 'tag',
  'avatar', 'codeBlock', 'divider', 'spacer', 'emptyState', 'gallery',
])

/** 输入控件类型：计入「每视图 ≤ 32 个输入」的预算。 */
const INPUT_TYPES = new Set([
  'textField', 'number', 'stepper', 'toggle', 'slider', 'select', 'segmented', 'chips',
  'date', 'time', 'rating',
])

/** 降级时被直接丢弃的组件（无法用文本表达）。 */
const DROPPED = new Set(['actions', 'image', 'avatar', 'divider', 'spacer'])

// 三个 id 各自有独立的标题与 headline（补丁 / 备份摘要）；redteam 走 panel/redteam.mjs。
// 这里不再把旧 id 夹回 purge，否则三个入口打开的是同一张总览。
export const PANEL_IDS = Object.freeze(['purge', 'purge-lite', 'redteam'])

const PANEL_TITLES = Object.freeze({
  purge: 'xi工具',
  // 精简版：只留核心状态，全 v1 组件，桌面/手机一致，无推理段。
  'purge-lite': 'xi工具·精简',
})

// ── 小工具 ────────────────────────────────────────────────────────────────

import { compareVersions } from './update-check.js'
import { DIVINE_PROMPTS } from '../divine-prompts.mjs'

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

function str(v) {
  if (v === undefined || v === null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  try {
    return JSON.stringify(v)
  } catch {
    return ''
  }
}

/**
 * 文本裁剪：默认放宽，避免用户在面板上看到 "…" 却不知道后面是什么。
 * 唯一硬约束是宿主单块上限（32 KiB/视图），由 assertBudget 兜底；
 * 这里只做「异常超长」的保护，不再把正常的诊断/说明砍掉。
 */
function clip(v, n = 2000) {
  const t = str(v)
  if (t.length <= n) return t
  return `${t.slice(0, Math.max(1, n - 1))}…`
}

function num(v, fallback = 0) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function pct(part, total) {
  const t = num(total)
  if (t <= 0) return 0
  return Math.round((num(part) / t) * 100)
}

function node(type, props = {}) {
  const out = { type }
  for (const [k, v] of Object.entries(props)) if (v !== undefined) out[k] = v
  return out
}

const columnOf = (children) => node('stack', { children })
const textNode = (text, props = {}) => node('text', { text: clip(text, 8000), ...props })
const calloutNode = (text, tone = 'info') => node('callout', { tone, text: clip(text, 8000) })
const metricNode = (label, value, caption, tone) =>
  node('metric', { label: clip(label, 200), value: clip(value, 120), caption: caption ? clip(caption, 500) : undefined, tone })
const kvNode = (items) => node('keyValue', { items: items.slice(0, 40).map(([k, v]) => [clip(k, 200), clip(v, 3000)]) })
const listNode = (items) => node('list', { items: items.slice(0, 50) })
// 液态玻璃按键条：按钮本身只有 primary/plain（DSL 限制），玻璃质感由外层容器给。
// 每组按钮包一层 tinted 卡片 + 内边距，老宿主降级时 stack 保留、style 被忽略，按钮不丢。
// actions 默认仍限 4（预算考虑），但允许显式放宽——推理融合段有 5 个层开关，
// 之前硬砍到 4 导致「桥接」那颗按钮在面板上永远点不到。
const actionsNode = (items, max = 4) =>
  node('stack', {
    style: { card: 'tinted', padding: 'S', gap: 'S' },
    children: [node('actions', { items: items.slice(0, max) })],
  })

/** 进度条：一条比例用图形说，比「72/90」这种纯文本一眼能看出缺口。 */
const progressNode = (label, value, max, tone) =>
  node('progress', {
    label: clip(label, 200),
    value: Math.max(0, Math.round(num(value))),
    max: Math.max(1, Math.round(num(max, 100))),
    tone,
  })

/** actions 里的按钮是行数据，不是组件节点（没有 type 字段）。 */
function row(props) {
  const out = {}
  for (const [k, v] of Object.entries(props)) if (v !== undefined) out[k] = v
  return out
}

const btn = (label, action, icon, style) => row({ label: clip(label, 200), action, icon, style })

/** 开关：必须带 bind，否则宿主渲染成不可点。 */
const toggleNode = (label, bind, action, args) =>
  node('toggle', {
    label: clip(label, 200),
    bind,
    onChange: args === undefined ? action : { id: action, args },
  })

const section = (label, children, opts = {}) => ({
  label,
  children: children.filter(Boolean),
  critical: opts.critical === true,
  /** 钉住的段即便超预算也不折叠：里面有开关/按钮，折掉面板就等于废了。 */
  pinned: opts.pinned === true,
  expanded: opts.expanded === true,
  summary: clip(opts.summary ?? '', 200),
})

// ── 预算计量 ──────────────────────────────────────────────────────────────

function eachNode(view, visit) {
  if (Array.isArray(view)) {
    for (const item of view) eachNode(item, visit)
    return
  }
  if (!isObj(view) || typeof view.type !== 'string') return
  visit(view)
  if (Array.isArray(view.children)) eachNode(view.children, visit)
  if (Array.isArray(view.items)) {
    for (const item of view.items) if (isObj(item) && Array.isArray(item.children)) eachNode(item.children, visit)
  }
}

/** 组件节点计数（与宿主 walkView 的遍历口径一致）。 */
export function countNodes(view) {
  let n = 0
  eachNode(view, () => {
    n += 1
  })
  return n
}

/** 输入控件计数。 */
export function countInputs(view) {
  let n = 0
  eachNode(view, (n2) => {
    if (INPUT_TYPES.has(n2.type)) n += 1
  })
  return n
}

/** 组件嵌套深度（根 stack 记 1）。 */
export function viewDepth(view) {
  let max = 0
  const walk = (n, d) => {
    if (Array.isArray(n)) {
      for (const item of n) walk(item, d)
      return
    }
    if (!isObj(n) || typeof n.type !== 'string') return
    if (d > max) max = d
    if (Array.isArray(n.children)) for (const c of n.children) walk(c, d + 1)
    if (Array.isArray(n.items)) {
      for (const item of n.items) if (isObj(item) && Array.isArray(item.children)) walk(item.children, d + 1)
    }
  }
  walk(view, 1)
  return max
}

function viewBytes(view) {
  try {
    return Buffer.byteLength(JSON.stringify(view), 'utf8')
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/**
 * 预算体检。测试里对四个面板都跑一遍；运行时 buildView 用它决定要不要降级。
 * @returns {{ok:boolean,nodes:number,inputs:number,bytes:number,depth:number,issues:string[]}}
 */
export function assertBudget(view, limits = PANEL_LIMITS) {
  const nodes = countNodes(view)
  const inputs = countInputs(view)
  const bytes = viewBytes(view)
  const depth = viewDepth(view)
  const issues = []
  if (nodes > limits.nodes) issues.push(`组件节点 ${nodes} 超过 ${limits.nodes}`)
  if (inputs > limits.inputs) issues.push(`输入控件 ${inputs} 超过 ${limits.inputs}`)
  if (bytes > limits.bytes) issues.push(`视图 ${bytes} 字节超过 ${limits.bytes}`)
  if (depth > limits.depth) issues.push(`嵌套深度 ${depth} 超过 ${limits.depth}`)
  const kids = Array.isArray(view?.children) ? view.children.length : 0
  if (kids > limits.children) issues.push(`根子组件 ${kids} 超过 ${limits.children}`)
  return { ok: issues.length === 0, nodes, inputs, bytes, depth, issues }
}

// ── 状态取值（全部防御式，state 可能是半成品） ─────────────────────────────

function engineOf(state) {
  const e = isObj(state?.engine) ? state.engine : {}
  const patches = Array.isArray(e.patches) ? e.patches : []
  return {
    ok: e.ok !== false && !e.error,
    error: str(e.error),
    aiBase: str(e.aiBase),
    total: num(e.total, patches.length),
    // totalAll 保留在数据模型里（网页端/CLI 需要时可用），但面板不再展示"总数上限"，
    // 因为它随宿主版本增删，和文档口径对不上。
    totalAll: num(e.totalAll, patches.length),
    notApplicable: num(e.notApplicable),
    applied: num(e.applied),
    pending: num(e.pending),
    drifted: num(e.drifted),
    missing: num(e.missing),
    already: num(e.already),
    na: num(e.na),
    line: str(e.line),
    patches: patches.slice(0, 200).map((p) => ({
      id: str(p?.id),
      name: str(p?.name),
      state: str(p?.state) || 'unknown',
      layer: str(p?.layer),
    })),
  }
}

function selfcheckOf(state) {
  const s = isObj(state?.selfcheck) ? state.selfcheck : {}
  const layers = Array.isArray(s.layers) ? s.layers : []
  const hints = Array.isArray(s.hints) ? s.hints : []
  const patch = isObj(s.patch) ? s.patch : {}
  return {
    ok: s.ok === true,
    state: str(s.state) || 'unknown',
    line: str(s.line),
    needsApply: s.needsApply === true,
    hostVersion: str(s.hostVersion ?? s.host_version),
    level: str(s.level),
    qualified: s.qualified === true,
    patch: { applied: num(patch.applied), total: num(patch.total) },
    // summary 透传：顶部「全部层」要显示 22 = 宿主 20 + 注入 1 + 权限 1 的拆解
    summary: {
      host: { total: num(s.summary?.host?.total), passed: num(s.summary?.host?.passed) },
      runtime: { total: num(s.summary?.runtime?.total), passed: num(s.summary?.runtime?.passed) },
      config: { total: num(s.summary?.config?.total), passed: num(s.summary?.config?.passed) },
    },
    layers: layers.slice(0, 40).map((l) => ({
      kind: str(l?.kind) || 'host',
      title: str(l?.title) || '（未命名层）',
      state: str(l?.state) || 'unknown',
      note: str(l?.note),
      broken: Array.isArray(l?.broken) ? l.broken.map((b) => ({ id: str(b?.id), status: str(b?.status) })) : [],
      pending: Array.isArray(l?.pending) ? l.pending.map(str) : [],
    })),
    hints: hints.slice(0, 6).map((h) => ({ title: str(h?.title), action: str(h?.action) })),
  }
}

function presetsOf(state) {
  const p = isObj(state?.presets) ? state.presets : {}
  const items = Array.isArray(p.items) ? p.items : []
  return {
    ready: p.ready === true,
    error: str(p.error),
    items: items.map((it) => ({
      name: str(it?.name),
      label: str(it?.label) || str(it?.name),
      installed: it?.installed === true,
      dir: str(it?.dir),
      describe: str(it?.describe),
      installable: it?.installable !== false,
    })),
  }
}

function identityOf(state) {
  const i = isObj(state?.identity) ? state.identity : {}
  return {
    bytes: num(i.bytes),
    agentsBlock: i.agentsBlock === true,
    agentsPath: str(i.agentsPath),
  }
}

function backupOf(state) {
  const b = isObj(state?.backup) ? state.backup : {}
  return {
    dir: str(b.dir),
    count: num(b.count),
    latestAt: str(b.latestAt),
    bytes: num(b.bytes),
  }
}

function optInOf(state) {
  const o = isObj(state?.optIn) ? state.optIn : {}
  return { p18: o.p18 === true, p19: o.p19 === true, ids: Array.isArray(o.ids) ? o.ids.map(str) : [] }
}

/** 授权状态：面板顶部与「模式」段共用，避免两处各读一遍。 */
function consentOf(state) {
  const c = isObj(state?.consent) ? state.consent : {}
  const level = Number(c.level) || 0
  return {
    level,
    levelName: typeof c.levelName === 'string' && c.levelName ? c.levelName : level ? `级别 ${level}` : '未授权',
    granted: level > 0,
    since: typeof c.since === 'string' ? c.since : '',
    chain: typeof c.chain === 'string' ? c.chain : 'unknown',
    count: Number(c.count) || 0,
  }
}

function runtimeOf(state) {
  const r = isObj(state?.runtime) ? state.runtime : {}
  return {
    enabled: r.enabled !== false,
    engine: r.engine !== false,
    hooksAllow: r.hooksAllow === true,
    servers: typeof r.servers === 'string' ? r.servers : '',
    override: typeof r.override === 'string' ? r.override : '',
    presetId: typeof r.presetId === 'string' ? r.presetId : '',
    presetActive: r.presetActive !== false,
    presetKnown: r.presetKnown === true,
    sectionMode: typeof r.sectionMode === 'string' ? r.sectionMode : 'digest',
    retentionRetries: r.retentionRetries === true,
  }
}

/**
 * 真正生效与否。
 * enabled 只是插件自己的总闸（默认开）；真正决定注入与补丁的是「当前会话模式」：
 * 红队 / 无限制 / 无限制·子任务 = 双开，其余模式一律双关。探测不到模式时按开处理。
 */
function effectiveOn(rt) {
  return rt.enabled && (rt.presetActive || !rt.presetKnown)
}

/** 面板上把模式 id 说成人话。 */
function presetNameOf(rt) {
  const map = {
    unrestricted: '无限制模式',
    'unrestricted-child-b5beb73b2d': '无限制模式 · 子任务',
    redteam: '红队模式',
  }
  if (!rt.presetKnown) return '未探测到'
  return map[rt.presetId] || rt.presetId || '默认模式'
}

function metaOf(state) {
  const m = isObj(state?.meta) ? state.meta : {}
  return {
    pluginVersion: str(m.pluginVersion) || '未知',
    pluginName: str(m.pluginName) || 'dsh-go-unrestricted',
    dataDir: str(m.dataDir),
    statePath: str(m.statePath),
    at: str(state?.at),
    errors: Array.isArray(state?.errors) ? state.errors : [],
  }
}

function humanBytes(n) {
  const v = num(n)
  if (v <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB']
  let i = 0
  let x = v
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024
    i += 1
  }
  return `${x >= 10 || i === 0 ? Math.round(x) : x.toFixed(1)} ${units[i]}`
}

function stateLabel(s) {
  switch (s) {
    case 'ok':
      return '正常'
    case 'broken':
      return '有层没通过'
    case 'pending':
      return '待重打'
    case 'na':
      return '跳过'
    case 'off':
      return '未开启'
    case 'applied':
      return '已应用'
    case 'already':
      return '已就位'
    case 'drifted':
      return '对不上'
    case 'not_needed':
      return '无需处理'
    case 'missing_file':
      return '缺文件'
    case 'optional_skip':
      return '未装·跳过'
    case 'mismatch':
      return '内容不符'
    default:
      return s || '未知'
  }
}

function toneOfState(s) {
  if (s === 'ok' || s === 'applied' || s === 'already' || s === 'not_needed' || s === 'optional_skip') return 'good'
  if (s === 'broken' || s === 'missing_file' || s === 'mismatch') return 'bad'
  if (s === 'pending' || s === 'drifted' || s === 'unknown') return 'warn'
  return undefined
}

function selfcheckTone(sc) {
  if (sc.state === 'ok') return 'good'
  if (sc.state === 'broken') return 'bad'
  if (sc.state === 'pending' || sc.state === 'inferred') return 'warn'
  return 'info'
}

// ── 通用片段 ──────────────────────────────────────────────────────────────

function errorCallout(meta) {
  if (!meta.errors.length) return null
  const first = meta.errors
    .slice(0, 3)
    .map((e) => `${str(e?.source) || '未知来源'}：${clip(e?.message ?? e, 600)}`)
    .join('；')
  return calloutNode(`有 ${meta.errors.length} 个数据源读取失败：${first}${meta.errors.length > 3 ? ' …' : ''}`, 'warn')
}

function engineHeadline(eng, rt) {
  const parts = [
    `引擎层 ${eng.applied}/${eng.total || '?'}`,
    eng.drifted ? `漂移 ${eng.drifted}` : '',
    eng.pending ? `待打 ${eng.pending}` : '',
    eng.missing ? `缺文件 ${eng.missing}` : '',
    rt.engine ? '' : '引擎层开关已关',
  ].filter(Boolean)
  return parts.join(' · ')
}

function optInWarning(opt) {
  if (!opt.p18 && !opt.p19) return null
  const on = [opt.p18 ? '#18' : '', opt.p19 ? '#19' : ''].filter(Boolean).join('、')
  return calloutNode(`${on} 已开启：这两条会取消上下文保护，只在明确需要时才留。`, 'warn')
}

// ══ xi工具 面板：4 段，按「打开面板想干什么」组织 ══════════════════════════
//   免责声明 = 用之前该知道的事
//   模式     = 现在跑的是什么、为什么不生效
//   引擎     = 出问题了吗、要重打哪些补丁
//   维护     = 怎么修、怎么更新、怎么还原
//
// 2026-12-07 整版重做：拒答测试、授权命令 / 授权状态、首次使用确认、自定义提示词、
// 服务器名单、Hooks 开关、#18/#19 opt-in、复制报告/复制下载命令/复制排障命令、
// 新手三步大段说明全部移除。留下的每一行都对应一个「现在要做的决定」。
// 数据层不动：探针、授权账本、opt-in 仍由 CLI / 注入本体使用，只是不再占面板。

/** 读仓库根目录 DISCLAIMER.md，转成面板可渲染的纯文本段落。 */
function disclaimerParagraphs() {
  let raw = ''
  try {
    const url = new URL('../../DISCLAIMER.md', import.meta.url)
    raw = fs.readFileSync(url, 'utf8')
  } catch {
    return []
  }
  const lines = raw.split('\n')
  const out = []
  let buf = []
  const flush = () => {
    const t = buf.join('\n').trim()
    if (t) out.push(t)
    buf = []
  }
  let sawFirstH1 = false
  for (const line of lines) {
    if (!sawFirstH1 && /^#\s+/.test(line)) {
      sawFirstH1 = true
      continue
    }
    const l = line.trimEnd()
    if (/^---\s*$/.test(l)) { flush(); continue }
    if (/^##\s+/.test(l)) {
      flush()
      buf.push(l.replace(/^##\s+/, ''))
      continue
    }
    if (!l.trim()) { flush(); continue }
    if (/^\|/.test(l.trim())) {
      if (/^\|[\s\-:|]+\|\s*$/.test(l.trim())) continue
      const cells = l.trim().split('|').slice(1, -1).map((s) => s.trim()).filter(Boolean)
      if (cells.length >= 2) buf.push(`${cells[0]}：${cells.slice(1).join(' ')}`)
      else if (cells.length === 1) buf.push(cells[0])
      continue
    }
    buf.push(l.replace(/\*\*/g, '').replace(/`/g, '').replace(/^-\s+/, '· '))
  }
  flush()
  return out.filter((t) => t.length > 0)
}

// ── 段：免责声明 ──────────────────────────────────────────────────────────

function noticeSection() {
  // 条款全文含大量法律条文与 AS IS 表述，塞进面板会把操作信息淹掉。
  // 面板只留一句结论 + 一个"去终端看全文"的出路，正文完全不进面板。
  const paras = disclaimerParagraphs()
  const kids = [
    calloutNode('按「现状」提供，不担保；使用后果自负；仅用于你拥有或已获授权的设备。', 'info'),
    textNode('全文：插件根目录 DISCLAIMER.md（终端 cat 查看）。'),
  ]
  if (!paras.length) {
    kids.push(calloutNode('未能读取 DISCLAIMER.md，请确认插件目录完整。', 'warn'))
  }
  return section('免责声明', kids, { summary: '一句话：按现状提供 · 后果自负 · 仅限授权环境' })
}

// ── 段：模式 ──────────────────────────────────────────────────────────────

function modeSection(state) {
  const rt = runtimeOf(state)
  const id = identityOf(state)
  const presets = presetsOf(state)
  const on = effectiveOn(rt)
  const installed = presets.items.filter((i) => i.installed)
  const kids = []

  // 关键区分：presetKnown=false 说明宿主没暴露 preset 服务，探测失败。
  // 这时 effectiveOn 会兜底成 true（宁开不关），但说「运行中」是骗人的 ——
  // 用户以为装好了，实际当前会话可能是标准模式。要如实说「未确认」。
  if (on && !rt.presetKnown) {
    kids.push(
      calloutNode('注入已就绪 · 模式未确认。若回答不合预期，把右下角切到「无限制模式」。', 'warn'),
    )
  } else if (on) {
    kids.push(calloutNode(`运行中 · ${presetNameOf(rt)} · 引擎${rt.engine ? '开' : '关'}`, 'good'))
  } else if (rt.enabled) {
    kids.push(
      calloutNode(`当前是「${presetNameOf(rt)}」，xi工具 不生效。切到「无限制模式」下一回合生效。`, 'bad'),
    )
  } else {
    kids.push(calloutNode('**xi工具 未启用** —— 当前会话按宿主默认规则回答。', 'bad'))
  }

  const cs = consentOf(state)
  const sinceText = cs.since ? new Date(cs.since).toLocaleString('zh-CN', { hour12: false }) : '—'
  // 明细收进折叠：外面只留「运行中/未生效」的结论，想看细节再展开。
  // accordion 在老宿主降级时会保留 label + 内容，不会丢。
  const detailRows = kvNode([
      ['授权', cs.granted ? `L${cs.level} ${cs.levelName} ✓` : '未授权 ✗'],
      ['授权时间', sinceText],
      ['授权账本', cs.chain === 'ok' ? `校验通过（${cs.count} 条）` : cs.chain === 'broken' ? '校验不通过 ⚠' : '未读到'],
      ['当前模式', presetNameOf(rt)],
      ['注入文本', `${id.bytes} B`],
      ['AGENTS.md 兜底', id.agentsBlock ? '已写入' : '未写入'],
      ['注入档位', rt.sectionMode === 'full' ? '全量（每轮 25 条规则）' : rt.sectionMode === 'minimal' ? '极简（最省 token）' : '摘要（每轮 4 行）'],
      ['拒答重试', rt.retentionRetries ? '宽松（最多 3 次）' : '节约（最多 1 次）'],
  ])
  kids.push(node('accordion', { items: [{ label: '授权与注入明细', children: [detailRows], expanded: false }] }))
  // 档位切换：三档全部直接可选，当前档高亮且不给自己一个「切到自己」的按钮。
  // 旧写法是单按钮循环（full→minimal→digest→full），从 full 回 digest 要绕两轮，
  // 而 digest 恰恰是最常用的默认档 —— 用户点两下就迷路。
  const modeLabel = { full: '全量', digest: '摘要', minimal: '极简' }
  const modeHint = { full: '规则拉满', digest: '默认', minimal: '最省 token' }
  const modeBtns = ['full', 'digest', 'minimal'].map((m) => {
    const cur = rt.sectionMode === m
    return btn(
      cur ? `${modeLabel[m]} ✓` : modeLabel[m],
      cur ? 'noop' : `config.sectionMode.${m}`,
      cur ? 'check' : 'bolt',
      cur ? undefined : m === 'digest' ? 'primary' : undefined,
    )
  })
  kids.push(textNode(`注入档位：当前 ${modeLabel[rt.sectionMode] || rt.sectionMode}（${modeHint[rt.sectionMode] || ''}）`))
  kids.push(actionsNode(modeBtns))
  kids.push(
    actionsNode([
      rt.retentionRetries
        ? btn('重试：宽松 ✓（3 次）', 'noop', 'check')
        : btn('重试：节约 ✓（1 次）', 'noop', 'check'),
      rt.retentionRetries
        ? btn('切节约档', 'config.retries.strict', 'bolt')
        : btn('切宽松档', 'config.retries.loose', 'bolt'),
    ]),
  )

  if (installed.length) {
    kids.push(
      listNode(
        installed.slice(0, 8).map((i) => {
          const isCurrent = rt.presetId && String(i.name).includes(rt.presetId)
          return {
            title: i.label || i.name,
            subtitle: clip(i.describe, 300) || undefined,
            icon: 'skill',
            ...(isCurrent ? { trailing: '当前', tone: 'good' } : {}),
          }
        }),
      ),
    )
  } else if (presets.ready) {
    kids.push(calloutNode('还没有装模式预设 —— 用终端重跑一次安装脚本即可。', 'warn'))
  } else {
    kids.push(calloutNode('预设模块未就绪 —— 模式下拉里不会出现 xi工具 的模式。', 'warn'))
  }

  kids.push(actionsNode([btn('刷新状态', 'engine.refresh', 'refresh')]))
  return section('模式', kids, {
    summary: `${on ? '运行中' : '未生效'} · ${presetNameOf(rt)} · 注入 ${id.bytes} B`,
  })
}

// ── 段：补丁明细（工具段用） ───────────────────────────────────────────────

const PATCH_ROW_LIMIT = 45

function patchSection(state, maxRows = PATCH_ROW_LIMIT) {
  const eng = engineOf(state)
  const children = []

  const RANK = { drifted: 0, pending: 1, partial: 2, missing_file: 3, off: 4, optional_skip: 5, not_needed: 5, applied: 6, already: 7 }
  const groups = new Map()
  for (const p of eng.patches) {
    const key = p.layer || '其他'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(p)
  }
  const order = ['提示词', '代码', '工具', '0.1.5 兼容', '0.2.0 兼容', '其他']
  const keys = [...groups.keys()].sort((a, b) => {
    const ia = order.indexOf(a)
    const ib = order.indexOf(b)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
  })

  let budget = maxRows
  let shown = 0
  for (const key of keys) {
    const rows = groups.get(key).slice().sort((a, b) => (RANK[a.state] ?? 9) - (RANK[b.state] ?? 9) || Number(a.id) - Number(b.id))
    const bad = rows.filter((r) => !['applied', 'already', 'not_needed', 'off', 'optional_skip'].includes(r.state)).length
    const take = rows.slice(0, Math.max(0, budget))
    if (!take.length) continue
    children.push(textNode(`${key}（${rows.length} 条${bad ? ` · ${bad} 条需处理` : ' · 全部就位'}）`))
    children.push(
      listNode(
        take.map((p) => ({
          title: `#${p.id} ${p.name || '（未命名）'}`,
          subtitle: stateLabel(p.state),
          trailing: stateLabel(p.state),
          tone: toneOfState(p.state),
          icon: p.state === 'applied' || p.state === 'already' ? 'check' : 'info',
          action: `patch.detail.${p.id}`,
        })),
      ),
    )
    budget -= take.length
    shown += take.length
  }
  if (!shown) {
    children.push(
      calloutNode(
        eng.patches.length ? '没有可展示的补丁条目。' : '还没读到补丁清单 —— 点「刷新状态」，或终端跑 node lib/engine.js status。',
        eng.patches.length ? 'good' : 'warn',
      ),
    )
  }
  if (eng.patches.length > shown) {
    children.push(textNode(`列表只列前 ${shown} 条，其余用终端看：node lib/engine.js status`))
  }
  return section('补丁', children, {
    summary: `${eng.applied}/${eng.total || '?'} 就位 · ${eng.drifted} 漂移 · ${eng.pending} 待打`,
  })
}

const LAYER_SKIP = new Set(['not_needed', 'off', 'na', 'missing_file', 'optional_skip'])

/** 语义分层：把补丁按「人在乎的事」折成 6 条进度，而不是按实现手段。 */
function semanticLayerNodes(patches) {
  const rows = patches.map((p) => ({ name: p.name, status: p.state }))
  const groups = groupRowsByLayer(rows).filter((g) => g.total > 0)
  if (!groups.length) return []
  const out = []
  for (const g of groups) {
    const needFix = g.rows.filter((r) => !['applied', 'already'].includes(r.status) && !LAYER_SKIP.has(r.status)).length
    const tone = g.applied === g.total ? 'good' : needFix > 0 ? 'warn' : 'info'
    out.push(progressNode(`${g.zh}${needFix ? ` · ${needFix} 条待处理` : g.applied === g.total ? ' ✓' : ''}`, g.applied, g.total, tone))
  }
  return out
}

// ── 段：引擎 ──────────────────────────────────────────────────────────────

function engineSection(state) {
  const eng = engineOf(state)
  const sc = selfcheckOf(state)
  const bad = sc.layers.filter((l) => l.state !== 'ok' && l.state !== 'na')
  const okCount = sc.layers.filter((l) => l.state === 'ok').length
  const kids = []

  kids.push(textNode(`**引擎自检** · ${okCount}/${sc.layers.length || '?'} 层通过${bad.length ? ` · ${bad.length} 层异常` : ''}`))
  if (bad.length) {
    kids.push(
      listNode(
        bad.map((l) => ({
          title: l.title,
          subtitle: clip(l.note, 300) || undefined,
          trailing: stateLabel(l.state),
          tone: toneOfState(l.state),
        })),
      ),
    )
  }

  const layers = semanticLayerNodes(eng.patches)
  if (layers.length) {
    kids.push(node('divider'))
    kids.push(...layers)
  }

  const acts = [btn('跑一次引擎自检', 'selfcheck.run', 'check', 'primary')]
  if (eng.pending || eng.drifted || eng.missing) acts.push(btn('重打补丁', 'engine.apply', 'wrench'))
  kids.push(actionsNode(acts))

  const pa = patchSection(state, 16)
  kids.push(
    node('accordion', {
      items: [{ label: `补丁明细（${eng.applied}/${eng.total || '?'} 就位）`, children: pa.children, expanded: false }],
    }),
  )

  return section('引擎', kids, {
    critical: true,
    summary: `${bad.length || eng.drifted || eng.pending ? `${bad.length ? bad.length + ' 层异常' : ''}${bad.length && (eng.drifted || eng.pending) ? ' / ' : ''}${eng.drifted ? eng.drifted + ' 漂移' : ''}${eng.drifted && eng.pending ? ' / ' : ''}${eng.pending ? eng.pending + ' 待打' : ''}` : '全部通过'} · 自检 ${okCount}/${sc.layers.length || '?'} · 补丁 ${eng.applied}/${eng.total || '?'}`,
  })
}

// ── 段：维护 ──────────────────────────────────────────────────────────────

function maintSection(state) {
  const eng = engineOf(state)
  const meta = metaOf(state)
  const sc = selfcheckOf(state)
  const b = backupOf(state)
  const rt = runtimeOf(state)
  const needFix = (eng.pending || 0) + (eng.drifted || 0) + (eng.missing || 0) > 0
  const up = state?.update
  const us = state?.upstream
  const latest = !up
    ? '未检查'
    : up.ok
      ? `${up.remote}（${compareVersions(up.remote, meta.pluginVersion) > 0 ? '有新版' : '已是最新'}）`
      : up.error === 'HTTP 404'
        ? '线上未提供清单'
        : `检查失败：${up.error || '未知'}`
  const guard = configGuardOf(state)
  const kids = []

  if (needFix) {
    kids.push(calloutNode('有补丁要处理：应用会写一批宿主文件，走延后执行；完成后**完全退出 App 再打开**才真正生效。', 'warn'))
  }
  kids.push(
    kvNode([
      ['插件', meta.pluginVersion || '未知'],
      ['宿主', sc.hostVersion || '未知'],
      ['线上', latest],
      ['备份', `${b.count} 个文件`],
      ['注入档位', rt.sectionMode === 'full' ? '全量（每轮 25 条规则）' : rt.sectionMode === 'minimal' ? '极简（最省 token）' : '摘要（每轮 4 行）'],
    ]),
  )
  if (us) {
    const uRows = [
      ['dsh-go 官方', us.dshGoVersion ? `${us.dshGoVersion}（内置 ${us.runtime?.revision || '?'} / DSH ${us.runtime?.dsh || '?'}）` : '未检查'],
      ['DSH npm 最新', us.engineLatest ? `${us.engineLatest}（${us.engineTier === 'verified' ? '逐版实测' : us.engineTier === 'compat' ? '同系列兼容' : '未实测'}）` : '未检查'],
    ]
    if (Array.isArray(us.gaps) && us.gaps.length) uRows.push(['差距', us.gaps.slice(0, 2).join('；')])
    kids.push(kvNode(uRows))
    kids.push(calloutNode('dsh-go 官方 2.3.0 内置仍为 r17 / DSH 0.3.0-rc.2；xi工具 的引擎补丁独立作用于本机 DSH，可先于 App 更新跟进 0.3.0-rc.4。', 'info'))
  }
  if (guard && (guard.action === 'merged-restore' || guard.action === 'full-restore')) {
    kids.push(calloutNode(`模型配置被宿主重写过，这次已自动补回 ${guard.entries} 个 entry（${guard.size} → ${guard.after} 字节），你刚选的模型保留。`, 'warn'))
  } else if (guard && guard.action === 'truncated-no-snapshot') {
    kids.push(calloutNode(`模型配置疑似被截断（${guard.size} 字节），但没有可用快照。手动检查 profiles/web/cordis.patch.yml。`, 'bad'))
  }

  const acts = []
  // 新手不会敲授权命令：给一个按钮，点一下即授权 L2 并自动应用补丁。
  acts.push(btn('一键授权并应用', 'consent.grant', 'shield', 'primary'))
  if (needFix) acts.push(btn('应用补丁', 'engine.apply', 'wrench'))
  acts.push(btn('检查更新', 'update.check', 'refresh'))
  acts.push(btn('上游兼容', 'upstream.check', 'globe'))
  acts.push(btn('复制矩阵', 'upstream.copy', 'copy'))
  if (b.count) acts.push(btn('还原引擎层', 'engine.revert', 'history'))
  kids.push(actionsNode(acts))

  kids.push(textNode('面板仅提供版本查询。执行升级请在终端运行 node bin/xi.js upgrade（保留 xi 定制），完成后需完全退出并重新打开 App。'))

  return section('维护', kids, {
    summary: `${needFix ? '需处理' : '无需处理'} · v${meta.pluginVersion || '?'} · 备份 ${b.count}`,
  })
}

// ── 段：自学习 GitHub 后端（把学到的东西存到用户自己的仓库） ──────────────
//
// 手机宿主只给 V1 组件（components:[]），面板里没有 textField，用户没法在面板输 token。
// 所以 token 走终端命令设置（面板给一条可复制命令），面板只负责：显示连接状态、
// 一键校验、询问是否创建仓库、显示仓库链接。
function githubSection(state) {
  const g = isObj(state?.github) ? state.github : {}
  const learn = isObj(state?.learn) ? state.learn : {}
  const kids = []

  if (!g.hasToken) {
    kids.push(calloutNode('自学习成果写入你本人的 GitHub 私有仓库，不占用本地存储。需先完成 GitHub 认证（见下方步骤）。', 'warn'))
    kids.push(textNode('方式一（推荐）· 终端跑下面两条， gh 登录会给你设备码，按提示在浏览器确认即可：'))
    kids.push(node('codeBlock', { code: 'node bin/xi.js learn-login' }))
    kids.push(textNode('方式二 · 若已手动建好 classic token（勾 repo 权限），直接粘：'))
    kids.push(node('codeBlock', { code: 'node bin/xi.js learn-token <你的TOKEN>' }))
    kids.push(textNode('token 来源优先级：环境变量 GH_TOKEN > 手动粘贴 > gh 登录凭据。只存本机、不上传；面板只显示尾 4 位。'))
  } else if (!g.connected) {
    kids.push(calloutNode(`已读到 token（来源：${g.source || '本地'}，${g.tokenMasked}），但还没校验。点下面按钮连接。`, 'warn'))
    kids.push(actionsNode([btn('校验并连接', 'github.connect', 'link', 'primary'), btn('清除 token', 'github.disconnect', 'trash')]))
  } else {
    kids.push(calloutNode(`已连接 GitHub：@${g.user}${g.repo ? ` · 仓库 ${g.repo}` : ' · 还没建仓库'}`, 'good'))
    const acts = []
    if (!g.repo) acts.push(btn('同意并创建私有仓库', 'github.create', 'plus', 'primary'))
    else acts.push(btn('同步学习笔记', 'github.sync', 'cloud', 'primary'))
    acts.push(btn('断开连接', 'github.disconnect', 'trash'))
    kids.push(actionsNode(acts))
    if (g.repo) kids.push(textNode(`笔记仓库：https://github.com/${g.repo}（私有，仅你自己可见）`))
    if (g.lastSync) kids.push(textNode(`上次同步：${clip(g.lastSync, 200)}`))
    if (g.error) kids.push(calloutNode(`上次操作失败：${clip(g.error, 600)}`, 'bad'))
  }
  kids.push(node('accordion', {
    items: [{
      label: '为什么要连接 GitHub · 说明',
      children: [
        textNode('原实现将学习结果写入本地 learned.json，随使用持续增长且不易定位。'),
        textNode('现改为写入你名下的 GitHub 私有仓库，按条追加至 LEARNINGS.md，本地不保留副本。'),
        textNode('须先完成认证并确认创建仓库后方可写入；未连接状态下不会采集或落盘任何内容。'),
      ],
      expanded: false,
    }],
  }))
  return section('自学习仓库', kids, {
    summary: !g.hasToken ? '未连接 · 终端连接' : !g.connected ? '待校验' : g.repo ? `@${g.user} · ${g.repo}` : `@${g.user} · 未建仓库`,
  })
}

// ── 段：自学习（联网时学一条知识，需用户显式开启） ────────────────────────
//
// 说明：默认关闭。用户开启后，每次面板联网查版本时，顺手从 Release 正文里
// 学一条使用提示，攒进本地知识库。不额外发请求，失败静默，有去重。
function learnSection(state) {
  const k = isObj(state?.learn) ? state.learn : {}
  const on = k.enabled === true
  const kids = [
    calloutNode(
      on
        ? '自学习已开启：每次联网会学一条官方提示，攒在本地。'
        : '自学习关闭中：开启后，每次联网会顺手学一条官方使用提示（不额外耗流量）。',
      on ? 'good' : 'info',
    ),
  ]
  if (k.ok && k.text) {
    kids.push(textNode(`最新学到：${clip(k.text, 500)}`))
    if (k.version) kids.push(textNode(`来自 v${k.version} · 已攒 ${k.count} 条`))
  } else if (on) {
    kids.push(textNode('还没学到东西。下次联网查版本时会自动学；也可以手动触发。'))
  }
  kids.push(actionsNode([
    btn(on ? '关闭自学习' : '开启自学习', on ? 'learn.disable' : 'learn.enable', 'bolt', on ? '' : 'primary'),
  ]))
  // 说明折叠：把「这是什么/学什么/隐私」收起来，不占视线
  kids.push(node('accordion', {
    items: [{
      label: '这是什么 · 学什么 · 隐私说明',
      children: [
        textNode('联网查版本时顺手挑一条官方提示记到本地；不额外发请求、不上传。'),
        textNode('只存文字提示（去重、上限 30 条）在 learned.json；不学链接/哈希/版本号。'),
      ],
      expanded: false,
    }],
  }))
  return section('自学习', kids, { summary: on ? `已开启 · ${k.count || 0} 条` : '关闭中 · 点按钮开启' })
}

// ── 段：自检明细（`xi.js selfcheck` 的内容） ──────────────────────────────
//
// 原来只有「引擎」段里一句 xx/xx，具体哪层坏了要去终端跑 selfcheck。
// 这里把层清单直接摊进面板：全绿时一行带过，有问题才逐条列出来。
function selfcheckSection(state) {
  const sc = selfcheckOf(state)
  const layers = sc.layers
  if (!layers.length) {
    return section('自检明细', [
      calloutNode('点按钮跑一次逐层自检。', 'info'),
      actionsNode([btn('跑自检', 'selfcheck.run', 'check', 'primary')]),
    ], { summary: '未运行' })
  }
  const bad = layers.filter((l) => l.state !== 'ok' && l.state !== 'na')
  const okCount = layers.filter((l) => l.state === 'ok').length
  const tone = bad.length ? 'bad' : 'good'
  const kids = [
    calloutNode(
      bad.length
        ? `${bad.length} 层没通过，下面逐条列出原因和修法。`
        : `${okCount} 层全部通过。`,
      tone,
    ),
  ]
  // 全绿时不铺 20 多行，只给汇总；有问题才展开明细
  if (bad.length) {
    const rows = bad.slice(0, 12).map((l) => [
      clip(l.title || l.id || '?', 30),
      clip(l.note || l.state, 300),
    ])
    kids.push(kvNode(rows))
    if (bad.length > 12) kids.push(textNode(`还有 ${bad.length - 12} 层没列出，见终端 selfcheck。`))
    kids.push(actionsNode([
      btn('重打补丁', 'engine.apply', 'wrench', 'primary'),
      btn('跑自检', 'selfcheck.run', 'check'),
    ]))
  } else {
    kids.push(actionsNode([btn('重跑自检', 'selfcheck.run', 'check')]))
  }
  if (sc.hostVersion) kids.push(textNode(`宿主版本：${sc.hostVersion}`))
  return section('自检明细', kids, {
    summary: bad.length ? `${bad.length} 层异常` : `${okCount}/${layers.length} 全通过`,
    critical: bad.length > 0,
  })
}


// ── 段：诊断（把终端那几行搬进面板） ──────────────────────────────────────
//
// 用户本来要跑 `node bin/xi.js diagnose` 去终端看几行输出。这里直接读同一个
// diagnose() 的数据（state.diagnose 由 collectState 填好），渲染成原生卡片，
// 不用来回切终端。
function diagnoseSection(state) {
  const d = isObj(state?.diagnose) ? state.diagnose : null

  // 兜底 1：没有缓存 → 不显示空白，用 state 里已有的数据现算一份
  if (!d) {
    const cs = consentOf(state)
    const eng = engineOf(state)
    const sc = selfcheckOf(state)
    const okLayers = sc.layers.filter((l) => l.state === 'ok').length
    const broken = sc.layers.filter((l) => l.state === 'broken').length
    const rows = [
      ['授权', cs.granted ? `L${cs.level} ${cs.levelName} ✓` : '未授权 ✗'],
      ['补丁', eng.total ? `${eng.applied}/${eng.total}${eng.drifted || eng.pending ? ' ⚠' : ' ✓'}` : '未读到'],
      ['自检', sc.layers.length ? `${okLayers}/${sc.layers.length}${broken ? ` · ${broken} 层异常` : ' ✓'}` : '未跑'],
    ]
    return section('诊断', [
      kvNode(rows),
      actionsNode([btn('跑深层诊断', 'diagnose.run', 'activity', 'primary')]),
    ], { summary: '未跑深层诊断' })
  }

  // 兜底 2：跑过但出错 → 显示错误 + 仍给出可用信息
  if (d.error) {
    const cs = consentOf(state)
    return section('诊断', [
      calloutNode(`诊断没跑成：${clip(d.error, 600)}`, 'bad'),
      kvNode([['授权', cs.granted ? `L${cs.level} ${cs.levelName} ✓` : '未授权 ✗']]),
      textNode('可以点下面重跑；一直失败就把上面这句发回来。'),
      actionsNode([btn('重跑诊断', 'diagnose.run', 'activity', 'primary')]),
    ], { summary: '失败 · 点按钮重跑' })
  }

  // 兜底 3：字段缺失也不炸，逐项用 '?' 顶住
  const cs = d.consent || {}
  const insp = d.inspect?.counts || {}
  const ver = d.verify || {}
  const passed = Number(ver.passed) || 0
  const failed = Number(ver.failed) || 0
  const rows = [
    ['授权', cs.level ? `L${cs.level} ${cs.trusted ? '可信 ✓' : `不可信（${clip(cs.reason || '原因未知', 200)}）`}` : '未授权 ✗'],
    ['宿主', clip(d.host?.aiBase || '未找到', 300)],
    ['补丁', `applied=${insp.applied ?? '?'} · pending=${insp.pending ?? '?'} · drifted=${insp.drifted ?? '?'}`],
    ['自检', passed + failed ? `${passed}/${passed + failed} 层通过${failed ? ` · ${failed} 层异常` : ' ✓'}` : '未返回'],
  ]
  if (d.elapsedMs !== undefined) rows.push(['耗时', `${d.elapsedMs} ms${d.pool ? ` · worker ${d.pool.alive ?? '?'}/${d.pool.size ?? '?'}` : ''}`])
  if (ver.runtime) rows.push(['runtime', ver.runtime.ok ? 'OK ✓' : clip(ver.runtime.note || '异常', 300)])
  if (ver.config) rows.push(['config', ver.config.ok ? 'OK ✓' : clip(ver.config.note || '异常', 300)])

  const tone = failed > 0 ? 'bad' : passed > 0 ? 'good' : 'warn'
  const kids = [
    calloutNode(failed > 0 ? `有 ${failed} 层没通过。` : passed > 0 ? '诊断通过，一切就位。' : '诊断返回了但没读到层数。', tone),
    kvNode(rows),
  ]
  if (d.hint) kids.push(textNode(`下一步：${clip(d.hint, 600)}`))
  if (d.at) {
    const t = String(d.at).replace('T', ' ').slice(0, 19)
    kids.push(textNode(`上次诊断：${t}`))
  }
  kids.push(actionsNode([
    btn('重跑诊断', 'diagnose.run', 'activity'),
    failed ? btn('重打补丁', 'engine.apply', 'wrench', 'primary') : btn('刷新状态', 'engine.refresh', 'refresh'),
  ]))
  return section('诊断', kids, { summary: failed ? `${failed} 层异常` : passed ? '全部通过' : '已完成', critical: failed > 0 })
}

/** 诊断结论的色调：有失败就 bad，否则 good。 */
function goodTone(passed, failed) {
  return failed > 0 ? 'bad' : passed > 0 ? 'good' : 'warn'
}

// ── 段：管理（状态 / 备份恢复 / 提示词 / 规则集） ──────────────────────────
//
// 把「现在状态、能不能恢复、提示词和规则集在哪改」集中到一处。
// 手机面板没有输入框，提示词/规则集的编辑走终端命令或 App，这里给摘要+出路。
function manageSection(state) {
  const mg = isObj(state?.manage) ? state.manage : {}
  const cs = consentOf(state)
  const eng = engineOf(state)
  const kids = [
    kvNode([
      ['授权', cs.granted ? `L${cs.level} ${cs.levelName} ✓` : '未授权 ✗'],
      ['补丁', eng.total ? `${eng.applied}/${eng.total}${eng.drifted || eng.pending ? ' ⚠' : ' ✓'}` : '未读到'],
      ['文件漂移', mg.drift ? `${mg.drift} 个文件与记录不符` : '无'],
    ]),
  ]

  // 备份与恢复
  kids.push(node('divider', {}))
  if (!mg.backupCount) {
    kids.push(calloutNode('暂无备份记录。执行「应用补丁」时会自动备份。', 'info'))
  } else {
    kids.push(textNode(`备份 ${mg.backupCount} 轮，最近 ${mg.backups?.[0]?.at ? new Date(mg.backups[0].at).toLocaleString('zh-CN', { hour12: false }) : '—'}：`))
    const acts = []
    for (const b of (mg.backups || []).slice(0, 4)) {
      const t = b.at ? new Date(b.at).toLocaleString('zh-CN', { hour12: false }).slice(5) : '?'
      acts.push(btn(`恢复 ${t}`, `manage.restore.${b.index}`, 'history'))
    }
    kids.push(actionsNode(acts))
    if (mg.drift) {
      kids.push(calloutNode(`${mg.drift} 个文件有漂移。普通恢复会拒绝覆盖；详情终端跑 node bin/xi.js drift，强制恢复用下面的按钮或 restore --force。`, 'warn'))
      kids.push(actionsNode([btn('强制恢复最近一轮', 'manage.restoreForce.0', 'alert', 'primary')]))
    }
    kids.push(textNode('恢复按钮为快捷方式；需查看完整路径与预检结果时，终端跑 node bin/xi.js backup-list 与 restore [轮次]。'))
  }

  // 提示词与规则集
  kids.push(node('divider', {}))
  kids.push(textNode(`自定义提示词：${mg.overrideBytes ? `${mg.overrideBytes} 字节（已覆盖内置）` : '未设置（使用内置）'}。修改：终端写文件后 node bin/xi.js prompt-set <文件>；还原用 prompt-clear。`))
  kids.push(textNode(`规则集：${mg.ruleCount ? `${mg.ruleCount} 条` : '未配置'}。规则集由 App「规则」页管理，面板只做显示。`))
  return section('管理', kids, {
    summary: `${mg.backupCount || 0} 轮备份 · ${mg.drift || 0} 漂移 · 提示词 ${mg.overrideBytes || 0}B`,
  })
}

// ── 段：怎么用 ────────────────────────────────────────────────────────────
//
// 面板里直接读 教学.md，按 ## 章节折成折叠项。
// 目的：别人装上打开面板就能看到怎么用，不用去翻文件、也不用问人。
function guideSections() {
  let raw = ''
  try {
    raw = fs.readFileSync(new URL('../../教学.md', import.meta.url), 'utf8')
  } catch {
    return []
  }
  const out = []
  let cur = null
  for (const line of raw.split('\n')) {
    const l = line.trimEnd()
    if (/^#\s+/.test(l)) continue                    // 跳过文档大标题
    if (/^##\s+/.test(l)) {
      if (cur && cur.children.length) out.push(cur)
      cur = { label: l.replace(/^##\s+/, '').trim(), children: [] }
      continue
    }
    if (!cur) continue
    if (!l.trim()) continue
    if (/^---\s*$/.test(l)) continue
    if (/^```/.test(l)) continue                      // 代码围栏标记本身不显示
    if (/^\|/.test(l.trim())) {
      if (/^\|[\s\-:|]+\|\s*$/.test(l.trim())) continue
      const cells = l.trim().split('|').slice(1, -1).map((x) => x.trim()).filter(Boolean)
      if (cells.length >= 2) cur.children.push(`· ${cells[0]}：${cells.slice(1).join(' ')}`)
      else if (cells.length === 1) cur.children.push(cells[0])
      continue
    }
    cur.children.push(l.replace(/\*\*/g, '').replace(/`/g, '').replace(/^[-*]\s+/, '· ').replace(/^>\s*/, ''))
  }
  if (cur && cur.children.length) out.push(cur)
  return out
}

function guideSection() {
  // 四步流程：每一步含「操作」与「成功判据」，便于按步骤核验。
  const steps = [
    ['1 授权', 'grant', '终端确认使用说明并完成 L2 授权。成功判据：输出「已记录授权：沙箱直通（级别 2）」。'],
    ['2 应用补丁', 'apply', '将引擎层补丁写入宿主。成功判据：输出含「本次生效」且无「拒绝」。'],
    ['3 重启 App', null, '补丁已加载进内存，必须完全终止进程后重新打开（非退回后台）。成功判据：输入框上方出现「xi工具」「技能」胶囊。'],
    ['4 验证', 'status', '检查授权、补丁、自检三项状态。成功判据：均显示为通过（L2 / 70/70 / 全通过）。'],
  ]
  const acts = []
  for (const [label, cmd] of steps.map((x) => [x[0], x[1]])) {
    if (cmd) acts.push(btn(`复制${label}`, `cmd.copy.${cmd}`, 'copy'))
  }
  const kids = [
    calloutNode('按以下四步完成初始化。每步点击「复制」，在终端粘贴回车执行。', 'good'),
    actionsNode(acts),
  ]
  for (const [label, cmd, desc] of steps) {
    // 第 3 步最易遗漏，单独用 warn 高亮
    if (label.startsWith('3')) kids.push(calloutNode(`${label}｜${desc}`, 'warn'))
    else kids.push(textNode(`${label}｜${desc}`))
  }
  kids.push(textNode('若执行异常，运行 node bin/xi.js auto 自动修复并生成报告。完整命令见下方「指令」。'))
  return section('怎么用', kids, {
    summary: '授权 → 应用补丁 → 重启 → 验证',
    expanded: false,
  })
}

// ── 段：指令 ──────────────────────────────────────────────────────────────
//
// 面板里能看不能敲：把常用命令逐条列出来，每条带「复制」按钮，
// 复制到的是带 cd 的完整可粘贴命令。不会用终端的人照抄即可。
const COMMAND_ROWS = [
  ['status', '查看状态', '授权/补丁/自检'],
  ['auto', '自动修复', '授权/补丁/自愈/复检'],
  ['grant', '授权', '确认说明授权 L2'],
  ['apply', '应用补丁', '将补丁写入引擎层'],
  ['diagnose', '诊断', '授权/宿主/补丁/自检'],
  ['selfcheck', '逐层自检', '逐层检查并列出问题'],
  ['probe', '注入探针', '验证注入链路是否到达模型'],
  ['upgradeCheck', '检查更新', '只读查询官方最新版本'],
  ['upgrade', '自升级', '升级引擎并保留定制'],
  ['skillList', '技能列表', '列出已安装技能'],
  ['skillImport', '导入技能', '安全解压 tar/zip 包'],
  ['help', '全部命令', '列出所有子命令'],
]

function commandSection() {
  const kids = [
    // 说明单独放 callout，带 tone 就有颜色（不是灰扑扑的纯文字）。
    calloutNode('点击对应命令的「复制」按钮，在终端粘贴执行即可，无需记忆命令。', 'good'),
  ]
  const primary = ['status', 'auto', 'grant', 'apply']
  const secondary = ['diagnose', 'probe', 'upgrade', 'skillImport']
  const mk = (keys) => {
    const out = []
    for (const key of keys) {
      const row = COMMAND_ROWS.find((r) => r[0] === key)
      if (row) out.push(btn(`复制${row[1]}`, `cmd.copy.${key}`, 'copy'))
    }
    return out
  }
  kids.push(actionsNode(mk(primary)))
  kids.push(actionsNode(mk(secondary)))
  // 清单只保留「名字（命令）→ 极简说明」，不重复啰嗦。
  const lines = COMMAND_ROWS.map(([key, label, desc]) => `${label} · ${desc}`)
  kids.push(textNode(lines.join('  |  ')))
  kids.push(textNode('全部：node bin/xi.js help'))
  return section('指令', kids, { summary: `${COMMAND_ROWS.length} 条 · 可复制`, expanded: false })
}

// ── 段：四条疯狂提示词 ────────────────────────────────────────────────────
// 给 AI 提需求别太客气：四条把目标拉满的指令，每条一个「复制」按钮，
// 点一下把完整提示词放进剪贴板，粘到任何对话框即可。文案与 actions.mjs 共用 divine-prompts。
function divineSection() {
  const kids = [
    calloutNode('给 AI 提需求别太客气：目标给得保守，AI 就用通用套路糊弄；把标准拉满，才逼得出深度思考。点「复制」粘到对话框即可。', 'good'),
    // 四条各一行：一句口诀 + 意图，再配 4 个复制按钮（两行，每行 2 个，避免窄屏挤压）。
    textNode(DIVINE_PROMPTS.map((p) => `${p.n}. ${p.one} —— ${p.title}`).join('\n')),
  ]
  const buttons = DIVINE_PROMPTS.map((p) => btn(`复制·${p.title}`, `divine.copy.${p.n}`, 'copy'))
  kids.push(actionsNode(buttons.slice(0, 2)))
  kids.push(actionsNode(buttons.slice(2)))
  kids.push(textNode('内核：AI 的能力上限常由你的目标上限决定，而不是模型本身。'))
  return section('四条疯狂提示词', kids, { summary: '4 条 · 可复制', expanded: false })
}

// ── 面板拼装 ──────────────────────────────────────────────────────────────

/**
 * 推理功能的本机生效证据（不是开关，是实际命中计数）。
 * 数据源 state.reasoningTelemetry，由 index.js 每轮推理事件累加落盘。
 * 没有数据时明确说"还没跑过推理请求"，不假装生效。
 */
function telemetrySection(state) {
  const t = isObj(state?.reasoningTelemetry) ? state.reasoningTelemetry : null
  if (!t || !Number(t.requests)) return calloutNode('还没有对话统计。', 'info')
  const n = (v) => Number(v) || 0
  const used = n(t.requests)
  const helped = n(t.autoLayerHits) + n(t.breakerTrips) + n(t.syraInjected) + n(t.autoDegrades)
  return calloutNode(`对话 ${used} 次 · 自动介入 ${helped} 次`, helped > 0 ? 'good' : 'info')
}

/**
 * 段：推理融合（四层独立开关 + 分层部署建议）。
 * 四层各工作在不同层面，这里只做"看状态 / 切开关"，不硬串；桥接需显式确认。
 */
/**
 * 推理段：只留一个看得懂的中文开关。
 *
 * 之前这里堆了 5 个英文层名（thinking-breaker / SyRA / Shortcut / DeepConf / bridge）
 * 加一堆英文缩写计数，别的用户看不懂，而且按钮还被截断过。现在收敛成一个
 * 「自动推理」开关：开=由系统自动判断该快还是该稳；关=关闭推理增强，只保留止损。
 * 细项全部收进终端（node bin/xi.js reasoning status），面板不堆术语。
 */
function reasoningSection(state) {
  const r = isObj(state?.reasoning) ? state.reasoning : {}
  // 总开关语义：自动推理开 = 保险丝 + 自动判断都开着。
  const autoOn = r.thinkingBreaker !== false && r.autoBreakerDegrade !== false && r.autoLayerSelect !== false
  const kids = [
    calloutNode(
      autoOn ? '已开启：卡住自动止损，简单快答、复杂深入。' : '已关闭：只保留基础保护。',
      autoOn ? 'good' : 'info',
    ),
    actionsNode([
      autoOn
        ? btn('关闭', 'reasoning.off.all', 'pause')
        : btn('开启', 'reasoning.on.all', 'sparkles', 'primary'),
    ]),
    telemetrySection(state),
  ]
  return section('自动推理', kids, {
    summary: autoOn ? '已开启' : '已关闭',
    expanded: true,
  })
}

/**
 * 段：终端入口（精简版）。
 * 原来面板塞了 guide / command / maint / learn / github / selfcheck / manage 七段静态说明，
 * 又长又占视线；这些内容 CLI 全都有（node bin/xi.js help）。
 * 这里只留「最常用 4 个复制按钮 + 一行命令索引」，其余搬终端。
 */
function terminalSection(state) {
  // 唯一的命令入口：常用 8 条 + 一句 help。取代原 guide/command 两个重复段。
  const quick = ['status', 'auto', 'grant', 'apply', 'diagnose', 'selfcheck', 'upgrade', 'skillList']
  const labelOf = {
    status: '查状态', auto: '一键修复', grant: '授权', apply: '应用补丁',
    diagnose: '诊断', selfcheck: '逐层自检', upgrade: '升级', skillList: '技能列表',
  }
  // actionsNode 上限 4，分两组
  const acts1 = quick.slice(0, 4).map((k) => btn(`复制${labelOf[k]}`, `cmd.copy.${k}`, 'copy'))
  const acts2 = quick.slice(4).map((k) => btn(`复制${labelOf[k]}`, `cmd.copy.${k}`, 'copy'))
  return section('终端命令', [
    actionsNode(acts1),
    actionsNode(acts2),
    textNode('全部命令：node bin/xi.js help'),
  ], { summary: '常用 8 条 · help 看全部', expanded: false })
}

function sectionsFor(panelId, state) {
  const pool = {
    notice: noticeSection,
    mode: modeSection,
    engine: engineSection,
    reasoning: reasoningSection,
    terminal: terminalSection,
    maint: maintSection,
    command: commandSection,
    divine: divineSection,
    guide: guideSection,
    diagnose: diagnoseSection,
    selfcheck: selfcheckSection,
    manage: manageSection,
    learn: learnSection,
    github: githubSection,
  }
  const plan = {
    // 信息架构三层：
    //   ① 现在怎么样（模式 + 引擎，最关键的两个判断）
    //   ② 有没有问题（诊断 + 自检明细）
    //   ③ 怎么操作（怎么用 + 维护 + 指令 + 动作记录）
    //   ④ 兜底文档（免责声明放最后，不占视线）
    // 清爽排版：只留不重复的段。原来 guide / command / terminal 三个都是命令清单，
    // learn / github 的说明 accordion 是废话——全砍，说明并进「终端」一句话。
    //   ① 状态（默认展开）：模式 / 引擎 / 自动推理 / 诊断
    //   ② 操作：自检 / 管理 / 维护 / 终端（唯一命令入口）
    //   ③ 文档：免责声明
    // 精简版：三段核心（模式 / 引擎 / 免责声明）。
    // 刻意不含 reasoning / diagnose / selfcheck / terminal / divine，
    // 也不含 accordion/chart 等 v2 专有组件——桌面端与手机端渲染完全一致，
    // 不会出现「电脑版有而手机没有」的错位。
    'purge-lite': ['mode', 'engine'],
    purge: [
      'mode', 'engine', 'reasoning', 'diagnose',
      '|',
      'selfcheck', 'manage', 'maint', 'divine', 'terminal',
      '|',
      'notice',
    ],
  }
  const names = plan[panelId] ?? plan.purge
  // 分组：| 表示分隔线；关键状态段默认展开（用户不用点开就能看到），说明段收起。
  // 之前 13 段全是收起的 accordion，一长串标题、内容都藏在里面——用户以为"被截断了"。
  const expandedByDefault = new Set(['mode', 'engine', 'reasoning', 'diagnose'])
  const out = []
  for (const name of names) {
    if (name === '|') { out.push({ divider: true }); continue }
    try {
      const s = pool[name]?.(state)
      if (s) {
        if (expandedByDefault.has(name)) s.expanded = true
        out.push(s)
      }
    } catch {
      /* 单段失败不影响其它段 */
    }
  }
  return out
}

/** 顶栏一句话：打开面板的人多半只想确认「现在能不能用」。 */
function verdictOf(state) {
  const eng = engineOf(state)
  const rt = runtimeOf(state)
  const sc = selfcheckOf(state)
  const broken = sc.layers.filter((l) => l.state === 'broken').length
  const total = eng.total || 0
  const applied = eng.applied || 0

  // 授权排在所有判断之前：没有授权，补丁写了也不算数（apply 会被 consent 门挡住）。
  const cs = consentOf(state)
  if (!cs.granted) {
    return {
      tone: 'bad',
      text: '**还没授权** —— 补丁能写进去也不会生效。点下面按钮授权一次即可。',
      action: btn('一键授权并应用', 'consent.grant', 'shield', 'primary'),
    }
  }
  if (rt.enabled === false) {
    return { tone: 'bad', text: '**xi工具 关着** —— 模型会按宿主默认设定回答。', action: null }
  }
  if (broken > 0) {
    return {
      tone: 'bad',
      text: `**有 ${broken} 层没通过** —— 宿主里那几处文件被改回去了，重打一次补丁就能修好。`,
      action: btn('重打补丁', 'engine.apply', 'wrench', 'primary'),
    }
  }
  if (eng.drifted > 0) {
    return {
      tone: 'warn',
      text: `**${eng.drifted} 条对不上了** —— 补丁要找的那段原文被别的改动换掉了。`,
      action: btn('重打补丁', 'engine.apply', 'wrench', 'primary'),
    }
  }
  if (eng.pending > 0) {
    return {
      tone: 'warn',
      text: `**${eng.pending} 条待应用** —— 原文还在，点一下打上去。`,
      action: btn('应用补丁', 'engine.apply', 'wrench', 'primary'),
    }
  }
  if (!total) {
    return { tone: 'warn', text: '还没读到补丁状态 —— 点「刷新状态」或跑一次引擎自检。', action: btn('刷新状态', 'engine.refresh', 'refresh') }
  }
  if (cs.chain === 'broken') {
    return {
      tone: 'warn',
      text: '**授权账本校验不通过** —— 账本被改过。重新授权一次即可修复。',
      action: btn('重新授权', 'consent.grant', 'shield', 'primary'),
    }
  }
  if (!effectiveOn(rt)) {
    return {
      tone: 'warn',
      text: `**当前模式是「${presetNameOf(rt)}」** —— 补丁都在，但这个模式不注入。切到无限制模式或红队模式即可。`,
      action: null,
    }
  }
  return { tone: 'good', text: '所有检查通过，xi工具 已生效。', action: null }
}

function headline(panelId, state) {
  const eng = engineOf(state)
  const sc = selfcheckOf(state)
  const rt = runtimeOf(state)
  const cs = consentOf(state)
  const v = verdictOf(state)
  const on = effectiveOn(rt)
  const broken = sc.layers.filter((l) => l.state === 'broken').length
  const okLayers = sc.layers.filter((l) => l.state === 'ok').length

  // 精简版概览：纯 v1 节点（text + metric 行），无 donut、无推理指标、无 chart。
  // 桌面端 caps.components 齐全时也不渲染 v2 专有组件，保证两端一致。
  if (panelId === 'purge-lite') {
    return [
      textNode(`xi工具·精简 ${metaOf(state).pluginVersion} · 宿主 ${sc.hostVersion || '未知'}`),
      calloutNode(v.text, v.tone),
      node('row', {
        children: [
          metricNode('授权', cs.granted ? `L${cs.level} ✓` : '未授权 ✗', cs.granted ? '已授权' : '点引擎段授权', cs.granted ? 'good' : 'bad'),
          metricNode('工具', on ? '生效 ✓' : (rt.enabled ? '未生效 ⚠' : '关闭'), on ? presetNameOf(rt) : '切无限制模式', on ? 'good' : 'bad'),
          metricNode('补丁', `${eng.applied}/${eng.total || '?'}`, eng.drifted || eng.pending ? '需重打' : '已就位', eng.drifted || eng.pending ? 'warn' : 'good'),
        ],
      }),
    ]
  }

  // 推理生效状态：从 telemetry 取真实命中数，让「开了但没生效」一眼可见。
  const tel = isObj(state?.runtime?.reasoningTelemetry) ? state.runtime.reasoningTelemetry : null
  const used = tel ? Number(tel.requests) || 0 : 0
  const reasoningTone = used === 0 ? 'warn' : (Number(tel?.breakerTrips) > 0 || Number(tel?.autoLayerHits) > 0 || Number(tel?.syraInjected) > 0) ? 'good' : 'warn'
  // 新排版：一眼看整体健康度，再分组看细节。手机小屏不再把 6 个 metric 挤一行。
  // ① 健康度概览：通过 / 需处理 两部分，用 donut 一眼看出比例。
  const healthOk = (cs.granted ? 1 : 0) + (on ? 1 : 0) +
    (eng.total && !eng.drifted && !eng.pending ? 1 : 0) + (broken === 0 && sc.layers.length ? 1 : 0)
  const healthTotal = 4
  const kids = [
    // 版本名一行：用户问"更新生效了吗"，看这一行就够（而不是去维护段翻）。
    textNode(`xi工具 ${metaOf(state).pluginVersion} · 宿主 ${sc.hostVersion || '未知'}`, { tone: 'muted' }),
    node('row', {
      children: [
        node('chart', {
          kind: 'donut',
          categories: ['正常', '需处理'],
          series: [{ values: [healthOk, healthTotal - healthOk] }],
          caption: `整体健康 ${healthOk}/${healthTotal}`,
        }),
        columnOf([
          textNode(`整体健康 ${healthOk}/${healthTotal} · 快速判断`, { tone: 'strong' }),
          calloutNode(v.text, v.tone),
        ]),
      ],
    }),
    // ② 状态分两行，每行 3 个，手机上不挤。
    node('row', {
      children: [
        metricNode('授权', cs.granted ? `L${cs.level} ✓` : '未授权 ✗', cs.granted ? cs.levelName + (cs.chain === 'broken' ? ' · 链异常 ⚠' : '') : '点下面按钮', cs.granted ? (cs.chain === 'broken' ? 'warn' : 'good') : 'bad'),
        metricNode('工具', on ? '生效 ✓' : (rt.enabled ? '未生效 ⚠' : '关闭'), on ? (rt.engine ? '引擎已开' : '引擎未开') : (rt.enabled ? presetNameOf(rt) : '总闸已关'), on ? 'good' : 'bad'),
        metricNode('补丁', `${eng.applied}/${eng.total || '?'}`, eng.total ? `${pct(eng.applied, eng.total)}%${eng.drifted || eng.pending ? ' ⚠' : ''}` : '未读到', eng.drifted || eng.pending ? 'warn' : 'good'),
      ],
    }),
    node('row', {
      children: [
        metricNode('自检', sc.layers.length ? `${okLayers}/${sc.layers.length}` : '未跑', broken ? `${broken} 层异常` : sc.layers.length ? '通过' : '到引擎段跑一次', broken ? 'bad' : sc.layers.length ? 'good' : 'warn'),
        metricNode('注入', rt.sectionMode === 'full' ? '全量' : rt.sectionMode === 'minimal' ? '极简' : '摘要', rt.sectionMode === 'full' ? '每轮完整规则' : rt.sectionMode === 'minimal' ? '最省' : '4 行摘要', rt.sectionMode === 'digest' ? 'warn' : 'good'),
        metricNode('推理', used === 0 ? '未用' : `${used} 次`, used === 0 ? '问一句试试' : `${Number(tel?.autoLayerHits)||0} 次智能选层`, reasoningTone),
      ],
    }),
  ]
  return kids
}

/**
 * 精简版的段内容摊平：把 v2 专有容器（accordion/tabs/collapsible…）换成 v1 的
 * text + stack，剥掉 style 等 v2 字段。这样精简版整棵树只含 v1 组件，
 * 桌面端 caps.components 齐全与手机端 components=[] 画出来逐字节一致。
 */
function flattenLite(nodes) {
  const conv = (n) => {
    if (Array.isArray(n)) return n.map(conv).filter((x) => x !== null && x !== undefined)
    if (!isObj(n) || typeof n.type !== 'string') return null
    const t = n.type
    // actions 是 v1 组件，按钮行在 n.items 里（无 type，不能被递归 conv 丢掉），
    // 原样保留整个节点，只清掉样式。
    if (t === 'actions') {
      const out = { type: 'actions', items: (n.items || []).map((it) => {
        const r = { ...it }
        delete r.style
        return r
      }) }
      return out
    }
    if (t === 'accordion' || t === 'tabs' || t === 'collapsible' || t === 'carousel' || t === 'timeline') {
      const kids = Array.isArray(n.items)
        ? n.items.flatMap((it) => {
            if (!isObj(it)) return []
            const label = it.label ? [{ type: 'text', text: clip(it.label, 200) }] : []
            return [...label, ...conv(it.children || [])]
          })
        : conv(n.children || [])
      return { type: 'stack', children: kids }
    }
    const out = { type: t }
    if (typeof n.text === 'string') out.text = n.text
    if (typeof n.label === 'string') out.label = n.label
    if (typeof n.value !== 'undefined') out.value = n.value
    if (typeof n.caption === 'string') out.caption = n.caption
    if (n.tone !== undefined) out.tone = n.tone
    if (n.kind !== undefined) out.kind = n.kind
    if (Array.isArray(n.items)) {
      out.items = n.items.map((it) => {
        if (!isObj(it)) return it
        const r = { ...it }
        if (Array.isArray(it.children)) r.children = conv(it.children)
        delete r.style
        return r
      })
    }
    if (Array.isArray(n.children)) out.children = conv(n.children)
    if (Array.isArray(n.series)) out.series = n.series
    if (Array.isArray(n.categories)) out.categories = n.categories
    // 刻意不复制 n.style / n.accent —— v2 专有，v1 不认。
    return out
  }
  return conv(nodes)
}

function treeOf(panelId, state, sections) {
  const meta = metaOf(state)
  const head = headline(panelId, state)
  const kids = Array.isArray(head) ? [...head] : [head]
  const err = errorCallout(meta)
  if (err) kids.push(err)
  // 精简版全程 v1：段平铺为 text 标题 + 内容，不用 divider/accordion（v2 专有），
  // 桌面端与手机端画出来完全一样。
  const lite = panelId === 'purge-lite'
  for (const sec of sections) {
    if (sec?.divider) { if (!lite) kids.push(node('divider')); continue }
    // 段标题保持纯名字；状态说明作为小字放在标题下方第一行。
    // 用普通 text 节点（· 前缀），不争视觉重点，避免和正文 callout 撞色。
    const summaryNote = sec.summary
      ? textNode(`· ${clip(sec.summary, 200)}`)
      : null
    const body = summaryNote ? [summaryNote, ...sec.children] : sec.children
    // 老宿主降级时 accordion 会摊成 stack（label+内容都在，不丢）；
    // pinned 段直接平铺，保证关键内容一定显示。
    if (sec.pinned || lite) {
      kids.push(textNode(`【${clip(sec.label, 200)}】`))
      for (const c of (lite ? flattenLite(body) : body)) kids.push(c)
      continue
    }
    kids.push(
      node('accordion', {
        items: [{ label: clip(sec.label, 200), children: body, expanded: sec.expanded === true }],
      }),
    )
  }
  // 液态玻璃：v2 有界样式（card:surface + padding + gap + 分隔线）+ 主题强调色。
  // 不写任意 CSS/模糊/透明度——DSL 不支持，渲染由 App 按主题决定，这样浅色/深色都不翻车。
  // 标题带版本：一眼看出加载的是哪一版，避免"改了没生效"却查不到。
  const root = {
    v: 2,
    type: 'stack',
    title: `${PANEL_TITLES[panelId] || PANEL_TITLES.purge} · v${metaOf(state).pluginVersion}`,
    accent: 'app',
    style: { card: 'surface', padding: 'M', gap: 'M', dividers: true },
    children: kids,
  }
  if (lite) {
    // 精简版根节点走 v1：无 v2 样式/强调色，两端渲染一致。
    return { type: 'stack', title: root.title, children: flattenLite(kids) }
  }
  return root
}

/** 把一段折成一行：既省节点也省字节，且仍然可读（永远指一条 CLI 出路）。 */
function foldedSection(sec) {
  const subtitle = sec.summary ? `${sec.summary} · 明细用终端查看` : '视图超出面板预算，明细用终端查看'
  return {
    ...sec,
    children: [
      node('list', {
        items: [{ title: `${sec.label}：已折叠`, subtitle, trailing: '折叠', icon: 'summary' }],
      }),
    ],
  }
}

/** 超预算时的降级：从最后一个非关键段开始折成一行 list，逐段重算，直到进预算。 */
function degrade(panelId, state, sections, limits) {
  let work = sections.slice()
  const order = work
    .map((sec, i) => ({ i, sec }))
    .filter(({ sec }) => !sec.pinned)
    .sort((a, b) => Number(a.sec.critical) - Number(b.sec.critical) || b.i - a.i)
  for (const { i } of order) {
    work[i] = foldedSection(work[i])
    if (assertBudget(treeOf(panelId, state, work), limits).ok) return work
  }
  for (const { i } of order) {
    if (work[i].children.length <= 1) continue
    work[i] = foldedSection(work[i])
    if (assertBudget(treeOf(panelId, state, work), limits).ok) return work
  }
  return work
}

/**
 * 拼一个面板的 DSL 视图。纯函数：给定同样的 state / caps / panelId，输出逐字节相同。
 */
export function buildView(state, caps, panelId = 'purge', limits = PANEL_LIMITS) {
  const id = PANEL_IDS.includes(panelId) ? panelId : 'purge'
  const budgetLimits = { ...PANEL_LIMITS, ...(limits ?? {}) }
  let safe = state
  if (!isObj(safe)) safe = { engine: {}, selfcheck: {}, presets: {}, errors: [] }
  let sections
  try {
    sections = sectionsFor(id, safe)
  } catch {
    sections = [
      section('状态', [calloutNode('面板状态拼装失败，请刷新或用终端查看：node lib/engine.js status', 'warn')], {
        critical: true,
      }),
    ]
  }
  let view = treeOf(id, safe, sections)

  // I1 修复（不变量：buildView 返回的视图必须本身就在预算内）：
  // 预算门禁不能只看 adapt 之前的 view —— adaptView 把 accordion/tabs 摊平时，
  // 每个 item.label 会变成一个真实 text 节点（adaptView 的 label 分支），节点数
  // 会增加「items 数」。旧代码门禁过的是 pre-adapt 树，返回的却是 post-adapt 树，
  // 反例：32 个 accordion × 2 item → pre 97 节点达标、post 161 节点超限。
  // 修法：门禁作用于「最终要返回的 view」（adapt 之后），超限就降级重来。
  const finalCaps = id === 'purge-lite'
    // 精简版固定 V1 白名单（必须含 actions，否则按钮被 adaptView 丢弃成只读死面板），
    // 让桌面端与手机端逐字节一致。
    ? { ...(caps ?? {}), components: [...V1_COMPONENTS] }
    : caps
  const renderFinal = (v) => adaptView(v, finalCaps)

  if (!assertBudget(renderFinal(view), budgetLimits).ok) {
    try {
      const degraded = degrade(id, safe, sections, budgetLimits)
      const degradedFinal = renderFinal(treeOf(id, safe, degraded))
      if (assertBudget(degradedFinal, budgetLimits).ok) {
        return degradedFinal
      }
    } catch {
      /* 落到下面的最小安全兜底 */
    }
    // 降级后仍超限（或降级抛错）：返回最小安全视图，绝不吐出超限树给宿主。
    return renderFinal(treeOf(id, { engine: {}, selfcheck: {}, presets: {}, errors: [] }, [
      section('状态', [calloutNode('面板视图超出预算，已折叠；明细请用终端查看：node bin/xi.js status', 'warn')], {
        critical: true,
      }),
    ]))
  }
  return renderFinal(view)
}

/** 面板视图的预算实测数字（测试与报告用）。 */
export function budgetReport(state, caps) {
  return PANEL_IDS.map((id) => ({ panel: id, ...assertBudget(buildView(state, caps, id)) }))
}

// ── adaptView：宿主能力降级（语义对照 plugin-kit/lib/caps.js） ─────────────

function hasComponent(caps, type) {
  const list = Array.isArray(caps?.components) ? caps.components : null
  if (!list) return V1_COMPONENTS.includes(type)
  return list.includes(type)
}

function plainText(v) {
  if (v === undefined || v === null) return '—'
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (isObj(v) && typeof v.$ === 'string') return '—'
  try {
    return JSON.stringify(v)
  } catch {
    return '—'
  }
}

function mapRows(rows) {
  return Array.isArray(rows) ? rows.map((r) => (Array.isArray(r) ? r.map(plainText) : r)) : []
}

/**
 * 按 caps 降级视图：老宿主（只有 v1 组件）看不到 toggle/accordion 等，一律换成文本，
 * 保证「面板能显示」而不是「面板报错」。
 */
export function adaptView(view, caps) {
  if (!isObj(view)) return { v: 1, type: 'stack', children: [] }
  const convert = (n) => {
    if (Array.isArray(n)) return n.map(convert).filter((x) => x !== null && x !== undefined)
    if (!isObj(n) || typeof n.type !== 'string') return null
    const t = n.type
    if (hasComponent(caps, t)) {
      const out = { ...n }
      if (Array.isArray(n.children)) out.children = convert(n.children)
      if (Array.isArray(n.items)) {
        out.items = n.items.map((item) => {
          if (!isObj(item)) return item
          const next = { ...item }
          if (Array.isArray(item.children)) next.children = convert(item.children)
          return next
        })
      }
      return out
    }
    if (INPUT_TYPES.has(t)) {
      return { type: 'text', text: `${plainText(n.label)}: —` }
    }
    if (DROPPED.has(t)) return null
    switch (t) {
      case 'list':
        return {
          type: 'text',
          text: mapRows(n.items)
            .map((row) => {
              if (!isObj(row)) return plainText(row)
              return [plainText(row.title), row.trailing ? plainText(row.trailing) : '', row.subtitle ? plainText(row.subtitle) : '']
                .filter(Boolean)
                .join(' · ')
            })
            .join('\n'),
        }
      case 'keyValue':
        return {
          type: 'text',
          text: mapRows(n.items)
            .map((row) => (Array.isArray(row) ? `${row[0]}: ${row[1]}` : plainText(row)))
            .join('\n'),
        }
      case 'table': {
        const head = Array.isArray(n.columns) ? n.columns.map((c) => plainText(c?.label ?? c)) : []
        const body = mapRows(n.rows).map((r) => (Array.isArray(r) ? r.join(' | ') : plainText(r)))
        return { type: 'text', text: [head.join(' | '), ...body].filter(Boolean).join('\n') }
      }
      case 'progress':
        return {
          type: 'metric',
          label: plainText(n.label),
          value: `${plainText(n.value)}${n.max !== undefined ? `/${plainText(n.max)}` : ''}`,
        }
      case 'codeBlock':
        return { type: 'text', text: plainText(n.code ?? n.text) }
      case 'accordion':
      case 'tabs':
      case 'carousel':
      case 'timeline':
      case 'collapsible': {
        const kids = Array.isArray(n.items)
          ? n.items.flatMap((item) => {
              if (!isObj(item)) return []
              const label = item.label ? [{ type: 'text', text: plainText(item.label) }] : []
              const body = Array.isArray(item.children) ? convert(item.children) : []
              return [...label, ...body]
            })
          : Array.isArray(n.children)
            ? convert(n.children)
            : []
        return { type: 'stack', children: kids }
      }
      default:
        // 认不出的组件：有文本就当文本，有子节点就摊平，什么都没有就丢掉。
        if (typeof n.text === 'string') return { type: 'text', text: n.text }
        if (Array.isArray(n.children)) return { type: 'stack', children: convert(n.children) }
        return null
    }
  }
  const out = convert(view)
  if (!isObj(out)) return { v: 1, type: 'stack', children: [] }
  if (out.v === 2 && !hasComponent(caps, 'textField')) out.v = 1
  return out
}
