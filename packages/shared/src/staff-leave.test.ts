import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STAFF_LEAVE_TYPES,
  leaveBalances,
  leaveLastDecisionAt,
  leaveWorkingDates,
  leaveYearBounds,
  leaveYearOf,
  staffLeaveActions,
  staffLeaveDateProblem,
  staffLeaveEligible,
  type StaffLeaveActionInput,
} from './staff-leave.js';
import {
  createStaffLeaveSchema,
  decideStaffLeaveSchema,
  refuseStaffLeaveSchema,
  staffLeaveTypeCreateSchema,
  staffLeaveTypeUpdateSchema,
} from './staff-leave-schema.js';

// Staff leave (build program item 10a, docs/plans/staff-leave.md): the working days of a range,
// the allowance left, who may have leave, the dates allowed and what each person may do.

describe('leaveWorkingDates', () => {
  // 14–20 December 2026: Monday to Sunday; 16 December (Victory Day) a holiday; Friday off.
  const week = { from: '2026-12-14', to: '2026-12-20', weeklyOffDays: [5] };

  it('leaves out weekly off days and holidays', () => {
    expect(
      leaveWorkingDates({
        ...week,
        holidays: [{ startDate: '2026-12-16', endDate: '2026-12-16' }],
      }),
    ).toEqual(['2026-12-14', '2026-12-15', '2026-12-17', '2026-12-19', '2026-12-20']);
  });

  it('a holiday of several days, partly before the range', () => {
    expect(
      leaveWorkingDates({
        ...week,
        holidays: [{ startDate: '2026-12-10', endDate: '2026-12-15' }],
      }),
    ).toEqual(['2026-12-16', '2026-12-17', '2026-12-19', '2026-12-20']);
  });

  it('two weekly off days (Friday and Saturday)', () => {
    expect(leaveWorkingDates({ ...week, weeklyOffDays: [5, 6], holidays: [] })).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-20',
    ]);
  });

  it('a range of off days only has none', () => {
    expect(
      leaveWorkingDates({
        from: '2026-12-18',
        to: '2026-12-19',
        weeklyOffDays: [5, 6],
        holidays: [],
      }),
    ).toEqual([]);
  });

  it('across the year end, and nothing for a range the wrong way round', () => {
    expect(
      leaveWorkingDates({ from: '2026-12-30', to: '2027-01-03', weeklyOffDays: [5], holidays: [] }),
    ).toEqual(['2026-12-30', '2026-12-31', '2027-01-02', '2027-01-03']);
    expect(
      leaveWorkingDates({ from: '2026-12-20', to: '2026-12-14', weeklyOffDays: [], holidays: [] }),
    ).toEqual([]);
  });
});

describe('the leave year (SL-2: the calendar year)', () => {
  it('is the date’s calendar year', () => {
    expect(leaveYearOf('2026-12-31')).toBe(2026);
    expect(leaveYearOf('2027-01-01')).toBe(2027);
    expect(leaveYearBounds(2027)).toEqual({ from: '2027-01-01', to: '2027-12-31' });
  });
});

