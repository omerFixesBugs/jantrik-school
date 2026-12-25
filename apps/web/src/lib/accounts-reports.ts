import { isIsoDate, type IsoDate } from '@jantrik/shared';

/**
 * A report's day from its URL (`?asOf=`, `?from=`, `?to=`): only a real calendar date
 * (YYYY-MM-DD), else null so the report opens on its default. A malformed one made `formatDate`
 * throw on the printed title (review round 1 of #170).
 */
export const urlDay = (value: string | null): IsoDate | null =>
  value && isIsoDate(value) ? value : null;

/** A report's period from its URL: both days real calendar dates, else null (the default). */
export function urlPeriod(
  from: string | null,
  to: string | null,
): { from: IsoDate; to: IsoDate } | null {
  const f = urlDay(from);
  const t = urlDay(to);
  return f && t ? { from: f, to: t } : null;
}
