import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import AuthorReview from './author-review';
import { postMessage } from '@/utils/common';
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const emit = (command: string, data: any) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command, data } })); });
const article = { id: 'one', title: '作者盘后观点', author: '样本作者', source: 'manual', publishedAt: '2026-11-30T16:30:00Z', importedAt: '2026-12-01T02:00:00Z' };
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addListener() {}, removeListener() {} }) });
  const style = window.getComputedStyle; window.getComputedStyle = element => style(element);
});
beforeEach(() => jest.clearAllMocks());
test('changes archive page sizes, resets to page one and keeps the selector on a single page', async () => {
  const { container } = render(<AuthorReview />);
  const articles = Array.from({ length: 115 }, (_, i) => ({ ...article, id: String(i), title: '文章-' + i }));
  const show = (count: number) => emit('authorReviewState', { syncing: false, articles: articles.slice(0, count) });
  const rows = () => container.querySelectorAll('tr[data-row-key]').length;
  const selectSize = async (size: number) => {
    fireEvent.mouseDown(container.querySelector('.ant-pagination-options-size-changer .ant-select-selector')!);
    fireEvent.click(await screen.findByText(size + ' / page', { selector: '.ant-select-item-option-content' }));
    expect(rows()).toBe(size);
    expect(screen.getByText('文章-0')).toBeInTheDocument();
  };
  show(115);
  expect(rows()).toBe(10);
  fireEvent.click(container.querySelector('.ant-pagination-item-2')!);
  expect(screen.getByText('文章-10')).toBeInTheDocument();
  await selectSize(20);
  await selectSize(50);
  await selectSize(100);
  fireEvent.click(container.querySelector('.ant-pagination-item-2')!);
  expect(rows()).toBe(15);
  show(32);
  expect(rows()).toBe(32);
  await selectSize(10);
}, 30000);
test('imports author evidence, preserves failed drafts and closes only after successful persistence', () => {
  render(<AuthorReview />); expect(postMessage).toHaveBeenCalledWith('getAuthorReview');
  fireEvent.click(screen.getByRole('button', { name: '导入文章' }));
  for (const [label, value] of [['文章作者', '样本作者'], ['文章标题', '观点'], ['文章正文', '需要后续验证的作者观点'], ['文章发布时间', '2026-11-30T22:00']]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: '保存归档' }));
  expect(postMessage).toHaveBeenCalledWith('importAuthorArticle', expect.objectContaining({ author: '样本作者', content: '需要后续验证的作者观点', publishedAt: '2026-11-30T14:00:00.000Z' }));
  emit('authorReviewResult', { success: false, error: '保存失败' }); expect(screen.getByLabelText('文章正文')).toHaveValue('需要后续验证的作者观点');
  emit('authorReviewResult', { success: true, action: 'import', added: 0 }); expect(screen.getByText('相同内容已归档，无需重复导入')).toBeInTheDocument();
});
test('publication filtering uses Shanghai dates and never substitutes import times for unknown publication dates', () => {
  render(<AuthorReview />); emit('authorReviewState', { syncing: false, articles: [article, { ...article, id: 'unknown', title: '未知发布时间', publishedAt: undefined }] });
  fireEvent.change(screen.getByLabelText('文章起始日期'), { target: { value: '2026-12-01' } });
  fireEvent.change(screen.getByLabelText('文章截止日期'), { target: { value: '2026-12-01' } });
  expect(screen.getByText('作者盘后观点')).toBeInTheDocument(); expect(screen.queryByText('未知发布时间')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('文章截止日期'), { target: { value: '2026-11-30' } });
  expect(screen.queryByText('作者盘后观点')).not.toBeInTheDocument();
});
test('opens archived plain text and ignores late detail responses after closing', () => {
  render(<AuthorReview />); emit('authorReviewState', { syncing: false, articles: [article] });
  fireEvent.click(screen.getByRole('button', { name: '作者盘后观点' }));
  expect(postMessage).toHaveBeenCalledWith('selectAuthorArticle', { id: 'one' });
  emit('authorArticleDetail', { ...article, content: '<script>plain author content</script>', url: 'https://example.invalid/article' });
  expect(screen.getByText('<script>plain author content</script>')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '打开原文' })); expect(postMessage).toHaveBeenCalledWith('openAuthorArticle', { id: 'one' });
  fireEvent.click(within(screen.getByRole('dialog', { name: '归档文章' })).getByRole('button', { name: 'Close' }));
  emit('authorArticleDetail', { ...article, content: '迟到内容不能重新打开' });
  expect(screen.queryByText('迟到内容不能重新打开')).not.toBeInTheDocument();
});
test('displays per-author sync failures and skipped records while preserving other archived articles', () => {
  render(<AuthorReview />); fireEvent.click(screen.getByRole('button', { name: '同步雪球关注作者' }));
  expect(postMessage).toHaveBeenCalledWith('syncAuthorArticles', undefined);
  emit('authorReviewState', { articles: [article], syncing: false, lastSync: { at: article.importedAt, added: 1, duplicates: 2, authors: [{ id: '123', received: 0, skipped: 0, error: 'HTTP 403，请更新 Cookie' }] } });
  expect(screen.getByText(/HTTP 403/)).toBeInTheDocument(); expect(screen.getByText('作者盘后观点')).toBeInTheDocument();
});
