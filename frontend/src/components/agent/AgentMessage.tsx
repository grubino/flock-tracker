import {
  ActionBarPrimitive,
  MessagePrimitive,
  useAuiState,
  type AssistantState,
  type TextMessagePartProps,
  type ToolCallMessagePartProps,
} from '@assistant-ui/react';
import { Spinner } from '@fluentui/react-components';
import {
  ArrowClockwise24Regular,
  ChatSparkle24Regular,
  Copy24Regular,
} from '@fluentui/react-icons';
import { LOOKUP_TOOL_NAME } from './agentAdapter';

/** The server's explanation as assistant-ui stores it on a failed message. */
function readMessageError(state: AssistantState): string | null {
  const status = state.message.status;
  if (status?.type !== 'incomplete' || status.reason !== 'error') return null;
  const error = status.error;
  if (typeof error === 'string') return error;
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message;
  }
  return 'That did not work. Try again.';
}

function UserText({ text }: TextMessagePartProps) {
  return <div className="a-bubble">{text}</div>;
}

function AssistantText({ text }: TextMessagePartProps) {
  return <div className="a-answer">{text}</div>;
}

/** The SQL behind an answer, closed until opened. */
function LookupDetails({ args }: ToolCallMessagePartProps) {
  const sql = typeof args?.sql === 'string' ? args.sql : '';
  if (!sql) return null;
  return (
    <details className="a-sql">
      <summary>Show SQL query</summary>
      <pre>{sql}</pre>
    </details>
  );
}

const USER_PARTS = { Text: UserText };

const ASSISTANT_PARTS = {
  Text: AssistantText,
  tools: {
    by_name: {
      [LOOKUP_TOOL_NAME]: LookupDetails,
    },
  },
};

export function UserMessage() {
  return (
    <MessagePrimitive.Root className="a-msg a-msg--user">
      <MessagePrimitive.Parts components={USER_PARTS} />
    </MessagePrimitive.Root>
  );
}

export function AssistantMessage() {
  const running = useAuiState(s => s.message.status?.type === 'running');
  const answered = useAuiState(s =>
    s.message.parts.some(part => part.type === 'text' && part.text.length > 0),
  );
  const stopped = useAuiState(
    s => s.message.status?.type === 'incomplete' && s.message.status.reason === 'cancelled',
  );
  const error = useAuiState(readMessageError);
  const copied = useAuiState(s => s.message.isCopied);

  return (
    <MessagePrimitive.Root className="a-msg a-msg--assistant">
      <div className="a-avatar" aria-hidden="true">
        <ChatSparkle24Regular />
      </div>
      <div className="a-msg__body">
        {running && !answered && (
          <div className="a-thinking" role="status">
            <Spinner size="extra-tiny" />
            <span>Looking through your records…</span>
          </div>
        )}
        {stopped && <p className="a-stopped">Stopped.</p>}
        {error && (
          <div className="a-error" role="alert">
            {error}
          </div>
        )}
        <MessagePrimitive.Parts components={ASSISTANT_PARTS} />
        <ActionBarPrimitive.Root className="a-actions" hideWhenRunning>
          <ActionBarPrimitive.Copy className="a-action" aria-label="Copy answer">
            <Copy24Regular aria-hidden="true" />
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </ActionBarPrimitive.Copy>
          <ActionBarPrimitive.Reload className="a-action" aria-label="Ask again">
            <ArrowClockwise24Regular aria-hidden="true" />
            <span>Ask again</span>
          </ActionBarPrimitive.Reload>
        </ActionBarPrimitive.Root>
      </div>
    </MessagePrimitive.Root>
  );
}
