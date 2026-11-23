import WebSocket = require('ws');
import type { Disposable } from 'vscode';
import globalState from '../../../globalState';
import { getJin10Token, JIN10_TOKEN_KEY } from '../../../shared/jin10Auth';
import { Jin10Flash, listJin10Flash } from '../../../service/jin10Flash';
import FlashNewsDaemon from '../FlashNewsDaemon';
import NewsFlushServiceAbstractClass from '../NewsFlushServiceAbstractClass';

const MSG_NEWS_FLASH = 1e3;

export default class Jin10FlushService extends NewsFlushServiceAbstractClass {
  private ws: WebSocket | undefined;
  private isDone: boolean = false;
  private heartbeatTimer: NodeJS.Timeout | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private idIndexs: string[] = [];
  private historyRequest?: AbortController;
  private readonly tokenChanges: Disposable;
  constructor(readonly daemon: FlashNewsDaemon) {
    super(daemon);
    this.tokenChanges = globalState.context.secrets.onDidChange(event => {
      if (event.key === JIN10_TOKEN_KEY) void this.loadHistory();
    });
    void this.loadHistory();
    try {
      this.init();
    } catch (err) {
      console.error(err);
    }
  }
  init() {
    this.openSocket();
  }

  private async loadHistory() {
    this.historyRequest?.abort();
    const request = new AbortController();
    this.historyRequest = request;
    try {
      const token = await getJin10Token();
      if (!token || request.signal.aborted) return;
      const entries = await listJin10Flash(token, request.signal);
      if (request.signal.aborted) return;
      this.publishHistory(entries);
    } catch {
      if (!request.signal.aborted) console.warn('金十快讯记录加载失败，请检查网络及账号配置。');
    } finally {
      if (this.historyRequest === request) this.historyRequest = undefined;
    }
  }

  publishHistory(entries: Jin10Flash[]) {
    for (const entry of [...entries].sort((left, right) => left.time - right.time)) {
      if (!this.rememberId(entry.id)) continue;
      const url = `https://flash.jin10.com/detail/${entry.id}`;
      const text = entry.content.startsWith(entry.title) ? entry.content : [entry.title, entry.content].filter(Boolean).join('\n');
      this.print([text, url, '[金十快讯]'].join('\n'), {
        type: 'jin10',
        time: entry.time,
        data: { id: entry.id, important: Number(entry.important), history: { ...entry, url } },
      });
    }
  }

  private rememberId(id: string) {
    if (this.idIndexs.includes(id)) return false;
    this.idIndexs.push(id);
    if (this.idIndexs.length > 2000) this.idIndexs.splice(0, this.idIndexs.length - 2000);
    return true;
  }
  openSocket() {
    if (this.isDone) return;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.close();
      this.ws = void 0;
    }
    const ws = new WebSocket('wss://wss-flash-2.jin10.com/');
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.addEventListener('message', (msg: { data: Iterable<number> }) => {
      try {
        this.processData(Buffer.from(new Uint8Array(msg.data)));
      } catch (err) {
        console.error(err);
      }
    });
    ws.addEventListener('open', () => {
      console.log('金十快讯 ws 打开');
      this.sendHeartbeat();
    });

    ws.addEventListener('error', (err: any) => {
      globalState.telemetry.sendEvent('error:jin10Service', { error: err });
      console.log("🚀 ~ 金十快讯 ws 错误：Jin10FlushService ~ ws.addEventListener ~ err:", err);
    });

    ws.addEventListener('close', () => {
      console.log('金十快讯 ws 关闭');
      if (!this.isDone) {
        this.ws = void 0;
        this.reconnectTimer = setTimeout(() => { this.reconnectTimer = undefined; if (!this.isDone) this.init(); }, 10000);
      }
    });
  }
  destroy() {
    console.log('销毁 金十 快讯服务');
    this.isDone = true;
    this.tokenChanges.dispose();
    this.historyRequest?.abort();
    this.heartbeatTimer && clearInterval(this.heartbeatTimer);
    this.reconnectTimer && clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }
  pause() { }
  private sendHeartbeat() {
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return false;
      }
      this.ws.send('');
    }, 10000);
  }
  /**
   * 是否广告
   * @param content
   */
  private isAD(content: string) {
    return /^<a.*?>\s*<img.*?\/><\/a>$/.test(content);
  }
  private processData(bf: Buffer) {
    const type = bf.readUInt16LE();
    const dataLen = bf.readUInt16LE(2);
    if (type === MSG_NEWS_FLASH) {
      const data = JSON.parse(bf.toString('utf-8', 4, 4 + dataLen));
      console.log('金十快讯: ', data);
      const { type, time, id, action, channel } = data;
      if (
        action !== 1 ||
        !(channel.includes(1) || channel.includes(5)) ||
        this.isAD(data.data.content) ||
        !this.rememberId(String(id))
      )
        return;
      // console.log('data: ', data);
      // if (!important) return; // 去掉判断显示更多的内容

      const contentSuffix = `（https://flash.jin10.com/detail/${id}）\r\n[金十快讯 - ${time}]`;

      if (type === 0) {
        const content = this.formatContent(data.data.content);
        content &&
          this.print(`${content}${contentSuffix}`, {
            type: 'jin10',
            data,
            time: new Date(data.time).getTime(),
          });
      }
      if (type === 1) {
        const { country, time_period, name, actual, unit } = data.data;
        this.print(`${country}${time_period}${name}:${actual}${unit}${contentSuffix}`, {
          type: 'jin10',
          data,
          time: new Date(data.time).getTime(),
        });
      }
    }
  }

  private formatContent(content: string) {
    let result = content.replace(/<br\/>/gi, '\r\n　　').replace(/(<([^>]+)>)/gi, '');
    if (result[0] === '【') {
      result = result.replace('】', '】\r\n　　');
    } else {
      result = '　　' + result;
    }
    return result;
  }

  private getRemarkLink(remark: any[] = []) {
    for (let index = 0; index < remark.length; index++) {
      const element = remark[index];
      if (element.type === 'link') {
        return element.link;
      }
    }
    return null;
  }
}
