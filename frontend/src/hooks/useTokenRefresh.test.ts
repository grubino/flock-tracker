import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import axios from 'axios';
import { useTokenRefresh } from './useTokenRefresh';

const comeBack = () => document.dispatchEvent(new Event('visibilitychange'));

describe('useTokenRefresh', () => {
  const post = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('auth_token', 'first');
    post.mockReset().mockResolvedValue({ data: { access_token: 'renewed' } });
    vi.spyOn(axios, 'post').mockImplementation(post);
  });

  afterEach(() => vi.restoreAllMocks());

  it('renews on launch and again on coming back to the app', async () => {
    const { unmount } = renderHook(() => useTokenRefresh());
    await waitFor(() => expect(localStorage.getItem('auth_token')).toBe('renewed'));

    comeBack();
    expect(post).toHaveBeenCalledTimes(2);

    unmount();
    comeBack();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('does not bring back a login that was signed out while renewing', async () => {
    let answer: (value: unknown) => void = () => {};
    post.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    renderHook(() => useTokenRefresh());

    localStorage.removeItem('auth_token');
    answer({ data: { access_token: 'renewed' } });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(localStorage.getItem('auth_token')).toBeNull();
  });
});
