/**
 * The recycle bin (phase 2 item 7a, docs/plans/phase2.md → Item 7a, docs/recycle-bin.md): a deleted
 * question, draft question paper or routine version not yet in force is kept 30 days, and so is a
 * deactivated student (what the deactivation changed); OWNER/ADMIN see the bin and restore, a
 * teacher the items they deleted (the owner, 20 Dec 2026). Its views and request schema.
 */
import type { ModuleKey, StudentStatus } from './api.js';
import type { PersonRef } from './attendance.js';
import { addDays, todayIn, wallClockToUtc, type IsoDate } from './dates.js';

export const RECYCLE_BIN_KINDS = [
  'QUESTION',
  'QUESTION_PAPER',
  'ROUTINE_VERSION',
  'STUDENT',
] as const;
export type RecycleBinKind = (typeof RECYCLE_BIN_KINDS)[number];

/** Days an item is kept after its delete (P2-7a.4): the database's own, `purge_after`. */
export const RECYCLE_BIN_DAYS = 30;

/**
 * The nightly purge: the log retention job's run (log-retention.module.ts takes its time from
 * here), at this hour in this zone. The last day the list shows counts on it.
 */
export const RECYCLE_BIN_PURGE_RUN = { hour: 1, timeZone: 'Asia/Dhaka' } as const;

/** The hours a run may take to reach an institute (the check after the purge allows as much). */
export const RECYCLE_BIN_RUN_HOURS = 1;

/**
 * The last day, in `timeZone`, an item whose 30 days end at `purgeAfter` can surely be restored
 * on, to its end (review round 1 of #168, N1): the first nightly run that may find it due (it
 * starts at 01:00 in Dhaka and reaches every institute within the hour) purges it, so the day
 * before that run's. An item due between 00:00 and 02:00 in Dhaka shows the day before.
 */
export function recycleBinLastDay(purgeAfter: Date, timeZone: string): IsoDate {
  const { hour, timeZone: zone } = RECYCLE_BIN_PURGE_RUN;
  const earliest = purgeAfter.getTime() - RECYCLE_BIN_RUN_HOURS * 3_600_000;
  const runOn = (day: IsoDate) =>
    wallClockToUtc(`${day} ${String(hour).padStart(2, '0')}:00:00`, zone);
  let day = todayIn(zone, new Date(earliest));
  if (runOn(day).getTime() < earliest) day = addDays(day, 1);
  return addDays(todayIn(timeZone, runOn(day)), -1);
}

/**
 * The latest `purge_after` a purge run at `runAt` may take (review round 2 of #168): the start of
 * the run's window (the latest 01:00 in Dhaka at or before it) plus the run's hour. A run takes an
 * item only when its `purge_after` is at most both `runAt` and this, and then the last day the list
 * shows (`recycleBinLastDay`) has ended in any zone, however late or long the run: the worker down
 * at 01:00 and the job run at 09:00, or a sweep reaching an institute after 02:00, takes nothing
 * whose last day is today.
 */
export function recycleBinPurgeCutoff(runAt: Date): Date {
  const { hour, timeZone: zone } = RECYCLE_BIN_PURGE_RUN;
  const runOn = (day: IsoDate) =>
    wallClockToUtc(`${day} ${String(hour).padStart(2, '0')}:00:00`, zone);
  const today = todayIn(zone, runAt);
  const start = runOn(today) <= runAt ? runOn(today) : runOn(addDays(today, -1));
  return new Date(start.getTime() + RECYCLE_BIN_RUN_HOURS * 3_600_000);
}

/** Items a page of the list shows (keyset, newest first). */
export const RECYCLE_BIN_PAGE_SIZE = 50;

/** The module each kind belongs to: restoring needs it on (P2-7a.3, 403 MODULE_OFF). */
export const RECYCLE_BIN_MODULE: Readonly<Record<RecycleBinKind, ModuleKey>> = {
  QUESTION: 'EXAMS',
  QUESTION_PAPER: 'EXAMS',
  ROUTINE_VERSION: 'CORE',
  STUDENT: 'CORE',
};

/**
 * The kinds a teacher restores (the owner's decision of 20 Dec 2026, 7a): only items they deleted
 * themselves, and only while they may still do that work (the module's own rule for a teacher).
 * Every other kind is restored by OWNER/ADMIN only (403 RESTORE_ADMIN_ONLY), even a teacher's own.
 */
export const RECYCLE_BIN_TEACHER_KINDS: readonly RecycleBinKind[] = ['QUESTION', 'QUESTION_PAPER'];

/** A teacher may restore an item of this kind they deleted themselves. */
export const recycleBinTeacherRestores = (kind: RecycleBinKind): boolean =>
  RECYCLE_BIN_TEACHER_KINDS.includes(kind);

/** A label as the list keeps it: one line of plain text, at most this many characters. */
export const RECYCLE_BIN_LABEL_MAX = 120;

/**
 * The list's one line from any text (a question's stem): its first line, tabs and other control
 * or direction-override characters as spaces, spaces run together, cut to RECYCLE_BIN_LABEL_MAX
 * characters (whole characters, never half a surrogate pair) with "…" when cut. Matches the
 * table's CHECK `recycle_bin_items_label`.
 */
