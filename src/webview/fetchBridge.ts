import axios, { AxiosRequestConfig } from 'axios';
import { sanitizeBridgeRequest } from '../shared/fetchPolicy';

export class FetchBridge {
  private pending = new Map<string, AbortController>();
  private disposed = false;
  constructor(private send: (data: object) => void) {}

  async request(input: AxiosRequestConfig & { sessionId: string }) {
    const { sessionId, ...options } = input || ({} as AxiosRequestConfig & { sessionId: string });
    if (this.disposed || typeof sessionId !== 'string' || this.pending.has(sessionId)) return;
    if (this.pending.size >= 32) {
      this.send({ sessionId, success: false, response: { message: '请求过多，请稍后重试' } });
      return;
    }
    const safe = sanitizeBridgeRequest(options);
    if (!safe) {
      this.send({ sessionId, success: false, response: { message: '请求地址或参数不在允许范围内' } });
      return;
    }
    const source = new AbortController();
    this.pending.set(sessionId, source);
    try {
      const timeout = Math.min(30000, Math.max(1000, Number(options.timeout) || 15000));
      const response = await axios({ ...(safe as AxiosRequestConfig), timeout, signal: source.signal });
      if (!this.disposed && this.pending.get(sessionId) === source) {
        const { data, status, statusText, headers } = response;
        this.send({ sessionId, success: true, response: { data, status, statusText, headers } });
      }
    } catch (error) {
      if (!this.disposed && this.pending.get(sessionId) === source) {
        this.send({ sessionId, success: false, response: { message: (error as Error).message } });
      }
    } finally {
      if (this.pending.get(sessionId) === source) this.pending.delete(sessionId);
    }
  }

  cancel(id: string) {
    const source = this.pending.get(id);
    this.pending.delete(id);
    source?.abort();
  }

  dispose() {
    this.disposed = true;
    for (const id of this.pending.keys()) this.cancel(id);
  }
}
