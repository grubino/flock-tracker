import { useId, useState } from 'react';
import { useOffline } from '../contexts/OfflineContext';
import { summarizeRequest } from '../services/queueSummary';
import type { QueuedRequest } from '../services/offlineQueue';
import { useBackHandler } from './back';
import { BigButton, ConfirmSheet } from './ui';

/**
 * Saves the server refused. Nothing here has been deleted: each one can be sent again or,
 * after an explicit confirmation, thrown away.
 */
export default function QueueReviewSheet({ onClose }: { onClose: () => void }) {
  const { needsAttention, retryRejected, discardRejected } = useOffline();
  const [confirming, setConfirming] = useState<QueuedRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [trying, setTrying] = useState<string | null>(null);
  /** Saves the server has refused again since this list was opened. */
  const [stillRefused, setStillRefused] = useState<Set<string>>(new Set());
  const titleId = useId();

  useBackHandler(onClose);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const tryAgain = (id: string) => run(async () => {
    setTrying(id);
    try {
      const outcome = await retryRejected(id);
      setStillRefused(previous => {
        const next = new Set(previous);
        if (outcome === 'refused') next.add(id);
        else next.delete(id);
        return next;
      });
    } finally {
      setTrying(null);
    }
  });

  return (
    <>
      <div className="m-sheet">
        <div className="m-sheet__panel m-sheet__panel--tall" role="dialog" aria-modal="true" aria-labelledby={titleId}>
          <h2 id={titleId}>Saves that could not be sent</h2>
          <p>The server did not accept these. Nothing has been lost: send them again, or delete the ones you do not need.</p>

          <ul className="m-queue">
            {needsAttention.map(request => {
              const { title, detail } = summarizeRequest(request);
              return (
                <li key={request.id} className="m-queue__item">
                  <strong>{title}</strong>
                  {detail && <span>{detail}</span>}
                  {request.error && (
                    <span className="m-queue__error">
                      {stillRefused.has(request.id) ? 'The server still did not accept it. ' : ''}{request.error}
                    </span>
                  )}
                  <div className="m-queue__actions">
                    <BigButton variant="primary" disabled={busy} onClick={() => tryAgain(request.id)}>
                      {trying === request.id ? 'Trying…' : 'Try again'}
                    </BigButton>
                    <BigButton variant="danger" disabled={busy} onClick={() => setConfirming(request)}>
                      Delete
                    </BigButton>
                  </div>
                </li>
              );
            })}
          </ul>

          <BigButton onClick={onClose}>Close</BigButton>
        </div>
      </div>

      {confirming && (
        <ConfirmSheet
          title="Delete this save?"
          message="It will not be sent and cannot be brought back."
          confirmLabel="Delete it"
          cancelLabel="Keep it"
          busy={busy}
          onCancel={() => setConfirming(null)}
          onConfirm={() => run(async () => {
            await discardRejected(confirming.id);
            setConfirming(null);
          })}
        />
      )}
    </>
  );
}
