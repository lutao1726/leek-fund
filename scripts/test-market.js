const fs = require('fs');
const vm = require('vm');
const assert = require('assert').strict;
const ts = require('typescript');
const { EventEmitter } = require('events');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, file);
const market = require('../src/shared/market.ts');
const { MarketDataService } = require('../src/service/marketData.ts');
const { layoutMarketMap } = require('../template-packages/leek-center/src/utils/market.ts');
const { summarizeLimitUp } = require('../template-packages/leek-center/src/utils/limitUp.ts');
const { watchMatches } = require('../src/shared/researchWatch.ts');
const { sectorBreadth, closedSectorSnapshot, buildSectorRadar } = require('../src/shared/sectorRadar.ts');
const tests = []; const test = (name, run) => tests.push([name, run]);
const signal = () => new AbortController().signal;
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { resolve, reject, promise }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const board = (i = 0) => ({ f12: 'BK' + String(1000 + i), f14: '行业' + i, f2: 100, f3: 0, f8: 1, f20: 1e10, f62: -2e8, f124: 1793950770 });
const stock = (i = 0) => ({ f12: String(600000 + i), f13: 1, f14: '股票' + i, f2: 10, f3: 0, f6: 1e8, f8: 1, f20: 1e10, f62: -1e6, f124: 1793950770 });
const envelope = (rows, total = rows.length) => ({ rc: 0, data: { diff: rows, total } });

test('watch prices accept only unadjusted closed days and exclude conflicting duplicates', async () => {
  const service = new MarketDataService(async url => {
    assert.equal(new URL(url).searchParams.get('param'), 'sh600519,day,,,400,');
    return { code: 0, data: { sh600519: { day: [['2026-11-09', 1, 9], ['2026-11-10', 1, 11],
      ['2026-11-10', 1, 12], ['2026-11-11', 1, 15]], qfqday: [['2026-11-09', 1, 100]] } } };
  }, () => Date.parse('2026-11-11T15:04:00+08:00'));
  assert.deepEqual((await service.conditionCloses('sh600519', signal())).data, { '2026-11-09': 9 });
});

test('limit-up snapshots use consecutive index sessions and retain the requested historical date', async () => {
  const calls = [];
  const row = (c, n, lbc, extra = {}) => ({ c, m: 0, n, lbc, fbt: 92500, lbt: 100000, zbc: 1, amount: 100, ...extra });
  const service = new MarketDataService(async url => {
    const parsed = new URL(url);
    if (parsed.hostname === 'web.ifzq.gtimg.cn') {
      return { code: 0, data: { sh000001: { day: [['2026-11-06'], ['2026-11-09']] } } };
    }
    const date = parsed.searchParams.get('date');
    calls.push(date);
    const pool = date === '20261106'
      ? [row('000001', '示例甲', 1), row('000002', '示例乙', 2), row('000003', '*ST示例', 1)]
      : [row('000001', '示例甲', 2), row('000003', '*ST示例', 2)];
    return { rc: 0, data: { qdate: 20261109, tc: pool.length, pool } };
  }, () => Date.parse('2026-11-09T07:30:00Z'));
  const { data: [currentDate, previousDate] } = await service.limitUpDates(signal());
  const current = (await service.limitUpPool(currentDate, signal())).data;
  const previous = (await service.limitUpPool(previousDate, signal())).data;
  assert.deepEqual(calls, ['20261109', '20261106']);
  assert.equal(previous.tradeDate, '2026-11-06');
  assert.equal(current.items[0].firstSeal, '09:25:00');
  const summary = summarizeLimitUp(current, previous, false);
  assert.equal(summary.count, 1);
  assert.equal(summary.reopened, 1);
  assert.equal(summary.turnover, 100);
  assert.deepEqual(summary.promotions, [{ from: 1, base: 1, advanced: 1 }, { from: 2, base: 1, advanced: 0 }]);
  assert.equal(summarizeLimitUp(current, previous, true).promotions[0].base, 2);
  assert.throws(() => service.limitUpPool('2026-02-30', signal()));
  service.dispose();
});

test('limit-up snapshots distinguish empty, incomplete, and unpublished pools', async () => {
  const { parseLimitUpPool } = require('../src/shared/limitUp.ts');
  const date = '2026-11-11';
  const payload = (qdate, tc, pool) => ({ rc: 0, data: { qdate, tc, pool } });
  const empty = parseLimitUpPool(payload(20261111, 0, null), date);
  const incomplete = parseLimitUpPool(payload(20261111, 3, [{ c: '000001', m: 0, n: '测试', lbc: 1 }]), date);
  assert.deepEqual(empty, { tradeDate: date, items: [], partial: false });
  assert.equal(incomplete.partial, true);
  assert.equal(summarizeLimitUp(incomplete, empty, false).turnover, undefined);
  assert.deepEqual(summarizeLimitUp(empty, incomplete, false).promotions, []);
  assert.throws(() => parseLimitUpPool(payload(20261110, 0, []), date), /有效涨停池/);
});

