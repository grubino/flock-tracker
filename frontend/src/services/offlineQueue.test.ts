import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeIdb } from '../test/fakeIdb';

// Use the real queue (the global test setup replaces it) on top of an in-memory database.
vi.mock('idb', () => createFakeIdb());
vi.mock('./offlineQueue', async importOriginal => await importOriginal());

import { offlineQueue } from './offlineQueue';

const add = (url = '/api/events') =>
  offlineQueue.addRequest({ url, method: 'POST', data: { n: 1 }, headers: {}, queuedBy: 'ann@farm.test' });

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  await offlineQueue.clear();
});

describe('offline queue', () => {
  it('stores requests oldest first with a zero retry count', async () => {
    await add('/api/a');
    await add('/api/b');
    const all = await offlineQueue.getRequestsByTimestamp();
    expect(all.map(r => r.url)).toEqual(['/api/a', '/api/b']);
    expect(all[0]).toMatchObject({ retryCount: 0, queuedBy: 'ann@farm.test' });
    expect(all[0].needsAttention).toBeUndefined();
  });

  it('keeps requests that need attention out of the pending list but still stores them', async () => {
    const first = await add('/api/a');
    await add('/api/b');
    await offlineQueue.markNeedsAttention(first, 'name: Field required');

    expect((await offlineQueue.getPending()).map(r => r.url)).toEqual(['/api/b']);
    const parked = await offlineQueue.getNeedsAttention();
    expect(parked).toHaveLength(1);
    expect(parked[0]).toMatchObject({ id: first, error: 'name: Field required', needsAttention: true });
    expect(await offlineQueue.getCounts()).toEqual({ pending: 1, needsAttention: 1 });
  });

  it('retry puts a parked request back in its original place with a clean slate', async () => {
    const first = await add('/api/a');
    await add('/api/b');
    await offlineQueue.incrementRetryCount(first);
    await offlineQueue.markNeedsAttention(first, 'nope');

    await offlineQueue.retry(first);

    const pending = await offlineQueue.getPending();
    expect(pending.map(r => r.url)).toEqual(['/api/a', '/api/b']);
    expect(pending[0].retryCount).toBe(0);
    expect(pending[0].needsAttention).toBeUndefined();
    expect(pending[0].error).toBeUndefined();
  });

  it('treats requests saved by older versions of the app (no flag) as pending', async () => {
    await add();
    expect(await offlineQueue.getCounts()).toEqual({ pending: 1, needsAttention: 0 });
  });

  it('retry and mark ignore ids that no longer exist', async () => {
    await expect(offlineQueue.retry('gone')).resolves.toBeUndefined();
    await expect(offlineQueue.markNeedsAttention('gone', 'x')).resolves.toBeUndefined();
    expect(await offlineQueue.getAllRequests()).toEqual([]);
  });
});
