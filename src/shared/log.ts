export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

function configuredLevel(): LogLevel {
  const raw = (typeof process !== 'undefined' && process.env ? process.env.LEEK_LOG_LEVEL : '')?.toLowerCase();
  return raw && raw in LEVEL_ORDER ? (raw as LogLevel) : 'info';
}

function enabled(level: LogLevel): boolean {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[configuredLevel()];
}

/**
 * 日志脱敏：查询参数 / JSON 字段 / Bearer 头里的令牌、Cookie、密钥一律替换为 ***。
 * 只做字符串级替换，不深度遍历对象（避免把大对象或循环引用带进日志）。
 */
export function redactSensitive(text: string): string {
  return String(text ?? '')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/\b(access_token|token|api[_-]?key|apikey|cookie|secret|password|sign|key)=([^&\s"'#]+)/gi, '$1=***')
    .replace(/("?(?:access_token|token|api[_-]?key|apikey|cookie|secret|password|sign|key)"?\s*:\s*"?)([^"',\s}]+)/gi, '$1***')
    ;
}

function safeValue(value: unknown): unknown {
  if (typeof value === 'string') return redactSensitive(value);
  if (value instanceof Error || Object.prototype.toString.call(value) === '[object Error]') {
    return redactSensitive((value as Error).message);
  }
  return value;
}

function log(level: LogLevel, ...msg: any[]) {
  if (level === 'silent' || !enabled(level)) return;
  const date = new Date();
  const line = ` 🚀 「LeekFund」${date.toLocaleDateString()} ${date.toLocaleTimeString()} [${level}] `;
  const safe = msg.map(safeValue);
  if (level === 'error') console.error(line, ...safe);
  else if (level === 'warn') console.warn(line, ...safe);
  else console.log(line, ...safe);
}

const Log = {
  info: (...rest: any[]) => log('info', ...rest),
  warn: (...rest: any[]) => log('warn', ...rest),
  error: (...rest: any[]) => log('error', ...rest),
  debug: (...rest: any[]) => log('debug', ...rest),
  log,
  redactSensitive,
};

export default Log;
