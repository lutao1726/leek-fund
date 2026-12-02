const assert = require('assert').strict;
const fs = require('fs');
const ts = require('typescript');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
}).outputText, filename);
const { compareStockResearch } = require('../src/shared/researchComparison.ts');
const clone = value => JSON.parse(JSON.stringify(value));
const body = { summary: '继续观察', support: [' [S1] 价格\n 变化 ', '[S1] 价格 变化'], counter: ['存在反证'],
  conditions: ['放量后核实'], invalidation: ['跌破原区间'], limitations: ['财报缺失'] };
const source = { id: 'S2', title: '历史日线', kind: 'price_history', url: 'https://vendor.invalid/daily?start=20260101&end=20261127',
  status: 'available', content: '日期,收盘\n2026-11-27,100', asOf: '2026-11-27', fetchedAt: '2026-11-27T08:00:00Z' };
function job(id, createdAt) {
  return { version: 1, id, createdAt, title: '同名标题不用于匹配', kind: 'stock', status: 'completed', stage: '完成', completed: 1, total: 1,
    model: 'test', range: '3m', request: { stocks: [{ code: 'sh600519', name: '样本' }], quotes: [] }, stocks: [{ code: 'sh600519', name: '样本',
      report: clone(body), generatedAt: createdAt, evidence: { code: 'sh600519', name: '样本', capturedAt: createdAt,
        sources: [clone(source)], limitations: [] }, quantitative: { asOf: '2026-11-27', samples: 66, close: 100,
          change5: 10, change20: 20, average5: 98, average20: 90, notes: [] } }], usage: [] };
}
const baseline = () => job('old', '2026-11-27T08:00:00Z');
const target = () => job('new', '2026-11-30T08:00:00Z');
const cases = [];
const test = (name, run) => cases.push([name, run]);

test('compares saved text without mutation and deduplicates whitespace while retaining original wording', () => {
  const old = baseline(), current = target();
  current.stocks[0].report.support = ['[S1] 价格 变化', '新支持', '新支持'];
  current.stocks[0].report.conditions = ['新观察'];
  const before = JSON.stringify([old, current]);
  const value = compareStockResearch(old, current);
  const support = value.sections.find(section => section.key === 'support');
  assert.deepEqual(support.baseline, [' [S1] 价格\n 变化 ']);
  assert.deepEqual(support.retained, ['[S1] 价格 变化']);
  assert.deepEqual(support.added, ['新支持']); assert.deepEqual(support.removed, []);
  const conditions = value.sections.find(section => section.key === 'conditions');
  assert.deepEqual(conditions.removed, ['放量后核实']); assert.deepEqual(conditions.added, ['新观察']);
  assert(value.notes.some(note => note.includes('不代表原判断或条件已经失效')));
  assert.equal(JSON.stringify([old, current]), before);
});

test('uses actual code rather than matching titles and verifies both request and evidence identity', () => {
  for (const mutate of [
    current => { current.stocks[0].code = 'sz000001'; current.request.stocks[0].code = 'sz000001'; current.stocks[0].evidence.code = 'sz000001'; },
    current => { current.request.stocks[0].code = 'sz000001'; },
    current => { current.stocks[0].evidence.code = 'sz000001'; },
    current => { current.request.stocks.push({ code: 'sz000001', name: '额外' }); },
    current => { current.stocks.push(clone(current.stocks[0])); },
  ]) { const current = target(); mutate(current); assert.throws(() => compareStockResearch(baseline(), current)); }
  const current = target(); current.title = '股票改名';
  assert.equal(compareStockResearch(baseline(), current).code, 'sh600519');
});

test('requires two chronological terminal stock tasks of the same level with saved results', () => {
  for (const mutate of [
    current => { current.id = 'old'; }, current => { current.createdAt = 'invalid'; }, current => { current.createdAt = '2027-02-30T08:00:00Z'; },
    current => { current.createdAt = '2026-11-30T08:00:00'; },
    current => { current.createdAt = '2026-11-27T08:00:00Z'; }, current => { current.createdAt = '2026-11-26T08:00:00Z'; },
    current => { current.kind = 'portfolio'; }, current => { current.status = 'queued'; }, current => { current.status = 'running'; }, current => { current.status = 'unknown'; },
    current => { current.level = 'quick'; }, current => { delete current.stocks[0].report; delete current.stocks[0].quantitative; },
  ]) { const current = target(); mutate(current); assert.throws(() => compareStockResearch(baseline(), current)); }
  const old = baseline(); old.createdAt = 'bad'; assert.throws(() => compareStockResearch(old, target()));
  assert.equal(compareStockResearch(baseline(), { ...target(), level: 'standard' }).level, 'standard');
});

test('normalizes legacy stock-code case while preserving strict stock identity', () => {
  const old = baseline(), current = target();
  old.stocks[0].code = 'SH600519'; current.request.stocks[0].code = 'SH600519'; current.stocks[0].evidence.code = 'SH600519';
  current.stocks[0].code = 'SH600519';
  assert.equal(compareStockResearch(old, current).code, 'sh600519');
  old.request.stocks[0].code = 'sz000001'; assert.throws(() => compareStockResearch(old, current), /身份不一致/);
});

