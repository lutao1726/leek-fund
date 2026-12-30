import { Jin10Flash } from '../../../service/jin10Flash';
import {
  fetchJin10FlashList,
  isJin10FeedDisplayable,
  Jin10FeedItem,
  JIN10_FLASH_DETAIL_URL,
  JIN10_MAX_BACKOFF_MS,
  JIN10_POLL_INTERVAL_MS,
  parseJin10FeedTime,
  selectJin10Bootstrap,
} from '../../../service/jin10Feed';
import FlashNewsDaemon from '../FlashNewsDaemon';
import NewsFlushServiceAbstractClass from '../NewsFlushServiceAbstractClass';
import Log from '../../../shared/log';

/**
 * 金十快讯服务：轮询金十官网公开快讯接口（无需账号/Token）。
 * 原 wss://wss-flash-2.jin10.com/ 实时推送已改为加密协议，旧的明文帧解析收不到数据；
 * MCP 历史记录仍可由设置页「测试连接」触发 publishHistory 补入。
 */
export default class Jin10FlushService extends NewsFlushServiceAbstractClass {
  private isDone = false;
  private initialized = false;
  private failures = 0;
  private readonly seen = new Set<string>();
  private idIndexs: string[] = [];
  private pollingTimer: NodeJS.Timeout | undefined;
  private request: AbortController | undefined;

  constructor(readonly daemon: FlashNewsDaemon) {
    super(daemon);
    void this.polling();
  }

  private async polling() {
    if (this.isDone) return;
    let nextDelay = JIN10_POLL_INTERVAL_MS;
    const request = new AbortController();
    this.request = request;
    try {
      const items = await fetchJin10FlashList(request.signal);
      if (this.isDone || request.signal.aborted) return;
      this.failures = 0;
      this.consume(items);
    } catch (err) {
      if (this.isDone || request.signal.aborted) return;
      this.failures = Math.min(this.failures + 1, 4);
      nextDelay = Math.min(JIN10_POLL_INTERVAL_MS * 2 ** this.failures, JIN10_MAX_BACKOFF_MS);
    Log.warn('金十快讯拉取失败', err instanceof Error ? err.message : err);
    } finally {
      if (this.request === request) this.request = undefined;
      if (!this.isDone) this.pollingTimer = setTimeout(() => { void this.polling(); }, nextDelay);
    }
  }

  private consume(items: Jin10FeedItem[]) {
    if (!Array.isArray(items)) return;
    if (!this.initialized) {
      this.initialized = true;
      const bootstrap = selectJin10Bootstrap(items);
      for (const item of items) {
        if (item) this.rememberId(String(item.id));
      }
      for (const item of bootstrap) this.emit(item);
      return;
    }
    const fresh = items.filter(item => item && !this.seen.has(String(item.id)));
    fresh.sort((left, right) => parseJin10FeedTime(left.time) - parseJin10FeedTime(right.time));
    for (const item of fresh) {
      this.rememberId(String(item.id));
      if (isJin10FeedDisplayable(item)) this.emit(item);
    }
  }

  private emit(item: Jin10FeedItem) {
    if (!isJin10FeedDisplayable(item)) return;
    const id = String(item.id);
    const publishedAt = parseJin10FeedTime(item.time);
    if (!Number.isFinite(publishedAt)) return;
    const suffix = `（${JIN10_FLASH_DETAIL_URL}${id}）\r\n[金十快讯 - ${item.time}]`;
    const data = item.data || {};
    if (item.type === 0) {
      const content = this.formatContent(String(data.content ?? ''));
      if (content.trim()) {
        this.print(`${content}${suffix}`, { type: 'jin10', data: item, time: publishedAt });
      }
      return;
    }
    if (item.type === 1) {
      const { country = '', time_period = '', name = '', actual = '', unit = '' } = data;
      this.print(`${country}${time_period}${name}:${actual}${unit}${suffix}`, { type: 'jin10', data: item, time: publishedAt });
    }
  }

  /** 设置页「测试连接」通过 MCP 拉到的历史记录，去重后补入快讯流。 */
  publishHistory(entries: Jin10Flash[]) {
    if (this.isDone) return;
    for (const entry of [...entries].sort((left, right) => left.time - right.time)) {
      if (!this.rememberId(entry.id)) continue;
      const url = `${JIN10_FLASH_DETAIL_URL}${entry.id}`;
      const text = entry.content.startsWith(entry.title) ? entry.content : [entry.title, entry.content].filter(Boolean).join('\n');
      this.print([text, url, '[金十快讯]'].join('\n'), {
        type: 'jin10',
        time: entry.time,
        data: { id: entry.id, important: Number(entry.important), history: { ...entry, url } },
      });
    }
  }

  private rememberId(id: string) {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    this.idIndexs.push(id);
    if (this.idIndexs.length > 2000) {
      const removed = this.idIndexs.splice(0, this.idIndexs.length - 2000);
      removed.forEach(oldId => this.seen.delete(oldId));
    }
    return true;
  }

  destroy() {
    if (this.isDone) return;
    Log.info('销毁 金十 快讯服务');
    this.isDone = true;
    if (this.pollingTimer) clearTimeout(this.pollingTimer);
    this.pollingTimer = undefined;
    this.request?.abort();
    this.request = undefined;
  }

  pause() { }

  private formatContent(content: string) {
    let result = content.replace(/<br\/>/gi, '\r\n　　').replace(/(<([^>]+)>)/gi, '');
    if (result[0] === '【') {
      result = result.replace('】', '】\r\n　　');
    } else {
      result = '　　' + result;
    }
    return result;
  }
}
