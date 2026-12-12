import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { OfflineProvider, useOffline, AUTO_RETRY_MS } from './OfflineContext';
import type { SyncResult, SyncStatus } from '../services/syncService';
import type { QueuedRequest } from '../services/offlineQueue';

const net = vi.hoisted(() => ({ isOnline: true, wasOffline: false }));
vi.mock('../hooks/useNetworkStatus', () => ({ useNetworkStatus: () => net }));

const sync = vi.hoisted(() => ({
  syncQueue: vi.fn(),
  retryRejected: vi.fn(),
  busy: false,
  listeners: new Set<(status: SyncStatus) => void>(),
}));
vi.mock('../services/syncService', () => ({
  syncService: {
    syncQueue: sync.syncQueue,
    retryRejected: sync.retryRejected,
    get busy() { return sync.busy; },
    onSyncStatusChange: (listener: (status: SyncStatus) => void) => {
      sync.listeners.add(listener);
      return () => sync.listeners.delete(listener);
    },
  },
}));

const queue = vi.hoisted(() => ({
  pending: 0,
  parked: [] as QueuedRequest[],
}));
const queueApi = vi.hoisted(() => ({
  getCounts: vi.fn(),
  getNeedsAttention: vi.fn(),
  retry: vi.fn(),
  removeRequest: vi.fn(),
}));
vi.mock('../services/offlineQueue', () => ({ offlineQueue: queueApi }));

const result = (overrides: Partial<SyncResult> = {}): SyncResult => ({
  total: 0, sent: 0, rejected: 0, remaining: 0, heldForOtherUser: 0, ...overrides,
});

let latest!: ReturnType<typeof useOffline>;
function Probe() {
  latest = useOffline();
  return null;
}

