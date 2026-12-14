#!/usr/bin/env bash
# xi工具 自升级：装官方新引擎，但保住 xi工具 的定制文件。
#
# 为什么不用官方 install.sh 直接升级：
#   官方 release 包里没有 bin/xi.js、教学.md、AGENTS.md、AUTO.mjs、deepArmor/ 等
#   xi工具 定制，就地替换会把这些冲掉，插件退化成原版。
# 做法：下载官方 tgz → 解到临时目录 → 把定制文件从当前目录覆盖回去 →
#       备份当前目录 → 原子替换 → 自动授权+apply → 提示重开。
#
# 用法：bash upgrade.sh              # 升级到官方最新
#       bash upgrade.sh --check      # 只看有没有新版本，不动文件
#       bash upgrade.sh <版本号>     # 升级到指定版本（如 1.7.79）
set -euo pipefail

PLUGIN_DIR="/root/.dsh/dsh-go/plugins/dsh-go-unrestricted"
BACKUP_ROOT="/root/.dsh/dsh-go/backups"
TMP_ROOT="/tmp/xi-upgrade-$$"
REPO="lingsmallcode/dshgo-purge"
PHRASE="我已阅读并接受上述使用说明，自愿承担使用后果"

# xi工具 定制：官方包没有、升级必须保留的文件/目录（相对插件根）。
CUSTOM=(
  bin/xi.js bin/xi-status.mjs
  教学.md AGENTS.md AUTO.mjs fix.sh INSTALL-CHECK.md
  lib/runtime-probe.js lib/consent-cli.mjs lib/consent.js
  DISCLAIMER.md DESIGN-CONSENT.md LEGAL-CN.md
  deepArmor
)

log() { echo "[xi升级] $*"; }
die() { echo "[xi升级] 失败：$*" >&2; exit 1; }

# 取本地版本
local_ver="$(node -e 'const p=require("/root/.dsh/dsh-go/plugins/dsh-go-unrestricted/package.json");console.log((p.version||"").split("-")[0])' 2>/dev/null || echo unknown)"
log "本地主版本：$local_ver"

# 节点 fetch 探测最新 release（proot 无 curl/wget）
fetch_json() {
  node -e '
    const url=process.argv[1];
    fetch(url,{headers:{"Accept":"application/vnd.github+json"},signal:AbortSignal.timeout(8000)})
      .then(r=>{if(!r.ok)throw new Error("HTTP "+r.status);return r.json()})
      .then(j=>process.stdout.write(JSON.stringify(j)))
      .catch(e=>{console.error(e.message);process.exit(1)})
  ' "$1"
}

if [ "${1:-}" = "--check" ]; then
  log "查询官方最新版本…"
  j="$(fetch_json "https://api.github.com/repos/$REPO/releases/latest")" || die "查不到线上版本（离线？）"
  remote="$(node -e 'const j=JSON.parse(process.argv[1]);console.log((j.tag_name||"").replace(/^v/i,""))' "$j")"
  log "官方最新：$remote ｜ 本地：$local_ver"
  if [ "$remote" = "$local_ver" ]; then log "已是最新主版本（本地另带 xi 定制后缀）"; else log "有新版本，运行 bash upgrade.sh 升级"; fi
  exit 0
fi

TARGET="${1:-}"
if [ -z "$TARGET" ]; then
  j="$(fetch_json "https://api.github.com/repos/$REPO/releases/latest")" || die "查不到线上版本（离线？可指定版本号）"
  TARGET="$(node -e 'const j=JSON.parse(process.argv[1]);console.log((j.tag_name||"").replace(/^v/i,""))' "$j")"
fi
[ -n "$TARGET" ] || die "版本号为空"
log "目标版本：$TARGET"

# 下载官方 tgz（多镜像）
TGZ="$TMP_ROOT/dsh-go-unrestricted.tgz"
mkdir -p "$TMP_ROOT"
DL_OK=0
for base in \
  "https://github.com/$REPO/releases/download/v$TARGET" \
  "https://ghproxy.net/https://github.com/$REPO/releases/download/v$TARGET" \
  "https://ghfast.top/https://github.com/$REPO/releases/download/v$TARGET"; do
  log "尝试下载：$base/dsh-go-unrestricted-$TARGET.tgz"
  if node -e '
    const fs=require("fs");const url=process.argv[1],out=process.argv[2];
    fetch(url,{signal:AbortSignal.timeout(120000)}).then(async r=>{
      if(!r.ok)throw new Error("HTTP "+r.status);
      const b=Buffer.from(await r.arrayBuffer());
      if(b.length<100000)throw new Error("包太小，可能不是真 tgz");
      fs.writeFileSync(out,b);
    }).catch(e=>{console.error(e.message);process.exit(1)})
  ' "$base/dsh-go-unrestricted-$TARGET.tgz" "$TGZ"; then DL_OK=1; break; fi
