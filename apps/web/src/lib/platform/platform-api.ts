import { PLATFORM_CLIENT } from '@jantrik/shared';
import { NetworkError, toApiError } from '@/lib/api/errors';
import { API_URL } from '@/lib/auth/auth-client';

/**
 * Platform API calls, at /api/platform on the platform's own origin (plan C). The session is an
 * httpOnly cookie, host-only on that origin with Path=/api/platform, so the browser's scripts never
 * hold a token; every call sends X-Jantrik-Client: platform (CSRF defence). Every write is JSON,
 * a body-less one too (logout, an invitation's resend or cancel): the API answers any other write
 * to /platform/* with 415 JSON_REQUIRED (docs/auth.md → Requests from other sites).
 */
export async function platformApi<T>(
  path: string,
  init: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; json?: unknown } = {},
): Promise<T> {
  const method = init.method ?? 'GET';
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      credentials: 'include',
      headers: {
        'X-Jantrik-Client': PLATFORM_CLIENT,
        ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
    });
  } catch {
    throw new NetworkError();
  }
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** A GET answered with a file (a support ticket's screenshot), as a Blob. */
export async function platformBlob(path: string): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      credentials: 'include',
      headers: { 'X-Jantrik-Client': PLATFORM_CLIENT },
    });
  } catch {
    throw new NetworkError();
  }
  if (!res.ok) throw await toApiError(res);
  return res.blob();
}
