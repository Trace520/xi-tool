// buildView 不变量回归：把审查时构造的反例固化成测试，防止再次引入。
// I1: 返回的视图本身必须落在预算内（门禁作用于 adapt 之后的视图，不是之前）。
// I2: 同输入逐字节确定。I3: adaptView 幂等。I6: 未知 id 回落。I7: 非对象 state 健壮。
// I5: 精简版必须保留可交互按钮，不能退化成只读死面板。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildView, assertBudget, countNodes, adaptView, PANEL_IDS,
} from '../lib/panel/build.mjs'

const V1 = [
  'stack', 'row', 'text', 'metric', 'chart', 'compare', 'steps', 'callout',
  'options', 'confirm', 'list', 'keyValue', 'progress', 'table', 'actions', 'image',
]
const V2 = [...V1, 'textField', 'toggle', 'slider', 'select', 'accordion', 'tabs', 'codeBlock']
const CAPS_V1 = { components: V1, locale: 'zh' }
const CAPS_V2 = { components: V2, locale: 'zh' }

function richState() {
  return {
    runtime: { enabled: true, engine: true, sectionMode: 'digest', presetKnown: true },
    consent: { granted: true, level: 2, levelName: 'L2', chain: 'ok', count: 1 },
    engine: {
      total: 66, applied: 66,
      patches: Array.from({ length: 60 }, (_, i) => ({ id: String(i), name: 'p' + i, state: 'applied', layer: '提示词' })),
    },
    selfcheck: {
      layers: Array.from({ length: 40 }, (_, i) => ({
        title: '层' + i, state: 'broken', ids: [i], why: 'w'.repeat(200),
        kind: 'host', broken: [{ id: i, status: 'unlocated' }], pending: [i], note: 'n',
      })),
    },
    presets: { items: Array.from({ length: 20 }, (_, i) => ({ name: 'p' + i, installed: true, describe: 'd'.repeat(300) })) },
    errors: Array.from({ length: 20 }, (_, i) => ({ source: 's' + i, message: 'm'.repeat(600) })),
    meta: {},
  }
}

// ── I1：返回视图必须在预算内（核心反例回归） ────────────────────────────
test('I1) 默认预算下，所有面板 × caps × 边界 state 的返回视图都在预算内', () => {
  const states = [
    { errors: [] },
    richState(),
    { errors: [], diagnose: { at: 'x'.repeat(20000), line: 'y'.repeat(20000) } },
    null, 42, 'str', [], // 非对象输入也要能画且达标
  ]
  for (const caps of [CAPS_V1, CAPS_V2]) {
    for (const id of PANEL_IDS) {
      for (const st of states) {
        const r = assertBudget(buildView(st, caps, id))
        assert.equal(r.ok, true, `${id} caps=${caps.components.length} 返回视图超限: ${r.issues.join(';')}`)
      }
    }
  }
})

test('I1) 极小 limits 下返回视图不比最小安全兜底更大（门禁看 adapt 后）', () => {
  // budgetLimits 与 assertBudget 用同一套 limits；返回的兜底视图可能仍超人为极小值，
  // 但绝不能超过"最小安全视图"的规模——证明门禁作用点在最终视图。
  const tight = { nodes: 5, inputs: 32, bytes: 100000, depth: 8, children: 32 }
  const r = assertBudget(buildView({ errors: [] }, CAPS_V1, 'purge', tight), tight)
  // 最小兜底是一段 callout：根 stack + 1 section text + 1 callout ≈ 11 节点，
  // 远小于完整面板（>80），说明确实走了兜底而非返回原始超限树。
  assert.ok(r.nodes < 20, `应返回最小兜底视图，实际 ${r.nodes} 节点`)
})

// ── I2：确定性 ─────────────────────────────────────────────────────────
test('I2) buildView 同输入逐字节确定', () => {
  const st = richState()
  for (const id of PANEL_IDS) {
    const a = JSON.stringify(buildView(st, CAPS_V2, id))
    const b = JSON.stringify(buildView(st, CAPS_V2, id))
    assert.equal(a, b, `${id} 不确定`)
  }
})

// ── I3：adaptView 对同一 caps 幂等 ─────────────────────────────────────
test('I3) adaptView 幂等', () => {
  const v = buildView(richState(), CAPS_V2, 'purge')
  const once = JSON.stringify(adaptView(v, CAPS_V2))
  const twice = JSON.stringify(adaptView(adaptView(v, CAPS_V2), CAPS_V2))
  assert.equal(once, twice)
})

// ── I5：精简版保留按钮 ─────────────────────────────────────────────────
test('I5) purge-lite 保留可交互按钮，且两端逐字节一致', () => {
  const a = JSON.stringify(buildView(richState(), CAPS_V2, 'purge-lite'))
  const b = JSON.stringify(buildView(richState(), CAPS_V1, 'purge-lite'))
  assert.equal(a, b, '精简版桌面/手机渲染必须一致')
  const view = JSON.parse(a)
  let actionCount = 0
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) return n.forEach(walk)
    if (n.type === 'actions') actionCount += 1
    Object.values(n).forEach(walk)
  }
  walk(view)
  assert.ok(actionCount > 0, '精简版不能是只读死面板，必须保留 actions 按钮')
})

// ── I6：未知 id 回落 ───────────────────────────────────────────────────
test('I6) 未知 panelId 回落到 purge', () => {
  const st = richState()
  assert.equal(
    JSON.stringify(buildView(st, CAPS_V2, 'no-such-panel')),
    JSON.stringify(buildView(st, CAPS_V2, 'purge')),
  )
})

// ── I7：非对象 state 健壮 ──────────────────────────────────────────────
test('I7) 非对象 state 不抛且可画', () => {
  for (const s of [null, undefined, 42, 'str', [], new Date()]) {
    assert.doesNotThrow(() => buildView(s, CAPS_V2, 'purge'))
  }
})

// ── I4：计数口径一致 ───────────────────────────────────────────────────
test('I4) countNodes 与 assertBudget.nodes 一致', () => {
  const v = buildView(richState(), CAPS_V2, 'purge')
  assert.equal(countNodes(v), assertBudget(v).nodes)
})
