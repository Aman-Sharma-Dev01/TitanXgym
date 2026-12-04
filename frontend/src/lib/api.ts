let inMemoryToken: string | null = null;

function resolveApiUrl(url: string): string {
  if (!url.startsWith('/')) return url;
  const apiBaseUrl =
    import.meta.env.VITE_API_URL?.trim();
  return apiBaseUrl ? `${apiBaseUrl.replace(/\/$/, '')}${url}` : url;
}

export function setInMemoryToken(token: string | null): void {
  sessionGeneration++;
  retryKeys.clear();
  inMemoryToken = token;
}

const pending = new Map<string, Promise<unknown>>();
const retryKeys = new Map<string, { key: string; expires: number }>();
let sessionGeneration = 0;

async function request(url: string, options: RequestInit): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  if (inMemoryToken) headers.set('Authorization', 'Bearer ' + inMemoryToken);
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  const timer = window.setTimeout(abort, 100000);
  const generation = sessionGeneration;
  try {
    const response = await fetch(resolveApiUrl(url), { ...options, headers, signal: controller.signal, credentials: 'include' });
    if (response.status === 401 && generation === sessionGeneration && url.startsWith('/api/admin/')) {
      window.dispatchEvent(new Event('session-expired'));
    }
    return response;
  } catch {
    throw new Error(navigator.onLine ? 'The server could not be reached. Please retry in a moment.' : 'You are offline. Reconnect and try again.');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}

export function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  if (options.signal || options.body instanceof FormData) return fetchJson<T>(url, options);
  const signature = JSON.stringify([sessionGeneration, options.method || 'GET', url, options.body]);
  const active = pending.get(signature);
  if (active) return active as Promise<T>;
  const mutation = options.method && options.method !== 'GET' && !url.startsWith('/api/auth/');
  const headers = new Headers(options.headers);
  if (mutation) {
    for (const [id, entry] of retryKeys) if (entry.expires <= Date.now()) retryKeys.delete(id);
    const key = retryKeys.get(signature)?.key || crypto.randomUUID();
    headers.set('Idempotency-Key', key);
    retryKeys.set(signature, { key, expires: Date.now() + 86400000 });
  }
  const promise = fetchJson<T>(url, { ...options, headers }, () => retryKeys.delete(signature))
    .finally(() => pending.delete(signature));
  pending.set(signature, promise);
  return promise;
}

async function fetchJson<T>(url: string, options: RequestInit, completed?: () => void): Promise<T> {
  const res = await request(url, options);
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (res.status < 500 && res.status !== 429) completed?.();
  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: string }).error)
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }

  if (!contentType.includes('application/json')) throw new Error('The server is starting up. Please retry shortly.');
  return data as T;
}

export async function apiDownload(
  url: string,
  fallbackFilename: string,
  options: RequestInit = {},
): Promise<void> {
  const res = await request(url, options);

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Download failed (${res.status})`);
  }

  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = /filename="?([^";\n]+)"?/i.exec(disposition);
  const filename = match?.[1] || fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export function formatINR(amount: number | null | undefined): string {
  const num = Number(amount || 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(num);
}

export function formatDateIN(dateStr: string | null | undefined): string {
  if (!dateStr) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (!match) return dateStr;
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return d.toLocaleDateString('en-IN', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function getTodayISTClient(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function addDurationClient(
  startDateStr: string,
  duration: number,
  unit: 'days' | 'months' | 'years',
): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDateStr);
  if (!match) return startDateStr;
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (unit === 'days') {
    d.setUTCDate(d.getUTCDate() + duration);
  } else if (unit === 'months') {
    const orig = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + duration);
    const maxD = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(orig, maxD));
  } else {
    const orig = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCFullYear(d.getUTCFullYear() + duration);
    const maxD = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(orig, maxD));
  }
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
