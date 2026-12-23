---
name: android-stream-reliability
description: 安卓端 AI 流式连接断连排查与修复：网络切换重建连接池、后台流式前台服务、蜂窝 NAT 心跳、流式 readTimeout=0、MCP/WebView/回环适配。按安卓特有的三类失效机制组织，不绑定具体网络库。
whenToUse: 安卓端 AI 流式响应卡住、切网后持续超时、后台切回前台流已断、蜂窝网络下静默断开、MCP 在 RN/Expo 连不上、WebView 里 AI API 跨域失败、localhost 端点不通。也用于定位「浏览器能连、App 连不上」的客户端连接生命周期问题。
---

# 安卓端流式连接可靠性

> 核心底线（先记这五句）：
> **网络一变就换池 · 后台流式上前台服务 · 蜂窝长连接靠 TCP Keep-Alive + 低频心跳 · 流式 readTimeout 单独置 0 · 切回前台先探活再重建。**

## 三类失效机制（安卓特有）

| 层 | 失效机制 | 现象 |
|---|---|---|
| 网络切换 | Wi-Fi↔蜂窝、断网恢复、同 Wi-Fi 换 AP → 旧 TCP 绑在失效源地址 | 连接不报错，但数据永远到不了；切网后请求持续超时约 70 秒 |
| 后台回收 | 省电模式/厂商限制清理后台进程，前台服务优先级更高 | 切出 App 后流式回复静默中断 |
| 运营商 NAT | 蜂窝 NAT 闲置 3–5 分钟切断，Wi-Fi NAT 超时更长 | WiFi 正常、蜂窝「一段时间没输出就断」 |

Node 侧 `os.networkInterfaces()` 在安卓容器里只看到 `lo`，**无法自行判断源地址存活**，必须由宿主 Android 层主动告知网络变化。

## 第一层：网络切换 → 整体换连接池

`connectionPool.evictAll()` **不够**：正在使用的死连接不会被关闭，切网后请求仍超时约 70 秒。

正确做法（OkHttp / Kotlin）：

```kotlin
val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
        // 默认网络变化：整体换客户端，旧池 evictAll，新请求一律走新池
        oldClient.connectionPool.evictAll()
        currentClient = oldClient.newBuilder()
            .connectionPool(ConnectionPool())
            .build()
    }
    // onLost 不换池：网络恢复必走 onAvailable，那里换即可
})
```

退而求其次：切网后对在用外网连接给 20 秒宽限期，期间收到任何字节就保留，一个字节没收到就主动关闭并报成**可重试错误**（不要等满默认流空闲超时）。"换池"是更彻底的连接重建策略。

## 第二层：后台流式 → 前台服务

- 把流式处理关联到**同进程的前台服务**，`startForeground()` + 低优先级常驻通知（Android 8.0+ 强制）。前台服务进程优先级远高于普通后台，不会被轻易冻结。
- 若不需要后台继续生成、只要切回前台能恢复：前台服务非必须，但**切回前台探活必须做**——检查距上次收到数据过了多久，静默超过阈值（心跳间隔 ×1.5）就判死、重建并续接缺失部分。
- 电池豁免 `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 只作辅助，谨慎使用（应用商店政策）。

## 第三层：蜂窝长连接 → Keep-Alive + 心跳 + 重连（三者配合）

1. **TCP 层**：SocketFactory 开 `SO_KEEPALIVE`，显式设 `TCP_KEEPIDLE=120` / `TCP_KEEPINTVL=30` / `TCP_KEEPCNT=5`。部分运营商屏蔽探测包，不能单独依赖。
2. **应用层心跳**：先测运营商 NAT 超时（多为 3–5 分钟），心跳设为超时的 2/3（如 5 分钟→3 分钟）。优先用服务端 SSE 的 ping 帧；不支持则发极轻量 HEAD 请求。`Connection: keep-alive` 头**无用**（那是客户端↔服务器约定，管不了运营商 NAT）。
3. **连接池**：空闲存活时间调到贴近运营商超时（如 4 分钟）只是辅助，不能替代心跳。
4. **自动重连**：`onFailure` 或流结束后用指数退避 + 抖动重连，且**续接已收到的部分，不从头重放**。

## 第四层：流式超时配置（最容易配错）

OkHttp 默认 `readTimeout=10s`；推理模型"思考"阶段事件间隔可能远超 10 秒，默认配置会在事件间隙误判超时。

```kotlin
val streamingClient = baseClient.newBuilder()
    .connectTimeout(10, TimeUnit.SECONDS)  // 保留：防止连不上无限等
    .readTimeout(0, TimeUnit.SECONDS)      // 0 = 取消读取超时，允许等下一个事件
    .build()
```

- `readTimeout(0)` 只对**确认是流式/SSE** 的请求用这个 client；普通 REST 保持有界 readTimeout，**不要全局置 0**。
- React Native 的 `OkHttpClientProvider` 默认把 connect/read/write 全设为 0 → OkHttp 从不检查退化连接，切网死连接可能无限复用。RN/Expo 项目必须显式覆盖。

## 第五层：MCP / WebView / 回环

- **MCP in RN/Expo**：标准 `StreamableHTTPClientTransport` 依赖浏览器专有 API，直接用会失败。用 RN 兼容 polyfill（如 `react-native-streamable-http` 的 `RNStreamableHTTPClientTransport`，drop-in 替换，支持 SSE + 会话管理）。
- **WebView 里的 AI API**：高版本 Android 混合内容/跨域限制严格。在 `shouldInterceptRequest` 拦截 API 请求，改用原生 OkHttp 发出，绕过 CORS/混合内容校验，同时把 API key 留在原生层不暴露给 WebView。
- **回环地址**：安卓上 `localhost`/`127.0.0.1` 指向手机自身。API 端点必须改成手机可达的局域网 IP 或反向代理；USB 调试可用 `adb reverse tcp:<port> tcp:<port>` 映射到开发机。

## 兜底切割：一步定位是网络问题还是客户端问题

用**系统浏览器**（交用户自己测）向同一 API 端点发一个最小的非流式请求（或任一能验证出口的 HTTPS 端点）：

- **浏览器也失败** → 当前移动网络出口问题（运营商 DNS / IPv4·IPv6 路由 / VPN 分流）。先切飞行模式重置网络，或关 VPN 复测。
- **浏览器成功、只有 App 失败** → 客户端连接生命周期问题：
  1. 第一层：切网后是否换了连接池？
  2. 第二层：后台流式有无前台服务 / 切前台探活？
  3. 第四层：流式请求的 readTimeout 是否误设（全局 0 或该 0 没 0）？
