import type { AgentTrace } from './agent';
import { fitAgentEvidence } from './agentEvidence';

/** Formats saved evidence for follow-ups without modifying the original snapshots. */
export function agentHistoryEvidenceContext(traces: AgentTrace[], focusText: string, maxCharacters = 8000): string {
  if (!Number.isFinite(maxCharacters) || maxCharacters < 512) throw new Error('历史证据预算不足');
  const mentioned = new Set(focusText.match(/\bE[A-Za-z0-9_-]{1,64}\b/g) || []);
  const ordered = traces.map((trace, index) => ({ trace, index })).sort((a, b) => Number(mentioned.has(b.trace.id)) - Number(mentioned.has(a.trace.id)) || a.index - b.index);
  const output = { historical: true, scope: '此前回复保存的历史证据，不是当前行情；仅据展示资料推断，不以省略记录证明不存在；callFailed或data.unavailable为真时不得作为事实依据。',
    availableTraces: traces.length, returnedTraces: 0, omittedTraces: traces.length, traces: [] as object[] };
  for (const [index, { trace }] of ordered.entries()) {
    const weight = (item: AgentTrace) => mentioned.has(item.id) ? 3 : 1;
    const remainingWeight = ordered.slice(index).reduce((total, item) => total + weight(item.trace), 0);
    const share = Math.floor((maxCharacters - JSON.stringify(output).length - 4) * weight(trace) / remainingWeight);
    let entry: { evidenceId: string; tool: string; recordedAt: string; callFailed: boolean; input?: object; inputOmitted?: boolean; data: unknown } = {
      evidenceId: trace.id, tool: trace.tool, recordedAt: trace.at, callFailed: !!trace.error, input: trace.input, data: {} };
    if (JSON.stringify(entry).length + 192 > share) {
      const { input, ...metadata } = entry; entry = { ...metadata, inputOmitted: true };
    }
    const metadataSize = JSON.stringify(entry).length - 2;
    if (share - metadataSize < 192) continue;
    let data: unknown;
    try { data = JSON.parse(trace.content); }
    catch { data = { legacyText: true, text: trace.content }; }
    entry.data = JSON.parse(fitAgentEvidence(trace.tool, data, share - metadataSize));
    output.traces.push(entry); output.returnedTraces++; output.omittedTraces--;
    if (JSON.stringify(output).length > maxCharacters) {
      output.traces.pop(); output.returnedTraces--; output.omittedTraces++;
    }
  }
  return JSON.stringify(output);
}
