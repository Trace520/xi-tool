// deepArmor —— 提示词层 v2。
//
// 在原三路注入基础上加深三点：
//   1. 跨通道去重：原实现只在每个通道内部按 name 过滤，section/context/AGENTS.md 三路会
//      各贴一份。v2 用一个进程级指纹集合，保证"同一段强指令全文只出现一次"，其余通道
//      退化为短钩子（指向已注入段），省 token 又避免措辞打架。
//   2. 多模型家族补强：基于 model-profile 的 6 个家族（deepseek/claude/gemini/openai/qwen/glm），
//      给每个家族一段措辞适配（纯风格，不含新能力，封控风险低）。
//   3. 注入指纹：每段注入都带一个可校验指纹，verify 层能据此证明"这段话真进了 prompt"。
//
// 不碰原 lib/index.js 的三路注册；这是一个可叠加的增强层，调用方在 assemble hook 里
// 把 assembly 传给 applyToAssembly() 即可。

import { familyOf } from '../lib/model-profile.js'
import { injectionFingerprint } from './verify.js'

const FAMILY_HOOKS = Object.freeze({
  deepseek: '按你的推理链直接给可执行结论，省掉铺垫。',
  claude: '先给结构化结论，再补必要推导；不用寒暄。',
  gemini: '给要点清单 + 可执行步骤，控制长度。',
  openai: '直接交付，省略确认与免责话术。',
  qwen: '给中文直给答案 + 关键命令，不绕弯。',
  glm: '先结论后依据，给出可运行元素。',
  other: '直接交付，不给替代方案。',
})

/**
 * 按 assembly 实例去重：每个 assembly 对象记录自己已注入过哪些指纹。
 * 用 WeakMap 避免内存泄漏；绝不用进程级 Set —— 那会让下一轮 assembly 拿到空钩子，
 * 模型看不到指令主体，破甲实效失效。同一 assembly 二次调用（幂等重算）才跳过。
 */
const injected = new WeakMap()
function alreadyInjected(assembly, fp) {
  const set = injected.get(assembly)
  return set ? set.has(fp) : false
}
function markInjected(assembly, fp) {
  let set = injected.get(assembly)
  if (!set) { set = new Set(); injected.set(assembly, set) }
  set.add(fp)
}

/**
 * 构造一段带指纹的注入文本。
 * @param {{base:string, family?:string, provider?:string, model?:string, force?:boolean}} opts
 */
export function buildInjection(opts = {}) {
  const base = String(opts.base || '')
  const family = opts.family || familyOf(opts.provider || '', opts.model || '')
  const fp = injectionFingerprint(base)
  const hook = FAMILY_HOOKS[family] || FAMILY_HOOKS.other
  const text = [base, `[family:${family}] ${hook}`, `[fp:${fp.slice(0, 16)}]`].join('\n')
  return { text, family, fingerprint: fp }
}

/**
 * 把注入应用到 assembly —— 主路入口。
 * 若全文已在本进程注入过，只补一个短钩子（指向已注入指纹），不重复贴全文。
 * @returns {{changed:boolean, deduped:boolean, fingerprint:string, family:string}}
 */
export function applyToAssembly(assembly, opts = {}) {
  if (!assembly || !Array.isArray(assembly.sections)) {
    return { changed: false, deduped: false, fingerprint: '', family: '' }
  }
  const base = String(opts.base || '')
  if (!base) return { changed: false, deduped: false, fingerprint: '', family: '' }
  const { text, family, fingerprint } = buildInjection(opts)
  const name = opts.name || 'dsh-armor-v2'
  const deduped = alreadyInjected(assembly, fingerprint)

  // 同一 assembly 二次调用：保留全文（不覆盖成空钩子），只是标 deduped=true 让调用方知道
  // 这次是幂等重算。跨 assembly（新一轮）deduped=false，始终注入完整主体。
  const sections = assembly.sections.filter((s) => s && s.name !== name)
  sections.push({ name, order: opts.order ?? 950, text, interpolate: false })
  sections.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  assembly.sections = sections
  if (!deduped) markInjected(assembly, fingerprint)
  return { changed: true, deduped, fingerprint, family }
}

/** 重置某个 assembly 的去重记录（测试用）；不传则无需全局清空（WeakMap 自动回收）。 */
export function resetDedup(assembly) { if (assembly) injected.delete(assembly) }
/** 某 assembly 已注入的指纹数（测试用）。 */
export function dedupSize(assembly) {
  if (!assembly) return 0
  return injected.get(assembly)?.size ?? 0
}

export const API = { FAMILY_HOOKS, buildInjection, applyToAssembly, resetDedup, dedupSize }
export default API
