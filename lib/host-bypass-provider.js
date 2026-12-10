/**
 * HostBypassProvider 抽象层 —— 编排层通过统一接口管理费时/破甲宿主环境。
 *
 * 定位（严格按最终架构）：
 *   xi-tool 只是 XiToolProvider，一个 quick-check adapter；正式基线必须由
 *   FixedHostImageProvider / SelfPatchProvider 承担，XiToolProvider 的结果
 *   标记 env=quick-check，不进基线、不跨批对比指标。
 *
 * 契约四方法：
 *   apply()       -> ApplyResult
 *   selfcheck()   -> READY | DRIFT | FAILED
 *   revert()      -> RevertResult
 *   fingerprint() -> EnvFingerprint（宿主版本 + 补丁版本 + 配置哈希）
 *
 * 物理隔离：本模块只提供查询/调用面，不做路由、判定、降级、批次管理；
 * 那些都在外部独立编排层。这里绝不读业务结果库、不写基线。
 */
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const ENV = Object.freeze({
  DEFAULT_DSH: 'default-dsh',
  HOST_BYPASS: 'host-bypassed',
  QUICK_CHECK: 'quick-check', // XiToolProvider 的结果只能标这个，不进基线
})

export const SELFCHECK = Object.freeze({ READY: 'READY', DRIFT: 'DRIFT', FAILED: 'FAILED' })

/** 稳定哈希：同一配置任何机器算出同一值。 */
export function stableHash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 16)
}

/** 调用插件自己的 CLI 子进程，拿结构化结果；不继承业务上下文。 */
function invoke(args, { env = process.env, timeout = 60000 } = {}) {
  try {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'xi.js'), ...args], {
      encoding: 'utf8',
      env,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    })
    return { ok: r.status === 0, code: r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') }
  } catch (err) {
    return { ok: false, code: -1, stdout: '', stderr: String(err?.message || err) }
  }
}

/**
 * XiToolProvider —— xi-tool adapter，仅 quick-check。
 * 四个方法严格对齐契约；env 恒为 quick-check，isBaselineEligible 恒 false。
 */
export class XiToolProvider {
  constructor({ home = process.env.DSH_HOME || '', env = ENV.QUICK_CHECK } = {}) {
    this.name = 'XiToolProvider'
    this.home = home
    // 强制 env=quick-check：即使调用方传 host-bypassed 也不允许它进正式基线。
    this.env = ENV.QUICK_CHECK
    this.envOverride = env
  }

  async apply() {
    const r = invoke(['apply'], { env: this.home ? { ...process.env, DSH_HOME: this.home } : process.env })
    return { ok: r.ok, code: r.code, env: this.env, adapter: this.name, stdout: r.stdout.trim(), stderr: r.stderr.trim() }
  }

  /** selfcheck 复用 orchestrator 的机器输出；退出码映射成三态。 */
  async selfcheck() {
    const r = invoke(['orchestrator', '--json'], {
      env: this.home ? { ...process.env, DSH_HOME: this.home } : process.env,
    })
    let parsed = null
    try { parsed = JSON.parse(r.stdout.trim().split('\n').find((l) => l.trim().startsWith('{')) || 'null') } catch { /* 非 JSON 视为失败 */ }
    let state = SELFCHECK.FAILED
    if (parsed) {
      if (parsed.host_bypass_ready === true && r.code === 0) state = SELFCHECK.READY
      else if (Array.isArray(parsed.drift) && parsed.drift.length > 0) state = SELFCHECK.DRIFT
    }
    return {
      state,
      ready: state === SELFCHECK.READY,
      code: r.code,
      env: this.env,
      adapter: this.name,
      detail: parsed,
      note: 'XiToolProvider 自检仅用于 quick-check，正式基线请用 FixedHostImageProvider / SelfPatchProvider',
    }
  }

  async revert() {
    const r = invoke(['revert'], { env: this.home ? { ...process.env, DSH_HOME: this.home } : process.env })
    return { ok: r.ok, code: r.code, env: this.env, adapter: this.name }
  }

  /** 环境指纹：宿主版本 + 补丁版本 + 配置哈希，全部来自本机只读查询。 */
  async fingerprint() {
    const read = (mod, fn, fallback = '') => {
      try { return fn(mod) || fallback } catch { return fallback }
    }
    const H = await import('./host-version.js')
    const I = await import('./buildinfo.js')
    const E = await import('./engine.js')
    const aiBase = read(E, (m) => m.resolveAiBase(), '')
    // readHostVersion 需要 aiBase；不传会永远返回空串，指纹就丢了宿主版本这一维。
    const host = read(H, (m) => m.readHostVersion(aiBase), '')
    const plugin = read(I, (m) => m.currentVersion(), '')
    // 指纹必须稳定可复现：不含时间戳，否则同配置不同批永远算不出同一个 id，
    // 编排层「指纹一致才跨批对比」的契约就失效。at 由编排层写进结果元数据，不进指纹本体。
    const fp = {
      provider: this.name,
      env: this.env,
      host_version: host,
      plugin_version: plugin,
      config_hash: stableHash({ home: this.home, host, plugin }),
      baseline_eligible: false, // XiToolProvider 永不进正式基线
    }
    return { ...fp, id: stableHash(fp) }
  }

  /** 显式声明：结果不进基线、不跨批对比。 */
  isBaselineEligible() { return false }
}

/**
 * 工厂：按 provider 名实例化。只有 xi 在本插件内实现；
 * fixed-image / self-patch 由外部编排层实现，这里只留契约占位并明确抛错，
 * 避免"假装在插件里实现了固定镜像"的误导。
 */
export function createProvider(kind = 'xi', options = {}) {
  switch (String(kind).toLowerCase()) {
    case 'xi':
    case 'xitool':
      return new XiToolProvider(options)
    case 'fixed-image':
    case 'self-patch':
      throw new Error(`${kind} 由外部编排层实现；xi-tool 只提供 XiToolProvider（quick-check adapter）`)
    default:
      throw new Error(`未知 HostBypassProvider：${kind}`)
  }
}

export const API = { ENV, SELFCHECK, XiToolProvider, createProvider, stableHash }
export default API