const mount = async () => {
  render(<OfflineProvider><Probe /></OfflineProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  net.isOnline = true;
  net.wasOffline = false;
  sync.busy = false;
  sync.listeners.clear();
  queue.pending = 0;
  queue.parked = [];
  localStorage.clear();
  localStorage.setItem('auth_token', 'TOKEN-1');
  sync.syncQueue.mockReset().mockResolvedValue(result());
  sync.retryRejected.mockReset().mockResolvedValue('refused');
  queueApi.getCounts.mockReset().mockImplementation(async () => ({ pending: queue.pending, needsAttention: queue.parked.length }));
  queueApi.getNeedsAttention.mockReset().mockImplementation(async () => queue.parked);
  queueApi.retry.mockReset().mockResolvedValue(undefined);
  queueApi.removeRequest.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const parkedRequest = (id: string): QueuedRequest => ({
  id, url: '/api/events', method: 'POST', timestamp: 1, retryCount: 0, needsAttention: true, error: 'No',
});

describe('when it sends', () => {
  it('tries once when the app starts, to send what was left from last time', async () => {
    await mount();
    expect(sync.syncQueue).toHaveBeenCalledTimes(1);
  });

  it('sends once when the connection comes back, however many status updates happen meanwhile', async () => {
    const { rerender } = render(<OfflineProvider><Probe /></OfflineProvider>);
    await tick(0);
    sync.syncQueue.mockClear();

    net.wasOffline = true;
    rerender(<OfflineProvider><Probe /></OfflineProvider>);
    await tick(0);
    expect(sync.syncQueue).toHaveBeenCalledTimes(1);

    // Status changes while the one-second "back online" window is still open. The old code started
    // another pass every time this happened, which with an expired login burned through the retries.
    const emit = (status: SyncStatus) => act(() => { sync.listeners.forEach(listener => listener(status)); });
    emit({ isSyncing: true, progress: 1, total: 2 });
    emit({ isSyncing: false, progress: 0, total: 0 });
    await tick(900);

    expect(sync.syncQueue).toHaveBeenCalledTimes(1);
  });

  it('keeps trying while changes are waiting, and stays quiet when nothing is', async () => {
    await mount();
    sync.syncQueue.mockClear();

    await tick(AUTO_RETRY_MS * 2);
    expect(sync.syncQueue).not.toHaveBeenCalled();

    queue.pending = 2;
    await tick(2000); // the counts refresh
    expect(latest.queueSize).toBe(2);
    await tick(AUTO_RETRY_MS);
    expect(sync.syncQueue).toHaveBeenCalled();
  });

  it('does not try while the phone is offline', async () => {
    await mount();
    sync.syncQueue.mockClear();
    queue.pending = 1;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await tick(AUTO_RETRY_MS * 2);
    expect(sync.syncQueue).not.toHaveBeenCalled();
  });
});

describe('signing in again', () => {
  const refuse = () => sync.syncQueue.mockResolvedValue(result({ total: 1, remaining: 1, stoppedBecause: 'sign-in' }));

  it('is asked for when the login is refused, and the refused login is not sent again', async () => {
    queue.pending = 1;
    refuse();
    await mount();
    await tick(2000);
    expect(latest.signInNeeded).toBe(true);

    sync.syncQueue.mockClear();
    await tick(AUTO_RETRY_MS * 3);
    expect(sync.syncQueue).not.toHaveBeenCalled();
  });

  it('sends again within a couple of seconds of a new login', async () => {
    queue.pending = 1;
    refuse();
    await mount();
    await tick(2000);
    expect(latest.signInNeeded).toBe(true);

    sync.syncQueue.mockClear().mockImplementation(async () => {
      queue.pending = 0;
      return result({ total: 1, sent: 1 });
    });
    localStorage.setItem('auth_token', 'TOKEN-2');
    await tick(2100);

    expect(sync.syncQueue).toHaveBeenCalledTimes(1);
    expect(latest.signInNeeded).toBe(false);
    expect(latest.justSent).toBe(1);
  });

  it('is not asked for when nothing is waiting', async () => {
    refuse();
    await mount();
    expect(latest.signInNeeded).toBe(false);
  });
});

describe('what the person sees', () => {
  it('says how many were just sent, then stops saying it', async () => {
    sync.syncQueue.mockResolvedValue(result({ total: 3, sent: 3 }));
    await mount();
    expect(latest.justSent).toBe(3);
    await tick(5100);
    expect(latest.justSent).toBe(0);
  });

  it('lists the changes the server refused', async () => {
    queue.parked = [parkedRequest('a'), parkedRequest('b')];
    await mount();
    expect(latest.needsAttention.map(r => r.id)).toEqual(['a', 'b']);
  });

  it('reports changes held for someone else on a shared phone', async () => {
    queue.pending = 2;
    sync.syncQueue.mockResolvedValue(result({ total: 2, remaining: 2, heldForOtherUser: 2 }));
    await mount();
    await tick(2000);
    expect(latest.heldForOtherUser).toBe(2);
  });
});

describe('deciding about refused changes', () => {
  it('retrying one sends just that one and reports what the server made of it', async () => {
    queue.parked = [parkedRequest('a'), parkedRequest('b')];
    await mount();
    sync.syncQueue.mockClear();
    sync.retryRejected.mockResolvedValue('refused');

    let outcome;
    await act(async () => { outcome = await latest.retryRejected('a'); });

    expect(outcome).toBe('refused');
    expect(sync.retryRejected).toHaveBeenCalledExactlyOnceWith('a');
    expect(sync.syncQueue).not.toHaveBeenCalled();
    expect(latest.justSent).toBe(0);
  });

  it('says so when the retry got through', async () => {
    queue.parked = [parkedRequest('a')];
    await mount();
    sync.retryRejected.mockImplementation(async () => {
      queue.parked = [];
      return 'sent';
    });

    await act(async () => { await latest.retryRejected('a'); });

    expect(latest.justSent).toBe(1);
    expect(latest.needsAttention).toEqual([]);
  });

  it('discarding deletes only that change', async () => {
    queue.parked = [parkedRequest('a'), parkedRequest('b')];
    await mount();
    await act(async () => { await latest.discardRejected('b'); });
    expect(queueApi.removeRequest).toHaveBeenCalledExactlyOnceWith('b');
  });
});
