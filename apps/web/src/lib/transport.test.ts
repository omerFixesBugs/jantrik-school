import { describe, expect, it } from 'vitest';
import { printedStops, rollText, routeIdParam } from './transport';

describe('transport screens', () => {
  it('a roll is always in ASCII digits, as every identifier (CLAUDE.md)', () => {
    expect(rollText(12)).toBe('12');
    expect(rollText(3)).toBe('3');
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

  it('an id from the address is a UUID or nothing', () => {
    const id = '01a28c50-4f2c-738b-8c47-dd3aa070b18a';
    expect(routeIdParam(id)).toBe(id);
    expect(routeIdParam('not-a-route')).toBeNull();
    expect(routeIdParam(undefined)).toBeNull();
    expect(routeIdParam([id])).toBeNull();
  });
});
