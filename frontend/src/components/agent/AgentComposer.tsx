import { AuiIf, ComposerPrimitive, useAuiState } from '@assistant-ui/react';
import { Send24Regular, Stop24Regular } from '@fluentui/react-icons';
import { isMobileApp } from '../../mobile/platform';

/** Input stays at the bottom of the chat; Enter sends on the web, the Ask button on phones. */
export default function AgentComposer() {
  const running = useAuiState(s => s.thread.isRunning);

  return (
    <div className="a-composer-wrap">
      <ComposerPrimitive.Root className="a-composer">
        <ComposerPrimitive.Input
          className="a-input"
          placeholder="Ask about your animals, expenses, or events…"
          aria-label="Ask a question"
          maxLength={1000}
          minRows={1}
          maxRows={6}
          disabled={running}
          submitMode={isMobileApp ? 'none' : 'enter'}
        />
        <AuiIf condition={s => s.thread.isRunning}>
          <ComposerPrimitive.Cancel className="a-btn a-cancel" aria-label="Stop waiting for the answer">
            <Stop24Regular aria-hidden="true" />
            <span>Cancel</span>
          </ComposerPrimitive.Cancel>
        </AuiIf>
        <AuiIf condition={s => !s.thread.isRunning}>
          <ComposerPrimitive.Send className="a-btn a-send" aria-label="Send question">
            <Send24Regular aria-hidden="true" />
            <span>Ask</span>
          </ComposerPrimitive.Send>
        </AuiIf>
      </ComposerPrimitive.Root>
      <p className="a-note">An AI service looks up the answer, so check anything that matters.</p>
    </div>
  );
}
