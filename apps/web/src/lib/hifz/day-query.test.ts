import { describe, expect, it } from 'vitest';
import { dayIsOver, hifzDayQueryOptions } from './day-query';

// Review round 1 of #53, item 1: the ustad's day is never shown from a stale snapshot.
describe('the day query', () => {
  const api = () => Promise.resolve({});

  it('is fetched again every time the day opens (no stale snapshot from the cache)', () => {
    const o = hifzDayQueryOptions(api, 'tenant-1', 'sec-1');
    expect(o.refetchOnMount).toBe('always');
    expect(o.staleTime).not.toBe(Infinity);
    expect(o.queryKey).toEqual(['hifz-day', 'tenant-1', 'sec-1', 'today']);
  });

  it('a today view is over once the server today has moved on', () => {
    expect(dayIsOver({ shownDate: '2026-11-14', serverToday: '2026-11-15', todayView: true })).toBe(
      true,
    );
    expect(dayIsOver({ shownDate: '2026-11-14', serverToday: '2026-11-14', todayView: true })).toBe(
      false,
    );
    // A day picked on purpose stays, and an unknown today changes nothing.
    expect(
      dayIsOver({ shownDate: '2026-11-10', serverToday: '2026-11-15', todayView: false }),
    ).toBe(false);
    expect(dayIsOver({ shownDate: '2026-11-14', serverToday: undefined, todayView: true })).toBe(
      false,
    );
  });
});