describe('leaveBalances', () => {
  const types = [
    { id: 'casual', yearlyDays: 10 },
    { id: 'sick', yearlyDays: 14 },
    { id: 'unpaid', yearlyDays: null },
    { id: 'retired', yearlyDays: 5 },
  ];
  const dates = (from: string, n: number) =>
    Array.from({ length: n }, (_, i) => {
      const d = new Date(`${from}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + i);
      return d.toISOString().slice(0, 10);
    });

  it('taken, pending, left and over, by type', () => {
    const b = leaveBalances({
      year: 2026,
      types,
      applications: [
        { typeId: 'casual', status: 'APPROVED', workingDates: dates('2026-03-01', 3) },
        { typeId: 'casual', status: 'PENDING', workingDates: dates('2026-04-01', 2) },
        { typeId: 'casual', status: 'REFUSED', workingDates: dates('2026-05-01', 4) },
        { typeId: 'casual', status: 'CANCELLED', workingDates: dates('2026-06-01', 4) },
        { typeId: 'casual', status: 'WITHDRAWN', workingDates: dates('2026-07-01', 4) },
        { typeId: 'sick', status: 'APPROVED', workingDates: dates('2026-08-01', 15) },
        { typeId: 'unpaid', status: 'APPROVED', workingDates: dates('2026-09-01', 5) },
      ],
    });
    expect(b).toEqual([
      { typeId: 'casual', allowance: 10, taken: 3, pending: 2, left: 7, over: 0 },
      { typeId: 'sick', allowance: 14, taken: 15, pending: 0, left: 0, over: 1 },
      { typeId: 'unpaid', allowance: null, taken: 5, pending: 0, left: null, over: 0 },
      { typeId: 'retired', allowance: 5, taken: 0, pending: 0, left: 5, over: 0 },
    ]);
  });

  it('a leave across 31 December counts each day in its own year', () => {
    const app = {
      typeId: 'casual',
      status: 'APPROVED' as const,
      workingDates: ['2026-12-30', '2026-12-31', '2027-01-02'],
    };
    expect(leaveBalances({ year: 2026, types, applications: [app] })[0]).toMatchObject({
      taken: 2,
      left: 8,
    });
    expect(leaveBalances({ year: 2027, types, applications: [app] })[0]).toMatchObject({
      taken: 1,
      left: 9,
    });
  });

  it('a zero allowance: every day taken is over', () => {
    const b = leaveBalances({
      year: 2026,
      types: [{ id: 'special', yearlyDays: 0 }],
      applications: [{ typeId: 'special', status: 'APPROVED', workingDates: ['2026-02-02'] }],
    });
    expect(b[0]).toEqual({
      typeId: 'special',
      allowance: 0,
      taken: 1,
      pending: 0,
      left: 0,
      over: 1,
    });
  });

  it('the usual types: casual 10 and sick 14 paid, unpaid without a limit (SL-3)', () => {
    expect(DEFAULT_STAFF_LEAVE_TYPES.map((t) => [t.nameEn, t.yearlyDays, t.paid])).toEqual([
      ['Casual leave', 10, true],
      ['Sick leave', 14, true],
      ['Unpaid leave', null, false],
    ]);
  });
});

describe('staffLeaveEligible (SL-5)', () => {
  it('any active staff role; the owner alone only when tracked', () => {
    expect(staffLeaveEligible({ tracked: null, activeStaffRoles: ['TEACHER'] })).toBe(true);
    expect(staffLeaveEligible({ tracked: false, activeStaffRoles: ['TEACHER'] })).toBe(true);
    expect(staffLeaveEligible({ tracked: null, activeStaffRoles: ['ACCOUNTANT'] })).toBe(true);
    expect(staffLeaveEligible({ tracked: null, activeStaffRoles: ['OWNER'] })).toBe(false);
    expect(staffLeaveEligible({ tracked: false, activeStaffRoles: ['OWNER'] })).toBe(false);
    expect(staffLeaveEligible({ tracked: true, activeStaffRoles: ['OWNER'] })).toBe(true);
    expect(staffLeaveEligible({ tracked: null, activeStaffRoles: ['OWNER', 'TEACHER'] })).toBe(
      true,
    );
    expect(staffLeaveEligible({ tracked: true, activeStaffRoles: [] })).toBe(false);
  });
});

describe('staffLeaveDateProblem (SL-6)', () => {
  const today = '2026-12-08';
  it('accepts the edges', () => {
    expect(staffLeaveDateProblem({ from: today, to: today, today })).toBeNull();
    expect(staffLeaveDateProblem({ from: '2026-09-09', to: '2026-09-09', today })).toBeNull();
    expect(staffLeaveDateProblem({ from: '2027-12-08', to: '2027-12-08', today })).toBeNull();
    // 366 days, from today to today + 365.
    expect(staffLeaveDateProblem({ from: today, to: '2027-12-08', today })).toBeNull();
  });
  it('refuses the wrong order, more than 366 days, too far back and too far ahead', () => {
    expect(staffLeaveDateProblem({ from: '2026-12-10', to: '2026-12-09', today })).toBe(
      'DATE_ORDER',
    );
    expect(staffLeaveDateProblem({ from: '2026-12-08', to: '2027-12-09', today })).toBe('TOO_LONG');
    expect(staffLeaveDateProblem({ from: '2026-09-08', to: '2026-09-10', today })).toBe('TOO_OLD');
    expect(staffLeaveDateProblem({ from: '2027-12-01', to: '2027-12-09', today })).toBe('TOO_FAR');
  });
});

describe('staffLeaveActions', () => {
  const base: StaffLeaveActionInput = {
    application: {
      userId: 'teacher',
      appliedById: 'teacher',
      status: 'PENDING',
      fromDate: '2026-12-14',
      cancelRequestedAt: null,
      cancelDeclinedAt: null,
    },
    me: 'teacher',
    isDecider: false,
    today: '2026-12-08',
  };
  const none = {
    cancel: false,
    requestCancel: false,
    decide: false,
    withdraw: false,
    acceptCancel: false,
    declineCancel: false,
  };

  it('the applicant cancels a pending application; a decider decides it', () => {
    expect(staffLeaveActions(base)).toEqual({ ...none, cancel: true });
    expect(staffLeaveActions({ ...base, me: 'admin', isDecider: true })).toEqual({
      ...none,
      decide: true,
    });
  });

  it('whoever entered it may cancel it too; nobody decides their own (SL-9)', () => {
    const onBehalf = { ...base.application, appliedById: 'admin' };
    expect(
      staffLeaveActions({ ...base, application: onBehalf, me: 'admin', isDecider: true }),
    ).toEqual({ ...none, cancel: true, decide: true });
    const admins = { ...base.application, userId: 'admin', appliedById: 'admin' };
    expect(
      staffLeaveActions({ ...base, application: admins, me: 'admin', isDecider: true }),
    ).toEqual({ ...none, cancel: true });
  });

  it('approved: the applicant asks to cancel before it starts; a decider withdraws it', () => {
    const approved = { ...base.application, status: 'APPROVED' as const };
    expect(staffLeaveActions({ ...base, application: approved })).toEqual({
      ...none,
      requestCancel: true,
    });
    expect(staffLeaveActions({ ...base, application: approved, today: '2026-12-14' })).toEqual(
      none,
    );
    expect(
      staffLeaveActions({ ...base, application: approved, me: 'admin', isDecider: true }),
    ).toEqual({ ...none, withdraw: true });
  });

  it('a cancel request open: answered by a decider (accepted only before the start)', () => {
    const asked = {
      ...base.application,
      status: 'APPROVED' as const,
      cancelRequestedAt: '2026-12-08T04:00:00.000Z',
    };
    expect(staffLeaveActions({ ...base, application: asked })).toEqual(none);
    expect(
      staffLeaveActions({ ...base, application: asked, me: 'admin', isDecider: true }),
    ).toEqual({ ...none, withdraw: true, acceptCancel: true, declineCancel: true });
    expect(
      staffLeaveActions({
        ...base,
        application: asked,
        me: 'admin',
        isDecider: true,
        today: '2026-12-14',
      }),
    ).toEqual({ ...none, withdraw: true, declineCancel: true });
    // Declined: the applicant may ask again.
    const declined = { ...asked, cancelDeclinedAt: '2026-12-08T05:00:00.000Z' };
    expect(staffLeaveActions({ ...base, application: declined })).toEqual({
      ...none,
      requestCancel: true,
    });
  });

  it('refused, cancelled and withdrawn are final', () => {
    for (const status of ['REFUSED', 'CANCELLED', 'WITHDRAWN'] as const) {
      const app = { ...base.application, status };
      expect(staffLeaveActions({ ...base, application: app })).toEqual(none);
      expect(
        staffLeaveActions({ ...base, application: app, me: 'admin', isDecider: true }),
      ).toEqual(none);
    }
  });
});

describe('leaveLastDecisionAt (what the applicant has not seen, SL-13)', () => {
  it('the latest act of someone else', () => {
    expect(
      leaveLastDecisionAt({
        userId: 'teacher',
        decidedAt: '2026-12-08T04:00:00.000Z',
        cancelDeclinedAt: '2026-12-08T06:00:00.000Z',
        closedAt: null,
        closedById: null,
      }),
    ).toBe('2026-12-08T06:00:00.000Z');
    // Their own cancel is not news to them.
    expect(
      leaveLastDecisionAt({
        userId: 'teacher',
        decidedAt: null,
        cancelDeclinedAt: null,
        closedAt: '2026-12-08T06:00:00.000Z',
        closedById: 'teacher',
      }),
    ).toBeNull();
    expect(
      leaveLastDecisionAt({
        userId: 'teacher',
        decidedAt: '2026-12-08T04:00:00.000Z',
        cancelDeclinedAt: null,
        closedAt: '2026-12-09T06:00:00.000Z',
        closedById: 'admin',
      }),
    ).toBe('2026-12-09T06:00:00.000Z');
  });
});

describe('request schemas', () => {
  const id = '0190c3a2-1b2c-7d3e-8f40-123456789abc';
  it('an application: dates, a reason of 3–500 without hidden characters', () => {
    const ok = createStaffLeaveSchema.parse({
      clientRequestId: id.toUpperCase(),
      typeId: id,
      from: '2026-12-14',
      to: '2026-12-15',
      reason: '  পারিবারিক কাজ  ',
    });
    expect(ok).toMatchObject({ clientRequestId: id, reason: 'পারিবারিক কাজ', userId: null });
    expect(() => createStaffLeaveSchema.parse({ ...ok, reason: 'অসুস্থ‮' })).toThrow();
    expect(() => createStaffLeaveSchema.parse({ ...ok, reason: 'ab' })).toThrow();
    expect(() => createStaffLeaveSchema.parse({ ...ok, from: '2026-02-30' })).toThrow();
  });

  it('a refusal needs a note; an approval’s is optional', () => {
    expect(decideStaffLeaveSchema.parse({})).toEqual({ note: null });
    expect(decideStaffLeaveSchema.parse({ note: '  ' })).toEqual({ note: null });
    expect(() => refuseStaffLeaveSchema.parse({ note: '' })).toThrow();
    expect(refuseStaffLeaveSchema.parse({ note: ' পরীক্ষা চলছে ' })).toEqual({
      note: 'পরীক্ষা চলছে',
    });
  });

  it('a type: Bangla digits for the allowance, empty for no limit', () => {
    expect(
      staffLeaveTypeCreateSchema.parse({ nameBn: 'মাতৃত্বকালীন ছুটি', yearlyDays: '১১২' }),
    ).toMatchObject({ nameBn: 'মাতৃত্বকালীন ছুটি', nameEn: null, yearlyDays: 112, paid: true });
    expect(staffLeaveTypeCreateSchema.parse({ nameBn: 'বিশেষ', yearlyDays: '' })).toMatchObject({
      yearlyDays: null,
    });
    expect(() => staffLeaveTypeCreateSchema.parse({ nameBn: 'x', yearlyDays: 367 })).toThrow();
    expect(staffLeaveTypeUpdateSchema.parse({ isActive: false })).toEqual({ isActive: false });
  });
});
