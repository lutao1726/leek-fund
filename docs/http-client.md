# 统一 HTTP 出口（httpClient）

`src/shared/httpClient.ts` 是扩展宿主访问第三方行情/资讯接口的统一出口：

```ts
import { httpGet, httpPost, httpRequest, registerHttpProvider } from '../shared/httpClient';

await httpGet(url, { provider: 'tencent', timeout: 8000, params, signal });
await httpPost(url, body, { provider: 'webhook', retry: false, maxRedirects: 0 });
```

## 行为约定

- **per-provider 并发闸门**：`registerHttpProvider({ name, concurrency, timeoutMs, retry })` 注册默认策略；未注册的 provider 使用默认值（并发 4、超时 15s、重试开启）。
- **重试**：超时（`ECONNABORTED`/`ETIMEDOUT`）与 5xx 自动重试一次；4xx 与普通网络错误不重试。
- **429**：不立即重试，设置该 provider 的 `blockedUntil`（遵守 `Retry-After`），期间后续读取直接抛出 `Rate limited`。
- **单请求覆盖**：`retry: false` 可关闭某次请求的重试（登录、Webhook、轮询类请求必须关闭，避免重复提交或放大请求）。
- **取消**：透传 `AbortSignal`；排队中的请求被取消时不会发出。
- **过期判断**：`wanted()` 在发送前与重试前检查，返回 false 时抛出 `ERR_OBSOLETE`。
- 失败不吞错：原样抛给调用方，由各业务保留自己的缓存/降级逻辑。

## 已接入的服务

| 文件 | provider | retry | 说明 |
| --- | --- | --- | --- |
| `explorer/forexService.ts` | `boc` | 默认 | 中国银行外汇页 |
| `shared/tencentStock.ts` | `tencent` | 默认 | 腾讯搜索 / 港股行情 |
| `shared/holidayHelper.ts` | `timor` | 默认 | 节假日接口 |
| `shared/xgbAuth.ts` | `xgb-auth` | `false` | 选股宝登录，失败不重放 |
| `shared/xueqiu-helper.ts` | `xueqiu` | `false` | 匿名引导 Cookie |
| `webview/jiuyangongshe-news.ts` | `jiuyangongshe` | `false` | ETag 探测与文章搜索 |
| `output/flash-news/impl/ClsFlushService.ts` | `cls` | `false` | 轮询失败由外层退避 |
| `output/flash-news/impl/XuanGuBaoFLushServices.ts` | `xuangubao` | `false` | 同上 |
| `webview/leek-center/flash-news-service.ts` | `xuangubao` | `false` | 页面双路快讯 |
| `webview/leekCenterView.ts` | `dev-server` | `false` | 仅开发模式探测 localhost:3030 |
| `webview/proxyService/proxyService.ts` | `eastmoney-proxy` | `false` | 代理 HTML/JS 改写抓取 |
| `service/webhook.ts` | `webhook` | `false` | 群机器人推送，禁止重定向 |
| `service/researchData.ts` | `research-data` | `false` | 研究日线/快讯，失败降级为缺失来源 |
| `service/stockInformation.ts` | `stock-information` | `false` | 个股资料默认传输层（可注入替换） |

## 仍直接使用 axios 的文件及原因

| 文件 | 原因 |
| --- | --- |
| `explorer/binanceService.ts` | 已自带 `requestLimit(4)`、`resilientRead` 限流与 `sharePending` 请求共享，并依赖错误响应体区分无效交易对；与 httpClient 闸门重叠，迁移需先合并两套限流设计 |
| `explorer/newsService.ts` | 已自带 `requestLimit`/`resilientRead`/`sharePending`，并有基于会话的 profile 缓存与 Cookie 切换语义 |
| `explorer/stockService.ts` | 核心行情链路：多源（新浪/东财/腾讯/期货）+ 串行队列 + 版本丢弃 + 自定义 `transformResponse` 解码，需与 `stockService` 拆分一起做并配真实冒烟 |
| `webview/fetchBridge.ts` | P0 安全桥接层：对白名单清洗后的配置做原始透传（超时钳制、取消、响应原样回传），直接调用 axios 更清晰，不应叠加业务重试 |
| `service/companyInformation.ts` | 仅 `import type { AxiosRequestConfig }`，无运行时调用 |

## 验证

```sh
npm run test:http-client   # 并发上限/FIFO、重试边界、429 退避、过期丢弃、取消、retry:false 覆盖
npm run test:ci            # 全量
```

回归脚本大量使用严格依赖 mock：给被加载模块新增 import 时，必须同步更新对应 `scripts/test-*.js` 的 mocks。
