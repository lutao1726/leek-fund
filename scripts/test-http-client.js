// Unified HTTP client: per-provider concurrency, bounded retry, 429 backoff, obsolete-work and abort handling.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

function load(file, mocks = {}, extra = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    exports, URL, console: { log() {}, error() {}, warn() {} }, AbortController,
    setTimeout: (fn) => { Promise.resolve().then(fn); return 0; }, clearTimeout() {},
    require: id => { if (!(id in mocks)) throw Error('Unexpected dependency ' + id); return mocks[id]; },
    ...extra,
  }, { filename: file });
  return exports;
}

const requestLimit = load('src/shared/requestLimit.ts');
let calls = [];
let handler = async () => ({ data: 'ok' });
const axiosMock = { request: config => { calls.push(config); return handler(config); } };
const client = load('src/shared/httpClient.ts', { axios: { default: axiosMock }, './requestLimit': requestLimit });

const cases = [];
const test = (name, run) => cases.push([name, run]);
const tick = () => new Promise(resolve => setImmediate(resolve));
const gate = () => { let resolve, reject; const promise = new Promise((ok, no) => { resolve = ok; reject = no; }); return { promise, resolve, reject }; };
const reset = () => { calls = []; handler = async () => ({ data: 'ok' }); client.resetHttpProvidersForTests(); };

test('concurrency is capped per provider and queued work starts as slots free', async () => {
  reset();
  client.registerHttpProvider({ name: 'p1', concurrency: 2, retry: false });
  const gates = Array.from({ length: 5 }, () => gate());
  let active = 0, maxActive = 0, started = 0;
  handler = () => { active++; started++; maxActive = Math.max(maxActive, active); return gates[started - 1].promise.finally(() => { active--; }); };
  const tasks = Array.from({ length: 5 }, (_, i) => client.httpGet('https://example.invalid/' + i, { provider: 'p1' }));
  await tick();
  assert.equal(calls.length, 2, 'only the configured number of requests may be in flight');
  gates[0].resolve({ data: 'a' }); await tick();
  assert.equal(calls.length, 3);
  gates[1].resolve({ data: 'b' }); gates[2].resolve({ data: 'c' }); await tick(); await tick();
  assert.equal(calls.length, 5);
  gates[3].resolve({ data: 'd' }); gates[4].resolve({ data: 'e' });
  const results = await Promise.all(tasks);
  assert.deepEqual(results.map(r => r.data), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(maxActive, 2);
  assert.equal(calls[0].timeout, 15000, 'provider default timeout is applied');
});

test('5xx and timeout retry once; 4xx fails fast; explicit timeout wins', async () => {
  reset();
  let attempts = 0;
  handler = async () => { attempts++; if (attempts === 1) throw { response: { status: 503 } }; return { data: 'recovered' }; };
  assert.equal((await client.httpGet('https://example.invalid/a', { provider: 'p2', timeout: 1234 })).data, 'recovered');
  assert.equal(attempts, 2);
  assert.equal(calls[0].timeout, 1234);

  attempts = 0;
  handler = async () => { attempts++; throw { response: { status: 503 } }; };
  await assert.rejects(client.httpGet('https://example.invalid/b', { provider: 'p2' }));
  assert.equal(attempts, 2, 'persistent 5xx stops after one retry');

  attempts = 0;
  handler = async () => { attempts++; throw { response: { status: 404 } }; };
  await assert.rejects(client.httpGet('https://example.invalid/c', { provider: 'p2' }));
  assert.equal(attempts, 1, '4xx is not retried');

  attempts = 0;
  handler = async () => { attempts++; if (attempts === 1) throw { code: 'ECONNABORTED' }; return { data: 'slow-ok' }; };
  assert.equal((await client.httpGet('https://example.invalid/d', { provider: 'p2' })).data, 'slow-ok');
  assert.equal(attempts, 2, 'timeouts retry once');

  attempts = 0;
  handler = async () => { attempts++; throw new Error('offline'); };
  await assert.rejects(client.httpGet('https://example.invalid/e', { provider: 'p2' }), /offline/);
  assert.equal(attempts, 1, 'plain network failures keep their original single-shot behaviour');
});

test('429 marks the provider blocked until Retry-After and never hammers upstream', async () => {
  reset();
  let attempts = 0;
  handler = async () => { attempts++; throw { response: { status: 429, headers: { 'retry-after': '60' } } }; };
  await assert.rejects(client.httpGet('https://example.invalid/a', { provider: 'p3' }));
  assert.equal(attempts, 1, '429 is not retried immediately');
  await assert.rejects(client.httpGet('https://example.invalid/b', { provider: 'p3' }), /Rate limited/);
  assert.equal(attempts, 1, 'blocked provider rejects locally without a new HTTP request');
});

test('obsolete requests are dropped before sending and between retries', async () => {
  reset();
  let attempts = 0;
  handler = async () => { attempts++; throw { response: { status: 503 } }; };
  await assert.rejects(client.httpGet('https://example.invalid/a', { provider: 'p4', wanted: () => false }), error => error.code === 'ERR_OBSOLETE');
  assert.equal(attempts, 0, 'obsolete work never reaches axios');

  let wanted = true;
  handler = async () => { attempts++; wanted = false; throw { response: { status: 503 } }; };
  await assert.rejects(client.httpGet('https://example.invalid/b', { provider: 'p4', wanted: () => wanted }), error => error.code === 'ERR_OBSOLETE');
  assert.equal(attempts, 1, 'a retry is skipped once the caller no longer wants the result');
});

test('aborting a queued request removes it without sending; POST keeps its body', async () => {
  reset();
  client.registerHttpProvider({ name: 'p5', concurrency: 1, retry: false });
  const first = gate();
  handler = () => first.promise;
  const blocking = client.httpGet('https://example.invalid/first', { provider: 'p5' });
  await tick();
  const controller = new AbortController();
  const queued = client.httpGet('https://example.invalid/second', { provider: 'p5', signal: controller.signal });
  controller.abort();
  await assert.rejects(queued, { name: 'AbortError' });
  first.resolve({ data: 'first' });
  await blocking;
  assert.equal(calls.length, 1, 'aborted queued work never starts');
  await client.httpPost('https://example.invalid/post', { hello: 'world' }, { provider: 'p5' });
  assert.equal(calls[1].method, 'POST');
  assert.deepEqual(calls[1].data, { hello: 'world' });
});

test('per-request retry:false disables the provider default (login/one-shot writes)', async () => {
  reset();
  let attempts = 0;
  handler = async () => { attempts++; throw { response: { status: 503 } }; };
  await assert.rejects(client.httpPost('https://example.invalid/login', { user: 'u' }, { provider: 'p6', retry: false }));
  assert.equal(attempts, 1, 'retry:false never replays the request');
  attempts = 0;
  await assert.rejects(client.httpGet('https://example.invalid/read', { provider: 'p6' }));
  assert.equal(attempts, 2, 'other requests on the same provider keep the default retry behaviour');
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} http client tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
