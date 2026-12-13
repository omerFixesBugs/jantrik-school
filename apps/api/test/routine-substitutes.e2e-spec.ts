import { randomUUID } from 'node:crypto';
import { withTenant, type Role } from '@jantrik/db';
import {
  type IsoDate,
  type RoutineWeek,
  type StaffLeaveApplicationView,
  type StaffLeaveTypeView,
  type SubstitutesDay,
} from '@jantrik/shared';
import { FakeClock } from './support/clock.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';

// Substitute teachers (workload item 8, docs/routine.md → Substitutes, SB-1 to SB-4): the office's
// day lists the periods of teachers on leave with free teachers to take them; assigning checks the
// leave, the substitute's own day and class; the substitute and the absent teacher see it on their
// week; a teacher back or a routine edit leaves it for the office to remove.

const TODAY = '2026-12-08'; // a Tuesday
const DAY: IsoDate = '2026-12-09'; // a Wednesday (ISO 3), a working day
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

interface Who {
  userId: string;
  token: string;
}

describe('substitute teachers (item 8)', () => {
  const clock = new FakeClock(`${TODAY}T04:00:00.000Z`);
  let h: Harness;
  let tenantId: string;
  let owner: Who;
  let away: Who;
  let busy: Who;
  let sameSubject: Who;
  let free: Who;
  let cells: { p1s1: string; p2s1: string; p1s2: string };
  let leaveId: string;

  const login = async (roles: Role[], name: string): Promise<Who> => {
    const m = await addMember(h, tenantId, { roles, name });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const day = async (who: Who = owner) =>
    (
      await http(h)
        .get('/routine/substitutes')
        .query({ date: DAY })
        .set(bearer(who.token))
        .expect(200)
    ).body as SubstitutesDay;
  const assign = (entryId: string, substituteId: string, note?: string) =>
    http(h)
      .put('/routine/substitutes')
      .set(bearer(owner.token))
      .send({ date: DAY, entryId, substituteId, ...(note ? { note } : {}) });
  const myWeek = async (who: Who) =>
    (await http(h).get('/routine/my-week').set(bearer(who.token)).expect(200)).body as RoutineWeek;

  beforeAll(async () => {
    h = await createHarness({ clock });
    tenantId = (await createTenant(h)).id;
    owner = await login(['OWNER'], 'Owner');
    away = await login(['TEACHER'], 'Teacher Away');
    busy = await login(['TEACHER'], 'Teacher Busy');
    sameSubject = await login(['TEACHER'], 'Teacher Same');
    free = await login(['TEACHER'], 'Teacher Free');
    // The routine: two periods; Class's section ক has the absent teacher both periods; section খ has
    // "busy" in period 1 and "same subject" in period 2, all the same subject, on Wednesdays.
    cells = await withTenant(h.prisma, tenantId, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const subject = await tx.subject.findFirstOrThrow({ where: { classLevelId: level.id } });
      const section = (name: string) =>
        tx.section.create({
          data: { tenantId, academicYearId: year.id, classLevelId: level.id, name },
        });
      const [s1, s2] = [await section('ক'), await section('খ')];
      const version = await tx.routineVersion.create({
        data: { tenantId, academicYearId: year.id, validFrom: year.startDate },
      });
      const period = (start: string, end: string) =>
        tx.routinePeriod.create({
          data: {
            tenantId,
            versionId: version.id,
            kind: 'CLASS',
            startTime: time(start),
            endTime: time(end),
          },
        });
      const [p1, p2] = [await period('09:00', '09:45'), await period('10:00', '10:45')];
      const cell = (periodId: string, sectionId: string, teacherId: string) =>
        tx.routineEntry.create({
          data: {
            tenantId,
            versionId: version.id,
            periodId,
            sectionId,
            classLevelId: level.id,
            weekday: 3,
            subjectId: subject.id,
            teacherId,
          },
        });
      const p1s1 = await cell(p1.id, s1.id, away.userId);
      const p2s1 = await cell(p2.id, s1.id, away.userId);
      const p1s2 = await cell(p1.id, s2.id, busy.userId);
      await cell(p2.id, s2.id, sameSubject.userId);
      return { p1s1: p1s1.id, p2s1: p2s1.id, p1s2: p1s2.id };
    });
    const [casual] = (
      await http(h)
        .post('/staff-leave/types/defaults')
        .set(bearer(owner.token))
        .send({})
        .expect(201)
    ).body as StaffLeaveTypeView[];
    const applied = (
      await http(h)
        .post('/staff-leave/applications')
        .set(bearer(away.token))
        .send({
          clientRequestId: randomUUID(),
          typeId: casual!.id,
          from: DAY,
          to: DAY,
          reason: 'পারিবারিক অনুষ্ঠান',
        })
        .expect(201)
    ).body as StaffLeaveApplicationView;
    leaveId = applied.id;
  });

  afterAll(() => h.close());

  it('a pending leave shows its periods without suggestions (SB-1)', async () => {
    const d = await day();
    expect(d.periods.map((p) => [p.entryId, p.leave, p.suggestions.length])).toEqual([
      [cells.p1s1, 'PENDING', 0],
      [cells.p2s1, 'PENDING', 0],
    ]);
    await assign(cells.p1s1, free.userId).expect(409);
  });

  it('approved: free teachers ranked by load, then the subject; nobody busy or away', async () => {
    await http(h)
      .post(`/staff-leave/applications/${leaveId}/approve`)
      .set(bearer(owner.token))
      .send({})
      .expect(200);
    const d = await day();
    const [first, second] = d.periods;
    expect(first!.leave).toBe('APPROVED');
    const ids = (p: typeof first) => p!.suggestions.map((s) => s.id);
    // Period 1: "busy" teaches then; the absent teacher is never offered.
    expect(ids(first)).not.toContain(busy.userId);
    expect(ids(first)).not.toContain(away.userId);
    expect(ids(first)).toContain(free.userId);
    // "Same subject" has one period that day: after everyone with none.
    const same = first!.suggestions.find((s) => s.id === sameSubject.userId)!;
    expect(same).toMatchObject({ periodsToday: 1, sameSubject: true, weekSubstitutions: 0 });
    expect(first!.suggestions.at(-1)!.id).toBe(sameSubject.userId);
    // Period 2: "same subject" teaches then.
    expect(ids(second)).not.toContain(sameSubject.userId);
    expect(ids(second)).toContain(busy.userId);
  });

  it('assigning checks the teacher, the substitute and the period', async () => {
    await assign(cells.p1s1, busy.userId).expect(409); // teaches in period 1
    await assign(cells.p1s2, free.userId).expect(409); // that teacher is not on leave
    await assign(cells.p1s1, away.userId).expect(422); // the teacher on leave
    await assign(randomUUID(), free.userId).expect(404);
    const d = (await assign(cells.p1s1, free.userId, 'প্রথম ঘণ্টা').expect(200))
      .body as SubstitutesDay;
    expect(d.periods[0]!.substitution).toMatchObject({
      substitute: { id: free.userId },
      absentTeacher: { id: away.userId },
      note: 'প্রথম ঘণ্টা',
      teacherBack: false,
      routineChanged: false,
    });
    // Free now takes period 2 as well; then they are busy at 9:00 for anyone else.
    await assign(cells.p2s1, free.userId).expect(200);
    const after = await day();
    expect(after.periods[0]!.suggestions.map((s) => s.id)).not.toContain(free.userId);
    // A change of substitute replaces it.
    await assign(cells.p2s1, busy.userId).expect(200);
    expect((await day()).periods[1]!.substitution!.substitute.id).toBe(busy.userId);
  });

  it('the substitute and the absent teacher see it on their week', async () => {
    const theirs = (await myWeek(free)).cover;
    expect(theirs).toEqual([
      expect.objectContaining({
        date: DAY,
        weekday: 3,
        startTime: '09:00',
        role: 'COVERING',
        other: expect.objectContaining({ id: away.userId }),
      }),
    ]);
    expect(theirs[0]!.subject).not.toBeNull();
    const mine = (await myWeek(away)).cover;
    expect(mine.map((c) => [c.role, c.startTime, c.other.id])).toEqual([
      ['COVERED', '09:00', free.userId],
      ['COVERED', '10:00', busy.userId],
    ]);
  });

  it('a teacher back or a routine edit leaves it to the office (SB-3); the office removes it', async () => {
    // The teacher asks to cancel the approved leave (SL-11) and the office accepts.
    await http(h)
      .post(`/staff-leave/applications/${leaveId}/cancel-request`)
      .set(bearer(away.token))
      .send({ reason: 'অনুষ্ঠান বাতিল' })
      .expect(200);
    await http(h)
      .post(`/staff-leave/applications/${leaveId}/cancel-request/accept`)
      .set(bearer(owner.token))
      .send({})
      .expect(200);
    let d = await day();
    expect(d.periods).toEqual([]);
    expect(d.stale.map((s) => [s.entryId, s.teacherBack, s.routineChanged])).toEqual([
      [cells.p1s1, true, false],
      [cells.p2s1, true, false],
    ]);
    await withTenant(h.prisma, tenantId, (tx) =>
      tx.routineEntry.delete({ where: { id: cells.p2s1 } }),
    );
    d = await day();
    expect(d.stale.find((s) => s.entryId === cells.p2s1)!.routineChanged).toBe(true);
    for (const s of d.stale) {
      await http(h).delete(`/routine/substitutes/${s.id}`).set(bearer(owner.token)).expect(204);
    }
    expect((await day()).stale).toEqual([]);
    const audit = await withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'routine_substitution' },
        select: { action: true },
      }),
    );
    expect(audit.map((a) => a.action).sort()).toEqual(
      ['CREATE', 'CREATE', 'DELETE', 'DELETE', 'UPDATE'].sort(),
    );
  });

  it('only OWNER and ADMIN', async () => {
    await http(h)
      .get('/routine/substitutes')
      .query({ date: DAY })
      .set(bearer(free.token))
      .expect(403);
    await http(h)
      .put('/routine/substitutes')
      .set(bearer(free.token))
      .send({ date: DAY, entryId: cells.p1s1, substituteId: free.userId })
      .expect(403);
  });
});
