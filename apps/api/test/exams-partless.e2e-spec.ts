import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import type {
  ExamDetail,
  MarkSheetView,
  PublishCheck,
  ReportCards,
  Tabulation,
} from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import { fillAndLock } from './support/exam-marks.js';

/**
 * A subject without marks parts (review of #66, day run 30 Nov 2026). NCTB classes 1–5 (and
 * coaching templates, Ibtedayi and Alim) have no default parts, and an office may open an exam
 * before setting them. Such a subject has full marks 0: it must never grade A+ or pass. Its sheet
 * cannot be submitted, the preview shows it incomplete, publish is refused (422
 * SUBJECT_WITHOUT_MARKS, naming the subjects), and a snapshot published before keeps its values.
 */
describe('exams: a subject without marks parts never grades A+', () => {
  let h: Harness;
  let s: ExamsSchool;
  let class1: string;
  let section1: string;
  let exam: ExamDetail;
  let ecId: string;
  let students: { id: string; roll: number }[] = [];

  const check = async () =>
    (
      await http(h)
        .get(`/exams/${exam.id}/classes/${ecId}/publish-check`)
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as PublishCheck;
  const publish = (baseVersion: number) =>
    http(h)
      .post(`/exams/${exam.id}/classes/${ecId}/publish`)
      .set(bearer(s.tokens.admin))
      .send({ baseVersion });
  const tabulation = async () =>
    (
      await http(h)
        .get(`/exams/${exam.id}/classes/${ecId}/tabulation`)
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as Tabulation;
  const codes = (subjects: { subject: { code: string } }[]) =>
    subjects.map((x) => x.subject.code).sort();

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    const today = testToday(h);
    // Class 1 ক, with no students yet (they are admitted after the exam opens).
    ({ class1, section1 } = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const level = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_1' } });
      const section = await tx.section.create({
        data: {
          tenantId: s.tenantId,
          academicYearId: s.yearId,
          classLevelId: level.id,
          name: 'ক',
        },
      });
      return { class1: level.id, section1: section.id };
    }));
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
      .send({ classLevelIds: [class1] })
      .expect(200);
    // Opening needs only a subject per class, not their parts: offices set parts later.
    exam = (await http(h).post(`/exams/${exam.id}/open`).set(bearer(s.tokens.admin)).expect(200))
      .body as ExamDetail;
    ecId = exam.classes[0]!.id;
  });
  afterAll(() => h.close());

  it('a sheet without parts cannot be submitted (so never locked), even while its section is empty', async () => {
    const subjects = exam.classes[0]!.subjects;
    // NCTB classes 1–5 have no default parts.
    expect(codes(subjects)).toEqual(['BAN', 'ENG', 'MATH']);
    expect(subjects.every((x) => x.components.length === 0 && x.fullMarks === 0)).toBe(true);
    const refused: unknown[] = [];
    for (const es of subjects) {
      const view = (
        await http(h)
          .get('/exams/sheets')
          .query({ examSubjectId: es.id, sectionId: section1 })
          .set(bearer(s.tokens.admin))
          .expect(200)
      ).body as MarkSheetView;
      const r = await http(h).put('/exams/sheets').set(bearer(s.tokens.admin)).send({
        examSubjectId: es.id,
        sectionId: section1,
        submissionId: randomUUID(),
        baseVersion: view.sheet.version,
        action: 'SUBMIT',
        entries: [],
      });
      refused.push([r.status, r.body.code]);
    }
    const lockAll = await http(h)
      .post(`/exams/${exam.id}/classes/${ecId}/lock-all`)
      .set(bearer(s.tokens.admin))
      .expect(200);
    expect(refused).toEqual(subjects.map(() => [422, 'SUBJECT_WITHOUT_MARKS']));
    expect(lockAll.body.locked).toBe(0);
  });

  it('students admitted later: the preview shows the part-less subjects incomplete, no GPA', async () => {
    students = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const out: { id: string; roll: number }[] = [];
      for (const roll of [1, 2]) {
        const st = await tx.student.create({
          data: {
            tenantId: s.tenantId,
            studentCode: `P-${randomUUID().slice(0, 8)}`,
            nameBn: `শিশু ${roll}`,
            nameEn: `Child ${roll}`,
          },
        });
        await tx.enrolment.create({
          data: {
            tenantId: s.tenantId,
            studentId: st.id,
            academicYearId: s.yearId,
            classLevelId: class1,
            sectionId: section1,
            roll,
          },
        });
        out.push({ id: st.id, roll });
      }
      return out;
    });
    await http(h)
      .post(`/exams/${exam.id}/candidates/sync`)
      .set(bearer(s.tokens.admin))
      .send({ dryRun: false })
      .expect(200);

    const t = await tabulation();
    expect(t.source).toBe('PREVIEW');
    expect(t.rows).toHaveLength(2);
    for (const row of t.rows) {
      expect(row).toMatchObject({
        complete: false,
        passed: false,
        gpaH: null,
        letter: null,
        classPosition: null,
      });
      expect(row.subjects).toHaveLength(3);
      for (const cell of row.subjects) {
        expect(cell).toMatchObject({ status: 'INCOMPLETE', letter: null, passed: false });
      }
    }
    const c = await check();
    expect(codes(c.blockers.subjectsWithoutMarks)).toEqual(['BAN', 'ENG', 'MATH']);
    expect(c.blockers.incompleteStudents).toBe(2);
  });

  it('publishing is refused with SUBJECT_WITHOUT_MARKS, naming the subjects', async () => {
    const r = await publish(0);
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('SUBJECT_WITHOUT_MARKS');
    expect(codes(r.body.subjects)).toEqual(['BAN', 'ENG', 'MATH']);
    expect((await check()).isPublished).toBe(false);
  });

  it('a snapshot published before this fix keeps its stored values; republishing waits for parts', async () => {
    // What publishing stored before the fix: every part-less subject A+ (5.0), GPA 5.00.
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      await tx.examResult.createMany({
        data: students.map((st) => ({
          tenantId: s.tenantId,
          examId: exam.id,
          examClassId: ecId,
          classLevelId: class1,
          studentId: st.id,
          sectionId: section1,
          roll: st.roll,
          totalH: 0,
          fullMarks: 0,
          percentH: 0,
          gpaH: 500,
          gpaWithoutOptionalH: 500,
          letter: 'A+',
          passed: true,
          failedSubjects: 0,
          classPosition: 1,
          sectionPosition: 1,
          subjects: exam.classes[0]!.subjects.map((es) => ({
            examSubjectId: es.id,
            subjectId: es.subject.id,
            optional: false,
            status: 'COMPLETE',
            obtainedH: 0,
            fullMarks: 0,
            letter: 'A+',
            gradePoint: 5,
            passed: true,
            marks: {},
          })),
          publishedVersion: 1,
        })),
      });
      await tx.examClass.update({
        where: { id: ecId },
        data: {
          isPublished: true,
          publishedVersion: 1,
          publishedAt: new Date(),
          publishedById: s.userIds.admin,
        },
      });
    });
    const t = await tabulation();
    expect(t.source).toBe('PUBLISHED');
    for (const row of t.rows) expect(row).toMatchObject({ gpaH: 500, letter: 'A+' });
    const cards = (
      await http(h)
        .get(`/exams/${exam.id}/report-cards`)
        .query({ sectionId: section1 })
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as ReportCards;
    expect(cards.cards.flatMap((c) => c.subjects.map((x) => x.letter))).toEqual(
      Array(6).fill('A+'),
    );
    // The office sees why it cannot republish; the stored snapshot is not rewritten meanwhile.
    const c = await check();
    expect(c.isPublished).toBe(true);
    expect(codes(c.blockers.subjectsWithoutMarks)).toEqual(['BAN', 'ENG', 'MATH']);
    expect((await publish(1)).body.code).toBe('SUBJECT_WITHOUT_MARKS');
  });

  it('once the office sets the parts and the marks are in, publishing grades what was earned', async () => {
    for (const es of exam.classes[0]!.subjects) {
      await http(h)
        .put(`/exams/${exam.id}/subjects/${es.id}`)
        .set(bearer(s.tokens.admin))
        .send({
          examDate: null,
          startTime: null,
          passRule: 'PER_COMPONENT',
          components: [
            {
              key: 'WRITTEN',
              kind: 'WRITTEN',
              nameBn: 'লিখিত',
              nameEn: 'Written',
              fullMarks: 100,
              passMarks: 33,
            },
          ],
          passGroups: [],
        })
        .expect(200);
    }
    await fillAndLock(h, s.tokens.admin, exam, { [class1]: [section1] }, (_c, _k, _id, roll) =>
      roll === 1 ? '85' : '70',
    );
    expect((await check()).blockers).toEqual({
      unlockedSheets: [],
      incompleteStudents: 0,
      subjectsWithoutMarks: [],
      // No assessment term: nothing from a scheme (FA3).
      scheme: [],
    });
    const published = (await publish(1).expect(200)).body as PublishCheck;
    expect(published).toMatchObject({ isPublished: true, publishedVersion: 2 });
    const rows = new Map((await tabulation()).rows.map((r) => [r.roll, r]));
    expect(rows.get(1)).toMatchObject({ gpaH: 500, letter: 'A+', passed: true, classPosition: 1 });
    expect(rows.get(2)).toMatchObject({ gpaH: 400, letter: 'A', passed: true, classPosition: 2 });
  });
});
