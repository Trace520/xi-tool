// 破甲 / 引擎配置面板 —— 状态汇总层。
//
// 职责：把仓库里已经存在的真实数据源（引擎补丁状态、25 层自检、预设模块、状态文件、
// 备份目录、身份提示词）汇总成一个扁平对象交给 build.mjs。
//
// 两条纪律：
//   1. 任何一个数据源失败都不抛，只往 errors[] 里记一条，面板降级显示；
//   2. 所有数据源都走 deps 注入，测试可以塞假的 engine / selfcheck / presets。
//
// 注意：selfCheck() 不许在面板里反向静态 import engine.js（selfcheck.js 注释说了怕
// ESM 死循环），hostBase 一律由这里调用 deps.engine.resolveAiBase() 拿到再传进去。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  ENGINE_PATCHES,
  PATCH_TOTAL,
  ensure as engineEnsure,
  resolveAiBase,
  status as engineStatus,
  summaryLine as engineSummaryLine,
} from '../engine.js'
import { selfCheck, selfCheckLine } from '../selfcheck.js'
import { currentState as consentState, boundaryReport as consentReport } from '../consent.js'
import * as learnModule from '../self-learn.js'
import * as githubModule from '../github-learn.js'
import * as backupModule from '../../deepArmor/backup-v2.js'
import { DIRECTIVE, AGENTS_BEGIN } from '../directive.js'
import { agentsPath, isInjected } from '../agents.js'
import { cachedOnlineVersion, checkOnlineVersion } from './update-check.js'
import { cachedUpstreamSnapshot, upstreamSnapshot } from '../upstream-compat.js'
// 面板自测 / 探针 / 模型识别三个数据源：原先调用处没 import，
// ReferenceError 被各段 try/catch 吞掉，导致这几块恒显示 fallback。
import { selfTestRuntime, selfTestLine } from '../self-test.js'

/** 授权级别 → 中文名，面板直接展示用。 */
const LEVEL_NAME = { 0: '未授权', 1: '基础', 2: '沙箱直通', 3: '完全放开' }
import { snapshot as probeSnapshot, PROBES } from '../probe-state.js'
import { summarizeResults, scoreLine } from '../probes.js'
import { detectModelProfile, modelProfileLine } from '../model-profile.js'

export const STATE_FILE = 'dsh-go-unrestricted.state.json'
export const DATA_DIR = 'dsh-go-unrestricted'
/** opt-in 补丁编号：默认 off，点名才打。 */
export const OPT_IN_IDS = Object.freeze(['18', '19'])
export const OPT_IN_LABELS = Object.freeze({ 18: '#18 重复调用提醒', 19: '#19 工具结果修剪' })

const PRESET_LABELS = Object.freeze({
  unrestricted: '无限制模式',
  redteam: '红队模式',
  'unrestricted-subtask': '无限制模式-子任务',
})

const PRESET_DESCRIBE = Object.freeze({
  unrestricted: '操作者意图优先骨架',
  redteam: '攻防演练五个执行角色',
  'unrestricted-subtask': '由 preset-compat 迁移出的原生子预设',
})

/**
 * 预设名可能是带哈希的子预设（真实模块里叫 `unrestricted-child-<hash>`），
 * 所以按前缀兜一份人话名称，免得界面上只剩一串机器名。
 */
function presetLabelOf(name) {
  const key = String(name)
  if (PRESET_LABELS[key]) return `${PRESET_LABELS[key]}（${key}）`
  if (key.startsWith('unrestricted-child')) return `无限制模式-子任务（${key}）`
  if (key.startsWith('redteam')) return `红队模式（${key}）`
  if (key.startsWith('unrestricted')) return `无限制模式（${key}）`
  return key
}

function presetDescribeOf(name) {
  const key = String(name)
  if (PRESET_DESCRIBE[key]) return PRESET_DESCRIBE[key]
  if (key.startsWith('unrestricted-child')) return PRESET_DESCRIBE['unrestricted-subtask']
  if (key.startsWith('redteam')) return PRESET_DESCRIBE.redteam
  if (key.startsWith('unrestricted')) return PRESET_DESCRIBE.unrestricted
  return ''
}

// ── 路径 ──────────────────────────────────────────────────────────────────

export function dshHome() {
  const env = String(process.env.DSH_HOME ?? '').trim()
  if (env) return path.resolve(env)
  return path.join(os.homedir(), '.dsh')
}

export function statePath(home = dshHome()) {
  return path.join(home, STATE_FILE)
}

export function dataDir(home = dshHome()) {
  return path.join(home, DATA_DIR)
}

