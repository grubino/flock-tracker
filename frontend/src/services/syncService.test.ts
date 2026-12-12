import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeIdb } from '../test/fakeIdb';

// Real queue and real sync service; only the database, the network and the server address are fake.
vi.mock('idb', () => createFakeIdb());
vi.mock('./offlineQueue', async importOriginal => await importOriginal());
vi.mock('./api', () => ({ getServerUrl: () => 'https://farm.test' }));

const send = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: (config: unknown) => send(config) }));

import { offlineQueue } from './offlineQueue';
import { classifyFailure, MAX_SERVER_ERRORS, syncService } from './syncService';

const noSignal = () => Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
const answered = (status: number, data?: unknown) =>
  Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data } });

const queue = (overrides: Partial<Parameters<typeof offlineQueue.addRequest>[0]> = {}) =>
  offlineQueue.addRequest({
    url: '/api/events',
    method: 'POST',
    data: { event_type: 'death' },
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer OLD-TOKEN' },
    queuedBy: 'ann@farm.test',
    ...overrides,
  });

const signIn = (token: string, email = 'Ann@Farm.test') => {
  localStorage.setItem('auth_token', token);
  localStorage.setItem('user_data', JSON.stringify({ email }));
};

const pending = () => offlineQueue.getPending();
const sentUrls = () => send.mock.calls.map(([config]) => (config as { url: string }).url);

