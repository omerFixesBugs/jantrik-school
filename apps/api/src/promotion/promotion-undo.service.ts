import { createHash } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  dateFromDb,
  localDateOf,
  toAsciiDigits,
  type IsoDate,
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
import { FeeUsage } from '../fees/fee-usage.js';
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
  ) {}

  /** What an undo would do now, and every student who stops it. */
  async preview(id: string): Promise<PromotionUndoPreview> {
    return (await this.inspect(id)).preview;
  }

  /**
   * The undo: refused unless the run is APPLIED (422 NOT_APPLIED; 409 RUN_APPLYING while being
   * applied), the new year has not started (422 NOT_A_NEW_YEAR), nothing changed since the
   * preview (409 PREVIEW_CHANGED), no student blocks it (409 UNDO_BLOCKED, listed) and the new
   * year's name was typed again (422 CONFIRM_MISMATCH).
   */
  async undo(id: string, input: { version: string; confirm: string }): Promise<PromotionRunDetail> {
    const tx = this.db.tx;
    const run = await this.promotions.lockRun(id);
    // The two years stay as read (a switch of the current year waits), as for a placement fix.
    await tx.$queryRaw`
      SELECT id FROM academic_years WHERE id = ${run.toYearId}::uuid OR is_current FOR SHARE`;
    if (run.status === 'APPLYING')
      throw apiError(409, 'RUN_APPLYING', 'This run is being applied; wait for it to finish');
    if (run.status !== 'APPLIED')
      throw apiError(422, 'NOT_APPLIED', 'Only an applied run can be undone');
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

    const actorUserId = this.context.requirePrincipal().userId;
    // UNDOING is the one state in which applied rows may change (the restrictive policy); only
    // APPLIED has applied_at (CHECK promotion_runs_applied_at).
    await tx.promotionRun.update({ where: { id }, data: { status: 'UNDOING', appliedAt: null } });

    // Rows first: they point at the enrolments about to go (ON DELETE RESTRICT).
    const reset = await tx.promotionRunStudent.updateMany({
      where: { runId: id, appliedAt: { not: null } },
      data: { appliedAt: null, applyOutcome: null, toEnrolmentId: null },
    });

    const made = rows.filter((r) => r.applyOutcome === 'ENROLLED' && r.toEnrolment);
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
    for (const r of made) {
      const e = r.toEnrolment!;
      await this.audit.record({
        entity: 'enrolment',
        entityId: e.id,
        action: 'DELETE',
        oldValues: {
          studentId: r.studentId,
          academicYearId: run.toYearId,
          classLevelId: e.classLevelId,
          sectionId: e.sectionId,
          studyGroupId: e.studyGroupId,
          roll: e.roll,
        },
        newValues: { reason: 'promotion_undo', promotionRunId: id },
      });
    }

    const leavers = rows.filter((r) => r.applyOutcome === 'LEFT');
    for (const r of leavers) {
      const { count } = await tx.student.updateMany({
        where: { id: r.studentId, status: r.leaveStatus!, deletedAt: null },
        data: { status: 'ACTIVE', leftOn: null, leaveReason: null },
      });
      if (count !== 1)
        throw apiError(409, 'PREVIEW_CHANGED', 'Something changed; check again before undoing');
      await this.audit.record({
        entity: 'student',
        entityId: r.studentId,
        action: 'UPDATE',
        oldValues: {
          status: r.leaveStatus,
          leftOn: r.leftOn ? dateFromDb(r.leftOn) : null,
          leaveReason: r.leaveReason,
        },
        newValues: { status: 'ACTIVE', reason: 'promotion_undo', promotionRunId: id },
      });
    }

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
    await this.audit.record({
      entity: 'promotion_run',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'APPLIED', appliedAt: run.appliedAt?.toISOString() ?? null },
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
    const [current, tenant] = await Promise.all([
      tx.academicYear.findFirst({ where: { isCurrent: true }, select: { startDate: true } }),
      tx.tenant.findFirstOrThrow({ select: { timezone: true } }),
    ]);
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
        new Map<string, IsoDate>(
          leavers.map((r) => [r.studentId, localDateOf(r.appliedAt!, tenant.timezone)]),
        ),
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
    const preview: PromotionUndoPreview = {
      runId: run.id,
      status: run.status,
      toYear: { id: run.toYear.id, name: run.toYear.name },
      yearStarted,
      counts,
      blocked,
      canUndo: run.status === 'APPLIED' && !yearStarted && blocked.length === 0 && rows.length > 0,
      version,
    };
    return { preview, rows };
  }
}

/** The confirmation compares names trimmed, case and digits aside ("২০২৭" = "2027"). */
const sameName = (s: string) => toAsciiDigits(s).trim().toLowerCase();
