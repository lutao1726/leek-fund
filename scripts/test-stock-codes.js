// Pure stock-code routing helpers extracted from StockService.fetchData.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const mod = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/explorer/stockCodes.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: mod, require: () => { throw new Error('no deps'); } }, { filename: 'stockCodes.ts' });
const { sanitizeStockCodes, normalizeFuturesCode, splitHKStockCodes, mergeWatchAndHoldingCodes, isMainlandStockCode } = mod;

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('sanitizeStockCodes keeps ASCII codes and reports removed non-ASCII entries', () => {
  const result = sanitizeStockCodes(['sh600519', '贵州茅台', 'hk00700', 'bad code', 'usr_aapl']);
  assert.deepEqual(Array.from(result.valid), ['sh600519', 'hk00700', 'bad code', 'usr_aapl'], 'only non-ASCII characters are filtered');
  assert.deepEqual(Array.from(result.removed), ['贵州茅台']);
});

test('normalizeFuturesCode migrates legacy uppercase and cnf_ prefixes only', () => {
  assert.equal(normalizeFuturesCode('IF0'), 'nf_IF0');
  assert.equal(normalizeFuturesCode('AU2412'), 'nf_AU2412');
  assert.equal(normalizeFuturesCode('cnf_IF0'), 'nf_IF0');
  assert.equal(normalizeFuturesCode('nf_IF0'), 'nf_IF0');
  assert.equal(normalizeFuturesCode('sh600519'), 'sh600519');
  assert.equal(normalizeFuturesCode('hf_OIL'), 'hf_OIL');
});

test('splitHKStockCodes routes hk codes with uppercase body and leaves others untouched', () => {
  const routed = splitHKStockCodes(['sh600519', 'hk00700', 'hkHSI', 'usr_ixic', 'nf_IF0']);
  assert.deepEqual(Array.from(routed.mainland), ['sh600519', 'usr_ixic', 'nf_IF0']);
  assert.deepEqual(Array.from(routed.hk), ['hk00700', 'hkHSI']);
});

test('mergeWatchAndHoldingCodes deduplicates, keeps holdings and filters binance pairs', () => {
  const merged = mergeWatchAndHoldingCodes(['sh600519', 'BTC_USDT', 'hk00700'], ['sh600519', 'sz000001', 'ETH_USDT'], code => /^[A-Z0-9]+_[A-Z0-9]+$/.test(code));
  assert.deepEqual(Array.from(merged), ['sh600519', 'hk00700', 'sz000001']);
  assert.deepEqual(Array.from(mergeWatchAndHoldingCodes(undefined, ['sh600000'], () => false)), ['sh600000']);
});

test('isMainlandStockCode accepts only sh/sz/bj six-digit codes', () => {
  for (const code of ['sh600519', 'sz000001', 'bj830799']) assert.equal(isMainlandStockCode(code), true, code);
  for (const code of ['hk00700', 'usr_aapl', 'nf_IF0', 'sh60051', 'SH600519', 'sh6005190']) assert.equal(isMainlandStockCode(code), false, code);
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} stock code tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
