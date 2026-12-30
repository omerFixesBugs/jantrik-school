'use client';

import {
  addMonths,
  formatDate,
  formatMonth,
  formatTaka,
  type InvoiceStatus,
  type PlatformInvoiceListItem,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { calendarDate } from '@/components/platform/institute-kit';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { cn } from '@/lib/utils';

const STATUS_VARIANT = { ISSUED: 'soft', PAID: 'success', VOID: 'secondary' } as const;

/** Unpaid / paid / void, plus "overdue" when an unpaid invoice is past its due date. */
export function InvoiceStatusBadge({
  status,
  overdue,
}: {
  status: InvoiceStatus;
  overdue: boolean;
}) {
  const t = useTranslations('platformBilling');
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge variant={STATUS_VARIANT[status]} data-testid="invoice-status">
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
        {t(`status_${status}`)}
      </Badge>
      {overdue && (
        <Badge variant="destructive" data-testid="invoice-overdue">
          {t('overdue')}
        </Badge>
      )}
    </span>
  );
}

/** "October 2026", or "October 2026 – September 2027" for a year. */
export function periodLabel(
  i: Pick<PlatformInvoiceListItem, 'periodStart' | 'periodEnd' | 'cycle'>,
  locale: Locale,
): string {
  const start = i.periodStart.slice(0, 7);
  // A top-up invoice (self-serve step 5a-3, SS-5a3.3) may span months: its first to its last.
  const end = i.cycle === 'YEARLY' ? addMonths(start, 11) : i.periodEnd.slice(0, 7);
  return end === start
    ? formatMonth(start, locale)
    : `${formatMonth(start, locale)} – ${formatMonth(end, locale)}`;
}

/** A yearly plan's top-up invoice (self-serve step 5a-3, SS-5a3.7), beside its months. */
function TopUpBadge() {
  const t = useTranslations('platformBilling');
  return (
    <Badge variant="info" data-testid="invoice-top-up">
      {t('topUp')}
    </Badge>
  );
}

const dateOf = calendarDate;

/**
 * The printed due date, and under it the owner's (the day the grace counts from, where it is not
 * the printed one: a back-dated invoice; the review of #220, round 2, N-b).
 */
function DueDay({ invoice: i }: { invoice: PlatformInvoiceListItem }) {
  const t = useTranslations('platformBilling');
  const locale = useLocale() as Locale;
  return (
    <>
      {formatDate(dateOf(i.dueOn), locale, 'medium')}
      {i.graceDueOn && (
        <span className="text-muted-foreground block text-xs" data-testid="invoice-grace-due">
          {t('graceDueOn', { date: formatDate(dateOf(i.graceDueOn), locale, 'medium') })}
        </span>
      )}
    </>
  );
}

/** Invoices: cards on phones, a table on desktop. `onOpen` shows one. */
export function InvoiceList({
  items,
  showInstitute,
  onOpen,
}: {
  items: PlatformInvoiceListItem[];
  showInstitute: boolean;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations('platformBilling');
  const locale = useLocale() as Locale;
  const left = (i: PlatformInvoiceListItem) => i.totalPaisa - i.paidPaisa;
  const th =
    'text-muted-foreground h-11 border-b px-4 text-left text-sm font-medium whitespace-nowrap first:pl-5';
  return (
    <>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="invoice-cards">
        {items.map((i) => (
          <li key={i.id} className="flex flex-col gap-2 rounded-lg border p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col">
                {showInstitute && (
                  <Link
                    href={`/platform/institutes/${i.tenant.id}`}
                    className="font-semibold break-words underline-offset-2 hover:underline"
                  >
                    {i.tenant.name}
                  </Link>
                )}
                <span className={cn(!showInstitute && 'font-semibold')}>
                  {periodLabel(i, locale)}
                </span>
                {i.topUp && <TopUpBadge />}
              </div>
              <InvoiceStatusBadge status={i.status} overdue={i.overdue} />
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{t('total')}</dt>
              <dd className="font-numeric text-right font-medium">
                {formatTaka(i.totalPaisa, locale)}
              </dd>
              {i.status === 'ISSUED' && (
                <>
                  <dt className="text-muted-foreground">{t('left')}</dt>
                  <dd className="font-numeric text-right font-medium">
                    {formatTaka(left(i), locale)}
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">{t('dueOn')}</dt>
              <dd className="text-right">
                <DueDay invoice={i} />
              </dd>
            </dl>
            <Button
              size="sm"
              variant="outline"
              className="w-fit"
              onClick={() => onOpen(i.id)}
              aria-label={t('openLabel', { name: i.tenant.name, period: periodLabel(i, locale) })}
              data-testid="open-invoice"
            >
              {t('open')}
            </Button>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-clip rounded-xl border lg:block">
        <table className="w-full text-sm" data-testid="invoice-table">
          <thead>
            <tr>
              {showInstitute && <th className={th}>{t('institute')}</th>}
              <th className={th}>{t('period')}</th>
              <th className={th}>{t('status')}</th>
              <th className={cn(th, 'text-right')}>{t('total')}</th>
              <th className={cn(th, 'text-right')}>{t('left')}</th>
              <th className={th}>{t('dueOn')}</th>
              <th className={cn(th, 'w-24')}>
                <span className="sr-only">{t('open')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id} className="border-b last:border-b-0">
                {showInstitute && (
                  <td className="py-3 pr-4 pl-5">
                    <Link
                      href={`/platform/institutes/${i.tenant.id}`}
                      className="font-medium underline-offset-2 hover:underline"
                    >
                      {i.tenant.name}
                    </Link>
                  </td>
                )}
                <td className={cn('px-4 py-3', !showInstitute && 'pl-5')}>
                  <span className="flex flex-wrap items-center gap-1.5">
                    {periodLabel(i, locale)}
                    {i.topUp && <TopUpBadge />}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <InvoiceStatusBadge status={i.status} overdue={i.overdue} />
                </td>
                <td className="font-numeric px-4 py-3 text-right">
                  {formatTaka(i.totalPaisa, locale)}
                </td>
                <td className="font-numeric px-4 py-3 text-right">
                  {i.status === 'ISSUED' ? formatTaka(left(i), locale) : '—'}
                </td>
                <td className="px-4 py-3 whitespace-nowrap">
                  <DueDay invoice={i} />
                </td>
                <td className="py-3 pr-3 pl-1 text-right">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onOpen(i.id)}
                    aria-label={t('openLabel', {
                      name: i.tenant.name,
                      period: periodLabel(i, locale),
                    })}
                  >
                    {t('open')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
