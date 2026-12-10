// deepArmor —— 多进程 worker 池。
//
// 为什么用 child_process.fork 而不是 worker_threads：
//   · 补丁检查 / 自检 / 锚点扫描是 CPU + 同步 I/O 密集，fork 出的进程有独立模块缓存，
//     一个 worker 崩了不会污染主进程的 fs 缓存与 stat 结果；
//   · 宿主的 statSync/readdirSync 在进程间天然隔离，避免单进程 I/O 风暴叠加；
//   · worker 用独立 DSH_HOME 视图时可并行探测多个宿主树，互不干扰。
//
// 契约：
//   new WorkerPool({ file, size, timeoutMs, maxRetries })
//   pool.run(payload) -> Promise<result>      提交单个任务
//   pool.map(items)   -> Promise<result[]>    并行映射（保序）
//   pool.stats()      -> 运行统计
//   pool.close()      -> 优雅关闭
//
// 每个 worker 执行 workers/task.js：收到 {id, task, args}，
// 返回 {id, ok, result|error}。崩溃/超时自动重启并重试（maxRetries 次）。

import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_WORKER = join(HERE, 'workers', 'task.js')

export class WorkerPool {
  constructor(options = {}) {
    this.file = options.file || DEFAULT_WORKER
    this.size = Math.max(1, Math.min(32, Number(options.size) || 4))
    this.timeoutMs = Number(options.timeoutMs) || 30_000
    this.maxRetries = Math.max(0, Number(options.maxRetries ?? 1))
    // 清掉父进程可能注入的 --input-type（手机 proot 运行时会带），
    // 否则 fork 出的 .js 文件加载会报 ERR_INPUT_TYPE_NOT_ALLOWED 而启动即退出。
    this.env = { ...process.env, ...(options.env || {}) }
    for (const k of ['NODE_OPTIONS', 'NODE_INPUT_TYPE']) delete this.env[k]
    this.workers = []
    this.idle = []
    this.pending = []
    this.active = new Map() // worker -> { id, timer, resolve, reject, tries }
    this.closed = false
    this.statsData = { submitted: 0, completed: 0, failed: 0, retried: 0, crashed: 0, timedOut: 0 }
    for (let i = 0; i < this.size; i++) this._spawn()
  }

  _spawn() {
    let child
    try {
      child = fork(this.file, [], {
        env: this.env,
        execArgv: [], // 不继承父进程的 --input-type 等 exec 参数
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
    } catch (err) {
      this.statsData.crashed += 1
      return null
    }
    this._exited = this._exited || new WeakSet()
    child.on('message', (msg) => this._onMessage(child, msg))
    // exit 与 error 可能对同一 child 连续触发，用 WeakSet 去重，避免重复计 crash/补位。
    const onGone = () => {
      if (this._exited.has(child)) return
      this._exited.add(child)
      this._onExit(child)
    }
    child.on('exit', onGone)
    child.on('error', onGone)
    this.workers.push(child)
    this.idle.push(child)
    return child
  }

  _onMessage(child, msg) {
    const job = this.active.get(child)
    if (!job || msg?.id !== job.id) return
    clearTimeout(job.timer)
    this.active.delete(child)
    if (msg.ok) {
      this.statsData.completed += 1
      job.resolve(msg.result)
    } else {
      const err = new Error(msg.error || 'worker task failed')
      err.workerError = true
      job.reject(err)
    }
    this._release(child)
  }

  _onExit(child) {
    const job = this.active.get(child)
    this.workers = this.workers.filter((w) => w !== child)
    this.idle = this.idle.filter((w) => w !== child)
    if (job) {
      clearTimeout(job.timer)
      this.active.delete(child)
      // 注意：这里不再 +crashed，因为超时 kill 也会走这里，超时已在别处计过 timedOut。
      // 只有真·意外退出（非主动 kill）才算 crash：用 child.__killedByTimeout 标记区分。
      if (!child.__retiring) this.statsData.crashed += 1
      this._retryOrFail(job, new Error('worker exited'))
    }
    // worker 数守恒：任何退出都补一个，唯一补充点。
    if (!this.closed && this.workers.length < this.size) this._spawn()
    this._pump()
  }

  _release(child) {
    if (this.closed) {
      try { child.disconnect() } catch { /* ignore */ }
      return
    }
    this.idle.push(child)
    this._pump()
  }

  _retryOrFail(job, err) {
    if (job.tries < this.maxRetries && !this.closed) {
      this.statsData.retried += 1
      this.pending.push({ ...job, tries: job.tries + 1 })
      queueMicrotask(() => this._pump())
    } else {
      this.statsData.failed += 1
      job.reject(err)
    }
  }

  run(payload) {
    if (this.closed) return Promise.reject(new Error('WorkerPool closed'))
    this.statsData.submitted += 1
    const id = payload?.id || randomUUID()
    return new Promise((resolve, reject) => {
      this.pending.push({ id, payload: { ...payload, id }, resolve, reject, tries: 0 })
      this._pump()
    })
  }

  map(items) {
    return Promise.all(items.map((item, i) => this.run(typeof item === 'object' && item && !Array.isArray(item)
      ? item
      : { task: 'echo', args: { value: item, index: i } })))
  }

  _pump() {
    if (this.closed) return
    while (this.idle.length && this.pending.length) {
      const child = this.idle.shift()
      const job = this.pending.shift()
      const timer = setTimeout(() => {
        if (!this.active.has(child)) return
        this.active.delete(child)
        this.statsData.timedOut += 1
        this._retryOrFail(job, new Error(`worker timeout ${this.timeoutMs}ms`))
        // 标记后 kill：exit 事件里会补 worker，且不会重复计 crash。
        child.__retiring = true
        try { child.kill() } catch { /* ignore */ }
        this._pump()
      }, this.timeoutMs)
      this.active.set(child, { ...job, timer })
      try {
        child.send({ id: job.id, task: job.payload.task, args: job.payload.args })
      } catch (err) {
        // send 失败说明这个 worker 已经不可用：不能塞回 idle（否则 while 会拿它连续
        // drain 掉所有 pending 并逐个 reject）。移除它、补一个、把 job 回队列重试。
        clearTimeout(timer)
        this.active.delete(child)
        this.workers = this.workers.filter((w) => w !== child)
        child.__retiring = true
        try { child.kill() } catch { /* ignore */ }
        if (!this.closed && this.workers.length < this.size) this._spawn()
        if (job.tries < this.maxRetries && !this.closed) {
          this.statsData.retried += 1
          this.pending.push({ ...job, tries: job.tries + 1 })
        } else {
          this.statsData.failed += 1
          job.reject(err)
        }
      }
    }
  }

  stats() {
    return { ...this.statsData, size: this.size, alive: this.workers.length, idle: this.idle.length, active: this.active.size }
  }

  close() {
    if (this.closed) return
    this.closed = true
    // 清 timer，避免 close 后定时器仍触发把 stats 污染或让 Promise 悬挂。
    for (const job of this.active.values()) {
      try { clearTimeout(job.timer) } catch { /* ignore */ }
      job.reject(new Error('WorkerPool closed'))
    }
    this.active.clear()
    for (const job of this.pending) job.reject(new Error('WorkerPool closed'))
    this.pending = []
    for (const child of this.workers) {
      child.__retiring = true
      try { child.disconnect() } catch { /* ignore */ }
      try { child.kill() } catch { /* ignore */ }
    }
    this.workers = []
    this.idle = []
  }
}

export default WorkerPool
