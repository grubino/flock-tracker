import { useOffline } from '../contexts/OfflineContext';

/** Inline signal/sync status. Sits under the header so it never covers a button. */
export default function OfflineBanner() {
  const { isOnline, queueSize, syncStatus, triggerSync } = useOffline();
  if (isOnline && queueSize === 0 && !syncStatus.isSyncing) return null;

  const waiting = `${queueSize} ${queueSize === 1 ? 'save' : 'saves'} waiting to send`;

  return (
    <div className="m-banner" role="status">
      <span>
        {syncStatus.isSyncing
          ? `Sending ${syncStatus.progress} of ${syncStatus.total}…`
          : isOnline
            ? waiting
            : queueSize > 0 ? `No signal. ${waiting}.` : 'No signal'}
      </span>
      {isOnline && queueSize > 0 && !syncStatus.isSyncing && (
        <button type="button" className="m-banner__btn" onClick={() => triggerSync()}>
          Send now
        </button>
      )}
    </div>
  );
}
