import type { Role } from './auth.js';
import type { IsoDate } from './dates.js';

/*
 * The office's "Today's work" card on the dashboard (docs/plans/phase1-workload.md, item a):
 * one row per kind of pending work, each from a summary its own module already serves (two are
 * new: the online admissions summary and today's birthdays). Pure, so the rules are unit tested.
 */

/** GET /admission/applications/summary (OWNER/ADMIN): online applications waiting for the office. */
export interface AdmissionApplicationsSummary {
  /** SUBMITTED applications made online (in any cycle: the list the row opens shows them all). */
  onlineSubmitted: number;
  /** The open cycle they are all in, when it is one (the list's link filters by it); else null. */
  cycleId: string | null;
}

/** One student whose birthday falls on the day asked about. */
export interface StudentBirthday {
  id: string;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
  /** The age they turn that day. */
  turns: number;
  /** This year's class and section, when enrolled. */
  enrolment: {
    classLevel: { id: string; nameBn: string; nameEn: string };
    section: { id: string; name: string } | null;
  } | null;
}

/**
 * GET /students/birthdays?date= (OWNER, ADMIN; a TEACHER sees their own sections' students only):
 * ACTIVE students born on that day of the year, in class order.
 */
export interface StudentBirthdays {
  date: IsoDate;
  items: StudentBirthday[];
}

const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/**
 * The birthdays (month, day) that fall on `date`: its own day, and on 28 February of a year
 * without a 29th, the 29 February birthdays too.
 */
export function birthdayDays(date: IsoDate): { month: number; day: number }[] {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const days = [{ month: m, day: d }];
  if (m === 2 && d === 28 && !isLeapYear(y)) days.push({ month: 2, day: 29 });
  return days;
}

/** The age someone born on `dateOfBirth` turns on their birthday in `date`'s year. */
export function ageTurning(dateOfBirth: IsoDate, date: IsoDate): number {
  return Number(date.slice(0, 4)) - Number(dateOfBirth.slice(0, 4));
}

/** "SMS running low" from the daily cap (decision TW-1): at 80 % of the cap, or any held back. */
export const SMS_LOW_PERCENT = 80;

export type TodayWorkRow =
  /** Registers not taken today; `href` opens today's page at the first such section. */
  | { kind: 'attendance'; count: number; href: string }
  /** Students with overdue dues; `reminderHref` only for those who may send reminders. */
  | { kind: 'dues'; count: number; paisa: number; href: string; reminderHref: string | null }
  /** Classes of the current exam not published; `ready` when every sheet is locked. */
  | { kind: 'results'; count: number; ready: boolean; href: string }
  | { kind: 'leave'; count: number; href: string }
  | { kind: 'admissions'; count: number; href: string }
  /** Opens the list of names (no page of its own). */
  | { kind: 'birthdays'; count: number; href: null }
  /** `count`: SMS held back today. */
  | { kind: 'sms'; count: number; used: number; cap: number; href: string };

export type TodayWorkKind = TodayWorkRow['kind'];

/**
 * What the card knows. A field left out (or null) is not loaded, failed, or belongs to a module
 * that is off: its row is hidden, as is a row with nothing pending.
 */
export interface TodayWorkInput {
  roles: readonly Role[];
  today: IsoDate;
  /** Sections without a register today, in the board's order ([] on a day off). */
  notTaken?: readonly string[] | null;
  overdue?: { paisa: number; students: number } | null;
  exam?: {
    id: string;
    endsOn: IsoDate;
    classes: number;
    publishedClasses: number;
    sheets: { total: number; locked: number };
  } | null;
  /** Staff leave applications and cancel requests waiting for a decision. */
  leaveWaiting?: number | null;
  admissions?: AdmissionApplicationsSummary | null;
  birthdays?: number | null;
  sms?: { used: number; cap: number; held: number } | null;
}

/**
 * The card's rows, in the plan's order. OWNER and ADMIN see every row; an ACCOUNTANT (who is
 * neither) only the dues, without the reminder link (reminders are OWNER/ADMIN); anyone else none.
 */
export function todayWork(i: TodayWorkInput): TodayWorkRow[] {
  const admin = i.roles.includes('OWNER') || i.roles.includes('ADMIN');
  const accountant = i.roles.includes('ACCOUNTANT');
  if (!admin && !accountant) return [];
  const rows: TodayWorkRow[] = [];

  if (i.overdue && i.overdue.students > 0) {
    rows.push({
      kind: 'dues',
      count: i.overdue.students,
      paisa: i.overdue.paisa,
      href: '/fees/reports',
      reminderHref: admin ? '/fees/reminders' : null,
    });
  }
  if (!admin) return rows;

  const first = i.notTaken?.[0];
  if (first) {
    rows.unshift({
      kind: 'attendance',
      count: i.notTaken!.length,
      href: `/attendance/today#section-${first}`,
    });
  }
  const exam = i.exam;
  if (exam) {
    const unpublished = exam.classes - exam.publishedClasses;
    const ready = exam.sheets.total > 0 && exam.sheets.locked === exam.sheets.total;
    // While its days run, marks are still coming in: waiting work once it has ended or is ready.
    if (unpublished > 0 && (ready || exam.endsOn < i.today)) {
      rows.push({
        kind: 'results',
        count: unpublished,
        ready,
        href: `/exams/${exam.id}?tab=results`,
      });
    }
  }
  if (i.leaveWaiting && i.leaveWaiting > 0) {
    rows.push({ kind: 'leave', count: i.leaveWaiting, href: '/leave/requests' });
  }
  if (i.admissions && i.admissions.onlineSubmitted > 0) {
    const cycle = i.admissions.cycleId
      ? `&cycleId=${encodeURIComponent(i.admissions.cycleId)}`
      : '';
    rows.push({
      kind: 'admissions',
      count: i.admissions.onlineSubmitted,
      href: `/admission/applications?status=SUBMITTED&source=ONLINE${cycle}`,
    });
  }
  if (i.birthdays && i.birthdays > 0) {
    rows.push({ kind: 'birthdays', count: i.birthdays, href: null });
  }
  const sms = i.sms;
  if (sms && (sms.held > 0 || (sms.cap > 0 && sms.used * 100 >= sms.cap * SMS_LOW_PERCENT))) {
    rows.push({
      kind: 'sms',
      count: sms.held,
      used: sms.used,
      cap: sms.cap,
      href: '/attendance/settings#settings-sms',
    });
  }
  return rows;
}
