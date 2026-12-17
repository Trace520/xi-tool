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
