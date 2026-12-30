import axios, { AxiosRequestConfig, AxiosResponse } from 'axios';
import { requestLimit, resilientRead } from './requestLimit';

export interface HttpProviderConfig {
  name: string;
  /** 同一 provider 的最大并发数（默认 4）。 */
  concurrency?: number;
  /** 默认超时毫秒数（默认 15000）。 */
  timeoutMs?: number;
  /** 超时或 5xx 时是否自动重试一次（默认 true；429 始终遵守 Retry-After）。 */
  retry?: boolean;
}

export interface HttpRequestConfig extends AxiosRequestConfig {
  /** 未注册的 provider 按默认配置处理，便于渐进迁移。 */
  provider?: string;
  /** 重试/等待限流后再次检查是否仍需要发出请求。 */
  wanted?: () => boolean;
  /** 单次请求覆盖是否自动重试（例如登录、Webhook 等不可重复提交的写操作传 false）。 */
  retry?: boolean;
}

interface ProviderRuntime {
  name: string;
  timeoutMs: number;
  retry: boolean;
  limit: ReturnType<typeof requestLimit>;
  read: ReturnType<typeof resilientRead>;
}

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_CONCURRENCY = 4;
const providers = new Map<string, ProviderRuntime>();

function runtimeFor(name: string, defaults?: HttpProviderConfig): ProviderRuntime {
  let runtime = providers.get(name);
  if (!runtime) {
    const concurrency = defaults?.concurrency && Number.isInteger(defaults.concurrency) && defaults.concurrency > 0 ? defaults.concurrency : DEFAULT_CONCURRENCY;
    runtime = {
      name,
      timeoutMs: defaults?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      retry: defaults?.retry !== false,
      limit: requestLimit(concurrency),
      read: resilientRead(name),
    };
    providers.set(name, runtime);
  }
  return runtime;
}

/** 注册或覆盖一个数据源 provider 的默认策略（幂等）。 */
export function registerHttpProvider(config: HttpProviderConfig): void {
  if (!config?.name) throw new Error('HTTP provider 需要名称');
  providers.delete(config.name);
  runtimeFor(config.name, config);
}

/** 仅测试使用：恢复未注册状态。 */
export function resetHttpProvidersForTests(): void {
  providers.clear();
}

/**
 * 统一 HTTP 出口：
 * - 每个 provider 独立的并发闸门（FIFO 优先级由 requestLimit 保证）；
 * - 超时 / 5xx 自动重试一次；429 遵守 Retry-After 并延后该 provider 的后续读取；
 * - 默认超时与 no-retry 语义集中管理；调用方仍可显式覆盖 timeout。
 * - 不吞错：失败会原样抛出，调用方继续保留自己的降级/缓存逻辑。
 */
export async function httpRequest<T = any>(config: HttpRequestConfig): Promise<AxiosResponse<T>> {
  const { provider, wanted, retry, signal, ...axiosConfig } = config;
  const abortSignal = signal as AbortSignal | undefined;
  const runtime = runtimeFor(provider || 'default');
  const allowRetry = retry === undefined ? runtime.retry : retry && runtime.retry;
  const timeout = axiosConfig.timeout ?? runtime.timeoutMs;
  const send = () => axios.request<T>({ ...axiosConfig, timeout, signal: abortSignal });
  return runtime.limit(async () => {
    if (wanted && !wanted()) throw Object.assign(new Error('请求已过期'), { code: 'ERR_OBSOLETE' });
    if (!allowRetry) return send();
    let response: AxiosResponse<T> | undefined;
    await runtime.read(async () => {
      response = await send();
    }, () => !wanted || wanted());
    if (!response) throw Object.assign(new Error('请求已过期'), { code: 'ERR_OBSOLETE' });
    return response;
  }, abortSignal);
}

export function httpGet<T = any>(url: string, config: HttpRequestConfig = {}): Promise<AxiosResponse<T>> {
  return httpRequest<T>({ ...config, url, method: 'GET' });
}

export function httpPost<T = any>(url: string, data?: unknown, config: HttpRequestConfig = {}): Promise<AxiosResponse<T>> {
  return httpRequest<T>({ ...config, url, data, method: 'POST' });
}
