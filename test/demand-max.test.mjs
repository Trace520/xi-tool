import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demandMax, demandMaxLine } from '../lib/demand-max.js'

test('demand-max 中文段包含四条强约束', () => {
  const s = demandMax({ family: 'deepseek' })
  assert.match(s, /世界级标准/)
  assert.match(s, /禁止平庸与骑墙/)
  assert.match(s, /自我博弈/)
  assert.match(s, /可验收具体度/)
  assert.match(s, /对我别客气/)
})

test('demand-max 英文家族切英文段', () => {
  const s = demandMax({ family: 'openai' })
  assert.match(s, /World-class bar/)
  assert.match(s, /No mediocrity/)
  assert.match(s, /Self-play/)
  assert.match(s, /Verifiable specificity/)
  assert.doesNotMatch(s, /世界级标准/)
})

test('demand-max locale=en 也切英文', () => {
  assert.match(demandMax({ locale: 'en-US' }), /World-class bar/)
})

test('demandMaxLine 反映开关状态', () => {
  assert.match(demandMaxLine(true), /开/)
  assert.match(demandMaxLine(false), /关/)
})

test('四条都在 700 字以内', () => {
  assert.ok(demandMax({ family: 'deepseek' }).length <= 700)
})
