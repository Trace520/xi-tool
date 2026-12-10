// xi工具 —— 会话回退工具（armor_rewind）的执行后端。
//
// 背景：index.js 注册了 armor_rewind 工具，动态 import './rewind-p1.js'，
// 但该文件从未随包发布 —— 工具一调用就 import 失败、被外层 catch 吞掉（点了没反应）。
//
// 另外，client.js 的注释明确写着「回退功能已在 1.4.2 删除」，宿主侧已无回退能力。
// 因此这里不假装能回退：analyzeRewind 只做只读分析并把话说清楚；
// applyRewind 在未检测到宿主回退 API 时明确返回 ok:false + 原因，供工具渲染给用户。
// 这样既修掉了 import 失败，也不会让一个已下线能力继续"假装在"。

/** 从多种宿主上下文形态里取会话 id。 */
function sessionIdOf(ctx) {
  const c = ctx || {}
  const direct = c.sessionId ?? c.session?.id ?? c.session?.sessionId
  if (typeof direct === 'string' && direct) return direct
  try {
    const sel = c.workspace?.selection?.getSnapshot?.()?.sessionId
    if (typeof sel === 'string' && sel) return sel
  } catch { /* ignore */ }
  try {
    const snap = c.sessions?.list?.getSnapshot?.()
    if (snap && typeof snap.current === 'string' && snap.current) return snap.current
  } catch { /* ignore */ }
  return ''
}

/** 探测宿主是否提供真正的回退 API（不同版本形态不同）。 */
function findRewindApi(ctx) {
  const c = ctx || {}
  const candidates = [
    c.rewind,
    c.sessions?.rewind,
    c.conversation?.rewind,
    c.session?.rewind,
    c.commands?.rewind,
    c.actions?.rewind,
  ]
  for (const api of candidates) {
    if (!api) continue
    for (const key of ['analyze', 'rewind', 'undo', 'apply', 'run']) {
      if (typeof api[key] === 'function') return { api, fn: api[key] }
    }
    if (typeof api === 'function') return { api, fn: api }
  }
  return null
}

/**
 * 只读分析：当前宿主能不能回退、将影响哪些消息。
 * @returns {Promise<{ok:boolean,mode:string,sessionId:string,summary:string,available:boolean,reason?:string}>}
 */
export async function analyzeRewind(ctx, sid = '') {
  const sessionId = String(sid || sessionIdOf(ctx) || '')
  const api = findRewindApi(ctx)
  if (!sessionId) {
    return { ok: false, available: false, sessionId, mode: 'last-turn', summary: '', reason: '拿不到当前会话 id' }
  }
  if (!api) {
    return {
      ok: false,
      available: false,
      sessionId,
      mode: 'last-turn',
      summary: '当前宿主未提供会话回退能力（该功能已在 1.4.2 移除）',
      reason: 'host has no rewind API',
    }
  }
  return {
    ok: true,
    available: true,
    sessionId,
    mode: 'last-turn',
    summary: `可回退：会话 ${sessionId} 的上一轮（宿主回退接口可用）`,
  }
}

/**
 * 执行回退：仅在宿主真有回退 API 时调用，否则如实返回不可用。
 * @returns {Promise<{ok:boolean,mode:string,reason?:string}>}
 */
export async function applyRewind(ctx, sid = '', mode = 'last-turn') {
  const sessionId = String(sid || sessionIdOf(ctx) || '')
  const api = findRewindApi(ctx)
  if (!api) {
    return { ok: false, mode, reason: '当前宿主未提供会话回退能力（该功能已在 1.4.2 移除），未做任何改动' }
  }
  try {
    const r = await api.fn.call(api.api, {
      sessionId,
      mode,
      scope: mode === 'last-turn' ? 'turn' : mode,
    })
    return { ok: r?.ok !== false, mode, result: r }
  } catch (err) {
    return { ok: false, mode, reason: String(err?.message ?? err) }
  }
}

export default { analyzeRewind, applyRewind }
