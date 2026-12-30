import { WebviewPanel } from 'vscode';
import StockService from '../../explorer/stockService';
import { LeekFundConfig } from '../../shared/leekConfig';
import { DISPLAY_DEFAULTS, DisplayPreferences, validatePreferences } from '../../shared/presentation';
import { events } from '../../shared/events';
import { webhook } from '../../service/webhook';
import { clearXuanGuBaoAccount, saveXuanGuBaoAccount, xuanGuBaoAccountStatus } from '../../shared/xgbAuth';
import { clearJin10Token, getJin10Token, jin10AccountStatus, readJin10Token, saveJin10Token } from '../../shared/jin10Auth';
import { listJin10Flash } from '../../service/jin10Flash';
import FlashNewsDaemon from '../../output/flash-news/FlashNewsDaemon';

export function readPreferences(): DisplayPreferences {
  const result = { ...DISPLAY_DEFAULTS };
  for (const key of Object.keys(DISPLAY_DEFAULTS) as (keyof DisplayPreferences)[]) {
    const value = LeekFundConfig.getConfig('leek-fund.' + key, DISPLAY_DEFAULTS[key]);
    (result as any)[key] = typeof DISPLAY_DEFAULTS[key] === 'boolean' ? !!value : value;
  }
  result.statusBarFormat = LeekFundConfig.getConfig('leek-fund.labelFormat', {}).statusBarLabelFormat || DISPLAY_DEFAULTS.statusBarFormat;
  return result;
}

export function registerPresentationBridge(panel: WebviewPanel, stocks: StockService) {
  let disposed = false;
  const send = async () => {
    const [hooks, xuanGuBao, jin10] = await Promise.all([webhook.status(), xuanGuBaoAccountStatus(), jin10AccountStatus()]);
    if (disposed || !panel.visible) return;
    panel.webview.postMessage({ command: 'presentationSettings', data: { settings: readPreferences(), webhook: hooks, xuanGuBao, jin10,
      stocks: Array.from(new Set<string>([...LeekFundConfig.getConfig('leek-fund.stocks', []), ...LeekFundConfig.getConfig('leek-fund.binance', []), ...LeekFundConfig.getConfig('leek-fund.statusBarStock', [])])).map((code: string) => ({ code, name: stocks.stockList.find(item => item.info.code === code)?.info.name || code })) } });
  };
  const listener = panel.webview.onDidReceiveMessage(async message => {
    if (message.command === 'getPresentationSettings') { await send(); return; }
    if (message.command === 'saveJin10Token' || message.command === 'clearJin10Token') {
      try {
        if (message.command === 'saveJin10Token') {
          const token = readJin10Token(message.data?.token);
          await saveJin10Token(token);
        } else {
          await clearJin10Token();
        }
        panel.webview.postMessage({ command: 'jin10AccountStatus', data: await jin10AccountStatus() });
        panel.webview.postMessage({ command: 'presentationResult', data: { success: true, command: message.command } });
      } catch (error) {
        panel.webview.postMessage({ command: 'presentationResult', data: { success: false, command: message.command, error: (error as Error).message } });
      }
      return;
    }
    if (message.command === 'testJin10Connection') {
      try {
        const token = await getJin10Token();
        if (!token) throw new Error('请先保存金十 MCP Token');
        const items = await listJin10Flash(token);
        if (token !== await getJin10Token()) throw new Error('金十 Token 已变更，请重新测试');
        FlashNewsDaemon.publishJin10History(items);
        panel.webview.postMessage({ command: 'presentationResult', data: { success: true, command: message.command, count: items.length } });
      } catch (error) {
        panel.webview.postMessage({ command: 'presentationResult', data: { success: false, command: message.command, error: (error as Error).message } });
      }
      return;
    }
    if (['saveXuanGuBaoAccount', 'clearXuanGuBaoAccount'].includes(message.command)) {
      try {
        if (message.command === 'saveXuanGuBaoAccount') await saveXuanGuBaoAccount(message.data);
        else await clearXuanGuBaoAccount();
        panel.webview.postMessage({ command: 'xuanGuBaoAccountStatus', data: await xuanGuBaoAccountStatus() });
        panel.webview.postMessage({ command: 'presentationResult', data: { success: true, command: message.command } });
      } catch (error) {
        panel.webview.postMessage({ command: 'presentationResult', data: { success: false, command: message.command, error: (error as Error).message } });
      }
      return;
    }
    if (!['savePresentationSettings', 'saveWebhook', 'testWebhook', 'removeWebhook', 'toggleWebhook', 'setBossMode'].includes(message.command)) return;
    try {
      if (message.command === 'savePresentationSettings') {
        const settings = validatePreferences(message.data);
        for (const key of Object.keys(settings) as (keyof DisplayPreferences)[]) {
          if (key === 'statusBarFormat') {
            const old = LeekFundConfig.getConfig('leek-fund.labelFormat', {});
            if (old.statusBarLabelFormat !== settings[key]) await LeekFundConfig.setConfig('leek-fund.labelFormat', { ...old, statusBarLabelFormat: settings[key] });
          } else if (JSON.stringify(LeekFundConfig.getConfig('leek-fund.' + key)) !== JSON.stringify(settings[key])) {
            await LeekFundConfig.setConfig('leek-fund.' + key, settings[key]);
          }
        }
      } else if (message.command === 'setBossMode') {
        if (typeof message.data !== 'boolean') throw new Error('老板模式开关值不正确');
        await LeekFundConfig.setConfig('leek-fund.bossMode', message.data);
      } else if (message.command === 'saveWebhook') await webhook.save(message.data);
      else if (message.command === 'testWebhook') await webhook.test(message.data?.provider);
      else if (message.command === 'removeWebhook') await webhook.remove(message.data.provider);
      else {
        if (typeof message.data.enabled !== 'boolean') throw new Error('开关值不正确');
        await LeekFundConfig.setConfig('leek-fund.webhookEnabled', message.data.enabled);
      }
      if (message.command === 'savePresentationSettings') await send();
      else if (message.command !== 'setBossMode' && message.command !== 'testWebhook') panel.webview.postMessage({ command: 'webhookStatus', data: await webhook.status() });
      panel.webview.postMessage({ command: 'presentationResult', data: { success: true, command: message.command } });
    } catch (error) { panel.webview.postMessage({ command: 'presentationResult', data: { success: false, command: message.command, error: (error as Error).message } }); }
  });
  let bossMode = !!LeekFundConfig.getConfig('leek-fund.bossMode', false);
  const notify = () => {
    const current = !!LeekFundConfig.getConfig('leek-fund.bossMode', false);
    if (!disposed && current !== bossMode) { bossMode = current; panel.webview.postMessage({ command: 'presentationChanged', data: { bossMode } }); }
  };
  events.on('onDidChangeConfiguration', notify);
  panel.onDidDispose(() => { disposed = true; listener.dispose(); events.off('onDidChangeConfiguration', notify); });
}
