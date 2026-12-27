/*
 * A Hikvision terminal's dropped events (P2-10.19) as the guide lists them: one row per code, the
 * most first. Codes are `<major>/<minor>` (an access event that is not a punch), `event:<type>`
 * (another kind of event), or BAD_ID, BAD_TIME, UNREADABLE and OTHER; anything else the API might
 * send one day is counted under OTHER.
 */

export type HikDroppedRow =
  | { kind: 'access'; code: string; count: number }
  | { kind: 'event'; code: string; type: string; count: number }
  | { kind: 'BAD_ID' | 'BAD_TIME' | 'UNREADABLE' | 'OTHER'; code: string; count: number };

const NAMED = new Set(['BAD_ID', 'BAD_TIME', 'UNREADABLE']);

export function hikDroppedRows(dropped: Record<string, number> | null): HikDroppedRow[] {
  if (!dropped) return [];
  const rows: HikDroppedRow[] = [];
  let other = 0;
  for (const [code, count] of Object.entries(dropped)) {
    if (!Number.isFinite(count) || count <= 0) continue;
    if (/^\d{1,4}\/\d{1,4}$/.test(code)) rows.push({ kind: 'access', code, count });
    else if (/^event:[A-Za-z]{1,32}$/.test(code)) {
      rows.push({ kind: 'event', code, type: code.slice(6), count });
    } else if (NAMED.has(code)) {
      rows.push({ kind: code as 'BAD_ID' | 'BAD_TIME' | 'UNREADABLE', code, count });
    } else other += count;
  }
  if (other > 0) rows.push({ kind: 'OTHER', code: 'OTHER', count: other });
  return rows.sort((a, b) => b.count - a.count || (a.code < b.code ? -1 : 1));
}

/** All dropped events together, for the list's pill. */
export const hikDroppedTotal = (dropped: Record<string, number> | null): number =>
  hikDroppedRows(dropped).reduce((sum, r) => sum + r.count, 0);
