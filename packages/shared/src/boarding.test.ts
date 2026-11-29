import { describe, expect, it } from 'vitest';
import {
  MEAL_KINDS,
  isRemovedRange,
  kitchenCount,
  normalizeSeatLabel,
  peakOccupancy,
  rangesOverlap,
} from './boarding.js';

describe('seat labels (identifiers: ASCII)', () => {
  it('upper case, Bangla digits to ASCII, spaces out', () => {
    expect(normalizeSeatLabel(' a-১২ ')).toBe('A-12');
    expect(normalizeSeatLabel('b3')).toBe('B3');
  });
  it('refuses anything else, and more than 10 characters', () => {
    expect(normalizeSeatLabel('')).toBeNull();
    expect(normalizeSeatLabel('ক-১')).toBeNull();
    expect(normalizeSeatLabel('A_1')).toBeNull();
    expect(normalizeSeatLabel('ABCDEFGHIJK')).toBeNull();
  });
});

describe('ranges', () => {
  it('overlap when they share a day (both ends count)', () => {
    expect(
      rangesOverlap({ from: '2026-03-01', to: '2026-03-14' }, { from: '2026-03-14', to: null }),
    ).toBe(true);
    expect(
      rangesOverlap({ from: '2026-03-01', to: '2026-03-14' }, { from: '2026-03-15', to: null }),
    ).toBe(false);
    expect(rangesOverlap({ from: '2026-03-20', to: null }, { from: '2026-01-01', to: null })).toBe(
      true,
    );
  });
  it('a removed allotment (ended the day before it began) overlaps nothing', () => {
    const removed = { from: '2026-03-10', to: '2026-03-09' };
    expect(isRemovedRange(removed)).toBe(true);
    expect(isRemovedRange({ from: '2026-03-10', to: '2026-03-10' })).toBe(false);
    expect(rangesOverlap(removed, { from: '2026-01-01', to: null })).toBe(false);
  });
});

describe('peakOccupancy (capacity: the most seats held on any one day)', () => {
  it('counts the busiest day inside the window', () => {
    const held = [
      { from: '2026-03-01', to: '2026-03-10' },
      { from: '2026-03-05', to: null },
      { from: '2026-03-11', to: '2026-03-20' },
      { from: '2026-03-10', to: '2026-03-09' }, // removed
    ];
    expect(peakOccupancy(held, { from: '2026-03-01', to: null })).toBe(2);
    expect(peakOccupancy(held, { from: '2026-03-21', to: null })).toBe(1);
    expect(peakOccupancy([], { from: '2026-03-01', to: null })).toBe(0);
  });
  it('a range starting before the window counts from the window start', () => {
    expect(
      peakOccupancy(
        [
          { from: '2026-01-01', to: null },
          { from: '2026-02-01', to: '2026-02-28' },
        ],
        { from: '2026-02-10', to: '2026-02-12' },
      ),
    ).toBe(2);
  });
});

describe('kitchenCount (MB-16, MB-19)', () => {
  const plans = [
    { id: 'full', meals: ['BREAKFAST', 'LUNCH', 'DINNER'] as const },
    { id: 'lunch', meals: ['LUNCH'] as const },
  ];
  it('members of plans with the meal that day, minus absences; no seat needed', () => {
    const counts = kitchenCount({
      date: '2026-03-15',
      plans,
      members: [
        { studentId: 'a', planId: 'full', from: '2026-03-01', to: null },
        { studentId: 'b', planId: 'full', from: '2026-03-01', to: '2026-03-14' }, // ended
        { studentId: 'c', planId: 'lunch', from: '2026-03-15', to: null },
        { studentId: 'd', planId: 'full', from: '2026-03-16', to: null }, // not yet
      ],
      absences: [
        { studentId: 'a', meal: 'BREAKFAST' },
        { studentId: 'z', meal: 'LUNCH' }, // not a member: ignored
      ],
    });
    expect(counts).toEqual([
      { meal: 'BREAKFAST', members: 1, absent: 1, count: 0 },
      { meal: 'LUNCH', members: 2, absent: 0, count: 2 },
      { meal: 'DINNER', members: 1, absent: 0, count: 1 },
    ]);
  });
  it('lists only meals some plan includes, in the fixed order', () => {
    const counts = kitchenCount({ date: '2026-03-15', plans: [], members: [], absences: [] });
    expect(counts).toEqual([]);
    expect(MEAL_KINDS).toEqual(['BREAKFAST', 'LUNCH', 'DINNER', 'SEHRI', 'IFTAR']);
  });
});
