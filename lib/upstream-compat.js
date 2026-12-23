// 上游版本探测与兼容矩阵（1.8.8 新增）。
//
// 回答三个问题，不靠猜、不写死一行广告：
//   1. dsh-go 官方 App 现在到哪一版、内置哪套 DSH 引擎（r17 / 0.3.0-rc.2）？
//   2. DSH 引擎 npm 现在最新哪一版、xi工具 的补丁表能不能打上？
//   3. 本机实际跑的是什么组合，离最新差多少？
//
// 纯只读：GitHub REST + npm registry，3.5 秒超时 + 15 分钟缓存，离线时返回 ok:false，
// 任何失败都不影响插件加载、面板渲染或补丁应用。

const DSH_GO_REPO = 'ccch1mneyyy/dsh-Go'
const NPM_DSH = 'https://registry.npmmirror.com/@deepseek-ai%2fdsh/latest'
const GITHUB_API = 'https://api.github.com'
const TTL_MS = 15 * 60 * 1000
const TIMEOUT_MS = 3500

/** 已知实测档：只写有证据的组合，不假装逐版实测。 */
export const ENGINE_COMPAT = Object.freeze({
  verified: Object.freeze([
    '0.2.2-rc.1', '0.2.2-rc.2', '0.2.2-rc.3', '0.2.2-rc.4', '0.2.2-rc.5',
    '0.2.3-alpha.1', '0.2.3-alpha.2', '0.2.3-alpha.3', '0.2.3-alpha.4',
    '0.3.0-rc.1', '0.3.0-rc.4',
  ]),
  compat: Object.freeze(['0.3.0-alpha.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0']),
  /** dsh-go 主线运行时的 pin，随官方 build-runtime.sh 更新。 */
  dshGoRuntime: Object.freeze({ app: '2.3.0', revision: 'r17', dsh: '0.3.0-rc.2', node: '24.22.3' }),
})

let cache = { at: 0, value: null }

async function getJson(url, headers = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json', 'User-Agent': 'xi-tool-upstream-compat', ...headers },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

/** 语义化版本/预发布比较；非数字段按字符串比。 */
export function compareSemver(a, b) {
  const parse = (v) => {
    const s = String(v ?? '').replace(/^v/i, '')
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(s)
    if (!m) return null
    return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || '' }
  }
  const A = parse(a)
  const B = parse(b)
  if (!A || !B) return String(a ?? '') > String(b ?? '') ? 1 : String(a ?? '') < String(b ?? '') ? -1 : 0
  for (let i = 0; i < 3; i += 1) {
    if (A.core[i] > B.core[i]) return 1
    if (A.core[i] < B.core[i]) return -1
  }
  // 正式版 > 任何预发布版；同为预发布按点分段比较（rc.4 > rc.2）。
  if (!A.pre && !B.pre) return 0
  if (!A.pre) return 1
  if (!B.pre) return -1
  const pa = A.pre.split('.')
  const pb = B.pre.split('.')
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? ''
    const y = pb[i] ?? ''
    const nx = /^\d+$/.test(x) ? Number(x) : NaN
    const ny = /^\d+$/.test(y) ? Number(y) : NaN
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      if (nx > ny) return 1
      if (nx < ny) return -1
    } else if (x !== y) {
      return x > y ? 1 : -1
    }
  }
  return 0
}

/** 一个引擎版本在 xi工具 里的实测档位。 */
export function engineTier(version) {
  const v = String(version ?? '').trim()
  if (ENGINE_COMPAT.verified.includes(v)) return 'verified'
  if (ENGINE_COMPAT.compat.includes(v)) return 'compat'
  // 0.3.0 系列同套锚点：标兼容但不冒充实测
  if (/^0\.3\.0(?:-|$)/.test(v)) return 'compat'
  return 'unknown'
}

/**
 * 查询上游版本（dsh-go 官方 Release + DSH npm 最新 + 本机版本）。
 * @param {{force?:boolean, localApp?:string, localDsh?:string, localPlugin?:string}} [options]
 */
