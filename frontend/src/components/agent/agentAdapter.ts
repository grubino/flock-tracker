import type {
  ChatModelAdapter,
  ChatModelRunOptions,
  ThreadAssistantMessagePart,
  ThreadMessage,
} from '@assistant-ui/react';
import { agentApi } from '../../services/api';
import { failureMessage, waitForTask } from '../../services/tasks';

/** Name of the tool-call part that carries the SQL behind an answer. */
export const LOOKUP_TOOL_NAME = 'lookup';

function abortError(): Error {
  const error = new Error('Cancelled');
  error.name = 'AbortError';
  return error;
}

/** Rejects as soon as the run is cancelled, without waiting for the next poll. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** Plain text of the newest question; earlier answers are not sent back to the server. */
function lastUserQuestion(messages: readonly ThreadMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== 'user') continue;
    let text = '';
    for (const part of message.content) {
      if (part.type === 'text') text += part.text;
    }
    return text.trim();
  }
  return '';
}

function assistantContent(answer: string, sql: string | null): ThreadAssistantMessagePart[] {
  const content: ThreadAssistantMessagePart[] = [{ type: 'text', text: answer }];
  if (sql) {
    const args = { sql };
    content.push({
      type: 'tool-call',
      toolCallId: LOOKUP_TOOL_NAME,
      toolName: LOOKUP_TOOL_NAME,
      args,
      argsText: JSON.stringify(args),
    });
  }
  return content;
}

/**
 * Answers the newest question through the existing task queue: ask, then poll until
 * the AI worker is done. Cancelling the run aborts the poll and is not shown as an error.
 */
export const agentAdapter = {
  async run({ messages, abortSignal }: ChatModelRunOptions) {
    const question = lastUserQuestion(messages);
    if (!question) throw new Error('Ask a question about your farm.');
    if (abortSignal.aborted) throw abortError();

    try {
      const { task_id } = await abortable(
        agentApi.ask(question).then(response => response.data),
        abortSignal,
      );
      const result = await abortable(
        waitForTask(
          () => agentApi.getAnswer(task_id).then(response => response.data),
          () => abortSignal.aborted,
        ),
        abortSignal,
      );
      return { content: assistantContent(result.answer, result.sql) };
    } catch (error) {
      if (abortSignal.aborted || (error instanceof Error && error.message === 'cancelled')) {
        throw abortError();
      }
      throw new Error(failureMessage(error));
    }
  },
} satisfies ChatModelAdapter;
