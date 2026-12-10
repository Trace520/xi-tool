// deepArmor —— 深层破甲引擎统一入口。
//
// 把五个子系统串成一条可编排、可观测的流水线：
//   多进程 worker 池 → 抗篡改授权门 → hash 备份 → 引擎补丁(并行检查) → 真实自检 → 提示词增强
//
// 主 API：
//   deepArmor.diagnose()  —— 只读：多进程并行取证 + 真实自检，不写任何文件
//   deepArmor.apply(opts) —— 写：过授权门 → 备份 → 打补丁 → 复检（授权不足则拒绝）
//   deepArmor.revert()    —— 原子回滚到指定轮次
//   deepArmor.prompt(assembly, opts) —— 提示词层增强（跨通道去重 + 家族适配）
//
// 设计纪律：
//   · 诊断全只读、全并行；写操作串行且必须过 fail-closed 授权门；
//   · 任何一步失败都返回结构化结果，不抛到宿主；
//   · 与 xi工具原三路注入、补丁表完全兼容，可叠加使用。

import { WorkerPool } from './pool.js'
import * as consent from './consent-v2.js'
import * as backup from './backup-v2.js'
import * as verify from './verify.js'
import * as prompt from './prompt-v2.js'
import { resolveDshHome } from '../lib/purge/targets.mjs'
import { ensure as engineEnsure, resolveAiBase } from '../lib/engine.js'

const DEFAULT_SIZE = Number(process.env.DSH_DEEPARMOR_WORKERS) || 4

/**
 * 只读诊断：多进程并行跑补丁检查 + 锚点扫描 + 宿主指纹，再真实自检。
 */
export async function diagnose(options = {}) {
  const home = options.home || resolveDshHome()
  // 旧 v1 anchor 自动迁移（仅哈希链完整时），避免升级后整体不可信。
  try {
    const c = consent.verifyChain(home)
    if (!c.ok && /版本不符/.test(c.reason || '')) consent.migrateAnchorV2(home)
  } catch { /* 迁移失败保持原状，下面仍会报不可信 */ }
  const aiBase = options.aiBase || resolveAiBase(undefined)
  const pool = new WorkerPool({ size: options.workers || DEFAULT_SIZE, timeoutMs: options.timeoutMs || 30_000 })
  const started = Date.now()
  try {
    // 两项轻量 worker 任务并行下发；deepVerify 内部自己也要用 pool，单独串行跑，
    // 避免和它竞争同一池（4 worker 时并发提交会排队甚至超时，导致 Promise.all 一起 reject）。
    const [inspect, fingerprints] = await Promise.all([
      pool.run({ task: 'inspect', args: { aiBase, dshHome: home } }).catch((e) => ({ result: { error: String(e.message || e) } })),
      pool.run({
        task: 'fingerprint',
        args: { paths: [home, aiBase].filter(Boolean).map((p) => `${p}/package.json`) },
      }).catch((e) => ({ result: { error: String(e.message || e) } })),
    ])
    const deep = await verify.deepVerify({ home, aiBase, pool, assembled: options.assembled })

    const consentState = consent.currentState(home)
    return {
      ok: true,
      mode: 'diagnose',
      at: new Date().toISOString(),
      elapsedMs: Date.now() - started,
      pool: pool.stats(),
      host: { aiBase, home },
      consent: { level: consentState.level, trusted: consentState.trusted, reason: consentState.reason },
      inspect: inspect || null,
      fingerprints: fingerprints || null,
      verify: deep,
      hint: consentState.trusted
        ? (deep?.ok ? '深层诊断全绿' : '发现未通过层，见 verify')
        : `授权链不可信：${consentState.reason}`,
    }
  } finally {
    pool.close()
  }
}

/**
 * 写执行：过授权门 → hash 备份 → 打补丁 → 复检。
 * 返回结构化结果；授权不足时 refuse 并给出如何授权。
 */
