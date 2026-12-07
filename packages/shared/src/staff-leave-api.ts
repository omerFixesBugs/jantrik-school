import type { PersonRef } from './attendance.js';
import type { IsoDate } from './dates.js';
import type {
  LeaveBalance,
  StaffLeaveActions,
  StaffLeaveDateProblem,
  StaffLeaveStatus,
} from './staff-leave.js';
import type { StaffRole } from './staff.js';

// Staff leave's responses (build program item 10a, module CORE). Names come from the staff
// profiles only (decision #5).

export interface StaffLeaveTypeView {
  id: string;
  nameBn: string;
  nameEn: string | null;
  /** Working days a year; null: no limit. */
  yearlyDays: number | null;
  paid: boolean;
  sortOrder: number;
  isActive: boolean;
}

/** A type as named on an application. */
export interface StaffLeaveTypeRef {
  id: string;
  nameBn: string;
  nameEn: string | null;
}

export interface StaffLeaveApplicationView {
  id: string;
  person: PersonRef;
  type: StaffLeaveTypeRef;
  from: IsoDate;
  to: IsoDate;
  /** Working days of the range on the calendar as it is now (SL-6). */
  workingDays: number;
  reason: string;
  status: StaffLeaveStatus;
  /** Who entered it: the person, or an owner or admin for them. */
  appliedBy: PersonRef;
  createdAt: string;
  decidedBy: PersonRef | null;
  decidedAt: string | null;
  decisionNote: string | null;
  cancelRequest: {
    at: string;
    reason: string | null;
    declined: { at: string; by: PersonRef; note: string } | null;
  } | null;
  /** Cancelled or withdrawn: who, when and why. */
  closedBy: PersonRef | null;
  closedAt: string | null;
  closeReason: string | null;
  /** What the person asking may do now. */
  actions: StaffLeaveActions;
  /** For the applicant: a decision they have not opened yet (SL-13). */
  unseen: boolean;
  /** A retried application (the same `clientRequestId`): the one already made. */
  replayed?: boolean;
}

export interface StaffLeaveBalanceView extends LeaveBalance {
  type: StaffLeaveTypeView;
}

/** GET /staff-leave/me: one's own year. */
export interface StaffLeaveMine {
  today: IsoDate;
  year: number;
  /** Whether one may have leave at all (SL-5). */
  eligible: boolean;
  /** OWNER or ADMIN: decides others' applications. */
  isDecider: boolean;
  /** Every type with a balance: active ones, and retired ones with days this year. */
  balances: StaffLeaveBalanceView[];
  applications: StaffLeaveApplicationView[];
}

/** GET /staff-leave/preview */
export interface StaffLeavePreview {
  /** The date problem, if any (the application would be refused). */
  problem: StaffLeaveDateProblem | null;
  workingDays: number;
  /** Working days per calendar year, when the range crosses 31 December. */
  byYear: { year: number; days: number }[];
  /** The type's balance in each of those years before this application, and after it. */
  balances: { year: number; before: LeaveBalance; after: LeaveBalance }[];
  /** A pending or approved application of the person that overlaps (SL-7). */
  overlap: { id: string; from: IsoDate; to: IsoDate; status: StaffLeaveStatus } | null;
}

/** GET /staff-leave/people: who may have leave (OWNER/ADMIN, for a paper application). */
export interface StaffLeavePerson {
  userId: string;
  name: string;
  nameBn: string | null;
  roles: StaffRole[];
}

/** Someone on leave on a day or in a month. */
export interface StaffOnLeave {
  applicationId: string;
  person: PersonRef;
  type: StaffLeaveTypeRef;
  from: IsoDate;
  to: IsoDate;
  /** Working days of the leave inside the period asked about. */
  days: number;
}

/** GET /staff-leave/summary: the menu's count and the dashboard card. */
export interface StaffLeaveSummary {
  today: IsoDate;
  isDecider: boolean;
  /** Deciders: pending applications and open cancel requests of others. */
  waiting: number;
  /** One's own decisions not opened yet. */
  unseen: number;
  /** Deciders: everyone on leave today. */
  onLeaveToday: StaffOnLeave[];
  /** One's own approved or pending leave from today on (the next three). */
  upcoming: {
    id: string;
    type: StaffLeaveTypeRef;
    from: IsoDate;
    to: IsoDate;
    status: StaffLeaveStatus;
  }[];
}

/** GET /staff-leave/register: the institute's year. */
export interface StaffLeaveRegister {
  year: number;
  today: IsoDate;
  types: StaffLeaveTypeView[];
  people: (StaffLeavePerson & {
    /** One per entry of `types`, in order. */
    balances: LeaveBalance[];
    taken: number;
    pending: number;
  })[];
}

/** GET /staff-leave/register/:userId: a person's year. */
export interface StaffLeavePersonYear {
  year: number;
  today: IsoDate;
  person: StaffLeavePerson;
  balances: StaffLeaveBalanceView[];
  applications: StaffLeaveApplicationView[];
}

/** GET /staff-leave/overview: today and the month. */
export interface StaffLeaveOverview {
  today: IsoDate;
  month: string;
  onLeaveToday: StaffOnLeave[];
  inMonth: StaffOnLeave[];
}
