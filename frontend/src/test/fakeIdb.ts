/**
 * A tiny in-memory stand-in for the parts of the `idb` package the offline queue uses, so the real
 * queue code can run in tests without a browser database.
 */
interface Row {
  id: string;
  timestamp: number;
}

export function createFakeIdb() {
  const rows = new Map<string, Row>();
  const copy = <T,>(value: T): T => structuredClone(value);

  const db = {
    add: async (_store: string, value: Row) => {
      if (rows.has(value.id)) throw new Error('Key already exists');
      rows.set(value.id, copy(value));
    },
    get: async (_store: string, id: string) => copy(rows.get(id)),
    put: async (_store: string, value: Row) => {
      rows.set(value.id, copy(value));
    },
    delete: async (_store: string, id: string) => {
      rows.delete(id);
    },
    clear: async () => {
      rows.clear();
    },
    getAll: async () => [...rows.values()].map(copy),
    // Array.prototype.sort is stable, so rows queued in the same millisecond keep their order.
    getAllFromIndex: async () => [...rows.values()].sort((a, b) => a.timestamp - b.timestamp).map(copy),
  };

  return {
    openDB: async (_name: string, _version: number, options?: { upgrade?: (db: unknown) => void }) => {
      options?.upgrade?.({ createObjectStore: () => ({ createIndex: () => undefined }) });
      return db;
    },
  };
}
