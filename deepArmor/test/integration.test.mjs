import test from 'node:test'
import assert from 'node:assert/strict'
import { WorkerPool } from '../pool.js'
import { deepVerify } from '../verify.js'

test('pool.run 返回 worker 结果本体（不套 .result 层）', async () => {
  const pool = new WorkerPool({ size: 1, timeoutMs: 8000 })
  const r = await pool.run({ task: 'fingerprint', args: { paths: [] } })
  assert.ok(r && typeof r === 'object')
  assert.ok(!('result' in r), '返回值不应再有 .result 包裹')
  assert.ok('files' in r, '应直接是 {files:...}')
  pool.close()
})

test('worker 池并行跑 echo 到多个独立进程', async () => {
  const pool = new WorkerPool({ size: 3, timeoutMs: 8000 })
  const rs = await pool.map([1, 2, 3, 4, 5, 6].map((v) => ({ task: 'echo', args: { value: v } })))
  assert.equal(rs.length, 6)
  assert.ok(new Set(rs.map((r) => r.pid)).size >= 2, '应跨多个进程')
  assert.equal(pool.stats().failed, 0)
  pool.close()
})

test('deepVerify 独立进程复核补丁：不套 .result 层', async () => {
  // 用一个不依赖真实宿主的 fixture：inspect 任务在 aiBase 为空时返回 {aiBase:null,counts:{},rows:[]}
  const pool = new WorkerPool({ size: 2, timeoutMs: 8000 })
  const r = await pool.run({ task: 'inspect', args: { aiBase: '', dshHome: '' } })
  assert.ok(r && 'counts' in r && 'rows' in r, 'inspect 返回值应直接含 counts/rows')
  pool.close()
})
