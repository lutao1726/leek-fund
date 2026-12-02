import type { ResearchBody, ResearchJob, ResearchLevel, ResearchSource, StockResearch } from './research';
import { ResearchContext, researchContextText } from './researchContext';

export interface ResearchComparisonMeta {
  context?: ResearchContext;
  id: string;
  title: string;
  model: string;
  range: string;
  createdAt: string;
  generatedAt?: string;
  capturedAt?: string;
  reusedFrom?: string;
  resumedFrom?: string;
  asOf?: string;
  samples?: number;
}
export interface ResearchSectionComparison {
  key: keyof ResearchBody;
  title: string;
  baseline: string[];
  target: string[];
  retained: string[];
  added: string[];
  removed: string[];
}
export interface ResearchMetricComparison {
  key: 'close' | 'change5' | 'change20' | 'average5' | 'average20' | 'average60';
  title: string;
  unit: 'price' | 'percentage_points';
  baseline?: number;
  target?: number;
  delta?: number;
}
export interface ResearchSourceComparison {
  id: string;
  baseline?: Omit<ResearchSource, 'content'>;
  target?: Omit<ResearchSource, 'content'>;
  change: 'added' | 'removed' | 'changed' | 'unchanged';
  contentChanged: boolean;
}
export interface StockResearchComparison {
  code: string;
  name: string;
  level: ResearchLevel;
  baseline: ResearchComparisonMeta;
  target: ResearchComparisonMeta;
  sections: ResearchSectionComparison[];
  quantitative: ResearchMetricComparison[];
  sources: ResearchSourceComparison[];
  notes: string[];
}
export type ResearchComparison = StockResearchComparison;

const sections: [keyof ResearchBody, string][] = [
  ['summary', '核心判断'], ['support', '支持依据'], ['counter', '反对依据'],
  ['conditions', '后续观察条件'], ['invalidation', '判断失效条件'], ['limitations', '数据缺口与限制'],
];
const metrics: [ResearchMetricComparison['key'], string, ResearchMetricComparison['unit']][] = [
  ['close', '最近收盘', 'price'], ['change5', '5记录间隔涨跌', 'percentage_points'],
  ['change20', '20记录间隔涨跌', 'percentage_points'], ['average5', '5记录收盘均值', 'price'],
  ['average20', '20记录收盘均值', 'price'], ['average60', '60记录收盘均值', 'price'],
];
const normalize = (text: string) => text.trim().replace(/\s+/g, ' ');
const codeIdentity = (code: unknown) => typeof code === 'string' ? code.toLowerCase() : '';

function validDate(value?: string): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function result(job: ResearchJob): StockResearch {
  if (job.kind !== 'stock' || !job.id || !['completed', 'partial', 'failed', 'cancelled', 'interrupted'].includes(job.status)) throw new Error('请选择已结束的个股研究任务');
  const requested = job.request?.stocks;
  if (!Array.isArray(requested) || requested.length !== 1 || !Array.isArray(job.stocks) || job.stocks.length !== 1) {
    throw new Error('报告缺少唯一股票身份，无法比较');
  }
  const stock = job.stocks[0];
  if (typeof stock.code !== 'string' || !/^(?:(?:sh|sz|bj)\d{6}|hk\d{5}|usr_[a-z0-9._-]+)$/i.test(stock.code) ||
    codeIdentity(requested[0].code) !== codeIdentity(stock.code) ||
    (stock.evidence && codeIdentity(stock.evidence.code) !== codeIdentity(stock.code))) throw new Error('报告股票身份不一致，无法比较');
  if (!(typeof stock.report?.summary === 'string' && stock.report.summary.trim()) && !stock.quantitative) throw new Error('报告尚无可比较的研究结果');
  return stock;
}

