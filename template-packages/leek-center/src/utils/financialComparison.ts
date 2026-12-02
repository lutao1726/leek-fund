import type { StockInformationItem } from '../../../../src/shared/stockInformation';

const names = { lrb: '利润表', llb: '现金流量表', fzb: '资产负债表' };
export interface FinancialComparisonGroup {
  key: string;
  statement: keyof typeof names;
  title: string;
  currency: string;
  basis: string;
  source: string;
  stockCode?: string;
  periods: { period: string; publishedAt: string; dateLabel: string; conflict: boolean; url?: string }[];
  rows: { label: string; values: string[] }[];
}

/** Display source values only. Different securities, currencies, bases and sources never share a table. */
export function buildFinancialComparison(items: readonly StockInformationItem[]): { groups: FinancialComparisonGroup[]; skipped: number } {
  const grouped = new Map<string, StockInformationItem[]>();
  let skipped = 0;
  for (const item of items) {
    const { financialStatement: statement, reportPeriod: period, currency, statementBasis: basis } = item;
    const date = typeof period === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(period) ? Date.parse(period) : NaN;
    if (!statement || !Object.prototype.hasOwnProperty.call(names, statement) || !Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== period ||
      !currency?.trim() || !basis?.trim() || !item.source?.trim() || !item.fields?.length) { skipped++; continue; }
    const key = JSON.stringify([item.stockCode || '', statement, currency, basis, item.source]);
    const entries = grouped.get(key) || []; entries.push(item); grouped.set(key, entries);
  }
  const groups = Array.from(grouped, ([key, entries]): FinancialComparisonGroup => {
    const first = entries[0], statement = first.financialStatement!;
    const periods = Array.from(new Set(entries.map(item => item.reportPeriod!))).sort().reverse().map(period => {
      const matches = entries.filter(item => item.reportPeriod === period);
      return { period, publishedAt: matches.length === 1 ? matches[0].publishedAt : '', dateLabel: matches[0].dateLabel || '来源日期（原始披露日未核验）', conflict: matches.length > 1, url: matches.length === 1 ? matches[0].url : undefined };
    });
    const labels = Array.from(new Set(entries.flatMap(item => (item.fields || []).map(field => field.label))));
    const rows = labels.map(label => ({ label, values: periods.map(({ period, conflict }) => {
      if (conflict) return '记录冲突';
      const matches = entries.find(item => item.reportPeriod === period)!.fields!.filter(field => field.label === label);
      if (matches.length > 1) return '字段冲突';
      return matches.length && typeof matches[0].value === 'string' && matches[0].value.trim() ? matches[0].value : '未提供';
    }) }));
    return { key, statement, title: names[statement], currency: first.currency!, basis: first.statementBasis!, source: first.source, stockCode: first.stockCode, periods, rows };
  });
  groups.sort((a, b) => Object.keys(names).indexOf(a.statement) - Object.keys(names).indexOf(b.statement) || a.key.localeCompare(b.key));
  return { groups, skipped };
}
