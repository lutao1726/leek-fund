export interface PollerTimers {
  setTimeout: (handler: () => void, ms: number) => any;
  clearTimeout: (handle: any) => void;
}

export interface PollerOptions {
  intervalMs: number;
  /** 执行一轮任务；抛错会被捕获并交给 onError，不会中断后续调度。 */
  run: () => Promise<void> | void;
  /** 本轮结束后计算下一轮延迟；默认使用 intervalMs（由 reschedule 更新）。 */
  nextDelay?: (intervalMs: number) => number;
  onError?: (error: unknown) => void;
  /** 可注入的定时器（测试用）。 */
  timers?: PollerTimers;
}

export interface Poller {
  /** 启动循环（重复调用无效）。 */
  start(): void;
  /** 停止并清除待触发的定时器；可再次 start。 */
  stop(): void;
  /** 更新基础间隔并重排下一轮（清除当前待触发定时器）。 */
  reschedule(intervalMs: number): void;
  /** 是否处于运行状态。 */
  readonly running: boolean;
  /** 已调度的代数；每次 start/stop/reschedule 自增，用于丢弃迟到回调。 */
  readonly generation: number;
}

const defaultTimers: PollerTimers = {
  setTimeout: (handler, ms) => setTimeout(handler, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

/**
 * 统一的递归轮询调度器：串行执行（上一轮结束才排下一轮）、按代数丢弃迟到回调、
 * 支持动态间隔（交易时段退避）与停止/重排。替代散落的 setTimeout 递归与 setInterval。
 */
export function createPoller(options: PollerOptions): Poller {
  const timers = options.timers || defaultTimers;
  let interval = options.intervalMs;
  let generation = 0;
  let timer: any;
  let active = false;
  let inFlight = false;

  const clear = () => {
    if (timer !== undefined) {
      timers.clearTimeout(timer);
      timer = undefined;
    }
  };

  const schedule = (delay: number, myGeneration: number) => {
    clear();
    timer = timers.setTimeout(() => {
      timer = undefined;
      void tick(myGeneration);
    }, Math.max(0, delay));
  };

  const tick = async (myGeneration: number) => {
    if (!active || myGeneration !== generation) return;
    inFlight = true;
    try {
      await options.run();
    } catch (error) {
      try { options.onError?.(error); } catch { /* 观察者异常不影响调度 */ }
    } finally {
      inFlight = false;
      if (active && myGeneration === generation) {
        const delay = options.nextDelay ? options.nextDelay(interval) : interval;
        schedule(delay, myGeneration);
      }
    }
  };

  return {
    start() {
      if (active) return;
      active = true;
      const myGeneration = ++generation;
      schedule(interval, myGeneration);
    },
    stop() {
      active = false;
      generation++;
      clear();
    },
    reschedule(nextIntervalMs: number) {
      interval = nextIntervalMs;
      if (!active) return;
      // 若一轮正在执行，让它结束后按新间隔排下一轮；否则立即重排待触发的定时器。
      if (!inFlight) {
        const myGeneration = ++generation;
        schedule(interval, myGeneration);
      }
    },
    get running() { return active; },
    get generation() { return generation; },
  };
}
