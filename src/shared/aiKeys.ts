export function parseAiKeys(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return [...new Set(value.split(',').map(key => key.trim()).filter(Boolean))];
}

const maxAttempts = 4;

export async function requestWithAiKeys<T>(
  keys: readonly string[],
  request: (key: string) => PromiseLike<T>,
  signal?: AbortSignal,
): Promise<T> {
  const remaining = [...keys];
  const attempts = Math.min(maxAttempts, remaining.length);
  if (!attempts) throw new Error('请配置 API Key');

  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    const index = Math.floor(Math.random() * remaining.length);
    const [key] = remaining.splice(index, 1);
    try {
      return await request(key);
    } catch (error) {
      if (signal?.aborted || attempt === attempts) throw error;
    }
  }
}
