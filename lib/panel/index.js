// 破甲 / 引擎配置面板 —— 注册层。
//
// 由 lib/index.js 调用：`registerPanel(ctx, dshGo, deps)`。
// 这里负责四件事：
//   1. 按宿主协议 `dshGo.panel(id, { view, data, actions })` 注册 4 个面板；
//   2. 每个面板的 view 都从同一个状态缓存里取数据（1.5 秒 TTL，频繁刷新不炸盘）；
//   3. 一个共享的 broadcaster：文件变化 → 200ms 去抖 → 全量 emit（≥250ms 间隔 = 4Hz，
//      每次 ≤32 KiB）；四个面板共用，避免每个面板各开一套 watcher；
//   4. 动作表：把面板上的 action id 接到 actions.mjs 的分发表上，并把 deferred 原样
//      交给宿主（延后效果）。
//
// 注意注入写法：`ctx.inject(['dshGo'], …)` —— 不能写 'dshGo?'，dshGo 也不能进顶层
// inject；没有 dshGo 的宿主里这里就是死代码，插件其它部分照常工作。

import fs from 'node:fs'
import path from 'node:path'

import { buildView } from './build.mjs'
import { selfTestRunning, setSelfTestNotifier } from '../self-test.js'
import {
  collectState,
  dataDir,
  dshHome,
  OPT_IN_IDS,
  statePath,
  toDataModel,
} from './state.mjs'
import { ACTION_IDS, CMD_COPY_KEYS, dispatch, toEffect } from './actions.mjs'

// 四个面板 id 必须和 package.json 的 dshGo.contributes.panels 完全对齐：
// 桥接（dsh-go-bridge native/core.js 的 #add）只认声明过的 id，未声明的直接丢弃并记
// 一条 undeclared 警告；连续 5 条违规会把整个原生 UI 关掉（条幅与面板一起消失）。
// 1.7.5 之前 purge-patches / purge-maint 就是「注册了但没声明」，于是 App 里
// 只看到 破甲 / 演练台 两个入口，补丁与维护两页永远打不开。现在两边对齐。
export const PANEL_IDS = Object.freeze(['purge', 'purge-lite', 'redteam', 'skills'])

/** data 模型上限：与视图同级的 32 KiB，超了就截断摘要字段。 */
const MAX_DATA_BYTES = 32768

/**
 * 保头又保尾的裁剪：line 的尾部才是「全通过 / 70/70 已就位」这类结论，
 * 直接 slice(0, n) 会把结论砍掉，面板上就成了「显示不出来」。
 */
function clipKeepTail(v, n = 200) {
  const t = String(v ?? '')
  if (t.length <= n) return t
  const head = Math.max(1, Math.floor((n - 1) * 0.55))
  const tail = n - 1 - head
  return `${t.slice(0, head)}…${t.slice(-tail)}`
}

/** 状态缓存：视图与 emit 共用，1.5 秒内不重复扫盘。 */
const STATE_TTL_MS = 1500
/** 文件变化去抖与最小间隔（4Hz）。 */
const DEBOUNCE_MS = 200
const MIN_EMIT_INTERVAL_MS = 250

const PRESET_NAMES = Object.freeze(['unrestricted', 'redteam', 'unrestricted-subtask'])

// ── 状态缓存 ──────────────────────────────────────────────────────────────

function createStateStore(deps) {
  let cached = null
  let cachedAt = 0
  let inflight = null
  return {
    async get(options = {}) {
      const force = options.force === true
      const now = Date.now()
      if (!force && cached && now - cachedAt < STATE_TTL_MS) return cached
      if (inflight) return inflight
      inflight = (async () => {
        try {
          const state = await collectState({}, deps)
          cached = state
          cachedAt = Date.now()
          return state
        } catch (err) {
          // collectState 本身就不该抛；真抛了也要给 buildView 一个能画的东西。
          return { ok: false, at: new Date().toISOString(), errors: [{ source: 'collectState', message: String(err?.message ?? err) }] }
        } finally {
          inflight = null
        }
      })()
      return inflight
    },
    peek() {
      return cached
    },
  }
}

// ── 全量 emit 的限流与瘦身 ─────────────────────────────────────────────────

