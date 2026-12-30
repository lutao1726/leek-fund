# 安全与网络策略

本文件记录 2026-12 安全加固（P0）引入的边界规则。修改相关代码前请先阅读，避免无意中放宽限制。

## 凭据存储

| 凭据 | 存储位置 | 说明 |
| --- | --- | --- |
| AI API Key | `SecretStorage`（`leek-fund.aiConfig.apiKey`） | 旧版设置中的明文 `apiKey` 在首次激活时自动迁移并清空；进程内通过 `src/shared/aiSecrets.ts` 缓存 |
| 雪球 Cookie | `SecretStorage`（`leek-fund.xueqiuCookie`） | 同上，命令「Leek: 配置雪球 Cookie」写入安全存储 |
| 选股宝账号 | `SecretStorage`（`leek-fund.xuangubao.credentials`） | 手机号 + 密码，登录后换取 token |
| 金十 Token | `SecretStorage`（`src/shared/jin10Auth.ts`） | MCP 历史接口使用 |
| 群机器人 Webhook | `SecretStorage`（`leek-fund.webhook.<provider>`） | 地址与签名密钥 |

规则：

1. 任何密钥不得写入 `settings.json`、日志、错误消息或模型请求之外的地方。
2. AI 配置页保存时，`apiKey` 留空表示保留现有密钥；只有填写新值才替换全部密钥。
3. Webview 消息中不携带密钥；页面只能拿到 `hasApiKey` 布尔值判断是否已配置。
4. 新增任何密钥时，沿用 `src/service/aiSecretStore.ts` 的模式：激活时载入缓存、监听 `secrets.onDidChange`、失败时保留旧路径回退。

## AI Base URL 校验

`src/shared/aiEndpoint.ts` 的 `validateAiBaseUrl` 是唯一入口：

- 仅允许 `https:`；`http:` 仅允许 `localhost` / `127.0.0.1` / `[::1]`。
- 禁止 URL 携带用户名/密码。
- 所有 AI 调用点（`research`、`authorConsensus`、`reviewBook`、`webview/leek-center/ai-service`、`agentModels`）以及 AI 配置保存后端都必须先过校验。

新增 AI 调用请使用 `src/service/aiClient.ts` 的 `resolveAiConnection` / `completeAiChat`；流式场景（`agentModels`）可自建 runner，但必须复用同一校验与密钥缓存。

## Webview 网络出口（FetchBridge）

`src/shared/fetchPolicy.ts` 定义白名单，`src/webview/fetchBridge.ts` 强制执行：

- 仅允许 `proxy.finance.qq.com`、`www.iwencai.com`（当前页面实际使用），防子域与 `@` 混淆。
- 仅允许 `GET` / `POST`；只保留 `url/method/headers/params/data/responseType`。
- 丢弃 `baseURL`、`proxy`、`socketPath`、`maxRedirects`、`transformResponse` 等可改变目标的选项。
- 剥离 `Host`、`Cookie`、`Authorization`、`Origin`、`Referer`、`Content-Length` 头。

新增页面需要访问新域名时：把域名加入 `BRIDGE_ALLOWED_HOSTS`，并在 `scripts/test-security.js` 补一条用例。**不要**改为按路径前缀放行。

## 本地代理与资金大屏服务

两个本地 HTTP 服务都只服务内置 Webview：

| 服务 | 端口 | 约束 |
| --- | --- | --- |
| `src/webview/proxyService/proxyService.ts`（东财行情代理，选股风向标/资金流向等内嵌页） | 16100 起自动选择 | 仅绑定 `127.0.0.1`；仅接受无 Origin、`null`、`vscode-webview*` 或本机来源；其它来源 403；不向任意 Origin 反射 CORS 头 |
| `src/service/eastmoney.ts`（资金大屏数据，`view.le5le.com` 内嵌页订阅） | 17100 固定 | 仅 `Access-Control-Allow-Origin: https://view.le5le.com`；仅 `GET`/`OPTIONS`；数据路径固定 |

规则：不要恢复"反射任意 Origin + `Access-Control-Allow-Credentials: true`"的写法；不要删除 Origin 校验；不要把端口改为监听 `0.0.0.0`。

## Webview CSP

`src/shared/utils.ts` 的 `getTemplateFileContent` 为 `leek-center` 构建产物注入带 nonce 的 CSP：

- `script-src`：nonce + `strict-dynamic` + Webview 资源源（允许 webpack 分包）。
- `style-src`：Webview 资源源 + `unsafe-inline`（React/antd 运行时写内联样式）。
- `img-src` / `font-src`：Webview 资源源、远程 `https/http`、`data:`、`blob:`。
- `connect-src`：仅 `emdatah5.eastmoney.com`、`push2.eastmoney.com`（「牛熊风向标」页面直接 `fetch` 的两个接口）。
- `frame-src`：数据中心各内嵌页实际域名（`datapc.eastmoney.com`、`eminfo.eastmoney.com`、`quote.eastmoney.com`、`view.le5le.com`、学习站点、本地代理）。
- 其余一律 `default-src 'none'`。

入口需要注入运行时参数（`initialRoute`、`stockWindVaneUrl` 等）时，使用 `injectWebviewInlineScript`，它会复用页面已有的 nonce；直接拼 `<script>` 会被 CSP 拦截。

新增内嵌域名或页面直连接口时，同步更新 CSP 并在 `scripts/test-security.js` 补用例；若页面空白，先用开发者工具查看 CSP 拒绝日志定位缺失来源。

## 日志与脱敏

- 统一使用 `src/shared/log.ts`（`Log.info/warn/error/debug`），不要直接调用 `console.*`（`log.ts` 自身与保持零依赖的 `requestLimit.ts` 除外）。
- 级别由环境变量 `LEEK_LOG_LEVEL` 控制：`debug` / `info`（默认）/ `warn` / `error` / `silent`。
- 字符串与 Error 消息会先经过 `redactSensitive`：`token=`、`key=`、`access_token=`、`api_key=`、`cookie=`、`secret=`、`password=`、`sign=` 等查询/JSON 字段以及 `Bearer` 令牌一律替换为 `***`。
- 不要把整个响应对象、请求配置或 Cookie 直接传给日志函数；只记录来源名、状态码与已脱敏的消息。

## 验证

```sh
npm run test:security     # AI URL 校验、桥接白名单/清洗、代理 Origin 策略、密钥迁移
npm run test:ai-lifecycle # AI 取消、密钥轮换与错误脱敏
npm run test:http-client  # 统一 HTTP 出口
npm run test:ci           # 全量
```

回归脚本使用严格依赖 mock：给被加载模块新增 import 时，必须同步更新对应 `scripts/test-*.js` 的 mocks，否则会报 `Unexpected dependency`。
