#!/usr/bin/env node
// xi工具 status：把授权、引擎补丁、自检三段状态合成一眼可读的输出。
// 由 bin/xi.js status 调用。
import { resolveDshHome } from '../lib/purge/targets.mjs'
import { resolveAiBase, summaryLine } from '../lib/engine.js'
import { selfCheck, selfCheckLine } from '../lib/selfcheck.js'

const home = process.env.DSH_HOME || resolveDshHome()

// 授权段：用主 lib/consent.js 的 boundaryReport（与 diagnose/面板同源、权威）。
// consent-v2 走 v2Home 子目录，可能不是实际账本位置，别在这里用它。
try {
  const c = await import('../lib/consent.js')
  const rep = c.boundaryReport({ home })
  const st = rep.state
  console.log(`授权     L${st.level} ${c.LEVELS[st.level]?.name || ''} · 链${rep.chain?.ok ? '完好' : '断裂'}`)
} catch (e) {
  console.log(`授权     读取失败：${e.message}`)
}

// 引擎补丁段
try {
  const report = await import('../lib/engine.js').then((m) => m.status({ dshHome: home }))
  console.log(`引擎     ${summaryLine(report)}`)
} catch (e) {
  console.log(`引擎     读取失败：${e.message}`)
}

// 自检段
try {
  const result = await selfCheck(resolveAiBase(undefined), home)
  console.log(`自检     ${selfCheckLine(result)}`)
} catch (e) {
  console.log(`自检     读取失败：${e.message}`)
}
