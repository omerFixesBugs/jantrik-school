import { describe, expect, it } from 'vitest';
import {
  staffAttendanceTracked,
  staffDay,
  staffDayState,
  staffMonth,
  STAFF_CELL_CODES,
} from './staff-attendance.js';

const base = {
  timeZone: 'Asia/Dhaka',
  officeStart: '09:00',
  officeEnd: '17:00',
  lateGraceMin: 10,
  earlyGraceMin: 10,
};
// Dhaka is UTC+6: 09:00 local = 03:00Z
const at = (hhmmss: string) => new Date(`2026-10-24T${hhmmss}Z`);

describe('staffDay', () => {
  it('a single punch is an in with no out', () => {
    expect(staffDay({ ...base, punches: [at('03:00:00')] })).toEqual({
      inAt: at('03:00:00'),
      outAt: null,
      lateMinutes: 0,
      earlyMinutes: 0,
    });
  });
  it('takes earliest as in and latest as out, whatever the order', () => {
    const r = staffDay({ ...base, punches: [at('11:00:00'), at('02:55:00'), at('08:00:00')] });
    expect(r.inAt).toEqual(at('02:55:00'));
    expect(r.outAt).toEqual(at('11:00:00'));
  });
  it('out 29 minutes after in is no out; 30 is an out', () => {
    const in_ = at('03:00:00');
    expect(staffDay({ ...base, punches: [in_, at('03:29:00')] }).outAt).toBeNull();
    expect(staffDay({ ...base, punches: [in_, at('03:29:59')] }).outAt).toBeNull();
    expect(staffDay({ ...base, punches: [in_, at('03:30:00')] }).outAt).toEqual(at('03:30:00'));
    expect(staffDay({ ...base, punches: [in_, at('03:20:00')], minGapMin: 15 }).outAt).toEqual(
      at('03:20:00'),
    );
  });
  it('late only strictly after start + grace, at least 1 minute', () => {
    expect(staffDay({ ...base, punches: [at('03:10:00')] }).lateMinutes).toBe(0);
    expect(staffDay({ ...base, punches: [at('03:10:01')] }).lateMinutes).toBe(10);
    expect(staffDay({ ...base, punches: [at('03:11:00')] }).lateMinutes).toBe(11);
    expect(staffDay({ ...base, lateGraceMin: 0, punches: [at('03:00:01')] }).lateMinutes).toBe(1);
  });
  it('early leave only strictly before end - grace', () => {
    const in_ = at('03:00:00');
    expect(staffDay({ ...base, punches: [in_, at('10:50:00')] }).earlyMinutes).toBe(0);
    expect(staffDay({ ...base, punches: [in_, at('10:49:59')] }).earlyMinutes).toBe(10);
    expect(staffDay({ ...base, punches: [in_, at('10:00:00')] }).earlyMinutes).toBe(60);
    expect(
      staffDay({ ...base, earlyGraceMin: 0, punches: [in_, at('10:59:59')] }).earlyMinutes,
    ).toBe(1);
    expect(
      staffDay({ ...base, earlyGraceMin: 0, punches: [in_, at('11:00:00')] }).earlyMinutes,
    ).toBe(0);
  });
  it('no early leave without an out', () => {
    expect(staffDay({ ...base, punches: [at('03:00:00'), at('03:10:00')] }).earlyMinutes).toBe(0);
  });
});

describe('staffAttendanceTracked', () => {
  it('by default everyone with an active staff role except an owner with no other role', () => {
    const tracked = (roles: ('OWNER' | 'ADMIN' | 'TEACHER' | 'STAFF')[]) =>
      staffAttendanceTracked({ tracked: null, activeStaffRoles: roles });
    expect(tracked(['TEACHER'])).toBe(true);
    expect(tracked(['STAFF'])).toBe(true);
    expect(tracked(['OWNER'])).toBe(false);
    expect(tracked(['OWNER', 'TEACHER'])).toBe(true);
    expect(tracked([])).toBe(false);
  });
  it("the person's own switch wins, but never without an active staff role", () => {
    expect(staffAttendanceTracked({ tracked: true, activeStaffRoles: ['OWNER'] })).toBe(true);
    expect(staffAttendanceTracked({ tracked: false, activeStaffRoles: ['TEACHER'] })).toBe(false);
    expect(staffAttendanceTracked({ tracked: true, activeStaffRoles: [] })).toBe(false);
  });
});

