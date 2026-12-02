import { calculatePortfolio, Currency, Position, Quote } from './portfolio';
import type { PortfolioPlanIdentity } from './portfolioPlans';
import { buildResearchHistory } from './researchHistory';
import { ResearchContext, researchContextText } from './researchContext';

export type ResearchStatus = 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'interrupted';
export type ResearchLevel = 'quantitative' | 'quick' | 'standard';
export interface ResearchDraft {
  id: string;
  createdAt: number;
  stock: { code: string; name: string };
  level: ResearchLevel;
  context: ResearchContext;
}
export interface QuantitativeSnapshot {
  asOf?: string;
  samples: number;
  close?: number;
  change5?: number;
  change20?: number;
  average5?: number;
  average20?: number;
  average60?: number;
  notes: string[];
}
export function quantitativeSnapshot(evidence: StockEvidence): QuantitativeSnapshot {
  const history = buildResearchHistory(evidence);
  const rows = history.rows;
  const last = rows[rows.length - 1];
  const change = (n: number) => {
    const value = rows.length > n ? (last.close / rows[rows.length - 1 - n].close - 1) * 100 : undefined;
    return value !== undefined && Number.isFinite(value) ? value : undefined;
  };
  return { asOf: last?.date, samples: rows.length, close: last?.close, change5: change(5), change20: change(20),
    average5: last?.average5, average20: last?.average20, average60: last?.average60,
    notes: Array.from(new Set(['由供应商返回的日线收盘价计算，无需模型；5/20间隔涨跌需至少6/21条记录。',
      '间隔指有效日线记录，不补齐停牌或缺失交易日；均线与区间涨跌不代表买卖信号。', ...history.notes, ...evidence.limitations])) };
}
export interface ResearchBody {
  summary: string;
  support: string[];
  counter: string[];
  conditions: string[];
  invalidation: string[];
  limitations: string[];
}
export interface ResearchQuote extends Quote { industry?: string }
export interface ResearchSource {
  id: string;
  title: string;
  url?: string;
  asOf?: string;
  fetchedAt: string;
  status: 'available' | 'missing';
  content: string;
  kind?: 'quote' | 'price_history' | 'news_summary' | 'company_profile' | 'announcement_index' | 'company_events' | 'financial_summary' | 'research_reports' | 'lockup_schedule';
  notes?: string[];
  stale?: boolean;
  partial?: boolean;
}
export interface StockEvidence {
  code: string;
  name: string;
  capturedAt: string;
  quote?: ResearchQuote;
  sources: ResearchSource[];
  limitations: string[];
}
export interface CurrencyExposure {
  currency: Currency;
  count: number;
  quotedCount: number;
  marketValue: number;
  complete: boolean;
  largestPercent?: number;
  topThreePercent?: number;
  industries: { name: string; percent: number }[];
}
export interface PortfolioExposure {
  currencies: CurrencyExposure[];
  missingQuotes: string[];
  unclassified: string[];
  notes: string[];
}
export interface StockResearch {
  code: string;
  name: string;
  evidence?: StockEvidence;
  report?: ResearchBody;
  quantitative?: QuantitativeSnapshot;
  error?: string;
  generatedAt?: string;
  reusedFrom?: string;
  validation?: 'references_checked';
}
export interface ResearchUsage {
  model: string;
  at: string;
  scope?: string;
  input?: number;
  output?: number;
  estimatedInput?: number;
  estimatedOutput?: number;
  evidence?: { budget: number; originalCharacters: number; packedCharacters: number; reduced: { sourceId: string; originalCharacters: number; visibleCharacters: number }[] };
}
export interface ResearchFailure {
  at: string;
  scope: string;
  attempt: 'initial' | 'repair';
  error: string;
  response: string;
  truncated: boolean;
}
export interface ResearchJob {
  version: 1;
  id: string;
  kind: 'stock' | 'portfolio';
  title: string;
  status: ResearchStatus;
  stage: string;
  completed: number;
  total: number;
  createdAt: string;
  finishedAt?: string;
  model: string;
  level?: ResearchLevel;
  range: string;
  request: { stocks: { code: string; name: string }[]; positions?: Position[]; quotes: ResearchQuote[]; plan?: PortfolioPlanIdentity; context?: ResearchContext };
  stocks: StockResearch[];
  report?: ResearchBody;
  exposure?: PortfolioExposure;
  usage: ResearchUsage[];
  failures?: ResearchFailure[];
  error?: string;
  execution?: { configId: string; promptVersion: string; snapshotHash: string };
  resumedFrom?: string;
  validation?: 'references_checked';
}

/** A missing source may be named only as this explicit, non-factual gap declaration. */
export const researchSourceGap = (source: ResearchSource): string =>
  `[${source.id}] ${source.title}：本次未取得可用内容，不作为判断依据。`;