export function recycleBinLabel(text: string): string {
  const first = (text.split(/\r\n|\r|\n/u).find((l) => /\S/u.test(l)) ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const chars = [...first];
  if (chars.length === 0) return '…';
  if (chars.length <= RECYCLE_BIN_LABEL_MAX) return first;
  return `${chars
    .slice(0, RECYCLE_BIN_LABEL_MAX - 1)
    .join('')
    .trimEnd()}…`;
}

/** A name in both languages, as it was at the delete. */
export interface BinName {
  nameBn: string;
  nameEn: string;
}

/** What the list shows of an item besides its label, by kind; names as they were at the delete. */
export type RecycleBinSummary =
  | {
      kind: 'QUESTION';
      subjectId: string;
      subject: BinName;
      classLevel: BinName;
      chapter: string | null;
      questionKind: 'MCQ' | 'CQ';
      marks: number;
      picture: boolean;
    }
  | {
      kind: 'QUESTION_PAPER';
      examId: string;
      examSubjectId: string;
      exam: BinName;
      subject: BinName;
      classLevel: BinName;
      mcq: number;
      cq: number;
    }
  | {
      kind: 'ROUTINE_VERSION';
      academicYearId: string;
      year: string;
      validFrom: IsoDate;
      note: string | null;
      periods: number;
      cells: number;
    }
  | {
      kind: 'STUDENT';
      studentCode: string;
      /** Each empty when the student has no name in that language. */
      name: BinName;
      /** The status the deactivation replaced (a restore brings it back). */
      statusBefore: StudentStatus;
      /** The placement at the deactivation: the current year's, else the latest (none: null). */
      year: string | null;
      classLevel: BinName | null;
      section: string | null;
      roll: number | null;
    };

export interface RecycleBinItemView {
  id: string;
  kind: RecycleBinKind;
  /** The deleted row's id (it comes back under it). */
  entityId: string;
  label: string;
  summary: RecycleBinSummary;
  deletedBy: PersonRef;
  deletedAt: string;
  /** When the daily job may purge it: 30 days after the delete. */
  purgeAfter: string;
  /** The last whole day (in the institute's zone) it can be restored on (`recycleBinLastDay`). */
  lastDay: IsoDate;
  restoredAt: string | null;
  restoredBy: PersonRef | null;
}

export interface RecycleBinList {
  items: RecycleBinItemView[];
  /** The next page's `before` (the last item's id), or null at the end. */
  next: string | null;
}

/** What a preview shows of the deleted work (counts and first lines, never raw rows). */
export type RecycleBinPreviewBody =
  | {
      kind: 'QUESTION';
      stem: string;
      options: string[] | null;
      parts: { text: string; marks: number }[] | null;
    }
  | {
      kind: 'QUESTION_PAPER';
      title: string;
      instructions: string | null;
      /**
       * Its questions in paper order, each a first line (at most PREVIEW_QUESTIONS). `inBin`: in
       * the bin as an item the reader may restore (any for OWNER/ADMIN, their own for a teacher).
       * `inBinNotYours`: in the bin as another person's item, shown to a teacher with no line
       * (review round 3 of #168): only an owner or admin restores it.
       */
      questions: {
        section: 'MCQ' | 'CQ';
        line: string;
        marks: number;
        inBin: boolean;
        inBinNotYours: boolean;
      }[];
      /** How many more questions than shown. */
      more: number;
    }
  | {
      kind: 'ROUTINE_VERSION';
      periods: {
        kind: 'CLASS' | 'BREAK';
        label: string | null;
        startTime: string;
        endTime: string;
      }[];
      sections: number;
    }
  | {
      kind: 'STUDENT';
      statusBefore: StudentStatus;
      /** Changed since the deactivation (no longer as it left them): a restore is 409. */
      changed: boolean;
      /** The rolls the deactivation released; `free` when a restore can give each back now. */
      rolls: { year: string; section: string; roll: number; free: boolean }[];
      /**
       * The current academic year's name when they would come back ACTIVE without a class in it
       * (deactivated before the year began: the promotion skipped them); else null. They are then
       * enrolled from the profile.
       */
      notEnrolledIn: string | null;
    };

/** Questions a paper's preview lists. */
export const RECYCLE_BIN_PREVIEW_QUESTIONS = 10;

export interface RecycleBinPreview {
  item: RecycleBinItemView;
  body: RecycleBinPreviewBody;
}

/** A roll a deactivation released that another student has since: the restore leaves it out. */
export interface RecycleBinRollLeftOut {
  year: string;
  section: string;
  roll: number;
}

/** POST /recycle-bin/:id/restore: the item, restored, and what did not come back with it. */
export interface RecycleBinRestored extends RecycleBinItemView {
  /** A student's rolls given to someone else meanwhile (they came back without them); else empty. */
  rollsLeftOut: RecycleBinRollLeftOut[];
  /** A student back ACTIVE with no class in the current year: that year's name; else null. */
  notEnrolledIn: string | null;
}

/**
 * 409 `SECTION_FULL` of a student's restore (the owner's decision of 22 Dec 2026, 7a): the section
 * of their current year's class already holds `enrolled` (ACTIVE students) of its `capacity`.
 * OWNER/ADMIN may restore anyway with `overrideCapacity: true`.
 */
export interface RecycleBinSectionFull {
  sectionId: string;
  sectionName: string;
  capacity: number;
  enrolled: number;
}
