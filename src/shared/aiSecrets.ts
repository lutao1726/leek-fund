import { parseAiKeys } from './aiKeys';

// 进程内缓存：由 service/aiSecretStore 在激活时从 SecretStorage 载入。
// 未载入（undefined）时回退到旧版设置值，兼容未初始化的测试与旧配置。
let cachedAiKeys: string[] | undefined;
let cachedXueqiuCookie: string | undefined;

export function setCachedAiKeys(value: unknown) {
  cachedAiKeys = Array.isArray(value)
    ? [...new Set(value.filter((key): key is string => typeof key === 'string').map(key => key.trim()).filter(Boolean))]
    : parseAiKeys(value);
}

export function getAiApiKeys(legacyValue?: unknown): string[] {
  return cachedAiKeys !== undefined ? [...cachedAiKeys] : parseAiKeys(legacyValue);
}

export function setCachedXueqiuCookie(value: unknown) {
  cachedXueqiuCookie = String(value ?? '').trim();
}

export function getXueqiuCookie(legacyValue?: unknown): string {
  return cachedXueqiuCookie !== undefined ? cachedXueqiuCookie : String(legacyValue ?? '').trim();
}

/** 仅测试用：恢复未初始化状态。 */
export function resetSecretCacheForTests() {
  cachedAiKeys = undefined;
  cachedXueqiuCookie = undefined;
}
