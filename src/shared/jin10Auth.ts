import globalState from '../globalState';

export const JIN10_TOKEN_KEY = 'leek-fund.jin10.mcpToken';

export async function getJin10Token() {
  return globalState.context.secrets.get(JIN10_TOKEN_KEY);
}

export async function jin10AccountStatus() {
  return { configured: !!(await getJin10Token()) };
}

export function readJin10Token(value: unknown) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (!token || token.length > 4096 || !/^[!-~]+$/.test(token)) {
    throw new Error('请输入金十开放平台的 MCP Token');
  }
  return token;
}

export async function saveJin10Token(token: string) {
  try {
    await globalState.context.secrets.store(JIN10_TOKEN_KEY, token);
  } catch {
    throw new Error('金十 Token 保存失败，请检查编辑器安全存储');
  }
}

export async function clearJin10Token() {
  try {
    await globalState.context.secrets.delete(JIN10_TOKEN_KEY);
  } catch {
    throw new Error('金十 Token 清除失败，请重试');
  }
}
