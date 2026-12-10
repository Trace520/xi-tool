// 注入层配置的正规写入通道（走宿主 configEditor 服务）。
//
// 为什么不用直接写 profile 文件：
//   configEditor 是宿主提供的正规入口，负责「校验 + 持久化 + Loader 协调」三件事。
//   绕过它直接改配置文件，会让 Loader 内存里的配置与磁盘不一致（改完不生效、
//   或下次宿主自己回写时把改动冲掉），而且失去宿主侧的校验。
//
// 借鉴自社区版 dsh-purge 的 inject-config.js；差异：
//   · 包名用 dsh-go-unrestricted（我们自己的登记名）；
//   · 拿不到 configEditor / entry 时**明确失败**，绝不回退到手写文件——
//     静默回退会让"看起来保存成功但实际没生效"，比不保存更糟。
//
// 用途：面板改注入开关、自定义提示词、档位等持久化配置时走这里。
// 只读的场景（面板展示当前配置）不需要它。

/** 本插件在 Loader 里的登记名候选。 */
export const PACKAGE_NAMES = Object.freeze(['dsh-go-unrestricted', 'dsh-purge'])

/** 从 ctx 取服务（兼容 ctx.get(name) 与 ctx.<name> 两种宿主写法）。 */
function serviceOf(ctx, name) {
  if (!ctx) return undefined
  if (typeof ctx.get === 'function') {
    const viaGet = ctx.get(name)
    if (viaGet !== undefined) return viaGet
  }
  return ctx[name]
}

/**
 * 定位本插件在 Loader 中的 entry。
 *
 * 只在同一个 root Include 里找：不跨 profile、不按显示名猜测。
 * 现代 Cordis 把 route context 绑到确切的 loader entry（ctx.fiber.entry）；
 * 老宿主没有 owner 时，只有唯一活跃 entry 才敢认。
 *
 * @returns {object|undefined}
 */
export function findPluginEntry(ctx, packageName = PACKAGE_NAMES[0]) {
  const loader = serviceOf(ctx, 'loader')
  if (typeof loader?.entries !== 'function') return undefined
  const names = new Set([packageName, ...PACKAGE_NAMES])
  const candidates = [...loader.entries()].filter(
    (entry) => names.has(entry?.options?.name) && !entry.disabled,
  )
  const owner = ctx?.fiber?.entry
  if (owner) return candidates.includes(owner) ? owner : undefined
  return candidates.length === 1 ? candidates[0] : undefined
}

/**
 * 用官方 API 写配置。
 *
 * 拿不到 configEditor 或 entry 时返回 { ok:false, error }，由调用方决定怎么呈现，
 * 绝不回退到手写文件。
 *
 * @param {object} ctx 插件上下文
 * @param {(current:object)=>object} mutate 传入当前配置、返回新配置
 * @returns {Promise<{ok:boolean, config?:object, error?:string}>}
 */
export async function writePluginConfig(ctx, mutate) {
  if (typeof mutate !== 'function') return { ok: false, error: 'mutate 必须是函数' }
  const editor = serviceOf(ctx, 'configEditor')
  if (!editor || typeof editor.edit !== 'function') {
    return { ok: false, error: '宿主没有提供 configEditor 服务，未保存' }
  }
  const entry = findPluginEntry(ctx)
  if (!entry) {
    return { ok: false, error: '当前插件配置未能唯一定位，未保存' }
  }
  if (typeof editor.entries === 'function') {
    const known = new Set(editor.entries())
    if (!known.has(entry)) {
      return { ok: false, error: 'loader entry 无法被 configEditor 定位，未保存' }
    }
  }
  let result = null
  try {
    await editor.edit(entry, (current) => {
      result = mutate(current && typeof current === 'object' ? current : {})
      return result
    })
  } catch (err) {
    return { ok: false, error: `写入配置失败：${String(err?.message ?? err)}` }
  }
  return { ok: true, config: result }
}

/**
 * 合并注入层配置（纯函数，方便单测）。
 * 只处理注入相关字段，其它字段原样保留——绝不整段覆盖用户配置。
 */
export function mergeInjectConfig(current = {}, patch = {}) {
  const out = { ...current }
  if (patch && typeof patch === 'object') {
    for (const key of Object.keys(patch)) {
      const v = patch[key]
      if (v === undefined) continue
      out[key] = v
    }
  }
  return out
}

/** 把配置摘成面板可展示的形状。 */
export function describeInjectConfig(config = {}) {
  const c = config && typeof config === 'object' ? config : {}
  return {
    sectionMode: c.sectionMode === 'full' ? 'full' : 'digest',
    familyAdapt: c.familyAdapt !== false,
    positionAdapt: c.positionAdapt !== false,
    selfHeal: c.selfHeal !== false,
    agents: c.agents === true,
    hooksAllow: c.hooksAllow === true,
  }
}

export const API = {
  PACKAGE_NAMES, findPluginEntry, writePluginConfig,
  mergeInjectConfig, describeInjectConfig,
}
export default API