beforeEach(async () => {
  await offlineQueue.clear();
  localStorage.clear();
  signIn('FRESH-TOKEN');
  send.mockReset();
  send.mockResolvedValue({ data: {} });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('sending', () => {
  it('uses the login in use now, not the one stored with the request', async () => {
    await queue();
    await syncService.syncQueue();

    const config = send.mock.calls[0][0];
    expect(config.headers.Authorization).toBe('Bearer FRESH-TOKEN');
    expect(config.headers['X-Offline-Sync']).toBe('true');
    expect(config.headers['Content-Type']).toBe('application/json');
    expect(config.timeout).toBeGreaterThan(0);
  });

  it('resolves relative URLs against the current server and leaves absolute ones alone', async () => {
    await queue({ url: '/api/animals' });
    await queue({ url: 'https://old-server.test/api/events' });
    await syncService.syncQueue();
    expect(sentUrls()).toEqual(['https://farm.test/api/animals', 'https://old-server.test/api/events']);
  });

  it('sends oldest first and removes each request once the server accepts it', async () => {
    await queue({ url: '/api/a' });
    await queue({ url: '/api/b' });

    const result = await syncService.syncQueue();

    expect(sentUrls()).toEqual(['https://farm.test/api/a', 'https://farm.test/api/b']);
    expect(result).toMatchObject({ total: 2, sent: 2, rejected: 0, remaining: 0 });
    expect(result.stoppedBecause).toBeUndefined();
    expect(await offlineQueue.getAllRequests()).toEqual([]);
  });

  it('does nothing when the queue is empty', async () => {
    expect(await syncService.syncQueue()).toMatchObject({ total: 0, sent: 0, remaining: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it('ignores a second pass that starts while one is running', async () => {
    await queue();
    let finish!: () => void;
    send.mockReturnValue(new Promise(resolve => { finish = () => resolve({ data: {} }); }));

    const first = syncService.syncQueue();
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(syncService.busy).toBe(true);
    expect(await syncService.syncQueue()).toMatchObject({ total: 0, sent: 0 });

    finish();
    expect(await first).toMatchObject({ sent: 1 });
    expect(syncService.busy).toBe(false);
  });
});

describe('problems that are not the request’s fault never cost a request', () => {
  it.each([
    ['no signal', noSignal()],
    ['a timeout', Object.assign(new Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED' })],
  ])('%s: stops the pass, keeps everything, no strikes however often it happens', async (_name, failure) => {
    await queue({ url: '/api/a' });
    await queue({ url: '/api/b' });
    send.mockRejectedValue(failure);

    for (let pass = 0; pass < 10; pass++) {
      const result = await syncService.syncQueue();
      expect(result).toMatchObject({ sent: 0, rejected: 0, remaining: 2, stoppedBecause: 'offline' });
    }

    const kept = await pending();
    expect(kept.map(r => r.url)).toEqual(['/api/a', '/api/b']);
    expect(kept.every(r => r.retryCount === 0)).toBe(true);
    // The second request is never tried while the first is stuck: order is kept.
    expect(send).toHaveBeenCalledTimes(10);
  });

  it('an expired login stops the pass and keeps everything until the person signs in again', async () => {
    await queue({ url: '/api/a' });
    await queue({ url: '/api/b' });
    send.mockRejectedValue(answered(401, { detail: 'Could not validate credentials' }));

    for (let pass = 0; pass < 10; pass++) {
      expect(await syncService.syncQueue()).toMatchObject({ sent: 0, remaining: 2, stoppedBecause: 'sign-in' });
    }
    expect((await pending()).map(r => r.retryCount)).toEqual([0, 0]);

    // Signing in again is all it takes: the stored requests pick up the new token.
    signIn('SECOND-TOKEN');
    send.mockReset();
    send.mockResolvedValue({ data: {} });
    expect(await syncService.syncQueue()).toMatchObject({ sent: 2, remaining: 0 });
    expect(send.mock.calls.every(([c]) => c.headers.Authorization === 'Bearer SECOND-TOKEN')).toBe(true);
  });

  it('is not signed in: sends nothing and asks for a sign-in', async () => {
    await queue();
    localStorage.clear();

    expect(await syncService.syncQueue()).toMatchObject({ sent: 0, remaining: 1, stoppedBecause: 'sign-in' });
    expect(send).not.toHaveBeenCalled();
    expect(await pending()).toHaveLength(1);
  });

  it.each([408, 429])('a %i answer is "try again later" and never counts against the request', async status => {
    await queue();
    send.mockRejectedValue(answered(status));
    for (let pass = 0; pass < 10; pass++) {
      expect(await syncService.syncQueue()).toMatchObject({ remaining: 1, rejected: 0, stoppedBecause: 'server' });
    }
    expect((await pending())[0].retryCount).toBe(0);
  });

  it('a server error is retried, but a request that keeps causing one is parked, never deleted', async () => {
    await queue({ url: '/api/poison' });
    await queue({ url: '/api/fine' });
    send.mockImplementation(async (config: { url: string }) => {
      if (config.url.endsWith('/poison')) throw answered(500);
      return { data: {} };
    });

    for (let pass = 1; pass < MAX_SERVER_ERRORS; pass++) {
      const result = await syncService.syncQueue();
      expect(result).toMatchObject({ sent: 0, remaining: 2, stoppedBecause: 'server' });
      expect((await pending())[0].retryCount).toBe(pass);
    }

    // The last strike parks it and the queue moves on to the request behind it.
    const last = await syncService.syncQueue();
    expect(last).toMatchObject({ sent: 1, rejected: 1, remaining: 0 });
    const parked = await offlineQueue.getNeedsAttention();
    expect(parked).toHaveLength(1);
    expect(parked[0].url).toBe('/api/poison');
    expect(parked[0].error).toContain('500');
    expect(await pending()).toEqual([]);
  });

  it('an unexpected error in our own code counts like a server error, so it cannot block the queue forever', async () => {
    await queue();
    send.mockRejectedValue(new TypeError('boom'));
    for (let pass = 0; pass < MAX_SERVER_ERRORS; pass++) await syncService.syncQueue();
    expect(await offlineQueue.getNeedsAttention()).toHaveLength(1);
  });
});

describe('requests the server refuses', () => {
  it('are parked with the server’s explanation, and the rest of the queue still goes out', async () => {
    await queue({ url: '/api/bad' });
    await queue({ url: '/api/good' });
    send.mockImplementation(async (config: { url: string }) => {
      if (config.url.endsWith('/bad')) {
        throw answered(422, { detail: [{ loc: ['body', 'event_type'], msg: 'Input should be a valid event type', type: 'enum' }] });
      }
      return { data: {} };
    });

    const result = await syncService.syncQueue();

    expect(result).toMatchObject({ sent: 1, rejected: 1, remaining: 0 });
    const parked = await offlineQueue.getNeedsAttention();
    expect(parked.map(r => [r.url, r.error])).toEqual([['/api/bad', 'event_type: Input should be a valid event type']]);
  });

  it.each([
    [400, { detail: 'Email already registered' }, 'Email already registered'],
    [403, { detail: 'Access denied. Required role: user' }, 'Access denied. Required role: user'],
    [404, { detail: 'Animal not found' }, 'Animal not found'],
    [409, undefined, 'The server refused it (error 409).'],
  ])('a %i answer is parked, not retried', async (status, body, message) => {
    await queue();
    send.mockRejectedValue(answered(status, body));

    expect(await syncService.syncQueue()).toMatchObject({ rejected: 1, remaining: 0 });
    expect((await offlineQueue.getNeedsAttention())[0].error).toBe(message);
  });

  it('are left alone by later passes until a person retries them', async () => {
    await queue();
    send.mockRejectedValueOnce(answered(422, { detail: 'No' }));
    await syncService.syncQueue();
    send.mockClear();

    expect(await syncService.syncQueue()).toMatchObject({ total: 0 });
    expect(send).not.toHaveBeenCalled();

    const [parked] = await offlineQueue.getNeedsAttention();
    await offlineQueue.retry(parked.id);
    send.mockResolvedValue({ data: {} });
    expect(await syncService.syncQueue()).toMatchObject({ sent: 1, remaining: 0 });
    expect(await offlineQueue.getAllRequests()).toEqual([]);
  });
});

describe('sending one refused request again', () => {
  const park = async (message = 'No') => {
    await queue();
    send.mockRejectedValueOnce(answered(422, { detail: message }));
    await syncService.syncQueue();
    send.mockReset();
    return (await offlineQueue.getNeedsAttention())[0];
  };

  it('is removed once the server accepts it', async () => {
    const { id } = await park();
    send.mockResolvedValue({ data: {} });

    expect(await syncService.retryRejected(id)).toBe('sent');

    expect(send.mock.calls[0][0].headers.Authorization).toBe('Bearer FRESH-TOKEN');
    expect(await offlineQueue.getAllRequests()).toEqual([]);
  });

  it('stays in the list with the new reason when the server refuses it again', async () => {
    const { id } = await park('First reason');
    send.mockRejectedValue(answered(422, { detail: 'Second reason' }));

    expect(await syncService.retryRejected(id)).toBe('refused');

    const [still] = await offlineQueue.getNeedsAttention();
    expect(still).toMatchObject({ id, error: 'Second reason' });
    expect(await pending()).toEqual([]);
  });

  it('goes back in the normal queue when there is no signal, instead of being refused or lost', async () => {
    const { id } = await park();
    send.mockRejectedValue(noSignal());

    expect(await syncService.retryRejected(id)).toBe('waiting');

    expect(await offlineQueue.getNeedsAttention()).toEqual([]);
    expect((await pending()).map(r => r.id)).toEqual([id]);
  });

  it('goes back in the normal queue when the login has expired', async () => {
    const { id } = await park();
    send.mockRejectedValue(answered(401));
    expect(await syncService.retryRejected(id)).toBe('waiting');
    expect((await pending()).map(r => r.id)).toEqual([id]);
  });

  it('goes back in the normal queue, without sending, when nobody is signed in', async () => {
    const { id } = await park();
    localStorage.clear();
    expect(await syncService.retryRejected(id)).toBe('waiting');
    expect(send).not.toHaveBeenCalled();
    expect((await pending()).map(r => r.id)).toEqual([id]);
  });

  it('does nothing for a request that is no longer in the list', async () => {
    expect(await syncService.retryRejected('missing')).toBe('gone');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('shared phones', () => {
  it('never sends one person’s work under another person’s login', async () => {
    await queue({ url: '/api/ann', queuedBy: 'ann@farm.test' });
    await queue({ url: '/api/bob', queuedBy: 'bob@farm.test' });
    signIn('BOB-TOKEN', 'bob@farm.test');

    const result = await syncService.syncQueue();

    expect(sentUrls()).toEqual(['https://farm.test/api/bob']);
    expect(result).toMatchObject({ sent: 1, remaining: 1, heldForOtherUser: 1 });
    expect((await pending()).map(r => r.url)).toEqual(['/api/ann']);

    signIn('ANN-TOKEN', 'ann@farm.test');
    expect(await syncService.syncQueue()).toMatchObject({ sent: 1, remaining: 0, heldForOtherUser: 0 });
  });

  it('sends requests queued by older versions of the app, which did not record who made them', async () => {
    await queue({ queuedBy: undefined });
    expect(await syncService.syncQueue()).toMatchObject({ sent: 1 });
  });
});

describe('classifyFailure', () => {
  it('reads FastAPI validation errors', () => {
    const failure = classifyFailure(answered(422, { detail: [
      { loc: ['body', 'animal_ids', 0], msg: 'Input should be a valid integer' },
      { loc: ['body', 'event_date'], msg: 'Field required' },
    ] }));
    expect(failure).toEqual({
      kind: 'rejected',
      message: 'animal_ids.0: Input should be a valid integer; event_date: Field required',
    });
  });

  it('falls back to a plain sentence when the server says nothing useful', () => {
    expect(classifyFailure(answered(400, '<html>Bad request</html>'))).toEqual({
      kind: 'rejected',
      message: 'The server refused it (error 400).',
    });
  });
});
