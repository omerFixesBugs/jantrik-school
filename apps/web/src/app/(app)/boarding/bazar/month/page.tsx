'use client';

import { useQuery } from '@tanstack/react-query';
import { formatCount, formatMonth, formatTaka, type BazarMonthView } from '@jantrik/shared';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  PrinterIcon,
  ShoppingBasketIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import {
  downloadCsv,
  useBazarDate,
  useBazarError,
  useBazarLabels,
} from '@/components/boarding/bazar-kit';
import { BoardingTabs } from '@/components/boarding/kit';
import { EmptyState, LoadError } from '@/components/fees/counter/kit';
import { SectionCard } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { barPercent, bazarKeys, costPerMeal, monthNeighbours } from '@/lib/bazar';

export default function BazarMonthPage() {
  return (
    <PageGate page="boarding">
      <div className="flex flex-col gap-(--section-gap)">
        <BoardingTabs />
        <Suspense fallback={<Skeleton className="h-96 w-full" />}>
          <Month />
        </Suspense>
      </div>
    </PageGate>
  );
}

/**
 * The month's bazar (build program item 8, BZ-12): the total, the kitchen's meals and the cost per
 * meal (BZ-13, information only), by category and by day; a CSV and the printed ledger.
 */
function Month() {
  const t = useTranslations('boarding.bazar.month');
  const tCommon = useTranslations('boarding.bazar.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useBazarError();
  const labels = useBazarLabels();
  const dateText = useBazarDate();
  const params = useSearchParams();
  const asked = params.get('month') ?? '';
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : '';
  const [downloading, setDownloading] = useState(false);
  const q = useQuery({
    queryKey: bazarKeys.month(session?.tenant?.id, month),
    queryFn: () =>
      client.api<BazarMonthView>(`/boarding/bazar/month${month ? `?month=${month}` : ''}`),
  });

  if (q.isPending) return <Skeleton className="h-96 w-full" />;
  if (q.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(q.error)}`}
        onRetry={() => void q.refetch()}
      />
    );
  }
  const m = q.data;
  const { prev, next } = monthNeighbours(m.month, m.today);
  const largest = Math.max(0, ...m.totals.byCategory.map((c) => c.totalPaisa));
  const perMeal = costPerMeal(m.totals.totalPaisa, m.meals?.count);
  const days = m.days.filter((d) => d.count > 0);

  const csv = async () => {
    setDownloading(true);
    try {
      await downloadCsv(
        client,
        `/boarding/bazar/month/csv?month=${m.month}&locale=${locale}`,
        `bazar-${m.month}.csv`,
      );
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="bazar-month">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground max-w-prose text-sm">{tCommon('notInBooks')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => void csv()}
            disabled={downloading}
            data-testid="bazar-csv"
          >
            <DownloadIcon aria-hidden />
            {tCommon('csv')}
          </Button>
          <ButtonLink
            href={`/boarding/bazar/print?month=${m.month}`}
            className="min-h-11"
            data-testid="bazar-open-print"
          >
            <PrinterIcon aria-hidden />
            {tCommon('print')}
          </ButtonLink>
        </div>
      </div>

      <nav className="flex items-center justify-between gap-2" aria-label={t('title')}>
        <Link
          href={`/boarding/bazar/month?month=${prev}`}
          className="hover:bg-muted inline-flex size-11 shrink-0 items-center justify-center rounded-md border"
          aria-label={tCommon('prevMonth')}
        >
          <ChevronLeftIcon aria-hidden className="size-5 rtl:rotate-180" />
        </Link>
        <span className="font-medium" data-testid="bazar-month-label">
          {formatMonth(m.month, locale)}
        </span>
        {next ? (
          <Link
            href={`/boarding/bazar/month?month=${next}`}
            className="hover:bg-muted inline-flex size-11 shrink-0 items-center justify-center rounded-md border"
            aria-label={tCommon('nextMonth')}
          >
            <ChevronRightIcon aria-hidden className="size-5 rtl:rotate-180" />
          </Link>
        ) : (
          <span className="size-11 shrink-0" aria-hidden />
        )}
      </nav>

      <dl className="grid grid-cols-2 gap-(--gap) sm:grid-cols-4">
        <Figure term={tCommon('total')} testId="bazar-month-total">
          {formatTaka(m.totals.totalPaisa, locale)}
        </Figure>
        <Figure term={tCommon('entries', { count: '' }).trim()}>
          {formatCount(m.totals.count, locale)}
        </Figure>
        {m.meals && (
          <Figure term={t('meals')} hint={t('mealsThrough', { date: dateText(m.meals.through) })}>
            {formatCount(m.meals.count, locale)}
          </Figure>
        )}
        {perMeal !== null && (
          <Figure term={t('perMeal')} hint={t('perMealHint')} testId="bazar-per-meal">
            {formatTaka(perMeal, locale)}
          </Figure>
        )}
      </dl>
      {m.totals.voidCount > 0 && (
        <p className="text-muted-foreground text-sm">
          {tCommon('voidCount', { count: formatCount(m.totals.voidCount, locale) })}
        </p>
      )}

      {m.totals.count === 0 && m.totals.voidCount === 0 ? (
        <EmptyState icon={ShoppingBasketIcon} title={t('empty')} testId="bazar-month-empty" />
      ) : (
        <>
          <SectionCard id="bazar-by-category" title={t('byCategory')}>
            <ul className="flex flex-col gap-3">
              {m.totals.byCategory.map((c) => (
                <li
                  key={c.category}
                  className="flex flex-col gap-1"
                  data-testid="bazar-category-row"
                >
                  <span className="flex items-baseline justify-between gap-3 text-sm">
                    <span>{labels.category(c.category)}</span>
                    <span className="font-medium tabular-nums">
                      {formatTaka(c.totalPaisa, locale)}
                    </span>
                  </span>
                  <span className="bg-muted h-2 overflow-hidden rounded-full" aria-hidden>
                    <span
                      className="bg-primary block h-full rounded-full"
                      style={{ width: `${barPercent(c.totalPaisa, largest)}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          </SectionCard>

          <SectionCard id="bazar-by-day" title={t('byDay')}>
            <ul className="divide-y">
              {days.map((d) => (
                <li key={d.date}>
                  <Link
                    href={`/boarding/bazar?date=${d.date}`}
                    className="hover:bg-muted/50 flex min-h-11 items-center justify-between gap-3 px-1 py-2"
                    aria-label={t('openDay', { date: dateText(d.date) })}
                    data-testid="bazar-day-row"
                  >
                    <span>{dateText(d.date)}</span>
                    <span className="flex items-baseline gap-3">
                      <span className="text-muted-foreground text-sm">
                        {tCommon('entries', { count: formatCount(d.count, locale) })}
                      </span>
                      <span className="font-medium tabular-nums">
                        {formatTaka(d.totalPaisa, locale)}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </SectionCard>
        </>
      )}
    </div>
  );
}

function Figure({
  term,
  hint,
  children,
  testId,
}: {
  term: string;
  hint?: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="bg-card rounded-card flex flex-col gap-1 border p-3" data-testid={testId}>
      <dt className="text-muted-foreground text-sm">{term}</dt>
      <dd className="text-xl font-semibold tabular-nums">{children}</dd>
      {hint && <dd className="text-muted-foreground text-xs">{hint}</dd>}
    </div>
  );
}
