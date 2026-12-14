import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  DEFAULT_FEED_POINTS,
  type AssessmentSchemeContent,
  type AssessmentSchemeView,
  type ExamDetail,
  type PublishCheck,
  type Tabulation,
} from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createHarness, http, testYear, type Harness } from './support/harness.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import { fillAndLock } from './support/exam-marks.js';

type Part = AssessmentSchemeContent['terms'][number]['components'][number];
const part = (key: string, data: Partial<Part>): Part => ({
  key,
  nameBn: key,
  nameEn: key,
  kind: 'LESSON_EVAL',
  fullMarks: 3,
  instances: 1,
  aggregation: 'AVERAGE',
  bestN: null,
  weight: 20,
  absentRule: 'EXCLUDED',
  points: { ...DEFAULT_FEED_POINTS.LESSON_EVAL },
  ...data,
});
const examPart = (key: string, kind: 'TERM_EXAM' | 'FINAL_EXAM'): Part =>
  part(key, {
    kind,
    fullMarks: 100,
    aggregation: 'LATEST',
    weight: 80,
    absentRule: 'ZERO',
    points: undefined,
  });
/** Half-yearly 40 + annual 60, each the lesson evaluation 20 + the exam 80. */
const content = (feed: Part['kind'] = 'LESSON_EVAL'): AssessmentSchemeContent => {
  const points = feed === 'HIFZ' ? { ...DEFAULT_FEED_POINTS.HIFZ } : undefined;
  const feedPart = (key: string) => part(key, { kind: feed, ...(points ? { points } : {}) });
  return {
    terms: [
      {
        key: 'half-yearly',
        nameBn: 'অর্ধবার্ষিক',
        nameEn: 'Half-yearly',
        weight: 40,
        components: [feedPart('lessons-h'), examPart('exam-h', 'TERM_EXAM')],
      },
      {
        key: 'annual',
        nameBn: 'বার্ষিক',
        nameEn: 'Annual',
        weight: 60,
        components: [feedPart('lessons-a'), examPart('exam-a', 'FINAL_EXAM')],
      },
    ],
  };
};

/**
 * FA4 (docs/plans/fa4-feeds.md): Bangla in class 6 is graded by lessons 20 + exam 80 in each of
 * the half-yearly (40, its exam on Y-02-10) and the annual (60, its exam on Y-06-10). Every exam
 * mark is 70%. Lesson marks (points good 3, average 2, weak 1; absences left out):
 * - six[0]: 01-01 good, 02-10 good | 02-11 weak, 06-10 average | 06-11 good (after the annual).
 * - six[1]: 01-20 absent, 02-01 average, 02-05 cleared | none in the annual's window.
 * - six[2] and sixB[0]: none.
 * Half-yearly (the first term at 100): six[0] 20 + 56 = 76; six[1] 13.33 + 56 = 69.33; others 56.
 * Annual: six[0] (8 + 22.4) + (6 + 33.6) = 70; six[1] (5.33 + 22.4) + (0 + 33.6) = 61.33;
 * others 56. A later edit of six[0]'s 01-01 mark changes neither.
 */