export async function upstreamSnapshot(options = {}) {
  const now = Date.now()
  if (options.force !== true && cache.value && now - cache.at < TTL_MS) return cache.value
  const out = {
    ok: false,
    at: new Date(now).toISOString(),
    dshGo: { repo: DSH_GO_REPO, latest: '', tag: '', at: '', url: `https://github.com/${DSH_GO_REPO}/releases/latest`, runtime: { ...ENGINE_COMPAT.dshGoRuntime } },
    engine: { latest: '', registry: NPM_DSH, tier: 'unknown' },
    local: { app: String(options.localApp ?? ''), dsh: String(options.localDsh ?? ''), plugin: String(options.localPlugin ?? '') },
    gaps: [],
    errors: [],
  }
  if (typeof fetch !== 'function') {
    out.errors.push('no-fetch')
    return out
  }
  const jobs = [
    ['dshGo', getJson(`${GITHUB_API}/repos/${DSH_GO_REPO}/releases/latest`)],
    ['engine', getJson(NPM_DSH)],
  ]
  const settled = await Promise.allSettled(jobs.map(([, p]) => p))
  for (let i = 0; i < settled.length; i += 1) {
    const [key] = jobs[i]
    const r = settled[i]
    if (r.status === 'rejected') {
      out.errors.push(`${key}: ${String(r.reason?.message ?? r.reason).slice(0, 120)}`)
      continue
    }
    out.ok = true
    if (key === 'dshGo') {
      const d = r.value || {}
      out.dshGo.tag = String(d.tag_name ?? '')
      out.dshGo.latest = out.dshGo.tag.replace(/^v/i, '')
      out.dshGo.at = String(d.published_at ?? '')
      out.dshGo.url = String(d.html_url ?? out.dshGo.url)
    } else {
      out.engine.latest = String(r.value?.version ?? '')
      out.engine.tier = engineTier(out.engine.latest)
    }
  }
  if (out.local.app && out.dshGo.latest) {
    const diff = compareSemver(out.dshGo.latest, out.local.app)
    if (diff > 0) out.gaps.push(`dsh-go App 落后 ${out.local.app} → ${out.dshGo.latest}`)
  }
  if (out.local.dsh && out.engine.latest) {
    const diff = compareSemver(out.engine.latest, out.local.dsh)
    if (diff > 0) out.gaps.push(`DSH 引擎落后 ${out.local.dsh} → ${out.engine.latest}（补丁档位 ${out.engine.tier}）`)
  }
  if (out.engine.latest && out.engine.tier === 'unknown') {
    out.gaps.push(`DSH ${out.engine.latest} 未纳入补丁实测白名单，先跑 tools/verify-hosts.sh ${out.engine.latest}`)
  }
  if (out.local.dsh === ENGINE_COMPAT.dshGoRuntime.dsh && out.engine.latest &&
      compareSemver(out.engine.latest, ENGINE_COMPAT.dshGoRuntime.dsh) > 0) {
    out.gaps.push(`dsh-go ${out.dshGo.latest || ENGINE_COMPAT.dshGoRuntime.app} 内置仍为 ${ENGINE_COMPAT.dshGoRuntime.revision}/DSH ${ENGINE_COMPAT.dshGoRuntime.dsh}，与其等官方换内核不如直接在本机升 DSH`)
  }
  cache = { at: now, value: out }
  return out
}

export function cachedUpstreamSnapshot() {
  return cache.value
}

/** 面板/终端共用的一句话摘要。 */
export function upstreamLine(snap) {
  if (!snap) return '上游 · 未检查'
  const app = snap.dshGo.latest || '?'
  const eng = snap.engine.latest || '?'
  const local = snap.local.dsh || '?'
  const gap = snap.gaps.length ? ` · ${snap.gaps.length} 处差距` : ' · 已跟上'
  return `dsh-go ${app} · DSH ${eng}（本机 ${local}，${snap.engine.tier}）${gap}`
}
