// Exercise both VS Code entry points with real news subscriptions and HTTP ownership.
const fs = require('fs');
const vm = require('vm');
const ts = require('typescript');
const assert = require('assert').strict;
const axios = require('axios');
const { EventEmitter } = require('events');

function load(file, mocks, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    exports, require: id => {
      if (!(id in mocks)) throw Error('Unexpected dependency ' + id);
      return mocks[id];
    }, console: { log() {}, error() {}, warn() {} }, Date, AbortController, ...globals,
  }, { filename: file });
  return exports;
}
const flush = () => new Promise(resolve => setImmediate(resolve));
function panel() {
  const sent = [], receivers = [], disposers = [];
  return {
    visible: true, sent, reveal() {}, onDidChangeViewState() {},
    webview: {
      html: '', postMessage: data => sent.push(data),
      onDidReceiveMessage: fn => { receivers.push(fn); return { dispose() {} }; },
    },
    onDidDispose: fn => disposers.push(fn),
    receive: message => Promise.all(receivers.map(fn => fn(message))),
    close: () => { disposers.splice(0).forEach(fn => fn()); receivers.length = 0; },
  };
}
const requests = [];
const { FlashNewsService } = load('src/webview/leek-center/flash-news-service.ts', {
  '../../shared/httpClient': { httpGet: (_url, options) => new Promise(resolve => {
    requests.push({ options, resolve });
  }) },
  '../../shared/xgbAuth': { getXuanGuBaoIvankaToken: async () => null },
});
const reply = { data: { code: 20000, data: { messages: [], next_cursor: '' } } };

