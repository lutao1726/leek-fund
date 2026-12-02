import type { ResearchSource, StockEvidence } from './research';

export interface ResearchHistoryPoint {
  date: string;
  close: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  average5?: number;
  average20?: number;
  average60?: number;
}
export interface ResearchHistoryIssues {
  invalidRows: number;
  futureRows: number;
  invalidOHLC: number;
  duplicateRows: number;
  conflictDates: number;
  volumeConflictDates: number;
  missingVolumes: number;
}
export interface ResearchHistory {
  rows: ResearchHistoryPoint[];
  source?: Omit<ResearchSource, 'content'>;
  notes: string[];
  asOf?: string;
  cutoffDate?: string;
  issues: ResearchHistoryIssues;
}

const MAX_CHARACTERS = 512 * 1024;
const MAX_ROWS = 5000;
const HEADER = '日期,开盘,收盘,最高,最低';
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function number(value: string | undefined): number | undefined {
  if (typeof value !== 'string' || !DECIMAL.test(value.trim())) return undefined;
  const result = Number(value);
  return Number.isFinite(result) ? result : undefined;
}
function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** The source supplies daily calendar labels, not instants or a certification of market close. */
function captureDay(value: string): string | undefined {
  if (typeof value !== 'string' || value.length > 64 || !/^\d{4}-\d{2}-\d{2}T/.test(value) ||
    !/(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !validDate(value.slice(0, 10))) return undefined;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return undefined;
  const date = new Date(time + 8 * 3600000).toISOString().slice(0, 10);
  return validDate(date) ? date : undefined;
}

function metadata(source: ResearchSource): Omit<ResearchSource, 'content'> {
  const { content, ...result } = source;
  return result;
}

/** Reads the immutable evidence CSV. Never fetches data or fills missing dates/volumes. */
export function buildResearchHistory(evidence: StockEvidence): ResearchHistory {
  const notes = [
    '展示原研究保存的日线；均线按连续有效记录计算，不补齐停牌或缺失交易日。',
    '未来日期按采集时刻的北京时间日期过滤；该日期上限不代表港美股等市场已经收盘，同日日线也可能尚未完成。',
    '价格及成交量沿用供应商口径，复权基准及成交量单位未独立核验。',
  ];
  const issues: ResearchHistoryIssues = { invalidRows: 0, futureRows: 0, invalidOHLC: 0, duplicateRows: 0,
    conflictDates: 0, volumeConflictDates: 0, missingVolumes: 0 };
  const result: ResearchHistory = { rows: [], notes, issues };
  const candidates = (Array.isArray(evidence.sources) ? evidence.sources : []).filter(source => source?.status === 'available' &&
    (source.kind === 'price_history' || (source.id === 'S2' && !source.kind)));
  if (candidates.length !== 1) {
    notes.push(candidates.length ? '存在多份可用历史来源，无法确定唯一日线，暂不绘图。' : '没有可用的历史日线来源。');
    return result;
  }
  const source = candidates[0];
  result.source = metadata(source);
  result.cutoffDate = captureDay(evidence.capturedAt);
  if (!result.cutoffDate) { notes.push('证据采集时间缺失或无效，无法核对日期上限，暂不展示日线。'); return result; }
  if (typeof source.content !== 'string' || !source.content.trim()) { notes.push('保存的历史日线为空。'); return result; }
  if (source.content.length > MAX_CHARACTERS) { notes.push('保存的日线超过可解析大小，暂不展示，原始证据仍保留。'); return result; }
  const lines = source.content.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const header = lines[0].trim();
  if (header !== HEADER && header !== HEADER + ',成交量') {
    notes.push('保存的日线列名无法识别，暂不按未知列顺序计算。'); return result;
  }
  if (lines.length - 1 > MAX_ROWS) { notes.push('保存的日线记录过多，暂不展示，原始证据仍保留。'); return result; }
  const entries = new Map<string, { point: ResearchHistoryPoint; prices: string; volumes: Set<string> }>();
  const conflicts = new Set<string>();
  const token = (value: string | undefined) => number(value) ?? (value?.trim() || 'missing');
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const fields = line.split(',').map(field => field.trim());
    const date = fields[0];
    if (fields.length > (header === HEADER ? 5 : 6) || !validDate(date)) { issues.invalidRows++; continue; }
    if (date > result.cutoffDate) { issues.futureRows++; continue; }
    const close = number(fields[2]);
    if (close === undefined || close <= 0) { issues.invalidRows++; continue; }
    const open = number(fields[1]), high = number(fields[3]), low = number(fields[4]);
    const validOHLC = open !== undefined && high !== undefined && low !== undefined && open > 0 && high > 0 && low > 0 &&
      high >= Math.max(open, close) && low <= Math.min(open, close) && high >= low;
    const rawVolume = header === HEADER ? undefined : number(fields[5]);
    const volume = rawVolume !== undefined && rawVolume >= 0 ? rawVolume : undefined;
    const point: ResearchHistoryPoint = { date, close, ...(validOHLC ? { open, high, low } : {}), ...(volume !== undefined ? { volume } : {}) };
    if (!validOHLC) issues.invalidOHLC++;
    const prices = JSON.stringify([close, token(fields[1]), token(fields[3]), token(fields[4])]);
    const volumeKey = volume === undefined ? 'missing' : String(volume);
    const previous = entries.get(date);
    if (!previous) { entries.set(date, { point, prices, volumes: new Set([volumeKey]) }); continue; }
    if (previous.prices !== prices) { conflicts.add(date); continue; }
    if (previous.volumes.has(volumeKey)) issues.duplicateRows++;
    previous.volumes.add(volumeKey);
  }
  issues.conflictDates = conflicts.size;
  result.rows = Array.from(entries.values()).filter(entry => !conflicts.has(entry.point.date)).map(entry => {
    if (entry.volumes.size > 1) { delete entry.point.volume; issues.volumeConflictDates++; }
    if (entry.point.volume === undefined) issues.missingVolumes++;
    return entry.point;
  }).sort((a, b) => a.date.localeCompare(b.date));
  // Compute before selecting a display window. Preserve normal sum/period semantics;
  // the incremental mean is only needed when the positive-price sum overflows.
  for (let index = 0; index < result.rows.length; index++) {
    for (const [period, key] of [[5, 'average5'], [20, 'average20'], [60, 'average60']] as const) {
      if (index + 1 < period) continue;
      const window = result.rows.slice(index + 1 - period, index + 1);
      const sum = window.reduce((total, point) => total + point.close, 0);
      const average = Number.isFinite(sum) ? sum / period :
        window.reduce((mean, point, position) => mean + (point.close - mean) / (position + 1), 0);
      if (Number.isFinite(average)) result.rows[index][key] = average;
    }
  }
  result.asOf = result.rows[result.rows.length - 1]?.date;
  if (issues.invalidRows) notes.push(`${issues.invalidRows} 条日期、格式或收盘价无效的记录已忽略。`);
  if (issues.futureRows) notes.push(`${issues.futureRows} 条晚于采集日期上限的记录已忽略。`);
  if (issues.invalidOHLC) notes.push(`${issues.invalidOHLC} 条记录的开盘、最高、最低不完整或不符合价格范围，仅保留有效收盘价。`);
  if (issues.conflictDates) notes.push(`${issues.conflictDates} 个日期存在相互冲突的价格记录，已整日排除，未选择其中任意一条。`);
  if (issues.volumeConflictDates) notes.push(`${issues.volumeConflictDates} 个日期的成交量记录冲突，保留价格但不展示该日成交量。`);
  if (issues.missingVolumes) notes.push(`${issues.missingVolumes} 条有效价格记录缺少可信成交量，未以零替代。`);
  if (!result.rows.length) notes.push('没有可展示的有效日线。');
  return result;
}
