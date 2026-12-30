const fs = require('fs');
const path = require('path');
const Module = require('module');
const ts = require('typescript');
const assert = require('assert').strict;
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, file);
function load(file, mocks) {
  const filename = path.resolve(file), mod = new Module(filename, module);
  mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] : original(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, filename);
  return mod.exports;
}
const { parseDailyHistory } = load('src/service/researchData.ts', { '../globalState': { default: {} }, '../shared/httpClient': { httpGet: async () => ({ data: '' }) } });
const { decodeDailyHistory } = require('../src/shared/dailyHistory.ts');
const daily = (date, extra = {}) => ({ date, open: '10', close: '12', high: '13', low: '9', volume: '100', ...extra });
const row = value => [value.date, value.open, value.close, value.high, value.low, value.volume];
const tencent = rows => ({ code: 0, data: { sh600519: { qfqday: rows } } });
const cases = [];
const test = (name, run) => cases.push([name, run]);

test('normalizes JSONP columns, refuses error envelopes, and never evaluates vendor text', () => {
  const data = 'historySearchHandler(' + JSON.stringify([{ status: 0, code: 'cn_600519', hq: [
    ['2026-11-30', '10', '12', '2', '20%', '9', '13', '100'],
  ] }]) + ');';
  assert.deepEqual(parseDailyHistory(data, 'sh600519'), [['2026-11-30', '10', '12', '13', '9', '100']]);
  for (const value of ['<html>login</html>', 'callback({});process.exit(9)', { code: 403, data: tencent([]).data }, [{ status: 1, hq: [row(daily('2026-11-30'))] }]]) {
    assert.deepEqual(parseDailyHistory(value, 'sh600519'), []);
  }
});

test('rejects impossible dates, coerced prices and inconsistent OHLC before creating model evidence', () => {
  const invalid = [daily('2026-02-30'), daily('2026-11-30', { open: true }), daily('2026-11-30', { open: '0x10' }),
    daily('2026-11-30', { close: 15 }), daily('2026-11-30', { low: 11 }), daily('2026-11-30', { high: [] }),
    daily('2026-11-30', { close: Infinity }), daily('2026-11-30', { date: '2026-1-1' })];
  for (const value of invalid) assert.deepEqual(parseDailyHistory(tencent([row(value)]), 'sh600519'), [], JSON.stringify(value));
});

test('deduplicates dates, excludes conflicting prices and keeps uncertain volume missing', () => {
  const input = tencent([
    row(daily('2026-11-27', { volume: 0 })), row(daily('2026-11-27', { open: '10.0', volume: '0.0' })),
    row(daily('2026-11-28')), row(daily('2026-11-28', { close: '11' })),
    row(daily('2026-11-29')), row(daily('2026-11-29', { volume: '101' })),
    row(daily('2026-11-30', { volume: null })),
  ]);
  const before = JSON.stringify(input);
  assert.deepEqual(parseDailyHistory(input, 'sh600519'), [
    ['2026-11-27', '10', '12', '13', '9', '0'], ['2026-11-29', '10', '12', '13', '9', ''], ['2026-11-30', '10', '12', '13', '9', ''],
  ]);
  assert.equal(JSON.stringify(input), before);
});

test('selects the requested Sohu identity and refuses mismatched or ambiguous envelopes', () => {
  const source = (code, date) => ({ status: 0, code, hq: [[date, '10', '12', '2', '20%', '9', '13', '100']] });
  assert.deepEqual(parseDailyHistory([source('cn_000001', '2026-11-27')], 'sh600519'), []);
  assert.equal(parseDailyHistory([source('cn_000001', '2026-11-27'), source('cn_600519', '2026-11-30')], 'sh600519')[0][0], '2026-11-30');
  assert.deepEqual(parseDailyHistory([source('cn_600519', '2026-11-27'), source('cn_600519', '2026-11-30')], 'sh600519'), []);
});

test('distinguishes actual adjustment markers and retains provenance of excluded records', () => {
  const input = tencent([row(daily('2026-11-30')), row(daily('2026-12-01'))]);
  const forward = decodeDailyHistory('kline_dayqfq=' + JSON.stringify(input) + ';', 'sh600519', { through: '2026-11-30' });
  assert.equal(forward.adjustment, 'forward'); assert.equal(forward.rows.length, 1); assert.equal(forward.partial, true);
  assert(forward.notes.some(note => note.includes('qfqday') && note.includes('未独立核验')));
  assert(forward.notes.some(note => note.includes('晚于采集日期')));
  const ordinary = decodeDailyHistory({ code: 0, data: { hk00700: { day: [row(daily('2026-11-30'))] } } }, 'hk00700');
  assert.equal(ordinary.adjustment, 'ordinary'); assert(ordinary.notes.some(note => note.includes('未标为前复权')));
  assert.equal(decodeDailyHistory([{ status: 0, hq: [['2026-11-30', '10', '12', '', '', '9', '13', '100']] }], 'sh600519').adjustment, 'unknown');
});

test('bounds parsing without silently taking an arbitrary slice and refuses invalid cutoffs', () => {
  assert.deepEqual(parseDailyHistory(' '.repeat(512 * 1024) + JSON.stringify(tencent([row(daily('2026-11-30'))])), 'sh600519'), []);
  assert.deepEqual(parseDailyHistory(tencent(Array(5001).fill(row(daily('2026-11-30')))), 'sh600519'), []);
  assert.equal(decodeDailyHistory(tencent([row(daily('2026-11-30'))]), 'sh600519', { through: '2026-02-30' }).rows.length, 0);
});

test('history requests and upper date bounds use the same Shanghai day across UTC midnight', async () => {
  const OriginalDate = Date;
  const time = OriginalDate.parse('2026-12-01T16:30:00Z');
  global.Date = class extends OriginalDate {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  };
  try {
    const urls = [];
    const { ResearchData } = load('src/service/researchData.ts', {
      '../globalState': { default: {} }, './marketData': { fetchMarketJSON: async () => { throw Error('unexpected fallback'); } },
      '../shared/httpClient': { httpGet: async url => {
        urls.push(url);
        return { data: [{ code: 'cn_600519', status: 0, hq: [
          ['2026-12-02', '10', '12', '2', '20%', '9', '13', '100'],
          ['2026-12-03', '10', '12', '2', '20%', '9', '13', '100'],
        ] }] };
      } },
    });
    const source = await new ResearchData().history('sh600519', '1w', new AbortController().signal);
    assert.match(urls[0], /end=20261202/);
    assert.equal(source.status, 'available'); assert.equal(source.asOf, '2026-12-02');
    assert(!source.content.includes('2026-12-03')); assert.equal(source.partial, true);
    assert(source.notes.some(note => note.includes('复权') && note.includes('未独立核验')));
    assert(source.notes.some(note => note.includes('不代表对应市场已经收盘')));
  } finally { global.Date = OriginalDate; }
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name, error); }
  }
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
