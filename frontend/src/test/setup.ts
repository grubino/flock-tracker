import '@testing-library/jest-dom';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// Create hoisted mocks to ensure they're applied before any imports
const { mockOfflineQueue, mockAxios, mockApi, mockAnimalsApi, mockEventsApi, mockLocationsApi, mockExpensesApi, mockPaymentAccountsApi, mockWaveApi, mockProductsApi, mockAgentApi } = vi.hoisted(() => {
  // Create mock axios instance
  const createMockAxiosInstance = () => {
    const instance: any = vi.fn(() => Promise.resolve({ data: {} }));

    // Add HTTP methods
    instance.get = vi.fn(() => Promise.resolve({ data: {} }));
    instance.post = vi.fn(() => Promise.resolve({ data: {} }));
    instance.put = vi.fn(() => Promise.resolve({ data: {} }));
    instance.delete = vi.fn(() => Promise.resolve({ data: {} }));
    instance.patch = vi.fn(() => Promise.resolve({ data: {} }));
    instance.request = vi.fn(() => Promise.resolve({ data: {} }));

    // Store interceptor callbacks for testing
    instance._requestInterceptor = null;
    instance._responseSuccessInterceptor = null;
    instance._responseErrorInterceptor = null;

    // Add interceptors that store the callbacks
    instance.interceptors = {
      request: {
        use: vi.fn((onFulfilled: any, onRejected: any) => {
          instance._requestInterceptor = onFulfilled;
          instance._requestInterceptorError = onRejected;
          return 0;
        }),
        eject: vi.fn(),
      },
      response: {
        use: vi.fn((onFulfilled: any, onRejected: any) => {
          instance._responseSuccessInterceptor = onFulfilled;
          instance._responseErrorInterceptor = onRejected;
          return 0;
        }),
        eject: vi.fn(),
      },
    };

    // Add defaults
    instance.defaults = {
      headers: {
        common: {},
      },
    };

    return instance;
  };

  const mockAxiosInstance = createMockAxiosInstance();

  return {
    mockOfflineQueue: {
      addRequest: vi.fn(),
      processQueue: vi.fn(),
      getQueueSize: vi.fn(() => 0),
      getCounts: vi.fn(() => Promise.resolve({ pending: 0, needsAttention: 0 })),
      getPending: vi.fn(() => Promise.resolve([])),
      getNeedsAttention: vi.fn(() => Promise.resolve([])),
      retry: vi.fn(),
      removeRequest: vi.fn(),
    },
    mockAxios: {
      ...mockAxiosInstance,
      create: vi.fn(() => createMockAxiosInstance()),
      AxiosError: class AxiosError extends Error {
        constructor(message: string) {
          super(message);
          this.name = 'AxiosError';
        }
      },
    },
    mockApi: mockAxiosInstance,
    mockAnimalsApi: {
      getAll: vi.fn(() => Promise.resolve({ data: [] })),
      getById: vi.fn(() => Promise.resolve({ data: {} })),
      getByTag: vi.fn(() => Promise.resolve({ data: {} })),
      create: vi.fn(() => Promise.resolve({ data: {} })),
      update: vi.fn(() => Promise.resolve({ data: {} })),
      delete: vi.fn(() => Promise.resolve({ data: {} })),
      importCSV: vi.fn(() => Promise.resolve({ data: { success_count: 0, error_count: 0, total_rows: 0, errors: [], created_animals: [] } })),
    },
    mockEventsApi: {
      getAll: vi.fn(() => Promise.resolve({ data: [] })),
      getById: vi.fn(() => Promise.resolve({ data: {} })),
      getByAnimal: vi.fn(() => Promise.resolve({ data: [] })),
      create: vi.fn(() => Promise.resolve({ data: {} })),
      createBulk: vi.fn(() => Promise.resolve({ data: [] })),
      update: vi.fn(() => Promise.resolve({ data: {} })),
      delete: vi.fn(() => Promise.resolve({ data: {} })),
      importCSV: vi.fn(() => Promise.resolve({ data: { success_count: 0, error_count: 0, total_rows: 0, errors: [], created_events: [] } })),
    },
    mockLocationsApi: {
      getAll: vi.fn(() => Promise.resolve({ data: [] })),
      getById: vi.fn(() => Promise.resolve({ data: {} })),
      getByAnimal: vi.fn(() => Promise.resolve({ data: [] })),
      create: vi.fn(() => Promise.resolve({ data: {} })),
      update: vi.fn(() => Promise.resolve({ data: {} })),
      delete: vi.fn(() => Promise.resolve({ data: {} })),
    },
    mockExpensesApi: {
      getAll: vi.fn(() => Promise.resolve({ data: [] })),
      getById: vi.fn(() => Promise.resolve({ data: {} })),
      create: vi.fn(() => Promise.resolve({ data: {} })),
      update: vi.fn(() => Promise.resolve({ data: {} })),
      delete: vi.fn(() => Promise.resolve({ data: {} })),
    },
    mockPaymentAccountsApi: {
      getAll: vi.fn(() => Promise.resolve({ data: [] })),
    },
    mockWaveApi: {
      overview: vi.fn(),
      setup: vi.fn(),
      send: vi.fn(),
      markDone: vi.fn(),
      resend: vi.fn(),
      confirmSent: vi.fn(),
      acknowledge: vi.fn(),
      undo: vi.fn(),
      refresh: vi.fn(),
      setCategory: vi.fn(),
      addAccount: vi.fn(),
      updateAccount: vi.fn(),
    },
    mockProductsApi: {
      getAll: vi.fn(() => Promise.resolve({ data: [] })),
      getById: vi.fn(() => Promise.resolve({ data: {} })),
      create: vi.fn(() => Promise.resolve({ data: {} })),
      update: vi.fn(() => Promise.resolve({ data: {} })),
      delete: vi.fn(() => Promise.resolve({ data: {} })),
    },
    mockAgentApi: {
      ask: vi.fn(),
      getAnswer: vi.fn(),
    },
  };
});

// Mock axios BEFORE any component imports it
vi.mock('axios', () => ({
  default: mockAxios,
  AxiosError: mockAxios.AxiosError,
}));

// Mock offlineQueue BEFORE any component imports it
vi.mock('../services/offlineQueue', () => ({
  offlineQueue: mockOfflineQueue,
}));

// Mock the entire api module to prevent real axios instance creation
vi.mock('../services/api', () => ({
  default: mockApi,
  getServerUrl: () => 'http://localhost:8000',
  animalsApi: mockAnimalsApi,
  eventsApi: mockEventsApi,
  locationsApi: mockLocationsApi,
  expensesApi: mockExpensesApi,
  paymentAccountsApi: mockPaymentAccountsApi,
  waveApi: mockWaveApi,
  productsApi: mockProductsApi,
  agentApi: mockAgentApi,
}));

// Node 26 exposes an experimental localStorage global that can be unavailable,
// shadowing jsdom's. Give tests a plain in-memory store when localStorage is missing.
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: key => store.get(key) ?? null,
    key: index => [...store.keys()][index] ?? null,
    removeItem: key => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, String(value));
    },
  };
  vi.stubGlobal('localStorage', memoryStorage);
}

// Cleanup after each test
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

// Mock environment variables
Object.defineProperty(import.meta, 'env', {
  value: {
    VITE_API_URL: 'http://localhost:8000',
    VITE_GOOGLE_CLIENT_ID: 'test-google-client-id',
  },
});

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation(query => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// assistant-ui's chat viewport watches its own size; jsdom has no ResizeObserver
if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
}
