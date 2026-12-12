import { useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Text,
  tokens,
} from '@fluentui/react-components';
import { useOffline } from '../contexts/OfflineContext';
import { summarizeRequest } from '../services/queueSummary';

/**
 * Changes the server refused. Nothing has been deleted: each one can be sent again or,
 * after a second click, thrown away.
 */
export function QueueReviewDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { needsAttention, retryRejected, discardRejected } = useOffline();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [tryingId, setTryingId] = useState<string | null>(null);
  /** Changes the server has refused again since this list was opened. */
  const [stillRefused, setStillRefused] = useState<Set<string>>(new Set());

  const tryAgain = async (id: string) => {
    setTryingId(id);
    try {
      const outcome = await retryRejected(id);
      setStillRefused(previous => {
        const next = new Set(previous);
        if (outcome === 'refused') next.add(id);
        else next.delete(id);
        return next;
      });
    } finally {
      setTryingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(_, data) => { if (!data.open) onClose(); }}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Changes that could not be sent</DialogTitle>
          <DialogContent>
            <Text block style={{ marginBottom: tokens.spacingVerticalM }}>
              The server did not accept these. Nothing has been lost: send them again, or delete the ones you no longer need.
            </Text>
            {needsAttention.length === 0 && <Text>Nothing needs attention.</Text>}
            {needsAttention.map(request => {
              const { title, detail } = summarizeRequest(request);
              return (
                <div
                  key={request.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: tokens.spacingHorizontalM,
                    padding: tokens.spacingVerticalS,
                    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
                  }}
                >
                  <div>
                    <Text weight="semibold" block>{title}{detail ? ` – ${detail}` : ''}</Text>
                    {request.error && (
                      <Text block style={{ color: tokens.colorPaletteRedForeground1 }}>
                        {stillRefused.has(request.id) ? 'The server still did not accept it. ' : ''}{request.error}
                      </Text>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: tokens.spacingHorizontalS, flexShrink: 0 }}>
                    <Button appearance="primary" disabled={tryingId !== null} onClick={() => void tryAgain(request.id)}>
                      {tryingId === request.id ? 'Trying…' : 'Try again'}
                    </Button>
                    {confirmingId === request.id ? (
                      <Button
                        onClick={() => { setConfirmingId(null); void discardRejected(request.id); }}
                        style={{ color: tokens.colorPaletteRedForeground1 }}
                      >
                        Really delete?
                      </Button>
                    ) : (
                      <Button onClick={() => setConfirmingId(request.id)}>Delete</Button>
                    )}
                  </div>
                </div>
              );
            })}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
