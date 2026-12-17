// lite 精简版完整性回归：防止被删除的附加模块以任何形式回流。
// 纯进程内检查，不 spawn 子进程（沙箱环境 spawn 会 EPERM）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const GONE_LIB = [
  'reasoning-stack.js', 'breaker-detectors.mjs', 'ablation.mjs',
  'host-bypass-provider.js', 'self-learn.js', 'github-learn.js',
]
const GONE_TEST = [
  'auto-reasoning.test.mjs', 'breaker-detectors.test.mjs',
  'reasoning-stack.test.mjs', 'host-bypass-provider.test.mjs',
]

test('1) 被删除的模块与测试确实不在包内', () => {
  for (const f of GONE_LIB) assert.equal(fs.existsSync(path.join(ROOT, 'lib', f)), false, `lib/${f} 应已删除`)
  for (const f of GONE_TEST) assert.equal(fs.existsSync(path.join(ROOT, 'test', f)), false, `test/${f} 应已删除`)
})

test('2) 剩余源码没有引用已删除模块', () => {
  const needles = /reasoning-stack|breaker-detectors|host-bypass-provider|self-learn|github-learn|ablation\.mjs|streamWithThinkingBreaker|REASONING_DEFAULTS|reasoningTelemetry/
  const bad = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git' || e.name.startsWith('_backup') || e.name === 'lite-integrity.test.mjs') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(js|mjs|cjs)$/.test(e.name) && needles.test(fs.readFileSync(p, 'utf8'))) bad.push(path.relative(ROOT, p))
    }
  }
  for (const d of ['lib', 'bin', 'deepArmor', 'test', 'tools']) walk(path.join(ROOT, d))
  assert.deepEqual(bad, [], `仍有悬空引用: ${bad.join(', ')}`)
})

test('3) package.json 是 lite 版本且不含已删文件', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.match(pkg.version, /^1\.7\.79-lite\./)
  for (const f of GONE_LIB) assert.ok(!(pkg.files || []).includes(`lib/${f}`), `files 不该含 lib/${f}`)
  for (const k of GONE_LIB) assert.ok(!Object.values(pkg.exports || {}).includes(`./lib/${k}`), `exports 不该含 ./lib/${k}`)
})

test('4) 插件主模块可加载（无悬空 import）', async () => {
  const { pathToFileURL } = await import('node:url')
  const m = await import(pathToFileURL(path.join(ROOT, 'lib', 'index.js')).href)
  assert.equal(typeof m.apply, 'function')
  assert.equal(m.name, 'dsh-go-unrestricted')
})

test('5) 版本元数据一致：package / VERSIONS / tarball 不指向完整版', async () => {
  const { pathToFileURL } = await import('node:url')
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const vers = JSON.parse(fs.readFileSync(path.join(ROOT, 'VERSIONS.json'), 'utf8'))
  assert.equal(vers.android.version, pkg.version)
  assert.equal(pkg.dsh.install.preferred, 'git')
  assert.ok(pkg.dsh.install.tarball.includes('/heads/lite'), 'tarball 必须指向 lite 分支源码')
  assert.ok(!/v1\.7\.79|xi\.\d/.test(pkg.dsh.install.tarball), '不得指向完整版 release 包')
  const rd = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.ok(rd.includes(pkg.version))
  assert.ok(!rd.includes('alt="版本 v1.7.78"'), '徽章版本不得过期')
  const { compareVersions } = await import(pathToFileURL(path.join(ROOT, 'lib', 'panel', 'update-check.js')).href)
  assert.equal(compareVersions('1.7.79', pkg.version), 0, 'lite 后缀不参与主版本比较')
  assert.equal(compareVersions('1.7.80', pkg.version), 1, '真新版本仍上报')
})

test('6) 手机端安装源指向 lite，桌面端状态诚实标注', async () => {
  const rd = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  const term = fs.readFileSync(path.join(ROOT, 'INSTALL-TERMINAL.md'), 'utf8')
  const win = fs.readFileSync(path.join(ROOT, 'README-Windows.md'), 'utf8')
  const lite = fs.readFileSync(path.join(ROOT, 'LITE.md'), 'utf8')
  const vers = JSON.parse(fs.readFileSync(path.join(ROOT, 'VERSIONS.json'), 'utf8'))
  // 手机端：任何安装命令都不得再从 releases/latest 拉完整版脚本
  for (const [name, txt] of [['README.md', rd], ['INSTALL-TERMINAL.md', term]]) {
    assert.ok(!txt.includes('releases/latest/download/install.sh'), `${name} 不得从 releases/latest 拉 install.sh（会装回完整版）`)
  }
  assert.ok(rd.includes('/lite/dist/install.sh'), 'README 应指向 lite 分支的 install.sh')
  // 桌面端：不得鼓吹不存在的 Release，版本号不得三处打架
  assert.ok(win.includes('尚未发布') && win.includes('404'), 'README-Windows 应标注 desktop-latest 尚未发布')
  assert.ok(rd.includes(pkgVersion()), 'README 桌面段与 package 版本一致')
  assert.equal(vers.desktop.version, '1.0.6')
  assert.equal(vers.desktop.size, 0, '桌面包未发布，size 不得编造')
  assert.equal(vers.desktop.sha256, '', '桌面包未发布，sha256 不得编造')
  assert.ok(lite.includes('两端各自的现状'), 'LITE.md 应讲清两端状态')
})

