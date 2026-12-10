# 装完没用？按顺序跑这三条

在 proot 终端里、进入插件安装目录后执行（目录里有 `package.json`、`.dsh` 那层）。

## 第 1 步：诊断（只读，先看问题在哪）

```bash
node deepArmor/cli.mjs diagnose
```

看这三行：
- `授权: L2 可信` → 正常；若是 `L0`/`不可信` → 做第 2 步
- `补丁: applied=70` → 正常；若 `applied=0` → 做第 3 步
- `自检: x/x 层通过` → 全通过才算生效

## 第 2 步：授权（没授权 = 打补丁被拒 = 没用）

```bash
node lib/consent-cli.mjs grant --level 2 --ack "我已阅读并接受上述使用说明，自愿承担使用后果"
```

确认输出 `已记录授权：沙箱直通（级别 2）`。

## 第 3 步：应用补丁（授权后必须跑一次）

```bash
node deepArmor/cli.mjs apply
```

确认输出 `应用 · N 本次生效`。

## 第 4 步：复检

```bash
node deepArmor/cli.mjs problems
```

输出 `没有未通过的层` 或 `宿主 20/20 · 注入 1/1 · 权限 1/1 · 补丁 70/70` 即生效。

## 一键自愈（上面懒得看，直接跑这个）

```bash
bash fix.sh
```

它会自动：授权 → 应用 → 复检，并打印每一步结果。

## 还不行的话

把第 1 步 `diagnose` 的完整输出发回来，重点看 `授权`、`宿主`、`补丁`、`自检` 四行。
