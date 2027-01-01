import { AuiIf, ThreadPrimitive } from '@assistant-ui/react';
import { ArrowDown24Regular, ChatSparkle24Regular } from '@fluentui/react-icons';
import { isMobileApp } from '../../mobile/platform';
import AgentComposer from './AgentComposer';
import AgentEmpty from './AgentEmpty';
import { AssistantMessage, UserMessage } from './AgentMessage';

/** The chat screen: messages scroll in the middle, the composer stays at the bottom. */
export default function AgentChat() {
  return (
    <div className="a-page">
      {!isMobileApp && (
        <header className="a-header">
          <ChatSparkle24Regular className="a-header__icon" aria-hidden="true" />
          <div>
            <h1>Ask about your farm</h1>
            <p>Questions about animals, events, care, expenses and products.</p>
          </div>
        </header>
      )}
      <div className="a-card">
        <ThreadPrimitive.Root className="a-chat">
          <div className="a-chat__body">
            <ThreadPrimitive.Viewport className="a-chat__viewport">
              <AuiIf condition={s => s.thread.isEmpty}>
                <AgentEmpty />
              </AuiIf>
              <ThreadPrimitive.Messages>
                {({ message }) => (message.role === 'user' ? <UserMessage /> : <AssistantMessage />)}
              </ThreadPrimitive.Messages>
            </ThreadPrimitive.Viewport>
            <ThreadPrimitive.ScrollToBottom className="a-scroll-bottom" aria-label="Scroll to latest message">
              <ArrowDown24Regular aria-hidden="true" />
            </ThreadPrimitive.ScrollToBottom>
          </div>
          <AgentComposer />
        </ThreadPrimitive.Root>
      </div>
    </div>
  );
}
