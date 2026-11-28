import { normalizeBdPhone, todayIn, wallClockToUtc, type IsoDate } from '@jantrik/shared';

/** The demo institutes' timezone (provisionTenant's default). */
export const DEMO_TZ = 'Asia/Dhaka';

/** Where demo rows are written and who the institute's staff are (by normalised phone). */
export interface DemoContext {
  tenantId: string;
  userIdByPhone: Map<string, string>;
}

/** A demo staff member's user id, by the phone in docs/demo-accounts.md. */
export function staffUser(ctx: DemoContext, raw: string): string {
  const p = normalizeBdPhone(raw);
  const id = p ? ctx.userIdByPhone.get(p) : undefined;
  if (!id) throw new Error(`Demo seed: no staff member with phone ${raw}`);
  return id;
}

export const isoDay = (value: Date): IsoDate => value.toISOString().slice(0, 10);

/**
 * The seed date: today in Dhaka, or the end-to-end suite's fixed day (`JANTRIK_TEST_TODAY`, read
 * by `todayIn`), kept inside the demo year as the fee setup keeps its dues.
 */
export function seedDay(year: { startDate: Date; endDate: Date }): IsoDate {
  const today = todayIn(DEMO_TZ);
  const start = isoDay(year.startDate);
  const end = isoDay(year.endDate);
  return today < start ? start : today > end ? end : today;
}

/** The instant of a Dhaka wall-clock time (`HH:MM` or `HH:MM:SS`) on a day. */
export function dhakaAt(day: IsoDate, time: string): Date {
  return wallClockToUtc(`${day} ${time.length === 5 ? `${time}:00` : time}`, DEMO_TZ);
}

/** `at` plus some minutes (and seconds). */
export const later = (at: Date, minutes: number, seconds = 0): Date =>
  new Date(at.getTime() + (minutes * 60 + seconds) * 1000);
