import { describe, expect, it } from 'vitest';
import { recycleBinListQuerySchema } from './recycle-bin-schema.js';
import { addDays, wallClockToUtc } from './dates.js';
import {
  RECYCLE_BIN_LABEL_MAX,
  recycleBinLabel,
  recycleBinLastDay,
  recycleBinPurgeCutoff,
} from './recycle-bin.js';

// The list's one line (phase 2 item 7a): what the table's CHECK recycle_bin_items_label takes.
const CHECK = (v: string) =>
  [...v].length >= 1 &&
  [...v].length <= 200 &&
  v === v.trim() &&
  /\S/u.test(v) &&
  // eslint-disable-next-line no-control-regex
  !/[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u.test(v);

describe('recycleBinLabel', () => {
  it("keeps a question's first line that has text, spaces run together", () => {
    expect(recycleBinLabel('নিউটনের প্রথম সূত্র কী?\nক. বল')).toBe('নিউটনের প্রথম সূত্র কী?');
    expect(recycleBinLabel('\n\n  Two\tcolumns  here \nnext')).toBe('Two columns here');
  });

  it('turns hidden and direction-override characters into spaces', () => {
    expect(recycleBinLabel('a\u202Eb\u0007c')).toBe('a b c');
  });

  it('cuts at whole characters with an ellipsis, within the CHECK', () => {
    const long = '😀'.repeat(300);
    const label = recycleBinLabel(long);
    expect([...label]).toHaveLength(RECYCLE_BIN_LABEL_MAX);
    expect(label.endsWith('…')).toBe(true);
    expect(CHECK(label)).toBe(true);
    for (const text of ['x', ' y ', '\t\n z', 'ক'.repeat(500), '\u202E']) {
      expect(CHECK(recycleBinLabel(text)), JSON.stringify(text)).toBe(true);
    }
  });
});

describe('recycleBinListQuerySchema', () => {
  it('takes a kind and a cursor id, nothing else of either', () => {
    expect(recycleBinListQuerySchema.parse({})).toEqual({});
    const before = '01A28E14-E4AF-7478-B940-7CD4EFDEC0A7';
    expect(recycleBinListQuerySchema.parse({ kind: 'QUESTION', before })).toEqual({
      kind: 'QUESTION',
      before: before.toLowerCase(),
    });
    // A deactivated student is a kind since the owner's decision of 20 Dec 2026; staff are not.
    expect(recycleBinListQuerySchema.parse({ kind: 'STUDENT' })).toEqual({ kind: 'STUDENT' });
    expect(recycleBinListQuerySchema.safeParse({ kind: 'STAFF' }).success).toBe(false);
    expect(recycleBinListQuerySchema.safeParse({ before: 'x' }).success).toBe(false);
  });
});

// The last day shown (review round 1 of #168, N1): the nightly run (01:00 Asia/Dhaka, reaching
// every institute within the hour) purges an item on the first night at or after its time, so
// the last whole day it can be restored on is the day before that run's.
describe('recycleBinLastDay', () => {
  const at = (iso: string, zone = 'Asia/Dhaka') => recycleBinLastDay(new Date(iso), zone);

  it('deleted in the day: its 30th day, to its end (the run the next night purges it)', () => {
    // 10:00 in Dhaka on 17 July.
    expect(at('2026-07-17T04:00:00.000Z')).toBe('2026-07-17');
    // 23:59 in Dhaka.
    expect(at('2026-07-17T17:59:00.000Z')).toBe('2026-07-17');
  });

  it('due before or during that night’s run (00:00–02:00 in Dhaka): the day before', () => {
    // 00:30 in Dhaka on 17 July: the 01:00 run that day purges it.
    expect(at('2026-07-16T18:30:00.000Z')).toBe('2026-07-16');
    expect(at('2026-07-16T19:00:00.000Z')).toBe('2026-07-16');
    expect(at('2026-07-16T20:00:00.000Z')).toBe('2026-07-16');
    // Just after the run's hour: kept until the next night's.
    expect(at('2026-07-16T20:00:00.001Z')).toBe('2026-07-17');
  });

  it('in another zone: the last whole day of it before the run', () => {
    // The run that purges it: 01:00 in Dhaka on 18 July = 19:00 UTC on 17 July, 00:30 in Kolkata.
    expect(at('2026-07-17T04:00:00.000Z', 'Asia/Kolkata')).toBe('2026-07-17');
    expect(at('2026-07-17T04:00:00.000Z', 'UTC')).toBe('2026-07-16');
  });
});

// The purge keeps the promise (review round 2 of #168): a run at any time, late or long, takes an
// item only when its purge_after is at most the run's time and its cutoff, and then the last day
// the list shows has ended, in any zone.
describe('recycleBinPurgeCutoff', () => {
  const dhaka = (wall: string) => wallClockToUtc(wall, 'Asia/Dhaka');

  it('is the run window’s start (01:00 in Dhaka, the latest at or before the run) plus its hour', () => {
    const cutoff = dhaka('2026-07-17 02:00:00').toISOString();
    for (const run of ['01:00:00', '01:05:00', '03:30:00', '09:00:00', '23:59:59']) {
      expect(recycleBinPurgeCutoff(dhaka(`2026-07-17 ${run}`)).toISOString(), run).toBe(cutoff);
    }
    // Before 01:00: the window of the night before.
    expect(recycleBinPurgeCutoff(dhaka('2026-07-17 00:59:59')).toISOString()).toBe(
      dhaka('2026-07-16 02:00:00').toISOString(),
    );
  });

  it('a late run (09:00 on the last day) takes nothing whose last day is today', () => {
    // Deleted 04:00 on 17 June: last day 17 July.
    const due = dhaka('2026-07-17 04:00:00');
    expect(recycleBinLastDay(due, 'Asia/Dhaka')).toBe('2026-07-17');
    expect(due > recycleBinPurgeCutoff(dhaka('2026-07-17 09:00:00'))).toBe(true);
    expect(due <= recycleBinPurgeCutoff(dhaka('2026-07-18 01:00:00'))).toBe(true);
  });

  it('never before the end of the last day shown, whatever time the run is, in any zone', () => {
    const start = dhaka('2026-07-15 00:00:00').getTime();
    const step = 15 * 60_000;
    const zones = ['Asia/Dhaka', 'Asia/Kolkata', 'UTC', 'America/New_York'];
    // When each due time's last day ends, by zone (a due time on the grid is met many times).
    const ends = new Map<string, number>();
    const over = (due: number, zone: string) => {
      const key = `${due} ${zone}`;
      if (!ends.has(key)) {
        const lastDay = recycleBinLastDay(new Date(due), zone);
        ends.set(key, wallClockToUtc(`${addDays(lastDay, 1)} 00:00:00`, zone).getTime());
      }
      return ends.get(key)!;
    };
    let checked = 0;
    for (let run = start; run < start + 3 * 86_400_000; run += step) {
      const limit = Math.min(run, recycleBinPurgeCutoff(new Date(run)).getTime());
      // The due times a run takes, back a day and a half from its limit (earlier ones end sooner).
      for (let due = start - 2 * 86_400_000; due <= limit; due += step) {
        if (due < limit - 36 * 3_600_000) continue;
        for (const zone of zones) {
          checked++;
          if (run < over(due, zone)) {
            throw new Error(
              `${new Date(due).toISOString()} taken at ${new Date(run).toISOString()} (${zone})`,
            );
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10_000);
  });
});
