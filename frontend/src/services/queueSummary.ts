import type { QueuedRequest } from './offlineQueue';

export interface QueueSummary {
  /** What the request does, in plain words: "Record event". */
  title: string;
  /** One line to tell similar requests apart: "Death, tag 101". */
  detail?: string;
}

const NOUNS: Record<string, [create: string, update: string, remove: string]> = {
  animals: ['Add animal', 'Update animal', 'Delete animal'],
  events: ['Record event', 'Update event', 'Delete event'],
  expenses: ['Add expense', 'Update expense', 'Delete expense'],
  vendors: ['Add shop', 'Update shop', 'Delete shop'],
  locations: ['Add location', 'Update location', 'Delete location'],
  products: ['Add product', 'Update product', 'Delete product'],
  'care-schedules': ['Add care schedule', 'Update care schedule', 'Delete care schedule'],
  livestreams: ['Add livestream', 'Update livestream', 'Delete livestream'],
  orders: ['Place order', 'Update order', 'Delete order'],
  photographs: ['Add photo', 'Update photo', 'Delete photo'],
  receipts: ['Add receipt', 'Update receipt', 'Delete receipt'],
  breeds: ['Add breed', 'Update breed', 'Delete breed'],
};

function pathOf(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/i, '').split('?')[0];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** A short, human description of a stored request, for the "could not be sent" list. */
export function summarizeRequest(request: Pick<QueuedRequest, 'method' | 'url' | 'data'>): QueueSummary {
  const segments = pathOf(request.url).split('/').filter(Boolean);
  if (segments[0] === 'api') segments.shift();
  const method = request.method.toUpperCase();
  const data = (request.data && typeof request.data === 'object' ? request.data : {}) as Record<string, unknown>;

  // Care tasks marked done or skipped live under /care-schedules/completions.
  if (segments[0] === 'care-schedules' && segments[1] === 'completions') {
    const skipped = data.status === 'SKIPPED';
    return { title: skipped ? 'Skip care task' : 'Complete care task', detail: text(data.notes) };
  }

  const [create, update, remove] = NOUNS[segments[0]] ?? [];
  const isBulk = segments[1] === 'bulk';
  let title: string;
  if (method === 'POST') title = isBulk && segments[0] === 'events' ? 'Record events' : create ?? 'Add item';
  else if (method === 'DELETE') title = remove ?? 'Delete item';
  else title = update ?? 'Change item';

  const parts: string[] = [];
  const events = Array.isArray(data.events) ? (data.events as Record<string, unknown>[]) : undefined;
  if (events) {
    parts.push(`${events.length} ${events.length === 1 ? 'event' : 'events'}`);
  } else {
    const kind = text(data.event_type);
    if (kind) parts.push(kind.replace(/_/g, ' '));
    const name = text(data.name) ?? text(data.title) ?? text(data.vendor_name);
    if (name) parts.push(name);
    const tag = text(data.tag_number);
    if (tag) parts.push(`tag ${tag}`);
    if (typeof data.amount === 'number') parts.push(`$${data.amount.toFixed(2)}`);
    if (!parts.length) {
      const description = text(data.description);
      if (description) parts.push(description.length > 40 ? `${description.slice(0, 37)}…` : description);
    }
  }
  return { title, detail: parts.length ? parts.join(', ') : undefined };
}
