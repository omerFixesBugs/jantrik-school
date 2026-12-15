import { withTenant } from '@jantrik/db';
import type { ExamDetail, ExamResultsSummary, PublishCheck } from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import { fillAndLock } from './support/exam-marks.js';

/*
 * GET /exams/:id/results-summary (docs/plans/phase1-workload.md, item c): pass/fail by class and
 * section, per subject, and the fail list, counted from the tabulation (live before publish, the
 * snapshot after). Class 6: six[0] 85 % and six[1] 70 % pass, six[2] fails Bangla (CQ 20 of 70),
 * sixB[0] (6 খ) is absent from every paper.
 */

const marks = (s: ExamsSchool) => (code: string, key: string, studentId: string) => {
  if (studentId === s.students.sixB[0]!.id) return 'a';
  if (studentId === s.students.six[2]!.id && code === 'BAN' && key === 'CQ') return '20';
  const level = studentId === s.students.six[0]!.id ? 0.85 : 0.7;
  const full = key === 'CQ' ? 70 : key === 'MCQ' ? 30 : 100;
  return String(Math.round(full * level));
};

describe('GET /exams/:id/results-summary', () => {
  let h: Harness;
  let s: ExamsSchool;
  let other: ExamsSchool;
  let exam: ExamDetail;
  let ecId: string;

  const summary = (token: string, query: Record<string, string> = {}) =>
    http(h).get(`/exams/${exam.id}/results-summary`).query(query).set(bearer(token));
  const read = async (token: string, query: Record<string, string> = {}) =>
    (await summary(token, query).expect(200)).body as ExamResultsSummary;
  const subjectId = (r: ExamResultsSummary, code: string) =>
    r.classes[0]!.subjectNames.find((x) => x.subject.code === code)!.examSubjectId;

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    other = await examsSchool(h);
    const today = testToday(h);
    exam = (
      await http(h)
        .post('/exams')
        .set(bearer(s.tokens.admin))
        .send({
          academicYearId: s.yearId,
          kind: 'HALF_YEARLY',
          nameBn: 'অর্ধবার্ষিক',
          nameEn: 'Half-yearly',
          startsOn: today,
          endsOn: today,
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    await http(h)
      .put(`/exams/${exam.id}/classes`)
      .set(bearer(s.tokens.admin))
      .send({ classLevelIds: [s.class6] })
      .expect(200);
    exam = (await http(h).post(`/exams/${exam.id}/open`).set(bearer(s.tokens.admin)).expect(200))
      .body as ExamDetail;
    ecId = exam.classes[0]!.id;
  });
  afterAll(() => h.close());

  it('before any marks: every student incomplete, no pass rate, provisional', async () => {
    const r = await read(s.tokens.admin);
    expect(r.exam).toMatchObject({ id: exam.id, resultMode: 'GPA' });
    expect(r.classes).toHaveLength(1);
    const c = r.classes[0]!;
    expect(c).toMatchObject({ examClassId: ecId, source: 'PREVIEW', stale: false });
    expect(c.total).toEqual({
      candidates: 4,
      absent: 0,
      incomplete: 4,
      passed: 0,
      failed: 0,
      passPercentH: null,
    });
    expect(c.failing).toEqual([]);
  });

  it('counts the marks: by class, section and subject, with the fail list', async () => {
    await fillAndLock(
      h,
      s.tokens.admin,
      exam,
      { [s.class6]: [s.sections.six, s.sections.sixB] },
      marks(s),
    );
    const r = await read(s.tokens.owner);
    const c = r.classes[0]!;
    expect(c.source).toBe('PREVIEW');
    expect(c.total).toEqual({
      candidates: 4,
      absent: 1,
      incomplete: 0,
      passed: 2,
      failed: 1,
      passPercentH: 6666,
    });
    expect(
      c.sections.map((x) => [x.section.id, x.candidates, x.passed, x.failed, x.absent]),
    ).toEqual([
      [s.sections.six, 3, 2, 1, 0],
      [s.sections.sixB, 1, 0, 0, 1],
    ]);
    expect(c.failing).toEqual([
      expect.objectContaining({
        studentId: s.students.six[2]!.id,
        section: { id: s.sections.six, name: expect.any(String) },
        failed: [
          expect.objectContaining({
            examSubjectId: subjectId(r, 'BAN'),
            status: 'COMPLETE',
            letter: 'F',
          }),
        ],
      }),
    ]);
    const ban = c.subjects.find((x) => x.examSubjectId === subjectId(r, 'BAN'))!;
    expect(ban).toMatchObject({ candidates: 4, absent: 1, passed: 2, failed: 1 });
    // GPA mode: the grade spread, best first (six[0] A+, six[1] A, six[2] F); the absent paper
    // (letter F on the tabulation) stays out of it.
    expect(ban.grades).toEqual([
      { letter: 'A+', count: 1 },
      { letter: 'A', count: 1 },
      { letter: 'F', count: 1 },
    ]);
    // A class teacher before publish: the live counts of their section only.
    const mine = (await read(s.tokens.teacher, { sectionId: s.sections.six })).classes[0]!;
    expect(mine.source).toBe('PREVIEW');
    expect(mine.total).toMatchObject({ candidates: 3, absent: 0, passed: 2, failed: 1 });
    expect(mine.sections.map((x) => x.section.id)).toEqual([s.sections.six]);
  });

  it('after publish: the same counts, from the snapshot', async () => {
    const check = (
      await http(h)
        .get(`/exams/${exam.id}/classes/${ecId}/publish-check`)
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as PublishCheck;
    await http(h)
      .post(`/exams/${exam.id}/classes/${ecId}/publish`)
      .set(bearer(s.tokens.admin))
      .send({ baseVersion: check.publishedVersion })
      .expect(200);
    const c = (await read(s.tokens.admin)).classes[0]!;
    expect(c.source).toBe('PUBLISHED');
    expect(c.total).toMatchObject({ candidates: 4, absent: 1, passed: 2, failed: 1 });
    expect(c.failing.map((f) => f.studentId)).toEqual([s.students.six[2]!.id]);
  });

  it('one class, or one section', async () => {
    expect((await read(s.tokens.admin, { examClassId: ecId })).classes).toHaveLength(1);
    const ka = (await read(s.tokens.admin, { sectionId: s.sections.six })).classes[0]!;
    expect(ka.total.candidates).toBe(3);
    expect(ka.sections.map((x) => x.section.id)).toEqual([s.sections.six]);
    await summary(s.tokens.admin, { examClassId: s.sections.six }).expect(404);
    // A section of a class not in the exam: nothing to show.
    expect((await read(s.tokens.admin, { sectionId: s.sections.nine })).classes).toEqual([]);
    // A section of another year: not this exam's.
    const oldSection = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const year = await tx.academicYear.create({
        data: {
          tenantId: s.tenantId,
          name: String(s.year - 1),
          startDate: new Date(Date.UTC(s.year - 1, 0, 1)),
          endDate: new Date(Date.UTC(s.year - 1, 11, 31)),
        },
      });
      const section = await tx.section.create({
        data: { tenantId: s.tenantId, academicYearId: year.id, classLevelId: s.class6, name: 'ক' },
      });
      return section.id;
    });
    await summary(s.tokens.admin, { sectionId: oldSection }).expect(404);
  });

  it('a class teacher: their own section only, and they must name it', async () => {
    const mine = (await read(s.tokens.teacher, { sectionId: s.sections.six })).classes[0]!;
    expect(mine.total.candidates).toBe(3);
    expect(mine.failing.map((f) => f.studentId)).toEqual([s.students.six[2]!.id]);
    await summary(s.tokens.teacher).expect(403);
    const r = await summary(s.tokens.teacher, { sectionId: s.sections.sixB }).expect(403);
    expect(r.body.code).toBe('NOT_CLASS_TEACHER');
  });

  it('nobody else: a subject teacher, an accountant, a guardian, another institute', async () => {
    // otherTeacher teaches in 6 ক (a section teacher, so the tabulation lets them in) but is not
    // its class teacher.
    await http(h)
      .put(`/attendance/sections/${s.sections.six}/teachers`)
      .set(bearer(s.tokens.admin))
      .send({
        teachers: [
          { userId: s.userIds.teacher, isClassTeacher: true },
          { userId: s.userIds.otherTeacher, isClassTeacher: false },
        ],
      })
      .expect(200);
    const r = await summary(s.tokens.otherTeacher, { sectionId: s.sections.six }).expect(403);
    expect(r.body.code).toBe('NOT_CLASS_TEACHER');
    await summary(s.tokens.accountant).expect(403);
    await summary(s.tokens.guardian).expect(403);
    await summary(other.tokens.admin).expect(404);
  });

  it('rejects a malformed filter', async () => {
    await summary(s.tokens.admin, { sectionId: 'not-a-uuid' }).expect(400);
  });
});
