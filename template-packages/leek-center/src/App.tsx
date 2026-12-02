import { Layout } from 'antd';
import LHeader from './components/layout/Header';
import LFooter from './components/layout/Footer';
import routes from './router-config';
import { Switch, Route, Redirect, useLocation, useHistory } from 'react-router-dom';
import React, { Suspense, useEffect } from 'react';
import { postMessage } from './utils/common';
import state from './stores';
import { applyWebviewNavigation } from './utils/webviewNavigation';
import ReturnToSource from './components/return-to-source';
import { agentDrafts } from './utils/agentDrafts';
const { Content } = Layout;

function App() {
  const location = useLocation();
  const history = useHistory();
  useEffect(() => {
    const navigate = (event: MessageEvent) => {
      agentDrafts.receive(event.data);
      applyWebviewNavigation(event.data, history, code => {
        const selected = state.stock.stocks.find(item => item.info.code === code);
        if (selected) state.stock.setStockPanelInfo(selected);
      });
    };
    window.addEventListener('message', navigate);
    return () => window.removeEventListener('message', navigate);
  }, [history]);
  useEffect(() => {
    const update = (event: MessageEvent) => {
      if (event.data?.command === 'presentationSettings') document.body.classList.toggle('mode-moyu', event.data.data.settings.bossMode === true);
      if (event.data?.command === 'presentationChanged') document.body.classList.toggle('mode-moyu', event.data.data.bossMode === true);
    };
    window.addEventListener('message', update); postMessage('getPresentationSettings');
    return () => window.removeEventListener('message', update);
  }, []);
  const hideLayoutPaths = ['/ai-config', '/xuangubao-news'];
  const isHideLayout = hideLayoutPaths.includes(location.pathname) || (location.pathname === '/agent' && (window as any).leekAgentStandalone === true);

  return (
    <Layout>
      {!isHideLayout && <LHeader></LHeader>}
      <Content style={!isHideLayout ? { marginTop: 50, minHeight: 'calc(100vh - 86px)' } : { minHeight: '100vh' }}>
        {['/agent', '/research'].includes(location.pathname.replace(/\/$/, '')) && <ReturnToSource />}
        <Suspense fallback={<div>加载中...</div>}><Switch>
          {routes.map((routeConfig) => (
            <Route
              key={
                (Array.isArray(routeConfig.path)
                  ? routeConfig.path.join(',')
                  : routeConfig.path) as any
              }
              {...routeConfig}
            ></Route>
          ))}
          <Redirect from="/" to="/my-stocks"></Redirect>
        </Switch></Suspense>
      </Content>
      {!isHideLayout && <LFooter></LFooter>}
    </Layout>
  );
}

export default App;
