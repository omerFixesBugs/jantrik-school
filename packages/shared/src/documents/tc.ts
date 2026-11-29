// Transfer certificates (sprint 1 P9b, docs/documents.md → Transfer certificates; decisions S25,
// P9-M, P9-N): what a TC records beyond the student's data, the dues rule and the API's answers.
// No zod here: the web imports these; the request schemas are in leaving-schema.ts.

import type { IsoDate } from '../dates.js';
import type { LeaveStatus } from '../promotion.js';
import type { DocumentStudentStatus } from './state.js';

/** What a TC records besides the student's data: the snapshot's `tc`. */
export interface TcDetails {
  /** The day the student left (the institute's calendar date); null for an old leaver without one. */
  leftOn: IsoDate | null;
  leaveStatus: LeaveStatus;
  leaveReason: string | null;
  conduct: string;
  lastClass: string;
  lastExam: string | null;
  remarks: string | null;
  /** What the fees module said the student owed at issue; null without FEES (no claim either way). */
  balancePaisa: number | null;
  /** Why the TC was issued with dues unpaid (S25); null when nothing was owed. */
  duesReason: string | null;
}

/** A reason for issuing with dues unpaid: 10–500 characters (S25, P9-M). */
export const TC_DUES_REASON_MIN = 10;
export const TC_DUES_REASON_MAX = 500;

/** Typed text as the API keeps it: runs of spaces and tabs folded into one, trimmed (lines kept). */
export function foldText(value: string): string {
  return value.replace(/[^\S\n]+/g, ' ').trim();
}

/** Whether a dues reason is enough for this balance, counted as the API counts it. */
export function tcDuesReasonOk(balancePaisa: number | null, reason: string): boolean {
  return !balancePaisa || foldText(reason).length >= TC_DUES_REASON_MIN;
}

/**
 * The dues the person acknowledged on the wizard's dues step against the balance the API shows
 * now (review round 1 of #57, item 2): NONE without FEES, PENDING before the step, OK while they
 * agree, CHANGED once the balance moved (the step must be seen again). The TC sends only what was
 * acknowledged.
 */
export type TcDuesReview = 'NONE' | 'PENDING' | 'OK' | 'CHANGED';

export function tcDuesReview(
  balance: { paisa: number } | null,
  acknowledged: number | undefined,
): TcDuesReview {
  if (!balance) return 'NONE';
  if (acknowledged === undefined) return 'PENDING';
  return acknowledged === balance.paisa ? 'OK' : 'CHANGED';
}

/**
 * What `tc.dues_note` prints, only at a zero balance (P9-M): the paper never claims what is not
 * true, so with dues owed or without FEES it prints nothing.
 */
export const TC_DUES_PAID_NOTE = { bn: 'সকল পাওনা পরিশোধিত।', en: 'All dues paid.' } as const;

/** The leaving statuses as a TC prints them when no reason was typed. */
export const LEAVE_STATUS_WORDS: Record<'bn' | 'en', Record<LeaveStatus, string>> = {
  bn: {
    GRADUATED: 'শিক্ষা সমাপ্ত',
    TRANSFERRED: 'অন্য প্রতিষ্ঠানে বদলি',
    DROPPED_OUT: 'পড়াশোনা বন্ধ',
    INACTIVE: 'নিষ্ক্রিয়',
  },
  en: {
    GRADUATED: 'Completed studies',
    TRANSFERRED: 'Transferred to another institution',
    DROPPED_OUT: 'Discontinued studies',
    INACTIVE: 'Inactive',
  },
};

/** The student's last enrolment (the TC's class at issue and the wizard's "last class"). */
export interface TcLastEnrolment {
  academicYearId: string;
  /** The academic year's name. */
  year: string;
  classBn: string;
  classEn: string;
  section: string | null;
  roll: number | null;
}

/** GET /documents/tc/check?studentId: what the TC wizard needs before it starts. */
export interface TcCheck {
  student: {
    id: string;
    code: string;
    nameBn: string | null;
    nameEn: string | null;
    status: DocumentStudentStatus;
    leftOn: IsoDate | null;
    leaveReason: string | null;
  };
  lastEnrolment: TcLastEnrolment | null;
  /** The exams of the last enrolment's year with the student's published result, in date order. */
  publishedExams: { id: string; nameBn: string; nameEn: string; endsOn: IsoDate }[];
  /** What the student owes today (the fees module's answer); null without FEES. */
  balance: { paisa: number; asOf: IsoDate } | null;
  /** The live TC, when there is one (one live TC per student). */
  liveTc: { id: string; serial: string } | null;
  /**
   * Payments still being checked, shown on the dues step so nobody overrides or takes cash twice:
   * dues an online payment in progress names, bKash/Nagad submissions waiting; null without FEES.
   */
  pending: { onlineDues: number; submissions: number; submissionsPaisa: number } | null;
}
