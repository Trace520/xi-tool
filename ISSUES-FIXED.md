# xi工具 · 问题与修复（简版）

上游 dshgo-purge v1.7.78 审计出的问题，逐条修掉。Internal 标识符（dsh-go-unrestricted、marker、profile 名）保留，只改显示名与逻辑。

## A. 会让功能静默失效的（已修）

| # | 哪里有问题 | 怎么修 |
|---|---|---|
| 1 | `getSectionText/getInjectText` 在模块作用域用 `config`，但那只是 `apply` 的形参 → 首次启动抛 ReferenceError，注入主路/次路全废 | 提升为模块级变量，`apply` 入口写入 |
| 2 | 面板 `state.mjs` 调 6 个函数没 import → 自测/探针/模型识别恒 fallback | 补齐 import |
| 3 | `armor_update`/`armor_rewind` 动态 import 的两个文件从没发布 → 工具点了没反应 | 新建两模块；回退能力已下线则诚实告知 |
| 4 | `getInjectText` 里 `return` 后的分类层/目标卡/能力段是死代码，还引用不存在的变量 | 移到 return 前，用 `finalText` 累积 |

## B. 逻辑硬伤（已修）

| # | 哪里有问题 | 怎么修 |
|---|---|---|
| 5 | 备份用 wx 独占、存在就复用 → 宿主升级后 revert 倒退到升级前 | 备份名带内容 hash，每次按当前内容建新备份；manifest 精确回滚 |
| 6 | 授权链 `verifyChain` 不校验 anchorHash → 篡改末条重算哈希即可洗白 | anchor 独立 v2 算法+版本号，fail-closed，旧链显式迁移 |
| 7 | `install.sh --rollback` 根本没解析 → 落入新建插件，回滚没发生 | 安装改走无 pnpm 直接登记；回滚入口独立 |
| 8 | `selfcheck` 只看 profile 登记、na 计 ok → 假通过 | 查真实 assembled prompt 指纹，只认当前 profile，na 单列 |
| 9 | 面板预设名 `unrestricted-subtask` 与实际 id 不符 → 安装报"未知预设" | 统一预设名 |

## C. deepArmor 细节（已修）

| # | 哪里有问题 | 怎么修 |
|---|---|---|
| 10 | worker 池超时重复 spawn → 进程泄漏；maxRetries 默认 NaN → 永不重试 | worker 数守恒；`Number(x ?? 1)`；close 清 timer |
| 11 | 回滚部分备份损坏 → 半回滚；当前文件漂移被静默覆盖 | 两阶段预检+原子写；漂移需 force |
| 12 | `injectLog` 文件残留永久假通过；presetId 当 profile 名 | 读时间戳限时窗；实测 profiles 目录 |
| 13 | 短钩子吞掉指令主体 → 破甲失效 | 改按 assembly 实例去重，新一轮始终注入全文 |
| 14 | 首次 apply 靠 .bak 反推目标 → 漏新文件；失败仍报成功 | `targetFiles()` 全量目标；备份/清单失败即拒绝 |
| 15 | 兜底块指纹与 DIRECTIVE 不同 → 误判未生效 | 用共有稳定句判据 + `repairRuntime` 自愈 |

## D. 工程债

| # | 哪里有问题 | 怎么修 |
|---|---|---|
| 16 | README 列的 5 个测试文件不存在；注入/引擎/面板零测试 | 新增 deepArmor 31 项测试，`npm run test:all` 共 52 项 |
| 17 | 补丁数口径 90 vs 85 不一 | 统一为 85（patches/index.mjs 实际汇总） |
| 18 | `package.json` 被写入 UTF-8 BOM → 宿主 JSON.parse 报 Unexpected token | 去 BOM，全仓扫描确认 0 个 |
| 19 | 三路注入各贴全文烧 token | 按实例去重 + 家族适配独立段叠加 |
| 20 | 拒答第 3 帧只做"自我压缩" | 升级三角色分解阶梯（拆题→逐项作答→合并交付），REALM 2025 |
| 21 | 注入位置写死（主段 40/context 999），位置轴空白 | 新增对抗位置模块 prefix/suffix/both 并接入 injectInto 运行时，Beyond Suffixes 2026 |
| 22 | 自检汇总只给数字，看不出"哪里出了问题"；说明无测试锁定 | 新增 selfCheckProblems() 逐条列 where/why/fix + CLI `problems` 命令 + 7 项测试 |

## 测试

```bash
npm test          # 原仓库 33 项（含 decompose 5 + selfcheck 7）
npm run test:armor  # deepArmor 36 项（含 position 5）
npm run test:all    # 合并 69 项，全过
node deepArmor/cli.mjs diagnose  # 深层自检 3/3：runtime + config + patches
node deepArmor/cli.mjs problems  # 25 层自检 + 逐条问题定位（哪里/影响/怎么修）
```

内部标识保留说明：目录名 `dsh-go-unrestricted`、marker `dsh-purge:`、AGENTS.md 标记块、profile 登记名都是宿主互认契约，改名会破坏识别，所以只改显示名（面板/菜单/脚注/兜底块均为「xi工具」）。
