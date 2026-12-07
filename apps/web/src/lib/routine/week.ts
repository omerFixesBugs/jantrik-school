import {
  classPeriodOrdinals,
  routineSlotKey,
  type RoutineCellView,
  type RoutinePeriodView,
  type RoutineSectionRef,
  type RoutineWeek,
  type RoutineWeekKind,
  type UiLocale,
} from '@jantrik/shared';

// The routine's week as the screens lay it out (build program item 9): the columns, the cells by
// day and period, the day a phone opens on, and the print and CSV links.

/** A column of the week: a period, and its number when it is a class (breaks have none). */
export interface RoutineColumn {
  period: RoutinePeriodView;
  ordinal: number | null;
}

export function routineColumns(periods: readonly RoutinePeriodView[]): RoutineColumn[] {
  const ordinals = classPeriodOrdinals(periods);
  return periods.map((period) => ({ period, ordinal: ordinals.get(period.id) ?? null }));
}

/** The cells by day and period (several in the master routine: one per section). */
export function cellsBySlot(cells: readonly RoutineCellView[]): Map<string, RoutineCellView[]> {
  const out = new Map<string, RoutineCellView[]>();
  for (const c of cells) {
    const key = routineSlotKey(c.weekday, c.periodId);
    out.set(key, [...(out.get(key) ?? []), c]);
  }
  return out;
}

/** The day a phone opens on: today when the week shows it, else the first day. */
export function initialDay(week: Pick<RoutineWeek, 'days' | 'todayWeekday'>): number | null {
  if (week.days.includes(week.todayWeekday)) return week.todayWeekday;
  return week.days[0] ?? null;
}

/** One day's classes in time order, with their columns (breaks left out unless they have cells). */
export function dayCells(
  week: Pick<RoutineWeek, 'periods' | 'cells'>,
  weekday: number,
): { column: RoutineColumn; cells: RoutineCellView[] }[] {
  const slots = cellsBySlot(week.cells);
  return routineColumns(week.periods)
    .map((column) => ({
      column,
      cells: slots.get(routineSlotKey(weekday, column.period.id)) ?? [],
    }))
    .filter((x) => x.cells.length > 0 || x.column.period.kind === 'CLASS');
}

/**
 * Today's classes of a week ("my week" on the dashboard, a child's card): none on an off day or a
 * holiday, and none from a routine not in force today. Without a date the API answers with the
 * version in force, else the next, else the last; one still to come or already over is not today.
 */
export function todayClasses(
  week: Pick<RoutineWeek, 'periods' | 'cells' | 'todayWeekday' | 'todayOff' | 'version'>,
): { column: RoutineColumn; cells: RoutineCellView[] }[] {
  if (week.todayOff || week.version?.state !== 'CURRENT') return [];
  return dayCells(week, week.todayWeekday).filter((x) => x.cells.length > 0);
}

/** "৬ষ্ঠ শ্রেণি, ক" (the class in the UI's language, the section's name). */
export function sectionText(s: RoutineSectionRef, locale: UiLocale): string {
  const cls = locale === 'bn' ? s.classLevel.nameBn || s.classLevel.nameEn : s.classLevel.nameEn;
  return `${cls}, ${s.name}`;
}

export interface WeekTarget {
  kind: RoutineWeekKind;
  /** The section, teacher or room (none for the master routine and "my week"). */
  id?: string | null;
  versionId?: string | null;
}

const targetParams = (t: WeekTarget): Record<string, string> => ({
  kind: t.kind,
  ...(t.id ? { id: t.id } : {}),
  ...(t.versionId ? { versionId: t.versionId } : {}),
});

/** The API path of a week (the screen's query). */
export function weekPath(t: WeekTarget, date?: string | null): string {
  const q = new URLSearchParams({
    ...(t.versionId ? { versionId: t.versionId } : {}),
    ...(date ? { date } : {}),
  }).toString();
  const base =
    t.kind === 'section'
      ? `/routine/sections/${t.id}/week`
      : t.kind === 'teacher'
        ? `/routine/teachers/${t.id}/week`
        : t.kind === 'room'
          ? `/routine/rooms/${t.id}/week`
          : t.kind === 'master'
            ? '/routine/master'
            : '/routine/my-week';
  return q ? `${base}?${q}` : base;
}

/** The week's CSV (the API answers with a file). */
export const routineCsvPath = (t: WeekTarget, locale: UiLocale): string =>
  `/routine/csv?${new URLSearchParams({ ...targetParams(t), locale })}`;

/** The week's printed page. */
export const routinePrintHref = (t: WeekTarget): string =>
  `/routine/print?${new URLSearchParams(targetParams(t))}`;
