'use client';

import { formatCount } from '@jantrik/shared';
import { ChevronRightIcon, SmartphoneIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';

/**
 * Payments waiting for a person ("to check"): bKash/Nagad transfers to verify and online payments
 * in review (P7b-M); the guardians are waiting for their receipts. One tile for both, linking to
 * the larger part. The dashboard loads it only when there is something to check.
 */
export function PendingFeesCard({ pending, online }: { pending: number; online: number }) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const total = pending + online;
  const onlineFirst = online > pending;
  const title =
    online === 0
      ? t('feesPendingTitle', { count: formatCount(pending, locale), n: pending })
      : pending === 0
        ? t('feesOnlineTitle', { count: formatCount(online, locale), n: online })
        : t('feesCheckTitle', { count: formatCount(total, locale), n: total });
  const text =
    online === 0
      ? t('feesPendingText')
      : pending === 0
        ? t('feesOnlineText')
        : t('feesCheckText', {
            transfers: formatCount(pending, locale),
            online: formatCount(online, locale),
          });
  return (
    <Link
      href={onlineFirst ? '/fees/online-payments/review' : '/fees/submissions'}
      data-slot="card"
      data-testid="attention-fee-submissions"
      className="bg-card rounded-card shadow-card lift focus-visible:ring-ring flex min-h-(--control-h) items-center gap-3 border px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
    >
      <span className="bg-warning-soft text-warning flex size-9 shrink-0 items-center justify-center rounded-xl">
        <SmartphoneIcon aria-hidden className="size-4.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-muted-foreground text-sm">{text}</span>
      </span>
      <span className="text-link hidden shrink-0 text-sm font-medium sm:inline">
        {t('feesPendingOpen')}
      </span>
      <ChevronRightIcon
        aria-hidden
        className="text-muted-foreground size-4 shrink-0 rtl:rotate-180"
      />
    </Link>
  );
}
