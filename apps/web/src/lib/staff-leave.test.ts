import { describe, expect, it } from 'vitest';
import type { StaffLeaveApplicationView, StaffLeavePreview } from '@jantrik/shared';
import { ApiError, NetworkError } from './api/errors';
import {
  allowanceNotes,
  leaveAttemptAfter,
  leaveBadgeCount,
  leaveBody,
  leaveFieldsLocked,
  leaveFormProblem,
  leavePeriods,
  leaveTypeName,
  orderRequests,
  waitingForDecision,
  yearParam,
  type LeaveForm,
} from './staff-leave';

const form: LeaveForm = {
  typeId: 'casual',
  from: '2026-12-09',
  to: '2026-12-14',
  reason: 'পারিবারিক অনুষ্ঠান',
  userId: null,
};

describe('the apply form', () => {
  it('needs a type, both days in order and a reason of 3 to 500 characters', () => {
    expect(leaveFormProblem(form)).toBeNull();
    expect(leaveFormProblem({ ...form, typeId: '' })).toBe('type');
    expect(leaveFormProblem({ ...form, from: '' })).toBe('from');
    expect(leaveFormProblem({ ...form, to: '' })).toBe('to');
    expect(leaveFormProblem({ ...form, from: '2026-12-15' })).toBe('order');
    // Two characters once trimmed (ন and its vowel sign).
    expect(leaveFormProblem({ ...form, reason: ' না ' })).toBe('reason');
    // Characters as the API counts them: a Bangla conjunct is several code points.
    expect(leaveFormProblem({ ...form, reason: 'জ্বর' })).toBeNull();
    expect(leaveFormProblem({ ...form, reason: 'ক'.repeat(501) })).toBe('reason');
    expect(leaveFormProblem({ ...form, from: '2026-12-14' })).toBeNull();
  });

  it('on behalf, the person comes first; the body sends the trimmed reason', () => {
    expect(leaveFormProblem(form, { onBehalf: true })).toBe('person');
    expect(leaveFormProblem({ ...form, userId: 'u1' }, { onBehalf: true })).toBeNull();
    expect(leaveBody({ ...form, reason: '  জ্বর হয়েছে  ', userId: 'u1' }, 'req-1')).toEqual({
      clientRequestId: 'req-1',
      userId: 'u1',
      typeId: 'casual',
      from: '2026-12-09',
      to: '2026-12-14',
      reason: 'জ্বর হয়েছে',
    });
  });
});

describe('the save attempt (SL-17)', () => {
  it('keeps the request id only when no answer came, and the fields stay locked meanwhile', () => {
    expect(leaveAttemptAfter(new NetworkError(), 'req-1')).toBe('req-1');
    expect(leaveAttemptAfter(new ApiError(409, 'OVERLAP', 'x'), 'req-1')).toBeNull();
    expect(leaveFieldsLocked({ saving: false, saved: false, pendingId: 'req-1' })).toBe(true);
    expect(leaveFieldsLocked({ saving: true, saved: false, pendingId: null })).toBe(true);
    expect(leaveFieldsLocked({ saving: false, saved: true, pendingId: null })).toBe(true);
    expect(leaveFieldsLocked({ saving: false, saved: false, pendingId: null })).toBe(false);
  });
});

describe('the allowance note (SL-8)', () => {
  const balance = (allowance: number | null, taken: number) => ({
    typeId: 't',
    allowance,
    taken,
    pending: 0,
    left: allowance === null ? null : Math.max(0, allowance - taken),
    over: allowance === null ? 0 : Math.max(0, taken - allowance),
  });
  const preview = (b: StaffLeavePreview['balances']): StaffLeavePreview => ({
    problem: null,
    workingDays: 5,
    byYear: [],
    balances: b,
    overlap: null,
  });
  it('what is left after it, how far over, or what was taken without a limit; per year', () => {
    expect(
      allowanceNotes(
        preview([
          { year: 2026, before: balance(10, 3), after: balance(10, 8) },
          { year: 2027, before: balance(10, 9), after: balance(10, 12) },
        ]),
      ),
    ).toEqual([
      { year: 2026, note: { kind: 'within', left: 2 } },
      { year: 2027, note: { kind: 'over', over: 2 } },
    ]);
    expect(
      allowanceNotes(preview([{ year: 2026, before: balance(null, 4), after: balance(null, 9) }])),
    ).toEqual([{ year: 2026, note: { kind: 'noLimit', taken: 9 } }]);
  });
});

