'use client';

import { useQuery } from '@tanstack/react-query';
import { localDateOf, localTimeOf, type MySectionsResponse } from '@jantrik/shared';
import {
  CalendarClockIcon,
  CheckIcon,
  ChevronRightIcon,
  ClipboardCheckIcon,
  NotebookPenIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { ButtonLink } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { canSee, navItem } from '@/lib/navigation';
import { todayClasses } from '@/lib/routine/week';
import { cn } from '@/lib/utils';
import { CoverLine } from './cover-list';
import { useRoutineWeek } from './queries';
import { personName, usePeriodWords, useSectionText } from './text';

// The dashboard's card (apart from the routine pages, so the dashboard loads only this): a
// teacher's day (workload item 7) from their own week, one request. Nothing on a day without
// classes. Each class leads to its register (with a mark once today's is in) and to the diary for
// today; the class going on now, or else the next one, stands out.

const TIME_ZONE = 'Asia/Dhaka';

// The minute, from the device clock, for the "now" mark only (the day comes from the server: the
// mark shows only when the device's day is the routine's today).
const everyHalfMinute = (onChange: () => void) => {
  const id = setInterval(onChange, 30_000);
  return () => clearInterval(id);
};
const minuteNow = () => Math.floor(Date.now() / 60_000);
const noMinute = () => null;

/** "আজকের ক্লাস": the caller's periods today, in time order, and the way to the whole week. */
export function RoutineTodayCard() {
  const t = useTranslations('routine.dashboard');
  const locale = useLocale() as Locale;
  const period = usePeriodWords();
  const sectionText = useSectionText();
  const { client, session } = useAuth();
  const { data: context } = useMeContext();
  const q = useRoutineWeek({ kind: 'my' });
  const canAttend = !!context && canSee(navItem('attendance'), context);
  const canDiary = !!context && canSee(navItem('diary'), context);
  // Shared with the attendance pages (cached): the sections this teacher takes, today's registers.
  const mine = useQuery({
    queryKey: ['attendance-my-sections', session?.tenant?.id],
    queryFn: () => client.api<MySectionsResponse>('/attendance/my-sections'),
    enabled: canAttend,
  });
  const minute = useSyncExternalStore(everyHalfMinute, minuteNow, noMinute);
  // Nothing while it loads, fails or has no classes today in the routine in force (an institute
  // without a routine, a day off, a routine still to come or over): the dashboard never shows a
  // card that then disappears, and its own cards carry on.
  if (!q.data) return null;
  const today = q.data.today;
  const rows = todayClasses(q.data).flatMap(({ column, cells }) =>
    cells.map((cell) => ({ column, cell })),
  );
  // Today's substitutions (workload item 8): the periods taken for someone away, and this
  // teacher's own periods someone else takes while they are on leave.
  const todayCover = q.data.cover.filter((c) => c.date === today);
  const covering = todayCover.filter((c) => c.role === 'COVERING');
  const coveredBy = (sectionId: string, start: string) =>
    todayCover.find(
      (c) =>
        c.role === 'COVERED' && c.section.id === sectionId && c.startTime === start.slice(0, 5),
    );
  if (rows.length === 0 && covering.length === 0) return null;

  const now = minute === null ? null : new Date(minute * 60_000);
  const clock = now && localDateOf(now, TIME_ZONE) === today ? localTimeOf(now, TIME_ZONE) : null;
  const hhmm = (time: string) => time.slice(0, 5);
  const current = clock
    ? rows.findIndex(
        (r) =>
          hhmm(r.column.period.startTime) <= clock.slice(0, 5) &&
          clock.slice(0, 5) < hhmm(r.column.period.endTime),
      )
    : -1;
  const next =
    clock && current < 0
      ? rows.findIndex((r) => hhmm(r.column.period.startTime) > clock.slice(0, 5))
      : -1;
  const sectionOf = (id: string) => mine.data?.sections.find((s) => s.id === id);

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
        {rows.map(({ column, cell }, index) => {
          const mark = index === current ? 'now' : index === next ? 'next' : null;
          const taking = sectionOf(cell.section.id);
          // A daily register is one a day; per-session registers are picked on the page itself.
          const taken = mine.data?.mode === 'DAILY' && (taking?.sessions.length ?? 0) > 0;
          return (
            <li
              key={`${column.period.id}:${cell.section.id}`}
              className={cn(
                'flex flex-wrap items-center gap-x-3 gap-y-1 py-2',
                mark === 'now' && 'bg-primary/5 -mx-2 rounded-md px-2',
              )}
              data-testid="routine-today-row"
              data-mark={mark ?? undefined}
            >
              <span className="flex w-24 shrink-0 flex-col text-sm">
                <span className="font-semibold">
                  {period.ordinal(column.ordinal, column.period.label)}
                </span>
                <span className="text-muted-foreground font-numeric text-xs">
                  {period.time(column.period.startTime, column.period.endTime)}
                </span>
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">
                    {cell.subject
                      ? displayName(cell.subject.nameBn, cell.subject.nameEn, locale)
                      : cell.note}
                  </span>
                  {mark && (
                    <span
                      className={cn(
                        'shrink-0 rounded-full px-2 text-xs font-medium',
                        mark === 'now'
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {t(mark)}
                    </span>
                  )}
                </span>
                <span className="text-muted-foreground truncate text-sm">
                  {[sectionText(cell.section), cell.room?.name].filter(Boolean).join(' · ')}
                </span>
                {(() => {
                  const by = coveredBy(cell.section.id, column.period.startTime);
                  return by ? (
                    <span className="text-xs" data-testid="routine-today-covered">
                      {t('coveredBy', { name: personName(by.other, locale) })}
                    </span>
                  ) : null;
                })()}
              </span>
              {(taking || canDiary) && (
                <span className="ms-auto flex shrink-0 items-center gap-1">
                  {taking && (
                    <ButtonLink
                      variant={taken ? 'ghost' : 'outline'}
                      size="sm"
                      className="min-h-11"
                      href={`/attendance?section=${cell.section.id}`}
                      data-testid="routine-today-attendance"
                      data-taken={taken || undefined}
                    >
                      {taken ? (
                        <CheckIcon aria-hidden className="text-success" />
                      ) : (
                        <ClipboardCheckIcon aria-hidden />
                      )}
                      {taken ? t('taken') : t('attendance')}
                    </ButtonLink>
                  )}
                  {canDiary && (
                    <ButtonLink
                      variant="ghost"
                      size="sm"
                      className="min-h-11"
                      href={`/diary?${new URLSearchParams({ section: cell.section.id, date: today })}`}
                      data-testid="routine-today-diary"
                    >
                      <NotebookPenIcon aria-hidden />
                      {t('diary')}
                    </ButtonLink>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {covering.length > 0 && (
        <div className="flex flex-col gap-1 border-t pt-3">
          <h3 className="text-sm font-semibold">{t('covering')}</h3>
          <ul className="flex flex-col divide-y">
            {covering.map((c) => (
              <CoverLine key={c.id} cover={c} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
