import type { AgentMessage, AgentSession, AgentTrace } from './agent';

const inline = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/([\\`*_{}\[\]()#+!|])/g, '\\$1').replace(/\r?\n/g, ' ');
const anchor = (message: number, trace?: number) => `agent-message-${message + 1}${trace === undefined ? '' : '-evidence-' + (trace + 1)}`;
function block(content: string, language: string) {
  const longest = (content.match(/`+/g) || []).reduce((max, run) => Math.max(max, run.length), 0);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return fence + language + '\n' + content + (content.endsWith('\n') ? '' : '\n') + fence;
}
type Reference = { trace: AgentTrace; messageIndex: number; traceIndex: number; historical: boolean };
function evidenceStatus(trace: AgentTrace): string[] {
  const status: string[] = [];
  if (trace.error) status.push('工具调用失败，不能作为可用事实依据');
  try {
    const value = JSON.parse(trace.content);
    if (value?.unavailable === true) status.push('资料不可用，不能作为可用事实依据');
    if (value?.evidenceBudget?.limited === true || value?.budgetLimited === true || value?.truncated === true || value?.coverage?.budgetLimited === true || value?.constituents?.budgetLimited === true) status.push('仅展示部分资料，省略记录不代表不存在');
  } catch { /* Preserve legacy plain-text evidence below without inventing structured flags. */ }
  return status;
}
function references(session: AgentSession, index: number) {
  const message = session.messages[index], result = new Map<string, Reference[]>();
  const add = (source: AgentMessage, messageIndex: number, historical: boolean) => (source.traces || []).forEach((trace, traceIndex) => {
    result.set(trace.id, [...(result.get(trace.id) || []), { trace, messageIndex, traceIndex, historical }]);
  });
  add(message, index, false);
  const used = message.contextWindow ? new Set(Array.isArray(message.contextWindow.usedReplyIds) ? message.contextWindow.usedReplyIds : []) : undefined;
  for (let i = Math.max(0, index - 12); i < index; i++) {
    const previous = session.messages[i];
    if (previous.role === 'assistant' && previous.status === 'completed' && (!used || used.has(previous.id))) add(previous, i, true);
  }
  return result;
}

/** Pure export of the selected snapshot. Never fetches sources or modifies the session. */
export function renderAgentSession(session: AgentSession): string {
  const sections = [`# ${inline(session.title)}`, `会话更新时间（原值）：${inline(session.updatedAt || '未记录')}`,
    '本文件包含保存的会话和工具快照。历史快照不是最新行情，存在引用编号不代表结论已经核实；完整快照不表示模型读过全部内容。'];
  session.messages.forEach((message, index) => {
    sections.push(`<a id="${anchor(index)}"></a>\n\n## 消息 ${index + 1} · ${message.role === 'user' ? '用户' : 'LeekAgent'}`);
    sections.push(message.text || '（未生成内容）');
    sections.push(`模型：${inline(message.model || '未记录')} · 状态：${inline(message.status || '未记录')} · 消息时间（原值）：${inline(message.at || '未记录')}`);
    if (message.error) sections.push('错误：' + inline(message.error));
    const context = message.contextWindow;
    if (context && Array.isArray(context.includedReplyIds) && Array.isArray(context.usedReplyIds)) {
      sections.push(`历史上下文：最近一次模型请求保留 ${context.includedReplyIds.length} / ${context.availableTurns} 轮近期已完成对话，省略 ${context.omittedTurns} 轮较早对话。`);
      const used = context.usedReplyIds.map(id => {
        const matches = session.messages.map((candidate, i) => ({ candidate, i })).filter(({ candidate, i }) =>
          i < index && i >= index - 12 && candidate.id === id && candidate.role === 'assistant' && candidate.status === 'completed');
        return matches.length === 1 ? `[消息 ${matches[0].i + 1}](#${anchor(matches[0].i)})` : `未在当前文件中唯一定位的历史回复（${inline(id)}）`;
      });
      sections.push('本回答至少一次模型请求使用的历史回复：' + (used.join('、') || '无') + '。');
    }
    if (message.role === 'assistant') {
      const ids = new Set<string>();
      const pattern = /\[(E[A-Za-z0-9_-]{1,64}(?:\s*[,，、;；]\s*E[A-Za-z0-9_-]{1,64})*)\]/g;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(message.text))) match[1].split(/\s*[,，、;；]\s*/).forEach(id => ids.add(id));
      const available = references(session, index);
      const links = Array.from(ids, id => {
        const matches = available.get(id) || [];
        if (matches.length !== 1) return `- ${inline(id)}：${matches.length ? '编号重复，无法唯一定位' : '允许引用范围内没有对应快照'}`;
        const source = matches[0];
        return `- [${inline(id)}](#${anchor(source.messageIndex, source.traceIndex)})：${[source.historical ? '历史快照' : '当前回复证据', ...evidenceStatus(source.trace)].join(' · ')}`;
      });
      if (links.length) sections.push('### 本回复引用索引\n\n' + links.join('\n'));
    }
    (message.traces || []).forEach((trace, traceIndex) => {
      sections.push(`<a id="${anchor(index, traceIndex)}"></a>\n\n### ${inline(trace.id)} · ${inline(trace.tool)}`);
      sections.push(`工具记录时间（原值）：${inline(trace.at || '未记录')} · 调用状态：${trace.error ? '失败' : '未记录调用异常（不代表来源或结论已核实）'}`);
      const status = evidenceStatus(trace); if (status.length) sections.push('证据状态：' + status.join('；'));
      sections.push('查询参数：\n\n' + block(JSON.stringify(trace.input || {}, null, 2), 'json'));
      let language = 'json'; try { JSON.parse(trace.content); } catch { language = 'text'; }
      sections.push('保存的原始工具结果（来源时间、覆盖范围和缺口以原字段为准）：\n\n' + block(trace.content, language));
    });
  });
  return sections.join('\n\n') + '\n';
}
