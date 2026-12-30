// Security-focused regression: AI endpoint policy, Webview bridge policy, local proxy origin policy and secret storage.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

function load(file, mocks = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    exports, URL, console: { log() {}, error() {}, warn() {} },
    require: id => { if (!(id in mocks)) throw Error('Unexpected dependency ' + id); return mocks[id]; },
  }, { filename: file });
  return exports;
}

const cases = [];
const test = (name, run) => cases.push([name, run]);

const { validateAiBaseUrl } = load('src/shared/aiEndpoint.ts');
const { BRIDGE_ALLOWED_HOSTS, isAllowedBridgeUrl, sanitizeBridgeRequest, isAllowedProxyOrigin } = load('src/shared/fetchPolicy.ts');
const aiKeys = load('src/shared/aiKeys.ts');
const aiSecrets = load('src/shared/aiSecrets.ts', { './aiKeys': aiKeys });

test('AI base URL accepts HTTPS and loopback HTTP only, without embedded credentials', () => {
  for (const value of ['https://api.example.com/v1', ' https://api.example.com/v1 ', 'http://localhost:11434/v1', 'http://127.0.0.1:8080/v1', 'http://[::1]:8080/v1']) {
    assert.equal(validateAiBaseUrl(value).ok, true, value);
  }
  for (const value of ['', '   ', undefined, 'not a url', 'ftp://api.example.com', 'http://api.example.com/v1', 'http://192.168.1.10/v1', 'http://localhost.evil.example/v1', 'https://user:pass@api.example.com/v1', 'https://user@api.example.com/v1']) {
    const result = validateAiBaseUrl(value);
    assert.equal(result.ok, false, String(value));
    assert(result.reason.length > 0);
  }
  assert.equal(validateAiBaseUrl(' https://api.example.com/v1 ').baseUrl, 'https://api.example.com/v1');
});

test('bridge allowlist accepts only known quote/search hosts and rejects look-alikes', () => {
  assert.deepEqual([...BRIDGE_ALLOWED_HOSTS], ['proxy.finance.qq.com', 'www.iwencai.com']);
  assert.equal(isAllowedBridgeUrl('https://proxy.finance.qq.com/ifzqgtimg/appstock/smartbox/search/get'), true);
  assert.equal(isAllowedBridgeUrl('http://www.iwencai.com/stockpick/load-data'), true);
  for (const url of ['https://evil.example/collect', 'https://proxy.finance.qq.com.evil.example/x', 'https://proxy.finance.qq.com@evil.example/x', 'https://sub.proxy.finance.qq.com/x', 'file:///etc/passwd', 'https://www.iwencai.com.evil.example/x', '', undefined]) {
    assert.equal(isAllowedBridgeUrl(url), false, String(url));
  }
});

test('bridge sanitizer drops URL-override options and forbidden headers', () => {
  const safe = sanitizeBridgeRequest({
    url: 'https://proxy.finance.qq.com/x', method: 'get', baseURL: 'https://evil.example', proxy: { host: 'evil.example' }, socketPath: '/tmp/sock',
    params: { q: '贵州茅台' }, headers: { 'hexin-v': 'token', 'X-Requested-With': 'XMLHttpRequest', Host: 'evil.example', Cookie: 'a=b', Authorization: 'Bearer x', 'bad name': 'x', 'x-num': 1 },
    responseType: 'arraybuffer', maxRedirects: 99, transformResponse: 'x',
  });
  assert.equal(safe.url, 'https://proxy.finance.qq.com/x');
  assert.equal(safe.method, 'GET');
  assert.equal(safe.baseURL, undefined);
  assert.equal(safe.proxy, undefined);
  assert.equal(safe.socketPath, undefined);
  assert.equal(safe.maxRedirects, undefined);
  assert.equal(safe.transformResponse, undefined);
  assert.deepEqual({ ...safe.headers }, { 'hexin-v': 'token', 'X-Requested-With': 'XMLHttpRequest' });
  assert.equal(safe.responseType, 'arraybuffer');
  assert.equal(sanitizeBridgeRequest({ url: 'https://proxy.finance.qq.com/x', method: 'DELETE' }), undefined);
  assert.equal(sanitizeBridgeRequest({ url: 'https://evil.example/x', method: 'GET' }), undefined);
  assert.equal(sanitizeBridgeRequest(null), undefined);
  const defaulted = sanitizeBridgeRequest({ url: 'https://www.iwencai.com/x' });
  assert.equal(defaulted.method, 'GET');
});

