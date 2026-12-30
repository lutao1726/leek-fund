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
    console: { log() {}, info() {}, error() {} }, Buffer, URL, setTimeout: () => 0, clearTimeout() {},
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
    '../shared/httpClient': { httpGet: (_url, options) => { const gate = defer(); forexRequests.push({ gate, options }); return gate.promise; } },
    '../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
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
  const industryModule = load('src/explorer/industry.ts', { axios: { default: axios }, '../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } } });
  const stockCodesModule = load('src/explorer/stockCodes.ts', {});
  const marketSessionModule = load('src/explorer/marketSession.ts', {});
  const suggestModule = load('src/explorer/suggest.ts', {});
  const futuresQuoteModule = load('src/explorer/futuresQuote.ts', {});
  const sinaQuoteModule = load('src/explorer/sinaQuote.ts', {});
  const hkQuoteModule = load('src/explorer/hkQuote.ts', {});
  const quoteChangeModule = load('src/explorer/quoteChange.ts', {});
  const requestQueueModule = load('src/explorer/requestQueue.ts', {});
  const mocks = {
    axios: { default: axios }, 'iconv-lite': { decode: x => x }, vscode: { window: { showErrorMessage() {} } },
    '../globalState': { default: globalState }, '../shared/leekConfig': { LeekFundConfig: { getConfig: () => false, setConfig() {} } },
    '../shared/leekTreeItem': { LeekTreeItem: class {} }, '../shared/remindNotification': { executeStocksRemind() {} },
    '../shared/utils': { sortData: x => x, randHeader: () => ({}) }, '../shared/events': { events: { emit() {} } },
    '../shared/xueqiu-helper': {}, './leekService': { LeekService: class {} }, moment: require('moment'),
    'moment-timezone': require('moment-timezone'), '../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } }, '../shared/tencentStock': {},
    '../shared/binance': load('src/shared/binance.ts', {}),
    './log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
    './industry': industryModule,
    './stockCodes': stockCodesModule,
    './marketSession': marketSessionModule,
    './suggest': suggestModule,
    './futuresQuote': futuresQuoteModule,
    './sinaQuote': sinaQuoteModule,
    './hkQuote': hkQuoteModule,
    './quoteChange': quoteChangeModule,
    './requestQueue': requestQueueModule,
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
    '../../../shared/httpClient': { httpGet: (_url, options) => { const gate = defer(); xgbRequests.push({ gate, options }); return gate.promise; } },
    '../NewsFlushServiceAbstractClass': { default: class { print(text) { xgbPublished.push(text); } } },
    '../../../shared/utils': { formatDateTime: () => 'now' },
    '../../../shared/xgbAuth': { getXuanGuBaoIvankaToken: () => xgbToken.promise },
    '../../../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
  }, {
    AbortController,
    setTimeout: (fn, delay) => { xgbTimers.set(++xgbTimerId, { fn, delay }); return xgbTimerId; },
    clearTimeout: id => xgbTimers.delete(id),
    console: { log() {}, warn() {}, error() {}, info() {} },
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
  assert.ok(xgbRequests[0].options.signal instanceof AbortSignal);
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
  assert.equal(new Set(xgbRequests.map(request => request.options.signal)).size, 4, 'each polling request gets its own abort signal');
  assert.deepEqual(xgbRequests.filter((_, index) => [0, 2].includes(index)).map(request => request.options.signal.aborted), [true, true], 'destruction cancels only in-flight requests, never completed requests');
  console.log('PASS news polling cancels HTTP work, ignores late authentication/responses and clears scheduled refreshes');

  // ---- 金十公开快讯源：src/service/jin10Feed.ts + Jin10FlushService.ts ----
  const bjTime = ms => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const feedRequests = [];
  const fakeFetch = (url, options) => {
    const gate = defer();
    feedRequests.push({ url, options, gate });
    return gate.promise;
  };
  const feed = load('src/service/jin10Feed.ts', {}, {
    fetch: fakeFetch, URL, AbortSignal, AbortController,
  });
  const okJson = body => ({ ok: true, status: 200, json: async () => body });
  assert.equal(feed.parseJin10FeedTime('2026-12-19 17:01:56'), Date.parse('2026-12-19T17:01:56+08:00'));
  assert(Number.isNaN(feed.parseJin10FeedTime('bad')));
  assert(Number.isNaN(feed.parseJin10FeedTime(undefined)));
  const baseItem = (id, time, extra = {}) => ({ id: String(id), time, type: 0, important: 0, channel: [1, 2], data: { content: `快讯 ${id}` }, extras: { ad: false }, ...extra });
  assert.equal(feed.isJin10FeedDisplayable(baseItem(1, '2026-12-19 17:00:00')), true);
  assert.equal(feed.isJin10FeedDisplayable(baseItem(2, '2026-12-19 17:00:00', { channel: [9] })), false, 'other channels are dropped');
  assert.equal(feed.isJin10FeedDisplayable(baseItem(3, '2026-12-19 17:00:00', { extras: { ad: true } })), false, 'ad extras are dropped');
  assert.equal(feed.isJin10FeedDisplayable(baseItem(4, '2026-12-19 17:00:00', { data: { content: '<a href="#"><img src="x"/></a>' } })), false, 'image-only ad blocks are dropped');
  assert.equal(feed.isJin10FeedDisplayable(baseItem(5, '2026-12-19 17:00:00', { data: { content: '开通VIP会员享专属权益' } })), false, 'VIP promo text is dropped');
  assert.equal(feed.isJin10FeedDisplayable(baseItem(6, '2026-12-19 17:00:00', { data: { content: '主力资金流向 前十大个股' } })), false, 'tool push items are dropped');
  assert.equal(feed.isJin10FeedDisplayable(baseItem(7, '2026-12-19 17:00:00', { data: { content: '   ' } })), false, 'empty content is dropped');
  assert.equal(feed.isJin10FeedDisplayable(baseItem(8, '2026-12-19 17:00:00', { type: 99 })), false, 'unknown types are dropped');
  assert.equal(feed.isJin10FeedDisplayable(baseItem(9, 'bad-time')), false, 'invalid time is dropped');
  assert.equal(feed.isJin10FeedDisplayable({ ...baseItem(10, '2026-12-19 17:00:00'), type: 1, data: { name: '非农就业', actual: 1 } }), true);
  assert.equal(feed.isJin10FeedDisplayable({ ...baseItem(11, '2026-12-19 17:00:00'), type: 1, data: { name: '' } }), false);
  assert.equal(feed.isJin10FeedDisplayable(null), false);

  const fixedNow = Date.parse('2026-12-19T17:10:00+08:00');
  const recent3 = [0, 1, 2].map(i => baseItem(100 + i, bjTime(fixedNow - (i + 1) * 60000)));
  const older25 = Array.from({ length: 25 }, (_, i) => baseItem(200 + i, bjTime(fixedNow - (11 + i) * 60000)));
  const bootstrapped = feed.selectJin10Bootstrap([...recent3, ...older25], fixedNow);
  assert.equal(bootstrapped.length, 20, 'bootstrap tops up to 20 items');
  assert.deepEqual(Array.from(bootstrapped.slice(-3), item => item.id), ['102', '101', '100'], 'recent items stay and come last');
  assert.equal(bootstrapped[0].id, '216', 'oldest needed item is taken first from older news');
  assert(bootstrapped.every((item, index) => index === 0 || feed.parseJin10FeedTime(item.time) >= feed.parseJin10FeedTime(bootstrapped[index - 1].time)), 'bootstrap is chronological');
  const recent20 = Array.from({ length: 24 }, (_, i) => baseItem(300 + i, bjTime(fixedNow - (i + 1) * 10000)));
  assert.equal(feed.selectJin10Bootstrap([...recent20, ...older25], fixedNow).length, 24, 'recent window alone is enough');
  assert.equal(feed.selectJin10Bootstrap([...older25], fixedNow).length, 20);

  const feedBase = feedRequests.length;
  const listPromise = feed.fetchJin10FlashList();
  assert.equal(feedRequests.length, feedBase + 1);
  const requested = new URL(feedRequests[feedBase].url);
  assert.equal(requested.origin + requested.pathname, 'https://flash-api.jin10.com/get_flash_list');
  assert.equal(requested.searchParams.get('channel'), '-8200');
  assert.equal(requested.searchParams.get('vip'), '1');
  assert.equal(feedRequests[feedBase].options.headers['x-app-id'], 'bVBF4FyRTn5NJF5n');
  assert.equal(feedRequests[feedBase].options.headers['x-version'], '1.0.0');
  assert.equal(feedRequests[feedBase].options.headers.Origin, 'https://www.jin10.com');
  assert(feedRequests[feedBase].options.signal instanceof AbortSignal, 'request carries an abort signal');
  feedRequests[feedBase].gate.resolve(okJson({ status: 200, message: 'OK', data: [baseItem('f1', '2026-12-19 17:00:00')] }));
  assert.equal((await listPromise).length, 1);
  const httpFail = feed.fetchJin10FlashList();
  feedRequests[feedBase + 1].gate.resolve({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(httpFail, /HTTP 503/);
  const payloadFail = feed.fetchJin10FlashList();
  feedRequests[feedBase + 2].gate.resolve(okJson({ status: 400, message: 'rate limited' }));
  await assert.rejects(payloadFail, /rate limited/);

  const printed = [];
  const pendingTimers = new Map();
  let timerSequence = 0;
  const warnings = [];
  const Jin10 = load('src/output/flash-news/impl/Jin10FlushService.ts', {
    '../NewsFlushServiceAbstractClass': {
      default: class { print(text, source) { printed.push({ text, source }); } },
    },
    '../../../service/jin10Feed': feed,
    '../../../shared/log': { default: { info() {}, warn: (...args) => warnings.push(args.join(' ')), error() {}, debug() {} } },
  }, {
    AbortController,
    console: { log() {}, info() {}, error() {}, warn: (...args) => warnings.push(args.join(' ')) },
    setTimeout: (fn, ms) => { const id = ++timerSequence; pendingTimers.set(id, { fn, ms }); return id; },
    clearTimeout: id => { pendingTimers.delete(id); },
  }).default;
  const fireTimer = () => {
    const entry = pendingTimers.entries().next().value;
    pendingTimers.delete(entry[0]);
    entry[1].fn();
    return entry[1].ms;
  };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const reqBase = feedRequests.length;
  const jin10Service = new Jin10({});
  assert.equal(feedRequests.length, reqBase + 1, 'service polls immediately on construction');
  const nowMs = Date.now();
  const liveItems = [
    baseItem('a3', bjTime(nowMs - 60000)),
    baseItem('a2', bjTime(nowMs - 120000)),
    baseItem('a1', bjTime(nowMs - 180000)),
    ...Array.from({ length: 25 }, (_, i) => baseItem(400 + i, bjTime(nowMs - (11 + i) * 60000))),
  ];
  feedRequests[reqBase].gate.resolve(okJson({ status: 200, data: liveItems }));
  await flush();
  assert.equal(printed.length, 20, 'bootstrap publishes 20 items');
  assert.deepEqual(printed.slice(-3).map(item => item.source.data.id), ['a1', 'a2', 'a3'], 'bootstrap is published oldest first');
  assert(printed.every(item => item.source.type === 'jin10' && Number.isFinite(item.source.time) && item.source.time > 0));
  assert(printed[printed.length - 1].text.includes('（https://flash.jin10.com/detail/a3）'), 'content keeps the jin10 detail link');
  assert.equal(pendingTimers.size, 1);
  jin10Service.publishHistory([{ id: 'm1', title: '金十标题', content: '金十正文', time: 1794371696000, important: true }]);
  assert.equal(printed.length, 21);
  assert.equal(printed[20].source.data.history.url, 'https://flash.jin10.com/detail/m1');
  jin10Service.publishHistory([{ id: 'm1', title: '金十标题', content: '金十正文', time: 1794371696000, important: true }]);
  assert.equal(printed.length, 21, 'history entries are deduplicated');

  assert.equal(fireTimer(), 30_000, 'next poll is scheduled after 30s');
  assert.equal(feedRequests.length, reqBase + 2);
  feedRequests[reqBase + 1].gate.resolve(okJson({ status: 200, data: [baseItem('a5', bjTime(nowMs + 60000)), baseItem('a4', bjTime(nowMs + 30000)), ...liveItems] }));
  await flush();
  assert.equal(printed.length, 23);
  assert.deepEqual(printed.slice(-2).map(item => item.source.data.id), ['a4', 'a5'], 'only new items are published, oldest first');
  assert.equal(fireTimer(), 30_000);
  feedRequests[reqBase + 2].gate.resolve(okJson({ status: 200, data: [baseItem('a5', bjTime(nowMs + 60000)), baseItem('a4', bjTime(nowMs + 30000))] }));
  await flush();
  assert.equal(printed.length, 23, 'repeated ids are never republished');
  assert.equal(fireTimer(), 30_000);
  feedRequests[reqBase + 3].gate.resolve({ ok: false, status: 502, json: async () => ({}) });
  await flush();
  assert.equal(printed.length, 23);
  assert.equal(warnings.length, 1, 'poll failures are logged once');
  assert.equal([...pendingTimers.values()][0].ms, 60_000, 'failure backs off the next poll');
  fireTimer();
  assert.equal(feedRequests.length, reqBase + 5);
  const inFlight = feedRequests[reqBase + 4];
  jin10Service.destroy();
  assert.equal(inFlight.options.signal.aborted, true, 'destroy aborts the in-flight request');
  assert.equal(pendingTimers.size, 0, 'destroy clears the scheduled poll');
  inFlight.gate.resolve(okJson({ status: 200, data: [baseItem('late', bjTime(nowMs + 90000))] }));
  await flush();
  assert.equal(printed.length, 23, 'disposed services never publish late responses');
  assert.equal(pendingTimers.size, 0);
  jin10Service.publishHistory([{ id: 'late-history', title: '标题', content: '正文', time: 1794371696000, important: false }]);
  assert.equal(printed.length, 23, 'disposed services never publish history');
  console.log('PASS jin10 public feed filters/bootstrap, polls incrementally, backs off on failure and aborts on destroy');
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
  const fetchPolicy = load('src/shared/fetchPolicy.ts', {});
  const { FetchBridge } = load('src/webview/fetchBridge.ts', { axios: { default: axios2 }, '../shared/fetchPolicy': fetchPolicy }, { AbortController });
  const backendBridge = new FetchBridge(reply => outbound.push(reply));
  const active = backendBridge.request({ sessionId: 'first', url: 'https://proxy.finance.qq.com/data', timeout: 0 });
  assert.equal(requests2[0].options.timeout, 15000);
  backendBridge.cancel('first');
  requests2[0].gate.resolve({ data: 'late', status: 200 }); await active;
  assert.equal(outbound.length, 0); assert.equal(requests2[0].options.signal.aborted, true);
  const disposed = backendBridge.request({ sessionId: 'second', url: 'https://proxy.finance.qq.com/data' });
  backendBridge.dispose(); requests2[1].gate.reject(Error('cancelled')); await disposed;
  assert.equal(outbound.length, 0); assert.equal(requests2[1].options.signal.aborted, true);
  console.log('PASS backend cancels HTTP work and suppresses replies after disposal');

  const rejected = new FetchBridge(reply => outbound.push(reply));
  const beforeBlocked = requests2.length;
  await rejected.request({ sessionId: 'blocked-host', url: 'https://evil.example/steal' });
  await rejected.request({ sessionId: 'blocked-method', url: 'https://proxy.finance.qq.com/data', method: 'DELETE' });
  assert.equal(requests2.length, beforeBlocked, 'non-allowlisted hosts and methods never reach axios');
  assert.equal(outbound.filter(reply => reply.success === false && /不在允许范围/.test(reply.response.message)).length, 2);
  const sanitized = rejected.request({ sessionId: 'sanitized', url: 'https://proxy.finance.qq.com/data', baseURL: 'https://evil.example', proxy: { host: 'evil.example' }, headers: { 'hexin-v': 'token', Host: 'evil.example' } });
  assert.equal(requests2[beforeBlocked].options.baseURL, undefined, 'baseURL overrides are dropped');
  assert.equal(requests2[beforeBlocked].options.proxy, undefined, 'proxy overrides are dropped');
  assert.equal(requests2[beforeBlocked].options.headers['hexin-v'], 'token');
  assert.equal(requests2[beforeBlocked].options.headers.Host, undefined, 'Host overrides are stripped');
  requests2[beforeBlocked].gate.resolve({ data: 'ok', status: 200 }); await sanitized;
  rejected.dispose();
  console.log('PASS bridge allowlist rejects unknown hosts/methods and strips URL-override options');

  for (const lateFailure of [false, true]) {
    const replies = [];
    const reused = new FetchBridge(reply => replies.push(reply));
    const oldIndex = requests2.length;
    const old = reused.request({ sessionId: 'reused', url: 'https://proxy.finance.qq.com/old' });
    reused.cancel('reused');
    const current = reused.request({ sessionId: 'reused', url: 'https://proxy.finance.qq.com/current' });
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
    http: { createServer: () => { servers++; server = new EventEmitter(); server.listen = (...args) => { listenArgs = args; const fn = args[args.length - 1]; fn(); }; server.address = () => ({ port: 16100 }); server.close = fn => { closes++; fn(); }; return server; } },
    'http-proxy-middleware': { createProxyMiddleware: () => () => {} },
    './proxyConfig': { setEastmoneyPort() {}, getEastmoneyPort: () => 16100 },
    '../../shared/findAvailablePort': { findAvailablePort: async () => 16100 }, axios: { default: {} }, cheerio: {},
    '../../shared/fetchPolicy': { isAllowedProxyOrigin: origin => origin === undefined || origin === null || /^vscode-webview/i.test(String(origin)) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(String(origin)) },
    '../../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
    '../../shared/httpClient': { httpGet: async () => ({ data: '', headers: {}, status: 200 }) },
  });
  let listenArgs;
  await Promise.all([startProxyServer(), startProxyServer()]); assert.equal(servers, 1);
  assert.equal(listenArgs[1], '127.0.0.1', 'proxy binds to loopback only');
  server.emit('connection', { on() {}, destroy() { destroyed++; } });
  await disposeProxyServer(); assert.equal(closes, 1); assert.equal(destroyed, 1);
  await disposeProxyServer(); assert.equal(closes, 1);
  await startProxyServer(); assert.equal(servers, 2); await disposeProxyServer();
  console.log('PASS lazy proxy startup coalesces and disposal closes sockets/server');

}
main().catch(error => { console.error(error); process.exitCode = 1; });
