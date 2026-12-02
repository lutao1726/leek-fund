import React from 'react';
import { render, screen } from '@testing-library/react';
import AgentContextNotice from './agent-context-notice';
test('describes the latest request rather than counting every reply used across tool rounds', () => {
  render(<AgentContextNotice context={{ availableTurns: 6, includedReplyIds: ['a3', 'a4', 'a5'], usedReplyIds: ['a0', 'a1', 'a2', 'a3', 'a4', 'a5'], omittedTurns: 3 }} />);
  expect(screen.getByText('最近一次模型请求保留 3 / 6 轮近期已完成对话')).toBeInTheDocument();
  expect(screen.getByText(/原会话历史仍可查看/)).toHaveTextContent('省略了 3 轮');
});
test('legacy, complete and inconsistent context metadata does not produce a misleading notice', () => {
  const view = render(<AgentContextNotice />); expect(view.container).toBeEmptyDOMElement();
  const context = { availableTurns: 1, includedReplyIds: ['a0'], usedReplyIds: ['a0'], omittedTurns: 0 };
  view.rerender(<AgentContextNotice context={context} />); expect(view.container).toBeEmptyDOMElement();
  view.rerender(<AgentContextNotice context={{ ...context, omittedTurns: 5 }} />); expect(view.container).toBeEmptyDOMElement();
});
