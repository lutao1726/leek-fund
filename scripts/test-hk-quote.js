// Pure Tencent HK quote formatting extracted from StockService.getHKStockData.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const mod = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/explorer/hkQuote.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: mod, require: () => { throw new Error('no deps'); } }, { filename: 'hkQuote.ts' });
const { formatHkQuote } = mod;

const fmt = {
  fixed: () => 2,
  formatNumber: (value, fixed, format) => (format === false ? Number(value).toFixed(fixed) : Number(value).toFixed(fixed)),
  formatTime: time => 'T(' + time + ')',
};

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('formats numeric fields and computes signed updown/percent/symbol', () => {
  const q = formatHkQuote({ code: 'hk00700', name: '腾讯控股', open: 300, yestclose: 290, price: 295, high: 300, low: 288, volume: 1000, amount: 500000, time: 1700000000 }, fmt);
  assert.equal(q.open, '300.00'); assert.equal(q.yestclose, '290.00'); assert.equal(q.price, '295.00');
  assert.equal(q.low, '288.00'); assert.equal(q.high, '300.00');
  assert.equal(q.volume, '1000.00'); assert.equal(q.amount, '500000.00');
  assert.equal(q.time, 'T(1700000000)');
  assert.equal(q.updown, '5.00');
  assert.equal(q.percent, '+1.72');
  assert.equal(q.symbol, '00700');
});

test('negative change keeps sign and two decimals', () => {
  const q = formatHkQuote({ code: 'hk09988', name: '阿里巴巴', open: 100, yestclose: 100, price: 90, high: 101, low: 89, volume: 1, amount: 2, time: 0 }, fmt);
  assert.equal(q.updown, '-10.00');
  assert.equal(q.percent, '-10.00');
});

test('auction fallback: open and price both <= 0 use previous close for updown/percent', () => {
  const q = formatHkQuote({ code: 'hk00001', name: '长和', open: 0, yestclose: 50, price: 0, high: 0, low: 0, time: 0 }, fmt);
  assert.equal(q.price, '0.00', 'displayed price keeps the raw formatted value (fallback only affects change calculation)');
  assert.equal(q.updown, '0.00');
  assert.equal(q.percent, '+0.00');
});

test('missing volume/amount default to zero', () => {
  const q = formatHkQuote({ code: 'hk00005', name: '汇丰', open: '60', yestclose: '61', price: '62', high: '63', low: '59', time: 0 }, fmt);
  assert.equal(q.volume, '0.00'); assert.equal(q.amount, '0.00');
  assert.equal(q.price, '62.00'); assert.equal(q.updown, '1.00');
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} hk quote tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