describe('staffDayState', () => {
  const day = {
    date: '2026-10-05',
    today: '2026-10-06',
    since: '2026-09-01',
    off: false,
    tracked: true,
    officeEndPassedToday: false,
  };

  it('a past working day on or after since is ABSENT', () => {
    expect(staffDayState(day)).toBe('ABSENT');
    expect(staffDayState({ ...day, since: day.date })).toBe('ABSENT');
  });

  it('today is NOT_YET before office end and ABSENT after it', () => {
    expect(staffDayState({ ...day, date: day.today })).toBe('NOT_YET');
    expect(staffDayState({ ...day, date: day.today, officeEndPassedToday: true })).toBe('ABSENT');
  });

  it('a non-working day is OFF, also before since', () => {
    expect(staffDayState({ ...day, off: true })).toBe('OFF');
    expect(staffDayState({ ...day, off: true, since: day.today })).toBe('OFF');
  });

  it('NONE before since, after today, or when their attendance is not kept', () => {
    expect(staffDayState({ ...day, since: day.today })).toBe('NONE');
    expect(staffDayState({ ...day, date: '2026-10-07' })).toBe('NONE');
    expect(staffDayState({ ...day, tracked: false })).toBe('NONE');
    expect(staffDayState({ ...day, date: day.today, tracked: false })).toBe('NONE');
  });

  it('LEAVE on an approved leave, whether kept or not, even today before office end (SL-12)', () => {
    expect(staffDayState({ ...day, onLeave: true })).toBe('LEAVE');
    expect(staffDayState({ ...day, onLeave: true, tracked: false })).toBe('LEAVE');
    expect(staffDayState({ ...day, onLeave: true, date: day.today })).toBe('LEAVE');
    expect(staffDayState({ ...day, onLeave: true, off: true })).toBe('OFF');
  });
});

