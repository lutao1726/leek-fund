import { env, Uri, WebviewPanel, window, workspace } from 'vscode';
import { authorReview } from '../../service/authorReview';
import { articleMarkdown } from '../../shared/authorReview';
export function registerAuthorReviewService(panel: WebviewPanel) {
  const post = () => { void panel.webview.postMessage({ command: 'authorReviewState', data: authorReview.state() }); };
  const stop = authorReview.subscribe(post);
  const messages = panel.webview.onDidReceiveMessage(async message => {
    if (!['getAuthorReview', 'importAuthorArticle', 'syncAuthorArticles', 'selectAuthorArticle', 'deleteAuthorArticle', 'exportAuthorArticle', 'openAuthorArticle'].includes(message?.command)) return;
    try {
      const id = message.data?.id;
      if (message.command === 'getAuthorReview') { post(); return; }
      if (message.command === 'importAuthorArticle') {
        const result = await authorReview.add(message.data); post();
        void panel.webview.postMessage({ command: 'authorReviewResult', data: { success: true, action: 'import', ...result } }); return;
      }
      if (message.command === 'syncAuthorArticles') await authorReview.sync();
      else if (message.command === 'deleteAuthorArticle') await authorReview.remove(id);
      else {
        const article = authorReview.find(id);
        if (message.command === 'selectAuthorArticle') { void panel.webview.postMessage({ command: 'authorArticleDetail', data: article }); return; }
        if (message.command === 'openAuthorArticle' && article.url) await env.openExternal(Uri.parse(article.url));
        if (message.command === 'exportAuthorArticle') {
          const uri = await window.showSaveDialog({ filters: { '作者文章 Markdown': ['md'] }, saveLabel: '导出归档文章' });
          if (uri) await workspace.fs.writeFile(uri, Buffer.from(articleMarkdown(article), 'utf8'));
        }
      }
      post(); void panel.webview.postMessage({ command: 'authorReviewResult', data: { success: true } });
    } catch (error) { post(); void panel.webview.postMessage({ command: 'authorReviewResult', data: { success: false, error: error instanceof Error ? error.message : '作者归档操作失败' } }); }
  });
  panel.onDidDispose(() => { stop(); messages.dispose(); });
}