describe('the menu count (SL-13)', () => {
  it('deciders: what waits and their own new decisions; others: their new decisions', () => {
    expect(leaveBadgeCount(undefined)).toBe(0);
    expect(leaveBadgeCount({ isDecider: true, waiting: 3, unseen: 1 })).toBe(4);
    expect(leaveBadgeCount({ isDecider: false, waiting: 3, unseen: 1 })).toBe(1);
  });
});

describe('the requests screen', () => {
  const app = (
    id: string,
    status: StaffLeaveApplicationView['status'],
    from: string,
    cancelRequest: StaffLeaveApplicationView['cancelRequest'] = null,
  ) => ({ id, status, from, cancelRequest });
  it('what waits first, earliest leave first: pending ones and open cancel requests', () => {
    const open = { at: 'x', reason: null, declined: null };
    const declined = {
      at: 'x',
      reason: null,
      declined: { at: 'y', by: { id: 'a', name: 'A', nameBn: null }, note: 'না' },
    };
    const list = [
      app('a', 'APPROVED', '2026-12-01'),
      app('b', 'PENDING', '2026-12-20'),
      app('c', 'APPROVED', '2026-12-10', open),
      app('d', 'APPROVED', '2026-12-05', declined),
      app('e', 'REFUSED', '2026-12-02'),
    ];
    expect(waitingForDecision(list[2]!)).toBe(true);
    expect(waitingForDecision(list[3]!)).toBe(false);
    const { waiting, rest } = orderRequests(list);
    expect(waiting.map((a) => a.id)).toEqual(['c', 'b']);
    expect(rest.map((a) => a.id)).toEqual(['a', 'd', 'e']);
  });
});

describe('the staff month’s leave panel', () => {
  it('groups the month’s leave days by leave, earliest first', () => {
    const type = { id: 't', nameBn: 'অসুস্থতাজনিত ছুটি', nameEn: 'Sick leave' };
    const day = (date: string, applicationId: string, from: string, to: string) => ({
      date,
      applicationId,
      type,
      from,
      to,
    });
    expect(
      leavePeriods([
        day('2026-12-20', 'b', '2026-12-20', '2026-12-20'),
        day('2026-12-01', 'a', '2026-11-29', '2026-12-03'),
        day('2026-12-02', 'a', '2026-11-29', '2026-12-03'),
      ]),
    ).toEqual([
      { applicationId: 'a', type, from: '2026-11-29', to: '2026-12-03', days: 2 },
      { applicationId: 'b', type, from: '2026-12-20', to: '2026-12-20', days: 1 },
    ]);
  });
});

describe('small helpers', () => {
  it('a type’s name in the language, the English falling back to the Bangla', () => {
    expect(leaveTypeName({ nameBn: 'ছুটি', nameEn: 'Leave' }, 'bn')).toBe('ছুটি');
    expect(leaveTypeName({ nameBn: 'ছুটি', nameEn: 'Leave' }, 'en')).toBe('Leave');
    expect(leaveTypeName({ nameBn: 'ছুটি', nameEn: null }, 'en')).toBe('ছুটি');
  });
  it('a year from the address, or null', () => {
    expect(yearParam('2026')).toBe(2026);
    expect(yearParam(null)).toBeNull();
    expect(yearParam('26')).toBeNull();
    expect(yearParam('1999')).toBeNull();
  });
});
