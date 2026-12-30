# Webview 瘦身与构建链评估（未执行，附方案）

结论：Webview 瘦身（antd 按需、BizCharts 精简、路由级拆包、CRA4 → Vite）属于**需要真实浏览器/VS Code 可视化回归**的改动，自动测试（`test:ui` 的 jsdom 组件测试、`test:isolated-build` 的产物校验）无法覆盖 CSP、iframe 内嵌、字体/样式加载与 Webview 资源 URI 解析，因此本轮只做评估与方案，不直接改构建链。

## 现状基线（2026-12 实测）

| 项 | 数值 |
| --- | --- |
| `template/leek-center/build` 产物 | 约 65 个文件，约 3.86 MB（JS 约 3.0 MB / 39 个 chunk，CSS 约 0.77 MB / 23 个 chunk） |
| 前端框架 | CRA 4（webpack 4）+ React 17 + TypeScript 4 + antd 4.14 + BizCharts 4 + MobX 6 + react-router-dom 5 |
| 路由 | `template-packages/leek-center/src/view/` 下 17 个顶层页面 + `data-center/` 子页面，使用 `MemoryRouter` |
| 已做的相关改动 | `webpack.config.js` Terser 改单进程（规避 Windows 下 jest-worker ENOMEM）；`getTemplateFileContent` 注入 nonce CSP |
| 外部脚本 | `public/index.html` 通过 jsDelivr 加载 `marked`、`dompurify`（运行时依赖 `window.marked/window.DOMPurify`，AIChat 使用） |

## 建议路径（按风险从低到高）

1. **路由级懒加载（已实现）**
   - `router-config.ts` 中除首屏 `MyStock` 外的顶层页面均已 `React.lazy(() => import(...))`，`App.tsx` 已包 `<Suspense>`；`data-center/index.tsx` 的 16 个子页面也全部懒加载。
   - 因此构建产物已按路由分包（build 目录约 39 个 JS chunk），此项无需再改。

2. **中等风险：antd 按需与图表按需**
   - CRA4 下用 `babel-plugin-import` 或 `@ant-design/icons` 的路径导入，避免全量 antd；BizCharts 只保留实际用到的图表类型。
   - 风险：样式副作用（less 变量、全局样式顺序）；必须人工对比主要页面视觉。

3. **较高风险：CRA4 → Vite**
   - 需处理：`process.env`/Node polyfill、`require` 动态资源、`publicPath` 与 `window.leekCenterPublicPath` 注入、`index.html` 模板替换逻辑（`formatHTMLWebviewResourcesUrl`）、`marked`/`dompurify` 改本地依赖并同步 `AIChat` 的 `window.marked/DOMPurify` 读取方式。
   - 收益：构建时间从分钟级降到秒级，产物通常减小；但涉及 CSP 与资源 URI 解析，必须在真实 VS Code Webview 中回归：韭菜中心各页、行情总览/板块/云图/异动、数据中心 iframe 页、选股风向标（本地代理 iframe）、LeekAgent、AI 配置、学习专栏、快讯面板。
   - 建议在独立分支进行，并保留现有 CRA 构建脚本作为回退。

4. **不推荐的改动**
   - 为减小体积而移除 `marked`/`dompurify` 的消毒流程（安全边界，见 `docs/security.md`）。
   - 改动 CSP 以放行更多 CDN（应尽量把依赖本地化，而不是放宽 `script-src`）。

## 验证清单（执行时使用）

```sh
npm run test:ui            # 34 个组件/页面套件
npm run build:webview      # 生产构建（需 NODE_OPTIONS='--openssl-legacy-provider --max-old-space-size=4096'）
npm run test:isolated-build
npm run package:isolated   # 生成可安装 VSIX，人工安装冒烟
```

人工冒烟时打开开发者工具查看 Console 的 CSP 拒绝与资源 404；若页面空白，优先核对 `src/shared/utils.ts` 中 `applyLeekCenterCsp` 的 `script-src/style-src/frame-src/connect-src` 白名单。
