/**
 * Boarding rules (madrasa pack 2b, docs/boarding.md): seats, meal plans, the kitchen count. Pure
 * functions shared by the API, the web app, the seed and the tests. Charges are fee dues: the
 * audience rule lives in fees.ts (`heldOn`, `planStudentDues`).
 */
import type { IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';
import type { DateRange } from './fees.js';

/** The meals a plan may include (MB-5), in the order the kitchen sheet lists them. */
export const MEAL_KINDS = ['BREAKFAST', 'LUNCH', 'DINNER', 'SEHRI', 'IFTAR'] as const;
export type MealKind = (typeof MEAL_KINDS)[number];

/** A room holds at most this many seats (the database CHECK). */
export const MAX_ROOM_CAPACITY = 100;

const SEAT_LABEL = /^[A-Z0-9-]{1,10}$/;

/** A seat label as typed (spaces, lower case, Bangla digits) → `A-12`, or null when invalid. */
export function normalizeSeatLabel(input: string): string | null {
  const label = toAsciiDigits(input).replace(/\s+/g, '').toUpperCase();
  return SEAT_LABEL.test(label) ? label : null;
}

/** An allotment or membership ended the day before it began: removed as a mistake, never held. */
export function isRemovedRange(r: DateRange): boolean {
  return r.to !== null && r.to < r.from;
}

/** Do two ranges share at least one day? A removed range shares none. */
export function rangesOverlap(a: DateRange, b: DateRange): boolean {
  if (isRemovedRange(a) || isRemovedRange(b)) return false;
  return (b.to === null || a.from <= b.to) && (a.to === null || b.from <= a.to);
}

/**
 * The most ranges held on any one day of the window (a room's occupancy against its capacity).
 * The busiest day is always the window's start or a day some range starts on.
 */
export function peakOccupancy(ranges: readonly DateRange[], window: DateRange): number {
  const live = ranges.filter((r) => rangesOverlap(r, window));
  const days = new Set<IsoDate>([window.from]);
  for (const r of live) if (r.from > window.from) days.add(r.from);
  let peak = 0;
  for (const day of days) {
    if (window.to !== null && day > window.to) continue;
    const held = live.filter((r) => r.from <= day && (r.to === null || day <= r.to)).length;
    peak = Math.max(peak, held);
  }
  return peak;
}

export interface KitchenMeal {
  meal: MealKind;
  /** Members of a plan with this meal on the day. */
  members: number;
  /** Of them, marked absent for it. */
  absent: number;
  count: number;
}

/**
 * The kitchen count for a day (MB-16): for each meal some plan includes, the members whose
 * membership holds that day and whose plan has the meal, minus their absences. A member needs no
 * seat (a day student on lunch only eats too: MB-19).
 */
export function kitchenCount(input: {
  date: IsoDate;
  plans: readonly { id: string; meals: readonly MealKind[] }[];
  members: readonly { studentId: string; planId: string; from: IsoDate; to: IsoDate | null }[];
  absences: readonly { studentId: string; meal: MealKind }[];
}): KitchenMeal[] {
  const meals = new Map(input.plans.map((p) => [p.id, new Set(p.meals)]));
  const today = input.members.filter(
    (m) => m.from <= input.date && (m.to === null || input.date <= m.to),
  );
  const offered = MEAL_KINDS.filter((meal) => input.plans.some((p) => p.meals.includes(meal)));
  return offered.map((meal) => {
    const eating = new Set(
      today.filter((m) => meals.get(m.planId)?.has(meal)).map((m) => m.studentId),
    );
    const absent = new Set(
      input.absences
        .filter((a) => a.meal === meal && eating.has(a.studentId))
        .map((a) => a.studentId),
    ).size;
    return { meal, members: eating.size, absent, count: eating.size - absent };
  });
}
