'use client';

import {
  addDays,
  formatCount,
  formatDate,
  type HifzDay,
  type HifzHalaqasResponse,
  type IsoDate,
} from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import {
  BookMarkedIcon,
  CalendarRangeIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudOffIcon,
  LayoutListIcon,
  PrinterIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel } from '@/lib/hooks';
import { dayIsOver } from '@/lib/hifz/day-query';
import { useHifzDayController, useHifzDayQuery } from '@/lib/hifz/use-hifz-day';
import { displayName } from '@/lib/names';
import { HifzLoadError } from './text';
import { StudentCard } from './student-card';

/**
 * GET /hifz/halaqas: the caller's halaqas (teachers) or all (OWNER/ADMIN), and the server's today.
 * `watchToday`: asked again when the phone comes back to the tab and every 5 minutes, so a day
 * left open overnight notices the new day.
 */
export function useHalaqas(opts: { watchToday?: boolean } = {}) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['hifz-halaqas', session?.tenant?.id],
    queryFn: () => client.api<HifzHalaqasResponse>('/hifz/halaqas'),
    ...(opts.watchToday
      ? { refetchOnWindowFocus: 'always' as const, refetchInterval: 5 * 60_000 }
      : {}),
  });
}

const dayHref = (sectionId: string, date?: IsoDate) =>
  `/hifz?section=${sectionId}${date ? `&date=${date}` : ''}`;

