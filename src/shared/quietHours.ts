export const noticeLog: { record?: (code: string, text: string, type: 'price' | 'research', pending: boolean) => void } = {};

export interface QuietHours {
  enabled: boolean;
  start: string;
  end: string;
  types: string[];
  codes: string[];
}
export const defaultQuiet: QuietHours = { enabled: false, start: '22:00', end: '08:00', types: ['price', 'research'], codes: [] };

export function validQuiet(value: any): value is QuietHours {
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return typeof value?.enabled === 'boolean' && [value.start, value.end].every(v => typeof v === 'string' && clock.test(v)) &&
    Array.isArray(value.types) && value.types.length > 0 && value.types.length <= 2 &&
    value.types.every((type: unknown) => type === 'price' || type === 'research') &&
    Array.isArray(value.codes) && value.codes.length <= 500 &&
    value.codes.every((code: unknown) => typeof code === 'string' && /^[a-z0-9_.-]{1,48}$/i.test(code));
}

export function muted(settings: unknown, type: 'price' | 'research', code: string, now = Date.now()) {
  if (!validQuiet(settings) || !settings.enabled || !settings.types.includes(type)) return false;
  if (settings.codes.length && !settings.codes.some(item => item.toLowerCase() === code.toLowerCase())) return false;
  const time = new Date(now + 28800000).toISOString().slice(11, 16);
  return settings.start < settings.end ? time >= settings.start && time < settings.end : time >= settings.start || time < settings.end;
}
