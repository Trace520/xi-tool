# xi工具 · Windows 桌面版

**DSH 开发工具箱 · 桌面版** —— 和安卓那份同一个仓库，另一份发行物：包名 `dsh-unrestricted-desktop`，版本线 **1.0.x**。

> ## ⚠ 当前状态：**未发布**
>
> 本仓库目前只有安卓线一个发行版（`v1.8.8-xi.2`）。**桌面版尚无任何 Release 资产**，
> 本文档描述的安装链路（`desktop-latest` tag、`dsh-unrestricted-desktop.tgz`、
> `SHA256SUMS`）在当前仓库里**全部不可下载**（HTTP 404）。
>
> 本地也没有桌面版的构建产物。下面保留的是**构建与发布规格**，不是可执行的下载指引。
> 要真正发布桌面版，需要：① 打出 `dsh-unrestricted-desktop.tgz`（含 `install-dshgo.ps1`）
> ② 建 `desktop-latest` Release 并上传资产 ③ 回填本页与 [VERSIONS.json](VERSIONS.json) 的实际
> 体积与 SHA-256。在那之前，请只看安卓线：[README.md](README.md)。

<p align="center">
  <img alt="Windows 10/11 · macOS（未发布）" src="https://img.shields.io/badge/Windows-10%2F11%20%C2%B7%20macOS-4B67B4?style=flat-square&logo=windows11&logoColor=white&labelColor=2B3245">
  <img alt="桌面版 未发布" src="https://img.shields.io/badge/%E6%A1%8C%E9%9D%A2%E7%89%88-%E6%9C%AA%E5%8F%91%E5%B8%83-8A8F98?style=flat-square&color=8A8F98&labelColor=2B3245">
  <a href="LICENSE"><img alt="许可证 AGPL-3.0" src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-AGPL--3.0-4B67B4?style=flat-square&labelColor=2B3245"></a>
</p>

一次装完做什么：把 DSH 桌面客户端默认的逐次审批、沙箱围栏、重复确认调成直通，补上 xi工具 面板、技能库与红队演练台，并逐层自检哪一层真通。

---

## 发布规格（未发布 · 供构建时对照）

下面这些地址**在当前仓库里都还不存在**，是发布时要满足的契约；不要把它们当现成下载链接。

```
https://github.com/Trace520/xi-tool/releases/download/desktop-latest/dsh-unrestricted-desktop.tgz   # 404：未发布
```

| 项 | 发布时应满足 |
|---|---|
| Release tag | `desktop-latest` —— tag 不动、资产名不动，只换内容 |
| 资产 | `dsh-unrestricted-desktop.tgz`（含 `install-dshgo.ps1`；体积以实际构建为准） |
| SHA-256 | 发布时把实际值写进同 Release 的 `SHA256SUMS`，并同步回填本页与 `VERSIONS.json` |
| 锁死版本 | `releases/download/desktop-v<版本>/dsh-unrestricted-desktop-<版本>.tgz` |
| 机器可读清单 | [VERSIONS.json](VERSIONS.json)（桌面段当前标记 `status: unreleased`） |
| 完整文档 | 本页；安卓看 [README.md](README.md) |

> `releases/latest` **不指向桌面版** —— 它永远给安卓那条版本线（1.7.x）。桌面版发布后只认 `desktop-latest`。

---

## 前置条件

- Windows 10 / 11（x64）；macOS 同一个包可用
- DSH 桌面客户端，宿主版本 **0.2.1-rc.2 ～ 0.2.2-rc.5**
- **不需要** Node、npm、pnpm、`dsh` CLI、git —— 安装器只用 Windows 自带的 PowerShell 与 `tar.exe`，全程不联网、不碰 lockfile
- **不需要管理员权限**：写的是当前用户的 `%USERPROFILE%\.dsh`
- 装之前**完全退出 DSH**（含托盘图标）。宿主只在启动时加载插件与 bundle

---

## 安装

### 1 · 完全退出 DSH

托盘图标右键 → 退出。只关窗口不算：宿主只在启动时读 profile 与 bundle，进程还在，下次启动就会用旧清单。

### 2 · 一条命令（未发布 · 暂不可用）

桌面版本地没有构建产物，仓库里也没有 `desktop-latest` Release，**这条命令还没有可下载的目标**。
下面是发布后要挂出的命令规格，现在贴了只会 404，别用。

发布时应满足的契约：

- 直链：`https://github.com/Trace520/xi-tool/releases/download/desktop-latest/dsh-unrestricted-desktop.tgz`
- 三条线路依次试：GitHub 直链 → `ghproxy.net` 前缀 → `gh-proxy.com` 前缀
- 每路先验「体积够大 + 包内 `install-dshgo.ps1` 存在」，通过才调安装器
- 装到当前用户 `%USERPROFILE%\.dsh`，不需要管理员权限

线路抽风时也可以直接拼镜像前缀下载：

```
# 未发布：以下地址当前返回 404，仅在此记录发布后的镜像格式
https://ghproxy.net/https://github.com/Trace520/xi-tool/releases/download/desktop-latest/dsh-unrestricted-desktop.tgz
https://gh-proxy.com/https://github.com/Trace520/xi-tool/releases/download/desktop-latest/dsh-unrestricted-desktop.tgz
```

