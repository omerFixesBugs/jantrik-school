import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// The class routine (build program item 9, docs/plans/class-routine.md): forced RLS on
// class_rooms, routine_versions, routine_periods and routine_entries in two institutes; the grants
// (UPDATE by column, the fixed columns refused); the composite keys across institutes, versions and
// classes; the CHECKs; the three conflict keys (section, teacher, room in one place per period and
// day), each also under two concurrent transactions; and the bell's no-overlap trigger, also under
// two concurrent transactions and for a whole bell moved in one deferred save. Runs as jantrik_app.

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const OVERLAP = /ROUTINE_PERIOD_OVERLAP/;

/** A wall-clock time as Prisma sends a `time` column. */
const at = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00Z`);

interface School {
  tenantId: string;
  yearId: string;
  versionId: string;
  /** A second version of the same year (its own bell). */
  laterVersionId: string;
  classId: string;
  otherClassId: string;
  sections: [string, string];
  otherClassSection: string;
  subjectId: string;
  otherClassSubjectId: string;
  shiftId: string;
  /** p1 07:00–07:40, p2 07:40–08:20 (CLASS); brk 08:20–08:40 (BREAK). */
  p1: string;
  p2: string;
  brk: string;
  /** A period of the later version. */
  q1: string;
  roomId: string;
  room2Id: string;
  teachers: [string, string];
}

describe('class routine RLS', () => {
  let app: PrismaClient;
  let a: School;
  let b: School;

  const inTenant = <T>(s: School, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, s.tenantId, fn);

  const school = async (): Promise<School> => {
    const t = await createTenant(app);
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const [cls, other] = await tx.classLevel.findMany({ orderBy: { sortOrder: 'asc' }, take: 2 });
      const shift = await tx.shift.create({
        data: {
          tenantId: t.id,
          nameBn: 'প্রভাতী',
          nameEn: 'Morning',
          startTime: at('07:00'),
          endTime: at('12:00'),
        },
      });
      const section = (classLevelId: string, name: string) =>
        tx.section.create({
          data: { tenantId: t.id, academicYearId: year.id, classLevelId, name, shiftId: shift.id },
        });
      const s1 = await section(cls!.id, 'ক');
      const s2 = await section(cls!.id, 'খ');
      const s3 = await section(other!.id, 'ক');
      const subject = (classLevelId: string, code: string) =>
        tx.subject.create({
          data: { tenantId: t.id, classLevelId, code, nameBn: code, nameEn: code },
        });
      const subj = await subject(cls!.id, 'RT-BAN');
      const otherSubj = await subject(other!.id, 'RT-ENG');
      const version = await tx.routineVersion.create({
        data: { tenantId: t.id, academicYearId: year.id, validFrom: year.startDate },
      });
      const later = await tx.routineVersion.create({
        data: {
          tenantId: t.id,
          academicYearId: year.id,
          validFrom: new Date(year.startDate.getTime() + 180 * 86_400_000),
        },
      });
      const period = (
        versionId: string,
        start: string,
        end: string,
        kind: 'CLASS' | 'BREAK' = 'CLASS',
      ) =>
        tx.routinePeriod.create({
          data: { tenantId: t.id, versionId, kind, startTime: at(start), endTime: at(end) },
        });
      const p1 = await period(version.id, '07:00', '07:40');
      const p2 = await period(version.id, '07:40', '08:20');
      const brk = await period(version.id, '08:20', '08:40', 'BREAK');
      const q1 = await period(later.id, '07:00', '07:45');
      const room = await tx.classRoom.create({ data: { tenantId: t.id, name: '১০১' } });
      const room2 = await tx.classRoom.create({ data: { tenantId: t.id, name: '১০২' } });
      const teachers: string[] = [];
      for (const name of ['Karim', 'Nasrin']) {
        const [user] = await tx.$queryRaw<{ id: string }[]>`
          SELECT app_find_or_create_user(${randomPhone()}, ${name}, NULL)::text AS id`;
        await tx.membership.create({ data: { tenantId: t.id, userId: user!.id, role: 'TEACHER' } });
        teachers.push(user!.id);
      }
      return {
        tenantId: t.id,
        yearId: year.id,
        versionId: version.id,
        laterVersionId: later.id,
        classId: cls!.id,
        otherClassId: other!.id,
        sections: [s1.id, s2.id],
        otherClassSection: s3.id,
        subjectId: subj.id,
        otherClassSubjectId: otherSubj.id,
        shiftId: shift.id,
        p1: p1.id,
        p2: p2.id,
        brk: brk.id,
        q1: q1.id,
        roomId: room.id,
        room2Id: room2.id,
        teachers: teachers as [string, string],
      };
    });
  };

  const cellData = (
    s: School,
    over: Partial<Prisma.RoutineEntryUncheckedCreateInput> = {},
  ): Prisma.RoutineEntryUncheckedCreateInput => ({
    tenantId: s.tenantId,
    versionId: s.versionId,
    periodId: s.p1,
    sectionId: s.sections[0],
    classLevelId: s.classId,
    weekday: 6,
    subjectId: s.subjectId,
    ...over,
  });
  const addCell = (s: School, over: Partial<Prisma.RoutineEntryUncheckedCreateInput> = {}) =>
    inTenant(s, (tx) => tx.routineEntry.create({ data: cellData(s, over) }));
  const clearCells = (s: School) => inTenant(s, (tx) => tx.routineEntry.deleteMany());
  const addPeriod = (s: School, start: string, end: string, versionId = s.versionId) =>
    inTenant(s, (tx) =>
      tx.routinePeriod.create({
        data: {
          tenantId: s.tenantId,
          versionId,
          kind: 'CLASS',
          startTime: at(start),
          endTime: at(end),
        },
      }),
    );

  beforeAll(async () => {
    app = appClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('no context sees nothing', async () => {
    await addCell(a);
    expect(await app.classRoom.findMany()).toEqual([]);
    expect(await app.routineVersion.findMany()).toEqual([]);
    expect(await app.routinePeriod.findMany()).toEqual([]);
    expect(await app.routineEntry.findMany()).toEqual([]);
    await clearCells(a);
  });

  it("another institute sees, changes and writes none of A's rows", async () => {
    await addCell(a);
    await inTenant(b, async (tx) => {
      const ids = { a: a.tenantId };
      expect(await tx.classRoom.findMany({ where: { tenantId: ids.a } })).toEqual([]);
      expect(await tx.routineVersion.findMany({ where: { tenantId: ids.a } })).toEqual([]);
      expect(await tx.routinePeriod.findMany({ where: { tenantId: ids.a } })).toEqual([]);
      expect(await tx.routineEntry.findMany({ where: { tenantId: ids.a } })).toEqual([]);
      expect(
        (await tx.classRoom.updateMany({ where: { id: a.roomId }, data: { name: 'x' } })).count,
      ).toBe(0);
      expect(
        (await tx.routineVersion.updateMany({ where: { id: a.versionId }, data: { note: 'x' } }))
          .count,
      ).toBe(0);
      expect(
        (await tx.routinePeriod.updateMany({ where: { id: a.p1 }, data: { label: 'x' } })).count,
      ).toBe(0);
      expect(
        (await tx.routineEntry.updateMany({ where: { tenantId: ids.a }, data: { note: 'x' } }))
          .count,
      ).toBe(0);
      expect((await tx.routineEntry.deleteMany({ where: { tenantId: ids.a } })).count).toBe(0);
    });
    // Rows for institute A written while in B: refused by the policy.
    await expect(
      inTenant(b, (tx) => tx.classRoom.create({ data: { tenantId: a.tenantId, name: 'x' } })),
    ).rejects.toThrow(RLS);
    await expect(
      inTenant(b, (tx) => tx.routineEntry.create({ data: cellData(a, { weekday: 1 }) })),
    ).rejects.toThrow(RLS);
    // B's own rows naming A's version, period, section, subject, room or shift: the keys find none.
    await expect(addCell(b, { versionId: a.versionId, periodId: a.p1 })).rejects.toThrow(FK);
    await expect(addCell(b, { periodId: a.p1 })).rejects.toThrow(FK);
    await expect(addCell(b, { sectionId: a.sections[0] })).rejects.toThrow(FK);
    await expect(addCell(b, { subjectId: a.subjectId })).rejects.toThrow(FK);
    await expect(addCell(b, { roomId: a.roomId })).rejects.toThrow(FK);
    await expect(
      inTenant(b, (tx) =>
        tx.routinePeriod.create({
          data: {
            tenantId: b.tenantId,
            versionId: b.versionId,
            kind: 'CLASS',
            shiftId: a.shiftId,
            startTime: at('15:00'),
            endTime: at('15:40'),
          },
        }),
      ),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(b, (tx) =>
        tx.routineVersion.create({
          data: {
            tenantId: b.tenantId,
            academicYearId: a.yearId,
            validFrom: new Date('2026-03-01'),
          },
        }),
      ),
    ).rejects.toThrow(FK);
    await clearCells(a);
  });

  it('a cell is of its own version’s period and of its section’s class', async () => {
    // A period of the later version in a cell of the first.
    await expect(addCell(a, { periodId: a.q1 })).rejects.toThrow(FK);
    // A subject of another class.
    await expect(addCell(a, { subjectId: a.otherClassSubjectId })).rejects.toThrow(FK);
    // A section with another class's id.
    await expect(addCell(a, { sectionId: a.otherClassSection })).rejects.toThrow(FK);
    // The later version's cell on its own period is fine.
    await addCell(a, { versionId: a.laterVersionId, periodId: a.q1 });
    await clearCells(a);
  });

  it('the grants: UPDATE by column, the fixed columns refused, DELETE allowed', async () => {
    const cell = await addCell(a, { teacherId: a.teachers[0], roomId: a.roomId });
    for (const sql of [
      'UPDATE class_rooms SET tenant_id = tenant_id',
      'UPDATE routine_versions SET academic_year_id = academic_year_id',
      'UPDATE routine_versions SET valid_from = valid_from',
      'UPDATE routine_versions SET created_by_id = created_by_id',
      'UPDATE routine_versions SET tenant_id = tenant_id',
      'UPDATE routine_periods SET version_id = version_id',
      'UPDATE routine_periods SET kind = kind',
      'UPDATE routine_periods SET tenant_id = tenant_id',
      'UPDATE routine_entries SET version_id = version_id',
      'UPDATE routine_entries SET period_id = period_id',
      'UPDATE routine_entries SET weekday = weekday',
      'UPDATE routine_entries SET section_id = section_id',
      'UPDATE routine_entries SET class_level_id = class_level_id',
      'UPDATE routine_entries SET tenant_id = tenant_id',
      'TRUNCATE routine_entries',
    ]) {
      await expect(
        inTenant(a, (tx) => tx.$executeRawUnsafe(sql)),
        sql,
      ).rejects.toThrow(DENIED);
    }
    await inTenant(a, async (tx) => {
      await tx.$executeRaw`UPDATE class_rooms SET name = name, capacity = 40, sort_order = 1,
        is_active = is_active, updated_at = now() WHERE id = ${a.room2Id}::uuid`;
      await tx.$executeRaw`UPDATE routine_versions SET note = 'রমজান', updated_at = now()
        WHERE id = ${a.laterVersionId}::uuid`;
      await tx.$executeRaw`UPDATE routine_periods SET label = 'টিফিন', shift_id = NULL,
        start_time = start_time, end_time = end_time, updated_at = now() WHERE id = ${a.brk}::uuid`;
      await tx.$executeRaw`UPDATE routine_entries SET subject_id = subject_id, teacher_id = NULL,
        room_id = NULL, note = 'ল্যাব', updated_at = now() WHERE id = ${cell.id}::uuid`;
      await tx.$executeRaw`DELETE FROM routine_entries WHERE id = ${cell.id}::uuid`;
    });
  });

  it('a used room, period or version cannot be deleted', async () => {
    await addCell(a, { roomId: a.roomId });
    await expect(
      inTenant(a, (tx) => tx.classRoom.delete({ where: { id: a.roomId } })),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(a, (tx) => tx.routinePeriod.delete({ where: { id: a.p1 } })),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(a, (tx) => tx.routineVersion.delete({ where: { id: a.versionId } })),
    ).rejects.toThrow(FK);
    // The section and the subject a cell names are in use too.
    await expect(
      inTenant(a, (tx) => tx.subject.delete({ where: { id: a.subjectId } })),
    ).rejects.toThrow(FK);
    await clearCells(a);
  });

  it('the CHECKs', async () => {
    const room = (data: Partial<Prisma.ClassRoomUncheckedCreateInput>) =>
      inTenant(a, (tx) =>
        tx.classRoom.create({ data: { tenantId: a.tenantId, name: 'ঘর', ...data } }),
      );
    await expect(room({ name: '  ' })).rejects.toThrow(/class_rooms_name/);
    await expect(room({ name: 'x'.repeat(61) })).rejects.toThrow(/class_rooms_name/);
    await expect(room({ name: `ক${String.fromCharCode(0x202e)}খ` })).rejects.toThrow(
      /class_rooms_name/,
    );
    await expect(room({ name: 'ঘর ১', capacity: 0 })).rejects.toThrow(/class_rooms_capacity/);
    await expect(room({ name: 'ঘর ২', capacity: 1000 })).rejects.toThrow(/class_rooms_capacity/);
    await expect(room({ name: 'ঘর ৩', sortOrder: 10000 })).rejects.toThrow(
      /class_rooms_sort_order/,
    );
    await expect(
      inTenant(a, (tx) =>
        tx.routineVersion.update({ where: { id: a.laterVersionId }, data: { note: ' ' } }),
      ),
    ).rejects.toThrow(/routine_versions_note/);
    const period = (data: Partial<Prisma.RoutinePeriodUncheckedCreateInput>) =>
      inTenant(a, (tx) =>
        tx.routinePeriod.create({
          data: {
            tenantId: a.tenantId,
            versionId: a.laterVersionId,
            kind: 'CLASS',
            startTime: at('20:00'),
            endTime: at('20:40'),
            ...data,
          },
        }),
      );
    await expect(period({ startTime: at('20:40'), endTime: at('20:40') })).rejects.toThrow(
      /routine_periods_times/,
    );
    await expect(period({ startTime: at('21:00'), endTime: at('20:40') })).rejects.toThrow(
      /routine_periods_times/,
    );
    await expect(period({ startTime: new Date('1970-01-01T20:00:30Z') })).rejects.toThrow(
      /routine_periods_whole_minutes/,
    );
    await expect(period({ label: 'x'.repeat(41) })).rejects.toThrow(/routine_periods_label/);
    await expect(addCell(a, { weekday: 0 })).rejects.toThrow(/routine_entries_weekday/);
    await expect(addCell(a, { weekday: 8 })).rejects.toThrow(/routine_entries_weekday/);
    await expect(addCell(a, { subjectId: null, note: null })).rejects.toThrow(
      /routine_entries_something/,
    );
    await expect(addCell(a, { note: 'x'.repeat(61) })).rejects.toThrow(/routine_entries_note/);
    // A note alone is a cell (খেলাধুলা).
    await addCell(a, { subjectId: null, note: 'খেলাধুলা' });
    await clearCells(a);
  });

  describe('the conflict keys', () => {
    it('one cell per section, period and day', async () => {
      await addCell(a);
      await expect(addCell(a, { note: 'আবার' })).rejects.toThrow(UNIQUE);
      // Another day, another period or another section is free.
      await addCell(a, { weekday: 7 });
      await addCell(a, { periodId: a.p2 });
      await addCell(a, { sectionId: a.sections[1] });
      await clearCells(a);
    });

    it('a teacher in one place per period and day; no teacher never clashes', async () => {
      await addCell(a, { teacherId: a.teachers[0] });
      await expect(
        addCell(a, { sectionId: a.sections[1], teacherId: a.teachers[0] }),
      ).rejects.toThrow(UNIQUE);
      // Across classes too.
      await expect(
        addCell(a, {
          sectionId: a.otherClassSection,
          classLevelId: a.otherClassId,
          subjectId: a.otherClassSubjectId,
          teacherId: a.teachers[0],
        }),
      ).rejects.toThrow(UNIQUE);
      await addCell(a, { sectionId: a.sections[1], teacherId: a.teachers[1] });
      await addCell(a, {
        sectionId: a.otherClassSection,
        classLevelId: a.otherClassId,
        subjectId: null,
        note: 'খেলা',
      });
      // The same teacher at the next period, or on another day, is free.
      await addCell(a, { periodId: a.p2, teacherId: a.teachers[0] });
      await addCell(a, { weekday: 1, sectionId: a.sections[1], teacherId: a.teachers[0] });
      await clearCells(a);
    });

    it('a room for one section per period and day', async () => {
      await addCell(a, { roomId: a.roomId });
      await expect(addCell(a, { sectionId: a.sections[1], roomId: a.roomId })).rejects.toThrow(
        UNIQUE,
      );
      await addCell(a, { sectionId: a.sections[1], roomId: a.room2Id });
      await addCell(a, {
        sectionId: a.otherClassSection,
        classLevelId: a.otherClassId,
        subjectId: null,
        note: 'x',
      });
      await clearCells(a);
    });

    it('a cell changed into a clash is refused as well', async () => {
      await addCell(a, { teacherId: a.teachers[0], roomId: a.roomId });
      const other = await addCell(a, { sectionId: a.sections[1] });
      await expect(
        inTenant(a, (tx) =>
          tx.routineEntry.update({ where: { id: other.id }, data: { teacherId: a.teachers[0] } }),
        ),
      ).rejects.toThrow(UNIQUE);
      await expect(
        inTenant(a, (tx) =>
          tx.routineEntry.update({ where: { id: other.id }, data: { roomId: a.roomId } }),
        ),
      ).rejects.toThrow(UNIQUE);
      await clearCells(a);
    });

    it('each version has its own keys', async () => {
      await addCell(a, { teacherId: a.teachers[0], roomId: a.roomId });
      await addCell(a, {
        versionId: a.laterVersionId,
        periodId: a.q1,
        sectionId: a.sections[1],
        teacherId: a.teachers[0],
        roomId: a.roomId,
      });
      await clearCells(a);
    });

    /** Two admins at once: the second insert waits for the first and is refused when it commits. */
    const race = async (
      first: Partial<Prisma.RoutineEntryUncheckedCreateInput>,
      second: Partial<Prisma.RoutineEntryUncheckedCreateInput>,
    ) => {
      let firstXid = '';
      let release!: () => void;
      const released = new Promise<void>((r) => (release = r));
      const one = inTenant(a, async (tx) => {
        await tx.routineEntry.create({ data: cellData(a, first) });
        firstXid = (
          await tx.$queryRaw<{ xid: string }[]>`SELECT (txid_current() % 4294967296)::text AS xid`
        )[0]!.xid;
        await released;
      });
      await vi.waitFor(() => expect(firstXid).not.toBe(''), { timeout: 10_000 });
      const two = addCell(a, second);
      // `two` is refused as soon as `one` commits, which can be before `expect(two).rejects`
      // below attaches; a handler now keeps that from counting as an unhandled rejection.
      two.catch(() => undefined);
      await vi.waitFor(
        async () => {
          const [w] = await inTenant(
            b,
            (tx) => tx.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_locks
             WHERE NOT granted AND locktype = 'transactionid' AND transactionid::text = ${firstXid}`,
          );
          expect(w!.n).toBeGreaterThan(0);
        },
        { timeout: 15_000, interval: 25 },
      );
      release();
      await one;
      await expect(two).rejects.toThrow(/unique|duplicate/i);
      const rows = await inTenant(a, (tx) => tx.routineEntry.findMany());
      expect(rows).toHaveLength(1);
      await clearCells(a);
    };

    it('two transactions giving one teacher two sections at once: the second is refused', async () => {
      await race(
        { teacherId: a.teachers[0] },
        { sectionId: a.sections[1], teacherId: a.teachers[0] },
      );
    });

    it('two transactions giving one room to two sections at once: the second is refused', async () => {
      await race({ roomId: a.roomId }, { sectionId: a.sections[1], roomId: a.roomId });
    });

    it('two transactions filling one section’s slot at once: the second is refused', async () => {
      await race({ teacherId: a.teachers[0] }, { teacherId: a.teachers[1], note: 'x' });
    });
  });

  describe('the bell never overlaps', () => {
    it('an overlapping period is refused, a touching one allowed, in any shift', async () => {
      await expect(addPeriod(a, '07:30', '07:50')).rejects.toThrow(OVERLAP);
      await expect(addPeriod(a, '06:30', '07:01')).rejects.toThrow(OVERLAP);
      await expect(addPeriod(a, '06:00', '09:00')).rejects.toThrow(OVERLAP);
      // Tagged with a shift, a period still may not share a minute with another.
      await expect(
        inTenant(a, (tx) =>
          tx.routinePeriod.create({
            data: {
              tenantId: a.tenantId,
              versionId: a.versionId,
              kind: 'CLASS',
              shiftId: a.shiftId,
              startTime: at('08:30'),
              endTime: at('09:10'),
            },
          }),
        ),
      ).rejects.toThrow(OVERLAP);
      const touching = await addPeriod(a, '08:40', '09:20');
      // An update into an overlap is refused too.
      await expect(
        inTenant(a, (tx) =>
          tx.routinePeriod.update({ where: { id: touching.id }, data: { startTime: at('08:30') } }),
        ),
      ).rejects.toThrow(OVERLAP);
      // The other version's bell is its own.
      const other = await addPeriod(a, '08:00', '08:20', a.laterVersionId);
      await inTenant(a, (tx) =>
        tx.routinePeriod.deleteMany({ where: { id: { in: [touching.id, other.id] } } }),
      );
    });

    it('a whole bell moved in one deferred save passes; left overlapping at the end it fails', async () => {
      const moved = await inTenant(a, async (tx) => {
        await tx.$executeRaw`SET CONSTRAINTS routine_periods_no_overlap DEFERRED`;
        // Later by 10 minutes, the first period first: overlaps on the way, none at the end.
        for (const [id, s, e] of [
          [a.p1, '07:10', '07:50'],
          [a.p2, '07:50', '08:30'],
          [a.brk, '08:30', '08:50'],
        ] as const) {
          await tx.routinePeriod.update({
            where: { id },
            data: { startTime: at(s), endTime: at(e) },
          });
        }
        await tx.$executeRaw`SET CONSTRAINTS routine_periods_no_overlap IMMEDIATE`;
        return tx.routinePeriod.findMany({
          where: { versionId: a.versionId },
          orderBy: { startTime: 'asc' },
        });
      });
      expect(moved.map((p) => p.startTime.toISOString().slice(11, 16))).toEqual([
        '07:10',
        '07:50',
        '08:30',
      ]);
      await expect(
        inTenant(a, async (tx) => {
          await tx.$executeRaw`SET CONSTRAINTS routine_periods_no_overlap DEFERRED`;
          await tx.routinePeriod.update({ where: { id: a.p1 }, data: { endTime: at('08:00') } });
          await tx.$executeRaw`SET CONSTRAINTS routine_periods_no_overlap IMMEDIATE`;
        }),
      ).rejects.toThrow(OVERLAP);
      // Back as it was.
      await inTenant(a, async (tx) => {
        await tx.$executeRaw`SET CONSTRAINTS routine_periods_no_overlap DEFERRED`;
        for (const [id, s, e] of [
          [a.p1, '07:00', '07:40'],
          [a.p2, '07:40', '08:20'],
          [a.brk, '08:20', '08:40'],
        ] as const) {
          await tx.routinePeriod.update({
            where: { id },
            data: { startTime: at(s), endTime: at(e) },
          });
        }
      });
    });

    it('two transactions adding overlapping periods at once: the second waits and is refused', async () => {
      let started = false;
      let release!: () => void;
      const released = new Promise<void>((r) => (release = r));
      let firstId = '';
      const one = inTenant(a, async (tx) => {
        const p = await tx.routinePeriod.create({
          data: {
            tenantId: a.tenantId,
            versionId: a.versionId,
            kind: 'CLASS',
            startTime: at('10:00'),
            endTime: at('10:40'),
          },
        });
        firstId = p.id;
        started = true;
        await released;
      });
      await vi.waitFor(() => expect(started).toBe(true), { timeout: 10_000 });
      const two = addPeriod(a, '10:20', '11:00');
      two.catch(() => undefined); // as in `race`: refused before `expect(two).rejects` attaches
      // The second waits on the version's row lock the first holds.
      await vi.waitFor(
        async () => {
          const [w] = await inTenant(
            b,
            (tx) => tx.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE wait_event_type = 'Lock' AND query ILIKE '%routine_periods%'`,
          );
          expect(w!.n).toBeGreaterThan(0);
        },
        { timeout: 15_000, interval: 25 },
      );
      release();
      await one;
      await expect(two).rejects.toThrow(OVERLAP);
      await inTenant(a, (tx) => tx.routinePeriod.delete({ where: { id: firstId } }));
    });
  });
});
