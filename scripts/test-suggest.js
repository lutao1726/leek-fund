// Pure suggest helpers extracted from StockService.getStockSuggestList.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const mod = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/explorer/suggest.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: mod, require: () => { throw new Error('no deps'); } }, { filename: 'suggest.ts' });
const { isFutureQuery, parseFutureSuggest, buildStockSuggestItems } = mod;

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('isFutureQuery matches uppercase-leading codes and futures prefixes only', () => {
  for (const value of ['IF0', 'AU2412', 'nf_IF0', 'hf_OIL', 'fx_USDCNH']) assert.equal(isFutureQuery(value), true, value);
  for (const value of ['600519', 'sh600519', '贵州茅台', 'aapl', '']) assert.equal(isFutureQuery(value), false, value);
});

test('parseFutureSuggest maps domestic and overseas markets to nf_/hf_ prefixes', () => {
  const raw = 'var suggestvalue="中金所,85,IF0,IF0,沪深300股指期货,IF0,中金所,,,;纽约,86,OIL,OIL,WTI原油,CL,NYMEX,,,;上期所,88,AU2412,AU2412,黄金2412,AU2412,上期所,,,";';
  const items = Array.from(parseFutureSuggest(raw));
  assert.equal(items.length, 3);
  assert.equal(items[0].label, 'nf_IF0 | 沪深300股指期货');
  assert.equal(items[1].label, 'hf_OIL | WTI原油');
  assert.equal(items[2].label, 'nf_AU2412 | 黄金2412');
  assert.equal(items[0].description, '', 'empty description field stays empty');
});

test('parseFutureSuggest tolerates quoted descriptions and empty payloads', () => {
  const raw = 'var suggestvalue="x,85,IF0,if0,名称,IF0,m,"描述文本"";';
  const items = Array.from(parseFutureSuggest(raw));
  assert.equal(items[0].label, 'nf_IF0 | 名称');
  assert.equal(items[0].description, '描述文本', 'quotes are stripped from the description');
  assert.equal(parseFutureSuggest('var suggestvalue="";').length, 0);
  assert.equal(parseFutureSuggest('').length, 0);
});

test('buildStockSuggestItems labels A-share, HK and US markets and trims US suffixes', () => {
  const items = Array.from(buildStockSuggestItems([
    { code: '600519', name: '贵州茅台', market: 'sh' },
    { code: '000001', name: '平安银行', market: 'sz' },
    { code: '830799', name: '艾融软件', market: 'bj' },
    { code: '00700', name: '腾讯控股', market: 'hk' },
    { code: 'aapl.oq', name: '苹果', market: 'us' },
    { code: 'brk.b.n', name: '伯克希尔', market: 'us' },
    { code: 'other', name: '未知市场', market: 'jp' },
  ]));
  assert.deepEqual(items.map(i => [i.label, i.description]), [
    ['sh600519 | 贵州茅台', 'A股'],
    ['sz000001 | 平安银行', 'A股'],
    ['bj830799 | 艾融软件', 'A股'],
    ['hk00700 | 腾讯控股', '港股'],
    ['usaapl | 苹果', '美股'],
    ['usbrk.b | 伯克希尔', '美股'],
  ]);
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} suggest tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