export function researchReferenceGuide(sources: ResearchSource[]): string {
  const available = sources.filter(source => source.status === 'available' && source.content?.trim());
  const missing = sources.filter(source => !available.includes(source));
  return `本份报告可作为依据的编号：${available.map(source => `[${source.id}]`).join('、') || '无'}。每条support至少引用其中一个编号。编号使用半角方括号，多条分别写成${available.slice(0, 2).map(source => `[${source.id}]`).join('') || '输入中的可用编号'}；组合报告只用外层编号，不能引用个股报告内部编号。\n` +
    (missing.length ? `以下来源缺失或为空，不能用于任何事实或推断；需要说明其缺口时，只能在limitations中逐条原样使用以下说明：\n${missing.map(researchSourceGap).join('\n')}` : '本份输入未列出缺失来源，不得虚构其他编号。');
}

/** Normalize citation punctuation only; never invent, remove or replace evidence IDs. */
function normalizeResearchCitations(text: string): string {
  return text.replace(/\[([^\[\]\n]+)\]|【([^【】\n]+)】|［([^［］\n]+)］/g, (original, a, b, c) => {
    const ids = String(a || b || c).trim().split(/\s*[,，、;；]\s*/);
    return ids.every(id => /^[A-Za-z][A-Za-z0-9:_-]*$/.test(id)) ? ids.map(id => `[${id}]`).join('') : original;
  });
}

/** Checks provenance only; this does not certify that a source supports a claim semantically. */
export function validateResearchReferences(report: ResearchBody, sources: ResearchSource[]): void {
  const available = new Set(sources.filter(source => source.status === 'available' && source.content?.trim()).map(source => source.id));
  const known = new Set(sources.map(source => source.id));
  const gaps = new Set(sources.filter(source => !available.has(source.id)).map(researchSourceGap));
  const references = (text: string) => {
    const ids: string[] = [];
    const pattern = /\[([A-Za-z][A-Za-z0-9:_-]*)\]/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) ids.push(match[1]);
    return ids;
  };
  const issues: string[] = [];
  const sections = [['summary', '核心判断'], ['support', '支持依据'], ['counter', '反对依据'],
    ['conditions', '后续观察条件'], ['invalidation', '判断失效条件'], ['limitations', '数据缺口与限制']] as const;
  for (const [section, title] of sections) {
    const texts = section === 'summary' ? [report.summary] : report[section];
    texts.forEach((text, index) => {
      if (section === 'limitations' && gaps.has(text)) return;
      const location = section === 'summary' ? title : `${title}第${index + 1}条`;
      const ids = references(text);
      for (const id of Array.from(new Set(ids))) {
        if (!known.has(id)) issues.push(`${location}引用了不存在的证据 [${id}]`);
        else if (!available.has(id)) issues.push(`${location}引用了不可用的证据 [${id}]；缺失来源仅可在limitations中使用指定的资料缺口说明`);
      }
      if (section === 'support' && !ids.length) issues.push(`${location}未引用可用证据编号`);
    });
  }
  if (issues.length) {
    throw new Error(`${issues.slice(0, 8).join('；')}${issues.length > 8 ? `；另有${issues.length - 8}处引用错误` : ''}。可用编号：${Array.from(available, id => `[${id}]`).join('、') || '无'}。`);
  }
}

export function canResumeResearch(job: ResearchJob): boolean {
  return job.level !== 'quantitative' && !researchActive(job.status) && !!job.execution && job.request.stocks.length > 0 &&
    job.request.stocks.every(stock => job.stocks.some(result => result.code === stock.code && !!result.evidence)) &&
    (job.stocks.some(stock => !stock.report) || (job.kind === 'portfolio' && !job.report));
}
export type ResearchSummary = Omit<ResearchJob, 'request' | 'stocks' | 'report' | 'exposure' | 'failures'> & { resumable?: boolean; context?: ResearchContext };
export interface ResearchState { jobs: ResearchSummary[]; storageError?: string }
export const researchActive = (status: ResearchStatus) => status === 'queued' || status === 'running';

export function summarizeJob(job: ResearchJob): ResearchSummary {
  const { request, stocks, report, exposure, failures, ...summary } = job;
  return { ...summary, context: request.context && { ...request.context }, resumable: canResumeResearch(job) };
}

/** Treat model output as data. A malformed report must never look like successful research. */
export function parseResearchBody(text: string): ResearchBody {
  const clean = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let body: any;
  try { body = JSON.parse(clean); } catch { throw new Error('模型未返回有效 JSON 报告，请重试或更换模型'); }
  if (!body || typeof body.summary !== 'string' || !body.summary.trim() || body.summary.length > 4000) {
    throw new Error('模型报告缺少有效的核心判断');
  }
  const result: ResearchBody = { summary: normalizeResearchCitations(body.summary.trim()), support: [], counter: [], conditions: [], invalidation: [], limitations: [] };
  for (const key of ['support', 'counter', 'conditions', 'invalidation', 'limitations'] as const) {
    if (!Array.isArray(body[key]) || !body[key].length || body[key].length > 20 ||
      body[key].some((item: unknown) => typeof item !== 'string' || !item.trim() || item.length > 2000)) {
      throw new Error(`模型报告栏目 ${key} 格式不完整，请重试`);
    }
    result[key] = body[key].map((item: string) => normalizeResearchCitations(item.trim()));
  }
  return result;
}

