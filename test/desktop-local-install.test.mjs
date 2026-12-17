// 桌面端本地包安装：修掉 GUI 把插件当 npm 包查询导致 ERR_PNPM_FETCH_404 的问题。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const tools = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'install-desktop-local.mjs')
const mod = await import(pathToFileURL(tools).href)

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xi-desktop-local-'))
  const home = path.join(root, 'dsh')
  const profileDir = path.join(home, 'profiles', 'desktop')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-desktop', private: true,
    dependencies: { 'dsh-unrestricted-desktop': '1.0.6', other: '2.0.0' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-unrestricted-desktop'] } },
  }, null, 4))
  const source = path.join(root, 'pkg')
  fs.mkdirSync(path.join(source, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name: 'dsh-go-unrestricted', version: '1.7.79-lite.8' }))
  fs.writeFileSync(path.join(source, 'lib', 'index.js'), 'export const name = "dsh-go-unrestricted"\n')
  fs.writeFileSync(path.join(source, 'LITE.md'), '# lite\n')
  return { root, home, profileDir, source }
}

test('1) 裸版本号依赖被改成绝对 file: 本地路径，复制完整包并备份原清单', () => {
  const fx = fixture()
  try {
    const r = mod.installDesktopLocal({ home: fx.home, profile: 'desktop', source: fx.source })
    assert.equal(r.ok, true)
    const json = JSON.parse(fs.readFileSync(path.join(fx.profileDir, 'package.json'), 'utf8'))
    const spec = json.dependencies['dsh-unrestricted-desktop']
    assert.match(spec, /^file:[A-Za-z]:\//, '必须是绝对 file: 路径（宿主 parseInstallSpec 只收绝对路径）')
    assert.equal(spec, 'file:' + path.join(fx.home, 'local-packages', 'dsh-unrestricted-desktop').replace(/\\/g, '/'))
    assert.equal(json.dependencies.other, '2.0.0', '其他依赖不得被改动')
    assert.ok(json.dsh.profile.bundles.includes('dsh-unrestricted-desktop'))
    const dest = path.join(fx.home, 'local-packages', 'dsh-unrestricted-desktop')
    assert.ok(fs.existsSync(path.join(dest, 'lib', 'index.js')))
    assert.ok(fs.existsSync(path.join(dest, 'LITE.md')))
    assert.ok(r.backup && fs.existsSync(r.backup), '必须备份 profile 清单')
    const bak = JSON.parse(fs.readFileSync(r.backup, 'utf8'))
    assert.equal(bak.dependencies['dsh-unrestricted-desktop'], '1.0.6', '备份保存原裸版本号，便于回滚')
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }) }
})

test('2) 重复执行幂等：不重复 bundles，旧依赖不丢，不残留临时目录', () => {
  const fx = fixture()
  try {
    mod.installDesktopLocal({ home: fx.home, profile: 'desktop', source: fx.source })
    const r2 = mod.installDesktopLocal({ home: fx.home, profile: 'desktop', source: fx.source })
    const json = JSON.parse(fs.readFileSync(path.join(fx.profileDir, 'package.json'), 'utf8'))
    assert.equal(json.dsh.profile.bundles.filter((x) => x === 'dsh-unrestricted-desktop').length, 1)
    assert.equal(json.dependencies.other, '2.0.0')
    assert.deepEqual(r2.changed, [], '第二次不应有依赖/清单变化')
    const leftovers = fs.readdirSync(path.join(fx.home, 'local-packages')).filter((n) => n.startsWith('.'))
    assert.deepEqual(leftovers, [], '不应残留 .tmp/.old 目录')
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }) }
})

test('3) dry-run 不写盘；缺 profile 或缺 lib/index.js 时报错', () => {
  const fx = fixture()
  try {
    const r = mod.installDesktopLocal({ home: fx.home, profile: 'desktop', source: fx.source, dryRun: true })
    assert.equal(r.dryRun, true)
    assert.equal(fs.existsSync(path.join(fx.home, 'local-packages')), false)
    const json = JSON.parse(fs.readFileSync(path.join(fx.profileDir, 'package.json'), 'utf8'))
    assert.equal(json.dependencies['dsh-unrestricted-desktop'], '1.0.6')
    assert.throws(() => mod.installDesktopLocal({ home: fx.home, profile: 'nope', source: fx.source }), /profile nope/)
    fs.rmSync(path.join(fx.source, 'lib', 'index.js'))
    assert.throws(() => mod.installDesktopLocal({ home: fx.home, profile: 'desktop', source: fx.source }), /lib\/index\.js/)
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }) }
})

test('4) 仓库源码本身能作为 source：包名/版本正确则通过预检', () => {
  const fx = fixture()
  try {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    const r = mod.installDesktopLocal({ home: fx.home, profile: 'desktop', source: repoRoot, dryRun: true })
    assert.equal(r.sourceName, 'dsh-go-unrestricted')
    assert.match(r.sourceVersion, /^1\.7\.79-lite\./)
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }) }
})
