---
name: waf-cdn-bypass
description: WAF 识别与绕过、CDN 判断与源站发现：wafw00f、cdncheck、CloudFlair、编码变形与限速绕过
whenToUse: 目标套了 WAF 扫不动、扫描被拦/限速，或发现目标挂 CDN 需要找回真实源站 IP
role: recon
enabled: true
---

# WAF 识别、绕过与 CDN 源站发现

红队里**扫不动**通常不是没洞，是被 WAF 挡了或被 CDN 藏了。这一节解决两个前置问题：
识别防护 → 找绕过；确认 CDN → 找源站。找到源站后所有扫描工具直接打 IP。

## 一、先识别 WAF

```bash
# wafw00f：识别 WAF 产品（Go 实现，本机优先用它）
wafw00f https://TARGET

# cdncheck：判断 IP/域名是否属于 CDN、WAF 或云厂商（同属 ProjectDiscovery）
pd-cdncheck TARGET_IP   # 注意：ProjectDiscovery 版要用 ~/.local/bin/pd-cdncheck

# 盲识别：对目标发正常请求与恶意请求，对比响应差异
# identYwaf（stamparm）适合无明确 WAF 指纹时做盲判定
```

## 二、CDN 源站发现

```bash
# 1) 子域/历史 DNS 法：历史 A 记录里可能残留未挂 CDN 的解析
#    bypass-firewalls-by-DNS-history（vincentcox）逐个验证历史解析
python3 bypass-firewalls-by-DNS-history.py TARGET

# 2) 证书法：扫全网拿同证书域名（源站常与其它站共用证书）
#    crt.sh 被动查 + certx 批量提取
curl -sk 'https://crt.sh/?q=%25.TARGET&output=json' | jq -r '.[].name_value' | sort -u

# 3) CloudFlair：借 Censys 全网扫描数据找 Cloudflare 背后的源站
cloudflair -d TARGET -i runs/ --accept-tos

# 4) 邮件头法：注册/找回密码邮件里的真实 IP（MX、SPF、Return-Path）
#    手工：发邮件后看 Return-Path / Authentication-Results 里的源 IP
```

**判断标准**：找到的候选 IP 必须先验证——`curl -sk -H 'Host: TARGET' http://IP/`
能返回目标页面才算源站。多个候选按「返回页面相似度」排序。

## 三、WAF 绕过（扫描被拦时）

**优先级**：先降速绕过，再做编码/变形绕过，最后换工具换姿势。

```bash
# 1) 限速绕过：WAF 多数按速率/并发判定
ffuf -u https://TARGET/FUZZ -w WORDLIST -p FUZZ \
     -t 20 -rate-limit 100 -timeout 15          # 低并发低速率，慢就是快
nuclei -u https://TARGET -t TEMPLATE -rate-limit 50 -concurrency 25

# 2) 编码/大小写/注释变形：改写请求特征绕过规则匹配
#    nuclei 内置 tamper 插件：xor/base64/hex、大小写混淆、路径注释、双写
nuclei -u https://TARGET -t TEMPLATE -tamper xor_base64,lowercase,path_comment

# 3) 请求头与参数位置变形：换 UA、参数后置、分块传输
ffuf -u https://TARGET/FUZZ -w WORDLIST -H 'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64)' \
     -X GET -mc 200,301,401,403

# 4) 403 绕过：目录扫描遇到 403 时试变形路径（./、;、/./、%2e、参数追加）
ffuf -u https://TARGET/FUZZ -w WORDLIST -mc 200 -h 'X-Original-URL: /FUZZ'   # 头部改写
# 或用 dirsearch_bypass403（lemonlove7）专门处理 403
python3 dirsearch.py -u https://TARGET -w WORDLIST --bypass=403

# 5) 换协议面：HTTPS 被拦试 HTTP、换端口、走 WebSocket/API 路径
```

**绕过不是免死金牌**：每次绕过成功后，把「变形方式 + 生效请求」记进证据，
后续所有工具统一套用同一套变形参数，不要每个工具各改一套。

## 四、验证与落库

- 源站 IP：落 `redteam_asset`（category=`cdn-origin`），附验证命令与页面相似度。
- WAF 绕过：落 `redteam_finding`（category=`waf-bypass`），附绕过前后的响应对比。
- **红线**：绕过成功后恢复限速，不要拿绕过通道做大规模扫描，防止源站因资源耗尽而不可用，暴露测试行为。

## 参考

- WAF 识别：<https://github.com/EnableSecurity/wafw00f> · cdncheck：<https://github.com/projectdiscovery/cdncheck>
- 源站发现：<https://github.com/christophetd/CloudFlair> · <https://github.com/vincentcox/bypass-firewalls-by-DNS-history>
- WAF 绕过：<https://github.com/nemesida-waf/waf-bypass> · <https://github.com/khalilbijjou/wafninja>
- 403 绕过：<https://github.com/lemonlove7/dirsearch_bypass403>
