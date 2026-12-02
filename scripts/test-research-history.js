const assert = require('assert').strict;
const fs = require('fs');
const ts = require('typescript');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
}).outputText, filename);
const { buildResearchHistory } = require('../src/shared/researchHistory.ts');
const header = '日期,开盘,收盘,最高,最低,成交量';
const evidence = (lines, extra = {}) => ({ code: 'sh600519', name: '样本', capturedAt: '2026-12-01T07:00:00Z', limitations: [],
  sources: [{ id: 'S2', kind: 'price_history', title: '保存的日线', url: 'https://example.invalid/daily',
    status: 'available', fetchedAt: '2026-12-01T07:00:00Z', content: [header, ...lines].join('\n') }], ...extra });
const line = (date, close, volume = '100') => `${date},${close},${close},${close},${close},${volume}`;
const cases = [];
const test = (name, run) => cases.push([name, run]);
const approx = (actual, expected) => assert(Math.abs(actual - expected) <= Math.max(1, Math.abs(expected)) * 1e-12, `${actual} != ${expected}`);

test('computes MA5/20/60 over all valid saved records before display slicing and never mutates evidence', () => {
  const lines = Array.from({ length: 80 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 8, index + 1)).toISOString().slice(0, 10);
    return line(date, index + 1);
  });
  const input = evidence(lines.reverse()); const before = JSON.stringify(input);
  const result = buildResearchHistory(input);
  assert.equal(result.rows.length, 80); assert.equal(result.rows[0].date, '2026-09-01');
  assert.equal(result.rows[3].average5, undefined); approx(result.rows[4].average5, 3);
  assert.equal(result.rows[18].average20, undefined); approx(result.rows[19].average20, 10.5);
  assert.equal(result.rows[58].average60, undefined); approx(result.rows[59].average60, 30.5);
  const window = result.rows.slice(-20); approx(window[0].average60, 31.5); approx(window[19].average60, 50.5);
  assert.equal(result.rows[29].average5, 28);
  assert.equal(result.asOf, '2026-11-19'); assert.equal(JSON.stringify(input), before);
  assert(!Object.hasOwn(result.source, 'content'));
});

test('keeps valid zero volume, omits missing or invalid volumes, and preserves close when OHLC is invalid', () => {
  const result = buildResearchHistory(evidence([
    line('2026-11-01', 10, '0'), line('2026-11-02', 11, ''), line('2026-11-03', 12, '-1'),
    line('2026-11-04', 13, 'Infinity'), '2026-11-05,100,14,10,20,500',
  ]));
  assert.equal(result.rows.length, 5); assert.equal(result.rows[0].volume, 0);
  for (const row of result.rows.slice(1, 4)) assert.equal(row.volume, undefined);
  assert.equal(result.rows[4].close, 14); assert.equal(result.rows[4].open, undefined);
  assert.equal(result.rows[4].high, undefined); assert.equal(result.rows[4].low, undefined); assert.equal(result.rows[4].volume, 500);
  assert.equal(result.issues.invalidOHLC, 1); assert.equal(result.issues.missingVolumes, 3); approx(result.rows[4].average5, 12);
});

test('accepts the exact legacy header without volume and CRLF/BOM but refuses unknown column order', () => {
  const input = evidence([]); input.sources[0].content = '\uFEFF日期,开盘,收盘,最高,最低\r\n2026-11-01,10,11,12,9';
  const result = buildResearchHistory(input); assert.equal(result.rows[0].close, 11); assert.equal(result.rows[0].volume, undefined);
  input.sources[0].content = '日期,收盘,开盘,最高,最低\n2026-11-01,10,11,12,9';
  assert.deepEqual(buildResearchHistory(input).rows, []);
});

test('deduplicates identical and numerically equivalent records, excludes price-conflict dates independent of order', () => {
  const same = line('2026-11-01', 10);
  let result = buildResearchHistory(evidence([same, '2026-11-01,10.0,10.00,1e1,10,100.0']));
  assert.equal(result.rows.length, 1); assert.equal(result.issues.duplicateRows, 1);
  const conflicting = [same, line('2026-11-01', 11), line('2026-11-02', 12), same];
  result = buildResearchHistory(evidence(conflicting));
  assert.deepEqual(result.rows.map(row => row.date), ['2026-11-02']); assert.equal(result.issues.conflictDates, 1);
  assert.deepEqual(buildResearchHistory(evidence(conflicting.reverse())).rows, result.rows);
  const ohlcConflict = ['2026-11-01,10,10,12,8,100', '2026-11-01,11,10,12,8,100'];
  assert.equal(buildResearchHistory(evidence(ohlcConflict)).rows.length, 0);
});