test('breadth joins prior-day symbols, counts the final break pool once, and only saves closed snapshots', async () => {
  let now = Date.parse('2026-11-11T06:55:00Z');
  let storage = [];
  const row = (c, n, lbc, zdp) => ({ c, m: 0, n, lbc, zdp });
  const a = row('000001', '样本甲', 2, 0);
  const b = row('000002', '样本乙', 1, -5);
  const st = row('000003', '*ST样本', 1, 5);
  const other = row('000004', '样本丙', 1, 4);
  const service = new MarketDataService(async url => {
    const parsed = new URL(url);
    const path = parsed.pathname;
    if (parsed.hostname === 'web.ifzq.gtimg.cn') return {
      code: 0, data: { sh000001: { day: [['2026-11-10'], ['2026-11-11']] } },
    };
    const pool = path === '/getTopicZTPool'
      ? (parsed.searchParams.get('date') === '20261111' ? [{ ...a, lbc: 3 }, st] : [a, b, st, other])
      : path === '/getTopicZBPool' ? [a, b]
        : path === '/getTopicDTPool' ? [] : [a, b, st];
    if (path === '/getTopicDTPool') assert.equal(parsed.searchParams.get('sort'), 'fund:asc');
    return { rc: 0, data: { tc: pool.length, qdate: 20261111, pool } };
  }, () => now);
  service.initialize({ get: () => storage, update: async (_, rows) => { storage = rows; } });
  const current = await service.limitMetrics('2026-11-11', '2026-11-10', signal());
  assert.equal(current.data.closed, false);
  assert.equal(storage.length, 0);
  assert.equal(current.data.excludingST.breakRate, 50);
  assert.equal(current.data.excludingST.limitDown, 0);
  assert.deepEqual(current.data.excludingST.feedback.all, { mean: -2.5, quoted: 2, total: 3 });
  assert.deepEqual(current.data.excludingST.feedback.consecutive, { mean: 0, quoted: 1, total: 1 });
  assert.equal(current.data.includingST.feedback.all.total, 4);
  now = Date.parse('2026-11-11T07:06:00Z');
  const closed = await service.limitMetrics('2026-11-11', '2026-11-10', signal(), true);
  assert.equal(closed.data.closed, true);
  assert.equal(storage.length, 1);
  assert.equal((await service.backfillLimitHistory(signal())).rows.length, 1);
  await assert.rejects(service.limitMetrics('2026-11-11', '2026-11-09', signal()), /相邻交易日/);
  service.dispose();
});

test('research watch distinguishes a crossing from an existing level and verifies close thresholds inclusively', () => {
  const rule = { mode: 'cross', direction: 'up', threshold: 10 };
  assert.equal(watchMatches(rule, 10), false);
  assert.equal(watchMatches(rule, 10, 9), true);
  assert.equal(watchMatches(rule, 11, 10), false);
  assert.equal(watchMatches({ ...rule, direction: 'down' }, 10, 11), true);
  assert.equal(watchMatches({ ...rule, mode: 'close' }, 10), true);
  assert.equal(watchMatches({ ...rule, mode: 'close' }, 9), false);
});

test('wire normalization preserves zeros, negative flow, Beijing prefixes and source times', () => {
  const result = market.parseBoard(board(), 'industry');
  assert.equal(result.percent, 0); assert.equal(result.netInflow, -2e8); assert.equal(result.quoteTime, '2026-11-06T07:39:30.000Z');
  assert.equal(market.parseStock({ ...stock(), f12: '920085', f13: 0 }).code, 'bj920085');
  assert.equal(market.stockCode('000001', null), undefined);
  assert.equal(market.marketNumber('-'), undefined); assert.equal(market.marketNumber(''), undefined);
  assert.equal(market.parseStock({ ...stock(), f13: 116 }), undefined);
});

test('the Beijing cloud scope isolates Beijing listings and preserves market-cap pagination', async () => {
  const service = new MarketDataService(async url => {
    const query = new URL(url).searchParams;
    assert.equal(query.get('fs'), 'm:0+t:81+s:2048');
    assert.equal(query.get('fid'), 'f20');
    assert.equal(query.get('pn'), '2');
    return envelope([{ ...stock(), f12: '920085', f13: 0 }], 365);
  });
  try {
    const { data } = await service.universe('beijing', 2, signal());
    assert.equal(data.items[0].code, 'bj920085');
    assert.equal(data.total, 365);
    assert.equal(data.page, 2);
  } finally {
    service.dispose();
  }
});

