const assert = require('assert').strict;
const fs = require('fs'), path = require('path'), Module = require('module'), ts = require('typescript');
function harness() {
  const requests = [], warnings = [], state = { cookie: '', initCalls: 0 };
  let init = async () => 'anonymous-cookie';
  let get = async () => ({ status: 200, data: { user: { id: 2657407918, screen_name: '何纯在南国' } } });
  const filename = path.resolve(__dirname, '../src/explorer/newsService.ts');
  const limiter = new Module(filename, module);
  limiter._compile(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/shared/requestLimit.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, filename);
  const mocks = {
    '../shared/requestLimit': limiter.exports,
    axios: { default: { get: async (...args) => { requests.push(args); return get(...args); } } },
    vscode: { TreeItem: class { constructor(label) { this.label = label; } }, Uri: { parse: uri => uri }, window: { showWarningMessage: async text => { warnings.push(text); } }, commands: { executeCommand() {} } },
    '../shared/utils': { randHeader: () => ({}) },
    '../shared/leekConfig': { LeekFundConfig: { getConfig: () => state.cookie } },
    '../shared/aiSecrets': { getXueqiuCookie: value => String(value ?? '').trim() },
    '../shared/xueqiu-helper': { defaultXueQiuHeaders: {}, getXueQiuToken: async () => { state.initCalls++; return init(); } },
  };
  const m = new Module(filename, module);
  m.require = name => { if (!(name in mocks)) throw new Error(name); return mocks[name]; };
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename);
  return { ...m.exports, state, requests, warnings, setInit: fn => { init = fn; }, setGet: fn => { get = fn; } };
}
(async () => {
  const h = harness();
  for (const input of ['2657407918', ' 2657407918 ', 'https://www.xueqiu.com/u/2657407918#/comments', 'https://xueqiu.com/2657407918']) assert.equal(h.normalizeXueQiuUserId(input), '2657407918');
  for (const input of ['', 'abc', 'https://evil.test/u/2657407918', 'https://xueqiu.com/2657407918/123']) assert.equal(h.normalizeXueQiuUserId(input), undefined);
  let finish;
  h.setInit(() => new Promise(resolve => { finish = resolve; }));
  const service = new h.NewsService();
  const pending = service.getNewsUserList(['2657407918']);
  assert.equal(h.requests.length, 0, 'profile request must await cookie initialization');
  finish('initialized-cookie');
  const users = await pending;
  assert.equal(users[0].label, '何纯在南国');
  assert.equal(h.requests[0][1].headers.Cookie, 'initialized-cookie');
  h.state.cookie = 'configured-cookie';
  h.setGet(async () => { throw { response: { status: 410 }, config: { headers: { Cookie: 'configured-cookie' } } }; });
  const failed = await service.getNewsUserList(['2657407918', '2657407918']);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].id, '2657407918');
  assert(failed[0].tooltip.includes('HTTP 410'));
  assert(!failed[0].tooltip.includes('configured-cookie'));
  assert.equal(failed[0].command.command, 'vscode.open');
  assert.equal(h.requests.at(-1)[1].headers.Cookie, 'configured-cookie');
  h.state.cookie = 'updated-cookie';
  h.setGet(async () => ({ status: 200, data: { statuses: [{ id: 1 }] } }));
  assert.deepEqual(await service.getNewsData('2657407918'), [{ id: 1 }]);
  assert.equal(h.requests.at(-1)[1].headers.Cookie, 'updated-cookie');
  h.setGet(async () => ({ status: 200, data: '<html>blocked</html>' }));
  assert.equal((await service.getNewsUserList(['2657407918'])).length, 1, 'unexpected HTML must keep a visible fallback');
  await service.getNewsData('2657407918'); await service.getNewsData('2657407918');
  await assert.rejects(service.getNewsDataStrict('2657407918'), /未返回 JSON/);
  h.setGet(async () => ({ status: 200, data: { error_code: '400016', error_description: 'private-cookie' } }));
  await assert.rejects(service.getNewsDataStrict('2657407918'), error => /错误码 400016/.test(error.message) && !error.message.includes('private-cookie'));
  h.setGet(async () => ({ status: 200, data: { error_code: 'private-cookie' } }));
  await assert.rejects(service.getNewsDataStrict('2657407918'), error => /业务错误/.test(error.message) && !error.message.includes('private-cookie'));
  h.setGet(async () => ({ status: 200, data: {} }));
  await assert.rejects(service.getNewsDataStrict('2657407918'), /格式异常/);
  for (const [failure, message] of [
    [{ code: 'ECONNABORTED', message: 'private-cookie' }, /超时/],
    [{ code: 'ENOTFOUND' }, /域名/],
    [{ response: { status: 429 } }, /过于频繁/],
    [{ response: { status: 403 } }, /访问受限/],
  ]) {
    h.setGet(async () => { throw failure; });
    await assert.rejects(service.getNewsDataStrict('2657407918'), error => message.test(error.message) && !error.message.includes('private-cookie'));
  }
  h.setGet(async () => ({ status: 200, data: { statuses: [] } }));
  assert.deepEqual(await service.getNewsDataStrict('2657407918'), []);
  assert.equal(h.warnings.length, 1, 'polling failures must not repeatedly notify');
  const configured = harness(); configured.state.cookie = 'saved-cookie';
  await new configured.NewsService().getNewsUserList(['2657407918']);
  assert.equal(configured.state.initCalls, 0, 'configured cookies must skip anonymous bootstrap');
  const rejected = harness(); rejected.setInit(async () => { throw new Error('bootstrap unavailable'); });
  assert.equal((await new rejected.NewsService().getNewsUserList(['2657407918'])).length, 1);
  let active = 0, peak = 0;
  h.setGet(async (_, { params: { user_id: id } }) => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (id === '3') throw { response: { status: 404 } };
    return { status: 200, data: { user: { screen_name: id } } };
  });
  const ids = Array.from({ length: 15 }, (_, i) => String(i + 1));
  const [first, second] = await Promise.all([service.getNewsUserList([...ids, '3']), service.getNewsUserList(['99'])]);
  assert.equal(peak, 4);
  assert.deepEqual(first.map(row => row.id), ids);
  assert.equal(first[2].command.command, 'vscode.open');
  assert.equal(second[0].label, '99');
  const initial = h.requests.length;
  await service.getNewsUserList(['1', '2']);
  assert.equal(h.requests.length, initial, 'valid profiles use the cache');
  h.state.cookie = 'different-session';
  const before = h.requests.length;
  const burst = await Promise.all(Array.from({ length: 50 }, (_, i) =>
    service.getNewsUserList(i % 2 ? ids.slice().reverse() : ids)));
  assert.equal(h.requests.length - before, ids.length);
  assert.deepEqual(burst[1].map(row => row.id), ids.slice().reverse());
  await service.getNewsUserList(['3']);
  assert.equal(h.requests.length - before, ids.length + 1);
  h.state.cookie = 'another-session';
  const profileReplies = [];
  h.setGet(() => new Promise(resolve => profileReplies.push(name =>
    resolve({ status: 200, data: { user: { screen_name: name } } }))));
  const older = service.getNewsUserList(['7']);
  await new Promise(resolve => setImmediate(resolve));
  h.state.cookie = 'new-session';
  const newer = service.getNewsUserList(['7']);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(profileReplies.length, 2, 'account changes must isolate pending profiles');
  profileReplies[0]('old');
  await older;
  const same = service.getNewsUserList(['7']);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(profileReplies.length, 2, 'old completion must not evict the new request');
  profileReplies[1]('new');
  assert.equal((await newer)[0].label, 'new');
  assert.equal((await same)[0].label, 'new');
  h.setGet(async () => { throw { response: { status: 429, headers: { 'retry-after': '90' } } }; });
  const count = h.requests.length;
  await service.getNewsUserList(['100']);
  await service.getNewsUserList(['101']);
  assert.equal(h.requests.length, count + 1);
  console.log('PASS 50 overlapping profile refreshes share 15 calls, preserve order and isolate account changes');
  console.log('PASS bounded profile refreshes retain order and isolate failures');
  console.log('PASS: ID/link parsing, awaited initialization, configured/updated cookies, visible HTTP/HTML failures, timeline data, warning deduplication, bootstrap rejection');
})().catch(error => { console.error(error); process.exitCode = 1; });
