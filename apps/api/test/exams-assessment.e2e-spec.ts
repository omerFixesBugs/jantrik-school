import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  findAssessmentPreset,
  presetContent,
  type AssessmentInstanceView,
  type AssessmentSchemeContent,
  type AssessmentSchemeView,
  type ExamDetail,
  type PublishCheck,
  type ReportCards,
  type Tabulation,
} from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import { fillAndLock } from './support/exam-marks.js';

/**
 * FA3a (docs/exams.md, "Assessment schemes at publish"): Bangla in class 6 is graded by a
 * half-yearly 40 + annual 60 scheme (class tests 20 + the exam 80 in each term; the half-yearly's
 * class tests under make-up, the annual's excluded). The half-yearly exam is the `half-yearly`
 * term, the annual exam the `annual` term. Every other subject is graded as before.
 *
 * Half-yearly marks: six[0] 90 everywhere, the others 70. Class tests (of 20):
 * 6 ক CT 1: six[0] 20, six[1] 10, six[2] absent (made up: 14); CT 2: six[0] 16, six[1] blank,
 * six[2] 12. 6 খ CT 1: sixB[0] 15. Half-yearly Bangla: 90, 66, 69 and 71.
 * Annual marks: 80 everywhere; CT 3: six[0] 20, six[1] and six[2] 10, sixB[0] absent (left out).
 * Annual Bangla: 86.40, 70.80, 72 and 66.80 (the half-yearly's exam counts with its own total, 70
 * for six[1], never its scheme mark 66).
 */
