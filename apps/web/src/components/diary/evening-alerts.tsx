'use client';

import { useQuery } from '@tanstack/react-query';
import { formatCount, formatDate, type DiaryEveningAlert } from '@jantrik/shared';
import { TriangleAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

/**
 * OWNER/ADMIN dashboard warning (diary item 11, DI-3b): an evening SMS run that did not fit the
 * daily cap less the reserve, in the last 3 days. Nothing while loading, on an error or when none.
 */
export function DiaryEveningAlerts() {
  const t = useTranslations('diary.eveningAlert');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const alerts = useQuery({
    queryKey: ['diary', session?.tenant?.id, 'eveningAlerts'],
    queryFn: () => client.api<DiaryEveningAlert[]>('/diary/settings/alerts'),
  });
  if (!alerts.data?.length) return null;
  return (
    <section
      role="alert"
      className="border-warning/40 bg-warning-soft flex flex-col gap-2 rounded-xl border p-4"
      data-testid="diary-evening-alerts"
    >
      <h2 className="flex items-center gap-2 font-semibold">
        <TriangleAlertIcon aria-hidden className="text-warning size-4.5" />
        {t('title')}
      </h2>
      <ul className="flex flex-col gap-1 text-sm">
        {alerts.data.map((a) => (
          <li key={a.date}>
            {t('overCap', {
              date: formatDate(a.date, locale),
              needed: formatCount(a.needed, locale),
              capLeft: formatCount(a.capLeft, locale),
            })}
          </li>
        ))}
      </ul>
      <Link
        href="/diary/overview#diary-evening"
        className="text-link self-start text-sm underline-offset-4 hover:underline"
      >
        {t('open')}
      </Link>
    </section>
  );
}
