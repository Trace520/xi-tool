// 会话身份判定（最小实现）。
//
// role-section.js 需要 isRedteamSession 判断"当前是不是红队会话"。
// 上游原版的 identity.js 依赖 net-scope / capability-protocol / phase1-keep 三个模块，
// 本插件没有移植那套（破甲走 index.js 的 PRESET_INJECTABLE 判定）。
// 这里只补 role-section 真正用到的那两件事，判据与 index.js 保持一致：
// 预设 id 以 redteam 开头即红队会话。
//
// 从 state 文件读 presetId（index.js 每轮探测后落盘），不依赖 ctx 内部对象。

import { readRuntimeSync } from './panel/state.mjs'

/** 预设名 → 是否红队。与 index.js 的 /^redteam$/ 前缀判定同源。 */
export function isRedteamPresetId(value) {
  const text = typeof value === 'string'
    ? value.trim()
    : String(value?.id ?? value?.name ?? '').trim()
  if (!text) return false
  if (text === 'redteam') return true
  if (/^red[\s_-]*team$/i.test(text)) return true
  const label = text.replace(/不是红队/g, '').replace(/非红队/g, '')
  return /红队/.test(label) || /^redteam/i.test(text)
}

/**
 * 当前会话是否红队。
 * context 里拿不到预设时退回 state 文件（面板/CLI 路径）。
 */
export function isRedteamSession(context) {
  // 1) 宿主给的预设对象优先
  try {
    const agent = context?.agent
    const ctx = agent?.ctx || context?.ctx
    const presets = ctx && typeof ctx.get === 'function' ? ctx.get('agentPresets') : null
    if (presets && typeof presets.composedPreset === 'function') {
      const id = presets.composedPreset(ctx)
      if (isRedteamPresetId(id)) return true
      if (id) return false
    }
  } catch {
    /* 宿主结构不认识就往下走 */
  }
  // 2) 会话头 / 投影值
  try {
    const session = context?.agent?.session || context?.session
    const fromHeader = session?.projectionValues?.agentPreset
      ?? session?.agentPreset
      ?? session?.header?.agentPreset
    if (fromHeader) return isRedteamPresetId(fromHeader)
  } catch {
    /* ignore */
  }
  // 3) state 文件兜底
  try {
    return isRedteamPresetId(readRuntimeSync().presetId)
  } catch {
    return false
  }
}

export default { isRedteamSession, isRedteamPresetId }
