import { describe, expect, it } from 'vitest';
import {
  bellProblems,
  classPeriodOrdinals,
  clockMinutes,
  defaultRoutineVersion,
  formatPeriodOrdinal,
  formatPeriodTime,
  normalizeClock,
  periodsForShift,
  periodsForShifts,
  periodsOverlap,
  routineCellChanges,
  routineConflicts,
  routineDays,
  routineVersionOn,
  routineVersionStates,
  routineWorkingDays,
  ROUTINE_MAX_PERIODS,
  ROUTINE_WEEK,
  type BellPeriodInput,
  type RoutineBusy,
  type RoutineCellValue,
} from './routine.js';
import {
  classRoomSchema,
  createRoutineVersionSchema,
  routineBellSchema,
  routineCsvQuerySchema,
  routineWeekSaveSchema,
  updateClassRoomSchema,
} from './routine-schema.js';

const P = (
  id: string,
  startTime: string,
  endTime: string,
  over: Partial<Omit<BellPeriodInput, 'id'>> = {},
) => ({
  id,
  kind: 'CLASS' as const,
  label: null,
  shiftId: null,
  startTime,
  endTime,
  ...over,
});

describe('the week', () => {
  it('runs Saturday first, in ISO weekday numbers', () => {
    expect(ROUTINE_WEEK).toEqual([6, 7, 1, 2, 3, 4, 5]);
  });

  it('leaves out the weekly off days', () => {
    expect(routineWorkingDays([5])).toEqual([6, 7, 1, 2, 3, 4]);
    expect(routineWorkingDays([5, 6])).toEqual([7, 1, 2, 3, 4]);
    expect(routineWorkingDays([])).toEqual([6, 7, 1, 2, 3, 4, 5]);
    // Out-of-range values are ignored.
    expect(routineWorkingDays([0, 8, 5])).toEqual([6, 7, 1, 2, 3, 4]);
  });

  it('shows the working days and any day that still has cells, in week order', () => {
    expect(routineDays([6, 7, 1, 2, 3, 4], [5, 1])).toEqual([6, 7, 1, 2, 3, 4, 5]);
    expect(routineDays([7, 1, 2, 3, 4], [6])).toEqual([6, 7, 1, 2, 3, 4]);
    expect(routineDays([6, 7], [])).toEqual([6, 7]);
  });
});

describe('clock times', () => {
  it('reads HH:MM in ASCII or Bangla digits, with a dot too', () => {
    expect(clockMinutes('07:30')).toBe(450);
    expect(clockMinutes('7:05')).toBe(425);
    expect(clockMinutes('০৮:১০')).toBe(490);
    expect(clockMinutes('৯.৩০')).toBe(570);
    expect(clockMinutes('23:59')).toBe(1439);
    expect(clockMinutes('00:00')).toBe(0);
  });

  it('refuses anything else', () => {
    for (const bad of ['24:00', '12:60', '7', '', 'ab:cd', '07:30:00', '-1:00', '7:5']) {
      expect(clockMinutes(bad)).toBeNull();
    }
  });

  it('normalises to HH:MM', () => {
    expect(normalizeClock('৯.৩০')).toBe('09:30');
    expect(normalizeClock('7:05')).toBe('07:05');
    expect(normalizeClock('x')).toBeNull();
  });
});

describe('the bell', () => {
  it('accepts periods that touch, in any order', () => {
    expect(
      bellProblems([P('a', '08:40', '09:20'), P('b', '08:00', '08:40'), P('c', '09:20', '09:40')]),
    ).toEqual([]);
  });

  it('names an overlap by its pair', () => {
    expect(bellProblems([P('a', '08:00', '08:45'), P('b', '08:40', '09:20')])).toEqual([
      { kind: 'OVERLAP', index: 1, other: 0 },
    ]);
  });

  it('counts a break as taking its time, a shift tag changes nothing', () => {
    expect(
      bellProblems([
        P('a', '10:00', '10:40', { shiftId: 's1' }),
        P('b', '10:20', '10:40', { kind: 'BREAK', shiftId: 's2' }),
      ]),
    ).toEqual([{ kind: 'OVERLAP', index: 1, other: 0 }]);
  });

  it('refuses a bad time, a start not before its end, and too many periods', () => {
    expect(bellProblems([P('a', '8', '09:00')])).toEqual([
      { kind: 'TIME', index: 0, field: 'startTime' },
    ]);
    expect(bellProblems([P('a', '09:00', '09:00'), P('b', '10:00', '09:30')])).toEqual([
      { kind: 'ORDER', index: 0 },
      { kind: 'ORDER', index: 1 },
    ]);
    const many = Array.from({ length: ROUTINE_MAX_PERIODS + 1 }, (_, i) => {
      const h = String(Math.floor(i / 2)).padStart(2, '0');
      const m = i % 2 === 0 ? '00' : '30';
      const e = i % 2 === 0 ? `${h}:30` : `${String(Math.floor(i / 2) + 1).padStart(2, '0')}:00`;
      return P(`p${i}`, `${h}:${m}`, e);
    });
    expect(bellProblems(many)).toEqual([{ kind: 'TOO_MANY' }]);
    expect(bellProblems(many.slice(0, ROUTINE_MAX_PERIODS))).toEqual([]);
  });

  it('tells two periods apart that only touch', () => {
    expect(
      periodsOverlap(
        { startTime: '08:00', endTime: '08:40' },
        { startTime: '08:40', endTime: '09:00' },
      ),
    ).toBe(false);
    expect(
      periodsOverlap(
        { startTime: '08:00', endTime: '08:41' },
        { startTime: '08:40', endTime: '09:00' },
      ),
    ).toBe(true);
    expect(
      periodsOverlap(
        { startTime: '08:00', endTime: '12:00' },
        { startTime: '09:00', endTime: '10:00' },
      ),
    ).toBe(true);
  });
});

