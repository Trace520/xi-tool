// local-skill-panel — 技能库面板。
//
// 数据源有两档：
//   ① 宿主技能注册表 `ctx.skills.snapshot()` —— 这是**唯一权威**的来源。
//      它已经把 filesystem provider、各 npm 包自带的 provider、bundled 目录
//      按 rank 合并去重过了，面板列出来的就是模型真能调用到的技能。
//   ② 拿不到注册表时（老宿主 / 注册失败）回落扫 `$DSH_HOME/skills`。
//      回落档只能看见本地目录，npm 包内置技能会缺席 —— 视图里会标明「受限」。
//
// 旧版有两个根本毛病，这一版都修掉了：
//   · 只扫 skills/ + 硬编码 EXTRA 清单，于是 27 个 deck 技能、office 系列、
//     apk-reverse 全都不在面板里，用户看到的数量跟实际能用的对不上；
//   · 分类靠名字前缀猜，`code-review` / `tdd` 这类无前缀技能全落进「其他」。
//     现在按 provider + source 归类，不猜名字。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { probeSkillArchive } from '../skill-probe.js'
import { importSkill, validSkillName } from '../skill-import.js'

export const name = 'local-skill-panel'

/** home 每次现算：模块级常量会让改 DSH_HOME 的测试和迁移场景读到旧值。 */
function home() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/** 本地技能根（去重，且只追加真实存在的目录）。 */
function skillRoots() {
  const primary = path.join(home(), 'skills')
  const out = [primary]
  const legacy = '/root/.dsh/skills'
  if (primary !== legacy && fs.existsSync(legacy)) out.push(legacy)
  return out
}

/** 停用区：结构同 skills/，只是不在搜索路径上。 */
function disabledRoots() {
  const primary = path.join(home(), 'skills-disabled')
  const out = [primary]
  const legacy = '/root/.dsh/skills-disabled'
  if (primary !== legacy && fs.existsSync(legacy)) out.push(legacy)
  return out
}

// ── 分类 ────────────────────────────────────────────────────────────────
//
// 依据顺序：技能自带 category/tags → provider 名 → source 路径特征 → 名字前缀 → 其他。
// 不假设技能清单固定：别人机器上的技能照样能按 provider 或前缀自然成组。

const PROVIDER_LABEL = {
  'dsh-office': '办公文档',
  'dsh-mattpocock-skills-deck': '开发工作流',
  'dsh-badge': '内置',
  'dsh-apk-reverse': '逆向与破解',
  'dsh-agent-preset': '内置',
  'xi-public': 'xi 内置',
}

/** 本地目录 provider：不在这里归类，交给名字前缀，最后统一兜底「本机安装」。 */
const LOCAL_PROVIDERS = new Set(['filesystem', 'dsh-filesystem', 'local', ''])

