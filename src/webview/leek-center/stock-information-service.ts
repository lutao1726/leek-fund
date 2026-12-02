import { env, Uri, WebviewPanel, window, workspace } from 'vscode';
import { stockInformation } from '../../service/stockInformation';
import { stockInformationUrl } from '../../shared/stockInformation';
import { LeekFundConfig } from '../../shared/leekConfig';
import { renderStockInformation } from '../../shared/stockInformationExport';

export function registerStockInformationService(panel: WebviewPanel): void {
  const pending = new Map<string, AbortController>();
  let disposed = false;
  let exporting = false;
  const listener = panel.webview.onDidReceiveMessage(async message => {
    if (message?.command === 'exportStockInformation') {
      const { requestId, exportId, recordIds } = message.data || {};
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)) return;
      const reply = (data: object) => { if (!disposed) void panel.webview.postMessage({ command: 'stockInformationExported', data: { requestId, ...data } }); };
      if (exporting) { reply({ success: false, error: '已有资料导出窗口，请先完成或取消' }); return; }
      exporting = true;
      try {
        const snapshot = stockInformation.getExportSnapshot(exportId);
        const rendered = renderStockInformation(snapshot, recordIds);
        const folder = workspace?.workspaceFolders?.[0]?.uri;
        const name = `leek-fund-${snapshot.code}-${snapshot.kind}-${snapshot.page}.md`;
        const uri = await window.showSaveDialog({ title: '导出当前资料快照', saveLabel: '导出资料快照', filters: { Markdown: ['md'] },
          ...(folder ? { defaultUri: Uri.joinPath(folder, name) } : {}) });
        if (disposed) return;
        if (!uri) { reply({ success: true, cancelled: true }); return; }
        await workspace.fs.writeFile(uri, Buffer.from(rendered.text, 'utf8'));
        reply({ success: true, count: rendered.count });
      } catch (error) { reply({ success: false, error: error instanceof Error ? error.message : '资料导出失败' }); }
      finally { exporting = false; }
      return;
    }
    if (message?.command === 'openStockInformation') {
      const url = stockInformationUrl(message.data?.url);
      if (url) await env.openExternal(Uri.parse(url));
      return;
    }
    if (message?.command === 'cancelStockInformation') { pending.get(message.data)?.abort(); return; }
    if (message?.command !== 'getStockInformation') return;
    const { sessionId, code, kind, page, refresh, watchlist, scope } = message.data || {};
    if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(sessionId) || pending.has(sessionId)) return;
    const controller = new AbortController();
    const reply = (success: boolean, response: unknown) => {
      if (!disposed && !controller.signal.aborted) void panel.webview.postMessage({ command: 'stockInformationResult', data: { sessionId, success, response } });
    };
    if (pending.size >= 8) { reply(false, { message: '资讯请求过多，请稍后重试' }); return; }
    pending.set(sessionId, controller);
    try {
      if (watchlist === true && !['events', 'lockups'].includes(kind)) throw new Error('自选汇总仅支持公司事件或限售解禁');
      reply(true, watchlist === true ? kind === 'lockups' ? await stockInformation.watchLockups(LeekFundConfig.getConfig('leek-fund.stocks', []), page, controller.signal, refresh === true)
        : await stockInformation.watchEvents(LeekFundConfig.getConfig('leek-fund.stocks', []), page, controller.signal, refresh === true)
        : await stockInformation.query(code, kind, page, controller.signal, refresh === true, scope));
    }
    catch (error) { reply(false, { message: error instanceof Error ? error.message : '资讯获取失败，请稍后重试' }); }
    finally { pending.delete(sessionId); }
  });
  panel.onDidDispose(() => { disposed = true; listener.dispose(); pending.forEach(controller => controller.abort()); pending.clear(); });
}
