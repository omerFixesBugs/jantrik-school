// Marksheets (sprint 1 P9b, Task 14; S29, P9-O): a report card printed through the institute's
// MARKSHEET template (its header, footer and watermark around the card's own data-driven body),
// and issued through the register with a serial and a QR. No zod here: the web imports these;
// the request schema is in register-schema.ts.

import type { ReportCard, ReportCards } from '../exams-api.js';
import type { DocumentCommon, PrintTemplate } from './api.js';
import type { DocumentData, DocumentImageRef } from './data.js';
import type { SnapshotImages } from './register-api.js';

/** The report card's part a marksheet's header and footer read (the answer's own fields). */
export type MarksheetSource = Pick<ReportCards, 'exam' | 'classLevel' | 'academicYear'> & {
  common: DocumentCommon;
};

/**
 * One report card's values for its header and footer (and an issued marksheet's snapshot): the
 * institute from the print, the student and the class the exam was sat in (the result's, never
 * today's enrolment), the exam. Only what the card itself carries: parents' names only where the
 * answer has them (decision #19), no personal details.
 */
export function marksheetData(
  source: MarksheetSource,
  card: ReportCard,
  photo: DocumentImageRef | null = null,
): DocumentData {
  const { common, exam } = source;
  return {
    institute: common.institute,
    labels: common.labels,
    document: common.document,
    images: { ...common.images, photo },
    student: {
      id: card.student.id,
      code: card.student.studentCode,
      nameBn: card.student.nameBn,
      nameEn: card.student.nameEn,
      fatherNameBn: card.student.fatherNameBn,
      fatherNameEn: card.student.fatherNameEn,
      motherNameBn: card.student.motherNameBn,
      motherNameEn: card.student.motherNameEn,
      dateOfBirth: null,
      bloodGroup: null,
      gender: null,
      religion: null,
      birthRegistrationNo: null,
      presentAddress: null,
      permanentAddress: null,
    },
    enrolment: {
      year: source.academicYear,
      classBn: source.classLevel.nameBn,
      classEn: source.classLevel.nameEn,
      section: card.section.name,
      groupBn: card.studyGroup?.nameBn ?? null,
      groupEn: card.studyGroup?.nameEn ?? null,
      shiftBn: null,
      shiftEn: null,
      roll: card.roll,
    },
    guardian: null,
    exam: {
      nameBn: exam.nameBn,
      nameEn: exam.nameEn,
      startsOn: exam.startsOn,
      endsOn: exam.endsOn,
    },
  };
}

/** One marksheet just issued, to print at once (the issue is its first print). */
export interface MarksheetPaper {
  id: string;
  studentId: string;
  serial: string;
  /** The snapshot with its serial and the code's text; its body is `data.marksheet`. */
  data: DocumentData;
  /** WEB_PUBLIC_URL/v/<code>: what the QR holds (computed, never stored). */
  verifyUrl: string;
  unchanged: SnapshotImages;
}

/** POST /exams/:id/classes/:examClassId/marksheets: what was issued, skipped and replaced. */
export interface MarksheetIssueResult {
  issued: { studentId: string; documentId: string; serial: string }[];
  /** Students who already have a live marksheet of this exam (without `replace`). */
  alreadyIssued: { studentId: string; documentId: string; serial: string }[];
  /** Live marksheets revoked as REPLACED (with `replace`). */
  replaced: { studentId: string; serial: string }[];
  /** Deactivated students: no marksheet. */
  skipped: { studentId: string; why: 'DEACTIVATED' }[];
  /** The template version every paper of this issue prints with. */
  template: PrintTemplate;
  papers: MarksheetPaper[];
}
