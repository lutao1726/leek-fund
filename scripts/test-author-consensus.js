const assert = require('assert').strict, fs = require('fs'), ts = require('typescript');
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, file);
const { AuthorConsensusStore } = require('../src/service/authorConsensusStore.ts');
const { parseAuthorConsensus, consensusInput, consensusMarkdown } = require('../src/shared/authorConsensus.ts');
const articles = ['甲', '乙'].map((author, i) => ({ id: String(i + 1).repeat(64), author, title: '观点文章', source: 'manual', content: '作者认为仍需验证量价，当前证据尚不足以确认趋势。', importedAt: '2026-11-30T14:00:00Z' }));
const point = (id = 'A1') => ({ text: '观点仍需验证', evidence: [{ id, quote: '当前证据尚不足以确认趋势' }] });
const report = () => ({ summary: point(), consensus: [{ text: '两位作者均提示证据不足', evidence: [...point().evidence, ...point('A2').evidence] }], disagreements: [], authors: articles.map((row, i) => ({ author: row.author, view: point(`A${i + 1}`) })), verification: [point()], limitations: ['仅两篇观点，不代表全市场共识'] });
const tests = [], test = (name, run) => tests.push([name, run]);
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(fn) { for (let i = 0; i < 500; i++) { if (fn()) return; await tick(); } throw new Error('did not settle'); }
function harness(saved) {
  let file = saved, fail = false, calls = 0, beforeWrite = async () => {}, generate = async () => ({ text: JSON.stringify(report()), usage: { input: 50, output: 30 } });
  const store = new AuthorConsensusStore(async () => { if (!file) throw Object.assign(new Error(), { code: 'ENOENT' }); return JSON.parse(JSON.stringify(file)); }, async data => { if (fail) throw new Error('disk write failed'); await beforeWrite(data); file = JSON.parse(JSON.stringify(data)); }, () => ({ model: 'model-at-submission', run: (...args) => { calls++; return generate(...args); } }));
  return { store, get file() { return file; }, get calls() { return calls; }, fail: value => { fail = value; }, beforeWrite: fn => { beforeWrite = fn; }, generate: fn => { generate = fn; } };
}
test('requires exact quotes, correct authors and multiple authors for shared claims', () => {
  assert.deepEqual(parseAuthorConsensus(JSON.stringify(report()), articles), report());
  for (const modify of [row => { row.summary.evidence[0].id = 'A3'; }, row => { row.summary.evidence[0].quote = '原文没有这一句'; }, row => { row.authors[0].view = point('A2'); }, row => { row.consensus[0].evidence = point().evidence; }, row => { row.authors.pop(); }]) { const row = report(); modify(row); assert.throws(() => parseAuthorConsensus(JSON.stringify(row), articles)); }
  const aliases = articles.map((row, i) => ({ ...row, source: 'xueqiu', url: `https://xueqiu.com/123/${i + 1}` })); assert.throws(() => parseAuthorConsensus(JSON.stringify(report()), aliases), /两位作者/);
});
test('input budgets reject oversize and duplicate documents without truncation', () => {
  const before = JSON.stringify(articles); consensusInput(articles); assert.equal(JSON.stringify(articles), before);
  assert.throws(() => consensusInput([articles[0], articles[0]]));
  assert.throws(() => consensusInput(Array.from({ length: 4 }, (_, i) => ({ ...articles[0], id: String(i + 1).repeat(64), content: '大'.repeat(20000) }))), /65000/);
});
test('freezes articles, preserves them after source deletion and exports original evidence', async () => {
  const h = harness(); await h.store.initialize(); const input = JSON.parse(JSON.stringify(articles)); const job = await h.store.start(input); input[0].content = 'changed';
  await until(() => h.store.find(job.id).status === 'completed'); await tick(); const result = h.store.find(job.id);
  assert.equal(result.articles[0].content, articles[0].content); assert.deepEqual(result.usage, { input: 50, output: 30 });
  assert(consensusMarkdown(result).includes(articles[0].content)); assert.equal(h.store.state().jobs[0].articles, undefined);
  const restored = harness(h.file); await restored.store.initialize(); assert.equal(restored.store.find(job.id).status, 'completed'); assert.equal(restored.calls, 0);
});
test('invalid model output retains usage and failed start persistence performs no paid call', async () => {
  const h = harness(); await h.store.initialize(); h.fail(true); await assert.rejects(h.store.start(articles)); assert.equal(h.calls, 0); assert.equal(h.store.state().jobs.length, 0);
  h.fail(false); h.generate(async () => ({ text: 'invalid', usage: { input: 12, output: 3 } })); const job = await h.store.start(articles);
  await until(() => h.store.find(job.id).status === 'failed'); assert.equal(h.store.find(job.id).usage.input, 12);
});
test('cancellation rejects late results and restart never automatically resends interrupted work', async () => {
  const h = harness(); await h.store.initialize(); let finish; h.generate(() => new Promise(resolve => { finish = resolve; }));
  const job = await h.store.start(articles); const persisted = JSON.parse(JSON.stringify(h.file)); await h.store.cancel(job.id);
  finish({ text: JSON.stringify(report()) }); await tick(); assert.equal(h.store.find(job.id).status, 'cancelled'); assert.equal(h.store.find(job.id).report, undefined);
  const restored = harness(persisted); await restored.store.initialize(); assert.equal(restored.store.find(job.id).status, 'interrupted'); assert.equal(restored.calls, 0);
});
test('corrupt files are read-only and cannot overwrite original reports', async () => {
  const h = harness({ version: 1, jobs: [{}] }); await h.store.initialize(); assert.equal(h.store.state().readOnly, true); await assert.rejects(h.store.start(articles)); assert.equal(h.calls, 0);
});
test('a second submission cannot start or pay while the first snapshot is still saving', async () => {
  const h = harness(); await h.store.initialize(); let release, firstWrite = true;
  h.beforeWrite(() => { if (!firstWrite) return; firstWrite = false; return new Promise(resolve => { release = resolve; }); });
  const pending = h.store.start(articles); await until(() => !!release);
  await assert.rejects(h.store.start(articles), /正在进行/); assert.equal(h.calls, 0);
  release(); const job = await pending; await until(() => h.file.jobs[0].status === 'completed');
  assert.equal(h.calls, 1); assert.equal(h.file.jobs[0].id, job.id); h.store.dispose();
});
test('cancelled late results cannot replace a newly completed task or its persisted state', async () => {
  const h = harness(); await h.store.initialize(); let finish;
  h.generate(() => new Promise(resolve => { finish = resolve; }));
  const first = await h.store.start(articles); await h.store.cancel(first.id);
  h.generate(async () => ({ text: JSON.stringify(report()), usage: { input: 8, output: 4 } }));
  const second = await h.store.start(articles); await until(() => h.file.jobs[0].status === 'completed');
  const before = JSON.stringify(h.file); finish({ text: 'late invalid result', usage: { input: 9999, output: 9999 } }); await tick();
  assert.equal(JSON.stringify(h.file), before); assert.equal(h.store.find(first.id).status, 'cancelled');
  assert.equal(h.store.find(first.id).usage, undefined); assert.equal(h.store.find(second.id).usage.input, 8); h.store.dispose();
});
test('disposal aborts requests and forbids later cancellation writes', async () => {
  const h = harness(); await h.store.initialize(); let finish, signal;
  h.generate((_, requestSignal) => { signal = requestSignal; return new Promise(resolve => { finish = resolve; }); });
  const job = await h.store.start(articles), before = JSON.stringify(h.file); h.store.dispose();
  assert.equal(signal.aborted, true); await assert.rejects(h.store.cancel(job.id), /已关闭/);
  finish({ text: JSON.stringify(report()) }); await tick(); assert.equal(JSON.stringify(h.file), before);
});
test('failed or pending history deletion preserves state and cannot overlap a new submission', async () => {
  const h = harness(); await h.store.initialize(); const job = await h.store.start(articles); await until(() => h.file.jobs[0].status === 'completed');
  const before = JSON.stringify(h.file); h.fail(true); await assert.rejects(h.store.remove(job.id));
  assert.equal(JSON.stringify(h.file), before); assert.equal(h.store.state().jobs.length, 1); h.fail(false);
  let release; h.beforeWrite(() => new Promise(resolve => { release = resolve; }));
  const removing = h.store.remove(job.id); await until(() => !!release);
  await assert.rejects(h.store.start(articles), /正在进行/); assert.equal(h.calls, 1);
  release(); await removing; assert.equal(h.file.jobs.length, 0); assert.equal(h.store.state().jobs.length, 0); h.store.dispose();
});
test('duplicate persisted task identities are treated as corrupt without exposing ambiguous history', async () => {
  const h = harness(); await h.store.initialize(); await h.store.start(articles); await until(() => h.file.jobs[0].status === 'completed');
  const saved = JSON.parse(JSON.stringify(h.file)); saved.jobs.push(saved.jobs[0]);
  const restored = harness(saved); await restored.store.initialize(); assert.equal(restored.store.state().readOnly, true);
  assert.equal(restored.store.state().jobs.length, 0); await assert.rejects(restored.store.start(articles)); assert.equal(restored.calls, 0); h.store.dispose();
});
test('production adapter freezes connections and never persists keys or raw provider errors', async () => {
  const path = require('path'), Module = require('module'), files = new Map(), connections = [];
  let config = { apiKey: 'fake-original-secret', baseUrl: 'https://original.invalid/v1', model: 'original-model' }, reject = false;
  let reply = { choices: [{ message: { content: 'invalid JSON' } }], usage: { prompt_tokens: 7, completion_tokens: 2 } };
  class FakeOpenAI { constructor(options) { connections.push(options); this.chat = { completions: { create: async () => { if (reject) throw { status: 401, message: 'fake-original-secret' }; return reply; } } }; } }
  const aiClientFile = path.resolve(__dirname, '../src/service/aiClient.ts'), aiClientModule = new Module(aiClientFile, module);
  aiClientModule.filename = aiClientFile; aiClientModule.paths = Module._nodeModulePaths(path.dirname(aiClientFile));
  const aiClientOriginal = aiClientModule.require.bind(aiClientModule);
  aiClientModule.require = name => name === 'openai' ? { default: FakeOpenAI } : aiClientOriginal(name);
  aiClientModule._compile(ts.transpileModule(fs.readFileSync(aiClientFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, aiClientFile);
  const mocks = { vscode: { Uri: { joinPath: (...parts) => parts.join('/') }, workspace: { getConfiguration: () => ({ get: () => config }), fs: {
    readFile: async file => { if (!files.has(file)) throw Object.assign(new Error(), { code: 'ENOENT' }); return files.get(file); }, createDirectory: async () => {},
    writeFile: async (file, bytes) => { files.set(file, Buffer.from(bytes)); }, rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
  } } }, './aiClient': aiClientModule.exports };
  const filename = path.resolve(__dirname, '../src/service/authorConsensus.ts'), mod = new Module(filename, module); mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod); mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] : original(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename);
  await mod.exports.initializeAuthorConsensus({ globalStorageUri: '/storage', subscriptions: [] }); const store = mod.exports.authorConsensus;
  const pending = store.start(articles); config = { apiKey: 'fake-changed-secret', baseUrl: 'https://changed.invalid/v1', model: 'changed-model' };
  const first = await pending; await until(() => store.find(first.id).status === 'failed'); await tick();
  assert.equal(connections[0].baseURL, 'https://original.invalid/v1'); assert.equal(connections[0].apiKey, 'fake-original-secret'); assert.equal(first.model, 'original-model'); assert.equal(store.find(first.id).usage.input, 7);
  reject = true; const second = await store.start(articles); await until(() => store.find(second.id).status === 'failed'); await tick();
  assert.match(store.find(second.id).error, /HTTP 401/);
  reject = false; reply = { choices: [{ message: { content: JSON.stringify(report()) } }], usage: { prompt_tokens: { invalid: 'value' }, completion_tokens: 0 } };
  const third = await store.start(articles); await until(() => store.find(third.id).status === 'completed'); await tick();
  const usage = store.find(third.id).usage; assert.equal(usage.input, undefined); assert(usage.estimatedInput > 0); assert.equal(usage.output, 0); assert.equal(usage.estimatedOutput, undefined);
  reply = { choices: [{ message: { content: { invalid: 'text' } } }] };
  const fourth = await store.start(articles); await until(() => store.find(fourth.id).status === 'failed'); await tick(); assert.match(store.find(fourth.id).error, /有效文本/);
  const persisted = Array.from(files.values()).map(bytes => bytes.toString()).join(''); assert(!persisted.includes('fake-original-secret')); assert(!persisted.includes('fake-changed-secret')); store.dispose();
});
(async () => { let failed = 0; for (const [name, run] of tests) { try { await run(); console.log('PASS', name); } catch (error) { failed++; console.error('FAIL', name, error); } } console.log(`${tests.length - failed}/${tests.length} consensus tests passed`); process.exitCode = failed ? 1 : 0; })();
