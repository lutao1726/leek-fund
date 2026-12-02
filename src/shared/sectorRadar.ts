import type { BoardOverview, SectorBoard } from './market';
import { closeCutoff, shanghaiDate } from './limitUp';

export interface SectorSnapshot { tradeDate: string; capturedAt: string; boards: SectorBoard[] }
export interface SectorRadarRow {
  code: string;
  kind: SectorBoard['kind'];
  breadthPercent?: number;
  positiveDays?: number;
  incompleteStreak: boolean;
  history: { tradeDate: string; percent?: number }[];
}
export interface SectorRadar {
  closedDate?: string;
  savedDates: string[];
  rows: SectorRadarRow[];
  notes: string[];
}
export type RadarOverview = BoardOverview & { radar?: SectorRadar };

/** Flat and unknown constituents are excluded; this is not all-constituent breadth. */
export function sectorBreadth(board: SectorBoard): number | undefined {
  const { rising, falling } = board;
  if (rising === undefined || falling === undefined || !Number.isInteger(rising) || !Number.isInteger(falling) ||
    rising < 0 || falling < 0 || rising + falling === 0) return undefined;
  return rising / (rising + falling) * 100;
}

export function closedSectorSnapshot(overview: BoardOverview, dates: string[], now: number): SectorSnapshot | undefined {
  const date = dates.find(day => now >= closeCutoff(day));
  const boards = [...overview.industry, ...overview.concept];
  if (!date || overview.partial || overview.errors.length || !boards.length || boards.length > 2000) return undefined;
  const seen = new Set<string>();
  for (const row of boards) {
    const time = Date.parse(row.quoteTime || '');
    const key = row.kind + ':' + row.code;
    if (!Number.isFinite(time) || time > now + 30000 || shanghaiDate(time) !== date ||
      time < Date.parse(date + 'T15:00:00+08:00') || !Number.isFinite(row.percent) || seen.has(key)) return undefined;
    seen.add(key);
  }
  // Persist only the fields needed for daily comparisons, not whole intraday payloads.
  return { tradeDate: date, capturedAt: new Date(now).toISOString(), boards: boards.map(({ code, name, kind, percent, rising, falling, netInflow, quoteTime }) =>
    ({ code, name, kind, percent, rising, falling, netInflow, quoteTime })) };
}

export function buildSectorRadar(overview: BoardOverview, snapshots: SectorSnapshot[], dates: string[], now: number): SectorRadar {
  const completed = dates.filter(day => now >= closeCutoff(day));
  const history = new Map(snapshots.map(snapshot => [snapshot.tradeDate, new Map(snapshot.boards.map(row => [row.kind + ':' + row.code, row]))]));
  const rows = [...overview.industry, ...overview.concept].map(board => {
    const key = board.kind + ':' + board.code;
    let positiveDays: number | undefined;
    let incompleteStreak = false;
    for (const date of completed) {
      const percent = history.get(date)?.get(key)?.percent;
      if (percent === undefined || !Number.isFinite(percent)) { incompleteStreak = positiveDays !== undefined && positiveDays > 0; break; }
      if (positiveDays === undefined) positiveDays = 0;
      if (percent <= 0) break;
      positiveDays++;
      if (positiveDays === completed.length) incompleteStreak = true;
    }
    return { code: board.code, kind: board.kind, breadthPercent: sectorBreadth(board), positiveDays, incompleteStreak,
      history: completed.slice(0, 5).map(tradeDate => ({ tradeDate, percent: history.get(tradeDate)?.get(key)?.percent })) };
  });
  return { closedDate: completed[0], savedDates: snapshots.map(snapshot => snapshot.tradeDate).sort().reverse(), rows,
    notes: ['上涨占比 = 上涨家数 /（上涨家数 + 下跌家数），不含平盘或缺失样本。',
      '连续上涨仅按相邻交易日的本机收盘快照计算；缺日即停止，≥ 表示更早记录不足。盘中涨跌不计入收盘天数。',
      '打开板块页时采集，最多保留20个日期；不会自动补造历史。行业和概念分别观察，重叠成分不累加。'] };
}
