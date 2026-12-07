import type { HifzWeekStudent } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { daySheetStudents, sheetDate } from './print';

// The printouts' parameters and the day sheet's roster (HR-9; review of #87).

describe('the printouts', () => {
  it('take a date only when it is a calendar date (else the server’s today)', () => {
    expect(sheetDate('2026-10-21')).toBe('2026-10-21');
    for (const bad of [null, '', 'abc', '2026-13-01', '2026-02-30', '21-10-2026']) {
      expect(sheetDate(bad)).toBeUndefined();
    }
  });

  it('the day sheet lists who is on the register that day: a leaver until the day they left', () => {
    const s = (id: string, leftOn: string | null) => ({ id, leftOn }) as unknown as HifzWeekStudent;
    const week = [s('stays', null), s('left-sun', '2026-10-18'), s('left-thu', '2026-10-22')];
    expect(daySheetStudents(week, '2026-10-17').map((x) => x.id)).toEqual([
      'stays',
      'left-sun',
      'left-thu',
    ]);
    expect(daySheetStudents(week, '2026-10-18').map((x) => x.id)).toEqual([
      'stays',
      'left-sun',
      'left-thu',
    ]);
    expect(daySheetStudents(week, '2026-10-22').map((x) => x.id)).toEqual(['stays', 'left-thu']);
    expect(daySheetStudents(week, '2026-10-23').map((x) => x.id)).toEqual(['stays']);
  });
});
