const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { assertInside, filesBelow, collectRuntimePackages, fingerprint, validateWebview, packageStage } = require('./isolated-build-utils');

const workspace = fs.realpathSync(path.resolve(__dirname, '..'));
const frontend = path.join(workspace, 'template-packages/leek-center');
const manifest = JSON.parse(fs.readFileSync(path.join(workspace, 'package.json'), 'utf8'));
function runNode(args, options = {}) {
  const result = spawnSync(process.execPath, args, { cwd: workspace, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Build step failed (${result.status}): ${path.basename(args[0])}`);
}
function inputFiles() {
  const roots = ['src', 'resources', 'template', 'template-packages/leek-center/src', 'template-packages/leek-center/public', 'template-packages/leek-center/config', 'template-packages/leek-center/scripts'];
  return [...roots.flatMap(root => filesBelow(path.join(workspace, root), file => file === path.join(workspace, 'template/leek-center/build'))),
    ...['package.json', 'tsconfig.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'template-packages/leek-center/package.json', 'template-packages/leek-center/tsconfig.json',
      'scripts/build-isolated.js', 'scripts/build-webview-isolated.js', 'scripts/isolated-build-utils.js'].map(file => path.join(workspace, file))];
}
async function main() {
  if (process.argv.slice(2).some(arg => arg !== '--package')) throw new Error('Supported option: --package');
  const artifacts = path.join(workspace, '.artifacts'); fs.mkdirSync(artifacts, { recursive: true });
  assertInside(workspace, fs.realpathSync(artifacts));
  const build = fs.mkdtempSync(path.join(artifacts, 'review-'));
  const stage = path.join(build, 'extension'); fs.mkdirSync(stage);
  console.log(`Isolated build: ${build}`);
  const inputs = inputFiles(), before = fingerprint(workspace, inputs);
  const dependencies = collectRuntimePackages(workspace);
  // Copy only product assets; no checkout logs, credentials, previous builds or source/testing tools.
  for (const name of ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', ...fs.readdirSync(workspace).filter(name => /^package\.nls(?:\.[\w-]+)?\.json$/.test(name))]) fs.copyFileSync(path.join(workspace, name), path.join(stage, name));
  for (const name of ['resources', 'template']) fs.cpSync(path.join(workspace, name), path.join(stage, name), { recursive: true, filter: file => file !== path.join(workspace, 'template/leek-center/build') });
  for (const dependency of dependencies) {
    const target = path.join(stage, path.relative(workspace, dependency.dir)); assertInside(stage, target);
    fs.cpSync(dependency.dir, target, { recursive: true, filter: file => path.basename(file) !== 'node_modules' });
  }
  console.log(`Validated and copied ${dependencies.length} runtime packages`);
  const tsc = require.resolve('typescript/bin/tsc');
  runNode([tsc, '-p', workspace, '--outDir', path.join(stage, 'out')]);
  runNode([tsc, '--noEmit', '-p', frontend]);
  runNode(['--openssl-legacy-provider', '--max-old-space-size=4096', path.join(__dirname, 'build-webview-isolated.js'), build]);
  const entrypoints = validateWebview(stage);
  const entry = path.resolve(stage, manifest.main); assertInside(stage, entry);
  if (!fs.existsSync(entry)) throw new Error(`Missing extension entrypoint: ${manifest.main}`);
  // Compiled extension tests are development artifacts. The allowlist below never packages them.
  const tests = path.join(stage, 'out/_test');
  assertInside(stage, tests);
  if (fs.existsSync(tests)) { assertInside(fs.realpathSync(stage), fs.realpathSync(tests)); fs.rmSync(tests, { recursive: true }); }
  runNode(['-e', `
    const Module=require('module'),path=require('path'),root=process.cwd(),original=Module._resolveFilename;
    Module._resolveFilename=function(...args){const file=original.apply(this,args);if(path.isAbsolute(file)){const relative=path.relative(root,file);if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('Runtime escaped isolated package: '+file);}return file;};
    for(const name of Object.keys(require('./package.json').dependencies)) require(name);
    require('./out/service/stockInformation'); console.log('Isolated runtime module loading passed');
  `], { cwd: stage, env: { ...process.env, NODE_PATH: '' } });
  if (fingerprint(workspace, inputFiles()) !== before) throw new Error('Source inputs changed during build; rerun to avoid packaging mixed versions');
  const report = { version: manifest.version, createdAt: new Date().toISOString(), node: process.version, inputSha256: before, inputFiles: inputs.length,
    entrypoints, dependencies: dependencies.map(({ dir, ...item }) => ({ ...item, path: path.relative(workspace, dir).replace(/\\/g, '/') })), stage };
  if (process.argv.includes('--package')) {
    const output = path.join(build, `leek-fund-${manifest.version}-review.vsix`);
    report.vsix = { path: output, ...await packageStage(stage, output) };
    console.log(`VSIX verified: ${output}`);
  }
  if (fingerprint(workspace, inputFiles()) !== before) throw new Error('Source inputs changed before build verification finished; rerun the build');
  fs.writeFileSync(path.join(build, 'build.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`Isolated build passed: ${path.join(build, 'build.json')}`);
}
let finished = false;
process.on('beforeExit', () => { if (!finished) { console.error('Isolated build ended before verification completed'); process.exitCode = 1; } });
main().then(() => { finished = true; }).catch(error => { finished = true; console.error(error); process.exitCode = 1; });