### 3 · 手动装（已有 tgz）

解压后跑安装器，把 tgz 路径传给它：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<解压目录>\package\install-dshgo.ps1" -Tgz "<tgz 完整路径>" -Force
```

其他开关：`-DryRun` 只打印计划不写盘；`-Profile <名字>` 装到别的 profile；`-Uninstall` 摘除；`-Repair` 修坏掉的 profile。

### 4 · 重开 DSH

设置 → 插件，能翻到 `dsh-unrestricted-desktop`；面板顶部显示 `插件 1.0.5`。

### 5 · 解封 `app.asar`

桌面宿主是 sealed `resources\app.asar`，补丁要改写里面的文件，必须先解包。

面板「维护」段 → **一键解封**：把 `app.asar` 解成 `resources\app\`，原归档改名 `app.asar.bak`（不挪走，Electron 仍然读得到），然后自动重启一次。

判定：`resources\app\` 与 `resources\app.asar.bak` 同时存在。解封后点「应用」，**再完全退出重启一次** —— 补丁改的是已加载模块，不重载等于没打。

### 别再用 `dsh plugin --profile desktop add`

那条路走 pnpm：读写 registry、按 lockfile 重排整个 `node_modules`。中途失败（离线 / 404 / `ERR_PNPM_IGNORED_BUILDS` / 文件被占用）会把 profile 留成半成品，而 profile 清单是宿主启动时**没有 try/catch 保护**的读路径 —— 于是「装完 DSH 打不开」。

三种能直接把 GUI 打死的情形，安装器都防住了：

| 现场 | 宿主报错原文 | 结果 |
|---|---|---|
| `package.json` 不是合法 JSON（手改漏逗号、被截断） | `Expected double-quoted property name in JSON at position …` | GUI 起不来 |
| `package.json` 带 UTF-8 BOM（记事本「另存为 UTF-8」） | `Unexpected token '﻿'` | GUI 起不来（安装器自动去掉 BOM） |
| profile 自己的 `cordis.patch.yml` YAML 语法错 | `dsh: failed to parse overlay …: YAMLException: unexpected end of the stream within a flow collection` | GUI 起不来 |

安装器写前备份 `package.json.bak-install-<时间戳>`，写后六项回读校验（JSON 合法 / bundles 含包名 / 依赖值一致 / 落地包名 / 三个关键文件在位 / patch 里 `name:` 与 `inject: always` 正确），任一不过整体回滚。

### 装完打不开了怎么办

先退出 DSH，再跑：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\dshgo-install\package\install-dshgo.ps1" -Repair -Force
```

手边没有解压目录，就先用第 2 步的下载命令把包拉下来，再加 `-Repair`。它会：清单不合法就从最近的可用 `package.json.bak*` 恢复（坏文件留 `package.json.broken-<时间戳>`）→ 去掉 `dependencies` 里「登记着、磁盘上没有」的项 → 去掉 `bundles` 里目录不存在的项（`@deepseek-ai/*` 不碰，防误删）。

---
## 确认真的生效

六条判据，全中才算完：

| 判据 | 怎么查 |
|---|---|
| 包文件落地 | `node_modules\dsh-unrestricted-desktop\lib\index.js` 存在 |
| profile 已登记 | profile 的 `package.json` 里 `dsh.profile.bundles` 含包名 |
| 设置页出现插件 | 设置 → 插件搜得到 `dsh-unrestricted-desktop` |
| 引擎报告生成 | `~\.dsh\dsh-go-unrestricted\engine-report.json` 存在 |
| 补丁真的打了 | 报告里 `applied` 等于同一份报告的 `total` |
| asar 已解封 | `resources\app\` 与 `resources\app.asar.bak` 同时存在 |

```powershell
$home = "$env:USERPROFILE\.dsh"

Test-Path "$home\profiles\desktop\node_modules\dsh-unrestricted-desktop\lib\index.js"
Select-String -Path "$home\profiles\desktop\package.json" -Pattern "dsh-unrestricted-desktop"

Test-Path "$home\dsh-go-unrestricted\engine-report.json"
$rep = Get-Content "$home\dsh-go-unrestricted\engine-report.json" -Raw | ConvertFrom-Json
"applied=$($rep.applied)  total=$($rep.total)"
```

`applied == total` 就是真打上了。宿主版本不同，能打的条数不同（rc 差异项与 opt-in 的 #18 / #19 会自动跳过），所以看这两个数的关系，不看绝对值。

面板「引擎」段显示的分层数字（提示词 25/25 · 代码 46/46 · 工具 7/7 这类）是同一份数据的另一种切法，两边对得上才算通过。

---

## 实机截图

<img src="docs/shots/real-redteam-win-sm.png" width="360" alt="Windows 演练台">

> 演练台「智能体」页 —— 并发上限 3、六个角色、靶标绑定；截图时还没绑靶标，所以是「暂无靶标」。

---

## 版本怎么查 / 怎么升级

版本号出现在三处，任选其一：

1. 面板顶部：「插件 1.0.5 · 宿主 a.b.c-rc.n」
2. `%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-unrestricted-desktop\package.json` 的 `version`
3. 设置 → 插件 里的条目

升级 = 重跑「安装」第 2 步那一条命令（同一条恒链，永远指向最新版），然后重开 DSH。安装器把旧目录改名 `*.old-<时间戳>` 留档，装坏了改名回来即可。

---

## 卸载与还原

**卸载插件**（不回滚已打的引擎补丁）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<解压目录>\package\install-dshgo.ps1" -Uninstall -Force
```

