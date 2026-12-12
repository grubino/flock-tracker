import { openDB } from 'idb';
import type { DBSchema, IDBPDatabase } from 'idb';

// Define the database schema
interface OfflineQueueDB extends DBSchema {
  requests: {
    key: string;
    value: QueuedRequest;
    indexes: { 'by-timestamp': number };
  };
}

export interface QueuedRequest {
  id: string;
  /** Absolute, or relative to the server URL in use when the request is sent. */
  url: string;
  method: string;
  data?: unknown;
  /** Never holds a login token: the current one is attached when the request is sent. */
  headers?: Record<string, string>;
  timestamp: number;
  /** How many times the server has answered this request with an error (5xx). Not lost-signal tries. */
  retryCount: number;
  /** Why the last attempt failed. */
  error?: string;
  /** The server refused this request. It stays here until a person retries or discards it. */
  needsAttention?: boolean;
  /** Lower-cased email of whoever was signed in when it was queued. */
  queuedBy?: string;
}

export interface QueueCounts {
  /** Waiting to be sent. */
  pending: number;
  /** Refused by the server; waiting for a person to decide. */
  needsAttention: number;
}

class OfflineQueueService {
  private db: IDBPDatabase<OfflineQueueDB> | null = null;
  private dbName = 'flock-tracker-offline-queue';
  private readonly storeName = 'requests' as const;

  async init(): Promise<void> {
    if (this.db) return;

    this.db = await openDB<OfflineQueueDB>(this.dbName, 1, {
      upgrade(db) {
        // Create object store for queued requests
        const store = db.createObjectStore('requests', { keyPath: 'id' });
        store.createIndex('by-timestamp', 'timestamp');
      },
    });
  }

  async addRequest(
    request: Omit<QueuedRequest, 'id' | 'timestamp' | 'retryCount' | 'error' | 'needsAttention'>
  ): Promise<string> {
    await this.init();

    const queuedRequest: QueuedRequest = {
      ...request,
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      retryCount: 0,
    };

    await this.db!.add(this.storeName, queuedRequest);
    console.log('[OfflineQueue] Request queued:', queuedRequest.method, queuedRequest.url);

    return queuedRequest.id;
  }

  async getAllRequests(): Promise<QueuedRequest[]> {
    await this.init();
    return this.db!.getAll(this.storeName);
  }

  async getRequestsByTimestamp(): Promise<QueuedRequest[]> {
    await this.init();
    return this.db!.getAllFromIndex(this.storeName, 'by-timestamp');
  }

  /** Requests still waiting to be sent, oldest first. */
  async getPending(): Promise<QueuedRequest[]> {
    return (await this.getRequestsByTimestamp()).filter(r => !r.needsAttention);
  }

  /** Requests the server refused, oldest first. */
  async getNeedsAttention(): Promise<QueuedRequest[]> {
    return (await this.getRequestsByTimestamp()).filter(r => r.needsAttention);
  }

  async getCounts(): Promise<QueueCounts> {
    const all = await this.getAllRequests();
    const needsAttention = all.filter(r => r.needsAttention).length;
    return { pending: all.length - needsAttention, needsAttention };
  }

  /** Park a request the server refused. It is kept, not deleted. */
  async markNeedsAttention(id: string, error: string): Promise<void> {
    await this.updateRequest(id, { needsAttention: true, error });
  }

  /** Put a parked request back in line to be sent. */
  async retry(id: string): Promise<void> {
    await this.init();
    const request = await this.db!.get(this.storeName, id);
    if (request) {
      const restored: QueuedRequest = { ...request, retryCount: 0 };
      delete restored.needsAttention;
      delete restored.error;
      await this.db!.put(this.storeName, restored);
    }
  }

  async removeRequest(id: string): Promise<void> {
    await this.init();
    await this.db!.delete(this.storeName, id);
    console.log('[OfflineQueue] Request removed:', id);
  }

  async updateRequest(id: string, updates: Partial<QueuedRequest>): Promise<void> {
    await this.init();
    const request = await this.db!.get(this.storeName, id);
    if (request) {
      await this.db!.put(this.storeName, { ...request, ...updates });
    }
  }

  async incrementRetryCount(id: string): Promise<void> {
    await this.init();
    const request = await this.db!.get(this.storeName, id);
    if (request) {
      await this.db!.put(this.storeName, {
        ...request,
        retryCount: request.retryCount + 1,
      });
    }
  }

  async clear(): Promise<void> {
    await this.init();
    await this.db!.clear(this.storeName);
    console.log('[OfflineQueue] Queue cleared');
  }

  async getQueueSize(): Promise<number> {
    await this.init();
    const requests = await this.db!.getAll(this.storeName);
    return requests.length;
  }
}

export const offlineQueue = new OfflineQueueService();