function meta(job: ResearchJob, stock: StockResearch): ResearchComparisonMeta {
  return { context: job.request.context && { ...job.request.context }, id: job.id, title: job.title, model: job.model, range: job.range, createdAt: job.createdAt,
    generatedAt: stock.generatedAt, capturedAt: stock.evidence?.capturedAt, reusedFrom: stock.reusedFrom,
    resumedFrom: job.resumedFrom, asOf: stock.quantitative?.asOf, samples: stock.quantitative?.samples };
}

function texts(report: ResearchBody | undefined, key: keyof ResearchBody): Map<string, string> {
  const value = report?.[key];
  const rows = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  const unique = new Map<string, string>();
  for (const text of rows) if (typeof text === 'string' && normalize(text) && !unique.has(normalize(text))) unique.set(normalize(text), text);
  return unique;
}

function sourceMeta(source?: ResearchSource): Omit<ResearchSource, 'content'> | undefined {
  if (!source) return undefined;
  const { content, ...metadata } = source;
  return metadata;
}

function sourceMap(stock: StockResearch): Map<string, ResearchSource> {
  const sources = new Map<string, ResearchSource>();
  for (const source of stock.evidence?.sources || []) {
    if (sources.has(source.id)) throw new Error('报告证据编号重复，无法比较');
    sources.set(source.id, source);
  }
  return sources;
}

/** Ignore date/length query parameters, but keep provider and declared adjustment basis. */
function historyBasis(source?: ResearchSource): string | undefined {
  if (!source || source.status !== 'available' || !source.content.trim() || !source.url) return undefined;
  try {
    const url = new URL(source.url);
    const adjustment = ['fqt', 'fq', 'adjust'].map(key => url.searchParams.get(key) || '').join('|');
    const paramAdjustment = url.searchParams.get('param')?.split(',').pop() || '';
    return JSON.stringify([source.title, url.origin, url.pathname, adjustment, /^(qfq|hfq)$/.test(paramAdjustment) ? paramAdjustment : '']);
  } catch { return undefined; }
}

function finite(value: number | undefined): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined; }

function createdTime(value: string): number {
  if (typeof value !== 'string') return NaN;
  const date = value.slice(0, 10);
  const day = Date.parse(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) return NaN;
  return Date.parse(value);
}

