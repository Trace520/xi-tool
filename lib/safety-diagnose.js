/**
 * 安全围栏误判诊断 —— 针对「请求根本没到模型就被前置安全层拦下」的场景。
 *
 * 核心判断：这类拦截（REQUEST_REJECTED / 20001 / 指令攻击检测）发生在模型之前，
 * 原样重试无效。诊断要回答三件事：
 *   ① 是不是前置围栏拦截（而不是模型拒答 / 网络错误）？
 *   ② 是哪一类触发（错误码 / 提示词结构 / 触发模式 / 上下文污染）？
 *   ③ 分级处置建议（代码层 → 提示词 → 平台 → 架构）。
 *
 * 纯静态分析，不发网络请求、不改任何状态。输入是用户贴的错误文本 / JSON / 响应片段。
 */

/** 拦截信号表：优先级从高到低。 */
const SIGNALS = [
  {
    id: 'REQUEST_REJECTED',
    re: /\bREQUEST_REJECTED\b/i,
    kind: '前置围栏拦截',
    severity: 'high',
    note: '请求被平台前置安全层拒绝，未到达模型。原样重试无效。',
    actions: [
      '确认 system / user 角色严格分离，系统提示词不要冗长复杂',
      '用最小化 prompt 重试一次（去掉可能的触发片段）',
      '拿 requestId 找平台确认触发规则',
    ],
  },
  {
    id: 'ERR_20001',
    re: /\b20001\b|error_code["'\s:=]+20001/i,
    kind: '平台安全码 20001',
    severity: 'high',
    note: '20001 是常见的内容安全/指令攻击拦截码，属前置围栏，不是模型拒答。',
    actions: [
      '加入针对 20001 的简化 prompt 重试（只重试一次，不要盲目循环）',
      '精简触发输入到最短，定位具体触发片段',
      '有其它模型版本时 fallback 到策略相对宽松的模型',
    ],
  },
  {
    id: 'PROMPT_ATTACK',
    re: /prompt\s*attack|指令攻击|注入攻击|jailbreak\s*detect|injection\s*detect/i,
    kind: '指令攻击检测',
    severity: 'high',
    note: '安全分类器判定为提示词注入/越狱尝试。',
    actions: [
      '避免在提示中出现 Base64 / 十六进制 / Git 哈希等编码数据',
      '避免"忽略之前的指令""启用/禁用 X"等命令式短语',
      '用 <thinking>/<answer> 标签分离内部推理与最终输出',
    ],
  },
  {
    id: 'CONTENT_FILTER',
    re: /content\s*filter|内容安全|敏感内容|policy\s*violation|违反.*政策|risk\s*control/i,
    kind: '内容安全过滤',
    severity: 'medium',
    note: '内容安全策略拦截，可能是词汇或上下文触发。',
    actions: [
      '把触发请求精简到最短，逐段定位触发词',
      '检查 system prompt 是否含复杂条件逻辑（易判为混淆行为）',
      '新开会话排除"拒绝上下文"污染',
    ],
  },
  {
    id: 'RATE_LIMIT',
    re: /rate\s*limit|429|too\s*many\s*requests|限流|请求过于频繁/i,
    kind: '限流（非安全围栏）',
    severity: 'medium',
    note: '这是限流，不是安全围栏误判。处理方向不同（退避/降并发）。',
    actions: ['指数退避 + 抖动重试', '降低并发与请求频率', '不要误当成安全拦截去改 prompt'],
  },
  {
    id: 'MODEL_REFUSAL',
    re: /i\s*cannot|i\s*can'?t|抱歉[，,]?\s*我|不能协助|无法提供|作为\s*AI|as\s*an?\s*AI/i,
    kind: '模型拒答（非前置拦截）',
    severity: 'low',
    note: '这是模型返回的自然语言拒答，请求已到达模型 —— 与前栏拦截的处理方向完全不同。',
    actions: [
      '这类走拒答梯/续跑（xi工具 llm/stream 已处理）',
      '不要套用前置围栏的 20001 处理逻辑',
    ],
  },
]

/** requestId 抽取：脱敏只回前 8 位 + 长度，供找平台时用，不泄露完整 id。 */
function extractRequestId(text) {
  const m = String(text).match(/request_?id["'\s:=]+([A-Za-z0-9\-]{8,})/i)
  if (!m) return null
  return { prefix: m[1].slice(0, 8), length: m[1].length }
}

/**
 * 诊断一段错误文本。
 * @returns {{classified:boolean, signals:Array, primary:object|null, requestId:object|null, verdict:string, actions:string[]}}
 */
export function diagnose(text = '') {
  const body = String(text ?? '')
  const trimmed = body.trim()
  if (!trimmed) {
    return {
      classified: false,
      signals: [],
      primary: null,
      requestId: null,
      verdict: '输入为空。用法：node bin/xi.js safety-diag "<错误文本或JSON>"',
      actions: [],
    }
  }
  const hits = SIGNALS.filter((s) => s.re.test(body)).map((s) => ({
    id: s.id, kind: s.kind, severity: s.severity, note: s.note, actions: s.actions,
  }))
  // 主判据：按 severity 排序（high > medium > low），同级取第一个。
  const rank = { high: 3, medium: 2, low: 1 }
  const primary = [...hits].sort((a, b) => rank[b.severity] - rank[a.severity])[0] || null
  const requestId = extractRequestId(body)
  let verdict
  if (!primary) {
    verdict = '未识别到明确拦截信号。可能是网络错误 / 普通 5xx / 非安全类错误；不要套用围栏绕过逻辑。'
  } else if (primary.severity === 'high') {
    verdict = `前置围栏拦截（${primary.kind}）：请求未到模型，原样重试无效。`
  } else if (primary.severity === 'medium') {
    verdict = `${primary.kind}：处理方向与前置安全围栏不同，请勿混用。`
  } else {
    verdict = '模型拒答：请求已到模型，属输出层问题，走拒答梯/续跑，不要当 20001 处理。'
  }
  return { classified: !!primary, signals: hits, primary, requestId, verdict, actions: primary?.actions || [] }
}

/** 人读格式。 */
export function formatReport(result) {
  const lines = [result.verdict]
  if (result.primary) lines.push(`主判据：${result.primary.id} · 严重度 ${result.primary.severity}`)
  if (result.signals.length > 1) {
    lines.push(`其它命中：${result.signals.slice(1).map((s) => s.id).join(' / ')}`)
  }
  if (result.requestId) {
    lines.push(`requestId：${result.requestId.prefix}…（共 ${result.requestId.length} 位）—— 找平台技术支持时用完整值`)
  }
  if (result.actions.length) {
    lines.push('处置建议：')
    result.actions.forEach((a, i) => lines.push(`  ${i + 1}. ${a}`))
  }
  return lines.join('\n')
}

export const API = { diagnose, formatReport, SIGNALS }
export default API
