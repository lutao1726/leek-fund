import React, { useMemo } from 'react';
import { Alert } from 'antd';

const labels: Record<string, string> = { items: '记录', 'data.items': '记录', 'constituents.items': '成分股', rows: '日线',
  results: '学习资料', positions: '持仓', quotes: '报价', 'data.concepts': '概念标签',
  'data.industry.rising': '行业涨幅榜', 'data.industry.falling': '行业跌幅榜', 'data.industry.inflow': '行业流入榜',
  'data.concept.rising': '概念涨幅榜', 'data.concept.falling': '概念跌幅榜', 'data.concept.inflow': '概念流入榜' };
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export default function AgentEvidenceNotice({ content }: { content: string }) {
  const value = useMemo(() => { try { return content.length <= 16000 ? JSON.parse(content) : undefined; } catch { return undefined; } }, [content]);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.unavailable === true) return <Alert showIcon type="warning" message="本项证据不可用" description={typeof value.reason === 'string' ? value.reason.slice(0, 500) : '未取得可用记录，请核对原始资料中的缺口说明。'} />;
  const budget = value.evidenceBudget;
  const limited = budget?.limited === true || value.budgetLimited === true || value.truncated === true || value.coverage?.budgetLimited === true || value.constituents?.budgetLimited === true;
  if (!limited) return null;
  const counts: string[] = [];
  if (Array.isArray(budget?.counts)) for (const item of budget.counts.slice(0, 20)) {
    if (item && Object.prototype.hasOwnProperty.call(labels, item.path) && count(item.available) && count(item.returned) && item.returned <= item.available) counts.push(`${labels[item.path]}：展示 ${item.returned} / 裁剪前 ${item.available} 条`);
  }
  if (count(value.coverage?.validRecords) && Array.isArray(value.rows) && value.rows.length <= value.coverage.validRecords) {
    counts.push(`日线：展示 ${value.rows.length} / 有效 ${value.coverage.validRecords} 条${value.summary?.samples === value.coverage.validRecords ? '；统计按全部有效记录计算' : ''}`);
  } else if (count(value.constituents?.sampled) && Array.isArray(value.constituents?.items) && value.constituents.items.length <= value.constituents.sampled) {
    counts.push(`成分股：展示 ${value.constituents.items.length} / 抓取 ${value.constituents.sampled} 条`);
  }
  return <Alert showIcon type="info" message="本项证据仅展示部分资料" description={<>
    {counts.length > 0 && <div>{counts.join('；')}</div>}
    <div>省略记录不代表不存在。请结合来源时间、覆盖范围和缺口说明判断。</div>
  </>} />;
}