test('proxy origin policy allows Webview/loopback/null only', () => {
  for (const origin of [undefined, null, '', 'null', 'vscode-webview://abc', 'vscode-webview-resource://abc', 'http://localhost:16100', 'http://127.0.0.1:16100', 'http://localhost']) {
    assert.equal(isAllowedProxyOrigin(origin), true, String(origin));
  }
  for (const origin of ['https://evil.example', 'http://evil.example', 'https://localhost.evil.example', 'http://localhost.evil.example', 'vscode-webview.evil.example', 'chrome-extension://abc', 'http://127.0.0.1.evil.example']) {
    assert.equal(isAllowedProxyOrigin(origin), false, String(origin));
  }
});

test('AI key cache falls back to legacy settings until secret storage is initialized', () => {
  aiSecrets.resetSecretCacheForTests();
  assert.deepEqual(Array.from(aiSecrets.getAiApiKeys('legacy-a, legacy-b ,,legacy-a')), ['legacy-a', 'legacy-b']);
  assert.equal(aiSecrets.getXueqiuCookie(' cookie=1 '), 'cookie=1');
  aiSecrets.setCachedAiKeys('stored-1,stored-2');
  assert.deepEqual(Array.from(aiSecrets.getAiApiKeys('legacy')), ['stored-1', 'stored-2']);
  aiSecrets.setCachedAiKeys('');
  assert.deepEqual(Array.from(aiSecrets.getAiApiKeys('legacy')), []);
  aiSecrets.setCachedXueqiuCookie(' stored-cookie ');
  assert.equal(aiSecrets.getXueqiuCookie('legacy-cookie'), 'stored-cookie');
  aiSecrets.resetSecretCacheForTests();
});

test('secret store migrates legacy plaintext settings, persists keys and reacts to external secret changes', async () => {
  const secrets = new Map();
  const listeners = [];
  const updates = [];
  const settings = { aiConfig: { apiKey: 'legacy-a,legacy-b', baseUrl: 'https://api.example.com/v1', model: 'm' }, xueqiuCookie: 'xq=legacy', aiStockHistoryRange: '3m' };
  const context = {
    subscriptions: [],
    secrets: {
      get: async key => secrets.get(key),
      store: async (key, value) => { secrets.set(key, value); },
      delete: async key => { secrets.delete(key); },
      onDidChange: listener => { listeners.push(listener); return { dispose() {} }; },
    },
  };
  const vscode = {
    workspace: { getConfiguration: () => ({
      get: (key, fallback) => settings[key] === undefined ? fallback : settings[key],
      update: async (key, value) => { updates.push([key, value]); settings[key] = value; },
    }) },
  };
  const store = load('src/service/aiSecretStore.ts', { vscode, '../shared/aiKeys': aiKeys, '../shared/aiSecrets': aiSecrets });
  aiSecrets.resetSecretCacheForTests();
  await store.initializeAiSecrets(context);
  assert.equal(secrets.get(store.AI_KEYS_SECRET), 'legacy-a,legacy-b');
  assert.equal(secrets.get(store.XUEQIU_COOKIE_SECRET), 'xq=legacy');
  assert.equal(settings.aiConfig.apiKey, '', 'legacy AI key is removed from settings after migration');
  assert.equal(settings.aiConfig.baseUrl, 'https://api.example.com/v1');
  assert.equal(settings.xueqiuCookie, '', 'legacy cookie is removed from settings after migration');
  assert.deepEqual(Array.from(aiSecrets.getAiApiKeys('ignored')), ['legacy-a', 'legacy-b']);
  assert.equal(aiSecrets.getXueqiuCookie('ignored'), 'xq=legacy');
  assert.equal(updates.length, 2);

  await store.saveAiApiKeys(' new-1, new-2 ');
  assert.equal(secrets.get(store.AI_KEYS_SECRET), 'new-1,new-2');
  assert.deepEqual(Array.from(aiSecrets.getAiApiKeys()), ['new-1', 'new-2']);
  await store.saveXueqiuCookie('xq=new');
  assert.equal(secrets.get(store.XUEQIU_COOKIE_SECRET), 'xq=new');
  assert.equal(aiSecrets.getXueqiuCookie(), 'xq=new');

  // External SecretStorage edits (e.g. Settings Sync or another window) refresh the cache.
  secrets.set(store.AI_KEYS_SECRET, 'external-key');
  secrets.set(store.XUEQIU_COOKIE_SECRET, 'xq=external');
  await Promise.all(listeners.map(listener => listener({ key: store.AI_KEYS_SECRET })));
  assert.deepEqual(Array.from(aiSecrets.getAiApiKeys()), ['external-key']);
  await Promise.all(listeners.map(listener => listener({ key: store.XUEQIU_COOKIE_SECRET })));
  assert.equal(aiSecrets.getXueqiuCookie(), 'xq=external');
  aiSecrets.resetSecretCacheForTests();
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} security tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
