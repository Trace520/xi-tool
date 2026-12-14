---
name: api-attack
description: API 攻击面：Swagger/OpenAPI 泄露利用、GraphQL 注入、隐藏参数发现、API 路由 fuzz
whenToUse: 目标有 REST/GraphQL/gRPC 接口，发现 Swagger 文档泄露，或需要挖接口隐藏参数与未授权数据
role: exploit
enabled: true
---

# API 攻击面（Swagger / GraphQL / 隐藏参数）

现代应用前后端分离后，**接口文档泄露**和**隐藏参数**是 Web 侧最高频的得分点：
一个 `/v2/api-docs` 就能把全站接口、参数、鉴权方式全部摊开，收益远超逐个爬页面。

## 一、Swagger / OpenAPI 文档泄露

```bash
# 常见文档路径（配合 dir-bruteforce / web-fingerprint 的结果一起试）
for p in swagger-ui.html v2/api-docs v3/api-docs swagger.json openapi.json \
         gateway/swagger-ui.html actuator/api-docs doc.html; do
  curl -sk -o /dev/null -w "%{http_code} %{size_download} $p\n" "https://TARGET/$p"
done

# 确认可用后：把文档拉下来，按接口逐个验证（不要只看不改）
curl -sk https://TARGET/v3/api-docs > runs/openapi.json
jq -r '.paths | keys[]' runs/openapi.json          # 列出全部接口路径
jq -r '.paths | to_entries[] | .key as $p | .value | to_entries[] | [$p, .value.method] | @tsv' runs/openapi.json
```

**文档存在不等于接口未鉴权**：先抽 3~5 个接口实测，命中未授权再批量展开。
用 `swagger-exp`（lijiejie）或 `swagger-hack`（jayus0821）自动爬取并逐个测试接口：

```bash
# 两个工具均为 Python，pip 安装后即可跑
swagger-exp -u https://TARGET/v2/api-docs            # 直接列出并尝试调用接口
swagger-hack -u https://TARGET/v3/api-docs           # 自动爬取全部接口逐个测试
```

## 二、隐藏参数发现

接口文档缺失时，从历史流量、JS、缓存里挖参数，再对已知参数点做隐藏参数 fuzz：

```bash
# 从 URL 和 JS 里收集已知参数名，作为模糊测试的种子
ffuf -u https://TARGET/api/endpoint -w WORDLIST -mc 200,204,401,403 \
     -p PARAM   # -p 指定一个参数名做值 fuzz

# Arjun：自动发现隐藏的 HTTP 参数（Go，快）
arjun -u https://TARGET/api/login -m POST
arjun -u https://TARGET/api/user/1 -m GET -b "Cookie: SESSION=..."

# ParamSpider：从 URL 历史/爬虫结果里收割参数名，配合 ffuf 打
python3 paramspider -d TARGET -o runs/params.txt
```

参数候选值不足时，用 `cewl` 从站点抓词或 `SecLists` 的 `Discovery/Web-Content` 目录。

## 三、GraphQL

```bash
# 1) 探测：POST 到接口点，introspection 开启时直接拿全 schema
curl -sk -X POST https://TARGET/graphql -H 'Content-Type: application/json' \
  -d '{"query":"{ __schema { queryType { fields { name args { name } } } } }"}'

# introspection 被禁时：用 clairvoyance（nikitastupin）盲猜 schema
clairvoyance -o runs/schema.json -v https://TARGET/graphql

# 2) 注入：GraphQLmap（swisskyrepo）作为脚本引擎直接跑查询
python3 graphqlmap.py -u https://TARGET/graphql -f runs/queries.txt
```

常见打法：`__typename` 枚举、批量查询越权（一个用户 ID 换另一个）、`(user:{id})` 参数污染。

## 四、gRPC 与 schema 驱动测试

```bash
# grpcurl：反射开启时直接枚举服务与方法；无反射用 proto 文件
grpcurl -plaintext TARGET:50051 list
grpcurl -plaintext -proto service.proto TARGET:50051 list

# schemathesis / RESTler：从 OpenAPI 规范自动生成用例做模糊测试（重活，先小范围）
schemathesis run runs/openapi.json --checks all --max-response-time 10000
```

## 五、验证与落库

- 每个接口的未授权访问，保留**请求原文 + 响应摘要**（截断敏感字段再入报告）。
- 命中写 `redteam_finding`：category=`api-unauth` / `api-param` / `graphql-injection`，
  evidence 附接口路径与方法，**不要**把整份 schema 原文进库（体积大，落 runs/ 文件。
- 越权类（换 ID 读到他人数据）优先于参数隐藏，先做高价值验证。

## 参考

- Swagger 利用：<https://github.com/lijiejie/swagger-exp> · <https://github.com/jayus0821/swagger-hack>
- Arjun：<https://github.com/s0md3v/Arjun> · ParamSpider：<https://github.com/DebDutta23/ParamSpider>
- GraphQLmap：<https://github.com/swisskyrepo/GraphQLmap> · clairvoyance：<https://github.com/nikitastupin/clairvoyance>
- grpcurl：<https://github.com/fullstorydev/grpcurl> · schemathesis：<https://github.com/schemathesis/schemathesis>
