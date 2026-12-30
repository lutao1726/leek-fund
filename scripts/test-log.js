// Logging governance: level filtering via LEEK_LOG_LEVEL, console channel mapping and secret redaction.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

function loadLog() {
  const exports = {};
  const calls = [];
  const env = {};
  const consoleMock = {
    log: (...args) => calls.push(['log', ...args]),
    warn: (...args) => calls.push(['warn', ...args]),
    error: (...args) => calls.push(['error', ...args]),
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/shared/log.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, console: consoleMock, process: { env }, Date, require: () => { throw new Error('no deps'); } }, { filename: 'log.ts' });
  return { Log: exports.default, redactSensitive: exports.redactSensitive, calls, env: (level) => { if (level === undefined) delete env.LEEK_LOG_LEVEL; else env.LEEK_LOG_LEVEL = level; } };
}

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('default level is info: debug hidden, info/warn/error routed to matching console channel', () => {
  const { Log, calls, env } = loadLog(); env(undefined);
  Log.debug('hidden');
  Log.info('hello');
  Log.warn('careful');
  Log.error('boom');
  assert.deepEqual(calls.map(c => c[0]), ['log', 'warn', 'error']);
  assert(calls[0].join(' ').includes('[info]') && calls[0].join(' ').includes('hello'));
  assert(calls[1].join(' ').includes('[warn]'));
  assert(calls[2].join(' ').includes('[error]'));
});

test('LEEK_LOG_LEVEL filters debug/info/warn/error/silent', () => {
  const { Log, calls, env } = loadLog();
  env('debug'); Log.debug('d'); Log.info('i'); assert.deepEqual(calls.map(c => c[0]), ['log', 'log']); calls.length = 0;
  env('warn'); Log.info('i'); Log.warn('w'); Log.error('e'); assert.deepEqual(calls.map(c => c[0]), ['warn', 'error']); calls.length = 0;
  env('error'); Log.warn('w'); Log.error('e'); assert.deepEqual(calls.map(c => c[0]), ['error']); calls.length = 0;
  env('silent'); Log.error('e'); assert.equal(calls.length, 0); calls.length = 0;
  env('bogus'); Log.info('i'); assert.equal(calls.length, 1, 'unknown level falls back to info');
  env(undefined);
});

test('query tokens, JSON fields and Bearer headers are redacted before reaching console', () => {
  const { Log, redactSensitive, calls, env } = loadLog(); env(undefined);
  assert.equal(redactSensitive('https://open.feishu.cn/open-apis/bot/v2/hook/abc?access_token=secret123&x=1'), 'https://open.feishu.cn/open-apis/bot/v2/hook/abc?access_token=***&x=1');
  assert.equal(redactSensitive('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private-token'), 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=***');
  assert.equal(redactSensitive('{"apiKey":"sk-abc","model":"m"}'), '{"apiKey":"***","model":"m"}');
  assert.equal(redactSensitive('Authorization: Bearer eyJhbGciOi.abc.def'), 'Authorization: Bearer ***');
  assert.equal(redactSensitive('plain text without secrets'), 'plain text without secrets');
  Log.info('url', 'https://x.test/?token=abc');
  Log.warn('header', 'Authorization: Bearer topsecret');
  Log.error('failure', new Error('request https://x.test/?api_key=leak failed'));
  const text = calls.map(c => c.map(String).join(' ')).join('\n');
  assert(!text.includes('token=abc') && !text.includes('topsecret') && !text.includes('api_key=leak'), text);
  assert(text.includes('***'));
});

test('non-string values and multiple arguments pass through untouched', () => {
  const { Log, calls, env } = loadLog(); env(undefined);
  Log.info('count', 42, true, null, { plain: 'object' });
  assert.equal(calls.length, 1);
  assert(calls[0].includes(42) && calls[0].includes(true) && calls[0].includes(null));
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} log tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
