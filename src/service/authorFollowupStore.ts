import { randomBytes } from 'crypto';
import type { ConsensusJob } from '../shared/authorConsensus';
import { AuthorFollowup, freezeFollowup, FollowupOutcome, summarizeFollowups, validFollowupDate, followupDay } from '../shared/authorFollowup';
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export class AuthorFollowupStore {
  private rows: AuthorFollowup[] = [];
  private error?: string; private readOnly = false; private disposed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();
  constructor(private read: () => Promise<unknown>, private write: (data: unknown) => Promise<void>, private clock = Date.now) {}
  async initialize() {
    try {
      const saved = await this.read() as { version: number; items: AuthorFollowup[] };
      if (saved.version !== 1 || !Array.isArray(saved.items) || saved.items.length > 100) throw new Error();
      saved.items.forEach(row => {
        if (!/^[a-f0-9]{24}$/.test(row.id) || !Number.isInteger(row.revision) || row.revision < 1 || !validFollowupDate(row.dueDate) ||
          !Number.isFinite(Date.parse(row.createdAt)) || !Number.isFinite(Date.parse(row.updatedAt)) || typeof row.jobId !== 'string' || typeof row.model !== 'string' || typeof row.summary !== 'string' ||
          !Number.isInteger(row.conditionIndex) || row.conditionIndex < 0 || typeof row.condition?.text !== 'string' || !row.condition.text.trim() || row.condition.text.length > 2000 ||
          !Array.isArray(row.condition.evidence) || !row.condition.evidence.length || row.condition.evidence.length > 20 || !Array.isArray(row.sources) || row.sources.length > 20 ||
          row.condition.evidence.some(item => typeof item?.id !== 'string' || typeof item.quote !== 'string' || item.quote.length > 500 || !row.sources.some(source => source.id === item.id)) ||
          row.sources.some(item => typeof item?.id !== 'string' || typeof item.author !== 'string' || typeof item.title !== 'string' || typeof item.importedAt !== 'string') ||
          !Array.isArray(row.reviews) || row.reviews.length > 20 || row.reviews.some(review => !['supported', 'invalidated', 'uncertain'].includes(review.outcome) || !Number.isFinite(Date.parse(review.at)) || typeof review.note !== 'string' || !review.note.trim() || review.note.length > 1000)) throw new Error();
      });
      if (new Set(saved.items.map(row => row.id)).size !== saved.items.length) throw new Error();
      this.rows = copy(saved.items);
    } catch (error) { if (!['FileNotFound', 'ENOENT'].includes((error as { code?: string }).code || '')) { this.readOnly = true; this.error = '后续验证记录读取失败，已禁止覆盖原文件。'; } }
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  state() { return { ...summarizeFollowups(this.rows, this.clock()), error: this.error, readOnly: this.readOnly }; }
  find(id: unknown) { const row = this.rows.find(item => item.id === id); if (!row) throw new Error('后续验证事项已不存在'); return copy(row); }
  private change(update: (rows: AuthorFollowup[]) => AuthorFollowup[]) {
    const task = this.queue.then(async () => {
      if (this.disposed || this.readOnly) throw new Error(this.error || '后续验证服务已关闭');
      const next = update(this.rows);
      try { await this.write({ version: 1, items: copy(next) }); }
      catch { this.error = '后续验证保存失败，已有记录保持原样。'; throw new Error(this.error); }
      this.rows = next; this.error = undefined; if (!this.disposed) this.listeners.forEach(listener => listener());
    });
    this.queue = task.catch(() => {}); return task;
  }
  async add(job: ConsensusJob, index: unknown, dueDate: unknown) {
    const row = freezeFollowup(job, index, dueDate, randomBytes(12).toString('hex'), this.clock());
    await this.change(rows => {
      if (rows.some(item => item.jobId === row.jobId && item.conditionIndex === row.conditionIndex)) throw new Error('该条件已安排后续验证，请在现有事项中记录复盘或调整日期');
      if (rows.length >= 100) throw new Error('最多保留100条后续验证事项，请先导出并删除不再需要的记录');
      return [row, ...rows];
    }); return copy(row);
  }
  private current(rows: AuthorFollowup[], id: unknown, revision: unknown) {
    const row = rows.find(item => item.id === id); if (!row) throw new Error('后续验证事项已不存在');
    if (row.revision !== revision) throw new Error('事项已更新，请刷新详情后再保存'); return row;
  }
  review(id: unknown, revision: unknown, outcome: unknown, note: unknown) {
    if (!['supported', 'invalidated', 'uncertain'].includes(outcome as string) || typeof note !== 'string' || !note.trim() || note.trim().length > 1000) return Promise.reject(new Error('请选择人工结论并填写1至1000字的事实、来源或仍缺少的证据'));
    return this.change(rows => {
      const row = this.current(rows, id, revision), at = new Date(this.clock()).toISOString();
      return rows.map(item => item.id === id ? { ...row, revision: row.revision + 1, updatedAt: at, reviews: [{ at, outcome: outcome as FollowupOutcome, note: note.trim() }, ...row.reviews].slice(0, 20) } : item);
    });
  }
  reschedule(id: unknown, revision: unknown, dueDate: unknown) {
    if (!validFollowupDate(dueDate) || dueDate < followupDay(this.clock()) || dueDate > followupDay(this.clock() + 366 * 86400000)) return Promise.reject(new Error('请选择今天起一年内的计划复盘日期（北京时间）'));
    return this.change(rows => { const row = this.current(rows, id, revision); return rows.map(item => item.id === id ? { ...row, dueDate, revision: row.revision + 1, updatedAt: new Date(this.clock()).toISOString() } : item); });
  }
  remove(id: unknown, revision: unknown) { return this.change(rows => { this.current(rows, id, revision); return rows.filter(row => row.id !== id); }); }
  dispose() { this.disposed = true; this.listeners.clear(); }
}
