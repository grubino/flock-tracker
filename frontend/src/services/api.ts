import axios, { AxiosError } from 'axios';
import type { Animal, Event, Location, AnimalLocation, AnimalCreateRequest, EventCreateRequest, LocationCreateRequest, Expense, ExpenseCreateRequest, Vendor, VendorCreateRequest, Receipt, ReceiptReading, TaskOutcome, Product, ProductCreateRequest, CareSchedule, CareScheduleCreateRequest, CareCompletion, CareCompletionCreateRequest, UpcomingTask, TaskSummary, BatchReceiptUpload, BatchReceiptStatus, Livestream, LivestreamCreateRequest, NecropsyReport, BreedComponent, Breed, PaymentAccount, WaveOverview, WaveSetup, ExpenseCategory } from '../types';
import { offlineQueue } from './offlineQueue';
import { getSignedInEmail } from './session';

interface QueuedError extends Error {
  isQueued: boolean;
  originalError: unknown;
}

// Get server URL from localStorage or fall back to environment variable
export const getServerUrl = (): string => {
  const storedUrl = localStorage.getItem('server_url');
  // A built web app with no address set talks to the server that served it
  const fallback = import.meta.env.PROD ? window.location.origin : 'http://localhost:8000';
  return storedUrl || import.meta.env.VITE_API_URL || fallback;
};

const api = axios.create({
  baseURL: getServerUrl(),
  headers: {
    'Content-Type': 'application/json',
  },
});

