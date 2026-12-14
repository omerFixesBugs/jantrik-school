'use client';

import { useQuery } from '@tanstack/react-query';
import { formatCount, formatHijriDate, type IsoDate, type MeContext } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { LOCALE_COOKIE, type Locale } from '@/i18n/config';
import { ApiError, NetworkError } from './api/errors';
import { useAuth } from './auth/auth-provider';
import { takeBootMeContext } from './auth/boot-refresh';

/** Translated, user-facing message for any error thrown by the API client. */
export function useErrorMessage() {
  const t = useTranslations('errors');
  const locale = useLocale() as Locale;
  return useCallback(
    (error: unknown): string => {
      if (error instanceof NetworkError) return t('network');
      if (error instanceof ApiError) {
        if (error.status === 401) return t('invalidCredentials');
        // A read-only institute (its exit, docs/exit.md): only reading and the export are left.
        if (error.status === 403 && error.code === 'INSTITUTE_READ_ONLY') return t('readOnly');
        // The demo server keeps passwords, roles and the gateway as they are (docs/deploy-demo.md).
        if (error.status === 403 && error.code === 'DEMO_LOCKED') return t('demoLocked');
        if (error.status === 403) return t('forbidden');
        if (error.status === 429)
          return t('rateLimited', { seconds: formatCount(error.retryAfter ?? 60, locale) });
      }
      return t('generic');
    },
    [t, locale],
  );
}

/** Seconds left until `until` (epoch ms), ticking every second; 0 when done. */
export function useCountdown(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until || until <= Date.now()) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

/** Switch the UI language: cookie (works on /login) + the user's saved preference. */
export function useSetLocale() {
  const router = useRouter();
  const { client, status } = useAuth();
  return useCallback(
    async (locale: Locale) => {
      document.cookie = `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`;
      if (status === 'signed-in') {
        await client
          .api('/me/preferences', { method: 'PATCH', json: { locale } })
          .catch(() => undefined);
      }
      router.refresh();
    },
    [client, router, status],
  );
}

/**
 * GET /me/context for the selected institute (loaded once per page). The first load takes the
 * one the boot script already fetched (lib/auth/boot-refresh.ts) when it belongs to this very
 * session and the page's institute.
 */
export function useMeContext(enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['me-context', session?.tenant?.id],
    queryFn: async () =>
      (await takeBootMeContext(
        client.getSession(),
        client.getPageTenant() ?? client.getSession()?.tenant?.id,
      )) ?? client.api<MeContext>('/me/context'),
    enabled: enabled && Boolean(session?.tenant),
    staleTime: 5 * 60_000,
  });
}

/**
 * English labels are stored capitalised ("Academic Year"). Inside a sentence they read as
 * "academic year"; words in capitals (HSC, SSC) stay as they are. Bangla has no case.
 */
export const labelInText = (value: string, locale: Locale): string =>
  locale === 'en'
    ? value.replace(/\b([A-Z])([a-z]+)\b/g, (_, a: string, b: string) => a.toLowerCase() + b)
    : value;

/**
 * Tenant UI label (from tenant_labels), e.g. `section` → "ব্যাচ" for a coaching centre and
 * "শাখা" for a school. Never branch on institute type in code; use labels.
 * Pass `{ inText: true }` when the label sits mid-sentence ("Across every class").
 */
export function useLabel() {
  const locale = useLocale() as Locale;
  const { data } = useMeContext();
  return useCallback(
    (key: string, fallback: string, opts?: { inText?: boolean }) => {
      const value = data?.labels[key]?.[locale] ?? fallback;
      return opts?.inText ? labelInText(value, locale) : value;
    },
    [data, locale],
  );
}

/**
 * The Hijri date of a calendar day as this institute shows it (docs/calendar.md): "১৮ জমাদিউস
 * সানি ১৪৪৮ হিজরি", or null when the institute does not show Hijri dates (its type's default or
 * its own setting) or the day is outside the table. Never stored; the day stays Gregorian.
 */
export function useHijri() {
  const locale = useLocale() as Locale;
  const { data } = useMeContext();
  // An older API's context has no calendar: show nothing rather than fail.
  const calendar = (data as Partial<MeContext> | undefined)?.calendar;
  return useCallback(
    (date: IsoDate): string | null =>
      calendar?.showHijri ? formatHijriDate(date, calendar.hijriAdjustDays, locale) : null,
    [calendar, locale],
  );
}

/** Debounced copy of a value. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}
