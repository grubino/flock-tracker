import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import OfflineBanner from './OfflineBanner';
import { pressBack } from './back';
import type { QueuedRequest } from '../services/offlineQueue';

const offline = vi.hoisted(() => ({
  value: {} as Record<string, unknown>,
}));
vi.mock('../contexts/OfflineContext', () => ({ useOffline: () => offline.value }));

const auth = vi.hoisted(() => ({ logout: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const triggerSync = vi.fn();
const retryRejected = vi.fn();
const discardRejected = vi.fn();

const state = (overrides: Record<string, unknown> = {}) => {
  offline.value = {
    isOnline: true,
    queueSize: 0,
    needsAttention: [],
    syncStatus: { isSyncing: false, progress: 0, total: 0 },
    signInNeeded: false,
    heldForOtherUser: 0,
    justSent: 0,
    triggerSync,
    retryRejected,
    discardRejected,
    ...overrides,
  };
};

const parked = (id: string, overrides: Partial<QueuedRequest> = {}): QueuedRequest => ({
  id,
  url: '/api/events',
  method: 'POST',
  data: { event_type: 'death' },
  timestamp: 1,
  retryCount: 0,
  needsAttention: true,
  error: 'event_type: Input should be a valid event type',
  ...overrides,
});

const renderBanner = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<OfflineBanner />} />
        <Route path="/login" element={<h1>Sign in page</h1>} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  state();
  triggerSync.mockReset();
  retryRejected.mockReset().mockResolvedValue('refused');
  discardRejected.mockReset().mockResolvedValue(undefined);
  auth.logout.mockReset();
});
afterEach(cleanup);

describe('status', () => {
  it('shows nothing when everything is sent', () => {
    const { container } = renderBanner();
    expect(container).toBeEmptyDOMElement();
  });

  it('offers to send waiting saves', () => {
    state({ queueSize: 2 });
    renderBanner();
    expect(screen.getByRole('status')).toHaveTextContent('2 saves waiting to send');
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    expect(triggerSync).toHaveBeenCalled();
  });

  it('says there is no signal, with no Send now button', () => {
    state({ isOnline: false, queueSize: 1 });
    renderBanner();
    expect(screen.getByRole('status')).toHaveTextContent('No signal. 1 save waiting to send.');
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  });

  it('shows progress while sending', () => {
    state({ queueSize: 3, syncStatus: { isSyncing: true, progress: 2, total: 3 } });
    renderBanner();
    expect(screen.getByRole('status')).toHaveTextContent('Sending 2 of 3…');
  });

  it('confirms what was just sent', () => {
    state({ justSent: 3 });
    renderBanner();
    expect(screen.getByRole('status')).toHaveTextContent('3 saves sent');
  });

  it('mentions saves that belong to someone else on the phone', () => {
    state({ queueSize: 3, heldForOtherUser: 2 });
    renderBanner();
    expect(screen.getByRole('status')).toHaveTextContent('3 saves waiting to send (2 for someone else on this phone)');
  });
});

describe('sign in again', () => {
  it('explains that the saves are safe and are waiting for a new sign-in', () => {
    state({ queueSize: 2, signInNeeded: true });
    renderBanner();
    expect(screen.getByRole('status')).toHaveTextContent('Sign in again to send 2 saves');
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  });

  it('signs out and goes to the sign-in screen', () => {
    state({ queueSize: 1, signInNeeded: true });
    renderBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(auth.logout).toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Sign in page' })).toBeInTheDocument();
  });
});

describe('saves the server refused', () => {
  const open = () => {
    renderBanner();
    expect(screen.getByRole('alert')).toHaveTextContent('2 saves could not be sent');
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    return screen.getByRole('dialog');
  };

  beforeEach(() => {
    state({
      needsAttention: [
        parked('a'),
        parked('b', { url: '/api/animals', data: { tag_number: '101', name: 'Daisy' }, error: 'Tag number already exists' }),
      ],
    });
  });

  it('lists each one in plain words with the reason', () => {
    const sheet = open();
    expect(within(sheet).getByText('Record event')).toBeInTheDocument();
    expect(within(sheet).getByText('death')).toBeInTheDocument();
    expect(within(sheet).getByText('event_type: Input should be a valid event type')).toBeInTheDocument();
    expect(within(sheet).getByText('Add animal')).toBeInTheDocument();
    expect(within(sheet).getByText('Daisy, tag 101')).toBeInTheDocument();
    expect(within(sheet).getByText('Tag number already exists')).toBeInTheDocument();
  });

  it('sends one again, and says so when the server still will not take it', async () => {
    const sheet = open();
    await act(async () => {
      fireEvent.click(within(sheet).getAllByRole('button', { name: 'Try again' })[1]);
    });
    expect(retryRejected).toHaveBeenCalledExactlyOnceWith('b');
    // The sheet stays open on the same item so the person sees what happened.
    expect(within(screen.getByRole('dialog')).getByText('The server still did not accept it. Tag number already exists')).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByText('event_type: Input should be a valid event type')).toBeInTheDocument();
  });

  it('shows that it is trying while it waits', async () => {
    let finish!: (outcome: string) => void;
    retryRejected.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const sheet = open();

    fireEvent.click(within(sheet).getAllByRole('button', { name: 'Try again' })[0]);
    expect(within(sheet).getByRole('button', { name: 'Trying…' })).toBeDisabled();

    await act(async () => { finish('sent'); });
    expect(within(sheet).queryByRole('button', { name: 'Trying…' })).toBeNull();
  });

  it('never deletes without asking, and "Keep it" keeps it', () => {
    const sheet = open();
    fireEvent.click(within(sheet).getAllByRole('button', { name: 'Delete' })[0]);

    const confirm = screen.getByRole('alertdialog');
    expect(within(confirm).getByText('Delete this save?')).toBeInTheDocument();
    expect(discardRejected).not.toHaveBeenCalled();

    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(discardRejected).not.toHaveBeenCalled();
  });

  it('deletes after confirming', async () => {
    const sheet = open();
    fireEvent.click(within(sheet).getAllByRole('button', { name: 'Delete' })[1]);
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete it' }));
    });
    expect(discardRejected).toHaveBeenCalledExactlyOnceWith('b');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('closes with the Android Back button', () => {
    open();
    act(() => { pressBack(false); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not pop back open by itself the next time something is refused', () => {
    const view = renderBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // The last refused save is dealt with while the sheet is open...
    state({ needsAttention: [] });
    view.rerender(
      <MemoryRouter><Routes><Route path="/" element={<OfflineBanner />} /></Routes></MemoryRouter>
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    // ...and later another one is refused.
    state({ needsAttention: [parked('c')] });
    view.rerender(
      <MemoryRouter><Routes><Route path="/" element={<OfflineBanner />} /></Routes></MemoryRouter>
    );
    expect(screen.getByRole('alert')).toHaveTextContent('1 save could not be sent');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
