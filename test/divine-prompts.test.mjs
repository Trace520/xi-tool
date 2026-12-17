// 四条「疯狂」提示词专项测试。
// 覆盖：库结构完整 / 无来源标注 / 按编号查找 / 面板段渲染 4 个复制按钮 /
//       action 全登记 / 面板预算 / 复制动作返回完整文案且与库同源 / 未知编号不炸。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DIVINE_PROMPTS, divineById } from '../lib/divine-prompts.mjs'
import { buildView, budgetReport, assertBudget } from '../lib/panel/build.mjs'
import { ACTION_IDS, dispatch } from '../lib/panel/actions.mjs'

// 真实 App 会声明 actions/callout/actions 等组件；用空 components 会把按钮降级掉，测不到复制入口。
const CAPS = {
  protocol: 1,
  app: '1.0.0',
  locale: 'zh',
  surfaces: ['session.tab', 'chat.panel', 'features'],
  components: [
    'stack', 'row', 'text', 'accordion', 'button', 'callout',
    'kv', 'actions', 'metric', 'list', 'codeBlock', 'chart', 'divider',
  ],
}
const STATE = { engine: {}, selfcheck: {}, presets: {}, runtime: {}, consent: {}, errors: [] }

function collect(view, key, out = []) {
  if (!view || typeof view !== 'object') return out
  if (Array.isArray(view)) { view.forEach((v) => collect(v, key, out)); return out }
  if (Array.isArray(view[key])) out.push(...view[key])
  Object.values(view).forEach((v) => collect(v, key, out))
  return out
}

function collectTexts(view, out = []) {
  if (!view || typeof view !== 'object') return out
  if (Array.isArray(view)) { view.forEach((v) => collectTexts(v, out)); return out }
  if (typeof view.text === 'string') out.push(view.text)
  Object.values(view).forEach((v) => collectTexts(v, out))
  return out
}

test('1) 库结构完整：4 条、编号 1-4 唯一、每条含标题/口诀/完整正文', () => {
  assert.equal(DIVINE_PROMPTS.length, 4)
  assert.deepEqual(DIVINE_PROMPTS.map((p) => p.n), [1, 2, 3, 4])
  assert.equal(new Set(DIVINE_PROMPTS.map((p) => p.title)).size, 4, '标题不能重复')
  assert.equal(new Set(DIVINE_PROMPTS.map((p) => p.one)).size, 4, '口诀不能重复')
  for (const p of DIVINE_PROMPTS) {
    assert.ok(p.title && p.one, `第 ${p.n} 条缺标题/口诀`)
    assert.ok(typeof p.text === 'string' && p.text.length >= 60, `第 ${p.n} 条正文太短（${p.text?.length}）`)
    assert.ok(p.text.includes('目标'), `第 ${p.n} 条正文应以「目标」开头`)
    assert.ok(p.text.includes('交付'), `第 ${p.n} 条正文应含可验收的「交付」`)
  }
})

test('2) 库与面板文案无来源标注（抖音 / 无限∞ / 视频 / 来源 / 联网核实）', () => {
  const all = [
    ...DIVINE_PROMPTS.flatMap((p) => [p.title, p.one, p.text]),
  ].join('\n')
  for (const kw of ['抖音', '无限∞', '来源：', '联网核实', '这段视频', '视频里']) {
    assert.ok(!all.includes(kw), `提示词库不应出现来源标注「${kw}」`)
  }
  const viewText = collectTexts(buildView(STATE, CAPS, 'purge')).join('\n')
  assert.ok(!viewText.includes('抖音'), '面板不该出现「抖音」')
  assert.ok(!viewText.includes('无限∞'), '面板不该出现「无限∞」')
})

test('3) divineById：数字与字符串都命中，未知编号返回 null', () => {
  for (const n of [1, 2, 3, 4]) {
    assert.equal(divineById(n)?.n, n, `divineById(${n}) 命中`)
    assert.equal(divineById(String(n))?.n, n, `divineById('${n}') 命中`)
  }
  assert.equal(divineById(99), null)
  assert.equal(divineById('x'), null)
  assert.equal(divineById(null), null)
})

test('4) 面板渲染四条段 + 4 个复制按钮，action 全部在 ACTION_IDS 登记', () => {
  const view = buildView(STATE, CAPS, 'purge')
  // 段名在 section 的 label 字段，不是 text 节点，所以用整棵 JSON 判定。
  assert.ok(JSON.stringify(view).includes('四条疯狂提示词'), 'purge 面板应含「四条疯狂提示词」段')
  const buttons = collect(view, 'items').flat().filter((it) => typeof it?.action === 'string' && it.action.startsWith('divine.copy.'))
  assert.equal(buttons.length, 4, `应有 4 个复制按钮，实际 ${buttons.length}`)
  const ids = buttons.map((b) => b.action).sort()
  assert.deepEqual(ids, ['divine.copy.1', 'divine.copy.2', 'divine.copy.3', 'divine.copy.4'])
  for (const id of ids) {
    assert.ok(ACTION_IDS.some((b) => id === b || id.startsWith(`${b}.`)), `未登记: ${id}`)
  }
})

test('5) 面板仍在预算内（节点 ≤120、字节 ≤32KiB）', () => {
  const r = budgetReport(STATE, CAPS).find((x) => x.panel === 'purge')
  assert.equal(r.ok, true, `超预算: ${JSON.stringify(r)}`)
  assert.ok(r.nodes <= 120 && r.bytes <= 32768)
  assert.equal(assertBudget(buildView(STATE, CAPS, 'purge')).ok, true)
})

test('6) 四条复制动作：返回完整文案且与库同源，未知编号 ok:false 不抛', async () => {
  for (const p of DIVINE_PROMPTS) {
    const r = await dispatch(`divine.copy.${p.n}`, {}, {})
    assert.equal(r.ok, true, `divine.copy.${p.n} 应成功`)
    assert.equal(r.copy, p.text, `divine.copy.${p.n} 复制内容应与库 text 完全一致（同源）`)
    assert.match(r.message, /已复制/, `divine.copy.${p.n} 应有提示`)
  }
  const bad = await dispatch('divine.copy.99', {}, {})
  assert.equal(bad.ok, false)
  assert.match(bad.message, /没有第 99 条/)
})
