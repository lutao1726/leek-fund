import { startProxyServer } from './proxyService/proxyService';
import { randomBytes } from 'crypto';
import { ViewColumn, WebviewPanel } from 'vscode';
import ReusedWebviewPanel from './ReusedWebviewPanel';
import stockTrendPic from './stockTrendPic';
import globalState from '../globalState';
import { getEastMoneyHost } from './proxyService/proxyConfig';
import { installBossMode } from './bossMode';
import { CandleSnapshot, watchCandles, TrendSnapshot, watchStockTrend } from '../service/stockTrendData';
import { localTrendMarkup, localTrendScript, localTrendStyles } from './localStockTrend';
import Log from '../shared/log';

interface TrendSession {
  id: string;
  code: string;
  symbol: string;
  openPicture: () => void;
  watch?: AbortController;
  snapshot?: TrendSnapshot;
  detailsVersion: number;
}

const sessions = new WeakMap<WebviewPanel, TrendSession>();

async function detailsUrl(code: string, stockCode: string) {
  if (/^(nf|hf)_/.test(stockCode)) {
    return `https://finance.sina.com.cn/futures/quotes/${encodeURIComponent(stockCode.slice(3).toUpperCase())}.shtml`;
  }
  await startProxyServer().catch(error => Log.error('Proxy unavailable:', error));
  const market = stockCode.startsWith('sh') || stockCode.startsWith('gb_') ? '1' :
    stockCode.startsWith('hk') ? '116' : stockCode.startsWith('usr_') ? '105' : '0';
  const symbol = encodeURIComponent(code.slice(1));

  if (globalState.kLineChartSwitch && (market === '1' || market === '0') &&
      !stockCode.startsWith('sh000') && !stockCode.startsWith('sz399')) {
    return `${getEastMoneyHost()}/basic/h5chart-iframe.html?code=${symbol}&market=${market}`;
  }

  return `${getEastMoneyHost()}/basic/full.html?mcid=${market}.${symbol}`;
}

function stopWatch(session?: TrendSession) {
  session?.watch?.abort();
  if (session) session.watch = undefined;
}

