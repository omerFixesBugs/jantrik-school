import { formatIdentifier } from '@jantrik/shared';
import { idPart } from '@/lib/documents/ids';

// Small rules of the transport screens (phase 2 item 5, docs/transport.md), apart so they are
// tested without rendering.

/** A student's roll on the transport screens and the driver's print: ASCII, as every identifier. */
export const rollText = (roll: number): string => formatIdentifier(roll);

/**
 * The stops the driver's print lists (those with students), each with its number among the
 * route's active stops: the number the route page and the CSV give it.
 */
export function printedStops<S extends { isActive: boolean; students: readonly unknown[] }>(
  stops: readonly S[],
): { stop: S; no: number }[] {
  return stops
    .filter((s) => s.isActive)
    .map((stop, i) => ({ stop, no: i + 1 }))
    .filter(({ stop }) => stop.students.length > 0);
}

/** An id from the address: a UUID, else null (the page says "not found" and asks the API nothing). */
export function routeIdParam(raw: string | string[] | undefined): string | null {
  if (typeof raw !== 'string') return null;
  try {
    return idPart(raw);
  } catch {
    return null;
  }
}
