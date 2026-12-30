import OpenAI from 'openai';
import { requestWithAiKeys } from '../shared/aiKeys';
import { validateAiBaseUrl } from '../shared/aiEndpoint';
import { getAiApiKeys } from '../shared/aiSecrets';

export interface AiConfigLike {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

/** 一次请求所冻结的连接信息：密钥只留在内存，不写日志、不进历史。 */
export interface AiConnection {
  keys: string[];
  baseUrl: string;
  model: string;
}

export interface AiChatRequest {
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  /** 不传则使用连接上的默认模型（研究任务可逐任务覆盖）。 */
  model?: string;
  temperature?: number;
  maxTokens: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * 所有非流式 AI 调用的统一入口：
 * - 校验配置完整性、Base URL（HTTPS / 本机 HTTP）与模型名；
 * - 复用多 Key 轮换与「失败换 Key」策略（最多 4 次尝试）；
 * - 统一 maxRetries=0（不静默重复扣费）、默认超时与参数校验。
 */
export function resolveAiConnection(config: AiConfigLike | undefined): AiConnection {
  const keys = getAiApiKeys(config?.apiKey);
  const model = typeof config?.model === 'string' ? config.model.trim() : '';
  if (!keys.length || !config?.baseUrl?.trim() || !model) {
    throw new Error('请先在 AI 配置中填写 API Key、Base URL 和模型');
  }
  const endpoint = validateAiBaseUrl(config.baseUrl);
  if (!endpoint.ok) throw new Error(endpoint.reason);
  return { keys, baseUrl: endpoint.baseUrl, model };
}

export async function completeAiChat(
  connection: AiConnection,
  request: AiChatRequest
): Promise<OpenAI.Chat.Completions.ChatCompletion> {
  const { keys, baseUrl } = connection;
  if (!keys.length) throw new Error('请先在 AI 配置中填写 API Key、Base URL 和模型');
  const timeout = request.timeoutMs ?? 120000;
  return requestWithAiKeys(
    keys,
    apiKey =>
      new OpenAI({ apiKey, baseURL: baseUrl, timeout, maxRetries: 0 }).chat.completions.create(
        {
          model: request.model || connection.model,
          messages: request.messages,
          temperature: request.temperature ?? 0.2,
          max_tokens: request.maxTokens,
        },
        { signal: request.signal }
      ),
    request.signal
  );
}
