import { buildFinancialComparison } from './financialComparison';
import type { StockInformationItem } from '../../../../src/shared/stockInformation';

const item = (extra: Partial<StockInformationItem> = {}): StockInformationItem => ({ id: 'lrb:2026-09-30', title: '三季报', financialStatement: 'lrb',
  currency: 'CNY', statementBasis: '合并', stockCode: 'sh600519', reportPeriod: '2026-09-30', publishedAt: '2026-10-31', source: '新浪财经',
  fields: [{ label: '营业收入', value: '123 CNY元' }, { label: '净利润', value: '0 CNY元' }], ...extra });

test('compares latest report periods in columns, retaining source amounts and dates without mutation', () => {
  const items = [item({ reportPeriod: '2025-12-31', publishedAt: '2026-04-30', fields: [{ label: '营业收入', value: '1,200 CNY元' }] }), item()];
  const before = JSON.stringify(items), result = buildFinancialComparison(items);
  expect(result.skipped).toBe(0); expect(result.groups).toHaveLength(1);
  expect(result.groups[0].periods.map(value => value.period)).toEqual(['2026-09-30', '2025-12-31']);
  expect(result.groups[0].periods[0].publishedAt).toBe('2026-10-31');
  expect(result.groups[0].rows).toEqual([{ label: '营业收入', values: ['123 CNY元', '1,200 CNY元'] }, { label: '净利润', values: ['0 CNY元', '未提供'] }]);
  expect(JSON.stringify(items)).toBe(before);
});

test('different currencies, bases, securities, statement types and sources never enter one comparison', () => {
  const result = buildFinancialComparison([item(), item({ currency: 'USD' }), item({ statementBasis: '母公司' }), item({ stockCode: 'sz000001' }),
    item({ source: '另一来源' }), item({ financialStatement: 'fzb' })]);
  expect(result.groups).toHaveLength(6); expect(result.groups.every(group => group.periods.length === 1)).toBe(true);
  expect(result.groups.find(group => group.statement === 'fzb')?.title).toBe('资产负债表');
});

test('duplicate report periods and duplicate fields remain explicit conflicts instead of picking a value', () => {
  const duplicate = buildFinancialComparison([item(), item({ fields: [{ label: '营业收入', value: '999 CNY元' }] })]).groups[0];
  expect(duplicate.periods[0].conflict).toBe(true); expect(duplicate.periods[0].publishedAt).toBe('');
  expect(duplicate.rows.every(row => row.values[0] === '记录冲突')).toBe(true);
  const fields = buildFinancialComparison([item({ fields: [{ label: '净利润', value: '1' }, { label: '净利润', value: '2' }] })]).groups[0];
  expect(fields.rows[0].values).toEqual(['字段冲突']);
});

test('missing structured metadata and invalid dates never become inferred comparison columns', () => {
  const result = buildFinancialComparison([item({ financialStatement: undefined, title: '利润表 CNY 合并' }), item({ currency: undefined }),
    item({ statementBasis: '' }), item({ reportPeriod: '2026-02-30' }), item({ reportPeriod: undefined }), item({ fields: [] })]);
  expect(result.groups).toEqual([]); expect(result.skipped).toBe(6);
});
