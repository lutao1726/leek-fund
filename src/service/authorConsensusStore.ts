import { randomBytes } from 'crypto';
import { AuthorArticle } from '../shared/authorReview';
import { ConsensusJob, consensusInput, parseAuthorConsensus } from '../shared/authorConsensus';
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export type ConsensusExecutor = { model: string; run: (input: string, signal: AbortSignal) => Promise<{ text: string; truncated?: boolean; usage?: ConsensusJob['usage'] }> };
export class AuthorConsensusStore {
  private jobs: ConsensusJob[] = [];
  private controller?: AbortController;
  private error?: string;
  private readOnly = false;
  private disposed = false;
  private writes: Promise<unknown> = Promise.resolve();
  private starting = false;
  private listeners = new Set<() => void>();
  constructor(private read: () => Promise<unknown>, private write: (data: unknown) => Promise<void>, private executor: () => ConsensusExecutor) {}
  async initialize() {
    try {
      const saved = await this.read() as { version: number; jobs: ConsensusJob[] };
      if (saved.version !== 1 || !Array.isArray(saved.jobs) || saved.jobs.length > 20) throw new Error();
      const jobs = saved.jobs.map(row => {
        if (!/^[a-f0-9]{24}$/.test(row.id) || !['running', 'completed', 'failed', 'cancelled', 'interrupted'].includes(row.status) || !Number.isFinite(Date.parse(row.createdAt))) throw new Error();
        consensusInput(row.articles);
        if (typeof row.model !== 'string' || (row.status === 'completed' && !row.report)) throw new Error();
        if (row.report) parseAuthorConsensus(JSON.stringify(row.report), row.articles);
        return row.status === 'running' ? { ...row, status: 'interrupted' as const, error: '扩展已重启，请手动重新整理；不会自动调用模型。' } : row;
      });
      if (new Set(jobs.map(row => row.id)).size !== jobs.length) throw new Error();
      this.jobs = jobs;
    } catch (error) { if (!['ENOENT', 'FileNotFound'].includes((error as { code?: string }).code || '')) { this.readOnly = true; this.error = '观点报告读取失败，已禁止覆盖原文件。'; } }
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private notify() { if (!this.disposed) this.listeners.forEach(listener => listener()); }
  state() { return { jobs: this.jobs.map(({ articles, report, ...row }) => ({ ...clone(row), articleCount: articles.length })), error: this.error, readOnly: this.readOnly }; }
  find(id: unknown) { const row = this.jobs.find(job => job.id === id); if (!row) throw new Error('观点报告已不存在'); return clone(row); }
  private save(jobs = this.jobs) {
    const data = clone({ version: 1, jobs });
    const task = this.writes.then(() => this.write(data));
    this.writes = task.catch(() => {}); return task;
  }
  async start(articles: AuthorArticle[]) {
    if (this.readOnly || this.disposed) throw new Error(this.error || '观点整理服务已关闭');
    if (this.starting || this.jobs.some(job => job.status === 'running')) throw new Error('已有观点整理任务正在进行');
    const frozen = clone(articles), input = consensusInput(frozen), executor = this.executor();
    const job: ConsensusJob = { id: randomBytes(12).toString('hex'), createdAt: new Date().toISOString(), model: executor.model, status: 'running', articles: frozen };
    const next = [job, ...this.jobs].slice(0, 20); this.starting = true;
    try { await this.save(next); if (this.disposed) throw new Error('服务已关闭'); this.jobs = next; this.error = undefined; }
    finally { this.starting = false; }
    const controller = new AbortController(); this.controller = controller; this.notify();
    void this.run(job, input, executor, controller); return clone(job);
  }
  private async run(job: ConsensusJob, input: string, executor: ConsensusExecutor, controller: AbortController) {
    try {
      const result = await executor.run(input, controller.signal);
      if (this.disposed || controller.signal.aborted) return;
      job.usage = result.usage || { estimatedInput: Math.ceil(input.length / 2), estimatedOutput: Math.ceil(result.text.length / 2) };
      if (result.truncated) throw new Error('模型输出截断，请减少文章或更换模型后重新整理');
      job.report = parseAuthorConsensus(result.text, job.articles); job.status = 'completed';
    } catch (error) { if (this.disposed || controller.signal.aborted) return; job.status = 'failed'; job.error = error instanceof Error ? error.message : '观点整理失败'; }
    finally {
      if (!this.disposed && !controller.signal.aborted) {
        job.finishedAt = new Date().toISOString();
        try { await this.save(); } catch { this.error = '观点报告保存失败，本次结果仅在内存中，请先导出。'; }
        if (this.controller === controller) this.controller = undefined; this.notify();
      }
    }
  }
  async cancel(id: unknown) {
    if (this.readOnly || this.disposed) throw new Error(this.error || '观点整理服务已关闭');
    const job = this.jobs.find(row => row.id === id); if (!job || job.status !== 'running') throw new Error('任务已结束或不存在');
    this.controller?.abort(); this.controller = undefined; job.status = 'cancelled'; job.finishedAt = new Date().toISOString();
    try { await this.save(); } catch { this.error = '取消状态保存失败，请检查本机存储。'; } this.notify();
  }
  async remove(id: unknown) {
    if (this.readOnly || this.disposed) throw new Error(this.error || '服务已关闭');
    if (this.starting || this.jobs.some(row => row.status === 'running')) throw new Error('观点整理期间暂不能删除历史');
    const job = this.find(id); if (job.status === 'running') throw new Error('请先取消运行中的任务');
    const next = this.jobs.filter(row => row.id !== id); this.starting = true;
    try { await this.save(next); this.jobs = next; this.notify(); } finally { this.starting = false; }
  }
  dispose() { this.disposed = true; this.controller?.abort(); this.listeners.clear(); }
}
