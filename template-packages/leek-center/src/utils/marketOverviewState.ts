import type { BoardKind } from '../../../../src/shared/market';
import type { DiscoveryFilter, DiscoverySort } from './marketDiscovery';

export interface MarketOverviewOptions {
  kind: BoardKind; filter: DiscoveryFilter; sort: DiscoverySort; onlyFollowed: boolean; includeST: boolean; onlyWatched: boolean;
}
export function parseMarketOverviewSearch(search: string): MarketOverviewOptions {
  const params = new URLSearchParams(search);
  const get = (key: string) => params.getAll(key).length === 1 ? params.get(key) : null;
  const filter = get('condition'), sort = get('sort');
  return { kind: get('kind') === 'concept' ? 'concept' : 'industry',
    filter: filter === 'expanding' || filter === 'persistent' || filter === 'diverging' ? filter : 'all',
    sort: sort === 'flow' || sort === 'breadth' || sort === 'streak' ? sort : 'percent',
    onlyFollowed: get('followed') === '1', includeST: get('st') === '1', onlyWatched: get('watch') !== '0' };
}
export function marketOverviewSearch(options: MarketOverviewOptions): string {
  const params = new URLSearchParams();
  if (options.kind === 'concept') params.set('kind', 'concept');
  if (options.filter !== 'all') params.set('condition', options.filter);
  if (options.sort !== 'percent') params.set('sort', options.sort);
  if (options.onlyFollowed) params.set('followed', '1');
  if (options.includeST) params.set('st', '1');
  if (!options.onlyWatched) params.set('watch', '0');
  return params.toString() ? '?' + params.toString() : '';
}
export function marketOverviewOrigin(search: string) {
  return { from: 'market-overview', overviewSearch: marketOverviewSearch(parseMarketOverviewSearch(search)) };
}
/** Return destinations are fixed local routes; navigation state never supplies a free-form URL. */
export function marketOverviewReturn(state: unknown): string | undefined {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return undefined;
  const value = state as Record<string, unknown>;
  if (value.from !== 'market-overview' || typeof value.overviewSearch !== 'string' || value.overviewSearch.length > 512 ||
    (value.overviewSearch !== '' && !value.overviewSearch.startsWith('?'))) return undefined;
  return '/market-overview' + marketOverviewSearch(parseMarketOverviewSearch(value.overviewSearch));
}