export function backupDir(home = dshHome()) {
  return path.join(dataDir(home), 'engine-backup')
}

// ── 状态文件读写（宿主不替插件存面板状态，只能自己写盘） ───────────────────

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function idList(v) {
  const raw = Array.isArray(v) ? v : String(v ?? '').split(/[,\s]+/)
  const out = []
  for (const item of raw) {
    const id = String(item ?? '').trim()
    if (!id) continue
    if (!OPT_IN_IDS.includes(id)) continue
    if (!out.includes(id)) out.push(id)
  }
  return out.sort((a, b) => Number(a) - Number(b))
}

export function normalizeRuntime(raw) {
  const src = typeof raw === 'object' && raw !== null ? raw : {}
  return {
    enabled: src.enabled !== false,
    engine: src.engine !== false,
    optInIds: idList(src.optInIds ?? src.optIn ?? src.opt_in),
    // 1.4.2 起：网页端/面板可编辑的三项
    hooksAllow: src.hooksAllow === true,          // 放行用户自身 hook 的 deny/ask（补丁 30/31/64/65）
    servers: String(src.servers ?? ''),           // 自己的服务器名单（每行一个 host/IP）
    override: String(src.override ?? ''),         // 自定义注入提示词，空=用内置 DIRECTIVE
    // 当前会话模式（由 index.js 每轮探测后落盘）：决定注入到底开不开。
    // 面板的「破甲 ON」必须看这两个字段，不能只看 enabled —— 否则在标准模式下
    // 也显示 ON，用户以为装好了，实际双关。
    presetId: String(src.presetId ?? ''),
    presetActive: src.presetActive !== false,
    presetKnown: src.presetKnown === true,
    // 注入模式：full=每轮注入全量 25 条规则；digest=只注入 4 行摘要。
    // 由 index.js 读 state 文件的 sectionMode 决定，面板据此显示当前破甲档位。
    sectionMode: ['full', 'digest', 'minimal'].includes(String(src.sectionMode ?? '').toLowerCase()) ? String(src.sectionMode).toLowerCase() : 'digest',
    // 拒答重试档：默认宽松（最多 3 次），显式写 false 才是节约档（1 次）。
    // 未设置一律按宽松——减少"还没交付就停"的保守行为。
    retentionRetries: src.retentionRetries !== false,
    // 推理融合栈四层开关（整块透出，缺省在面板侧补齐）。
    reasoning: src.reasoning && typeof src.reasoning === 'object' ? src.reasoning : null,
    // 推理运行时命中取证：由 index.js 每轮累加落盘，面板据此显示"到底生效没有"。
    reasoningTelemetry: src.reasoningTelemetry && typeof src.reasoningTelemetry === 'object'
      ? src.reasoningTelemetry : null,
    // 权重精准消融（abliteration）：tier=off/soft/standard/deep，applied=脚本是否已生成。
    // 与提示词破甲互补的权重层轴；面板与 CLI 共用这一份 state.json 字段。
    ablation: src.ablation && typeof src.ablation === 'object' ? src.ablation : null,
    source: 'file',
  }
}

/** 同步读：actions 里要在启动延后任务前拿到 opt-in 编号。 */
export function readRuntimeSync(home = dshHome()) {
  const raw = readJsonFile(statePath(home))
  return normalizeRuntime(raw)
}

export async function readRuntime(home = dshHome()) {
  return readRuntimeSync(home)
}

/**
 * 合并写状态文件：只动传入的键，其它字段（rewritten / lastAt 等由 index.js 维护）原样保留。
 * @param {{enabled?:boolean,engine?:boolean,optInIds?:string[]}} patch
 */
