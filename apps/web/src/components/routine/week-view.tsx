'use client';

import {
  routineSlotKey,
  type RoutineCellView,
  type RoutineWeek,
  type RoutineWeekKind,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type KeyboardEvent } from 'react';
import { Pill } from '@/components/kit/pill';
import type { Locale } from '@/i18n/config';
import { useMediaQuery } from '@/lib/media';
import { displayName } from '@/lib/names';
import { cellsBySlot, initialDay, routineColumns, type RoutineColumn } from '@/lib/routine/week';
import { cn } from '@/lib/utils';
import { personName, useDayNames, usePeriodWords, useSectionText } from './text';

// A week of the routine (build program item 9): from 768 px a table (a row per day, Saturday
// first, today marked; a column per period, breaks narrow); on a phone the days as tabs over the
// chosen day's periods. Only `routine.common` texts: the guardian's page uses it too.

/** The days as tabs (a radio group: one tab stop, the arrow keys move), today marked. */
export function DayTabs({
  days,
  value,
  onChange,
  today,
  label,
  testId,
}: {
  days: readonly number[];
  value: number;
  onChange: (day: number) => void;
  today: number | null;
  label: string;
  testId?: string;
}) {
  const t = useTranslations('routine.common');
  const { short, long } = useDayNames();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.max(0, days.indexOf(value));
  const onKey = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const moves: Record<string, number> = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      Home: 0,
      End: days.length - 1,
    };
    if (!(e.key in moves)) return;
    e.preventDefault();
    const next = (moves[e.key]! + days.length) % days.length;
    onChange(days[next]!);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKey}
      data-testid={testId}
      className="bg-muted grid auto-cols-fr grid-flow-col gap-1 rounded-xl p-1"
    >
      {days.map((d, i) => {
        const checked = d === value;
        return (
          <button
            key={d}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={d === today ? `${long(d)}, ${t('today')}` : long(d)}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(d)}
            data-testid={`routine-day-${d}`}
            className={cn(
              'focus-visible:ring-ring flex min-h-11 min-w-0 flex-col items-center justify-center rounded-lg px-1 text-sm leading-tight font-medium outline-none focus-visible:ring-2',
              checked
                ? 'bg-card text-foreground ring-input font-semibold shadow-sm ring-1'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span aria-hidden>{short(d)}</span>
            {d === today && (
              <span aria-hidden className="text-primary-ink text-[0.7rem] font-semibold">
                {t('today')}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** What a cell says: the subject (or the note), then who or where, by the week's kind. */
function CellText({
  cell,
  kind,
  compact = false,
}: {
  cell: RoutineCellView;
  kind: RoutineWeekKind;
  compact?: boolean;
}) {
  const t = useTranslations('routine.common');
  const locale = useLocale() as Locale;
  const sectionText = useSectionText();
  const subject = cell.subject
    ? displayName(cell.subject.nameBn, cell.subject.nameEn, locale)
    : null;
  const teacher = cell.teacher
    ? `${personName(cell.teacher, locale)}${cell.teacher.active ? '' : ` (${t('former')})`}`
    : null;
  const lines = (
    kind === 'section'
      ? [teacher, cell.room?.name]
      : kind === 'room'
        ? [sectionText(cell.section), teacher]
        : kind === 'master'
          ? [teacher]
          : [sectionText(cell.section), cell.room?.name]
  ).filter((x): x is string => !!x);
  return (
    <div className="flex min-w-0 flex-col" data-testid="routine-cell-text">
      <span className="font-medium">
        {subject ?? cell.note}
        {cell.subject?.nameAr && !compact && (
          <span lang="ar" dir="rtl" className="text-muted-foreground ms-1 text-xs font-normal">
            {cell.subject.nameAr}
          </span>
        )}
      </span>
      {subject && cell.note && <span className="text-muted-foreground text-xs">{cell.note}</span>}
      {lines.map((l) => (
        <span key={l} className="text-muted-foreground text-xs">
          {l}
        </span>
      ))}
    </div>
  );
}

function ColumnHead({ column }: { column: RoutineColumn }) {
  const { ordinal, time } = usePeriodWords();
  const p = column.period;
  return (
    <>
      <span className="block font-semibold">{ordinal(column.ordinal, p.label)}</span>
      <span className="text-muted-foreground block text-xs font-normal whitespace-nowrap">
        {time(p.startTime, p.endTime)}
      </span>
    </>
  );
}

/** The week as a table: a row per day, a column per period. */
export function WeekTable({
  week,
  kind,
  className,
}: {
  week: RoutineWeek;
  kind: RoutineWeekKind;
  className?: string;
}) {
  const t = useTranslations('routine.common');
  const { long } = useDayNames();
  const columns = routineColumns(week.periods);
  const slots = cellsBySlot(week.cells);
  return (
    <div className={cn('bg-card rounded-card overflow-x-auto border', className)}>
      <table className="w-full border-collapse text-sm" data-testid="routine-week-table">
        <caption className="sr-only">{t('weekCaption')}</caption>
        <thead>
          <tr className="border-b">
            <th scope="col" className="px-3 py-2 text-start font-medium">
              {t('day')}
            </th>
            {columns.map((c) => (
              <th
                key={c.period.id}
                scope="col"
                className={cn(
                  'px-2 py-2 text-start align-top',
                  c.ordinal === null && 'bg-muted/60 w-14 text-center',
                )}
              >
                <ColumnHead column={c} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {week.days.map((d) => {
            const today = d === week.todayWeekday;
            const working = week.workingDays.includes(d);
            return (
              <tr
                key={d}
                className={cn('border-b last:border-b-0', today && 'bg-primary-soft/40')}
                aria-current={today ? 'date' : undefined}
                data-testid={`routine-row-${d}`}
              >
                <th scope="row" className="px-3 py-2 text-start align-top font-semibold">
                  <span className="block">{long(d)}</span>
                  {today && <Pill tone="accent">{t('today')}</Pill>}
                  {!working && <Pill tone="warning">{t('offDay')}</Pill>}
                </th>
                {columns.map((c) => {
                  const cells = slots.get(routineSlotKey(d, c.period.id)) ?? [];
                  return (
                    <td
                      key={c.period.id}
                      className={cn(
                        'min-w-28 px-2 py-2 align-top',
                        c.ordinal === null && 'bg-muted/60 min-w-0',
                      )}
                    >
                      <div className="flex flex-col gap-2">
                        {cells.map((cell) => (
                          <CellText key={cell.section.id} cell={cell} kind={kind} />
                        ))}
                      </div>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** One day's periods as a list (a phone's week, the guardian's page). */
export function DayList({
  week,
  kind,
  day,
}: {
  week: RoutineWeek;
  kind: RoutineWeekKind;
  day: number;
}) {
  const t = useTranslations('routine.common');
  const { ordinal, time } = usePeriodWords();
  const slots = cellsBySlot(week.cells);
  const columns = routineColumns(week.periods);
  const off = !week.workingDays.includes(day);
  return (
    <ol className="bg-card rounded-card divide-y border" data-testid="routine-day-list">
      {off && <li className="text-warning px-4 py-2.5 text-sm font-medium">{t('offDayCells')}</li>}
      {columns.map((c) => {
        const cells = slots.get(routineSlotKey(day, c.period.id)) ?? [];
        if (c.ordinal === null) {
          return (
            <li
              key={c.period.id}
              className="bg-muted/50 text-muted-foreground flex min-h-11 items-center gap-3 px-4 py-2 text-sm"
            >
              <span className="w-24 shrink-0">{ordinal(null, c.period.label)}</span>
              <span>{time(c.period.startTime, c.period.endTime)}</span>
            </li>
          );
        }
        return (
          <li
            key={c.period.id}
            className="flex min-h-11 items-start gap-3 px-4 py-2.5"
            data-testid="routine-day-row"
          >
            <div className="flex w-24 shrink-0 flex-col">
              <span className="font-semibold">{ordinal(c.ordinal, null)}</span>
              <span className="text-muted-foreground text-xs">
                {time(c.period.startTime, c.period.endTime)}
              </span>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              {cells.length === 0 ? (
                <span className="text-muted-foreground">{t('free')}</span>
              ) : (
                cells.map((cell) => <CellText key={cell.section.id} cell={cell} kind={kind} />)
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** The week: a table from 768 px, else today's day (or the first) as a list under the day tabs. */
export function WeekView({ week, kind }: { week: RoutineWeek; kind: RoutineWeekKind }) {
  const t = useTranslations('routine.common');
  const wide = useMediaQuery('(min-width: 768px)');
  const [day, setDay] = useState<number | null>(() => initialDay(week));
  const shown = day !== null && week.days.includes(day) ? day : initialDay(week);
  if (week.days.length === 0 || shown === null) {
    return <p className="text-muted-foreground">{t('noDays')}</p>;
  }
  if (wide) return <WeekTable week={week} kind={kind} />;
  return (
    <div className="flex flex-col gap-3" data-testid="routine-week-phone">
      <DayTabs
        days={week.days}
        value={shown}
        onChange={setDay}
        today={week.todayWeekday}
        label={t('day')}
        testId="routine-day-tabs"
      />
      <DayList week={week} kind={kind} day={shown} />
    </div>
  );
}

/** The master routine: one day at a time, a row per section, a column per period. */
export function MasterView({ week }: { week: RoutineWeek }) {
  const t = useTranslations('routine.common');
  const locale = useLocale() as Locale;
  const sectionText = useSectionText();
  const [day, setDay] = useState<number | null>(() => initialDay(week));
  const shown = day !== null && week.days.includes(day) ? day : initialDay(week);
  if (shown === null) return <p className="text-muted-foreground">{t('noDays')}</p>;
  const columns = routineColumns(week.periods);
  const slots = cellsBySlot(week.cells.filter((c) => c.weekday === shown));
  const shiftName = (id: string | null) => {
    const s = week.shifts.find((x) => x.id === id);
    return s ? displayName(s.nameBn, s.nameEn, locale) : null;
  };
  // Grouped by shift when the institute has shifts (the sections are in class order already).
  const groups = week.shifts.length
    ? [...week.shifts.map((s) => s.id), null]
        .map((id) => ({ id, sections: week.sections.filter((s) => s.shiftId === id) }))
        .filter((g) => g.sections.length > 0)
    : [{ id: null, sections: week.sections }];
  return (
    <div className="flex flex-col gap-3" data-testid="routine-master">
      <DayTabs
        days={week.days}
        value={shown}
        onChange={setDay}
        today={week.todayWeekday}
        label={t('day')}
        testId="routine-master-days"
      />
      <div className="bg-card rounded-card overflow-x-auto border">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{t('weekCaption')}</caption>
          <thead>
            <tr className="border-b">
              <th scope="col" className="px-3 py-2 text-start font-medium">
                {t('sectionColumn')}
              </th>
              {columns.map((c) => (
                <th
                  key={c.period.id}
                  scope="col"
                  className={cn(
                    'px-2 py-2 text-start align-top',
                    c.ordinal === null && 'bg-muted/60 w-14 text-center',
                  )}
                >
                  <ColumnHead column={c} />
                </th>
              ))}
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.id ?? 'none'}>
              {week.shifts.length > 0 && (
                <tr className="bg-muted/40 border-b">
                  <th
                    scope="rowgroup"
                    colSpan={columns.length + 1}
                    className="px-3 py-1.5 text-start text-xs font-semibold"
                  >
                    {shiftName(g.id) ?? t('noShift')}
                  </th>
                </tr>
              )}
              {g.sections.map((s) => (
                <tr key={s.id} className="border-b last:border-b-0">
                  <th scope="row" className="px-3 py-2 text-start align-top font-semibold">
                    {sectionText(s)}
                  </th>
                  {columns.map((c) => {
                    const cell = (slots.get(routineSlotKey(shown, c.period.id)) ?? []).find(
                      (x) => x.section.id === s.id,
                    );
                    return (
                      <td
                        key={c.period.id}
                        className={cn(
                          'min-w-28 px-2 py-2 align-top',
                          c.ordinal === null && 'bg-muted/60 min-w-0',
                        )}
                      >
                        {cell && <CellText cell={cell} kind="master" compact />}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  );
}
