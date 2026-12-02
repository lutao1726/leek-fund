import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import ResearchHistoryChart from './research-history-chart';
import type { StockEvidence } from '../../../../src/shared/research';

const day = (index: number) => new Date(Date.UTC(2026, 7, 1 + index)).toISOString().slice(0, 10);
function evidence(count: number, options: { volumes?: string[]; price?: string; name?: string; capturedAt?: string } = {}): StockEvidence {
  return { code: 'sh600519', name: options.name || '测试股票', capturedAt: options.capturedAt || '2026-11-30T07:00:00Z', limitations: [], sources: [{
    id: 'S2', kind: 'price_history', title: '冻结历史来源', status: 'available', fetchedAt: '2026-11-30T07:00:00Z', asOf: day(count - 1),
    url: 'https://example.com/saved-history',
    content: '日期,开盘,收盘,最高,最低,成交量\n' + Array.from({ length: count }, (_, index) =>
      `${day(index)},${options.price || index + 9},${options.price || index + 10},${options.price || index + 11},${options.price || index + 8},${options.volumes ? options.volumes[index] || '' : index + 100}`).join('\n'),
  }] };
}
const chart = () => screen.getByRole('img', { name: '冻结日线价格、均线与成交量图' });
const details = () => screen.getByLabelText('所选日线明细');
const slider = () => screen.getByRole('slider', { name: '选择日线记录' });

test('renders frozen source metadata and computes moving averages before selecting a visible window', () => {
  render(<ResearchHistoryChart evidence={evidence(80)} />);
  expect(screen.getByText('冻结日线与成交量')).toBeInTheDocument();
  expect(screen.getByText('来源：[S2] 冻结历史来源')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '查看来源' })).toHaveAttribute('href', 'https://example.com/saved-history');
  expect(screen.getByText(/来源采集：.*北京时间/)).toBeInTheDocument();
  expect(screen.getByText(/证据采集：.*北京时间/)).toBeInTheDocument();
  expect(screen.getByText(/显示 60 \/ 80 条有效记录/)).toBeInTheDocument();
  expect(within(details()).getByText(day(79))).toBeInTheDocument();
  expect(chart().querySelector('path[data-series="average60"]')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '最近20条' }));
  fireEvent.keyDown(slider(), { key: 'Home' });
  expect(within(details()).getByText(day(60))).toBeInTheDocument();
  expect(within(details()).getByText('40.5')).toBeInTheDocument();
  expect(screen.getByText(/末条日线可能尚未完成/)).toBeInTheDocument();
  expect(screen.getByText(/横轴按有效记录等距排列/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '全部记录' }));
  expect(screen.getByText(/显示 80 \/ 80 条有效记录/)).toBeInTheDocument();
});

test('toggles each price series without losing the selected record', () => {
  render(<ResearchHistoryChart evidence={evidence(65)} />);
  fireEvent.keyDown(slider(), { key: 'Home' });
  for (const [label, key] of [['MA5', 'average5'], ['MA20', 'average20'], ['MA60', 'average60'], ['收盘字段', 'close']]) {
    fireEvent.click(screen.getByRole('checkbox', { name: label }));
    expect(chart().querySelector(`path[data-series="${key}"]`)).not.toBeInTheDocument();
    expect(within(details()).getByText(day(5))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: label }));
    expect(chart().querySelector(`path[data-series="${key}"]`)).toBeInTheDocument();
  }
});

test('supports range selection and left, right, Home and End keys by effective record', () => {
  render(<ResearchHistoryChart evidence={evidence(4)} />);
  expect(slider()).toHaveValue('3');
  fireEvent.keyDown(slider(), { key: 'Home' });
  expect(within(details()).getByText(day(0))).toBeInTheDocument();
  fireEvent.keyDown(slider(), { key: 'ArrowRight' });
  expect(within(details()).getByText(day(1))).toBeInTheDocument();
  fireEvent.keyDown(slider(), { key: 'ArrowLeft' });
  expect(within(details()).getByText(day(0))).toBeInTheDocument();
  fireEvent.keyDown(chart(), { key: 'End' });
  expect(within(details()).getByText(day(3))).toBeInTheDocument();
  fireEvent.change(slider(), { target: { value: '2' } });
  expect(within(details()).getByText(day(2))).toBeInTheDocument();
  expect(slider()).toHaveAttribute('aria-valuetext', expect.stringContaining(day(2)));
});

