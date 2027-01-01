import {
  SIGNUP_TOKEN_HEADER,
  type SignupOptions,
  type SignupSubmitResponse,
  type SignupVerifyResponse,
  type UiLocale,
} from '@jantrik/shared';
import { API_URL } from '@/lib/api/api-url';
import { NetworkError, toApiError } from '@/lib/api/errors';
import type { submitBody } from '@/lib/signup-form';

// The sign-up routes of self-serve step 6a, as the /start pages (6b) call them: JSON, no session.
// Only the submit carries the sign-up token (its header), and may set the refresh cookie (CREATED).

async function call<T>(
  path: string,
  init: { json?: unknown; token?: string; cookie?: boolean; fresh?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (init.json !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) headers[SIGNUP_TOKEN_HEADER] = init.token;
  let res: Response;
  try {
    res = await fetch(`${API_URL}/public/signup${path}`, {
      method: init.json === undefined ? 'GET' : 'POST',
      headers,
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
      // Only the submit's CREATED sets a cookie (the new owner's session); nothing else sends one.
      credentials: init.cookie ? 'same-origin' : 'omit',
      // `fresh`: asked of the API again, not taken from the browser's minute (the Terms changed).
      ...(init.fresh ? { cache: 'no-cache' as const } : {}),
    });
  } catch {
    throw new NetworkError();
  }
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
}

/**
 * GET /public/signup/options: the types, starting sets, prices and the Terms' version. `fresh`
 * checks with the API rather than the browser's copy of the last minute.
 */
export const fetchSignupOptions = (fresh = false) => call<SignupOptions>('/options', { fresh });

/** POST /public/signup/otp: a sign-up code by SMS, after the robot check. */
export const requestSignupCode = (body: {
  phone: string;
  turnstileToken: string;
  locale: UiLocale;
}) => call<{ expiresIn: number }>('/otp', { json: body });

/** POST /public/signup/otp/verify: the code → the sign-up token and the form's ticket. */
export const verifySignupCode = (body: { phone: string; code: string }) =>
  call<SignupVerifyResponse>('/otp/verify', { json: body });

/** POST /public/signup/submit, with the token in its header. */
export const submitSignup = (token: string, body: ReturnType<typeof submitBody>) =>
  call<SignupSubmitResponse>('/submit', { json: body, token, cookie: true });
