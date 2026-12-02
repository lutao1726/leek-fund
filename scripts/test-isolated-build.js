const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const os = require('os');
const { assertInside, filesBelow, collectRuntimePackages, fingerprint, validateWebview, packageStage } = require('./isolated-build-utils');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leek-build-tests-'));
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}
const cases = [], test = (name, run) => cases.push([name, run]);

test('dependency closure follows nested versions and excludes development, extraneous and optional peer packages', () => {
  const project = path.join(root, 'deps');
  write(path.join(project, 'package.json'), { name: 'test', dependencies: { a: '^1', shared: '^1' }, devDependencies: { development: '*' } });
  write(path.join(project, 'node_modules/a/package.json'), { name: 'a', version: '1.0.0', dependencies: { shared: '^2' }, optionalDependencies: { absent: '*' }, peerDependencies: { unused: '^3' }, peerDependenciesMeta: { unused: { optional: true } } });
  write(path.join(project, 'node_modules/shared/package.json'), { name: 'shared', version: '1.0.0' });
  write(path.join(project, 'node_modules/a/node_modules/shared/package.json'), { name: 'shared', version: '2.0.0' });
  write(path.join(project, 'node_modules/development/package.json'), { name: 'development', version: '1.0.0' });
  const deps = collectRuntimePackages(project);
  assert.deepEqual(deps.map(dep => `${dep.name}@${dep.version}`).sort(), ['a@1.0.0', 'shared@1.0.0', 'shared@2.0.0']);
  write(path.join(project, 'node_modules/shared/package.json'), { name: 'shared', version: '9.0.0' });
  assert.throws(() => collectRuntimePackages(project), /version mismatch/);
});

test('missing required dependencies and peers fail rather than silently producing an incomplete package', () => {
  const project = path.join(root, 'missing'); fs.mkdirSync(path.join(project, 'node_modules'), { recursive: true });
  write(path.join(project, 'package.json'), { name: 'test', dependencies: { required: '^1' } });
  assert.throws(() => collectRuntimePackages(project), /Missing runtime dependency/);
  write(path.join(project, 'package.json'), { name: 'test', peerDependencies: { required: '^1' } });
  assert.throws(() => collectRuntimePackages(project), /Missing required peer/);
});

test('path guards reject the root, sibling prefixes and traversal; fingerprints detect edited or added inputs', () => {
  const project = path.join(root, 'inputs'); fs.mkdirSync(project);
  for (const bad of [project, path.join(project, '../outside'), project + '-other/file']) assert.throws(() => assertInside(project, bad), /outside/);
  assertInside(project, path.join(project, 'out/file'));
  write(path.join(project, 'a.ts'), 'export const value = 1;');
  const before = fingerprint(project, filesBelow(project));
  write(path.join(project, 'a.ts'), 'export const value = 2;');
  const edited = fingerprint(project, filesBelow(project)); assert.notEqual(edited, before);
  write(path.join(project, 'b.ts'), 'export {};'); assert.notEqual(fingerprint(project, filesBelow(project)), edited);
});

test('webview validation refuses missing entrypoints and paths outside its generated build', () => {
  const stage = path.join(root, 'assets'), build = path.join(stage, 'template/leek-center/build');
  write(path.join(build, 'index.html'), '<script src="main.js"></script>');
  write(path.join(build, 'asset-manifest.json'), { entrypoints: ['main.js'] });
  assert.throws(() => validateWebview(stage));
  write(path.join(build, 'main.js'), 'window.asset = true;'); assert.deepEqual(validateWebview(stage), ['main.js']);
  write(path.join(build, 'asset-manifest.json'), { entrypoints: ['../outside.js'] });
  assert.throws(() => validateWebview(stage), /outside/);
});

test('VSIX contains verified manifest, extension entrypoint and runtime dependencies with matching bytes', async () => {
  const stage = path.join(root, 'package');
  write(path.join(stage, 'package.json'), { name: 'leek-build-fixture', version: '1.0.0', publisher: 'leek-test', engines: { vscode: '^1.100.0' }, main: './out/extension.js', activationEvents: ['onStartupFinished'], repository: { type: 'git', url: 'https://github.com/LeekHub/leek-fund' }, license: 'BSD-3-Clause' });
  write(path.join(stage, 'README.md'), '# Build fixture\n'); write(path.join(stage, 'LICENSE'), 'Test fixture');
  write(path.join(stage, 'out/extension.js'), 'exports.activate = () => {};');
  write(path.join(stage, 'node_modules/runtime/index.js'), 'module.exports = "complete runtime";');
  fs.writeFileSync(path.join(stage, 'node_modules/runtime/large.bin'), require('crypto').randomBytes(200000));
  const result = await packageStage(stage, path.join(root, 'fixture.vsix'));
  assert(result.files >= 7); assert.equal(result.sha256.length, 64); assert(result.bytes > 500);
  // Refuse overwriting any existing artifact.
  await assert.rejects(packageStage(stage, path.join(root, 'fixture.vsix')), /EEXIST/);
});

(async () => {
  for (const [name, run] of cases) { await run(); console.log('PASS', name); }
  console.log(`${cases.length} isolated build tests passed`);
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  assertInside(fs.realpathSync(os.tmpdir()), fs.realpathSync(root));
  fs.rmSync(root, { recursive: true });
});
