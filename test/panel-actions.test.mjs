// 面板按钮完整性：段里构造了几个开关就必须显示几个，不能被 actionsNode 默认上限砍掉。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildView, budgetReport } from '../lib/panel/build.mjs'
import { ACTION_IDS } from '../lib/panel/actions.mjs'

const baseState = {
  runtime: {
    reasoning: {
      thinkingBreaker: true, autoBreakerDegrade: true, autoLayerSelect: true,
      syra: false, shortcut: false, deepconf: false, bridge: false,
      breakerMode: 'abort', deepconfMode: 'online',
    },
  },
  consent: {}, engine: {}, selfcheck: {}, presets: {}, errors: [],
}
const CAPS = { components: ['stack', 'row', 'text', 'accordion', 'button', 'callout', 'kv', 'actions', 'metric', 'list', 'codeBlock', 'chart', 'divider'] }

function actionGroups(view) {
  const groups = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) return n.forEach(walk)
    if (n.type === 'actions' && Array.isArray(n.items)) groups.push(n.items.map((x) => x.label || x.text || ''))
    Object.values(n).forEach(walk)
  }
  walk(view)
  return groups
}

test('1) 推理段只有一个中文总开关，不再堆英文层名（回归：别的用户看不懂 + 5 按钮被截断）', () => {
  const view = buildView(baseState, CAPS, 'purge')
  const groups = actionGroups(view)
  // 开关 label 精简为「开启/关闭」，用 action id 定位更稳。
  const reasoning = groups.find((g) => g.length === 1 && /^(开启|关闭)$/.test(String(g[0])))
  assert.ok(reasoning, '应找到推理段唯一的总开关')
  assert.equal(reasoning.length, 1, '推理段只留一个开关')
  // 面板正文不能再出现英文层名
  const txt = JSON.stringify(view)
  for (const name of ['thinking-breaker', 'DeepConf', 'bridge', 'SyRA']) {
    assert.ok(!txt.includes(name), `面板不该出现英文术语 ${name}（细项留给终端）`)
  }
})

test('2) 全部按钮 action 都在 ACTION_IDS 登记', () => {
  const acts = new Set()
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) return n.forEach(walk)
    if (typeof n.action === 'string') acts.add(n.action)
    Object.values(n).forEach(walk)
  }
  walk(buildView(baseState, CAPS, 'purge'))
  const missing = [...acts].filter((a) => !ACTION_IDS.some((b) => a === b || a.startsWith(`${b}.`)))
  assert.deepEqual(missing, [], `未登记: ${missing.join(', ')}`)
})

test('3) 面板仍在预算内', () => {
  const r = budgetReport(baseState, CAPS).find((x) => x.panel === 'purge')
  assert.equal(r.ok, true, `超预算: ${JSON.stringify(r)}`)
  assert.ok(r.nodes <= 120 && r.bytes <= 32768)
})

test('4) 推理生效取证：顶部指标随真实命中数变化（回归：开了开关看不出区别）', () => {
  const metricsOf = (view) => {
    const out = []
    const walk = (n) => {
      if (!n || typeof n !== 'object') return
      if (Array.isArray(n)) return n.forEach(walk)
      if (n.type === 'metric') out.push(n)
      Object.values(n).forEach(walk)
    }
    walk(view)
    return out
  }
  // 没跑过 → warn「未用」
  const idle = metricsOf(buildView(withTelemetry(null), CAPS, 'purge')).find((m) => m.label === '推理')
  assert.ok(idle, '顶部应有「推理」指标')
  assert.equal(idle.tone, 'warn')
  assert.match(idle.value, /未用/)
  // 有命中 → good + 次数
  const live = metricsOf(buildView(withTelemetry({ requests: 9, breakerTrips: 1, autoLayerHits: 4, syraInjected: 2 }), CAPS, 'purge')).find((m) => m.label === '推理')
  assert.equal(live.tone, 'good')
  assert.match(live.value, /9 次/)
})

test('4b) 新排版：健康度 donut 存在，且面板无截断省略号', () => {
  const view = buildView(withTelemetry({ requests: 9, autoLayerHits: 4 }), CAPS, 'purge')
  let hasChart = false
  let ellipsis = 0
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) return n.forEach(walk)
    if (n.type === 'chart' && n.kind === 'donut') hasChart = true
    for (const [k, v] of Object.entries(n)) {
      if (typeof v === 'string' && v.includes('…')) ellipsis += 1
      else if (typeof v === 'object') walk(v)
    }
  }
  walk(view)
  assert.ok(hasChart, '顶部应有健康度环形图')
  assert.equal(ellipsis, 0, `面板不应有截断省略号，发现 ${ellipsis} 处`)
})

// withTelemetry 供 4/4b 复用
function withTelemetry(tel) {
  return { ...baseState, runtime: { ...baseState.runtime, reasoningTelemetry: tel } }
}

test('5) 生效取证写盘往返：collectState 能读到 index.js 落盘的命中数', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'xi-tel-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const S = await import('../lib/panel/state.mjs')
    const tel = { requests: 7, autoLayerHits: 3, breakerTrips: 1, syraInjected: 2, lastDecision: 'short:12', lastBreakerMode: 'abort', lastAt: Date.now() }
    S.writeRuntime({ reasoningTelemetry: tel })
    const collected = await S.collectState({}, { home })
    assert.equal(collected.runtime.reasoningTelemetry.requests, 7)
    assert.equal(collected.runtime.reasoningTelemetry.syraInjected, 2)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    fs.rmSync(home, { recursive: true, force: true })
  }
})
