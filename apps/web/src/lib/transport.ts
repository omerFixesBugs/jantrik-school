import { formatCount } from '@jantrik/shared';
import type { Locale } from '@/i18n/config';

// Small rules of the transport screens (phase 2 item 5, docs/transport.md), apart so they are
// tested without rendering.

/** A student's roll on the transport screens and the driver's print. */
export const rollText = (roll: number, locale: Locale): string => formatCount(roll, locale);

/**
 * The stops the driver's print lists (those with students), each with its number on the route.
 */
export function printedStops<S extends { isActive: boolean; students: readonly unknown[] }>(
  stops: readonly S[],
): { stop: S; no: number }[] {
  return stops
    .filter((s) => s.isActive)
    .filter((s) => s.students.length > 0)
    .map((stop, i) => ({ stop, no: i + 1 }));
}