async function centerLifecycle() {
  const aiServices = [];
  class AiStub {
    messages = []; disposed = 0;
    constructor() { aiServices.push(this); }
    handleMessage(message) { this.messages.push(message); }
    dispose() { this.disposed++; }
  }
  const providers = [];
  class Provider {
    constructor(daemon) { this.daemon = daemon; this.stopped = false; providers.push(this); }
    destroy() { this.stopped = true; }
  }
  const Daemon = load('src/output/flash-news/FlashNewsDaemon.ts', {
    './impl/Jin10FlushService': { default: Provider },
    './impl/XuanGuBaoFLushServices': { default: Provider },
    './impl/ClsFlushService': { default: Provider }, events: { EventEmitter },
    '../../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
  }).default;
  const FlashView = load('src/webview/leek-center/flash-news-view.ts', {
    '../../output/flash-news/FlashNewsDaemon': { default: Daemon },
  }).default;
  const panels = [];
  const bus = new EventEmitter();
  const mocks = {
    './proxyService/proxyService': { startProxyServer: async () => {} },
    axios: {},
    events: { EventEmitter },
    vscode: { commands: {}, ViewColumn: { One: 1 } },
    '../globalState': { default: { isDevelopment: false, stocksRemind: {} } },
    '../shared/leekConfig': { LeekFundConfig: { getConfig: (_key, fallback) => fallback } },
    '../shared/utils': { getTemplateFileContent: () => '<html><head></head></html>', injectWebviewInlineScript: (html, script) => html.replace('</head>', `<script>${script}</script></head>`) },
    '../shared/events': { events: bus },
    '../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
    '../shared/httpClient': { httpGet: async () => ({ data: '' }) },
    './leek-center/ai-service': { AiService: AiStub },
    './leek-center/flash-news-service': { FlashNewsService },
    './leek-center/flash-news-view': { default: FlashView },
    './ReusedWebviewPanel': { default: { create: () => { const next = panel(); panels.push(next); return next; } } },
    './proxyService/proxyConfig': { getEastMoneyHost: () => 'http://localhost', getEastmoneyPort: () => 1 },
    '../service/stockGroups': { stockGroups: { read: () => ({ groups: [] }) } },
    '../service/portfolio': { portfolio: { read: () => [], snapshot: () => ({}) } },
    '../shared/watchlist': { sortQuotes: rows => rows },
    './fetchBridge': { FetchBridge: class { dispose() {} } },
    '../shared/quoteUpdates': { QuoteUpdates: class { next() { return { full: true, updates: [] }; } } },
  };
  for (const [file, name] of [
    ['presentation-service', 'registerPresentationBridge'], ['research-service', 'registerResearchService'],
    ['stock-information-service', 'registerStockInformationService'], ['author-review-service', 'registerAuthorReviewService'],
    ['author-consensus-service', 'registerAuthorConsensusService'], ['author-followup-service', 'registerAuthorFollowupService'],
    ['learning-service', 'registerLearningService'], ['agent-service', 'registerAgentBridge'],
  ]) mocks['./leek-center/' + file] = { [name]: () => {} };
  mocks['./leek-center/market-service'] = { MarketBridge: class {} };
  mocks['./leek-center/daily-summary-service'] = { DailySummaryBridge: class {} };
  const open = load('src/webview/leekCenterView.ts', mocks).default;
  await open({ stockList: [] });
  const first = panels[0];
  await first.receive({ command: 'cancelAIMessage', data: 'center-request' });
  assert.equal(aiServices[0].messages[0].data, 'center-request');
  await first.receive({ command: 'pageReady' });
  const daemon = providers[0].daemon;
  daemon.print('cached', { type: 'xgb', data: { id: 1 } });
  first.sent.length = 0;
  for (let i = 0; i < 5; i++) {
    await first.receive({ command: 'pageReady' });
    assert.equal(daemon.depServers.size, 1, 'reloading must replace the previous news subscription');
  }
  assert.equal(providers.length, 3, 'reloads must retain the existing provider connections');
  assert.equal(first.sent.filter(item => item.command === 'postFlashNews').length, 5, 'each reload replays the retained cache once');
  first.sent.length = 0;
  daemon.print('live', { type: 'xgb', data: { id: 2 } });
  assert.equal(first.sent.filter(item => item.command === 'postFlashNews').length, 1);
  void first.receive({ command: 'getNewsData' }); await flush();
  const active = requests.slice();
  first.close();
  assert.equal(aiServices[0].disposed, 1, 'center disposal also aborts its AI service');
  assert.equal(daemon.depServers.size, 0);
  assert(providers.every(provider => provider.stopped), 'closing the final subscriber stops all providers');
  assert(active.every(item => item.options.signal.aborted), 'center disposal cancels snapshot requests');
  active.forEach(item => item.resolve(reply)); await flush();
  assert.equal(first.sent.filter(item => item.command === 'newsData').length, 0);
  assert(bus.eventNames().every(name => bus.listenerCount(name) === 0), 'panel close releases global event listeners');
  await open({ stockList: [] });
  await panels[1].receive({ command: 'pageReady' });
  assert.equal(providers.length, 6);
  panels[1].close();
  console.log('PASS center reload: one subscription, cache replay, stable connections, complete close and reopen');
}

async function standaloneLifecycle() {
  const panels = [];
  const aiServices = [];
  class AiStub {
    messages = []; disposed = 0;
    constructor() { aiServices.push(this); }
    handleMessage(message) { this.messages.push(message); }
    dispose() { this.disposed++; }
  }
  const view = load('src/webview/xuangubao-news.ts', {
    vscode: { ViewColumn: { One: 1 } },
    './ReusedWebviewPanel': { default: { create: () => { const next = panel(); panels.push(next); return next; } } },
    '../shared/utils': { getTemplateFileContent: () => '<head></head>', injectWebviewInlineScript: (html, script) => html.replace('</head>', `<script>${script}</script></head>`) },
    './leek-center/flash-news-service': { FlashNewsService },
    './leek-center/ai-service': { AiService: AiStub },
    openai: { default: class {} },
    '../shared/aiKeys': {}, './jiuyangongshe-news': {}, axios: {},
    '../shared/aiEndpoint': { validateAiBaseUrl: value => typeof value === 'string' && value.trim() ? { ok: true, baseUrl: value.trim() } : { ok: false, reason: 'missing' } },
    '../service/aiSecretStore': { saveAiApiKeys: async () => false },
  }).XuanGuBaoNewsView.getInstance();
  requests.length = 0;
  view.show();
  const first = panels[0];
  await first.receive({ command: 'sendAIMessage', data: { requestId: 'standalone', content: 'prompt' } });
  await first.receive({ command: 'cancelAIMessage', data: 'standalone' });
  assert.equal(aiServices[0].messages.length, 2);
  assert.equal(aiServices[0].messages[1].command, 'cancelAIMessage');
  assert.equal(requests.length, 0, 'data starts when the frontend is ready, without a delayed duplicate refresh');
  void first.receive({ command: 'getNewsData' }); await flush();
  const html = first.webview.html;
  void first.receive({ command: 'refreshNews' }); await flush();
  assert.equal(first.webview.html, html, 'refresh preserves the current page and its tabs');
  assert.equal(requests.length, 2, 'standalone refresh uses the same request coalescing');
  first.close();
  assert.equal(aiServices[0].disposed, 1);
  assert(requests.every(item => item.options.signal.aborted));
  view.show();
  const second = panels[1];
  assert.equal(aiServices.length, 2, 'reopening creates a new AI service scope');
  requests.forEach(item => item.resolve(reply)); await flush();
  assert.equal(first.sent.length, 0);
  assert.equal(second.sent.length, 0, 'old requests cannot update a reopened panel');
  void second.receive({ command: 'getNewsData' }); await flush();
  requests.slice(2).forEach(item => item.resolve(reply)); await flush();
  assert.equal(second.sent.filter(item => item.command === 'newsData').length, 1);
  second.close();
  console.log('PASS standalone news: ready-triggered load, coalesced refresh, cancellation and isolated reopen');
}

