import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { OfflineIndicator } from './OfflineIndicator';
import type { QueuedRequest } from '../services/offlineQueue';

const offline = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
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
  id, url: '/api/vendors', method: 'POST', data: { name: 'Valley Feed Co' }, timestamp: 1, retryCount: 0,
  needsAttention: true, error: 'Vendor already exists', ...overrides,
});

const renderIndicator = () =>
  render(<FluentProvider theme={webLightTheme}><OfflineIndicator /></FluentProvider>);

beforeEach(() => {
  // Fluent's motion hooks ask the browser whether the user prefers reduced motion.
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
    onchange: null,
  })) as typeof window.matchMedia;
  state();
  triggerSync.mockReset();
  retryRejected.mockReset().mockResolvedValue('refused');
  discardRejected.mockReset().mockResolvedValue(undefined);
  auth.logout.mockReset();
});
afterEach(cleanup);

describe('desktop offline indicator', () => {
  it('shows nothing when everything is sent', () => {
    const { container } = renderIndicator();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toBe('');
  });

  it('offers to sync waiting changes', () => {
    state({ queueSize: 2 });
    renderIndicator();
    expect(screen.getByText('2 changes pending')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sync Now' }));
    expect(triggerSync).toHaveBeenCalled();
  });

  it('asks for a new sign-in instead of offering to sync', () => {
    state({ queueSize: 1, signInNeeded: true });
    renderIndicator();
    expect(screen.getByText('Sign in again to send 1 change')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sync Now' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('reviews refused changes: retry, and delete only after a second click', async () => {
    state({ needsAttention: [parked('a'), parked('b', { error: 'Other problem' })] });
    renderIndicator();
    expect(screen.getByRole('alert')).toHaveTextContent('2 changes could not be sent');

    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Vendor already exists')).toBeInTheDocument();
    expect(within(dialog).getAllByText(/Add shop – Valley Feed Co/)).toHaveLength(2);

    await act(async () => {
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Try again' })[0]);
    });
    expect(retryRejected).toHaveBeenCalledExactlyOnceWith('a');
    expect(within(dialog).getByText('The server still did not accept it. Vendor already exists')).toBeInTheDocument();

    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Delete' })[1]);
    expect(discardRejected).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Really delete?' }));
    });
    expect(discardRejected).toHaveBeenCalledExactlyOnceWith('b');
  });
});
