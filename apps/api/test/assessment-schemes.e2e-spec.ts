import { withTenant } from '@jantrik/db';
import {
  ASSESSMENT_PRESETS,
  findAssessmentPreset,
  presetContent,
  type AssessmentAssignmentsResponse,
  type AssessmentSchemeContent,
  type AssessmentSchemeView,
  type AssessmentSchemesResponse,
} from '@jantrik/shared';
import { boardSchool, type BoardSchool } from './support/board-registration.js';
import { bearer, createHarness, http, type Harness } from './support/harness.js';

// Flexible assessment FA1 (docs/plans/flexible-assessment.md): an institute's schemes (copied
// from a preset or its own, checked by the calculation's rules, edited by version, retired or
// deleted when unused) and which class or subject uses which in a year. OWNER/ADMIN with EXAMS;
// another institute's schemes 404; every write audited.

const own = (weights: [number, number]): AssessmentSchemeContent => ({
  terms: [
    {
      key: 'annual',
      nameBn: 'বার্ষিক',
      nameEn: 'Annual',
      weight: weights[0],
      components: [
        {
          key: 'ct',
          nameBn: 'শ্রেণি পরীক্ষা',
          nameEn: 'Class tests',
          kind: 'CLASS_TEST',
          fullMarks: 20,
          instances: 3,
          aggregation: 'BEST_N',
          bestN: 2,
          weight: 25,
          absentRule: 'EXCLUDED',
        },
        {
          key: 'final',
          nameBn: 'বার্ষিক পরীক্ষা',
          nameEn: 'Annual exam',
          kind: 'FINAL_EXAM',
          fullMarks: 100,
          instances: 1,
          aggregation: 'LATEST',
          bestN: null,
          weight: 75,
          absentRule: 'ZERO',
        },
      ],
    },
    ...(weights[1] > 0
      ? [
          {
            key: 'extra',
            nameBn: 'অতিরিক্ত',
            nameEn: 'Extra',
            weight: weights[1],
            components: [
              {
                key: 'hw',
                nameBn: 'বাড়ির কাজ',
                nameEn: 'Homework',
                kind: 'HOMEWORK' as const,
                fullMarks: 10,
                instances: 5,
                aggregation: 'AVERAGE' as const,
                bestN: null,
                weight: 10,
                absentRule: 'EXCLUDED' as const,
              },
            ],
          },
        ]
      : []),
  ],
});