async function timelineLifecycle() {
  const view = panel(), pending = [], timers = new Set();
  const service = { getNewsDataStrict: (id, signal) => new Promise((resolve, reject) =>
    pending.push({ id, signal, resolve, reject })) };
  const open = load('src/webview/news.ts', {
    axios: { default: axios }, '../shared/authorReview': load('src/shared/authorReview.ts', {}), vscode: { ViewColumn: { One: 1 } },
    '../globalState': { default: { newsIntervalTime: 20000 } },
    '../shared/utils': { formatDateTime: () => '10:01' },
    './ReusedWebviewPanel': { default: { create: (_, title, column, options) => {
      assert.equal(options.enableScripts, false);
      return view;
    } } },
  }, {
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  }).default;
  function tick() {
    assert.equal(timers.size, 1);
    const [fn] = timers;
    timers.delete(fn);
    void fn();
  }
  open(service, '1', 'A');
  open(service, '2', 'B');
  assert(pending[0].signal.aborted);
  assert.equal(timers.size, 0);
  const row = { id: 3, user: { id: 2, screen_name: '<b>B</b>' },
    description: '<p>正文&amp;内容</p><script>bad()</script>', source: '<iframe>' };
  pending[1].resolve([null, row]);
  await flush();
  const html = view.webview.html;
  assert(html.includes('正文&amp;内容') && html.includes('&lt;b&gt;B&lt;/b&gt;'));
  assert(!html.includes('bad()') && !html.includes('<iframe>'));
  pending[0].resolve([]);
  await flush();
  assert.equal(view.webview.html, html);
  tick();
  let writes = 0;
  Object.defineProperty(view.webview, 'html', { configurable: true, get: () => html, set: () => writes++ });
  pending[2].resolve([{ ...row, text: row.description, description: 'fallback' }]);
  await flush();
  assert.equal(writes, 0, 'unchanged full text must not reload the page');
  Object.defineProperty(view.webview, 'html', { value: html, writable: true });
  pending.splice(2, 1);
  tick();
  pending[2].reject(new Error('timeout'));
  await flush();
  assert(view.webview.html.includes('刷新失败') && view.webview.html.includes('正文&amp;内容'));
  tick();
  pending[3].resolve([]);
  await flush();
  const empty = view.webview.html;
  assert(empty.includes('暂无动态') && !empty.includes('正文&amp;内容'));
  tick();
  view.close();
  assert(pending[4].signal.aborted);
  pending[4].resolve([row]);
  await flush();
  assert.equal(view.webview.html, empty);
  assert.equal(timers.size, 0);
  console.log('PASS Xueqiu timeline lifecycle and escaped rendering');
}

(async () => { await timelineLifecycle(); await centerLifecycle(); await standaloneLifecycle(); })()
  .catch(error => { console.error(error); process.exitCode = 1; });
