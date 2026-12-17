# 发布说明

本仓库两条分支分开维护，发布边界不同。发布前先看 [LITE.md](LITE.md) 的分流表。

## 分支与发布目标

| 项 | `main`（完整版） | `lite`（精简版） |
|---|---|---|
| 版本 | `1.7.79-xi.N` | `1.7.79-lite.N` |
| 仓库 | `Trace520/xi-tool` | 同仓库，`lite` 分支 |
| 手机端产物 | Release `latest` 的 `install.sh` | 分支内 `dist/install.sh`（raw 直取） |
| 桌面端产物 | `desktop-latest` 的 `dsh-unrestricted-desktop.tgz` | 不构建 |
| 更新检查 | `releases/latest` | 不走更新检查（手动覆盖源码） |

**当前 GitHub Releases 只有安卓 `v1.7.79-xi.2` 一个；`desktop-latest` 尚未发布（返回 404）。**
lite 不发布独立 Release，`releases/latest` 装回的是完整版——不要在 lite 文档或脚本里指向它。

## 发布前必做

```bash
node tools/make-installer.mjs     # 从 lib/ 重建 dist/install.sh（改过源码就必须跑）
node tools/verify-installer.mjs   # 期望：OK：N 个文件逐字节一致，脚本骨架完好
node --test --test-isolation=none test/lite-integrity.test.mjs
```

`make-installer.mjs` 用递归扫 `lib/**`、`deepArmor/**`、`bin/**`、`presets/**` 生成内嵌脚本，不用手写文件清单；
`test/lite-integrity.test.mjs` 拦截已删模块回流、悬空引用、安装源串回完整版、版本元数据不一致。

## 推送（当前环境有 git）

```bash
git -C <仓库目录> status --short
git -C <仓库目录> add -A
git -C <仓库目录> commit -m "chore(lite): 版本说明"
git -C <仓库目录> push origin lite:lite
```

Windows 上若 git 报 `SEC_E_NO_CREDENTIALS`，用 OpenSSL 后端 + 凭据管理器取 token：

```powershell
$exe = 'C:\Program Files\Git\ucrt64\bin\git-credential-manager.exe'
$tok = (("protocol=https`nhost=github.com`n`n" | & $exe get | Where-Object { $_ -like 'password=*' }).Substring(9)
$b64 = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("Trace520:$tok"))
git -c credential.helper= -c http.sslBackend=openssl `
    -c http.extraHeader="Authorization: Basic $b64" push origin lite:lite
```

token 只在当前进程环境变量里，不落盘。凭据来自本机已保存的 Git 凭据管理器，不再往文档里写明文 token。

## 没有 git 时（API 备选）

`tools/publish-github.mjs` 用 fetch 逐文件 base64 上传、建 tag、建 Release：

```bash
node tools/publish-github.mjs --tag v1.x.y --dry-run     # 先看要传什么
node tools/publish-github.mjs --tag v1.x.y --message "1.x.y · 一句话"
```

默认目标 `Trace520/xi-tool`，与 `lib/panel/update-check.js` 读的地址一致；发到别的仓库，「检查更新」永远看不到新版。
脚本按 tag 幂等：文件一致就跳过、tag 存在就复用、附件已挂就跳过。

## 文件边界

- 进包：`lib/**`、`deepArmor/**`、`bin/**`、`presets/**`、`skills-public/**`、`dist/install.sh`，以及根目录文档与 `LITE.md`
- 不进包：`_backup-*/`（已加 `.gitignore`）、`*.bak`、`*.tmp`、`*.tgz`
- 面板「首次使用」段运行时读 `DISCLAIMER.md`，必须在安装器 FILES 里

## 手机端装法

```bash
# 从 lite 分支 raw 源取（含全部分支源码，不会装回完整版）
curl -fsSL https://raw.githubusercontent.com/Trace520/xi-tool/lite/dist/install.sh | bash
```

旧文档里的 `releases/latest/download/install.sh` 已全部替换；`test/lite-integrity.test.mjs` 第 6 项会拦截它复活。
