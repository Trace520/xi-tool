# 安全说明

## 这是什么

xi工具把 dsh-go 宿主的审批 / 沙箱 / 围栏调成直通，并向模型注入行为指令。
它本质是 fail-open 的本地开发/红队工具，**不是**生产环境的安全边界。

## 使用边界

- 仅在自己拥有或获得书面授权的设备与目标上使用。
- 生产与合规审计请用默认 DSH fail-closed 环境，不要初始化本插件。
- 红队批次由外部独立编排层管理；本插件只提供 `provider` / `orchestrator` 前置查询面。

## 授权机制

- `deepArmor.apply` 有 fail-closed 授权门（L2）；未授权或锚点版本不符会拒绝。
- 授权短语确认制：`我已阅读并接受上述使用说明，自愿承担使用后果`。
- 授权账本 `$DSH_HOME/dsh-go-unrestricted/consent.jsonl` 是哈希链，请勿手改。

## 报告问题

在本仓库开 Issue，附：宿主版本、插件版本、复现步骤、脱敏后的诊断片段。
不要贴完整的 token、API key、授权账本或含个人信息的诊断报告。

## 已知边界

- Android proot 无沙箱后端，raw socket / GPU 受限；命令按本机实际能力给。
- 宿主升级会重写 `AGENTS.md` 兜底块；插件自愈会补回，但补丁本身需重跑 `apply`。
- SyRA / Shortcut / DeepConf 的真实推理循环需外部 vLLM 接入；本插件只提供注入面与适配器纯函数。
