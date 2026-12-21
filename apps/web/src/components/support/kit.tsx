'use client';

import { SUPPORT_LIMITS, formatCount, type SupportStatus } from '@jantrik/shared';
import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, type ReactNode } from 'react';
import { Field } from '@/components/form-kit';
import { Pill, type PillTone } from '@/components/kit/pill';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useImageErrorMessage } from '@/lib/authed-image';
import { useErrorMessage } from '@/lib/hooks';

export { SUPPORT_KEY, useSupportPut, useSupportQuery, useSupportRefresh } from '@/lib/support';

/** The error's API code, if any. */
export const supportErrorCode = (e: unknown): string | null =>
  e instanceof ApiError ? ((e.body as { code?: string } | null)?.code ?? e.code ?? null) : null;

/** The image codes a screenshot may get (said as for every image upload). */
const IMAGE_CODES = new Set([
  'IMAGE_INVALID',
  'IMAGE_TOO_BIG',
  'IMAGE_CANNOT_SHRINK',
  'IMAGE_TIMEOUT',
  'STORAGE_FULL',
  'IMAGE_BUSY',
]);

/**
 * An API error in words: support's own codes (screenshots too), then the image codes, then the
 * app's (read-only, forbidden, network …).
 */
export function useSupportError() {
  const t = useTranslations('support.common');
  const describe = useErrorMessage();
  const image = useImageErrorMessage();
  const locale = useLocale() as Locale;
  return useCallback(
    (e: unknown): string => {
      const code = supportErrorCode(e);
      const body = e instanceof ApiError ? (e.body as Record<string, unknown> | null) : null;
      if (code === 'TICKET_LIMIT') {
        const limit = typeof body?.['limit'] === 'number' ? body['limit'] : 10;
        return t('errors.TICKET_LIMIT', { limit: formatCount(limit, locale) });
      }
      if (code === 'TICKET_CLOSED') return t('errors.TICKET_CLOSED');
      if (code === 'STALE') return t('errors.STALE');
      if (code === 'SCREENSHOT_LIMIT') {
        const limit =
          typeof body?.['limit'] === 'number' ? body['limit'] : SUPPORT_LIMITS.screenshots;
        return t('errors.SCREENSHOT_LIMIT', { limit: formatCount(limit, locale) });
      }
      if (code === 'SCREENSHOT_TOO_LARGE') {
        const mb = SUPPORT_LIMITS.screenshotBytes / 1024 / 1024;
        return t('errors.SCREENSHOT_TOO_LARGE', { mb: formatCount(mb, locale) });
      }
      if (code && IMAGE_CODES.has(code)) return image(e);
      if (e instanceof ApiError && e.status === 404) return t('notFound');
      if (e instanceof ApiError && (e.status === 400 || e.status === 422)) return t('checkForm');
      return describe(e);
    },
    [t, describe, image, locale],
  );
}

const STATUS_TONE: Record<SupportStatus, PillTone> = {
  OPEN: 'info',
  WAITING: 'warning',
  RESOLVED: 'success',
  CLOSED: 'neutral',
};

export function SupportStatusPill({ status }: { status: SupportStatus }) {
  const t = useTranslations('support.common');
  return (
    <span data-testid="support-status" data-status={status}>
      <Pill tone={STATUS_TONE[status]}>{t(`status.${status}`)}</Pill>
    </span>
  );
}

export function SupportNotice({ children }: { children: ReactNode }) {
  return (
    <Alert>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** "← Support" above a page's content. */
export function SupportBackLink() {
  const t = useTranslations('support.common');
  return (
    <Link
      href="/support"
      className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
    >
      <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
      {t('back')}
    </Link>
  );
}

/** A message box (several lines; the count of characters is the browser's maxLength). */
export function MessageBox({
  id,
  label,
  value,
  onChange,
  maxLength,
  hint,
  error,
  rows = 5,
  required,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength: number;
  hint?: string;
  error?: string | null;
  rows?: number;
  required?: boolean;
}) {
  return (
    <Field id={id} label={label} hint={hint} error={error} required={required}>
      <textarea
        id={id}
        dir="auto"
        rows={rows}
        maxLength={maxLength}
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring min-h-28 rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-3"
      />
    </Field>
  );
}
