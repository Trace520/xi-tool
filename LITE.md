# lite 分支说明（精简版）

本分支是 **xi工具精简版**，与 `main`（完整版）分开维护、分开发布。

## 两条分支怎么分

| | `main`（完整版） | `lite`（精简版，本分支） |
|---|---|---|
| 版本 | `1.7.79-xi.N` | `1.7.79-lite.N` |
| 推理融合栈 | 有 | **无**（thinking-breaker / SyRA / Shortcut / DeepConf / 桥接 / 自动切换 / 熔断） |
| HostBypassProvider / orchestrator | 有 | **无** |
| 权重消融 | 有 | **无** |
| 自学习 / GitHub 后端 | 有 | **无** |
| 提示词三路注入 / 引擎补丁 / 模式预设 / 面板 / 自检 / 授权 | 有 | 有（核心功能） |

## 升级边界（必读）

- `lite` **不发布独立 release tgz**，按源码覆盖安装。
- **不要点面板「升级」或跑 `xi.js upgrade` 去拉 `releases/latest`** —— 那装回的是 `main` 完整版。
- `package.json` 的 `dsh.install.tarball` 已改为 `lite` 分支源码、非 tarball 优先，正常安装不会串版；如手工指定安装包，务必确认包名/版本含 `lite`。
- `VERSIONS.json` 的 android 段指向本分支版本；`size` / `sha256` 留空表示需按源码重新打包后再算校验值。

## 两端各自的现状（逐一核对）

| | 手机端（安卓 / dsh-go） | 桌面端（Windows / macOS） |
|---|---|---|
| 本分支产物 | `dist/install.sh`（内嵌全部源码，含本页） | **不构建**；桌面发行物属 `main` 分支 |
| 安装源 | `raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh` | `desktop-latest` Release（**当前 404，尚未发布**） |
| 当前版本 | `1.7.79-lite.8`（package / VERSIONS / 文档一致） | 清单写 `1.0.6`，以实际 Release 包内 package.json 为准 |
| 升级方式 | 覆盖 lite 分支源码 / 重跑仓库内 install.sh | 重跑包内 `install-dshgo.ps1`，**不要**用 `dsh plugin add` |
| 常见坑 | 从 `releases/latest` 下载会装回完整版（已改 lite raw 源） | 上游 `desktop-latest` 已 404、npm 无此包；改用仓库内 `tools/install-desktop-local.mjs` 装成本地包（`file:D:/dsh/local-packages/...`），GUI 不再查 registry |

版本号在 README.md、README-Windows.md、VERSIONS.json、CLI fallback 四处由 `test/lite-integrity.test.mjs` 交叉校验；桌面恒链状态以 GitHub Releases 实际返回为准，文档不编造已发布版本。

## 验证

```bash
node --test --test-isolation=none test/lite-integrity.test.mjs   # 防回流 + 元数据一致性
node --test --test-isolation=none test/*.test.mjs deepArmor/test/*.test.mjs
node tools/make-installer.mjs && node tools/verify-installer.mjs # 重建并校验安装器
```

`test/lite-integrity.test.mjs` 会拦截：已删模块回流、源码悬空引用、tarball 指回完整版、版本元数据不一致。
