import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  toBanglaDigits,
  type DocumentTemplateDetail,
  type FeeHeadView,
  type PromotionApplyCheck,
  type PromotionRunDetail,
  type PromotionUndoPreview,
} from '@jantrik/shared';
import { applyJobId } from '../src/promotion/promotion-apply.service.js';
import { PromotionProcessor } from '../src/promotion/promotion.processor.js';
import { bearer, createHarness, http, yearRange, type Harness } from './support/harness.js';
import { platform, platformAdminCookie } from './support/platform.js';
import { promotionSchool, promotionsQueue, type PromotionSchool } from './support/promotion.js';

/**
 * Workload item e (docs/promotion.md → Undoing a run): an OWNER undoes a whole applied run while
 * the new year has not started and nothing in it depends on the run; one transaction; audited.
 */
describe('promotion undo', () => {
  let h: Harness;

  const api = (token: string) => ({
    get: (path: string) => http(h).get(path).set(bearer(token)),
    post: (path: string, body: object = {}) => http(h).post(path).set(bearer(token)).send(body),
    patch: (path: string, body: object) => http(h).patch(path).set(bearer(token)).send(body),
    del: (path: string) => http(h).delete(path).set(bearer(token)),
  });
  const createRun = async (
    s: PromotionSchool,
    n: 6 | 7 | 8 | 10,
    from = s.thisYear,
    to = s.nextYear,
  ) =>
    (
      await api(s.tokens.admin)
        .post('/promotions', { fromYearId: from, toYearId: to, classLevelId: s.classes[n] })
        .expect(201)
    ).body as PromotionRunDetail;
  const run = async (s: PromotionSchool, id: string) =>
    (await api(s.tokens.admin).get(`/promotions/${id}`).expect(200)).body as PromotionRunDetail;
  /** Applies a run here, as the worker would (the queue is paused in these tests). */
  const applyRun = async (s: PromotionSchool, id: string) => {
    const { version } = (await api(s.tokens.admin).get(`/promotions/${id}/apply-check`))
      .body as PromotionApplyCheck;
    await api(s.tokens.admin).post(`/promotions/${id}/apply`, { version }).expect(200);
    await h.app
      .get(PromotionProcessor)
      .run({ tenantId: s.tenantId, runId: id, actorUserId: s.userIds.admin });
    await (await promotionsQueue(h).getJob(applyJobId(id)))?.remove();
    expect((await run(s, id)).status).toBe('APPLIED');
  };
  const applied = async (s: PromotionSchool, n: 6 | 7 | 8 | 10) => {
    const r = await createRun(s, n);
    await applyRun(s, r.id);
    return r;
  };
  const preview = (s: PromotionSchool, id: string, token = s.tokens.owner) =>
    api(token).post(`/promotions/${id}/undo/preview`);
  const previewOk = async (s: PromotionSchool, id: string) =>
    (await preview(s, id).expect(200)).body as PromotionUndoPreview;
  const undo = (
    s: PromotionSchool,
    id: string,
    body: { version: string; confirm: string },
    token = s.tokens.owner,
  ) => api(token).post(`/promotions/${id}/undo`, body);
  const nextYearEnrolments = (s: PromotionSchool) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.enrolment.findMany({
        where: { academicYearId: s.nextYear },
        select: { id: true, studentId: true },
      }),
    );
  const newYearName = (s: PromotionSchool) => String(s.year + 1);

  beforeAll(async () => {
    h = await createHarness();
    await promotionsQueue(h).pause();
  });

  afterAll(async () => {
    await promotionsQueue(h).resume();
    await h.close();
  });

  it('undoes a whole run: its enrolments go, its leavers are ACTIVE again, and it is a draft that applies again', async () => {
    const s = await promotionSchool(h);
    const six = await applied(s, 6);
    const ten = await applied(s, 10);
    expect(await nextYearEnrolments(s)).toHaveLength(4);

    const p6 = await previewOk(s, six.id);
    expect(p6).toMatchObject({
      runId: six.id,
      status: 'APPLIED',
      toYear: { id: s.nextYear, name: newYearName(s) },
      yearStarted: false,
      counts: { enrolments: 4, leavers: 0, untouched: 0, pending: 0 },
      blocked: [],
      canUndo: true,
    });
    const p10 = await previewOk(s, ten.id);
    expect(p10.counts).toEqual({ enrolments: 0, leavers: 2, untouched: 0, pending: 0 });

    // OWNER only: an ADMIN or a TEACHER may neither look nor undo.
    for (const token of [s.tokens.admin, s.tokens.teacher]) {
      await preview(s, six.id, token).expect(403);
      await undo(s, six.id, { version: p6.version, confirm: newYearName(s) }, token).expect(403);
    }
    // A stale preview, or the wrong name typed: refused, nothing changed.
    const stale = await undo(s, six.id, { version: 'stale', confirm: newYearName(s) }).expect(409);
    expect(stale.body.code).toBe('PREVIEW_CHANGED');
    const wrong = await undo(s, six.id, { version: p6.version, confirm: String(s.year) }).expect(
      422,
    );
    expect(wrong.body.code).toBe('CONFIRM_MISMATCH');
    expect(await nextYearEnrolments(s)).toHaveLength(4);

    // The name in Bangla digits, with spaces around it, is the same name.
    const done = (
      await undo(s, six.id, {
        version: p6.version,
        confirm: ` ${toBanglaDigits(newYearName(s))} `,
      }).expect(200)
    ).body as PromotionRunDetail;
    expect(done).toMatchObject({ status: 'DRAFT', appliedAt: null, lastError: null });
    expect(done.undoneAt).not.toBeNull();
    expect(done.rows).toHaveLength(4);
    expect(
      done.rows.every((r) => r.appliedAt === null && !r.applyOutcome && !r.toEnrolmentId),
    ).toBe(true);
    expect(await nextYearEnrolments(s)).toEqual([]);

    await undo(s, ten.id, { version: p10.version, confirm: newYearName(s) }).expect(200);
    const graduates = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.student.findMany({
        where: { id: { in: s.students.ten.map((t) => t.id) } },
        select: { status: true, leftOn: true, leaveReason: true },
      }),
    );
    expect(graduates).toEqual([
      { status: 'ACTIVE', leftOn: null, leaveReason: null },
      { status: 'ACTIVE', leftOn: null, leaveReason: null },
    ]);

    // Every step is in the audit log.
    const audit = await withTenant(h.prisma, s.tenantId, async (tx) => ({
      enrolments: await tx.auditLog.count({
        where: {
          entity: 'enrolment',
          action: 'DELETE',
          newValues: { path: ['reason'], equals: 'promotion_undo' },
        },
      }),
      students: await tx.auditLog.findMany({
        where: {
          entity: 'student',
          entityId: { in: s.students.ten.map((t) => t.id) },
          newValues: { path: ['reason'], equals: 'promotion_undo' },
        },
        select: { oldValues: true, newValues: true },
      }),
      runs: await tx.auditLog.findMany({
        where: {
          entity: 'promotion_run',
          entityId: { in: [six.id, ten.id] },
          newValues: { path: ['step'], equals: 'undo' },
        },
        select: { entityId: true, newValues: true },
      }),
    }));
    expect(audit.enrolments).toBe(4);
    expect(audit.students).toHaveLength(2);
    expect(audit.students[0]!.oldValues).toMatchObject({ status: 'GRADUATED' });
    expect(audit.runs).toHaveLength(2);
    expect(audit.runs.find((r) => r.entityId === six.id)!.newValues).toMatchObject({
      status: 'DRAFT',
      rowsReset: 4,
      enrolmentsDeleted: 4,
      leaversRestored: 0,
    });

    // Undone once: there is nothing applied to undo.
    const again = await undo(s, six.id, { version: p6.version, confirm: newYearName(s) }).expect(
      422,
    );
    expect(again.body.code).toBe('NOT_APPLIED');
    expect((await previewOk(s, six.id)).canUndo).toBe(false);

    // The draft can be fixed and applied again: the same enrolments come back.
    await applyRun(s, six.id);
    expect(await nextYearEnrolments(s)).toHaveLength(4);
    expect((await run(s, six.id)).undoneAt).not.toBeNull();
  });

  it('lists every student who stops it, with each reason, and undoes nothing', async () => {
    const s = await promotionSchool(h, { modules: ['EXAMS', 'FEES'] });
    const six = await applied(s, 6);
    const ten = await applied(s, 10);
    const [passed, failed, absent] = s.students.six;
    const sixB = s.students.sixB[0]!;
    const enrolmentOf = async (studentId: string) =>
      (await nextYearEnrolments(s)).find((e) => e.studentId === studentId)!.id;

    // Placement fixed by hand since (B section's student moved to 7 ক).
    await api(s.tokens.admin)
      .patch(`/students/${sixB.id}/enrolments/${await enrolmentOf(sixB.id)}`, {
        classLevelId: s.classes[7],
        sectionId: s.sections.nextYear[7].ka,
      })
      .expect(200);
    const head = (
      await api(s.tokens.admin)
        .post('/fees/heads', {
          nameBn: `বিশেষ ${randomUUID().slice(0, 6)}`,
          nameEn: `Special ${randomUUID().slice(0, 6)}`,
          kind: 'OTHER',
          frequency: 'YEARLY',
        })
        .expect(201)
    ).body as FeeHeadView;
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      // Attendance in the new year (the promoted student, 7 ক).
      const session = await tx.attendanceSession.create({
        data: {
          tenantId: s.tenantId,
          sectionId: s.sections.nextYear[7].ka,
          date: new Date(`${s.year + 1}-01-05T00:00:00Z`),
          periodNo: 0,
          source: 'DEVICE',
          submittedAt: new Date(`${s.year + 1}-01-05T03:00:00Z`),
          lastSubmissionId: randomUUID(),
        },
      });
      await tx.attendanceRecord.create({
        data: {
          tenantId: s.tenantId,
          sessionId: session.id,
          studentId: passed!.id,
          status: 'PRESENT',
          source: 'DEVICE',
        },
      });
      // An exam roster of the new year (the repeating student, 6 ক).
      const exam = await tx.exam.create({
        data: {
          tenantId: s.tenantId,
          academicYearId: s.nextYear,
          kind: 'HALF_YEARLY',
          nameBn: 'অর্ধবার্ষিক',
          nameEn: 'Half-yearly',
          startsOn: new Date(`${s.year + 1}-06-01`),
          endsOn: new Date(`${s.year + 1}-06-10`),
          resultMode: 'GPA',
          meritOrder: ['GPA', 'ROLL'],
          failedRanking: 'AFTER_PASSED',
        },
      });
      await tx.examClass.create({
        data: { tenantId: s.tenantId, examId: exam.id, classLevelId: s.classes[6] },
      });
      await tx.examCandidate.create({
        data: {
          tenantId: s.tenantId,
          examId: exam.id,
          studentId: failed!.id,
          classLevelId: s.classes[6],
          sectionId: s.sections.nextYear[6].ka,
        },
      });
      // A due of the new year (the absent student, promoted).
      await tx.feeDue.create({
        data: {
          tenantId: s.tenantId,
          studentId: absent!.id,
          feeHeadId: head.id,
          academicYearId: s.nextYear,
          periodKey: 'Y',
          periodStart: new Date(`${s.year + 1}-01-01T00:00:00Z`),
          dueDate: new Date(`${s.year + 1}-01-31T00:00:00Z`),
          amountPaisa: 50_000,
          fineType: 'NONE',
          fineAmountPaisa: 0,
        },
      });
      // A graduate whose status changed another way since.
      await tx.student.update({
        where: { id: s.students.ten[1]!.id },
        data: { status: 'TRANSFERRED' },
      });
    });
    // A testimonial for the other graduate.
    const template = (
      await api(s.tokens.owner).post('/documents/templates', { presetKey: 'testimonial-bn' })
    ).body as DocumentTemplateDetail;
    await api(s.tokens.owner)
      .post('/documents/testimonials', {
        studentId: s.students.ten[0]!.id,
        templateId: template.id,
        board: {
          exam: 'মাধ্যমিক স্কুল সার্টিফিকেট (এসএসসি)',
          board: 'ঢাকা',
          roll: '100001',
          registrationNo: '20100001',
          session: '২০২৪-২০২৫',
          year: s.year,
          gpa: '৫.০০',
        },
        conduct: 'ভালো',
      })
      .expect(201);

    const reasonsOf = (p: PromotionUndoPreview) =>
      Object.fromEntries(p.blocked.map((b) => [b.student.id, b.reasons]));
    const p6 = await previewOk(s, six.id);
    expect(p6.canUndo).toBe(false);
    expect(reasonsOf(p6)).toEqual({
      [passed!.id]: ['ATTENDANCE'],
      [failed!.id]: ['EXAM_ROSTER'],
      [absent!.id]: ['FEE_DUES'],
      [sixB.id]: ['ENROLMENT_CHANGED'],
    });
    expect(p6.blocked.find((b) => b.student.id === passed!.id)!.student).toMatchObject({
      studentCode: passed!.code,
      nameBn: 'আরিফ',
    });
    const p10 = await previewOk(s, ten.id);
    expect(reasonsOf(p10)).toEqual({
      [s.students.ten[0]!.id]: ['DOCUMENT_ISSUED'],
      [s.students.ten[1]!.id]: ['STATUS_CHANGED'],
    });

    const refused = await undo(s, six.id, {
      version: p6.version,
      confirm: newYearName(s),
    }).expect(409);
    expect(refused.body.code).toBe('UNDO_BLOCKED');
    expect(refused.body.blocked).toHaveLength(4);
    await undo(s, ten.id, { version: p10.version, confirm: newYearName(s) }).expect(409);
    expect(await nextYearEnrolments(s)).toHaveLength(4);
    expect((await run(s, six.id)).status).toBe('APPLIED');
    expect((await run(s, ten.id)).status).toBe('APPLIED');
  });

  it('a run out of the new year that starts from its enrolments stops it until that run goes', async () => {
    const s = await promotionSchool(h);
    const six = await applied(s, 6);
    const yearAfter = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.academicYear.create({ data: { tenantId: s.tenantId, ...yearRange(s.year + 2) } }),
    );
    // Class 7 of the new year: the three promoted students of class 6.
    const later = await createRun(s, 7, s.nextYear, yearAfter.id);
    const blocked = await previewOk(s, six.id);
    const [passed, failed, absent] = s.students.six;
    expect(Object.fromEntries(blocked.blocked.map((b) => [b.student.id, b.reasons]))).toEqual({
      [passed!.id]: ['LATER_RUN'],
      [absent!.id]: ['LATER_RUN'],
      [s.students.sixB[0]!.id]: ['LATER_RUN'],
    });
    expect(blocked.blocked.some((b) => b.student.id === failed!.id)).toBe(false);
    await api(s.tokens.admin).del(`/promotions/${later.id}`).expect(204);
    const clear = await previewOk(s, six.id);
    expect(clear.canUndo).toBe(true);
    await undo(s, six.id, { version: clear.version, confirm: newYearName(s) }).expect(200);
    expect(await nextYearEnrolments(s)).toEqual([]);
  });

  it('once the new year has started, there is no undo', async () => {
    const s = await promotionSchool(h);
    const six = await applied(s, 6);
    expect((await previewOk(s, six.id)).canUndo).toBe(true);
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      await tx.academicYear.update({ where: { id: s.thisYear }, data: { isCurrent: false } });
      await tx.academicYear.update({ where: { id: s.nextYear }, data: { isCurrent: true } });
    });
    const p = await previewOk(s, six.id);
    expect(p).toMatchObject({ yearStarted: true, canUndo: false, blocked: [] });
    const res = await undo(s, six.id, { version: p.version, confirm: newYearName(s) }).expect(422);
    expect(res.body.code).toBe('NOT_A_NEW_YEAR');
    expect(await nextYearEnrolments(s)).toHaveLength(4);
  });

  it('the leavers coming back must fit under the student limit; the audit keeps what went', async () => {
    const s = await promotionSchool(h);
    const six = await applied(s, 6);
    const ten = await applied(s, 10);
    // A choice of the new year for a promoted student: it goes with the enrolment (CASCADE) and is
    // kept in that enrolment's audit row.
    const [passed] = s.students.six;
    const subjectId = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const subject = await tx.subject.create({
        data: {
          tenantId: s.tenantId,
          classLevelId: s.classes[7],
          code: `AGR-${randomUUID().slice(0, 6)}`,
          nameBn: 'কৃষিশিক্ষা',
          nameEn: 'Agriculture',
          isOptional: true,
        },
      });
      await tx.studentSubjectChoice.create({
        data: {
          tenantId: s.tenantId,
          academicYearId: s.nextYear,
          studentId: passed!.id,
          subjectId: subject.id,
          kind: 'OPTIONAL',
        },
      });
      return subject.id;
    });
    const p6 = await previewOk(s, six.id);
    expect(p6.overLimit).toBeNull();
    await undo(s, six.id, { version: p6.version, confirm: newYearName(s) }).expect(200);
    const audit6 = await withTenant(h.prisma, s.tenantId, async (tx) => ({
      choices: await tx.studentSubjectChoice.count({ where: { studentId: passed!.id } }),
      deleted: await tx.auditLog.findMany({
        where: {
          entity: 'enrolment',
          action: 'DELETE',
          newValues: { path: ['promotionRunId'], equals: six.id },
        },
        select: { oldValues: true },
      }),
      run: await tx.auditLog.findFirstOrThrow({
        where: {
          entity: 'promotion_run',
          entityId: six.id,
          newValues: { path: ['step'], equals: 'undo' },
        },
        select: { oldValues: true },
      }),
    }));
    expect(audit6.choices).toBe(0);
    expect(audit6.deleted).toHaveLength(4);
    const passedRow = audit6.deleted.find(
      (d) => (d.oldValues as { studentId: string }).studentId === passed!.id,
    )!;
    expect(passedRow.oldValues).toMatchObject({
      academicYearId: s.nextYear,
      classLevelId: s.classes[7],
      subjectChoices: [{ subjectId, kind: 'OPTIONAL' }],
    });
    // What the apply did, row by row, stays in the run's audit (the rows are pending again).
    const history = audit6.run.oldValues as { status: string; rows: unknown[][] };
    expect(history.status).toBe('APPLIED');
    expect(history.rows).toHaveLength(4);
    expect(history.rows.every((r) => r[1] === 'ENROLLED' && typeof r[2] === 'string')).toBe(true);

    // The graduates would be ACTIVE again: with no room under the plan's limit, no undo.
    const active = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.student.count({ where: { status: 'ACTIVE', deletedAt: null } }),
    );
    const limits = async (studentLimit: number | null) =>
      platform(h, await platformAdminCookie(h))
        .put(`/platform/institutes/${s.tenantId}/limits`)
        .send({ studentLimit, smsDailyCap: null })
        .expect(200);
    await limits(active + 1);
    const full = await previewOk(s, ten.id);
    expect(full).toMatchObject({
      canUndo: false,
      blocked: [],
      overLimit: { limit: active + 1, active, returning: 2 },
    });
    const refused = await undo(s, ten.id, {
      version: full.version,
      confirm: newYearName(s),
    }).expect(422);
    expect(refused.body.code).toBe('STUDENT_LIMIT');
    expect((await run(s, ten.id)).status).toBe('APPLIED');
    await limits(active + 2);
    const room = await previewOk(s, ten.id);
    expect(room).toMatchObject({ canUndo: true, overLimit: null });
    await undo(s, ten.id, { version: room.version, confirm: newYearName(s) }).expect(200);
  });

  it('a run whose apply stopped, or is still going, is not undone', async () => {
    const s = await promotionSchool(h);
    const seven = await createRun(s, 7);
    const { version } = (await api(s.tokens.admin).get(`/promotions/${seven.id}/apply-check`))
      .body as PromotionApplyCheck;
    await api(s.tokens.admin).post(`/promotions/${seven.id}/apply`, { version }).expect(200);
    const going = await previewOk(s, seven.id);
    expect(going).toMatchObject({ status: 'APPLYING', canUndo: false });
    const wait = await undo(s, seven.id, {
      version: going.version,
      confirm: newYearName(s),
    }).expect(409);
    expect(wait.body.code).toBe('RUN_APPLYING');
    // The worker gave up on it: it must be resumed (or finished) first.
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.promotionRun.update({ where: { id: seven.id }, data: { lastError: 'ERROR' } }),
    );
    const stopped = await undo(s, seven.id, {
      version: going.version,
      confirm: newYearName(s),
    }).expect(409);
    expect(stopped.body.code).toBe('RUN_STOPPED');
    await (await promotionsQueue(h).getJob(applyJobId(seven.id)))?.remove();
  });

  it('a testimonial from before the apply does not stop it; any live TC does', async () => {
    const s = await promotionSchool(h, { modules: ['EXAMS', 'FEES'] });
    const [first, second] = s.students.ten;
    const owner = api(s.tokens.owner);
    const testimonial = (await owner.post('/documents/templates', { presetKey: 'testimonial-bn' }))
      .body as DocumentTemplateDetail;
    // Given while still ACTIVE, before the run made them a graduate.
    await owner
      .post('/documents/testimonials', {
        studentId: first!.id,
        templateId: testimonial.id,
        board: {
          exam: 'মাধ্যমিক স্কুল সার্টিফিকেট (এসএসসি)',
          board: 'ঢাকা',
          roll: '100002',
          registrationNo: '20100002',
          session: '২০২৪-২০২৫',
          year: s.year,
          gpa: '৪.৫০',
        },
        conduct: 'ভালো',
      })
      .expect(201);
    const ten = await applied(s, 10);
    expect((await previewOk(s, ten.id)).blocked).toEqual([]);
    // A TC to the other graduate since.
    const tc = (await owner.post('/documents/templates', { presetKey: 'tc-bn' }).expect(201))
      .body as DocumentTemplateDetail;
    await owner
      .post('/documents/tc', {
        studentId: second!.id,
        templateId: tc.id,
        conduct: 'সন্তোষজনক',
        lastClass: 'দশম শ্রেণি',
        expectedBalancePaisa: 0,
      })
      .expect(201);
    const p = await previewOk(s, ten.id);
    expect(p.canUndo).toBe(false);
    expect(Object.fromEntries(p.blocked.map((b) => [b.student.id, b.reasons]))).toEqual({
      [second!.id]: ['DOCUMENT_ISSUED'],
    });
  });

  it('an applied run with pending rows from a refresh: the applied part goes back, the rest stays', async () => {
    const s = await promotionSchool(h);
    const [moved, kept] = s.students.seven;
    // One of class 7 already has a place in the new year: the apply leaves it alone.
    const own = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.enrolment.create({
        data: {
          tenantId: s.tenantId,
          studentId: kept!.id,
          academicYearId: s.nextYear,
          classLevelId: s.classes[8],
          sectionId: s.sections.nextYear[8].kha,
          roll: 40,
        },
      }),
    );
    const seven = await applied(s, 7);
    expect((await run(s, seven.id)).rows.map((r) => r.applyOutcome).sort()).toEqual([
      'ALREADY_ENROLLED',
      'ENROLLED',
    ]);
    // A late admission to class 7 of this year, picked up by a refresh: pending.
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      const st = await tx.student.create({
        data: {
          tenantId: s.tenantId,
          studentCode: `LATE-${randomUUID().slice(0, 8)}`,
          nameBn: 'দেরি',
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId: s.tenantId,
          studentId: st.id,
          academicYearId: s.thisYear,
          classLevelId: s.classes[7],
          sectionId: s.sections.thisYear[7].ka,
          roll: 3,
        },
      });
    });
    await api(s.tokens.admin).post(`/promotions/${seven.id}/refresh`).expect(200);
    const p = await previewOk(s, seven.id);
    expect(p).toMatchObject({
      status: 'APPLIED',
      canUndo: true,
      counts: { enrolments: 1, leavers: 0, untouched: 1, pending: 1 },
    });
    const done = (
      await undo(s, seven.id, { version: p.version, confirm: newYearName(s) }).expect(200)
    ).body as PromotionRunDetail;
    expect(done.status).toBe('DRAFT');
    expect(done.rows).toHaveLength(3);
    expect(done.rows.every((r) => r.appliedAt === null && !r.toEnrolmentId)).toBe(true);
    // The enrolment the run made is gone; the one it found is kept.
    const left = await nextYearEnrolments(s);
    expect(left).toEqual([{ id: own.id, studentId: kept!.id }]);
    expect(left.some((e) => e.studentId === moved!.id)).toBe(false);
  });

  it('600 students undo in one transaction (< 15 s)', async () => {
    const s = await promotionSchool(h, { modules: [] });
    await withTenant(
      h.prisma,
      s.tenantId,
      async (tx) => {
        const ids = Array.from({ length: 600 }, () => randomUUID());
        await tx.student.createMany({
          data: ids.map((id, i) => ({
            id,
            tenantId: s.tenantId,
            studentCode: `BIG-${i}-${id.slice(0, 6)}`,
            nameBn: `ছাত্র ${i}`,
          })),
        });
        await tx.enrolment.createMany({
          data: ids.map((studentId, i) => ({
            tenantId: s.tenantId,
            studentId,
            academicYearId: s.thisYear,
            classLevelId: s.classes[8],
            sectionId: s.sections.thisYear[8].ka,
            roll: i + 1,
          })),
        });
      },
      { timeout: 60_000 },
    );
    const eight = await applied(s, 8);
    expect(await nextYearEnrolments(s)).toHaveLength(600);
    const started = Date.now();
    const p = await previewOk(s, eight.id);
    expect(p).toMatchObject({ canUndo: true, counts: { enrolments: 600 } });
    await undo(s, eight.id, { version: p.version, confirm: newYearName(s) }).expect(200);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(await nextYearEnrolments(s)).toEqual([]);
  }, 90_000);

  it("another institute's run is not found; a draft is not applied", async () => {
    const s = await promotionSchool(h);
    const other = await promotionSchool(h);
    const six = await applied(s, 6);
    await preview(other, six.id).expect(404);
    await undo(other, six.id, { version: 'x', confirm: newYearName(s) }).expect(404);
    await preview(s, randomUUID()).expect(404);

    const draft = await createRun(s, 7);
    const p = await previewOk(s, draft.id);
    expect(p).toMatchObject({
      status: 'DRAFT',
      canUndo: false,
      counts: { enrolments: 0, leavers: 0, untouched: 0, pending: 2 },
    });
    const res = await undo(s, draft.id, { version: p.version, confirm: newYearName(s) }).expect(
      422,
    );
    expect(res.body.code).toBe('NOT_APPLIED');
    // The body is checked: an empty name is a 400.
    await undo(s, six.id, { version: 'x', confirm: ' ' }).expect(400);
  });
});
