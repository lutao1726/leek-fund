const fs = require('fs');
const vm = require('vm');
const assert = require('assert').strict;
const ts = require('typescript');

const timers = new Map();
const published = [];
const requests = [];
let response;
let sequence = 0;
const exportsObject = {};
const mocks = {
  '../../../shared/httpClient': { httpGet: async (_url, options) => { requests.push(options); return response(); } },
  '../../../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
  '../NewsFlushServiceAbstractClass': { default: class { print(text, source) { published.push({ text, source }); } } },
  '../../../shared/utils': { formatDateTime: date => date.toISOString() },
  '../../../shared/xgbAuth': { getXuanGuBaoIvankaToken: async () => null },
  '../../../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/output/flash-news/impl/XuanGuBaoFLushServices.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, {
  exports: exportsObject,
  require: id => { if (!(id in mocks)) throw Error('Unexpected dependency ' + id); return mocks[id]; },
  console: { log() {}, warn() {} },
  AbortController,
  setTimeout: (run, delay) => { timers.set(++sequence, { run, delay }); return sequence; },
  clearTimeout: id => timers.delete(id),
});
const flush = () => new Promise(resolve => setImmediate(resolve));
const row = id => ({ id, title: `news ${id}`, summary: '', created_at: id, impact: 0 });
const snapshot = (messages, cursor = 'same') => () => ({ data: { code: 20000, data: {
  messages, ...(cursor === null ? {} : { next_cursor: cursor }),
} } });
async function poll() {
  assert.equal(timers.size, 1);
  const [id, timer] = timers.entries().next().value;
  timers.delete(id);
  await timer.run();
  await flush();
}
const delay = () => timers.values().next().value.delay;

(async () => {
  response = snapshot([row(3), row(2), row(1)]);
  const service = new exportsObject.default({});
  await flush();
  assert.deepEqual(published.map(item => item.source.data.id), [1, 2, 3]);
  assert.equal(delay(), 10000);

  // A reordered snapshot and the same cursor still contain a new story.
  response = snapshot([row(2), row(4), row(3), row(1), row(4)]);
  await poll();
  assert.deepEqual(published.map(item => item.source.data.id), [1, 2, 3, 4]);

  response = snapshot([row(3), row(5)], null);
  await poll();
  response = snapshot([row(6), row(5)], null);
  await poll();
  assert.deepEqual(published.map(item => item.source.data.id), [1, 2, 3, 4, 5, 6]);

  response = snapshot([null, {}, { ...row(7), created_at: 'invalid' }, { ...row(8), title: 1 },
    { ...row(9), title: '', summary: '' }, { ...row(10), bkj_infos: [null, { name: '板块' }] },
    { ...row(11), bkj_infos: 'bad' }]);
  await poll();
  assert.deepEqual(published.slice(-2).map(item => item.source.data.id), [10, 11]);
  assert(!published.at(-1).text.includes('利空'));

  for (const expected of [20000, 40000, 80000, 160000, 300000, 300000]) {
    response = () => { throw Error('network'); };
    await poll();
    assert.equal(delay(), expected);
  }
  response = snapshot([]);
  await poll();
  assert.equal(delay(), 10000, 'successful empty snapshots reset backoff');
  response = () => ({ data: { code: 403 } });
  await poll();
  assert.equal(delay(), 20000, 'API errors also trigger backoff');
  response = () => ({ data: { code: 20000, data: { messages: {} } } });
  await poll();
  assert.equal(delay(), 40000);

  response = snapshot(Array.from({ length: 2100 }, (_, index) => row(index + 100)));
  await poll();
  assert(service.seen.size <= 2000, 'deduplication memory stays bounded');
  const staleTimer = timers.values().next().value;
  service.destroy();
  const requestCount = requests.length;
  await staleTimer.run();
  assert.equal(requests.length, requestCount);
  assert.equal(timers.size, 0);
  console.log('PASS news snapshots: ordering, deduplication, malformed rows, bounded retry, recovery and disposal');
})().catch(error => { console.error(error); process.exitCode = 1; });