describe('assessment schemes (flexible assessment FA1)', () => {
  let h: Harness;
  let s: BoardSchool;
  let other: BoardSchool;
  let yearId: string;
  let dawrahSubject: string;
  let mishkatSubject: string;

  beforeAll(async () => {
    h = await createHarness();
    s = await boardSchool(h);
    other = await boardSchool(h);
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      yearId = (await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } })).id;
      const subject = (classLevelId: string) =>
        tx.subject.create({
          data: {
            tenantId: s.tenantId,
            classLevelId,
            code: `K${classLevelId.slice(0, 4)}`,
            nameBn: 'কিতাব',
            nameEn: 'Kitab',
          },
        });
      dawrahSubject = (await subject(s.dawrahClassId)).id;
      mishkatSubject = (await subject(s.mishkatClassId)).id;
    });
  });

  afterAll(async () => {
    await h.close();
  });

  const audits = (tenantId: string, entity: string, entityId: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity, entityId }, orderBy: { createdAt: 'asc' } }),
    );
  const create = async (token: string, body: object) =>
    (await http(h).post('/assessment/schemes').set(bearer(token)).send(body).expect(201))
      .body as AssessmentSchemeView;
  const put = (token: string, body: object) =>
    http(h).put('/assessment/assignments').set(bearer(token)).send(body);

  it('copies a preset, then lists it; only OWNER and ADMIN, with EXAMS', async () => {
    const scheme = await create(s.admin, { presetKey: 'ct20-exam80-terms' });
    const preset = findAssessmentPreset('ct20-exam80-terms')!;
    expect(scheme).toMatchObject({
      nameBn: preset.name.bn,
      nameEn: preset.name.en,
      presetKey: 'ct20-exam80-terms',
      content: presetContent(preset),
      version: 1,
      retired: false,
      assignmentCount: 0,
    });
    const list = (await http(h).get('/assessment/schemes').set(bearer(s.owner)).expect(200))
      .body as AssessmentSchemesResponse;
    expect(list.schemes.map((x) => x.id)).toContain(scheme.id);
    expect((await audits(s.tenantId, 'assessment_scheme', scheme.id))[0]).toMatchObject({
      action: 'CREATE',
    });
    for (const token of [s.teacher, s.accountant]) {
      await http(h).get('/assessment/schemes').set(bearer(token)).expect(403);
    }
    await http(h)
      .post('/assessment/schemes')
      .set(bearer(s.admin))
      .send({ presetKey: 'no-such-preset' })
      .expect(400);
    const noExams = await boardSchool(h, { modules: [] });
    await http(h).get('/assessment/schemes').set(bearer(noExams.admin)).expect(403);
  });

  it("refuses content the calculation cannot use, with the calculation's reason", async () => {
    const res = await http(h)
      .post('/assessment/schemes')
      .set(bearer(s.admin))
      .send({ nameBn: 'ভুল', nameEn: 'Wrong', content: own([60, 30]) })
      .expect(400);
    expect(JSON.stringify(res.body)).toContain('TERM_WEIGHTS');
    const both = await http(h)
      .post('/assessment/schemes')
      .set(bearer(s.admin))
      .send({ presetKey: 'befaq', nameBn: 'দুটোই', nameEn: 'Both', content: own([100, 0]) });
    expect(both.status).toBe(400);
    const ok = await create(s.admin, {
      nameBn: 'নিজস্ব',
      nameEn: 'Our own',
      content: own([70, 30]),
    });
    expect(ok).toMatchObject({ presetKey: null, content: own([70, 30]), version: 1 });
  });

  it('edits by version: a second edit of one version is refused (409 STALE), audited old → new', async () => {
    const scheme = await create(s.admin, { presetKey: 'continuous-30-70' });
    const path = `/assessment/schemes/${scheme.id}`;
    const edited = (
      await http(h)
        .patch(path)
        .set(bearer(s.admin))
        .send({ version: 1, nameEn: 'Continuous (ours)', content: own([100, 0]) })
        .expect(200)
    ).body as AssessmentSchemeView;
    expect(edited).toMatchObject({
      version: 2,
      nameEn: 'Continuous (ours)',
      content: own([100, 0]),
    });
    const stale = await http(h)
      .patch(path)
      .set(bearer(s.owner))
      .send({ version: 1, nameEn: 'Lost edit' })
      .expect(409);
    expect(stale.body.code).toBe('STALE');
    // Nothing changed: no new version.
    const same = (await http(h).patch(path).set(bearer(s.owner)).send({ version: 2 }).expect(200))
      .body as AssessmentSchemeView;
    expect(same.version).toBe(2);
    const log = await audits(s.tenantId, 'assessment_scheme', scheme.id);
    expect(log.map((l) => l.action)).toEqual(['CREATE', 'UPDATE']);
    expect(log[1]).toMatchObject({
      oldValues: { nameEn: findAssessmentPreset('continuous-30-70')!.name.en, version: 1 },
      newValues: { nameEn: 'Continuous (ours)', version: 2 },
    });
  });

  it("sets a class's default and one subject's own; refuses a retired scheme and another class's subject", async () => {
    const a = await create(s.admin, { presetKey: 'standard' });
    const b = await create(s.admin, { presetKey: 'ct20-exam80' });
    const base = { academicYearId: yearId, classLevelId: s.dawrahClassId };
    await put(s.admin, { ...base, subjectId: null, schemeId: a.id }).expect(200);
    const both = (
      await put(s.admin, { ...base, subjectId: dawrahSubject, schemeId: b.id }).expect(200)
    ).body as AssessmentAssignmentsResponse;
    expect(
      both.assignments
        .filter((x) => x.classLevelId === s.dawrahClassId)
        .map((x) => [x.subjectId, x.schemeId]),
    ).toEqual([
      [null, a.id],
      [dawrahSubject, b.id],
    ]);
    // Changing the class default keeps one row.
    await put(s.admin, { ...base, subjectId: null, schemeId: b.id }).expect(200);
    const got = (
      await http(h)
        .get(`/assessment/assignments?academicYearId=${yearId}`)
        .set(bearer(s.owner))
        .expect(200)
    ).body as AssessmentAssignmentsResponse;
    expect(
      got.assignments.filter((x) => x.subjectId === null && x.classLevelId === s.dawrahClassId),
    ).toHaveLength(1);
    await put(s.admin, { ...base, subjectId: mishkatSubject, schemeId: a.id }).expect(404);

    // Retired: kept where it is used, offered to no new class; in use, so not deleted.
    await http(h)
      .patch(`/assessment/schemes/${b.id}`)
      .set(bearer(s.admin))
      .send({ version: 1, retired: true })
      .expect(200);
    const retired = await put(s.admin, {
      academicYearId: yearId,
      classLevelId: s.mishkatClassId,
      subjectId: null,
      schemeId: b.id,
    }).expect(409);
    expect(retired.body.code).toBe('RETIRED');
    const inUse = await http(h)
      .delete(`/assessment/schemes/${b.id}`)
      .set(bearer(s.admin))
      .expect(409);
    expect(inUse.body.code).toBe('IN_USE');

    // Removing both assignments frees it.
    await put(s.admin, { ...base, subjectId: dawrahSubject, schemeId: null }).expect(200);
    await put(s.admin, { ...base, subjectId: null, schemeId: null }).expect(200);
    await http(h).delete(`/assessment/schemes/${b.id}`).set(bearer(s.admin)).expect(204);
    expect((await audits(s.tenantId, 'assessment_scheme', b.id)).map((l) => l.action)).toEqual([
      'CREATE',
      'UPDATE',
      'DELETE',
    ]);
  });

  it('review round 1: saving a scheme unchanged keeps its version; a double removal gets 409', async () => {
    for (const presetKey of ['standard', 'continuous-30-70']) {
      const scheme = await create(s.admin, { presetKey });
      const got = (
        await http(h).get(`/assessment/schemes/${scheme.id}`).set(bearer(s.admin)).expect(200)
      ).body as AssessmentSchemeView;
      const saved = (
        await http(h)
          .patch(`/assessment/schemes/${scheme.id}`)
          .set(bearer(s.admin))
          .send({ version: 1, nameBn: got.nameBn, nameEn: got.nameEn, content: got.content })
          .expect(200)
      ).body as AssessmentSchemeView;
      expect(saved.version, presetKey).toBe(1);
      expect(
        (await audits(s.tenantId, 'assessment_scheme', scheme.id)).map((l) => l.action),
      ).toEqual(['CREATE']);
    }
    const scheme = await create(s.admin, { presetKey: 'befaq' });
    const key = {
      academicYearId: yearId,
      classLevelId: s.mishkatClassId,
      subjectId: mishkatSubject,
    };
    await put(s.admin, { ...key, schemeId: scheme.id }).expect(200);
    const [first, second] = await Promise.all([
      put(s.admin, { ...key, schemeId: null }),
      put(s.owner, { ...key, schemeId: null }),
    ]);
    // Whichever runs second finds it gone (200) or loses the race (409 STALE): never a 500.
    for (const res of [first, second]) expect([200, 409]).toContain(res.status);
    expect([first.status, second.status]).toContain(200);
    const left = (
      await http(h)
        .get(`/assessment/assignments?academicYearId=${yearId}`)
        .set(bearer(s.admin))
        .expect(200)
    ).body as AssessmentAssignmentsResponse;
    expect(left.assignments.some((x) => x.subjectId === mishkatSubject)).toBe(false);
  });

  it('review round 2: a double delete never gives 500; removal works on a deactivated subject; plain names', async () => {
    const gone = await create(s.admin, { presetKey: 'weekly-tests' });
    const both = await Promise.all([
      http(h).delete(`/assessment/schemes/${gone.id}`).set(bearer(s.admin)),
      http(h).delete(`/assessment/schemes/${gone.id}`).set(bearer(s.owner)),
    ]);
    // One deletes (204); the other finds it gone (404) or loses the race (409 STALE).
    expect(both.map((r) => r.status)).toContain(204);
    for (const res of both) expect([204, 404, 409]).toContain(res.status);
    expect((await audits(s.tenantId, 'assessment_scheme', gone.id)).map((l) => l.action)).toEqual([
      'CREATE',
      'DELETE',
    ]);

    const scheme = await create(s.admin, { presetKey: 'befaq' });
    const key = {
      academicYearId: yearId,
      classLevelId: s.mishkatClassId,
      subjectId: mishkatSubject,
    };
    await put(s.admin, { ...key, schemeId: scheme.id }).expect(200);
    const setActive = (isActive: boolean) =>
      withTenant(h.prisma, s.tenantId, (tx) =>
        tx.subject.update({ where: { id: mishkatSubject }, data: { isActive } }),
      );
    await setActive(false);
    try {
      // A scheme goes only to an active subject; removing one still works.
      await put(s.admin, { ...key, schemeId: scheme.id }).expect(404);
      await put(s.admin, { ...key, schemeId: null }).expect(200);
    } finally {
      await setActive(true);
    }

    const bidi = presetContent(ASSESSMENT_PRESETS[0]!);
    bidi.terms[0]!.components[0]!.nameEn = 'Exam‮';
    await http(h)
      .post('/assessment/schemes')
      .set(bearer(s.admin))
      .send({ nameBn: 'নতুন', nameEn: 'New', content: bidi })
      .expect(400);
  });

  it("another institute's schemes are not found", async () => {
    const mine = await create(s.admin, { presetKey: 'befaq' });
    await http(h).get(`/assessment/schemes/${mine.id}`).set(bearer(other.admin)).expect(404);
    await http(h)
      .patch(`/assessment/schemes/${mine.id}`)
      .set(bearer(other.admin))
      .send({ version: 1, nameEn: 'Taken' })
      .expect(404);
    await http(h).delete(`/assessment/schemes/${mine.id}`).set(bearer(other.admin)).expect(404);
    const otherYear = await withTenant(h.prisma, other.tenantId, (tx) =>
      tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } }),
    );
    await put(other.admin, {
      academicYearId: otherYear.id,
      classLevelId: other.dawrahClassId,
      subjectId: null,
      schemeId: mine.id,
    }).expect(404);
    const theirs = (await http(h).get('/assessment/schemes').set(bearer(other.admin)).expect(200))
      .body as AssessmentSchemesResponse;
    expect(theirs.schemes.map((x) => x.id)).not.toContain(mine.id);
  });
});
