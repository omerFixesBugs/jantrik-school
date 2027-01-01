'use client';

import { useTranslations } from 'next-intl';
import { Turnstile, type CheckState } from '@/components/turnstile';
import { ApiError, toApiError } from '@/lib/api/errors';
import { API_URL } from '@/lib/auth/auth-client';

/** The admission form's check, in its own words. */
export function TurnstileBox({
  action,
  onToken,
  onState,
  resetKey,
}: {
  action: 'admission-otp' | 'admission-submit';
  onToken: (token: string) => void;
  /** The check's state: "tick the box" only once there is one. */
  onState?: (state: CheckState) => void;
  /** Change it to get a new widget (a token is single use). */
  resetKey: number;
}) {
  const t = useTranslations('admissions.apply');
  return (
    <Turnstile
      action={action}
      onToken={onToken}
      onState={onState}
      resetKey={resetKey}
      label={t('robotCheck')}
    />
  );
}

/** A call to the public admission API (no session; the phone token when there is one). */
export async function publicApi<T>(
  path: string,
  init: { method?: string; json?: unknown; form?: FormData; token?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.json !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) headers['X-Admission-Token'] = init.token;
  let res: Response;
  try {
    res = await fetch(`${API_URL}/public/admission${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
      credentials: 'omit',
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Network error');
  }
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
}
