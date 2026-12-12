const fs = require('fs');
const vm = require('vm');
const ts = require('typescript');
const assert = require('assert').strict;

function load(file, mocks, timers = {}) {
  const exports = {};
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  vm.runInNewContext(js, {
    exports, require: id => { if (!(id in mocks)) throw Error('Unexpected dependency ' + id); return mocks[id]; },
    console: { log() {}, info() {}, error() {} }, Buffer, setTimeout: () => 0, clearTimeout() {},
    setInterval: () => 0, clearInterval() {}, ...timers,
  }, { filename: file });
  return exports;
}
function defer() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

async function main() {
  const forexRequests = [];
  const forexState = {};
  const { ForexService } = load('src/explorer/forexService.ts', {
    axios: { default: { get: (_url, options) => {
      const gate = defer(); forexRequests.push({ gate, options }); return gate.promise;
    } } },
    cheerio: require('cheerio'),
    '../shared/leekTreeItem': { LeekTreeItem: class { constructor(info) { this.info = info; } } },
    '../shared/typed': { TreeItemType: { FOREX: 'forex' } },
    './leekService': { LeekService: class { showLabel = true; } },
    '../globalState': { default: forexState },
  });
  const forex = new ForexService({});
  const forexFirst = forex.getData();
  const forexDuplicate = forex.getData();
  assert.equal(forexFirst, forexDuplicate);
  assert.equal(forexRequests.length, 1);
  assert.equal(forexRequests[0].options.timeout, 8000);
  const forexHtml = price => `<table></table><table><tr><td>美元</td><td>${price}</td><td>700</td><td>720</td><td>720</td><td>710</td><td>2026-11-30</td><td>10:00</td></tr></table>`;
  forexRequests[0].gate.resolve({ data: forexHtml(710) });
  const forexRows = await forexFirst;
  assert.equal(forexRows[0].info.spotBuyPrice, 710);
  const forexFailed = forex.getData();
  forexRequests[1].gate.reject(Error('offline'));
  assert.equal(await forexFailed, forexRows);
  assert.equal(forexState.forexList[0].spotBuyPrice, 710);
  const forexEmpty = forex.getData();
  forexRequests[2].gate.resolve({ data: '<html>upstream unavailable</html>' });
  assert.equal(await forexEmpty, forexRows);
  const forexRecovery = forex.getData();
  forexRequests[3].gate.resolve({ data: forexHtml(715) });
  assert.equal((await forexRecovery)[0].info.spotBuyPrice, 715);
  assert.equal(forexState.forexList[0].spotBuyPrice, 715);
  console.log('PASS forex coalesces requests, bounds timeout, retains quotes on failure and recovers');

  const requests = [];
  const industry = defer();
  const axios = { get(url) { requests.push(url); if (url.includes('eastmoney')) return industry.promise; return Promise.resolve({ data: '' }); } };
  const globalState = { stockPrice: {}, telemetry: { sendEvent() {} } };
  const mocks = {
    axios: { default: axios }, 'iconv-lite': { decode: x => x }, vscode: { window: { showErrorMessage() {} } },
    '../globalState': { default: globalState }, '../shared/leekConfig': { LeekFundConfig: { getConfig: () => false, setConfig() {} } },
    '../shared/leekTreeItem': { LeekTreeItem: class {} }, '../shared/remindNotification': { executeStocksRemind() {} },
    '../shared/utils': { events: { emit() {} }, sortData: x => x, randHeader: () => ({}) },
    '../shared/xueqiu-helper': {}, './leekService': { LeekService: class {} }, moment: require('moment'),
    'moment-timezone': require('moment-timezone'), '../shared/log': { default: {} }, '../shared/tencentStock': {},
    '../shared/binance': load('src/shared/binance.ts', {}),
    '../shared/portfolio': { readPositions: () => [] },
  };
  const StockService = load('src/explorer/stockService.ts', mocks).default;
  const service = new StockService({});
  const first = service.getData(['sh600000'], 0);
  const duplicate = service.getData(['sh600000'], 0);
  assert.equal(first, duplicate);
  await first;
  assert.equal(requests.filter(url => url.includes('eastmoney')).length, 1);
  assert.equal(requests.filter(url => url.includes('hq.sinajs')).length, 1);
  industry.resolve({ data: { data: { diff: [] } } });
  await Promise.resolve(); await Promise.resolve();
  await service.getData(['sh600000'], 0);
  assert.equal(requests.filter(url => url.includes('eastmoney')).length, 1, 'missing industry is negatively cached');
  console.log('PASS coalesced requests, nonblocking industry lookup and negative cache');

  const backup = new StockService({});
  backup.updateIndustry = async () => {};
  backup.getStockData = async () => { throw new Error('unavailable'); };
  backup.getHKStockData = async () => [];
  backup.fallback = async codes => codes.map(code => ({ info: { code, price: '21' } }));
  assert.equal((await backup.getData(['sh600000'], 0))[0].info.price, '21');
  const limit = load('src/shared/requestLimit.ts', {}).requestLimit(1);
  const gate = defer(), signal = new AbortController(), order = [];
  const firstTask = limit(() => gate.promise);
  const cancelledRead = limit(async () => order.push('cancelled'), signal.signal);
  const background = limit(async () => order.push('background'));
  const foreground = limit(async () => order.push('foreground'), undefined, 1);
  signal.abort();
  await assert.rejects(cancelledRead, { name: 'AbortError' });
  gate.resolve();
  await Promise.all([firstTask, background, foreground]);
  assert.deepEqual(order, ['foreground', 'background']);
  console.log('PASS backup mainland quotes and cancellation with queue priority');

  const queued = new StockService({});
  const gates = [];
  queued.updateIndustry = async () => {};
  queued.getStockData = codes => { const gate = defer(); gates.push({ gate, codes }); return gate.promise; };
  queued.getHKStockData = async () => [];
  const old = queued.getData(['sh600000'], 0);
  for (let i = 0; gates.length < 1 && i < 10; i++) await Promise.resolve();
  const newer = queued.getData(['sh600001'], 0);
  assert.equal(gates.length, 1, 'a new request waits for the current one');
  gates[0].gate.resolve([{ info: { code: 'sh600000', price: '10' } }]);
  await old;
  for (let i = 0; gates.length < 2 && i < 10; i++) await Promise.resolve();
  assert.equal(gates.length, 2);
  assert.equal(queued.stockList.length, 0, 'obsolete result was not committed');
  gates[1].gate.resolve([{ info: { code: 'sh600001', price: '12' } }]);
  await newer;
  assert.equal(queued.stockList[0].info.price, '12');
  console.log('PASS serialized requests and obsolete response protection');

  const burst = new StockService({});
  burst.updateIndustry = async () => {};
  const requestedCodes = [];
  burst.getStockData = async codes => { requestedCodes.push(codes[0]); return []; };
  burst.getHKStockData = async () => [];
  await Promise.all(Array.from({ length: 50 }, (_, index) => burst.getData(['sh' + index], 0)));
  assert.equal(requestedCodes.length, 1);
  assert.equal(requestedCodes[0], 'sh49');
  console.log('PASS 50 queued revisions issue only the latest HTTP batch');

  const fallback = new StockService({});
  fallback.stockList = [{ info: { code: 'sh600000', price: '10' } }];
  fallback.updateIndustry = async () => {};
  fallback.getStockData = async () => { throw Error('network'); };
  fallback.getHKStockData = async () => [];
  await fallback.getData(['sh600000'], 0);
  assert.equal(fallback.stockList[0].info.price, '10');
  console.log('PASS failed market retains last known quote');

  const xgbTimers = new Map(), xgbRequests = [], xgbPublished = [], xgbCancellations = [];
  let xgbTimerId = 0;
  let xgbToken = defer();
  const XuanGuBao = load('src/output/flash-news/impl/XuanGuBaoFLushServices.ts', {
    axios: { default: {
      CancelToken: { source: () => {
        const token = {};
        return { token, cancel: () => xgbCancellations.push(token) };
      } },
      get: (_url, options) => { const gate = defer(); xgbRequests.push({ gate, options }); return gate.promise; },
    } },
    '../NewsFlushServiceAbstractClass': { default: class { print(text) { xgbPublished.push(text); } } },
    '../../../shared/utils': { formatDateTime: () => 'now' },
    '../../../shared/xgbAuth': { getXuanGuBaoIvankaToken: () => xgbToken.promise },
  }, {
    setTimeout: (fn, delay) => { xgbTimers.set(++xgbTimerId, { fn, delay }); return xgbTimerId; },
    clearTimeout: id => xgbTimers.delete(id),
  }).default;
  const flushXgb = () => new Promise(resolve => setImmediate(resolve));
  const stoppedBeforeAuth = new XuanGuBao({});
  stoppedBeforeAuth.destroy();
  xgbToken.resolve('test-only-token');
  await flushXgb();
  assert.equal(xgbRequests.length, 0, 'destroyed services cannot start a request after authentication');
  assert.equal(xgbCancellations.length, 0, 'authentication waits have no in-flight HTTP request to cancel');
  assert.equal(xgbTimers.size, 0);

  xgbToken = defer(); xgbToken.resolve('test-only-token');
  const stoppedDuringRequest = new XuanGuBao({});
  await flushXgb();
  assert.ok(xgbRequests[0].options.cancelToken);
  stoppedDuringRequest.destroy();
  xgbRequests[0].gate.resolve({ data: { code: 20000, data: { next_cursor: 'late', messages: [
    { id: 1, title: 'late', summary: '', impact: 0, created_at: 1 },
  ] } } });
  await flushXgb();
  assert.equal(xgbPublished.length, 0, 'late responses cannot repopulate news after destruction');
  assert.equal(stoppedDuringRequest.next_cursor, '');
  assert.equal(xgbTimers.size, 0);

  const pollingNews = new XuanGuBao({});
  await flushXgb();
  xgbRequests[1].gate.resolve({ data: { code: 20000, data: { next_cursor: 'current', messages: [
    { id: 2, title: 'current', summary: '', impact: 0, created_at: 2 },
  ] } } });
  await flushXgb();
  assert.equal(xgbPublished.length, 1);
  assert.equal(xgbTimers.size, 1);
  const nextPoll = xgbTimers.values().next().value;
  assert.equal(nextPoll.delay, 10000);
  xgbTimers.clear();
  const polling = nextPoll.fn();
  await flushXgb();
  pollingNews.destroy();
  xgbRequests[2].gate.reject(Error('cancelled'));
  await polling;
  assert.equal(xgbTimers.size, 0);
  assert.equal(xgbPublished.length, 1);

  const stoppedBetweenPolls = new XuanGuBao({});
  await flushXgb();
  xgbRequests[3].gate.resolve({ data: { code: 20000, data: { next_cursor: 'empty', messages: [] } } });
  await flushXgb();
  assert.equal(xgbTimers.size, 1);
  stoppedBetweenPolls.destroy();
  assert.equal(xgbTimers.size, 0, 'destroying an idle poller clears its next refresh');
  assert.equal(new Set(xgbRequests.map(request => request.options.cancelToken)).size, 4, 'each polling request gets its own cancellation token');
  assert.deepEqual(xgbCancellations, [xgbRequests[0].options.cancelToken, xgbRequests[2].options.cancelToken], 'destruction cancels only in-flight requests, never completed requests');
  console.log('PASS news polling cancels HTTP work, ignores late authentication/responses and clears scheduled refreshes');

  const activeIntervals = new Set(), activeTimeouts = new Set(); let sequence = 0;
  class Socket { constructor() { this.handlers = {}; } addEventListener(name, fn) { this.handlers[name] = fn; } removeAllListeners() {} close() {} send() {} }
  Socket.OPEN = 1;
  let tokenChange;
  let historyToken;
  let tokenListenerDisposed = false;
  const history = [];
  const historyEntry = { id: '20261111123456000000', title: '金十标题', content: '金十正文', time: 1794371696000, important: false };
  globalState.context = { secrets: { onDidChange: listener => {
    tokenChange = listener;
    return { dispose() { tokenListenerDisposed = true; } };
  } } };
  const Jin10 = load('src/output/flash-news/impl/Jin10FlushService.ts', {
    ws: Socket, '../../../globalState': { default: globalState }, '../NewsFlushServiceAbstractClass': {
      default: class { print(_text, source) { history.push(source); } },
    },
    '../../../shared/jin10Auth': { getJin10Token: async () => historyToken, JIN10_TOKEN_KEY: 'jin10-token' },
    '../../../service/jin10Flash': { listJin10Flash: async () => [historyEntry] },
  }, {
    AbortController,
    setInterval: () => { activeIntervals.add(++sequence); return sequence; },
    clearInterval: id => activeIntervals.delete(id),
    setTimeout: fn => { activeTimeouts.add(++sequence); return sequence; },
    clearTimeout: id => activeTimeouts.delete(id),
  }).default;
  const news = new Jin10({});
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  assert.equal(history.length, 0);
  historyToken = 'test-only-token';
  tokenChange({ key: 'jin10-token' });
  await flush();
  assert.equal(history.length, 1);
  assert.equal(history[0].data.history.url, 'https://flash.jin10.com/detail/20261111123456000000');
  tokenChange({ key: 'jin10-token' });
  await flush();
  assert.equal(history.length, 1);
  const frame = value => {
    const body = Buffer.from(JSON.stringify(value));
    const result = Buffer.alloc(4 + body.length);
    result.writeUInt16LE(1000, 0); result.writeUInt16LE(body.length, 2); body.copy(result, 4);
    return result;
  };
  const validMessage = { id: 'live', type: 0, action: 1, channel: [1], time: '2026-12-01T12:00:00+08:00', data: { content: '有效快讯' } };
  for (const invalid of [null, { ...validMessage, type: 99 }, { ...validMessage, channel: null },
    { ...validMessage, time: 'bad' }, { ...validMessage, id: undefined },
    { ...validMessage, data: { content: '<b></b>' } }]) news.processData(frame(invalid));
  news.processData(Buffer.alloc(2));
  const truncated = frame(validMessage); news.processData(truncated.subarray(0, truncated.length - 1));
  assert.equal(history.length, 1, 'invalid frames cannot publish or consume the valid message ID');
  news.processData(frame(validMessage));
  news.processData(frame(validMessage));
  assert.equal(history.length, 2, 'valid messages publish once after malformed messages');
  news.processData(frame({ ...validMessage, id: 'economic', type: 1, data: { name: '经济指标', actual: 0 } }));
  assert.equal(history.length, 3);
  news.ws.handlers.open(); news.openSocket(); news.ws.handlers.open();
  assert.equal(activeIntervals.size, 1);
  const oldSocket = news.ws;
  oldSocket.handlers.close(); assert.equal(activeTimeouts.size, 1);
  assert.equal(activeIntervals.size, 0, 'disconnect stops heartbeat immediately');
  news.openSocket();
  assert.equal(activeTimeouts.size, 0, 'manual reopen cancels pending reconnect');
  news.ws.handlers.open();
  news.ws.handlers.open();
  assert.equal(activeIntervals.size, 1, 'duplicate open events cannot leak heartbeat timers');
  oldSocket.handlers.open();
  oldSocket.handlers.close();
  assert.equal(activeIntervals.size, 1, 'stale socket events cannot affect the replacement');
  assert.equal(activeTimeouts.size, 0);
  const finalSocket = news.ws;
  finalSocket.handlers.close();
  news.destroy(); assert.equal(activeIntervals.size, 0); assert.equal(activeTimeouts.size, 0);
  finalSocket.handlers.open();
  finalSocket.handlers.close();
  news.publishHistory([{ ...historyEntry, id: 'late-history' }]);
  tokenChange({ key: 'jin10-token' });
  await flush();
  assert.equal(history.length, 3, 'disposed services never publish history');
  assert.equal(activeIntervals.size, 0);
  assert.equal(activeTimeouts.size, 0);
  assert.equal(tokenListenerDisposed, true);
  console.log('PASS reconnect and destroy clean up heartbeat and reconnect timers');
  const { QuoteUpdates } = load('src/shared/quoteUpdates.ts', {});
  const transport = new QuoteUpdates();
  const rows = Array.from({ length: 1000 }, (_, index) => ({ id: String(index), info: { code: String(index), price: '10', name: 'test' } }));
  assert.equal(transport.next(rows).full, true);
  assert.equal(transport.next(rows), undefined);
  const changed = rows.map((row, index) => index === 4 ? { ...row, info: { ...row.info, price: '11' } } : row);
  const delta = transport.next(changed);
  assert.equal(delta.updates.length, 1);
  assert.equal(delta.updates[0].info.price, '11');
  assert(JSON.stringify(delta).length < JSON.stringify(changed).length / 5);
  const removed = transport.next(changed.slice(1).reverse());
  assert.equal(removed.removed[0], '0');
  assert.equal(removed.order[0], '999');
  assert.equal(transport.next([], true).full, true);
  console.log('PASS quote deltas skip unchanged snapshots and preserve removals/order/full resync');

  const timers = new Map(); let timerId = 0;
  const { RequestBridge } = load('template-packages/leek-center/src/utils/requestBridge.ts', {}, {
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; }, clearTimeout: id => timers.delete(id),
  });
  const messages = [];
  const bridge = new RequestBridge((command, data) => messages.push({ command, data }));
  const success = bridge.request('a', {}, 1000);
  bridge.receive({ sessionId: 'a', success: true, response: { data: 'ok' } });
  assert.equal((await success).data, 'ok'); assert.equal(bridge.size, 0); assert.equal(timers.size, 0);
  bridge.receive({ sessionId: 'a', success: true, response: {} });
  const expired = bridge.request('b', {}, 1000); const expiredError = expired.catch(error => error);
  timers.values().next().value();
  assert.match((await expiredError).message, /超时/); assert.equal(bridge.size, 0); assert.equal(timers.size, 0);
  const controller = new AbortController();
  const cancelled = bridge.request('c', {}, 1000, controller.signal).catch(error => error);
  controller.abort(); assert.match((await cancelled).message, /取消/);
  const closing = bridge.request('d', {}, 1000).catch(error => error);
  bridge.dispose(); assert.match((await closing).message, /关闭/); assert.equal(timers.size, 0);
  assert.equal(bridge.size, 0);
  const messageCount = messages.length;
  await assert.rejects(bridge.request('after-close', {}, 1000), /关闭/);
  assert.equal(messages.length, messageCount);
  assert.equal(timers.size, 0);
  const duplicateBridge = new RequestBridge((command, data) => messages.push({ command, data }));
  const original = duplicateBridge.request('same', {}, 1000);
  await assert.rejects(duplicateBridge.request('same', {}, 1000), /ID/);
  assert.equal(duplicateBridge.size, 1);
  assert.equal(timers.size, 1);
  duplicateBridge.receive({ sessionId: 'same', success: true, response: 'original' });
  assert.equal(await original, 'original');
  assert.equal(timers.size, 0);
  duplicateBridge.dispose();
  console.log('PASS bridge success, timeout, late replies, abort and page-close cleanup');

  const outbound = [], requests2 = [];
  const axios2 = options => { const gate = defer(); requests2.push({ gate, options }); return gate.promise; };
  let cancellations = 0;
  axios2.CancelToken = { source: () => ({ token: {}, cancel: () => cancellations++ }) };
  const { FetchBridge } = load('src/webview/fetchBridge.ts', { axios: { default: axios2 } });
  const backendBridge = new FetchBridge(reply => outbound.push(reply));
  const active = backendBridge.request({ sessionId: 'first', url: '/data', timeout: 0 });
  assert.equal(requests2[0].options.timeout, 15000);
  backendBridge.cancel('first');
  requests2[0].gate.resolve({ data: 'late', status: 200 }); await active;
  assert.equal(outbound.length, 0); assert.equal(cancellations, 1);
  const disposed = backendBridge.request({ sessionId: 'second', url: '/data' });
  backendBridge.dispose(); requests2[1].gate.reject(Error('cancelled')); await disposed;
  assert.equal(outbound.length, 0); assert.equal(cancellations, 2);
  console.log('PASS backend cancels HTTP work and suppresses replies after disposal');

  for (const lateFailure of [false, true]) {
    const replies = [];
    const reused = new FetchBridge(reply => replies.push(reply));
    const oldIndex = requests2.length;
    const old = reused.request({ sessionId: 'reused', url: '/old' });
    reused.cancel('reused');
    const current = reused.request({ sessionId: 'reused', url: '/current' });
    if (lateFailure) requests2[oldIndex].gate.reject(Error('late failure'));
    else requests2[oldIndex].gate.resolve({ data: 'late', status: 200 });
    await old;
    assert.equal(replies.length, 0, 'cancelled request cannot reply for its replacement');
    requests2[oldIndex + 1].gate.resolve({ data: 'current', status: 200 });
    await current;
    assert.equal(replies.length, 1, 'old cleanup cannot remove the replacement');
    assert.equal(replies[0].response.data, 'current');
    reused.dispose();
  }
  console.log('PASS reused request IDs ignore cancelled responses and preserve replacement requests');

  let servers = 0, closes = 0, destroyed = 0, server;
  const { EventEmitter } = require('events');
  const { startProxyServer, disposeProxyServer } = load('src/webview/proxyService/proxyService.ts', {
    http: { createServer: () => { servers++; server = new EventEmitter(); server.listen = (_port, fn) => fn(); server.address = () => ({ port: 16100 }); server.close = fn => { closes++; fn(); }; return server; } },
    'http-proxy-middleware': { createProxyMiddleware: () => () => {} },
    './proxyConfig': { setEastmoneyPort() {}, getEastmoneyPort: () => 16100 },
    '../../shared/findAvailablePort': { findAvailablePort: async () => 16100 }, axios: { default: {} }, cheerio: {},
  });
  await Promise.all([startProxyServer(), startProxyServer()]); assert.equal(servers, 1);
  server.emit('connection', { on() {}, destroy() { destroyed++; } });
  await disposeProxyServer(); assert.equal(closes, 1); assert.equal(destroyed, 1);
  await disposeProxyServer(); assert.equal(closes, 1);
  await startProxyServer(); assert.equal(servers, 2); await disposeProxyServer();
  console.log('PASS lazy proxy startup coalesces and disposal closes sockets/server');

}
main().catch(error => { console.error(error); process.exitCode = 1; });
