import type { TenantTx } from '@jantrik/db';
import {
  dateFromDb,
  dateToDb,
  formatDocumentSerial,
  type DocumentEnrolment,
  type DocumentStudentStatus,
  type IsoDate,
  type TcLastEnrolment,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';

// What the transfer certificate and the testimonial share (sprint 1 P9b): the student's row lock,
// their last enrolment, and the live documents of a kind.

export interface LockedStudent {
  id: string;
  status: DocumentStudentStatus;
  leftOn: IsoDate | null;
  leaveReason: string | null;
}

/**
 * The student's row, locked until the transaction ends, so two issues for one student take turns
 * (and an ID card issue waits for a TC that makes the student leave). FOR NO KEY UPDATE, not FOR
 * UPDATE: a fee payment holding the fee locks inserts rows that point at the student (a FOR KEY
 * SHARE check), which FOR UPDATE would block while the TC waits for those fee locks: a deadlock.
 * 404 for an unknown student, 409 DEACTIVATED for a deactivated one.
 */
export async function lockStudent(
  tx: TenantTx,
  studentId: string,
  /** Refusing a request still works for a deactivated student (review of #124). */
  opts: { deactivatedOk?: boolean } = {},
): Promise<LockedStudent> {
  const [row] = await tx.$queryRaw<
    {
      id: string;
      status: string;
      left_on: Date | null;
      leave_reason: string | null;
      deleted: boolean;
    }[]
  >`
    SELECT id, status::text AS status, left_on, leave_reason, deleted_at IS NOT NULL AS deleted
      FROM public.students WHERE id = ${studentId}::uuid FOR NO KEY UPDATE`;
  if (!row) throw apiError(404, 'NOT_FOUND', 'No such student');
  if (row.deleted && !opts.deactivatedOk) {
    throw apiError(409, 'DEACTIVATED', 'The student was deactivated');
  }
  return {
    id: row.id,
    status: row.status as DocumentStudentStatus,
    leftOn: row.left_on ? dateFromDb(row.left_on) : null,
    leaveReason: row.leave_reason,
  };
}

/**
 * The student's last enrolment, in both the TC's and the data's shapes: the latest one whose year
 * had started by `onOrBefore` (the leaving date, else today), so a promotion already applied into
 * a year that has not begun is not the class they attended (review round 1 of #57, item 3); the
 * latest of all only when no year had started.
 */
export async function lastEnrolment(
  tx: TenantTx,
  studentId: string,
  onOrBefore: IsoDate,
): Promise<{ last: TcLastEnrolment; data: DocumentEnrolment } | null> {
  const latest = (started: boolean) =>
    tx.enrolment.findFirst({
      where: {
        studentId,
        ...(started ? { academicYear: { startDate: { lte: dateToDb(onOrBefore) } } } : {}),
      },
      orderBy: [{ academicYear: { startDate: 'desc' } }, { createdAt: 'desc' }],
      select: {
        academicYearId: true,
        roll: true,
        academicYear: { select: { name: true } },
        classLevel: { select: { nameBn: true, nameEn: true } },
        section: { select: { name: true, shift: { select: { nameBn: true, nameEn: true } } } },
        studyGroup: { select: { nameBn: true, nameEn: true } },
      },
    });
  const e = (await latest(true)) ?? (await latest(false));
  if (!e) return null;
  return {
    last: {
      academicYearId: e.academicYearId,
      year: e.academicYear.name,
      classBn: e.classLevel.nameBn,
      classEn: e.classLevel.nameEn,
      section: e.section?.name ?? null,
      roll: e.roll,
    },
    data: {
      year: e.academicYear.name,
      classBn: e.classLevel.nameBn,
      classEn: e.classLevel.nameEn,
      section: e.section?.name ?? null,
      groupBn: e.studyGroup?.nameBn ?? null,
      groupEn: e.studyGroup?.nameEn ?? null,
      shiftBn: e.section?.shift?.nameBn ?? null,
      shiftEn: e.section?.shift?.nameEn ?? null,
      roll: e.roll,
    },
  };
}

/** The student's live documents of a kind, with their serials and snapshots. */
export async function liveDocuments(tx: TenantTx, studentId: string, kind: 'TC' | 'TESTIMONIAL') {
  const rows = await tx.issuedDocument.findMany({
    where: { studentId, kind, revokedAt: null },
    select: { id: true, serialYear: true, serialNo: true, data: true },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((r) => ({
    id: r.id,
    serial: formatDocumentSerial(kind, r.serialYear, r.serialNo),
    data: r.data,
  }));
}
