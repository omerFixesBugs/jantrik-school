import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  type AssessmentInstanceView,
  type AssessmentOverrideView,
  type AssessmentSchemeContent,
  type AssessmentSchemeView,
  type AssessmentSchemesResponse,
  type AssessmentSectionSchemeView,
  type ExamDetail,
  type PublishCheck,
  type SchemePreview,
  type Tabulation,
} from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import { fillAndLock } from './support/exam-marks.js';

/**
 * FA3b (docs/plans/fa3b-overrides-preview.md): Bangla in class 6 has the half-yearly 40 + annual
 * 60 scheme (class tests 20 + the exam 80 in each term). 6 খ's Bangla teacher proposes class
 * tests 40 + the exam 60 for the half-yearly term. Every exam mark is 70%. Class tests: 6 ক
 * 10 of 20 each, 6 খ 15 of 20. Half-yearly Bangla: 6 ক 10 + 56 = 66; 6 খ by the scheme 15 + 56 =
 * 71, by the approved override 30 + 42 = 72.
 */
describe('exams: teacher overrides of an assessment scheme (FA3b)', () => {
  let h: Harness;
  let s: ExamsSchool;
  let scheme: AssessmentSchemeView;
  let half: ExamDetail;
  let sixB: AssessmentInstanceView;
  let override: AssessmentOverrideView;
  let mine: AssessmentSchemeContent;

  const admin = () => bearer(s.tokens.admin);
  const teacherB = () => bearer(s.tokens.otherTeacher);
  const ec = () => half.classes[0]!.id;
  const check = async () =>
    (await http(h).get(`/exams/${half.id}/classes/${ec()}/publish-check`).set(admin()).expect(200))
      .body as PublishCheck;
  const preview = (body: object, as = admin()) =>
    http(h).post(`/exams/${half.id}/classes/${ec()}/scheme-preview`).set(as).send(body);
  const publish = (baseVersion: number) =>
    http(h).post(`/exams/${half.id}/classes/${ec()}/publish`).set(admin()).send({ baseVersion });
  const banglaMarks = async () => {
    const examSubjectId = half.classes[0]!.subjects.find((x) => x.subject.code === 'BAN')!.id;
    const rows = (
      (await http(h).get(`/exams/${half.id}/classes/${ec()}/tabulation`).set(admin()).expect(200))
        .body as Tabulation
    ).rows;
    return Object.fromEntries(
      rows.map((r) => [
        r.studentId,
        r.subjects.find((c) => c.examSubjectId === examSubjectId)!.obtainedH,
      ]),
    );
  };
  const column = async (sectionId: string, values: Record<string, string>) => {
    const col = (
      await http(h)
        .post('/assessment/instances')
        .set(admin())
        .send({
          sectionId,
          subjectId: s.subjects.six['BAN'],
          termKey: 'half-yearly',
          componentKey: 'ct-1',
          title: 'CT 1',
          heldOn: testToday(h),
          fullMarks: 20,
        })
        .expect(201)
    ).body as AssessmentInstanceView;
    await save(col, values, 0).expect(200);
    return col;
  };
  const save = (col: AssessmentInstanceView, values: Record<string, string>, baseVersion: number) =>
    http(h)
      .put(`/assessment/instances/${col.id}/marks`)
      .set(admin())
      .send({
        submissionId: randomUUID(),
        baseVersion,
        entries: Object.entries(values).map(([studentId, value]) => ({
          studentId,
          value,
          madeUp: null,
        })),
      });
  const sectionView = async (sectionId: string, as = teacherB()) =>
    (
      await http(h)
        .get('/assessment/overrides/section')
        .query({ sectionId, subjectId: s.subjects.six['BAN'] })
        .set(as)
        .expect(200)
    ).body as AssessmentSectionSchemeView;

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    for (const [section, user] of [
      [s.sections.six, s.userIds.teacher],
      [s.sections.sixB, s.userIds.otherTeacher],
    ] as const) {
      await http(h)
        .put(`/exams/setup/sections/${section}/subject-teachers`)
        .set(admin())
        .send({ assignments: [{ subjectId: s.subjects.six['BAN'], userIds: [user] }] })
        .expect(200);
    }
    scheme = (
      await http(h)
        .post('/assessment/schemes')
        .set(admin())
        .send({ presetKey: 'ct20-exam80-terms' })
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
    const today = testToday(h);
    const exam = (
      await http(h)
        .post('/exams')
        .set(admin())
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
      .set(admin())
      .send({ classLevelIds: [s.class6] })
      .expect(200);
    half = (await http(h).post(`/exams/${exam.id}/open`).set(admin()).expect(200))
      .body as ExamDetail;
    await http(h)
      .put(`/exams/${half.id}/classes/${ec()}/assessment-term`)
      .set(admin())
      .send({ termKey: 'half-yearly' })
      .expect(200);
    await fillAndLock(
      h,
      s.tokens.admin,
      half,
      { [s.class6]: [s.sections.six, s.sections.sixB] },
      (_code, key) => String(Math.round((key === 'CQ' ? 70 : key === 'MCQ' ? 30 : 100) * 0.7)),
    );
    await column(s.sections.six, Object.fromEntries(s.students.six.map((st) => [st.id, '10'])));
    sixB = await column(s.sections.sixB, { [s.students.sixB[0]!.id]: '15' });
    mine = structuredClone(scheme.content);
    mine.terms[0]!.components[0]!.weight = 40;
    mine.terms[0]!.components[1]!.weight = 60;
  });
  afterAll(() => h.close());

  it('a teacher proposes numbers for their own section only, never other parts', async () => {
    const view = await sectionView(s.sections.sixB);
    expect(view.scheme?.id).toBe(scheme.id);
    expect(view.override).toBeNull();
    const propose = (sectionId: string, content: AssessmentSchemeContent, as = teacherB()) =>
      http(h)
        .post('/assessment/overrides')
        .set(as)
        .send({ sectionId, subjectId: s.subjects.six['BAN'], content, note: 'More class tests' });
    // Not their section.
    expect((await propose(s.sections.six, mine).expect(403)).body.code).toBe('NOT_ASSIGNED');
    // A part less is not a number.
    const fewer = structuredClone(mine);
    fewer.terms[0]!.components.pop();
    fewer.terms[0]!.components[0]!.weight = 100;
    expect((await propose(s.sections.sixB, fewer).expect(409)).body.code).toBe('PARTS_CHANGED');
    const renamed = structuredClone(mine);
    renamed.terms[0]!.components[0]!.nameEn = 'Quizzes';
    override = (await propose(s.sections.sixB, renamed).expect(201)).body as AssessmentOverrideView;
    expect(override).toMatchObject({
      status: 'PROPOSED',
      version: 1,
      fits: true,
      inUse: false,
      note: 'More class tests',
      section: { id: s.sections.sixB },
      base: { id: scheme.id },
    });
    // The numbers are the teacher's; the names stay the scheme's.
    expect(override.content.terms[0]!.components.map((c) => [c.nameEn, c.weight])).toEqual([
      [scheme.content.terms[0]!.components[0]!.nameEn, 40],
      [scheme.content.terms[0]!.components[1]!.nameEn, 60],
    ]);
    expect((await propose(s.sections.sixB, mine).expect(409)).body.code).toBe('EXISTS');
    // The copy is not the office's to list, edit or assign.
    const listed = (await http(h).get('/assessment/schemes').set(admin()).expect(200))
      .body as AssessmentSchemesResponse;
    expect(listed.schemes.map((x) => x.id)).toEqual([scheme.id]);
    await http(h).get(`/assessment/schemes/${override.schemeId}`).set(admin()).expect(404);
    // The scheme it copies is in use.
    expect(
      (await http(h).delete(`/assessment/schemes/${scheme.id}`).set(admin()).expect(409)).body.code,
    ).toBe('IN_USE');
    expect((await sectionView(s.sections.sixB)).override?.id).toBe(override.id);
    // 6 ক's Bangla teacher: not 6 খ's override, by its id either.
    const teacherA = bearer(s.tokens.teacher);
    await http(h)
      .get('/assessment/overrides/section')
      .query({ sectionId: s.sections.sixB, subjectId: s.subjects.six['BAN'] })
      .set(teacherA)
      .expect(403);
    await http(h)
      .patch(`/assessment/overrides/${override.id}`)
      .set(teacherA)
      .send({ version: 1, content: mine })
      .expect(403);
    await http(h)
      .delete(`/assessment/overrides/${override.id}`)
      .query({ version: 1 })
      .set(teacherA)
      .expect(403);
    // The office's list: OWNER/ADMIN only.
    const list = (
      await http(h)
        .get('/assessment/overrides')
        .query({ academicYearId: s.yearId })
        .set(admin())
        .expect(200)
    ).body as { overrides: AssessmentOverrideView[] };
    expect(list.overrides.map((o) => [o.id, o.status])).toEqual([[override.id, 'PROPOSED']]);
    await http(h)
      .get('/assessment/overrides')
      .query({ academicYearId: s.yearId })
      .set(teacherB())
      .expect(403);
  });

  it('a proposed override blocks publish; only OWNER or ADMIN decide', async () => {
    expect((await check()).blockers.scheme.map((b) => [b.code, b.section?.id, b.count])).toEqual([
      ['OVERRIDE_PROPOSED', s.sections.sixB, 1],
    ]);
    expect((await publish(0).expect(409)).body.code).toBe('NOT_READY');
    // Meanwhile the preview grades by the scheme: 71.
    expect((await banglaMarks())[s.students.sixB[0]!.id]).toBe(7100);
    const decide = (body: object, as = admin()) =>
      http(h).post(`/assessment/overrides/${override.id}/decision`).set(as).send(body);
    await decide({ version: 1, approve: true }, teacherB()).expect(403);
    await decide({ version: 1, approve: false }).expect(400);
    // Rejected: the scheme grades 6 খ and nothing blocks; the teacher proposes again.
    override = (
      await decide({ version: 1, approve: false, note: 'Keep the exam at 80' }).expect(200)
    ).body as AssessmentOverrideView;
    expect(override).toMatchObject({ status: 'REJECTED', decisionNote: 'Keep the exam at 80' });
    expect((await check()).blockers.scheme).toEqual([]);
    override = (
      await http(h)
        .patch(`/assessment/overrides/${override.id}`)
        .set(teacherB())
        .send({ version: 2, content: mine, note: 'Class tests matter more here' })
        .expect(200)
    ).body as AssessmentOverrideView;
    expect(override).toMatchObject({ status: 'PROPOSED', version: 3, decisionNote: null });
    // The same numbers again: nothing changes.
    const same = (
      await http(h)
        .patch(`/assessment/overrides/${override.id}`)
        .set(teacherB())
        .send({ version: 3, content: mine })
        .expect(200)
    ).body as AssessmentOverrideView;
    expect(same.version).toBe(3);

    // FA3b-2, the preview: before = the live result now, after = what publishing would store.
    const stored = () =>
      withTenant(h.prisma, s.tenantId, async (tx) => ({
        override: await tx.assessmentSchemeOverride.findUniqueOrThrow({
          where: { id: override.id },
          select: { status: true, version: true, decidedAt: true },
        }),
        scheme: await tx.assessmentScheme.findUniqueOrThrow({
          where: { id: scheme.id },
          select: { version: true, spec: true },
        }),
        results: await tx.examResult.count({ where: { examClassId: ec() } }),
        uses: await tx.assessmentSchemeUse.count({ where: { examClassId: ec() } }),
        audits: await tx.auditLog.count(),
      }));
    // Only what a save accepts (409 KEYS_IN_USE), for a scheme this class uses (422 NOT_USED).
    const renamed = structuredClone(scheme.content);
    renamed.terms[0]!.components[0]!.key = 'ct-renamed';
    expect((await preview({ schemeId: scheme.id, content: renamed }).expect(409)).body.code).toBe(
      'KEYS_IN_USE',
    );
    const unused = (
      await http(h)
        .post('/assessment/schemes')
        .set(admin())
        .send({ presetKey: 'ct20-exam80-terms' })
        .expect(201)
    ).body as AssessmentSchemeView;
    expect(
      (await preview({ schemeId: unused.id, content: unused.content }).expect(422)).body.code,
    ).toBe('NOT_USED');
    const was = await stored();
    const live = await banglaMarks();
    const bangla = s.subjects.six['BAN'];
    await preview({ overrideId: override.id }, teacherB()).expect(403);
    await preview({ overrideId: override.id, schemeId: scheme.id }).expect(400);
    await preview({ schemeId: randomUUID(), content: scheme.content }).expect(404);
    await preview({ schemeId: override.schemeId, content: scheme.content }).expect(404);
    const approving = (await preview({ overrideId: override.id }).expect(200))
      .body as SchemePreview;
    // 6 খ only, 71 → 72 (as published once approved, below); 6 ক's three stay as they are.
    expect(approving.unchanged).toBe(3);
    // Its own blocker goes; nothing new comes.
    expect(approving.blockers).toEqual([]);
    expect(approving.warnings).toEqual([]);
    expect(approving.students.map((st) => st.studentId)).toEqual([s.students.sixB[0]!.id]);
    const [b6] = approving.students;
    expect(b6!.subjects).toEqual([
      {
        subjectId: bangla,
        before: expect.objectContaining({ obtainedH: live[b6!.studentId], passed: true }),
        after: expect.objectContaining({ obtainedH: 7200, passed: true }),
      },
    ]);
    expect(b6!.after.obtainedH - b6!.before.obtainedH).toBe(100);
    // The office's scheme with class tests 30 + the exam 70 in the half-yearly term: every
    // section graded by it changes (6 খ's proposal still waits, so the scheme grades it too).
    const edited = structuredClone(scheme.content);
    edited.terms[0]!.components[0]!.weight = 30;
    edited.terms[0]!.components[1]!.weight = 70;
    const editing = (await preview({ schemeId: scheme.id, content: edited }).expect(200))
      .body as SchemePreview;
    expect(editing.unchanged).toBe(0);
    const after = Object.fromEntries(
      editing.students.map((st) => [st.studentId, st.subjects[0]!.after.obtainedH]),
    );
    for (const st of s.students.six) expect(after[st.id]).toBe(6400); // 15 + 49
    expect(after[s.students.sixB[0]!.id]).toBe(7150); // 22.5 + 49
    // 6 খ's waiting proposal blocks before and after: nothing new.
    expect(editing.blockers).toEqual([]);
    // Nothing written, nothing audited; the live result is as it was.
    expect(await stored()).toEqual(was);
    expect(await banglaMarks()).toEqual(live);

    expect((await decide({ version: 9, approve: true }).expect(409)).body.code).toBe('STALE');
    // A blank note is no note (review round 2: it was a 500).
    override = (await decide({ version: 3, approve: true, note: '   ' }).expect(200))
      .body as AssessmentOverrideView;
    expect(override.decisionNote).toBeNull();
    // Approved: a note-only edit, or the same numbers, keeps the approval.
    override = (
      await http(h)
        .patch(`/assessment/overrides/${override.id}`)
        .set(teacherB())
        .send({ version: 4, content: mine, note: 'Agreed with the head teacher' })
        .expect(200)
    ).body as AssessmentOverrideView;
    expect(override).toMatchObject({ status: 'APPROVED', version: 5 });
    override = (
      await http(h)
        .patch(`/assessment/overrides/${override.id}`)
        .set(teacherB())
        .send({ version: 5, content: mine })
        .expect(200)
    ).body as AssessmentOverrideView;
    expect(override).toMatchObject({ status: 'APPROVED', version: 5 });
    expect(override).toMatchObject({
      status: 'APPROVED',
      version: 5,
      decidedBy: { name: expect.any(String) },
    });
    expect((await decide({ version: 5, approve: true }).expect(409)).body.code).toBe(
      'NOT_PROPOSED',
    );
  });

  it('an approved override grades its section alone, and locks like the scheme', async () => {
    expect((await check()).blockers.scheme).toEqual([]);
    // Approved: nothing waits to be previewed.
    expect((await preview({ overrideId: override.id }).expect(409)).body.code).toBe('NOT_PROPOSED');
    await publish(0).expect(200);
    // Published results never change: no preview.
    expect(
      (await preview({ schemeId: scheme.id, content: scheme.content }).expect(409)).body.code,
    ).toBe('PUBLISHED');
    const [a, b, c] = s.students.six;
    expect(await banglaMarks()).toEqual({
      [a!.id]: 6600,
      [b!.id]: 6600,
      [c!.id]: 6600,
      [s.students.sixB[0]!.id]: 7200,
    });
    const stored = await withTenant(h.prisma, s.tenantId, async (tx) => ({
      uses: await tx.assessmentSchemeUse.findMany({
        where: { examClassId: ec() },
        orderBy: { schemeId: 'asc' },
      }),
      results: await tx.examResult.findMany({ where: { examClassId: ec() } }),
      examClass: await tx.examClass.findUniqueOrThrow({ where: { id: ec() } }),
    }));
    // The copy graded 6 খ; the scheme its columns are under is locked too.
    expect(stored.uses.map((u) => u.schemeId).sort()).toEqual(
      [scheme.id, override.schemeId].sort(),
    );
    const schemeOf = (studentId: string) =>
      (
        stored.results.find((r) => r.studentId === studentId)!.subjects as {
          subjectId: string;
          scheme?: { schemeId: string };
        }[]
      ).find((x) => x.subjectId === s.subjects.six['BAN'])?.scheme?.schemeId;
    expect(schemeOf(s.students.sixB[0]!.id)).toBe(override.schemeId);
    expect(schemeOf(a!.id)).toBe(scheme.id);
    expect(
      (
        stored.examClass.gradingSnapshot as { assessment: { schemes: { id: string }[] } }
      ).assessment.schemes
        .map((x) => x.id)
        .sort(),
    ).toEqual([scheme.id, override.schemeId].sort());
    // 6 খ's counted column takes no marks; the override is not withdrawn.
    expect((await save(sixB, { [s.students.sixB[0]!.id]: '20' }, 1).expect(409)).body.code).toBe(
      'PUBLISHED',
    );
    expect(
      (
        await http(h)
          .delete(`/assessment/overrides/${override.id}`)
          .query({ version: 5 })
          .set(teacherB())
          .expect(409)
      ).body.code,
    ).toBe('IN_USE');
    // An edit after publish: proposed again; the published result never changes.
    const before = stored.results;
    const edited = structuredClone(mine);
    edited.terms[0]!.components[0]!.weight = 50;
    edited.terms[0]!.components[1]!.weight = 50;
    override = (
      await http(h)
        .patch(`/assessment/overrides/${override.id}`)
        .set(teacherB())
        .send({ version: 5, content: edited })
        .expect(200)
    ).body as AssessmentOverrideView;
    expect(override).toMatchObject({
      status: 'PROPOSED',
      version: 6,
      decidedBy: null,
      inUse: true,
    });
    expect(
      await withTenant(h.prisma, s.tenantId, async (tx) => ({
        results: await tx.examResult.findMany({ where: { examClassId: ec() } }),
        snapshot: (await tx.examClass.findUniqueOrThrow({ where: { id: ec() } })).gradingSnapshot,
      })),
    ).toEqual({ results: before, snapshot: stored.examClass.gradingSnapshot });
  });

  it('an override that no longer fits the scheme blocks publish until proposed again', async () => {
    await http(h)
      .post(`/assessment/overrides/${override.id}/decision`)
      .set(admin())
      .send({ version: 6, approve: true })
      .expect(200);
    await http(h)
      .post(`/exams/${half.id}/classes/${ec()}/unpublish`)
      .set(admin())
      .send({ reason: 'The teacher changed the class test weights' })
      .expect(200);
    // The office adds a part to the term: the copy no longer has the scheme's parts.
    const changed = structuredClone(scheme.content);
    changed.terms[0]!.components[0]!.weight = 10;
    changed.terms[0]!.components.splice(1, 0, {
      ...changed.terms[0]!.components[0]!,
      key: 'homework',
      nameBn: 'বাড়ির কাজ',
      nameEn: 'Homework',
      kind: 'HOMEWORK',
    });
    // FA3b-2: the preview of this edit is what the class's live result becomes once it is saved.
    const live = await banglaMarks();
    const previewed = (await preview({ schemeId: scheme.id, content: changed }).expect(200))
      .body as SchemePreview;
    await http(h)
      .patch(`/assessment/schemes/${scheme.id}`)
      .set(admin())
      .send({ version: scheme.version, content: changed })
      .expect(200);
    const bangla = s.subjects.six['BAN'];
    const expected = { ...live };
    for (const st of previewed.students) {
      const x = st.subjects.find((y) => y.subjectId === bangla);
      if (x) expected[st.studentId] = x.after.obtainedH;
    }
    expect(await banglaMarks()).toEqual(expected);
    const issue = (code: string, sectionId: string | null | undefined) => `${code}:${sectionId}`;
    expect(new Set(previewed.blockers.map((b) => issue(b.code, b.sectionId)))).toEqual(
      new Set((await check()).blockers.scheme.map((b) => issue(b.code, b.section?.id ?? null))),
    );
    // The office's new part has no class tests yet, and 6 খ's approved numbers no longer fit.
    expect(previewed.blockers.map((b) => b.code)).toEqual(
      expect.arrayContaining(['NO_ASSESSMENTS', 'OVERRIDE_OUT_OF_DATE']),
    );
    expect((await check()).blockers.scheme.map((b) => [b.code, b.section?.id])).toContainEqual([
      'OVERRIDE_OUT_OF_DATE',
      s.sections.sixB,
    ]);
    const view = await sectionView(s.sections.sixB);
    expect(view.override).toMatchObject({ status: 'APPROVED', fits: false });
    // Withdrawn (no published result uses it now): the copy goes with it, audited.
    await http(h)
      .delete(`/assessment/overrides/${override.id}`)
      .query({ version: 7 })
      .set(teacherB())
      .expect(204);
    expect((await sectionView(s.sections.sixB)).override).toBeNull();
    const left = await withTenant(h.prisma, s.tenantId, async (tx) => ({
      copy: await tx.assessmentScheme.findFirst({ where: { id: override.schemeId } }),
      audit: await tx.auditLog.findMany({
        where: { entity: 'assessment_scheme_override', entityId: override.id },
        orderBy: { createdAt: 'asc' },
        select: { action: true },
      }),
    }));
    expect(left.copy).toBeNull();
    // Proposed, rejected, proposed again, approved, its note, edited, approved, withdrawn.
    expect(left.audit.map((x) => x.action)).toEqual([
      'CREATE',
      'UPDATE',
      'UPDATE',
      'UPDATE',
      'UPDATE',
      'UPDATE',
      'UPDATE',
      'DELETE',
    ]);
  });
});
