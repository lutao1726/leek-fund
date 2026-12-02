import React, { useEffect, useState } from 'react';
import { Button, Space, Typography } from 'antd';
import { postMessage } from '@/utils/common';

let serial = 0;
export default function StockEventAgentEntry({ code, id, page, fetchedAt }: { code: string; id: string; page: number; fetchedAt: string }) {
  const [requestId, setRequestId] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!requestId) return;
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command !== 'stockEventAgentPrepared' || data?.requestId !== requestId) return;
      setRequestId(''); setError(data.success ? '' : data.error || '事件研究入口打开失败');
    };
    window.addEventListener('message', receive);
    postMessage('prepareStockEventAgent', { requestId, code, id, page, fetchedAt });
    return () => window.removeEventListener('message', receive);
  }, [requestId, code, id, page, fetchedAt]);
  return <Space direction="vertical" size={0}>
    <Button size="small" loading={!!requestId} onClick={() => { setError(''); setRequestId(`event-entry-${Date.now()}-${++serial}`); }}>解读此事件</Button>
    {error && <span role="alert"><Typography.Text type="danger">{error}</Typography.Text></span>}
  </Space>;
}
