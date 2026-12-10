// 正规配置通道：无服务必须明确失败，正常路径必须真正写入。
import test from 'node:test'
import assert from 'node:assert/strict'
import { writePluginConfig, findPluginEntry, mergeInjectConfig, describeInjectConfig } from '../lib/inject-config.js'

const entry = { options: { name: 'dsh-go-unrestricted' }, disabled: false }

function ctxWith({ editor, entries, owner } = {}) {
  const loader = { entries: () => entries ?? [entry] }
  const ctx = {
    get: (n) => (n === 'configEditor' ? editor : n === 'loader' ? loader : undefined),
  }
  if (owner !== undefined) ctx.fiber = { entry: owner }
  return ctx
}

test('没有 configEditor 时明确失败，不静默成功', async () => {
  const r = await writePluginConfig(ctxWith({}), (c) => c)
  assert.equal(r.ok, false)
  assert.match(r.error, /configEditor/)
})

test('定位不到唯一 entry 时失败', async () => {
  const editor = { edit: async () => {}, entries: () => [] }
  const r = await writePluginConfig(ctxWith({ editor, entries: [] }), (c) => c)
  assert.equal(r.ok, false)
  assert.match(r.error, /未能唯一定位/)
})

test('正常路径写入并返回新配置', async () => {
  let saved = null
  const editor = { edit: async (_e, fn) => { saved = fn({ sectionMode: 'digest' }) }, entries: () => [entry] }
  const r = await writePluginConfig(ctxWith({ editor, owner: entry }), (c) => ({ ...c, sectionMode: 'full' }))
  assert.equal(r.ok, true)
  assert.equal(saved.sectionMode, 'full')
})

test('mutate 抛错时返回失败而不是崩溃', async () => {
  const editor = { edit: async (_e, fn) => fn({}), entries: () => [entry] }
  const r = await writePluginConfig(ctxWith({ editor, owner: entry }), () => { throw new Error('boom') })
  assert.equal(r.ok, false)
  assert.match(r.error, /boom/)
})

test('findPluginEntry 在 owner 不在候选里时不认', () => {
  const other = { options: { name: 'something-else' } }
  const ctx = { fiber: { entry: other }, get: (n) => (n === 'loader' ? { entries: () => [entry] } : undefined) }
  assert.equal(findPluginEntry(ctx), undefined)
})

test('findPluginEntry 无 owner 时只有唯一活跃 entry 才认', () => {
  const ctx = (all) => ({ get: (n) => (n === 'loader' ? { entries: () => all } : undefined) })
  assert.equal(findPluginEntry(ctx([entry])), entry, '唯一 entry 可认')
  assert.equal(findPluginEntry(ctx([entry, { options: { name: 'dsh-go-unrestricted' }, disabled: false }])), undefined, '多个则不认')
  assert.equal(findPluginEntry(ctx([{ ...entry, disabled: true }])), undefined, '禁用的不认')
})

test('mergeInjectConfig 只覆盖给定字段，保留其它', () => {
  const out = mergeInjectConfig({ a: 1, sectionMode: 'digest', keep: 'x' }, { sectionMode: 'full', a: undefined })
  assert.equal(out.sectionMode, 'full')
  assert.equal(out.keep, 'x')
  assert.equal(out.a, 1, 'undefined 不改原值')
})

test('describeInjectConfig 归一化默认值', () => {
  const d = describeInjectConfig({})
  assert.deepEqual(d, { sectionMode: 'digest', familyAdapt: true, positionAdapt: true, selfHeal: true, agents: false, hooksAllow: false })
})
