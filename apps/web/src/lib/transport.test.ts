import { describe, expect, it } from 'vitest';
import { printedStops, rollText } from './transport';

describe('transport screens', () => {
  it('a roll is always in ASCII digits, as every identifier (CLAUDE.md)', () => {
    expect(rollText(12, 'bn')).toBe('12');
    expect(rollText(3, 'en')).toBe('3');
  });

  it('the print numbers each stop by its place among the active stops, as the page and the CSV', () => {
    const stops = [
      { id: 'a', isActive: true, students: [] },
      { id: 'b', isActive: true, students: ['x'] },
      { id: 'off', isActive: false, students: ['y'] },
      { id: 'c', isActive: true, students: [] },
      { id: 'd', isActive: true, students: ['z'] },
    ];
    expect(printedStops(stops).map(({ stop, no }) => [stop.id, no])).toEqual([
      ['b', 2],
      ['d', 4],
    ]);
  });
});
