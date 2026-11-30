// The values a document's fields read (sprint 1 P8, docs/documents.md). The API builds one per
// student (DocumentDataService) with only the fields the template's kind may show; the print page
// and the designer's preview turn them into text with `resolveText` (fields.ts).

import type { BloodGroup, Gender, Religion } from '../students-values.js';
import type { IsoDate } from '../dates.js';
import type { ReportCard, ReportCards } from '../exams-api.js';
import type { TcDetails } from './tc.js';
import type { TestimonialDetails } from './testimonial.js';

/** A stored image the print page fetches (never a URL): its id and hash. */
export interface DocumentImageRef {
  fileId: string;
  sha256: string;
}

/** The label keys documents use (`label.*`), the institute's own words in both languages. */
export const DOCUMENT_LABEL_KEYS = [
  'class_level',
  'section',
  'roll',
  'student',
  'study_group',
  'academic_year',
  'shift',
] as const;
export type DocumentLabelKey = (typeof DOCUMENT_LABEL_KEYS)[number];

export interface DocumentInstitute {
  nameBn: string | null;
  nameEn: string | null;
  shortName: string | null;
  addressBn: string | null;
  addressEn: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  eiin: string | null;
  headTitleBn: string | null;
  headTitleEn: string | null;
  headNameBn: string | null;
  headNameEn: string | null;
  establishedYear: number | null;
}

export interface DocumentStudent {
  id: string;
  code: string;
  nameBn: string | null;
  nameEn: string | null;
  fatherNameBn: string | null;
  fatherNameEn: string | null;
  motherNameBn: string | null;
  motherNameEn: string | null;
  dateOfBirth: IsoDate | null;
  bloodGroup: BloodGroup | null;
  gender: Gender | null;
  religion: Religion | null;
  birthRegistrationNo: string | null;
  presentAddress: string | null;
  permanentAddress: string | null;
}

/** The student's enrolment in the current academic year; null without one. */
export interface DocumentEnrolment {
  /** The academic year's name. */
  year: string;
  classBn: string;
  classEn: string;
  section: string | null;
  groupBn: string | null;
  groupEn: string | null;
  shiftBn: string | null;
  shiftEn: string | null;
  roll: number | null;
}

export interface DocumentFacts {
  /** Today in the institute's time zone. */
  issueDate: IsoDate;
  /** The current academic year's end (decision P8-L). */
  validUntil: IsoDate | null;
  /** P9 fills these (empty in P8). */
  serial: string | null;
  verifyCode: string | null;
  duplicateMark: string | null;
}

/** The exam an admit card or a marksheet is for (sprint 1 P9b). */
export interface DocumentExam {
  nameBn: string;
  nameEn: string;
  startsOn: IsoDate;
  endsOn: IsoDate;
}

/** Where an admit card's student sits (sprint 1 P9b). */
export interface DocumentSeat {
  room: string;
  number: number;
}

/** One paper of an admit card's routine (the `exam_routine` block). */
export interface DocumentRoutineRow {
  subjectBn: string;
  subjectEn: string;
  date: IsoDate | null;
  /** `HH:MM`, the institute's wall clock. */
  time: string | null;
}

/**
 * An issued marksheet's body (sprint 1 P9b, S29): the published report card exactly as it was at
 * the class's published version, so a reprint shows the issued marks after a republish.
 */
export interface MarksheetSnapshot {
  examClassId: string;
  publishedVersion: number;
  /** What every card of the class shares (the exam, the class, the grading, when published). */
  report: Pick<
    ReportCards,
    'institute' | 'exam' | 'classLevel' | 'publishedVersion' | 'publishedAt' | 'grading'
  >;
  card: ReportCard;
}

export interface DocumentData {
  institute: DocumentInstitute;
  labels: Record<DocumentLabelKey, { bn: string; en: string }>;
  student: DocumentStudent;
  enrolment: DocumentEnrolment | null;
  /** The primary guardian; only the fields the kind may show (P8-M). */
  guardian: { phone: string | null } | null;
  document: DocumentFacts;
  images: {
    photo: DocumentImageRef | null;
    logo: DocumentImageRef | null;
    signature: DocumentImageRef | null;
    seal: DocumentImageRef | null;
  };
  /** A transfer certificate's own details (sprint 1 P9b), in its snapshot only. */
  tc?: TcDetails | null;
  /** A testimonial's board exam details (sprint 1 P9b), in its snapshot only. */
  testimonial?: TestimonialDetails | null;
  /** The exam of an admit card or a marksheet (sprint 1 P9b). */
  exam?: DocumentExam | null;
  /** An admit card's seat; null when the exam has no seat plan for the student. */
  seat?: DocumentSeat | null;
  /** An admit card's routine: the student's own papers. */
  routine?: DocumentRoutineRow[] | null;
  /** An issued marksheet's body (its snapshot only). */
  marksheet?: MarksheetSnapshot | null;
}
