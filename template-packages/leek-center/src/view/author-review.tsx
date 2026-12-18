import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, message, Modal, Popconfirm, Select, Space, Table, Tag, Typography } from 'antd';
import type { AuthorArticle, AuthorReviewState } from '../../../../src/shared/authorReview';
import { postMessage } from '@/utils/common';
import AuthorConsensus from '@/components/author-consensus';
const time = (value?: string) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '未提供';
const day = (value?: string) => value ? new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 10) : '';
const empty = () => ({ author: '', title: '', content: '', url: '', publishedAt: '' });
export default function AuthorReview() {
  const [state, setState] = useState<AuthorReviewState>({ articles: [], syncing: false });
  const [pagination, setPagination] = useState({ current: 1, pageSize: 10 });
  const [articleIds, setArticleIds] = useState<string[]>([]);
  const [query, setQuery] = useState(''), [author, setAuthor] = useState<string>();
  const [since, setSince] = useState(''), [until, setUntil] = useState('');
  const [draft, setDraft] = useState<ReturnType<typeof empty>>();
  const [selected, setSelected] = useState<string>(), [detail, setDetail] = useState<AuthorArticle>();
  const selectedRef = useRef<string>();
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command === 'authorReviewState') {
        setState(data);
        setArticleIds(ids => ids.filter(id => data.articles.some((item: AuthorArticle) => item.id === id)));
        if (selectedRef.current && !data.articles.some((item: AuthorArticle) => item.id === selectedRef.current)) { selectedRef.current = undefined; setSelected(undefined); setDetail(undefined); }
      }
      if (command === 'authorArticleDetail' && data.id === selectedRef.current) setDetail(data);
      if (command === 'authorReviewResult') {
        setBusy(false); setError(data.success ? '' : data.error);
        if (data.success && data.action === 'import') { setDraft(undefined); setNotice(data.added ? '文章已归档' : '相同内容已归档，无需重复导入'); }
      }
    };
    window.addEventListener('message', receive); postMessage('getAuthorReview');
    return () => { selectedRef.current = undefined; window.removeEventListener('message', receive); };
  }, []);
  const action = (command: string, data?: object) => { setBusy(true); setError(''); setNotice(''); postMessage(command, data); };
  const edit = (field: keyof ReturnType<typeof empty>, value: string) => setDraft(row => row && ({ ...row, [field]: value }));
  const articles = state.articles.filter(row => (!author || row.author === author) && `${row.title} ${row.author}`.toLowerCase().includes(query.toLowerCase()) &&
    ((!since && !until) || (!!row.publishedAt && (!since || day(row.publishedAt) >= since) && (!until || day(row.publishedAt) <= until))))
    .sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || '') || b.importedAt.localeCompare(a.importedAt));
  return <div style={{ padding: 24, maxWidth: 1500, margin: '0 auto' }}>
    <Typography.Title level={3}>作者复盘库</Typography.Title>
    <Typography.Paragraph type="secondary">归档作者文章，保留原文链接、发布时间与导入时间。内容代表作者观点，尚未独立核验；收集和查看文章不调用 AI，观点整理需显式启动。</Typography.Paragraph>
    <Space wrap style={{ marginBottom: 16 }}>
      <Button type="primary" disabled={busy || state.readOnly} onClick={() => { setError(''); setDraft(empty()); }}>导入文章</Button>
      <Button disabled={busy || state.readOnly} loading={state.syncing} onClick={() => action('syncAuthorArticles')}>同步雪球关注作者</Button>
      <Button disabled={busy} onClick={() => postMessage('getAuthorReview')}>刷新归档</Button>
      <span>已归档 {state.articles.length}/300 篇</span>
    </Space>
    <Typography.Paragraph type="secondary">同步沿用“雪球关注用户”与 Cookie 设置，每次读取最多20位作者各自最近一页，不补齐全部历史。内容以时间线接口返回为准，可能为节选，请核对原文。超长或格式无效记录会跳过并计数；同一链接正文变化会另存版本。</Typography.Paragraph>
    {(error || state.error) && <Alert type="error" showIcon message={error || state.error} style={{ marginBottom: 12 }} />}
    {notice && <Alert type="success" message={notice} style={{ marginBottom: 12 }} />}
    {state.lastSync && <Alert type={state.lastSync.authors.some(row => row.error || row.skipped) ? 'warning' : 'info'} style={{ marginBottom: 16 }}
      message={`最近同步 ${time(state.lastSync.at)} · 新增 ${state.lastSync.added} · 重复 ${state.lastSync.duplicates}`}
      description={state.lastSync.authors.map(row => <div key={row.id}>作者 {row.id} · 返回 {row.received} · 跳过 {row.skipped}{row.error && ` · ${row.error}`}</div>)} />}
    <Space wrap style={{ marginBottom: 12 }}>
      <Input.Search aria-label="搜索归档文章" placeholder="搜索标题或作者" allowClear value={query} onChange={event => setQuery(event.target.value)} style={{ width: 240 }} />
      <Select aria-label="筛选归档作者" placeholder="全部作者" allowClear value={author} onChange={setAuthor} style={{ minWidth: 180 }} options={Array.from(new Set(state.articles.map(row => row.author))).map(value => ({ value, label: value }))} />
      <Input aria-label="文章起始日期" type="date" value={since} onChange={event => setSince(event.target.value)} />
      <Input aria-label="文章截止日期" type="date" value={until} onChange={event => setUntil(event.target.value)} />
    </Space>
    <Typography.Paragraph type="secondary">时间筛选使用北京时间的文章发布时间；未提供发布时间的文章仅在未设置日期筛选时显示。</Typography.Paragraph>
    <AuthorConsensus articles={state.articles.filter(row => articleIds.includes(row.id))} />
    <Table rowKey="id" rowSelection={{ selectedRowKeys: articleIds, onChange: keys => {
      if (keys.length > 20) message.warning('最多选择 20 篇文章，已保留前 20 篇');
      setArticleIds(keys.slice(0, 20) as string[]);
    }, getCheckboxProps: row => ({ disabled: articleIds.length >= 20 && !articleIds.includes(row.id) }) }} dataSource={articles} pagination={{
      ...pagination, showSizeChanger: true, pageSizeOptions: ['10', '20', '50', '100'],
      hideOnSinglePage: articles.length <= 10,
      onChange: (current, pageSize = pagination.pageSize) =>
        setPagination({ current: pageSize === pagination.pageSize ? current : 1, pageSize }),
    }} scroll={{ x: 800 }} columns={[
      { title: '文章', render: (_, row) => <Button type="link" onClick={() => { selectedRef.current = row.id; setSelected(row.id); setDetail(undefined); postMessage('selectAuthorArticle', { id: row.id }); }}>{row.title}</Button> },
      { title: '作者', dataIndex: 'author' }, { title: '来源', render: (_, row) => <Tag>{row.source === 'xueqiu' ? '雪球' : '手动导入'}</Tag> },
      { title: '发布时间', render: (_, row) => time(row.publishedAt) }, { title: '归档时间', render: (_, row) => time(row.importedAt) },
      { title: '操作', render: (_, row) => <Space><Button onClick={() => postMessage('exportAuthorArticle', { id: row.id })}>导出</Button><Popconfirm title="删除这篇本机归档文章？" onConfirm={() => action('deleteAuthorArticle', { id: row.id })}><Button danger disabled={busy || state.readOnly}>删除</Button></Popconfirm></Space> },
    ]} />
    <Modal title="导入作者文章" visible={!!draft} width={800} destroyOnClose confirmLoading={busy} cancelButtonProps={{ disabled: busy }} onCancel={() => !busy && setDraft(undefined)} okText="保存归档" cancelText="取消" onOk={() => {
      if (!draft) return;
      const date = draft.publishedAt ? Date.parse(draft.publishedAt + '+08:00') : undefined;
      if (date !== undefined && !Number.isFinite(date)) { setError('请输入有效的文章发布时间'); return; }
      const publishedAt = date === undefined ? undefined : new Date(date).toISOString();
      action('importAuthorArticle', { ...draft, publishedAt });
    }}>
      <Space direction="vertical" style={{ width: '100%' }}>
        <Input aria-label="文章作者" placeholder="作者（必填）" value={draft?.author} maxLength={100} onChange={event => edit('author', event.target.value)} />
        <Input aria-label="文章标题" placeholder="标题（必填）" value={draft?.title} maxLength={200} onChange={event => edit('title', event.target.value)} />
        <Input aria-label="原文链接" placeholder="原文链接（可留空，不会自动抓取网页）" value={draft?.url} onChange={event => edit('url', event.target.value)} />
        <Typography.Text>发布时间（北京时间，可留空）</Typography.Text><Input aria-label="文章发布时间" type="datetime-local" value={draft?.publishedAt} onChange={event => edit('publishedAt', event.target.value)} />
        <Input.TextArea aria-label="文章正文" placeholder="粘贴文章正文（必填，最多20000字）" rows={12} maxLength={20000} value={draft?.content} onChange={event => edit('content', event.target.value)} />
        {error && <Alert type="error" message={error} />}
      </Space>
    </Modal>
    <Modal visible={!!selected} title="归档文章" width={900} footer={null} onCancel={() => { selectedRef.current = undefined; setSelected(undefined); setDetail(undefined); }} destroyOnClose>
      {detail ? <><Typography.Title level={4}>{detail.title}</Typography.Title><Typography.Paragraph>{detail.author} · 发布 {time(detail.publishedAt)} · 归档 {time(detail.importedAt)}</Typography.Paragraph>
        {detail.url && <Button onClick={() => postMessage('openAuthorArticle', { id: detail.id })}>打开原文</Button>}
        <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginTop: 16 }}>{detail.content}</Typography.Paragraph></> : <Typography.Text>{error || '正在读取归档…'}</Typography.Text>}
    </Modal>
  </div>;
}
