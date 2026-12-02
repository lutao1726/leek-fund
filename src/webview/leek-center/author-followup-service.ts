import { WebviewPanel, window, workspace } from 'vscode';
import { authorConsensus } from '../../service/authorConsensus';
import { authorFollowup } from '../../service/authorFollowup';
import { followupMarkdown } from '../../shared/authorFollowup';
export function registerAuthorFollowupService(panel: WebviewPanel) {
  const post = () => { void panel.webview.postMessage({ command: 'authorFollowupState', data: authorFollowup.state() }); };
  const stop = authorFollowup.subscribe(post);
  const messages = panel.webview.onDidReceiveMessage(async message => {
    if (!['getAuthorFollowups', 'getAuthorFollowupDetail', 'addAuthorFollowup', 'reviewAuthorFollowup', 'rescheduleAuthorFollowup', 'removeAuthorFollowup', 'exportAuthorFollowup'].includes(message?.command)) return;
    const data = message.data || {};
    if (message.command === 'getAuthorFollowupDetail') {
      try {
        if (typeof data.requestId !== 'string' || !data.requestId || data.requestId.length > 64) throw new Error('详情请求编号无效');
        void panel.webview.postMessage({ command: 'authorFollowupDetail', data: { id: data.id, requestId: data.requestId, item: authorFollowup.find(data.id) } });
      } catch (error) { void panel.webview.postMessage({ command: 'authorFollowupDetail', data: { id: data.id, requestId: data.requestId, error: error instanceof Error ? error.message : '读取后续验证失败' } }); }
      return;
    }
    try {
      if (message.command === 'getAuthorFollowups') { post(); return; }
      if (message.command === 'addAuthorFollowup') await authorFollowup.add(authorConsensus.find(data.jobId), data.index, data.dueDate);
      if (message.command === 'reviewAuthorFollowup') await authorFollowup.review(data.id, data.revision, data.outcome, data.note);
      if (message.command === 'rescheduleAuthorFollowup') await authorFollowup.reschedule(data.id, data.revision, data.dueDate);
      if (message.command === 'removeAuthorFollowup') await authorFollowup.remove(data.id, data.revision);
      if (message.command === 'exportAuthorFollowup') {
        const markdown = followupMarkdown(authorFollowup.find(data.id));
        const uri = await window.showSaveDialog({ filters: { '作者观点人工复盘': ['md'] }, saveLabel: '导出人工复盘' });
        if (uri) await workspace.fs.writeFile(uri, Buffer.from(markdown, 'utf8'));
      }
      post(); void panel.webview.postMessage({ command: 'authorFollowupResult', data: { success: true, action: message.command, id: data.id } });
    } catch (error) { post(); void panel.webview.postMessage({ command: 'authorFollowupResult', data: { success: false, action: message.command, error: error instanceof Error ? error.message : '后续验证操作失败' } }); }
  });
  panel.onDidDispose(() => { stop(); messages.dispose(); });
}
