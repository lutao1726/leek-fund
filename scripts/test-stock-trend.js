const assert = require('assert').strict;
const fs = require('fs');
const ts = require('typescript');
require.extensions['.ts'] = (m, p) => m._compile(ts.transpileModule(fs.readFileSync(p, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText, p);
const { parseCandles, watchCandles } = require('../src/service/stockTrendData.ts');
const { localTrendScript } = require('../src/webview/localStockTrend.ts');
const code = 'sz002093';
const rows = [['2025-01-02','10','11','12','9','500'], ['2025-01-03','11','10','12','9','300']];
const east = { rc: 0, data: { market: 0, code: '002093', klines: [...rows.map(row => row.join(',')), '2025-01-04,9,10,8,7,5'] } };
const candles = parseCandles(east, code, 'day', true);
assert.deepEqual(candles.rows, rows);
assert.equal(parseCandles(east, 'sh002093', 'day', true), undefined);
const raw = { code: 0, data: { [code]: { week: rows } } };
assert.deepEqual(parseCandles(raw, code, 'week', false).rows, rows);
assert.equal(parseCandles(raw, code, 'month', false), undefined);
console.log('PASS OHLC checks, market and period isolation');

const messages = [], fields = {}, bars = [];
const buttons = ['minute','day','week','month'].map(period => ({ dataset: { period }, setAttribute(k,v) { this[k] = v; } }));
const ctx = new Proxy({ fillRect: (...args) => bars.push(args), strokeRect: (...args) => bars.push(args) },
  { get: (obj, key) => obj[key] || (() => {}) });
const canvas = fields['trend-canvas'] = { getContext: () => ctx, clientWidth: 640, clientHeight: 340,
  getBoundingClientRect: () => ({ left: 0 }), setAttribute() {} };
const observer = class { observe() {} };
let state;
const env = {
  viewId: 'test', api: { getState: () => state, setState: value => { state = value; } },
  document: { querySelectorAll: () => buttons, getElementById: id => fields[id] ||= {} },
  ResizeObserver: observer, MutationObserver: observer, window: { devicePixelRatio: 2 },
  getComputedStyle: () => ({ getPropertyValue: () => '' }), post: (command, data) => messages.push({ command, ...data })
};
const mount = () => new Function(...Object.keys(env), localTrendScript + '\nreturn updateTrend;')(...Object.values(env));
const update = mount();
update({ snapshot: { source: 'test', date: '2025-01-03', points: [{ minute: 570, price: 10 }] } });
for (const item of buttons.slice(1)) {
  const period = item.dataset.period;
  item.onclick();
  assert.equal(messages.at(-1).period, period);
  assert.equal(messages.at(-1).restart, true);
  update({ period, candles });
  assert.match(fields['trend-data-time'].textContent, /2025-01-03/);
  canvas.onpointermove({ clientX: 62 });
  assert.match(fields['trend-data-time'].textContent, /2025-01-02/);
  canvas.onpointerleave();
}
assert.ok(bars.length >= 12 && bars.flat().every(Number.isFinite));
update({ period: 'week', status: 'error' });
assert.doesNotMatch(fields['trend-status'].textContent, /失败/);
update({ period: 'month', status: 'error' });
assert.match(fields['trend-status'].textContent, /保留上次月线/);
mount();
assert.equal(fields['trend-heading'].textContent, '月线');
buttons[0].onclick();
assert.match(fields['trend-data-time'].textContent, /09:30/);
console.log('PASS period buttons, candle and volume rendering, hover, late response, retry cache and restoration');

(async () => {
  const market = require('../src/service/marketData.ts');
  for (const [period, interval] of [['day',101], ['week',102], ['month',103]]) {
    const controller = new AbortController();
    const calls = [];
    market.fetchMarketJSON = async url => {
      calls.push(url);
      if (calls.length === 1) throw Error('offline');
      return { code: 0, data: { [code]: { [period]: rows } } };
    };
    await watchCandles(code, period, controller.signal, data => {
      controller.abort();
      assert.deepEqual(data.rows, rows);
    });
    assert.equal(new URL(calls[0]).searchParams.get('klt'), String(interval));
    assert.ok(calls[1].includes(code + ',' + period + ','));
  }
  console.log('PASS day/week/month request mapping, fallback and cancellation');
})().catch(error => { console.error(error); process.exitCode = 1; });
