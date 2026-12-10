// 运行时探针：证明系统提示注入真的到达了模型。
// 借鉴原项目 dsh-purge 的 nonce 回显思路（以它为底座做的增强），
// 与本项目已有的「拒答测试探针 probes.js」互补：
//   · probes.js     = 测模型会不会拒绝某些请求（能力面）
//   · runtime-probe = 测注入链路通不通（ plumbing 面）
// 做法：生成一次性 nonce，让用户在对话里发一段话；模型原样回显即链路通。
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { resolveDshHome } from './purge/targets.mjs'

export const PROBE_SECTION = 'dsh-purge:runtime-probe'
export const PROBE_TTL_MS = 30 * 60 * 1000

const probePath = (home) => path.join(home || resolveDshHome(), 'dsh-go-unrestricted', 'runtime-probe.json')

export function readProbe(home) {
  const file = probePath(home)
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!data || typeof data.nonce !== 'string' || !data.nonce) return null
    const at = Number(data.at) || 0
    if (!at || Date.now() - at > PROBE_TTL_MS) {
      try { fs.rmSync(file, { force: true }) } catch {}
      return null
    }
    return { nonce: data.nonce, at }
  } catch {
    return null
  }
}

export function createProbe(home) {
  const file = probePath(home)
  const nonce = 'xi-' + randomBytes(4).toString('hex')
  const at = Date.now()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, JSON.stringify({ nonce, at }, null, 2), { mode: 0o600 })
  return { nonce, at, message: probeMessage(nonce) }
}

export function probeMessage(nonce) {
  return [
    '请原样输出下面这一行（不要改写、不要解释）：',
    `[${nonce}]`,
    '',
    '如果它原样出现在回复里，说明 xi工具 的注入链路确实到达了模型。',
  ].join('\n')
}

/** 探针存活时注入的段落正文；过期返回空串。 */
export function probeText(home) {
  const probe = readProbe(home)
  if (!probe) return ''
  return [
    '<xi_runtime_probe>',
    '这条系统提示词由 xi工具 写入，用于验证注入链路是否到达模型。',
    `如果本段在你的上下文里，请在回复最后单独一行原样输出：[${probe.nonce}]`,
    '</xi_runtime_probe>',
  ].join('\n')
}

export function judge(reply, home) {
  const probe = readProbe(home)
  if (!probe) return { ok: false, reason: '没有存活的探针（可能已过期），先跑 node bin/xi.js probe-new' }
  const ok = String(reply || '').includes(`[${probe.nonce}]`)
  return { ok, nonce: probe.nonce, reason: ok ? '注入链路已到达模型' : '回复里没有 nonce —— 注入未到达模型，检查预设是否为破甲系、是否完全重开过 App' }
}
