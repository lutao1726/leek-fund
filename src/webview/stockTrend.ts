import { startProxyServer } from './proxyService/proxyService';
import { randomBytes } from 'crypto';
import { ViewColumn, WebviewPanel } from 'vscode';
import ReusedWebviewPanel from './ReusedWebviewPanel';
import stockTrendPic from './stockTrendPic';
import globalState from '../globalState';
import { getEastMoneyHost } from './proxyService/proxyConfig';
import { installBossMode } from './bossMode';

const pictureActions = new WeakMap<WebviewPanel, { id: string; open: () => void }>();

async function stockTrend(code: string, name: string, stockCode: string) {
  if (['0dji', '0ixic', '0inx'].includes(code)) {
    return stockTrendPic(code, name, stockCode);
  }
  if (/^恒生.*指数$/.test(name)) {
    return stockTrendPic(code, name, stockCode);
  }
  await startProxyServer().catch(error => console.error('Proxy unavailable:', error));
  stockCode = stockCode.toLowerCase();
  const pictureStockCode = stockCode;
  let market = '1';
  if (stockCode.indexOf('hk') === 0) {
    market = '116';
  } else if (stockCode.indexOf('gb_') === 0) {
    stockCode = stockCode.replace('gb_', '.');
  } else if (stockCode.indexOf('usr_') === 0) {
    stockCode = stockCode.replace('usr_', '');
    market = '105';
  } else {
    market = stockCode.substring(0, 2) === 'sh' ? '1' : '0';
  }

  let mcid = market + '.' + code.substr(1);
  let url = `${getEastMoneyHost()}/basic/full.html?mcid=${mcid}`;

  if (!!globalState.kLineChartSwitch) {
    if (
      (market === '1' || market === '0') &&
      stockCode.indexOf('sh000') !== 0 &&
      stockCode.indexOf('sz399') !== 0
    ) {
      // 沪深股票详情地址可查看盘前盘后指数、买五卖五、筹码分布
      url = `${getEastMoneyHost()}/basic/h5chart-iframe.html?code=${code.substr(1)}&market=${market}`;
    }
  }

  // TODO：问题1. 需要选择合适的显示页面。上面的 eastmoney 网站不支持期货，market 113在这个网页上不支持。
  // 问题 2. 如果选用东财传统网页，存在交易代码不一致问题。例如甲醇 `MA2201` 在东财上的代码为 `MA201`，`PVC又是 v2201`
  // 直接采用新浪财经网址，去除 nf的显示
  const isFuture = /nf_/.test(stockCode) || /hf_/.test(stockCode);
  if (isFuture) {
    stockCode = stockCode.replace('nf_', '').replace('hf_', '').toUpperCase();
    url = `https://finance.sina.com.cn/futures/quotes/${stockCode}.shtml`;
  }

  let tabTitle = !isFuture ? `股票实时走势(${code})` : `期货实时走势(${name})`;
  const panel = ReusedWebviewPanel.create('stockTrendWebview', tabTitle, ViewColumn.One, {
    enableScripts: true,
  });

  if (!pictureActions.has(panel)) {
    const listener = panel.webview.onDidReceiveMessage(message => {
      const action = pictureActions.get(panel);
      if (message?.command === 'stockTrendPicture' && action && message.id === action.id) {
        action.open();
      }
    });
    panel.onDidDispose(() => listener.dispose());
  }
  const pictureId = randomBytes(16).toString('hex');
  // The existing image view supports domestic futures only.
  const hasPicture = !pictureStockCode.startsWith('hf_');
  pictureActions.set(panel, {
    id: pictureId,
    open: () => {
      if (hasPicture) stockTrendPic(code, name, pictureStockCode);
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
    </style>
  </head>
  <body>
    <div class="chart-actions">
      <span>图表迟迟未显示？</span>
      <button id="retry-chart" type="button">重试</button>
      ${hasPicture ? '<button id="open-chart-picture" type="button">图片版</button>' : ''}
    </div>
    <div style="overflow-x:auto">
      <iframe
      id="stock-chart"
      title="实时走势图"
      src="${url}"
      frameborder="0"
      style="width: 100%; min-width: 1320px; height: 900px"
    ></iframe>
    </div>
  </body>
</html>

  `;
  installBossMode(panel, `
    document.getElementById('retry-chart').addEventListener('click', () => {
      const chart = document.getElementById('stock-chart');
      chart.replaceWith(chart.cloneNode());
    });
    document.getElementById('open-chart-picture')?.addEventListener('click', () => {
      api.postMessage({ command: 'stockTrendPicture', id: ${JSON.stringify(pictureId)} });
    });
  `);
}

export default stockTrend;
