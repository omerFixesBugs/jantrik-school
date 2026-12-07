'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatBdPhone,
  formatCount,
  formatDate,
  formatMonth,
  formatTaka,
  type BazarEntryView,
  type BazarMonthView,
} from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Fragment, Suspense } from 'react';
import { useBazarError, useBazarLabels } from '@/components/boarding/bazar-kit';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useAuthedImage } from '@/lib/authed-image';
import { bazarKeys, bazarPersonName } from '@/lib/bazar';

export default function BazarPrintPage() {
  return (
    <PageGate page="boarding">
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <PrintScreen />
      </Suspense>
    </PageGate>
  );
}

/**
 * The month's bazar ledger on A4 portrait (build program item 8, BZ-12): the institute's header,
 * every live entry by day (what, the shop, the category, the buyer, how it was paid with its
 * reference, the amount) with the day's total, the month's total and the totals by category, the
 * voided entries counted in a note (they stay in the app and the CSV), and the signature lines
 * (prepared by, the accountant, the head by the profile's title). No meals count (BZ-17).
 */
function PrintScreen() {
  const tCommon = useTranslations('boarding.bazar.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useBazarError();
  const params = useSearchParams();
  const asked = params.get('month') ?? '';
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : '';
  const q = useQuery({
    queryKey: bazarKeys.month(session?.tenant?.id, month),
    queryFn: () =>
      client.api<BazarMonthView>(`/boarding/bazar/month${month ? `?month=${month}` : ''}`),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link
          href={`/boarding/bazar/month${month ? `?month=${month}` : ''}`}
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
        >
          <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
          {tCommon('back')}
        </Link>
        {q.data && (
          <Button onClick={() => window.print()} className="min-h-11" data-testid="bazar-print">
            <PrinterIcon aria-hidden />
            {tCommon('print')}
          </Button>
        )}
      </div>
      {q.isError ? (
        <LoadError
          message={`${tCommon('loadFailed')} ${describe(q.error)}`}
          onRetry={() => void q.refetch()}
        />
      ) : !q.data ? (
        <Skeleton className="h-96" />
      ) : (
        <Ledger m={q.data} locale={locale} />
      )}
    </div>
  );
}

function Ledger({ m, locale }: { m: BazarMonthView; locale: Locale }) {
  const t = useTranslations('boarding.bazar.print');
  const labels = useBazarLabels();
  const live = m.entries.filter((e) => e.status === 'ACTIVE');
  const byDay = new Map<string, BazarEntryView[]>();
  for (const e of live) byDay.set(e.spentOn, [...(byDay.get(e.spentOn) ?? []), e]);
  const dayTotals = new Map(m.days.map((d) => [d.date, d.totalPaisa]));
  const head = (locale === 'bn' ? m.header.headTitleBn : m.header.headTitleEn) ?? t('head');
  const money = (paisa: number) => formatTaka(paisa, locale);

  return (
    <article
      className="bazar-print print-area bg-card rounded-card flex flex-col gap-4 border p-4 shadow-xs sm:p-6 print:rounded-none print:border-0 print:p-0 print:shadow-none"
      data-testid="bazar-print-page"
    >
      <Header m={m} locale={locale} title={t('title')} monthLabel={t('month')} />

      {live.length === 0 ? (
        <p className="text-center text-sm">{t('empty')}</p>
      ) : (
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full min-w-[40rem] border-collapse text-sm print:min-w-0">
            <thead>
              <tr className="border-b-2 border-current text-start">
                <th className="px-2 py-1 text-start font-semibold">{t('date')}</th>
                <th className="px-2 py-1 text-start font-semibold">{t('items')}</th>
                <th className="px-2 py-1 text-start font-semibold">{t('category')}</th>
                <th className="px-2 py-1 text-start font-semibold">{t('buyer')}</th>
                <th className="px-2 py-1 text-start font-semibold">{t('method')}</th>
                <th className="px-2 py-1 text-end font-semibold">{t('amount')}</th>
              </tr>
            </thead>
            {[...byDay.entries()].map(([date, entries]) => (
              <tbody key={date} className="bazar-print-keep" data-testid="bazar-print-day">
                {entries.map((e, i) => (
                  <tr key={e.id} className="border-b align-top">
                    <td className="px-2 py-1 whitespace-nowrap">
                      {i === 0 ? formatDate(date, locale) : ''}
                    </td>
                    <td className="px-2 py-1 break-words">
                      {e.items}
                      {e.shopName && (
                        <span className="text-muted-foreground print:text-black">
                          {' '}
                          ({e.shopName})
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1">{labels.category(e.category)}</td>
                    <td className="px-2 py-1">{bazarPersonName(e.buyer, locale)}</td>
                    <td className="px-2 py-1" data-testid="bazar-print-method">
                      {labels.method(e.method)}
                      {e.reference && (
                        <span className="text-muted-foreground block text-xs break-all print:text-black">
                          {e.reference}
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1 text-end tabular-nums">{money(e.amountPaisa)}</td>
                  </tr>
                ))}
                <tr className="border-b-2">
                  <td colSpan={5} className="px-2 py-1 text-end font-medium">
                    {t('dayTotal')}
                  </td>
                  <td className="px-2 py-1 text-end font-medium tabular-nums">
                    {money(dayTotals.get(date) ?? 0)}
                  </td>
                </tr>
              </tbody>
            ))}
            <tfoot>
              <tr className="border-t-2 border-current">
                <td colSpan={5} className="px-2 py-2 text-end font-semibold">
                  {t('grandTotal')}
                </td>
                <td
                  className="px-2 py-2 text-end font-semibold tabular-nums"
                  data-testid="bazar-print-total"
                >
                  {money(m.totals.totalPaisa)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <section className="bazar-print-keep flex flex-col gap-2" aria-labelledby="bp-categories">
        <h2 id="bp-categories" className="font-semibold">
          {t('byCategory')}
        </h2>
        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm sm:max-w-md">
          {m.totals.byCategory.map((c) => (
            <Fragment key={c.category}>
              <dt>{labels.category(c.category)}</dt>
              <dd className="text-end tabular-nums">{money(c.totalPaisa)}</dd>
            </Fragment>
          ))}
          <dt className="border-t border-current pt-1 font-semibold">{t('grandTotal')}</dt>
          <dd className="border-t border-current pt-1 text-end font-semibold tabular-nums">
            {money(m.totals.totalPaisa)}
          </dd>
        </dl>
        {m.totals.voidCount > 0 && (
          <p className="text-sm" data-testid="bazar-print-void-note">
            {t('voidNote', {
              count: formatCount(m.totals.voidCount, locale),
              n: m.totals.voidCount,
            })}
          </p>
        )}
      </section>

      <div className="bazar-print-keep mt-10 grid grid-cols-3 gap-8 text-sm">
        {[t('preparedBy'), t('accountant'), head].map((role) => (
          <div
            key={role}
            className="flex flex-col items-center gap-0.5 border-t border-current pt-1 text-center"
            data-testid="bazar-print-signature"
          >
            <span className="font-medium">{role}</span>
            <span className="text-muted-foreground text-xs print:text-black">{t('signature')}</span>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-end text-xs print:text-black">
        {t('printedOn', { date: formatDate(m.today, locale) })}
      </p>
    </article>
  );
}

/** The institute as the documents print it: logo, name, address and phone, then the title. */
function Header({
  m,
  locale,
  title,
  monthLabel,
}: {
  m: BazarMonthView;
  locale: Locale;
  title: string;
  monthLabel: string;
}) {
  const h = m.header;
  const logo = useAuthedImage(h.logoFileId ? '/institute/profile/logo' : null, h.logoFileId);
  const name = (locale === 'bn' ? (h.nameBn ?? h.nameEn) : (h.nameEn ?? h.nameBn)) ?? h.name;
  const address = locale === 'bn' ? (h.addressBn ?? h.addressEn) : (h.addressEn ?? h.addressBn);
  const contact = [address, h.phone ? formatBdPhone(h.phone) : null].filter(Boolean).join(' · ');
  return (
    <header className="flex flex-col items-center gap-1 text-center">
      <div className="flex items-center justify-center gap-3">
        {logo && (
          // eslint-disable-next-line @next/next/no-img-element -- a blob URL of the logo
          <img src={logo} alt="" className="size-14 object-contain" />
        )}
        <div className="flex flex-col items-center">
          <p className="text-xl font-semibold" data-testid="bazar-print-institute">
            {name}
          </p>
          {contact && <p className="text-muted-foreground text-xs print:text-black">{contact}</p>}
        </div>
      </div>
      <h1 className="text-lg font-semibold">{title}</h1>
      <p className="text-sm">
        <span className="text-muted-foreground print:text-black">{monthLabel}: </span>
        <span className="font-medium" data-testid="bazar-print-month">
          {formatMonth(m.month, locale)}
        </span>
      </p>
    </header>
  );
}
