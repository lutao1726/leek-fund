// Pure Sina futures quote field mapping extracted from StockService.getStockData.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const mod = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/explorer/futuresQuote.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: mod, require: () => { throw new Error('no deps'); } }, { filename: 'futuresQuote.ts' });
const { isStockIndexFuture, parseDomesticFutures, parseOverseasFutures } = mod;

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('isStockIndexFuture covers CFFEX index and bond futures only', () => {
  for (const code of ['nf_IF0', 'nf_IC0', 'nf_IH0', 'nf_IM0', 'nf_TF0', 'nf_TS0', 'nf_T0', 'nf_TL0']) assert.equal(isStockIndexFuture(code), true, code);
  for (const code of ['nf_AU2412', 'nf_RB2501', 'hf_OIL', 'sh600519']) assert.equal(isStockIndexFuture(code), false, code);
});

test('commodity futures use settlement price as yestclose and params[14] as volume', () => {
  const params = [];
  params[0] = 'PVC2201'; params[2] = '8585.00'; params[3] = '8692.00'; params[4] = '8467.00';
  params[8] = '8675.00'; params[10] = '8821.00'; params[14] = '230643';
  const q = parseDomesticFutures('nf_V2201', params);
  assert.equal(q.name, 'PVC2201');
  assert.equal(q.open, '8585.00'); assert.equal(q.high, '8692.00'); assert.equal(q.low, '8467.00');
  assert.equal(q.price, '8675.00');
  assert.equal(q.yestclose, '8821.00', 'settlement price is used as yesterday close for commodity futures');
  assert.equal(q.yestcallprice, '8821.00');
  assert.equal(q.volume, '230643');
});

test('index futures read open/high/low/close/volume from params[0..4] and trim trailing quote from name', () => {
  const params = [];
  params[0] = '5372.000'; params[1] = '5585.000'; params[2] = '5343.000'; params[3] = '5581.600'; params[4] = '47855';
  params[13] = '5342.800'; params[14] = '5318.000'; params[49] = '中证500指数期货2206"';
  const q = parseDomesticFutures('nf_IC2206', params);
  assert.equal(q.name, '中证500指数期货2206');
  assert.equal(q.open, '5372.000'); assert.equal(q.high, '5585.000'); assert.equal(q.low, '5343.000'); assert.equal(q.price, '5581.600');
  assert.equal(q.volume, '47855');
  assert.equal(q.yestclose, '5342.800'); assert.equal(q.yestcallprice, '5318.000');
});

test('overseas futures fall back to bid price when last price is outside the bid/ask band and handle short rows', () => {
  const params = ['105.306', '', '105.270', '105.290', '105.540', '102.950', '15:51:34', '102.410', '103.500', '250168.000', '5', '2', '2022-05-04', 'WTI纽约原油2206', '28346"'];
  const q = parseOverseasFutures(params);
  assert.equal(q.price, '105.270', 'last price above ask falls back to bid price');
  assert.equal(q.name, 'WTI纽约原油2206');
  assert.equal(q.volume, '28346');
  assert.equal(q.time, '15:51:34'); assert.equal(q.date, '2022-05-04');
  assert.equal(q.open, '103.500'); assert.equal(q.high, '105.540'); assert.equal(q.low, '102.950');
  assert.equal(q.yestclose, '102.410'); assert.equal(q.yestcallprice, '102.410');

  // last price above ask => fallback to bid (params[2])
  const outOfBand = [...params]; outOfBand[0] = '106.000';
  assert.equal(parseOverseasFutures(outOfBand).price, '105.270');
  // last price below bid => fallback to bid
  const lowOut = [...params]; lowOut[0] = '100.000';
  assert.equal(parseOverseasFutures(lowOut).price, '105.270');

  // 14-field row (e.g. hf_XAU): no volume, trailing quote on name
  const short = ['4344.36', '4325.850', '4344.36', '4344.71', '4379.38', '4278.78', '17:09:00', '4325.85', '4328.90', '0', '0', '0', '2025-10-17', '伦敦金（现货黄金）"'];
  const s = parseOverseasFutures(short);
  assert.equal(s.volume, 0);
  assert.equal(s.name, '伦敦金（现货黄金）');
  assert.equal(s.price, '4344.36');
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} futures quote tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
