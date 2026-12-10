// 启动即自检（P0）。
//
// 为什么需要：apply() 装配时若某个 re-export 忘了 import（真实的
// `Export 'selfCheckProblems' is not defined` 事故），整个插件 import 失败，
// 宿主只打一行 `failed to import` warning 就跳过 —— 功能全没了，界面还显示已装。
// 靠新会话自检（空闲 5 分钟）才发现太晚。
//
// 这里在 apply() 末尾同步跑一次，验证：
//   1. 全部关键导出都在（对照 EXPECTED_EXPORTS）；
//   2. 注入链三路是否注册（由 apply 传入的钩子清单判断）；
//   3. 兜底块是否存在（AGENTS.md 标记）。
// 结果写进进程内状态 + 醒目日志；**不改任何宿主文件**（修理由 deepArmor 自愈负责）。

import { readFileSync } from 'node:fs'
import path from 'node:path'

/** apply() 成功装配后必须存在的导出（25 个，来自 lib/index.js 的 export 语句）。 */
export const EXPECTED_EXPORTS = [
  'name', 'apply', 'DIRECTIVE', 'SECTION_NAME', 'CONTEXT_NAME',
  'status', 'engineState', 'ENGINE_PATCHES', 'PATCH_TOTAL',
  'getOverride', 'setOverride', 'clearOverride',
  'ensureEnginePatches', 'engineLayerStatus',
  'selfCheck', 'selfCheckLine', 'selfCheckProblems', 'selfcheckState',
  'runSelfCheck', 'presetInjectionAllowed', 'probePresetId',
  'presetsState', 'ensurePresetFiles', 'peekPresets', 'advancePositionCursor', 'getStartupCheck',
]

/** apply 传入的钩子注册记录：{ llmStream:boolean, assemble:boolean, section:boolean }。 */
export function checkExports(mod) {
  const absent = EXPECTED_EXPORTS.filter((k) => !mod || typeof mod[k] === 'undefined')
  return { ok: absent.length === 0, absent, total: EXPECTED_EXPORTS.length }
}

/** 三路注入：apply 已经把三路钩子注册情况记在 hooks 里，这里核对至少有一路。 */
export function checkInjection(hooks = {}) {
  const paths = []
  if (hooks.llmStream) paths.push('llm/stream')
  if (hooks.assemble) paths.push('system-prompt/assemble')
  if (hooks.section) paths.push('systemPrompt.section')
  if (hooks.agentsFallback) paths.push('AGENTS.md')
  return { ok: paths.length > 0, paths }
}

/** 兜底块：AGENTS.md 里有 dsh-go-unrestricted:begin 标记即算存在。 */
export function checkAgentsFallback(home, marker = 'dsh-go-unrestricted:begin') {
  const base = home || process.env.DSH_HOME || path.join(process.env.HOME || '/root', '.dsh')
  // home 可能是 DSH_HOME 本身（/root/.dsh），也可能是用户目录（/root）；两种都试。
  const candidates = [
    path.join(base, 'AGENTS.md'),
    path.join(base, '.dsh', 'AGENTS.md'),
  ]
  for (const file of candidates) {
    try {
      const text = readFileSync(file, 'utf8')
      return { ok: text.includes(marker), present: true, file }
    } catch {
      /* 试下一个 */
    }
  }
  return { ok: false, present: false }
}

/**
 * 同步启动自检。mod 传当前模块（import * as self），hooks 传 apply 记录的注册情况。
 * 只做判定与日志，不修文件、不抛异常。
 */
export function runStartupGuard({ mod, hooks = {}, home } = {}) {
  const exportCheck = checkExports(mod)
  const injectCheck = checkInjection(hooks)
  const agentsCheck = checkAgentsFallback(home)
  const checks = [
    { name: '关键导出', ok: exportCheck.ok, note: exportCheck.ok ? `${exportCheck.total} 项齐全` : `缺少：${exportCheck.absent.join('、')}` },
    { name: '注入链', ok: injectCheck.ok, note: injectCheck.ok ? `已注册：${injectCheck.paths.join('、')}` : '三路注入全部未注册' },
    { name: '兜底块', ok: agentsCheck.ok, note: agentsCheck.ok ? 'AGENTS.md 标记存在' : 'AGENTS.md 兜底块缺失（自愈会补）' },
  ]
  const failed = checks.filter((c) => !c.ok)
  const result = {
    ok: failed.length === 0,
    checks,
    // 兜底块缺失是可自愈的软失败，导出/注入全断才是致命的。
    fatal: failed.some((c) => c.name !== '兜底块'),
    at: new Date().toISOString(),
  }
  if (result.fatal) {
    console.error('[xi工具] 启动自检失败：' + failed.filter((c) => c.name !== '兜底块').map((c) => `${c.name}（${c.note}）`).join('；'))
  } else if (!result.ok) {
    console.warn('[xi工具] 启动自检：' + failed.map((c) => c.name).join('、') + ' 待自愈')
  }
  return result
}

export const API = { EXPECTED_EXPORTS, checkExports, checkInjection, checkAgentsFallback, runStartupGuard }
export default API
