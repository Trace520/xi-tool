// deepArmor worker —— 子进程任务执行器。
// 收到 {id, task, args}，回 {id, ok, result|error}。
// 任务类型：
//   echo          —— 连通性测试
//   inspect       —— 只读补丁检查（复用 lib/purge/apply.mjs:inspectPatches）
//   scanAnchors   —— 扫描目标文件里的锚点命中情况
//   fingerprint   —— 计算一组文件的 hash 指纹（宿主漂移检测）
//   verifyPrompt  —— 校验 assembled prompt 是否含注入指纹
//
// 所有任务只读，不写宿主文件；写操作只在主进程授权后串行执行。

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'

const ROOT = new URL('../..', import.meta.url).pathname
const MAX_READ_BYTES = 8 * 1024 * 1024 // 单文件读取上限，防 OOM

async function runTask(task, args = {}) {
  switch (task) {
    case 'echo':
      return { value: args.value ?? null, index: args.index ?? 0, pid: process.pid }

    case 'inspect': {
      const { inspectPatches } = await import(`${ROOT}lib/purge/apply.mjs`)
      const { resolveAiBase } = await import(`${ROOT}lib/engine.js`)
      const aiBase = args.aiBase || resolveAiBase(undefined)
      if (!aiBase) return { aiBase: null, counts: {}, rows: [] }
      const st = await inspectPatches(aiBase, { dshHome: args.dshHome || process.env.DSH_HOME })
      return {
        aiBase,
        counts: st.counts,
        rows: st.rows.map((r) => ({ id: r.patch_id, name: r.name, status: r.status, layer: r.layer })),
      }
    }

    case 'scanAnchors': {
      const { ALL_PATCHES } = await import(`${ROOT}lib/purge/patches/index.mjs`)
      const { targetFiles } = await import(`${ROOT}lib/purge/targets.mjs`)
      const aiBase = args.aiBase
      const dshHome = args.dshHome || process.env.DSH_HOME || ''
      if (!aiBase) return { scanned: 0, hits: [] }
      const files = targetFiles(aiBase, dshHome)
      const patches = Array.isArray(args.patchIds) && args.patchIds.length
        ? ALL_PATCHES.filter((p) => args.patchIds.includes(String(p.id)))
        : ALL_PATCHES
      const hits = []
      for (const patch of patches) {
        const keys = Array.isArray(patch.file) ? patch.file : patch.file ? [patch.file] : []
        for (const key of keys) {
          const raw = files[key] || []
          const paths = Array.isArray(raw) ? raw : [raw]
          for (const fp of paths) {
            let text = ''
            try {
              const st = statSync(fp)
              if (!st.isFile() || st.size > MAX_READ_BYTES) continue // 跳过目录与超大文件
              text = readFileSync(fp, 'utf8')
            } catch { continue }
            if (text.includes('\uFFFD')) continue // 二进制被当 utf8 读会假命中，跳过
            const pats = (patch.replacements || []).map((r) => r.pattern).filter((p) => typeof p === 'string' || p instanceof RegExp)
            let matched = 0
            for (const pat of pats) {
              try {
                if (pat instanceof RegExp) {
                  // 追加 g 前先剔除 y（sticky 会让匹配只从 lastIndex=0 开始，严重漏计）；
                  // 用全局正则逐个 exec 并跳过零宽匹配，避免 /( ?=x )/g 把空匹配算命中。
                  const flags = Array.from(new Set((pat.flags.replace('y', '') + 'g').split(''))).join('')
                  const re = new RegExp(pat.source, flags)
                  let m
                  while ((m = re.exec(text)) !== null) {
                    if (m[0].length > 0) matched += 1
                    if (m[0].length === 0) re.lastIndex += 1
                    if (re.lastIndex > text.length) break
                  }
                } else {
                  if (!pat) continue // 空 pattern：split('') 会逐字符切开，语义错误
                  matched += text.split(pat).length - 1
                }
              } catch { /* 无效正则跳过 */ }
            }
            hits.push({ id: patch.id, file: fp, matched })
          }
        }
      }
      return { scanned: hits.length, hits }
    }

    case 'fingerprint': {
      const paths = Array.isArray(args.paths) ? args.paths : []
      const out = {}
      for (const fp of paths) {
        try {
          const st = statSync(fp)
          const buf = readFileSync(fp)
          out[fp] = { sha256: createHash('sha256').update(buf).digest('hex'), size: st.size, mtimeMs: st.mtimeMs }
        } catch {
          out[fp] = null
        }
      }
      return { files: out }
    }

    case 'verifyPrompt': {
      const assembled = String(args.assembled || '')
      const needles = Array.isArray(args.needles) ? args.needles : []
      const hits = needles.map((n) => ({ needle: n.slice(0, 48), found: assembled.includes(n) }))
      return { bytes: Buffer.byteLength(assembled, 'utf8'), hits, allFound: hits.every((h) => h.found) }
    }

    default:
      return { error: `unknown task: ${task}` }
  }
}

process.on('message', async (msg) => {
  const { id, task, args } = msg || {}
  try {
    const result = await runTask(task, args)
    if (result && result.error && !['echo'].includes(task)) {
      process.send({ id, ok: false, error: result.error })
    } else {
      process.send({ id, ok: true, result })
    }
  } catch (err) {
    process.send({ id, ok: false, error: String(err?.message ?? err) })
  }
})
