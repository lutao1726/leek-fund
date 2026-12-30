// Pure quote change (updown/percent) computation extracted from StockService.getStockData.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const mod = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/explorer/quoteChange.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: mod, require: () => { throw new Error('no deps'); } }, { filename: 'quoteChange.ts' });
const { computeQuoteChange } = mod;
const fmt = { formatNumber: (value, fixed) => Number(value).toFixed(fixed) };

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('positive change: updown is price minus previous close and percent carries a plus sign', () => {
  const r = computeQuoteChange({ open: '100.00', yestclose: '100.00', price: '110.00' }, 2, fmt);
  assert.deepEqual({ ...r }, { updown: '10.00', percent: '+10.00' });
});

test('negative change: both values carry a minus sign', () => {
  const r = computeQuoteChange({ open: '100.00', yestclose: '100.00', price: '90.00' }, 2, fmt);
  assert.deepEqual({ ...r }, { updown: '-10.00', percent: '-10.00' });
});

test('auction fallback: open and price both <= 0 use previous close for change (no -100%)', () => {
  const r = computeQuoteChange({ open: '0.00', yestclose: '50.00', price: '0.00' }, 2, fmt);
  assert.deepEqual({ ...r }, { updown: '0.00', percent: '+0.00' });
});

test('only open is zero: price is still used for change', () => {
  const r = computeQuoteChange({ open: '0.00', yestclose: '100.00', price: '105.00' }, 2, fmt);
  assert.deepEqual({ ...r }, { updown: '5.00', percent: '+5.00' });
});

test('fixed precision is respected for both updown and percent', () => {
  const r = computeQuoteChange({ open: '1', yestclose: '3', price: '2' }, 3, { formatNumber: (value, fixed) => Number(value).toFixed(fixed) });
  assert.equal(r.updown, '-1.000');
  assert.equal(r.percent, '-33.33', 'percent is always formatted with two decimals');
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} quote change tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
