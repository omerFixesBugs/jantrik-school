import { addDays, isoWeekday, type IsoDate } from './dates.js';
import type { StaffRole } from './staff.js';

/**
 * Staff leave (build program item 10a, docs/staff-leave.md; decisions SL-1 to SL-21): the working
 * days of a range, each type's allowance left, who may have leave, the dates allowed and what each
 * person may do with an application. Pure; the API, the screens and the tests share it.
 */

export const STAFF_LEAVE_STATUSES = [
  'PENDING',
  'APPROVED',
  'REFUSED',
  'CANCELLED',
  'WITHDRAWN',
] as const;
export type StaffLeaveStatus = (typeof STAFF_LEAVE_STATUSES)[number];

export const STAFF_LEAVE_LIMITS = {
  /** A type's name, either language. */
  typeName: 40,
  /** A type's yearly allowance in working days. */
  yearlyDaysMax: 366,
  sortOrderMax: 999,
  /** An application's reason. */
  reasonMin: 3,
  reasonMax: 500,
  /** A refusal's note, a withdrawal's reason, a declined cancel request's note (required). */
  noteMin: 3,
  /** Every note and reason. */
  noteMax: 500,
  /** Calendar days in one application (from and to included). */
  maxSpanDays: 366,
  /** How far back `from` may be, and how far ahead `to` (SL-6). */
  backDays: 90,
  aheadDays: 365,
} as const;

/** "Add the usual types" (SL-3, verify): the Bangladesh Labour Act's casual and sick leave. */
export const DEFAULT_STAFF_LEAVE_TYPES = [
  {
    nameBn: 'নৈমিত্তিক ছুটি',
    nameEn: 'Casual leave',
    yearlyDays: 10,
    paid: true,
    sortOrder: 1,
  },
  {
    nameBn: 'অসুস্থতাজনিত ছুটি',
    nameEn: 'Sick leave',
    yearlyDays: 14,
    paid: true,
    sortOrder: 2,
  },
  {
    nameBn: 'বিনা বেতনে ছুটি',
    nameEn: 'Unpaid leave',
    yearlyDays: null,
    paid: false,
    sortOrder: 3,
  },
] as const satisfies readonly {
  nameBn: string;
  nameEn: string;
  yearlyDays: number | null;
  paid: boolean;
  sortOrder: number;
}[];

/**
 * The working dates from `from` to `to` (both included): neither a weekly off day (ISO weekday,
 * Monday 1 … Sunday 7) nor inside a holiday. The attendance calendar as it is now (SL-6).
 */
export function leaveWorkingDates(input: {
  from: IsoDate;
  to: IsoDate;
  weeklyOffDays: readonly number[];
  holidays: readonly { startDate: IsoDate; endDate: IsoDate }[];
}): IsoDate[] {
  const out: IsoDate[] = [];
  for (let d = input.from; d <= input.to; d = addDays(d, 1)) {
    if (input.weeklyOffDays.includes(isoWeekday(d))) continue;
    if (input.holidays.some((h) => h.startDate <= d && h.endDate >= d)) continue;
    out.push(d);
  }
  return out;
}

/** The leave year is the calendar year (SL-2). */
export const leaveYearOf = (date: IsoDate): number => Number(date.slice(0, 4));
export const leaveYearBounds = (year: number): { from: IsoDate; to: IsoDate } => ({
  from: `${year}-01-01`,
  to: `${year}-12-31`,
});

export interface LeaveBalance {
  typeId: string;
  /** Working days a year; null: no limit. */
  allowance: number | null;
  /** Approved working days in the year. */
  taken: number;
  /** Working days still waiting for a decision. */
  pending: number;
  /** allowance − taken, never below 0; null without a limit. */
  left: number | null;
  /** How many days taken past the allowance (it warns, never blocks: SL-8). */
  over: number;
}

/**
 * Each type's year: approved days taken and pending days, counted only on the year's own dates
 * (a leave across 31 December counts in both years). Refused, cancelled and withdrawn
 * applications count nowhere. One entry per type, in the order given (retired ones too).
 */
export function leaveBalances(input: {
  year: number;
  types: readonly { id: string; yearlyDays: number | null }[];
  applications: readonly {
    typeId: string;
    status: StaffLeaveStatus;
    workingDates: readonly IsoDate[];
  }[];
}): LeaveBalance[] {
  const prefix = `${input.year}-`;
  return input.types.map((type) => {
    let taken = 0;
    let pending = 0;
    for (const a of input.applications) {
      if (a.typeId !== type.id) continue;
      const n = a.workingDates.filter((d) => d.startsWith(prefix)).length;
      if (a.status === 'APPROVED') taken += n;
      else if (a.status === 'PENDING') pending += n;
    }
    const allowance = type.yearlyDays;
    return {
      typeId: type.id,
      allowance,
      taken,
      pending,
      left: allowance === null ? null : Math.max(0, allowance - taken),
      over: allowance === null ? 0 : Math.max(0, taken - allowance),
    };
  });
}

