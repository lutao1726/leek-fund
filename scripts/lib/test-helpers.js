// Shared loader for regression scripts: compile TypeScript on the fly, inject module mocks,
// and provide a reusable fake VS Code host surface.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
const { EventEmitter } = require('events');

const ROOT = path.resolve(__dirname, '../..');

// Common Node modules are always available; only project-relative imports require explicit mocks.
const NATIVE_MODULES = new Set(['events', 'fs', 'path', 'crypto', 'util', 'os', 'buffer', 'http', 'https', 'net', 'zlib', 'stream', 'querystring', 'url']);

/** Load a TS/JS module with strict dependency mocks (unknown imports throw). */
function loadTs(file, mocks = {}, globals = {}) {
  const filename = path.isAbsolute(file) ? file : path.join(ROOT, file);
  const exports = {};
  const context = {
    exports, module: { exports }, URL, AbortController, Buffer, Date, Promise, Set, Map,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    require: id => {
      if (id in mocks) return mocks[id];
      if (NATIVE_MODULES.has(id)) return require(id);
      throw new Error('Unexpected dependency ' + id);
    },
    ...globals,
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context, { filename });
  return exports;
}

/** Register require.extensions['.ts'] so plain require() can load source modules in Node. */
function registerTsRequire() {
  if (require.extensions['.ts'] && require.extensions['.ts'].__leek) return;
  const hook = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, fileName: filename },
  }).outputText, filename);
  hook.__leek = true;
  require.extensions['.ts'] = hook;
}

/** In-memory settings + configuration object compatible with workspace.getConfiguration('leek-fund', null). */
function fakeConfiguration(initial = {}, scope = 'leek-fund') {
  const store = { ...initial };
  const updates = [];
  return {
    store,
    updates,
    getConfiguration: () => ({
      get: (key, fallback) => {
        const full = key.includes('.') ? key : scope + '.' + key;
        return store[full] === undefined ? fallback : store[full];
      },
      update: async (key, value) => {
        const full = key.includes('.') ? key : scope + '.' + key;
        updates.push([full, value]);
        store[full] = value;
      },
    }),
  };
}

/** Minimal VS Code host double covering the APIs used by host-side services. */
function fakeVscode(options = {}) {
  const events = new EventEmitter();
  const messages = [];
  const warnings = [];
  const errors = [];
  const config = fakeConfiguration(options.settings || {});
  const window = {
    showInformationMessage: msg => { messages.push(msg); return Promise.resolve(undefined); },
    showWarningMessage: msg => { warnings.push(msg); return Promise.resolve(undefined); },
    showErrorMessage: msg => { errors.push(msg); return Promise.resolve(undefined); },
    showInputBox: async () => undefined,
    showQuickPick: async () => undefined,
    activeTextEditor: undefined,
    onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    onDidChangeTextEditorSelection: () => ({ dispose() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
  };
  const vscode = {
    window,
    commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => undefined },
    workspace: {
      getConfiguration: () => config.getConfiguration(),
      onDidChangeConfiguration: listener => { events.on('config', listener); return { dispose: () => events.off('config', listener) }; },
      workspaceFolders: undefined,
      fs: {},
    },
    env: { language: 'zh-cn', machineId: 'test-machine' },
    Uri: { parse: value => value, joinPath: (...parts) => parts.join('/') },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { One: 1, Active: -1 },
    ThemeColor: class {},
    EventEmitter: class {
      constructor() { this.emitter = new EventEmitter(); this.event = listener => { this.emitter.on('event', listener); return { dispose: () => this.emitter.off('event', listener) }; }; }
      fire(value) { this.emitter.emit('event', value); }
      dispose() { this.emitter.removeAllListeners(); }
    },
  };
  return { vscode, config, messages, warnings, errors, events };
}

/** Deferred promise helper. */
function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, no) => { resolve = ok; reject = no; });
  return { promise, resolve, reject };
}

module.exports = { ROOT, loadTs, registerTsRequire, fakeConfiguration, fakeVscode, deferred };
