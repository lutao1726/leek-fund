import type { ResearchBody, ResearchJob, ResearchSource, StockResearch } from './research';
import { effectiveResearchContext, ResearchContext, researchContextText } from './researchContext';

export interface ResearchWatchCheck {
  at: number;
  outcome: 'sampled' | 'unavailable' | 'paused' | 'matched' | 'expired';
  tradeDate?: string;
  price?: number;
  quoteTime?: number;
  note?: string;
}
export interface ResearchWatchReview {
  at: number;
  outcome: 'supported' | 'invalidated' | 'uncertain';
  note: string;
}
export interface ResearchWatchRule {
  id: string;
  jobId: string;
  code: string;
  name: string;
  condition: string;
  mode: 'cross' | 'close';
  direction: 'up' | 'down';
  threshold: number;
  createdAt: number;
  section?: 'conditions' | 'invalidation';
  expiresAt?: number;
  expiredAt?: number;
  verifiedThrough?: string;
  lastCheck?: ResearchWatchCheck;
  checks?: ResearchWatchCheck[];
  reviews?: ResearchWatchReview[];
  source?: ResearchWatchSource;
  match?: { price: number; time: number; tradeDate: string };
}

export function watchState(rule: ResearchWatchRule, now: number): 'pending' | 'matched' | 'expired' {
  return rule.match ? 'matched' : rule.expiredAt !== undefined || (rule.expiresAt !== undefined && now > rule.expiresAt) ? 'expired' : 'pending';
}

export interface ResearchWatchView extends Omit<ResearchWatchRule, 'source' | 'checks' | 'reviews'> {
  state: 'pending' | 'matched' | 'expired';
  reportAvailable?: boolean;
  hasSource: boolean;
  hasHistory: boolean;
  latestReview?: ResearchWatchReview;
}
export interface ResearchWatchSummary {
  pending: number;
  matchedToday: number;
  expired: number;
  reviewedToday: number;
  items: ResearchWatchView[];
}
export function summarizeWatches(rules: ResearchWatchRule[], now: number): ResearchWatchSummary {
  const day = (time: number) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
  const today = day(now);
  const activity = (rule: ResearchWatchRule) => Math.max(rule.createdAt, rule.match?.time || 0, rule.expiredAt || 0, rule.reviews?.[0]?.at || 0);
  const items = rules.slice().sort((a, b) => activity(b) - activity(a)).map(rule => {
    const { source, checks, reviews, ...summary } = rule;
    return { ...summary, state: watchState(rule, now), hasSource: !!source,
      hasHistory: !!checks?.length || !!reviews?.length, latestReview: reviews?.[0] };
  });
  return { items, pending: items.filter(rule => rule.state === 'pending').length,
    matchedToday: items.filter(rule => rule.match && day(rule.match.time) === today).length,
    expired: items.filter(rule => rule.state === 'expired').length,
    reviewedToday: rules.filter(rule => rule.reviews?.some(review => day(review.at) === today)).length };
}

/** Deadlines use Shanghai calendar days, including the selected day's last millisecond. */
export function watchDeadline(date: string): number | undefined {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date)) return undefined;
  const time = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) return undefined;
  return Date.parse(date + 'T23:59:59.999+08:00');
}

export function watchMatches(rule: Pick<ResearchWatchRule, 'mode' | 'direction' | 'threshold'>, price: number, previous?: number) {
  const hit = rule.direction === 'up' ? price >= rule.threshold : price <= rule.threshold;
  if (!hit || rule.mode === 'close') return hit;
  return previous !== undefined && (rule.direction === 'up' ? previous < rule.threshold : previous > rule.threshold);
}
export interface ResearchWatchSource {
  context?: ResearchContext;
  title: string;
  createdAt: string;
  model: string;
  generatedAt?: string;
  capturedAt?: string;
  plan?: { name: string; revision: number };
  report: ResearchBody;
  sources: Omit<ResearchSource, 'content'>[];
}

/** Keep the original judgment and provenance, without duplicating raw source documents. */
export function watchSource(job: ResearchJob, stock: StockResearch): ResearchWatchSource {
  if (!stock.report) throw new Error('原研究判断不存在');
  return JSON.parse(JSON.stringify({ title: job.title, createdAt: job.createdAt, model: job.model,
    context: job.kind === 'portfolio' || job.request?.context ? effectiveResearchContext(job, stock.code) : undefined,
    generatedAt: stock.generatedAt, capturedAt: stock.evidence?.capturedAt,
    plan: job.request?.plan && { name: job.request.plan.name, revision: job.request.plan.revision }, report: stock.report,
    sources: (stock.evidence?.sources || []).map(({ content, ...source }) => source) }));
}


