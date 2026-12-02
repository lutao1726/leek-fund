import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import ResearchReport from './research-report';
import type { ResearchBody, ResearchSource } from '../../../../src/shared/research';

const body: ResearchBody = { summary: '判断 [S1]', support: ['依据 [S1]'], counter: ['反证 [S2]'], conditions: ['观察 [S1]'], invalidation: ['失效 [S2]'], limitations: ['资料有限'] };
const source = (content: string, extra = {}): ResearchSource => ({ id: 'S1', title: '当时的行情', status: 'available', content,
  fetchedAt: '2026-12-01T07:00:00Z', asOf: '2026-12-01 15:00:00', url: 'https://example.invalid/original', ...extra });
const open = (id: string) => fireEvent.click(screen.getAllByRole('button', { name: `查看引用 ${id}` })[0]);

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addListener() {}, removeListener() {} }) });
  const style = window.getComputedStyle; window.getComputedStyle = element => style(element);
});

test('citation dialog exposes original sampling notes and stale partial status as plain text', () => {
  render(<ResearchReport report={body} sources={[source('冻结事件记录', { stale: true, partial: true, notes: ['按类别轮选10条；并非时间前十', '<b>调研缺口</b>'] })]} />);
  open('S1'); const modal = within(screen.getByRole('dialog'));
  expect(modal.getByText(/使用了过期缓存/)).toBeInTheDocument();
  expect(modal.getByText(/仅取得部分来源/)).toBeInTheDocument();
  expect(modal.getByText('按类别轮选10条；并非时间前十')).toBeInTheDocument();
  expect(modal.getByText('<b>调研缺口</b>')).toBeInTheDocument();
  expect(modal.getByText('<b>调研缺口</b>').querySelector('b')).toBeNull();
});

test('opens original frozen content with provenance and preserves the original observation index', () => {
  const onWatch = jest.fn();
  render(<ResearchReport report={body} checked sources={[source('原始报价 123')]} onWatch={onWatch} scopeTitle="股票甲" />);
  expect(screen.getAllByRole('button', { name: '查看引用 S1' })).toHaveLength(3);
  open('S1');
  const modal = within(screen.getByRole('dialog', { name: '引用 [S1] · 股票甲' }));
  expect(modal.getByLabelText('引用原始内容')).toHaveTextContent('原始报价 123');
  expect(modal.getByText(/数据截至：2026-12-01 15:00:00/)).toBeInTheDocument();
  expect(modal.getByText(/采集时间（北京时间）/)).toBeInTheDocument();
  expect(modal.getByRole('link', { name: '打开原来源网页' })).toHaveAttribute('href', 'https://example.invalid/original');
  expect(modal.getByText(/完整快照不表示模型读过全部内容/)).toBeInTheDocument();
  fireEvent.click(modal.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getAllByRole('button', { name: '加入观察' })[0]);
  expect(onWatch).toHaveBeenCalledWith('conditions', 0);
});

test('resolves identically named citations only within their own stock report', () => {
  render(<><section aria-label="股票甲"><ResearchReport report={body} sources={[source('甲的证据')]} scopeTitle="甲" /></section>
    <section aria-label="股票乙"><ResearchReport report={body} sources={[source('乙的证据')]} scopeTitle="乙" /></section></>);
  fireEvent.click(within(screen.getByRole('region', { name: '股票乙' })).getAllByRole('button', { name: '查看引用 S1' })[0]);
  const modal = within(screen.getByRole('dialog', { name: '引用 [S1] · 乙' }));
  expect(modal.getByText('乙的证据')).toBeInTheDocument();
  expect(modal.queryByText('甲的证据')).not.toBeInTheDocument();
});

test.each([
  ['unknown', []], ['duplicate', [source('一'), source('二')]],
])('explains an unverifiable %s citation without guessing another source', (_, sources) => {
  render(<ResearchReport report={body} sources={sources} />); open('S1');
  const modal = within(screen.getByRole('dialog'));
  expect(modal.getByText(/不使用其他股票或其他历史报告/)).toBeInTheDocument();
  expect(modal.queryByLabelText('引用原始内容')).not.toBeInTheDocument();
});