test('a reset mid-pagination reloads boards from one data-center snapshot and normalizes raw units', async () => {
  const attempts = [];
  const service = new MarketDataService(async url => {
    const parsed = new URL(url);
    attempts.push(parsed.hostname);
    if (parsed.hostname === 'push2.eastmoney.com') {
      if (parsed.searchParams.get('pn') === '1') return envelope([board(9)], 101);
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    assert.equal(parsed.pathname, '/dataapi/bkzj/getbkzj');
    assert.equal(parsed.searchParams.get('code'), 'm:90+t:2+f:!50');
    assert.equal(parsed.searchParams.get('key').split(',')[0], 'f3');
    return envelope([{ ...board(1), f1: 2, f2: 418205, f3: -125, f8: 326, f22: 16 }]);
  });
  try {
    const { data } = await service.boards('industry', signal());
    assert.deepEqual(attempts, ['push2.eastmoney.com', 'push2.eastmoney.com', 'data.eastmoney.com']);
    assert.equal(data.partial, false);
    assert.deepEqual(data.items.map(row => row.code), ['BK1001']);
    assert.equal(data.items[0].price, 4182.05);
    assert.equal(data.items[0].percent, -1.25);
    assert.equal(data.items[0].turnoverRate, 3.26);
    assert.equal(data.items[0].speed, 0.16);
    assert.equal(data.items[0].marketCap, 1e10);
  } finally {
    service.dispose();
  }
});

test('backup stock lists use the vendor ranking and paginate only the rows actually available', async () => {
  let primaryCalls = 0;
  let backupCalls = 0;
  const service = new MarketDataService(async url => {
    const parsed = new URL(url);
    if (parsed.hostname === 'push2.eastmoney.com') {
      primaryCalls++;
      throw new Error('socket hang up');
    }
    backupCalls++;
    assert.equal(parsed.searchParams.get('key').split(',')[0], 'f20');
    return envelope(Array.from({ length: 600 }, (_, i) => ({ ...stock(i), f1: 2, f2: 1000, f3: 150 })), 5900);
  });
  try {
    const first = await service.universe('all', 1, signal());
    const second = await service.universe('all', 2, signal());
    const beyond = await service.universe('all', 20, signal());
    assert.equal(primaryCalls, 1);
    assert.equal(backupCalls, 1);
    assert.equal(first.data.availableTotal, 600);
    assert.equal(first.data.total, 5900);
    assert.equal(first.data.partial, true);
    assert.equal(second.data.items[0].code, 'sh600100');
    assert.equal(second.data.items[0].percent, 1.5);
    assert.equal(beyond.data.page, 6);
    assert.equal(beyond.data.items[0].code, 'sh600500');
  } finally {
    service.dispose();
  }
});
test('vendor envelopes distinguish empty markets, malformed payloads and keyed rows', () => {
  assert.deepEqual(market.vendorRows({ rc: 0, data: { total: 0, diff: null } }).rows, []);
  assert.equal(market.vendorRows({ rc: 0, data: { total: 1, diff: { '0': stock() } } }).rows.length, 1);
  assert.throws(() => market.vendorRows({ rc: 1, data: null }));
  assert.throws(() => market.vendorRows({ rc: 0, data: { total: 1, diff: [] } }));
});
test('board loading follows pagination, deduplicates and records partial coverage', async () => {
  const calls = [];
  const service = new MarketDataService(async url => {
    const p = Number(new URL(url).searchParams.get('pn')); calls.push(p);
    return envelope(p === 1 ? Array.from({ length: 100 }, (_, i) => board(i)) : [board(99), board(100), { f12: 'invalid' }], 103);
  });
  const result = await service.boards('industry', signal());
  assert.deepEqual(calls, [1, 2]); assert.equal(result.data.items.length, 101); assert.equal(result.data.partial, true);
  service.dispose();
});
test('cache expiration and explicit refresh have bounded, observable request counts', async () => {
  let clock = 100000; let calls = 0;
  const service = new MarketDataService(async () => { calls++; return envelope([stock()]); }, () => clock);
  const first = await service.members('BK0475', 1, signal());
  assert.equal(await service.members('BK0475', 1, signal()), first); assert.equal(calls, 1);
  clock += 15001; await service.members('BK0475', 1, signal()); assert.equal(calls, 2);
  await service.members('BK0475', 1, signal(), true); assert.equal(calls, 3); service.dispose();
});
test('shared reads coalesce; cancelling one page does not cancel another page', async () => {
  const pending = defer(); let calls = 0; let upstream;
  const service = new MarketDataService(async (_, token) => { calls++; upstream = token; return pending.promise; });
  const a = new AbortController(); const b = new AbortController();
  const first = service.members('BK0475', 1, a.signal); const second = service.members('BK0475', 1, b.signal);
  await tick(); assert.equal(calls, 1); a.abort(); await assert.rejects(first);
  assert.equal(upstream.aborted, false); pending.resolve(envelope([stock()]));
  assert.equal((await second).data.items.length, 1); assert.equal(service.activeRequests, 0); service.dispose();
});
test('cancelling the last reader aborts transport and cannot contaminate a replacement request', async () => {
  const old = defer(); const replacement = defer(); const tokens = [];
  const service = new MarketDataService(async (_, token) => { tokens.push(token); return tokens.length === 1 ? old.promise : replacement.promise; });
  const controller = new AbortController(); const first = service.members('BK0475', 1, controller.signal);
  await tick(); controller.abort(); await assert.rejects(first); assert.equal(tokens[0].aborted, true);
  const next = service.members('BK0475', 1, signal()); await tick();
  old.resolve(envelope([{ ...stock(), f14: '过期响应' }]));
  replacement.resolve(envelope([{ ...stock(), f14: '最新响应' }]));
  assert.equal((await next).data.items[0].name, '最新响应');
  assert.equal((await service.members('BK0475', 1, signal())).data.items[0].name, '最新响应'); service.dispose();
});
test('failures retain the original snapshot timestamp and mark it stale', async () => {
  let fail = false; const service = new MarketDataService(async () => { if (fail) throw new Error('source offline'); return envelope([stock()]); });
  const first = await service.members('BK0475', 1, signal()); fail = true;
  const fallback = await service.members('BK0475', 1, signal(), true);
  assert.equal(fallback.stale, true); assert.equal(fallback.fetchedAt, first.fetchedAt); assert.equal(fallback.error, 'source offline');
  await assert.rejects(service.members('BK0476', 1, signal())); service.dispose();
});

test('failed refreshes retain stale status and briefly coalesce sequential retries without delaying explicit refresh', async () => {
  let clock = 100000; let calls = 0; let fail = false;
  const service = new MarketDataService(async () => {
    calls++;
    if (fail) throw new Error('source offline');
    return envelope([stock()]);
  }, () => clock);
  try {
    const first = await service.members('BK0475', 1, signal());
    fail = true;
    const fallback = await service.members('BK0475', 1, signal(), true);
    assert.equal(await service.members('BK0475', 1, signal()), fallback);
    assert.equal(fallback.stale, true);
    assert.equal(fallback.fetchedAt, first.fetchedAt);
    assert.equal(calls, 2);
    clock += 4999;
    assert.equal((await service.members('BK0475', 1, signal())).stale, true);
    assert.equal(calls, 2);
    clock++;
    const retry = await service.members('BK0475', 1, signal());
    assert.equal(retry.stale, true);
    assert.equal(retry.fetchedAt, first.fetchedAt);
    assert.equal(calls, 3);
    assert.equal(await service.members('BK0475', 1, signal()), retry);
    assert.equal(calls, 3);
    fail = false;
    const recovered = await service.members('BK0475', 1, signal(), true);
    assert.equal(calls, 4);
    assert.equal(recovered.stale, false);
    assert.equal(recovered.error, undefined);
    assert.notEqual(recovered.fetchedAt, first.fetchedAt);
  } finally { service.dispose(); }
});
test('one board category failure yields a labelled partial overview instead of discarding the other category', async () => {
  const service = new MarketDataService(async url => {
    if (new URL(url).searchParams.get('fs').includes('t:3')) throw new Error('concept offline');
    return envelope([board()]);
  });
  const result = await service.overview(signal()); assert.equal(result.data.industry.length, 1);
  assert.equal(result.data.concept.length, 0); assert.equal(result.stale, true); assert.equal(result.data.errors.length, 1); service.dispose();
});
test('board quote uses the verified ulist dictionary and preserves CNY net-inflow units', async () => {
  const service = new MarketDataService(async url => {
    assert.equal(new URL(url).pathname, '/api/qt/ulist.np/get');
    return envelope([{ ...board(), f12: 'BK0475', f62: 852760576 }]);
  });
  const result = await service.boardQuote('BK0475', signal()); assert.equal(result.data.netInflow, 852760576); service.dispose();
});
test('anomalies use literal CSV types so the provider does not silently return only its first type', async () => {
  const service = new MarketDataService(async url => {
    assert.equal(url.includes('%2C'), false);
    const types = new URL(url).searchParams.get('type').split(',').map(Number); assert.equal(types.length, 22);
    return { rc: 0, data: { tc: 2, allstock: [{ tm: 145654, c: '000017', m: 0, n: '股票A', t: 32, i: 'a' }, { tm: 145655, c: '600519', m: 1, n: '股票B', t: 8, i: 'b' }] } };
  });
  const result = await service.changes('all', undefined, 1, signal());
  assert.equal(result.data.items.length, 2); assert.equal(result.data.items[0].date, undefined); assert.equal(result.data.items[0].time, '14:56:54');
  assert.equal(result.data.items[0].direction, 'up'); assert.equal(result.data.items[1].direction, 'down'); service.dispose();
});
test('anomaly normalization removes duplicate/unknown records without inventing a trading date', () => {
  const row = { tm: 93100, c: '000001', m: 0, n: '股票', t: 8201, i: 'x' };
  const data = market.parseChanges({ rc: 0, data: { tc: 4, allstock: [row, row, null, { ...row, t: -1 }] } }, 1);
  assert.equal(data.items.length, 1); assert.equal(data.items[0].date, undefined); assert.equal(data.partial, true);
  assert.equal(market.parseChanges({ rc: 0, data: { tc: 0, allstock: null } }, 1).items.length, 0);
});
test('company failure still returns verified quote and independently labelled missing profile', async () => {
  const service = new MarketDataService(async url => {
    if (url.includes('datacenter')) throw new Error('profile offline');
    return { rc: 0, data: { f57: '600519', f58: '测试', f43: 100, f170: 1, f129: '概念A,概念B', f86: 1793950770 } };
  });
  const result = await service.profile('sh600519', signal());
  assert.equal(result.data.quote.price, 100); assert.deepEqual(result.data.concepts, ['概念A', '概念B']);
  assert.equal(result.data.description, undefined); assert.equal(result.stale, true); service.dispose();
});
test('input validation rejects injection, non-A stocks, invalid pages and prototype scope keys', () => {
  const service = new MarketDataService(async () => { throw new Error('must not request'); });
  assert.throws(() => service.members('BK0475&fs=bad', 1, signal()));
  assert.throws(() => service.profile('hk00700', signal()));
  for (const code of ['sh000001', 'sz399001', 'sh510300', 'sz159915', 'sz600519']) assert.throws(() => service.profile(code, signal()), /指数、基金/);
  assert.throws(() => service.leaders(0, signal())); assert.throws(() => service.leaders(1.5, signal()));
  assert.throws(() => service.universe('toString', 1, signal())); service.dispose();
});
test('heatmap rectangles conserve area, respect weights and never allocate missing capitalization', () => {
  const tiles = [{ id: 'a', name: 'A', weight: 4 }, { id: 'b', name: 'B', weight: 1 }, { id: 'bad', name: 'missing', weight: 0 }];
  const rects = layoutMarketMap(tiles, 100, 60); assert.equal(rects.length, 2);
  assert.ok(Math.abs(rects.reduce((sum, rect) => sum + rect.width * rect.height, 0) - 6000) < 1e-8);
  assert.ok(Math.abs(rects[0].width * rects[0].height / (rects[1].width * rects[1].height) - 4) < 1e-8);
  assert.equal(layoutMarketMap(tiles, 0, 60).length, 0);
});

function fixture(service) {
  const state = { 'leek-fund.stocks': ['sh600519'], 'leek-fund.followedBoards': [] }; const events = new EventEmitter();
  const prefs = { LeekFundConfig: { getConfig: (key, fallback) => state[key] ?? fallback, setConfig: async (key, value) => { state[key] = value; events.emit('onDidChangeConfiguration'); } } };
  const exports = {};
  const mocks = { '../../service/marketData': { marketData: service }, '../../shared/market': market, '../../shared/leekConfig': prefs, '../../shared/utils': { events }, '../../shared/events': { events } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/webview/leek-center/market-service.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { exports, require: id => { if (!(id in mocks)) throw new Error('Unexpected ' + id); return mocks[id]; }, AbortController, console }, { filename: 'market-service.ts' });
  const listeners = {}; const sent = [];
  const panel = { visible: true, webview: { postMessage: value => sent.push(value), onDidReceiveMessage: callback => { listeners.message = callback; return { dispose() {} }; } }, onDidChangeViewState: callback => { listeners.visible = callback; return { dispose() {} }; }, onDidDispose: callback => { listeners.dispose = callback; return { dispose() {} }; } };
  const bridge = new exports.MarketBridge(panel, service);
  return { state, events, sent, panel, bridge, listeners, preferences: exports.marketPreferences };
}
test('follow and add-stock mutations persist concurrently without losing first-batch watchlist data', async () => {
  const service = new MarketDataService(async () => envelope([])); const f = fixture(service);
  await Promise.all([f.preferences.change('follow', { code: 'BK0475', follow: true }, signal()), f.preferences.change('follow', { code: 'BK0477', follow: true }, signal()), f.preferences.change('addStock', { code: 'sz000001' }, signal())]);
  assert.deepEqual(Array.from(f.state['leek-fund.followedBoards']), ['BK0475', 'BK0477']);
  assert.deepEqual(Array.from(f.state['leek-fund.stocks']), ['sh600519', 'sz000001']);
  f.bridge.dispose(); service.dispose();
});
test('hidden panels abort pending work, suppress late replies and resume with a fresh request', async () => {
  const waits = []; const service = new MarketDataService(async (_, token) => { const wait = defer(); waits.push({ ...wait, token }); return wait.promise; });
  const f = fixture(service);
  const first = f.bridge.receive({ command: 'marketRequest', data: { id: 'one', channel: 'members', action: 'members', params: { code: 'BK0475', page: 1 } } });
  await tick(); f.panel.visible = false; f.listeners.visible(); assert.equal(waits[0].token.aborted, true);
  waits[0].resolve(envelope([stock()])); await first;
  assert.equal(f.sent.some(message => message.command === 'marketReply' && message.data.id === 'one'), false);
  f.panel.visible = true; f.listeners.visible();
  const next = f.bridge.receive({ command: 'marketRequest', data: { id: 'two', channel: 'members', action: 'members', params: { code: 'BK0475', page: 1 } } });
  await tick(); waits[1].resolve(envelope([stock()])); await next;
  assert.equal(f.sent.some(message => message.command === 'marketReply' && message.data.id === 'two' && message.data.success), true);
  f.bridge.dispose(); assert.equal(f.events.listenerCount('onDidChangeConfiguration'), 0); service.dispose();
});
test('rapid channel replacement does not exhaust the per-panel request budget', async () => {
  const waits = []; const service = new MarketDataService(async () => { const wait = defer(); waits.push(wait); return wait.promise; }); const f = fixture(service);
  const requests = [];
  for (let i = 0; i < 12; i++) { requests.push(f.bridge.receive({ command: 'marketRequest', data: { id: 'request-' + i, channel: 'members', action: 'members', params: { code: 'BK0475', page: i + 1 } } })); await tick(); }
  waits.forEach(wait => wait.resolve(envelope([stock()]))); await Promise.all(requests);
  assert.equal(f.sent.some(message => message.data?.error?.includes('过多')), false);
  assert.equal(f.sent.filter(message => message.command === 'marketReply').length, 1); f.bridge.dispose(); service.dispose();
});

const radarNow = Date.parse('2026-11-11T15:06:00+08:00');
const radarBoard = extra => ({ code: 'BK1000', name: '测试行业', kind: 'industry', percent: 1, rising: 6, falling: 4, quoteTime: '2026-11-11T07:00:00Z', ...extra });
const radarOverview = extra => ({ industry: [radarBoard({})], concept: [], errors: [], partial: false, ...extra });
const radarSnapshot = (tradeDate, percent) => ({ tradeDate, capturedAt: tradeDate + 'T07:06:00Z', boards: [radarBoard({ percent })] });

test('sector breadth excludes unknown and flat-only samples and preserves true zero breadth', () => {
  assert.equal(sectorBreadth(radarBoard({})), 60);
  assert.equal(sectorBreadth(radarBoard({ rising: 0 })), 0);
  for (const change of [{ rising: undefined }, { falling: -1 }, { rising: 1.5 }, { rising: 0, falling: 0 }]) assert.equal(sectorBreadth(radarBoard(change)), undefined);
});

test('sector snapshots require complete same-date closing quotes and never capture intraday or future data', () => {
  const dates = ['2026-11-11', '2026-11-10'];
  const complete = closedSectorSnapshot(radarOverview(), dates, radarNow);
  assert.equal(complete.tradeDate, '2026-11-11'); assert.equal(complete.boards.length, 1);
  assert.equal(closedSectorSnapshot(radarOverview(), dates, radarNow - 10 * 60000), undefined);
  for (const change of [{ quoteTime: undefined }, { quoteTime: '2026-11-10T07:00:00Z' }, { quoteTime: '2026-11-11T06:59:00Z' }, { quoteTime: '2026-11-11T08:00:00Z' }, { percent: undefined }]) {
    assert.equal(closedSectorSnapshot(radarOverview({ industry: [radarBoard(change)] }), dates, radarNow), undefined);
  }
  assert.equal(closedSectorSnapshot(radarOverview({ partial: true }), dates, radarNow), undefined);
  assert.equal(closedSectorSnapshot(radarOverview({ errors: ['概念缺失'] }), dates, radarNow), undefined);
});

test('sector continuity follows trading sessions across weekends, stops on gaps and never treats live gains as closed gains', () => {
  const dates = ['2026-11-11', '2026-11-10', '2026-11-09', '2026-11-06'];
  const history = [radarSnapshot(dates[0], 1), radarSnapshot(dates[1], 2), radarSnapshot(dates[2], 3), radarSnapshot(dates[3], -1)];
  const before = JSON.stringify(history);
  let row = buildSectorRadar(radarOverview(), history, dates, radarNow).rows[0];
  assert.equal(row.positiveDays, 3); assert.equal(row.incompleteStreak, false);
  row = buildSectorRadar(radarOverview(), history.filter(item => item.tradeDate !== dates[1]), dates, radarNow).rows[0];
  assert.equal(row.positiveDays, 1); assert.equal(row.incompleteStreak, true); assert.equal(row.history[1].percent, undefined);
  row = buildSectorRadar(radarOverview(), history.slice(1), dates, radarNow).rows[0]; assert.equal(row.positiveDays, undefined);
  row = buildSectorRadar(radarOverview(), history.slice(1), dates, radarNow - 3600000).rows[0]; assert.equal(row.positiveDays, 2);
  assert.equal(JSON.stringify(history), before);
});

test('sector zero breaks a streak and industry/concept identities never mix', () => {
  const overview = radarOverview({ concept: [radarBoard({ kind: 'concept' })] });
  const row = buildSectorRadar(overview, [radarSnapshot('2026-11-11', 0)], ['2026-11-11'], radarNow).rows;
  assert.equal(row[0].positiveDays, 0); assert.equal(row[0].incompleteStreak, false); assert.equal(row[1].positiveDays, undefined);
});

function radarService() {
  const saved = new Map(); let now = radarNow, overview = radarOverview(), stale = false, calendarStale = false, failSave = false, writes = 0;
  const service = new MarketDataService(async () => { throw new Error('unexpected network'); }, () => now);
  service.initialize({ get: (key, fallback) => saved.get(key) || fallback, update: async (key, value) => { writes++; if (failSave) throw new Error('disk'); saved.set(key, value); } });
  service.overview = async () => ({ data: overview, stale, fetchedAt: new Date(now).toISOString() });
  service.limitUpDates = async () => ({ data: ['2026-11-11', '2026-11-10'], stale: calendarStale });
  return { service, saved, get writes() { return writes; }, setOverview: value => { overview = value; }, setStale: value => { stale = value; }, setCalendarStale: value => { calendarStale = value; }, setFailSave: value => { failSave = value; }, setNow: value => { now = value; } };
}

test('sector radar persists daily snapshots, coalesces readers and avoids rewriting unchanged closing data', async () => {
  const h = radarService();
  const values = await Promise.all([h.service.sectorRadar(signal()), h.service.sectorRadar(signal())]);
  assert.equal(h.writes, 1); assert.equal(values[0].data.radar.rows[0].positiveDays, 1);
  assert.deepEqual(h.saved.get('sectorHistory.v1').map(item => item.tradeDate), ['2026-11-11']);
  h.setNow(radarNow + 60000); await h.service.sectorRadar(signal(), true); assert.equal(h.writes, 1);
  h.setOverview(radarOverview({ industry: [radarBoard({ percent: 2 })] })); h.setNow(radarNow + 120000);
  await h.service.sectorRadar(signal(), true); assert.equal(h.writes, 2); assert.equal(h.saved.get('sectorHistory.v1').length, 1);
  h.service.dispose();
});

test('stale or partial sector refreshes preserve valid history and missing calendars suppress continuity', async () => {
  const h = radarService(); await h.service.sectorRadar(signal()); const original = JSON.stringify(h.saved.get('sectorHistory.v1'));
  h.setNow(radarNow + 60000); h.setStale(true); h.setOverview(radarOverview({ industry: [radarBoard({ percent: -9 })] }));
  assert.equal((await h.service.sectorRadar(signal(), true)).stale, true); assert.equal(h.writes, 1);
  h.setStale(false); h.setOverview(radarOverview({ partial: true })); await h.service.sectorRadar(signal(), true); assert.equal(h.writes, 1);
  h.setCalendarStale(true); const value = await h.service.sectorRadar(signal(), true);
  assert.equal(value.data.radar.rows[0].positiveDays, undefined); assert.equal(value.stale, true);
  assert.equal(JSON.stringify(h.saved.get('sectorHistory.v1')), original); h.service.dispose();
});

test('sector history persistence failures retain current breadth and display a storage limitation', async () => {
  const h = radarService(); h.setFailSave(true); const value = await h.service.sectorRadar(signal());
  assert.equal(value.data.radar.rows[0].breadthPercent, 60); assert.equal(value.data.radar.rows[0].positiveDays, undefined);
  assert(value.data.radar.notes.some(note => note.includes('保存失败'))); h.service.dispose();
});

test('cancelled radar queries cannot persist delayed upstream snapshots', async () => {
  const h = radarService(); const gate = defer(); h.service.overview = () => gate.promise;
  const controller = new AbortController(); const pending = h.service.sectorRadar(controller.signal); await tick(); controller.abort();
  await assert.rejects(pending, /取消/); gate.resolve({ data: radarOverview(), stale: false }); await tick();
  assert.equal(h.writes, 0); h.service.dispose();
});

test('index quotes whitelist exchange identities, preserve missing data and share cache without overlapping requests', async () => {
  let calls = 0; const gate = defer(); let fail = false;
  const rows = [
    { f12: '000001', f13: 1, f14: '上证指数', f2: 3000, f3: 0, f124: 1796000000 },
    { f12: '399001', f13: 0, f14: '深证成指', f2: 10000, f3: '-', f124: 1796000001 },
    { f12: '399006', f13: 0, f14: '创业板指', f2: 2000, f3: 1, f124: '-' },
    { f12: '600519', f13: 1, f14: '非目标股票', f2: 1000, f124: 1796000002 },
  ];
  const service = new MarketDataService(async url => {
    calls++; const query = new URL(url).searchParams;
    assert.equal(query.get('secids'), '1.000001,0.399001,0.399006,1.000688'); assert.equal(query.get('fltt'), '2');
    if (fail) throw new Error('offline'); await gate.promise; return envelope(rows);
  });
  const a = service.indices(signal()), b = service.indices(signal()); gate.resolve();
  const [first, second] = await Promise.all([a, b]); assert.equal(calls, 1);
  assert.deepEqual(first.data.items.map(item => item.code), ['sh000001', 'sz399001', 'sz399006']);
  assert.deepEqual(first.data.missingCodes, ['sh000688']); assert.equal(first.data.items[0].percent, 0);
  assert.equal(first.data.items[1].percent, undefined); assert.equal(first.asOf, undefined);
  assert.equal(second.fetchedAt, first.fetchedAt); await service.indices(signal()); assert.equal(calls, 1);
  fail = true; const fallback = await service.indices(signal(), true); assert.equal(fallback.stale, true);
  assert.equal(fallback.fetchedAt, first.fetchedAt); assert.match(fallback.error, /offline/); service.dispose();
});

test('ambiguous, invalid and wrong-exchange index rows never fabricate missing quotes', async () => {
  let rows = [
    { f12: '000001', f13: 1, f14: '指数一', f2: 3000 }, { f12: '000001', f13: 1, f14: '重复指数', f2: 3100 },
    { f12: '399001', f13: 1, f14: '错误交易所', f2: 10000 },
    { f12: '399006', f13: 0, f14: '无报价', f2: '-' }, { f12: '000688', f13: 1, f14: '科创50', f2: 900 },
  ];
  const service = new MarketDataService(async () => envelope(rows)); const result = await service.indices(signal());
  assert.deepEqual(result.data.items.map(item => item.code), ['sh000688']);
  assert.deepEqual(result.data.missingCodes, ['sh000001', 'sz399001', 'sz399006']); service.dispose();
  const empty = new MarketDataService(async () => envelope([]));
  await assert.rejects(empty.indices(signal()), /可核对/); empty.dispose();
});

test('discovery combines only known data and retains incomplete streaks as lower bounds', () => {
  const { discoverBoards } = require('../template-packages/leek-center/src/utils/marketDiscovery.ts');
  const boards = [
    { code: 'BK1000', name: '扩散', kind: 'industry', percent: 2, netInflow: 100 },
    { code: 'BK1001', name: '背离', kind: 'industry', percent: 3, netInflow: -100 },
    { code: 'BK1002', name: '缺数据', kind: 'industry' },
  ];
  const data = { industry: boards, concept: [], radar: { closedDate: '2026-11-30', rows: [
    { code: 'BK1000', kind: 'industry', breadthPercent: 60, positiveDays: 2, incompleteStreak: true },
    { code: 'BK1001', kind: 'industry', breadthPercent: 70, positiveDays: 1, incompleteStreak: false },
  ] } };
  const original = JSON.stringify(data);
  assert.deepEqual(discoverBoards(data, 'industry', 'expanding', 'percent').rows.map(row => row.board.code), ['BK1000']);
  assert.deepEqual(discoverBoards(data, 'industry', 'diverging', 'percent').rows.map(row => row.board.code), ['BK1001']);
  assert.equal(discoverBoards(data, 'industry', 'persistent', 'streak').rows[0].metric.incompleteStreak, true);
  assert.equal(discoverBoards(data, 'industry', 'all', 'percent', []).matched, 0);
  assert.equal(discoverBoards(data, 'industry', 'all', 'flow').rows[2].board.code, 'BK1002');
  assert.equal(JSON.stringify(data), original);
  delete data.radar.closedDate; assert.equal(discoverBoards(data, 'industry', 'persistent', 'streak').matched, 0);
});

test('indices switch whole providers with verified Tencent identities and preserve zero percent and source dates', async () => {
  let calls = 0;
  const service = new MarketDataService(async url => {
    calls++; const parsed = new URL(url);
    if (parsed.hostname.includes('eastmoney')) throw new Error('socket hang up');
    const code = parsed.searchParams.get('code'); const quote = [];
    quote[1] = '备用指数'; quote[2] = code === 'sh000688' ? 'wrong' : code.slice(2); quote[3] = '3000';
    quote[30] = code === 'sz399006' ? '20260230150000' : '20261130150000'; quote[32] = '0';
    return { code: 0, data: { [code]: { qt: { [code]: quote } } } };
  });
  const [a, b] = await Promise.all([service.indices(signal()), service.indices(signal())]);
  assert.equal(calls, 5); assert.equal(a.data.source, '腾讯财经（备用）'); assert(a.data.notes[0].includes('未合并'));
  assert.equal(a.data.items.length, 3); assert.equal(a.data.items[0].percent, 0);
  assert.equal(a.data.items[0].quoteTime, '2026-11-30T07:00:00.000Z');
  assert.equal(a.data.items[2].quoteTime, undefined); assert.equal(a.asOf, undefined);
  assert.deepEqual(a.data.missingCodes, ['sh000688']); assert.equal(a.fetchedAt, b.fetchedAt); service.dispose();
});

test('partial primary indices remain a single-provider snapshot and cancellation prevents backup requests', async () => {
  let calls = 0;
  const partial = new MarketDataService(async () => { calls++; return envelope([{ f12: '000001', f13: 1, f14: '上证指数', f2: 3000 }]); });
  const result = await partial.indices(signal()); assert.equal(calls, 1); assert.equal(result.data.source, '东方财富');
  assert.equal(result.data.missingCodes.length, 3); partial.dispose();
  const gate = defer(); calls = 0; const cancelled = new MarketDataService(async () => { calls++; return gate.promise; });
  const controller = new AbortController(); const pending = cancelled.indices(controller.signal);
  const rejected = assert.rejects(pending, /取消/); controller.abort(); await rejected;
  gate.reject(new Error('late failure')); await tick(); assert.equal(calls, 1); cancelled.dispose();
});

(async () => { let failed = 0; for (const [name, run] of tests) { try { await run(); console.log('PASS ' + name); } catch (error) { failed++; console.error('FAIL ' + name + '\n' + error.stack); } } console.log(`${tests.length - failed}/${tests.length} market tests passed`); process.exitCode = failed ? 1 : 0; })();
