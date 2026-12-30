const fs = require('fs');
const vm = require('vm');
const assert = require('assert').strict;
const ts = require('typescript');
const { EventEmitter } = require('events');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, file);
function load(file, mocks, extras = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { exports, require: id => { if (!(id in mocks)) throw new Error('Unexpected dependency ' + id); return mocks[id]; }, console, URL, Date, Buffer, setTimeout, clearTimeout, setInterval, clearInterval, ...extras }, { filename: file });
  return exports;
}
const display = require('../src/shared/presentation.ts');
const hooks = require('../src/shared/webhook.ts');
const tests = [];
const test = (name, run) => tests.push([name, run]);
const defaults = () => ({ ...display.DISPLAY_DEFAULTS, statusBarStock: ['sh600519', 'hk00700'] });
test('settings validation accepts a complete legacy-compatible form and rejects invalid values', () => {
  assert.equal(display.validatePreferences(defaults()).bossMode, false);
  assert.equal(display.validatePreferences({ ...defaults(), blameCodeLensCount: 10 }).blameCodeLensCount, 10);
  for (const fields of [{ blameRotateSeconds: 1 }, { blameCodeLensCount: 11 }, { riseColor: '#12345' }, { iconType: 'invalid' }, { bossMode: 1 }, { statusBarStock: Array(9).fill('sh600519') }, { blameAuthor: 'one\ntwo' }]) assert.throws(() => display.validatePreferences({ ...defaults(), ...fields }));
});

test('sidebar preferences persist through the presentation bridge and reject invalid switches before writing', async () => {
  const bus = new EventEmitter(); const config = {}; const writes = []; const sent = []; let receive;
  const sidebarKeys = ['sidebarStockEnabled', 'sidebarNewsEnabled', 'sidebarBinanceEnabled', 'sidebarForexEnabled', 'sidebarSettingsEnabled', 'sidebarAgentEnabled'];
  const { readPreferences, registerPresentationBridge } = load('src/webview/leek-center/presentation-service.ts', {
    '../../shared/leekConfig': { LeekFundConfig: {
      getConfig: (key, fallback) => config[key] ?? fallback,
      setConfig: async (key, value) => { config[key] = value; writes.push(key); },
    } },
    '../../shared/presentation': display, '../../shared/utils': { events: bus }, '../../shared/events': { events: bus },
    '../../service/webhook': { webhook: { status: async () => ({ enabled: false, targets: [] }) } },
    '../../shared/xgbAuth': { xuanGuBaoAccountStatus: async () => ({ configured: false }) },
    '../../shared/jin10Auth': { jin10AccountStatus: async () => ({ configured: false }) },
    '../../service/jin10Flash': {},
    '../../output/flash-news/FlashNewsDaemon': {},
  });
  for (const key of sidebarKeys) assert.equal(readPreferences()[key], true);
  registerPresentationBridge({ visible: true, webview: { onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; }, postMessage: data => sent.push(data) }, onDidDispose() {} }, { stockList: [] });
  const settings = { ...defaults(), ...Object.fromEntries(sidebarKeys.map(key => [key, false])) };
  await receive({ command: 'savePresentationSettings', data: settings });
  for (const key of sidebarKeys) { assert.equal(config['leek-fund.' + key], false); assert.equal(readPreferences()[key], false); }
  assert.equal(readPreferences().newsPanelEnabled, true);
  assert.equal(sent.find(item => item.command === 'presentationSettings').data.settings.sidebarSettingsEnabled, false);
  const before = writes.length;
  await receive({ command: 'savePresentationSettings', data: { ...settings, sidebarAgentEnabled: 'false' } });
  assert.equal(writes.length, before); assert.equal(sent.at(-1).data.success, false);
});

