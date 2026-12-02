import { WebviewPanel, window, workspace } from 'vscode';
import { authorConsensus } from '../../service/authorConsensus';
import { authorReview } from '../../service/authorReview';
import { consensusMarkdown } from '../../shared/authorConsensus';
export function registerAuthorConsensusService(panel: WebviewPanel) {
  let selected: string | undefined;
  const post = () => {
    void panel.webview.postMessage({ command: 'authorConsensusState', data: authorConsensus.state() });
    if (selected) { try { void panel.webview.postMessage({ command: 'authorConsensusDetail', data: authorConsensus.find(selected) }); } catch { selected = undefined; void panel.webview.postMessage({ command: 'authorConsensusDetail', data: null }); } }
  };
  const stop = authorConsensus.subscribe(post);
  const messages = panel.webview.onDidReceiveMessage(async message => {
    if (!['getAuthorConsensus', 'startAuthorConsensus', 'selectAuthorConsensus', 'cancelAuthorConsensus', 'retryAuthorConsensus', 'deleteAuthorConsensus', 'exportAuthorConsensus'].includes(message?.command)) return;
    try {
      const id = message.data?.id;
      if (message.command === 'startAuthorConsensus') {
        const ids = message.data?.ids; if (!Array.isArray(ids) || !ids.length || ids.length > 20 || ids.some(value => typeof value !== 'string')) throw new Error('请选择1至20篇归档文章');
        selected = (await authorConsensus.start(ids.map(value => authorReview.find(value)))).id;
      } else if (message.command === 'selectAuthorConsensus') { authorConsensus.find(id); selected = id; }
      else if (message.command === 'retryAuthorConsensus') selected = (await authorConsensus.start(authorConsensus.find(id).articles)).id;
      else if (message.command === 'cancelAuthorConsensus') await authorConsensus.cancel(id);
      else if (message.command === 'deleteAuthorConsensus') { await authorConsensus.remove(id); if (selected === id) selected = undefined; }
      else if (message.command === 'exportAuthorConsensus') {
        const markdown = consensusMarkdown(authorConsensus.find(id));
        const uri = await window.showSaveDialog({ filters: { '作者观点复盘 Markdown': ['md'] }, saveLabel: '导出观点复盘' });
        if (uri) await workspace.fs.writeFile(uri, Buffer.from(markdown, 'utf8'));
      }
      post(); void panel.webview.postMessage({ command: 'authorConsensusResult', data: { success: true } });
    } catch (error) { post(); void panel.webview.postMessage({ command: 'authorConsensusResult', data: { success: false, error: error instanceof Error ? error.message : '观点整理失败' } }); }
  });
  panel.onDidDispose(() => { stop(); messages.dispose(); });
}