describe('staffMonth', () => {
  const days = [
    { date: '2026-10-01', off: false },
    { date: '2026-10-02', off: true },
    { date: '2026-10-03', off: false },
    { date: '2026-10-04', off: false },
    { date: '2026-10-05', off: false },
    { date: '2026-10-06', off: false },
    { date: '2026-10-07', off: false },
  ];
  const row = (
    key: string,
    date: string,
    status: 'PRESENT' | 'ABSENT' | 'LEAVE',
    lateMinutes = 0,
    earlyMinutes = 0,
    source: 'MANUAL' | 'DEVICE' = 'DEVICE',
  ) => ({ key, date, status, lateMinutes, earlyMinutes, source });

  it('builds cells and totals', () => {
    const r = staffMonth({
      month: '2026-10',
      days,
      today: '2026-10-06',
      officeEndPassedToday: false,
      people: [
        { key: 'a', since: '2026-09-01' },
        { key: 'b', since: '2026-10-04' },
      ],
      rows: [
        row('a', '2026-10-01', 'PRESENT'),
        row('a', '2026-10-03', 'PRESENT', 5, 0),
        row('a', '2026-10-04', 'PRESENT', 0, 20),
        row('a', '2026-10-05', 'PRESENT', 7, 3),
        row('b', '2026-10-05', 'LEAVE'),
        row('b', '2026-10-04', 'ABSENT'),
      ],
    });
    expect(r).toHaveLength(2);
    expect(r[0]!.key).toBe('a');
    expect(r[0]!.cells).toEqual(['PRESENT', 'OFF', 'LATE', 'EARLY', 'LATE_EARLY', 'NONE', 'NONE']);
    expect(r[0]!.totals).toEqual({
      present: 4,
      late: 2,
      early: 2,
      absent: 0,
      leave: 0,
      lateMinutes: 12,
      earlyMinutes: 23,
    });
    expect(r[1]!.cells).toEqual(['NONE', 'OFF', 'NONE', 'ABSENT', 'LEAVE', 'NONE', 'NONE']);
    expect(r[1]!.totals).toMatchObject({ present: 0, absent: 1, leave: 1 });
  });

  it('marks a past day without a row ABSENT, and today once office has ended', () => {
    const input = {
      month: '2026-10',
      days,
      today: '2026-10-06',
      people: [{ key: 'a', since: '2026-09-01' }],
      rows: [],
    };
    const before = staffMonth({ ...input, officeEndPassedToday: false })[0]!;
    expect(before.cells).toEqual(['ABSENT', 'OFF', 'ABSENT', 'ABSENT', 'ABSENT', 'NONE', 'NONE']);
    const after = staffMonth({ ...input, officeEndPassedToday: true })[0]!;
    expect(after.cells[5]).toBe('ABSENT');
    expect(after.cells[6]).toBe('NONE');
    expect(after.totals.absent).toBe(5);
  });

  it('a row on an off day (someone came in on a weekly off day) shows and counts it', () => {
    const r = staffMonth({
      month: '2026-10',
      days,
      today: '2026-10-06',
      officeEndPassedToday: false,
      people: [{ key: 'a', since: '2026-09-01' }],
      rows: [row('a', '2026-10-01', 'PRESENT'), row('a', '2026-10-02', 'PRESENT', 4, 0)],
    })[0]!;
    // 2026-10-02 is off, but its row wins over OFF; the days without a row are absent as usual.
    expect(r.cells).toEqual(['PRESENT', 'LATE', 'ABSENT', 'ABSENT', 'ABSENT', 'NONE', 'NONE']);
    expect(r.totals).toMatchObject({ present: 2, late: 1, lateMinutes: 4, absent: 3 });
  });

  it('someone whose attendance is not kept (listed for their rows) is never absent', () => {
    const r = staffMonth({
      month: '2026-10',
      days,
      today: '2026-10-06',
      officeEndPassedToday: true,
      people: [{ key: 'owner', since: '2026-09-01', tracked: false }],
      rows: [row('owner', '2026-10-03', 'LEAVE')],
    })[0]!;
    expect(r.cells).toEqual(['NONE', 'OFF', 'LEAVE', 'NONE', 'NONE', 'NONE', 'NONE']);
    expect(r.totals).toMatchObject({ absent: 0, leave: 1 });
  });

  it('an approved leave is LEAVE: never absent, late or early; a day set by hand still wins (SL-12)', () => {
    const r = staffMonth({
      month: '2026-10',
      days,
      today: '2026-10-06',
      officeEndPassedToday: false,
      people: [{ key: 'a', since: '2026-09-01' }],
      rows: [
        // The device: came in late on a leave day, and a day whose punches were all rejected.
        row('a', '2026-10-03', 'PRESENT', 25, 10),
        row('a', '2026-10-04', 'ABSENT'),
        // An admin's entry on a leave day.
        row('a', '2026-10-05', 'PRESENT', 0, 0, 'MANUAL'),
      ],
      leaves: [
        { key: 'a', date: '2026-10-01' },
        { key: 'a', date: '2026-10-02' }, // an off day: stays off
        { key: 'a', date: '2026-10-03' },
        { key: 'a', date: '2026-10-04' },
        { key: 'a', date: '2026-10-05' },
        { key: 'a', date: '2026-10-06' }, // today, before office end
      ],
    })[0]!;
    expect(r.cells).toEqual(['LEAVE', 'OFF', 'LEAVE', 'LEAVE', 'PRESENT', 'LEAVE', 'NONE']);
    expect(r.totals).toEqual({
      present: 1,
      late: 0,
      early: 0,
      absent: 0,
      leave: 4,
      lateMinutes: 0,
      earlyMinutes: 0,
    });
  });

  it('a leave shows for someone whose attendance is not kept', () => {
    const r = staffMonth({
      month: '2026-10',
      days,
      today: '2026-10-06',
      officeEndPassedToday: true,
      people: [{ key: 'owner', since: '2026-09-01', tracked: false }],
      rows: [],
      leaves: [{ key: 'owner', date: '2026-10-05' }],
    })[0]!;
    expect(r.cells).toEqual(['NONE', 'OFF', 'NONE', 'NONE', 'LEAVE', 'NONE', 'NONE']);
    expect(r.totals).toMatchObject({ absent: 0, leave: 1 });
  });

  it('a leave still to come shows but is not counted yet; today is counted', () => {
    const r = staffMonth({
      month: '2026-10',
      days,
      today: '2026-10-04',
      officeEndPassedToday: false,
      people: [{ key: 'a', since: '2026-09-01' }],
      rows: [],
      leaves: [
        { key: 'a', date: '2026-10-04' }, // today
        { key: 'a', date: '2026-10-05' },
        { key: 'a', date: '2026-10-06' },
      ],
    })[0]!;
    expect(r.cells).toEqual(['ABSENT', 'OFF', 'ABSENT', 'LEAVE', 'LEAVE', 'LEAVE', 'NONE']);
    expect(r.totals).toMatchObject({ absent: 2, leave: 1 });
  });

  it('a leave before someone was staff (since) shows but is not counted', () => {
    const r = staffMonth({
      month: '2026-10',
      days,
      today: '2026-10-07',
      officeEndPassedToday: true,
      people: [{ key: 'a', since: '2026-10-04' }],
      rows: [],
      leaves: [
        { key: 'a', date: '2026-10-03' },
        { key: 'a', date: '2026-10-04' },
      ],
    })[0]!;
    expect(r.cells).toEqual(['NONE', 'OFF', 'LEAVE', 'LEAVE', 'ABSENT', 'ABSENT', 'ABSENT']);
    expect(r.totals).toMatchObject({ absent: 3, leave: 1 });
  });

  it('has bn and en cell codes', () => {
    expect(STAFF_CELL_CODES.bn).toEqual({
      PRESENT: 'উ',
      LATE: 'দে',
      EARLY: 'আ',
      LATE_EARLY: 'দেআ',
      ABSENT: 'অ',
      LEAVE: 'ছু',
    });
    expect(STAFF_CELL_CODES.en).toEqual({
      PRESENT: 'P',
      LATE: 'L',
      EARLY: 'E',
      LATE_EARLY: 'LE',
      ABSENT: 'A',
      LEAVE: 'LV',
    });
  });
});
