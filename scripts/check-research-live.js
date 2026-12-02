// Opt-in public-data integration check. No model keys, VS Code state or notifications.
const fs = require('fs'), path = require('path'), Module = require('module'), ts = require('typescript');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
}).outputText, filename);
const filename = path.resolve(__dirname, '../src/service/researchData.ts');
const dataModule = new Module(filename, module);
dataModule.filename = filename; dataModule.paths = Module._nodeModulePaths(path.dirname(filename));
const original = dataModule.require.bind(dataModule);
dataModule.require = name => name === '../globalState' ? { default: {} } : original(name);
dataModule._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
}).outputText, filename);
const { MarketDataService, marketData } = require('../src/service/marketData.ts');
const { quantitativeSnapshot } = require('../src/shared/research.ts');

(async () => {
  const data = new dataModule.exports.ResearchData();
  const service = new MarketDataService(); const storage = new Map();
  service.initialize({ get: (key, fallback) => storage.get(key) || fallback, update: async (key, value) => storage.set(key, value) });
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 45000);
  const check = async (name, run) => {
    const started = Date.now();
    try { const result = await run(); return { name, durationMs: Date.now() - started, result }; }
    catch (error) { return { name, error: error instanceof Error ? error.message.slice(0, 240) : 'Public data request failed' }; }
  };
  try {
    const results = await Promise.all([
      check('sectorRadar', async () => {
        const value = await service.sectorRadar(controller.signal);
        return { stale: value.stale, industry: value.data.industry.length, concept: value.data.concept.length,
          closedDate: value.data.radar?.closedDate, savedDates: value.data.radar?.savedDates,
          availableBreadth: value.data.radar?.rows.filter(row => row.breadthPercent !== undefined).length,
          quoteTimes: [...new Set([...value.data.industry, ...value.data.concept].map(row => row.quoteTime))].slice(0, 5),
          notes: value.data.radar?.notes, error: value.error };
      }),
      check('company', async () => {
        const source = await data.company('sh600519', controller.signal);
        const content = source.status === 'available' ? JSON.parse(source.content) : undefined;
        return { status: source.status, fetchedAt: source.fetchedAt, asOf: source.asOf, company: content?.company,
          mainBusinessCharacters: content?.mainBusiness?.length, descriptionCharacters: content?.description?.length, partial: content?.partial, gaps: content?.gaps };
      }),
      ...['sh600519', 'hk00700', 'usr_aapl'].map(code => check('history:' + code, async () => {
        const source = await data.history(code, '3m', controller.signal);
        const quantitative = quantitativeSnapshot({ code, name: code, capturedAt: new Date().toISOString(), sources: [source], limitations: [] });
        return { status: source.status, asOf: source.asOf, samples: quantitative.samples, close: quantitative.close,
          change5: quantitative.change5, change20: quantitative.change20 };
      })),
    ]);
    console.log(JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2));
    if (results.some(item => item.error || item.result?.status === 'missing' || item.result?.stale)) process.exitCode = 1;
  } finally { clearTimeout(timer); controller.abort(); service.dispose(); marketData.dispose(); }
})().catch(() => { console.error('Public-data integration check failed'); process.exitCode = 1; });
