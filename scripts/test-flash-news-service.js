const fs = require('fs');
const vm = require('vm');
const ts = require('typescript');
const assert = require('assert').strict;
const axios = require('axios');

function load(file, mocks, extra = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    exports, require: id => {
      if (!(id in mocks)) throw Error('Unexpected dependency ' + id);
      return mocks[id];
    }, console: { error() {}, warn() {} }, AbortController, ...extra,
  }, { filename: file });
  return exports;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const row = id => ({ id, title: 'news ' + id, summary: '', created_at: 1796169600 + id, impact: 0 });
const snapshot = messages => ({ data: { code: 20000, data: { messages, next_cursor: 'cursor' } } });
function fixture() {
  const requests = [], sent = [];
  let authenticate = async () => 'test-only-token';
  const { FlashNewsService } = load('src/webview/leek-center/flash-news-service.ts', {
    '../../shared/httpClient': { httpGet: (_url, options) => {
      const gate = deferred(); requests.push({ ...gate, options }); return gate.promise;
    } },
    '../../shared/xgbAuth': { getXuanGuBaoIvankaToken: () => authenticate() },
  }, {
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : ['2026-12-01T16:30:00Z'])); }
      static now() { return Date.parse('2026-12-01T16:30:00Z'); }
    },
  });
  return { service: new FlashNewsService({ postMessage: data => sent.push(data) }), requests, sent,
    authenticate: fn => { authenticate = fn; } };
}
const cases = [];
const test = (name, run) => cases.push([name, run]);

test('50 refreshes and an analysis share one authenticated HTTP batch and one page update', async () => {
  const { service, requests, sent } = fixture();
  const deliveries = Array.from({ length: 50 }, () => service.getNewsData());
  const analysis = service.fetchNewsData();
  await flush();
  assert.equal(requests.length, 2, 'concurrent refreshes must not multiply the two upstream requests');
  assert(requests.every(item => item.options.timeout === 10000 && item.options.signal instanceof AbortSignal));
  assert.equal(requests[1].options.params.start_time, Date.parse('2026-12-02T00:00:00+08:00') / 1000,
    'the news day follows Shanghai time even when the host uses another timezone');
  requests[0].resolve(snapshot([row(2), null, row(1), row(2), { ...row(3), title: 123 }]));
  requests[1].resolve(snapshot([row(4), row(4), row(5)]));
  await Promise.all(deliveries);
  const data = await analysis;
  assert.deepEqual(Array.from(data.messages, item => item.id), [2, 1]);
  assert.deepEqual(Array.from(data.allDayMessages, item => item.id), [5, 4]);
  assert.equal(sent.length, 1);
  assert(!JSON.stringify(sent).includes('test-only-token'));
  service.dispose();
});

test('each snapshot can fail independently, reports a safe error, and remains retryable', async () => {
  const { service, requests, sent } = fixture();
  let delivery = service.getNewsData();
  await flush();
  requests[0].reject(Error('secret upstream request configuration'));
  requests[1].resolve(snapshot([row(4)]));
  await delivery;
  assert.equal(sent[0].data.messages, undefined, 'failed latest data cannot erase an existing list');
  assert.equal(sent[0].data.allDayMessages[0].id, 4);
  assert.match(sent[0].data.error, /最新快讯/);
  assert(!JSON.stringify(sent).includes('secret'));

  delivery = service.getNewsData();
  await flush();
  requests[2].resolve({ data: { code: 20000, data: { messages: {} } } });
  requests[3].resolve({ data: { code: 403 } });
  await delivery;
  assert.equal(sent[1].data.messages, undefined);
  assert.equal(sent[1].data.allDayMessages, undefined);
  assert(sent[1].data.error);

  delivery = service.getNewsData();
  await flush();
  requests[4].resolve(snapshot([])); requests[5].resolve(snapshot([]));
  await delivery;
  assert.equal(sent[2].data.messages.length, 0, 'a successful empty response does clear obsolete rows');
  assert.equal(sent[2].data.allDayMessages.length, 0);
  assert.equal(sent[2].data.error, undefined);
  service.dispose();
});

test('closing during authentication prevents HTTP work and closing in flight cancels both requests', async () => {
  let state = fixture();
  const auth = deferred(); state.authenticate(() => auth.promise);
  let delivery = state.service.getNewsData();
  state.service.dispose(); auth.resolve('late-token');
  await delivery;
  assert.equal(state.requests.length, 0);
  assert.equal(state.sent.length, 0);

  state = fixture();
  delivery = state.service.getNewsData();
  await flush();
  state.service.dispose(); state.service.dispose();
  assert(state.requests.every(item => item.options.signal.aborted));
  state.requests.forEach(item => item.resolve(snapshot([row(1)])));
  await delivery;
  assert.equal(state.sent.length, 0, 'late replies cannot post to a closed page');
  await state.service.getNewsData();
  assert.equal(state.requests.length, 2, 'a disposed service cannot restart requests');
});

test('successful latest news survives a failed daily snapshot, and malformed-only lists stay unavailable', async () => {
  const { service, requests, sent } = fixture();
  let delivery = service.getNewsData();
  await flush();
  requests[0].resolve(snapshot(Array.from({ length: 25 }, (_, i) => row(i + 1))));
  requests[1].reject(Error('network'));
  await delivery;
  assert.equal(sent[0].data.messages.length, 20);
  assert.equal(sent[0].data.messages[0].id, 25);
  assert.equal(sent[0].data.allDayMessages, undefined);
  assert.match(sent[0].data.error, /当日快讯/);
  delivery = service.getNewsData();
  await flush();
  requests[2].resolve(snapshot([null, {}, { ...row(1), created_at: 'invalid' }]));
  requests[3].resolve(snapshot(Array.from({ length: 110 }, (_, i) => row(i + 1))));
  await delivery;
  assert.equal(sent[1].data.messages, undefined, 'an invalid payload cannot erase valid previous news');
  assert.equal(sent[1].data.allDayMessages.length, 100);
  service.dispose();
});

test('authentication failures are sanitized and allow a later refresh', async () => {
  const { service, requests, sent, authenticate } = fixture();
  authenticate(async () => { throw Error('secret token'); });
  await service.getNewsData();
  assert(sent[0].data.error);
  assert(!JSON.stringify(sent).includes('secret'));
  authenticate(async () => null);
  const delivery = service.getNewsData();
  await flush();
  requests.forEach(item => item.resolve(snapshot([])));
  await delivery;
  assert.equal(sent.length, 2);
  assert.equal(sent[1].data.error, undefined);
  service.dispose();
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name, error); }
  }
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