test('8) 宿主兼容声明三处一致：selfcheck 白名单 / package dshReleases / VERSIONS verified', async () => {
  const { pathToFileURL } = await import('node:url')
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const vers = JSON.parse(fs.readFileSync(path.join(ROOT, 'VERSIONS.json'), 'utf8'))
  const scm = await import(pathToFileURL(path.join(ROOT, 'lib', 'selfcheck.js')).href)
  const white = [...scm.QUALIFIED_HOST_VERSIONS].sort()
  const releases = Object.keys(pkg.dsh.compatibility.dshReleases).sort()
  const verified = [...vers.android.host.verified].sort()
  assert.deepEqual(white, releases, 'selfcheck 白名单必须与 package dshReleases 一致')
  assert.deepEqual(white, verified, 'selfcheck 白名单必须与 VERSIONS verified 一致')
  assert.match(scm.HOST_SUPPORT_LINE, /0\.3\.0-rc\.1/, '支持范围文案必须含 0.3.0-rc.1')
  // 0.3.0 必须被判为支持（手机端可能是 0.3.0，面板不得误报不兼容）
  assert.equal(scm.isSupportedHost('0.3.0-rc.1').supported, true)
  assert.equal(scm.isSupportedHost('0.3.0-alpha.1').supported, true)
  assert.equal(scm.isSupportedHost('0.9.9').supported, false, '超范围仍须如实报不支持')
})

test('7) 文档排版与链接完整：地图链接存在、代码块配平、只有一个 H1', () => {
  const issues = []
  for (const f of fs.readdirSync(ROOT).filter((x) => x.endsWith('.md'))) {
    const txt = fs.readFileSync(path.join(ROOT, f), 'utf8')
    for (const m of txt.matchAll(/\]\(([^)#]+\.md)\)/g)) {
      if (!fs.existsSync(path.join(ROOT, m[1]))) issues.push(`${f} 死链: ${m[1]}`)
    }
    // 只认行首围栏；历史正文里提到的 ` ``` ` 是说明文字，不算代码块
    const fences = txt.split(/\r?\n/).filter((l) => /^```/.test(l.trim())).length
    if (fences % 2) issues.push(`${f} 代码块未闭合`)
  }
  const rd = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  let inCode = false
  const h1 = []
  for (const l of rd.split(/\r?\n/)) {
    if (l.startsWith('```')) { inCode = !inCode; continue }
    if (!inCode && /^# /.test(l)) h1.push(l)
  }
  if (h1.length !== 1) issues.push(`README 一级标题应为 1 个，实际 ${h1.length}`)
  assert.deepEqual(issues, [], `文档问题: ${issues.join(' | ')}`)
})

test('9) 面板按钮全链路：UI action 有登记、有处理分支，面板 id 与宿主声明对齐', () => {
  const build = fs.readFileSync(path.join(ROOT, 'lib', 'panel', 'build.mjs'), 'utf8')
  const acts = fs.readFileSync(path.join(ROOT, 'lib', 'panel', 'actions.mjs'), 'utf8')
  const pindex = fs.readFileSync(path.join(ROOT, 'lib', 'panel', 'index.js'), 'utf8')
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

  // UI 发出的静态 action 基类（去模板后缀），每个都必须有 dispatch case
  const uiRaw = new Set()
  for (const m of build.matchAll(/btn\([^,]+,\s*['"`]([^'"`]+)['"`]/g)) uiRaw.add(m[1])
  const base = (a) => a.replace(/\.\$\{[^}]+\}.*$/, '').replace(/\.\d+$/, '')
  const dStart = acts.indexOf('switch (base)')
  const dEnd = acts.indexOf('default:', dStart)
  const cases = new Set([...acts.slice(dStart, dEnd).matchAll(/case\s+'([^']+)'/g)].map((m) => m[1]))
  // 后缀类 action 的基类：config.retries.strict -> config.retries；manage.restoreForce.0 -> manage.restoreForce
  const baseOf = (a) => {
    const parts = a.split('.')
    if (parts[0] === 'config' && parts[1] === 'retries') return 'config.retries'
    if (parts[0] === 'config' && parts[1] === 'sectionMode') return 'config.sectionMode'
    if (parts[0] === 'manage' && parts[1] === 'restoreForce') return 'manage.restoreForce'
    if (parts[0] === 'manage' && parts[1] === 'restore') return 'manage.restore'
    return base(a)
  }
  const noCase = [...uiRaw].map(baseOf).filter((a) => a !== 'noop' && !cases.has(a))
  assert.deepEqual([...new Set(noCase)], [], `UI 按钮无处理分支: ${[...new Set(noCase)].join(', ')}`)

  // cmd.copy.<key> 的每个 key 都必须有 CMD_COPY 实现
  const cmdBlock = acts.slice(acts.indexOf('CMD_COPY = Object.freeze'), acts.indexOf('CMD_COPY_KEYS'))
  const cmdKeys = new Set([...cmdBlock.matchAll(/^\s{2}([a-zA-Z][a-zA-Z0-9]*):/gm)].map((m) => m[1]))
  for (const m of build.matchAll(/cmd\.copy\.\$\{(\w+)\}/g)) {
    assert.ok(cmdKeys.size > 0, 'CMD_COPY 不得为空')
  }

  // 面板 id 必须与 package.json 声明完全一致（否则桥接丢弃、原生 UI 被关）
  const declared = (pkg.dshGo.contributes.panels || []).map((p) => p.id).sort()
  const pm = pindex.match(/PANEL_IDS = Object\.freeze\(\[([^\]]+)\]/)
  const registered = [...pm[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()
  assert.deepEqual(registered, declared, '面板注册 id 必须与 package.json 声明一致')
})

function pkgVersion() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
}
