const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createRequire } = require('module');
const fromVsce = createRequire(require.resolve('vsce/package.json'));
const semver = fromVsce('semver');

function assertInside(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error(`Path outside intended directory: ${target}`);
}
function filesBelow(root, skip = () => false) {
  const result = [];
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (skip(file, entry)) continue;
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) result.push(file);
      else throw new Error(`Unexpected symlink or special file: ${file}`);
    }
  }
  visit(root); return result.sort();
}
function resolvePackage(from, name) {
  let dir = from;
  while (true) {
    const manifest = path.join(dir, 'node_modules', name, 'package.json');
    if (fs.existsSync(manifest)) return path.dirname(manifest);
    const parent = path.dirname(dir); if (parent === dir) return undefined; dir = parent;
  }
}
/** Uses declared installed production dependencies, not npm's unrelated extraneous/optional-peer diagnostics. */
function collectRuntimePackages(root) {
  const queue = [root], seen = new Set(), result = [];
  const modules = fs.realpathSync(path.join(root, 'node_modules'));
  while (queue.length) {
    const dir = queue.shift();
    if (seen.has(dir)) continue; seen.add(dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (dir !== root) result.push({ dir, name: manifest.name, version: manifest.version });
    for (const [name, range] of Object.entries({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
      const optional = Object.hasOwn(manifest.optionalDependencies || {}, name);
      const resolved = resolvePackage(dir, name);
      if (!resolved) { if (optional) continue; throw new Error(`Missing runtime dependency: ${manifest.name} -> ${name}`); }
      assertInside(modules, fs.realpathSync(resolved));
      const installed = JSON.parse(fs.readFileSync(path.join(resolved, 'package.json'), 'utf8'));
      if (!semver.validRange(range) || !semver.satisfies(installed.version, range)) {
        throw new Error(`Runtime dependency version mismatch: ${manifest.name} -> ${name}@${range}, installed ${installed.version}`);
      }
      queue.push(resolved);
    }
    for (const [name, range] of Object.entries(manifest.peerDependencies || {})) {
      if (manifest.peerDependenciesMeta?.[name]?.optional) continue;
      const resolved = resolvePackage(dir, name);
      if (!resolved) throw new Error(`Missing required peer dependency: ${manifest.name} -> ${name}`);
      assertInside(modules, fs.realpathSync(resolved));
      const peer = JSON.parse(fs.readFileSync(path.join(resolved, 'package.json'), 'utf8'));
      if (!semver.satisfies(peer.version, range)) throw new Error(`Required peer version mismatch: ${manifest.name} -> ${name}@${range}`);
      queue.push(resolved);
    }
  }
  return result.sort((a, b) => a.dir.localeCompare(b.dir));
}
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function fingerprint(root, inputs) {
  const digest = crypto.createHash('sha256');
  for (const file of [...inputs].sort()) digest.update(path.relative(root, file).replace(/\\/g, '/') + '\0' + hash(fs.readFileSync(file)) + '\n');
  return digest.digest('hex');
}
function validateWebview(stage) {
  const build = path.join(stage, 'template/leek-center/build');
  const manifest = JSON.parse(fs.readFileSync(path.join(build, 'asset-manifest.json'), 'utf8'));
  if (!manifest.entrypoints?.length) throw new Error('Missing webview entrypoints');
  for (const entry of manifest.entrypoints) {
    const file = path.resolve(build, entry.replace(/^\.\//, '')); assertInside(build, file);
    if (!fs.statSync(file).isFile()) throw new Error(`Missing webview asset: ${entry}`);
  }
  if (!fs.readFileSync(path.join(build, 'index.html'), 'utf8').includes('<script')) throw new Error('Missing webview HTML scripts');
  return manifest.entrypoints;
}
async function packageStage(stage, output) {
  const { createDefaultProcessors, processFiles } = fromVsce('./out/package');
  const manifest = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
  const original = filesBelow(stage).map(localPath => ({ path: 'extension/' + path.relative(stage, localPath).replace(/\\/g, '/'), localPath }));
  const files = await processFiles(createDefaultProcessors(manifest, { cwd: stage, useYarn: false }), original);
  const fd = fs.openSync(output, 'wx');
  const zip = new (fromVsce('yazl').ZipFile)();
  await new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(output, { fd, autoClose: true });
    const fail = error => { stream.destroy(); zip.outputStream.destroy(); reject(error); };
    stream.on('error', fail); stream.on('finish', resolve); zip.outputStream.on('error', fail); zip.on('error', fail);
    zip.outputStream.pipe(stream);
    for (const file of files) {
      if (file.contents !== undefined) zip.addBuffer(Buffer.isBuffer(file.contents) ? file.contents : Buffer.from(file.contents), file.path, { mode: file.mode });
      else zip.addFile(file.localPath, file.path, { mode: file.mode });
    }
    zip.end();
  });
  // Check every archive entry against the bytes given to the VSIX writer, including manifests and dependencies.
  const expected = new Map(files.map(file => [file.path, hash(file.contents !== undefined ? file.contents : fs.readFileSync(file.localPath))]));
  // Buffer-backed reads avoid the old fd-slicer stream's large-entry stall on newer Node versions.
  await new Promise((resolve, reject) => fromVsce('yauzl').fromBuffer(fs.readFileSync(output), { lazyEntries: true }, (error, archive) => {
    if (error) return reject(error);
    archive.on('error', reject);
    archive.on('end', () => expected.size ? reject(new Error(`Missing ${expected.size} VSIX entries`)) : resolve());
    archive.on('entry', entry => {
      if (!expected.has(entry.fileName)) { archive.close(); return reject(new Error(`Unexpected VSIX entry: ${entry.fileName}`)); }
      archive.openReadStream(entry, (error, stream) => {
        if (error) { archive.close(); return reject(error); }
        const digest = crypto.createHash('sha256'); stream.on('data', data => digest.update(data)); stream.on('error', reject);
        stream.on('end', () => {
          if (digest.digest('hex') !== expected.get(entry.fileName)) { archive.close(); return reject(new Error(`VSIX content mismatch: ${entry.fileName}`)); }
          expected.delete(entry.fileName); archive.readEntry();
        });
      });
    });
    archive.readEntry();
  }));
  return { files: files.length, bytes: fs.statSync(output).size, sha256: hash(fs.readFileSync(output)) };
}
module.exports = { assertInside, filesBelow, collectRuntimePackages, fingerprint, validateWebview, packageStage };