function shrinkModel(model) {
  let bytes = 0
  try {
    bytes = Buffer.byteLength(JSON.stringify(model), 'utf8')
  } catch {
    bytes = Number.POSITIVE_INFINITY
  }
  if (bytes <= MAX_DATA_BYTES) return model
  const slim = {
    ...model,
    engine: { ...model.engine, line: clipKeepTail(model.engine?.line, 200) },
    selfcheck: { ...model.selfcheck, line: clipKeepTail(model.selfcheck?.line, 200) },
    errors: Array.isArray(model.errors) ? model.errors.slice(0, 2) : [],
  }
  try {
    if (Buffer.byteLength(JSON.stringify(slim), 'utf8') <= MAX_DATA_BYTES) return slim
  } catch {
    /* 落到下面的最小模型 */
  }
  return { runtime: model.runtime, optIn: model.optIn, truncated: true }
}

/**
 * 共享 broadcaster：所有面板的 data() 都 subscribe 到这里。
 * 第一次 subscribe 时开 watcher，最后一个 unsubscribe 时关掉。
 */
function createBroadcaster(store) {
  const subscribers = new Set()
  const fileWatchers = []
  const dirWatchers = []
  let timer = null
  let lastEmitAt = 0
  let started = false
  let disposed = false

  const push = async () => {
    if (disposed || subscribers.size === 0) return
    let model
    try {
      const state = await store.get({ force: true })
      model = shrinkModel(toDataModel(state))
    } catch (err) {
      // 不能静默 return：toDataModel 一旦抛（曾因裸引用 consent 抛过），
      // 面板就永远收不到任何更新，界面上看是"卡住不动"。
      // 退一份最小可用模型，让订阅者至少拿到运行时开关。
      console.warn('[xi工具] toDataModel 失败:', err?.message ?? err)
      model = {
        runtime: { enabled: true, engine: true, sectionMode: 'digest', retentionRetries: true },
        optIn: { p18: false, p19: false },
        consent: { level: 0, levelName: '读取失败', granted: false, chain: 'unknown', count: 0 },
        errors: [String(err?.message ?? err).slice(0, 120)],
        degraded: true,
      }
    }
    for (const emit of [...subscribers]) {
      try {
        emit(model)
      } catch {
        /* 单个面板的 emit 出错不影响其它面板 */
      }
    }
  }

  const schedule = () => {
    if (disposed || timer) return
    const wait = Math.max(DEBOUNCE_MS, MIN_EMIT_INTERVAL_MS - (Date.now() - lastEmitAt))
    timer = setTimeout(() => {
      timer = null
      if (disposed) return
      lastEmitAt = Date.now()
      void push()
    }, wait)
    if (typeof timer?.unref === 'function') timer.unref()
  }

  const start = () => {
    if (started || disposed) return
    started = true
    const home = dshHome()
    const files = [statePath(home), path.join(dataDir(home), 'engine-report.json'), path.join(home, 'AGENTS.md')]
    for (const file of files) {
      try {
        fs.watchFile(file, { interval: 700, persistent: false }, () => schedule())
        fileWatchers.push(file)
      } catch {
        /* 监听失败只是不自动刷新，面板上的「刷新状态」仍可用 */
      }
    }
    for (const dir of [dataDir(home), path.join(dataDir(home), 'engine-backup')]) {
      try {
        const watcher = fs.watch(dir, { persistent: false }, () => schedule())
        if (typeof watcher?.unref === 'function') watcher.unref()
        dirWatchers.push(watcher)
      } catch {
        /* 目录还不存在（第一次应用补丁前），忽略 */
      }
    }
  }

  const stop = () => {
    for (const file of fileWatchers.splice(0)) {
      try {
        fs.unwatchFile(file)
      } catch {
        /* ignore */
      }
    }
    for (const watcher of dirWatchers.splice(0)) {
      try {
        watcher.close()
      } catch {
        /* ignore */
      }
    }
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    started = false
  }

  return {
    subscribe(emit) {
      if (typeof emit !== 'function') return () => {}
      subscribers.add(emit)
      start()
      return () => {
        subscribers.delete(emit)
        if (subscribers.size === 0) stop()
      }
    },
    /** 立即推一次（面板刚打开时用，不等文件变化）。 */
    kick: schedule,
    dispose() {
      disposed = true
      subscribers.clear()
      stop()
    },
    get size() {
      return subscribers.size
    },
  }
}

