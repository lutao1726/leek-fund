const valid = (page: number) => Number.isInteger(page) && page >= 1 && page <= 200;
export function parseBoardPage(search: string): number {
  const values = new URLSearchParams(search).getAll('page');
  if (values.length !== 1 || !/^[1-9]\d{0,2}$/.test(values[0])) return 1;
  const page = Number(values[0]); return valid(page) ? page : 1;
}
export function withBoardPage(search: string, page: number): string | undefined {
  if (!valid(page)) return undefined;
  const query = new URLSearchParams(search); query.delete('page');
  if (page > 1) query.set('page', String(page));
  return query.toString() ? '?' + query.toString() : '';
}
