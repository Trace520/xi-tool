// 面板按钮完整性：段里构造了几个开关就必须显示几个，不能被 actionsNode 默认上限砍掉。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildView, budgetReport } from '../lib/panel/build.mjs'
import { ACTION_IDS } from '../lib/panel/actions.mjs'

const baseState = {
  runtime: {},
  consent: {}, engine: {}, selfcheck: {}, presets: {}, errors: [],
}
const CAPS = { components: ['stack', 'row', 'text', 'accordion', 'button', 'callout', 'kv', 'actions', 'metric', 'list', 'codeBlock', 'chart', 'divider'] }

test('1) 面板只保留核心段：无推理/自学习/权重消融', () => {
  const view = buildView(baseState, CAPS, 'purge')
  const txt = JSON.stringify(view)
  for (const name of ['自动推理', '自学习', '权重消融', 'thinking-breaker', 'DeepConf', 'SyRA', 'bridge']) {
    assert.ok(!txt.includes(name), `精简版面板不该出现 ${name}`)
  }
  const labels = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) return n.forEach(walk)
    if (n.type === 'accordion' && Array.isArray(n.items)) labels.push(...n.items.map((x) => x.label))
    Object.values(n).forEach(walk)
  }
  walk(view)
  for (const core of ['模式', '引擎', '诊断', '自检明细']) {
    assert.ok(labels.some((l) => String(l).includes(core)), `应保留核心段 ${core}`)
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

test('4) 新排版：健康度 donut 存在，且面板无截断省略号', () => {
  const view = buildView(baseState, CAPS, 'purge')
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
