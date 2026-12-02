import { WebviewPanel, window, workspace } from 'vscode';
import { research } from '../../service/research';
import { researchWatch } from '../../service/researchWatch';
import { researchMarkdown } from '../../shared/research';
import { portfolio } from '../../service/portfolio';
import { equityCode } from '../../shared/portfolio';

export function registerResearchService(panel: WebviewPanel): void {
  let selected: string | undefined;
  const postState = () => { void panel.webview.postMessage({ command: 'researchState', data: research.state() }); };
  const postDetail = () => { void panel.webview.postMessage({ command: 'researchDetail', data: selected ? research.find(selected) || null : null }); };
  const postWatches = () => { void panel.webview.postMessage({ command: 'researchWatches', data: researchWatch.snapshot().items }); };
  const stopWatches = researchWatch.subscribe(postWatches);
  const postPlans = () => { void panel.webview.postMessage({ command: 'researchPlans', data: research.planState() }); };
  const stopPlans = research.subscribePlans(postPlans);
  const unsubscribe = research.subscribe(job => {
    postState();
    if (!job || job.id === selected) postDetail();
  });
  const messages = panel.webview.onDidReceiveMessage(async message => {
    if (['prepareStockResearch', 'getResearchDraft'].includes(message?.command)) {
      const { requestId, ...input } = message.data || {};
      const command = message.command === 'prepareStockResearch' ? 'researchDraftResult' : 'researchDraftDetail';
      try {
        if (typeof requestId !== 'string' || !requestId.length || requestId.length > 64) throw new Error('研究草稿请求编号无效');
        if (message.command === 'prepareStockResearch') {
          const draft = research.prepareDraft(input);
          void panel.webview.postMessage({ command, data: { requestId, success: true, id: draft.id } });
          void panel.webview.postMessage({ command: 'navigate', data: { route: `/research?draft=${draft.id}`, mode: 'push' } });
        } else {
          const draft = research.getDraft(input.id);
          void panel.webview.postMessage({ command, data: { requestId, id: input.id, draft } });
        }
      } catch (error) {
        void panel.webview.postMessage({ command, data: { requestId, id: input.id, success: false, error: error instanceof Error ? error.message : '研究草稿读取失败' } });
      }
      return;
    }
    if (['getResearchComparisons', 'compareResearchReports'].includes(message?.command)) {
      const { requestId, targetId, baselineId } = message.data || {};
      const command = message.command === 'getResearchComparisons' ? 'researchComparisonCandidates' : 'researchComparison';
      try {
        if (typeof requestId !== 'string' || !requestId.length || requestId.length > 64) throw new Error('报告对比请求编号无效');
        const result = command === 'researchComparisonCandidates' ? research.comparisonCandidates(targetId) : research.compareReports(baselineId, targetId);
        void panel.webview.postMessage({ command, data: { requestId, targetId, baselineId, result } });
      } catch (error) {
        void panel.webview.postMessage({ command, data: { requestId, targetId, baselineId, error: error instanceof Error ? error.message : '报告对比读取失败' } });
      }
      return;
    }
    if (message?.command === 'getResearchWatch') {
      const { id, requestId } = message.data || {};
      try {
        if (typeof requestId !== 'string' || !requestId.length || requestId.length > 64) throw new Error('复盘详情请求编号无效');
        void panel.webview.postMessage({ command: 'researchWatchDetail', data: { id, requestId, rule: researchWatch.detail(id) } });
      } catch (error) {
        void panel.webview.postMessage({ command: 'researchWatchDetail', data: { id, requestId, error: error instanceof Error ? error.message : '复盘详情读取失败' } });
      }
      return;
    }
    if (!['exportResearchWatch', 'compareResearchPlans', 'getResearchPlans', 'saveResearchPlan', 'deleteResearchPlan', 'getResearchPlanSeed', 'getResearch', 'selectResearch', 'startStockResearch', 'startPortfolioResearch', 'cancelResearch', 'retryResearch', 'resumeResearch', 'deleteResearch', 'exportResearch', 'addResearchWatch', 'removeResearchWatch', 'reviewResearchWatch'].includes(message?.command)) return;
    try {
      const id = message.data?.id;
      if (['selectResearch', 'cancelResearch', 'retryResearch', 'resumeResearch', 'deleteResearch', 'exportResearch'].includes(message.command) && (typeof id !== 'string' || id.length > 100)) throw new Error('研究记录编号无效');
      switch (message.command) {
        case 'compareResearchPlans':
          void panel.webview.postMessage({ command: 'researchPlanComparison', data: research.comparePlans(message.data?.baselineId, message.data?.targetId) }); return;
        case 'getResearchPlans': postPlans(); return;
        case 'getResearchPlanSeed': {
          const positions = portfolio.read().filter(position => !position.isSellOut && equityCode.test(position.code));
          if (positions.length > 50) throw new Error('账本超过50只股票，请新增方案并选择需要研究的持仓');
          void panel.webview.postMessage({ command: 'researchPlanSeed', data: positions }); return;
        }
        case 'saveResearchPlan': {
          const plan = await research.savePlan(message.data);
          void panel.webview.postMessage({ command: 'researchPlanResult', data: { success: true, id: plan.id } }); return;
        }
        case 'deleteResearchPlan': await research.deletePlan(id, message.data?.revision);
          void panel.webview.postMessage({ command: 'researchPlanResult', data: { success: true } }); return;
        case 'getResearch': postState(); postDetail(); postWatches(); return;
        case 'addResearchWatch': await researchWatch.add(message.data || {}); return;
        case 'removeResearchWatch': await researchWatch.remove(id); return;
        case 'reviewResearchWatch': await researchWatch.review(id); return;
        case 'exportResearchWatch': {
          const markdown = researchWatch.exportMarkdown(id);
          const uri = await window.showSaveDialog({ filters: { '研究复盘 Markdown': ['md'] }, saveLabel: '导出复盘档案' });
          if (uri) await workspace.fs.writeFile(uri, Buffer.from(markdown, 'utf8'));
          return;
        }
        case 'selectResearch': selected = id; postDetail(); return;
        case 'startStockResearch': selected = research.startStock(message.data?.code, message.data?.name, message.data?.level, message.data?.context).id; break;
        case 'startPortfolioResearch': selected = research.startPortfolio(message.data?.planId).id; break;
        case 'cancelResearch': research.cancel(id); break;
        case 'retryResearch': selected = research.retry(id).id; break;
        case 'resumeResearch': selected = research.resume(id).id; break;
        case 'deleteResearch': research.remove(id); if (selected === id) selected = undefined; break;
        case 'exportResearch': {
          const job = research.find(id);
          if (!job) throw new Error('研究记录已不存在');
          const uri = await window.showSaveDialog({ filters: { '研究报告 Markdown': ['md'] }, saveLabel: '导出报告' });
          if (uri) await workspace.fs.writeFile(uri, Buffer.from(researchMarkdown(job), 'utf8'));
          return;
        }
      }
      postState(); postDetail();
      void panel.webview.postMessage({ command: 'researchActionResult', data: { success: true, id: selected } });
    } catch (error) {
      if (['compareResearchPlans', 'getResearchPlans', 'saveResearchPlan', 'deleteResearchPlan', 'getResearchPlanSeed'].includes(message.command)) {
        void panel.webview.postMessage({ command: 'researchPlanResult', data: { success: false, error: error instanceof Error ? error.message : '研究方案操作失败' } }); return;
      }
      const watchAction = ['exportResearchWatch', 'addResearchWatch', 'removeResearchWatch', 'reviewResearchWatch'].includes(message.command);
      void panel.webview.postMessage({ command: watchAction ? 'researchWatchError' : 'researchActionResult',
        data: { success: false, error: error instanceof Error ? error.message : '研究操作失败' } });
    }
  });
  panel.onDidDispose(() => { unsubscribe(); stopWatches(); stopPlans(); messages.dispose(); });
}