test('account bridge returns status only and keeps account writes separate from display settings', async () => {
  const sent = []; let receive; let account; let configured = false;
  const { registerPresentationBridge } = load('src/webview/leek-center/presentation-service.ts', {
    '../../shared/leekConfig': { LeekFundConfig: { getConfig: (_key, fallback) => fallback, setConfig: () => { throw new Error('must not write display settings'); } } },
    '../../shared/presentation': display, '../../shared/utils': { events: new EventEmitter() }, '../../shared/events': { events: new EventEmitter() },
    '../../service/webhook': { webhook: { status: async () => ({ enabled: false, targets: [] }) } },
    '../../shared/jin10Auth': { jin10AccountStatus: async () => ({ configured: false }) },
    '../../service/jin10Flash': {},
    '../../output/flash-news/FlashNewsDaemon': {},
    '../../shared/xgbAuth': {
      xuanGuBaoAccountStatus: async () => ({ configured }),
      saveXuanGuBaoAccount: async value => { account = value; configured = true; },
      clearXuanGuBaoAccount: async () => { account = undefined; configured = false; },
    },
  });
  registerPresentationBridge({ visible: true, webview: { onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; }, postMessage: data => sent.push(data) }, onDidDispose() {} }, { stockList: [] });
  await receive({ command: 'saveXuanGuBaoAccount', data: { mobile: '13800000000', password: 'test-only-password' } });
  assert.equal(account.password, 'test-only-password');
  assert.equal(sent[0].command, 'xuanGuBaoAccountStatus');
  assert.equal(sent[0].data.configured, true);
  await receive({ command: 'getPresentationSettings' });
  assert.equal(sent.at(-1).data.xuanGuBao.configured, true);
  assert(!JSON.stringify(sent).includes('test-only-password'));
  assert(!JSON.stringify(sent).includes('13800000000'));
  await receive({ command: 'clearXuanGuBaoAccount' });
  assert.equal(account, undefined);
  assert.equal(sent.at(-2).data.configured, false);
});
test('profit templates preserve zero values and separate currency identity', () => {
  assert.equal(display.renderProfitLabel('${currency} ${profit} / ${todayProfit}', { currency: 'HKD', profit: 0, todayProfit: -10.123, marketValue: 5, cost: 5 }), 'HKD 0.00 / -10.12');
});
test('Jin10 saves the token separately from testing the connection and returns only safe status', async () => {
  const sent = [];
  const checked = [];
  const published = [];
  const secrets = new Map();
  let receive;
  const auth = load('src/shared/jin10Auth.ts', {
    '../globalState': { default: { context: { secrets: {
      get: async key => secrets.get(key),
      store: async (key, value) => secrets.set(key, value),
      delete: async key => secrets.delete(key),
    } } } },
  });
  const { registerPresentationBridge } = load('src/webview/leek-center/presentation-service.ts', {
    '../../shared/leekConfig': { LeekFundConfig: { getConfig: (_key, fallback) => fallback } },
    '../../shared/presentation': display,
    '../../shared/utils': { events: new EventEmitter() }, '../../shared/events': { events: new EventEmitter() },
    '../../service/webhook': { webhook: { status: async () => ({ enabled: false, targets: [] }) } },
    '../../shared/xgbAuth': { xuanGuBaoAccountStatus: async () => ({ configured: false }) },
    '../../shared/jin10Auth': auth,
    '../../output/flash-news/FlashNewsDaemon': { default: { publishJin10History: items => published.push(...items) } },
    '../../service/jin10Flash': { listJin10Flash: async token => {
      checked.push(token);
      if (checked.length === 1) throw new Error('金十调用 list_flash 失败（MCP -32602）');
      return [{ id: '123' }];
    } },
  });
  registerPresentationBridge({ visible: true, webview: {
    onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; },
    postMessage: data => sent.push(data),
  }, onDidDispose() {} }, { stockList: [] });
  await receive({ command: 'saveJin10Token', data: { token: '  test-only-token  ' } });
  assert.deepEqual(checked, []);
  await receive({ command: 'testJin10Connection' });
  assert.deepEqual(checked, ['test-only-token']);
  assert.match(sent.at(-1).data.error, /MCP -32602/);
  assert.equal(await auth.getJin10Token(), 'test-only-token');
  await receive({ command: 'getPresentationSettings' });
  assert.equal(sent.at(-1).data.jin10.configured, true);
  await receive({ command: 'testJin10Connection' });
  assert.equal(sent.at(-1).data.count, 1);
  assert.deepEqual(published, [{ id: '123' }]);
  await receive({ command: 'clearJin10Token' });
  assert.equal(await auth.getJin10Token(), undefined);
  assert.equal(sent.at(-2).data.configured, false);
  assert(!JSON.stringify(sent).includes('test-only-token'));
});

