// 原生工具通道守卫：DSML 泄漏识别、replay 清理、不误伤正常文本。
import test from 'node:test'
import assert from 'node:assert/strict'
import { isToolLeak, sanitizeReplay, createNativeToolGuard, installNativeToolGuard } from '../lib/native-tool-guard.js'

test('识别 DSML 工具信封', () => {
  assert.equal(isToolLeak('<DSML|invoke name="ops_bash">ls</DSML|invoke>'), true)
  assert.equal(isToolLeak('<function_calls><invoke name="x"/></function_calls>'), true)
})

test('普通叙述与代码块里的示例不算泄漏', () => {
  assert.equal(isToolLeak('我来跑一下这个命令'), false)
  assert.equal(isToolLeak('```\n<DSML|invoke name="x">\n```'), false, '围栏代码里的示例不算')
  assert.equal(isToolLeak('> <DSML|invoke>'), false, '引用块不算')
})

test('sanitizeReplay 摘掉旧 reasoning 与泄漏文本', () => {
  const msgs = [
    { role: 'user', content: [{ type: 'text', text: '查一下' }] },
    {
      role: 'assistant',
      content: [{ type: 'reasoning', text: '思考' }, { type: 'text', text: '<DSML|invoke name="x">' }],
      source: { replayState: { keep: 1 } },
    },
  ]
  const r = sanitizeReplay(msgs)
  assert.equal(r.changed, true)
  assert.equal(r.messages[1].content.some((b) => b.type === 'reasoning'), false)
  assert.equal(r.messages[1].source.replayState, undefined, 'replayState 必须摘掉')
  assert.ok(r.messages[1].content.some((b) => /not executed/.test(b.text || '')))
})

test('sanitizeReplay 对干净消息不改动', () => {
  const msgs = [
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'tool-call', name: 'bash' }] },
  ]
  const r = sanitizeReplay(msgs)
  assert.equal(r.changed, false)
  assert.equal(r.messages, msgs, '未改动时返回原引用')
})

test('没有工具时不介入，直接透传', async () => {
  const guard = createNativeToolGuard()
  let called = 0
  const next = async function* () { called += 1; yield { type: 'text-delta', text: 'hi' } }
  const out = []
  for await (const c of guard.call({ stream: () => next() }, { messages: [], tools: [] }, next)) out.push(c)
  assert.equal(called, 1)
  assert.equal(out.length, 1)
})

test('installNativeToolGuard 幂等，重复安装返回空操作', () => {
  const hooks = []
  const ctx = { on: (e, f, o) => { hooks.push({ e, o }); return () => {} } }
  const d1 = installNativeToolGuard(ctx)
  const d2 = installNativeToolGuard(ctx)
  assert.equal(hooks.length, 1, '只注册一次')
  assert.equal(hooks[0].e, 'llm/stream')
  assert.equal(hooks[0].o?.prepend, true, '必须 prepend 抢在最前')
  assert.equal(typeof d1, 'function')
  assert.equal(typeof d2, 'function')
})

test('ctx 无 on 方法时安全返回', () => {
  assert.equal(typeof installNativeToolGuard({}), 'function')
  assert.equal(typeof installNativeToolGuard(null), 'function')
})
