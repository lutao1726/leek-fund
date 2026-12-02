import React, { useEffect, useState } from 'react';
import { Button, Space, Typography } from 'antd';
import type { ResearchContext } from '../../../../src/shared/researchContext';
import { postMessage } from '@/utils/common';

let sequence = 0;
export default function ResearchEntry({ code, name, context, disabled = false }: {
  code: string; name: string; context?: ResearchContext; disabled?: boolean;
}) {
  const [request, setRequest] = useState<{ requestId: string; code: string; name: string; context?: ResearchContext }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!request) return;
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command !== 'researchDraftResult' || data?.requestId !== request.requestId) return;
      setRequest(undefined); setError(data.success ? '' : data.error || '研究入口打开失败');
    };
    window.addEventListener('message', receive);
    postMessage('prepareStockResearch', request);
    return () => window.removeEventListener('message', receive);
  }, [request]);
  if (!/^(?:(?:sh|sz|bj)\d{6}|hk\d{5}|usr_[a-z0-9._-]+)$/i.test(code)) return null;
  return <Space direction="vertical" size={0}>
    <Button size="small" disabled={disabled} loading={!!request} onClick={() => { setError(''); setRequest({ requestId: `research-entry-${Date.now()}-${++sequence}`, code, name, ...(context ? { context: { ...context } } : {}) }); }}>研究此股</Button>
    {error && <span role="alert"><Typography.Text type="danger">{error}</Typography.Text></span>}
  </Space>;
}
