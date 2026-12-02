import { ExtensionContext, Uri, workspace } from 'vscode';
import { NewsService, normalizeXueQiuUserId } from '../explorer/newsService';
import { LeekFundConfig } from '../shared/leekConfig';
import { articleText, AuthorSync, validateArticle } from '../shared/authorReview';
import { AuthorReviewStore } from './authorReviewStore';
class AuthorReviewService {
  private store?: AuthorReviewStore;
  private syncing = false;
  private disposed = false;
  private listeners = new Set<() => void>();
  private readonly news = new NewsService();
  async initialize(context: ExtensionContext) {
    const file = Uri.joinPath(context.globalStorageUri, 'author-review-v1.json');
    this.store = new AuthorReviewStore(async () => {
      const bytes = await workspace.fs.readFile(file); if (bytes.length > 24 * 1024 * 1024) throw new Error('文件过大');
      return JSON.parse(Buffer.from(bytes).toString('utf8'));
    }, async data => {
      await workspace.fs.createDirectory(context.globalStorageUri);
      const temp = Uri.joinPath(context.globalStorageUri, 'author-review-v1.json.tmp');
      await workspace.fs.writeFile(temp, Buffer.from(JSON.stringify(data), 'utf8'));
      await workspace.fs.rename(temp, file, { overwrite: true });
    });
    await this.store.initialize(); this.disposed = false; context.subscriptions.push({ dispose: () => { this.disposed = true; this.listeners.clear(); } });
  }
  private ready() { if (!this.store || this.disposed) throw new Error('作者归档尚未就绪'); return this.store; }
  state() { return this.ready().state(this.syncing); }
  find(id: unknown) { return this.ready().find(id); }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private notify() { if (!this.disposed) this.listeners.forEach(listener => listener()); }
  async add(data: unknown) { const result = await this.ready().add([{ ...(data as object), source: 'manual' }]); this.notify(); return result; }
  async remove(id: unknown) { await this.ready().remove(id); this.notify(); }
  async sync() {
    const store = this.ready(); if (this.syncing) throw new Error('作者同步正在进行');
    if (store.state().readOnly) throw new Error(store.state().error);
    const configured = LeekFundConfig.getConfig('leek-fund.newsUserIds', []) as string[];
    const ids = Array.from(new Set(configured.map(normalizeXueQiuUserId).filter((id): id is string => !!id)));
    if (!ids.length) throw new Error('请先在雪球关注用户设置中添加作者编号或主页链接');
    if (ids.length > 20) throw new Error('每次最多同步20位雪球作者，请调整关注用户设置');
    const sync: AuthorSync = { at: new Date().toISOString(), added: 0, duplicates: 0, authors: [] };
    const articles: ReturnType<typeof validateArticle>[] = [];
    this.syncing = true; this.notify();
    try {
      for (let offset = 0; offset < ids.length && !this.disposed; offset += 2) {
        await Promise.all(ids.slice(offset, offset + 2).map(async id => {
          const result: AuthorSync['authors'][number] = { id, received: 0, skipped: 0 }; sync.authors.push(result);
          try {
            const rows = await this.news.getNewsDataStrict(id); result.received = rows.length;
            for (const row of rows) {
              try {
                const postId = typeof row.id_str === 'string' ? row.id_str : typeof row.id === 'number' && !Number.isSafeInteger(row.id) ? '' : String(row.id);
                if (!/^\d+$/.test(postId) || String(row.user?.id) !== id || typeof row.text !== 'string' || row.text.length > 200000) throw new Error();
                const content = articleText(row.text), time = Number(row.created_at);
                articles.push(validateArticle({ author: String(row.user?.screen_name || `雪球作者 ${id}`),
                  title: typeof row.title === 'string' && row.title.trim() ? articleText(row.title) : content.slice(0, 80), content,
                  source: 'xueqiu', url: `https://xueqiu.com/${id}/${postId}`,
                  publishedAt: Number.isFinite(time) && time > 0 && time <= Date.now() + 300000 ? new Date(time).toISOString() : undefined }));
              } catch { result.skipped++; }
            }
          } catch (error) { result.error = error instanceof Error ? error.message : '作者同步失败'; }
        }));
      }
      if (this.disposed) return;
      await store.add(articles, sync);
    } finally { this.syncing = false; this.notify(); }
  }
}
export const authorReview = new AuthorReviewService();
