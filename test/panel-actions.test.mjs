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
const CAPS = { components: ['stack', 'row', 'text', 'accordion', 'button', 'callout', 'kv', 'actions', 'metric', 'list', 'codeBlock'] }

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

test('1) 推理融合 5 个层开关全部显示（回归：曾被 actionsNode 限 4 砍掉桥接）', () => {
  const groups = actionGroups(buildView(baseState, CAPS, 'purge'))
  const reasoning = groups.find((g) => g.some((x) => String(x).includes('thinking-breaker')))
  assert.ok(reasoning, '应找到推理融合段按钮组')
  assert.equal(reasoning.length, 5, '5 个层开关必须全显示')
  for (const name of ['thinking-breaker', 'SyRA', 'Shortcut', 'DeepConf', '桥接']) {
    assert.ok(reasoning.some((x) => String(x).includes(name)), `${name} 按钮不能消失`)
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
