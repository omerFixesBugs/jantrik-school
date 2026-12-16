import { createHash } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  dateFromDb,
  toAsciiDigits,
  type PromotionRunDetail,
  type PromotionUndoPreview,
  type UndoBlocker,
} from '@jantrik/shared';
import { AttendanceUsage } from '../attendance/attendance-usage.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { DocumentUsage } from '../documents/document-usage.js';
import { ExamUsage } from '../exams/setup/exam-usage.js';
import { SubjectChoicesCopier } from '../exams/setup/subject-choices-copier.js';
import { FeeUsage } from '../fees/fee-usage.js';
import { StudentAdminService } from '../students/student-admin.service.js';
import { Db } from '../tenancy/db.service.js';
import { PromotionService } from './promotion.service.js';

/**
 * Undoing a whole applied run (workload item e, docs/promotion.md → Undoing a run): only while
 * the new year has not started (PU-1) and nothing in it depends on the run yet, checked for every
 * student (any blocker stops the whole undo). One transaction, so it is all or nothing: the run
 * goes UNDOING (the one state in which applied rows may change), its applied rows back to
 * pending, the enrolments it made are deleted (their rolls and subject choices with them), the
 * students it marked as leaving are ACTIVE again, and the run is DRAFT, ready to be fixed and
 * applied again. OWNER only (the controller). Every step is audited.
 */
