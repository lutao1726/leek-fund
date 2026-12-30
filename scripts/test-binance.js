const assert = require('assert').strict;
const fs = require('fs');
const vm = require('vm');
const ts = require('typescript');
const { EventEmitter } = require('events');
function load(file, mocks) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, require: id => {
    if (!(id in mocks)) throw Error('Unexpected dependency ' + id);
    return mocks[id];
  }, Date, Promise, Set, setTimeout: fn => setImmediate(fn) });
  return exports;
}
const binanceCode = /^[A-Z0-9]{2,20}_[A-Z0-9]{2,20}$/;
const cache = { items: [] }, bus = new EventEmitter(), requests = [];
const settings = { 'leek-fund.stockPrice': { ETH_BTC: { name: 'Ether', amount: 0.1, unitPrice: 0.04 } }, 'leek-fund.statusBarStock': ['SOL_USDT', 'sh600519'] };
let active = 0, peak = 0, override = {};
const Service = load('src/explorer/binanceService.ts', {
  '../shared/requestLimit': load('src/shared/requestLimit.ts', {}),
  axios: { default: { get: async (_, options) => {
    const symbols = JSON.parse(options.params.symbols); requests.push(symbols);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (symbols.includes('DOWNUSDT')) throw { response: { status: 503 } };
    if (symbols.includes('BADUSDT')) throw { response: { data: { code: -1121 } } };
    return { data: symbols.map(symbol => ({ symbol, lastPrice: '120', openPrice: '100', prevClosePrice: '105', priceChangePercent: '20', closeTime: Date.now(), ...override })) };
  } } },
  '../globalState': { default: { telemetry: { sendEvent() {} } } },
  '../shared/leekTreeItem': { LeekTreeItem: class { constructor(info) { this.info = info; } } },
  '../shared/typed': { TreeItemType: { BINANCE: 'binance' } },
  '../shared/leekConfig': { LeekFundConfig: { getConfig: (key, fallback) => settings[key] ?? fallback } },
  '../shared/binance': { binanceCode }, './binanceQuotes': { binanceQuotes: cache },
  '../shared/portfolio': { readPositions: raw => Object.keys(raw).map(code => ({ code })) },
  '../shared/utils': { randHeader: () => ({}), sortData: rows => rows },
  '../shared/events': { events: bus },
  './leekService': { LeekService: class {} },
}).default;
(async () => {
  const service = new Service({});
  const input = ['BTC_USDT', 'BAD_USDT'];
  const rows = await service.getData(input, 0);
  assert.deepEqual(input, ['BTC_USDT', 'BAD_USDT']);
  assert.deepEqual(Array.from(rows, row => row.info.code), ['BTC_USDT', 'BAD_USDT', 'ETH_BTC', 'SOL_USDT']);
  assert.equal(rows[0].info.yestclose, '100');
  assert.equal(rows[1].info.price, undefined);
  assert.ok(rows[0].info.time);
  assert.equal(cache.items, rows);
  assert.equal(requests.flat().includes('sh600519'), false);
  settings['leek-fund.stockPrice'] = {};
  settings['leek-fund.statusBarStock'] = [];
  requests.length = 0;
  const list = Array.from({ length: 160 }, (_, i) => 'COIN' + i + '_USDT');
  list[0] = 'BAD_USDT';
  list[20] = 'DOWN_USDT';
  const [large, latest] = await Promise.all([service.getData(list, 0), service.getData(['NEW_USDT'], 0)]);
  assert.equal(peak, 4);
  assert.equal(cache.items, latest);
  assert.deepEqual(Array.from(large, item => item.info.code), list);
  assert.equal(large.filter(item => item.info.price).length, 139);
  assert.equal(requests.filter(batch => batch.includes('DOWNUSDT')).length, 2);
  assert(requests.length <= 20, 'one invalid pair needs at most five splits');
  requests.length = 0;
  const repeated = Array.from({ length: 100 }, (_, i) => 'PAIR' + i + '_USDT');
  const burst = await Promise.all(Array.from({ length: 50 }, () => service.getData(repeated, 0)));
  assert.equal(requests.length, 5, 'queued batches also share one request');
  assert.equal(cache.items, burst[49]);
  assert(burst.every(rows => rows.length === 100 && rows[99].info.code === repeated[99]));
  await service.getData(repeated, 0);
  assert.equal(requests.length, 10, 'completed batches are not cached');
  requests.length = 0;
  await Promise.all([service.getData(['DOWN_USDT'], 0), service.getData(['DOWN_USDT'], 0)]);
  await service.getData(['DOWN_USDT'], 0);
  assert.equal(requests.length, 4, 'each refresh retries a transient failure once');
  const fresh = await service.getData(['BTC_USDT'], 0);
  for (override of [{ closeTime: Date.now() - 700000 }, { closeTime: Date.now() + 120000 },
    { lastPrice: '-1' }, { openPrice: '0' }, { priceChangePercent: 'NaN' }]) {
    const [{ info }] = await service.getData(['BTC_USDT'], 0);
    assert.equal(info.price, undefined);
    assert.equal(info.lastKnown.price, '120');
    assert.equal(info.lastKnown.time, fresh[0].info.time);
    assert.match(info.unavailableQuote, /已过期/);
  }
  override = {};
  assert.equal((await service.getData(['BTC_USDT'], 0))[0].info.price, '120');
  requests.length = 0;
  await Promise.all([service.refreshData(repeated, 0), service.refreshData(['NEW_USDT'], 0)]);
  assert(!requests.flat().includes('PAIR99USDT'));
  assert.equal(cache.items[0].info.code, 'NEW_USDT');
  console.log('PASS Binance rejects invalid prices and timestamps, preserves display-only stale data and skips superseded batches');
  console.log('PASS Binance 50 overlapping refreshes share 5 batches and release after completion');
  console.log('PASS Binance bounded concurrency, selective splits, transient failure and latest cache');
  console.log('PASS Binance includes off-watchlist holdings/status symbols, isolates invalid pairs, preserves input and uses the rolling 24h baseline');
})().catch(error => { console.error(error); process.exitCode = 1; });
