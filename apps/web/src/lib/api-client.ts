import type { ApiErrorBody, ErrorCode } from '@inventory/shared';

/**
 * Typed API client. The access token lives in memory only — never localStorage.
 * The refresh token is an httpOnly cookie the browser sends on its own.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let accessToken: string | null = null;
let onUnauthenticated: (() => void) | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function setUnauthenticatedHandler(handler: (() => void) | null): void {
  onUnauthenticated = handler;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Required by the API on every mutation; generated automatically if omitted. */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let refreshInFlight: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  refreshInFlight ??= (async () => {
    try {
      const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
      if (!res.ok) return false;
      const body = (await res.json()) as { accessToken: string };
      accessToken = body.accessToken;
      return true;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

async function send<T>(path: string, options: RequestOptions, isRetry = false): Promise<T> {
  const method = options.method ?? 'GET';
  const url = new URL(path, window.location.origin);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (MUTATING.has(method)) {
    headers['Idempotency-Key'] = options.idempotencyKey ?? crypto.randomUUID();
  }

  const res = await fetch(url, {
    method,
    headers,
    credentials: 'include',
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });

  if (res.status === 204) return undefined as T;

  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as ApiErrorBody | null;
    const code = payload?.error.code ?? 'INTERNAL_ERROR';

    // One transparent refresh attempt, then hand control to the app.
    if (res.status === 401 && !isRetry && path !== '/api/auth/refresh') {
      if (await refreshSession()) return send<T>(path, options, true);
      accessToken = null;
      onUnauthenticated?.();
    }

    throw new ApiError(
      res.status,
      code as ErrorCode,
      payload?.error.message ?? res.statusText,
      payload?.error.details,
    );
  }

  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, options: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    send<T>(path, { ...options, method: 'GET' }),
  post: <T>(path: string, body?: unknown, options: Omit<RequestOptions, 'method'> = {}) =>
    send<T>(path, { ...options, method: 'POST', body }),
  patch: <T>(path: string, body?: unknown, options: Omit<RequestOptions, 'method'> = {}) =>
    send<T>(path, { ...options, method: 'PATCH', body }),
  put: <T>(path: string, body?: unknown, options: Omit<RequestOptions, 'method'> = {}) =>
    send<T>(path, { ...options, method: 'PUT', body }),
  delete: <T>(path: string, options: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    send<T>(path, { ...options, method: 'DELETE' }),
};

/**
 * Downloads a CSV export.
 *
 * The endpoints need the bearer token, and the browser cannot put a header on a
 * plain link, so the file is fetched and handed to the user as a blob. A 401
 * gets the same transparent refresh as any other request.
 */
export async function downloadCsv(
  path: string,
  query: Record<string, string | number | boolean | undefined> = {},
  fallbackFilename = 'export.csv',
  isRetry = false,
): Promise<void> {
  const url = new URL(path, window.location.origin);
  url.searchParams.set('format', 'csv');
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }

  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  const res = await fetch(url, { headers, credentials: 'include' });

  if (!res.ok) {
    if (res.status === 401 && !isRetry) {
      if (await refreshSession()) return downloadCsv(path, query, fallbackFilename, true);
      accessToken = null;
      onUnauthenticated?.();
    }
    const payload = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(
      res.status,
      (payload?.error.code ?? 'INTERNAL_ERROR') as ErrorCode,
      payload?.error.message ?? 'Export failed',
      payload?.error.details,
    );
  }

  // Prefer the filename the server chose, so exports carry their filters.
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const named = /filename="([^"]+)"/.exec(disposition)?.[1];

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = named ?? fallbackFilename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}
