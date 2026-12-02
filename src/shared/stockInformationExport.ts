import { eventCoverageText, StockInformationPage, STOCK_INFORMATION_LABELS, stockInformationUrl } from './stockInformation';

const inline = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/([\\`*_{}\[\]()#+!|])/g, '\\$1').replace(/[\r\n]+/g, ' ');
function block(text: string): string {
  const size = (text.match(/`+/g) || []).reduce((max, run) => Math.max(max, run.length + 1), 3);
  const fence = '`'.repeat(size);
  return `${fence}text\n${text}\n${fence}`;
}

/** The bridge supplies a frozen service snapshot; the client supplies only record IDs. */
export function renderStockInformation(snapshot: StockInformationPage, recordIds: unknown, now = new Date().toISOString()): { text: string; count: number } {
  if (!Array.isArray(recordIds) || recordIds.length > 500 || recordIds.some(id => typeof id !== 'string' || id.length > 2000) || new Set(recordIds).size !== recordIds.length) throw new Error('导出记录选择无效');
  const selected = new Set(recordIds);
  const items = snapshot.items.filter(item => selected.has(item.id));
  if (items.length !== selected.size || new Set(items.map(item => item.id)).size !== items.length) throw new Error('所选记录与快照不符，请刷新资料后重新导出');
  const watchlist = snapshot.code === 'watchlist';
  const sections = [`# ${watchlist ? snapshot.kind === 'lockups' ? '自选股未来解禁' : '自选股事件' : inline(snapshot.code) + ' · ' + STOCK_INFORMATION_LABELS[snapshot.kind]}资料快照`,
    `导出时间：${inline(now)}\n\n来源采集时间：${inline(snapshot.fetchedAt)}\n\n范围：第${snapshot.page}${watchlist ? '批自选股' : '页'}；导出 ${items.length} / 本次已加载 ${snapshot.items.length} 条。`,
    `来源状态：${snapshot.stale ? '过期缓存' : '采集快照'}${snapshot.partial ? '；部分来源缺失' : ''}。${snapshot.hasMore ? watchlist ? '还有后续自选股批次。' : '来源仍有后续页。' : watchlist ? '当前股票范围无下一批；各股资料后续页请看来源覆盖。' : '本次来源未提示后续页。'}`,
    '本文件只保存导出时选中的已加载记录，未重新取数；记录顺序按页面来源顺序保留。它不是完整覆盖，也不代表最新资料或已核验结论。'];
  if (snapshot.dateRange) sections.push(`计划日期窗口：${inline(snapshot.dateRange.from)} 至 ${inline(snapshot.dateRange.to)}（北京时间，含起止日）。`);
  if (snapshot.warning) sections.push('## 来源缺口\n\n' + block(snapshot.warning));
  if (snapshot.notes?.length) sections.push('## 口径与限制\n\n' + snapshot.notes.map(note => block(note)).join('\n\n'));
  if (snapshot.eventCoverage?.length) sections.push('## 来源覆盖（筛选前采集范围）\n\n' + snapshot.eventCoverage.map(value =>
    '- ' + inline(eventCoverageText(value)) + (value.fetchedAt ? `；采集于 ${inline(value.fetchedAt)}` : '') + ((value.stale ?? snapshot.stale) ? '；过期缓存' : '')).join('\n'));
  if (!items.length) sections.push('## 所选记录\n\n本次所选记录为空，不能据此判断没有相关资料。');
  items.forEach((item, index) => {
    const lines = [`## ${index + 1}. ${inline(item.title)}`, `来源：${inline(item.source)}\n\n${inline(item.dateLabel || '披露/发布时间')}：${inline(item.publishedAt || '未提供')}`];
    if (item.stockCode) lines.push(`股票：${inline(item.stockCode)} ${inline(item.stockName || '')}`);
    if (item.snapshotFetchedAt) lines.push('该股采集时间：' + inline(item.snapshotFetchedAt));
    if (item.category) lines.push('类别：' + inline(item.category));
    if (item.reportPeriod) lines.push('报告期：' + inline(item.reportPeriod));
    if (item.currency || item.statementBasis) lines.push(`币种：${inline(item.currency || '未提供')}；报表口径：${inline(item.statementBasis || '未提供')}`);
    const url = stockInformationUrl(item.url);
    if (url) lines.push(`[打开原来源](<${url}>)`);
    if (item.summary) lines.push(block(item.summary));
    if (item.fields?.length) lines.push(item.fields.map(field => `- ${inline(field.label)}：${inline(field.value)}`).join('\n'));
    sections.push(lines.join('\n\n'));
  });
  return { text: sections.join('\n\n') + '\n', count: items.length };
}
