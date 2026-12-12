import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import { syncService } from '../services/syncService';
import type { SyncStatus, SyncResult, RetryOutcome } from '../services/syncService';
import { offlineQueue } from '../services/offlineQueue';
import type { QueuedRequest } from '../services/offlineQueue';
import { getAuthToken } from '../services/session';

/** While anything is waiting, try again this often. Covers a weak connection and a busy server. */
export const AUTO_RETRY_MS = 30_000;
/** How long "N saves sent" stays on screen. */
const SENT_NOTICE_MS = 5_000;

interface OfflineContextType {
  isOnline: boolean;
  /** Changes waiting to be sent. */
  queueSize: number;
  /** Changes the server refused. They are kept until a person retries or discards them. */
  needsAttention: QueuedRequest[];
  syncStatus: SyncStatus;
  /** True when waiting changes cannot be sent until the person signs in again. */
  signInNeeded: boolean;
  /** Changes waiting for a different person to sign in on this device. */
  heldForOtherUser: number;
  /** How many changes the last pass sent. Clears itself after a few seconds. */
  justSent: number;
  triggerSync: () => Promise<void>;
  /** Send one refused change again and say what happened. */
  retryRejected: (id: string) => Promise<RetryOutcome>;
  /** Delete a refused change for good. */
  discardRejected: (id: string) => Promise<void>;
}

const OfflineContext = createContext<OfflineContextType | undefined>(undefined);

export function OfflineProvider({ children }: { children: React.ReactNode }) {
  const { isOnline, wasOffline } = useNetworkStatus();
  const [queueSize, setQueueSize] = useState(0);
  const [needsAttention, setNeedsAttention] = useState<QueuedRequest[]>([]);
  const [signInNeeded, setSignInNeeded] = useState(false);
  const [heldForOtherUser, setHeldForOtherUser] = useState(0);
  const [justSent, setJustSent] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({
    isSyncing: false,
    progress: 0,
    total: 0,
  });

  const pendingRef = useRef(0);
  /** The login that was refused, so we do not keep sending a token we know is no good. */
  const refusedTokenRef = useRef<string | null>(null);
  const sentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    const [counts, parked] = await Promise.all([offlineQueue.getCounts(), offlineQueue.getNeedsAttention()]);
    pendingRef.current = counts.pending;
    setQueueSize(counts.pending);
    // Only replace the list when it changed, so polling does not re-render the screen every 2 seconds.
    setNeedsAttention(prev => {
      const same = prev.length === parked.length && prev.every((r, i) => r.id === parked[i].id && r.error === parked[i].error);
      return same ? prev : parked;
    });
  }, []);

  // Keep the counts fresh.
  useEffect(() => {
    void refresh();
    const interval = setInterval(() => void refresh(), 2000);
    return () => clearInterval(interval);
  }, [refresh]);

  useEffect(() => {
    return syncService.onSyncStatusChange(setSyncStatus);
  }, []);

  useEffect(() => () => {
    if (sentTimer.current) clearTimeout(sentTimer.current);
  }, []);

  const flashSent = useCallback((count: number) => {
    setJustSent(count);
    if (sentTimer.current) clearTimeout(sentTimer.current);
    sentTimer.current = setTimeout(() => setJustSent(0), SENT_NOTICE_MS);
  }, []);

  const noteResult = useCallback((result: SyncResult) => {
    setHeldForOtherUser(result.heldForOtherUser);
    if (result.stoppedBecause === 'sign-in') {
      refusedTokenRef.current = getAuthToken() ?? '';
      setSignInNeeded(true);
    } else {
      refusedTokenRef.current = null;
      setSignInNeeded(false);
    }
    if (result.sent > 0) flashSent(result.sent);
  }, [flashSent]);

  // Stable on purpose: the sync service guards against overlapping passes itself, and a callback that
  // changed identity whenever sync status changed used to re-fire the "back online" effect.
  const triggerSync = useCallback(async () => {
    if (!navigator.onLine) {
      console.log('[OfflineContext] Cannot sync while offline');
      return;
    }
    if (syncService.busy) return;
    noteResult(await syncService.syncQueue());
    await refresh();
  }, [noteResult, refresh]);

  // Send as soon as the connection comes back.
  useEffect(() => {
    if (wasOffline && isOnline) {
      console.log('[OfflineContext] Connection restored, triggering sync');
      void triggerSync();
    }
  }, [wasOffline, isOnline, triggerSync]);

  // Send what is left over from last time the app ran.
  useEffect(() => {
    void triggerSync();
  }, [triggerSync]);

  // Keep trying while anything is waiting, and when the app comes back to the front.
  useEffect(() => {
    const loginRefused = () => refusedTokenRef.current !== null;
    const loginChanged = () => refusedTokenRef.current !== (getAuthToken() ?? '');
    const tryAgain = () => {
      if (pendingRef.current === 0 || !navigator.onLine || syncService.busy) return;
      // If the login was refused and has not changed, sending again would only be refused again.
      if (loginRefused() && !loginChanged()) return;
      void triggerSync();
    };
    const interval = setInterval(tryAgain, AUTO_RETRY_MS);
    // Someone signed in again after a refusal: send straight away instead of waiting for the next try.
    const watchLogin = setInterval(() => {
      if (loginRefused() && loginChanged()) tryAgain();
    }, 2000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tryAgain();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      clearInterval(watchLogin);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [triggerSync]);

  const retryRejected = useCallback(async (id: string) => {
    const outcome = await syncService.retryRejected(id);
    if (outcome === 'sent') flashSent(1);
    await refresh();
    return outcome;
  }, [flashSent, refresh]);

  const discardRejected = useCallback(async (id: string) => {
    await offlineQueue.removeRequest(id);
    await refresh();
  }, [refresh]);

  return (
    <OfflineContext.Provider
      value={{
        isOnline,
        queueSize,
        needsAttention,
        syncStatus,
        // Both only mean something while something is waiting.
        signInNeeded: signInNeeded && queueSize > 0,
        heldForOtherUser: queueSize > 0 ? heldForOtherUser : 0,
        justSent,
        triggerSync,
        retryRejected,
        discardRejected,
      }}
    >
      {children}
    </OfflineContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useOffline() {
  const context = useContext(OfflineContext);
  if (!context) {
    throw new Error('useOffline must be used within OfflineProvider');
  }
  return context;
}
