import axios from 'axios';
import type { AxiosRequestConfig, Method } from 'axios';
import { offlineQueue } from './offlineQueue';
import type { QueuedRequest } from './offlineQueue';
import { getAuthToken, getSignedInEmail } from './session';
import { getServerUrl } from './api';

/** A server that answers 5xx this many times in a row for one request has a problem with that request. */
export const MAX_SERVER_ERRORS = 5;

/** A request with no answer after this long is treated like lost signal, so a hung connection cannot stall syncing. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Why a sync pass stopped before reaching the end of the queue. */
export type StopReason = 'offline' | 'sign-in' | 'server';

export interface SyncResult {
  /** Requests that were waiting when the pass started. */
  total: number;
  /** Sent and accepted by the server. */
  sent: number;
  /** Refused by the server and parked for a person to review. They are kept, never deleted. */
  rejected: number;
  /** Still waiting to be sent after this pass. */
  remaining: number;
  /** Waiting for a different person to sign in (included in `remaining`). */
  heldForOtherUser: number;
  stoppedBecause?: StopReason;
}

/** What happened when a person asked for one refused request to be sent again. */
export type RetryOutcome =
  /** The server accepted it. */
  | 'sent'
  /** The server refused it again. It stays in the "could not be sent" list with the new reason. */
  | 'refused'
  /** Could not get through right now (no signal, expired login, busy server). It is back in the queue. */
  | 'waiting'
  /** It was no longer in the list. */
  | 'gone';

export interface SyncStatus {
  isSyncing: boolean;
  progress: number;
  total: number;
  currentRequest?: QueuedRequest;
}

type Failure =
  /** No answer at all: no signal, unreachable server, timeout. Try again later. */
  | { kind: 'offline'; message: string }
  /** The login is missing or expired. A person has to sign in again. */
  | { kind: 'auth'; message: string }
  /** The server hit an error. Try again later, but not forever. */
  | { kind: 'server'; message: string; countsAsStrike: boolean }
  /** The server understood and refused. Retrying the same request will not help. */
  | { kind: 'rejected'; message: string };

interface ErrorLike {
  code?: string;
  isAxiosError?: boolean;
  message?: string;
  response?: { status?: number; data?: unknown };
}

/** The server's explanation, in words a person can read. */
function explain(data: unknown, status: number): string {
  const detail = (data as { detail?: unknown } | null | undefined)?.detail;
  if (typeof detail === 'string' && detail) return detail;
  if (Array.isArray(detail)) {
    const lines = detail
      .map(item => {
        const entry = item as { loc?: unknown[]; msg?: string };
        if (!entry?.msg) return null;
        const field = Array.isArray(entry.loc) ? entry.loc.filter(p => p !== 'body').join('.') : '';
        return field ? `${field}: ${entry.msg}` : entry.msg;
      })
      .filter(Boolean);
    if (lines.length) return lines.slice(0, 3).join('; ');
  }
  return `The server refused it (error ${status}).`;
}

export function classifyFailure(error: unknown): Failure {
  const e = (error ?? {}) as ErrorLike;
  const status = e.response?.status;

  if (status === undefined) {
    // Axios errors with no response are network problems. Anything else is a bug in our own code,
    // which we treat as a server-side strike so it cannot block the queue forever.
    if (e.isAxiosError || e.code) return { kind: 'offline', message: 'No signal' };
    return { kind: 'server', message: e.message || 'Unexpected error', countsAsStrike: true };
  }
  if (status === 401) return { kind: 'auth', message: 'You need to sign in again' };
  if (status === 408 || status === 429) {
    return { kind: 'server', message: `The server is busy (error ${status})`, countsAsStrike: false };
  }
  if (status >= 500) {
    return { kind: 'server', message: `The server had an error (${status})`, countsAsStrike: true };
  }
  return { kind: 'rejected', message: explain(e.response?.data, status) };
}

/** Stored URLs are relative to the server in use now, so a changed server address still works. */
function resolveUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  return `${getServerUrl()}${url.startsWith('/') ? '' : '/'}${url}`;
}

class SyncService {
  private isSyncing = false;
  private syncListeners: Array<(status: SyncStatus) => void> = [];

  get busy(): boolean {
    return this.isSyncing;
  }

