import type { TaskOutcome } from '../types';

const POLL_MS = 2000;
const GIVE_UP_MS = 5 * 60 * 1000;
/** A phone's signal can drop for a moment while we wait. */
const FAILED_CHECKS_ALLOWED = 3;

/** Polls until the AI worker is done. Throws with a message fit to show. */
export async function waitForTask<T>(
  check: () => Promise<TaskOutcome<T>>,
  cancelled: () => boolean = () => false,
): Promise<T> {
  const deadline = Date.now() + GIVE_UP_MS;
  let failedChecks = 0;
  for (;;) {
    let outcome: TaskOutcome<T> = { status: 'pending' };
    try {
      outcome = await check();
      failedChecks = 0;
    } catch (error) {
      if (++failedChecks > FAILED_CHECKS_ALLOWED) throw error;
    }
    if (cancelled()) throw new Error('cancelled');
    if (outcome.status === 'completed' && outcome.result !== undefined) return outcome.result;
    if (outcome.status === 'failed') throw new Error(outcome.error || 'That did not work');
    if (Date.now() > deadline) throw new Error('There is no answer yet. Try again later.');
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
    if (cancelled()) throw new Error('cancelled');
  }
}

/** The server's explanation if it gave one. */
export function failureMessage(error: unknown): string {
  const e = error as { response?: { data?: { detail?: unknown } }; code?: string; message?: string };
  if (typeof e.response?.data?.detail === 'string') return e.response.data.detail;
  if (e.code === 'ERR_NETWORK') return 'Cannot reach the server. Try again when you are connected.';
  return e.message || 'That did not work';
}
