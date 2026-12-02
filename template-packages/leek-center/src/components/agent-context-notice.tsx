import React from 'react';
import { Alert } from 'antd';
import type { AgentContextWindow } from '../../../../src/shared/agent';

export default function AgentContextNotice({ context }: { context?: AgentContextWindow }) {
  if (!context || !Number.isSafeInteger(context.availableTurns) || !Number.isSafeInteger(context.omittedTurns) ||
    context.omittedTurns <= 0 || !Array.isArray(context.includedReplyIds) || context.includedReplyIds.length + context.omittedTurns !== context.availableTurns) return null;
  return <Alert showIcon type="info" style={{ marginBottom: 12 }} message={`最近一次模型请求保留 ${context.includedReplyIds.length} / ${context.availableTurns} 轮近期已完成对话`}
    description={`因长度限制省略了 ${context.omittedTurns} 轮较早对话；原会话历史仍可查看。如追问依赖省略内容，请补充相关结论或证据。`} />;
}
