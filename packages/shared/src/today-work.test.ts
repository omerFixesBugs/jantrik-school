import { describe, expect, it } from 'vitest';
import { studentBirthdaysQuerySchema } from './api-schema.js';
import { ageTurning, birthdayDays, todayWork, type TodayWorkInput } from './today-work.js';

const everything: TodayWorkInput = {
  roles: ['ADMIN'],
  today: '2027-03-10',
  notTaken: ['s1', 's2'],
  overdue: { paisa: 1_250_000, students: 14 },
  exam: {
    id: 'e1',
    endsOn: '2027-03-05',
    classes: 5,
    publishedClasses: 2,
    sheets: { total: 40, locked: 31 },
  },
  leaveWaiting: 2,
  admissions: { onlineSubmitted: 6, cycleId: 'c1' },
  birthdays: 3,
  sms: { used: 400, cap: 500, held: 0 },
};

describe('todayWork', () => {
  it('an admin sees every row with work, in order, each with its link', () => {
    expect(todayWork(everything)).toEqual([
      { kind: 'attendance', count: 2, href: '/attendance/today#section-s1' },
      {
        kind: 'dues',
        count: 14,
        paisa: 1_250_000,
        href: '/fees/reports',
        reminderHref: '/fees/reminders',
      },
      { kind: 'results', count: 3, ready: false, href: '/exams/e1?tab=results' },
      { kind: 'leave', count: 2, href: '/leave/requests' },
      {
        kind: 'admissions',
        count: 6,
        href: '/admission/applications?status=SUBMITTED&source=ONLINE&cycleId=c1',
      },
      { kind: 'birthdays', count: 3, href: null },
      {
        kind: 'sms',
        count: 0,
        used: 400,
        cap: 500,
        href: '/attendance/settings#settings-sms',
      },
    ]);
    expect(todayWork({ ...everything, roles: ['OWNER'] })).toHaveLength(7);
  });

  it('hides a row with nothing pending, and one not loaded or switched off', () => {
    const none = todayWork({
      roles: ['OWNER'],
      today: '2027-03-10',
      notTaken: [],
      overdue: { paisa: 0, students: 0 },
      exam: null,
      leaveWaiting: 0,
      admissions: { onlineSubmitted: 0, cycleId: null },
      birthdays: 0,
      sms: { used: 0, cap: 500, held: 0 },
    });
    expect(none).toEqual([]);
    expect(todayWork({ roles: ['ADMIN'], today: '2027-03-10' })).toEqual([]);
  });

  it('an accountant sees only the dues, without the reminder link; a teacher nothing', () => {
    expect(todayWork({ ...everything, roles: ['ACCOUNTANT'] })).toEqual([
      {
        kind: 'dues',
        count: 14,
        paisa: 1_250_000,
        href: '/fees/reports',
        reminderHref: null,
      },
    ]);
    // An accountant who is also an admin is an admin.
    expect(todayWork({ ...everything, roles: ['ACCOUNTANT', 'ADMIN'] })).toHaveLength(7);
    expect(todayWork({ ...everything, roles: ['TEACHER'] })).toEqual([]);
    expect(todayWork({ ...everything, roles: ['GUARDIAN'] })).toEqual([]);
  });

  it('the admissions link filters by cycle only when they are all in one', () => {
    const row = todayWork({
      ...everything,
      admissions: { onlineSubmitted: 2, cycleId: null },
    }).find((r) => r.kind === 'admissions');
    expect(row?.href).toBe('/admission/applications?status=SUBMITTED&source=ONLINE');
  });

  describe('results', () => {
    const results = (exam: TodayWorkInput['exam'], today = '2027-03-10') =>
      todayWork({ roles: ['ADMIN'], today, exam }).find((r) => r.kind === 'results');
    const exam = {
      id: 'e1',
      endsOn: '2027-03-20',
      classes: 4,
      publishedClasses: 0,
      sheets: { total: 10, locked: 4 },
    };

    it('hidden while the exam still runs and marks are coming in', () => {
      expect(results(exam)).toBeUndefined();
    });

    it('shown once the exam has ended, not before its last day is over', () => {
      expect(results(exam, '2027-03-20')).toBeUndefined();
      expect(results(exam, '2027-03-21')).toMatchObject({ count: 4, ready: false });
    });

    it('shown as ready once every sheet is locked, even before the end', () => {
      expect(results({ ...exam, sheets: { total: 10, locked: 10 } })).toMatchObject({
        count: 4,
        ready: true,
      });
    });

    it('hidden when every class is published, or the exam has no sheets', () => {
      expect(results({ ...exam, publishedClasses: 4 }, '2027-03-21')).toBeUndefined();
      expect(results({ ...exam, sheets: { total: 0, locked: 0 } })?.ready ?? false).toBe(false);
    });
  });

  describe('SMS running low (TW-1: the daily cap)', () => {
    const sms = (used: number, cap: number, held = 0) =>
      todayWork({ roles: ['ADMIN'], today: '2027-03-10', sms: { used, cap, held } }).find(
        (r) => r.kind === 'sms',
      );

    it('from 80 % of the cap', () => {
      expect(sms(399, 500)).toBeUndefined();
      expect(sms(400, 500)).toMatchObject({ count: 0, used: 400, cap: 500 });
      expect(sms(500, 500)).toBeDefined();
    });

    it('whenever SMS are held back, and never for a cap of zero alone', () => {
      expect(sms(10, 500, 3)).toMatchObject({ count: 3 });
      expect(sms(0, 0)).toBeUndefined();
      expect(sms(0, 0, 2)).toMatchObject({ count: 2 });
    });
  });
});

describe('birthdayDays', () => {
  it('is the day itself', () => {
    expect(birthdayDays('2027-03-10')).toEqual([{ month: 3, day: 10 }]);
    expect(birthdayDays('2027-12-31')).toEqual([{ month: 12, day: 31 }]);
  });

  it('adds 29 February on 28 February of a year without one', () => {
    expect(birthdayDays('2027-02-28')).toEqual([
      { month: 2, day: 28 },
      { month: 2, day: 29 },
    ]);
    expect(birthdayDays('2100-02-28')).toHaveLength(2);
  });

  it('keeps them apart in a leap year', () => {
    expect(birthdayDays('2028-02-28')).toEqual([{ month: 2, day: 28 }]);
    expect(birthdayDays('2028-02-29')).toEqual([{ month: 2, day: 29 }]);
    expect(birthdayDays('2000-02-28')).toHaveLength(1);
  });
});

it('ageTurning: the years between the birth year and the day', () => {
  expect(ageTurning('2015-03-10', '2027-03-10')).toBe(12);
  expect(ageTurning('2016-02-29', '2027-02-28')).toBe(11);
});

it('studentBirthdaysQuerySchema takes a calendar date or nothing', () => {
  expect(studentBirthdaysQuerySchema.parse({})).toEqual({});
  expect(studentBirthdaysQuerySchema.parse({ date: '2027-02-28' })).toEqual({
    date: '2027-02-28',
  });
  expect(studentBirthdaysQuerySchema.safeParse({ date: '2027-02-29' }).success).toBe(false);
  expect(studentBirthdaysQuerySchema.safeParse({ date: '28-02-2027' }).success).toBe(false);
});