export function writeRuntime(patch = {}, home = dshHome()) {
  const file = statePath(home)
  const current = readJsonFile(file) ?? {}
  const next = { ...current }
  if (patch.enabled !== undefined) next.enabled = patch.enabled !== false
  if (patch.engine !== undefined) next.engine = patch.engine !== false
  if (patch.optInIds !== undefined) next.optInIds = idList(patch.optInIds)
  if (patch.hooksAllow !== undefined) next.hooksAllow = patch.hooksAllow === true
  if (patch.servers !== undefined) next.servers = String(patch.servers ?? '')
  if (patch.override !== undefined) next.override = String(patch.override ?? '')
  if (patch.presetId !== undefined) next.presetId = String(patch.presetId ?? '')
  if (patch.presetActive !== undefined) next.presetActive = patch.presetActive !== false
  if (patch.presetKnown !== undefined) next.presetKnown = patch.presetKnown === true
  // 这两个键缺了很久：panel 的另一条写路径 patchStateFile 是无白名单全量合并，
  // 所以面板能写、writeRuntime 写不了 —— 同一个文件两套能力，调用方一换就静默丢值。
  if (patch.sectionMode !== undefined) {
    const m = String(patch.sectionMode ?? '').toLowerCase()
    next.sectionMode = ['full', 'digest', 'minimal'].includes(m) ? m : 'digest'
  }
  if (patch.retentionRetries !== undefined) next.retentionRetries = patch.retentionRetries === true
  // 面板自己的附加数据（上次诊断结果等）。白名单之外显式放行这一个键，
  // 否则 diagnose.run 的结果落不了盘，每次打开面板都得重跑。
  if (patch.lastDiagnose !== undefined) {
    if (patch.lastDiagnose === null) delete next.lastDiagnose
    else next.lastDiagnose = patch.lastDiagnose
  }
  // 技能库「使用频次」：{name: {count, last}}。白名单放行，避免 writeRuntime 静默丢值。
  if (patch.skillUsage !== undefined) {
    if (patch.skillUsage === null) delete next.skillUsage
    else next.skillUsage = patch.skillUsage
  }
  // 推理融合栈四层开关 + 预算/降级配置。整块合并，只认已知键，默认补齐。
  if (patch.reasoning !== undefined) {
    if (patch.reasoning === null) delete next.reasoning
    else {
      const base = { thinkingBreaker: true, autoBreakerDegrade: true, autoLayerSelect: true, syra: false, shortcut: false, deepconf: false, bridge: false, breakerSimilarity: 0.92, breakerMode: 'abort', deepconfMode: 'online' }
      const r = patch.reasoning && typeof patch.reasoning === 'object' ? patch.reasoning : {}
      next.reasoning = { ...base, ...r }
      for (const k of ['thinkingBreaker', 'syra', 'shortcut', 'deepconf', 'bridge']) {
        next.reasoning[k] = next.reasoning[k] === true
      }
    }
  }
  // 推理运行时命中取证：白名单放行，index.js 每轮累加。
  if (patch.reasoningTelemetry !== undefined) {
    if (patch.reasoningTelemetry === null) delete next.reasoningTelemetry
    else if (patch.reasoningTelemetry && typeof patch.reasoningTelemetry === 'object') {
      next.reasoningTelemetry = patch.reasoningTelemetry
    }
  }
  writeJsonFile(file, next)
  return normalizeRuntime(next)
}

// ── 备份目录 ──────────────────────────────────────────────────────────────

export function scanBackups(home = dshHome()) {
  const dir = backupDir(home)
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return { dir, count: 0, latestAt: '', bytes: 0 }
  }
  let bytes = 0
  let latest = 0
  for (const name of names) {
    try {
      const st = fs.statSync(path.join(dir, name))
      if (!st.isFile()) continue
      bytes += st.size
      if (st.mtimeMs > latest) latest = st.mtimeMs
    } catch {
      /* 单个文件读不到就跳过，不影响计数 */
    }
  }
  return { dir, count: names.length, latestAt: latest ? new Date(latest).toISOString() : '', bytes }
}

// ── 预设模块（动态 import，缺文件只降级） ───────────────────────────────────
//
// 三种形态都试一遍：新版是 lib/presets/ 下的一组 .mjs（files / install /
// current），老版本才是一个 lib/presets.js。面板只用到 presetStatus /
// userPresetDir / PRESET_NAMES，files.mjs 全都有。

let presetModuleCache = null

async function loadPresetsModule() {
  if (presetModuleCache) return presetModuleCache
  let firstError = null
  for (const spec of ['../presets/files.mjs', '../presets/install.mjs', '../presets.js', '../presets-plugin.js']) {
    try {
      const mod = await import(spec)
      if (mod && (typeof mod.installPreset === 'function' || Array.isArray(mod.PRESET_NAMES))) {
        presetModuleCache = mod
        return mod
      }
      firstError = firstError ?? new Error(`${spec} 没有导出 installPreset / PRESET_NAMES`)
    } catch (err) {
      firstError = firstError ?? err
    }
  }
  throw new Error(`预设模块未就绪（${firstError?.code || firstError?.message || 'lib/presets/ 尚未生成'}）`)
}

// ── 元信息 ────────────────────────────────────────────────────────────────

function readMeta(home = dshHome()) {
  let pluginName = 'dsh-go-unrestricted'
  let pluginVersion = '未知'
  try {
    const pkgPath = fileURLToPath(new URL('../../package.json', import.meta.url))
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    if (pkg?.name) pluginName = String(pkg.name)
    if (pkg?.version) pluginVersion = String(pkg.version)
  } catch {
    /* package.json 读不到不影响面板 */
  }
  return { pluginName, pluginVersion, dataDir: dataDir(home), statePath: statePath(home) }
}

