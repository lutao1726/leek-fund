import React, { useEffect, useState } from 'react';
import { Button, Space, Typography } from 'antd';
import { postMessage } from '@/utils/common';

let serial = 0;
export default function InformationExport({ exportId, recordIds, disabled }: { exportId?: string; recordIds: string[]; disabled: boolean }) {
  const [request, setRequest] = useState<{ requestId: string; exportId: string; recordIds: string[] }>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!request) return;
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command !== 'stockInformationExported' || data?.requestId !== request.requestId) return;
      setRequest(undefined);
      if (!data.success) setError(data.error || '资料导出失败');
      else setStatus(data.cancelled ? '已取消导出' : `已导出 ${data.count} 条记录`);
    };
    window.addEventListener('message', receive);
    postMessage('exportStockInformation', request);
    return () => window.removeEventListener('message', receive);
  }, [request]);
  return <Space direction="vertical" size={0}>
    <Button disabled={disabled || !exportId} loading={!!request} onClick={() => {
      if (!exportId) return;
      setStatus(''); setError(''); setRequest({ requestId: `information-export-${Date.now()}-${++serial}`, exportId, recordIds: [...recordIds] });
    }}>导出当前记录</Button>
    {error && <span role="alert"><Typography.Text type="danger">{error}</Typography.Text></span>}
    {status && <span role="status"><Typography.Text type="secondary">{status}</Typography.Text></span>}
  </Space>;
}
