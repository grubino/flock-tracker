import { describe, it, expect } from 'vitest';
import { QueryClient, dehydrate, hydrate } from '@tanstack/react-query';
import { persisterOptions } from './queryPersister';

describe('the saved cache', () => {
  it('restores what was loaded, even if the page closed while something else was loading', async () => {
    const before = new QueryClient();
    before.setQueryData(['events'], [{ id: 1 }]);
    void before.prefetchQuery({ queryKey: ['animals'], queryFn: () => new Promise(() => {}) });
    const saved = JSON.stringify(dehydrate(before, persisterOptions.dehydrateOptions));

    const after = new QueryClient();
    hydrate(after, JSON.parse(saved));

    expect(after.getQueryData(['events'])).toEqual([{ id: 1 }]);
    expect(after.getQueryState(['animals'])).toBeUndefined();
  });
});
