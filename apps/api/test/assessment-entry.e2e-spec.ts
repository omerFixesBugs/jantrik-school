import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  findAssessmentPreset,
  presetContent,
  type AssessmentGridView,
  type AssessmentInstanceView,
  type AssessmentMineItem,
  type AssessmentSchemeView,
  type SaveAssessmentMarksResult,
} from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import { bearer, createHarness, http, type Harness } from './support/harness.js';

// Flexible assessment FA2 (docs/plans/flexible-assessment.md, docs/exams.md): a section's small
// assessments and their marks. Class 6 uses a copy of "class tests 20 + exam 80"; the teacher
// teaches Bangla in 6 ক and enters a class test there, saved as a whole column (version,
// submission id); the office reaches everything, other staff nothing. The scheme keeps what its
// assessments use.

describe('assessment entry (FA2)', () => {
  let h: Harness;
  let s: ExamsSchool;
  let scheme: AssessmentSchemeView;
  let bangla: string;
  let math: string;

  const grid = (token: string, sectionId: string, subjectId: string) =>
    http(h)
      .get(`/assessment/grid?sectionId=${sectionId}&subjectId=${subjectId}`)
      .set(bearer(token));
  const create = (token: string, body: Record<string, unknown>) =>
    http(h).post('/assessment/instances').set(bearer(token)).send(body);
  const save = (token: string, id: string, body: Record<string, unknown>) =>
    http(h).put(`/assessment/instances/${id}/marks`).set(bearer(token)).send(body);
  const audits = (entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'assessment', entityId },
        orderBy: { createdAt: 'asc' },
        select: { action: true, newValues: true },
      }),
    );
  const ct = (extra: Record<string, unknown> = {}) => ({
    sectionId: s.sections.six,
    subjectId: bangla,
    termKey: 'annual',
    componentKey: 'ct',
    title: 'শ্রেণি পরীক্ষা ১',
    heldOn: `${s.year}-03-10`,
    fullMarks: 20,
    ...extra,
  });

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    bangla = s.subjects.six['BAN']!;
    math = s.subjects.six['MATH']!;
    await http(h)
      .put(`/exams/setup/sections/${s.sections.six}/subject-teachers`)
      .set(bearer(s.tokens.admin))
      .send({ assignments: [{ subjectId: bangla, userIds: [s.userIds.teacher] }] })
      .expect(200);
    scheme = (
      await http(h)
        .post('/assessment/schemes')
        .set(bearer(s.tokens.admin))
        .send({ presetKey: 'ct20-exam80' })
        .expect(201)
    ).body as AssessmentSchemeView;
    await http(h)
      .put('/assessment/assignments')
      .set(bearer(s.tokens.admin))
      .send({
        academicYearId: s.yearId,
        classLevelId: s.class6,
        subjectId: null,
        schemeId: scheme.id,
      })
      .expect(200);
  });

  afterAll(async () => {
    await h?.close();
  });

  it('the grid: the scheme in use and the students who take it; only their teacher and the office', async () => {
    const view = (await grid(s.tokens.teacher, s.sections.six, bangla).expect(200))
      .body as AssessmentGridView;
    expect(view.scheme?.id).toBe(scheme.id);
    expect(view.scheme?.content).toEqual(presetContent(findAssessmentPreset('ct20-exam80')!));
    expect(view.students.map((x) => x.studentId)).toEqual(s.students.six.map((x) => x.id));
    expect(view.assessments).toEqual([]);
    expect(view.canEdit).toBe(true);
    await grid(s.tokens.admin, s.sections.six, math).expect(200);
    // Not their subject, not their section, not a teacher at all.
    const other = await grid(s.tokens.otherTeacher, s.sections.six, bangla).expect(403);
    expect(other.body.code).toBe('NOT_ASSIGNED');
    await grid(s.tokens.teacher, s.sections.sixB, bangla).expect(403);
    await grid(s.tokens.teacher, s.sections.six, math).expect(403);
    await grid(s.tokens.accountant, s.sections.six, bangla).expect(403);
    // A subject of another class is not this section's.
    await grid(s.tokens.admin, s.sections.six, s.subjects.nine['BAN']!).expect(404);
  });

  it('a new column only for a part entered by hand, in the year, under a scheme', async () => {
    const made = (await create(s.tokens.teacher, ct()).expect(201)).body as AssessmentInstanceView;
    expect(made).toMatchObject({
      schemeId: scheme.id,
      termKey: 'annual',
      componentKey: 'ct',
      heldOn: `${s.year}-03-10`,
      fullMarks: 20,
      version: 0,
    });
    // The exam's marks come from the exam (FA3), not a column.
    const exam = await create(s.tokens.teacher, ct({ componentKey: 'final' })).expect(422);
    expect(exam.body.code).toBe('NOT_ENTERED');
    const unknown = await create(s.tokens.teacher, ct({ componentKey: 'nope' })).expect(422);
    expect(unknown.body.code).toBe('UNKNOWN_PART');
    const outside = await create(s.tokens.teacher, ct({ heldOn: `${s.year + 1}-03-10` })).expect(
      422,
    );
    expect(outside.body.code).toBe('OUTSIDE_YEAR');
    await create(s.tokens.teacher, ct({ fullMarks: 0 })).expect(400);
    await create(s.tokens.teacher, ct({ title: 'CT‮' })).expect(400);
    await create(s.tokens.otherTeacher, ct()).expect(403);
    // Class 9 has no scheme this year.
    const none = await create(
      s.tokens.admin,
      ct({ sectionId: s.sections.nine, subjectId: s.subjects.nine['BAN'] }),
    ).expect(409);
    expect(none.body.code).toBe('NO_SCHEME');
    expect((await audits(made.id)).map((a) => a.action)).toEqual(['CREATE']);
  });

  it("'mine': a teacher's own subjects under a scheme, the office every one; nobody else", async () => {
    const mine = (token: string) => http(h).get('/assessment/mine').set(bearer(token));
    const teacher = (await mine(s.tokens.teacher).expect(200)).body as AssessmentMineItem[];
    expect(teacher.map((x) => [x.section.id, x.subject.id])).toEqual([[s.sections.six, bangla]]);
    expect(teacher[0]!.columns).toBeGreaterThan(0);
    // Teaching nothing here: nothing to enter.
    expect((await mine(s.tokens.otherTeacher).expect(200)).body).toEqual([]);
    const office = (await mine(s.tokens.admin).expect(200)).body as AssessmentMineItem[];
    const pairs = office.map((x) => `${x.section.id}:${x.subject.id}`);
    expect(pairs).toContain(`${s.sections.six}:${bangla}`);
    expect(pairs).toContain(`${s.sections.sixB}:${math}`);
    // Class 9 has no scheme: its subjects are not listed.
    expect(office.some((x) => x.section.classLevel.id !== s.class6)).toBe(false);
    await mine(s.tokens.accountant).expect(403);
    // A subject whose own scheme has nothing entered by hand (the exam at 100) is not listed.
    const standard = (
      await http(h)
        .post('/assessment/schemes')
        .set(bearer(s.tokens.admin))
        .send({ presetKey: 'standard' })
        .expect(201)
    ).body as AssessmentSchemeView;
    const assign = (schemeId: string | null) =>
      http(h)
        .put('/assessment/assignments')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: s.yearId, classLevelId: s.class6, subjectId: math, schemeId })
        .expect(200);
    await assign(standard.id);
    const without = (await mine(s.tokens.admin).expect(200)).body as AssessmentMineItem[];
    expect(without.some((x) => x.subject.id === math)).toBe(false);
    expect(without.some((x) => x.subject.id === bangla)).toBe(true);
    await assign(null);
  });

  it('saves a whole column: Bangla digits, absent, blank; a retry is answered; never overwritten', async () => {
    const col = (await create(s.tokens.teacher, ct({ title: 'শ্রেণি পরীক্ষা ২' })).expect(201))
      .body as AssessmentInstanceView;
    const [a, b, c] = s.students.six;
    const entries = [
      { studentId: a!.id, value: '১৫.৫' },
      { studentId: b!.id, value: 'অ' },
      { studentId: c!.id, value: '' },
    ];
    const submissionId = randomUUID();
    const first = (
      await save(s.tokens.teacher, col.id, { submissionId, baseVersion: 0, entries }).expect(200)
    ).body as SaveAssessmentMarksResult;
    expect(first.replayed).toBe(false);
    expect(first.assessment.version).toBe(1);
    expect(first.marks).toEqual(
      expect.arrayContaining([
        { assessmentId: col.id, studentId: a!.id, scoreH: 1550, absent: false, madeUpH: null },
        { assessmentId: col.id, studentId: b!.id, scoreH: null, absent: true, madeUpH: null },
      ]),
    );
    expect(first.marks).toHaveLength(2);

    // The same submission again (a lost answer): the saved state, nothing written.
    const again = (
      await save(s.tokens.teacher, col.id, { submissionId, baseVersion: 0, entries }).expect(200)
    ).body as SaveAssessmentMarksResult;
    expect(again).toMatchObject({ replayed: true, assessment: { version: 1 } });

    // A phone that saved from version 0 again: refused with the column as it is now.
    const stale = await save(s.tokens.admin, col.id, {
      submissionId: randomUUID(),
      baseVersion: 0,
      entries: entries.map((e) => ({ ...e, value: '20' })),
    }).expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    expect(stale.body.column.assessment.version).toBe(1);

    // Every student once; marks within the full marks; a make-up only under that rule.
    const fresh = (body: Record<string, unknown>) => ({
      submissionId: randomUUID(),
      baseVersion: 1,
      ...body,
    });
    const missing = await save(
      s.tokens.teacher,
      col.id,
      fresh({ entries: entries.slice(0, 2) }),
    ).expect(409);
    expect(missing.body.code).toBe('ROSTER_CHANGED');
    const over = await save(
      s.tokens.teacher,
      col.id,
      fresh({ entries: [{ ...entries[0]!, value: '২১' }, ...entries.slice(1)] }),
    ).expect(422);
    expect(over.body).toMatchObject({ code: 'INVALID_MARKS', reason: 'OVER_FULL' });
    const makeUp = await save(
      s.tokens.teacher,
      col.id,
      fresh({ entries: [entries[0], { ...entries[1]!, madeUp: '১২' }, entries[2]] }),
    ).expect(422);
    expect(makeUp.body.code).toBe('NOT_MAKE_UP');
    await save(s.tokens.otherTeacher, col.id, fresh({ entries })).expect(403);

    // Clearing a mark is a change too, audited old → new.
    const cleared = (
      await save(
        s.tokens.teacher,
        col.id,
        fresh({ entries: [{ ...entries[0]!, value: '' }, ...entries.slice(1)] }),
      ).expect(200)
    ).body as SaveAssessmentMarksResult;
    expect(cleared.assessment.version).toBe(2);
    expect(cleared.marks.map((m) => m.studentId)).toEqual([b!.id]);
    const log = await audits(col.id);
    expect(log.map((l) => l.action)).toEqual(['CREATE', 'UPDATE', 'UPDATE']);
    expect((log[2]!.newValues as { marks: unknown[] }).marks).toEqual([
      {
        studentId: a!.id,
        from: { scoreH: 1550, absent: false, madeUpH: null },
        to: { scoreH: null, absent: false, madeUpH: null },
      },
    ]);
  });

  it('edits a column at its version; full marks never below a mark; deleted only without marks', async () => {
    const col = (await create(s.tokens.teacher, ct({ title: 'শ্রেণি পরীক্ষা ৩' })).expect(201))
      .body as AssessmentInstanceView;
    const entries = s.students.six.map((st, i) => ({
      studentId: st.id,
      value: ['18', '', ''][i]!,
    }));
    await save(s.tokens.teacher, col.id, {
      submissionId: randomUUID(),
      baseVersion: 0,
      entries,
    }).expect(200);
    const patch = (body: Record<string, unknown>) =>
      http(h).patch(`/assessment/instances/${col.id}`).set(bearer(s.tokens.teacher)).send(body);
    const low = await patch({ version: 1, fullMarks: 15 }).expect(422);
    expect(low.body.code).toBe('INVALID_MARKS');
    const renamed = (await patch({ version: 1, title: 'CT 3', fullMarks: 25 }).expect(200))
      .body as AssessmentInstanceView;
    expect(renamed).toMatchObject({ title: 'CT 3', fullMarks: 25, version: 2 });
    expect((await patch({ version: 1, title: 'CT 3b' }).expect(409)).body.code).toBe(
      'VERSION_CONFLICT',
    );

    // Not their subject: neither edited nor deleted.
    await http(h)
      .patch(`/assessment/instances/${col.id}`)
      .set(bearer(s.tokens.otherTeacher))
      .send({ version: 2, title: 'x' })
      .expect(403);
    await http(h)
      .delete(`/assessment/instances/${col.id}`)
      .set(bearer(s.tokens.otherTeacher))
      .expect(403);

    const withMarks = await http(h)
      .delete(`/assessment/instances/${col.id}`)
      .set(bearer(s.tokens.teacher))
      .expect(409);
    expect(withMarks.body.code).toBe('HAS_MARKS');
    const empty = (await create(s.tokens.teacher, ct({ title: 'ভুল' })).expect(201))
      .body as AssessmentInstanceView;
    await http(h)
      .delete(`/assessment/instances/${empty.id}`)
      .set(bearer(s.tokens.teacher))
      .expect(204);
    expect((await audits(empty.id)).map((a) => a.action)).toEqual(['CREATE', 'DELETE']);
  });

  it('the scheme keeps what its assessments use: the parts, the assignment, the scheme itself', async () => {
    // Removing the class tests part (its assessments would lose their part).
    const content = presetContent(findAssessmentPreset('ct20-exam80')!);
    content.terms[0]!.components = content.terms[0]!.components.filter((c) => c.key !== 'ct');
    content.terms[0]!.components[0]!.weight = 100;
    const keys = await http(h)
      .patch(`/assessment/schemes/${scheme.id}`)
      .set(bearer(s.tokens.admin))
      .send({ version: scheme.version, content })
      .expect(409);
    expect(keys.body.code).toBe('KEYS_IN_USE');

    // Bangla's columns were made under this scheme: the class default stays, and Bangla cannot
    // get another scheme of its own; Math (no columns) can.
    const other = (
      await http(h)
        .post('/assessment/schemes')
        .set(bearer(s.tokens.admin))
        .send({ presetKey: 'continuous-30-70' })
        .expect(201)
    ).body as AssessmentSchemeView;
    const put = (subjectId: string | null, schemeId: string | null) =>
      http(h).put('/assessment/assignments').set(bearer(s.tokens.admin)).send({
        academicYearId: s.yearId,
        classLevelId: s.class6,
        subjectId,
        schemeId,
      });
    expect((await put(null, null).expect(409)).body.code).toBe('ASSESSMENTS_EXIST');
    expect((await put(null, other.id).expect(409)).body.code).toBe('ASSESSMENTS_EXIST');
    expect((await put(bangla, other.id).expect(409)).body.code).toBe('ASSESSMENTS_EXIST');
    await put(math, other.id).expect(200);
    await put(math, null).expect(200);
    // The same scheme as its own changes nothing it resolves to.
    await put(bangla, scheme.id).expect(200);
    await put(bangla, null).expect(200);

    // Retired, it is kept; deleted, never while assessments use it.
    await http(h)
      .patch(`/assessment/schemes/${scheme.id}`)
      .set(bearer(s.tokens.admin))
      .send({ version: scheme.version, retired: true })
      .expect(200);
    const del = await http(h)
      .delete(`/assessment/schemes/${scheme.id}`)
      .set(bearer(s.tokens.admin))
      .expect(409);
    expect(del.body.code).toBe('IN_USE');
    // Its columns alone keep it (the guard above never lets the class let go of it; the row is
    // removed by hand here).
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.assessmentSchemeAssignment.deleteMany({ where: { schemeId: scheme.id } }),
    );
    const alone = await http(h)
      .delete(`/assessment/schemes/${scheme.id}`)
      .set(bearer(s.tokens.admin))
      .expect(409);
    expect(alone.body.code).toBe('IN_USE');
  });

  it('a make-up mark only under that rule, within the full marks; the rule stays while make-ups exist', async () => {
    const content = presetContent(findAssessmentPreset('ct20-exam80')!);
    content.terms[0]!.components[0]!.absentRule = 'MAKE_UP';
    const made = (
      await http(h)
        .post('/assessment/schemes')
        .set(bearer(s.tokens.admin))
        .send({ nameBn: 'মেক-আপ', nameEn: 'Make-up', content })
        .expect(201)
    ).body as AssessmentSchemeView;
    await http(h)
      .put('/assessment/assignments')
      .set(bearer(s.tokens.admin))
      .send({
        academicYearId: s.yearId,
        classLevelId: s.class6,
        subjectId: math,
        schemeId: made.id,
      })
      .expect(200);
    const col = (await create(s.tokens.admin, ct({ subjectId: math, title: 'গণিত ১' })).expect(201))
      .body as AssessmentInstanceView;
    expect(col.schemeId).toBe(made.id);
    const [a, b, c] = s.students.six;
    const saved = (
      await save(s.tokens.admin, col.id, {
        submissionId: randomUUID(),
        baseVersion: 0,
        entries: [
          { studentId: a!.id, value: '১০' },
          { studentId: b!.id, value: 'অ', madeUp: '১২.৫' },
          { studentId: c!.id, value: '' },
        ],
      }).expect(200)
    ).body as SaveAssessmentMarksResult;
    expect(saved.marks.find((m) => m.studentId === b!.id)).toEqual({
      assessmentId: col.id,
      studentId: b!.id,
      scoreH: null,
      absent: true,
      madeUpH: 1250,
    });
    // Full marks never below the make-up given.
    const low = await http(h)
      .patch(`/assessment/instances/${col.id}`)
      .set(bearer(s.tokens.admin))
      .send({ version: 1, fullMarks: 12 })
      .expect(422);
    expect(low.body.code).toBe('INVALID_MARKS');
    // The part keeps its make-up rule while a make-up mark is stored.
    const excluded = structuredClone(content);
    excluded.terms[0]!.components[0]!.absentRule = 'EXCLUDED';
    const rule = await http(h)
      .patch(`/assessment/schemes/${made.id}`)
      .set(bearer(s.tokens.admin))
      .send({ version: made.version, content: excluded })
      .expect(409);
    expect(rule.body.code).toBe('KEYS_IN_USE');
  });

  it('the grid keeps a student who left during the year; a group subject lists its group only', async () => {
    const leaver = s.students.six[2]!;
    const setLeft = (left: boolean) =>
      withTenant(h.prisma, s.tenantId, (tx) =>
        tx.student.update({
          where: { id: leaver.id },
          data: left
            ? { status: 'TRANSFERRED', leftOn: new Date(`${s.year}-06-01T00:00:00Z`) }
            : { status: 'ACTIVE', leftOn: null },
        }),
      );
    await setLeft(true);
    try {
      const view = (await grid(s.tokens.teacher, s.sections.six, bangla).expect(200))
        .body as AssessmentGridView;
      expect(view.students.map((x) => [x.studentId, x.leftOn])).toEqual([
        [s.students.six[0]!.id, null],
        [s.students.six[1]!.id, null],
        [leaver.id, `${s.year}-06-01`],
      ]);
      // No new mark for a test held after they left; one held before takes theirs. (The class has
      // no scheme by now: the columns are made by hand, under the old one.)
      const column = (title: string, heldOn: string) =>
        withTenant(h.prisma, s.tenantId, (tx) =>
          tx.assessment.create({
            data: {
              tenantId: s.tenantId,
              academicYearId: s.yearId,
              classLevelId: s.class6,
              sectionId: s.sections.six,
              subjectId: bangla,
              schemeId: scheme.id,
              termKey: 'annual',
              componentKey: 'ct',
              title,
              heldOn: new Date(`${heldOn}T00:00:00Z`),
              fullMarks: 20,
            },
          }),
        );
      const entries = (leaverValue: string) =>
        s.students.six.map((x) => ({
          studentId: x.id,
          value: x.id === leaver.id ? leaverValue : '12',
        }));
      const late = await column('জুন', `${s.year}-06-10`);
      const refused = await save(s.tokens.teacher, late.id, {
        submissionId: randomUUID(),
        baseVersion: 0,
        entries: entries('15'),
      }).expect(422);
      expect(refused.body).toMatchObject({ code: 'LEFT_BEFORE', studentId: leaver.id });
      await save(s.tokens.teacher, late.id, {
        submissionId: randomUUID(),
        baseVersion: 0,
        entries: entries(''),
      }).expect(200);
      const early = await column('মে', `${s.year}-05-20`);
      await save(s.tokens.teacher, early.id, {
        submissionId: randomUUID(),
        baseVersion: 0,
        entries: entries('অ'),
      }).expect(200);
      // Nor does its date move past their leaving with that mark.
      const moved = await http(h)
        .patch(`/assessment/instances/${early.id}`)
        .set(bearer(s.tokens.teacher))
        .send({ version: 1, heldOn: `${s.year}-06-10` })
        .expect(422);
      expect(moved.body.code).toBe('LEFT_BEFORE');
    } finally {
      await setLeft(false);
    }
    // Physics is the science group's: only the science student of 9 ক.
    const phy = (await grid(s.tokens.admin, s.sections.nine, s.subjects.nine['PHY']!).expect(200))
      .body as AssessmentGridView;
    expect(phy.students.map((x) => x.studentId)).toEqual([s.students.nine[0]!.id]);

    // Setup counts the columns: a section or subject with them is in use, not offered for delete.
    const sections = (
      await http(h)
        .get(`/setup/sections?academicYearId=${s.yearId}`)
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as { id: string; usage: { assessments: number } }[];
    expect(sections.find((x) => x.id === s.sections.six)!.usage.assessments).toBeGreaterThan(0);
  });

  it("another institute's office finds nothing here", async () => {
    const t = await examsSchool(h);
    await grid(t.tokens.admin, s.sections.six, bangla).expect(404);
    const col = (
      (await grid(s.tokens.admin, s.sections.six, bangla).expect(200)).body as AssessmentGridView
    ).assessments[0]!;
    await save(t.tokens.admin, col.id, {
      submissionId: randomUUID(),
      baseVersion: col.version,
      entries: [],
    }).expect(404);
  });
});
