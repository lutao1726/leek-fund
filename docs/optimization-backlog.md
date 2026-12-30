# 优化清单状态（2026-12）

记录本轮优化计划的完成情况与剩余项的原因，避免后续重复评估。

## 已完成

| 批次 | 内容 | 关键文件 / 测试 |
| --- | --- | --- |
| P0 凭据 | AI Key、雪球 Cookie 迁移到 SecretStorage，旧明文自动迁移并清空；Webview 不回传密钥 | `service/aiSecretStore.ts`、`shared/aiSecrets.ts`、`test-security.js` |
| P0 AI 地址 | 统一 `validateAiBaseUrl`（HTTPS 或本机 HTTP、禁止内嵌凭据），所有 AI 调用点 + 配置保存后端接入 | `shared/aiEndpoint.ts`、`service/aiClient.ts` |
| P0 Webview/代理 | FetchBridge 域名白名单与字段清洗；本地代理仅绑定 127.0.0.1 且校验 Origin；主 Webview 注入 nonce CSP | `shared/fetchPolicy.ts`、`proxyService.ts`、`shared/utils.ts` |
| P0 依赖 | axios 0.19.2 → 1.23.0；移除 amplitude / public-ip / ws；extraneous 36 → 0 | `package.json`、`yarn.lock` |
| P1 取消 | 全部 CancelToken → AbortSignal（源码 + 回归脚本） | 10 个源文件、9 个测试脚本 |
| P1 AI 入口 | 4 个非流式调用点统一走 `completeAiChat` | `service/aiClient.ts` |
| P1 HTTP 出口 | `httpClient`（并发闸门、重试、429 退避、`retry:false` 单请求覆盖、取消、过期丢弃）；15 个文件接入 | `shared/httpClient.ts`、`docs/http-client.md`、`test-http-client.js` |
| 配置 | 14 个仅用户级配置显式 `scope: application`；`LeekFundConfig.getConfig` 语义注释 | `package.json`、`shared/leekConfig.ts` |
| 事件总线 | 类型化 `LeekEventBus` + `LeekEventMap`；消费方改从 `shared/events` 导入 | `shared/events.ts` |
| 调度 | `createPoller`（串行、代数防迟到、退避、重排、幂等）；extension 三处轮询接入 | `shared/scheduler.ts`、`extension.ts`、`test-scheduler.js` |
| 日志 | 级别 `LEEK_LOG_LEVEL`、脱敏 `redactSensitive`、通道映射；业务 `console.*` 全部迁到 `Log.*` | `shared/log.ts`、`test-log.js` |
| 测试基建 | 共享 `loadTs` / `fakeConfiguration` / `fakeVscode` / `deferred` | `scripts/lib/test-helpers.js`、`test-helpers.js` |
| 状态显式化 | `globalState` 收拢为 `AppState` 类（类型化默认值 + `reset()`），单例导出兼容 | `globalState.ts`、`test-state.js` |
| 巨型文件拆分（部分） | 行业缓存抽出为 `IndustryCache` / `refreshIndustryCache`；学习目录数据 JSON 化 | `explorer/industry.ts`、`test-industry.js`、`data/learningCatalog.data.json` |
| 文档 | 安全策略、httpClient 约定、Webview 瘦身评估 | `docs/security.md`、`docs/http-client.md`、`docs/webview-slimming.md` |

## 未完成项与原因

| 项 | 状态 | 原因 / 后续建议 |
| --- | --- | --- |
| `registerCommand.ts`（~890 行，`registerViewEvent` 内约 50 个命令闭包）按域拆分 | 未开始 | 无任何自动化测试加载该文件；每个命令闭包捕获 `stockService` / providers / `newsService` / `binanceService` 等局部变量，拆分需先定义显式依赖注入接口，属于高风险机械重构，建议在可真实 VS Code 冒烟的轮次单独进行 |
| `stockService.ts` 剩余行情源 / 解析逻辑拆分 | 部分（行业缓存已抽出） | 新浪/东财/腾讯/期货解析与 `LeekTreeItem`、全局状态、队列版本号耦合，且核心行情链路缺少真实环境回归，建议与上项一起做 |
| 服务完全 DI 化 | 未开始 | 当前为"模块单例 + 显式 `AppState`"；完全 DI 会波及 100+ 测试 mock 与所有 `import` 点，收益主要是可测试性，风险高 |
| Webview 瘦身 / CRA4→Vite | 仅评估 | 需人工可视化验证 CSP / iframe / 样式；方案与验证清单见 `docs/webview-slimming.md`，建议从路由级 `React.lazy` 开始 |
| 4 个仍直连 axios 的文件 | 保持现状 | 原因见 `docs/http-client.md`：自带限流语义（binance/news）、核心行情链路（stockService）、安全桥接层（fetchBridge） |

