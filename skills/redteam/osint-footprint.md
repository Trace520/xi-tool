---
name: osint-footprint
description: 目标信息收集：子域枚举、资产测绘（FOFA/Shodan/Censys）、邮箱与人员、泄露与指纹关联
whenToUse: 攻击面还没画出来：需要子域、IP、端口、历史资产、人员邮箱与泄露线索时
role: recon
enabled: true
---

# OSINT 与攻击面测绘

攻击面画得全，后面每一步都有目标。**被动数据优先**（不碰目标），主动探测留给
`recon-pipeline` / `web-fingerprint`。顺序：域名 → 子域 → 资产 → 人员 → 泄露。

## 一、子域枚举（被动优先）

```bash
# 1) 被动子域：多源聚合，最快最全
subfinder -d TARGET -all -recursive -o runs/subs.txt          # ProjectDiscovery
amass enum -passive -d TARGET -o runs/subs.txt                # OWASP Amass（带图形）
assetfinder --subs-only TARGET | tee -a runs/subs.txt

# 2) 证书透明日志：子域泄露最常见来源
curl -sk 'https://crt.sh/?q=%25.TARGET&output=json' | jq -r '.[].name_value' \
  | tr ' ' '\n' | grep -v '^$' | sort -u >> runs/subs.txt

# 3) 主动补充：字典爆破 + DNS 解析（DNS 工具用 dnsx）
dnsx -l runs/subs.txt -resolve -o runs/subs-resolved.txt
```

## 二、资产测绘平台

```bash
# FOFA（本仓库 fofa-recon 技能有完整语法，这里补常用组合）
# 语法：cert="TARGET" || domain="TARGET"  → 拿全部资产
# 组合：title/body 关键字 + 端口筛选 + 国家筛选

# Shodan CLI（需 API key：shodan init <key>）
shodan search 'hostname:TARGET' --fields ip_str,port,org,product -o runs/shodan.txt
shodan host TARGET_IP

# Censys CLI（需认证）
censys scanned-hosts 'TARGET' --fields location.country,services.port,services.product -o runs/censys.txt

# 把多平台结果合并去重，按 IP:端口 入库
sort -u runs/*.txt > runs/assets-all.txt
```

**筛选原则**：资产列表先砍掉 CDN/WAF 段（用 `waf-cdn-bypass` 确认），
再按「开放端口 → 存活服务 → 指纹」排序，产出攻击面清单。

## 三、人员与邮箱

```bash
# 邮箱收集（被动）：搜索引擎语法 + theHarvester
theHarvester -d TARGET -b all -l 500 -o runs/emails.txt
# 搜索语法：site:TARGET 邮箱 | "mail" | @TARGET

# 泄露库查询：邮箱/账号在历史泄露事件里的暴露情况（只查不滥用）
# 配合凭证类技能做命中核对，注意这类查询走公开数据源
```

**人员信息只做攻击面画像**（哪个部门、哪个系统、什么角色），
不延伸做人肉或骚扰；邮箱主要用于**钓鱼演练的候选池**（配合社工类场景）。

## 四、泄露与指纹关联

```bash
# 1) 源码/配置泄露：目录扫描（dir-bruteforce）+ 敏感路径
for p in .git/config .svn/entries .env backup.zip config.php.bak \
         package.json yarn.lock robots.txt sitemap.xml; do
  curl -sk -o /dev/null -w "%{http_code} %{size_download} $p\n" "https://TARGET/$p"
done

# 2) 泄露数据交叉：把子域/IP/邮箱与测绘平台结果交叉，找关联资产
#    例：泄露的 SQL 里的服务器名 → 反查 IP → 补进资产表

# 3) 指纹库：ObserverWard / FingerprintHub / EHole 对大批量资产做指纹
#    （EHole 专打重点攻击系统，见 fofa-recon / web-fingerprint）
```

## 五、产出与落库

- 每轮产出四张表：`subdomain`（域名+解析IP）、`asset`（IP:端口+指纹+平台来源）、
  `contact`（邮箱+来源）、`leak`（泄露路径+内容摘要）。
- **每个资产必须带来源**（FOFA/Shodan/DNS/泄露），来源=可复核性。
- 被动数据与主动探测分开放，主动探测结果标 `active=true`，防止混用导致误判。

## 参考

- 子域：<https://github.com/projectdiscovery/subfinder> · <https://github.com/owasp-amass/amass>
- 测绘：<https://fofa.info> · <https://shodan.io> · <https://censys.io>
- 邮箱与 OSINT：<https://github.com/laramies/theHarvester> · <https://github.com/smicallef/spiderfoot>
- 指纹：<https://github.com/EdgeSecurityTeam/Ehole> · <https://github.com/0x727/FingerprintHub>
