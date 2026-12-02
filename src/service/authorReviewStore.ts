import { createHash } from 'crypto';
import { AuthorArticle, AuthorReviewState, AuthorSync, validateArticle } from '../shared/authorReview';
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export class AuthorReviewStore {
  private articles: AuthorArticle[] = [];
  private lastSync?: AuthorSync;
  private error?: string;
  private readOnly = false;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private read: () => Promise<unknown>, private write: (data: unknown) => Promise<void>) {}
  async initialize() {
    try {
      const saved = await this.read() as { version: number; articles: AuthorArticle[]; lastSync?: AuthorSync };
      if (saved.version !== 1 || !Array.isArray(saved.articles) || saved.articles.length > 300) throw new Error();
      const articles = saved.articles.map(row => {
        const normalized = validateArticle(row);
        if (!/^[a-f0-9]{64}$/.test(row.id) || !Number.isFinite(Date.parse(row.importedAt))) throw new Error();
        return { ...normalized, id: row.id, importedAt: row.importedAt };
      });
      if (new Set(articles.map(row => row.id)).size !== articles.length) throw new Error();
      if (saved.lastSync && (!Number.isFinite(Date.parse(saved.lastSync.at)) || !Array.isArray(saved.lastSync.authors) || saved.lastSync.authors.length > 20 ||
        ![saved.lastSync.added, saved.lastSync.duplicates].every(value => Number.isInteger(value) && value >= 0) ||
        saved.lastSync.authors.some(row => !/^\d+$/.test(row.id) || ![row.received, row.skipped].every(value => Number.isInteger(value) && value >= 0) || (row.error !== undefined && typeof row.error !== 'string')))) throw new Error();
      this.articles = articles; this.lastSync = saved.lastSync;
    } catch (error) {
      if (!['ENOENT', 'FileNotFound'].includes((error as { code?: string }).code || '')) { this.readOnly = true; this.error = '作者归档读取失败，已禁止覆盖原文件。'; }
    }
  }
  state(syncing = false): AuthorReviewState {
    return { articles: this.articles.map(({ content, ...row }) => ({ ...row })), syncing, lastSync: copy(this.lastSync || null) || undefined, error: this.error, readOnly: this.readOnly };
  }
  find(id: unknown) { const article = this.articles.find(row => row.id === id); if (!article) throw new Error('归档文章已不存在'); return copy(article); }
  private change(update: () => { articles: AuthorArticle[]; lastSync?: AuthorSync }) {
    const task = this.queue.then(async () => {
      if (this.readOnly) throw new Error(this.error);
      const next = update();
      try { await this.write({ version: 1, ...next }); }
      catch { this.error = '作者归档保存失败，已有内容保持原样。'; throw new Error(this.error); }
      this.articles = next.articles; this.lastSync = next.lastSync; this.error = undefined;
    });
    this.queue = task.catch(() => {}); return task;
  }
  async add(inputs: unknown[], sync?: AuthorSync) {
    const articles = inputs.map(input => {
      const article = validateArticle(input);
      const id = createHash('sha256').update(JSON.stringify([article.url || [article.author, article.title], article.content])).digest('hex');
      return { ...article, id, importedAt: new Date().toISOString() };
    });
    let added = 0, duplicates = 0;
    await this.change(() => {
      const merged = new Map(this.articles.map(row => [row.id, row]));
      for (const row of articles) { if (merged.has(row.id)) duplicates++; else { merged.set(row.id, row); added++; } }
      if (merged.size > 300) throw new Error('最多保留300篇文章，请先导出并删除不再需要的归档后重试');
      return { articles: Array.from(merged.values()).sort((a, b) => b.importedAt.localeCompare(a.importedAt)), lastSync: sync ? { ...sync, added, duplicates } : this.lastSync };
    });
    return { added, duplicates };
  }
  remove(id: unknown) { return this.change(() => { this.find(id); return { articles: this.articles.filter(row => row.id !== id), lastSync: this.lastSync }; }); }
}
