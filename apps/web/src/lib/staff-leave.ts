import {
  STAFF_LEAVE_LIMITS,
  type IsoDate,
  type StaffLeaveApplicationView,
  type StaffLeavePreview,
  type StaffLeaveStatus,
  type StaffLeaveSummary,
  type StaffMonthPerson,
} from '@jantrik/shared';
import type { PillTone } from '@/components/kit/pill';
import { NetworkError } from './api/errors';

// Staff leave's screen rules (build program item 10a, docs/staff-leave.md), apart from the
// components so they are tested without a browser.

/** Query keys: all under 'staff-leave', so one invalidation refreshes every leave screen. */
export const leaveKeys = {
  all: ['staff-leave'] as const,
  summary: (tenant: string | undefined) => ['staff-leave', tenant, 'summary'] as const,
  mine: (tenant: string | undefined, year: number | null) =>
    ['staff-leave', tenant, 'me', year] as const,
  types: (tenant: string | undefined) => ['staff-leave', tenant, 'types'] as const,
  people: (tenant: string | undefined) => ['staff-leave', tenant, 'people'] as const,
  list: (tenant: string | undefined, filter: string) =>
    ['staff-leave', tenant, 'list', filter] as const,
  preview: (tenant: string | undefined, query: string) =>
    ['staff-leave', tenant, 'preview', query] as const,
  register: (tenant: string | undefined, year: number | null) =>
    ['staff-leave', tenant, 'register', year] as const,
  person: (tenant: string | undefined, userId: string, year: number | null) =>
    ['staff-leave', tenant, 'person', userId, year] as const,
  overview: (tenant: string | undefined, month: string) =>
    ['staff-leave', tenant, 'overview', month] as const,
};

/**
 * The menu's count (SL-13): for a decider what waits for them plus their own decisions not
 * opened yet; for anyone else the latter.
 */
export function leaveBadgeCount(
  s: Pick<StaffLeaveSummary, 'isDecider' | 'waiting' | 'unseen'> | undefined,
): number {
  if (!s) return 0;
  return (s.isDecider ? s.waiting : 0) + s.unseen;
}

/** A status as a pill's tone (always shown with its word and icon, never colour alone). */
export const LEAVE_STATUS_TONE: Record<StaffLeaveStatus, PillTone> = {
  PENDING: 'info',
  APPROVED: 'success',
  REFUSED: 'destructive',
  CANCELLED: 'neutral',
  WITHDRAWN: 'warning',
};

/** Waiting for a decider: a pending application, or an approved one with an open cancel request. */
export const waitingForDecision = (
  a: Pick<StaffLeaveApplicationView, 'status' | 'cancelRequest'>,
): boolean =>
  a.status === 'PENDING' ||
  (a.status === 'APPROVED' && a.cancelRequest !== null && a.cancelRequest.declined === null);

/** The requests screen's order: what waits first (earliest leave first), then the rest. */
export function orderRequests<
  T extends Pick<StaffLeaveApplicationView, 'status' | 'cancelRequest' | 'from' | 'id'>,
>(list: readonly T[]): { waiting: T[]; rest: T[] } {
  const waiting = list
    .filter(waitingForDecision)
    .sort((a, b) => a.from.localeCompare(b.from) || a.id.localeCompare(b.id));
  const rest = list.filter((a) => !waitingForDecision(a));
  return { waiting, rest };
}

export interface LeaveForm {
  typeId: string;
  from: IsoDate | '';
  to: IsoDate | '';
  reason: string;
  /** Someone else (an owner or admin entering a paper application), or null for oneself. */
  userId: string | null;
}

export type LeaveFormProblem = 'person' | 'type' | 'from' | 'to' | 'order' | 'reason';

/** What still keeps the form from being sent (checked again by the API), or null. */
export function leaveFormProblem(
  form: LeaveForm,
  opts: { onBehalf: boolean } = { onBehalf: false },
): LeaveFormProblem | null {
  if (opts.onBehalf && !form.userId) return 'person';
  if (!form.typeId) return 'type';
  if (!form.from) return 'from';
  if (!form.to) return 'to';
  if (form.from > form.to) return 'order';
  // Characters as the API and the database count them (code points, not UTF-16 units).
  const n = [...form.reason.trim()].length;
  if (n < STAFF_LEAVE_LIMITS.reasonMin || n > STAFF_LEAVE_LIMITS.reasonMax) return 'reason';
  return null;
}

/** The request body for POST /staff-leave/applications. */
export const leaveBody = (form: LeaveForm, clientRequestId: string) => ({
  clientRequestId,
  userId: form.userId,
  typeId: form.typeId,
  from: form.from,
  to: form.to,
  reason: form.reason.trim(),
});

/**
 * A save's request id after its answer (SL-17, BZ-15's rule): kept only when no answer came (a
 * lost connection), since the application may be saved already; the form then keeps its fields
 * locked, so sending again sends the same application with the same id and the API answers with
 * the one it made, never a second. Any answer ends the attempt.
 */
export function leaveAttemptAfter(error: unknown, requestId: string): string | null {
  return error instanceof NetworkError ? requestId : null;
}

/** The fields are locked while saving, once saved, and while a save waits for its answer. */
export const leaveFieldsLocked = (s: {
  saving: boolean;
  saved: boolean;
  pendingId: string | null;
}) => s.saving || s.saved || s.pendingId !== null;

/** What the form says about a year's allowance after this application (warns, never blocks). */
export type AllowanceNote =
  | { kind: 'noLimit'; taken: number }
  | { kind: 'within'; left: number }
  | { kind: 'over'; over: number };

/** One note per calendar year the application touches (SL-2, SL-8). */
export function allowanceNotes(p: StaffLeavePreview): { year: number; note: AllowanceNote }[] {
  return p.balances.map(({ year, after }) => ({
    year,
    note:
      after.allowance === null
        ? { kind: 'noLimit', taken: after.taken }
        : after.over > 0
          ? { kind: 'over', over: after.over }
          : { kind: 'within', left: after.left ?? 0 },
  }));
}

/** The month's leave days grouped by leave, for the staff month's side panel. */
export function leavePeriods(
  days: StaffMonthPerson['leaveDays'],
): {
  applicationId: string;
  type: StaffMonthPerson['leaveDays'][number]['type'];
  from: IsoDate;
  to: IsoDate;
  days: number;
}[] {
  const out = new Map<
    string,
    {
      applicationId: string;
      type: StaffMonthPerson['leaveDays'][number]['type'];
      from: IsoDate;
      to: IsoDate;
      days: number;
    }
  >();
  for (const d of days) {
    const found = out.get(d.applicationId);
    if (found) found.days += 1;
    else
      out.set(d.applicationId, {
        applicationId: d.applicationId,
        type: d.type,
        from: d.from,
        to: d.to,
        days: 1,
      });
  }
  return [...out.values()].sort((a, b) => a.from.localeCompare(b.from));
}

/** A type's name in the UI language. */
export const leaveTypeName = (
  t: { nameBn: string; nameEn: string | null },
  locale: 'bn' | 'en',
): string => (locale === 'bn' ? t.nameBn : (t.nameEn ?? t.nameBn));

/** The year asked for in the address (?year=), or null for this one. */
export function yearParam(value: string | null): number | null {
  if (!value || !/^\d{4}$/.test(value)) return null;
  const y = Number(value);
  return y >= 2000 && y <= 2100 ? y : null;
}
