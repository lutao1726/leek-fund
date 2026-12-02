import React from 'react';
import { Button } from 'antd';
import { useHistory, useLocation } from 'react-router-dom';
import { canReturnToNavigationSource } from '@/utils/webviewNavigation';

export default function ReturnToSource() {
  const history = useHistory(), location = useLocation();
  if (!canReturnToNavigationSource(history, location)) return null;
  return <div style={{ padding: '12px 24px 0', maxWidth: location.pathname.replace(/\/$/, '') === '/agent' ? 1100 : 1600, margin: '0 auto' }}>
    <Button size="small" onClick={() => { if (canReturnToNavigationSource(history)) history.goBack(); }}>返回来源页面</Button>
  </div>;
}