// Add request interceptor to include auth token and update base URL
api.interceptors.request.use(
  (config) => {
    // Update base URL from localStorage in case it changed
    config.baseURL = getServerUrl();

    const token = localStorage.getItem('auth_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Add response interceptor to handle auth errors and offline mode
api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    // Handle authentication errors
    // Only 401 means the login is no good. 403 is "not allowed", which signing in again will not fix.
    if (error.response?.status === 401) {
      // Don't queue auth failures
      localStorage.removeItem('auth_token');
      localStorage.removeItem('user_data');
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
      return Promise.reject(error);
    }

    // Handle network errors (offline mode)
    const isNetworkError = !error.response && error.code === 'ERR_NETWORK';
    const isMutatingRequest = error.config?.method && ['post', 'put', 'delete', 'patch'].includes(error.config.method.toLowerCase());

    // Queue the request if it's a network error and a mutating request
    if (isNetworkError && isMutatingRequest && error.config) {
      // Don't queue if this is already a sync request
      if (error.config.headers?.['X-Offline-Sync']) {
        return Promise.reject(error);
      }

      // Don't queue file uploads or special endpoints. A question or a reading sent hours later
      // would cost money and have nobody waiting for it.
      const contentType = error.config.headers?.['Content-Type'];
      const skipQueue =
        error.config.url?.includes('/upload') ||
        error.config.url?.includes('/login') ||
        error.config.url?.includes('/register') ||
        error.config.url?.includes('/agent/') ||
        // Sending to the books must not happen later, behind the back of whoever pressed the button
        error.config.url?.includes('/wave/') ||
        error.config.url?.endsWith('/process') ||
        (typeof contentType === 'string' && contentType.includes('multipart/form-data'));

      if (!skipQueue) {
        console.log('[API] Network error detected, queuing request:', error.config.method, error.config.url);

        // Keep the URL relative to the server so it still works if the server address changes
        // before it is sent. The login token is deliberately not stored: the sync service attaches
        // the current one, because the one used now may have expired by then.
        const headers = { ...error.config.headers } as Record<string, string>;
        delete headers.Authorization;

        await offlineQueue.addRequest({
          url: error.config.url || '',
          method: error.config.method || 'GET',
          data: error.config.data ? JSON.parse(error.config.data) : undefined,
          headers,
          queuedBy: getSignedInEmail() ?? undefined,
        });

        // Create a custom error to indicate the request was queued
        const queuedError = new Error('Request queued for offline sync') as QueuedError;
        queuedError.isQueued = true;
        queuedError.originalError = error;
        return Promise.reject(queuedError);
      }
    }

    return Promise.reject(error);
  }
);

export const animalsApi = {
  getAll: () => api.get<Animal[]>('/api/animals'),
  getById: (id: number) => api.get<Animal>(`/api/animals/${id}`),
  getByTag: (tagNumber: string) => api.get<Animal>(`/api/animals/tag/${tagNumber}`),
  create: (animal: AnimalCreateRequest) => api.post<Animal>('/api/animals', animal),
  importCSV: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post<{
      success_count: number;
      error_count: number;
      total_rows: number;
      errors: string[];
      created_animals: Animal[];
    }>('/api/animals/import-csv', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  update: (id: number, animal: Partial<AnimalCreateRequest>) => api.put<Animal>(`/api/animals/${id}`, animal),
  delete: (id: number) => api.delete(`/api/animals/${id}`),
  updateBreeds: (id: number, breeds: Omit<BreedComponent, 'id'>[]) =>
    api.put<BreedComponent[]>(`/api/animals/${id}/breeds`, breeds),
};

export const eventsApi = {
  getAll: (params?: {
    event_type?: string;
    start_date?: string;
    end_date?: string;
    animal_id?: number;
  }) => api.get<Event[]>('/api/events', { params }),
  getById: (id: number) => api.get<Event>(`/api/events/${id}`),
  getByAnimal: (animalId: number) => api.get<Event[]>(`/api/events/animal/${animalId}`),
  create: (event: EventCreateRequest) => api.post<Event>('/api/events', event),
  createBulk: (events: EventCreateRequest[]) => api.post<Event[]>('/api/events/bulk', { events }),
  importCSV: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post<{
      success_count: number;
      error_count: number;
      total_rows: number;
      errors: string[];
      created_events: Event[];
    }>('/api/events/import-csv', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  update: (id: number, event: Partial<EventCreateRequest>) => api.put<Event>(`/api/events/${id}`, event),
  delete: (id: number) => api.delete(`/api/events/${id}`),
};

export const locationsApi = {
  getAll: () => api.get<Location[]>('/api/locations'),
  getById: (id: number) => api.get<Location>(`/api/locations/${id}`),
  getByAnimal: (animalId: number) => api.get<AnimalLocation[]>(`/api/locations/animal/${animalId}`),
  getAnimals: (id: number) => api.get<Animal[]>(`/api/locations/${id}/animals`),
  create: (location: LocationCreateRequest) => api.post<Location>('/api/locations', location),
  update: (id: number, location: Partial<LocationCreateRequest>) => api.put<Location>(`/api/locations/${id}`, location),
  delete: (id: number) => api.delete(`/api/locations/${id}`),
};

export const expensesApi = {
  getAll: (params?: {
    category?: string;
    start_date?: string;
    end_date?: string;
    vendor?: string;
    skip?: number;
    limit?: number;
  }) => api.get<Expense[]>('/api/expenses', { params }),
  getById: (id: number) => api.get<Expense>(`/api/expenses/${id}`),
  create: (expense: ExpenseCreateRequest) => api.post<Expense>('/api/expenses', expense),
  update: (id: number, expense: Partial<ExpenseCreateRequest>) => api.put<Expense>(`/api/expenses/${id}`, expense),
  delete: (id: number) => api.delete(`/api/expenses/${id}`),
};

export const paymentAccountsApi = {
  getAll: () => api.get<PaymentAccount[]>('/api/payment-accounts'),
};

export const waveApi = {
  overview: () => api.get<WaveOverview>('/api/wave/overview'),
  setup: () => api.get<WaveSetup>('/api/wave/setup'),
  send: (items: { expense_id: number; fingerprint: string }[]) =>
    api.post<{ queued: number[]; refused: { expense_id: number; reason: string }[] }>('/api/wave/send', { items }),
  markDone: (expenseId: number) => api.post('/api/wave/mark', { expense_id: expenseId }),
  resend: (recordId: number) => api.post(`/api/wave/records/${recordId}/resend`),
  confirmSent: (recordId: number) => api.post(`/api/wave/records/${recordId}/sent`),
  acknowledge: (recordId: number) => api.post(`/api/wave/records/${recordId}/acknowledge`),
  undo: (recordId: number) => api.delete(`/api/wave/records/${recordId}`),
  refresh: () => api.post('/api/wave/refresh'),
  setCategory: (category: ExpenseCategory, waveAccountId: string | null) =>
    api.put('/api/wave/categories', { categories: { [category]: waveAccountId } }),
  addAccount: (account: Omit<PaymentAccount, 'id'>) => api.post<PaymentAccount>('/api/wave/payment-accounts', account),
  updateAccount: ({ id, ...account }: PaymentAccount) =>
    api.put<PaymentAccount>(`/api/wave/payment-accounts/${id}`, account),
};

export const vendorsApi = {
  getAll: (params?: {
    search?: string;
    skip?: number;
    limit?: number;
  }) => api.get<Vendor[]>('/api/vendors', { params }),
  getById: (id: number) => api.get<Vendor>(`/api/vendors/${id}`),
  create: (vendor: VendorCreateRequest) => api.post<Vendor>('/api/vendors', vendor),
  update: (id: number, vendor: Partial<VendorCreateRequest>) => api.put<Vendor>(`/api/vendors/${id}`, vendor),
  delete: (id: number) => api.delete(`/api/vendors/${id}`),
};

export const receiptsApi = {
  getAll: (params?: {
    skip?: number;
    limit?: number;
  }) => api.get<Receipt[]>('/api/receipts', { params }),
  getById: (id: number) => api.get<Receipt>(`/api/receipts/${id}`),
  upload: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post<Receipt>('/api/receipts/upload', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  process: (id: number) => api.post<{
    status: 'processing' | 'completed';
    task_id: string | null;
    result?: ReceiptReading;
  }>(`/api/receipts/${id}/process`),
  getTaskStatus: (taskId: string) => api.get<TaskOutcome<ReceiptReading>>(`/api/receipts/task/${taskId}`),
  delete: (id: number) => api.delete(`/api/receipts/${id}`),
  batchUpload: (files: File[]) => {
    const formData = new FormData();
    files.forEach(file => formData.append('files', file));
    return api.post<BatchReceiptUpload>('/api/receipts/batch-upload', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  getBatchStatus: (batchId: string) => api.get<BatchReceiptStatus>(`/api/receipts/batch/${batchId}`),
  getBatchExpenses: (batchId: string) => api.get<Expense[]>(`/api/receipts/batch/${batchId}/expenses`),
};

export const agentApi = {
  ask: (question: string) => api.post<{ task_id: string }>('/api/agent/query', { question }),
  getAnswer: (taskId: string) =>
    api.get<TaskOutcome<{ answer: string; sql: string | null }>>(`/api/agent/query/${taskId}`),
};

export const productsApi = {
  getAll: (params?: {
    skip?: number;
    limit?: number;
    category?: string;
    is_active?: boolean;
    search?: string;
  }) => api.get<Product[]>('/api/products', { params }),
  getById: (id: number) => api.get<Product>(`/api/products/${id}`),
  create: (product: ProductCreateRequest) => api.post<Product>('/api/products', product),
  update: (id: number, product: Partial<ProductCreateRequest>) => api.put<Product>(`/api/products/${id}`, product),
  delete: (id: number) => api.delete(`/api/products/${id}`),
};

export const careSchedulesApi = {
  getAll: (params?: {
    skip?: number;
    limit?: number;
    animal_id?: number;
    location_id?: number;
    care_type?: string;
    status?: string;
    assigned_to_id?: number;
  }) => api.get<CareSchedule[]>('/api/care-schedules', { params }),
  getById: (id: number) => api.get<CareSchedule>(`/api/care-schedules/${id}`),
  getUpcoming: (params?: {
    days?: number;
    assigned_to_id?: number;
  }) => api.get<UpcomingTask[]>('/api/care-schedules/upcoming', { params }),
  getOverdue: (params?: {
    assigned_to_id?: number;
  }) => api.get<CareSchedule[]>('/api/care-schedules/overdue', { params }),
  getSummary: (params?: {
    assigned_to_id?: number;
  }) => api.get<TaskSummary>('/api/care-schedules/summary', { params }),
  create: (schedule: CareScheduleCreateRequest) => api.post<CareSchedule>('/api/care-schedules', schedule),
  update: (id: number, schedule: Partial<CareScheduleCreateRequest>) => api.put<CareSchedule>(`/api/care-schedules/${id}`, schedule),
  delete: (id: number) => api.delete(`/api/care-schedules/${id}`),
};

export const careCompletionsApi = {
  getAll: (params?: {
    schedule_id?: number;
    skip?: number;
    limit?: number;
  }) => api.get<CareCompletion[]>('/api/care-schedules/completions', { params }),
  getById: (id: number) => api.get<CareCompletion>(`/api/care-schedules/completions/${id}`),
  create: (completion: CareCompletionCreateRequest) => api.post<CareCompletion>('/api/care-schedules/completions', completion),
  update: (id: number, completion: Partial<CareCompletionCreateRequest>) => api.put<CareCompletion>(`/api/care-schedules/completions/${id}`, completion),
  delete: (id: number) => api.delete(`/api/care-schedules/completions/${id}`),
};

export const livestreamsApi = {
  getAll: (params?: {
    location_id?: number;
    is_active?: boolean;
  }) => api.get<Livestream[]>('/api/livestreams', { params }),
  getById: (id: number) => api.get<Livestream>(`/api/livestreams/${id}`),
  create: (livestream: LivestreamCreateRequest) => api.post<Livestream>('/api/livestreams', livestream),
  update: (id: number, livestream: Partial<LivestreamCreateRequest>) => api.put<Livestream>(`/api/livestreams/${id}`, livestream),
  delete: (id: number) => api.delete(`/api/livestreams/${id}`),
};

export const breedsApi = {
  getAll: () => api.get<Breed[]>('/api/breeds'),
  create: (name: string) => api.post<Breed>('/api/breeds', { name }),
};

export const necropsyReportsApi = {
  getByEvent: (eventId: number) => api.get<NecropsyReport[]>(`/api/necropsy-reports/event/${eventId}`),
  upload: (eventId: number, file: File, notes?: string) => {
    const formData = new FormData();
    formData.append('file', file);
    if (notes) formData.append('notes', notes);
    return api.post<NecropsyReport>(`/api/necropsy-reports/upload/${eventId}`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  download: (reportId: number) => api.get(`/api/necropsy-reports/${reportId}/file`, { responseType: 'blob' }),
  delete: (reportId: number) => api.delete(`/api/necropsy-reports/${reportId}`),
};

export default api;