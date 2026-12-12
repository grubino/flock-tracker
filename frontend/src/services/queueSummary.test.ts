import { describe, expect, it } from 'vitest';
import { summarizeRequest } from './queueSummary';

const summary = (method: string, url: string, data?: unknown) => summarizeRequest({ method, url, data });

describe('summarizeRequest', () => {
  it('describes a new event with its type and notes', () => {
    expect(summary('post', '/api/events', { event_type: 'death', description: 'Found in the north field' })).toEqual({
      title: 'Record event',
      detail: 'death',
    });
  });

  it('counts events in a bulk save', () => {
    expect(summary('POST', '/api/events/bulk', { events: [{}, {}, {}] })).toEqual({ title: 'Record events', detail: '3 events' });
  });

  it('names the animal being added or changed', () => {
    expect(summary('POST', '/api/animals', { tag_number: '101', name: 'Daisy' })).toEqual({ title: 'Add animal', detail: 'Daisy, tag 101' });
    expect(summary('PUT', '/api/animals/7', { name: 'Clover' })).toEqual({ title: 'Update animal', detail: 'Clover' });
    expect(summary('DELETE', '/api/animals/7')).toEqual({ title: 'Delete animal', detail: undefined });
  });

  it('shows the amount of an expense', () => {
    expect(summary('POST', '/api/expenses', { amount: 12.5, description: 'Hay' })).toEqual({ title: 'Add expense', detail: '$12.50' });
  });

  it('recognises care tasks marked done or skipped', () => {
    expect(summary('POST', '/api/care-schedules/completions', { status: 'COMPLETED', notes: 'All four feet' })).toEqual({
      title: 'Complete care task',
      detail: 'All four feet',
    });
    expect(summary('POST', '/api/care-schedules/completions', { status: 'SKIPPED' }).title).toBe('Skip care task');
  });

  it('works with absolute URLs and query strings', () => {
    expect(summary('POST', 'https://farm.example.com/api/locations?x=1', { name: 'Barn' })).toEqual({ title: 'Add location', detail: 'Barn' });
  });

  it('falls back to something sensible for unknown paths', () => {
    expect(summary('POST', '/api/mystery').title).toBe('Add item');
    expect(summary('PATCH', '/api/mystery/3').title).toBe('Change item');
    expect(summary('DELETE', '/api/mystery/3').title).toBe('Delete item');
  });
});
