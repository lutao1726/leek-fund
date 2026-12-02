import { Webview, window, workspace } from 'vscode';
import { agent } from '../../service/agent';
import { promises as fs } from 'fs';
import { AgentSkillInstaller, readSkillDirectory } from '../../service/agentSkillInstall';
import { downloadSkillRepository, readSkillArchive, SKILL_ARCHIVE_LIMIT } from '../../service/agentSkillArchive';
import { renderAgentSession } from '../../shared/agentExport';
import { stockInformation } from '../../service/stockInformation';
import { isMainlandStock } from '../../shared/stockInformation';
import { stockEventPrompt } from '../../shared/stockEventResearch';

export function registerAgentBridge(webview: Webview, owner: { visible: boolean; onDidDispose(listener: () => void): { dispose(): unknown }; onDidChangeViewState?(listener: () => void): { dispose(): unknown }; onDidChangeVisibility?(listener: () => void): { dispose(): unknown } }) {
  let selected = agent.state().sessions[0]?.id; let closed = false;
  let installController: AbortController | undefined;
  let pendingBoardPrompt: string | undefined;
  let eventController: AbortController | undefined;
  const post = () => { if (!closed && owner.visible) void webview.postMessage({ command: 'agentState', data: agent.state(selected) }); };
  const unsubscribe = agent.subscribe(post);
  const visibility = owner.onDidChangeViewState?.(post) || owner.onDidChangeVisibility?.(post);
  const messages = webview.onDidReceiveMessage(async message => {
    if (message?.command === 'prepareStockEventAgent') {
      const { code, id, page, fetchedAt, requestId } = message.data || {};
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)) return;
      const reply = (success: boolean, error?: string) => { if (!closed) void webview.postMessage({ command: 'stockEventAgentPrepared', data: { requestId, success, error } }); };
      if (!owner.visible || !isMainlandStock(code) || typeof id !== 'string' || !id.length || id.length > 1000 || !Number.isInteger(page) || page < 1 || page > 100 || typeof fetchedAt !== 'string' || fetchedAt.length > 40) {
        reply(false, '请选择有效股票的公司事件'); return;
      }
      if (eventController) { reply(false, '正在准备事件研究，请稍后重试'); return; }
      const controller = new AbortController(); eventController = controller;
      try {
        const snapshot = await stockInformation.query(code, 'events', page, controller.signal);
        if (closed || controller.signal.aborted) return;
        if (!owner.visible) throw new Error('请返回可见面板后重试');
        if (snapshot.fetchedAt !== fetchedAt) throw new Error('事件资料已更新，请刷新后重新选择');
        pendingBoardPrompt = stockEventPrompt(snapshot, id);
        reply(true);
        void webview.postMessage({ command: 'navigate', data: { route: '/agent', mode: 'push' } });
      } catch (error) { reply(false, error instanceof Error ? error.message : '事件研究入口打开失败'); }
      finally { if (eventController === controller) eventController = undefined; }
      return;
    }
    if (message?.command === 'prepareBoardAgent') {
      const { code, stockCode, requestId } = message.data || {};
      if (typeof requestId !== 'string' || !requestId.length || requestId.length > 64) return;
      if (typeof code !== 'string' || !/^BK\d{4}$/i.test(code) || (stockCode !== undefined && (typeof stockCode !== 'string' || !/^(sh|sz|bj)\d{6}$/i.test(stockCode)))) {
        void webview.postMessage({ command: 'boardAgentPrepared', data: { requestId, success: false, error: '请选择有效 BK 板块代码' } }); return;
      }
      pendingBoardPrompt = '/board ' + code.toUpperCase() + (stockCode ? ` 请结合个股 ${stockCode.toLowerCase()} 的独立报价和日线核对板块联动。页面选择仅是研究线索；成分归属、催化关联及个股强弱均须用本轮证据核验，缺少资料时明确标注。` : '');
      void webview.postMessage({ command: 'boardAgentPrepared', data: { requestId, success: true } });
      void webview.postMessage({ command: 'navigate', data: { route: '/agent', mode: 'push' } }); return;
    }
    if (message?.command === 'agentSkillCancel') { installController?.abort(); return; }
    if (!['getAgent', 'agentNew', 'agentSelect', 'agentSend', 'agentStop', 'agentDelete', 'agentModels', 'agentSkills', 'agentExport', 'agentConfig', 'agentSkillDetail', 'agentSkillToggle', 'agentSkillUninstall', 'agentSkillDirectory', 'agentSkillZip', 'agentSkillGithub'].includes(message?.command)) return;
    try {
      const data = message.data || {};
      if (message.command === 'agentSkillDetail') { void webview.postMessage({ command: 'agentSkillDetail', data: agent.skillDetail(data.id) }); return; }
      if (['agentSkillToggle', 'agentSkillUninstall', 'agentSkillDirectory', 'agentSkillZip', 'agentSkillGithub'].includes(message.command)) {
        if (!owner.visible) throw new Error('请在可见面板中管理 Skills');
        agent.beginSkillOperation(); const controller = new AbortController(); installController = controller;
        try {
          const installer = new AgentSkillInstaller();
          if (message.command === 'agentSkillToggle') await agent.setSkillEnabled(data.id, data.enabled);
          else if (message.command === 'agentSkillUninstall') { await installer.uninstall(agent.skillDetail(data.id)); await agent.forgetRemovedSkill(data.id); }
          else {
            let documents;
            if (message.command === 'agentSkillGithub') documents = readSkillArchive(await downloadSkillRepository(data.url, controller.signal));
            else {
              const directory = message.command === 'agentSkillDirectory';
              const chosen = await window.showOpenDialog({ canSelectFolders: directory, canSelectFiles: !directory, canSelectMany: false, openLabel: directory ? '导入 Skill 目录' : '导入 Skill ZIP', ...(!directory ? { filters: { ZIP: ['zip'] } } : {}) });
              if (!chosen?.[0]) { if (!closed) void webview.postMessage({ command: 'agentSkillResult', data: { cancelled: true } }); return; }
              if (chosen[0].scheme !== 'file') throw new Error('请选择扩展运行环境中的本地目录或 ZIP');
              if (controller.signal.aborted || closed) throw new Error('安装已取消');
              if (directory) documents = await readSkillDirectory(chosen[0].fsPath);
              else { if ((await fs.stat(chosen[0].fsPath)).size > SKILL_ARCHIVE_LIMIT) throw new Error('ZIP 超过20MB'); documents = readSkillArchive(await fs.readFile(chosen[0].fsPath)); }
            }
            if (controller.signal.aborted || closed) throw new Error('安装已取消');
            const result = await installer.install(documents, id => agent.disableInstalledSkill(id)); await agent.reloadSkills();
            if (!closed) void webview.postMessage({ command: 'agentSkillResult', data: { success: true, result } });
            return;
          }
          if (!closed) void webview.postMessage({ command: 'agentSkillResult', data: { success: true } });
        } catch (error) { if (!closed) void webview.postMessage({ command: 'agentSkillResult', data: { success: false, error: error instanceof Error ? error.message : 'Skill 操作失败' } }); }
        finally { if (installController === controller) installController = undefined; agent.endSkillOperation(); post(); }
        return;
      }
      switch (message.command) {
        case 'getAgent': post();
          if (pendingBoardPrompt) { void webview.postMessage({ command: 'agentPrompt', data: pendingBoardPrompt }); pendingBoardPrompt = undefined; }
          return;
        case 'agentNew': selected = agent.create(); break;
        case 'agentSelect': if (!agent.state(data.id).selected) throw new Error('会话不存在'); selected = data.id; break;
        case 'agentSend': {
          if (data.requestId !== undefined && (typeof data.requestId !== 'string' || !data.requestId.length || data.requestId.length > 64)) throw new Error('发送请求编号无效');
          if (Object.prototype.hasOwnProperty.call(data, 'sessionId') && data.sessionId !== (selected || null)) throw new Error('会话已变化，请确认当前会话后重新发送');
          if (!selected) selected = agent.create();
          agent.send(selected, data.text, data.model);
          void webview.postMessage({ command: 'agentAccepted', data: { text: data.text, sessionId: selected, requestId: data.requestId } }); break;
        }
        case 'agentStop': if (selected) agent.cancel(selected); break;
        case 'agentDelete': if (selected) agent.remove(selected); selected = agent.state().sessions[0]?.id; break;
        case 'agentModels': await agent.refreshModels(); break;
        case 'agentSkills': await agent.reloadSkills(); break;
        case 'agentConfig': await import('vscode').then(vscode => vscode.commands.executeCommand('leek-fund.openAiConfig')); return;
        case 'agentExport': {
          const session = agent.state(selected).selected; if (!session) throw new Error('没有可导出的会话');
          const markdown = renderAgentSession(session);
          const uri = await window.showSaveDialog({ filters: { Markdown: ['md'] }, saveLabel: '导出 LeekAgent 会话' });
          if (uri) await workspace.fs.writeFile(uri, Buffer.from(markdown));
          return;
        }
      }
      post();
    } catch (error) {
      if (!closed) {
        const text = error instanceof Error ? error.message : 'LeekAgent 操作失败';
        if (message.command.startsWith('agentSkill') && !['agentSkills', 'agentSkillDetail'].includes(message.command)) void webview.postMessage({ command: 'agentSkillResult', data: { success: false, error: text } });
        else { void webview.postMessage({ command: 'agentError', data: text }); if (message.command === 'agentSend') post(); }
      }
    }
  });
  owner.onDidDispose(() => { closed = true; eventController?.abort(); installController?.abort(); unsubscribe(); messages.dispose(); visibility?.dispose(); });
}
