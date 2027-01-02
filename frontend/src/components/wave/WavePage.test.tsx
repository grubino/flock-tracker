import { describe, it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '../../test/test-utils';
import { waveApi } from '../../services/api';
import type { WaveRow } from '../../types';
import WavePage from './WavePage';

const row = (patch: Partial<WaveRow>): WaveRow => ({
  expense_id: 1, record_id: null, state: null, error: null, problems: [], fingerprint: 'abc',
  paid_from: 'Personal card', date: '2027-01-05', description: 'Pellets', amount: '12.50',
  lines: [{ category: 'feed', wave_category: 'Animal feed', amount: '12.50' }], ...patch,
});

const show = (sections: Record<string, WaveRow[]>) => {
  vi.mocked(waveApi.overview).mockResolvedValue({
    data: {
      to_send: [], match: [], sending: [], attention: [], done: [], done_count: 0,
      start_date: '2027-01-01', ...sections,
    },
  } as never);
  render(<WavePage />);
};

describe('Wave page', () => {
  beforeEach(() => {
    vi.mocked(waveApi.send).mockResolvedValue({ data: { queued: [1], refused: [] } } as never);
    vi.mocked(waveApi.resend).mockResolvedValue({ data: {} } as never);
  });

  it('sends only what was ticked, after asking', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    show({ to_send: [row({}), row({ expense_id: 2, description: 'Posts', fingerprint: 'def' })] });
    const user = userEvent.setup();

    expect(await screen.findByText('Pellets')).toBeInTheDocument();
    expect(screen.getAllByText(/Feed → Animal feed/)).toHaveLength(2);
    await user.click(screen.getByRole('checkbox', { name: 'Send Posts' }));
    await user.click(screen.getByRole('button', { name: 'Send 1 to Wave' }));

    await waitFor(() => expect(waveApi.send).toHaveBeenCalledWith([{ expense_id: 2, fingerprint: 'def' }]));
    expect(confirm.mock.calls[0][0]).toContain('1 expense');
    confirm.mockRestore();
  });

  it('sends nothing when the question is answered no', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    show({ to_send: [row({})] });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('checkbox', { name: 'All' }));
    await user.click(screen.getByRole('button', { name: 'Send 1 to Wave' }));

    expect(waveApi.send).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('offers no way to send what Wave imports from the bank', async () => {
    show({ match: [row({})] });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Match in Wave (1)' }));

    expect(screen.getByRole('button', { name: 'Done in Wave' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Send/ })).not.toBeInTheDocument();
  });

  it('lets a lost reply be sent again', async () => {
    show({ attention: [row({ kind: 'unknown', record_id: 7, state: 'unknown' })] });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Needs attention (1)' }));
    await user.click(screen.getByRole('button', { name: 'Send again' }));

    await waitFor(() => expect(waveApi.resend).toHaveBeenCalledWith(7));
  });
});