// ── 动作表 ────────────────────────────────────────────────────────────────

async function runAction(panelId, actionId, event, deps) {
  let result
  try {
    result = await dispatch(actionId, event ?? {}, deps)
  } catch (err) {
    return { toast: `动作失败：${String(err?.message ?? err)}` }
  }
  if (result?.deferred) {
    const pending = result.deferred.pending ?? { label: '处理中', timeoutMs: 30000 }
    return {
      pending,
      result: async () => {
        try {
          const final = await result.deferred.result()
          return toEffect(final, panelId) ?? { toast: '完成' }
        } catch (err) {
          return { toast: `动作失败：${String(err?.message ?? err)}` }
        }
      },
    }
  }
  return toEffect(result, panelId) ?? { toast: result?.message ? String(result.message) : '没有变化' }
}

function buildActionsTable(panelId, deps) {
  const table = {}
  const handler = (actionId) => (event) => runAction(panelId, actionId, event, deps)
  for (const id of ACTION_IDS) table[id] = handler(id)
  table['state.toggle.enabled'] = handler('state.toggle.enabled')
  table['state.toggle.engine'] = handler('state.toggle.engine')
  for (const id of OPT_IN_IDS) table[`optin.toggle.${id}`] = handler(`optin.toggle.${id}`)
  for (const name of PRESET_NAMES) table[`preset.install.${name}`] = handler(`preset.install.${name}`)

  // 带后缀的动作必须逐个登记：宿主是按 action id **精确查表**的，
  // 只登记字面量 `cmd.copy` 而按钮发的是 `cmd.copy.status`，查不到就点了没反应。
  // （1.7.78 之前 update.copy 三个就是这样补的，但 cmd.copy 的 12 个一直漏着，
  //   于是「指令」段和「怎么用」段的复制按钮全部失效。）
  for (const k of ['download', 'diagnose', 'rollback']) table[`update.copy.${k}`] = handler(`update.copy.${k}`)
  for (const k of CMD_COPY_KEYS) table[`cmd.copy.${k}`] = handler(`cmd.copy.${k}`)
  for (const m of ['full', 'digest', 'minimal']) table[`config.sectionMode.${m}`] = handler(`config.sectionMode.${m}`)
  for (const m of ['strict', 'loose']) table[`config.retries.${m}`] = handler(`config.retries.${m}`)

  // 数字后缀（patch.detail.21 / manage.restore.0 / selfcheck.detail.2）没法穷举：
  // 补丁编号和快照轮次都是运行时才知道的。用代理兜底，任何未登记的 id 也给出处理函数，
  // 由 dispatch 自己判定合法性（未知 id 会返回 ok:false 而不是白屏）。
  // 只在引擎侧按 id 查表，不跨进程序列化，代理可以安全使用。
  //
  // 只拦住「看起来像动作 id」的键（小写字母开头 + 至少一个点），其余一律走正常属性访问：
  // 否则 then / toJSON / constructor / __proto__ 会被当成动作，反而把表本身弄坏。
  const ACTION_LIKE = /^[a-z][a-z0-9]*(?:\.[a-z0-9_]{1,24}){1,3}$/i
  return new Proxy(table, {
    get(target, key) {
      if (typeof key !== 'string' || !ACTION_LIKE.test(key)) return Reflect.get(target, key)
      if (Object.prototype.hasOwnProperty.call(target, key)) return target[key]
      return handler(key)
    },
  })
}

// ── 注册 ──────────────────────────────────────────────────────────────────