test('selects dates by hovering and clicking in the responsive SVG coordinates', () => {
  render(<ResearchHistoryChart evidence={evidence(4)} />);
  const svg = chart();
  svg.getBoundingClientRect = () => ({ x: 10, y: 0, left: 10, top: 0, width: 410, height: 195, bottom: 195, right: 420, toJSON() {} });
  fireEvent.mouseMove(svg, { clientX: 48 });
  expect(within(details()).getByText(day(0))).toBeInTheDocument();
  fireEvent.click(svg, { clientX: 407 });
  expect(within(details()).getByText(day(3))).toBeInTheDocument();
});

test('does not draw a fabricated zero-volume bar for a missing value and shows missing OHLC and averages', () => {
  const snapshot = evidence(3, { volumes: ['', '0', '100'] });
  snapshot.sources[0].content = snapshot.sources[0].content.replace(`${day(0)},9,10,11,8,`, `${day(0)},,10,,,`);
  render(<ResearchHistoryChart evidence={snapshot} />);
  expect(chart().querySelector(`rect[data-date="${day(0)}"]`)).not.toBeInTheDocument();
  expect(chart().querySelector(`rect[data-date="${day(1)}"]`)).toHaveAttribute('data-volume', '0');
  fireEvent.keyDown(slider(), { key: 'Home' });
  expect(within(details()).getAllByText('未提供')).toHaveLength(7);
  expect(screen.getByText(/成交量使用供应商原始单位，未换算为股或手/)).toBeInTheDocument();
});

test.each([
  ['one point', 1, '10'], ['flat prices', 65, '10'], ['very large values', 65, '1e308'],
])('keeps finite SVG geometry for %s', (_, count, price) => {
  render(<ResearchHistoryChart evidence={evidence(count, { price, volumes: Array.from({ length: count }, () => '1e308') })} />);
  const svg = chart();
  expect(svg.innerHTML).not.toMatch(/NaN|Infinity/);
  const point = svg.querySelector('circle[data-series="close"]')!;
  expect(Number.isFinite(Number(point.getAttribute('cx')))).toBe(true);
  expect(Number.isFinite(Number(point.getAttribute('cy')))).toBe(true);
  expect(svg.querySelector('rect[data-volume]')).toBeInTheDocument();
});

test('resets the chosen record and range when another frozen evidence snapshot is shown', () => {
  const view = render(<ResearchHistoryChart evidence={evidence(80)} />);
  fireEvent.click(screen.getByRole('button', { name: '最近20条' }));
  fireEvent.keyDown(slider(), { key: 'Home' });
  const next = evidence(6, { name: '另一份冻结研究', capturedAt: '2026-12-01T07:00:00Z' });
  view.rerender(<ResearchHistoryChart evidence={next} />);
  expect(screen.getByRole('button', { name: '最近60条' })).toHaveAttribute('aria-pressed', 'true');
  expect(within(details()).getByText(day(5))).toBeInTheDocument();
  expect(slider()).toHaveValue('5');
});

test('shows a compact empty state for missing history with no misleading graph or selectors', () => {
  const snapshot = evidence(3); snapshot.sources[0].status = 'missing';
  render(<ResearchHistoryChart evidence={snapshot} />);
  expect(screen.getByRole('status')).toHaveTextContent('暂无可用的冻结日线');
  expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  expect(screen.queryByRole('img', { name: '冻结日线价格、均线与成交量图' })).not.toBeInTheDocument();
  expect(screen.getByText('没有可用的历史日线来源。')).toBeInTheDocument();
});