// source 路径特征 → 类别。按顺序命中第一个。
// 注意：`/skills/` 这条是通用兜底，必须排在最后 —— 放前面会把 skills/ 目录下的
// dsh-go-guide、tiana、cn-criminal-law 全部吞成「本机安装」，前缀规则再没机会命中。
const SOURCE_RULES = [
  [/\/dsh-mattpocock-skills-deck\//, '开发工作流'],
  [/\/dsh-skill-office\//, '办公文档'],
  [/\/dsh-skill-apk-reverse\//, '逆向与破解'],
  [/\/dsh-go-unrestricted\/skills-public\//, 'xi 内置'],
  [/\/dsh-go-skills-manager\//, '技能管理'],
  [/\/@liustack\/modlens\//, '视觉 · 文档'],
  [/\/@liustack\/modsearch\//, '视觉 · 文档'],
  [/\/dsh-agent-preset\//, '内置'],
  [/\/bundled-skills(-zh)?\//, '开发工作流'],
  [/\/skills-disabled\//, '已停用'],
]

// 无 provider / source 可用时的名字前缀兜底（回落扫目录时走这里）。
const PREFIX_RULES = [
  [/^(dsh-go-|companion-|pet-theme)/, 'dsh-go App'],
  [/^(tiana)(-|$)/, 'Tiana 云'],
  [/^(office|univer)/, '办公文档'],
  [/^cn-criminal-law$/, '合规 · 法律'],
  [/^keycard-crack$/, '逆向与破解'],
  [/^skills-manager$/, '技能管理'],
]

const KNOWN_ORDER = [
  '本机安装',
  '开发工作流',
  '办公文档',
  'dsh-go App',
  'Tiana 云',
  '逆向与破解',
  '视觉 · 文档',
  '技能管理',
  '合规 · 法律',
  'xi 内置',
  '内置',
  '已停用',
]

function categoryOf(skill) {
  // ① 技能自己声明
  const own = skill.category || (Array.isArray(skill.tags) ? skill.tags[0] : '')
  if (own) return String(own)

  // ② provider 名
  const p = String(skill.provider || '')
  if (PROVIDER_LABEL[p]) return PROVIDER_LABEL[p]
  // ③ source 路径特征
  const src = String(skill.source || skill.path || '')
  for (const [re, label] of SOURCE_RULES) if (re.test(src)) return label

  // ④ 名字前缀
  const n = String(skill.name || '')
  for (const [re, label] of PREFIX_RULES) if (re.test(n)) return label

  // ⑤ 本地 skills/ 目录里的技能：前缀没命中就统一归「本机安装」
  if (skill.local || /\/skills\//.test(src)) return '本机安装'

  // ⑥ 未知 provider 有名字就单独成组，别都塞进「其他」
  if (p && !PROVIDER_LABEL[p]) return p

  return '其他'
}

function orderCategories(counts) {
  const known = KNOWN_ORDER.filter((k) => counts.has(k))
  const unknown = [...counts.keys()]
    .filter((k) => !KNOWN_ORDER.includes(k) && k !== '其他')
    .sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b))
  const tail = counts.has('其他') ? ['其他'] : []
  return [...known, ...unknown, ...tail]
}

// ── 本地扫描（回落档） ──────────────────────────────────────────────────

// 缓存按 mtime+size 失效，并且**必须有上限**：旧版是无界 Map，
// 长时间运行的引擎里每删一次技能就留一条死记录，只增不减。
const CACHE_MAX = 600
const cache = new Map()

function parseFront(text) {
  const out = {}
  if (!text.startsWith('---')) return out
  const end = text.indexOf('\n---', 3)
  if (end === -1) return out
  const fm = text.slice(3, end)
  let key = null
  for (const raw of fm.split(/\r?\n/)) {
    const m = /^([A-Za-z][\w-]*):\s?(.*)$/.exec(raw)
    if (m) {
      key = m[1]
      out[key] = m[2]
    } else if (key && /^\s+\S/.test(raw)) {
      out[key] += ' ' + raw.trim()
    } else if (raw.trim() === '') {
      key = null
    }
  }
  for (const k of Object.keys(out)) {
    let v = String(out[k]).trim()
    if (/^["'].*["']$/.test(v)) v = v.slice(1, -1)
    out[k] = v
  }
  return out
}

function readSkillFile(dir, fallbackName) {
  const file = path.join(dir, 'SKILL.md')
  let st
  try {
    st = fs.statSync(file)
  } catch {
    return null
  }
  const hit = cache.get(file)
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.value

  let text = ''
  try {
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(16384)
    const n = fs.readSync(fd, buf, 0, 16384, 0)
    fs.closeSync(fd)
    text = buf.subarray(0, n).toString('utf8')
  } catch {
    return null
  }

  const fm = parseFront(text)
  const value = {
    name: String(fm.name || fallbackName || '').trim(),
    description: String(fm.description || '').trim(),
    whenToUse: String(fm.whenToUse || fm['when-to-use'] || '').trim(),
    role: String(fm.role || '').trim(),
    category: String(fm.category || '').trim(),
    provider: 'filesystem',
    source: file,
    path: dir,
    local: true,
  }
  if (!value.name) return null

  if (cache.size >= CACHE_MAX) cache.clear()
  cache.set(file, { mtime: st.mtimeMs, size: st.size, value })
  return value
}

function scanDir(rootList, { provider = 'filesystem' } = {}) {
  const found = new Map()
  for (const root of rootList) {
    let ents = []
    try {
      ents = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of ents) {
      // 跳过导入残留的临时目录（.name.import-pid）和隐藏目录
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      const dir = path.join(root, e.name)
      const meta = readSkillFile(dir, e.name)
      if (meta && !found.has(meta.name)) found.set(meta.name, { ...meta, provider })
    }
  }
  return [...found.values()]
}

// ── 宿主注册表 ──────────────────────────────────────────────────────────

/**
 * 从 ctx.skills 拿实际生效的技能。
 * 返回值带 complete 标记：注册表说采集不完整时，视图会提示「可能不全」。
 * @returns {Promise<{skills: object[], complete: boolean, viaHost: boolean}>}
 */
async function fromRegistry(registry) {
  if (!registry || typeof registry.snapshot !== 'function') {
    return { skills: [], complete: false, viaHost: false }
  }
  try {
    const snap = await registry.snapshot({})
    const skills = Array.isArray(snap?.skills) ? snap.skills : []
    return {
      skills: skills.map((s) => ({
        name: s.name,
        description: s.description || '',
        whenToUse: s.whenToUse || '',
        provider: s.provider || '',
        source: s.source || '',
        path: s.path || '',
        invocation: s.invocation,
        local: skillRoots().some((r) => s.path && s.path.startsWith(r + path.sep)),
      })),
      complete: snap?.complete !== false,
      viaHost: true,
    }
  } catch {
    return { skills: [], complete: false, viaHost: false }
  }
}

/** 统一采集：宿主优先，拿不到才回落扫盘。 */
async function collect(registry) {
  const host = await fromRegistry(registry)
  if (host.skills.length) {
    const parked = scanDir(disabledRoots())
    return { skills: host.skills, parked, complete: host.complete, viaHost: true }
  }
  const skills = scanDir(skillRoots())
  const parked = scanDir(disabledRoots())
  return { skills, parked, complete: true, viaHost: false }
}

// ── 使用频次 ────────────────────────────────────────────────────────────
//
// 每次点「用这个技能」记一次 {count, last}。落盘走 state.mjs 的 writeRuntime
// 白名单（见 lib/panel/state.mjs 的 skillUsage 分支），读是纯 JSON 读；
// 读失败一律当空，绝不让统计坏掉整个面板。
const STATE_FILE = () => path.join(home(), 'dsh-go-unrestricted.state.json')

function readUsage() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8'))
    const u = raw?.skillUsage
    return u && typeof u === 'object' && !Array.isArray(u) ? u : {}
  } catch {
    return {}
  }
}

function recordUse(name) {
  if (!name) return
  try {
    const usage = readUsage()
    const cur = usage[name] && typeof usage[name] === 'object' ? usage[name] : {}
    usage[name] = {
      count: Math.max(0, Number(cur.count) || 0) + 1,
      last: new Date().toISOString(),
    }
    // 直接合并写，不动 state.mjs 的其它字段：writeRuntime 白名单已放行 skillUsage，
    // 但这里自己写更轻（不引入循环依赖），且读-合并-写保证不抹掉别人字段。
    const file = STATE_FILE()
    const all = JSON.parse(fs.readFileSync(file, 'utf8'))
    all.skillUsage = usage
    fs.writeFileSync(file, JSON.stringify(all, null, 2))
  } catch {
    /* 统计失败不影响「插入调用」本体 */
  }
}

function useCount(name) {
  const u = readUsage()
  return u[name] && typeof u[name] === 'object' ? Math.max(0, Number(u[name].count) || 0) : 0
}

// ── 导入候选扫描 ────────────────────────────────────────────────────────
//
// 宿主没有文件选择器组件（V1/V2 组件清单里都没有 filePicker），所以导入入口
// 只能「列出候选 + 点击」。扫下载目录两层，逐个只读探测包内是否有 SKILL.md，
// 把素材 zip / 安装包排除掉；命中才作为可导入候选显示。
const IMPORT_EXT = /\.(zip|tgz|tar\.gz|tar)$/i
const MAX_CANDIDATE_BYTES = 15 * 1024 * 1024

function candidateDirs() {
  const dirs = ['/sdcard/Download', path.join(os.homedir(), 'Downloads'), path.join(os.homedir(), '下载')]
  return [...new Set(dirs)]
}

function scanImportCandidates() {
  const seen = new Set()
  const out = []
  for (const dir of candidateDirs()) {
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const file = path.join(dir, e.name)
      if (e.isFile() && IMPORT_EXT.test(e.name) && !seen.has(file)) {
        seen.add(file)
        try {
          if (fs.statSync(file).size > MAX_CANDIDATE_BYTES) continue
        } catch {
          continue
        }
        const p = probeSkillArchive(file)
        if (p.ok && p.hasSkill) {
          const base = e.name.replace(IMPORT_EXT, '')
          const suggest = validSkillName(base) ? base : (p.root && validSkillName(p.root) ? p.root : '')
          out.push({ file, base, suggest })
        }
      } else if (e.isDirectory() && !e.name.startsWith('.')) {
        // 只下探一层，且跳过隐藏目录
        let subs = []
        try {
          subs = fs.readdirSync(file, { withFileTypes: true })
        } catch {
          continue
        }
        for (const s of subs) {
          const sub = path.join(file, s.name)
          if (s.isFile() && IMPORT_EXT.test(s.name) && !seen.has(sub)) {
            seen.add(sub)
            try {
              if (fs.statSync(sub).size > MAX_CANDIDATE_BYTES) continue
            } catch {
              continue
            }
            const p = probeSkillArchive(sub)
            if (p.ok && p.hasSkill) {
              const base = s.name.replace(IMPORT_EXT, '')
              const suggest = validSkillName(base) ? base : (p.root && validSkillName(p.root) ? p.root : '')
              out.push({ file: sub, base, suggest })
            }
          }
        }
      }
    }
  }
  return out.slice(0, 20)
}

// ── 文本工具 ────────────────────────────────────────────────────────────

function short(text, max = 40) {
  const t = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/[*`#>]/g, '')
    .trim()
  if (t === '') return ''
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const at = Math.max(
    cut.lastIndexOf('：'),
    cut.lastIndexOf('，'),
    cut.lastIndexOf('；'),
    cut.lastIndexOf('。'),
    cut.lastIndexOf(' '),
  )
  const body = at >= max - 14 ? cut.slice(0, at) : cut
  return `${body.replace(/[，,、；;：:\s]+$/, '')}…`
}

function clockText() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 面板标题带的版本号：与 package.json 同源，读一次缓存，读不到回落 '?'。 */
let cachedVersion = null
function panelVersion() {
  if (cachedVersion !== null) return cachedVersion
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'package.json'), 'utf8'))
    cachedVersion = String(pkg.version || '?')
  } catch {
    cachedVersion = '?'
  }
  return cachedVersion
}

/** 多关键词 AND：名字、描述、whenToUse、类别、provider 全参与。 */
function matchSkill(skill, query) {
  if (!query) return true
  const hay = [skill.name, skill.description, skill.whenToUse, skill.provider, categoryOf(skill)]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w))
}

function invocable(skill, zh) {
  const inv = skill.invocation
  if (!inv || typeof inv !== 'object') return ''
  const model = inv.modelInvocable !== false
  const user = inv.userInvocable !== false
  if (model && user) return ''
  if (!model && !user) return zh ? '不可调用' : 'not invocable'
  return model ? (zh ? '仅模型' : 'model only') : zh ? '仅手动' : 'manual only'
}

// ── 视图 ────────────────────────────────────────────────────────────────

function skillRow(skill, zh) {
  const badge = invocable(skill, zh)
  const row = {
    title: skill.name,
    subtitle: short(skill.description || skill.whenToUse) || (zh ? '（没有描述）' : '(no description)'),
    icon: 'skill',
    action: { id: 'detail', args: { name: skill.name } },
  }
  if (badge) row.trailing = badge
  return row
}

/** 详情卡：把一条技能能看的字段摊开，附带「插入调用」和（本地技能）停用按钮。 */
function detailCard(skill, zh, parked) {
  const rows = [
    [zh ? '名字' : 'name', skill.name],
    [zh ? '来源' : 'source', categoryOf(skill)],
  ]
  if (skill.provider) rows.push([zh ? '提供者' : 'provider', skill.provider])
  if (skill.path) rows.push([zh ? '路径' : 'path', skill.path])
  if (skill.source && skill.source !== skill.path) rows.push([zh ? '来源文件' : 'source file', skill.source])
  const inv = invocable(skill, zh)
  rows.push([zh ? '调用' : 'invocation', inv || (zh ? '模型与手动都可以' : 'model + manual')])

  const children = [
    {
      type: 'row',
      style: { gap: 'S', align: 'center' },
      children: [
        { type: 'text', text: skill.name, style: { size: 'title', weight: 'bold' } },
        // badge 属 v2 组件，宿主没声明 components 时会被整块丢弃；
        // 用 text 保证降级到 v1 也还能看见分类。
        { type: 'text', text: `· ${categoryOf(skill)}`, style: { size: 'caption', color: 'gray' } },
      ],
    },
    { type: 'keyValue', items: rows.map(([k, v]) => ({ key: String(k), value: String(v) })) },
  ]

  if (skill.description) {
    children.push({ type: 'text', text: skill.description, style: { size: 'body' } })
  }
  if (skill.whenToUse) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: `${zh ? '什么时候用' : 'When to use'}：${skill.whenToUse}`,
    })
  }

  const btns = [
    { label: zh ? '用这个技能' : 'Use', action: { id: 'use', args: { name: skill.name } }, style: 'primary' },
    { label: zh ? '关闭' : 'Close', action: 'detail.close' },
  ]
  // 停用只有在「本地目录里的技能」才有意义：npm 包内置的技能挪不动。
  if (skill.local) {
    btns.splice(
      1,
      0,
      parked
        ? { label: zh ? '启用' : 'Enable', action: { id: 'enable', args: { name: skill.name } } }
        : { label: zh ? '停用' : 'Disable', action: { id: 'disable', args: { name: skill.name } } },
    )
  }
  children.push({ type: 'actions', items: btns })
  return { type: 'stack', style: { gap: 'S' }, children }
}

function importSection(candidates, zh) {
  const items = candidates.map((c) => ({
    title: c.base,
    subtitle: c.file,
    icon: 'archive',
    action: { id: 'import', args: { file: c.file, name: c.suggest || c.base } },
    trailing: zh ? '导入' : 'import',
  }))
  return {
    type: 'accordion',
    items: [
      {
        label: zh ? `导入技能 · ${items.length}` : `Import · ${items.length}`,
        children: [
          {
            type: 'text',
            text: zh
              ? '从下载目录扫到的技能包（已确认含 SKILL.md）。点一下导入到技能库；同名技能会提示是否覆盖。'
              : 'Skill archives found in Downloads (SKILL.md verified). Tap to import.',
            style: { size: 'caption', color: 'gray' },
          },
          { type: 'list', items },
        ],
      },
    ],
  }
}

function build({ skills, parked, complete, viaHost }, { caps, query, selected, zh, candidates = [], usage = {} }) {
  const q = String(query || '').trim()
  const all = skills
  const list = q ? all.filter((s) => matchSkill(s, q)) : all

  const sections = []

  // 当前查看的技能详情置顶
  if (selected) {
    const hit = all.find((s) => s.name === selected) || parked.find((s) => s.name === selected)
    if (hit) {
      const isParked = parked.some((s) => s.name === hit.name)
      sections.push(detailCard(hit, zh, isParked))
    }
  }

  // 搜索态：平铺结果，不分类
  if (q) {
    if (list.length) {
      sections.push({
        type: 'accordion',
        items: [
          {
            label: zh ? `搜索结果 · ${list.length}` : `Results · ${list.length}`,
            children: [
              {
                type: 'list',
                items: list.slice().sort((a, b) => a.name.localeCompare(b.name)).map((s) => skillRow(s, zh)),
              },
            ],
          },
        ],
      })
    } else {
      sections.push({
        type: 'stack',
        children: [
          {
            type: 'text',
            text: zh ? `没有匹配「${q}」的技能。` : `No skill matches "${q}".`,
            style: { size: 'caption', color: 'gray' },
          },
        ],
      })
    }
    return {
      totalText: String(list.length),
      summary: zh
        ? `搜索「${q}」· ${list.length}/${all.length} 个技能`
        : `"${q}" · ${list.length}/${all.length} skills`,
      sections,
    }
  }

  // 分类态：高频（用过 ≥2 次）单独置顶成「常用」
  const groups = new Map()
  const frequent = []
  for (const s of list) {
    if ((usage[s.name]?.count || 0) >= 2) frequent.push(s)
    const label = categoryOf(s)
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label).push(s)
  }
  if (frequent.length) {
    frequent.sort((a, b) => (usage[b.name]?.count || 0) - (usage[a.name]?.count || 0))
    sections.push({
      type: 'accordion',
      items: [
        {
          label: `${zh ? '常用' : 'Frequent'} · ${frequent.length}`,
          children: [{
            type: 'list',
            items: frequent.map((s) => {
              const row = skillRow(s, zh)
              row.trailing = `${usage[s.name].count}×`
              return row
            }),
          }],
        },
      ],
    })
  }
  const counts = new Map([...groups.entries()].map(([k, v]) => [k, v.length]))

  for (const label of orderCategories(counts)) {
    const arr = groups.get(label)
    if (!arr || !arr.length) continue
    arr.sort((a, b) => a.name.localeCompare(b.name))
    sections.push({
      type: 'accordion',
      items: [
        {
          label: `${label} · ${arr.length}`,
          children: [{ type: 'list', items: arr.map((s) => skillRow(s, zh)) }],
        },
      ],
    })
  }

  // 导入区放最后：候选包是按需扫下载目录得到的，不干扰主技能列表
  if (candidates.length) sections.push(importSection(candidates, zh))

  if (parked.length) {
    sections.push({
      type: 'accordion',
      items: [
        {
          label: zh ? `已停用 · ${parked.length}` : `Disabled · ${parked.length}`,
          children: [
            {
              type: 'text',
              text: zh
                ? '这些在 skills-disabled/ 下，不会被加载。点「启用」挪回 skills/。'
                : 'Parked under skills-disabled/, not loaded. Tap Enable to move back.',
              style: { size: 'caption', color: 'gray' },
            },
            {
              type: 'list',
              items: parked
                .slice()
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((s) => {
                  const row = skillRow(s, zh)
                  row.trailing = zh ? '停用' : 'off'
                  return row
                }),
            },
          ],
        },
      ],
    })
  }

  const cats = groups.size
  const parts = zh
    ? [`共 ${all.length} 个技能`, `${cats} 类`, `扫描 ${clockText()}`]
    : [`${all.length} skills`, `${cats} groups`, `scanned ${clockText()}`]
  if (parked.length) parts.push(zh ? `${parked.length} 个已停用` : `${parked.length} disabled`)
  if (!viaHost) parts.push(zh ? '仅本地目录（注册表不可用）' : 'local dirs only')
  else if (!complete) parts.push(zh ? '注册表返回不完整' : 'incomplete catalog')

  return {
    totalText: String(all.length),
    summary: parts.join(' · '),
    sections,
  }
}

// ── 动作 ────────────────────────────────────────────────────────────────

/** 从 event/ctx 里把技能名挖出来。各宿主字段名不一致，多试几层。 */
function pickName(event) {
  const seen = new Set()
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 4 || seen.has(o)) return ''
    seen.add(o)
    if (typeof o.name === 'string' && o.name.trim()) return o.name.trim()
    for (const k of ['args', 'value', 'data', 'payload', 'event', 'params', 'input']) {
      const v = o[k]
      if (typeof v === 'string' && v.trim() && k === 'name') return v.trim()
      if (v && typeof v === 'object') {
        const hit = walk(v, depth + 1)
        if (hit) return hit
      }
    }
    return ''
  }
  return walk(event, 0)
}

/** 从 event 里把搜索词挖出来（文本输入框的值）。 */
function pickText(event, ctx) {
  const seen = new Set()
  const walk = (o, depth) => {
    if (depth > 3 || !o || typeof o === 'string' || seen.has(o)) return ''
    seen.add(o)
    if (typeof o !== 'object') return ''
    for (const k of ['text', 'query', 'q', 'value', 'data', 'input', 'payload']) {
      const v = o[k]
      if (typeof v === 'string' && v.trim()) return v
      if (v && typeof v === 'object') {
        const deep = walk(v, depth + 1)
        if (deep) return deep
      }
    }
    return ''
  }
  return walk(event, 0) || walk(ctx, 0) || ''
}

/** 从 event/ctx 里挖任意字段（导入要 file / name，不只 name）。 */
function pickField(event, keys) {
  const seen = new Set()
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 4 || seen.has(o)) return ''
    seen.add(o)
    for (const k of keys) {
      if (typeof o[k] === 'string' && o[k].trim()) return o[k].trim()
    }
    for (const k of ['args', 'value', 'data', 'payload', 'event', 'params', 'input']) {
      const v = o[k]
      if (v && typeof v === 'object') {
        const hit = walk(v, depth + 1)
        if (hit) return hit
      }
    }
    return ''
  }
  return walk(event, 0)
}

/**
 * 把一个本地技能挪到停用区 / 挪回来。
 * 只处理 skills/ 下的真实目录；npm 包内置技能没有可挪的目录，直接拒绝并说明。
 */
function moveSkill(skillName, toDisabled) {
  const fromRoots = toDisabled ? skillRoots() : disabledRoots()
  const toRoots = toDisabled ? disabledRoots() : skillRoots()

  let from = ''
  for (const root of fromRoots) {
    const dir = path.join(root, skillName)
    if (fs.existsSync(path.join(dir, 'SKILL.md'))) {
      from = dir
      break
    }
  }
  if (!from) return { ok: false, message: `没有找到可移动的目录：${skillName}` }

  const targetRoot = toRoots.find((r) => {
    try {
      fs.mkdirSync(r, { recursive: true })
      return true
    } catch {
      return false
    }
  })
  if (!targetRoot) return { ok: false, message: '停用区不可写' }

  const to = path.join(targetRoot, skillName)
  if (fs.existsSync(to)) return { ok: false, message: `${skillName} 在目标位置已存在` }

  try {
    fs.renameSync(from, to)
    return { ok: true, message: toDisabled ? `已停用 ${skillName}` : `已启用 ${skillName}` }
  } catch (e) {
    return { ok: false, message: `移动失败：${e.message}` }
  }
}

// 面板实例级状态：旧版把 QUERY 放模块级，两个会话同时开面板会互相改搜索词。
//
// 这里改成工厂：state 与 registry 由注册时闭包捕获，view / data / actions 共用
// 同一份。宿主调 action 只传 (event)，没法在调用点带 state，闭包是唯一干净的路。
function createState() {
  return { query: '', selected: null }
}

/**
 * 造一个技能库面板实例。
 *
 * registry 用 getter 传，不用值：注册时宿主可能还没把 skills 服务交上来，
 * 值传递会永久锁死 null，技能库就白回落了。每次 push 现取一次。
 * @param {object} opts
 * @param {object} [opts.skills] 宿主技能注册表（ctx.skills），给了就用它。
 * @param {() => object} [opts.getSkills] 注册表 getter，优先于 skills。
 * @param {object} [opts.state]  外部注入的面板状态，不给就内部新建。
 */
export function createSkillsPanel({ skills: registry, getSkills, state: injected } = {}) {
  const state = injected || createState()
  const resolveRegistry = () => {
    if (typeof getSkills === 'function') {
      try {
        const v = getSkills()
        if (v) return v
      } catch {
        /* getter 抛错就当没有 */
      }
    }
    return registry || null
  }

  const view = (scope, caps) => {
    const zh = !String(caps?.locale || 'zh').startsWith('en')
    return {
      v: 2,
      type: 'stack',
      title: `${zh ? '技能库' : 'Skills'} · v${panelVersion()}`,
      accent: 'app',
      style: { card: 'surface', padding: 'M', gap: 'M', dividers: true },
      children: [
        {
          type: 'row',
          style: { gap: 'S', align: 'center' },
          children: [
            { type: 'text', text: zh ? '技能库' : 'Skills', style: { size: 'title', weight: 'bold' } },
            { type: 'text', text: zh ? '· 实时' : '· live', style: { size: 'caption', color: 'gray' } },
          ],
        },
        { type: 'text', text: { $: 'data.summary' }, style: { size: 'caption', color: 'gray' } },
        {
          type: 'textField',
          label: zh ? '搜索技能' : 'Search',
          bind: 'data.query',
          placeholder: zh ? '名字、描述或来源，如「扫描」「univer」「deck」' : 'name, description or source',
        },
        {
          type: 'actions',
          items: [
            { label: zh ? '搜索' : 'Search', action: 'search', style: 'primary' },
            { label: zh ? '清除' : 'Clear', action: 'clear' },
            { label: zh ? '重新扫描' : 'Rescan', action: 'reload' },
          ],
        },
        { type: 'stack', style: { gap: 'M' }, children: { $: 'data.sections' } },
      ],
    }
  }

  /**
   * 推送数据。
   * 注意签名：宿主给的是 (scope, emit)，caps 拿不到时按中文处理。
   * 第三、四参数只有测试会填。
   */
  const data = (scope, emit, caps, services) => {
    const reg = services?.skills ?? resolveRegistry()
    let alive = true
    let timer = null
    let debounce = null
    const watchers = []

    const push = async () => {
      if (!alive) return
      try {
        const snap = await collect(reg)
        if (!alive) return
        emit(
          build(snap, {
            caps,
            query: state.query,
            selected: state.selected,
            zh: !String(caps?.locale || 'zh').startsWith('en'),
            candidates: scanImportCandidates(),
            usage: readUsage(),
          }),
        )
      } catch {
        /* 采集失败保持上一份数据，不要清空面板 */
      }
    }

    push()
    // 轮询兜底：注册表变更不一定会触发 fs 事件（npm 包技能是进程内的）。
    timer = setInterval(push, 15000)

    // skills/ 与 skills-disabled/ 都要监听：只看前者的话，停用/启用后面板不会自己变。
    for (const root of [...skillRoots(), ...disabledRoots()]) {
      try {
        const w = fs.watch(root, { persistent: false }, () => {
          clearTimeout(debounce)
          debounce = setTimeout(push, 400)
        })
        watchers.push(w)
      } catch {
        /* 目录不存在或不可监听：交给轮询 */
      }
    }

    return () => {
      alive = false
      clearInterval(timer)
      clearTimeout(debounce)
      for (const w of watchers) {
        try {
          w.close()
        } catch {
          /* ignore */
        }
      }
    }
  }

  const actions = {
    search: (event, ctx) => {
      const q = String(pickText(event, ctx) || '').trim()
      state.query = q
      state.selected = null
      if (!q) return { refresh: true, toast: '没读到搜索词，已显示全部技能' }
      return { refresh: true, toast: `搜索「${q}」` }
    },
    clear: () => {
      state.query = ''
      state.selected = null
      return { refresh: true }
    },
    reload: () => ({ refresh: true }),

    /** 展开一条技能的详情（面板内卡片，不依赖宿主弹窗能力）。 */
    detail: (event) => {
      const skillName = pickName(event)
      if (!skillName) return { toast: '没有取到技能名' }
      state.selected = skillName
      return { refresh: true }
    },
    'detail.close': () => {
      state.selected = null
      return { refresh: true }
    },

    use: (event) => {
      const skillName = pickName(event)
      if (!skillName) return { toast: '没有取到技能名' }
      recordUse(skillName)
      return { insert: `用 ${skillName} 技能处理：` }
    },

    /** 从下载目录候选导入技能：复用 importSkill 的安全解压 + 名字白名单。 */
    import: (event) => {
      const file = pickField(event, ['file', 'path', 'archive'])
      if (!file) return { toast: '没有取到技能包路径' }
      const name = pickField(event, ['name', 'skill', 'skillName']) || path.basename(file).replace(IMPORT_EXT, '')
      if (!validSkillName(name)) return { toast: `技能名不合法：${name}` }
      // 同名再点一次自动覆盖（避免「提示覆盖但再点还是拒绝」的死循环）
      const force = !!state.pendingImport && state.pendingImport.file === file && state.pendingImport.name === name
      try {
        const r = importSkill(file, name, { home: home(), force })
        state.pendingImport = null
        return { refresh: true, toast: r.note }
      } catch (e) {
        if (/已存在/.test(String(e?.message))) {
          state.pendingImport = { file, name }
          return { toast: `${e.message}；再点一次同一技能即覆盖` }
        }
        return { toast: `导入失败：${e.message}` }
      }
    },
    'import.force': (event) => {
      const file = pickField(event, ['file', 'path', 'archive']) || state.pendingImport?.file
      if (!file) return { toast: '没有取到技能包路径' }
      const name = pickField(event, ['name', 'skill', 'skillName']) || state.pendingImport?.name || path.basename(file).replace(IMPORT_EXT, '')
      if (!validSkillName(name)) return { toast: `技能名不合法：${name}` }
      try {
        const r = importSkill(file, name, { home: home(), force: true })
        state.pendingImport = null
        return { refresh: true, toast: r.note }
      } catch (e) {
        return { toast: `覆盖导入失败：${e.message}` }
      }
    },

    disable: (event) => {
      const skillName = pickName(event)
      if (!skillName) return { toast: '没有取到技能名' }
      const r = moveSkill(skillName, true)
      if (r.ok) state.selected = null
      return { refresh: true, toast: r.message }
    },
    enable: (event) => {
      const skillName = pickName(event)
      if (!skillName) return { toast: '没有取到技能名' }
      const r = moveSkill(skillName, false)
      if (r.ok) state.selected = null
      return { refresh: true, toast: r.message }
    },
  }

  return { view, data, actions, state }
}

/** 默认实例（没有注册表时扫盘）。保留给老调用方与测试。 */
export const skillsPanel = createSkillsPanel()

export const SKILLS_PANEL_ID = 'skills'

// 测试与外部复用
export const API = {
  categoryOf,
  matchSkill,
  moveSkill,
  skillRoots,
  disabledRoots,
  scanDir,
  collect,
  build,
  createSkillsPanel,
  probeSkillArchive,
  scanImportCandidates,
  recordUse,
  readUsage,
}