describe('periods per shift', () => {
  const bell = [
    P('d1', '12:30', '13:10', { shiftId: 'day' }),
    P('m1', '07:00', '07:40', { shiftId: 'morning' }),
    P('all', '12:10', '12:30', { kind: 'BREAK' }),
    P('m2', '07:40', '08:20', { shiftId: 'morning' }),
  ];

  it('a section sees its shift and the untagged periods, in time order', () => {
    expect(periodsForShift(bell, 'morning').map((p) => p.id)).toEqual(['m1', 'm2', 'all']);
    expect(periodsForShift(bell, 'day').map((p) => p.id)).toEqual(['all', 'd1']);
  });

  it('a section with no shift sees every period', () => {
    expect(periodsForShift(bell, null).map((p) => p.id)).toEqual(['m1', 'm2', 'all', 'd1']);
  });

  it('a teacher or room sees the shifts they appear in, or everything', () => {
    expect(periodsForShifts(bell, ['day']).map((p) => p.id)).toEqual(['all', 'd1']);
    expect(periodsForShifts(bell, ['day', 'morning']).map((p) => p.id)).toEqual([
      'm1',
      'm2',
      'all',
      'd1',
    ]);
    expect(periodsForShifts(bell, [null]).map((p) => p.id)).toEqual(['m1', 'm2', 'all', 'd1']);
    expect(periodsForShifts(bell, []).map((p) => p.id)).toEqual(['m1', 'm2', 'all', 'd1']);
  });

  it('numbers the class periods of a view, breaks skipped', () => {
    const ord = classPeriodOrdinals(periodsForShift(bell, 'day'));
    expect(ord.get('d1')).toBe(1);
    expect(ord.has('all')).toBe(false);
    const all = classPeriodOrdinals(periodsForShift(bell, null));
    expect([all.get('m1'), all.get('m2'), all.get('d1')]).toEqual([1, 2, 3]);
  });
});

describe('formats', () => {
  it('ordinals in Bangla and English', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 10, 11].map((n) => formatPeriodOrdinal(n, 'bn'))).toEqual([
      '১ম',
      '২য়',
      '৩য়',
      '৪র্থ',
      '৫ম',
      '৬ষ্ঠ',
      '৭ম',
      '১০ম',
      '১১তম',
    ]);
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map((n) => formatPeriodOrdinal(n, 'en'))).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
    ]);
  });

  it('a period’s times, the day-period word once when both ends share it', () => {
    expect(formatPeriodTime('07:30', '08:10', 'bn')).toBe('সকাল ৭:৩০–৮:১০');
    expect(formatPeriodTime('11:40', '12:20', 'bn')).toBe('সকাল ১১:৪০–দুপুর ১২:২০');
    expect(formatPeriodTime('07:30', '08:10', 'en')).toBe('07:30–08:10');
    expect(formatPeriodTime('13:10', '13:50', 'en')).toBe('13:10–13:50');
  });
});