test('volume-only conflicts retain the price and omit volume independent of record order', () => {
  const lines = [line('2026-11-01', 10, '100'), line('2026-11-01', 10, '200'), line('2026-11-01', 10, '100')];
  const result = buildResearchHistory(evidence(lines));
  assert.equal(result.rows.length, 1); assert.equal(result.rows[0].close, 10); assert.equal(result.rows[0].volume, undefined);
  assert.equal(result.issues.volumeConflictDates, 1);
  assert.deepEqual(buildResearchHistory(evidence(lines.reverse())).rows, result.rows);
});

test('validates real calendar dates, rejects future days and uses Shanghai capture day rather than UTC slicing', () => {
  const input = evidence([line('2026-12-01', 10), line('2026-12-02', 20), line('2026-02-30', 30), line('2024-02-29', 5)],
    { capturedAt: '2026-11-30T18:00:00Z' });
  const result = buildResearchHistory(input); assert.equal(result.cutoffDate, '2026-12-01');
  assert.deepEqual(result.rows.map(row => row.date), ['2024-02-29', '2026-12-01']);
  assert.equal(result.issues.invalidRows, 1); assert.equal(result.issues.futureRows, 1);
  input.capturedAt = '2026-12-01T02:00:00+08:00'; assert.deepEqual(buildResearchHistory(input).rows, result.rows);
});

test('rejects invalid/unzoned capture times and invalid/ambiguous or unavailable sources', () => {
  for (const capturedAt of ['', 'invalid', '2026-02-30T00:00:00Z', '2026-12-01T07:00:00']) {
    assert.deepEqual(buildResearchHistory(evidence([line('2026-11-01', 10)], { capturedAt })).rows, []);
  }
  const input = evidence([line('2026-11-01', 10)]); input.sources[0].status = 'missing'; assert.deepEqual(buildResearchHistory(input).rows, []);
  input.sources[0].status = 'available'; input.sources[0].kind = 'quote'; assert.deepEqual(buildResearchHistory(input).rows, []);
  delete input.sources[0].kind; assert.equal(buildResearchHistory(input).rows.length, 1);
  input.sources.push({ ...input.sources[0], id: 'H1', kind: 'price_history' }); assert.deepEqual(buildResearchHistory(input).rows, []);
});

test('does not coerce invalid numeric syntax and skips blank lines without filling missing dates', () => {
  const lines = ['2026-11-01,10,true,12,9,100', '2026-11-02,10,0x10,20,9,100', '2026-11-03,10, ,12,9,100',
    '2026-11-04,10,NaN,12,9,100', '2026-11-05,10,1e999,12,9,100', '2026-11-06,10,0,12,9,100',
    line('2026-11-07', 10), '', line('2026-11-09', 12)];
  const result = buildResearchHistory(evidence(lines));
  assert.deepEqual(result.rows.map(row => row.date), ['2026-11-07', '2026-11-09']); assert.equal(result.issues.invalidRows, 6);
});

test('bounds parsing work without silently slicing evidence and keeps finite moving averages for large prices', () => {
  const input = evidence([]); input.sources[0].content = header + '\n' + 'x'.repeat(512 * 1024);
  assert.deepEqual(buildResearchHistory(input).rows, []);
  input.sources[0].content = header + '\n' + Array.from({ length: 5001 }, () => line('2026-11-01', 10)).join('\n');
  assert.deepEqual(buildResearchHistory(input).rows, []);
  const result = buildResearchHistory(evidence(Array.from({ length: 5 }, (_, index) => line(`2026-11-0${index + 1}`, '1e308'))));
  assert(Number.isFinite(result.rows[4].average5)); approx(result.rows[4].average5, 1e308);
});

let failed = 0;
for (const [name, run] of cases) { try { run(); console.log('PASS', name); } catch (error) { failed++; console.error('FAIL', name, error); } }
if (failed) process.exitCode = 1;
else console.log(`${cases.length} research history tests passed`);