describe('exams: publishing with an assessment scheme (FA3a)', () => {
  let h: Harness;
  let s: ExamsSchool;
  let scheme: AssessmentSchemeView;
  let half: ExamDetail;
  let annual: ExamDetail;
  const columns: Record<string, AssessmentInstanceView> = {};

  const admin = () => bearer(s.tokens.admin);
  const ec = (exam: ExamDetail) => exam.classes[0]!.id;
  const check = async (exam: ExamDetail) =>
    (
      await http(h)
        .get(`/exams/${exam.id}/classes/${ec(exam)}/publish-check`)
        .set(admin())
        .expect(200)
    ).body as PublishCheck;
  const publish = (exam: ExamDetail, baseVersion: number) =>
    http(h)
      .post(`/exams/${exam.id}/classes/${ec(exam)}/publish`)
      .set(admin())
      .send({ baseVersion });
  const tabulation = async (exam: ExamDetail) =>
    (
      await http(h)
        .get(`/exams/${exam.id}/classes/${ec(exam)}/tabulation`)
        .set(admin())
        .expect(200)
    ).body as Tabulation;
  /** Each student's obtained marks (hundredths) in one subject, from the tabulation. */
  const marksIn = async (exam: ExamDetail, code: string) => {
    const examSubjectId = exam.classes[0]!.subjects.find((x) => x.subject.code === code)!.id;
    const rows = (await tabulation(exam)).rows;
    return Object.fromEntries(
      rows.map((r) => [
        r.studentId,
        r.subjects.find((c) => c.examSubjectId === examSubjectId)!.obtainedH,
      ]),
    );
  };
  const setTerm = (exam: ExamDetail, termKey: string | null) =>
    http(h)
      .put(`/exams/${exam.id}/classes/${ec(exam)}/assessment-term`)
      .set(admin())
      .send({ termKey });
  const newExam = async (kind: 'HALF_YEARLY' | 'ANNUAL', nameEn: string) => {
    const today = testToday(h);
    const exam = (
      await http(h)
        .post('/exams')
        .set(admin())
        .send({
          academicYearId: s.yearId,
          kind,
          nameBn: nameEn,
          nameEn,
          startsOn: today,
          endsOn: today,
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    await http(h)
      .put(`/exams/${exam.id}/classes`)
      .set(admin())
      .send({ classLevelIds: [s.class6] })
      .expect(200);
    return (await http(h).post(`/exams/${exam.id}/open`).set(admin()).expect(200))
      .body as ExamDetail;
  };
  /** A column (of 20, today) and its marks: student id → '15' / 'a' / '' (with a make-up). */
  const column = async (
    name: string,
    sectionId: string,
    termKey: string,
    componentKey: string,
    values: Record<string, string | { value: string; madeUp: string }>,
  ) => {
    const col = (
      await http(h)
        .post('/assessment/instances')
        .set(admin())
        .send({
          sectionId,
          subjectId: s.subjects.six['BAN'],
          termKey,
          componentKey,
          title: name,
          heldOn: testToday(h),
          fullMarks: 20,
        })
        .expect(201)
    ).body as AssessmentInstanceView;
    columns[name] = col;
    await saveColumn(col, values).expect(200);
    return col;
  };
  const saveColumn = (
    col: AssessmentInstanceView,
    values: Record<string, string | { value: string; madeUp: string }>,
    baseVersion = 0,
  ) =>
    http(h)
      .put(`/assessment/instances/${col.id}/marks`)
      .set(admin())
      .send({
        submissionId: randomUUID(),
        baseVersion,
        entries: Object.entries(values).map(([studentId, v]) =>
          typeof v === 'string'
            ? { studentId, value: v, madeUp: null }
            : { studentId, value: v.value, madeUp: v.madeUp },
        ),
      });

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    const content: AssessmentSchemeContent = presetContent(
      findAssessmentPreset('ct20-exam80-terms')!,
    );
    content.terms[0]!.components[0]!.absentRule = 'MAKE_UP';
    scheme = (
      await http(h)
        .post('/assessment/schemes')
        .set(admin())
        .send({ nameBn: 'স্কিম', nameEn: 'Scheme', content })
        .expect(201)
    ).body as AssessmentSchemeView;
    await http(h)
      .put('/assessment/assignments')
      .set(admin())
      .send({
        academicYearId: s.yearId,
        classLevelId: s.class6,
        subjectId: s.subjects.six['BAN'],
        schemeId: scheme.id,
      })
      .expect(200);
    half = await newExam('HALF_YEARLY', 'Half-yearly');
    annual = await newExam('ANNUAL', 'Annual');
  });
  afterAll(() => h.close());

  it('an exam takes a term once a year; the class setup shows it', async () => {
    const set = await setTerm(half, 'half-yearly').expect(200);
    expect((set.body as ExamDetail).classes[0]!.assessmentTermKey).toBe('half-yearly');
    const taken = await setTerm(annual, 'half-yearly').expect(409);
    expect(taken.body.code).toBe('TERM_TAKEN');
    await setTerm(annual, 'annual').expect(200);
    await setTerm(half, 'Not a key').expect(400);
  });

  it('the half-yearly waits for its class tests and every make-up mark', async () => {
    const [six, sixB] = [s.students.six, s.students.sixB];
    await fillAndLock(
      h,
      s.tokens.admin,
      half,
      { [s.class6]: [s.sections.six, s.sections.sixB] },
      (_code, key, studentId) => {
        const level = studentId === six[0]!.id ? 0.9 : 0.7;
        const full = key === 'CQ' ? 70 : key === 'MCQ' ? 30 : 100;
        return String(Math.round(full * level));
      },
    );
    const before = await check(half);
    expect(before.blockers.incompleteStudents).toBe(0);
    expect(
      before.blockers.scheme
        .map((b) => [b.code, b.subject?.code, b.section?.id, b.count])
        .sort((a, b) => String(a[2]).localeCompare(String(b[2]))),
    ).toEqual(
      [
        ['NO_ASSESSMENTS', 'BAN', s.sections.six, 1],
        ['NO_ASSESSMENTS', 'BAN', s.sections.sixB, 1],
      ].sort((a, b) => String(a[2]).localeCompare(String(b[2]))),
    );
    expect((await publish(half, 0).expect(409)).body.code).toBe('NOT_READY');
    // The breakdown CSV is for published results only (FA3c).
    const early = await http(h)
      .get(`/exams/${half.id}/classes/${ec(half)}/scheme-breakdown/csv`)
      .set(admin())
      .expect(409);
    expect(early.body.code).toBe('NOT_PUBLISHED');

    const ct1 = await column('CT 1', s.sections.six, 'half-yearly', 'ct-1', {
      [six[0]!.id]: '20',
      [six[1]!.id]: '10',
      [six[2]!.id]: 'a',
    });
    await column('CT 2', s.sections.six, 'half-yearly', 'ct-1', {
      [six[0]!.id]: '16',
      [six[1]!.id]: '',
      [six[2]!.id]: '12',
    });
    await column('CT 1 খ', s.sections.sixB, 'half-yearly', 'ct-1', { [sixB[0]!.id]: '15' });
    const pending = await check(half);
    expect(pending.blockers.scheme.map((b) => [b.code, b.section?.id, b.count])).toEqual([
      ['MAKE_UP_PENDING', s.sections.six, 1],
    ]);
    await saveColumn(
      ct1,
      {
        [six[0]!.id]: '20',
        [six[1]!.id]: '10',
        [six[2]!.id]: { value: 'a', madeUp: '14' },
      },
      1,
    ).expect(200);
    const ready = await check(half);
    expect(ready.blockers.scheme).toEqual([]);
    // six[1]'s blank in CT 2 is shown, never counted.
    expect(ready.warnings.scheme.map((w) => [w.code, w.section?.id, w.count])).toEqual([
      ['NOT_ENTERED', s.sections.six, 1],
    ]);
  });

  it('publishes Bangla by the scheme, every other subject as before', async () => {
    const [six, sixB] = [s.students.six, s.students.sixB];
    await publish(half, 0).expect(200);
    expect(await marksIn(half, 'BAN')).toEqual({
      [six[0]!.id]: 9000,
      [six[1]!.id]: 6600,
      [six[2]!.id]: 6900,
      [sixB[0]!.id]: 7100,
    });
    expect(await marksIn(half, 'ENG')).toEqual({
      [six[0]!.id]: 9000,
      [six[1]!.id]: 7000,
      [six[2]!.id]: 7000,
      [sixB[0]!.id]: 7000,
    });
    const stored = await withTenant(h.prisma, s.tenantId, async (tx) => ({
      uses: await tx.assessmentSchemeUse.findMany({ where: { examClassId: ec(half) } }),
      result: await tx.examResult.findFirstOrThrow({
        where: { examClassId: ec(half), studentId: six[1]!.id },
      }),
      examClass: await tx.examClass.findUniqueOrThrow({ where: { id: ec(half) } }),
    }));
    expect(stored.uses).toMatchObject([
      { schemeId: scheme.id, termKeys: ['half-yearly'], subjectIds: [s.subjects.six['BAN']] },
    ]);
    const ban = (stored.result.subjects as { subjectId: string; scheme?: unknown }[]).find(
      (x) => x.subjectId === s.subjects.six['BAN'],
    );
    // The breakdown: this exam's own total (70), then the term's parts.
    expect(ban?.scheme).toMatchObject({
      schemeId: scheme.id,
      exam: { scoreH: 7000, absent: false },
      terms: [
        {
          key: 'half-yearly',
          contributionH: 6600,
          components: [
            { key: 'ct-1', contributionH: 1000, aggregate: { counted: 1, blank: 1 } },
            { key: 'half-yearly-exam', contributionH: 5600 },
          ],
        },
      ],
    });
    expect(stored.examClass.gradingSnapshot).toMatchObject({
      assessment: { termKey: 'half-yearly', schemes: [{ id: scheme.id, version: scheme.version }] },
    });
  });

  it('a counted column takes no marks, edits or removal; the term stays while published', async () => {
    const col = columns['CT 2']!;
    const six = s.students.six;
    const save = await saveColumn(
      col,
      { [six[0]!.id]: '17', [six[1]!.id]: '', [six[2]!.id]: '12' },
      1,
    ).expect(409);
    expect(save.body.code).toBe('PUBLISHED');
    const edit = await http(h)
      .patch(`/assessment/instances/${col.id}`)
      .set(admin())
      .send({ version: 1, title: 'Renamed' })
      .expect(409);
    expect(edit.body.code).toBe('PUBLISHED');
    expect(
      (await http(h).delete(`/assessment/instances/${col.id}`).set(admin()).expect(409)).body.code,
    ).toBe('PUBLISHED');
    const added = await http(h)
      .post('/assessment/instances')
      .set(admin())
      .send({
        sectionId: s.sections.six,
        subjectId: s.subjects.six['BAN'],
        termKey: 'half-yearly',
        componentKey: 'ct-1',
        title: 'CT late',
        heldOn: testToday(h),
        fullMarks: 20,
      })
      .expect(409);
    expect(added.body.code).toBe('PUBLISHED');
    expect((await setTerm(half, null).expect(409)).body.code).toBe('PUBLISHED');
    // The scheme a published result used stays.
    expect(
      (await http(h).delete(`/assessment/schemes/${scheme.id}`).set(admin()).expect(409)).body.code,
    ).toBe('IN_USE');
  });

  it('the annual counts both terms, with the half-yearly exam as published', async () => {
    const [six, sixB] = [s.students.six, s.students.sixB];
    // A term the scheme lacks: Bangla is graded from the exam alone, with a warning.
    await setTerm(annual, 'mid-term').expect(200);
    expect(
      (await check(annual)).warnings.scheme.map((w) => [w.code, w.subject?.code, w.count]),
    ).toEqual([['TERM_NOT_IN_SCHEME', 'BAN', 4]]);
    await setTerm(annual, 'annual').expect(200);
    await fillAndLock(
      h,
      s.tokens.admin,
      annual,
      { [s.class6]: [s.sections.six, s.sections.sixB] },
      (_code, key) => String(key === 'CQ' ? 56 : key === 'MCQ' ? 24 : 80),
    );
    await column('CT 3', s.sections.six, 'annual', 'ct-2', {
      [six[0]!.id]: '20',
      [six[1]!.id]: '10',
      [six[2]!.id]: '10',
    });
    await column('CT 3 খ', s.sections.sixB, 'annual', 'ct-2', { [sixB[0]!.id]: 'a' });

    // Without the half-yearly published, its exam is missing.
    await http(h)
      .post(`/exams/${half.id}/classes/${ec(half)}/unpublish`)
      .set(admin())
      .send({ reason: 'Checking the class tests' })
      .expect(200);
    const waiting = await check(annual);
    expect(waiting.blockers.scheme.map((b) => [b.code, b.termKey, b.count])).toEqual([
      ['TERM_NOT_PUBLISHED', 'half-yearly', 1],
    ]);
    // Unpublished, its columns open again.
    await saveColumn(
      columns['CT 2']!,
      { [six[0]!.id]: '16', [six[1]!.id]: '', [six[2]!.id]: '12' },
      1,
    ).expect(200);
    await publish(half, 1).expect(200);

    // sixB[0], absent from the annual's only class test (left out), has nothing counted there.
    expect(
      (await check(annual)).warnings.scheme
        .map((w) => [w.code, w.section?.id, w.count])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ['NOT_ENTERED', s.sections.six, 1],
      ['NOTHING_COUNTED', s.sections.sixB, 1],
    ]);
    await publish(annual, 0).expect(200);
    expect(await marksIn(annual, 'BAN')).toEqual({
      [six[0]!.id]: 8640,
      [six[1]!.id]: 7080,
      [six[2]!.id]: 7200,
      [sixB[0]!.id]: 6680,
    });
    expect((await marksIn(annual, 'ENG'))[six[1]!.id]).toBe(8000);
    const uses = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.assessmentSchemeUse.findMany({ where: { examClassId: ec(annual) } }),
    );
    expect(uses.map((u) => u.termKeys)).toEqual([['half-yearly', 'annual']]);
    // The card can name the half-yearly as it was published (its second version).
    const row = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.examResult.findFirstOrThrow({
        where: { examClassId: ec(annual), studentId: six[1]!.id },
      }),
    );
    const ban = (row.subjects as { subjectId: string; scheme?: { earlier: unknown } }[]).find(
      (x) => x.subjectId === s.subjects.six['BAN'],
    );
    expect(ban?.scheme?.earlier).toEqual([
      { termKey: 'half-yearly', examClassId: ec(half), publishedVersion: 2 },
    ]);
  });

  it('the report card and the CSV show how the marks were made (FA3c)', async () => {
    const six = s.students.six;
    const cards = (
      await http(h)
        .get(`/exams/${annual.id}/report-cards`)
        .query({ studentId: six[1]!.id })
        .set(admin())
        .expect(200)
    ).body as ReportCards;
    const subjects = cards.cards[0]!.subjects;
    expect(subjects.find((x) => x.subject.code === 'ENG')!.scheme).toBeNull();
    const ban = subjects.find((x) => x.subject.code === 'BAN')!;
    // Half-yearly: CT 10 of 20 (one counted) gives 4 of 8; its exam 70 of 100 gives 22.40 of 32.
    expect(ban.scheme).toMatchObject({
      nameEn: 'Scheme',
      terms: [
        {
          key: 'half-yearly',
          nameEn: 'Half-yearly',
          contributionH: 2640,
          shareH: 4000,
          parts: [
            { key: 'ct-1', counted: 1, aggregateH: 1000, outOf: 20, contributionH: 400 },
            { key: 'half-yearly-exam', aggregateH: 7000, outOf: 100, contributionH: 2240 },
          ],
        },
        { key: 'annual', nameEn: 'Annual', contributionH: 4440, shareH: 6000 },
      ],
    });
    expect(ban.obtainedH).toBe(7080);
    const tab = await tabulation(annual);
    expect(tab.schemeBreakdown).toBe(true);
    expect((await tabulation(half)).schemeBreakdown).toBe(true);
    const csv = await http(h)
      .get(`/exams/${annual.id}/classes/${ec(annual)}/scheme-breakdown/csv`)
      .query({ locale: 'en' })
      .set(admin())
      .expect(200);
    const lines = csv.text.trim().split(/\r?\n/);
    // A header, then 4 parts for each of the 4 students.
    expect(lines).toHaveLength(1 + 16);
    expect(lines[0]).toContain('Full marks');
    expect(lines[0]).toContain('Subject total');
    // A teacher: their own section only (the tabulation's rule).
    const url = `/exams/${annual.id}/classes/${ec(annual)}/scheme-breakdown/csv`;
    const teacher = () => bearer(s.tokens.teacher);
    await http(h).get(url).set(teacher()).expect(403);
    await http(h).get(url).query({ sectionId: s.sections.sixB }).set(teacher()).expect(403);
    const own = await http(h)
      .get(url)
      .query({ sectionId: s.sections.six, locale: 'en' })
      .set(teacher())
      .expect(200);
    const ownRows = own.text.trim().split(/\r?\n/).length - 1;
    expect(ownRows).toBeGreaterThan(0);
    expect(ownRows).toBeLessThan(16);
    expect(
      // Got and full marks in two number cells ("10/20" would open as a date).
      lines.some((l) => l.includes('BAN') && l.includes(',10,20,') && l.endsWith(',70.8')),
    ).toBe(true);
  });

  it('published results never change, whatever changes after', async () => {
    const snapshot = () =>
      withTenant(h.prisma, s.tenantId, async (tx) => ({
        results: await tx.examResult.findMany({
          where: { examClassId: { in: [ec(half), ec(annual)] } },
          orderBy: [{ examClassId: 'asc' }, { studentId: 'asc' }],
        }),
        classes: await tx.examClass.findMany({
          where: { id: { in: [ec(half), ec(annual)] } },
          orderBy: { id: 'asc' },
          select: { gradingSnapshot: true, subjectStats: true, publishedVersion: true },
        }),
      }));
    const card = async () =>
      (
        await http(h)
          .get(`/exams/${annual.id}/report-cards`)
          .query({ studentId: s.students.six[1]!.id })
          .set(admin())
          .expect(200)
      ).body as ReportCards;
    const breakdown = async () =>
      (
        await http(h)
          .get(`/exams/${annual.id}/classes/${ec(annual)}/scheme-breakdown/csv`)
          .query({ locale: 'en' })
          .set(admin())
          .expect(200)
      ).text;
    const before = {
      rows: await snapshot(),
      half: (await tabulation(half)).rows,
      annual: (await tabulation(annual)).rows,
      card: (await card()).cards,
      csv: await breakdown(),
    };
    // Every input, behind the API's back: column marks and full marks, the scheme, its
    // assignment, the exams' own marks.
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      await tx.assessmentMark.updateMany({ where: { absent: false }, data: { scoreH: 0 } });
      await tx.assessmentMark.updateMany({ where: { absent: true }, data: { madeUpH: null } });
      await tx.assessment.updateMany({ data: { fullMarks: 50 } });
      const changed = structuredClone(scheme.content);
      changed.terms[0]!.weight = 50;
      changed.terms[1]!.weight = 50;
      // The names too: the card and the CSV read the published ones (FA3c).
      for (const term of changed.terms) {
        term.nameEn = `Renamed ${term.nameEn}`;
        for (const c of term.components) c.nameEn = `Renamed ${c.nameEn}`;
      }
      await tx.assessmentScheme.update({
        where: { id: scheme.id },
        data: {
          nameEn: 'Renamed scheme',
          spec: changed as object,
          version: { increment: 1 },
        },
      });
      await tx.assessmentSchemeAssignment.deleteMany({});
      await tx.examMark.updateMany({ where: { absent: false }, data: { scoreH: 0 } });
    });
    expect(await snapshot()).toEqual(before.rows);
    expect((await tabulation(half)).rows).toEqual(before.half);
    expect((await tabulation(annual)).rows).toEqual(before.annual);
    expect((await card()).cards).toEqual(before.card);
    expect(await breakdown()).toBe(before.csv);
  });
});
