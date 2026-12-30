import FlashNewsDaemon from '../FlashNewsDaemon';
import NewsFlushServiceAbstractClass from '../NewsFlushServiceAbstractClass';
import { httpGet } from '../../../shared/httpClient';
import { formatDateTime } from '../../../shared/utils';
import { getXuanGuBaoIvankaToken } from '../../../shared/xgbAuth';
import Log from '../../../shared/log';

type XuanGuBaoMessage = {
  title: string;
  summary: string;
  impact: number;
  bkj_infos?: any[];
  created_at: number;
  id: number;
};

const NEWS_FLASH_URL = 'https://baoer-api.xuangubao.com.cn/api/v6/message/newsflash';
const POLL_INTERVAL = 10_000;

export default class XuanGuBaoFlushService extends NewsFlushServiceAbstractClass {
  private request: AbortController | undefined;
  private readonly seen = new Set<number>();
  private failures = 0;
  isStop: boolean = false;
  subjectIds: number[] = [9, 10, 723, 35, 469];
  lastestId: number = -1;
  pollingTimer: NodeJS.Timeout | undefined;
  next_cursor: string = '';
  constructor(readonly daemon: FlashNewsDaemon) {
    super(daemon);
    Log.info('初始化 选股宝快讯 服务');
    this.polling();
  }
  async polling() {
    if (this.isStop) return;
    let nextDelay = POLL_INTERVAL;
    let request: AbortController | undefined;
    try {
      const ivankaToken = await getXuanGuBaoIvankaToken();
      if (this.isStop) return;
      const headers: any = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Referer': 'https://xuangubao.com.cn/',
        'Origin': 'https://xuangubao.com.cn',
      };

      if (ivankaToken) {
        headers['x-ivanka-token'] = ivankaToken;
      }

      request = new AbortController();
      this.request = request;
      // 快讯轮询：失败由外层退避重试，httpClient 不自动重试。
      const res = await httpGet(NEWS_FLASH_URL, {
        provider: 'xuangubao',
        retry: false,
        params: {
          limit: 40,
          subj_ids: this.subjectIds.join(','),
          // has_explain: true,
          platform: 'pcweb',
        },
        headers,
        timeout: 10000,
        signal: request.signal,
      });
      if (this.isStop) return;
      const { data } = res;
      if (data?.code !== 20000 || !Array.isArray(data.data?.messages)) {
        throw new Error('Unexpected newsflash response');
      }
      const messages: XuanGuBaoMessage[] = data.data.messages.filter((msg: any) =>
        msg && Number.isSafeInteger(msg.id) && msg.id > 0 &&
        Number.isSafeInteger(msg.created_at) && msg.created_at > 0 &&
        typeof msg.title === 'string' && typeof msg.summary === 'string' &&
        (msg.title.trim() || msg.summary.trim()));
      // A pagination cursor does not identify a live snapshot. Inspect every ID,
      // even when the upstream cursor is absent or unchanged.
      messages.sort((left, right) => left.created_at - right.created_at || left.id - right.id);
      for (const msg of messages) {
        if (this.seen.has(msg.id)) continue;
        this._print(msg);
        this.seen.add(msg.id);
        if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value!);
      }
      if (messages.length) this.lastestId = messages[messages.length - 1].id;
      this.next_cursor = typeof data.data.next_cursor === 'string' ? data.data.next_cursor : '';
      this.failures = 0;
    } catch (err) {
      if (!this.isStop) Log.warn('选股宝快讯获取失败', err instanceof Error ? err.message : '未知错误');
      this.failures = Math.min(this.failures + 1, 5);
      nextDelay = Math.min(POLL_INTERVAL * 2 ** this.failures, 300_000);
    } finally {
      if (this.request === request) this.request = undefined;
      if (!this.isStop) this.pollingTimer = setTimeout(this.polling.bind(this), nextDelay);
    }
  }
  _print(msg: XuanGuBaoMessage) {
    // let content = `${msg.title}`;
    let impact = '';
    let bkjStr = '';
    if (typeof msg.impact === 'number' && msg.impact !== 0) {
      impact = msg.impact === 1 ? '【利多 🚀️ 】' : '【利空 🍜️ 】';
    }

    if (Array.isArray(msg.bkj_infos) && msg.bkj_infos.length) {
      bkjStr = `相关板块：${msg.bkj_infos.filter(bkj => bkj && typeof bkj.name === 'string').map((bkj) => `[${bkj.name}]`).join(' - ')}\r\n`;
    }

    this.print(
      `${msg.title} ${impact} \r\n${msg.summary}\r\n${bkjStr}[选股宝 - ${formatDateTime(
        new Date(msg.created_at * 1000)
      )}]`,
      {
        type: 'xgb',
        data: msg,
        time: msg.created_at * 1000,
      }
    );
  }
  destroy(): void {
    Log.info('销毁 选股宝快讯 服务');
    this.isStop = true;
    this.pollingTimer && clearTimeout(this.pollingTimer);
    this.pollingTimer = undefined;
    this.request?.abort();
    this.request = undefined;
  }
}