function stockTrend(code: string, name: string, stockCode: string) {
  if (['0dji', '0ixic', '0inx'].includes(code) || /^恒生.*指数$/.test(name)) {
    return stockTrendPic(code, name, stockCode);
  }
  const symbol = stockCode.toLowerCase();
  const isFuture = /^(nf|hf)_/.test(symbol);
  const local = /^(sh|sz|bj)\d{6}$/.test(symbol);
  const hasPicture = !symbol.startsWith('hf_');
  const tabTitle = !isFuture ? `股票实时走势(${code})` : `期货实时走势(${name})`;
  const panel = ReusedWebviewPanel.create('stockTrendWebview', tabTitle, ViewColumn.One, {
    enableScripts: true,
  });

  if (!sessions.has(panel)) {
    const listener = panel.webview.onDidReceiveMessage(message => {
      const session = sessions.get(panel);
      if (!session || message?.id !== session.id) return;
      if (message.command === 'stockTrendPicture') session.openPicture();
      if (message.command === 'stockTrendStop') stopWatch(session);
      if (message.command === 'stockTrendDetails') {
        const version = ++session.detailsVersion;
        void detailsUrl(session.code, session.symbol).then(url => {
          if (sessions.get(panel) === session && session.detailsVersion === version) {
            void panel.webview.postMessage({ command: 'stockTrendDetails', id: session.id, url });
          }
        });
      }
      if (message.command === 'stockTrendWatch' && panel.visible) {
        if (session.watch && !message.restart) return;
        stopWatch(session);
        const watch = new AbortController();
        session.watch = watch;
        const period = message.period;
        if (period === 'day' || period === 'week' || period === 'month') {
          const send = (candles?: CandleSnapshot) => {
            if (session.watch !== watch || watch.signal.aborted) return;
            void panel.webview.postMessage({ command: 'stockTrendUpdate', id: session.id, period, candles,
              status: candles ? 'polling' : 'error' });
          };
          void watchCandles(session.symbol, period, watch.signal, send).catch(() => send());
          return;
        }
        const publish = (snapshot: TrendSnapshot | undefined, status: 'live' | 'polling' | 'error') => {
          if (session.watch !== watch || watch.signal.aborted) return;
          session.snapshot = snapshot ?? session.snapshot;
          void panel.webview.postMessage({ command: 'stockTrendUpdate', id: session.id, snapshot: session.snapshot, status });
        };
        void watchStockTrend(session.symbol, watch.signal, publish, session.snapshot).catch(error => {
          if (!watch.signal.aborted) {
            Log.error('Stock trend request failed:', error);
            publish(undefined, 'error');
            stopWatch(session);
          }
        });
      }
    });
    const visibility = panel.onDidChangeViewState(() => {
      if (!panel.visible) stopWatch(sessions.get(panel));
    });
    panel.onDidDispose(() => {
      stopWatch(sessions.get(panel));
      sessions.delete(panel);
      listener.dispose();
      visibility.dispose();
    });
  }
  stopWatch(sessions.get(panel));
  const viewId = randomBytes(16).toString('hex');
  sessions.set(panel, {
    id: viewId,
    code,
    symbol,
    detailsVersion: 0,
    openPicture: () => {
      if (hasPicture) stockTrendPic(code, name, symbol);
    },
  });

  panel.webview.html = `
  <!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>股票走势</title>
    <style>
    .vscode-dark #stock-chart, .vscode-high-contrast #stock-chart {
      filter: invert(100%) hue-rotate(180deg);
    }
    .chart-actions {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      justify-content: flex-end;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 8px;
      min-height: 32px;
      padding: 0 0 6px 116px;
      background: var(--vscode-editor-background);
    }
    .chart-actions span { color: var(--vscode-descriptionForeground); }
    .chart-actions button {
      padding: 4px 10px;
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: 3px;
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      cursor: pointer;
    }
    .chart-actions button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .chart-actions button:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
    ${local ? localTrendStyles : ''}
    </style>
  </head>
  <body>
    <div class="chart-actions">
      ${local ? '<button id="toggle-trend-details" type="button" aria-expanded="false">完整行情 / K 线</button>' : ''}
      <button id="retry-chart" type="button">重试</button>
      ${hasPicture ? '<button id="open-chart-picture" type="button">图片版</button>' : ''}
    </div>
    ${local ? localTrendMarkup : ''}
    <div id="trend-details" style="overflow-x:auto" ${local ? 'hidden' : ''}>
      <iframe
      id="stock-chart"
      title="实时走势图"
      frameborder="0"
      style="width: 100%; min-width: 1320px; height: 900px"
    ></iframe>
    </div>
  </body>
</html>

  `;
  installBossMode(panel, `
    const viewId = ${JSON.stringify(viewId)};
    const post = (command, options) => api.postMessage({ command, id: viewId, ...options });
    const local = ${local};
    const details = document.getElementById('trend-details');
    ${local ? localTrendScript : ''}
    const toggle = document.getElementById('toggle-trend-details');
    const requestDetails = () => post('stockTrendDetails');
    toggle?.addEventListener('click', () => {
      const show = details.hidden;
      details.hidden = !show;
      document.getElementById('local-trend').hidden = show;
      toggle.textContent = show ? '返回本地走势' : '完整行情 / K 线';
      toggle.setAttribute('aria-expanded', String(show));
      if (show) {
        post('stockTrendStop');
        requestDetails();
      } else {
        document.getElementById('stock-chart').removeAttribute('src');
        post('stockTrendWatch', { period });
        drawTrend();
      }
    });
    document.getElementById('retry-chart').addEventListener('click', () => {
      if (!details.hidden) { requestDetails(); return; }
      trendStatus.textContent = '正在重新请求行情…';
      post('stockTrendWatch', { restart: true, period });
    });
    document.getElementById('open-chart-picture')?.addEventListener('click', () => {
      post('stockTrendPicture');
    });
    window.addEventListener('message', event => {
      const message = event.data;
      if (message?.id !== viewId) return;
      if (message.command === 'stockTrendUpdate' && details.hidden) updateTrend(message);
      if (message.command === 'stockTrendDetails' && !details.hidden) {
        const chart = document.getElementById('stock-chart');
        const replacement = chart.cloneNode();
        replacement.src = message.url;
        chart.replaceWith(replacement);
      }
    });
    if (local) {
      const syncVisibility = () => {
        post(document.hidden || !details.hidden ? 'stockTrendStop' : 'stockTrendWatch', { period });
      };
      document.addEventListener('visibilitychange', syncVisibility);
      syncVisibility();
    } else requestDetails();
  `);
}

export default stockTrend;
