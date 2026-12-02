import { parseBoardPage, withBoardPage } from './boardPage';
test('accepts unique bounded integer pages and defaults ambiguous or invalid URLs to page one', () => {
  expect(parseBoardPage('?page=2')).toBe(2); expect(parseBoardPage('?page=200')).toBe(200);
  for (const search of ['', '?page=0', '?page=-1', '?page=201', '?page=2.5', '?page=02', '?page=NaN', '?page=2&page=2', '?page=2&page=3']) expect(parseBoardPage(search)).toBe(1);
});
test('updates only the page parameter and keeps other navigation filters', () => {
  const search = withBoardPage('?kind=concept&kw=银行&page=2&page=3', 4)!;
  const query = new URLSearchParams(search); expect(query.getAll('page')).toEqual(['4']); expect(query.get('kw')).toBe('银行'); expect(query.get('kind')).toBe('concept');
  expect(new URLSearchParams(withBoardPage(search, 1)).has('page')).toBe(false);
  expect(withBoardPage('?page=2', 1)).toBe('');
});
test('invalid page changes produce no destination', () => {
  for (const page of [0, -1, 201, 1.5, NaN, Infinity]) expect(withBoardPage('?page=2', page)).toBeUndefined();
});