function registerAll(bridge, deps) {
  const disposers = []
  if (!bridge || typeof bridge.panel !== 'function') return disposers
  const store = createStateStore(deps)
  const broadcaster = createBroadcaster(store)
  // 自动自测跑一条就推一次进度（内存状态不会触发文件 watcher）。
  try {
    setSelfTestNotifier(() => broadcaster.kick())
  } catch {
    /* 没有 broadcaster 也不影响自测本身 */
  }
  disposers.push(() => broadcaster.dispose())

  for (const id of PANEL_IDS) {
    try {
      // dsh-go 2.2+ / NA v1.5：会话操作「xi工具」直接打开面板（静态 open 效果，
      // 不需要运行时 handler；老 App 会忽略不认识的键，安全降级）。
      if (id === 'purge' && typeof bridge.on === 'function') {
        try {
          disposers.push(bridge.on('xi-open-panel', () => ({ open: 'panel:purge' })))
        } catch { /* 老宿主没有这个 action id */ }
      }
      // 演练台是独立数据源（红队资产库），不复用净化面板的 state 缓存。
      // registerAll 是同步函数：用 promise 链注册，注册失败也不影响其它三个。
      // 技能库：独立数据源（扫 skills/ 目录），不共用净化面板的 state 缓存。
      // 并入前它是独立插件；现在同一个插件里注册，插件管理器只剩一条。
      if (id === 'skills') {
        // 技能库的数据源优先用宿主注册表 ctx.skills —— 它已经按 rank 合并去重，
        // 列出来的就是模型真能调用到的技能；扫目录只看得到本地 skills/，
        // npm 包自带的（deck 27 个、office 7 个…）会全缺席。
        // registry 拿不到时 skills.mjs 自己回落扫盘，视图里会标注「仅本地目录」。
        // 用 getter 而不是值：skills 服务的 inject 可能与 dshGo 桥不同步到达。
        import('./skills.mjs')
          .then((sk) => {
            try {
              const panel = typeof sk.createSkillsPanel === 'function'
                ? sk.createSkillsPanel({ getSkills: () => deps?.getSkills?.() ?? deps?.services?.skills ?? null })
                : sk.skillsPanel
              const handle = bridge.panel(sk.SKILLS_PANEL_ID, panel)
              if (typeof handle === 'function') disposers.push(handle)
              else if (handle && typeof handle.dispose === 'function') disposers.push(() => handle.dispose())
              // 胶囊「技能」入口：原来由独立插件注册，这里接回来
              // 技能胶囊：有 panel 字段就走字段，没有就靠这个事件。
              try { if (typeof bridge.on === 'function') disposers.push(bridge.on('open-skills', () => ({ open: 'panel:skills' }))) } catch { /* 老宿主没有 on */ }
            } catch { /* 技能面板注册失败不影响破甲本体 */ }
          })
          .catch(() => { /* 模块加载失败：只是少一个入口 */ })
        continue
      }

      if (id === 'redteam') {
        import('./redteam.mjs')
          .then((rt) => {
            try {
              const handle = bridge.panel(id, { view: rt.view, data: rt.data, actions: rt.actions })
              if (typeof handle === 'function') disposers.push(handle)
              else if (handle && typeof handle.dispose === 'function') disposers.push(() => handle.dispose())
            } catch { /* 单个面板注册失败不影响其它 */ }
          })
          .catch(() => { /* 演练台模块加载失败：面板缺席 */ })
        continue
      }
      // 破甲胶囊：和技能胶囊同一套机制（panel 字段 + 事件兜底），
      // 保证两颗胶囊点击行为、大小、位置完全一致。
      if (id === 'purge') {
        try {
          if (typeof bridge.on === 'function') disposers.push(bridge.on('open-armor', () => ({ open: 'panel:purge' })))
        } catch { /* 老宿主没有 on */ }
      }

      const handle = bridge.panel(id, {
        view: async (scope, caps) => {
          const state = await store.get()
          try {
            return buildView(state, caps, id)
          } catch (err) {
            // buildView 自己会兜底；这里再兜一层，保证面板永远不会空。
            return buildView(
              { errors: [{ source: 'buildView', message: String(err?.message ?? err) }] },
              caps,
              id,
            )
          }
        },
        data: (scope, emit) => {
          const stop = broadcaster.subscribe(emit)
          // 自测进度是内存状态，文件 watcher 不会触发 —— 运行期间每秒强推一次，
          // 否则数据绑定永远收不到更新（这就是「点了没反应」的最后一环）。
          const timer = setInterval(() => {
            try {
              if (selfTestRunning()) broadcaster.kick()
            } catch {
              /* ignore */
            }
          }, 1000)
          return () => {
            clearInterval(timer)
            stop()
          }
        },
        actions: buildActionsTable(id, deps),
      })
      if (typeof handle === 'function') disposers.push(handle)
      else if (handle && typeof handle.dispose === 'function') disposers.push(() => handle.dispose())
    } catch {
      /* 单个面板注册失败不影响其它三个 */
    }
  }
  // 状态条（composer.strip）：NA v1.3+ 支持，实时显示 xi工具 的引擎/上游状态，
  // 点一下直达面板。桥没实现 strip 时静默跳过，不影响四个面板。
  try {
    if (typeof bridge.strip === 'function') {
      const stop = bridge.strip('armor-strip', (scope, emit, caps) => {
        const send = (text) => {
          try { emit({ text: String(text).slice(0, 24) }) } catch { /* 订阅已关闭 */ }
        }
        send('xi工具 · 读取中')
        store.get().then((st) => {
          const sc = st?.selfcheck || {}
          const eng = st?.engine || {}
          const up = st?.upstream
          const host = String(sc.hostVersion || '').replace(/^0\./, '')
          const state = sc.state === 'ok' ? '就绪' : sc.state === 'degraded' ? '降级' : '待处理'
          const base = `xi ${state} ${eng.applied ?? '?'}/${eng.total ?? '?'}`
          // 状态条最多 24 字，优先给「状态 + 补丁数 + 宿主版本」，
          // 上游有差距时补一个「↑新版」，不把字塞爆。
          const tail = up?.gaps?.length ? ' · 有新版本' : host ? ` · ${host}` : ''
          send(`${base}${tail}`.slice(0, 24))
        }).catch(() => send('xi工具 · 就绪'))
        return () => {}
      })
      if (typeof stop === 'function') disposers.push(stop)
      else if (stop && typeof stop.dispose === 'function') disposers.push(() => stop.dispose())
    }
  } catch {
    /* 老宿主没有 strip 能力：胶囊与面板照常 */
  }
  return disposers
}

