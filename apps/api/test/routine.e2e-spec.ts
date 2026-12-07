import { HttpException } from '@nestjs/common';
import { withTenant } from '@jantrik/db';
import type {
  ClassRoomView,
  RoutineBellResponse,
  RoutineCellInput,
  RoutineConflictView,
  RoutineEditor,
  RoutineSaveResponse,
  RoutineVersionView,
  RoutineVersionsResponse,
  RoutineWeek,
} from '@jantrik/shared';
import { RoutineSetupService } from '../src/routine/routine-setup.service.js';
import { routineUniqueViolation } from '../src/routine/routine-views.js';
import { TenantJobRunner } from '../src/tenancy/tenant-job-runner.service.js';
import { FakeClock } from './support/clock.js';
import { bearer, createHarness, http, type Harness } from './support/harness.js';
import { routineSchool, type RoutineSchool } from './support/routine.js';

// The class routine (build program item 9, docs/plans/class-routine.md): versions from a date,
// the bell saved as a whole, class rooms, a section's week saved with its revision and checked
// for clashes (a teacher or a room in two places at once: 409 naming the other section, also for
// two saves at once), every 422, the weeks (section, teacher, room, master, my week) by role,
// the CSV, the guardian's own child only, another institute's ids, and the audit.

// Wednesday 17 June 2026, 10:00 in Dhaka. The institute's year is 2026; Friday is its weekly off
// day (the type's default), so the week is Saturday to Thursday.
const T0 = '2026-06-17T04:00:00.000Z';
const TODAY = '2026-06-17';

