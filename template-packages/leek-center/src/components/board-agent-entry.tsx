import React, { useEffect, useState } from 'react';
import { Button, Space, Typography } from 'antd';
import { postMessage } from '@/utils/common';

let serial = 0;
export default function BoardAgentEntry({ code, stockCode }: { code: string; stockCode?: string }) {
  const [request, setRequest] = useState<{ code: string; stockCode?: string; requestId: string }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!request) return;
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command !== 'boardAgentPrepared' || data?.requestId !== request.requestId) return;
      setRequest(undefined); setError(data.success ? '' : data.error || '板块研究入口打开失败');
    };
    window.addEventListener('message', receive); postMessage('prepareBoardAgent', request);
    return () => window.removeEventListener('message', receive);
  }, [request]);
  if (!/^BK\d{4}$/i.test(code) || (stockCode !== undefined && !/^(sh|sz|bj)\d{6}$/i.test(stockCode))) return null;
  return <Space direction="vertical" size={0}>
    <Button size="small" loading={!!request} onClick={() => { setError(''); setRequest({ code: code.toUpperCase(), ...(stockCode ? { stockCode: stockCode.toLowerCase() } : {}), requestId: `board-entry-${Date.now()}-${++serial}` }); }}>{stockCode ? '研究板块联动' : '解读板块'}</Button>
    {error && <span role="alert"><Typography.Text type="danger">{error}</Typography.Text></span>}
  </Space>;
}
