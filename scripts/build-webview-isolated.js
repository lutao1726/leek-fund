// Worker process: webpack's paths/configuration use process.cwd() and module caches.
const fs = require('fs');
const path = require('path');
const { assertInside } = require('./isolated-build-utils');

async function main() {
  const workspace = path.resolve(__dirname, '..');
  const run = fs.realpathSync(process.argv[2]);
  assertInside(fs.realpathSync(path.join(workspace, '.artifacts')), run);
  const output = path.join(run, 'extension/template/leek-center/build');
  const cache = path.join(run, 'cache');
  process.chdir(path.join(workspace, 'template-packages/leek-center'));
  process.env.NODE_ENV = 'production';
  process.env.BABEL_ENV = 'production';
  process.env.GENERATE_SOURCEMAP = 'false';
  require(path.resolve('config/env'));
  const paths = require(path.resolve('config/paths'));
  paths.appBuild = output;
  fs.mkdirSync(output, { recursive: true });
  fs.mkdirSync(cache, { recursive: true });
  fs.cpSync(paths.appPublic, output, { recursive: true, filter: file => file !== paths.appHtml });
  const config = require(path.resolve('config/webpack.config'))('production');
  const visit = rule => {
    if (!rule || typeof rule !== 'object') return;
    if (rule.options && Object.hasOwn(rule.options, 'cacheDirectory')) rule.options.cacheDirectory = false;
    for (const key of ['rules', 'oneOf', 'use']) if (Array.isArray(rule[key])) rule[key].forEach(visit);
  };
  config.module.rules.forEach(visit);
  for (const plugin of config.optimization.minimizer || []) if (plugin.options) {
    plugin.options.parallel = false; plugin.options.cache = false;
  }
  for (const plugin of config.plugins) if (plugin.options?.eslintPath) {
    plugin.options.cache = true; plugin.options.cacheLocation = path.join(cache, 'eslint');
  }
  const webpack = require(require.resolve('webpack', { paths: [process.cwd()] }));
  await new Promise((resolve, reject) => webpack(config, (error, stats) => {
    if (error) return reject(error);
    console.log(stats.toString({ all: false, errors: true, warnings: true, timings: true }));
    if (stats.hasErrors()) reject(new Error('Webview production build failed'));
    else resolve();
  }));
  console.log(`Webview production build passed: ${output}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