test('shows unavailable evidence honestly, escapes source text and rejects unsafe source links', () => {
  render(<ResearchReport report={body} sources={[source('<img src=x onerror=alert(1)>', { status: 'missing', url: 'javascript:alert(1)' })]} />);
  open('S1'); const modal = within(screen.getByRole('dialog'));
  expect(modal.getByText(/引用编号不能作为有效事实依据/)).toBeInTheDocument();
  expect(modal.getByLabelText('引用原始内容')).toHaveTextContent('<img src=x onerror=alert(1)>');
  expect(modal.queryByRole('link')).not.toBeInTheDocument();
  expect(modal.getByLabelText('引用原始内容').querySelector('img')).toBeNull();
});

test('previews large evidence, expands it explicitly and preserves the full original', () => {
  const content = '保留正文'.repeat(2000) + '末尾记录'; const snapshot = source(content);
  render(<ResearchReport report={body} sources={[snapshot]} />); open('S1');
  const modal = within(screen.getByRole('dialog'));
  expect(modal.getByLabelText('引用原始内容').textContent).toHaveLength(6000);
  expect(modal.getByLabelText('引用原始内容')).not.toHaveTextContent('末尾记录');
  fireEvent.click(modal.getByRole('button', { name: /展开完整快照/ }));
  expect(modal.getByLabelText('引用原始内容')).toHaveTextContent('末尾记录');
  expect(snapshot.content).toBe(content);
});

test('portfolio R numbers retain their original indices and nested stock citations retain their own scope', () => {
  const portfolioBody = { ...body, summary: '逐股判断 [R2]', support: ['组合事实 [P1]'], counter: ['非法跨域 [S1]'] };
  render(<ResearchReport report={portfolioBody} scopeTitle="组合" portfolio={{ createdAt: '2026-12-01T07:00:00Z', stocks: [
    { code: 'sh600519', name: '未完成甲', error: '缺少报告' },
    { code: 'sz000001', name: '已完成乙', report: body, reusedFrom: 'old', evidence: { code: 'sz000001', name: '乙', capturedAt: '2026-11-30T07:00:00Z', limitations: [], sources: [source('乙的冻结来源')] } },
  ] }} />);
  open('R2');
  const modal = within(screen.getByRole('dialog', { name: '引用 [R2] · 组合' }));
  expect(modal.getByText('已完成乙 · sz000001')).toBeInTheDocument();
  expect(modal.getByText(/复用了历史报告/)).toBeInTheDocument();
  fireEvent.click(modal.getAllByRole('button', { name: '查看引用 S1' })[0]);
  const nested = within(screen.getByRole('dialog', { name: '引用 [S1] · 已完成乙 · sz000001' }));
  expect(nested.getByText('乙的冻结来源')).toBeInTheDocument();
});

test('portfolio-level S references do not resolve against constituent stock sources', () => {
  render(<ResearchReport report={body} portfolio={{ createdAt: '', stocks: [{ code: 'sh600519', name: '甲', report: body,
    evidence: { code: 'sh600519', name: '甲', capturedAt: '', limitations: [], sources: [source('不得错误复用')] } }] }} />);
  open('S1'); const modal = within(screen.getByRole('dialog'));
  expect(modal.getByText(/没有保存该引用/)).toBeInTheDocument();
  expect(modal.queryByText('不得错误复用')).not.toBeInTheDocument();
});

test('P1 exposes only the saved objective metrics and a missing R1 remains unavailable', () => {
  const report = { ...body, summary: '组合 [P1]', support: ['未完成个股 [R1]'] };
  render(<ResearchReport report={report} scopeTitle="组合" portfolio={{ createdAt: '2026-12-01T07:00:00Z', stocks: [],
    exposure: { currencies: [], missingQuotes: ['sz000001'], unclassified: [], notes: ['覆盖不完整'] } }} />);
  open('P1'); let modal = within(screen.getByRole('dialog'));
  expect(modal.getByLabelText('组合指标快照')).toHaveTextContent('sz000001');
  expect(modal.getByText(/缺失数据不代表没有风险/)).toBeInTheDocument();
  fireEvent.click(modal.getByRole('button', { name: 'Close' })); open('R1'); modal = within(screen.getByRole('dialog'));
  expect(modal.getByText(/没有保存该引用/)).toBeInTheDocument();
});