export async function apply(options = {}) {
  const home = options.home || resolveDshHome()
  const started = Date.now()

  // 0. 旧 v1 anchor 自动迁移到 v2（与 diagnose/consent 一致）：
  //    全新机器授权后 anchor 可能是 v1，若不在授权门前迁移，apply 会被
  //    「版本不符」直接拒绝，表现为「装了没用」。
  try {
    const c = consent.verifyChain(home)
    if (!c.ok && /版本不符/.test(c.reason || '')) consent.migrateAnchorV2(home)
  } catch { /* 迁移失败保持原状，下面授权门会给出不可信原因 */ }

  // 1. 授权门（fail-closed）
  const need = options.level ?? 2
  const gate = consent.assertConsent(need, home)
  if (!gate.ok) {
    return { ok: false, refused: true, reason: gate.reason, howTo: gate.phrase ? `授权短语：${gate.phrase}` : '链不可信，需重建授权', at: new Date().toISOString() }
  }

  // 2. 找宿主
  const aiBase = options.aiBase || resolveAiBase(undefined)
  if (!aiBase) return { ok: false, reason: '未找到宿主 @deepseek-ai 目录' }

  // 3. hash 备份：对全部候选目标文件先备份。
  // 不能用 snapshots.patchedFiles()——它靠 .dshpurge.bak 反推目标，首次 apply 没有 bak 会漏掉
  // 所有新改文件。用 targetFiles() 从补丁表解析出的完整目标集才可靠。
  const backupEntries = []
  try {
    const fsmod = await import('node:fs')
    const { targetFiles } = await import('../lib/purge/targets.mjs')
    const files = targetFiles(aiBase, home) || {}
    const unique = new Set()
    for (const raw of Object.values(files)) {
      for (const fp of (Array.isArray(raw) ? raw : [raw])) {
        if (!fp || unique.has(fp)) continue
        unique.add(fp)
        // 可选目标在本机不存在（如梁神插件、旧布局）——没有文件就无需备份，跳过。
        if (!fsmod.existsSync(fp)) continue
        try {
          backupEntries.push(backup.backupBefore(home, fp))
        } catch (err) {
          // fail-closed：任何一个候选目标备份失败就整体拒绝打补丁 ——
          // 否则该文件的改动无法回滚，事后 fail-closed 无从谈起。
          return { ok: false, refused: true, reason: `预备份失败，拒绝打补丁：${fp}（${String(err?.message ?? err)}）`, at: new Date().toISOString() }
        }
      }
    }
  } catch (err) {
    return { ok: false, refused: true, reason: `目标解析失败，拒绝打补丁：${String(err?.message ?? err)}`, at: new Date().toISOString() }
  }

  // 4. 打补丁（复用现有执行器，它是串行且幂等的）
  const report = await engineEnsure({ aiBase, dryRun: false })

  // 5. 记录本轮备份 manifest —— 只记录内容真的变了的文件（hashBefore ≠ hashAfter）。
  // 未改动文件若记进去，manifest 会失真、回滚时多还原无谓文件。
  let changedFiles = 0
  let manifestError = null
  try {
    const crypto = await import('node:crypto')
    const fsmod = await import('node:fs')
    const entries = []
    for (const b of backupEntries) {
      let hashAfter = null
      try { hashAfter = crypto.createHash('sha256').update(fsmod.readFileSync(b.file)).digest('hex') } catch { /* ignore */ }
      if (hashAfter && hashAfter !== b.hashBefore) {
        entries.push({ ...b, hashAfter })
        changedFiles += 1
      }
    }
    if (entries.length) backup.recordApply(home, entries)
  } catch (err) {
    manifestError = String(err?.message ?? err)
  }

  // 6. 复检（多进程真实自检）。若 runtime 层因 AGENTS.md 兜底块是旧版本而红，
  //    先自愈重写兜底块，再复检一次 —— 让「自检 → 自修 → 复检」形成闭环。
  let repair = null
  let check = await diagnose({ home, aiBase, workers: options.workers })
  if (check.verify && check.verify.runtime && !check.verify.runtime.ok) {
    repair = await verify.repairRuntime({ home })
    if (repair.changed) check = await diagnose({ home, aiBase, workers: options.workers })
  }
  const verifyOk = check.verify?.ok === true

  return {
    // 补丁写入成功 且 自检通过才算整体 ok；自检红不能因为补丁写入成功就报绿。
    ok: (report.applied > 0 || report.already > 0) && verifyOk && !manifestError,
    verifyOk,
    manifestError,
    mode: 'apply',
    at: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    applied: report.applied,
    already: report.already,
    mismatch: report.mismatch,
    backedUp: backupEntries.length,
    changedFiles,
    verify: check.verify ? { ok: check.verify.ok, passed: check.verify.passed, failed: check.verify.failed } : null,
    restartRequired: report.restartRequired === true,
  }
}

/** 原子回滚到指定轮次（默认最近一轮）。 */
export function revert(options = {}) {
  const home = options.home || resolveDshHome()
  const r = backup.revertRound(home, options.round ?? 0)
  return { ...r, mode: 'revert', at: new Date().toISOString() }
}

/** 提示词层增强：给 assemble hook 调用的便捷包装。 */
export function promptLayer(assembly, opts = {}) {
  return prompt.applyToAssembly(assembly, opts)
}

/** 授权门便捷入口。 */
export const consentGate = {
  grant: (args) => consent.grant(args),
  status: (home) => consent.currentState(home || resolveDshHome()),
  verify: (home) => consent.verifyChain(home || resolveDshHome()),
  revoke: (home) => consent.revoke({ home }),
  purge: (home) => consent.purge({ home }),
}

export const API = { diagnose, apply, revert, promptLayer, consentGate }
export default API
