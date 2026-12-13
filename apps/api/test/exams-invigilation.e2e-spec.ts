import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import type {
  ExamDetail,
  ExamRoomView,
  InvigilationRoster,
  IsoDate,
  MyInvigilationDuty,
  StaffLeaveApplicationView,
  StaffLeaveTypeView,
} from '@jantrik/shared';
import { FakeClock } from './support/clock.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';

// Workload item 9: the invigilation roster. Sittings come from the papers' dates and times and
// the seat plan; generation leaves out teachers on leave or on duty elsewhere then, avoids a
// teacher's own subject (IV-2), evens the duties out and keeps hand-set duties (IV-3); edits are
// checked the same way; a teacher sees their own duties.

const DAY1: IsoDate = '2026-06-03';
const DAY2: IsoDate = '2026-06-04';

describe('exams: the invigilation roster (workload item 9)', () => {
  const clock = new FakeClock('2026-06-01T04:00:00.000Z');
  let h: Harness;
  let s: ExamsSchool;
  let examId: string;
  let small: ExamRoomView;
  let big: ExamRoomView;
  /** Teaches class 6's day-1 paper (IV-2). */
  let ownSubject: string;
  let onLeave: { userId: string; token: string };

  const roster = async (id = examId, token = s.tokens.admin) =>
    (await http(h).get(`/exams/${id}/invigilation`).set(bearer(token)).expect(200))
      .body as InvigilationRoster;
  const generate = (id = examId, perRoom: { roomId: string; count: number }[] = []) =>
    http(h)
      .post(`/exams/${id}/invigilation/generate`)
      .set(bearer(s.tokens.admin))
      .send({ perRoom });
  const add = (body: Record<string, unknown>, id = examId) =>
    http(h).post(`/exams/${id}/invigilation/duties`).set(bearer(s.tokens.admin)).send(body);
  const refused = async (res: Promise<{ body: unknown }>, code: string) =>
    expect(((await res).body as { code?: string }).code).toBe(code);
  const duties = (r: InvigilationRoster) =>
    r.sittings.flatMap((x) =>
      x.rooms.flatMap((room) =>
        room.duties.map((d) => ({ ...d, date: x.date, roomId: room.room.id })),
      ),
    );

  /** An open exam with papers at the given sittings, seated in the rooms given. */
  const openExam = async (
    classes: string[],
    papers: { classLevelId: string; index: number; date: IsoDate }[],
    roomIds: string[],
  ): Promise<string> => {
    const exam = (
      await http(h)
        .post('/exams')
        .set(bearer(s.tokens.admin))
        .send({
          academicYearId: s.yearId,
          kind: 'HALF_YEARLY',
          nameBn: 'অর্ধবার্ষিক পরীক্ষা',
          nameEn: 'Half-yearly exam',
          startsOn: '2026-06-01',
          endsOn: '2026-06-15',
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    await http(h)
      .put(`/exams/${exam.id}/classes`)
      .set(bearer(s.tokens.admin))
      .send({ classLevelIds: classes })
      .expect(200);
    const detail = (await http(h).get(`/exams/${exam.id}`).set(bearer(s.tokens.admin)).expect(200))
      .body as ExamDetail;
    for (const p of papers) {
      const sub = detail.classes.find((c) => c.classLevel.id === p.classLevelId)!.subjects[
        p.index
      ]!;
      await http(h)
        .put(`/exams/${exam.id}/subjects/${sub.id}`)
        .set(bearer(s.tokens.admin))
        .send({
          examDate: p.date,
          startTime: '10:00',
          passRule: sub.passRule,
          components: sub.components,
          passGroups: sub.passGroups,
        })
        .expect(200);
    }
    await http(h).post(`/exams/${exam.id}/open`).set(bearer(s.tokens.admin)).expect(200);
    await http(h)
      .post(`/exams/${exam.id}/seats`)
      .set(bearer(s.tokens.admin))
      .send({ roomIds })
      .expect(200);
    return exam.id;
  };

  beforeAll(async () => {
    h = await createHarness({ clock });
    s = await examsSchool(h);
    ownSubject = (await addMember(h, s.tenantId, { roles: ['TEACHER'], name: 'Own Subject' }))
      .userId;
    // A fourth free teacher on day 1: three duties then, so the own-subject teacher can wait.
    await addMember(h, s.tenantId, { roles: ['TEACHER'], name: 'Spare Teacher' });
    const m = await addMember(h, s.tenantId, { roles: ['TEACHER'], name: 'On Leave' });
    onLeave = { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
    const room = async (name: string, rows: number, cols: number) =>
      (
        await http(h)
          .post('/exams/rooms')
          .set(bearer(s.tokens.admin))
          .send({ name, rows, cols })
          .expect(201)
      ).body as ExamRoomView;
    small = await room('Room 1', 2, 2);
    // 42 seats: two invigilators by default (IV-1).
    big = await room('Hall', 6, 7);
    // Day 1: a class 6 and a class 9 paper (both rooms: seats alternate classes). Day 2: class 9
    // only (the small room: the hall holds class 6 alone).
    examId = await openExam(
      [s.class6, s.class9],
      [
        { classLevelId: s.class6, index: 0, date: DAY1 },
        { classLevelId: s.class9, index: 0, date: DAY1 },
        { classLevelId: s.class9, index: 1, date: DAY2 },
      ],
      [small.id, big.id],
    );
    const detail = (await http(h).get(`/exams/${examId}`).set(bearer(s.tokens.admin)).expect(200))
      .body as ExamDetail;
    const sixPaper = detail.classes.find((c) => c.classLevel.id === s.class6)!.subjects[0]!;
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.sectionSubjectTeacher.create({
        data: {
          tenantId: s.tenantId,
          sectionId: s.sections.sixB,
          subjectId: sixPaper.subject.id,
          classLevelId: s.class6,
          userId: ownSubject,
        },
      }),
    );
    const [casual] = (
      await http(h)
        .post('/staff-leave/types/defaults')
        .set(bearer(s.tokens.owner))
        .send({})
        .expect(201)
    ).body as StaffLeaveTypeView[];
    const applied = (
      await http(h)
        .post('/staff-leave/applications')
        .set(bearer(onLeave.token))
        .send({
          clientRequestId: randomUUID(),
          typeId: casual!.id,
          from: DAY1,
          to: DAY1,
          reason: 'অসুস্থতা',
        })
        .expect(201)
    ).body as StaffLeaveApplicationView;
    await http(h)
      .post(`/staff-leave/applications/${applied.id}/approve`)
      .set(bearer(s.tokens.owner))
      .send({})
      .expect(200);
  });
  afterAll(() => h.close());

  it('lists the sittings and their rooms; OWNER/ADMIN only', async () => {
    await http(h).get(`/exams/${examId}/invigilation`).set(bearer(s.tokens.teacher)).expect(403);
    const r = await roster();
    expect(
      r.sittings.map((x) => [x.date, x.startTime, x.rooms.map((room) => room.room.id)]),
    ).toEqual([
      [DAY1, '10:00', [small.id, big.id]],
      [DAY2, '10:00', [small.id]],
    ]);
    expect(r.sittings[0]!.rooms.map((room) => [room.candidates, room.suggested])).toEqual([
      [4, 1],
      [2, 2],
    ]);
    expect(r.sittings[1]!.rooms[0]!.candidates).toBe(2);
    expect(duties(r)).toEqual([]);
    // Teachers first by role: the owner and admin can be given a duty by hand.
    expect(r.teachers.map((t) => t.role).slice(0, 2)).toEqual(['OWNER', 'ADMIN']);
  });

  it('generates evenly, leaving out leave and avoiding the own subject (IV-1, IV-2)', async () => {
    const r = (await generate().expect(200)).body as InvigilationRoster;
    const all = duties(r);
    expect(all).toHaveLength(4);
    const day1 = all.filter((d) => d.date === DAY1);
    expect(day1.filter((d) => d.roomId === big.id).map((d) => d.role)).toEqual([
      'CHIEF',
      'ASSISTANT',
    ]);
    expect(day1.filter((d) => d.roomId === small.id).map((d) => d.role)).toEqual(['CHIEF']);
    expect(day1.map((d) => d.teacher.id)).not.toContain(onLeave.userId);
    // Four free teachers, three duties on day 1: the one whose subject is sat there waits.
    expect(day1.map((d) => d.teacher.id)).not.toContain(ownSubject);
    // Day 2: someone without a duty yet (the one on leave on day 1 is back).
    expect([ownSubject, onLeave.userId]).toContain(all.find((d) => d.date === DAY2)!.teacher.id);
    // Evenly: four teachers once each; owners and admins are not drawn.
    const counts = r.teachers.filter((t) => t.duties > 0);
    expect(counts.map((t) => t.duties)).toEqual([1, 1, 1, 1]);
    expect(counts.every((t) => t.role === 'TEACHER')).toBe(true);
    expect(all.every((d) => !d.byHand && !d.away && !d.ownSubject)).toBe(true);
    const audit = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findFirst({ where: { entity: 'exam_invigilation', entityId: examId } }),
    );
    expect(audit!.newValues).toMatchObject({ generated: 4, kept: 0, short: 0 });
  });

  it('edits by hand are checked, and a regeneration keeps them (IV-3)', async () => {
    const before = duties(await roster());
    const small1 = before.find((d) => d.date === DAY1 && d.roomId === small.id)!;
    const bigChief = before.find((d) => d.roomId === big.id && d.role === 'CHIEF')!;
    const sitting = { date: DAY1, startTime: '10:00' };
    await refused(
      add({ ...sitting, roomId: big.id, teacherId: onLeave.userId, role: 'ASSISTANT' }).expect(409),
      'TEACHER_AWAY',
    );
    await refused(
      add({ ...sitting, roomId: big.id, teacherId: small1.teacher.id, role: 'ASSISTANT' }).expect(
        409,
      ),
      'TEACHER_BUSY',
    );
    await refused(
      add({ ...sitting, roomId: big.id, teacherId: s.userIds.owner, role: 'CHIEF' }).expect(409),
      'CHIEF_TAKEN',
    );
    await refused(
      add({
        date: DAY2,
        startTime: '10:00',
        roomId: big.id,
        teacherId: s.userIds.owner,
        role: 'CHIEF',
      }).expect(422),
      'ROOM_NOT_IN_SITTING',
    );
    await refused(
      add({
        date: DAY1,
        startTime: '11:00',
        roomId: big.id,
        teacherId: s.userIds.owner,
        role: 'CHIEF',
      }).expect(422),
      'NOT_A_SITTING',
    );
    await refused(
      add({
        ...sitting,
        roomId: big.id,
        teacherId: s.userIds.accountant,
        role: 'ASSISTANT',
      }).expect(422),
      'NOT_STAFF',
    );
    // The owner takes the small room's duty by hand.
    const edited = (
      await http(h)
        .patch(`/exams/${examId}/invigilation/duties/${small1.id}`)
        .set(bearer(s.tokens.admin))
        .send({ teacherId: s.userIds.owner })
        .expect(200)
    ).body as InvigilationRoster;
    expect(duties(edited).find((d) => d.id === small1.id)).toMatchObject({
      teacher: { id: s.userIds.owner },
      byHand: true,
    });
    // A swap in the same sitting: the hall's chief and the owner change places.
    const swapped = (
      await http(h)
        .post(`/exams/${examId}/invigilation/swap`)
        .set(bearer(s.tokens.admin))
        .send({ a: small1.id, b: bigChief.id })
        .expect(200)
    ).body as InvigilationRoster;
    const after = duties(swapped);
    expect(after.find((d) => d.id === small1.id)).toMatchObject({
      teacher: { id: bigChief.teacher.id },
      role: 'CHIEF',
      byHand: true,
    });
    expect(after.find((d) => d.id === bigChief.id)).toMatchObject({
      teacher: { id: s.userIds.owner },
      role: 'CHIEF',
      roomId: big.id,
      byHand: true,
    });
    // Regenerating replaces only the two duties nobody touched.
    const again = duties((await generate().expect(200)).body as InvigilationRoster);
    expect(again).toHaveLength(4);
    expect(
      again
        .filter((d) => d.byHand)
        .map((d) => d.id)
        .sort(),
    ).toEqual([small1.id, bigChief.id].sort());
    expect(again.find((d) => d.id === bigChief.id)!.teacher.id).toBe(s.userIds.owner);
    // Two in the hall asked for: three there now.
    const more = duties(
      (await generate(examId, [{ roomId: big.id, count: 3 }]).expect(200))
        .body as InvigilationRoster,
    );
    expect(more.filter((d) => d.date === DAY1 && d.roomId === big.id)).toHaveLength(3);
    await generate(examId, [{ roomId: big.id, count: 9 }]).expect(400);
  });

  it('one teacher is in one place across exams; a teacher sees their own duties', async () => {
    // A second exam with a class 6 paper at the same sitting, in the hall.
    const second = await openExam(
      [s.class6],
      [{ classLevelId: s.class6, index: 1, date: DAY1 }],
      [big.id],
    );
    const first = duties(await roster()).filter((d) => d.date === DAY1);
    const r = (await generate(second).expect(200)).body as InvigilationRoster;
    const taken = new Set(first.map((d) => d.teacher.id));
    for (const d of duties(r)) expect(taken.has(d.teacher.id)).toBe(false);
    const busy = await add(
      {
        date: DAY1,
        startTime: '10:00',
        roomId: big.id,
        teacherId: first[0]!.teacher.id,
        role: 'ASSISTANT',
      },
      second,
    ).expect(409);
    expect(busy.body).toMatchObject({ code: 'TEACHER_BUSY', otherExam: true });

    const mine = (
      await http(h).get('/exams/invigilation/mine').set(bearer(s.tokens.teacher)).expect(200)
    ).body as MyInvigilationDuty[];
    const theirs = [...duties(await roster()), ...duties(await roster(second))].filter(
      (d) => d.teacher.id === s.userIds.teacher,
    );
    expect(mine.map((m) => m.id).sort()).toEqual(theirs.map((d) => d.id).sort());
    for (const m of mine) {
      expect(m.colleagues.map((c) => c.id)).not.toContain(s.userIds.teacher);
    }
    await http(h).get('/exams/invigilation/mine').set(bearer(s.tokens.guardian)).expect(403);
  });

  it("a moved paper leaves its duties stale: off the teacher's day, kept for the office", async () => {
    const mine = async () =>
      (await http(h).get('/exams/invigilation/mine').set(bearer(s.tokens.owner)).expect(200))
        .body as MyInvigilationDuty[];
    // The owner's hand-set duty in the hall on day 1 (from the swap).
    const owners = duties(await roster()).find(
      (d) => d.teacher.id === s.userIds.owner && d.date === DAY1,
    )!;
    expect((await mine()).map((m) => m.id)).toContain(owners.id);
    const detail = (await http(h).get(`/exams/${examId}`).set(bearer(s.tokens.admin)).expect(200))
      .body as ExamDetail;
    for (const classLevelId of [s.class6, s.class9]) {
      const sub = detail.classes.find((c) => c.classLevel.id === classLevelId)!.subjects[0]!;
      await http(h)
        .put(`/exams/${examId}/subjects/${sub.id}`)
        .set(bearer(s.tokens.admin))
        .send({
          examDate: DAY1,
          startTime: '14:00',
          passRule: sub.passRule,
          components: sub.components,
          passGroups: sub.passGroups,
        })
        .expect(200);
    }
    expect((await mine()).map((m) => m.id)).not.toContain(owners.id);
    const r = await roster();
    expect(r.stale.map((d) => d.id)).toContain(owners.id);
    expect(r.sittings.find((x) => x.date === DAY1)!.startTime).toBe('14:00');
  });

  it('removes a duty; a closed exam or another institute cannot touch the roster', async () => {
    const one = duties(await roster())[0]!;
    await http(h)
      .delete(`/exams/${examId}/invigilation/duties/${one.id}`)
      .set(bearer(s.tokens.admin))
      .expect(204);
    expect(duties(await roster()).map((d) => d.id)).not.toContain(one.id);
    await http(h)
      .delete(`/exams/${examId}/invigilation/duties/${one.id}`)
      .set(bearer(s.tokens.admin))
      .expect(404);

    // An exam still being set up has no roster to make.
    const setup = (
      await http(h)
        .post('/exams')
        .set(bearer(s.tokens.admin))
        .send({
          academicYearId: s.yearId,
          kind: 'CLASS_TEST',
          nameBn: 'ক্লাস টেস্ট',
          nameEn: 'Class test',
          startsOn: '2026-06-01',
          endsOn: '2026-06-15',
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    await refused(generate(setup.id).expect(409), 'NOT_OPEN');

    const elsewhere = await createTenant(h, { modules: ['EXAMS'] });
    const admin = await addMember(h, elsewhere.id, { roles: ['ADMIN'] });
    const token = (await otpLogin(h, admin.phone)).accessToken;
    await http(h).get(`/exams/${examId}/invigilation`).set(bearer(token)).expect(404);
    await http(h)
      .post(`/exams/${examId}/invigilation/generate`)
      .set(bearer(token))
      .send({})
      .expect(404);
  });
});
