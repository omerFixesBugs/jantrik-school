import { KIOSK_LOGIN_CLIENT } from '@jantrik/shared';
import { NetworkError, SignedOutError, toApiError } from '@/lib/api/errors';
import { API_URL } from '@/lib/auth/auth-client';

/**
 * A kiosk login's calls (phase 2 item 9c; docs/devices.md → Kiosk login): /api/kiosk on the app's
 * own origin, with the tablet's `jantrik_kiosk` cookie (httpOnly, Path=/api/kiosk: the page's
 * scripts never hold the token) and `X-Jantrik-Client: kiosk` (the CSRF defence with the
 * SameSite=Strict cookie). Every write is JSON, a body-less one too (the heartbeat): the API
 * answers any other write to /kiosk with 415. A 401 means the tablet has no login (never paired,
 * revoked, or its kiosk switched off): SignedOutError, which stops the kiosk ("pair again").
 */
async function send(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  headers.set('X-Jantrik-Client', KIOSK_LOGIN_CLIENT);
  if (method !== 'GET' && method !== 'HEAD') headers.set('Content-Type', 'application/json');
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      method,
      headers,
      credentials: 'same-origin',
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
  } catch {
    throw new NetworkError();
  }
  if (res.status === 401) throw new SignedOutError();
  if (!res.ok) throw await toApiError(res);
  return res;
}

export const kioskLoginApi = {
  async api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
    const res = await send(path, init);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  },
  async download(path: string): Promise<Blob> {
    return (await send(path)).blob();
  },
};
