import { marketOverviewOrigin, marketOverviewReturn, marketOverviewSearch, parseMarketOverviewSearch } from './marketOverviewState';
const defaults = { kind: 'industry', filter: 'all', sort: 'percent', onlyFollowed: false, includeST: false, onlyWatched: true };
test('restores known options and serializes a canonical minimal URL', () => {
  expect(parseMarketOverviewSearch('')).toEqual(defaults); expect(marketOverviewSearch(parseMarketOverviewSearch(''))).toBe('');
  const search = '?kind=concept&condition=persistent&sort=flow&followed=1&st=1&watch=0';
  expect(parseMarketOverviewSearch(search)).toEqual({ kind: 'concept', filter: 'persistent', sort: 'flow', onlyFollowed: true, includeST: true, onlyWatched: false });
  expect(marketOverviewSearch(parseMarketOverviewSearch(search))).toBe(search);
});
test('unknown and ambiguous query values fall back independently instead of becoming filter expressions', () => {
  expect(parseMarketOverviewSearch('?kind=__proto__&condition=unknown&sort=script&followed=true&st=yes&watch=false')).toEqual(defaults);
  expect(parseMarketOverviewSearch('?kind=concept&kind=industry&st=1&st=0&sort=flow')).toEqual({ ...defaults, sort: 'flow' });
});
test('origin preserves overview choices but return routes cannot redirect to arbitrary destinations', () => {
  const origin = marketOverviewOrigin('?condition=diverging&st=1&redirect=https://example.invalid');
  expect(marketOverviewReturn(origin)).toBe('/market-overview?condition=diverging&st=1');
  for (const value of [undefined, null, [], '/evil', { from: 'other', overviewSearch: '' }, { from: 'market-overview', overviewSearch: 'https://example.invalid' }, { from: 'market-overview', overviewSearch: '/agent' }, { from: 'market-overview', overviewSearch: '?' + 'x'.repeat(513) }]) {
    expect(marketOverviewReturn(value)).toBeUndefined();
  }
});
