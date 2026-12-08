// Remove any legacy client-side stored session tokens from earlier versions
try {
  localStorage.removeItem('dar_alquran_active_token_v1');
} catch {
  // Ignore storage errors
}

let activeToken: string | null = null;
let activeImpersonationId: number | null = null;

export function setMemoryToken(token: string | null): void {
  activeToken = token;
}

export function getMemoryToken(): string | null {
  return activeToken;
}

export function setImpersonationId(id: number | null): void {
  activeImpersonationId = id;
}

export function getImpersonationId(): number | null {
  return activeImpersonationId;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const DEVICE_STORAGE_KEY = 'dar_alquran_device_profile_v1';

export interface StoredDeviceCredentials {
  deviceProfileId: string;
  deviceSecret: string;
}

export function loadStoredDeviceCredentials(): StoredDeviceCredentials | null {
  try {
    const raw = localStorage.getItem(DEVICE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDeviceCredentials;
    if (parsed.deviceProfileId && parsed.deviceSecret) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function saveStoredDeviceCredentials(creds: StoredDeviceCredentials): void {
  try {
    localStorage.setItem(DEVICE_STORAGE_KEY, JSON.stringify(creds));
  } catch {
    // Ignore storage errors
  }
}

let onUnauthorizedCallback: ((message: string) => void) | null = null;
let onMaintenanceCallback: (() => void) | null = null;

export function setUnauthorizedHandler(cb: ((message: string) => void) | null): void {
  onUnauthorizedCallback = cb;
}

export function setMaintenanceHandler(cb: (() => void) | null): void {
  onMaintenanceCallback = cb;
}

const API_BASE = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export async function apiRequest<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'fetch');
  }
  const sentToken = activeToken;
  if (sentToken) {
    headers.set('Authorization', `Bearer ${sentToken}`);
  }
  if (activeImpersonationId) {
    headers.set('X-Impersonate-Session', String(activeImpersonationId));
  }

  const targetUrl = path.startsWith('http') ? path : `${API_BASE}${path}`;
  const controller = !options.signal ? new AbortController() : null;
  const timeoutId = controller ? window.setTimeout(() => controller.abort(), 25_000) : null;
  let res: Response;
  try {
    res = await fetch(targetUrl, {
      cache: 'no-store',
      credentials: 'include',
      ...options,
      signal: options.signal ?? controller?.signal,
      headers,
    });
  } catch (err) {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('انتهت مهلة الاتصال بالخادم. يرجى المحاولة مرة أخرى.', 408);
    }
    throw new ApiError('تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت ثم أعد المحاولة.', 0);
  } finally {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
  }

  const rawText = await res.text().catch(() => '');
  let data: Record<string, unknown> = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }
  if (!res.ok) {
    const fallbackMsg =
      res.status === 504 || res.status === 408
        ? `انتهت مهلة استجابة الخادم (${res.status}). يرجى المحاولة مرة أخرى.`
        : res.status >= 500
        ? `تعذر استجابة الخادم مؤقتاً (${res.status}). يرجى المحاولة مرة أخرى.`
        : `حدث خطأ أثناء الاتصال بالخادم (${res.status}).`;
    const msg = typeof data?.error === 'string' && data.error.trim() ? data.error : fallbackMsg;
    const code = typeof data?.code === 'string' ? data.code : undefined;

    if (res.status === 503 && code === 'MAINTENANCE_MODE' && onMaintenanceCallback) {
      onMaintenanceCallback();
    }

    const isExcluded401Path =
      path.includes('/api/auth/') ||
      path.includes('/api/student-devices/') ||
      path.endsWith('/login');
    const tokenMatchesCurrent = sentToken === activeToken;

    if (res.status === 401 && !isExcluded401Path && tokenMatchesCurrent) {
      setMemoryToken(null);
      setImpersonationId(null);
      if (onUnauthorizedCallback) {
        onUnauthorizedCallback(msg);
      }
    }
    throw new ApiError(msg, res.status, code);
  }
  return data as T;
}

export function formatCairo12HourTime(hour24: number, minute = 0): string {
  const h24 = ((Math.trunc(Number(hour24)) % 24) + 24) % 24;
  const m = Math.min(59, Math.max(0, Math.trunc(Number(minute) || 0)));
  const isPm = h24 >= 12;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${isPm ? 'مساءً' : 'صباحاً'}`;
}

export function to12HourParts(hour24: number): { hour12: number; period: 'AM' | 'PM' } {
  const h24 = ((Math.trunc(Number(hour24)) % 24) + 24) % 24;
  const period: 'AM' | 'PM' = h24 >= 12 ? 'PM' : 'AM';
  const hour12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return { hour12, period };
}

export function to24Hour(hour12: number, period: 'AM' | 'PM'): number {
  const h = Math.min(12, Math.max(1, Math.trunc(Number(hour12) || 12)));
  if (period === 'AM') {
    return h === 12 ? 0 : h;
  }
  return h === 12 ? 12 : h + 12;
}

export function formatArabicDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const datePart = new Intl.DateTimeFormat('ar-EG', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(d);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      hour: 'numeric',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const h24 = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const min = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    return `${datePart} · ${formatCairo12HourTime(h24, min)}`;
  } catch {
    return iso;
  }
}

export function formatArabicDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