test('omits deltas without valid history cutoff dates and explains adjustment limitations', () => {
  for (const asOf of [undefined, '', 'bad', '2026-02-30', '2026-11-30T08:00:00Z']) {
    const current = target(); current.stocks[0].quantitative.asOf = asOf;
    const value = compareStockResearch(baseline(), current);
    assert(value.quantitative.every(row => row.delta === undefined));
    assert(value.notes.some(note => note.includes('缺少有效的日线截止日期')));
    assert(value.notes.some(note => note.includes('不代表期间投资收益')));
  }
  const old = baseline(); delete old.stocks[0].quantitative.asOf;
  assert(compareStockResearch(old, target()).quantitative.every(row => row.delta === undefined));
});

test('reports model, range, reuse, sampling, date and partial task context without treating them as hard failures', () => {
  const old = baseline(), current = target();
  current.model = 'other'; current.range = '6m'; current.status = 'partial'; current.resumedFrom = 'interrupted';
  current.stocks[0].reusedFrom = 'original'; current.stocks[0].quantitative.asOf = '2026-11-30'; current.stocks[0].quantitative.samples = 125;
  const value = compareStockResearch(old, current);
  assert(value.notes.some(note => note.includes('模型不同')));
  assert(value.notes.some(note => note.includes('历史范围不同')));
  assert(value.notes.some(note => note.includes('复用或续跑')));
  assert(value.notes.some(note => note.includes('日线截止日期不同')));
  assert(value.notes.some(note => note.includes('有效日线条数不同')));
  assert(value.notes.some(note => note.includes('未全部完成')));
  assert.equal(value.target.reusedFrom, 'original'); assert.equal(value.target.samples, 125);
});

test('computes absolute price changes and percentage-point changes while ignoring date query parameters', () => {
  const current = target(); current.stocks[0].quantitative.close = 105; current.stocks[0].quantitative.change5 = 15;
  current.stocks[0].evidence.sources[0].url = 'https://vendor.invalid/daily?start=20260201&end=20261130';
  const value = compareStockResearch(baseline(), current);
  assert.equal(value.quantitative.find(row => row.key === 'close').delta, 5);
  const percent = value.quantitative.find(row => row.key === 'change5'); assert.equal(percent.delta, 5); assert.equal(percent.unit, 'percentage_points');
});

test('never computes deltas across providers, adjustment bases or unverified history and never replaces missing data with zero', () => {
  for (const mutate of [
    current => { current.stocks[0].evidence.sources[0].url = 'https://other.invalid/daily'; },
    current => { current.stocks[0].evidence.sources[0].title = '其他来源'; },
    current => { current.stocks[0].evidence.sources[0].url += '&fqt=2'; },
    current => { current.stocks[0].evidence.sources[0].status = 'missing'; },
    current => { delete current.stocks[0].evidence; },
    current => { delete current.stocks[0].evidence.sources[0].url; },
  ]) {
    const current = target(); mutate(current); const value = compareStockResearch(baseline(), current);
    assert(value.quantitative.every(row => row.delta === undefined));
    assert(value.notes.some(note => note.includes('不计算差值')));
  }
  const current = target(); delete current.stocks[0].quantitative.close; current.stocks[0].quantitative.change5 = NaN;
  let value = compareStockResearch(baseline(), current);
  assert.equal(value.quantitative[0].target, undefined); assert.equal(value.quantitative[0].delta, undefined);
  assert.equal(value.quantitative[1].target, undefined);
  delete current.stocks[0].quantitative; value = compareStockResearch(baseline(), current);
  assert(value.quantitative.every(row => row.target === undefined && row.delta === undefined));
});

test('compares source metadata and exact content separately without sending raw source content', () => {
  const old = baseline(), current = target();
  current.stocks[0].evidence.sources[0].content = 'changed raw history';
  current.stocks[0].evidence.sources.push({ ...source, id: 'S4', kind: 'company_profile', content: 'private body' });
  old.stocks[0].evidence.sources.push({ ...source, id: 'S3' });
  const value = compareStockResearch(old, current);
  assert.equal(value.sources.find(row => row.id === 'S2').contentChanged, true);
  assert.equal(value.sources.find(row => row.id === 'S2').change, 'changed');
  assert.equal(value.sources.find(row => row.id === 'S3').change, 'removed');
  assert.equal(value.sources.find(row => row.id === 'S4').change, 'added');
  assert(!JSON.stringify(value.sources).includes('private body'));
  assert(!Object.hasOwn(value.sources[0].target, 'content'));
  assert.equal(compareStockResearch(baseline(), target()).sources[0].change, 'unchanged');
  const reordered = target(); reordered.stocks[0].evidence.sources[0] = Object.fromEntries(Object.entries(source).reverse());
  assert.equal(compareStockResearch(baseline(), reordered).sources[0].change, 'unchanged');
  current.stocks[0].evidence.sources.push(clone(source)); assert.throws(() => compareStockResearch(old, current), /编号重复/);
});

test('supports quantitative-only snapshots and old reports without evidence', () => {
  const old = baseline(), current = target(); delete old.stocks[0].report; delete current.stocks[0].report;
  old.level = current.level = 'quantitative';
  assert.deepEqual(compareStockResearch(old, current).sections, []);
  delete old.stocks[0].evidence; delete current.stocks[0].evidence;
  assert.deepEqual(compareStockResearch(old, current).sources, []);
});

let failed = 0;
for (const [name, run] of cases) { try { run(); console.log('PASS', name); } catch (error) { failed++; console.error('FAIL', name, error); } }
if (failed) process.exitCode = 1;
else console.log(`${cases.length} research comparison tests passed`);
