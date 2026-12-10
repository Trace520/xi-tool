// xi工具 —— 更新下载流程（工具 armor_update 的执行后端）。
//
// 历史上 index.js 动态 import './update-flow.js'，但该文件从未随包发布，
// 导致 armor_update 工具调用时必然 import 失败并被外层 catch 吞掉，表现"点了没反应"。
// 这里补上：只下载 + 校验 SHA256，不自动安装（安装仍由用户确认后跑 install.sh）。
//
// 复用 lib/updater.js 的 downloadInstaller（已实现镜像回退 + SHA256 校验），
// 并返回工具渲染层期望的字段：{ ok, size, mirror, elapsedMs, sha256, reason, tried }。

import { statSync } from 'node:fs'
import { downloadInstaller } from './updater.js'

/**
 * 下载一个新版本安装包，只落盘不执行。
 * @param {{ version?: string, expectSha256?: string }} args
 * @returns {Promise<{ok:boolean,size?:number,mirror?:string,elapsedMs?:number,sha256?:string,path?:string,verified?:boolean,reason?:string,tried?:string[]}>}
 */
export async function fetchRelease(args = {}) {
  const started = Date.now()
  const version = String(args?.version || '').trim() || 'latest'
  const expect = String(args?.expectSha256 || '').trim().toLowerCase()

  try {
    // downloadInstaller 内部按 github → ghproxy → ghfast 逐个尝试，任一成功即返回。
    // 它接受具体版本号；传 'latest' 时先解析线上最新稳定版本。
    let target = version
    if (version === 'latest') {
      try {
        const { checkOnlineVersion } = await import('./panel/update-check.js')
        const online = await checkOnlineVersion({ force: true })
        target = String(online?.version || online?.latest || '').trim() || version
      } catch {
        /* 解析失败就让 downloadInstaller 用原始值，由它报错 */
      }
    }

    const r = await downloadInstaller(target)

    // 若调用方给了期望 sha256，二次校验（downloadInstaller 已校验过 SHA256SUMS）。
    if (expect && r.sha256 && r.sha256 !== expect) {
      return {
        ok: false,
        reason: `sha256 不匹配（期望 ${expect.slice(0, 12)}…，实际 ${r.sha256.slice(0, 12)}…）`,
        tried: [r.mirror].filter(Boolean),
        elapsedMs: Date.now() - started,
      }
    }

    let size = 0
    try {
      size = statSync(r.path).size
    } catch {
      /* 落盘成功但读不到大小不影响结果 */
    }

    return {
      ok: true,
      size,
      mirror: r.mirror || '',
      elapsedMs: Date.now() - started,
      sha256: r.sha256 || '',
      path: r.path,
      verified: Boolean(r.verified),
      tried: [r.mirror].filter(Boolean),
    }
  } catch (err) {
    return {
      ok: false,
      reason: String(err?.message ?? err),
      tried: [],
      elapsedMs: Date.now() - started,
      releasePage: err?.releasePage || '',
    }
  }
}

export default fetchRelease
