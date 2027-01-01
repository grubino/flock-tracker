import { describe, it, expect, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen } from '../../test/test-utils';
import AgentQuery from './AgentQuery';
import { agentApi } from '../../services/api';
import { waitForTask } from '../../services/tasks';

vi.mock('../../services/tasks', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/tasks')>();
  return { ...actual, waitForTask: vi.fn() };
});

describe('AgentQuery', () => {
  it('shows three example questions and sends one when tapped', async () => {
    vi.mocked(agentApi.ask).mockResolvedValue({ data: { task_id: 'task-1' } } as any);
    vi.mocked(waitForTask).mockResolvedValue({
      answer: 'There are 12 sheep.',
      sql: 'SELECT count(*) FROM animals',
    } as never);

    render(<AgentQuery />);

    expect(screen.getAllByRole('button', { name: /sheep|expenses|vaccinations/i })).toHaveLength(3);

    await userEvent.click(screen.getByRole('button', { name: 'How many sheep do we have?' }));

    expect(await screen.findByText('There are 12 sheep.')).toBeInTheDocument();
    expect(agentApi.ask).toHaveBeenCalledWith('How many sheep do we have?');

    expect(screen.getByText('SELECT count(*) FROM animals')).toBeInTheDocument();
    expect(screen.getByText('Show SQL query').closest('details')).not.toHaveAttribute('open');
  });

  it('sends a typed question with the Ask button', async () => {
    vi.mocked(agentApi.ask).mockResolvedValue({ data: { task_id: 'task-2' } } as any);
    vi.mocked(waitForTask).mockResolvedValue({ answer: 'Feed cost is $50.', sql: null } as never);

    render(<AgentQuery />);

    await userEvent.type(screen.getByLabelText('Ask a question'), 'What did feed cost?');
    await userEvent.click(screen.getByRole('button', { name: 'Send question' }));

    expect(await screen.findByText('Feed cost is $50.')).toBeInTheDocument();
    expect(agentApi.ask).toHaveBeenCalledWith('What did feed cost?');
    expect(screen.queryByText('Show SQL query')).not.toBeInTheDocument();
  });

  it('shows the friendly error and lets the question be asked again', async () => {
    vi.mocked(agentApi.ask).mockResolvedValue({ data: { task_id: 'task-3' } } as any);
    vi.mocked(waitForTask).mockRejectedValue({
      response: { data: { detail: 'No answer was reached. Try asking something narrower.' } },
    });

    render(<AgentQuery />);

    await userEvent.click(screen.getByRole('button', { name: 'Which animals need vaccinations soon?' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No answer was reached. Try asking something narrower.',
    );
    expect(screen.getByRole('button', { name: 'Ask again' })).toBeEnabled();
  });

  it('cancels a question that is still waiting', async () => {
    vi.mocked(agentApi.ask).mockResolvedValue({ data: { task_id: 'task-4' } } as any);
    vi.mocked(waitForTask).mockImplementation(
      (_check, cancelled = () => false) =>
        new Promise((_resolve, reject) => {
          const timer = setInterval(() => {
            if (cancelled()) {
              clearInterval(timer);
              reject(new Error('cancelled'));
            }
          }, 5);
        }),
    );

    render(<AgentQuery />);

    await userEvent.click(screen.getByRole('button', { name: 'How many sheep do we have?' }));
    expect(await screen.findByText('Looking through your records…')).toBeInTheDocument();

    await userEvent.click(await screen.findByRole('button', { name: 'Stop waiting for the answer' }));

    expect(await screen.findByText('Stopped.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