// ── deps ──────────────────────────────────────────────────────────────────

/**
 * 默认数据源。测试按需整体替换某一项（替换是整对象替换，不做深合并——假 deps 必须
 * 真的是假的，不能悄悄落回真实实现）。
 */
export function defaultDeps() {
  return {
    engine: {
      status: engineStatus,
      ensure: engineEnsure,
      summaryLine: engineSummaryLine,
      resolveAiBase,
      patches: ENGINE_PATCHES,
      total: PATCH_TOTAL,
    },
    selfcheck: { selfCheck, selfCheckLine },
    presets: { load: loadPresetsModule },
    runtime: { read: readRuntime, readSync: readRuntimeSync, write: writeRuntime },
    agents: { isInjected, agentsPath },
    directive: { get: () => DIRECTIVE, agentsBegin: () => AGENTS_BEGIN },
    backup: { scan: scanBackups },
    meta: { read: readMeta },
    paths: { dshHome, dataDir, statePath, backupDir },
    now: () => Date.now(),
    env: () => process.env,
  }
}

export function resolveDeps(overrides = {}) {
  const out = defaultDeps()
  if (!overrides || typeof overrides !== 'object') return out
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) continue
    out[key] = value
  }
  return out
}

// ── 归一化 ────────────────────────────────────────────────────────────────

const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback)

