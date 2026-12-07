import type {
  RoutineCellView,
  RoutinePeriodView,
  RoutineSectionRef,
  RoutineVersionState,
  RoutineVersionView,
} from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  cellsBySlot,
  dayCells,
  initialDay,
  routineColumns,
  routineCsvPath,
  routinePrintHref,
  sectionText,
  todayClasses,
  weekPath,
} from './week';

const period = (
  id: string,
  startTime: string,
  endTime: string,
  kind: 'CLASS' | 'BREAK' = 'CLASS',
) => ({ id, kind, label: null, shiftId: null, startTime, endTime }) satisfies RoutinePeriodView;

const periods = [
  period('p1', '07:30', '08:10'),
  period('p2', '08:10', '08:50'),
  period('b', '08:50', '09:10', 'BREAK'),
  period('p3', '09:10', '09:50'),
];

const section = (id: string, name: string): RoutineSectionRef => ({
  id,
  name,
  shiftId: null,
  isActive: true,
  sortOrder: 0,
  classLevel: { id: 'c6', nameBn: '৬ষ্ঠ শ্রেণি', nameEn: 'Class 6', nameAr: null, sortOrder: 6 },
});

const cell = (weekday: number, periodId: string, sectionId = 's1'): RoutineCellView => ({
  weekday,
  periodId,
  section: section(sectionId, 'ক'),
  subject: { id: 'ban', nameBn: 'বাংলা', nameEn: 'Bangla', nameAr: null },
  teacher: null,
  room: null,
  note: null,
});

const version = (state: RoutineVersionState): RoutineVersionView => ({
  id: 'v1',
  academicYearId: 'y1',
  validFrom: '2027-01-12',
  validTo: '2027-12-31',
  state,
  note: null,
  periodCount: 4,
  cellCount: 1,
});

describe('the week laid out', () => {
  it('numbers the class periods; breaks have no number', () => {
    expect(routineColumns(periods).map((c) => [c.period.id, c.ordinal])).toEqual([
      ['p1', 1],
      ['p2', 2],
      ['b', null],
      ['p3', 3],
    ]);
  });

  it('groups cells by day and period (the master routine has several)', () => {
    const slots = cellsBySlot([cell(6, 'p1', 's1'), cell(6, 'p1', 's2'), cell(7, 'p1')]);
    expect(slots.get('6:p1')).toHaveLength(2);
    expect(slots.get('7:p1')).toHaveLength(1);
    expect(slots.get('6:p2')).toBeUndefined();
  });

  it("a phone opens on today's day, else the first", () => {
    expect(initialDay({ days: [6, 7, 1, 2, 3, 4], todayWeekday: 3 })).toBe(3);
    // Friday is off: the week's first day.
    expect(initialDay({ days: [6, 7, 1, 2, 3, 4], todayWeekday: 5 })).toBe(6);
    expect(initialDay({ days: [], todayWeekday: 5 })).toBeNull();
  });

  it("a day's list: every class period, breaks only when they hold something", () => {
    const day = dayCells({ periods, cells: [cell(6, 'p2')] }, 6);
    expect(day.map((x) => [x.column.period.id, x.cells.length])).toEqual([
      ['p1', 0],
      ['p2', 1],
      ['p3', 0],
    ]);
  });

  it("today's classes: only those with a class, none on an off day", () => {
    const week = {
      periods,
      cells: [cell(3, 'p1'), cell(3, 'p3'), cell(4, 'p2')],
      todayWeekday: 3,
      version: version('CURRENT'),
    };
    expect(todayClasses({ ...week, todayOff: null }).map((x) => x.column.ordinal)).toEqual([1, 3]);
    expect(todayClasses({ ...week, todayOff: 'HOLIDAY' })).toEqual([]);
  });

  it("today's classes: none from a routine not in force today (still to come, or over)", () => {
    // Without a date the week is the version in force, else the next, else the last: a routine
    // from 12 January is not "today" on 5 January, nor is the last one after it ended.
    const week = { periods, cells: [cell(3, 'p1')], todayWeekday: 3, todayOff: null };
    expect(todayClasses({ ...week, version: version('UPCOMING') })).toEqual([]);
    expect(todayClasses({ ...week, version: version('PAST') })).toEqual([]);
    expect(todayClasses({ ...week, version: null })).toEqual([]);
  });

  it('names a section with its class', () => {
    expect(sectionText(section('s1', 'ক'), 'bn')).toBe('৬ষ্ঠ শ্রেণি, ক');
    expect(sectionText(section('s1', 'A'), 'en')).toBe('Class 6, A');
  });
});

describe('the links', () => {
  it('the API path of each week, by version or date', () => {
    expect(weekPath({ kind: 'section', id: 's1' })).toBe('/routine/sections/s1/week');
    expect(weekPath({ kind: 'teacher', id: 'u1', versionId: 'v1' })).toBe(
      '/routine/teachers/u1/week?versionId=v1',
    );
    expect(weekPath({ kind: 'room', id: 'r1' }, '2026-03-01')).toBe(
      '/routine/rooms/r1/week?date=2026-03-01',
    );
    expect(weekPath({ kind: 'master' })).toBe('/routine/master');
    expect(weekPath({ kind: 'my' })).toBe('/routine/my-week');
  });

  it('the print page and the CSV carry the kind, the id and the version', () => {
    expect(routinePrintHref({ kind: 'section', id: 's1', versionId: 'v1' })).toBe(
      '/routine/print?kind=section&id=s1&versionId=v1',
    );
    expect(routinePrintHref({ kind: 'master', id: null })).toBe('/routine/print?kind=master');
    expect(routineCsvPath({ kind: 'teacher', id: 'u1' }, 'bn')).toBe(
      '/routine/csv?kind=teacher&id=u1&locale=bn',
    );
  });
});
