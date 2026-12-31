'use client';

import { formatDate, type ExitNotice } from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { DoorOpenIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

/**
 * For the institute's owners only: Jantrik recorded the institute's exit (docs/exit.md → The exit
 * lifecycle). Before access ends: the dates; from then on (read-only): what is left, the export
 * until its last day, and when the data is deleted. A self-serve trial that lapsed (self-serve
 * step 4a) says the free trial ended instead of "Jantrik will close"; an invoice not paid in time
 * (step 5c, SS-5c.11) says so, and links to /billing to pay it.
 */
export function ExitNoticeBanner() {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const q = useQuery({
    queryKey: ['exit-notice', session?.tenant?.id],
    queryFn: () => client.api<ExitNotice>('/me/exit-notice'),
    staleTime: 10 * 60_000,
  });
  const exit = q.data?.exit;
  if (!exit) return null;
  // UTC noon: the same calendar day in any time zone.
  const date = (d: string) => formatDate(new Date(`${d}T12:00:00Z`), locale, 'medium');
  const values = {
    date: date(exit.accessEndsOn),
    exportUntil: date(exit.exportUntil),
    deleteAfter: date(exit.deleteAfter),
  };
  return (
    <div
      className="border-warning/40 bg-warning-soft mb-4 flex gap-3 rounded-xl border px-4 py-3"
      role="status"
      data-testid="exit-notice"
    >
      <DoorOpenIcon aria-hidden className="text-warning mt-0.5 size-5 shrink-0" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">
          {exit.kind === 'TRIAL_LAPSED'
            ? t('exitNoticeTrial', values)
            : exit.kind === 'UNPAID'
              ? t('exitNoticeUnpaid', values)
              : exit.readOnly
                ? t('exitNoticeReadOnly', values)
                : t('exitNotice', values)}
        </span>
        <span className="text-muted-foreground text-sm">
          {exit.readOnly ? t('exitNoticeReadOnlyText', values) : t('exitNoticeText', values)}{' '}
          <Link href="/setup/export" className="text-link underline-offset-4 hover:underline">
            {t('exitNoticeLink')}
          </Link>
          {exit.kind === 'UNPAID' && (
            <>
              {' · '}
              <Link href="/billing" className="text-link underline-offset-4 hover:underline">
                {t('exitNoticePay')}
              </Link>
            </>
          )}
        </span>
      </div>
    </div>
  );
}
