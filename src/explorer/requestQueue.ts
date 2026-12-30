/**
 * 自选行情请求队列（从 StockService.getData 抽出的串行 + 版本控制逻辑）：
 * - 任务严格串行执行（前一个完成后才开始下一个）；
 * - 仅当"最新一次提交"的 key 与当前 key 相同且仍在进行中时复用同一个 Promise（请求合并）；
 * - 每次提交递增 version，排队中的旧任务可通过 isCurrent(version) 判断自己是否已被取代；
 * - 任务失败不会阻塞后续任务；已结束的请求会从 pending 中清理。
 */
export class LatestRequestQueue<T> {
  private queue: Promise<unknown> = Promise.resolve();
  private pending = new Map<string, Promise<T>>();
  private version = 0;
  private lastKey = '';

  /** 当前最新提交的版本号（0 表示尚未提交）。 */
  get currentVersion(): number {
    return this.version;
  }

  /** 该版本是否仍是最新提交（未被后续提交取代）。 */
  isCurrent(version: number): boolean {
    return version === this.version;
  }

  submit(key: string, task: (version: number) => Promise<T>): Promise<T> {
    const existing = this.pending.get(key);
    if (existing && key === this.lastKey) return existing;
    this.lastKey = key;
    const version = ++this.version;
    const request = this.queue.catch(() => {}).then(() => task(version));
    this.queue = request;
    this.pending.set(key, request);
    request.finally(() => { if (this.pending.get(key) === request) this.pending.delete(key); }).catch(() => {});
    return request;
  }
}
