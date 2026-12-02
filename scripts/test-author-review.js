const assert = require('assert').strict, fs = require('fs'), path = require('path'), Module = require('module'), ts = require('typescript');
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, file);
function load(file, mocks) {
  const filename = path.resolve(__dirname, '..', file), mod = new Module(filename, module);
  mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod); mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] : original(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename); return mod.exports;
}
const { AuthorReviewStore } = require('../src/service/authorReviewStore.ts');
const { articleText, articleMarkdown, validateArticle } = require('../src/shared/authorReview.ts');
const cases = [], test = (name, run) => cases.push([name, run]);
const article = extra => ({ author: '样本作者', title: '盘后观点', content: '待验证的作者观点', url: 'https://example.invalid/article', ...extra });
function harness() {
  let saved, fail = false; const store = new AuthorReviewStore(async () => { if (!saved) throw Object.assign(new Error(), { code: 'ENOENT' }); return JSON.parse(JSON.stringify(saved)); }, async data => { if (fail) throw new Error('disk'); saved = JSON.parse(JSON.stringify(data)); });
  return { store, get saved() { return saved; }, fail: value => { fail = value; }, reload: () => new AuthorReviewStore(async () => saved, async () => { throw new Error('unexpected'); }) };
}
test('validates inputs, converts plain text and never executes imported markup', () => {
  assert.equal(articleText('<p>观点 &amp; 条件</p><script>alert(1)</script><p>&#x4E2D;&#25991;</p>'), '观点 & 条件\n中文');
  for (const value of [article({ author: '' }), article({ content: 'x'.repeat(20001) }), article({ url: 'javascript:alert(1)' }), article({ url: 'https://user:secret@example.invalid' }), article({ publishedAt: 'invalid' })]) assert.throws(() => validateArticle(value));
  assert.equal(validateArticle(article({ url: 'https://example.invalid/a#part' })).url, 'https://example.invalid/a');
});
test('archives duplicates once, preserves revised versions, strips bodies from lists and survives restart', async () => {
  const h = harness(); await h.store.initialize();
  assert.deepEqual(await h.store.add([article(), article()]), { added: 1, duplicates: 1 });
  await h.store.add([article({ content: '修改后的作者观点' })]); assert.equal(h.store.state().articles.length, 2);
  assert.equal(h.store.state().articles[0].content, undefined);
  const restored = h.reload(); await restored.initialize(); const id = restored.state().articles[0].id;
  const record = restored.find(id); record.content = '不能覆盖'; assert.notEqual(restored.find(id).content, record.content);
  const markdown = articleMarkdown(restored.find(id)); assert(markdown.includes('作者观点')); assert(markdown.includes('发布时间：未提供')); assert(markdown.includes('原文：https://example.invalid/article'));
  await h.store.remove(id); assert.equal(h.store.state().articles.length, 1); assert.throws(() => h.store.find(id), /不存在/);
});
test('failed persistence and corrupt data never replace existing archives', async () => {
  const h = harness(); await h.store.initialize(); await h.store.add([article()]); const before = JSON.stringify(h.saved);
  h.fail(true); await assert.rejects(h.store.add([article({ title: '另一篇', content: '新正文' })]), /保存失败/); assert.equal(JSON.stringify(h.saved), before); assert.equal(h.store.state().articles.length, 1);
  h.fail(false); await h.store.add([article({ content: '重试成功' })]); assert.equal(h.store.state().articles.length, 2);
  let writes = 0; const broken = new AuthorReviewStore(async () => ({ version: 1, articles: [{}] }), async () => { writes++; }); await broken.initialize();
  assert.equal(broken.state().readOnly, true); await assert.rejects(broken.add([article()])); assert.equal(writes, 0);
});
test('archive capacity never evicts old evidence and failed oversized imports are atomic', async () => {
  const h = harness(); await h.store.initialize(); await h.store.add(Array.from({ length: 300 }, (_, i) => article({ url: `https://example.invalid/${i}` })));
  const before = JSON.stringify(h.saved); await assert.rejects(h.store.add([article()]), /300/); assert.equal(JSON.stringify(h.saved), before);
  await h.store.remove(h.store.state().articles[0].id); await h.store.add([article()]); assert.equal(h.store.state().articles.length, 300);
});
test('author sync preserves other authors on failure, records skipped rows and deduplicates repeated runs', async () => {
  const files = new Map(); let ids = ['1', '2']; let failed = true; const calls = [];
  class FakeNews { async getNewsDataStrict(id) { calls.push(id); if (id === '2' && failed) throw new Error('HTTP 403，请更新 Cookie'); return [{ id: '100', text: '<p>完整作者正文</p>', user: { id, screen_name: '作者' + id }, created_at: 1796011200000 }, { id: 'invalid' }]; } }
  const { authorReview } = load('src/service/authorReview.ts', { vscode: { Uri: { joinPath: (...parts) => parts.join('/') }, workspace: { fs: {
    readFile: async file => { if (!files.has(file)) throw Object.assign(new Error(), { code: 'FileNotFound' }); return files.get(file); }, createDirectory: async () => {},
    writeFile: async (file, bytes) => { files.set(file, Buffer.from(bytes)); }, rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
  } } }, '../explorer/newsService': { NewsService: FakeNews, normalizeXueQiuUserId: id => /^\d+$/.test(id) ? id : undefined }, '../shared/leekConfig': { LeekFundConfig: { getConfig: () => ids } } });
  const context = { globalStorageUri: '/storage', subscriptions: [] }; await authorReview.initialize(context); await authorReview.sync();
  let state = authorReview.state(); assert.equal(state.articles.length, 1); assert(state.lastSync.authors.find(row => row.id === '2').error.includes('403')); assert.equal(state.lastSync.authors[0].skipped, 1);
  failed = false; await authorReview.sync(); state = authorReview.state(); assert.equal(state.articles.length, 2); assert.equal(state.lastSync.added, 1); assert.equal(state.lastSync.duplicates, 1);
  assert.equal(authorReview.find(state.articles[0].id).content, '完整作者正文'); assert.equal(state.articles[0].content, undefined);
  ids = []; await assert.rejects(authorReview.sync(), /添加作者/); context.subscriptions.forEach(item => item.dispose());
});
(async () => { let failed = 0; for (const [name, run] of cases) { try { await run(); console.log('PASS', name); } catch (error) { failed++; console.error('FAIL', name, error); } } console.log(`${cases.length - failed}/${cases.length} author review tests passed`); process.exitCode = failed ? 1 : 0; })();
