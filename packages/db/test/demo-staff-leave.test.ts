import { describe, expect, it } from 'vitest';
import { addDays, isoWeekday, type IsoDate } from '@jantrik/shared';
import { nextWorkingDay } from '../src/seed/demo-staff-leave.js';

// The demo seed's leave starts on a working day (SL-21): never a weekly off day or a holiday, so a
// seeded application always has a working day.
describe('demo staff leave: the day a seeded leave starts', () => {
  const victoryDay = (d: IsoDate) => isoWeekday(d) === 5 || d === '2026-12-16';

  it('is the day itself when it is a working day', () => {
    expect(nextWorkingDay('2026-12-15', victoryDay)).toBe('2026-12-15');
  });

  it('skips a weekly off day', () => {
    expect(nextWorkingDay('2026-12-11', victoryDay)).toBe('2026-12-12');
  });

  it('skips a holiday: two weeks after 2 December is Victory Day', () => {
    expect(nextWorkingDay(addDays('2026-12-02', 14), victoryDay)).toBe('2026-12-17');
  });

  it('skips a holiday and the weekly off day after it', () => {
    const offs = (d: IsoDate) => isoWeekday(d) === 5 || d === '2026-12-17';
    expect(nextWorkingDay('2026-12-17', offs)).toBe('2026-12-19');
  });
});
