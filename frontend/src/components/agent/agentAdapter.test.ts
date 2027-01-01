import { describe, it, expect, vi } from 'vitest';
import type { ChatModelRunOptions, ThreadMessage } from '@assistant-ui/react';
import { agentAdapter, LOOKUP_TOOL_NAME } from './agentAdapter';
import { agentApi } from '../../services/api';
import { waitForTask } from '../../services/tasks';

vi.mock('../../services/tasks', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/tasks')>();
  return { ...actual, waitForTask: vi.fn() };
});

const user = (text: string) =>
  ({ id: `u-${text}`, role: 'user', content: [{ type: 'text', text }] }) as unknown as ThreadMessage;

const assistant = (text: string) =>
  ({ id: `a-${text}`, role: 'assistant', content: [{ type: 'text', text }] }) as unknown as ThreadMessage;

function options(
  messages: ThreadMessage[],
  abortSignal: AbortSignal = new AbortController().signal,
): ChatModelRunOptions {
  return {
    messages,
    abortSignal,
    runConfig: {},
    context: {},
    unstable_getMessage: () => messages[messages.length - 1],
  } as unknown as ChatModelRunOptions;
}

describe('agentAdapter', () => {
  it('asks the last user question and returns the answer with the SQL lookup', async () => {
    vi.mocked(agentApi.ask).mockResolvedValue({ data: { task_id: 'task-1' } } as any);
    vi.mocked(waitForTask).mockResolvedValue({
      answer: 'There are 12 sheep.',
      sql: 'SELECT count(*) FROM animals',
    } as never);

    const result = await agentAdapter.run(
      options([user('How many sheep?'), assistant('Old answer'), user('How many sheep do we have?')]),
    );

    expect(agentApi.ask).toHaveBeenCalledWith('How many sheep do we have?');
    expect(result.content).toEqual([
      { type: 'text', text: 'There are 12 sheep.' },
      {
        type: 'tool-call',
        toolCallId: LOOKUP_TOOL_NAME,
        toolName: LOOKUP_TOOL_NAME,
        args: { sql: 'SELECT count(*) FROM animals' },
        argsText: JSON.stringify({ sql: 'SELECT count(*) FROM animals' }),
      },
    ]);
  });

  it('returns only the text when there was no lookup', async () => {
    vi.mocked(agentApi.ask).mockResolvedValue({ data: { task_id: 'task-2' } } as any);
    vi.mocked(waitForTask).mockResolvedValue({ answer: 'I cannot see that information.', sql: null } as never);

    const result = await agentAdapter.run(options([user('What is the weather?')]));

    expect(result.content).toEqual([{ type: 'text', text: 'I cannot see that information.' }]);
  });

  it('throws the friendly failure message the server gave', async () => {
    vi.mocked(agentApi.ask).mockResolvedValue({ data: { task_id: 'task-3' } } as any);
    vi.mocked(waitForTask).mockRejectedValue({
      response: { data: { detail: 'No answer was reached. Try asking something narrower.' } },
    });

    await expect(agentAdapter.run(options([user('Something vague')]))).rejects.toThrow(
      'No answer was reached. Try asking something narrower.',
    );
  });

  it('turns a cancelled wait into an AbortError so the message is marked stopped', async () => {
    vi.mocked(agentApi.ask).mockResolvedValue({ data: { task_id: 'task-4' } } as any);
    const controller = new AbortController();
    vi.mocked(waitForTask).mockImplementation(async () => {
      controller.abort();
      throw new Error('cancelled');
    });

    await expect(
      agentAdapter.run(options([user('How many sheep?')], controller.signal)),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not ask the server after the run is aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      agentAdapter.run(options([user('How many sheep?')], controller.signal)),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(agentApi.ask).not.toHaveBeenCalled();
  });
});
