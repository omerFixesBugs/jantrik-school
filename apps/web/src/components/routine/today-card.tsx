'use client';

import { CalendarClockIcon, ChevronRightIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { ButtonLink } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { displayName } from '@/lib/names';
import { todayClasses } from '@/lib/routine/week';
import { useRoutineWeek } from './queries';
import { usePeriodWords, useSectionText } from './text';

// The dashboard's card (apart from the routine pages, so the dashboard loads only this): a
// teacher's classes today from their own week, one request. Nothing on a day without classes.

/** "আজকের ক্লাস": the caller's periods today, in time order, and the way to the whole week. */
export function RoutineTodayCard() {
  const t = useTranslations('routine.dashboard');
  const locale = useLocale() as Locale;
  const period = usePeriodWords();
  const sectionText = useSectionText();
  const q = useRoutineWeek({ kind: 'my' });
  // Nothing while it loads, fails or has no classes today in the routine in force (an institute
  // without a routine, a day off, a routine still to come or over): the dashboard never shows a
  // card that then disappears, and its own cards carry on.
  if (!q.data) return null;
  const today = todayClasses(q.data);
  if (today.length === 0) return null;
  return (
    <section
      className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-4 sm:p-5"
      aria-labelledby="routine-today-title"
      data-testid="routine-today"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="routine-today-title" className="flex items-center gap-2 font-semibold">
          <CalendarClockIcon aria-hidden className="text-primary size-5" />
          {t('title')}
        </h2>
        <ButtonLink variant="ghost" size="sm" className="min-h-11" href="/routine">
          {t('open')}
          <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
        </ButtonLink>
      </div>
      <ol className="flex flex-col divide-y">
        {today.map(({ column, cells }) =>
          cells.map((cell) => (
            <li
              key={`${column.period.id}:${cell.section.id}`}
              className="flex items-center gap-3 py-2"
              data-testid="routine-today-row"
            >
              <span className="flex w-24 shrink-0 flex-col text-sm">
                <span className="font-semibold">
                  {period.ordinal(column.ordinal, column.period.label)}
                </span>
                <span className="text-muted-foreground font-numeric text-xs">
                  {period.time(column.period.startTime, column.period.endTime)}
                </span>
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">
                  {cell.subject
                    ? displayName(cell.subject.nameBn, cell.subject.nameEn, locale)
                    : cell.note}
                </span>
                <span className="text-muted-foreground truncate text-sm">
                  {[sectionText(cell.section), cell.room?.name].filter(Boolean).join(' · ')}
                </span>
              </span>
            </li>
          )),
        )}
      </ol>
    </section>
  );
}
