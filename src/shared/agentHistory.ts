import { quantitativeSnapshot } from './research';
import type { ResearchSource, StockEvidence } from './research';
import { buildResearchHistory } from './researchHistory';

/** A model-facing snapshot: metrics use all valid rows, display rows remain whole. */
export function agentHistoryEvidence(code: string, source: ResearchSource) {
  const evidence: StockEvidence = { code, name: code, capturedAt: source.fetchedAt, sources: [source], limitations: [] };
  const history = buildResearchHistory(evidence);
  const summary = quantitativeSnapshot(evidence);
  const rows = history.rows.map(({ average5, average20, average60, ...point }) => point);
  const metadata = { id: source.id, title: source.title.slice(0, 200), url: source.url?.slice(0, 2048),
    fetchedAt: source.fetchedAt, asOf: source.asOf, status: source.status };
  for (let count = Math.min(rows.length, 22); count >= 0; count--) {
    const visible = count ? rows.slice(-count) : [];
    const result = { code, requestedRange: '3m', source: metadata, unavailable: !rows.length, summary,
      coverage: { validRecords: rows.length, returnedRecords: visible.length, firstDate: rows[0]?.date, lastDate: history.asOf,
        returnedFirstDate: visible[0]?.date, returnedLastDate: visible[visible.length - 1]?.date,
        selection: '按日期升序展示最近至多22条有效记录；统计基于全部有效记录',
        budgetLimited: visible.length < rows.length, cutoffDate: history.cutoffDate, issues: history.issues }, rows: visible };
    if (JSON.stringify(result).length <= 7400) return result;
  }
  throw new Error('日线必要资料超出输入预算');
}
