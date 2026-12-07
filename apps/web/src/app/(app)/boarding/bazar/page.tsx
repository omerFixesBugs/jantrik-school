'use client';

import { useQuery } from '@tanstack/react-query';
import { formatCount, formatTaka, type BazarDayView } from '@jantrik/shared';
import {
  CalendarRangeIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PlusIcon,
  ShoppingBasketIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense } from 'react';
import {
  EntryCard,
  useBazarDate,
  useBazarError,
  useBazarLabels,
} from '@/components/boarding/bazar-kit';
import { BoardingTabs } from '@/components/boarding/kit';
import { EmptyState, LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { bazarKeys, dayNeighbours } from '@/lib/bazar';

export default function BazarDayPage() {
  return (
    <PageGate page="boarding">
      <div className="flex flex-col gap-(--section-gap)">
        <BoardingTabs />
        <Suspense fallback={<Skeleton className="h-96 w-full" />}>
          <Day />
        </Suspense>
      </div>
    </PageGate>
  );
}

/**
 * The day's bazar (build program item 8, phone first): the day's total, its categories, and every
 * entry, a voided one marked with its reason. ‹ and › walk the days of the window.
 */
function Day() {
  const t = useTranslations('boarding.bazar.day');
  const tCommon = useTranslations('boarding.bazar.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useBazarError();
  const labels = useBazarLabels();
  const dateText = useBazarDate();
  const params = useSearchParams();
  const asked = params.get('date') ?? '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : '';
  const day = useQuery({
    queryKey: bazarKeys.day(session?.tenant?.id, date),
    queryFn: () => client.api<BazarDayView>(`/boarding/bazar/day${date ? `?date=${date}` : ''}`),
  });

  if (day.isPending) return <Skeleton className="h-96 w-full" />;
  if (day.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(day.error)}`}
        onRetry={() => void day.refetch()}
      />
    );
  }
  const v = day.data;
  const { prev, next } = dayNeighbours(v);
  const used = v.totals.byCategory.filter((c) => c.count > 0);
  const inWindow = v.date >= v.window.from && v.date <= v.today;

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="bazar-day">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground text-sm">{t('subtitle')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink
            href={`/boarding/bazar/month?month=${v.date.slice(0, 7)}`}
            variant="outline"
            className="min-h-11"
            data-testid="bazar-open-month"
          >
            <CalendarRangeIcon aria-hidden />
            {tCommon('month')}
          </ButtonLink>
          {inWindow && (
            <ButtonLink
              href={`/boarding/bazar/new?date=${v.date}`}
              className="min-h-11"
              data-testid="bazar-new"
            >
              <PlusIcon aria-hidden />
              {tCommon('newEntry')}
            </ButtonLink>
          )}
        </div>
      </div>

      <nav className="flex items-center justify-between gap-2" aria-label={t('date')}>
        {prev ? (
          <Link
            href={`/boarding/bazar?date=${prev}`}
            className="hover:bg-muted inline-flex size-11 shrink-0 items-center justify-center rounded-md border"
            aria-label={tCommon('prevDay')}
            data-testid="bazar-prev-day"
          >
            <ChevronLeftIcon aria-hidden className="size-5 rtl:rotate-180" />
          </Link>
        ) : (
          <span className="size-11 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 text-center font-medium" data-testid="bazar-date">
          {dateText(v.date)}
        </span>
        {next ? (
          <Link
            href={`/boarding/bazar?date=${next}`}
            className="hover:bg-muted inline-flex size-11 shrink-0 items-center justify-center rounded-md border"
            aria-label={tCommon('nextDay')}
            data-testid="bazar-next-day"
          >
            <ChevronRightIcon aria-hidden className="size-5 rtl:rotate-180" />
          </Link>
        ) : (
          <span className="size-11 shrink-0" aria-hidden />
        )}
      </nav>

      <section
        className="bg-card rounded-card flex flex-col gap-3 border p-4"
        aria-label={tCommon('total')}
        data-testid="bazar-day-total"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-muted-foreground text-sm">{tCommon('total')}</span>
          <span className="text-3xl font-semibold tabular-nums" data-testid="bazar-total">
            {formatTaka(v.totals.totalPaisa, locale)}
          </span>
        </div>
        <p className="text-muted-foreground text-sm">
          {tCommon('entries', { count: formatCount(v.totals.count, locale), n: v.totals.count })}
          {v.totals.voidCount > 0 &&
            ` · ${tCommon('voidCount', {
              count: formatCount(v.totals.voidCount, locale),
              n: v.totals.voidCount,
            })}`}
        </p>
        {used.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {used.map((c) => (
              <li
                key={c.category}
                className="bg-muted/50 rounded-full border px-3 py-1 text-sm"
                data-testid="bazar-day-category"
              >
                {labels.category(c.category)}:{' '}
                <span className="font-medium tabular-nums">{formatTaka(c.totalPaisa, locale)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {v.entries.length === 0 ? (
        <EmptyState
          icon={ShoppingBasketIcon}
          title={t('empty')}
          text={inWindow ? t('emptyHint') : undefined}
          testId="bazar-day-empty"
        />
      ) : (
        <ul className="flex flex-col gap-2" data-testid="bazar-entries">
          {v.entries.map((e) => (
            <EntryCard key={e.id} entry={e} />
          ))}
        </ul>
      )}
    </div>
  );
}
