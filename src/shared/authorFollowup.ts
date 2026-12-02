import type { ConsensusJob, OpinionPoint } from './authorConsensus';
export type FollowupOutcome = 'supported' | 'invalidated' | 'uncertain';
export interface AuthorFollowup {
  id: string; revision: number; jobId: string; conditionIndex: number;
  createdAt: string; updatedAt: string; dueDate: string;
  model: string; summary: string; condition: OpinionPoint;
  sources: { id: string; author: string; title: string; url?: string; publishedAt?: string; importedAt: string }[];
  reviews: { at: string; outcome: FollowupOutcome; note: string }[];
}
export type FollowupStatus = 'scheduled' | 'due' | 'overdue' | 'resolved';
export interface AuthorFollowupView {
  id: string; jobId: string; condition: string; dueDate: string; revision: number; status: FollowupStatus;
  latestReview?: AuthorFollowup['reviews'][number];
}
export interface AuthorFollowupState {
  items: AuthorFollowupView[]; waiting: number; dueToday: number; overdue: number; resolved: number; reviewedToday: number;
  error?: string; readOnly?: boolean;
}
export function followupDay(now: number) { return new Date(now + 8 * 3600000).toISOString().slice(0, 10); }
export function validFollowupDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z'); return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
export function followupStatus(row: AuthorFollowup, now: number): FollowupStatus {
  const latest = row.reviews[0];
  if (latest && latest.outcome !== 'uncertain') return 'resolved';
  const today = followupDay(now); return row.dueDate < today ? 'overdue' : row.dueDate === today ? 'due' : 'scheduled';
}
export function summarizeFollowups(rows: AuthorFollowup[], now: number): AuthorFollowupState {
  const today = followupDay(now);
  const items = rows.map(row => ({ id: row.id, jobId: row.jobId, revision: row.revision, condition: row.condition.text, dueDate: row.dueDate,
    status: followupStatus(row, now), latestReview: row.reviews[0] && { ...row.reviews[0] } }))
    .sort((a, b) => Number(a.status === 'resolved') - Number(b.status === 'resolved') || a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
  return { items, waiting: items.filter(row => row.status !== 'resolved').length, dueToday: items.filter(row => row.status === 'due').length,
    overdue: items.filter(row => row.status === 'overdue').length, resolved: items.filter(row => row.status === 'resolved').length,
    reviewedToday: rows.filter(row => row.reviews.some(review => followupDay(Date.parse(review.at)) === today)).length };
}
export function freezeFollowup(job: ConsensusJob, index: unknown, dueDate: unknown, id: string, now: number): AuthorFollowup {
  if (job.status !== 'completed' || !job.report || typeof index !== 'number' || !Number.isInteger(index) || !job.report.verification[index]) throw new Error('找不到已完成报告中的待验证条件');
  if (!validFollowupDate(dueDate) || dueDate < followupDay(now) || dueDate > followupDay(now + 366 * 86400000)) throw new Error('请选择今天起一年内的计划复盘日期（北京时间）');
  const condition = job.report.verification[index];
  const sources = Array.from(new Set(condition.evidence.map(item => item.id))).map(evidenceId => {
    const article = job.articles[Number(evidenceId.slice(1)) - 1]; if (!article) throw new Error('原报告引用资料缺失');
    return { id: evidenceId, author: article.author, title: article.title, url: article.url, publishedAt: article.publishedAt, importedAt: article.importedAt };
  });
  const at = new Date(now).toISOString();
  return JSON.parse(JSON.stringify({ id, revision: 1, jobId: job.id, conditionIndex: index, createdAt: at, updatedAt: at, dueDate,
    model: job.model, summary: job.report.summary.text, condition, sources, reviews: [] }));
}
export const followupLabels: Record<FollowupOutcome, string> = { supported: '得到支持（人工）', invalidated: '被推翻（人工）', uncertain: '证据不足（人工）' };
export function followupMarkdown(row: AuthorFollowup): string {
  return [`# 作者观点后续复盘`, `原报告 ${row.jobId} · 条件 ${row.conditionIndex + 1} · 模型 ${row.model}`,
    `创建 ${row.createdAt} · 更新 ${row.updatedAt} · 计划复盘日期 ${row.dueDate}（北京时间自然日）`, '## 原判断概览', row.summary, '## 冻结的待验证条件', row.condition.text,
    ...row.condition.evidence.map(item => `> [${item.id}] ${item.quote}`), '## 原文索引',
    ...row.sources.map(item => `- [${item.id}] ${item.author} · ${item.title} · 发布 ${item.publishedAt || '未知'} · 归档 ${item.importedAt}\n\n${item.url || '未提供链接'}`),
    '## 人工复盘记录（最近20条）', ...(row.reviews.length ? row.reviews.map(review => `### ${review.at} · ${followupLabels[review.outcome]}\n\n${review.note}`) : ['尚未记录人工复盘。']),
    '计划日期不代表事实已经成立。结论为人工记录，未自动请求行情、模型或验证来源；证据不足仍保留待验证状态。保留条件引文和来源索引，不包含全部文章正文。'].join('\n\n');
}
