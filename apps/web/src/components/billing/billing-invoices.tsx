'use client';

import { formatDate, formatTaka, type BillingInvoice, type IsoDate } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { Pill } from '@/components/kit/pill';
import type { Locale } from '@/i18n/config';
import { invoiceReadOnlyNote } from './unpaid';
import { yearTopUpValues } from './year-top-up';

const TONE = { ISSUED: 'warning', PAID: 'success', VOID: 'neutral' } as const;

/** A calendar day in the page's language (UTC noon: the same day in any time zone). */
export const dayText = (day: IsoDate, locale: Locale) =>
  formatDate(new Date(`${day}T12:00:00Z`), locale, 'medium');

/**
 * Jantrik's invoices to the institute, newest first (self-serve step 5a, SS-5a.12): the period (a
 * first invoice's starts on the billing start, SS-5a.6), the status, the total, what is paid and
 * the due day, and a yearly plan's months topped up on it (self-serve step 5a-3, SS-5a3.1); past
 * its due date, an open one's read-only day (self-serve step 5c, SS-5c.11). Paying by bKash is
 * below them (billing-pay.tsx, step 5b).
 */
export function BillingInvoices({
  invoices,
  today,
}: {
  invoices: BillingInvoice[];
  /** The institute's own today (GET /billing). */
  today: IsoDate;
}) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  if (invoices.length === 0) {
    return <p className="text-muted-foreground text-sm">{t('invoicesEmpty')}</p>;
  }
  return (
    <ul className="flex flex-col divide-y rounded-lg border" data-testid="billing-invoices">
      {invoices.map((i) => {
        const readOnly = invoiceReadOnlyNote(i, today);
        return (
          <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-3 text-sm">
            <span className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
              <span className="font-medium">
                {t('invoicePeriod', {
                  from: dayText(i.periodStart, locale),
                  to: dayText(i.periodEnd, locale),
                })}
              </span>
              <span className="text-muted-foreground">
                {t('invoiceDue', { date: dayText(i.dueOn, locale) })}
                {i.paidPaisa > 0 &&
                  i.status !== 'PAID' &&
                  ` · ${t('invoicePaid', { paid: formatTaka(i.paidPaisa, locale) })}`}
              </span>
              {i.topUps.map((top) => (
                <span
                  key={top.month}
                  className="text-muted-foreground"
                  data-testid="billing-invoice-top-up"
                >
                  {t('invoiceTopUp', yearTopUpValues(top, locale))} ·{' '}
                  {formatTaka(top.amountPaisa, locale)}
                </span>
              ))}
              {readOnly && (
                <span className="text-warning font-medium" data-testid="billing-invoice-read-only">
                  {t(readOnly.key, { date: dayText(readOnly.date, locale) })}
                </span>
              )}
            </span>
            <Pill tone={TONE[i.status]}>{t(`status_${i.status}`)}</Pill>
            <span className="font-semibold tabular-nums">{formatTaka(i.totalPaisa, locale)}</span>
          </li>
        );
      })}
    </ul>
  );
}