/** Compare saved snapshots only. Text matching deliberately makes no semantic or factual judgment. */
export function compareStockResearch(baseline: ResearchJob, target: ResearchJob): StockResearchComparison {
  const oldStock = result(baseline), newStock = result(target);
  const oldTime = createdTime(baseline.createdAt), newTime = createdTime(target.createdAt);
  if (baseline.id === target.id) throw new Error('请选择两份不同报告');
  if (!Number.isFinite(oldTime) || !Number.isFinite(newTime) || oldTime >= newTime) throw new Error('基准报告必须早于当前报告且具有有效创建时间');
  if (codeIdentity(oldStock.code) !== codeIdentity(newStock.code)) throw new Error('只能比较同一股票代码的报告');
  const level = target.level || 'standard';
  if ((baseline.level || 'standard') !== level) throw new Error('只能比较同一研究级别的报告');
  const notes = ['仅按文本和保存的数值比较，合并空白后去重；不判断语义相同、观点正确或条件是否满足。',
    '「不再出现」仅表示本份报告没有相同文本，不代表原判断或条件已经失效。'];
  if (baseline.model !== target.model) notes.push('两份报告使用的模型不同，措辞和判断差异可能来自模型变化。');
  if (researchContextText(baseline.request.context) !== researchContextText(target.request.context)) notes.push('两份报告的研究目的、周期或参考成本不同，判断变化可能来自研究设置变化，请分别核对。');
  if (baseline.range !== target.range) notes.push(`历史范围不同：${baseline.range} → ${target.range}，取样范围变化会影响结果。`);
  if (baseline.status !== 'completed' || target.status !== 'completed') notes.push('包含未全部完成的任务，仅比较已经保存的结果。');
  if (oldStock.reusedFrom || newStock.reusedFrom || baseline.resumedFrom || target.resumedFrom) notes.push('包含复用或续跑结果，任务创建时间不等于证据与判断的生成时间，请核对各自时点。');
  const sectionDiffs = sections.map(([key, title]) => {
    const oldTexts = texts(oldStock.report, key), newTexts = texts(newStock.report, key);
    return { key, title, baseline: Array.from(oldTexts.values()), target: Array.from(newTexts.values()),
      retained: Array.from(newTexts).filter(([text]) => oldTexts.has(text)).map(([, text]) => text),
      added: Array.from(newTexts).filter(([text]) => !oldTexts.has(text)).map(([, text]) => text),
      removed: Array.from(oldTexts).filter(([text]) => !newTexts.has(text)).map(([, text]) => text) };
  }).filter(section => section.baseline.length || section.target.length);
  const oldSources = sourceMap(oldStock), newSources = sourceMap(newStock);
  const sources = Array.from(new Set(Array.from(oldSources.keys()).concat(Array.from(newSources.keys())))).map(id => {
    const oldSource = oldSources.get(id), newSource = newSources.get(id);
    const oldMeta = sourceMeta(oldSource), newMeta = sourceMeta(newSource);
    const contentChanged = oldSource?.content !== newSource?.content;
    const metadataChanged = (['title', 'url', 'asOf', 'fetchedAt', 'status', 'kind'] as const).some(key => oldSource?.[key] !== newSource?.[key]);
    const change: ResearchSourceComparison['change'] = !oldSource ? 'added' : !newSource ? 'removed' :
      contentChanged || metadataChanged ? 'changed' : 'unchanged';
    return { id, baseline: oldMeta, target: newMeta, change, contentChanged };
  });
  const history = (stockSources: Map<string, ResearchSource>) => {
    const candidates = Array.from(stockSources.values()).filter(source => source.kind === 'price_history' || (source.id === 'S2' && !source.kind));
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  const oldBasis = historyBasis(history(oldSources)), newBasis = historyBasis(history(newSources));
  const sameBasis = !!oldBasis && oldBasis === newBasis;
  const oldQuant = oldStock.quantitative, newQuant = newStock.quantitative;
  const dated = validDate(oldQuant?.asOf) && validDate(newQuant?.asOf);
  const comparable = sameBasis && dated;
  if (oldQuant || newQuant) {
    notes.push('复权基准未独立核对；供应商重算历史数据会影响差值，差值仅为保存快照的算术变化，不代表期间投资收益。');
    if (!sameBasis) notes.push('历史来源不同或缺少可核对的来源口径，量化数值仅并列展示，不计算差值。');
    if (!oldQuant || !newQuant) notes.push('一份报告缺少量化快照，缺失数值不补零。');
    if (!dated) notes.push('量化快照缺少有效的日线截止日期，数值仅并列展示，不计算差值，请核对原始证据。');
    else if (oldQuant!.asOf !== newQuant!.asOf) notes.push(`日线截止日期不同：${oldQuant!.asOf} → ${newQuant!.asOf}，差值反映两个时点的快照变化。`);
    if (oldQuant && newQuant && oldQuant.samples !== newQuant.samples) notes.push(`有效日线条数不同：${oldQuant.samples} → ${newQuant.samples}，间隔指标按各自有效记录计算。`);
  }
  const quantitative = oldQuant || newQuant ? metrics.map(([key, title, unit]) => {
    const oldValue = finite(oldQuant?.[key]), newValue = finite(newQuant?.[key]);
    const difference = oldValue !== undefined && newValue !== undefined && comparable ? finite(newValue - oldValue) : undefined;
    return { key, title, unit, baseline: oldValue, target: newValue, delta: difference };
  }) : [];
  return { code: codeIdentity(newStock.code), name: newStock.name, level, baseline: meta(baseline, oldStock), target: meta(target, newStock),
    sections: sectionDiffs, quantitative, sources, notes };
}
