import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useOffline } from '../contexts/OfflineContext';
import { useAuth } from '../contexts/AuthContext';
import QueueReviewSheet from './QueueReviewSheet';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Inline signal/sync status. Sits under the header so it never covers a button. */
export default function OfflineBanner() {
  const { isOnline, queueSize, needsAttention, syncStatus, signInNeeded, heldForOtherUser, justSent, triggerSync } = useOffline();
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [reviewing, setReviewing] = useState(false);

  const waiting = `${plural(queueSize, 'save', 'saves')} waiting to send`;
  const other = heldForOtherUser > 0 ? ` (${heldForOtherUser} for someone else on this phone)` : '';

  let status: { text: string; button?: { label: string; onClick: () => void }; ok?: boolean } | null = null;
  if (syncStatus.isSyncing) {
    status = { text: `Sending ${syncStatus.progress} of ${syncStatus.total}…` };
  } else if (!isOnline) {
    status = { text: queueSize > 0 ? `No signal. ${waiting}.` : 'No signal' };
  } else if (signInNeeded) {
    status = {
      text: `Sign in again to send ${plural(queueSize, 'save', 'saves')}`,
      button: { label: 'Sign in', onClick: () => { logout(); navigate('/login'); } },
    };
  } else if (queueSize > 0) {
    status = { text: `${waiting}${other}`, button: { label: 'Send now', onClick: () => void triggerSync() } };
  } else if (justSent > 0) {
    status = { text: `${plural(justSent, 'save', 'saves')} sent`, ok: true };
  }

  const problems = needsAttention.length;
  // The last refused save was dealt with: forget that the list was open so it cannot reopen by itself later.
  if (reviewing && problems === 0) setReviewing(false);
  if (!status && problems === 0) return null;

  return (
    <>
      {status && (
        <div className={`m-banner ${status.ok ? 'm-banner--ok' : ''}`} role="status">
          <span>{status.text}</span>
          {status.button && (
            <button type="button" className="m-banner__btn" onClick={status.button.onClick}>
              {status.button.label}
            </button>
          )}
        </div>
      )}
      {problems > 0 && (
        <div className="m-banner m-banner--problem" role="alert">
          <span>{plural(problems, 'save', 'saves')} could not be sent</span>
          <button type="button" className="m-banner__btn" onClick={() => setReviewing(true)}>
            Review
          </button>
        </div>
      )}
      {reviewing && <QueueReviewSheet onClose={() => setReviewing(false)} />}
    </>
  );
}