describe('exams: the lesson evaluation feed of an assessment scheme (FA4)', () => {
  let h: Harness;
  let s: ExamsSchool;
  let half: ExamDetail;
  let annual: ExamDetail;
  const Y = () => testYear(h);
  const day = (md: string) => `${Y()}-${md}`;

  const as = (school: ExamsSchool) => bearer(school.tokens.admin);
  const ec = (exam: ExamDetail) => exam.classes[0]!.id;
  const check = async (exam: ExamDetail, school = s) =>
    (
      await http(h)
        .get(`/exams/${exam.id}/classes/${ec(exam)}/publish-check`)
        .set(as(school))
        .expect(200)
    ).body as PublishCheck;
  const bangla = async (exam: ExamDetail, school = s) => {
    const examSubjectId = exam.classes[0]!.subjects.find((x) => x.subject.code === 'BAN')!.id;
    const rows = (
      (
        await http(h)
          .get(`/exams/${exam.id}/classes/${ec(exam)}/tabulation`)
          .set(as(school))
          .expect(200)
      ).body as Tabulation
    ).rows;
    return Object.fromEntries(
      rows.map((r) => [
        r.studentId,
        r.subjects.find((c) => c.examSubjectId === examSubjectId)!.obtainedH,
      ]),
    );
  };
  const assign = async (school: ExamsSchool, code: string, c: AssessmentSchemeContent) => {
    const scheme = (
      await http(h)
        .post('/assessment/schemes')
        .set(as(school))
        .send({ nameBn: code, nameEn: code, content: c })
        .expect(201)
    ).body as AssessmentSchemeView;
    await http(h)
      .put('/assessment/assignments')
      .set(as(school))
      .send({
        academicYearId: school.yearId,
        classLevelId: school.class6,
        subjectId: school.subjects.six[code],
        schemeId: scheme.id,
      })
      .expect(200);
    return scheme;
  };
  const unassign = (school: ExamsSchool, code: string) =>
    http(h)
      .put('/assessment/assignments')
      .set(as(school))
      .send({
        academicYearId: school.yearId,
        classLevelId: school.class6,
        subjectId: school.subjects.six[code],
        schemeId: null,
      })
      .expect(200);
  const newExam = async (
    school: ExamsSchool,
    kind: 'HALF_YEARLY' | 'ANNUAL',
    on: string,
    termKey: string,
  ) => {
    const exam = (
      await http(h)
        .post('/exams')
        .set(as(school))
        .send({
          academicYearId: school.yearId,
          kind,
          nameBn: kind,
          nameEn: kind,
          startsOn: on,
          endsOn: on,
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    await http(h)
      .put(`/exams/${exam.id}/classes`)
      .set(as(school))
      .send({ classLevelIds: [school.class6] })
      .expect(200);
    const open = (await http(h).post(`/exams/${exam.id}/open`).set(as(school)).expect(200))
      .body as ExamDetail;
    await http(h)
      .put(`/exams/${exam.id}/classes/${ec(open)}/assessment-term`)
      .set(as(school))
      .send({ termKey })
      .expect(200);
    return open;
  };
  const fill = (exam: ExamDetail, school = s) =>
    fillAndLock(
      h,
      school.tokens.admin,
      exam,
      { [school.class6]: [school.sections.six, school.sections.sixB] },
      (_code, key) => String(Math.round((key === 'CQ' ? 70 : key === 'MCQ' ? 30 : 100) * 0.7)),
    );
  /** Lesson marks of Bangla, saved as the lesson evaluation module saves them. */
  const lessons = (
    rows: [studentId: string, sectionId: string, md: string, mark: string | null][],
  ) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.lessonEvaluation.createMany({
        data: rows.map(([studentId, sectionId, md, mark]) => ({
          tenantId: s.tenantId,
          studentId,
          sectionId,
          classLevelId: s.class6,
          subjectId: s.subjects.six['BAN']!,
          evalDate: new Date(day(md)),
          mark: mark as 'GOOD' | null,
          lastSubmissionId: randomUUID(),
          updatedById: s.userIds.admin,
        })),
      }),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h, { modules: ['ATTENDANCE', 'EXAMS', 'LESSON_EVAL'] });
    await assign(s, 'BAN', content());
    half = await newExam(s, 'HALF_YEARLY', day('02-10'), 'half-yearly');
    annual = await newExam(s, 'ANNUAL', day('06-10'), 'annual');
    const six = s.students.six;
    const A = s.sections.six;
    await lessons([
      [six[0]!.id, A, '01-01', 'GOOD'],
      [six[0]!.id, A, '02-10', 'GOOD'],
      [six[0]!.id, A, '02-11', 'WEAK'],
      [six[0]!.id, A, '06-10', 'AVERAGE'],
      [six[0]!.id, A, '06-11', 'GOOD'],
      [six[1]!.id, A, '01-20', 'ABSENT'],
      [six[1]!.id, A, '02-01', 'AVERAGE'],
      [six[1]!.id, A, '02-05', null],
    ]);
  });
  afterAll(() => h.close());

  it('the scheme check: a feed needs an exam in its term and its exact points table', async () => {
    const noExam = content();
    noExam.terms[0]!.components = [noExam.terms[0]!.components[0]!];
    noExam.terms[0]!.weight = 40;
    for (const [c, code] of [
      [noExam, 'FEED_NEEDS_EXAM'],
      [
        (() => {
          const x = content();
          x.terms[0]!.components[0]!.points = { GOOD: 3 };
          return x;
        })(),
        'FEED_POINTS',
      ],
      [
        (() => {
          const x = content();
          x.terms[0]!.components[0]!.absentRule = 'MAKE_UP';
          return x;
        })(),
        'FEED_COMPONENT',
      ],
    ] as const) {
      const res = await http(h)
        .post('/assessment/schemes')
        .set(as(s))
        .send({ nameBn: 'x', nameEn: 'x', content: c })
        .expect(400);
      expect(JSON.stringify(res.body)).toContain(code);
    }
  });

  it('a Hifz part with the Hifz module off, and a lesson part saved before FA4 (no table), block', async () => {
    await assign(s, 'ENG', content('HIFZ'));
    const old = await assign(s, 'MATH', content());
    // As stored before FA4: the parts had no points table.
    const spec = content();
    for (const t of spec.terms) for (const c of t.components) delete c.points;
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.assessmentScheme.update({
        where: { id: old.id },
        data: { spec: spec as unknown as object },
      }),
    );
    const blockers = (await check(half)).blockers.scheme;
    expect(
      blockers
        .filter((b) => b.code === 'FEED_NOT_READY')
        .map((b) => [b.subject?.code, b.count])
        .sort(),
    ).toEqual([
      ['ENG', 1],
      ['MATH', 1],
    ]);
    await unassign(s, 'ENG');
    await unassign(s, 'MATH');
  });

  it('the half-yearly counts the lesson marks from the year start to its exam’s last day', async () => {
    await fill(half);
    const before = await check(half);
    expect(before.blockers.scheme).toEqual([]);
    // Nothing counted for six[2] and sixB[0]: a warning, as for an empty class-test column.
    expect(before.warnings.scheme.map((w) => [w.code, w.section?.id, w.count])).toEqual(
      expect.arrayContaining([
        ['NOTHING_COUNTED', s.sections.six, 1],
        ['NOTHING_COUNTED', s.sections.sixB, 1],
      ]),
    );
    const [six, sixB] = [s.students.six, s.students.sixB];
    expect(await bangla(half)).toEqual({
      [six[0]!.id]: 7600,
      [six[1]!.id]: 6933,
      [six[2]!.id]: 5600,
      [sixB[0]!.id]: 5600,
    });
    await http(h)
      .post(`/exams/${half.id}/classes/${ec(half)}/publish`)
      .set(as(s))
      .send({ baseVersion: 0 })
      .expect(200);
  });

  it('a later lesson edit changes neither the published half-yearly nor the annual’s first term', async () => {
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.lessonEvaluation.updateMany({
        where: { studentId: s.students.six[0]!.id, evalDate: new Date(day('01-01')) },
        data: { mark: 'WEAK' },
      }),
    );
    const [six, sixB] = [s.students.six, s.students.sixB];
    expect((await bangla(half))[six[0]!.id]).toBe(7600);
    // The half-yearly's last day moved after its publish: its window stays as published (02-10),
    // so the annual still starts on 02-11 (from 02-21, six[0]'s 02-11 weak would drop out: 72).
    await http(h)
      .patch(`/exams/${half.id}`)
      .set(as(s))
      .send({ endsOn: day('02-20') })
      .expect(200);
    await fill(annual);
    expect((await check(annual)).blockers.scheme).toEqual([]);
    // English given the scheme now: the half-yearly was published without its lesson part.
    await assign(s, 'ENG', content());
    expect(
      (await check(annual)).blockers.scheme.map((b) => [
        b.code,
        b.subject?.code,
        b.termKey,
        b.count,
      ]),
    ).toEqual([['FEED_NOT_PUBLISHED', 'ENG', 'half-yearly', 4]]);
    await unassign(s, 'ENG');
    // The annual's window: 02-11 to 06-10 (06-11 is after its exam).
    expect(await bangla(annual)).toEqual({
      [six[0]!.id]: 7000,
      [six[1]!.id]: 6133,
      [six[2]!.id]: 5600,
      [sixB[0]!.id]: 5600,
    });
    await http(h)
      .post(`/exams/${annual.id}/classes/${ec(annual)}/publish`)
      .set(as(s))
      .send({ baseVersion: 0 })
      .expect(200);
    expect((await bangla(annual))[six[0]!.id]).toBe(7000);
  });

  it('the lesson evaluation and Hifz modules off: FEED_NOT_READY', async () => {
    // The half-yearly counts its own term only: one feed each.
    const off = await examsSchool(h);
    await assign(off, 'BAN', content());
    await assign(off, 'ENG', content('HIFZ'));
    const exam = await newExam(off, 'HALF_YEARLY', day('02-10'), 'half-yearly');
    const blockers = (await check(exam, off)).blockers.scheme;
    expect(
      blockers
        .filter((b) => b.code === 'FEED_NOT_READY')
        .map((b) => [b.subject?.code, b.count])
        .sort(),
    ).toEqual([
      ['BAN', 1],
      ['ENG', 1],
    ]);
  });
  /**
   * FA4-H (docs/plans/fa4-feeds.md §3, "verify with a Qawmi teacher"): a Hifz part counts every
   * Hifz lesson of the student in the window (sabaq, sabqi and amukhta, any halaqa), GOOD 3, FAIR
   * 2, WEAK 1, REPEAT 0; voided lessons never count. Bangla is lessons 20 + exam 80 again.
   * - six[0]: 01-05 sabaq good, 01-05 sabqi fair, 01-06 amukhta repeat, 02-10 sabaq weak: 6 of 12,
   *   so 10 + 56 = 66; a voided 01-07 sabaq good and a 02-11 sabaq good (after the exam) left out.
   * - six[1]: 01-10 sabaq good heard in B (another halaqa): 20 + 56 = 76.
   * - six[2] and sixB[0]: none, 56 (NOTHING_COUNTED).
   * The annual (60; window 02-11 to 06-10, so 02-10 is not counted twice): six[0] has 02-11 good,
   * so (4 + 22.4) + (12 + 33.6) = 72 with the half-yearly's part read as published (a later change
   * of 01-06 to good would make it 74); six[1] (8 + 22.4) + (0 + 33.6) = 64; the others 56.
   */
  it('FA4-H: a Hifz part counts the window’s lessons by quality, voided ones never', async () => {
    const hz = await examsSchool(h, { modules: ['ATTENDANCE', 'EXAMS', 'HIFZ'] });
    await assign(hz, 'BAN', content('HIFZ'));
    const exam = await newExam(hz, 'HALF_YEARLY', day('02-10'), 'half-yearly');
    const [six, sixB] = [hz.students.six, hz.students.sixB];
    type Row = [string, string, string, 'SABAQ' | 'SABQI' | 'AMUKHTA', string, boolean?];
    const rows: Row[] = [
      [six[0]!.id, hz.sections.six, '01-05', 'SABAQ', 'GOOD'],
      [six[0]!.id, hz.sections.six, '01-05', 'SABQI', 'FAIR'],
      [six[0]!.id, hz.sections.six, '01-06', 'AMUKHTA', 'REPEAT'],
      [six[0]!.id, hz.sections.six, '01-07', 'SABAQ', 'GOOD', true],
      [six[0]!.id, hz.sections.six, '02-10', 'SABAQ', 'WEAK'],
      [six[0]!.id, hz.sections.six, '02-11', 'SABAQ', 'GOOD'],
      [six[1]!.id, hz.sections.sixB, '01-10', 'SABAQ', 'GOOD'],
    ];
    await withTenant(h.prisma, hz.tenantId, (tx) =>
      tx.hifzLesson.createMany({
        data: rows.map(([studentId, sectionId, md, kind, quality, voided]) => ({
          tenantId: hz.tenantId,
          studentId,
          sectionId,
          lessonDate: new Date(day(md)),
          kind,
          paraFrom: 1,
          pageFrom: 1,
          paraTo: 1,
          pageTo: 2,
          quality: quality as 'GOOD',
          heardById: hz.userIds.admin,
          lastSubmissionId: randomUUID(),
          ...(voided
            ? {
                status: 'VOID' as const,
                voidedAt: new Date(),
                voidedById: hz.userIds.admin,
                voidReason: 'ভুল ছাত্রের নামে লেখা',
              }
            : {}),
        })),
      }),
    );
    await fill(exam, hz);
    const result = await check(exam, hz);
    expect(result.blockers.scheme).toEqual([]);
    expect(result.warnings.scheme.map((w) => [w.code, w.section?.id, w.count])).toEqual(
      expect.arrayContaining([
        ['NOTHING_COUNTED', hz.sections.six, 1],
        ['NOTHING_COUNTED', hz.sections.sixB, 1],
      ]),
    );
    expect(await bangla(exam, hz)).toEqual({
      [six[0]!.id]: 6600,
      [six[1]!.id]: 7600,
      [six[2]!.id]: 5600,
      [sixB[0]!.id]: 5600,
    });
    // Published, the figure stays: a later quality change of a counted lesson changes nothing.
    await http(h)
      .post(`/exams/${exam.id}/classes/${ec(exam)}/publish`)
      .set(as(hz))
      .send({ baseVersion: 0 })
      .expect(200);
    await withTenant(h.prisma, hz.tenantId, (tx) =>
      tx.hifzLesson.updateMany({
        where: { studentId: six[0]!.id, lessonDate: new Date(day('01-06')) },
        data: { quality: 'GOOD' },
      }),
    );
    expect((await bangla(exam, hz))[six[0]!.id]).toBe(6600);

    // The annual: its own window, the half-yearly's Hifz figure as published.
    const annualHz = await newExam(hz, 'ANNUAL', day('06-10'), 'annual');
    await fill(annualHz, hz);
    expect((await check(annualHz, hz)).blockers.scheme).toEqual([]);
    expect(await bangla(annualHz, hz)).toEqual({
      [six[0]!.id]: 7200,
      [six[1]!.id]: 6400,
      [six[2]!.id]: 5600,
      [sixB[0]!.id]: 5600,
    });
  });
});
