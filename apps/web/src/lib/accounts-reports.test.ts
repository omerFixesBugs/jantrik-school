import { describe, expect, it } from 'vitest';
import { urlDay, urlPeriod } from './accounts-reports';

// Review round 1 of #170: a day in a report's URL is taken only when it is a real calendar date;
// anything else falls back to the report's default (a bad one made formatDate throw on print).
describe('report days from the URL', () => {
  it('a real calendar date only', () => {
    expect(urlDay('2026-12-01')).toBe('2026-12-01');
    expect(urlDay('2024-02-29')).toBe('2024-02-29');
    for (const bad of [
      null,
      '',
      'x',
      '20261201',
      '2026-13-01',
      '2026-02-30',
      '2026-12-1',
      ' 2026-12-01',
      '2026-12-01T00:00',
      '০২০২৬-১২-০১',
    ]) {
      expect(urlDay(bad), String(bad)).toBeNull();
    }
  });

  it('a period: both days real, else the default', () => {
    expect(urlPeriod('2026-12-01', '2026-12-20')).toEqual({ from: '2026-12-01', to: '2026-12-20' });
    expect(urlPeriod('2026-12-01', 'x')).toBeNull();
    expect(urlPeriod('x', '2026-12-20')).toBeNull();
    expect(urlPeriod(null, '2026-12-20')).toBeNull();
    expect(urlPeriod('2026-12-01', null)).toBeNull();
  });
});
