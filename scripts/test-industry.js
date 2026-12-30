// Industry cache extracted from StockService: parsing, TTL, reservation and failure retry window.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

function loadIndustry(axiosGet) {
  const exports = {};
  const errors = [];
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/explorer/industry.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    exports, console,
    require: id => {
      if (id === 'axios') return { default: { get: axiosGet } };
      if (id === '../shared/log') return { default: { error: (...args) => errors.push(args.join(' ')), info() {}, warn() {}, debug() {} } };
      throw new Error('Unexpected dependency ' + id);
    },
  }, { filename: 'industry.ts' });
  return { ...exports, errors };
}

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('parseIndustryRows keeps only rows with code and industry', () => {
  const { parseIndustryRows } = loadIndustry(async () => ({}));
  assert.deepEqual(parseIndustryRows({ data: { diff: [{ f12: '600519', f100: '白酒' }, { f12: '000001', f100: '' }, { f12: '', f100: '银行' }, null] } }).map(r => ({ ...r })), [{ code: '600519', industry: '白酒' }]);
  assert.deepEqual(Array.from(parseIndustryRows(null)), []);
  assert.deepEqual(Array.from(parseIndustryRows({ data: { diff: 'bad' } })), []);
});

test('cache misses, reservations and successful apply set the expected expiry windows', async () => {
  const calls = [];
  const { IndustryCache, refreshIndustryCache } = loadIndustry(async (url, options) => { calls.push({ url, options }); return { data: { data: { diff: [{ f12: '600519', f100: '白酒' }, { f12: '000001', f100: '' }] } } }; });
  const cache = new IndustryCache();
  assert.equal(cache.get('sh600519'), undefined);
  assert.deepEqual(Array.from(cache.missing(['sh600519', 'sz000001', 'hk00700'])), ['sh600519', 'sz000001'], 'non A-share codes are ignored');
  const missing = ['sh600519', 'sz000001'];
  const pending = refreshIndustryCache(cache, missing, async url => { calls.push({ url }); return { data: { diff: [{ f12: '600519', f100: '白酒' }, { f12: '000001', f100: '' }] } }; }, Date.now() + 60000);
  // reserved while in flight: no duplicate request can slip in
  assert.equal(cache.get('sh600519'), undefined);
  await pending;
  assert.equal(calls.length, 1);
  assert(calls[0].url.includes('secids=1.600519,0.000001'), 'secids maps sh to 1. and sz/bj to 0.');
  assert.equal(cache.get('sh600519'), '白酒');
  assert.equal(cache.get('sz000001'), undefined, 'empty industry is not cached as a value');
  assert.equal(cache.missing(['sh600519']).length, 0, 'matched codes stay fresh for 24h');
  assert.equal(cache.missing(['sz000001']).length, 0, 'unmatched codes are only deferred for 5 minutes');
  const later = Date.now() + 6 * 60 * 1000;
  assert.deepEqual(Array.from(cache.missing(['sh600519', 'sz000001'], later)), ['sz000001'], 'after 5 minutes only the unmatched code becomes eligible again');
});

test('failure releases the reservation into the retry window and logs without throwing', async () => {
  const { IndustryCache, refreshIndustryCache, errors } = loadIndustry(async () => { throw new Error('network down'); });
  const cache = new IndustryCache();
  const retryAt = Date.now() + 60000;
  await refreshIndustryCache(cache, ['sh600519'], async () => { throw new Error('network down'); }, retryAt);
  assert.equal(cache.get('sh600519'), undefined);
  assert.equal(cache.missing(['sh600519']).length, 0, 'within the retry window the code is not requested again');
  assert.equal(cache.missing(['sh600519'], retryAt + 1).length, 1, 'after the retry window the code is eligible again');
  assert(errors.some(line => line.includes('fetch industry failed')));
});

test('refresh without any valid A-share code issues no request', async () => {
  const { IndustryCache, refreshIndustryCache } = loadIndustry(async () => { throw new Error('should not call'); });
  const cache = new IndustryCache();
  let calls = 0;
  await refreshIndustryCache(cache, ['hk00700'], async () => { calls++; throw new Error('should not call'); }, Date.now() + 60000);
  assert.equal(calls, 0);
  assert.equal(cache.missing(['hk00700']).length, 0, 'non A-share codes are never reported as missing');
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} industry tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
