/**
 * 线上版本检查（只读、可缓存、失败静默）。
 *
 * 面板要能回答「我这是不是最新的」，但手机端不提供在线更新（/dsh-go/update 只回
 * unsupported）。这里直接读 GitHub 的最新 Release：tag、发布时间、install.sh 附件大小。
 * 3 秒超时 + 10 分钟缓存，离线或接口不可达时返回 ok:false，面板照常显示，只是不吹牛。
 * 1.7.65 起发布通道从对象存储迁到 GitHub Release，这里跟着改；未鉴权接口按 IP 限 60 次/小时，
 * 有 10 分钟缓存兜底。
 */
const RELEASES_URL = 'https://api.github.com/repos/Trace520/xi-tool/releases/latest'
const RELEASES_PAGE = 'https://github.com/Trace520/xi-tool/releases/latest'
const TTL_MS = 10 * 60 * 1000
const TIMEOUT_MS = 3000

let cache = { at: 0, value: null }

function empty(error = '') {
  return { ok: false, remote: '', at: '', sha256: '', size: 0, url: RELEASES_PAGE, error }
}

/**
 * @param {{force?: boolean}} [options]
 * @returns {Promise<{ok:boolean, remote:string, at:string, sha256:string, size:number, url:string, error:string}>}
 */
export async function checkOnlineVersion(options = {}) {
  const now = Date.now()
  if (options.force !== true && cache.value && now - cache.at < TTL_MS) return cache.value
  if (typeof fetch !== 'function') {
    const value = empty('no-fetch')
    cache = { at: now, value }
    return value
  }
  let value = empty()
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    const res = await fetch(RELEASES_URL, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json' },
    })
    clearTimeout(timer)
    if (!res.ok) {
      value = empty(`HTTP ${res.status}`)
    } else {
      const data = await res.json()
      const tag = typeof data?.tag_name === 'string' ? data.tag_name.replace(/^v/i, '') : ''
      // 自学习：复用这次已经拿到的 Release 正文，不额外发请求。
      // 用户没开启时 learnFromRelease 内部直接返回 0，一个字节都不写。
      try {
        const { learnFromRelease } = await import('../self-learn.js')
        await learnFromRelease(data)
      } catch {
        /* 学习失败静默，不影响版本检查 */
      }
      if (tag !== '') {
        const asset = Array.isArray(data.assets) ? data.assets.find((a) => a?.name === 'install.sh') : undefined
        value = {
          ok: true,
          remote: tag,
          at: typeof data.published_at === 'string' ? data.published_at : '',
          sha256: '',
          size: Number.isFinite(Number(asset?.size)) ? Number(asset.size) : 0,
          url: typeof asset?.browser_download_url === 'string' ? asset.browser_download_url : RELEASES_PAGE,
          error: '',
        }
      } else {
        value = empty('bad-json')
      }
    }
  } catch (error) {
    value = empty(String(error?.message ?? error).slice(0, 120))
  }
  cache = { at: now, value }
  return value
}

/** 版本号比较（只按主版本数字段比，够用且不引依赖）：remote > local 时返回 1。
 *  关键：本地版本带定制后缀（如 1.7.78-xi.1），此前把 '-xi.1' 拆成数字段 1，
 *  导致 compareVersions('1.7.78', '1.7.78-xi.1') = -1（误判本地更新），
 *  官方真出新版也永远不提示。现在剥离 -xi.N / -beta 等后缀，只比主版本。 */
export function compareVersions(remote, local) {
  const parse = (v) => String(v ?? '')
    .replace(/[-+].*$/, '')            // 去掉 xi/beta/rc 等定制后缀
    .split(/[.]/).map((x) => Number.parseInt(x, 10)).filter((x) => Number.isFinite(x))
  const a = parse(remote)
  const b = parse(local)
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x > y) return 1
    if (x < y) return -1
  }
  return 0
}

/** 上一次检查结果（可能为 null）。给同步渲染路径用：先 await 一次，再同步读。 */
export function cachedOnlineVersion() {
  return cache.value
}
