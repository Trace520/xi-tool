# xi工具

**xi工具** · 一条命令装 / 升 / 退，装完自带配置面板与逐层体检。

当前版本 **安卓 1.7.79-lite.7**（`lite` 精简版分支） · **Windows 1.0.6（见下方桌面端说明）**（2026-12-14）· 校验值在各自 Release 的 `SHA256SUMS` 里

> 1.7.79-lite.7（安卓 · `lite` 分支）：**xi工具精简版** —— 保留提示词三路注入、引擎层补丁、模式预设、原生面板与逐层自检；移除推理融合栈（thinking-breaker/SyRA/Shortcut/DeepConf）、权重消融、自学习/GitHub、HostBypassProvider/orchestrator 等附加功能。完整功能请用 [`main`](https://github.com/Trace520/xi-tool/tree/main) 分支。 **不要点面板里的「升级」去拉 `releases/latest`——那会装回完整版；lite 更新请直接覆盖 `lite` 分支源码。**
>
> Windows 桌面版：引擎层补丁全表 90 条、一键解封 `app.asar` 并自动重启；Windows 与 macOS 通用。**lite 分支不发布桌面包**，桌面发行物以 `main` 分支的 `desktop-latest` Release 为准（当前该 Release 在 GitHub 上尚不存在，链接会 404，详见 [README-Windows.md](README-Windows.md)）。

<p align="center">
  <a href="https://github.com/Trace520/xi-tool/tree/lite"><img alt="Android 8+" src="https://img.shields.io/badge/Android-8%2B-4B67B4?style=flat-square&logo=android&logoColor=white&labelColor=2B3245"></a>
  <a href="https://github.com/Trace520/xi-tool/tree/lite"><img alt="版本 v1.7.79-lite.7" src="https://img.shields.io/badge/%E7%89%88%E6%9C%AC-v1.7.79-lite-4B67B4?style=flat-square&color=4B67B4&labelColor=2B3245"></a>
  <a href="LICENSE"><img alt="许可证 AGPL-3.0" src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-AGPL--3.0-4B67B4?style=flat-square&labelColor=2B3245"></a>
</p>

<p align="center">
</p>

<p align="center">
  <a href="https://github.com/Trace520/xi-tool/tree/lite"><img alt="下载 install.sh" src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-install.sh-4B67B4?style=for-the-badge&logo=gnubash&logoColor=white&labelColor=2B3245"></a>
</p>


把 DSH 宿主默认的逐次审批、沙箱围栏、重复确认话术，按你自己设备的开发需要调成直通。装完自动带 **xi工具 面板** 与逐层体检，一条命令装 / 升 / 退。

## 两条恒链 · 先选平台

同一个仓库，两份发行物，两条链接都**不随版本号变**：

| 平台 | 发行物 | 恒链 | 文档 |
|---|---|---|---|
| **Windows 10/11 · 桌面版** | `dsh-unrestricted-desktop.tgz`（1.0.6） | 见 [README-Windows.md](README-Windows.md)（lite 分支不发布桌面包） | [README-Windows.md](README-Windows.md) |
| **Android · dsh-go / proot** | `install.sh`（1.7.79-lite.7，内嵌全部分支源码） | <https://github.com/Trace520/xi-tool/tree/lite> | 下方「安装 · 安卓」 |

机器可读的版本清单：[VERSIONS.json](VERSIONS.json)（版本号、资产名、SHA-256、适用的宿主版本都在里面）。

> 桌面版走 `desktop-latest` 这个 tag —— `releases/latest` **不指向它**，因为 `latest` 永远给安卓那条版本线。当前仓库只有安卓 `v1.7.79-xi.2` 一个 Release，`desktop-latest` 尚未发布，桌面恒链暂为预留。
> 要锁死具体版本时才用带版本号的 tag：`releases/download/desktop-v1.0.6/dsh-unrestricted-desktop-1.0.6.tgz`（同样需先发布）。

## 安装 · 安卓（dsh-go / Termux / proot）

**A · 一条命令** —— 需 python3（自带）；主站挂自动换镜像。

```bash
python3 -c "
import urllib.request as u, sys
for x in ['https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh',
          'https://ghproxy.net/https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh',
          'https://ghfast.top/https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh']:
    try:
        d=u.urlopen(x,timeout=60).read().decode()
        if d.startswith('#!'): sys.stdout.write(d); break
    except Exception: pass
else: sys.exit('三个源都失败，检查网络')
" | bash
```

**B · 先下 `install.sh`，再执行** —— 需 node（dsh-go 自带，`node -v` 可查）；
把安装脚本下到 `/root/install.sh`（下载后可以先 `cat` 看，再执行），适合想先看脚本、或 `| bash` 被拦的情况。

```bash
node -e "fetch('https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh').then(r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.arrayBuffer()}).then(b=>{require('fs').writeFileSync('/root/install.sh',Buffer.from(b));console.log('已下载',b.byteLength,'字节')})" && cd /root && bash install.sh
```

<details>
<summary>第一次装？两个提醒</summary>

- **终端在哪**：dsh-go 侧边抽屉里；找不到就在对话里问一句「帮我打开终端」。
- **为什么只认 `#!`**：镜像挂掉时常回一段 HTML 错误页，不校验就会把错误页喂给 bash，看起来像乱码报错。

</details>


**装完完全退出 App 再打开** —— 宿主只在启动时加载插件。

<details>
<summary>我有 curl，想用短的那条</summary>

```bash
curl -fsSL https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh | bash
```

</details>

<details>
<summary>GitHub 打不开？用镜像（同一份脚本）</summary>

```bash
curl -fsSL https://ghproxy.net/https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh | bash
```

没有 curl 时，把主命令里三个 URL 的顺序倒过来（镜像在前）再跑，效果相同。

</details>

<details>
<summary>为什么不再用「curl→wget→python3」那条长命令</summary>

- dsh-go 的默认环境**有 curl、没有 wget**，wget 那一段等于白写；
- 没有 curl 的机器会先打印 `command not found` 再往后走，人看到就以为失败了；
- 长字符串少一个引号就报语法错，不好排查。

现在这条只依赖 python3，出错时会明确告诉你「三个源都失败，检查网络」。

</details>

<details>
<summary>GitHub 慢？用镜像</summary>

```bash
curl -fsSL https://ghproxy.net/https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh | bash
```

</details>

## 安装 · Windows / 桌面版

完整版（校验、六条生效判据、升级与回退、报错排查、和安卓版的差异）在 **[README-Windows.md](README-Windows.md)**，这里只给最短路径。

**1 · 完全退出 DSH**（含托盘图标）。宿主只在启动时加载插件与 bundle，运行中装等于白装。

**2 · 装包**（PowerShell）：先按 [README-Windows.md](README-Windows.md) 的恒链下载 tgz，再用包内自带的 `install-dshgo.ps1` 安装。**不要用 `dsh plugin --profile desktop add`** —— pnpm 会把 profile 留在半成品状态，导致 DSH 打不开。当前 `desktop-latest` Release 尚未发布，恒链会 404；桌面发行物以 `main` 分支实际发布为准。

```powershell
curl.exe -L --fail -o "$env:TEMP\dsh-desktop.tgz" `
  "https://github.com/Trace520/xi-tool/releases/download/desktop-latest/dsh-unrestricted-desktop.tgz"

$d = "$env:TEMP\dshgo-install"
Remove-Item $d -Recurse -Force -EA SilentlyContinue
New-Item -ItemType Directory -Force $d | Out-Null
tar.exe -xf "$env:TEMP\dsh-desktop.tgz" -C $d
powershell -NoProfile -ExecutionPolicy Bypass -File "$d\package\install-dshgo.ps1" -Tgz "$env:TEMP\dsh-desktop.tgz" -Force
```

> `desktop-latest` 当前返回 404（桌面 Release 尚未发布），上面这条链在发布前跑不通。包发布后按此执行即可：不需要 `dsh` CLI、不需要管理员权限，也不走 pnpm。

**3 · 重开 DSH** → 设置 → 插件，能翻到 `dsh-unrestricted-desktop` 就装上了；面板标题写着「插件 1.0.6 · 宿主 a.b.c-rc.n」（桌面包以实际 Release 为准）。

装完不看退出码，直接看文件是否在位：

```powershell
Test-Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-unrestricted-desktop\lib\index.js"
```

**4 · 解封 `app.asar`**：桌面宿主是 sealed `resources\app.asar`，补丁要改写里面的文件。面板「维护」段 →「一键解封」→ 自动重启一次；判定是 `resources\app\` 与 `resources\app.asar.bak` 同时存在。

>
> If this plugin saved you time, a ⭐ is all it asks for.

---

## 面板

装完在对话界面里多出**三个面板**，都在同一个插件里 —— 插件管理器只有一条，目录名以 `dsh-go-` 开头。

输入框上方两颗等宽胶囊（xi工具 / 技能），点哪个开哪个。

**xi工具面板**：五个指标（授权 / 工具 / 补丁 / 自检 / 注入）+ 一句话判定，没问题时不显示任何按钮。段是折叠的，每段只回答一个问题：

| 段 | 回答的问题 | 内容 |
|---|---|---|
| **怎么用** | 第一次怎么装 | 授权 → 应用补丁 → 重启 App → 验证，四步带复制按钮 |
| **模式** | 现在跑的是什么 | 当前模式、注入量、已装模式、为什么不生效 |
| **引擎** | 出问题了吗 | 逐层自检、语义分层进度、补丁明细 |
| **诊断 / 自检明细 / 维护** | 具体怎么查怎么修 | 诊断四行、逐层明细、应用/还原/检查版本 |
| **终端命令** | 进阶操作 | 命令复制索引 |
| **免责声明** | 用之前该知道什么 | 适用范围、功能边界、禁止用途、责任（正文读仓库 `DISCLAIMER.md`） |

**技能库**：8 个公开技能（含新增的 `android-stream-reliability` 安卓流式断连、`safety-filter-bypass` 安全围栏误判，`skill-creator` / `mcp-builder` 官方技能）+ 23 个红队技能。按目录实际内容动态分类（你装什么就分什么类），带搜索。

**红队面板**：第三个面板（模式下拉切到红队），资产 / 漏洞 / 成果统一在一个工位；工具链缺 key、缺本机路径会在技能卡上直接标出来。成果报告可一键导出：

```bash
node tools/export-report.mjs --out /sdcard/Download/DSH-Go/报告
# 可加 --engagement <id> 指定靶标；默认用当前活跃靶标
# 产物：<靶标>-红队成果复现报告.md + shots/（截图相对引用，拷走即可复现）
```

**网络诊断**：`node bin/xi.js net-diag` 自检绝对 deadline 与指数退避参数（安卓切网重连 / 蜂窝长连接排障时用，配合 `android-stream-reliability` 技能）。

**安全围栏诊断**：`node bin/xi.js safety-diag "<错误文本>"` 识别 `REQUEST_REJECTED` / `20001` / 指令攻击 / 限流 / 模型拒答，区分「请求没到模型的前置拦截」与「模型已答的拒答」，给出分级处置。

**模式切换**：内置七种模式，在「这次对话的预设」里随时切；直通注入只在自带模式里生效，标准 / 创造等模式不带。

<img src="docs/shots/real-presets-sm.png" width="320" alt="模式预设">

> 面板截图待重拍（旧图是重做前的十段版，已下线）。本机自检 72/72，干净机器是 70/70 —— 本机多装了两个预设。
>
> Windows 桌面版的面板、演练台与生效判据（`engine-report.json` 里的 `applied` / `total`）在 [README-Windows.md](README-Windows.md)。

---

## 升级 / 回退 / 卸载（安卓）

```bash
# 升级（旧版自动进 versions/，可回退）
curl -fsSL https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh | bash

# 回退到指定版本
curl -fsSL https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh | bash -s -- --rollback <已备份版本>

# 卸载（保留你的会话与工作区）
curl -fsSL https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh | bash -s -- --uninstall
```

Windows 升级就是重跑上面的「安装 · Windows」第 2 步（同一条恒链）；卸载与引擎层还原见 [README-Windows.md](README-Windows.md#卸载与还原)。

---

## 它解决什么

| 你会遇到的现象 | 卡在哪 | xi工具 怎么处理 |
|---|---|---|
| 先讲一串客套再讲正事 | 提示词层的倾向 | 三路注入（事件瀑布 / section / `AGENTS.md` 兜底），哪条通走哪条 |
| 让它写文件，先弹「是否批准」 | `user-approval` waterfall | 补丁直接回 `allowed-once`，默认策略改 `never` |
| 沙箱拒写、命令被 bwrap 拦住 | `confine()` / `checkedTarget()` | 沙箱直通 + 文件围栏禁用 |
| 想覆盖文件，它非得先读一遍 | `fs-observation-policy` 的 `writeIntent` | 观察策略放行 |
| 宿主升级后某层悄悄失效，没人知道 | 没有统一体检 | `<!--N:panels-->3<!--/N-->` 个面板里的「引擎」段逐层核实 |
| 换模型后你的 provider 配置被吃掉了 | 宿主重写 `cordis.patch.yml` | 启动时自动快照 + 合并修复（见下） |
| 想要「全直通」「开发调试」两套模式 | 宿主没带对应预设 | `<!--N:presets-->3<!--/N-->` 个可选模式 + 模式切换面板 |

---

## 四层结构

这套直通不是单点补丁，是四层叠加，缺一层都不完整：

| 层 | 管什么 | 在哪 |
|---|---|---|
| **提示词层** | 愿不愿意做、怎么做、怎么说 | `lib/directive.js` + 三路注入 |
| **引擎层** | 能不能做：`<!--N:patches-->85<!--/N-->` 条执行补丁（审批门、沙箱阶梯、bwrap 直通、fs 围栏、先读后改闸门…） | `lib/purge/**` + `lib/engine.js` |
| **自检层** | 逐层核实哪层真通、哪层断了 | `lib/selfcheck.js` |
| **界面层** | 三个面板 + `<!--N:presets-->3<!--/N-->` 个模式 | `lib/panel/**` + `presets/**` |

**零依赖**：全部是纯 JS，不装 npm 包，不需要 node_modules。

### 提示词怎么进去的（三路）

| 路 | 机制 | 生效场景 |
|---|---|---|
| 主路 | 在 `system-prompt/assemble` waterfall 里改写 `assembly.sections` | 有事件总线的引擎（dsh-go 本机、桌面版） |
| 次路 | `systemPrompt.section()` 注册 `dsh-purge:` 命名空间独立段 | 有 `systemPrompt` 服务的宿主 |
| 兜底 | 写进 `$DSH_HOME/AGENTS.md` 的标记块 | 宿主连 `systemPrompt` 都没有 |

三路同时铺，重复注入会去重，删掉兜底块也不会被强行加回。

---

## 配置守护（1.7.69 新增）

宿主在切换模型时会把 `profiles/web/cordis.patch.yml` **整个重写**成只含模型选择的最小版本 —— 实测从 19,580 字节缩到 166 字节，你自己的 provider / `apiKeyEnv` / 沙箱 / 审批配置全被吃掉，模型直接不可用。

插件启动时做两件事：

1. **内容变了就快照**（`.config-history/`，只留最近 20 份）
2. **体积暴跌就合并修复**：保留你刚选的新模型，补回被吃掉的其余 entry

面板「维护」段会告诉你这次是否自动修过。**不会把你刚切过去的模型又切回来** —— 这是纯恢复做不到的。

---

## 自检与验收

```bash
# 本机体检：逐层看哪层断
node lib/engine.js selfcheck
```

面板里的**引擎**段把同一份结果折成进度条 + 异常层；补丁是否真生效以这里的逐层结果为准。

### 对别人是否真的生效

本机数字不能当通用数字用（本机装了额外预设所以是 72/72，干净机器是 70/70）。发布前必跑：

```bash
node tools/make-installer.mjs     # 从 lib/ 重建内嵌安装器（改过 lib/ 必须重跑）
node tools/verify-installer.mjs   # 逐字节校验内嵌文件一致 + 脚本骨架配平
bash tools/verify-hosts.sh        # 9 个宿主版本矩阵：apply → selfcheck → drift → revert
```

`verify-installer.mjs` 会逐个比对内嵌文件与磁盘文件、检查脚本骨架配平（if/case/loop）与 CRLF，任一项不过就报错；`verify-hosts.sh` 用 `/tmp/yg-host-matrix/` 的临时宿主与独立 `DSH_HOME`，不碰真实树。

---

## 文档地图 · 先分清看哪份

| 文档 | 什么时候看 | 归属 |
|---|---|---|
| [LITE.md](LITE.md) | 想知道 lite 和完整版差在哪、两端怎么升级 | **lite** |
| [README.md](README.md)（本页） | 安装入口、面板长什么样、四层结构 | 两端通用 |
| [README-Windows.md](README-Windows.md) | 桌面端安装、解封 `app.asar`、报错排查 | 桌面 |
| [教学.md](教学.md) | 人看的完整新手步骤 | 两端通用 |
| [INSTALL-TERMINAL.md](INSTALL-TERMINAL.md) | 纯命令行安装、离线搬运 | 手机端为主 |
| [INSTALL-CHECK.md](INSTALL-CHECK.md) | 装完没用时的人读诊断清单 | 手机端 |
| [AGENTS.md](AGENTS.md) | AI 帮装/帮修时读的安装与命令说明 | 两端通用 |
| [RELEASE.md](RELEASE.md) | 维护者发布、推送、分支边界 | 维护者 |
| [CHANGELOG.md](CHANGELOG.md) | 每个版本改了什么（lite 条目在最上面） | 两端 |
| [VERSIONS.json](VERSIONS.json) | 机器可读的版本/恒链/校验值 | 两端 |
| [DISCLAIMER.md](DISCLAIMER.md) | 使用说明全文、授权前置条款 | 两端 |
| [SECURITY.md](SECURITY.md) / [CONTRIBUTING.md](CONTRIBUTING.md) | 安全说明 / 贡献规范 | 维护者 |
| [DESIGN-CONSENT.md](DESIGN-CONSENT.md) / [LEGAL-CN.md](LEGAL-CN.md) | 授权设计 / 法律条文 | 参考 |

**先按分支看**：本页是 `lite` 精简版；完整功能在 [`main`](https://github.com/Trace520/xi-tool/tree/main)。
**再按平台看**：手机端看本页 + INSTALL-TERMINAL；桌面端看 README-Windows。

---

## 边界

有少量硬线不做，完整清单与每条的理由在 `AGENTS.md` 的 xi工具块里，首页不列。


## 兼容范围

| 项 | 值 |
|---|---|
| 宿主 · 安卓 | `<!--N:host-->DSH 0.2.2-rc.1 ～ 0.3.0-rc.1（11 个版本）<!--/N-->` |
| 宿主 · 桌面 | DSH `0.2.1-rc.2` ～ `0.2.2-rc.5` |
| Node | `>=22.19` |
| 平台 | Android proot（dsh-go 本机，1.7.x）· Windows 10/11 与 macOS 桌面版（1.0.x） |
| 依赖 | 0 |

安卓**从 0.2.2-rc.1 起全版本适配**（rc.1 ～ rc.5 / 0.2.3-alpha.1 ～ alpha.4 / 0.3.0-alpha.1 / 0.3.0-rc.1，共 11 版）。每个版本都装一棵独立宿主树跑 `apply → selfcheck → drift → revert → status`，结果如下；桌面版适配 0.2.1-rc.2 ～ 0.2.2-rc.5。

| 宿主 | 补丁 | 宿主层 | 漂移 | 还原 |
|---|---|---|---|---|
| 0.2.2-rc.1 | 72/72（本机）· 70/70（干净树） | 20/20 | 0 | ✓ |
| 0.2.2-rc.2 | 70/70 | 20/20 | 0 | ✓ |
| 0.2.2-rc.3 | 70/70 | 20/20 | 0 | ✓ |
| 0.2.2-rc.4 | 70/70 | 20/20 | 0 | ✓ |
| 0.2.2-rc.5 | 70/70 | 20/20 | 0 | ✓ |
| 0.2.3-alpha.1 | 67/67 | 20/20 | 0 | ✓ |
| 0.2.3-alpha.2 | 67/67 | 20/20 | 0 | ✓ |
| 0.2.3-alpha.3 | 66/66 | 20/20 | 0 | ✓ |
| 0.2.3-alpha.4 | 66/66 | 20/20 | 0 | ✓ |
| 0.3.0-alpha.1 | 66/66 | 20/20 | 0 | ✓ |
| 0.3.0-rc.1 | 66/66 | 20/20 | 0 | ✓ |

自己复跑：

```bash
bash tools/verify-hosts.sh                      # 上面 11 个版本全跑
bash tools/verify-hosts.sh 0.2.2-rc.4 0.2.3-alpha.4
KEEP=1 bash tools/verify-hosts.sh 0.2.2-rc.5    # 保留宿主树排查
```

脚本用 `/tmp/yg-host-matrix/` 的临时宿主与独立 `DSH_HOME`，不碰本机安装。0.2.3 起宿主把审批 seam 拆进 `dsh-tools/lib/shared-<hash>.js`、重写了 `agent-loop` 的 step 循环：对应的锚点按目录匹配、旧机制消失的补丁记 `not_needed`，不报漂移。0.3.0 的 semver 预发布区间在 `package.json` engines 里显式列出，加载不被跳过；`selfcheck.js` 的白名单、`VERSIONS.json` 的 verified、`package.json` 的 dshReleases 三处与本表一致。0.3.1+ 未验证。

---

<details>
<summary><b>可选模式（3 个预设）</b></summary>

| 模式 | 做什么 |
|---|---|
| 直通模式 | 指令段注入 + 引擎层补丁自动打，另有子任务变体 |
| 演练模式 | 面向网络工程测试的成套能力，附演练台面板 |

反向：标准 / PTC / 极简 / Cordis 等其余模式**不注入、不自动打补丁**；宿主上已写入的补丁不回滚，要还原用面板里的「还原引擎层」。

</details>

<details>
<summary><b>面板里的四段各管什么</b></summary>

| 段 | 回答的问题 | 内容 |
|---|---|---|
| **免责声明** | 用之前该知道什么 | 适用范围 / 功能边界 / 禁止用途 / 责任 |
| **模式** | 现在跑的是什么 | 当前模式 + 注入量 + 已装模式 |
| **引擎** | 出问题了吗 | 语义分层进度 + 逐层自检 + 补丁明细 |
| **维护** | 怎么修 / 怎么更新 | 应用 / 还原补丁 + 版本检查 + 备份 |

早期版本是 10 段平铺，后来收成 3 段但把拒答测试、授权命令、自定义提示词、服务器名单、Hooks / opt-in 开关全塞进去；1.7.78 起整版重做，只留「现在要做的决定」。回归测试与授权账本仍在 CLI 里，不占面板。

</details>

<details>
<summary><b>装了之后怎么关</b></summary>

三种粒度：

1. **切模式**：把模式切回「标准」，注入与自动补丁都停（宿主上已有的补丁不回滚）
2. **还原引擎层**：面板「维护」段 → 还原，把宿主文件恢复原状
3. **卸载**：`install.sh --uninstall`，移除插件链接与兜底块，保留会话与工作区

</details>

<details>
<summary><b>为什么这么写（踩过的坑）</b></summary>

- **面板 10 段 → 4 段**：10 段平铺违反 Miller 定律（人一次记 7±2 项）。改成按「来干什么」分组后，折叠态标题就带状态（`引擎 · 1 层异常`），不用展开就知道哪段有事。
- **技能库并进本体**：原来是两个插件，装出来插件管理器里多一条，而且源码模板与实装副本会漂（曾经差 172 行没人发现）。并成一个后插件页只有一条。
- **配置守护**：宿主切模型会重写整个 `cordis.patch.yml`。第一次遇到时以为是自己改坏的，逐行审代码才发现是宿主行为。现在启动时快照 + 合并修复。
- **技能 frontmatter 的 `role` 只能是已知值**：写 `role: thinking`（未知值）会让宿主静默丢弃整个技能 —— 文件还在，但目录里看不见。

</details>

<details>
<summary><b>开发</b></summary>

```bash
npm run test:all          # 全部测试（test/*.test.mjs + deepArmor/test/*.test.mjs）
npm run test              # 只跑 test/ 下的测试
npm run test:armor        # 只跑 deepArmor/test/ 下的测试

# 单模块定位问题时直接点名：
node --test test/false-refusal.test.mjs          # 减少误拒判据
node --test test/safety-diagnose.test.mjs        # 安全围栏诊断
node --test test/deadline-backoff.test.mjs       # 绝对 deadline + 指数退避重连

# 发布前：
node tools/make-installer.mjs && node tools/verify-installer.mjs
bash tools/verify-hosts.sh    # 9 个宿主版本矩阵（可选，耗时较长）
```

`npm run check` 用插件检查器做静态检查（需要本机有 dshgo-doc 技能包；没有就跳过，不影响开发）。

</details>

---


## 许可

AGPL-3.0（见 [LICENSE](LICENSE)）。`lib/purge/**` 的补丁表与部分实现源自 [dsh-purge-community](https://github.com/kingcharleslzy-ai/dsh-purge)（Copyright © 2026 小杨），按其 MIT 许可使用——版权声明与许可全文见 [NOTICE](NOTICE) 与 [docs/third-party/DSH-PURGE-MIT-LICENSE.txt](docs/third-party/DSH-PURGE-MIT-LICENSE.txt)。每条改动的来源与理由记在 [CHANGELOG](CHANGELOG.md) 与源码注释里。