describe('versions', () => {
  const versions = [
    { id: 'v2', validFrom: '2026-07-01' },
    { id: 'v1', validFrom: '2026-01-01' },
    { id: 'v3', validFrom: '2026-11-15' },
  ];

  it('each runs to the day before the next, the last to the year’s end', () => {
    const states = routineVersionStates(versions, '2026-12-31', '2026-08-10');
    expect(states.map((v) => [v.id, v.validTo, v.state])).toEqual([
      ['v1', '2026-06-30', 'PAST'],
      ['v2', '2026-11-14', 'CURRENT'],
      ['v3', '2026-12-31', 'UPCOMING'],
    ]);
  });

  it('is current on its first and its last day', () => {
    expect(routineVersionStates(versions, '2026-12-31', '2026-07-01')[1]!.state).toBe('CURRENT');
    expect(routineVersionStates(versions, '2026-12-31', '2026-11-14')[1]!.state).toBe('CURRENT');
    expect(routineVersionStates(versions, '2026-12-31', '2026-11-15')[1]!.state).toBe('PAST');
  });

  it('after the year every version is past', () => {
    const states = routineVersionStates(versions, '2026-12-31', '2027-01-02');
    expect(states.map((v) => v.state)).toEqual(['PAST', 'PAST', 'PAST']);
  });

  it('picks the version of a date', () => {
    expect(routineVersionOn(versions, '2025-12-31')).toBeNull();
    expect(routineVersionOn(versions, '2026-01-01')!.id).toBe('v1');
    expect(routineVersionOn(versions, '2026-06-30')!.id).toBe('v1');
    expect(routineVersionOn(versions, '2026-07-01')!.id).toBe('v2');
    expect(routineVersionOn(versions, '2027-03-01')!.id).toBe('v3');
  });

  it('defaults to today’s, else the next to come, else the last', () => {
    expect(defaultRoutineVersion(versions, '2026-08-10')!.id).toBe('v2');
    expect(defaultRoutineVersion([{ id: 'x', validFrom: '2026-12-20' }], '2026-12-08')!.id).toBe(
      'x',
    );
    expect(defaultRoutineVersion([], '2026-12-08')).toBeNull();
  });
});

describe('conflicts', () => {
  const cell = (
    weekday: number,
    periodId: string,
    teacherId: string | null,
    roomId: string | null,
  ) => ({
    weekday,
    periodId,
    teacherId,
    roomId,
  });
  const busy: RoutineBusy[] = [
    { sectionId: 's2', ...cell(6, 'p1', 'karim', 'r101') },
    { sectionId: 's3', ...cell(6, 'p2', 'nasrin', null) },
    // The section's own saved cell: never a clash with itself.
    { sectionId: 's1', ...cell(7, 'p1', 'karim', 'r101') },
  ];

  it('finds a teacher and a room taken by another section at that slot', () => {
    expect(routineConflicts([cell(6, 'p1', 'karim', 'r101')], busy, 's1')).toEqual([
      { weekday: 6, periodId: 'p1', kind: 'TEACHER', teacherId: 'karim', sectionId: 's2' },
      { weekday: 6, periodId: 'p1', kind: 'ROOM', roomId: 'r101', sectionId: 's2' },
    ]);
  });

  it('only at the same day and period', () => {
    expect(routineConflicts([cell(7, 'p2', 'nasrin', null)], busy, 's1')).toEqual([]);
    expect(routineConflicts([cell(6, 'p2', 'karim', 'r101')], busy, 's1')).toEqual([]);
    expect(routineConflicts([cell(6, 'p2', 'nasrin', null)], busy, 's1')).toEqual([
      { weekday: 6, periodId: 'p2', kind: 'TEACHER', teacherId: 'nasrin', sectionId: 's3' },
    ]);
  });

  it('never for an empty teacher or room, nor against the section itself', () => {
    expect(routineConflicts([cell(6, 'p1', null, null)], busy, 's1')).toEqual([]);
    expect(routineConflicts([cell(7, 'p1', 'karim', 'r101')], busy, 's1')).toEqual([]);
  });
});

describe('cell changes', () => {
  const c = (weekday: number, periodId: string, over: Partial<RoutineCellValue> = {}) => ({
    weekday,
    periodId,
    subjectId: 'bangla',
    teacherId: 't1',
    roomId: null,
    note: null,
    ...over,
  });

  it('by slot: added, changed, removed and unchanged', () => {
    const before = [c(6, 'p1'), c(6, 'p2'), c(7, 'p1')];
    const after = [c(6, 'p1'), c(6, 'p2', { teacherId: 't2' }), c(1, 'p1')];
    const d = routineCellChanges(before, after);
    expect(d.unchanged.map((x) => [x.weekday, x.periodId])).toEqual([[6, 'p1']]);
    expect(d.changed.map((x) => [x.before.teacherId, x.after.teacherId])).toEqual([['t1', 't2']]);
    expect(d.added.map((x) => [x.weekday, x.periodId])).toEqual([[1, 'p1']]);
    expect(d.removed.map((x) => [x.weekday, x.periodId])).toEqual([[7, 'p1']]);
  });

  it('a note, a room and a subject are changes too', () => {
    const d = routineCellChanges(
      [c(6, 'p1'), c(6, 'p2'), c(6, 'p3')],
      [
        c(6, 'p1', { note: 'ল্যাব' }),
        c(6, 'p2', { roomId: 'r1' }),
        c(6, 'p3', { subjectId: 'math' }),
      ],
    );
    expect(d.changed).toHaveLength(3);
  });
});