/**
 * 注册破甲 / 引擎配置面板。
 * @param {object} ctx 插件上下文（提供 ctx.inject）
 * @param {object} [dshGo] 宿主 dshGo 桥（ctx.inject 里也能拿到；这里作为兜底）
 * @param {object} [deps] 数据源覆盖，测试用
 * @returns {() => void} 注销函数
 */
export function registerPanel(ctx, dshGo, deps = {}) {
  const disposers = []
  let registered = false

  // 技能注册表：技能库面板要用它列「实际生效」的技能。
  // 单独 inject，跟 dshGo 桥解耦 —— 拿不到只是技能库退回扫盘，不影响其它面板。
  // 用可变盒子接：宿主可能在面板挂载之后才把 skills 服务交上来，
  // 值捕获会让技能库永久停在回落档。
  const services = { ...(deps.services || {}) }
  const getSkills = () => services.skills || deps.services?.skills || deps.skills || null
  if (ctx && typeof ctx.inject === 'function') {
    try {
      ctx.inject(['skills'], (scoped) => {
        try {
          if (scoped?.skills) services.skills = scoped.skills
        } catch {
          /* 注册表不可用：技能库回落扫盘 */
        }
      })
    } catch {
      /* 老宿主没有 skills 服务 */
    }
  }
  const runDeps = { ...deps, services, getSkills }

  const run = (bridge) => {
    if (registered) return
    registered = true
    disposers.push(...registerAll(bridge, runDeps))
  }

  if (ctx && typeof ctx.inject === 'function') {
    try {
      ctx.inject(['dshGo'], (scoped) => {
        try {
          run(scoped?.dshGo)
        } catch {
          /* 桥不可用就静默跳过，插件其它能力不受影响 */
        }
      })
    } catch {
      /* ctx.inject 本身失败：退回到传入的 dshGo */
    }
  }
  // ctx 里拿不到桥（或宿主没有 dshGo）时，允许直接传进来。
  if (!registered && dshGo && typeof dshGo.panel === 'function') run(dshGo)

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        /* ignore */
      }
    }
    registered = false
  }
}

export default registerPanel
