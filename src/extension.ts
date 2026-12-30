/*--------------------------------------------------------------
 *  Copyright (c) Nicky<giscafer@outlook.com>. All rights reserved.
 *  Licensed under the BSD-3-Clause License.
 *  Github: https://github.com/giscafer
 *-------------------------------------------------------------*/

import { ConfigurationChangeEvent, ExtensionContext, TreeView, window, workspace } from 'vscode';
import { BinanceProvider } from './explorer/binanceProvider';
import BinanceService from './explorer/binanceService';
import { ForexProvider } from './explorer/forexProvider';
import { ForexService } from './explorer/forexService';
import { NewsProvider } from './explorer/newsProvider';
import { StockProvider } from './explorer/stockProvider';
import StockService from './explorer/stockService';
import globalState from './globalState';
import FlashNewsDaemon from './output/flash-news/FlashNewsDaemon';
import FlashNewsOutputServer from './output/flash-news/FlashNewsOutputServer';
import { registerCommandPaletteEvent, registerViewEvent } from './registerCommand';
import { HolidayHelper } from './shared/holidayHelper';
import { LeekFundConfig } from './shared/leekConfig';
import Log from './shared/log';
import { isStockTime } from './shared/utils';
import { events } from './shared/events';
import { ProfitStatusBar } from './statusbar/Profit';
import { StatusBar } from './statusbar/statusBar';
import { cacheStocksRemindData } from './webview/leekCenterView';
import { cacheStockPriceData } from './webview/setStockPrice';
import { disposeProxyServer } from './webview/proxyService/proxyService';
import { eastMoneyDataServer } from './service/eastmoney';
import { registerStockTools } from './registerStockTools';
import { research } from './service/research';
import { authorReview } from './service/authorReview';
import { initializeAuthorConsensus } from './service/authorConsensus';
import { initializeAuthorFollowup } from './service/authorFollowup';
import { webhook } from './service/webhook';
import { BlameQuotes } from './service/blame';
import { NewsPanel } from './webview/newsPanel';
import { marketData } from './service/marketData';
import { initializeBook } from './service/reviewBook';
import { initializeInsights } from './service/reviewInsights';
import { researchWatch } from './service/researchWatch';
import { agent } from './service/agent';
import { AgentView } from './webview/agentView';
import { registerAgentChat } from './service/agentChat';
import { commands } from 'vscode';
import { registerXuanGuBaoAuth } from './shared/xgbAuth';
import { initializeAiSecrets } from './service/aiSecretStore';
import { createPoller, Poller } from './shared/scheduler';

let stockPoller: Poller | null = null;
let binancePoller: Poller | null = null;
let forexPoller: Poller | null = null;
let stockTreeView: TreeView<any> | null = null;
let forexTreeView: TreeView<any> | null = null;
let binanceTreeView: TreeView<any> | null = null;

let flashNewsOutputServer: FlashNewsOutputServer | null = null;
let profitBar: ProfitStatusBar | null = null;

