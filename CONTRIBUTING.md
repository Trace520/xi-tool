# 参与开发

## 环境

dsh-go 手机 proot / Linux / macOS 均可；Node >= 22.19，零 npm 运行依赖。

## 改动前必读

- `AGENTS.md`：装 / 升 / 授权 / 重开 App 的生命周期，以及两层的心智模型。
- `DESIGN-CONSENT.md`：设计取舍与为何这么做。
- `NOTICE` + `LICENSE`：主体 AGPL-3.0，`lib/purge/**` 部分来自上游 MIT，保留署名。

## 改动规矩

1. **先复现再改**：报障先读诊断，判据类 bug 先写能失败的测试。
2. **三处一致**：`lib/` 的改动同步插件安装目录、`/root/workspace/dshgo-purge`、手机分发副本；用 md5 校验唯一。
3. **改 `lib/` 必须重建安装器**：

   ```bash
   node tools/make-installer.mjs
   node tools/verify-installer.mjs
   ```

4. **全量测试**：`npm run test:all`，必须全绿。
5. **面板 action 精确查表**：新增带后缀的 action（如 `reasoning.on.syra`）必须在 `lib/panel/actions.mjs` 的 `ACTION_IDS` 登记基类，否则点了没反应。
6. **state 白名单**：新增状态字段必须进 `lib/panel/state.mjs` 的 `writeRuntime` 白名单，否则静默丢值。

## 提交

不要求签名；提交信息说清「改了什么 / 为什么 / 怎么验证」。不要提交授权账本（`consent.jsonl` / `consent.anchor`）、state 文件或 tgz。