done
[ "$DL_OK" = 1 ] || die "所有镜像下载失败"

# 校验 sha256（若 release 提供 SHA256SUMS）
SUMS="$TMP_ROOT/SHA256SUMS"
if node -e '
  fetch(process.argv[1],{signal:AbortSignal.timeout(15000)}).then(async r=>{if(!r.ok)process.exit(1);require("fs").writeFileSync(process.argv[2],await r.text())}).catch(()=>process.exit(1))
' "https://github.com/$REPO/releases/download/v$TARGET/SHA256SUMS" "$SUMS" 2>/dev/null; then
  want="$(grep -E 'dsh-go-unrestricted-.*\.tgz' "$SUMS" | awk '{print $1}' | head -1 || true)"
  got="$(sha256sum "$TGZ" | awk '{print $1}')"
  if [ -n "$want" ] && [ "$want" != "$got" ]; then die "sha256 不匹配（期望 ${want:0:12}…，实际 ${got:0:12}…）"; fi
  log "sha256 校验通过"
else
  log "未取到 SHA256SUMS，跳过校验（包体大小已验）"
fi

# 解包到临时目录
EXTRACT="$TMP_ROOT/new"
mkdir -p "$EXTRACT"
tar -xzf "$TGZ" -C "$EXTRACT" || die "解包失败"
NEW_DIR="$(find "$EXTRACT" -maxdepth 1 -mindepth 1 -type d | head -1)"
[ -n "$NEW_DIR" ] || die "解包后找不到 package 目录"

# 关键安全检查：新包必须有插件入口，否则不替换
[ -f "$NEW_DIR/package.json" ] || die "新包缺 package.json，拒绝替换"

# 把 xi工具 定制从当前目录覆盖进新包
log "保留 xi工具 定制文件…"
KEPT=0
for rel in "${CUSTOM[@]}"; do
  if [ -e "$PLUGIN_DIR/$rel" ]; then
    mkdir -p "$NEW_DIR/$(dirname "$rel")"
    cp -a "$PLUGIN_DIR/$rel" "$NEW_DIR/$rel"
    KEPT=$((KEPT+1))
  fi
done
log "已保留 $KEPT 项定制"

# 把当前版本写进新包（保留 xi 后缀）
XI_SUFFIX="$(node -e 'const p=require("/root/.dsh/dsh-go/plugins/dsh-go-unrestricted/package.json");const m=(p.version||"").match(/-(xi\.[0-9]+)$/);console.log(m?m[1]:"xi.1")')"
node -e '
  const fs=require("fs");const f=process.argv[1],v=process.argv[2],suffix=process.argv[3];
  const p=JSON.parse(fs.readFileSync(f,"utf8"));p.version=v+"-"+suffix;
  fs.writeFileSync(f,JSON.stringify(p,null,2)+"\n");
' "$NEW_DIR/package.json" "$TARGET" "$XI_SUFFIX"

# 备份当前目录
mkdir -p "$BACKUP_ROOT"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$BACKUP_ROOT/dsh-go-unrestricted-$local_ver-$STAMP"
log "备份当前目录 → $BACKUP"
cp -a "$PLUGIN_DIR" "$BACKUP"

# 原子替换：先改名旧的，再把新的移到位，失败可回滚
OLD="$PLUGIN_DIR.old-$STAMP"
mv "$PLUGIN_DIR" "$OLD" || die "旧目录改名失败"
if ! mv "$NEW_DIR" "$PLUGIN_DIR"; then
  log "新目录就位失败，回滚旧目录"
  mv "$OLD" "$PLUGIN_DIR"
  die "升级失败，已回滚"
fi
log "新版本已就位"

# 自动授权 + 应用补丁（沿用安装器逻辑）
if [ -f "$PLUGIN_DIR/lib/consent-cli.mjs" ]; then
  log "自动授权 + 应用补丁"
  node "$PLUGIN_DIR/lib/consent-cli.mjs" grant --level 2 --ack "$PHRASE" 2>&1 | tail -1
  node "$PLUGIN_DIR/deepArmor/cli.mjs" apply 2>&1 | grep -E '^应用|拒绝|复检' | head -3
fi

# 清临时目录
rm -rf "$TMP_ROOT"

log "升级完成：$local_ver → $TARGET-$XI_SUFFIX"
log "备份在：$BACKUP（回滚：把备份目录改名回 dsh-go-unrestricted）"
log "请完全退出 dsh-go 再打开，让新代码生效。"
