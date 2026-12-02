import { sampleCompanyEvents } from './stockInformation';
type RecordValue = Record<string, any>;
const object = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value);

/** Shrinks known record lists, never raw JSON prefixes or pieces of an individual record. */
export function fitAgentEvidence(tool: string, value: unknown, maxCharacters: number): string {
  if (!Number.isFinite(maxCharacters) || maxCharacters < 192) throw new Error('资料预算小于必要状态信息');
  const encoded = JSON.stringify(object(value) ? value : { value });
  if (encoded.length <= maxCharacters) return encoded;
  const result: RecordValue = JSON.parse(encoded);
  const lists: { path: string; parent: RecordValue; key: string; available: number; newest?: boolean }[] = [];
  const list = (path: string, parent: unknown, key: string, newest = false) => {
    if (object(parent) && Array.isArray(parent[key])) lists.push({ path, parent, key, available: parent[key].length, newest });
  };
  if (['watchlist', 'news', 'stocknews', 'announcements', 'events', 'financials', 'reports', 'lockups'].includes(tool)) list('items', result, 'items');
  if (tool === 'changes') list('data.items', result.data, 'items');
  if (tool === 'board') list('constituents.items', result.constituents, 'items');
  if (tool === 'history') list('rows', result, 'rows', true);
  if (tool === 'learning') list('results', result, 'results');
  if (tool === 'quote') list('data.concepts', result.data, 'concepts');
  if (tool === 'sectors') for (const kind of ['industry', 'concept']) {
    for (const rank of ['rising', 'falling', 'inflow']) list(`data.${kind}.${rank}`, result.data?.[kind], rank);
  }
  if (tool === 'portfolio') list('positions', result, 'positions');
  const originalQuotes = tool === 'portfolio' && Array.isArray(result.quotes) ? result.quotes : undefined;
  const omittedFields: string[] = [];
  result.evidenceBudget = { limited: true, scope: '仅按完整记录保留样本；原统计口径不随展示裁剪重算。缺少记录不能视为不存在。',
    counts: lists.map(entry => ({ path: entry.path, available: entry.available, returned: entry.available })), omittedFields };
  const quoteCount = originalQuotes && { path: 'quotes', available: originalQuotes.length, returned: originalQuotes.length };
  if (quoteCount) result.evidenceBudget.counts.push(quoteCount);
  const synchronize = () => {
    lists.forEach((entry, index) => { result.evidenceBudget.counts[index].returned = entry.parent[entry.key].length; });
    if (tool === 'board' && object(result.constituents) && Array.isArray(result.constituents.items)) {
      result.constituents.returned = result.constituents.items.length; result.constituents.budgetLimited = true;
    }
    if (tool === 'history' && object(result.coverage) && Array.isArray(result.rows)) {
      result.coverage.returnedRecords = result.rows.length; result.coverage.returnedFirstDate = result.rows[0]?.date;
      result.coverage.returnedLastDate = result.rows[result.rows.length - 1]?.date; result.coverage.budgetLimited = true;
    }
    if (tool === 'watchlist') result.truncated = true;
    if (['stocknews', 'announcements', 'events', 'financials', 'reports', 'lockups', 'learning'].includes(tool)) result.budgetLimited = true;
    if (originalQuotes && Array.isArray(result.positions)) {
      const codes = new Set(result.positions.map((position: RecordValue) => position.code));
      result.quotes = originalQuotes.filter((quote: RecordValue) => codes.has(quote.code));
      if (quoteCount) quoteCount.returned = result.quotes.length;
    }
  };
  // Long company prose is optional; retain identity, prices, timestamps and complete remaining fields.
  if (tool === 'quote' && object(result.data)) {
    for (const key of ['description', 'mainBusiness', 'company']) {
      if (JSON.stringify(result).length <= maxCharacters) break;
      if (Object.prototype.hasOwnProperty.call(result.data, key)) { delete result.data[key]; omittedFields.push('data.' + key); }
    }
  }
  synchronize();
  while (JSON.stringify(result).length > maxCharacters) {
    const active = lists.filter(entry => entry.parent[entry.key].length);
    if (!active.length) break;
    // Keep different rankings represented instead of emptying one ranking first.
    const longest = active.reduce((a, b) => JSON.stringify(a.parent[a.key]).length >= JSON.stringify(b.parent[b.key]).length ? a : b);
    if (tool === 'events' && longest.path === 'items') longest.parent[longest.key] = sampleCompanyEvents(longest.parent[longest.key], longest.parent[longest.key].length - 1);
    else if (longest.newest) longest.parent[longest.key].shift(); else longest.parent[longest.key].pop();
    synchronize();
  }
  const compact = JSON.stringify(result);
  if (compact.length <= maxCharacters) return compact;
  // Essential metadata or a single record may itself exceed the remaining budget.
  return JSON.stringify({ unavailable: true, budgetLimited: true, reason: '必要来源信息超出剩余资料预算，未提供截断片段；请缩小问题范围。' });
}