  /**
   * Send everything that is waiting, oldest first.
   *
   * Nothing is ever deleted because a send failed. A request leaves the queue only when the server
   * accepted it, or when a person discards it. Problems that are not the request's fault (no signal,
   * an expired login, a busy server) stop the pass and leave the request where it is, so order is
   * kept and the next pass tries again. A request the server refuses is parked as "needs attention".
   */
  async syncQueue(): Promise<SyncResult> {
    if (this.isSyncing) {
      return { total: 0, sent: 0, rejected: 0, remaining: 0, heldForOtherUser: 0 };
    }

    this.isSyncing = true;
    try {
      const pending = await offlineQueue.getPending();
      const result: SyncResult = {
        total: pending.length,
        sent: 0,
        rejected: 0,
        remaining: pending.length,
        heldForOtherUser: 0,
      };
      if (pending.length === 0) return result;

      const token = getAuthToken();
      if (!token) {
        result.stoppedBecause = 'sign-in';
        return result;
      }
      const me = getSignedInEmail();

      this.notifyListeners({ isSyncing: true, progress: 0, total: pending.length });

      for (let i = 0; i < pending.length; i++) {
        const request = pending[i];

        // Never send one person's work under another person's login.
        if (request.queuedBy && me && request.queuedBy !== me) {
          result.heldForOtherUser++;
          continue;
        }

        this.notifyListeners({
          isSyncing: true,
          progress: i + 1,
          total: pending.length,
          currentRequest: request,
        });

        try {
          await this.executeRequest(request, token);
          await offlineQueue.removeRequest(request.id);
          result.sent++;
          result.remaining--;
          continue;
        } catch (error) {
          const failure = classifyFailure(error);
          console.warn(`[SyncService] Request ${i + 1}/${pending.length} not sent (${failure.kind}):`, failure.message);

          if (failure.kind === 'rejected') {
            await offlineQueue.markNeedsAttention(request.id, failure.message);
            result.rejected++;
            result.remaining--;
            continue;
          }

          if (failure.kind === 'server' && failure.countsAsStrike) {
            await offlineQueue.incrementRetryCount(request.id);
            if (request.retryCount + 1 >= MAX_SERVER_ERRORS) {
              await offlineQueue.markNeedsAttention(
                request.id,
                `${failure.message}. It failed ${MAX_SERVER_ERRORS} times in a row.`
              );
              result.rejected++;
              result.remaining--;
              continue;
            }
          }
          await offlineQueue.updateRequest(request.id, { error: failure.message });

          // Stop here: later requests may depend on this one, and the same problem will hit them too.
          result.stoppedBecause =
            failure.kind === 'auth' ? 'sign-in' : failure.kind === 'offline' ? 'offline' : 'server';
          break;
        }
      }

      return result;
    } finally {
      this.isSyncing = false;
      this.notifyListeners({ isSyncing: false, progress: 0, total: 0 });
    }
  }

  /**
   * Send one refused request again, on a person's say-so, and report what the server made of it.
   * If the problem this time is not the request's fault it goes back in the normal queue.
   */
  async retryRejected(id: string): Promise<RetryOutcome> {
    const request = (await offlineQueue.getNeedsAttention()).find(r => r.id === id);
    if (!request) return 'gone';

    const token = getAuthToken();
    if (this.isSyncing || !token) {
      await offlineQueue.retry(id);
      return 'waiting';
    }

    this.isSyncing = true;
    try {
      await this.executeRequest(request, token);
      await offlineQueue.removeRequest(id);
      return 'sent';
    } catch (error) {
      const failure = classifyFailure(error);
      if (failure.kind === 'rejected') {
        await offlineQueue.markNeedsAttention(id, failure.message);
        return 'refused';
      }
      await offlineQueue.retry(id);
      return 'waiting';
    } finally {
      this.isSyncing = false;
    }
  }

  private async executeRequest(request: QueuedRequest, token: string): Promise<void> {
    const config: AxiosRequestConfig = {
      method: request.method as Method,
      url: resolveUrl(request.url),
      data: request.data,
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        ...request.headers,
        // Always the login in use now. The one stored with old requests may have expired.
        Authorization: `Bearer ${token}`,
        'X-Offline-Sync': 'true', // Mark as a synced request
      },
    };

    await axios(config);
  }

  onSyncStatusChange(listener: (status: SyncStatus) => void): () => void {
    this.syncListeners.push(listener);
    return () => {
      this.syncListeners = this.syncListeners.filter(l => l !== listener);
    };
  }

  private notifyListeners(status: SyncStatus): void {
    this.syncListeners.forEach(listener => listener(status));
  }
}

export const syncService = new SyncService();
