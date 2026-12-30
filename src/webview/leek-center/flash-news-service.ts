import { httpGet } from '../../shared/httpClient';
import type { Webview } from 'vscode';
import { getXuanGuBaoIvankaToken } from '../../shared/xgbAuth';

type NewsMessage = {
  id: number;
  title: string;
  summary: string;
  created_at: number;
};

type NewsData = {
  // An absent list failed to refresh; an empty list was successfully fetched.
  messages?: NewsMessage[];
  allDayMessages?: NewsMessage[];
  next_cursor?: string;
  lastUpdate?: number;
  error?: string;
};

const NEWS_FLASH_URL = 'https://baoer-api.xuangubao.com.cn/api/v6/message/newsflash';

function messages(response: any, limit: number): NewsMessage[] {
  const rows: unknown = response?.data?.data?.messages;
  if (response?.data?.code !== 20000 || !Array.isArray(rows)) throw new Error('Invalid news response');
  const seen = new Set<number>();
  const valid = rows.filter((row: any): row is NewsMessage => {
    if (!row || !Number.isSafeInteger(row.id) || row.id <= 0 || seen.has(row.id) ||
      !Number.isSafeInteger(row.created_at) || row.created_at <= 0 ||
      typeof row.title !== 'string' || typeof row.summary !== 'string' ||
      !(row.title.trim() || row.summary.trim())) return false;
    seen.add(row.id);
    return true;
  });
  if (rows.length && !valid.length) throw new Error('Invalid news rows');
  return valid.sort((left, right) => right.created_at - left.created_at || right.id - left.id).slice(0, limit);
}

export class FlashNewsService {
  private pending?: Promise<NewsData>;
  private delivery?: Promise<void>;
  private request?: AbortController;
  private disposed = false;

  constructor(private webview: Webview | null) {}

  fetchNewsData(): Promise<NewsData> {
    if (this.disposed) return Promise.reject(new Error('快讯页面已关闭'));
    if (!this.pending) {
      const request = new AbortController();
      this.request = request;
      this.pending = this.load(request).finally(() => {
        this.pending = undefined;
        this.request = undefined;
      });
    }
    return this.pending;
  }

  private async load(request: AbortController): Promise<NewsData> {
    const ivankaToken = await getXuanGuBaoIvankaToken();
    if (request.signal.aborted) throw new Error('快讯页面已关闭');
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      Referer: 'https://xuangubao.com.cn/',
      Origin: 'https://xuangubao.com.cn',
      ...(ivankaToken ? { 'x-ivanka-token': ivankaToken } : {}),
    };
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const start = Date.parse(today + 'T00:00:00+08:00') / 1000;
    // 页面快讯双路请求：失败由页面提示重试，httpClient 不自动重试。
    const options = { provider: 'xuangubao', retry: false, headers, timeout: 10000, signal: request.signal };
    const params = { subj_ids: '9,10,723,35,469', platform: 'pcweb' };
    const results = await Promise.allSettled([
      httpGet(NEWS_FLASH_URL, { ...options, params: { ...params, limit: 20 } }),
      httpGet(NEWS_FLASH_URL, { ...options, params: { ...params, limit: 100, start_time: start } }),
    ]);
    if (request.signal.aborted) throw new Error('快讯页面已关闭');
    const data: NewsData = {};
    const errors: string[] = [];
    const [latest, allDay] = results;
    try {
      if (latest.status !== 'fulfilled') throw new Error('Latest news unavailable');
      data.messages = messages(latest.value, 20);
      const cursor = latest.value.data.data.next_cursor;
      data.next_cursor = typeof cursor === 'string' ? cursor : '';
    } catch { errors.push('最新快讯获取失败'); }
    try {
      if (allDay.status !== 'fulfilled') throw new Error('Daily news unavailable');
      data.allDayMessages = messages(allDay.value, 100);
    } catch { errors.push('当日快讯获取失败'); }
    if (data.messages || data.allDayMessages) data.lastUpdate = Date.now();
    if (errors.length) data.error = errors.join('；') + '，请稍后重试。';
    return data;
  }

  getNewsData(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (!this.delivery) {
      this.delivery = this.fetchNewsData().then(data => {
        if (!this.disposed) this.webview?.postMessage({ command: 'newsData', data });
      }, () => {
        if (!this.disposed) this.webview?.postMessage({ command: 'newsData', data: { error: '快讯获取失败，请检查网络及账号配置后重试。' } });
      }).finally(() => { this.delivery = undefined; });
    }
    return this.delivery;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.webview = null;
    this.request?.abort();
  }
}
