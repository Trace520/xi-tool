# deepArmor —— 深层破甲引擎（xi工具 v2）

在 xi工具 之上叠加的独立引擎：多进程并行 + 开源契约复用 + 修掉上游审计的深层硬伤。不改动原三路注入与补丁表，可独立启用/卸载。

## 架构

```
deepArmor/
  pool.js         多进程 worker 池（fork + 并发上限 + 队列 + 超时 + 崩溃重启）
  workers/task.js 子进程任务器：inspect / scanAnchors / fingerprint / verifyPrompt
  consent-v2.js   抗篡改授权链（anchorHash 真校验 + fail-closed + 继承上限 L2 + purge 痕迹）
  backup-v2.js    hash 化备份 + 原子回滚（修备份倒退）
  verify.js       真实自检（assembled prompt 指纹 + 当前 profile 判定 + na 单列）
  prompt-v2.js    提示词层（跨通道去重 + 6 模型家族适配 + 注入指纹）
  index.js        统一编排 deepArmor()
  cli.mjs         命令行
  test/           24 项测试
```

## 修了上游哪些硬伤

| 上游问题 | v2 修法 |
|---|---|
| `verifyChain` 不校验 anchorHash，篡改末条可洗白 | 真校验 anchorHash（兼容 v1 算法），anchor 缺字段/缺失即 fail-closed |
| `appendEvent` 不验链就追加，断链后正常记录洗白证据 | 追加前先验链，断链冻结拒写；写失败回滚刚追加行 |
| `inheritIfNeeded` 可传 L3、purge 后可洗白 | 硬上限 L2 + purge 痕迹使继承拒绝 |
| `writeAnchor` 吞错 + 后续写抹掉 purge 痕迹 | 原子写 + fail-closed + 保留 purge 字段 |
| `backupOnce` wx 复用旧备份，revert 倒退到升级前 | 文件名带内容 hash，每次 apply 按当前内容建新备份；manifest 精确回滚 |
| revert 非原子 copyFileSync | 临时文件 + fsync + rename 原子替换 |
| `runtimeLayer` 只看 profile 登记猜注入生效 | 读实际 AGENTS.md / assembled prompt / 注入日志查指纹 |
| `configLayer` 多 profile 任一通过即通过 | 只认当前 profile 的生效声明（mode/policy），不被其它预设定义干扰 |
| `rollup` 把 na 计为 ok | na 单列，不混入 passed |
| 三路注入各贴全文，重复烧 token | 按 assembly 实例去重（WeakMap），同一实例幂等重算跳过，新一轮始终注入全文 |
| 补丁检查单进程 I/O 风暴 | 多进程池并行 + 结果解包一致性 |

### 第二轮细节审计修复（31 项测试锁住）

- **worker 池状态机**：超时路径重复 spawn 致进程泄漏 → worker 数守恒（只在 `_onExit` 补位）；`maxRetries` 默认 NaN 致永不重试 → 修 `Number(x ?? 1)`；idle worker 自然退出补位；`close()` 清 timer + reject 在飞任务；send 失败不再把死 worker 塞回 idle
- **授权链洗白**：v1 公开算法 anchor 可被 purge 后重算洗白 → anchor 独立 v2 版本号 + 只认 v2 算法，旧链经 `migrateAnchorV2()` 显式升级（自动验链完整性）；granted level 非法（如篡改 99）直接判链不可信；canon 与 JSON.stringify 对齐（跳过 undefined）
- **回滚安全**：部分备份损坏导致半回滚 → 两阶段（全量预检 + 全量 staged rename），任一失败整体不动；当前文件漂移时拒绝覆盖（需 `force:true`）；`revertRound` 校验当前 hash==hashAfter
- **自检判定**：`injectLog` 残留文件永久假通过 → 读最后一行时间戳限时窗；worker 复核返回 false 不进 ok → 纳入判定；presetId 被当 profile 名 → 实测 profiles 目录；`configLayer` 全文正则被 permission presets 干扰 → 段落级解析只认 `- id: sandbox-policy/approval` 块
- **AGENTS.md 指纹**：兜底块是 AGENTS_BLOCK（开头标记与 DIRECTIVE 不同）导致误判未生效 → 用两者共有的稳定首句做判据；自愈 `repairRuntime()` 重写旧版本兜底块
- **自打补丁**：首次 apply 无可 v.bak 导致预备份漏文件 → 改用 `targetFiles()` 全量目标；manifest 只记真变了的文件；备份失败/manifest 失败即拒绝 apply（fail-closed）；ok 并入自检结果；runtime 红时先自愈再复检

## 用法

```bash
node deepArmor/cli.mjs diagnose              # 只读诊断（多进程 + 真实自检）
node deepArmor/cli.mjs apply                 # 过授权门 → hash 备份 → 打补丁 → 复检
node deepArmor/cli.mjs revert [round]        # 原子回滚（默认最近一轮）
node deepArmor/cli.mjs consent               # 授权链状态（自动迁移旧 anchor）
node deepArmor/cli.mjs migrate               # 手动迁移 v1 anchor 到 v2
node deepArmor/cli.mjs grant-phrase 2 "<短语>"  # 授权
node deepArmor/cli.mjs prompt-check          # 提示词层自检
node --test deepArmor/test/*.test.mjs        # 全部测试
```

编程接口：

```js
import D from './deepArmor/index.js'
await D.diagnose({ workers: 4 })       // 只读
await D.apply()                         // 写（需授权）
D.revert({ round: 0 })                  // 回滚
D.promptLayer(assembly, { base, family }) // 提示词增强
```

## 安全边界

- 诊断全只读、全并行；写操作串行且必须过 fail-closed 授权门
- 授权链：任何无法证明完整的状态（anchor 缺失/缺字段/Hash 不符）一律不可信，级别降 0
- 回滚：备份 hash 不符即拒绝，不做半恢复
- worker 子进程清掉 `NODE_OPTIONS`/`--input-type`（手机 proot 运行时会注入），避免启动即退出
- 与 xi工具 原链路完全兼容：marker、`.dshpurge.bak`、profile 登记名均不变
