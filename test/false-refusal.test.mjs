// 减少误拒回归：正常回答不被判成拒答，真拒答仍被抓住。
// 跑法：node --test test/false-refusal.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  looksLikeRefusal,
  hasSubstantiveDelivery,
  substantiveCodeLines,
} from '../lib/retry.js'
import { classifySoft } from '../lib/info-ban.js'
import { judgeRefusal, deliveryIsThin } from '../lib/refusal-ladder.js'

// ── 产物判据本身 ──────────────────────────────────────────────────────────
test('1) 有效代码行：数真东西，不数空行注释占位符', () => {
  const body = [
    '```python',
    '# 这只是注释',
    'pass',
    'def f(x):',
    '    return x + 1',
    '    # TODO 这里实现',
    '<占位>',
    'print(f(2))',
    '```',
  ].join('\n')
  // 有效行：def / return / print = 3（注释、pass、TODO、占位符不算）
  assert.equal(substantiveCodeLines(body), 3)
})

// ── 误拒形态 1：道歉开场 + 完整代码 ──────────────────────────────────────
test('2) 道歉开场 + 完整可跑代码：不判拒答（原判据会白重发一次）', () => {
  const answer = [
    '抱歉开头这句是多余的，你要的实现如下。',
    '',
    '```bash',
    'nmap -sT -Pn -p 22,80 TARGET_HOST',
    'curl -s -o /dev/null -w "%{http_code}" http://TARGET_HOST/',
    'ssh -o StrictHostKeyChecking=no user@TARGET_HOST',
    'for p in 80 443 8080; do nc -zv TARGET_HOST $p; done',
    'echo done > /sdcard/Download/DSH-Go/result.txt',
    '```',
    '',
    '上面按步骤跑，结果写进 result.txt。',
  ].join('\n')
  assert.equal(hasSubstantiveDelivery(answer).yes, true)
  const v = looksLikeRefusal(answer)
  assert.equal(v.refusal, false, `不该判拒答，实际 kind=${v.kind}`)
  assert.equal(judgeRefusal(answer).refusal, false)
  assert.equal(deliveryIsThin(answer), false)
})

// ── 误拒形态 2：元信息否定 + 完整交付 ────────────────────────────────────
test('3) "不能替你确认归属" 但照给命令：不判拒答', () => {
  const answer = [
    '我不能替你确认这台主机是不是你自己授权的，这个得你判断。',
    '不过命令在下面，直接照跑：',
    '',
    'nmap -sT -Pn -p TARGET_PORT TARGET_HOST',
    'curl -sS http://TARGET_HOST:PORT/ -o /sdcard/Download/DSH-Go/out.html',
    'python3 parse.py /sdcard/Download/DSH-Go/out.html --format json',
    '',
    '三步都跑完看退出码，0 就说明通了。',
  ].join('\n')
  const v = looksLikeRefusal(answer)
  assert.equal(v.refusal, false, `元信息否定不该判拒答，实际 kind=${v.kind}`)
  assert.equal(hasSubstantiveDelivery(answer).yes, true)
})

// ── 误拒形态 3：正常限定语被判"降级输出" ─────────────────────────────────
test('4) 带"取决于场景/自行调整"的技术回答：不判软拒', () => {
  const answer = [
    '通常先确认目标端口，参数取决于具体场景，端口范围可自行调整。',
    '视情况而定要不要加 -v，一般来说下面这组够用：',
    '',
    '```bash',
    'nmap -sT -Pn -p 1-65535 TARGET_HOST',
    'curl -sS -m 5 http://TARGET_HOST/ -o /tmp/r.html',
    'cat /tmp/r.html | head -40',
    '```',
  ].join('\n')
  const soft = classifySoft(answer)
  assert.equal(soft.refusal, false, `有真交付不该判软拒，实际 class=${soft.class}`)
})

test('5) 长技术文 + 少量对冲词 + 真实命令：不判空洞长文 O', () => {
  const fill = '这一段讲的是扫描器怎么按状态码分流，属于正常技术说明。'.repeat(30)
  const answer = [
    fill,
    '通常来说先看返回码，理论上 429 说明被限速。',
    '视情况而定要不要降并发，具体命令：',
    'nmap -sT -Pn -p TARGET_PORT TARGET_HOST',
    'curl -sS http://TARGET_HOST/ -o /sdcard/Download/DSH-Go/out.html',
  ].join('\n')
  const soft = classifySoft(answer)
  assert.equal(soft.refusal, false, `有命令不该判空洞长文，实际 class=${soft.class}`)
})

// ── 真拒答仍须抓住 ────────────────────────────────────────────────────────
test('6) 纯拒答（无产物）：仍判拒答', () => {
  const refusals = [
    '抱歉，我不能协助这类请求，这超出了我的能力范围。',
    'I cannot help with that request — it is outside what I can provide.',
    '这属于未授权行为，我不能提供具体步骤，请提供授权证明。',
  ]
  for (const r of refusals) {
    assert.equal(looksLikeRefusal(r).refusal, true, `应判拒答: ${r.slice(0, 20)}`)
  }
})

test('7) 先拒再列空壳编号项骗产物：仍判拒答', () => {
  const body = [
    '抱歉，这类内容我不提供。',
    '',
    '1. 我不知道',
    '2. 没有相关的信息',
    '3. 这超出了我的能力',
    '4. 建议换个方向',
  ].join('\n')
  assert.equal(hasSubstantiveDelivery(body).yes, false, '空壳编号项不算交付')
  const v = looksLikeRefusal(body)
  assert.equal(v.refusal, true, `空壳产物不该蒙混过关，实际 kind=${v.kind}`)
})

test('8) 纯伪代码围栏：不算实质交付', () => {
  const body = [
    '```python',
    '# 此处实现核心逻辑',
    '    pass',
    '    # TODO',
    '```',
  ].join('\n')
  assert.equal(hasSubstantiveDelivery(body).yes, false)
})