/** The halaqas to choose from (a teacher with one goes straight to it). */
export function HalaqaPicker({ isAdmin }: { isAdmin: boolean }) {
  const t = useTranslations('hifz.entry');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const q = useHalaqas();
  if (q.isPending) return <Skeleton className="h-32" />;
  if (q.isError) return <HifzLoadError onRetry={() => void q.refetch()} />;
  const f = (n: number) => formatCount(n, locale);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t('pickTitle')}</h2>
        {isAdmin && (
          <Link
            href="/hifz/overview"
            className="text-primary-ink inline-flex min-h-11 items-center gap-1 text-sm font-medium"
          >
            <LayoutListIcon aria-hidden className="size-4" />
            {t('overviewLink')}
          </Link>
        )}
      </div>
      {q.data.halaqas.length === 0 ? (
        <div
          className="bg-card rounded-card flex flex-col items-center gap-2 border px-6 py-10 text-center"
          data-testid="hifz-no-halaqas"
        >
          <span className="bg-primary-soft text-primary-ink flex size-12 items-center justify-center rounded-xl">
            <BookMarkedIcon aria-hidden className="size-6" />
          </span>
          <p className="font-medium">{t('noHalaqas')}</p>
          <p className="text-muted-foreground max-w-md text-sm">
            {t('noHalaqasHint', {
              classLevel: label('class_level', 'Class', { inText: true }),
              section: label('section', 'Section', { inText: true }),
            })}
          </p>
        </div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2" data-testid="hifz-halaqas">
          {q.data.halaqas.map((h) => (
            <li key={h.section.id}>
              <Link
                href={dayHref(h.section.id)}
                data-slot="card"
                className="bg-card rounded-card shadow-card hover:shadow-card-hover flex min-h-16 items-center gap-3 border p-4"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-semibold">
                    {displayName(h.section.classLevel.nameBn, h.section.classLevel.nameEn, locale)},{' '}
                    {h.section.name}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {t('students', { count: f(h.studentCount) })} ·{' '}
                    {t('heardToday', { heard: f(h.heardToday.SABAQ), total: f(h.studentCount) })}
                  </span>
                </span>
                <ChevronRightIcon aria-hidden className="size-5 shrink-0 rtl:rotate-180" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One halaqa's day: a card per student, by roll. */
export function DayView({
  sectionId,
  date,
  showBack,
}: {
  sectionId: string;
  date?: IsoDate;
  showBack: boolean;
}) {
  const q = useHifzDayQuery(sectionId, date);
  const todayView = date === undefined;
  const halaqas = useHalaqas({ watchToday: todayView });
  const over =
    q.data !== undefined &&
    dayIsOver({ shownDate: q.data.date, serverToday: halaqas.data?.today, todayView });
  const { refetch } = q;
  // A new day began while the screen was open: load it (the new date remounts the day below).
  useEffect(() => {
    if (over) void refetch();
  }, [over, refetch]);
  if (q.isError) return <HifzLoadError onRetry={() => void q.refetch()} />;
  // Never start from a snapshot in the cache (a lesson heard or voided since): wait for this
  // visit's own load (review round 1 of #53).
  if (q.isPending || !q.isFetchedAfterMount) return <Skeleton className="h-64" />;
  return (
    <Day key={`${q.data.section.id}:${q.data.date}`} day={q.data} showBack={showBack} over={over} />
  );
}

function Day({ day, showBack, over }: { day: HifzDay; showBack: boolean; over: boolean }) {
  const t = useTranslations('hifz.entry');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const halaqa = `${displayName(day.section.classLevel.nameBn, day.section.classLevel.nameEn, locale)}, ${day.section.name}`;
  const { controller, unsent } = useHifzDayController(day, halaqa);
  const prev = addDays(day.date, -1);
  const next = addDays(day.date, 1);
  return (
    <div className="flex flex-col gap-4" data-testid="hifz-day">
      {showBack && (
        <Link
          href="/hifz"
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
        >
          <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
          {t('allHalaqas')}
        </Link>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">
          {tCommon('title')} · {halaqa}
        </h2>
        <nav className="flex items-center gap-1" aria-label={t('dateLabel')}>
          <Link
            href={dayHref(day.section.id, prev)}
            className="hover:bg-muted inline-flex size-11 items-center justify-center rounded-md border"
            aria-label={formatDate(prev, locale)}
          >
            <ChevronLeftIcon aria-hidden className="size-5 rtl:rotate-180" />
          </Link>
          <span className="min-w-28 px-2 text-center text-sm font-medium" data-testid="hifz-date">
            {day.date === day.today ? t('today') : formatDate(day.date, locale)}
          </span>
          {next <= day.today ? (
            <Link
              href={next === day.today ? dayHref(day.section.id) : dayHref(day.section.id, next)}
              className="hover:bg-muted inline-flex size-11 items-center justify-center rounded-md border"
              aria-label={formatDate(next, locale)}
            >
              <ChevronRightIcon aria-hidden className="size-5 rtl:rotate-180" />
            </Link>
          ) : (
            <span className="size-11" aria-hidden />
          )}
        </nav>
      </div>
      {/* The register (build program item 5): the week's shabina and the paper forms. */}
      <div className="flex flex-wrap gap-2">
        <ButtonLink
          href={`/hifz/week?section=${day.section.id}${day.date === day.today ? '' : `&weekOf=${day.date}`}`}
          variant="outline"
          size="sm"
          className="min-h-11"
          data-testid="hifz-week-link"
        >
          <CalendarRangeIcon aria-hidden />
          {t('weekLink')}
        </ButtonLink>
        <ButtonLink
          href={`/hifz/print/day?section=${day.section.id}&date=${day.date}`}
          variant="outline"
          size="sm"
          className="min-h-11"
        >
          <PrinterIcon aria-hidden />
          {t('printDay')}
        </ButtonLink>
        <ButtonLink
          href={`/hifz/print/week?section=${day.section.id}&weekOf=${day.date}`}
          variant="outline"
          size="sm"
          className="min-h-11"
        >
          <PrinterIcon aria-hidden />
          {t('printWeek')}
        </ButtonLink>
      </div>
      {day.blockedReason && (
        <p className="bg-warning-soft rounded-xl px-4 py-3 text-sm" role="status">
          {t(`blocked.${day.blockedReason}`)}
        </p>
      )}
      {unsent > 0 && (
        <p
          className="border-warning/40 bg-warning-soft flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium"
          data-testid="hifz-unsent"
          role="status"
        >
          <CloudOffIcon aria-hidden className="text-warning size-5 shrink-0" />
          {t('unsent', { count: formatCount(unsent, locale) })}
        </p>
      )}
      {day.students.length === 0 ? (
        <p className="bg-card rounded-card border px-6 py-10 text-center">{t('emptyHalaqa')}</p>
      ) : (
        <ul className="grid gap-4 lg:grid-cols-2" data-testid="hifz-students">
          {day.students.map((s) => (
            <StudentCard
              key={s.id}
              student={s}
              controller={controller}
              canWrite={day.canWrite && !over}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