export async function activate(context: ExtensionContext) {
  globalState.isDevelopment = process.env.NODE_ENV === 'development';
  globalState.context = context;
  await initializeAiSecrets(context);
  registerXuanGuBaoAuth(context);
  webhook.initialize(context);
  marketData.initialize(context.globalState);
  context.subscriptions.push(marketData);
  context.subscriptions.push(webhook);
  const newsPanel = new NewsPanel();
  context.subscriptions.push(newsPanel, window.registerWebviewViewProvider('leekFundView.flashNews', newsPanel));

  let intervalTimeConfig = LeekFundConfig.getConfig('leek-fund.interval', 5000);

  // 节假日，异步会存在延迟判断准确问题，设置成同步影响插件激活速度，暂使用异步
  HolidayHelper.isHolidayInChina().then((isHoliday) => {
    globalState.isHolidayChina = isHoliday;
  });

  setGlobalVariable();

  flashNewsOutputServer = new FlashNewsOutputServer();

  const stockService = new StockService(context);
  await research.initialize(context, stockService);
  await authorReview.initialize(context);
  await initializeAuthorConsensus(context);
  await initializeAuthorFollowup(context);
  initializeInsights(context, stockService);
  researchWatch.initialize(context);
  initializeBook(context, stockService);
  context.subscriptions.push(researchWatch);
  await agent.initialize(context, stockService);
  const agentView = new AgentView(context);
  context.subscriptions.push(window.registerWebviewViewProvider('leekFundView.agent', agentView, { webviewOptions: { retainContextWhenHidden: true } }),
    commands.registerCommand('leek-fund.openAgent', () => agentView.open()),
    commands.registerCommand('leek-fund.agentExplain', (item: any) => agentView.open('/explain ' + (item?.info?.code || item?.code || ''))));
  registerAgentChat(context);
  const binanceService = new BinanceService(context);
  const forexService = new ForexService(context);

  const nodeStockProvider = new StockProvider(stockService);
  const binanceProvider = new BinanceProvider(binanceService);
  const forexProvider = new ForexProvider(forexService);
  const newsProvider = new NewsProvider();

  const statusBar = new StatusBar(stockService);
  context.subscriptions.push(statusBar, new BlameQuotes(stockService));
  profitBar = new ProfitStatusBar();

  stockTreeView = window.createTreeView('leekFundView.stock', {
    treeDataProvider: nodeStockProvider,
    dragAndDropController: nodeStockProvider,
    canSelectMany: true,
  });
  context.subscriptions.push(stockTreeView);
  registerStockTools(context, stockService, nodeStockProvider, stockTreeView);

  binanceTreeView = window.createTreeView('leekFundView.binance', {
    treeDataProvider: binanceProvider,
  });

  forexTreeView = window.createTreeView('leekFundView.forex', {
    treeDataProvider: forexProvider,
  });

  window.createTreeView('leekFundView.news', {
    treeDataProvider: newsProvider,
  });

  const refreshQuotes = () => nodeStockProvider.refresh();
  stockPoller = createPoller({
    intervalMs: Math.max(3000, intervalTimeConfig),
    run: async () => { if (isStockTime()) await refreshQuotes(); },
    nextDelay: base => isStockTime() ? base : Math.min(60000, Math.max(3000, intervalTimeConfig * 100)),
    onError: error => Log.error('Quote polling failed: ' + error),
  });
  void refreshQuotes().catch(error => Log.error('Initial quote fetch failed: ' + error));
  stockPoller.start();
  const refreshBinance = () => {
    if (binanceTreeView?.visible || binanceService.hasBackgroundDemand()) binanceProvider.refresh();
  };
  refreshBinance();
  context.subscriptions.push(binanceTreeView.onDidChangeVisibility(({ visible }) => {
    if (visible) binanceProvider.refresh();
  }));
  binancePoller = createPoller({ intervalMs: 300000, run: refreshBinance, onError: error => Log.error('Binance polling failed: ' + error) });
  binancePoller.start();
  forexPoller = createPoller({ intervalMs: 120000, run: () => { if (forexTreeView?.visible) forexProvider.refresh(); }, onError: error => Log.error('Forex polling failed: ' + error) });
  forexPoller.start();

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  workspace.onDidChangeConfiguration((e: ConfigurationChangeEvent) => {
    if (!e.affectsConfiguration('leek-fund')) return;
    Log.info('Configuration changed');
    if (e.affectsConfiguration('leek-fund.interval')) {
      intervalTimeConfig = LeekFundConfig.getConfig('leek-fund.interval', 5000);
      stockPoller?.reschedule(Math.max(3000, intervalTimeConfig));
    }
    setGlobalVariable();
    statusBar.refresh();
    const quotesChanged = ['stocks', 'stockPrice', 'showStockIndustry'].some(key => e.affectsConfiguration('leek-fund.' + key));
    if (quotesChanged) void nodeStockProvider.refresh();
    else if (['stockSort', 'stockGroups', 'useStockGroups', 'showStockIndustry', 'groupStockByIndustry', 'labelFormat', 'iconType', 'stockHeldTipShow'].some(key => e.affectsConfiguration('leek-fund.' + key))) void nodeStockProvider.refresh(false);
    if (e.affectsConfiguration('leek-fund.newsUserIds')) newsProvider.refresh();
    if (['binance', 'stockPrice', 'statusBarStock'].some(key => e.affectsConfiguration('leek-fund.' + key))) binanceProvider.refresh();
    flashNewsOutputServer?.reload();
    events.emit('onDidChangeConfiguration');
    profitBar?.reload();
  });

  // register event
  registerViewEvent(
    context,
    stockService,
    nodeStockProvider,
    newsProvider,
    flashNewsOutputServer,
    binanceProvider,
    forexProvider
  );

  // register command
  registerCommandPaletteEvent(context, statusBar);

}

function setGlobalVariable() {
  const stockPrice = LeekFundConfig.getConfig('leek-fund.stockPrice') || {};
  cacheStockPriceData(stockPrice);

  globalState.iconType = LeekFundConfig.getConfig('leek-fund.iconType') || 'arrow';

  globalState.stockHeldTipShow = LeekFundConfig.getConfig('leek-fund.stockHeldTipShow') ?? true;

  const stocksRemind = LeekFundConfig.getConfig('leek-fund.stocksRemind') || {};
  cacheStocksRemindData(stocksRemind);

  globalState.showEarnings = LeekFundConfig.getConfig('leek-fund.showEarnings');

  globalState.remindSwitch = LeekFundConfig.getConfig('leek-fund.stockRemindSwitch');

  globalState.kLineChartSwitch = LeekFundConfig.getConfig('leek-fund.stockKLineChartSwitch');

  globalState.labelFormat = LeekFundConfig.getConfig('leek-fund.labelFormat');

  globalState.immersiveBackground = LeekFundConfig.getConfig('leek-fund.immersiveBackground', true);
}

// this method is called when your extension is deactivated
export async function deactivate() {
  Log.info('deactivate');
  FlashNewsDaemon.KillAllServer();
  profitBar?.destroy();
  stockPoller?.stop(); stockPoller = null;
  binancePoller?.stop(); binancePoller = null;
  forexPoller?.stop(); forexPoller = null;
  await Promise.all([eastMoneyDataServer.dispose(), disposeProxyServer()]);
}
