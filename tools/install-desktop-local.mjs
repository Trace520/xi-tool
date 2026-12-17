#!/usr/bin/env node
// xi工具 · 桌面端本地包安装（绕开 npm registry 404）
//
// 背景：桌面端包名 dsh-unrestricted-desktop 从未发布到 npm，上游 desktop-latest
//  Release 也已 404。GUI 插件管理按裸版本号（如 "1.0.6"）解析依赖时会去 registry
//  查询，必然报 ERR_PNPM_FETCH_404。本脚本把仓库源码复制到 DSH_HOME/local-packages
//  下的独立目录，并把 profile 的依赖改成绝对 file: 路径；宿主对非 registry spec
//  不再调用 pnpm view，GUI 只显示「不可更新」，不再弹 404。
//
// 用法：
//   node tools/install-desktop-local.mjs
//   node tools/install-desktop-local.mjs --home D:\dsh --profile desktop
//   node tools/install-desktop-local.mjs --dry-run
//
// 之后必须完全退出 DSH 再重开；不要用 GUI 的「升级」来更新本地包，改用本脚本重跑。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_DEP = 'dsh-unrestricted-desktop'

export function parseArgs(argv = []) {
  const out = { home: process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), profile: 'desktop', source: REPO_ROOT, name: DEFAULT_DEP, dryRun: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--home') out.home = argv[++i]
    else if (a === '--profile') out.profile = argv[++i]
    else if (a === '--source') out.source = argv[++i]
    else if (a === '--name') out.name = argv[++i]
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--help' || a === '-h') out.help = true
  }
  return out
}

function mustBeDir(label, dir) {
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`${label} 不存在：${dir}`)
}

function toFileSpec(absDir) {
  return 'file:' + absDir.replace(/\\/g, '/')
}

function backupFile(file) {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  const bak = `${file}.bak-local-${stamp}`
  fs.copyFileSync(file, bak)
  return bak
}

/**
 * 把 source 包复制到 home/local-packages/<name>，并改写 profile 的依赖为绝对 file: 路径。
 * 纯函数式依赖注入，测试可传临时目录。
 */
export function installDesktopLocal(opts = {}) {
  const home = path.resolve(opts.home || path.join(os.homedir(), '.dsh'))
  const profile = opts.profile || 'desktop'
  const name = opts.name || DEFAULT_DEP
  const source = path.resolve(opts.source || REPO_ROOT)
  const dryRun = opts.dryRun === true

  mustBeDir('DSH_HOME', home)
  mustBeDir('source 包', source)
  const pkgFile = path.join(source, 'package.json')
  if (!fs.existsSync(pkgFile)) throw new Error(`source 不是插件包目录：${source}`)
  const srcPkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
  if (!fs.existsSync(path.join(source, 'lib', 'index.js'))) throw new Error('source 缺少 lib/index.js，不是完整插件包')

  const profileDir = path.join(home, 'profiles', profile)
  mustBeDir(`profile ${profile}`, profileDir)
  const profilePkgFile = path.join(profileDir, 'package.json')
  if (!fs.existsSync(profilePkgFile)) throw new Error(`找不到 profile 清单：${profilePkgFile}`)
  const rawProfile = fs.readFileSync(profilePkgFile, 'utf8')
  // 保留原样格式化（写回用 JSON.stringify 4 空格即可，宿主自己也是这样排的）
  let profileJson
  try { profileJson = JSON.parse(rawProfile) } catch (e) { throw new Error(`profile package.json 不是合法 JSON：${e.message}`) }
  profileJson.dependencies = profileJson.dependencies && typeof profileJson.dependencies === 'object' ? profileJson.dependencies : {}

  const localRoot = path.join(home, 'local-packages')
  const dest = path.join(localRoot, name)
  const spec = toFileSpec(dest)
  const prevSpec = profileJson.dependencies[name]
  const alreadyLocal = typeof prevSpec === 'string' && prevSpec.startsWith('file:')
  const plan = { home, profile, source, sourceName: srcPkg.name, sourceVersion: srcPkg.version, depName: name, dest, spec, prevSpec, dryRun }
  if (dryRun) return { ok: true, ...plan, changed: [] }

  fs.mkdirSync(localRoot, { recursive: true })
  const tmp = path.join(localRoot, `.${name}.tmp-${process.pid}-${Date.now()}`)
  const old = path.join(localRoot, `.${name}.old-${process.pid}-${Date.now()}`)
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.cpSync(source, tmp, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(source, src)
      if (!rel) return true
      const top = rel.split(path.sep)[0]
      return !['.git', 'node_modules', '_backup', 'AUTO-报告.txt'].includes(top) && !top.startsWith('_backup')
    },
  })
  let movedOld = false
  if (fs.existsSync(dest)) { fs.renameSync(dest, old); movedOld = true }
  fs.renameSync(tmp, dest)
  fs.rmSync(old, { recursive: true, force: true })

  // 改写 profile 依赖为绝对 file: 路径，并保证 bundles 里有这个包名（去重）
  profileJson.dependencies[name] = spec
  profileJson.dsh = profileJson.dsh && typeof profileJson.dsh === 'object' ? profileJson.dsh : {}
  profileJson.dsh.profile = profileJson.dsh.profile && typeof profileJson.dsh.profile === 'object' ? profileJson.dsh.profile : {}
  const bundles = Array.isArray(profileJson.dsh.profile.bundles) ? profileJson.dsh.profile.bundles : []
  const hadBundle = bundles.includes(name)
  if (!hadBundle) bundles.push(name)
  profileJson.dsh.profile.bundles = bundles
  const changed = []
  if (prevSpec !== spec) changed.push(`dependencies.${name}: ${prevSpec ?? '(无)'} -> ${spec}`)
  if (!hadBundle) changed.push(`dsh.profile.bundles += ${name}`)
  const backup = backupFile(profilePkgFile)
  fs.writeFileSync(profilePkgFile, JSON.stringify(profileJson, null, 4) + '\n', 'utf8')

  return { ok: true, ...plan, changed, movedOld, backup, packageJson: { name: srcPkg.name, version: srcPkg.version }, bundles }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('用法：node tools/install-desktop-local.mjs [--home DSH_HOME] [--profile desktop] [--source 包目录] [--dry-run]')
    return
  }
  try {
    const r = installDesktopLocal(args)
    if (r.dryRun) { console.log(`[dry-run] 将把 ${r.source} (${r.sourceName} ${r.sourceVersion}) 复制到 ${r.dest}`); console.log(`[dry-run] 将把依赖 ${r.depName} 从 ${r.prevSpec ?? '(无)'} 改为 ${r.spec}`); return }
    console.log(`✅ 本地包就绪：${r.dest}（${r.sourceName} ${r.sourceVersion}）`)
    console.log(`✅ profile 依赖：${r.depName} = ${r.spec}`)
    if (r.backup) console.log(`   已备份原清单：${r.backup}`)
    for (const c of r.changed) console.log(`   ${c}`)
    console.log('下一步：完全退出 DSH（含托盘）再重新打开。GUI 里该插件会显示为本地包、不可通过 registry 更新；以后更新请重跑本脚本。')
  } catch (e) {
    console.error(`安装失败：${e.message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
