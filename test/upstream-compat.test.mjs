import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ENGINE_COMPAT, compareSemver, engineTier, upstreamLine, cachedUpstreamSnapshot,
} from '../lib/upstream-compat.js'

test('dsh-go 2.3.0 官方内置内核与实际 pin 一致', () => {
  assert.deepEqual(ENGINE_COMPAT.dshGoRuntime, {
    app: '2.3.0', revision: 'r17', dsh: '0.3.0-rc.2', node: '24.22.3',
  })
})

test('0.3.0-rc.4 逐版实测白名单，0.3.0-rc.2 / rc.3 标同系列兼容', () => {
  assert.equal(engineTier('0.3.0-rc.4'), 'verified')
  assert.equal(engineTier('0.3.0-rc.1'), 'verified')
  assert.equal(engineTier('0.3.0-rc.3'), 'compat')
  assert.equal(engineTier('0.3.0-rc.2'), 'compat')
  assert.equal(engineTier('0.4.0'), 'unknown')
})

test('版本比较正确处理预发布与 v 前缀', () => {
  assert.equal(compareSemver('v2.3.0', '2.1.2'), 1)
  assert.equal(compareSemver('0.3.0-rc.4', '0.3.0-rc.2'), 1)
  assert.equal(compareSemver('0.3.0', '0.3.0-rc.4'), 1)
  assert.equal(compareSemver('2.3.0', '2.3.0'), 0)
})

test('未检查时 upstreamLine 不吹牛', () => {
  assert.match(upstreamLine(null), /未检查/)
  assert.match(upstreamLine(cachedUpstreamSnapshot() ?? null), /未检查|dsh-go/)
})