export function calculateExposure(positions: Position[], quotes: ResearchQuote[], today: string): PortfolioExposure {
  const active = positions.filter(position => !position.isSellOut);
  const { rows, totals } = calculatePortfolio(active, quotes, today);
  const quoteMap = new Map(quotes.map(quote => [quote.code, quote]));
  const currencies = totals.map(total => {
    const items = rows.filter(row => row.currency === total.currency);
    const complete = total.missingQuotes === 0 && Number.isFinite(total.marketValue) && total.marketValue > 0;
    const values = items.map(row => row.marketValue || 0).sort((a, b) => b - a);
    const sectors = new Map<string, number>();
    items.forEach(row => {
      const name = quoteMap.get(row.code)?.industry?.trim() || '行业未知';
      sectors.set(name, (sectors.get(name) || 0) + (row.marketValue || 0));
    });
    return { currency: total.currency, count: items.length, quotedCount: items.length - total.missingQuotes,
      marketValue: total.marketValue, complete,
      largestPercent: complete ? values[0] / total.marketValue * 100 : undefined,
      topThreePercent: complete ? values.slice(0, 3).reduce((sum, value) => sum + value, 0) / total.marketValue * 100 : undefined,
      industries: complete ? Array.from(sectors, ([name, value]) => ({ name, percent: value / total.marketValue * 100 })).sort((a, b) => b.percent - a.percent) : [] };
  });
  return { currencies, missingQuotes: rows.filter(row => row.marketValue === undefined).map(row => row.code),
    unclassified: active.filter(row => !quoteMap.get(row.code)?.industry?.trim()).map(row => row.code),
    notes: ['占比仅指同币种股票持仓市值占比，不含现金，不代表全账户仓位。',
      '不同币种分别统计；缺少报价时不计算集中度，不将缺失风险视为零。',
      '行业来自行情字段；未接入完整题材映射与相关性测算，不能据此认定持仓已经充分分散。'] };
}

export function researchMarkdown(job: ResearchJob): string {
  const body = (report: ResearchBody) => [report.summary, ...([
    ['支持依据', report.support], ['反对依据', report.counter], ['后续观察条件', report.conditions],
    ['判断失效条件', report.invalidation], ['数据缺口与限制', report.limitations],
  ] as [string, string[]][]).map(([title, items]) => `### ${title}\n${items.map(item => `- ${item}`).join('\n')}`)].join('\n\n');
  return [`# ${job.title}`, `任务创建时间：${job.createdAt} · 模型：${job.model} · 状态：${job.status}`,
    job.kind === 'stock' ? `研究设置：${researchContextText(job.request?.context)}` : '逐股研究按已有持仓、波段侧重分析，参考成本来自本次冻结持仓。',
    job.level === 'quantitative' ? '量化速览由程序计算，未调用 AI。' : job.validation === 'references_checked' ? '引用编号与来源可用性已核对；不代表结论已被事实验证。' : '历史报告尚未进行引用校验。',
    job.resumedFrom ? `继续自研究 ${job.resumedFrom}，保留原证据时点。` : '',
    ...job.usage.filter(usage => usage.evidence).map(usage => `模型输入范围 · ${usage.scope || usage.model}：${usage.evidence!.packedCharacters}/${usage.evidence!.budget} 字符；选取前 ${usage.evidence!.originalCharacters} 字符。省略来源：${usage.evidence!.reduced.map(source => `[${source.sourceId}] ${source.originalCharacters} → ${source.visibleCharacters}`).join('、') || '无'}。字符预算不等于模型 Token 容量；省略不代表没有其他证据。`),
    job.kind === 'portfolio' ? '[P1] 为程序计算的组合指标；[R数字] 对应下方同编号的个股研究报告。\n\n```json\n' + JSON.stringify(job.exposure, null, 2) + '\n```' : '',
    job.report ? body(job.report) : '', ...job.stocks.map((stock, index) => [
      `## ${job.kind === 'portfolio' ? `[R${index + 1}] ` : ''}${stock.name} ${stock.code}`,
      stock.reusedFrom ? `复用报告，生成于 ${stock.generatedAt}，证据时点 ${stock.evidence?.capturedAt}。` : '',
      stock.quantitative ? `量化速览（未调用 AI）\n\n${JSON.stringify(stock.quantitative, null, 2)}` : '',
      stock.report ? body(stock.report) : stock.error || '尚未完成',
      ...(stock.evidence?.sources || []).map(source => `- [${source.id}] ${source.title} · ${source.status === 'available' ? '可用' : '缺失'} · 数据时间 ${source.asOf || '未提供'} · 采集时间 ${source.fetchedAt}${source.url ? ` · ${source.url}` : ''}`),
    ].join('\n\n'))].filter(Boolean).join('\n\n');
}
