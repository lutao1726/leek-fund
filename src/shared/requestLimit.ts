/** Preserve FIFO within each priority across overlapping refreshes. */
export function requestLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Invalid concurrency limit');
  const waiting: { start: () => void; priority: number }[] = [];
  let active = 0;
  return async function run<T>(request: () => Promise<T>, signal?: AbortSignal, priority = 0): Promise<T> {
    const cancelled = () => Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    if (signal?.aborted) throw cancelled();
    if (active < limit) active++;
    else await new Promise<void>((resolve, reject) => {
      const entry = { priority, start: () => {
        signal?.removeEventListener('abort', abort);
        resolve();
      } };
      const abort = () => {
        const index = waiting.indexOf(entry);
        if (index >= 0) waiting.splice(index, 1);
        reject(cancelled());
      };
      signal?.addEventListener('abort', abort, { once: true });
      const index = waiting.findIndex(item => item.priority < priority);
      waiting.splice(index < 0 ? waiting.length : index, 0, entry);
    });
    try {
      if (signal?.aborted) throw cancelled();
      return await request();
    } finally {
      const next = waiting.shift();
      if (next) next.start();
      else active--;
    }
  };
}

/** Share queued and active work only. A different context starts a fresh request. */
export function sharePending<T>() {
  const pending = new Map<string, { task: Promise<T>; context: unknown }>();
  return (key: string, request: () => Promise<T>, context?: unknown): Promise<T> => {
    const current = pending.get(key);
    if (current && current.context === context) return current.task;
    const task = request().finally(() => {
      if (pending.get(key)?.task === task) pending.delete(key);
    });
    pending.set(key, { task, context });
    return task;
  };
}

/** Retry one transient read. Rate limits defer subsequent reads until the provider allows them. */
export function resilientRead(provider: string) {
  let blockedUntil = 0;
  return async function read<T>(request: () => Promise<T>, wanted: () => boolean): Promise<T | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!wanted()) return;
      if (Date.now() < blockedUntil) throw Object.assign(new Error('Rate limited'), { response: { status: 429 } });
      try {
        return await request();
      } catch (error: any) {
        const status = Number(error?.response?.status);
        const timeout = ['ECONNABORTED', 'ETIMEDOUT'].includes(error?.code);
        if (status === 429) {
          const hint = error.response.headers?.['retry-after'];
          const delay = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - Date.now() || 60000;
          blockedUntil = Math.max(blockedUntil, Date.now() + Math.max(1000, delay));
        }
        if (attempt || (!timeout && !(status >= 500 && status < 600))) {
        // 仅记录来源与状态，不含 URL/凭据；保持纯模块零依赖，便于被各回归脚本直接加载。
        console.warn(provider + ' read failed: ' + (status || (timeout ? 'timeout' : 'transport')));
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, timeout ? 500 : 1000));
      }
    }
  };
}
