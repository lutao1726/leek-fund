import { ExtensionContext, workspace } from 'vscode';
import { parseAiKeys } from '../shared/aiKeys';
import { setCachedAiKeys, setCachedXueqiuCookie } from '../shared/aiSecrets';

export const AI_KEYS_SECRET = 'leek-fund.aiConfig.apiKey';
export const XUEQIU_COOKIE_SECRET = 'leek-fund.xueqiuCookie';

let store: ExtensionContext | undefined;

function legacyAiKeys(): string[] {
  const ai = workspace.getConfiguration('leek-fund', null).get<any>('aiConfig');
  return parseAiKeys(ai?.apiKey);
}

function legacyXueqiuCookie(): string {
  return String(workspace.getConfiguration('leek-fund', null).get('xueqiuCookie', '') || '').trim();
}

/**
 * 激活时调用：把旧的明文设置迁移到 SecretStorage，并载入内存缓存。
 * 任一步失败都保留旧设置回退，不阻塞扩展启动。
 */
export async function initializeAiSecrets(context: ExtensionContext): Promise<void> {
  store = context;
  const config = workspace.getConfiguration('leek-fund', null);
  try {
    let stored = parseAiKeys(await context.secrets.get(AI_KEYS_SECRET)).join(',');
    const legacy = legacyAiKeys();
    if (!stored && legacy.length) {
      stored = legacy.join(',');
      await context.secrets.store(AI_KEYS_SECRET, stored);
      const ai = config.get<any>('aiConfig');
      if (ai && typeof ai === 'object') await config.update('aiConfig', { ...ai, apiKey: '' }, true);
    }
    setCachedAiKeys(stored);
  } catch { /* 保留设置回退 */ }
  try {
    let stored = String((await context.secrets.get(XUEQIU_COOKIE_SECRET)) || '').trim();
    const legacy = legacyXueqiuCookie();
    if (!stored && legacy) {
      stored = legacy;
      await context.secrets.store(XUEQIU_COOKIE_SECRET, stored);
      await config.update('xueqiuCookie', '', true);
    }
    setCachedXueqiuCookie(stored);
  } catch { /* 保留设置回退 */ }
  context.subscriptions.push(
    context.secrets.onDidChange(async (event) => {
      try {
        if (event.key === AI_KEYS_SECRET) setCachedAiKeys((await context.secrets.get(AI_KEYS_SECRET)) || '');
        if (event.key === XUEQIU_COOKIE_SECRET) setCachedXueqiuCookie((await context.secrets.get(XUEQIU_COOKIE_SECRET)) || '');
      } catch { /* 读取失败时保留当前缓存 */ }
    })
  );
}

/** 保存 AI 密钥；空值表示清除。未初始化（如单测）时由调用方保留旧设置路径。 */
export async function saveAiApiKeys(value: unknown): Promise<boolean> {
  if (!store) return false;
  const keys = parseAiKeys(value);
  if (keys.length) await store.secrets.store(AI_KEYS_SECRET, keys.join(','));
  else await store.secrets.delete(AI_KEYS_SECRET);
  setCachedAiKeys(keys);
  return true;
}

export async function saveXueqiuCookie(value: unknown): Promise<void> {
  const cookie = String(value ?? '').trim();
  if (store) {
    if (cookie) await store.secrets.store(XUEQIU_COOKIE_SECRET, cookie);
    else await store.secrets.delete(XUEQIU_COOKIE_SECRET);
  }
  setCachedXueqiuCookie(cookie);
}