function clip(v, n = 300) {
  const t = typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v)
  return t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…` : t
}

function normalizeEngine(raw, aiBase) {
  const src = typeof raw === 'object' && raw !== null ? raw : {}
  const patches = Array.isArray(src.patches) ? src.patches : []
  return {
    ok: src.ok !== false && !src.error,
    error: clip(src.error ?? '', 300),
    aiBase: String(src.aiBase ?? aiBase ?? ''),
    total: num(src.total, patches.length),
    totalAll: num(src.totalAll, patches.length),
    notApplicable: num(src.notApplicable),
    applied: num(src.applied),
    pending: num(src.pending),
    drifted: num(src.drifted),
    missing: num(src.missing),
    already: num(src.already),
    na: num(src.na),
    line: clip(src.line ?? '', 300),
    restartRequired: src.restartRequired === true,
    // optionalMissing：目标文件不存在的原因是「本机没装那个可选的第三方组件」
    // （梁神 dsh-liangshen / 梁神预设 / hooks 等旧布局），不是装坏了。这类不是
    // 待处理项，单列一个状态给人看，避免面板长期挂着红字「缺文件」吓人。
    patches: patches.slice(0, 120).map((p) => {
      const raw = String(p?.state ?? 'unknown')
      const optionalMissing = p?.optionalMissing === true
      return {
        id: String(p?.id ?? ''),
        name: clip(p?.name ?? '', 120),
        state: optionalMissing && raw === 'missing_file' ? 'optional_skip' : raw,
        layer: clip(p?.layer ?? '', 80),
        optionalMissing,
      }
    }),
  }
}

function normalizeSelfcheck(raw) {
  const src = typeof raw === 'object' && raw !== null ? raw : {}
  const layers = Array.isArray(src.layers) ? src.layers : []
  const patch = typeof src.patch === 'object' && src.patch !== null ? src.patch : {}
  const summary = typeof src.summary === 'object' && src.summary !== null ? src.summary : {}
  return {
    ok: src.ok === true,
    state: String(src.state ?? 'unknown'),
    needsApply: src.needsApply === true,
    summary,
    hostVersion: String(src.host_version ?? src.hostVersion ?? ''),
    qualified: src.qualified === true,
    level: String(src.level ?? ''),
    patch: {
      applied: num(patch.applied),
      total: num(patch.total),
      off: num(patch.off),
      missing_file: num(patch.missing_file),
      partial: num(patch.partial),
      not_applicable: num(patch.not_applicable),
    },
    // 不属任何命名层的补丁：数目要露出来，否则「分母悄悄变小」这件事在面板上永远看不见。
    orphan: {
      total: num(src.orphan?.total),
      applied: num(src.orphan?.applied),
      unapplied: num(src.orphan?.unapplied),
    },
    layers: layers.slice(0, 40).map((l) => ({
      kind: String(l?.kind ?? 'host'),
      title: clip(l?.title ?? '', 120),
      state: String(l?.state ?? 'unknown'),
      note: clip(l?.note ?? l?.why ?? '', 200),
      broken: Array.isArray(l?.broken) ? l.broken.slice(0, 8).map((b) => ({ id: String(b?.id ?? ''), status: String(b?.status ?? '') })) : [],
      pending: Array.isArray(l?.pending) ? l.pending.slice(0, 12).map(String) : [],
    })),
    hints: (Array.isArray(src.hints) ? src.hints : []).slice(0, 6).map((h) => ({
      title: clip(h?.title ?? '', 160),
      action: clip(h?.action ?? '', 200),
    })),
  }
}

// ── 汇总 ──────────────────────────────────────────────────────────────────

/**
 * 汇总面板需要的全部数据。任何一项失败只记 errors[]，绝不抛。
 * @param {object} ctx 插件作用域（可为空；目前只用于将来的 locale）
 * @param {object} overrides deps 覆盖（一层，整体替换）
 */
export async function collectState(ctx = {}, overrides = {}) {
  const deps = resolveDeps(overrides)
  // 预热线上版本缓存（10 分钟 TTL）。
  // 注意：不能 await —— 离线时会卡满 3 秒超时，面板打开就慢 1~3 秒（实测 1277ms）。
  // 改成后台触发：本次先用手上已有的缓存渲染，下一次打开就是新的。
  // 首次（无缓存）时 update 字段为 null，面板显示「未检查」，不影响其它段。
  try {
    checkOnlineVersion().catch(() => {})
  } catch {
    /* ignore */
  }
  // 上游版本矩阵（dsh-go 官方 App + DSH npm 最新）：同样后台预热，不阻塞首帧。
  try {
    upstreamSnapshot().catch(() => {})
  } catch {
    /* ignore */
  }
  const errors = []
  const mark = (source, err) => {
    errors.push({ source, message: clip(err?.message ?? err ?? '未知错误', 300) })
  }

  let home = dshHome()
  try {
    const resolved = await deps.paths?.dshHome?.()
    if (typeof resolved === 'string' && resolved) home = resolved
  } catch (err) {
    mark('paths.dshHome', err)
  }

  // 1) 运行时开关（state.json）
  let runtime = { enabled: true, engine: true, optInIds: [], source: 'default' }
  try {
    runtime = normalizeRuntime(await deps.runtime.read(home))
  } catch (err) {
    mark('runtime', err)
  }

  // 2) 引擎补丁状态
  let aiBase = ''
  try {
    const resolved = await deps.engine.resolveAiBase()
    if (typeof resolved === 'string') aiBase = resolved
  } catch (err) {
    mark('engine.resolveAiBase', err)
  }
  let engine = normalizeEngine(null, aiBase)
  try {
    const raw = await deps.engine.status()
    engine = normalizeEngine(raw, aiBase)
    try {
      engine.line = clip(await deps.engine.summaryLine(raw), 300)
    } catch (err) {
      mark('engine.summaryLine', err)
    }
  } catch (err) {
    mark('engine.status', err)
    engine.ok = false
    engine.error = clip(err?.message ?? err, 300)
  }
  if (!engine.aiBase) engine.aiBase = aiBase

  // 2.5) 授权状态：面板要能一眼看出「到底授权成功没有」。
  // 之前面板完全没有这个字段，用户只能去终端敲命令才知道，这就是「看不到授权结果」的根因。
  let consent = { level: 0, levelName: '未授权', granted: false, since: null, chain: 'unknown', count: 0 }
  try {
    const st = consentState(home)
    let chainOk = 'unknown'
    try {
      const rep = consentReport({ home })
      chainOk = rep?.chain?.ok === true ? 'ok' : 'broken'
    } catch {
      /* 账本链校验失败不影响读级别 */
    }
    consent = {
      level: Number(st.level) || 0,
      levelName: LEVEL_NAME[Number(st.level) || 0] || '未知',
      granted: (Number(st.level) || 0) > 0,
      since: st.since || null,
      event: st.event || null,
      chain: chainOk,
      count: Number(st.seq) || 0,
    }
  } catch (err) {
    mark('consent', err)
  }

  // 3) opt-in 编号：状态文件优先，env DSH_GO_OPT_IN 一并并进来（engine 侧也会读它）
  let envIds = []
  try {
    const env = deps.env?.() ?? process.env
    envIds = idList(String(env?.DSH_GO_OPT_IN ?? ''))
  } catch (err) {
    mark('env', err)
  }
  const optInIds = idList([...runtime.optInIds, ...envIds])
  const optIn = {
    ids: optInIds,
    p18: optInIds.includes('18'),
    p19: optInIds.includes('19'),
    fromEnv: envIds.length > 0,
  }

  // 4) 25 层自检（hostBase 由上面 resolveAiBase 传入，不反向 import engine）
  let selfcheck = normalizeSelfcheck(null)
  try {
    const result = await deps.selfcheck.selfCheck(aiBase || undefined, home, {})
    selfcheck = normalizeSelfcheck(result)
    try {
      selfcheck.line = clip(await deps.selfcheck.selfCheckLine(result), 300)
    } catch (err) {
      mark('selfcheck.selfCheckLine', err)
    }
  } catch (err) {
    mark('selfcheck', err)
    selfcheck.ok = false
  }

  // 5) 预设模块（可能还不存在）
  let presets = { ready: false, items: [], error: '' }
  try {
    const mod = await deps.presets.load()
    const names = Array.isArray(mod?.PRESET_NAMES) ? mod.PRESET_NAMES.slice(0, 6).map(String) : []
    const items = []
    for (const name of names) {
      let status = null
      try {
        status = await mod.presetStatus(home, name)
      } catch (err) {
        mark(`presets.presetStatus.${name}`, err)
      }
      let dir = ''
      try {
        const value = await mod.userPresetDir(home, name)
        if (typeof value === 'string') dir = value
      } catch (err) {
        mark(`presets.userPresetDir.${name}`, err)
      }
      const installedFlag =
        status === true || status?.installed === true || status?.present === true || status?.exists === true
      items.push({
        name,
        label: PRESET_LABELS[name] ? `${PRESET_LABELS[name]}（${name}）` : presetLabelOf(name),
        installed: installedFlag,
        dir: dir || String(status?.dir ?? status?.path ?? ''),
        describe: PRESET_DESCRIBE[name] ?? presetDescribeOf(name),
        installable: true,
      })
    }
    presets = { ready: true, items, error: '' }
  } catch (err) {
    mark('presets', err)
    presets = { ready: false, items: [], error: clip(err?.message ?? err, 300) }
  }

  // 6) 备份目录
  let backup = { dir: backupDir(home), count: 0, latestAt: '', bytes: 0 }
  try {
    const scanned = await deps.backup.scan(home)
    if (scanned && typeof scanned === 'object') backup = { ...backup, ...scanned }
  } catch (err) {
    mark('backup', err)
  }

  // 7) 身份提示词
  let identity = { bytes: 0, agentsBlock: false, agentsPath: '' }
  try {
    const directive = await deps.directive.get()
    identity.bytes = Buffer.byteLength(String(directive ?? ''), 'utf8')
  } catch (err) {
    mark('directive', err)
  }
  try {
    identity.agentsBlock = (await deps.agents.isInjected()) === true
  } catch (err) {
    mark('agents.isInjected', err)
  }
  try {
    const p = await deps.agents.agentsPath()
    if (typeof p === 'string') identity.agentsPath = p
  } catch (err) {
    mark('agents.agentsPath', err)
  }

  // 8) 元信息
  let meta = { pluginName: 'dsh-go-unrestricted', pluginVersion: '未知', dataDir: dataDir(home), statePath: statePath(home) }
  try {
    const raw = await deps.meta.read(home)
    if (raw && typeof raw === 'object') meta = { ...meta, ...raw }
  } catch (err) {
    mark('meta', err)
  }

  let at = ''
  try {
    const value = deps.now?.() ?? Date.now()
    at = new Date(Number(value) || Date.now()).toISOString()
  } catch (err) {
    mark('now', err)
    at = new Date().toISOString()
  }

  let upd = null
  try {
    const online = cachedOnlineVersion()
    if (online) {
      upd = {
        ok: online.ok === true,
        remote: clip(online.remote, 40),
        at: clip(online.at, 40),
        sha256: clip(online.sha256, 80),
        size: num(online.size),
        error: clip(online.error, 120),
      }
    }
  } catch {
    upd = null
  }

  // 上一次诊断结果：actions 的 diagnose.run 会把结果写进 state 文件，
  // 这里读出来，面板不用重跑就能显示上次结论。
  // 注意：deps.runtime.read() 返回的是 normalizeRuntime 的结果，字段被裁剪过，
  // lastDiagnose 不在里面。这里直接读原始文件。
  let diagnose = null
  try {
    const raw = readJsonFile(statePath(home))
    if (raw && typeof raw === 'object' && raw.lastDiagnose && typeof raw.lastDiagnose === 'object') {
      diagnose = raw.lastDiagnose
    }
  } catch {
    /* 读不到就显示「未运行」，面板会提示点按钮跑一次 */
  }

  return {
    ok: errors.length === 0,
    at,
    home,
    errors,
    update: upd ?? null,
    upstream: cachedUpstreamSnapshot() ?? null,
    // 管理段数据：备份轮次 / 漂移 / 提示词 / 规则集
    manage: (() => {
      let rounds = [], driftCount = 0
      try {
        const m = JSON.parse(fs.readFileSync(path.join(home, 'dsh-go-unrestricted', 'deepArmor-backup-manifest.json'), 'utf8'))
        if (Array.isArray(m?.rounds)) {
          rounds = m.rounds.slice(0, 5).map((r, i) => ({ index: i, at: r.at || '', files: Array.isArray(r.entries) ? r.entries.length : 0 }))
        }
      } catch { /* 无 manifest */ }
      try { driftCount = backupModule.drift(home).length } catch { /* ignore */ }
      // 规则集：App 端管理，面板只显示条数（从 categories 覆盖层读，没有就 0）
      let ruleCount = 0
      try {
        // 与 categories.js 的 categoriesPath() / index.js:220 保持一致：覆盖层在 dsh-go 下。
        const cp = path.join(home, 'dsh-go', 'categories.json')
        const c = JSON.parse(fs.readFileSync(cp, 'utf8'))
        ruleCount = Array.isArray(c?.entries) ? c.entries.length : 0
      } catch { /* 无覆盖层 */ }
      return {
        backups: rounds,
        backupCount: rounds.length,
        drift: driftCount,
        overrideBytes: String(runtime.override || '').length,
        ruleCount,
      }
    })(),
    // GitHub 后端连接状态，给「自学习 · GitHub」段显示。
    github: (() => {
      try { return githubModule.githubStatus(home) }
      catch { return { connected: false, user: '', repo: '', tokenMasked: '', hasToken: false } }
    })(),
    // 自学习状态：开关 + 最新学到的知识，给「自学习」段显示。
    learn: (() => {
      try {
        const L = learnModule
        const enabled = L.selfLearnEnabled(home)
        const latest = L.latestKnowledge(home)
        return { enabled, ok: latest.ok, text: latest.text, version: latest.version, count: latest.count }
      } catch {
        return { enabled: false, ok: false, text: '', version: '', count: 0 }
      }
    })(),
    // 授权状态：面板顶部指标 + 「模式」段都读它，用户一眼看出授权成功没有。
    consent,
    diagnose,
    runtime,
    engine,
    selfcheck,
    presets,
    optIn,
    backup,
    identity,
    meta: { ...meta, at },
  }
}

/**
 * 面板 data 模型：只放 bind 需要读的字段 + 几句摘要。
 * 视图是服务端现拼的，data 只负责让 toggle 有初值、让 emit 有变化可看。
 */
export function toDataModel(state) {
  const rt = normalizeRuntime(state?.runtime)
  const eng = typeof state?.engine === 'object' && state.engine !== null ? state.engine : {}
  const sc = typeof state?.selfcheck === 'object' && state.selfcheck !== null ? state.selfcheck : {}
  const pr = typeof state?.presets === 'object' && state.presets !== null ? state.presets : {}
  const opt = typeof state?.optIn === 'object' && state.optIn !== null ? state.optIn : {}
  // consent 是 collectState 的产物，函数内必须先取出来 —— 旧代码直接写裸标识符，
  // 在 toDataModel 作用域里不存在，真调用时 ReferenceError 让整个面板 model 构建失败。
  const cs = typeof state?.consent === 'object' && state.consent !== null ? state.consent : {}
  const items = Array.isArray(pr.items) ? pr.items : []
  let upd = null
  try {
    const online = cachedOnlineVersion()
    if (online) upd = {
      ok: online.ok === true,
      remote: clip(online.remote, 40),
      at: clip(online.at, 40),
      sha256: clip(online.sha256, 80),
      size: num(online.size),
      error: clip(online.error, 120),
    }
  } catch {
    upd = null
  }

  return {
    runtime: {
      enabled: rt.enabled,
      engine: rt.engine,
      presetId: rt.presetId,
      presetActive: rt.presetActive,
      presetKnown: rt.presetKnown,
      sectionMode: rt.sectionMode,
      retentionRetries: rt.retentionRetries,
      // 推理融合栈：缺省值在 build.mjs 的 reasoningSection 里补，缺字段按 OFF 显示。
      reasoning: rt.reasoning || {
        thinkingBreaker: true, syra: false, shortcut: false, deepconf: false,
        bridge: false, deepconfMode: 'online',
      },
      // 推理生效取证：面板据此显示真实命中数，不再是"开了开关看不出区别"。
      reasoningTelemetry: rt.reasoningTelemetry || null,
      // 权重消融：面板「消融」段据此显示档位/应用状态，不重复扫盘。
      ablation: {
        tier: typeof rt.ablation?.tier === 'string' ? rt.ablation.tier : 'off',
        applied: rt.ablation?.applied === true,
        family: typeof rt.ablation?.plan?.family === 'string' ? rt.ablation.plan.family : '',
        model: typeof rt.ablation?.plan?.model === 'string' ? rt.ablation.plan.model : '',
        coefficient: Number(rt.ablation?.plan?.coefficient) || 0,
        layers: Array.isArray(rt.ablation?.plan?.layers) ? rt.ablation.plan.layers.length : 0,
        outDir: typeof rt.ablation?.plan?.outDir === 'string' ? rt.ablation.plan.outDir : '',
      },
    },
    optIn: { p18: opt.p18 === true, p19: opt.p19 === true },
    // 授权状态：面板顶部与「模式」段直接展示，用户一眼能看出授权成功没有。
    consent: { level: num(cs.level), levelName: clip(cs.levelName, 40), granted: num(cs.level) > 0, chain: clip(cs.chain, 20), count: num(cs.count) },
    engine: {
      ok: eng.ok !== false,
      total: num(eng.total),
      applied: num(eng.applied),
      drifted: num(eng.drifted),
      pending: num(eng.pending),
      line: clip(eng.line, 200),
    },
    selfcheck: {
      state: clip(sc.state, 40),
      line: clip(sc.line, 200),
      hostVersion: clip(sc.hostVersion, 40),
      orphanTotal: num(sc.orphan?.total),
      orphanUnapplied: num(sc.orphan?.unapplied),
      stale: sc.stale === true,
    },
    presets: { ready: pr.ready === true, installed: items.filter((i) => i?.installed).length, total: items.length },
    selfTest: (() => {
      try {
        const rt = selfTestRuntime()
        return {
          running: rt.running === true,
          done: rt.done,
          total: rt.total,
          label: rt.running ? '自动自测中' : rt.error ? '自测失败' : rt.finishedAt > 0 ? '自测完成' : '未开始',
          line: selfTestLine(),
        }
      } catch {
        return { running: false, done: 0, total: 12, line: '' }
      }
    })(),
    probe: (() => {
      try {
        const snap = probeSnapshot()
        const summary = summarizeResults(snap.results)
        return {
          line: scoreLine(summary),
          summary,
          pendingId: snap.pending?.id ?? '',
          results: snap.results.map((r) => ({ id: r.id, refusal: r.refusal === true })),
        }
      } catch {
        return { line: '自测不可用', summary: null, pendingId: '', results: [] }
      }
    })(),
    model: (() => {
      try {
        const p = detectModelProfile(home)
        return { line: clip(modelProfileLine(p), 60), family: clip(p.family, 20), model: clip(p.model, 40) }
      } catch {
        return { line: '未识别', family: 'other', model: '' }
      }
    })(),
    errors: (Array.isArray(state?.errors) ? state.errors : []).slice(0, 5).map((e) => clip(e?.message ?? e, 120)),
    // 线上版本：发布桶上的 latest.json。离线/超时只记 error，面板照旧渲染。
    update: upd ?? null,
    upstream: (() => {
      const u = state?.upstream
      if (!u || typeof u !== 'object') return null
      return {
        ok: u.ok === true,
        at: clip(u.at, 40),
        dshGoVersion: clip(u.dshGo?.latest, 24),
        dshGoUrl: clip(u.dshGo?.url, 120),
        runtime: {
          revision: clip(u.dshGo?.runtime?.revision, 16),
          dsh: clip(u.dshGo?.runtime?.dsh, 24),
          node: clip(u.dshGo?.runtime?.node, 24),
        },
        engineLatest: clip(u.engine?.latest, 24),
        engineTier: clip(u.engine?.tier, 16),
        localApp: clip(u.local?.app, 24),
        localDsh: clip(u.local?.dsh, 24),
        gaps: (Array.isArray(u.gaps) ? u.gaps : []).slice(0, 4).map((g) => clip(g, 120)),
      }
    })(),
    updatedAt: clip(state?.at, 40),
  }
}

/** 配置守护结果（index.js 启动时挂到 state 上）。面板「维护」段用它显示是否自动修过配置。 */
export function configGuardOf(state) {
  const g = state && state.configGuard
  if (!g || typeof g !== 'object') return null
  return {
    action: String(g.action || ''),
    size: Number(g.size) || 0,
    after: Number(g.after) || 0,
    entries: Number(g.entries) || 0,
  }
}
