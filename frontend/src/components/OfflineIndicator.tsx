import { useState } from 'react';
import { useOffline } from '../contexts/OfflineContext';
import { useAuth } from '../contexts/AuthContext';
import { QueueReviewDialog } from './QueueReviewDialog';

const plural = (n: number) => `${n} ${n === 1 ? 'change' : 'changes'}`;

const cardStyle = {
  color: 'white',
  padding: '12px 20px',
  borderRadius: '8px',
  boxShadow: '0 4px 6px rgba(0, 0, 0, 0.1)',
  display: 'flex',
  alignItems: 'center',
  gap: '12px',
  maxWidth: '350px',
} as const;

const buttonStyle = {
  backgroundColor: 'rgba(255, 255, 255, 0.2)',
  border: 'none',
  color: 'white',
  padding: '6px 12px',
  borderRadius: '4px',
  cursor: 'pointer',
  fontSize: '14px',
  fontWeight: 'bold',
} as const;

export function OfflineIndicator() {
  const { isOnline, queueSize, needsAttention, syncStatus, signInNeeded, justSent, triggerSync } = useOffline();
  const { logout } = useAuth();
  const [reviewing, setReviewing] = useState(false);

  const problems = needsAttention.length;
  // The last refused change was dealt with: forget that the list was open so it cannot reopen by itself later.
  if (reviewing && problems === 0) setReviewing(false);
  const showStatus = !isOnline || queueSize > 0 || syncStatus.isSyncing || justSent > 0;

  // Don't show anything if online, nothing is waiting, and nothing needs a decision
  if (!showStatus && problems === 0) {
    return null;
  }

  const signIn = () => {
    logout();
    window.location.assign('/login');
  };

  let heading: string | null = null;
  if (!isOnline) heading = '📴 Offline Mode';
  else if (syncStatus.isSyncing) heading = '🔄 Syncing...';
  else if (signInNeeded) heading = '🔑 Sign in again';
  else if (queueSize > 0) heading = '✅ Back Online';
  else if (justSent > 0) heading = `✅ ${plural(justSent)} sent`;

  let detail: string;
  if (syncStatus.isSyncing) detail = `Syncing ${syncStatus.progress} of ${syncStatus.total} requests`;
  else if (signInNeeded) detail = `Sign in again to send ${plural(queueSize)}`;
  else if (queueSize > 0) detail = `${plural(queueSize)} pending`;
  else if (justSent > 0) detail = 'Everything is up to date';
  else detail = 'Changes will be saved when you reconnect';

  return (
    <div
      style={{
        position: 'fixed',
        bottom: '20px',
        right: '20px',
        zIndex: 1000,
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        alignItems: 'flex-end',
      }}
    >
      {problems > 0 && (
        <div role="alert" style={{ ...cardStyle, backgroundColor: '#dc2626' }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 'bold', marginBottom: '4px' }}>⚠️ {plural(problems)} could not be sent</div>
            <div style={{ fontSize: '14px', opacity: 0.9 }}>Nothing has been lost. Review them to retry or delete.</div>
          </div>
          <button onClick={() => setReviewing(true)} style={buttonStyle}>Review</button>
        </div>
      )}

      {showStatus && (
        <div style={{ ...cardStyle, backgroundColor: isOnline && !signInNeeded ? '#10b981' : '#f59e0b' }}>
          <div style={{ flex: 1 }}>
            {heading && <div style={{ fontWeight: 'bold', marginBottom: '4px' }}>{heading}</div>}
            <div style={{ fontSize: '14px', opacity: 0.9 }}>{detail}</div>
          </div>

          {isOnline && signInNeeded && !syncStatus.isSyncing && (
            <button onClick={signIn} style={buttonStyle}>Sign in</button>
          )}

          {isOnline && !signInNeeded && queueSize > 0 && !syncStatus.isSyncing && (
            <button onClick={() => void triggerSync()} style={buttonStyle}>Sync Now</button>
          )}

          {syncStatus.isSyncing && (
            <div
              style={{
                width: '20px',
                height: '20px',
                border: '3px solid rgba(255, 255, 255, 0.3)',
                borderTopColor: 'white',
                borderRadius: '50%',
                animation: 'spin 1s linear infinite',
              }}
            />
          )}

          <style>{`
            @keyframes spin {
              to { transform: rotate(360deg); }
            }
          `}</style>
        </div>
      )}

      <QueueReviewDialog open={reviewing} onClose={() => setReviewing(false)} />
    </div>
  );
}
