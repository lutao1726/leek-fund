export const UNASSIGNED_AGENT_DRAFT = '__unassigned__';
export interface AgentInputDraft { text: string; model: string; incoming?: string; revision: number }
type Pending = { requestId: string; text: string; revision: number; sending: boolean };
const empty = (): AgentInputDraft => ({ text: '', model: '', revision: 0 });

/** Window memory only: no localStorage, workspace settings or disk persistence. */
export class AgentDrafts {
  private values = new Map<string, AgentInputDraft>();
  private pending = new Map<string, Pending>();
  private listeners = new Set<() => void>();
  private serial = 0;
  private activeKey = UNASSIGNED_AGENT_DRAFT;
  read(key: string) { return { ...(this.values.get(key) || empty()) }; }
  isSending(key: string) { return !!this.pending.get(key)?.sending; }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit() { this.listeners.forEach(listener => listener()); }
  private put(key: string, value: AgentInputDraft) {
    this.values.delete(key); this.values.set(key, value);
    while (this.values.size > 20) { const oldest = this.values.keys().next().value!; this.values.delete(oldest); this.pending.delete(oldest); }
  }
  update(key: string, patch: Partial<Pick<AgentInputDraft, 'text' | 'model' | 'incoming'>>) {
    const previous = this.read(key), next = { ...previous };
    if (typeof patch.text === 'string' && patch.text.length <= 8000) next.text = patch.text;
    if (typeof patch.model === 'string' && patch.model.length <= 200) next.model = patch.model;
    if (Object.prototype.hasOwnProperty.call(patch, 'incoming') && (patch.incoming === undefined || (typeof patch.incoming === 'string' && patch.incoming.length <= 8000))) next.incoming = patch.incoming;
    if (next.text === previous.text && next.model === previous.model && next.incoming === previous.incoming) return;
    if (next.text !== previous.text) next.revision++;
    this.put(key, next); this.emit();
  }
  beginSend(key: string, model: string): string {
    if (this.isSending(key) || !this.read(key).text.trim() || !model.trim() || model.length > 200) throw new Error('问题、模型或发送状态无效');
    this.update(key, { model }); const draft = this.read(key);
    const requestId = `agent-send-${Date.now()}-${++this.serial}`;
    this.pending.set(key, { requestId, text: draft.text.trim(), revision: draft.revision, sending: true }); this.emit(); return requestId;
  }
  remove(key: string) { this.values.delete(key); this.pending.delete(key); this.emit(); }
  clear() { this.values.clear(); this.pending.clear(); this.activeKey = UNASSIGNED_AGENT_DRAFT; this.emit(); }
  private bindUnassigned(sessionId: string) {
    const pending = this.pending.get(UNASSIGNED_AGENT_DRAFT); if (sessionId === UNASSIGNED_AGENT_DRAFT) return;
    const source = this.read(UNASSIGNED_AGENT_DRAFT), target = this.values.get(sessionId);
    if (!pending && !source.text && !source.incoming && !source.model) return;
    if (!target || (!target.text && !target.incoming)) this.put(sessionId, { ...source, model: target?.model || source.model });
    else { if (source.text || source.incoming) this.put(sessionId, { ...target, incoming: source.text || source.incoming }); if (pending) pending.revision = -1; }
    this.values.delete(UNASSIGNED_AGENT_DRAFT); this.pending.delete(UNASSIGNED_AGENT_DRAFT); if (pending) this.pending.set(sessionId, pending); this.emit();
  }
  receive(message: any) {
    if (message?.command === 'agentState') {
      const key = typeof message.data?.selected?.id === 'string' ? message.data.selected.id : UNASSIGNED_AGENT_DRAFT;
      if (this.activeKey === UNASSIGNED_AGENT_DRAFT && key !== UNASSIGNED_AGENT_DRAFT) this.bindUnassigned(key);
      this.activeKey = key;
    }
    if (message?.command === 'agentPrompt' && typeof message.data === 'string' && message.data.length <= 8000) {
      const draft = this.read(this.activeKey);
      this.update(this.activeKey, draft.text.trim() && draft.text !== message.data ? { incoming: message.data } : { text: message.data, incoming: undefined });
    }
    if (message?.command === 'agentError') {
      let changed = false; this.pending.forEach(item => { if (item.sending) { item.sending = false; changed = true; } }); if (changed) this.emit();
    }
    if (message?.command !== 'agentAccepted' || typeof message.data?.text !== 'string') return;
    const data = message.data;
    const matches = Array.from(this.pending.entries()).filter(([key, item]) => item.text === data.text &&
      (typeof data.requestId !== 'string' || item.requestId === data.requestId) &&
      (typeof data.sessionId !== 'string' || key === data.sessionId || key === UNASSIGNED_AGENT_DRAFT));
    if (matches.length !== 1) return;
    let [key, pending] = matches[0];
    if (key === UNASSIGNED_AGENT_DRAFT && typeof data.sessionId === 'string') { this.bindUnassigned(data.sessionId); key = data.sessionId; }
    const draft = this.read(key);
    if (draft.revision === pending.revision && draft.text.trim() === pending.text) this.put(key, { ...draft, text: '', revision: draft.revision + 1 });
    this.pending.delete(key); this.emit();
  }
}
export const agentDrafts = new AgentDrafts();