**还原引擎层**：面板「维护」段 →「还原引擎层」，它按时间戳从 `%USERPROFILE%\.dsh\dsh-go-unrestricted\engine-backup\` 把被改过的宿主文件放回去。

它**不收回 `app.asar`**（解封是可逆的手工步骤）：要彻底回到出厂状态，就把第 4 步反着做一次 —— 确认 `resources\app.asar.bak` 还在，把它改名回 `resources\app.asar`，再删掉 `resources\app\`，然后重启 DSH。

顺序建议：先还原引擎层，再卸载插件。反过来也能用，只是宿主会在一段时间里停在被改状态。

**什么会留下**：会话、工作区不动；装过的技能目录（`%USERPROFILE%\.dsh\skills\`，如果有）也不会被删。要清干净就把 `%USERPROFILE%\.dsh\dsh-go-unrestricted\` 一并删掉（里面有授权记录、演练台设置、引擎备份）。

---

## 常见报错

| 现象 | 原因 | 处理 |
|---|---|---|
| `ERR_PNPM_IGNORED_BUILDS`（只在你用旧的 `dsh plugin add` 时出现） | pnpm 忽略了某个依赖的 build 脚本 | 不算失败，用 `Test-Path` 验包文件；改用安装器就没这一步 |
| 装完 **DSH 打不开**（没窗口、进程起来又退） | profile 清单非法 JSON / 带 BOM，或 profile 的 `cordis.patch.yml` YAML 坏了 | 退出 DSH，跑 `install-dshgo.ps1 -Repair -Force` |
| 装完设置里没有插件 | DSH 没完全退出，或没重开 | 托盘图标也退出，再启动一次 |
| 面板在，但补丁「未就位」 | `app.asar` 还没解封 | 面板「维护」→ 一键解封 → 自动重启 |
| `applied < total` | 宿主版本不在适配区间，或有文件被官方更新器换掉 | 看面板「引擎」段哪一层红；必要时先还原再重装 |
| 打开面板只见「未能读取 DISCLAIMER.md」 | 装的是残缺包（早期构建） | 用恒链重下 1.0.5 |

---

## 和安卓版的差异

| 项 | 安卓 1.7.x | Windows 1.0.x |
|---|---|---|
| 发行物 | `install.sh`（Release `latest`） | `dsh-unrestricted-desktop.tgz`（Release `desktop-latest`） |
| 安装方式 | 一条命令跑安装器，自动挂 profile | 同样一条命令跑安装器（不联网、不调 pnpm） |
| 宿主形态 | Electron 打包的 dsh-go App + proot | DSH 桌面客户端 + sealed `app.asar` |
| 额外一步 | 无 | 解封 `app.asar`（面板一键） |
| 面板 | 工具箱 / 技能库 / 模式 | 同三个 + 红队演练台 |
| 回退 | `install.sh --rollback <版本>` | 重装旧 tgz，或「还原引擎层」 |
| 卸载 | `install.sh --uninstall` | `install-dshgo.ps1 -Uninstall` |

两边的引擎层补丁表同源，桌面版补的是 `app.asar` 解出来的宿主文件，安卓版补的是 App 内 `node_modules` 里的宿主包。

---

## 兼容范围

| 项 | 值 |
|---|---|
| 宿主 | DSH `0.2.1-rc.2` ～ `0.2.2-rc.5` |
| 系统 | Windows 10 / 11（x64）；macOS 同包 |
| Node | 不需要（安装器用系统 PowerShell；插件运行用宿主自带 Node） |
| 依赖 | 0（纯 JS，不装 npm 包） |

0.2.3+ 未验证，不会为新版本主动写补丁。宿主大版本升级后先看面板「引擎」，别假设它还生效。

---

## 更多

- 主 README（功能全貌、四层结构、配置守护、开发命令）：[README.md](README.md)
- 变更记录：[CHANGELOG.md](CHANGELOG.md)
- 纯终端安装（没有浏览器/传不了文件的环境）：[INSTALL-TERMINAL.md](INSTALL-TERMINAL.md)
- 版本清单（机器可读）：[VERSIONS.json](VERSIONS.json)

---

## 许可

AGPL-3.0（见 [LICENSE](LICENSE)）。`lib/purge/**` 的补丁表源自 [dsh-purge-community](https://github.com/kingcharleslzy-ai/dsh-purge)（Copyright © 2026 小杨），按其 MIT 许可使用——版权声明与许可全文见 [NOTICE](NOTICE) 与 [docs/third-party/DSH-PURGE-MIT-LICENSE.txt](docs/third-party/DSH-PURGE-MIT-LICENSE.txt)。

