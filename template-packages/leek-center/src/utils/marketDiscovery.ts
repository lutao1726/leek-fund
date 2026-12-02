import type { BoardKind, SectorBoard } from '../../../../src/shared/market';
import type { RadarOverview, SectorRadarRow } from '../../../../src/shared/sectorRadar';

export type DiscoveryFilter = 'all' | 'expanding' | 'persistent' | 'diverging';
export type DiscoverySort = 'percent' | 'flow' | 'breadth' | 'streak';
export interface DiscoveryBoard { board: SectorBoard; metric?: SectorRadarRow }
const finite = (value?: number): value is number => typeof value === 'number' && Number.isFinite(value);

export function discoverBoards(data: RadarOverview | undefined, kind: BoardKind, filter: DiscoveryFilter,
  sort: DiscoverySort, followed?: string[]): { rows: DiscoveryBoard[]; matched: number; total: number } {
  const boards = data?.[kind] || [];
  const metrics = new Map((data?.radar?.rows || []).map(row => [row.kind + ':' + row.code, row]));
  const matches = boards.map(board => ({ board, metric: metrics.get(kind + ':' + board.code) })).filter(({ board, metric }) => {
    if (followed && !followed.includes(board.code)) return false;
    if (filter === 'expanding') return finite(board.percent) && board.percent > 0 && finite(board.netInflow) && board.netInflow > 0 &&
      finite(metric?.breadthPercent) && metric!.breadthPercent! >= 60;
    if (filter === 'persistent') return !!data?.radar?.closedDate && finite(metric?.positiveDays) && metric!.positiveDays! >= 2;
    if (filter === 'diverging') return finite(board.percent) && board.percent > 0 && finite(board.netInflow) && board.netInflow < 0;
    return true;
  });
  const value = (row: DiscoveryBoard) => sort === 'flow' ? row.board.netInflow : sort === 'breadth' ? row.metric?.breadthPercent :
    sort === 'streak' ? (data?.radar?.closedDate ? row.metric?.positiveDays : undefined) : row.board.percent;
  matches.sort((a, b) => {
    const left = value(a), right = value(b);
    if (!finite(left)) return finite(right) ? 1 : a.board.code.localeCompare(b.board.code);
    if (!finite(right)) return -1;
    return right - left || a.board.code.localeCompare(b.board.code);
  });
  return { rows: matches.slice(0, 10), matched: matches.length, total: boards.length };
}