/**
 * Who may have leave (SL-5): an active staff role here; someone whose only staff role is OWNER
 * only when their attendance is switched on (`staff_profiles.attendance_tracked`).
 */
export function staffLeaveEligible(input: {
  tracked: boolean | null;
  activeStaffRoles: readonly StaffRole[];
}): boolean {
  if (input.activeStaffRoles.length === 0) return false;
  return input.activeStaffRoles.some((r) => r !== 'OWNER') || input.tracked === true;
}

export type StaffLeaveDateProblem = 'DATE_ORDER' | 'TOO_LONG' | 'TOO_OLD' | 'TOO_FAR';

/** Whole days in order, at most 366 of them, from ≥ today − 90, to ≤ today + 365 (SL-6). */
export function staffLeaveDateProblem(input: {
  from: IsoDate;
  to: IsoDate;
  today: IsoDate;
}): StaffLeaveDateProblem | null {
  const { from, to, today } = input;
  if (from > to) return 'DATE_ORDER';
  if (to >= addDays(from, STAFF_LEAVE_LIMITS.maxSpanDays)) return 'TOO_LONG';
  if (from < addDays(today, -STAFF_LEAVE_LIMITS.backDays)) return 'TOO_OLD';
  if (to > addDays(today, STAFF_LEAVE_LIMITS.aheadDays)) return 'TOO_FAR';
  return null;
}

export interface StaffLeaveActionInput {
  application: {
    userId: string;
    appliedById: string;
    status: StaffLeaveStatus;
    fromDate: IsoDate;
    cancelRequestedAt: string | null;
    cancelDeclinedAt: string | null;
  };
  /** The person asking. */
  me: string;
  /** OWNER or ADMIN here. */
  isDecider: boolean;
  today: IsoDate;
}

export interface StaffLeaveActions {
  /** Cancel a pending application: its applicant, or whoever entered it. */
  cancel: boolean;
  /** Ask to cancel an approved leave before it starts: its applicant (SL-11). */
  requestCancel: boolean;
  /** Approve or refuse a pending application: a decider, never the applicant (SL-9). */
  decide: boolean;
  /** Withdraw an approved leave, any time, with a reason (SL-10). */
  withdraw: boolean;
  /** Accept an open cancel request: only before the leave starts (SL-11). */
  acceptCancel: boolean;
  /** Decline an open cancel request with a note. */
  declineCancel: boolean;
}

/** A cancel request that waits for an answer. */
export const cancelRequestOpen = (a: {
  status: StaffLeaveStatus;
  cancelRequestedAt: string | null;
  cancelDeclinedAt: string | null;
}): boolean => a.status === 'APPROVED' && a.cancelRequestedAt !== null && !a.cancelDeclinedAt;

/** What the asking person may do with an application now (the API checks the same). */
export function staffLeaveActions(input: StaffLeaveActionInput): StaffLeaveActions {
  const { application: a, me, isDecider, today } = input;
  const mine = a.userId === me;
  const decider = isDecider && !mine;
  const started = today >= a.fromDate;
  const open = cancelRequestOpen(a);
  return {
    cancel: a.status === 'PENDING' && (mine || a.appliedById === me),
    requestCancel: a.status === 'APPROVED' && mine && !started && !open,
    decide: a.status === 'PENDING' && decider,
    withdraw: a.status === 'APPROVED' && decider,
    acceptCancel: open && decider && !started,
    declineCancel: open && decider,
  };
}

/**
 * When someone other than the applicant last acted on the application (a decision, a declined
 * cancel request, a withdrawal or an accepted cancel request), or null: what the applicant has not
 * seen yet when it is after their `decision_seen_at` (SL-13).
 */
export function leaveLastDecisionAt(a: {
  userId: string;
  decidedAt: string | null;
  cancelDeclinedAt: string | null;
  closedAt: string | null;
  closedById: string | null;
}): string | null {
  const times = [
    a.decidedAt,
    a.cancelDeclinedAt,
    a.closedAt && a.closedById !== a.userId ? a.closedAt : null,
  ].filter((t): t is string => t !== null);
  if (times.length === 0) return null;
  return times.reduce((x, y) => (new Date(y) > new Date(x) ? y : x));
}
