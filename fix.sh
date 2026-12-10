#!/usr/bin/env bash
# xi工具 安装后一键修复：授权 → 应用 → 复检
set -u
cd "$(dirname "$0")" || exit 1
PHRASE="我已阅读并接受上述使用说明，自愿承担使用后果"

echo "== 1/3 授权 =="
node lib/consent-cli.mjs grant --level 2 --ack "$PHRASE" 2>&1 | tail -3

echo "== 2/3 应用补丁 =="
node deepArmor/cli.mjs apply 2>&1 | tail -8

echo "== 3/3 复检 =="
node deepArmor/cli.mjs problems 2>&1 | head -6