describe('class routine', () => {
  let h: Harness;
  let s: RoutineSchool;
  /** The year's first version (from 1 January), and its periods by start time. */
  let v1: string;
  /** The version from today (copied from v1 in 'versions in time'). */
  let v2: string;
  let p: Record<string, string>;
  let rooms: Record<string, string>;

  beforeAll(async () => {
    h = await createHarness({ clock: new FakeClock(T0) });
    s = await routineSchool(h);
  });

  afterAll(async () => {
    await h.close();
  });

  const get = (token: string, path: string) => http(h).get(path).set(bearer(token));
  const post = (token: string, path: string, body: object) =>
    http(h).post(path).set(bearer(token)).send(body);
  const put = (token: string, path: string, body: object) =>
    http(h).put(path).set(bearer(token)).send(body);
  const patch = (token: string, path: string, body: object) =>
    http(h).patch(path).set(bearer(token)).send(body);
  const del = (token: string, path: string) => http(h).delete(path).set(bearer(token));

  const bell = async (versionId: string, token = s.admin) =>
    (await get(token, `/routine/versions/${versionId}/bell`).expect(200))
      .body as RoutineBellResponse;
  const editor = async (versionId: string, sectionId: string) =>
    (await get(s.admin, `/routine/versions/${versionId}/editor?sectionId=${sectionId}`).expect(200))
      .body as RoutineEditor;
  const save = (
    versionId: string,
    sectionId: string,
    body: { revision: string; cells: Partial<RoutineCellInput>[] },
    token = s.admin,
  ) => put(token, `/routine/versions/${versionId}/sections/${sectionId}`, body);
  /** The section's week as saved, plus `cells` (by slot, replacing). */
  const withCells = async (
    versionId: string,
    sectionId: string,
    cells: Partial<RoutineCellInput>[],
  ) => {
    const e = await editor(versionId, sectionId);
    const key = (c: Partial<RoutineCellInput>) => `${c.weekday}:${c.periodId}`;
    const replaced = new Set(cells.map(key));
    return {
      revision: e.revision,
      cells: [...e.cells.filter((c) => !replaced.has(key(c))), ...cells],
    };
  };
  const cell = (over: Partial<RoutineCellInput>): Partial<RoutineCellInput> => ({
    subjectId: null,
    teacherId: null,
    roomId: null,
    note: null,
    ...over,
  });
  const week = async (token: string, path: string) =>
    (await get(token, path).expect(200)).body as RoutineWeek;
  const audits = (entity: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );

  const BELL = () => [
    { kind: 'CLASS', label: null, shiftId: s.morning, startTime: '07:30', endTime: '08:10' },
    // Typed with Bangla digits and a dot: stored as HH:MM.
    { kind: 'CLASS', label: null, shiftId: s.morning, startTime: '০৮:১০', endTime: '8.50' },
    { kind: 'BREAK', label: 'টিফিন', shiftId: null, startTime: '08:50', endTime: '09:10' },
    { kind: 'CLASS', label: null, shiftId: s.morning, startTime: '09:10', endTime: '09:50' },
    { kind: 'CLASS', label: null, shiftId: s.day, startTime: '12:30', endTime: '13:10' },
    { kind: 'CLASS', label: null, shiftId: s.day, startTime: '13:10', endTime: '13:50' },
  ];

  describe('versions', () => {
    it('an empty year: the accountant reads, cannot write; a teacher cannot list', async () => {
      const res = (await get(s.accountant, '/routine/versions').expect(200))
        .body as RoutineVersionsResponse;
      expect(res).toMatchObject({ today: TODAY, versions: [] });
      expect(res.year?.id).toBe(s.yearId);
      expect(res.years.map((y) => y.id)).toEqual(expect.arrayContaining([s.yearId, s.nextYearId]));
      // The pickers: this year's sections in order, the teaching staff (not the accountant).
      expect(res.sections.map((x) => x.id)).toEqual([s.six, s.sixB, s.seven]);
      expect(res.teachers.map((x) => x.id)).toEqual(
        expect.arrayContaining([s.adminId, s.t1Id, s.t2Id, s.t3Id]),
      );
      expect(res.teachers.map((x) => x.id)).not.toContain(s.accountantId);
      await post(s.accountant, '/routine/versions', {
        academicYearId: s.yearId,
        validFrom: TODAY,
      }).expect(403);
      await get(s.t1, '/routine/versions').expect(403);
    });

    it("the year's first version may start on its first day; later ones from today on", async () => {
      const first = (
        await post(s.admin, '/routine/versions', {
          academicYearId: s.yearId,
          validFrom: '2026-01-01',
          note: 'বার্ষিক রুটিন',
        }).expect(201)
      ).body as RoutineVersionView;
      expect(first).toMatchObject({
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
        state: 'CURRENT',
        note: 'বার্ষিক রুটিন',
        periodCount: 0,
        cellCount: 0,
      });
      v1 = first.id;
      const past = await post(s.admin, '/routine/versions', {
        academicYearId: s.yearId,
        validFrom: '2026-03-01',
      }).expect(422);
      expect(past.body.code).toBe('DATE_IN_PAST');
      const outside = await post(s.admin, '/routine/versions', {
        academicYearId: s.yearId,
        validFrom: '2027-01-05',
      }).expect(422);
      expect(outside.body.code).toBe('OUTSIDE_YEAR');
      const later = (
        await post(s.admin, '/routine/versions', {
          academicYearId: s.yearId,
          validFrom: '2026-07-01',
        }).expect(201)
      ).body as RoutineVersionView;
      expect(later.state).toBe('UPCOMING');
      const twice = await post(s.admin, '/routine/versions', {
        academicYearId: s.yearId,
        validFrom: '2026-07-01',
      }).expect(409);
      expect(twice.body.code).toBe('DUPLICATE');
      const list = (await get(s.admin, '/routine/versions').expect(200))
        .body as RoutineVersionsResponse;
      expect(list.versions.map((v) => [v.validFrom, v.validTo, v.state])).toEqual([
        ['2026-01-01', '2026-06-30', 'CURRENT'],
        ['2026-07-01', '2026-12-31', 'UPCOMING'],
      ]);
      // One not yet in force is deleted; the note is changed.
      await del(s.admin, `/routine/versions/${later.id}`).expect(204);
      const noted = (
        await patch(s.admin, `/routine/versions/${v1}`, { note: 'নতুন রুটিন' }).expect(200)
      ).body as RoutineVersionView;
      expect(noted.note).toBe('নতুন রুটিন');
      // Another institute's year: 404.
      const otherYear = await withTenant(h.prisma, s.other.tenantId, (tx) =>
        tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } }),
      );
      await post(s.admin, '/routine/versions', {
        academicYearId: otherYear.id,
        validFrom: TODAY,
      }).expect(404);
    });

    it('the bell is saved as a whole: Bangla digits, shifts, overlaps refused', async () => {
      const saved = (
        await put(s.admin, `/routine/versions/${v1}/bell`, { periods: BELL() }).expect(200)
      ).body as RoutineBellResponse;
      expect(saved.editable).toBe(true);
      expect(saved.periods.map((x) => [x.kind, x.startTime, x.endTime, x.shiftId])).toEqual([
        ['CLASS', '07:30', '08:10', s.morning],
        ['CLASS', '08:10', '08:50', s.morning],
        ['BREAK', '08:50', '09:10', null],
        ['CLASS', '09:10', '09:50', s.morning],
        ['CLASS', '12:30', '13:10', s.day],
        ['CLASS', '13:10', '13:50', s.day],
      ]);
      expect(saved.periods[2]!.label).toBe('টিফিন');
      expect(saved.shifts.map((x) => x.nameBn)).toEqual(['প্রভাতী', 'দিবা']);
      p = Object.fromEntries(saved.periods.map((x) => [x.startTime, x.id]));

      const overlap = BELL();
      overlap[1]!.startTime = '08:00';
      const bad = await put(s.admin, `/routine/versions/${v1}/bell`, { periods: overlap }).expect(
        400,
      );
      expect(bad.body.errors).toEqual([{ path: 'periods.1.startTime', message: 'overlap' }]);
      const shift = await put(s.admin, `/routine/versions/${v1}/bell`, {
        periods: [{ ...BELL()[0]!, shiftId: s.other.sectionId }],
      }).expect(422);
      expect(shift.body.code).toBe('UNKNOWN_SHIFT');
      // The accountant reads it, cannot save it.
      expect((await bell(v1, s.accountant)).periods).toHaveLength(6);
      await put(s.accountant, `/routine/versions/${v1}/bell`, { periods: BELL() }).expect(403);
      // Saving the same bell again keeps the ids.
      const again = (
        await put(s.admin, `/routine/versions/${v1}/bell`, {
          periods: saved.periods.map(({ cellCount: _, ...x }) => x),
        }).expect(200)
      ).body as RoutineBellResponse;
      expect(again.periods.map((x) => x.id)).toEqual(saved.periods.map((x) => x.id));
    });
  });

  describe('class rooms', () => {
    it('added (capacity in Bangla digits), renamed, a duplicate refused, an unused one deleted', async () => {
      const add = async (name: string, capacity: string | null = null) =>
        (await post(s.admin, '/routine/rooms', { name, capacity }).expect(201))
          .body as ClassRoomView;
      const r101 = await add('কক্ষ ১০১', '৪০');
      expect(r101).toMatchObject({ name: 'কক্ষ ১০১', capacity: 40, isActive: true, cellCount: 0 });
      const r102 = await add('কক্ষ ১০২');
      const lab = await add('ল্যাব');
      const gone = await add('পুরনো কক্ষ');
      rooms = { r101: r101.id, r102: r102.id, lab: lab.id };
      const dup = await post(s.admin, '/routine/rooms', { name: 'কক্ষ ১০১' }).expect(409);
      expect(dup.body.code).toBe('DUPLICATE');
      const renamed = (
        await patch(s.admin, `/routine/rooms/${lab.id}`, {
          name: 'বিজ্ঞান ল্যাব',
          sortOrder: 3,
        }).expect(200)
      ).body as ClassRoomView;
      expect(renamed).toMatchObject({ name: 'বিজ্ঞান ল্যাব', sortOrder: 3 });
      await del(s.admin, `/routine/rooms/${gone.id}`).expect(204);
      const list = (await get(s.accountant, '/routine/rooms').expect(200)).body as ClassRoomView[];
      expect(list.map((r) => r.name)).toEqual(['কক্ষ ১০১', 'কক্ষ ১০২', 'বিজ্ঞান ল্যাব']);
      await post(s.accountant, '/routine/rooms', { name: 'x' }).expect(403);
      await get(s.t1, '/routine/rooms').expect(403);
    });
  });

  describe('the editor and the save', () => {
    it("the editor: the section's shift's periods, subject teachers first, staff, rooms", async () => {
      const e = await editor(v1, s.six);
      expect(e).toMatchObject({ today: TODAY, editable: true, cells: [] });
      expect(e.section).toMatchObject({ id: s.six, shiftId: s.morning });
      expect(e.periods.map((x) => x.startTime)).toEqual(['07:30', '08:10', '08:50', '09:10']);
      expect(e.days).toEqual([6, 7, 1, 2, 3, 4]);
      expect(e.workingDays).toEqual([6, 7, 1, 2, 3, 4]);
      expect(e.subjects.find((x) => x.id === s.bangla6)!.teacherIds).toEqual([s.t1Id]);
      expect(e.subjects.find((x) => x.id === s.math6)!.teacherIds).toEqual([]);
      expect(e.staff.map((x) => x.id)).toEqual(
        expect.arrayContaining([s.adminId, s.t1Id, s.t2Id, s.t3Id]),
      );
      expect(e.staff.map((x) => x.id)).not.toContain(s.accountantId);
      expect(e.rooms.map((x) => x.id)).toEqual([rooms.r101, rooms.r102, rooms.lab]);
      // The day section's columns are the day shift's.
      expect((await editor(v1, s.seven)).periods.map((x) => x.startTime)).toEqual([
        '08:50',
        '12:30',
        '13:10',
      ]);
      await get(s.accountant, `/routine/versions/${v1}/editor?sectionId=${s.six}`).expect(403);
      await get(s.t1, `/routine/versions/${v1}/editor?sectionId=${s.six}`).expect(403);
    });

    it('saves a week; a retry is answered as saved; a stale revision is 409', async () => {
      const e = await editor(v1, s.six);
      const body = {
        revision: e.revision,
        cells: [
          cell({
            weekday: 6,
            periodId: p['07:30'],
            subjectId: s.bangla6,
            teacherId: s.t1Id,
            roomId: rooms.r101,
          }),
          // Any active teacher, not only the subject's (the screen warns).
          cell({ weekday: 7, periodId: p['07:30'], subjectId: s.math6, teacherId: s.t3Id }),
          cell({ weekday: 6, periodId: p['08:10'], note: ' খেলাধুলা ' }),
        ],
      };
      const saved = (await save(v1, s.six, body).expect(200)).body as RoutineSaveResponse;
      expect(saved.changed).toBe(3);
      expect(saved.revision).not.toBe(e.revision);
      expect(saved.cells).toHaveLength(3);
      expect(saved.cells.find((c) => c.periodId === p['08:10'])!.note).toBe('খেলাধুলা');
      // The same save again (a retry after a lost answer): answered as saved, nothing written.
      const retry = (await save(v1, s.six, body).expect(200)).body as RoutineSaveResponse;
      expect(retry).toMatchObject({ changed: 0, revision: saved.revision });
      // Other cells on the old revision: someone saved meanwhile.
      const stale = await save(v1, s.six, { revision: e.revision, cells: [] }).expect(409);
      expect(stale.body.code).toBe('ROUTINE_CHANGED');
      expect((await editor(v1, s.six)).cells).toHaveLength(3);
    });

    it('every 422 names the cell', async () => {
      await patch(s.admin, `/routine/rooms/${rooms.r102}`, { isActive: false }).expect(200);
      const cases: [Partial<RoutineCellInput>, string][] = [
        [cell({ weekday: 5, periodId: p['09:10'], subjectId: s.math6 }), 'OFF_DAY'],
        [cell({ weekday: 1, periodId: p['08:50'], subjectId: s.math6 }), 'PERIOD_IS_BREAK'],
        [cell({ weekday: 1, periodId: p['12:30'], subjectId: s.math6 }), 'OTHER_SHIFT'],
        [cell({ weekday: 1, periodId: s.other.versionId, subjectId: s.math6 }), 'UNKNOWN_PERIOD'],
        [cell({ weekday: 1, periodId: p['09:10'], subjectId: s.bangla7 }), 'UNKNOWN_SUBJECT'],
        [
          cell({ weekday: 1, periodId: p['09:10'], note: 'x', teacherId: s.accountantId }),
          'NOT_STAFF',
        ],
        [
          cell({ weekday: 1, periodId: p['09:10'], note: 'x', teacherId: s.guardianId }),
          'NOT_STAFF',
        ],
        // A teacher with an active membership in another institute only.
        [
          cell({ weekday: 1, periodId: p['09:10'], note: 'x', teacherId: s.other.teacherId }),
          'NOT_STAFF',
        ],
        [
          cell({ weekday: 1, periodId: p['09:10'], note: 'x', roomId: rooms.r102 }),
          'ROOM_INACTIVE',
        ],
        [
          cell({ weekday: 1, periodId: p['09:10'], note: 'x', roomId: s.other.roomId }),
          'UNKNOWN_ROOM',
        ],
      ];
      for (const [c, code] of cases) {
        const res = await save(v1, s.six, await withCells(v1, s.six, [c])).expect(422);
        expect(res.body.code, code).toBe(code);
        expect(res.body.cell).toEqual({ weekday: c.weekday, periodId: c.periodId });
      }
      await patch(s.admin, `/routine/rooms/${rooms.r102}`, { isActive: true }).expect(200);
      // An empty cell: the schema refuses it.
      await save(
        v1,
        s.six,
        await withCells(v1, s.six, [cell({ weekday: 1, periodId: p['09:10'] })]),
      ).expect(400);
    });

    it('a teacher or a room in another section at that time: 409 with the other section', async () => {
      const e = await editor(v1, s.sixB);
      expect(e.busy).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            weekday: 6,
            periodId: p['07:30'],
            teacherId: s.t1Id,
            roomId: rooms.r101,
            sectionId: s.six,
          }),
        ]),
      );
      const teacher = await save(v1, s.sixB, {
        revision: e.revision,
        cells: [cell({ weekday: 6, periodId: p['07:30'], subjectId: s.math6, teacherId: s.t1Id })],
      }).expect(409);
      expect(teacher.body.code).toBe('ROUTINE_CONFLICT');
      expect(teacher.body.conflicts).toEqual([
        expect.objectContaining({
          weekday: 6,
          periodId: p['07:30'],
          kind: 'TEACHER',
          teacher: expect.objectContaining({ id: s.t1Id, nameBn: 'রফিকুল ইসলাম' }),
          section: expect.objectContaining({ id: s.six, name: 'ক' }),
        }),
      ]);
      const both = await save(v1, s.sixB, {
        revision: e.revision,
        cells: [
          cell({
            weekday: 6,
            periodId: p['07:30'],
            subjectId: s.math6,
            teacherId: s.t1Id,
            roomId: rooms.r101,
          }),
        ],
      }).expect(409);
      expect((both.body.conflicts as RoutineConflictView[]).map((c) => c.kind)).toEqual([
        'TEACHER',
        'ROOM',
      ]);
      expect((both.body.conflicts as RoutineConflictView[])[1]!.room?.id).toBe(rooms.r101);
      // The other period, or another teacher and room: saved.
      await save(v1, s.sixB, {
        revision: e.revision,
        cells: [
          cell({
            weekday: 6,
            periodId: p['07:30'],
            subjectId: s.math6,
            teacherId: s.t2Id,
            roomId: rooms.r102,
          }),
          cell({
            weekday: 6,
            periodId: p['09:10'],
            subjectId: s.bangla6,
            teacherId: s.t1Id,
            roomId: rooms.r101,
          }),
        ],
      }).expect(200);
    });

    it('two saves at once giving one teacher two sections: one is saved, the other 409', async () => {
      const [a, b] = await Promise.all([
        withCells(v1, s.six, [
          cell({ weekday: 1, periodId: p['09:10'], subjectId: s.math6, teacherId: s.t3Id }),
        ]),
        withCells(v1, s.sixB, [
          cell({ weekday: 1, periodId: p['09:10'], subjectId: s.math6, teacherId: s.t3Id }),
        ]),
      ]);
      const results = await Promise.all([save(v1, s.six, a), save(v1, s.sixB, b)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const lost = results.find((r) => r.status === 409)!;
      expect(lost.body.code).toBe('ROUTINE_CONFLICT');
      expect(lost.body.conflicts[0]).toMatchObject({ kind: 'TEACHER', weekday: 1 });
      const t3 = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.routineEntry.count({ where: { teacherId: s.t3Id, weekday: 1 } }),
      );
      expect(t3).toBe(1);
      // Clear it again (the section that won).
      const winner = results[0]!.status === 200 ? s.six : s.sixB;
      const e = await editor(v1, winner);
      await save(v1, winner, {
        revision: e.revision,
        cells: e.cells.filter((c) => !(c.weekday === 1 && c.periodId === p['09:10'])),
      }).expect(200);
    });

    it('the day section gets its own week', async () => {
      const e = await editor(v1, s.seven);
      await save(v1, s.seven, {
        revision: e.revision,
        cells: [
          cell({
            weekday: 6,
            periodId: p['12:30'],
            subjectId: s.bangla7,
            teacherId: s.t1Id,
            roomId: rooms.r101,
          }),
        ],
      }).expect(200);
    });

    it("the database's keys are told apart by name: a section's slot, a teacher's, a room's", async () => {
      // A writer that skipped the version's lock meets the keys themselves; the save tells them
      // apart (a section's slot: its week saved meanwhile; a teacher's or a room's: a clash).
      const insert = (over: {
        sectionId: string;
        weekday: number;
        periodId: string;
        teacherId?: string;
        roomId?: string;
      }) =>
        withTenant(h.prisma, s.tenantId, (tx) =>
          tx.routineEntry.create({
            data: {
              tenantId: s.tenantId,
              versionId: v1,
              classLevelId: s.class6,
              note: 'x',
              ...over,
            },
          }),
        ).then(
          () => 'saved',
          (error: unknown) => routineUniqueViolation(error),
        );
      // 6 ক has Saturday's first period already.
      expect(await insert({ sectionId: s.six, weekday: 6, periodId: p['07:30']! })).toBe('SECTION');
      // Kamal Uddin teaches 6 ক on Sunday's first period; 6 খ is free then.
      expect(
        await insert({ sectionId: s.sixB, weekday: 7, periodId: p['07:30']!, teacherId: s.t3Id }),
      ).toBe('TEACHER');
      // Room 101 holds 6 খ on Saturday at 09:10; 6 ক is free then.
      expect(
        await insert({ sectionId: s.six, weekday: 6, periodId: p['09:10']!, roomId: rooms.r101 }),
      ).toBe('ROOM');
    });
  });

  describe('the weeks', () => {
    it("a section's week: its teachers, the accountant and the admin; others 403", async () => {
      const w = await week(s.t1, `/routine/sections/${s.six}/week`);
      expect(w).toMatchObject({ kind: 'section', today: TODAY, todayWeekday: 3, todayOff: null });
      expect(w.version?.id).toBe(v1);
      expect(w.section?.id).toBe(s.six);
      expect(w.days).toEqual([6, 7, 1, 2, 3, 4]);
      expect(w.periods.map((x) => x.startTime)).toEqual(['07:30', '08:10', '08:50', '09:10']);
      expect(w.cells.map((c) => [c.weekday, c.periodId])).toEqual(
        expect.arrayContaining([
          [6, p['07:30']],
          [7, p['07:30']],
          [6, p['08:10']],
        ]),
      );
      const first = w.cells.find((c) => c.weekday === 6 && c.periodId === p['07:30'])!;
      expect(first.subject?.id).toBe(s.bangla6);
      expect(first.teacher).toMatchObject({ id: s.t1Id, nameBn: 'রফিকুল ইসলাম', active: true });
      expect(first.room?.name).toBe('কক্ষ ১০১');
      expect(w.print.classTeacher?.nameBn).toBe('রফিকুল ইসলাম');
      expect(w.print.institute.name).toBe('Test Institute');
      await get(s.accountant, `/routine/sections/${s.six}/week`).expect(200);
      await get(s.t2, `/routine/sections/${s.sixB}/week`).expect(200);
      const not = await get(s.t2, `/routine/sections/${s.six}/week`).expect(403);
      expect(not.body.code).toBe('NOT_ASSIGNED');
      // A teacher with a class in a section may open its week (t3 teaches 6 ক on Sunday).
      await get(s.t3, `/routine/sections/${s.six}/week`).expect(200);
      await get(s.t3, `/routine/sections/${s.seven}/week`).expect(403);
    });

    it("a teacher's week: their own (my week too), or anyone's for the office", async () => {
      const mine = await week(s.t1, `/routine/teachers/${s.t1Id}/week`);
      expect(mine.kind).toBe('teacher');
      expect(mine.teacher).toMatchObject({ id: s.t1Id, nameBn: 'রফিকুল ইসলাম' });
      expect(mine.cells.map((c) => [c.weekday, c.periodId, c.section.id]).sort()).toEqual(
        [
          [6, p['07:30'], s.six],
          [6, p['09:10'], s.sixB],
          [6, p['12:30'], s.seven],
        ].sort(),
      );
      // Both shifts' periods: the teacher teaches in each.
      expect(mine.periods).toHaveLength(6);
      await get(s.t1, `/routine/teachers/${s.t2Id}/week`).expect(403);
      await get(s.admin, `/routine/teachers/${s.t2Id}/week`).expect(200);
      await get(s.accountant, `/routine/teachers/${s.t1Id}/week`).expect(200);
      const my = await week(s.t1, '/routine/my-week');
      expect(my.kind).toBe('my');
      expect(my.cells).toHaveLength(3);
      // The sections the teacher may open: theirs and those they teach in.
      expect(my.sections.map((x) => x.id).sort()).toEqual([s.six, s.sixB, s.seven].sort());
      // The accountant has no classes: an empty week.
      expect((await week(s.accountant, '/routine/my-week')).cells).toEqual([]);
      await get(s.guardian, '/routine/my-week').expect(403);
      await get(s.admin, `/routine/teachers/${s.guardianId}/week`).expect(404);
    });

    it("a room's week and the master routine: the office only", async () => {
      const room = await week(s.admin, `/routine/rooms/${rooms.r101}/week`);
      expect(room.kind).toBe('room');
      expect(room.room?.id).toBe(rooms.r101);
      expect(room.cells.map((c) => c.section.id).sort()).toEqual([s.six, s.sixB, s.seven].sort());
      const master = await week(s.accountant, '/routine/master');
      expect(master.kind).toBe('master');
      expect(master.sections.map((x) => x.id)).toEqual([s.six, s.sixB, s.seven]);
      expect(master.periods).toHaveLength(6);
      expect(master.cells.length).toBeGreaterThanOrEqual(6);
      await get(s.t1, '/routine/master').expect(403);
      await get(s.t1, `/routine/rooms/${rooms.r101}/week`).expect(403);
    });

    it('the CSV: a row per cell, Bangla or English, ASCII digits; as the week allows', async () => {
      const res = await get(s.admin, `/routine/csv?kind=section&id=${s.six}`).expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain('attachment');
      const text = res.text;
      expect(text.charCodeAt(0)).toBe(0xfeff);
      const lines = text.slice(1).trim().split('\r\n');
      expect(lines[0]).toBe('দিন,পিরিয়ড,সময়,শ্রেণি,শাখা,বিষয়,শিক্ষক,কক্ষ,মন্তব্য');
      expect(lines).toHaveLength(4);
      expect(lines[1]).toContain('শনিবার,1,07:30-08:10');
      expect(lines[1]).toContain('রফিকুল ইসলাম');
      const en = await get(s.admin, `/routine/csv?kind=teacher&id=${s.t1Id}&locale=en`).expect(200);
      expect(en.text.slice(1).split('\r\n')[0]).toBe(
        'Day,Period,Time,Class,Section,Subject,Teacher,Room,Note',
      );
      expect(en.text).toContain('Saturday');
      await get(s.t1, `/routine/csv?kind=my`).expect(200);
      await get(s.t1, `/routine/csv?kind=master`).expect(403);
      await get(s.t2, `/routine/csv?kind=section&id=${s.six}`).expect(403);
      await get(s.admin, `/routine/csv?kind=section`).expect(400);
    });
  });

  describe('versions in time', () => {
    it('a new version from today copies the bell and every cell; the old one is past, read only', async () => {
      const before = (await bell(v1)).version;
      const v = (
        await post(s.admin, '/routine/versions', {
          academicYearId: s.yearId,
          validFrom: TODAY,
          copyFromId: v1,
        }).expect(201)
      ).body as RoutineVersionView;
      v2 = v.id;
      expect(v).toMatchObject({ state: 'CURRENT', periodCount: 6, cellCount: before.cellCount });
      const old = await bell(v1);
      expect(old.version).toMatchObject({ state: 'PAST', validTo: '2026-06-16' });
      expect(old.editable).toBe(false);
      const ro = await put(s.admin, `/routine/versions/${v1}/bell`, { periods: BELL() }).expect(
        409,
      );
      expect(ro.body.code).toBe('READ_ONLY');
      const e = await editor(v1, s.six);
      expect(e.editable).toBe(false);
      expect(
        (await save(v1, s.six, { revision: e.revision, cells: [] }).expect(409)).body.code,
      ).toBe('READ_ONLY');
      expect(
        (await patch(s.admin, `/routine/versions/${v1}`, { note: 'x' }).expect(409)).body.code,
      ).toBe('READ_ONLY');
      expect((await del(s.admin, `/routine/versions/${v1}`).expect(409)).body.code).toBe(
        'VERSION_IN_FORCE',
      );
      // The weeks open on today's version; a date picks the one in force then.
      expect((await week(s.t1, `/routine/sections/${s.six}/week`)).version?.id).toBe(v2);
      const march = await week(s.t1, `/routine/sections/${s.six}/week?date=2026-03-01`);
      expect(march.version?.id).toBe(v1);
      expect(march.versions.map((x) => x.id)).toEqual([v1, v2]);
      const copied = await editor(v2, s.six);
      expect(copied.cells).toHaveLength(3);
      expect(copied.periods.map((x) => x.startTime)).toEqual(['07:30', '08:10', '08:50', '09:10']);
      expect(copied.periods.map((x) => x.id)).not.toContain(p['07:30']);
    });

    it('a used period stays; the whole bell moves ten minutes in one save', async () => {
      const b = await bell(v2);
      const used = b.periods.find((x) => x.startTime === '07:30')!;
      expect(used.cellCount).toBeGreaterThan(0);
      const without = b.periods.filter((x) => x.id !== used.id).map(({ cellCount: _, ...x }) => x);
      const res = await put(s.admin, `/routine/versions/${v2}/bell`, { periods: without }).expect(
        409,
      );
      expect(res.body.code).toBe('PERIOD_IN_USE');
      // A used class period cannot become a break.
      const kind = b.periods.map(({ cellCount: _, ...x }) =>
        x.id === used.id ? { ...x, kind: 'BREAK' } : x,
      );
      expect(
        (await put(s.admin, `/routine/versions/${v2}/bell`, { periods: kind }).expect(409)).body
          .code,
      ).toBe('PERIOD_IN_USE');
      // Nor move to another shift: its cells are of the morning's sections.
      const shift = b.periods.map(({ cellCount: _, ...x }) =>
        x.id === used.id ? { ...x, shiftId: s.day } : x,
      );
      expect(
        (await put(s.admin, `/routine/versions/${v2}/bell`, { periods: shift }).expect(409)).body,
      ).toMatchObject({ code: 'PERIOD_IN_USE', periodId: used.id });
      const plus10 = (t: string) => {
        const [hh, mm] = t.split(':').map(Number) as [number, number];
        const m = hh * 60 + mm + 10;
        return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      };
      const moved = (
        await put(s.admin, `/routine/versions/${v2}/bell`, {
          periods: b.periods.map(({ cellCount: _, ...x }) => ({
            ...x,
            startTime: plus10(x.startTime),
            endTime: plus10(x.endTime),
          })),
        }).expect(200)
      ).body as RoutineBellResponse;
      expect(moved.periods.map((x) => x.startTime)).toEqual([
        '07:40',
        '08:20',
        '09:00',
        '09:20',
        '12:40',
        '13:20',
      ]);
      expect(moved.periods.map((x) => x.id)).toEqual(b.periods.map((x) => x.id));
      // A used room is deactivated, not deleted.
      expect((await del(s.admin, `/routine/rooms/${rooms.r101}`).expect(409)).body.code).toBe(
        'IN_USE',
      );
    });

    it("an overlap the request's schema would refuse meets the trigger: 422 BELL_OVERLAP", async () => {
      // The schema refuses overlapping periods before the service; called directly (as a job
      // would), the service meets the database's trigger and answers by its SQLSTATE (23P01).
      const b = await bell(v2);
      const periods = b.periods.map(({ cellCount: _, ...x }) => x);
      const first = periods[0]!;
      const overlapping = [
        ...periods,
        { ...first, id: null, kind: 'BREAK' as const, label: null, shiftId: null },
      ];
      const error = await h.app
        .get(TenantJobRunner)
        .run(s.tenantId, () => h.app.get(RoutineSetupService).saveBell(v2, overlapping), {
          actorUserId: s.adminId,
        })
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(422);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'BELL_OVERLAP' });
      // Nothing was saved.
      expect((await bell(v2)).periods.map((x) => x.id)).toEqual(periods.map((x) => x.id));
    });

    it("another year's version copies the bell only; this year's section is not in it", async () => {
      const next = (
        await post(s.admin, '/routine/versions', {
          academicYearId: s.nextYearId,
          validFrom: '2027-01-01',
          copyFromId: v2,
        }).expect(201)
      ).body as RoutineVersionView;
      expect(next).toMatchObject({ state: 'UPCOMING', periodCount: 6, cellCount: 0 });
      const res = await get(
        s.admin,
        `/routine/versions/${next.id}/editor?sectionId=${s.six}`,
      ).expect(422);
      expect(res.body.code).toBe('NOT_IN_YEAR');
      await editor(next.id, s.nextYearSection);
      const list = (await get(s.admin, `/routine/versions?yearId=${s.nextYearId}`).expect(200))
        .body as RoutineVersionsResponse;
      expect(list.versions.map((v) => v.id)).toEqual([next.id]);
      // Not yet in force: deleted with its bell.
      await del(s.admin, `/routine/versions/${next.id}`).expect(204);
    });
  });

  describe('setup deletes: what the routine uses', () => {
    // Before, the database's keys refused these deletes with a bare REFERENCE_CONFLICT; now each
    // is 409 IN_USE with the routine's count, and the lists carry it (the screens disable Delete).
    it('a section or a subject with routine cells only', async () => {
      const sixC = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.section.create({
          data: {
            tenantId: s.tenantId,
            academicYearId: s.yearId,
            classLevelId: s.class6,
            name: 'গ',
            shiftId: s.morning,
          },
        }),
      );
      const period = (await bell(v2)).periods.find(
        (x) => x.kind === 'CLASS' && x.shiftId === s.morning,
      )!;
      const e = await editor(v2, sixC.id);
      await save(v2, sixC.id, {
        revision: e.revision,
        cells: [cell({ weekday: 1, periodId: period.id, subjectId: s.math6 })],
      }).expect(200);
      const section = await del(s.admin, `/setup/sections/${sixC.id}`).expect(409);
      expect(section.body).toMatchObject({
        code: 'IN_USE',
        usage: { enrolments: 0, attendance: 0, teachers: 0, subjectTeachers: 0, routine: 1 },
      });
      const sections = (
        await get(s.admin, `/setup/sections?academicYearId=${s.yearId}`).expect(200)
      ).body as { id: string; usage: { routine: number } }[];
      expect(sections.find((x) => x.id === sixC.id)!.usage.routine).toBe(1);
      const subject = await del(s.admin, `/setup/subjects/${s.math6}`).expect(409);
      expect(subject.body).toMatchObject({ code: 'IN_USE', usage: { subjectTeachers: 0 } });
      expect(subject.body.usage.routine).toBeGreaterThan(1);
      // Its week emptied, the section goes.
      const emptied = await editor(v2, sixC.id);
      await save(v2, sixC.id, { revision: emptied.revision, cells: [] }).expect(200);
      await del(s.admin, `/setup/sections/${sixC.id}`).expect(204);
    });

    it("a shift in a bell, a past version's too, until no bell has it", async () => {
      const evening = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.shift.create({
          data: {
            tenantId: s.tenantId,
            nameBn: 'সান্ধ্য',
            nameEn: 'Evening',
            startTime: new Date('1970-01-01T17:00:00.000Z'),
            endTime: new Date('1970-01-01T20:00:00.000Z'),
            sortOrder: 3,
          },
        }),
      );
      const periods = (await bell(v2)).periods.map(({ cellCount: _, ...x }) => x);
      await put(s.admin, `/routine/versions/${v2}/bell`, {
        periods: [
          ...periods,
          { kind: 'CLASS', label: null, shiftId: evening.id, startTime: '17:30', endTime: '18:10' },
        ],
      }).expect(200);
      const refused = await del(s.admin, `/setup/shifts/${evening.id}`).expect(409);
      expect(refused.body).toMatchObject({
        code: 'IN_USE',
        usage: { sections: 0, routinePeriods: 1 },
      });
      const shifts = (await get(s.admin, '/setup/shifts').expect(200)).body as {
        id: string;
        usage: { routinePeriods: number };
      }[];
      expect(shifts.find((x) => x.id === evening.id)!.usage.routinePeriods).toBe(1);
      // Out of the bell (no cell on it), the shift goes.
      await put(s.admin, `/routine/versions/${v2}/bell`, { periods }).expect(200);
      await del(s.admin, `/setup/shifts/${evening.id}`).expect(204);
      // The morning's periods count in the past version's bell too (3 there, 3 today).
      const morning = await del(s.admin, `/setup/shifts/${s.morning}`).expect(409);
      expect(morning.body.usage.routinePeriods).toBe(6);
    });

    it('a year with only a routine version, until the version is deleted', async () => {
      const year = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.academicYear.create({
          data: {
            tenantId: s.tenantId,
            name: '2028',
            startDate: new Date('2028-01-01'),
            endDate: new Date('2028-12-31'),
          },
        }),
      );
      const v = (
        await post(s.admin, '/routine/versions', {
          academicYearId: year.id,
          validFrom: '2028-01-01',
        }).expect(201)
      ).body as RoutineVersionView;
      const refused = await del(s.admin, `/setup/academic-years/${year.id}`).expect(409);
      expect(refused.body).toMatchObject({
        code: 'IN_USE',
        usage: { sections: 0, enrolments: 0, routineVersions: 1 },
      });
      const years = (await get(s.admin, '/setup/academic-years').expect(200)).body as {
        id: string;
        routineVersionCount: number;
      }[];
      expect(years.find((x) => x.id === year.id)!.routineVersionCount).toBe(1);
      await del(s.admin, `/routine/versions/${v.id}`).expect(204);
      await del(s.admin, `/setup/academic-years/${year.id}`).expect(204);
    });
  });

  describe('the guardian', () => {
    it("sees their child's section week only", async () => {
      const w = (await get(s.guardian, `/me/children/${s.child}/routine`).expect(200))
        .body as RoutineWeek;
      expect(w.kind).toBe('section');
      expect(w.section?.id).toBe(s.six);
      expect(w.cells.length).toBeGreaterThan(0);
      expect(w.cells[0]!.teacher).not.toBeNull();
      await get(s.guardian, `/me/children/${s.otherChild}/routine`).expect(404);
      await get(s.t1, `/me/children/${s.child}/routine`).expect(403);
      await get(s.guardian, `/routine/sections/${s.six}/week`).expect(403);
    });

    it("two children: each sees their own section's week", async () => {
      const one = await week(s.guardian, `/me/children/${s.child}/routine`);
      const two = await week(s.guardian, `/me/children/${s.child2}/routine`);
      expect(one.section?.id).toBe(s.six);
      expect(two.section?.id).toBe(s.seven);
      expect(two.cells.length).toBeGreaterThan(0);
      expect(new Set(one.cells.map((c) => c.section.id))).toEqual(new Set([s.six]));
      expect(new Set(two.cells.map((c) => c.section.id))).toEqual(new Set([s.seven]));
    });

    it('a child moved to another section sees only that section', async () => {
      const move = (sectionId: string) =>
        withTenant(h.prisma, s.tenantId, (tx) =>
          tx.enrolment.updateMany({
            where: { studentId: s.child, academicYearId: s.yearId },
            data: { sectionId },
          }),
        );
      await move(s.sixB);
      try {
        const w = await week(s.guardian, `/me/children/${s.child}/routine`);
        expect(w.section?.id).toBe(s.sixB);
        expect(w.cells.length).toBeGreaterThan(0);
        expect(new Set(w.cells.map((c) => c.section.id))).toEqual(new Set([s.sixB]));
      } finally {
        await move(s.six);
      }
    });

    it('a child who has left (not ACTIVE) has no routine, as for the notices', async () => {
      const status = (value: 'ACTIVE' | 'TRANSFERRED') =>
        withTenant(h.prisma, s.tenantId, (tx) =>
          tx.student.update({ where: { id: s.child2 }, data: { status: value } }),
        );
      await status('TRANSFERRED');
      try {
        const w = await week(s.guardian, `/me/children/${s.child2}/routine`);
        expect(w.section).toBeNull();
        expect(w.cells).toEqual([]);
      } finally {
        await status('ACTIVE');
      }
    });
  });

  describe('another institute', () => {
    it('its ids are not found here', async () => {
      await get(s.admin, `/routine/versions/${s.other.versionId}/bell`).expect(404);
      await get(s.admin, `/routine/versions/${s.other.versionId}/editor?sectionId=${s.six}`).expect(
        404,
      );
      await put(s.admin, `/routine/versions/${s.other.versionId}/bell`, { periods: [] }).expect(
        404,
      );
      await get(s.admin, `/routine/sections/${s.other.sectionId}/week`).expect(404);
      await get(s.admin, `/routine/rooms/${s.other.roomId}/week`).expect(404);
      await patch(s.admin, `/routine/rooms/${s.other.roomId}`, { name: 'x' }).expect(404);
      await del(s.admin, `/routine/rooms/${s.other.roomId}`).expect(404);
      await del(s.admin, `/routine/versions/${s.other.versionId}`).expect(404);
      const e = await editor(v1, s.six);
      await save(s.other.versionId, s.six, { revision: e.revision, cells: [] }).expect(404);
      await get(s.admin, `/routine/sections/${s.six}/week?versionId=${s.other.versionId}`).expect(
        404,
      );
    });
  });

  describe('the audit', () => {
    it('every write is recorded', async () => {
      expect((await audits('class_room')).map((a) => a.action)).toEqual(
        expect.arrayContaining(['CREATE', 'UPDATE', 'DELETE']),
      );
      const versions = await audits('routine_version');
      expect(versions.map((a) => a.action)).toEqual(
        expect.arrayContaining(['CREATE', 'UPDATE', 'DELETE']),
      );
      const bells = await audits('routine_bell');
      expect(bells.length).toBeGreaterThanOrEqual(2);
      expect(bells[0]!.entityId).toBe(v1);
      const weeks = await audits('routine_week');
      const first = weeks.find((a) => a.entityId === s.six)!;
      expect(first.newValues).toMatchObject({ versionId: v1 });
      expect(first.actorUserId).toBe(s.adminId);
    });
  });
});