describe('schemas', () => {
  const uuid = '01890a5d-ac96-774b-bcce-b302099a8057';
  const uuid2 = '01890a5d-ac96-774b-bcce-b302099a8058';

  it('a version: a date, an optional note and source', () => {
    expect(
      createRoutineVersionSchema.parse({
        academicYearId: uuid,
        validFrom: '2026-07-01',
        note: '  রমজান  ',
      }),
    ).toEqual({ academicYearId: uuid, validFrom: '2026-07-01', note: 'রমজান', copyFromId: null });
    expect(() =>
      createRoutineVersionSchema.parse({ academicYearId: uuid, validFrom: '2026-02-30' }),
    ).toThrow();
    expect(() =>
      createRoutineVersionSchema.parse({
        academicYearId: uuid,
        validFrom: '2026-07-01',
        note: 'a‮b',
      }),
    ).toThrow();
  });

  it('the bell: times in either digits, problems as issues', () => {
    const ok = routineBellSchema.parse({
      periods: [
        { kind: 'CLASS', startTime: '০৭:৩০', endTime: '৮.১০' },
        { kind: 'BREAK', label: ' টিফিন ', startTime: '08:10', endTime: '08:30', shiftId: uuid },
      ],
    });
    expect(ok.periods).toEqual([
      { id: null, kind: 'CLASS', label: null, shiftId: null, startTime: '07:30', endTime: '08:10' },
      {
        id: null,
        kind: 'BREAK',
        label: 'টিফিন',
        shiftId: uuid,
        startTime: '08:10',
        endTime: '08:30',
      },
    ]);
    const bad = routineBellSchema.safeParse({
      periods: [
        { kind: 'CLASS', startTime: '07:30', endTime: '08:10' },
        { kind: 'CLASS', startTime: '08:00', endTime: '08:40' },
      ],
    });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0]!.path).toEqual(['periods', 1, 'startTime']);
    expect(bad.error!.issues[0]!.message).toBe('overlap');
    expect(
      routineBellSchema.safeParse({
        periods: [
          { id: uuid, kind: 'CLASS', startTime: '07:30', endTime: '08:10' },
          { id: uuid, kind: 'CLASS', startTime: '08:10', endTime: '08:50' },
        ],
      }).success,
    ).toBe(false);
  });

  it('a room', () => {
    expect(classRoomSchema.parse({ name: ' ১০১ ', capacity: '৪০' })).toEqual({
      name: '১০১',
      capacity: 40,
      sortOrder: 0,
    });
    expect(() => classRoomSchema.parse({ name: '' })).toThrow();
    expect(() => classRoomSchema.parse({ name: 'x', capacity: 1000 })).toThrow();
    expect(updateClassRoomSchema.parse({ isActive: false })).toEqual({ isActive: false });
  });

  it('a section’s week: one cell per slot, each says something', () => {
    const cell = { weekday: 6, periodId: uuid, subjectId: uuid2 };
    expect(routineWeekSaveSchema.parse({ revision: 'r', cells: [cell] }).cells).toEqual([
      { weekday: 6, periodId: uuid, subjectId: uuid2, teacherId: null, roomId: null, note: null },
    ]);
    expect(routineWeekSaveSchema.safeParse({ revision: 'r', cells: [cell, cell] }).success).toBe(
      false,
    );
    expect(
      routineWeekSaveSchema.safeParse({ revision: 'r', cells: [{ weekday: 6, periodId: uuid }] })
        .success,
    ).toBe(false);
    expect(
      routineWeekSaveSchema.safeParse({ revision: 'r', cells: [{ ...cell, weekday: 8 }] }).success,
    ).toBe(false);
    expect(
      routineWeekSaveSchema.parse({
        revision: 'r',
        cells: [{ weekday: 6, periodId: uuid, note: ' খেলা ' }],
      }).cells[0]!.note,
    ).toBe('খেলা');
  });

  it('the CSV query', () => {
    expect(routineCsvQuerySchema.parse({ kind: 'master', locale: 'bn' })).toMatchObject({
      kind: 'master',
      locale: 'bn',
    });
    expect(routineCsvQuerySchema.safeParse({ kind: 'section', locale: 'bn' }).success).toBe(false);
    expect(routineCsvQuerySchema.safeParse({ kind: 'x', locale: 'bn' }).success).toBe(false);
  });
});