@Injectable()
export class PromotionUndoService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly promotions: PromotionService,
    private readonly attendance: AttendanceUsage,
    private readonly exams: ExamUsage,
    private readonly fees: FeeUsage,
    private readonly documents: DocumentUsage,
    private readonly students: StudentAdminService,
    private readonly choices: SubjectChoicesCopier,
  ) {}

  /** What an undo would do now, and every student who stops it. */
  async preview(id: string): Promise<PromotionUndoPreview> {
    return (await this.inspect(id)).preview;
  }

  /**
   * The undo: refused unless the run is APPLIED (422 NOT_APPLIED; 409 RUN_APPLYING while being
   * applied, 409 RUN_STOPPED when its apply stopped), the new year has not started (422
   * NOT_A_NEW_YEAR), nothing changed since the preview (409 PREVIEW_CHANGED), no student blocks
   * it (409 UNDO_BLOCKED, listed), the new year's name was typed again (422 CONFIRM_MISMATCH) and
   * the leavers coming back fit under the plan's student limit (422 STUDENT_LIMIT, checked first
   * among these, under the lock).
   */
  async undo(id: string, input: { version: string; confirm: string }): Promise<PromotionRunDetail> {
    const tx = this.db.tx;
    const run = await this.promotions.lockRun(id);
    // The two years stay as read (a switch of the current year waits), as for a placement fix.
    await tx.$queryRaw`
      SELECT id FROM academic_years WHERE id = ${run.toYearId}::uuid OR is_current FOR SHARE`;
    if (run.status === 'APPLYING')
      throw run.lastError
        ? apiError(409, 'RUN_STOPPED', 'The apply stopped; resume it before undoing')
        : apiError(409, 'RUN_APPLYING', 'This run is being applied; wait for it to finish');
    if (run.status !== 'APPLIED')
      throw apiError(422, 'NOT_APPLIED', 'Only an applied run can be undone');
    // Lock what the undo changes before reading it (review M1, S1): the leavers (a TC, a return
    // or a deactivation waits, and is then checked against the undone state) and the enrolments
    // the run made (a placement fix waits, then finds its enrolment gone). The run's rows cannot
    // change while the run is locked.
    const applied = await tx.promotionRunStudent.findMany({
      where: { runId: id, appliedAt: { not: null }, applyOutcome: { in: ['ENROLLED', 'LEFT'] } },
      select: { studentId: true, applyOutcome: true, toEnrolmentId: true },
    });
    const leaverIds = applied.filter((r) => r.applyOutcome === 'LEFT').map((r) => r.studentId);
    const madeIds = applied.flatMap((r) =>
      r.applyOutcome === 'ENROLLED' && r.toEnrolmentId ? [r.toEnrolmentId] : [],
    );
    // The leavers come back: room for them under the plan's student limit, as for a return
    // (review M2). The limit's per-institute lock first, then the students, the order a return
    // takes them in (round 2: the other order could deadlock with a return).
    if (leaverIds.length > 0) {
      await this.students.assertStudentLimit(leaverIds.length);
      await tx.$queryRaw`
        SELECT id FROM students WHERE id = ANY(${leaverIds}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
    }
    if (madeIds.length > 0)
      await tx.$queryRaw`
        SELECT id FROM enrolments WHERE id = ANY(${madeIds}::uuid[]) ORDER BY id FOR UPDATE`;

    const { preview, rows } = await this.inspect(id);
    if (preview.yearStarted)
      throw apiError(422, 'NOT_A_NEW_YEAR', 'The new year has started; fix single students');
    if (preview.version !== input.version)
      throw apiError(409, 'PREVIEW_CHANGED', 'Something changed; check again before undoing');
    if (preview.blocked.length > 0)
      throw apiError(409, 'UNDO_BLOCKED', 'Some students stop the undo', {
        blocked: preview.blocked.map((b) => ({ rowId: b.rowId, reasons: b.reasons })),
      });
    if (sameName(input.confirm) !== sameName(preview.toYear.name))
      throw apiError(422, 'CONFIRM_MISMATCH', "Type the new year's name to confirm", {
        field: 'confirm',
      });
    const leavers = rows.filter((r) => r.applyOutcome === 'LEFT');

    const actorUserId = this.context.requirePrincipal().userId;
    // UNDOING is the one state in which applied rows may change (the restrictive policy); only
    // APPLIED has applied_at (CHECK promotion_runs_applied_at).
    await tx.promotionRun.update({ where: { id }, data: { status: 'UNDOING', appliedAt: null } });

    // Rows first: they point at the enrolments about to go (ON DELETE RESTRICT). Every applied row
    // must open (the policy); a run of leavers only would otherwise end half undone (review S4).
    const reset = await tx.promotionRunStudent.updateMany({
      where: { runId: id, appliedAt: { not: null } },
      data: { appliedAt: null, applyOutcome: null, toEnrolmentId: null },
    });
    if (reset.count !== rows.length)
      throw apiError(409, 'PREVIEW_CHANGED', 'Something changed; check again before undoing');

    const made = rows.filter((r) => r.applyOutcome === 'ENROLLED' && r.toEnrolment);
    // Their subject choices go with them (ON DELETE CASCADE): recorded in each audit row (S2).
    const choices = await this.choices.choicesInYear(
      made.map((r) => r.studentId),
      run.toYearId,
    );
    if (made.length > 0) {
      const { count } = await tx.enrolment.deleteMany({
        where: {
          id: { in: made.map((r) => r.toEnrolment!.id) },
          academicYearId: run.toYearId,
        },
      });
      if (count !== made.length)
        throw apiError(409, 'PREVIEW_CHANGED', 'Something changed; check again before undoing');
    }

    if (leavers.length > 0) {
      // Locked and checked above (status, date, not deleted): one statement for all (S5).
      const { count } = await tx.student.updateMany({
        where: {
          id: { in: leavers.map((r) => r.studentId) },
          status: { not: 'ACTIVE' },
          deletedAt: null,
        },
        data: { status: 'ACTIVE', leftOn: null, leaveReason: null },
      });
      if (count !== leavers.length)
        throw apiError(409, 'PREVIEW_CHANGED', 'Something changed; check again before undoing');
    }

    await this.audit.recordMany([
      ...made.map((r) => {
        const e = r.toEnrolment!;
        return {
          entity: 'enrolment' as const,
          entityId: e.id,
          action: 'DELETE' as const,
          oldValues: {
            studentId: r.studentId,
            academicYearId: run.toYearId,
            classLevelId: e.classLevelId,
            sectionId: e.sectionId,
            studyGroupId: e.studyGroupId,
            roll: e.roll,
            subjectChoices: choices.get(r.studentId) ?? [],
          },
          newValues: { reason: 'promotion_undo', promotionRunId: id },
        };
      }),
      ...leavers.map((r) => ({
        entity: 'student' as const,
        entityId: r.studentId,
        action: 'UPDATE' as const,
        // The student's own values (a reason corrected since the apply is what goes).
        oldValues: {
          status: r.student.status,
          leftOn: r.student.leftOn ? dateFromDb(r.student.leftOn) : null,
          leaveReason: r.student.leaveReason,
        },
        newValues: {
          status: 'ACTIVE',
          leftOn: null,
          leaveReason: null,
          reason: 'promotion_undo',
          promotionRunId: id,
        },
      })),
    ]);

    await tx.promotionRun.update({
      where: { id },
      data: {
        status: 'DRAFT',
        appliedAt: null,
        applyStartedAt: null,
        appliedById: null,
        lastError: null,
        undoneAt: new Date(),
        undoneById: actorUserId,
      },
    });
    // What the first apply did, row by row, is kept here (S3): the rows themselves are pending
    // again.
    await this.audit.record({
      entity: 'promotion_run',
      entityId: id,
      action: 'UPDATE',
      oldValues: {
        status: 'APPLIED',
        appliedAt: run.appliedAt?.toISOString() ?? null,
        applyStartedAt: run.applyStartedAt?.toISOString() ?? null,
        appliedById: run.appliedById,
        rows: rows.map((r) => [
          r.id,
          r.applyOutcome,
          r.toEnrolment?.id ?? null,
          r.appliedAt!.toISOString(),
        ]),
      },
      newValues: {
        status: 'DRAFT',
        step: 'undo',
        rowsReset: reset.count,
        enrolmentsDeleted: made.length,
        leaversRestored: leavers.length,
      },
    });
    return this.promotions.detail(id);
  }

  /** The preview and the applied rows it was built from. */
  private async inspect(id: string) {
    const tx = this.db.tx;
    const run = await tx.promotionRun.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        toYear: { select: { id: true, name: true, startDate: true, isCurrent: true } },
      },
    });
    if (!run) throw new NotFoundException('Promotion run not found');
    const current = await tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { startDate: true },
    });
    const yearStarted =
      run.toYear.isCurrent ||
      (current !== null && run.toYear.startDate.getTime() <= current.startDate.getTime());

    const all = await tx.promotionRunStudent.findMany({
      where: { runId: id },
      select: {
        id: true,
        studentId: true,
        appliedAt: true,
        applyOutcome: true,
        targetClassLevelId: true,
        targetSectionId: true,
        targetStudyGroupId: true,
        leaveStatus: true,
        leftOn: true,
        leaveReason: true,
        updatedAt: true,
        student: {
          select: {
            studentCode: true,
            nameBn: true,
            nameEn: true,
            status: true,
            leftOn: true,
            leaveReason: true,
            deletedAt: true,
          },
        },
        toEnrolment: {
          select: { id: true, classLevelId: true, sectionId: true, studyGroupId: true, roll: true },
        },
      },
      orderBy: { id: 'asc' },
    });
    const rows = all.filter((r) => r.appliedAt !== null);
    const enrolled = rows.filter((r) => r.applyOutcome === 'ENROLLED');
    const leavers = rows.filter((r) => r.applyOutcome === 'LEFT');

    const enrolledIds = enrolled.map((r) => r.studentId);
    const madeIds = enrolled.flatMap((r) => (r.toEnrolment ? [r.toEnrolment.id] : []));
    const [attendance, rosters, dues, documents, laterRuns] = await Promise.all([
      this.attendance.recordsInYearByStudent(enrolledIds, run.toYear.id),
      this.exams.candidatesInYearByStudent(enrolledIds, run.toYear.id),
      this.fees.duesInYearByStudent(enrolledIds, run.toYear.id),
      this.documents.leavingDocumentsSince(
        new Map(leavers.map((r) => [r.studentId, r.appliedAt!])),
      ),
      // A run out of the new year whose row starts from an enrolment this run made: deleting it
      // would break that row (ON DELETE RESTRICT).
      madeIds.length === 0
        ? Promise.resolve([])
        : tx.promotionRunStudent.findMany({
            where: { fromEnrolmentId: { in: madeIds }, runId: { not: id } },
            select: { studentId: true },
          }),
    ]);
    const inLaterRun = new Set(laterRuns.map((r) => r.studentId));

    const blocked: PromotionUndoPreview['blocked'] = [];
    for (const r of rows) {
      const reasons: UndoBlocker[] = [];
      if (r.applyOutcome === 'ENROLLED') {
        const e = r.toEnrolment;
        if (
          !e ||
          e.classLevelId !== r.targetClassLevelId ||
          e.sectionId !== r.targetSectionId ||
          e.studyGroupId !== r.targetStudyGroupId
        )
          reasons.push('ENROLMENT_CHANGED');
        if (attendance.has(r.studentId)) reasons.push('ATTENDANCE');
        if (rosters.has(r.studentId)) reasons.push('EXAM_ROSTER');
        if (dues.has(r.studentId)) reasons.push('FEE_DUES');
        if (inLaterRun.has(r.studentId)) reasons.push('LATER_RUN');
      } else if (r.applyOutcome === 'LEFT') {
        if (documents.has(r.studentId)) reasons.push('DOCUMENT_ISSUED');
        if (
          r.student.deletedAt !== null ||
          r.student.status !== r.leaveStatus ||
          r.student.leftOn?.getTime() !== r.leftOn?.getTime()
        )
          reasons.push('STATUS_CHANGED');
      }
      if (reasons.length > 0)
        blocked.push({
          rowId: r.id,
          student: {
            id: r.studentId,
            studentCode: r.student.studentCode,
            nameBn: r.student.nameBn,
            nameEn: r.student.nameEn,
          },
          reasons,
        });
    }

    const counts = {
      enrolments: enrolled.length,
      leavers: leavers.length,
      untouched: rows.length - enrolled.length - leavers.length,
      pending: all.length - rows.length,
    };
    const version = createHash('sha256')
      .update(
        JSON.stringify([
          run.status,
          yearStarted,
          rows.map((r) => [
            r.id,
            r.applyOutcome,
            r.updatedAt.getTime(),
            r.toEnrolment
              ? [
                  r.toEnrolment.id,
                  r.toEnrolment.classLevelId,
                  r.toEnrolment.sectionId,
                  r.toEnrolment.studyGroupId,
                ]
              : null,
            r.student.status,
            r.student.deletedAt?.getTime() ?? null,
          ]),
          blocked.map((b) => [b.rowId, b.reasons]),
        ]),
      )
      .digest('hex')
      .slice(0, 32);
    // The leavers would be ACTIVE again: past the plan's limit, no undo (review M2). Shown here,
    // checked again under the lock by the undo.
    const limit = leavers.length > 0 ? await this.students.studentLimitState() : null;
    const overLimit =
      limit && limit.active + leavers.length > limit.limit
        ? { ...limit, returning: leavers.length }
        : null;
    const preview: PromotionUndoPreview = {
      runId: run.id,
      status: run.status,
      toYear: { id: run.toYear.id, name: run.toYear.name },
      yearStarted,
      counts,
      blocked,
      overLimit,
      canUndo:
        run.status === 'APPLIED' &&
        !yearStarted &&
        blocked.length === 0 &&
        !overLimit &&
        rows.length > 0,
      version,
    };
    return { preview, rows };
  }
}

/**
 * The confirmation compares names trimmed, case, digits and Unicode composition aside ("২০২৭" =
 * "2027"; a decomposed ড় is the composed one).
 */
const sameName = (s: string) => toAsciiDigits(s.normalize('NFC')).trim().toLowerCase();
