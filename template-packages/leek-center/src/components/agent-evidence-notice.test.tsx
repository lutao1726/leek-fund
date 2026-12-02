import React from 'react';
import { render, screen } from '@testing-library/react';
import AgentEvidenceNotice from './agent-evidence-notice';
test('shows actual budget coverage without claiming omitted records do not exist', () => {
  render(<AgentEvidenceNotice content={JSON.stringify({ evidenceBudget: { limited: true, counts: [{ path: 'items', available: 30, returned: 3 }] } })} />);
  expect(screen.getByText('本项证据仅展示部分资料')).toBeInTheDocument();
  expect(screen.getByText('记录：展示 3 / 裁剪前 30 条')).toBeInTheDocument();
  expect(screen.getByText(/省略记录不代表不存在/)).toBeInTheDocument();
});
test('distinguishes visible daily rows from all-record statistics and board samples', () => {
  const view = render(<AgentEvidenceNotice content={JSON.stringify({ coverage: { budgetLimited: true, validRecords: 80 }, rows: [{ date: '2026-11-30' }], summary: { samples: 80 } })} />);
  expect(screen.getByText(/日线：展示 1 \/ 有效 80 条；统计按全部有效记录计算/)).toBeInTheDocument();
  view.rerender(<AgentEvidenceNotice content={JSON.stringify({ constituents: { sampled: 100, items: [{ code: 'sh600519' }], budgetLimited: true } })} />);
  expect(screen.getByText('成分股：展示 1 / 抓取 100 条')).toBeInTheDocument();
});
test('unavailable reasons are safe text and malformed or legacy plain content is ignored', () => {
  const view = render(<AgentEvidenceNotice content={JSON.stringify({ unavailable: true, reason: '<script>外部文本</script>' })} />);
  expect(screen.getByText('本项证据不可用')).toBeInTheDocument(); expect(screen.getByText('<script>外部文本</script>')).toBeInTheDocument();
  expect(view.container.querySelector('script')).toBeNull();
  for (const content of ['旧版纯文本', '{"truncated":', 'null', '[]', '{"price":100}']) {
    view.rerender(<AgentEvidenceNotice content={content} />); expect(view.container).toBeEmptyDOMElement();
  }
});
test('invalid counts never become misleading coverage and old truncation remains visible', () => {
  render(<AgentEvidenceNotice content={JSON.stringify({ truncated: true, evidenceBudget: { counts: [null, { path: 'items', available: 2, returned: 5 }, { path: 'rows', available: -1, returned: 0 }, { path: 'unknown', available: 1, returned: 1 }] } })} />);
  expect(screen.getByText('本项证据仅展示部分资料')).toBeInTheDocument(); expect(screen.queryByText(/展示 \d/)).toBeNull();
});