test('Jin10 history negotiates an MCP session and decodes the list_flash SSE response', async () => {
  const calls = [];
  const cleanup = [];
  const { listJin10Flash } = load('src/service/jin10Flash.ts', {
    '../shared/presentation': display,
  }, {
    AbortSignal,
    TextDecoder,
    fetch: async (url, options) => {
      if (options.method === 'DELETE') {
        cleanup.push([url, options.headers]);
        return new Response(null, { status: 204 });
      }
      const request = JSON.parse(options.body);
      calls.push({ url, request, headers: { ...options.headers }, redirect: options.redirect });
      if (request.method === 'initialize') return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }),
        { headers: { 'mcp-session-id': 'test-session', 'content-type': 'application/json' } },
      );
      if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
      const result = { content: [{ type: 'text', text: JSON.stringify({ status: 200, data: { items: [
        { id: '20261111123456000000', title: '', content: '<b>市场快讯</b>', time: '2026-11-11T12:34:56+08:00' },
        { id: 'broken', content: '无效数据' },
      ] } }) }] };
      const encoder = new TextEncoder();
      const event = 'id: 1\r\ndata:\r\n\r\nevent: message\r\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: 2, result }) + '\r\n\r\n';
      return new Response(new ReadableStream({
        start(controller) {
          const bytes = encoder.encode(event);
          const split = bytes.indexOf(0xe5) + 1;
          controller.enqueue(bytes.slice(0, split));
          controller.enqueue(bytes.slice(split));
          // A server may leave the SSE stream open after sending the response.
        },
      }), { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const items = await listJin10Flash('test-only-token');
  assert.deepEqual(calls.map(item => item.request.method), ['initialize', 'notifications/initialized', 'tools/call']);
  assert(calls.every(call => call.url === 'https://mcp.jin10.com/mcp' && call.redirect === 'error'));
  assert.equal(calls[2].request.params.name, 'list_flash');
  assert.deepEqual(calls[2].request.params.arguments, {});
  assert.equal(calls[0].request.params.protocolVersion, '2025-11-25');
  assert.equal(calls[2].headers.Authorization, 'Bearer test-only-token');
  assert.equal(calls[2].headers['Mcp-Session-Id'], 'test-session');
  assert.equal(items.length, 1);
  assert.equal(items[0].id, '20261111123456000000');
  assert.equal(items[0].content, '市场快讯');
  assert.equal(items[0].time, Date.parse('2026-11-11T04:34:56Z'));
  assert.equal(cleanup.length, 1);
});
test('news keeps plain text, a stable vendor ID and a source-defined timestamp', () => {
  const item = display.normalizeNews('<b>重要</b>&amp;消息', { type: 'jin10', time: 123, data: { id: 42, important: 1 } });
  assert.equal(item.text, '重要&消息'); assert.equal(item.id, 'jin10:42'); assert.equal(item.time, 123); assert.equal(item.important, true);
  assert.equal(display.normalizeNews('bad', { type: 'other' }), undefined);
});
test('CLS deduplicates telegraphs and gives each polling request an independent cancellation lifetime', async () => {
  const pending = [];
  const published = [];
  const cancelled = [];
  const fetches = [];
  const rows = [
    { id: 32, ctime: 1700000001, content: '<b>电报正文</b>' },
    { id: 31, ctime: 1700000000, title: '市场快讯', content: '消息内容' },
    { id: 33, content: '缺少发布时间' },
  ];
  let response = () => Promise.resolve({ data: { errno: 0, data: { roll_data: rows } } });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const { default: ClsFlushService } = load('src/output/flash-news/impl/ClsFlushService.ts', {
    '../../../shared/httpClient': { httpGet: (_url, options) => {
      fetches.push(options);
      options.signal?.addEventListener('abort', () => cancelled.push(options.signal), { once: true });
      return response();
    } },
    '../../../shared/presentation': display,
    '../../../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
    '../../../shared/utils': { formatDateTime: date => date.toISOString() },
    '../NewsFlushServiceAbstractClass': require('../src/output/flash-news/NewsFlushServiceAbstractClass.ts'),
  }, {
    AbortController,
    setTimeout: run => { pending.push(run); return run; },
    clearTimeout: run => { const index = pending.indexOf(run); if (index >= 0) pending.splice(index, 1); },
  });
  const service = new ClsFlushService({ print: (content, source) => published.push(display.normalizeNews(content, source)) });
  await flush();
  assert.ok(fetches[0].signal instanceof AbortSignal);
  assert.deepEqual(published.map(item => item.id), ['cls:31', 'cls:32']);
  assert.equal(published[1].time, 1700000001000);
  assert.match(published[1].text, /电报正文\nhttps:\/\/www\.cls\.cn\/detail\/32/);
  pending.shift()();
  await flush();
  assert.equal(published.length, 2);
  assert.notEqual(fetches[0].signal, fetches[1].signal, 'polling does not accumulate cancellation handlers on a shared signal');
  const obsoletePoll = pending[0];
  service.destroy();
  assert.equal(cancelled.length, 0, 'completed requests are released before destruction');
  assert.equal(pending.length, 0);
  obsoletePoll();
  await flush();
  assert.equal(fetches.length, 2, 'a stale timer cannot restart a destroyed poller');

  let complete;
  response = () => new Promise(resolve => { complete = resolve; });
  const active = new ClsFlushService({ print: (content, source) => published.push(display.normalizeNews(content, source)) });
  assert.equal(fetches.length, 3);
  assert.notEqual(fetches[2].signal, fetches[1].signal);
  active.destroy();
  active.destroy();
  assert.deepEqual(cancelled, [fetches[2].signal], 'destruction cancels the in-flight request once');
  complete({ data: { errno: 0, data: { roll_data: [{ id: 34, ctime: 1700000002, content: 'late' }] } } });
  await flush();
  assert.equal(published.length, 2, 'late responses cannot publish after destruction');
  assert.equal(pending.length, 0);
});
const wecom = { provider: 'wecom', url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private-token' };
const ding = { provider: 'dingtalk', url: 'https://oapi.dingtalk.com/robot/send?access_token=private-token', secret: 'secret' };
const feishu = { provider: 'feishu', url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-bot', secret: 'secret' };
test('robot endpoints reject wrong providers, embedded credentials and lookalike hosts', () => {
  for (const target of [{ ...wecom, url: wecom.url.replace('https:', 'http:') }, { ...wecom, url: wecom.url.replace('qyapi.weixin.qq.com', 'qyapi.weixin.qq.com.evil.test') }, { ...ding, provider: 'wecom' }, { ...feishu, url: 'https://user:pass@open.feishu.cn/open-apis/bot/v2/hook/id' }]) assert.throws(() => hooks.validateWebhook(target));
});
test('DingTalk and Feishu signatures match fixed timestamp vectors and their distinct envelopes', () => {
  const request = hooks.buildWebhook(ding, 'LeekFund 测试', 1700000000000);
  const url = new URL(request.url);
  assert.equal(url.searchParams.get('timestamp'), '1700000000000');
  assert.equal(url.searchParams.get('sign'), 'OuzzJR5+xZ4/EYwqtNt6sMYZQMTa/HEGvc9miJe7XzY=');
  assert.equal(request.body.msgtype, 'text'); assert.equal(request.body.text.content, 'LeekFund 测试');
  const lark = hooks.buildWebhook(feishu, 'LeekFund 测试', 1700000000000);
  assert.equal(lark.body.timestamp, '1700000000'); assert.equal(lark.body.sign, 'fiWS2+gh28DOydAv7hzONH/mDn9+b1Y4Y5ivXWXy8vA=');
  assert.equal(lark.body.content.text, 'LeekFund 测试');
});
test('HTTP success without a successful provider response is not treated as delivery', () => {
  assert.equal(hooks.webhookSucceeded('wecom', { errcode: 0 }), true);
  assert.equal(hooks.webhookSucceeded('dingtalk', { errcode: 310000 }), false);
  assert.equal(hooks.webhookSucceeded('feishu', { code: 19021, StatusCode: 0 }), false);
  assert.equal(hooks.webhookSucceeded('feishu', {}), false);
});
function sender() {
  const config = { enabled: false }; const secrets = new Map(); const calls = []; const warnings = [];
  let reply = () => Promise.resolve({ data: { errcode: 0, code: 0 } });
  const axios = { post: (...args) => { calls.push(args); return reply(...args); } };
  const { WebhookService } = load('src/service/webhook.ts', { '../shared/httpClient': { httpPost: (...args) => axios.post(...args) }, vscode: { window: { showWarningMessage: text => warnings.push(text) } }, '../shared/leekConfig': { LeekFundConfig: { getConfig: () => config.enabled } }, '../shared/webhook': hooks }, { AbortController });
  const service = new WebhookService(0);
  service.initialize({ secrets: { get: async key => secrets.get(key), store: async (key, value) => secrets.set(key, value), delete: async key => secrets.delete(key) } });
  return { service, config, calls, warnings, secrets, reply: value => { reply = value; } };
}
test('robot credentials are stored separately, never returned in settings, and saving does not enable sending', async () => {
  const f = sender(); await f.service.save(wecom); await f.service.notify('a', 'price');
  assert.equal(f.calls.length, 0); assert.equal(f.secrets.size, 1);
  const status = JSON.stringify(await f.service.status());
  assert.equal(status.includes('private-token'), false); assert.equal(status.includes('configured'), true);
});
test('the sender deduplicates a price alert across all configured providers', async () => {
  const f = sender(); await f.service.save(wecom); await f.service.save(feishu); f.config.enabled = true;
  await Promise.all([f.service.notify('sh600519', 'price'), f.service.notify('sh600519', 'price')]);
  assert.equal(f.calls.length, 2); assert.equal(f.calls[0][2].maxRedirects, 0);
  f.service.dispose(); await f.service.notify('other', 'price'); assert.equal(f.calls.length, 2);
});
test('failed deliveries report only a generic failure and do not expose credentials', async () => {
  const f = sender(); await f.service.save(ding); f.config.enabled = true;
  f.reply(() => Promise.reject(new Error('private-token secret')));
  await f.service.notify('a', 'price');
  assert.equal(f.warnings.length, 1); assert.equal(f.warnings[0].includes('private-token'), false); assert.equal(f.warnings[0].includes('secret'), false);
});
test('disabling delivery while a request is pending prevents queued notifications', async () => {
  const f = sender(); await f.service.save(wecom); f.config.enabled = true;
  let release; f.reply(() => new Promise(resolve => { release = resolve; }));
  const first = f.service.notify('a', 'price');
  while (!release) await Promise.resolve();
  const second = f.service.notify('b', 'price'); f.config.enabled = false;
  release({ data: { errcode: 0 } }); await Promise.all([first, second]); assert.equal(f.calls.length, 1);
});

function newsFixture() {
  const bus = new EventEmitter(); let enabled = true; let consumer; let releases = 0;
  const disposables = []; const listeners = {}; const sent = [];
  const view = { visible: true, webview: { html: '', options: {}, onDidReceiveMessage: fn => { listeners.message = fn; return { dispose() {} }; }, postMessage: value => sent.push(value) }, onDidChangeVisibility: fn => { listeners.visible = fn; return { dispose() {} }; }, onDidDispose: fn => { listeners.dispose = fn; return { dispose() {} }; } };
  const { NewsPanel } = load('src/webview/newsPanel.ts', { crypto: require('crypto'), '../output/flash-news/FlashNewsDaemon': { default: { registerServer: value => { consumer = value; return () => { releases++; }; } } }, '../shared/leekConfig': { LeekFundConfig: { getConfig: () => enabled } }, '../shared/presentation': display, '../shared/utils': { events: bus }, '../shared/events': { events: bus } }, { setTimeout: () => 1, clearTimeout() {} });
  const panel = new NewsPanel(); panel.resolveWebviewView(view);
  return { panel, view, sent, bus, push: (content, source) => consumer.print(content, source), message: data => listeners.message({ command: 'newsPanel', data }), visibility: value => { view.visible = value; listeners.visible(); }, releases: () => releases, disable: () => { enabled = false; bus.emit('onDidChangeConfiguration'); } };
}
test('news panel deduplicates, filters and detaches the shared stream when hidden', () => {
  const f = newsFixture();
  f.push('<b>headline</b>', { type: 'jin10', time: 123, data: { id: 1, important: 1 } });
  f.push('headline', { type: 'jin10', time: 123, data: { id: 1, important: 1 } });
  f.push('other', { type: 'xgb', time: 124, data: { id: 2 } });
  f.message({ action: 'filter', source: 'jin10', important: true });
  assert.equal(f.sent.at(-1).data.entries.length, 1); assert.equal(f.sent.at(-1).data.entries[0].text, 'headline');
  f.visibility(false); assert.equal(f.releases(), 1);
  f.panel.dispose(); assert.equal(f.bus.listenerCount('onDidChangeConfiguration'), 0);
});
test('news panel retains at most 500 entries and can clear them without new network subscriptions', () => {
  const f = newsFixture();
  for (let i = 0; i < 600; i++) f.push('headline ' + i, { type: 'jin10', time: i, data: { id: i } });
  f.message({ action: 'ready' }); assert.equal(f.sent.at(-1).data.entries.length, 500);
  f.message({ action: 'clear' }); assert.equal(f.sent.at(-1).data.entries.length, 0);
  f.disable(); assert.equal(f.releases(), 1); f.panel.dispose();
});

test('paused news remains frozen across reloads and filters until resumed', () => {
  const f = newsFixture();
  const push = id => f.push('headline ' + id, { type: 'jin10', time: id, data: { id } });
  push(1); f.message({ action: 'ready' });
  push(2); // This update is still waiting for the batched render.
  f.message({ action: 'pause' });
  push(3);
  f.bus.emit('onDidChangeConfiguration');
  assert.deepEqual(Array.from(f.sent.at(-1).data.entries, item => item.id), ['jin10:1']);
  f.message({ action: 'filter', source: 'jin10' });
  assert.deepEqual(Array.from(f.sent.at(-1).data.entries, item => item.id), ['jin10:1']);
  f.visibility(false); f.visibility(true);
  assert.deepEqual(Array.from(f.sent.at(-1).data.entries, item => item.id), ['jin10:1']);
  f.message({ action: 'resume' });
  assert.deepEqual(Array.from(f.sent.at(-1).data.entries, item => item.id), ['jin10:3', 'jin10:2', 'jin10:1']);
  f.panel.dispose();
});

test('cleared news stays hidden on cache replay while new stories still arrive', () => {
  const f = newsFixture();
  const push = id => f.push('headline ' + id, { type: 'jin10', time: id, data: { id } });
  push(1); f.message({ action: 'ready' }); f.message({ action: 'pause' });
  f.message({ action: 'clear' });
  f.visibility(false); f.visibility(true);
  push(1); push(2); // The shared stream replays old stories after resubscription.
  f.bus.emit('onDidChangeConfiguration');
  assert.equal(f.sent.at(-1).data.entries.length, 0);
  f.message({ action: 'resume' });
  assert.deepEqual(Array.from(f.sent.at(-1).data.entries, item => item.id), ['jin10:2']);
  for (let id = 3; id < 1003; id++) {
    push(id); f.message({ action: 'clear' });
  }
  assert(f.panel.clearedIds.size <= 500, 'cleared ID memory remains bounded');
  f.panel.dispose();
  assert.equal(f.panel.entries.size, 0);
  assert.equal(f.panel.clearedIds.size, 0);
});

test('status bar respects selected order, omits unavailable quotes, supports eight slots and disposes listeners', () => {
  const bus = new EventEmitter(); const bars = []; const crypto = { items: [] };
  const config = { 'leek-fund.statusBarStock': ['missing', ...Array.from({ length: 8 }, (_, i) => 'sh' + i)], 'leek-fund.hideStatusBar': false, 'leek-fund.hideStatusBarStock': false };
  const { StatusBar } = load('src/statusbar/statusBar.ts', {
    '../shared/binance': { binanceCode: /^[A-Z0-9]+_[A-Z0-9]+$/ },
    '../explorer/binanceQuotes': { binanceQuotes: crypto },
    vscode: { StatusBarAlignment: { Left: 1 }, window: { createStatusBarItem: () => { const bar = { show() {}, hide() {}, dispose() { this.disposed = true; } }; bars.push(bar); return bar; } } },
    '../globalState': { default: { labelFormat: { statusBarLabelFormat: '${name}' } } },
    '../shared/constant': { DEFAULT_LABEL_FORMAT: { statusBarLabelFormat: '${name}' } },
    '../shared/leekConfig': { LeekFundConfig: { getConfig: (key, fallback) => config[key] ?? fallback } },
    '../shared/utils': { formatLabelString: (template, data) => data.name }, '../shared/events': { events: bus },
  });
  const quotes = Array.from({ length: 8 }, (_, i) => ({ info: { code: 'sh' + i, name: 'stock' + i, percent: '0' } }));
  const status = new StatusBar({ stockList: quotes.reverse() });
  assert.equal(bars.length, 7); assert.equal(bars[0].text, 'stock0'); assert.equal(bars[6].text, 'stock6');
  config['leek-fund.statusBarStock'] = Array.from({ length: 8 }, (_, i) => 'sh' + i);
  status.refresh(); assert.equal(bars.length, 8); assert.equal(bars[7].text, 'stock7');
  config['leek-fund.statusBarStock'] = ['BTC_USDT'];
  crypto.items = [{ info: { code: 'BTC_USDT', name: 'BTC_USDT', price: '70000', percent: '2' } }];
  bus.emit('binanceListUpdate');
  assert.equal(bars[0].text, 'BTC_USDT');
  assert.match(bars[0].tooltip, /滚动24小时/);
  assert.equal(bars[0].command.arguments[0], 'BTC_USDT');
  status.dispose(); assert.equal(bus.listenerCount('binanceListUpdate'), 0); assert.equal(bars.every(bar => bar.disposed), true); assert.equal(bus.listenerCount('stockListUpdate'), 0);
});

test('Blame draws only enabled holdings, rotates cached quotes, provides clickable lenses and cleans up', () => {
  const bus = new EventEmitter(); const timers = new Map(); let nextTimer = 0; let lenses;
  const config = { blameEnabled: false, blameOnlyHoldings: true, blameAuthor: 'You', blameCodeLensCount: 3, blameRotateSeconds: 10 };
  class Range { constructor(...args) { this.args = args; } }
  const document = { uri: { scheme: 'file' }, lineCount: 4, lineAt: () => ({ range: { end: {} } }) };
  const editor = { document, selection: { active: { line: 2 } }, draws: [], setDecorations(_, items) { this.draws.push(items); } };
  const split = { ...editor, draws: [] };
  let select, focus, lensChanges = 0, positionReads = 0;
  const deco = { dispose() { this.disposed = true; } };
  const vscode = { CodeLens: class { constructor(range, command) { this.range = range; this.command = command; } }, Range, ThemeColor: class {}, DecorationRangeBehavior: { ClosedClosed: 1 },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() { lensChanges++; } dispose() {} }, MarkdownString: class { appendText(text) { this.text = text; } },
    window: { activeTextEditor: editor, visibleTextEditors: [editor, split], createTextEditorDecorationType: () => deco,
      onDidChangeActiveTextEditor: fn => { focus = fn; return { dispose() {} }; }, onDidChangeTextEditorSelection: fn => { select = fn; return { dispose() {} }; } },
    languages: { registerCodeLensProvider: (_, provider) => { lenses = provider; return { dispose() {} }; } } };
  const quotes = ['a', 'b', 'c'].map(code => ({ info: { code, name: code, price: '100', percent: '1' } }));
  const { BlameQuotes } = load('src/service/blame.ts', {
    vscode, '../shared/leekConfig': { LeekFundConfig: { getConfig: (key, fallback) => config[key.replace('leek-fund.', '')] ?? fallback } },
    '../shared/events': { events: bus }, './portfolio': { portfolio: { read: () => { positionReads++; return [{ code: 'a' }, { code: 'b' }, { code: 'c', isSellOut: true }]; } } }, '../shared/presentation': display,
  }, { setInterval: fn => { const id = ++nextTimer; timers.set(id, fn); return id; }, clearInterval: id => timers.delete(id) });
  const service = new BlameQuotes({ stockList: quotes });
  for (let i = 0; i < 100; i++) select({ textEditor: editor });
  bus.emit('stockListUpdate');
  assert.equal(editor.draws.length + split.draws.length + lensChanges, 0);
  assert.equal(lenses.provideCodeLenses(document).length, 0); assert.equal(timers.size, 0);
  config.blameEnabled = true; bus.emit('onDidChangeConfiguration');
  assert.equal(editor.draws.at(-1)[0].renderOptions.after.contentText.includes('a 100'), true);
  assert.equal(lenses.provideCodeLenses(document).length, 2);
  assert.equal(lenses.provideCodeLenses(document)[0].command.command, 'leek-fund.openQuoteByCode');
  select({ textEditor: split });
  select({ textEditor: editor });
  assert.equal(editor.draws.length, 2);
  assert.equal(split.draws.length, 0);
  assert.equal(positionReads, 1);
  vscode.window.activeTextEditor = split; focus();
  assert.equal(editor.draws.at(-1).length, 0);
  assert.equal(split.draws.at(-1).length, 1);
  vscode.window.activeTextEditor = editor; focus();
  assert.equal(split.draws.at(-1).length, 0);
  [...timers.values()][0](); assert.equal(editor.draws.at(-1)[0].renderOptions.after.contentText.includes('b 100'), true);
  quotes.push(...Array.from({ length: 9 }, (_, i) => ({ info: { code: 'extra' + i, name: 'extra' + i, price: '100', percent: '1' } })));
  config.blameOnlyHoldings = false; config.stocks = quotes.map(item => item.info.code);
  bus.emit('onDidChangeConfiguration');
  document.lineCount = 20; config.blameCodeLensCount = 10;
  assert.equal(lenses.provideCodeLenses(document).length, 10);
  config.blameCodeLensCount = 11;
  assert.equal(lenses.provideCodeLenses(document).length, 10);
  config.blameEnabled = false; bus.emit('onDidChangeConfiguration'); assert.equal(editor.draws.at(-1).length, 0); assert.equal(timers.size, 0);
  service.dispose(); assert.equal(deco.disposed, true); assert.equal(bus.listenerCount('stockListUpdate'), 0); assert.equal(bus.listenerCount('onDidChangeConfiguration'), 0);
});

test('chart boss mode persists toggles, accepts host updates and installs only one toolbar', async () => {
  const { JSDOM } = require('../template-packages/leek-center/node_modules/jsdom');
  const bus = new EventEmitter(); let receive, dispose; const sent = []; const changes = [];
  const panel = { webview: { html: '<html><body><img src="chart.png"></body></html>', onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; }, postMessage: value => sent.push(value) }, onDidDispose: fn => { dispose = fn; } };
  const { installBossMode } = load('src/webview/bossMode.ts', { '../shared/leekConfig': { LeekFundConfig: { getConfig: () => true, setConfig: async (key, value) => changes.push([key, value]) } }, '../shared/events': { events: bus } });
  installBossMode(panel); installBossMode(panel);
  const dom = new JSDOM(panel.webview.html, { runScripts: 'outside-only' });
  const posts = []; dom.window.acquireVsCodeApi = () => ({ postMessage: value => posts.push(value) });
  dom.window.eval(dom.window.document.querySelector('script').textContent);
  assert.equal(dom.window.document.querySelectorAll('#leek-boss-mode').length, 1);
  assert.equal(dom.window.document.body.classList.contains('boss-mode'), true);
  dom.window.document.querySelector('button').click();
  assert.equal(posts[0].command, 'bossModeToggle'); assert.equal(posts[0].data, false);
  await receive(posts[0]); assert.equal(changes[0][1], false);
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'bossMode', data: true } }));
  assert.equal(dom.window.document.body.classList.contains('boss-mode'), true);
  dispose(); assert.equal(bus.listenerCount('onDidChangeConfiguration'), 0); dom.window.close();
});

(async () => { let failed = 0; for (const [name, run] of tests) { try { await run(); console.log('PASS ' + name); } catch (error) { failed++; console.error('FAIL ' + name + '\n' + error.stack); } } console.log(`${tests.length - failed}/${tests.length} tests passed`); process.exitCode = failed ? 1 : 0; })();

test('manual test sends only to the selected robot with alerts disabled and masks errors', async () => {
  const f = sender();
  await f.service.save(wecom);
  await f.service.save(feishu);
  await f.service.test('feishu');
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0][1].content.text, /测试消息/);
  assert.ok(f.calls[0][1].sign);
  assert.equal(f.config.enabled, false);
  f.reply(async () => ({ data: { code: 19021 } }));
  await assert.rejects(f.service.test('feishu'), /测试发送失败/);
  f.reply(async () => { throw new Error('private-token'); });
  await assert.rejects(f.service.test('wecom'), e => !e.message.includes('private-token'));
  await assert.rejects(f.service.test('dingtalk'));
  assert.equal(f.calls.length, 3);
});