export function researchWatchMarkdown(rule: ResearchWatchRule, now: number): string {
  const time = (at?: number) => at === undefined ? '未提供' : new Date(at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  const states = { pending: '待核验', matched: '价格规则已命中', expired: '已到期，未记录触发' };
  const checks = { sampled: '已采样', unavailable: '数据不可用', paused: '核验已暂停', matched: '价格规则命中', expired: '观察已到期' };
  const reviews = { supported: '逻辑得到支持（人工）', invalidated: '逻辑被推翻（人工）', uncertain: '证据不足（人工）' };
  const source = rule.source;
  const sections = source ? [['支持依据', source.report.support], ['反对依据', source.report.counter],
    ['后续观察条件', source.report.conditions], ['判断失效条件', source.report.invalidation], ['数据缺口与限制', source.report.limitations]] as const : [];
  return [`# ${rule.name} ${rule.code} · 研究复盘档案`,
    `导出时间（北京时间）：${time(now)}\n\n观察编号：${rule.id} · 原任务：${rule.jobId}`,
    '## 观察规则', rule.condition,
    `条件类型：${rule.section === 'invalidation' ? '失效条件' : rule.section === 'conditions' ? '观察条件' : '历史规则未标记'}\n\n价格规则：${rule.mode === 'cross' ? (rule.direction === 'up' ? '盘中上穿' : '盘中下穿') : (rule.direction === 'up' ? '收盘 ≥' : '收盘 ≤')} ${rule.threshold}`,
    `建立：${time(rule.createdAt)} · 截止：${rule.expiresAt === undefined ? '未设期限（历史规则）' : time(rule.expiresAt)} · 状态：${states[watchState(rule, now)]}`,
    rule.match ? `记录的价格命中：${rule.match.price} · 行情日 ${rule.match.tradeDate} · 报价时间 ${time(rule.match.time)}` : '未记录价格规则命中；不代表观察期间从未满足条件。',
    '## 建立观察时的原判断快照',
    source ? `${source.title} · 模型 ${source.model}\n\n任务建立 ${source.createdAt} · 报告生成 ${source.generatedAt || '未提供'} · 证据采集 ${source.capturedAt || '未提供'}` : '历史规则未保存原判断快照，仅保留所选条件。',
    source?.plan ? `模拟研究方案：${source.plan.name} · 第${source.plan.revision}版` : '',
    source ? `原研究设置：${researchContextText(source.context)}` : '',
    source?.report.summary || '', ...sections.map(([title, items]) => `### ${title}\n${items.map(item => `- ${item}`).join('\n')}`),
    '### 原资料索引', source?.sources.length ? source.sources.map(item => `- [${item.id}] ${item.title} · ${item.status === 'available' ? '可用' : '缺失'} · 数据时间 ${item.asOf || '未提供'} · 采集时间 ${item.fetchedAt}${item.url ? ` · ${item.url}` : ''}`).join('\n') : '未保存资料索引。',
    '快照保留原判断与资料索引，不包含原始资料正文；引用编号、价格命中和人工复盘均不代表结论已被事实验证。',
    '## 自动核验记录（最近 50 条）',
    '同状态每小时最多保留一条。编辑器关闭、预警关闭、报价缺失或采样间隙可能造成核验缺口；收盘只核对最近可用交易日。',
    rule.lastCheck ? `最近核验：${time(rule.lastCheck.at)} · ${checks[rule.lastCheck.outcome]}${rule.lastCheck.price === undefined ? '' : ` · 价格 ${rule.lastCheck.price}`}\n\n${rule.lastCheck.note || ''}` : '尚无核验记录。',
    ...(rule.checks || []).map(check => `- ${time(check.at)} · ${checks[check.outcome]}${check.tradeDate ? ` · 行情日 ${check.tradeDate}` : ''}${check.price === undefined ? '' : ` · 价格 ${check.price}`}${check.quoteTime === undefined ? '' : ` · 报价时间 ${time(check.quoteTime)}`}\n\n${check.note || ''}`),
    '## 人工复盘（最近 20 条，独立于价格规则）',
    rule.reviews?.length ? rule.reviews.map(review => `- ${time(review.at)} · ${reviews[review.outcome]}\n\n${review.note}`).join('\n\n') : '尚无人工复盘结论。',
  ].filter(Boolean).join('\n\n');
}
