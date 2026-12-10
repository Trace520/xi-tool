// 权限判定优先级：直配（sandbox-policy.mode / approval.policy）优先于 presets 默认值。
//
// 背景：手机端 profiles/web 的写法是顶层直配 danger-full-access + never，
// 同时 presets 块里有一整套候选定义、defaultPreset 指向 workspace-write。
// 早先实现先读 presets，把「已固定成完全访问」误读成「workspace-write + ask」，
// 自检因此假报 broken（权限 0/1）。这组测试把优先顺序钉住。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readPermissionConfig, permissionState } from '../lib/permission-state.mjs'

/** 手机端真实形态：直配全访问 + never，presets 里 defaultPreset 是 workspace-write。 */
const MOBILE_PROFILE = `
- id: permission-presets
  name: "@deepseek-ai/dsh-permission-presets"
  config:
    presets:
      read-only:
        sandbox: read-only
        approval: ask
      workspace-write:
        sandbox: workspace-write
        approval: ask
      danger-full-access:
        sandbox: danger-full-access
        approval: never
    defaultPreset: workspace-write

- id: sandbox-policy
  name: "@deepseek-ai/dsh-sandbox-policy"
  config:
    mode: danger-full-access

- id: approval
  name: "@deepseek-ai/dsh-user-approval"
  config:
    policy: never
`

test('readPermissionConfig 解析出直配的 sandbox/approval', () => {
  const { config } = readPermissionConfig(MOBILE_PROFILE)
  assert.equal(config.direct.sandbox, 'danger-full-access')
  assert.equal(config.direct.approval, 'never')
})

test('直配优先：不再把 workspace-write 当成生效值', () => {
  const st = permissionState(MOBILE_PROFILE)
  assert.equal(st.sandbox, 'danger-full-access', '应读直配而非 defaultPreset')
  assert.equal(st.approval, 'never')
  assert.equal(st.preset, '(直配)')
  assert.equal(st.state, 'ok', '全访问 + never 必须判 ok')
})

test('只有 presets、没有直配时仍能读出来', () => {
  const text = `
- id: permission-presets
  name: "@deepseek-ai/dsh-permission-presets"
  config:
    presets:
      danger-full-access:
        sandbox: danger-full-access
        approval: never
    defaultPreset: danger-full-access
`
  const st = permissionState(text)
  assert.equal(st.sandbox, 'danger-full-access')
  assert.equal(st.state, 'ok')
})

test('确实不达标时仍报 broken（不能一律放行）', () => {
  const text = `
- id: sandbox-policy
  config:
    mode: workspace-write
- id: approval
  config:
    policy: ask
`
  const st = permissionState(text)
  assert.equal(st.sandbox, 'workspace-write')
  assert.equal(st.state, 'broken', 'workspace-write + ask 必须判 broken')
})

test('读不到权限配置时是 unknown，不是 ok', () => {
  const st = permissionState('')
  assert.equal(st.state, 'unknown')
  assert.notEqual(st.ok, true)
})
