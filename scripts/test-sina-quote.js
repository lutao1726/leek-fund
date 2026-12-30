// Pure Sina A-share / US quote field mapping extracted from StockService.getStockData.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const mod = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/explorer/sinaQuote.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: mod, require: () => { throw new Error('no deps'); } }, { filename: 'sinaQuote.ts' });
const { parseGbIndexRow, parseMainlandRow, parseUsRow } = mod;

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('A-share row maps params and is not nodata when price is present', () => {
  const params = [];
  params[0] = '贵州茅台'; params[1] = '1700.00'; params[2] = '1690.00'; params[3] = '1710.00'; params[4] = '1720.00'; params[5] = '1680.00';
  params[8] = '12345'; params[9] = '67890'; params[30] = '2026-12-29'; params[31] = '15:00:00';
  const q = parseMainlandRow('sh600519', params);
  assert.equal(q.nodata, false);
  assert.equal(q.name, '贵州茅台');
  assert.equal(q.open, '1700.00'); assert.equal(q.yestclose, '1690.00'); assert.equal(q.price, '1710.00');
  assert.equal(q.high, '1720.00'); assert.equal(q.low, '1680.00');
  assert.equal(q.volume, '12345'); assert.equal(q.amount, '67890');
  assert.equal(q.time, '2026-12-29 15:00:00');
});

test('A-share missing price falls back to bid1, then to previous close', () => {
  const base = []; base[0] = 'X'; base[2] = '10.00'; base[4] = '10.50'; base[5] = '9.50';
  const withBid = [...base]; withBid[3] = '0'; withBid[6] = '9.98';
  const q1 = parseMainlandRow('sh600000', withBid);
  assert.equal(q1.price, '9.98', 'zero price uses buy1 when available');
  assert.equal(q1.nodata, false);

  const noBid = [...base]; noBid[3] = '0'; noBid[6] = '0';
  const q2 = parseMainlandRow('sh600000', noBid);
  assert.equal(q2.price, '10.00', 'zero price and zero buy1 fall back to previous close');
  assert.equal(q2.nodata, false);
});

test('A-share row with all-zero price/high/low/prev-close is nodata', () => {
  const params = []; params[0] = '无效'; params[1] = '0'; params[2] = '0'; params[3] = '0'; params[4] = '0'; params[5] = '0'; params[6] = '0';
  const q = parseMainlandRow('sh999999', params);
  assert.equal(q.nodata, true);
  assert.equal(q.name, '无效');
});

test('US row: regular session uses params[1]/params[26] and has no after-hours fields', () => {
  const params = [];
  params[0] = '英伟达'; params[1] = '198.69'; params[3] = '2025-11-05 17:27:07'; params[5] = '203.00'; params[6] = '203.97'; params[7] = '197.93'; params[10] = '188919320';
  params[21] = '197.63'; params[22] = '-0.53'; params[26] = '206.88'; params[35] = '198.69';
  const q = parseUsRow('usr_nvda', params, { pre: false, main: true, after: false });
  assert.equal(q.name, '英伟达');
  assert.equal(q.price, '198.69'); assert.equal(q.yestclose, '206.88');
  assert.equal(q.open, '203.00'); assert.equal(q.high, '203.97'); assert.equal(q.low, '197.93');
  assert.equal(q.volume, '188919320'); assert.equal(q.time, '2025-11-05 17:27:07');
  assert.equal(q.afterPrice, ''); assert.equal(q.afterPercent, '');
});

test('US row: pre-market and after-hours pick params[21] and appropriate previous close', () => {
  const params = []; params[0] = 'NVDA'; params[1] = '198.69'; params[5] = '203'; params[6] = '203.97'; params[7] = '197.93'; params[10] = '100';
  params[21] = '197.63'; params[22] = '-0.53'; params[26] = '206.88'; params[35] = '198.69';

  const pre = parseUsRow('usr_nvda', params, { pre: true, main: false, after: false });
  assert.equal(pre.price, '197.63'); assert.equal(pre.yestclose, '198.69');
  assert.equal(pre.afterPrice, '');

  const after = parseUsRow('usr_nvda', params, { pre: false, main: false, after: true });
  assert.equal(after.price, '197.63'); assert.equal(after.yestclose, '198.69');

  const zeroPre = [...params]; zeroPre[21] = '0'; zeroPre[35] = '0';
  const preFallback = parseUsRow('usr_nvda', zeroPre, { pre: true, main: false, after: false });
  assert.equal(preFallback.price, '198.69', 'pre-market falls back to regular price when pre price is zero');
  assert.equal(preFallback.yestclose, '206.88', 'pre-market falls back to params[26] when params[35] is zero');
});

test('US row: outside all sessions records after-hours price/percent without changing regular fields', () => {
  const params = []; params[0] = 'NVDA'; params[1] = '198.69'; params[5] = '203'; params[6] = '203.97'; params[7] = '197.93'; params[10] = '100';
  params[21] = '197.63'; params[22] = '-0.53'; params[26] = '206.88';
  const q = parseUsRow('usr_nvda', params, { pre: false, main: false, after: false });
  assert.equal(q.price, '198.69'); assert.equal(q.yestclose, '206.88');
  assert.equal(q.afterPrice, '197.63'); assert.equal(q.afterPercent, '-0.53');
  const zero = [...params]; zero[21] = '0';
  assert.equal(parseUsRow('usr_nvda', zero, { pre: false, main: false, after: false }).afterPrice, '');
});

test('gb_ index row maps name/price/open/high/low/volume/yesterday close from its own field layout', () => {
  const params = [];
  params[0] = '纳斯达克'; params[1] = '20100.50'; params[5] = '19950.00'; params[6] = '20150.00'; params[7] = '19900.00';
  params[10] = '123456789'; params[26] = '19800.00';
  const q = parseGbIndexRow(params);
  assert.equal(q.name, '纳斯达克');
  assert.equal(q.price, '20100.50');
  assert.equal(q.open, '19950.00');
  assert.equal(q.high, '20150.00');
  assert.equal(q.low, '19900.00');
  assert.equal(q.volume, '123456789');
  assert.equal(q.yestclose, '19800.00');
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} sina quote tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
