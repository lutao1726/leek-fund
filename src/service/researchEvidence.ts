import type { ResearchSource } from '../shared/research';
import { sampleCompanyEvents } from '../shared/stockInformation';

export interface EvidencePackSummary {
  budget: number;
  originalCharacters: number;
  packedCharacters: number;
  reduced: { sourceId: string; originalCharacters: number; visibleCharacters: number }[];
}

/** Deterministic selection only. Full evidence remains in the job's immutable stock snapshot. */
export function packResearchSources(sources: ResearchSource[], budget: number): { text: string; sources: ResearchSource[]; summary: EvidencePackSummary } {
  if (!Number.isInteger(budget) || budget < 256) throw new Error('研究输入预算无效');
  if (new Set(sources.map(source => source.id)).size !== sources.length) throw new Error('研究证据编号重复');
  const selected = sources.map(source => ({ ...source }));
  const originalCharacters = JSON.stringify(sources).length;
  const render = () => JSON.stringify({ version: 'evidence-pack-v1', sources: selected,
    selection: selected.filter((source, i) => source.content !== sources[i].content).map(source => ({ id: source.id, scope: '仅展示部分原始记录或字段，省略部分仍保存在原始快照；不能据此认定没有其他证据。' })) });
  const reduce = (source: ResearchSource): string | undefined => {
    if (source.status !== 'available') return source.content ? '' : undefined;
    if (source.kind === 'price_history') {
      const lines = source.content.split('\n');
      if (lines.length <= 7) return undefined;
      return [lines[0], ...lines.slice(-Math.max(6, Math.ceil((lines.length - 1) / 2)))].join('\n');
    }
    const records = ['news_summary', 'announcement_index', 'company_events', 'financial_summary', 'research_reports', 'lockup_schedule'];
    if (!records.includes(source.kind || '') && source.kind !== 'company_profile') return undefined;
    try {
      const content = JSON.parse(source.content);
      if (records.includes(source.kind || '') && Array.isArray(content) && content.length > 1) return JSON.stringify(source.kind === 'company_events' ? sampleCompanyEvents(content, Math.ceil(content.length / 2)) : content.slice(0, Math.ceil(content.length / 2)));
      if (source.kind === 'company_profile' && content && typeof content === 'object' && !Array.isArray(content)) {
        for (const field of ['description', 'concepts']) {
          if (Object.prototype.hasOwnProperty.call(content, field)) {
            if (field === 'description' && ![content.company, content.mainBusiness].some(value => typeof value === 'string' && value.trim())) continue;
            delete content[field];
            return JSON.stringify(content);
          }
        }
      }
    } catch { /* Unknown/unstructured evidence is indivisible, never cut through its JSON or prose. */ }
    return undefined;
  };
  let text = render();
  while (text.length > budget) {
    const candidates = selected.map((source, index) => ({ index, content: reduce(source), length: source.content.length }))
      .filter(item => item.content !== undefined && item.content.length < item.length).sort((a, b) => b.length - a.length);
    if (!candidates.length) throw new Error(`研究资料无法在 ${budget} 字符预算内保留必要内容，请减少持仓或改用快速研判；已完成结果保留。`);
    selected[candidates[0].index].content = candidates[0].content!;
    text = render();
  }
  return { text, sources: selected, summary: { budget, originalCharacters, packedCharacters: text.length,
    reduced: selected.flatMap((source, index) => source.content === sources[index].content ? [] : [{ sourceId: source.id, originalCharacters: sources[index].content.length, visibleCharacters: source.content.length }]) } };
}
