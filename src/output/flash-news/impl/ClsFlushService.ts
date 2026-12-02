import axios, { CancelTokenSource } from 'axios';
import { plainText } from '../../../shared/presentation';
import { formatDateTime } from '../../../shared/utils';
import type FlashNewsDaemon from '../FlashNewsDaemon';
import NewsFlushServiceAbstractClass from '../NewsFlushServiceAbstractClass';

const NEWS_URL = 'https://www.cls.cn/api/cache?app=CailianpressWeb&name=telegraph&os=web&sv=8.7.9';
const POLL_INTERVAL = 30_000;

type Telegraph = {
  id?: string | number;
  title?: string;
  content?: string;
  ctime: number;
};

export default class ClsFlushService extends NewsFlushServiceAbstractClass {
  private readonly seen = new Set<string>();
  private request: CancelTokenSource | undefined;
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(daemon: FlashNewsDaemon) {
    super(daemon);
    void this.poll();
  }

  private async poll() {
    if (this.stopped) return;
    const request = axios.CancelToken.source();
    this.request = request;
    let delay = POLL_INTERVAL;
    try {
      const { data } = await axios.get(NEWS_URL, {
        headers: { Referer: 'https://www.cls.cn/', 'User-Agent': 'Mozilla/5.0' },
        timeout: 10_000,
        cancelToken: request.token,
      });
      if (this.stopped) return;
      if (data?.errno !== 0 || !Array.isArray(data.data?.roll_data)) {
        throw new Error('Unexpected telegraph response');
      }

      const rows: Telegraph[] = data.data.roll_data;
      rows
        .filter(row => row && Number.isSafeInteger(row.ctime) && row.ctime > 0)
        .sort((left, right) => left.ctime - right.ctime)
        .forEach(row => this.publish(row));
    } catch (error) {
      delay = POLL_INTERVAL * 2;
      if (!this.stopped) console.warn('财联社电报获取失败', error instanceof Error ? error.message : error);
    } finally {
      if (this.request === request) this.request = undefined;
      if (!this.stopped) this.timer = setTimeout(() => void this.poll(), delay);
    }
  }

  private publish(row: Telegraph) {
    const title = plainText(row.title);
    const content = plainText(row.content);
    const time = row.ctime * 1000;
    const originalId = String(row.id ?? '').trim();
    const url = /^\d+$/.test(originalId) ? `https://www.cls.cn/detail/${originalId}` : undefined;
    const id = originalId || `${time}:${title || content}`;
    if ((!title && !content) || this.seen.has(id)) return;
    this.seen.add(id);
    if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value!);

    const text = content.startsWith(title) ? content : [title, content].filter(Boolean).join('\n');
    this.print(
      [text, url, `[财联社 - ${formatDateTime(new Date(time))}]`].filter(Boolean).join('\n'),
      { type: 'cls', time, data: { id, title, content, url } }
    );
  }

  destroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.request?.cancel();
    this.request = undefined;
  }
}
