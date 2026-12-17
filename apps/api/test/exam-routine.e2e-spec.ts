import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  isoWeekday,
  type ExamDetail,
  type ExamRoomView,
  type ExamRoutineConflicts,
  type ExamRoutinePreview,
  type ExamSubjectView,
  type IsoDate,
} from '@jantrik/shared';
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

// Exam tools part 4: the exam routine generator. Preview drafts from rules and saves nothing;
// apply writes the papers' dates and times (audited) only when the preview is still current,
// complete and moves no paper with marks; the conflicts of the saved routine flag hand-made
// clashes and papers on holidays. OWNER/ADMIN, module EXAMS, the exam's own institute.

describe('exams: the routine generator (exam tools part 4)', () => {
  let h: Harness;
  let s: ExamsSchool;
  let exam: ExamDetail;
  let holiday: IsoDate;
  const HOLIDAY = { nameBn: 'বিশেষ ছুটি', nameEn: 'Special holiday' };

  const start = () => `${s.year}-06-01` as IsoDate;
  const end = () => `${s.year}-06-30` as IsoDate;
  const preview = (body: Record<string, unknown> = {}, id = exam.id, token = s.tokens.admin) =>
    http(h).post(`/exams/${id}/routine/preview`).set(bearer(token)).send(body);
  const apply = (body: Record<string, unknown>, id = exam.id, token = s.tokens.admin) =>
    http(h).post(`/exams/${id}/routine/apply`).set(bearer(token)).send(body);
  const conflicts = async (id = exam.id) =>
    (await http(h).get(`/exams/${id}/routine/conflicts`).set(bearer(s.tokens.admin)).expect(200))
      .body as ExamRoutineConflicts;
  const detail = async (id = exam.id) =>
    (await http(h).get(`/exams/${id}`).set(bearer(s.tokens.admin)).expect(200)).body as ExamDetail;
  const subjects = (d: ExamDetail, classLevelId: string) =>
    d.classes.find((c) => c.classLevel.id === classLevelId)!.subjects;
  const paper = (d: ExamDetail, classLevelId: string, code: string) =>
    subjects(d, classLevelId).find((x) => x.subject.code === code)!;
  const routineAudit = (ids: string[]) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'exam_subjects', entityId: { in: ids } },
        orderBy: { createdAt: 'asc' },
      }),
    );
  const setSubject = (sub: ExamSubjectView, examDate: IsoDate | null, startTime: string | null) =>
    http(h)
      .put(`/exams/${exam.id}/subjects/${sub.id}`)
      .set(bearer(s.tokens.admin))
      .send({
        examDate,
        startTime,
        passRule: sub.passRule,
        components: sub.components,
        passGroups: sub.passGroups,
      })
      .expect(200);
  const createExam = async (startsOn: IsoDate, endsOn: IsoDate, classLevelIds: string[]) => {
    const created = (
      await http(h)
        .post('/exams')
        .set(bearer(s.tokens.admin))
        .send({
          academicYearId: s.yearId,
          kind: 'HALF_YEARLY',
          nameBn: 'অর্ধবার্ষিক পরীক্ষা',
          nameEn: 'Half-yearly exam',
          startsOn,
          endsOn,
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    return (
      await http(h)
        .put(`/exams/${created.id}/classes`)
        .set(bearer(s.tokens.admin))
        .send({ classLevelIds })
        .expect(200)
    ).body as ExamDetail;
  };

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    // A holiday on the second weekday of the window (Friday is the weekly off day).
    holiday = [2, 3, 4].map((d) => addDays(start(), d - 1)).find((d) => isoWeekday(d) !== 5)!;
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.holiday.create({
        data: {
          tenantId: s.tenantId,
          startDate: new Date(holiday),
          endDate: new Date(holiday),
          ...HOLIDAY,
        },
      }),
    );
    // The science student takes Biology, with Higher Maths as the 4th subject.
    await http(h)
      .put(`/exams/setup/sections/${s.sections.nine}/subject-choices`)
      .set(bearer(s.tokens.admin))
      .send({
        students: [
          {
            studentId: s.students.nine[0]!.id,
            choices: [
              { subjectId: s.subjects.nine['BIO'], kind: 'COMPULSORY' },
              { subjectId: s.subjects.nine['HMATH'], kind: 'OPTIONAL' },
            ],
          },
        ],
      })
      .expect(200);
    exam = await createExam(start(), end(), [s.class6, s.class9]);
  });
  afterAll(() => h.close());

  it('previews a draft from the rules and saves nothing', async () => {
    const r = (await preview().expect(200)).body as ExamRoutinePreview;
    const papers = exam.classes.flatMap((c) => c.subjects);
    expect(r.unplaced).toEqual([]);
    expect(r.slots).toHaveLength(papers.length);
    expect(r).toMatchObject({ conflicts: [], unscheduled: 0, replaces: 0, withMarks: [] });
    expect(r.version).toMatch(/^[0-9a-f]{32}$/);
    // Exam days: the window without Fridays and the holiday; every paper on one, at 10:00.
    expect(r.examDays).not.toContain(holiday);
    expect(r.examDays.every((d) => d >= start() && d <= end() && isoWeekday(d) !== 5)).toBe(true);
    for (const slot of r.slots) {
      expect(r.examDays).toContain(slot.date);
      expect(slot.startTime).toBe('10:00');
    }
    const at = (id: string) => r.slots.find((x) => x.paperId === id)!.date;
    // Class 6 sits its papers in subject order, one a day, from the first day.
    const six = subjects(exam, s.class6).map((x) => at(x.id));
    expect(six[0]).toBe(r.examDays[0]);
    expect(six).toEqual([...six].sort());
    expect(new Set(six).size).toBe(six.length);
    // Class 9: Physics and Accounting side by side (no student sits both); Biology and Higher
    // Maths apart (the science student takes both); Bangla never beside a group's paper.
    expect(at(paper(exam, s.class9, 'PHY').id)).toBe(at(paper(exam, s.class9, 'ACC').id));
    expect(at(paper(exam, s.class9, 'BIO').id)).not.toBe(at(paper(exam, s.class9, 'HMATH').id));
    expect(at(paper(exam, s.class9, 'BAN').id)).not.toBe(at(paper(exam, s.class9, 'PHY').id));
    // Nothing written: no dates, no audit.
    expect((await detail()).classes.flatMap((c) => c.subjects.map((x) => x.examDate))).toEqual(
      papers.map(() => null),
    );
    expect(await routineAudit(papers.map((p) => p.id))).toEqual([]);
    // Same rules, same draft.
    const again = (await preview().expect(200)).body as ExamRoutinePreview;
    expect(again).toEqual(r);
  });

  it('takes the rules: start times, combined papers, gaps; refuses ones naming other papers', async () => {
    const ban6 = paper(exam, s.class6, 'BAN').id;
    const eng6 = paper(exam, s.class6, 'ENG').id;
    const ban9 = paper(exam, s.class9, 'BAN').id;
    const two = (await preview({ startTimes: ['09:30', '14:00'], papersPerDay: 2 }).expect(200))
      .body as ExamRoutinePreview;
    expect(two.slots.find((x) => x.paperId === eng6)).toMatchObject({
      date: two.slots.find((x) => x.paperId === ban6)!.date,
      startTime: '14:00',
    });
    const together = (await preview({ together: [[ban6, ban9]] }).expect(200))
      .body as ExamRoutinePreview;
    const slot = (id: string) => together.slots.find((x) => x.paperId === id)!;
    expect(slot(ban6)).toEqual({ ...slot(ban9), paperId: ban6 });
    const gap = (await preview({ gaps: [{ paperId: eng6, days: 3 }] }).expect(200))
      .body as ExamRoutinePreview;
    const g = (id: string) => gap.slots.find((x) => x.paperId === id)!.date;
    expect(g(eng6) > addDays(g(ban6), 3)).toBe(true);

    expect(
      (await preview({ gaps: [{ paperId: randomUUID(), days: 1 }] }).expect(422)).body.code,
    ).toBe('UNKNOWN_PAPER');
    // A paper of another exam of the institute is not this exam's either.
    const other = await createExam(start(), end(), [s.class6]);
    const theirs = other.classes[0]!.subjects[0]!.id;
    expect((await preview({ gaps: [{ paperId: theirs, days: 1 }] }).expect(422)).body.code).toBe(
      'UNKNOWN_PAPER',
    );
    expect((await preview({ together: [[theirs, ban9]] }).expect(422)).body.code).toBe(
      'UNKNOWN_PAPER',
    );
    expect((await preview({ together: [[ban6, eng6]] }).expect(422)).body.code).toBe(
      'TOGETHER_SAME_CLASS',
    );
    await preview({ startTimes: ['14:00', '10:00'] }).expect(400);
    await preview({ papersPerDay: 4 }).expect(400);
  });

  it('OWNER/ADMIN only, module EXAMS, and only the institute’s own exam', async () => {
    for (const token of [s.tokens.teacher, s.tokens.accountant]) {
      await preview({}, exam.id, token).expect(403);
      await apply({ rules: {}, version: 'x' }, exam.id, token).expect(403);
      await http(h).get(`/exams/${exam.id}/routine/conflicts`).set(bearer(token)).expect(403);
    }
    await preview({}, exam.id, s.tokens.owner).expect(200);

    const off = (await createTenant(h, { modules: ['ATTENDANCE'] })).id;
    const offOwner = await addMember(h, off, { roles: ['OWNER'] });
    const offToken = (await otpLogin(h, offOwner.phone)).accessToken;
    await preview({}, exam.id, offToken).expect(403);

    const elsewhere = await createTenant(h, { modules: ['EXAMS'] });
    const admin = await addMember(h, elsewhere.id, { roles: ['ADMIN'] });
    const token = (await otpLogin(h, admin.phone)).accessToken;
    await preview({}, exam.id, token).expect(404);
    await apply({ rules: {}, version: 'x' }, exam.id, token).expect(404);
    await http(h).get(`/exams/${exam.id}/routine/conflicts`).set(bearer(token)).expect(404);
  });

  it('refuses a stale preview (409 PREVIEW_CHANGED) and an incomplete one (422)', async () => {
    const before = (await preview().expect(200)).body as ExamRoutinePreview;
    // The version is of the rules too: other rules than the preview's are refused.
    expect(
      (await apply({ rules: { papersPerDay: 2 }, version: before.version }).expect(409)).body.code,
    ).toBe('PREVIEW_CHANGED');
    // A room of two seats: class 6 (four students) no longer fits anywhere.
    const room = (
      await http(h)
        .post('/exams/rooms')
        .set(bearer(s.tokens.admin))
        .send({ name: 'ছোট কক্ষ', rows: 1, cols: 2 })
        .expect(201)
    ).body as ExamRoomView;
    const stale = await apply({ rules: {}, version: before.version }).expect(409);
    expect(stale.body.code).toBe('PREVIEW_CHANGED');
    const now = (await preview().expect(200)).body as ExamRoutinePreview;
    expect(now.version).not.toBe(before.version);
    expect(
      now.unplaced.filter((u) => subjects(exam, s.class6).some((x) => x.id === u.paperId)),
    ).toEqual(
      subjects(exam, s.class6).map((x) => ({ paperId: x.id, reason: 'TOO_MANY_CANDIDATES' })),
    );
    const incomplete = await apply({ rules: {}, version: now.version }).expect(422);
    expect(incomplete.body.code).toBe('ROUTINE_INCOMPLETE');
    expect(incomplete.body.unplaced).toEqual(now.unplaced);
    await http(h).delete(`/exams/rooms/${room.id}`).set(bearer(s.tokens.admin)).expect(204);

    // One exam day for class 6's seven papers (a Monday after the holiday's week); then a
    // window of a Friday alone.
    const monday = [7, 8, 9, 10, 11, 12, 13]
      .map((d) => addDays(start(), d))
      .find((d) => isoWeekday(d) === 1)!;
    const short = await createExam(monday, monday, [s.class6]);
    const one = (await preview({}, short.id).expect(200)).body as ExamRoutinePreview;
    expect(one.slots).toHaveLength(1);
    expect(new Set(one.unplaced.map((u) => u.reason))).toEqual(new Set(['WINDOW_FULL']));
    expect((await apply({ rules: {}, version: one.version }, short.id).expect(422)).body.code).toBe(
      'ROUTINE_INCOMPLETE',
    );
    const friday = addDays(monday, 4);
    await http(h)
      .patch(`/exams/${short.id}`)
      .set(bearer(s.tokens.admin))
      .send({ startsOn: friday, endsOn: friday })
      .expect(200);
    const none = (await preview({}, short.id).expect(200)).body as ExamRoutinePreview;
    expect(none.examDays).toEqual([]);
    expect(new Set(none.unplaced.map((u) => u.reason))).toEqual(new Set(['NO_EXAM_DAYS']));
    expect((await detail(short.id)).classes[0]!.subjects.every((x) => !x.examDate)).toBe(true);
  });

  it('refuses a window over 120 days (422 WINDOW_TOO_LONG); 120 days is drafted', async () => {
    const long = await createExam(start(), addDays(start(), 121), [s.class6]);
    const refused = await preview({}, long.id).expect(422);
    expect(refused.body).toMatchObject({ code: 'WINDOW_TOO_LONG', maxDays: 120 });
    expect((await apply({ rules: {}, version: 'x' }, long.id).expect(422)).body.code).toBe(
      'WINDOW_TOO_LONG',
    );
    // The saved routine's conflicts are still read.
    await http(h)
      .get(`/exams/${long.id}/routine/conflicts`)
      .set(bearer(s.tokens.admin))
      .expect(200);
    await http(h)
      .patch(`/exams/${long.id}`)
      .set(bearer(s.tokens.admin))
      .send({ endsOn: addDays(start(), 120) })
      .expect(200);
    const ok = (await preview({}, long.id).expect(200)).body as ExamRoutinePreview;
    expect(ok.unplaced).toEqual([]);
  });

  it('applies the previewed draft: every paper dated, one audit row each', async () => {
    const r = (await preview().expect(200)).body as ExamRoutinePreview;
    const out = (await apply({ rules: {}, version: r.version }).expect(200)).body as ExamDetail;
    const papers = out.classes.flatMap((c) => c.subjects);
    for (const p of papers) {
      const slot = r.slots.find((x) => x.paperId === p.id)!;
      expect([p.examDate, p.startTime]).toEqual([slot.date, slot.startTime]);
    }
    const audit = await routineAudit(papers.map((p) => p.id));
    expect(audit).toHaveLength(papers.length);
    for (const row of audit) {
      expect(row.action).toBe('UPDATE');
      expect(row.oldValues).toEqual({ examDate: null, startTime: null });
      expect(row.newValues).toMatchObject({ startTime: '10:00', source: 'routine-generator' });
    }
    // The same rules again: nothing to change, nothing written.
    const again = (await preview().expect(200)).body as ExamRoutinePreview;
    expect(again.replaces).toBe(0);
    await apply({ rules: {}, version: again.version }).expect(200);
    expect(await routineAudit(papers.map((p) => p.id))).toHaveLength(papers.length);
    expect(await conflicts()).toEqual({ conflicts: [], unscheduled: 0 });
    exam = out;
  });

  it('flags a hand-made clash, a paper on a holiday and a paper with no date', async () => {
    const ban6 = paper(exam, s.class6, 'BAN');
    const eng6 = paper(exam, s.class6, 'ENG');
    const math6 = paper(exam, s.class6, 'MATH');
    const sci6 = paper(exam, s.class6, 'SCI');
    await setSubject(eng6, ban6.examDate, ban6.startTime);
    await setSubject(math6, holiday, '10:00');
    await setSubject(sci6, null, null);
    const c = await conflicts();
    expect(c.unscheduled).toBe(1);
    expect(c.conflicts).toContainEqual({
      type: 'CLASH',
      date: ban6.examDate,
      startTime: ban6.startTime,
      paperIds: [ban6.id, eng6.id],
      students: 4,
      kind: 'CLASS',
    });
    expect(c.conflicts).toContainEqual({
      type: 'NON_WORKING_DAY',
      paperId: math6.id,
      date: holiday,
      reason: 'HOLIDAY',
      ...HOLIDAY,
    });
    expect(c.conflicts).toHaveLength(2);
    // The draft would put both back (the one with no date is not a replacement).
    expect(((await preview().expect(200)).body as ExamRoutinePreview).replaces).toBe(2);
    exam = await detail();
  });

  it('refuses to move a paper with marks (409 MARKS_EXIST), and an archived exam', async () => {
    exam = (await http(h).post(`/exams/${exam.id}/open`).set(bearer(s.tokens.admin)).expect(200))
      .body as ExamDetail;
    const eng6 = paper(exam, s.class6, 'ENG');
    const student = s.students.sixB[0]!.id;
    await http(h)
      .put('/exams/sheets')
      .set(bearer(s.tokens.admin))
      .send({
        examSubjectId: eng6.id,
        sectionId: s.sections.sixB,
        submissionId: randomUUID(),
        baseVersion: 0,
        action: 'SAVE',
        entries: eng6.components.map((comp) => ({
          studentId: student,
          key: comp.key,
          value: '10',
        })),
      })
      .expect(200);
    // The preview says which: English has marks and the draft would move it.
    const r = (await preview().expect(200)).body as ExamRoutinePreview;
    expect(r.withMarks).toEqual([eng6.id]);
    const refused = await apply({ rules: {}, version: r.version }).expect(409);
    expect(refused.body).toMatchObject({ code: 'MARKS_EXIST', examSubjectIds: [eng6.id] });
    // Nothing moved: the holiday paper is still there.
    expect(paper(await detail(), s.class6, 'MATH').examDate).toBe(holiday);

    await http(h).post(`/exams/${exam.id}/archive`).set(bearer(s.tokens.admin)).expect(200);
    expect((await apply({ rules: {}, version: r.version }).expect(409)).body.code).toBe('ARCHIVED');
    // The saved routine's conflicts can still be read.
    expect((await conflicts()).conflicts.length).toBeGreaterThan(0);
  });
});