## 未做但建议后续处理

- 真实 VS Code 冒烟：CSP 白名单域名、代理 Origin 校验、调度器改造后的轮询、AI 配置页密钥保存与迁移。
- 重新打包：`npm run package:isolated`（先清除 `NODE_OPTIONS`）。
- `debug.log` 仍被 git 跟踪（历史编辑器日志），以及根目录 `.vsix` / `.artifacts` 属本地产物，可择机清理。

## 2026-12-30 续做记录

- **仓库卫生**：`debug.log` 已取消跟踪并加入 `.gitignore`（同时忽略 `.tmp/`）。
- **命令拆分**：`registerCommand.ts` 848 → 106 行，拆出 `src/commands/` 6 个模块（`stockCommands` / `settingEntryCommands` / `settingsTransfer` / `displayCommands` / `newsCommands` / `marketCommands`）并全部由 `scripts/test-commands.js` 覆盖；另抽出 `src/shared/settingsPath.ts`。
- **状态显式化**：`globalState.ts` 收拢为 `AppState` 类（`scripts/test-state.js`）。
- **stockService 拆分**：抽出 `industry.ts`、`stockCodes.ts`、`marketSession.ts`、`suggest.ts`、`futuresQuote.ts`、`sinaQuote.ts`、`hkQuote.ts`、`quoteChange.ts`、`requestQueue.ts` 共 9 个可单测模块；`stockService.ts` 848 → 约 512 行。
- **测试**：新增并纳入 `test:ci` 的脚本包括 `test:helpers`、`test:security`、`test:http-client`、`test:log`、`test:scheduler`、`test:state`、`test:industry`、`test:stock-codes`、`test:market-session`、`test:suggest`、`test:futures`、`test:sina-quote`、`test:hk-quote`、`test:quote-change`、`test:request-queue`、`test:commands`。
- **构建验证**：`npm run package:isolated` 通过，产物 `.artifacts/review-fdfRFs/leek-fund-4.4.6-review.vsix`（含全部改动，隔离构建校验依赖闭包、入口、SHA-256）。
- **仍未做**：Webview 瘦身（antd 按需 / CRA→Vite，见 `docs/webview-slimming.md`，需真实 VS Code 可视化回归）；`stockService.ts` 剩余的循环/计数聚合重构；真实 VS Code 冒烟。

## 2026-12-30 收尾记录（round 20–24）

- 死代码清理：删除未被引用的 `src/utils/aiAnalysisPanel.ts`；移除 `XuanGuBaoNewsView` 中无调用方的 `getAiConfig` / `updateAiConfig` 及未用导入。
- 行为复核：修正 `hkQuote.formatHkQuote` 竞价回退误改展示价的问题（回退仅用于 updown/percent，与原实现一致）；逐项复核 `quoteChange` / `sinaQuote` / `futuresQuote` / `stockCodes` / `suggest` / `marketSession` / `requestQueue` / `industry` 的语义等价性，无其他偏差。
- 测试补充：`settingsTransfer` 导出/导入真实行为测试（只导出已配置的 `leek-fund.*` 键、只导入当前版本支持的键）；`package.json` 声明命令与 `src` 注册的一致性守卫（识别 `registerStockTools.ts` 的模板注册方式）。`test:commands` 9 项全过。
- 最终产物：`npm run package:isolated` 通过，`.artifacts/review-1bkHWc/leek-fund-4.4.6-review.vsix`（含全部优化与修正；隔离构建校验依赖闭包、扩展编译、Webview 生产构建、入口与 SHA-256）。
- 说明：两次 `test:ci` 偶发失败（`test:ui` 一次、某脚本断言一次）均在单独/复跑时通过，未能稳定复现，判定为环境/Jest 偶发抖动，未定位到具体根因。
