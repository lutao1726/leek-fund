export interface DailyHistorySnapshot {
  rows: string[][];
  adjustment: 'forward' | 'ordinary' | 'unknown';
  notes: string[];
  partial: boolean;
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const MAX_CHARACTERS = 512 * 1024;
const MAX_ROWS = 5000;
function numeric(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !DECIMAL.test(value.trim()))) return;
  const result = Number(value);
  return Number.isFinite(result) ? result : undefined;
}
function date(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
function decode(raw: unknown): any {
  if (typeof raw !== 'string') return raw;
  if (raw.length > MAX_CHARACTERS) return;
  const text = raw.trim();
  const callback = text.match(/^[\w.$]+\s*\(([\s\S]*)\)\s*;?$/);
  const assignment = text.match(/^[\w.$]+\s*=\s*([\s\S]*?)\s*;?$/);
  try { return JSON.parse(callback?.[1] ?? assignment?.[1] ?? text); }
  catch { return; }
}

/** Validate provider envelopes and rows before they become model or chart evidence. */
export function decodeDailyHistory(raw: unknown, code: string, options: { through?: string } = {}): DailyHistorySnapshot {
  const result: DailyHistorySnapshot = { rows: [], adjustment: 'unknown', notes: [], partial: false };
  const unavailable = () => { result.notes.push('历史日线响应的格式、状态或股票身份无法核对，未作为价格证据。'); return result; };
  const parsed = decode(raw);
  let rows: unknown;
  let unidentified = false;
  if (Array.isArray(parsed)) {
    const expected = /^(?:sh|sz|bj)\d{6}$/i.test(code) ? 'cn_' + code.slice(2) : undefined;
    const matching = expected ? parsed.filter(entry => entry?.code === expected) : [];
    const selected = matching.length === 1 ? matching[0] : !matching.length && parsed.length === 1 &&
      (!code || parsed[0]?.code === undefined) ? parsed[0] : undefined;
    if (!selected || selected.status !== 0 || !Array.isArray(selected.hq)) return unavailable();
    unidentified = selected.code === undefined;
    // Sohu: date/open/close/change/change%/low/high/volume/amount/turnover.
    rows = selected.hq.map((row: unknown) => Array.isArray(row) ? [row[0], row[1], row[2], row[6], row[5], row[7]] : row);
  } else {
    if (!parsed || (parsed.code !== undefined && parsed.code !== 0) || !parsed.data ||
      !Object.prototype.hasOwnProperty.call(parsed.data, code)) return unavailable();
    const data = parsed.data[code];
    if (Array.isArray(data?.qfqday)) { rows = data.qfqday; result.adjustment = 'forward'; }
    else if (data?.qfqday === undefined && Array.isArray(data?.day)) { rows = data.day; result.adjustment = 'ordinary'; }
    else return unavailable();
  }
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || (options.through !== undefined && !date(options.through))) return unavailable();
  const entries = new Map<string, { row: string[]; volumes: Set<string> }>();
  const conflicts = new Set<string>();
  let invalid = 0, future = 0, duplicates = 0, volumeConflicts = 0, missingVolumes = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || !date(row[0])) { invalid++; continue; }
    if (options.through && row[0] > options.through) { future++; continue; }
    const [open, close, high, low] = row.slice(1, 5).map(numeric);
    if (open === undefined || close === undefined || high === undefined || low === undefined ||
      open <= 0 || close <= 0 || high <= 0 || low <= 0 || high < Math.max(open, close) || low > Math.min(open, close) || low > high) {
      invalid++; continue;
    }
    const amount = numeric(row[5]);
    const volume = amount !== undefined && amount >= 0 ? String(amount) : '';
    const normalized = [row[0], String(open), String(close), String(high), String(low), volume];
    const previous = entries.get(row[0]);
    if (!previous) entries.set(row[0], { row: normalized, volumes: new Set([volume]) });
    else if (previous.row.slice(1, 5).join(',') !== normalized.slice(1, 5).join(',')) conflicts.add(row[0]);
    else { duplicates++; previous.volumes.add(volume); }
  }
  result.rows = Array.from(entries.values()).filter(entry => !conflicts.has(entry.row[0])).map(entry => {
    if (entry.volumes.size > 1) { entry.row[5] = ''; volumeConflicts++; }
    if (entry.row[5] === '') missingVolumes++;
    return entry.row;
  }).sort((left, right) => left[0].localeCompare(right[0]));
  if (invalid) result.notes.push(`${invalid} 条日期、价格格式或 OHLC 范围无效的记录已排除。`);
  if (future) result.notes.push(`${future} 条晚于采集日期上限的记录已排除；同日日线不表示市场已经收盘。`);
  if (duplicates) result.notes.push(`${duplicates} 条同日同价的重复记录已合并。`);
  if (conflicts.size) result.notes.push(`${conflicts.size} 个日期存在冲突价格，已整日排除，未任选一条。`);
  if (volumeConflicts) result.notes.push(`${volumeConflicts} 个日期存在成交量冲突，保留价格并将成交量留空。`);
  if (missingVolumes) result.notes.push(`${missingVolumes} 条日线缺少可信成交量，未以零补齐。`);
  if (unidentified) result.notes.push('响应未提供股票编号，沿用单标的请求身份，未独立核对响应身份。');
  result.partial = !!(invalid || future || conflicts.size || missingVolumes || unidentified);
  result.notes.push(result.adjustment === 'forward' ? '供应商使用 qfqday 前复权标记；复权因子与成交量单位未独立核验。' :
    result.adjustment === 'ordinary' ? '使用供应商普通日线 day，未标为前复权；成交量单位未独立核验。' :
      '来源未提供可核对的复权标识；复权基准与成交量单位未独立核验。');
  return result;
}

export function parseDailyHistory(raw: unknown, code: string): string[][] {
  return decodeDailyHistory(raw, code).rows;
}
