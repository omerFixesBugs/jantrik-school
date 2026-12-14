import type { NonWorkingDay, PersonRef, SectionRef } from './attendance.js';
import { QUIET_HOURS } from './broadcasts.js';
import { addDays, isoWeekday, type IsoDate } from './dates.js';
import { formatCount } from './format.js';
import type { LabelKey } from './setup-values.js';
import { smsLength } from './sms.js';

/**
 * Homework and the class diary (build program item 10b, docs/diary.md): a section's homework or
 * class notes for a day, a subject's or a general note's. The rules the API and the screens share.
 */

/** Homework, and what the class did (class notes), in the order they are offered. */
export const DIARY_KINDS = ['HOMEWORK', 'CLASSWORK'] as const;
export type DiaryKind = (typeof DIARY_KINDS)[number];

export const DIARY_STATUSES = ['LIVE', 'WITHDRAWN'] as const;
export type DiaryStatus = (typeof DIARY_STATUSES)[number];

/** An entry's text: plain text, 1–2000 characters after trimming (HW-7; a CHECK too). */
export const DIARY_BODY_MAX = 2000;
/** A due day is the day after the entry's day to this many days after (HW-24; a CHECK too). */
export const DIARY_DUE_MAX_DAYS = 30;
/** A withdrawal's reason, after trimming (HW-28; a CHECK too). */
export const DIARY_REASON_MIN = 3;
export const DIARY_REASON_MAX = 300;

/**
 * A text's length as the limits count it: code points, as the API's schema (zod) and the CHECKs
 * (char_length) do, so an emoji is one, never the two of a string's `length`.
 */
export function diaryLength(text: string): number {
  return [...text].length;
}
/** The guardian's page shows this many days ending on a day (HW-30). */
export const DIARY_GUARDIAN_DAYS = 7;
/** "Due soon": homework due within this many days from today (HW-30). */
export const DIARY_DUE_SOON_DAYS = 7;
/** A section's week for staff (and its print). */
export const DIARY_WEEK_DAYS = 7;

/** The key of a section's general note where a subject id would be (drafts, lists). */
export const DIARY_GENERAL = 'general';

/** Photos on one entry (diary item 11, HW-8): positions 1 to this. */
export const DIARY_MAX_IMAGES = 3;
/** The share of the institute's file total diary photos may use (HW-10). */
export const DIARY_STORAGE_SHARE = 0.5;
/** The most entries one photo copy reaches (the class's other sections, "also post to"). */
export const DIARY_COPY_MAX = 20;

/** How a student did one homework (DI-2, HW4); DONE is every student's start. */
export const DIARY_CHECK_STATUSES = ['DONE', 'PARTLY', 'NOT_DONE', 'EXCUSED'] as const;
export type DiaryCheckStatus = (typeof DIARY_CHECK_STATUSES)[number];
/** A note on one student's check. */
export const DIARY_CHECK_NOTE_MAX = 200;

/** A checked homework's counts on the staff's entry (null: not checked yet). */
export type DiaryCheckCounts = Record<DiaryCheckStatus, number>;

/**
 * Until when a homework can be checked by a teacher: its due day plus the institute's edit window.
 * Without a due day, its next working day stands in (`nextWorkingDay` of the homework day), so
 * homework given today is checked tomorrow even with no edit window. OWNER/ADMIN any time.
 */
export function diaryCheckOpen(
  entry: { date: IsoDate; dueOn: IsoDate | null; nextWorkingDay: IsoDate },
  r: { today: IsoDate; editWindowDays: number; isAdmin: boolean },
): boolean {
  if (r.isAdmin) return true;
  const last = addDays(entry.dueOn ?? entry.nextWorkingDay, Math.max(0, r.editWindowDays));
  return r.today >= entry.date && r.today <= last;
}

/** A photo on an entry. `id` is its file's: the web's cache key (a replaced photo has a new id). */
export interface DiaryImageRef {
  position: number;
  id: string;
  width: number;
  height: number;
}

/** The label key of a kind's word (HW-21). */
export const diaryKindLabelKey = (kind: DiaryKind): LabelKey =>
  kind === 'HOMEWORK' ? 'diary_homework' : 'diary_classwork';

/**
 * The words every institute type starts with ([bn, en]): the template labels (templates.ts), the
 * labels screen's fallback for a key added after the institute was made, and the screens' last
 * fallback. Renamed on the labels screen (HW-21).
 */
export const DIARY_KIND_LABELS = {
  diary_homework: ['বাড়ির কাজ', 'Homework'],
  diary_classwork: ['ক্লাসের পড়া', 'Class notes'],
} as const satisfies Partial<Record<LabelKey, readonly [bn: string, en: string]>>;

// ── Days ───────────────────────────────────────────────────────────────────────────────────────

export interface DiaryDateRules {
  /** The institute's today (never the device's). */
  today: IsoDate;
  /** The section's academic year. */
  year: { start: IsoDate; end: IsoDate };
  /** The attendance settings' edit window for teachers (days before today). */
  editWindowDays: number;
  isAdmin: boolean;
}

export type DiaryDateRefusal = 'FUTURE_DATE' | 'OUTSIDE_YEAR' | 'EDIT_WINDOW_CLOSED';

export type DiaryDateAccess =
  { allowed: true; lateEdit: boolean } | { allowed: false; reason: DiaryDateRefusal };

/**
 * Whether a day's entries may be written (HW-5): never a future day, never outside the section's
 * year; teachers today and the edit window before; OWNER/ADMIN any earlier day (a late edit).
 */
export function diaryDateAccess(date: IsoDate, r: DiaryDateRules): DiaryDateAccess {
  if (date > r.today) return { allowed: false, reason: 'FUTURE_DATE' };
  if (date < r.year.start || date > r.year.end) return { allowed: false, reason: 'OUTSIDE_YEAR' };
  if (date >= addDays(r.today, -Math.max(0, r.editWindowDays))) {
    return { allowed: true, lateEdit: false };
  }
  return r.isAdmin
    ? { allowed: true, lateEdit: true }
    : { allowed: false, reason: 'EDIT_WINDOW_CLOSED' };
}

/** The days this person may write (null: none), for the day screen's back and forward. */
export function diaryWritableRange(r: DiaryDateRules): { from: IsoDate; to: IsoDate } | null {
  const to = r.today < r.year.end ? r.today : r.year.end;
  const windowStart = r.isAdmin ? r.year.start : addDays(r.today, -Math.max(0, r.editWindowDays));
  const from = windowStart > r.year.start ? windowStart : r.year.start;
  return from <= to ? { from, to } : null;
}

/** The due days an entry of `date` may name: the day after to {@link DIARY_DUE_MAX_DAYS} after. */
export const diaryDueRange = (date: IsoDate): { from: IsoDate; to: IsoDate } => ({
  from: addDays(date, 1),
  to: addDays(date, DIARY_DUE_MAX_DAYS),
});

/** What is wrong with a due day (null: fine): only homework has one, inside the range. */
export function diaryDueProblem(
  kind: DiaryKind,
  date: IsoDate,
  dueOn: IsoDate | null,
): 'DUE_NOT_ALLOWED' | 'DUE_OUT_OF_RANGE' | null {
  if (dueOn === null) return null;
  if (kind !== 'HOMEWORK') return 'DUE_NOT_ALLOWED';
  const r = diaryDueRange(date);
  return dueOn < r.from || dueOn > r.to ? 'DUE_OUT_OF_RANGE' : null;
}

/**
 * The first day after `date` that is neither a weekly off day (ISO weekday, 1 = Monday … 7 =
 * Sunday) nor a holiday: "next working day" for a due day. When every day of the next 60 is off
 * (a long vacation), the day after.
 */
export function nextWorkingDay(
  date: IsoDate,
  weeklyOffDays: readonly number[],
  holidays: ReadonlySet<IsoDate>,
): IsoDate {
  for (let i = 1; i <= 60; i++) {
    const d = addDays(date, i);
    if (!weeklyOffDays.includes(isoWeekday(d)) && !holidays.has(d)) return d;
  }
  return addDays(date, 1);
}

// ── Who sees an entry ──────────────────────────────────────────────────────────────────────────

/** A diary entry as the visibility rule reads it. */
export interface DiaryVisibilityEntry {
  status: DiaryStatus;
  sectionId: string;
  /** Null: a general note of the section. */
  subject: { id: string; studyGroupId: string | null; isOptional: boolean } | null;
}

/** A guardian's child as the visibility rule reads it. */
export interface DiaryVisibilityChild {
  /** ACTIVE and not deleted. */
  active: boolean;
  /** The current year's enrolment (null: not enrolled this year, or no section). */
  enrolment: {
    sectionId: string | null;
    studyGroupId: string | null;
    /** The optional subjects the child chose this year. */
    chosenSubjectIds: ReadonlySet<string>;
  } | null;
}

/**
 * Who sees an entry (HW-11, review focus 1): a guardian of an ACTIVE child whose current-year
 * section it is, for a live entry: a general note, or a subject the child takes (a study group's
 * subject only for that group, an optional one only when chosen). The API applies the same rule
 * in SQL (`DiaryService`); this function is its unit-tested statement.
 */
export function diaryVisibleTo(entry: DiaryVisibilityEntry, child: DiaryVisibilityChild): boolean {
  if (entry.status !== 'LIVE' || !child.active || !child.enrolment) return false;
  if (child.enrolment.sectionId !== entry.sectionId) return false;
  const s = entry.subject;
  if (!s) return true;
  if (s.studyGroupId !== null && s.studyGroupId !== child.enrolment.studyGroupId) return false;
  return !s.isOptional || child.enrolment.chosenSubjectIds.has(s.id);
}

// ── Views (API responses) ──────────────────────────────────────────────────────────────────────

export interface DiarySubjectRef {
  id: string;
  nameBn: string;
  nameEn: string;
  nameAr: string | null;
}

/** One entry for staff (the day, the week). */
export interface DiaryEntryView {
  id: string;
  sectionId: string;
  /** Null: a general note. */
  subject: DiarySubjectRef | null;
  date: IsoDate;
  kind: DiaryKind;
  body: string;
  dueOn: IsoDate | null;
  status: DiaryStatus;
  author: PersonRef;
  /** Who saved it last. */
  savedBy: PersonRef;
  /** The last change of the text or due day after the first save (null: never edited). */
  editedAt: string | null;
  withdrawn: { at: string; by: PersonRef; reason: string } | null;
  /** Its photos by position (a withdrawn entry keeps them; HW-9). */
  images: DiaryImageRef[];
  /** Homework once checked: how many students got each status (DI-2). */
  checks: DiaryCheckCounts | null;
  version: number;
  /** The last accepted request's id (the phone's drafts recognise their own save by it). */
  submissionId: string;
  updatedAt: string;
}

/** PUT /diary/entries. `entry` is the live entry (or, replayed, as it is now: maybe withdrawn). */
export interface DiaryEntryResponse {
  today: IsoDate;
  entry: DiaryEntryView;
  replayed: boolean;
}

/** POST /diary/entries/:id/images/copy: the entries the photos were copied to, as they are now. */
export interface DiaryImageCopyResponse {
  today: IsoDate;
  entries: DiaryEntryView[];
}

/** What was posted on a day for each writable pair: subject id (or "general") → kinds. */
export type DiaryPosted = Record<string, DiaryKind[]>;

/** GET /diary/sections: the sections this person writes for (all for OWNER/ADMIN). */
export interface DiarySectionsResponse {
  today: IsoDate;
  sections: {
    section: SectionRef;
    /** The subjects this person may write in it (active ones). */
    subjects: DiarySubjectRef[];
    /** Whether this person may write its general notes (its section teachers, OWNER/ADMIN). */
    general: boolean;
    /** Today's live entries by subject id (or "general"). */
    posted: DiaryPosted;
  }[];
}

export type DiaryReadOnly = DiaryDateRefusal | 'SECTION_INACTIVE';

/** GET /diary/day: one section's day. */
export interface DiaryDay {
  today: IsoDate;
  date: IsoDate;
  section: SectionRef;
  year: { start: IsoDate; end: IsoDate };
  /** Whether this person may write this day (null: yes), and whether it is a late edit. */
  readOnly: DiaryReadOnly | null;
  lateEdit: boolean;
  /** The days this person may write (null: none). */
  writable: { from: IsoDate; to: IsoDate } | null;
  nonWorkingDay: NonWorkingDay | null;
  /** For the due-day chips. */
  nextWorkingDay: IsoDate;
  /** The class's subjects: the active ones and any with an entry that day. */
  subjects: (DiarySubjectRef & { isActive: boolean; writable: boolean })[];
  /** Whether this person may write the general notes. */
  general: boolean;
  /** The day's entries, every subject, live and withdrawn. */
  entries: DiaryEntryView[];
  /** "Also post to" (HW-6): this person's other sections of the class and what they write there. */
  siblings: {
    section: SectionRef;
    subjectIds: string[];
    general: boolean;
    /** That day's live entries by subject id (or "general"). */
    posted: DiaryPosted;
    /**
     * That day's live entries there of what this person writes there: a copy goes on from one
     * (its version) instead of meeting it as a conflict.
     */
    entries: DiaryEntryView[];
  }[];
}

/** GET /diary/week: a section's seven days for staff (and the print). */
export interface DiaryWeek {
  today: IsoDate;
  from: IsoDate;
  to: IsoDate;
  section: SectionRef;
  institute: { name: string; nameBn: string | null; nameEn: string | null };
  days: { date: IsoDate; nonWorkingDay: NonWorkingDay | null; entries: DiaryEntryView[] }[];
}

/** GET /diary/overview: which classes got nothing on a day (HW-18). */
export interface DiaryOverview {
  today: IsoDate;
  date: IsoDate;
  nonWorkingDay: NonWorkingDay | null;
  sections: {
    section: SectionRef;
    /** Whether any subject teacher is set for it (else only its section teachers post). */
    hasSubjectTeachers: boolean;
    /** The kinds posted as general notes that day. */
    general: DiaryKind[];
    /** Subjects with a subject teacher, and any other subject posted that day. */
    subjects: { subject: DiarySubjectRef; assigned: boolean; posted: DiaryKind[] }[];
  }[];
}

/** One entry as a guardian sees it: no staff ids, no versions. */
export interface ChildDiaryEntry {
  id: string;
  subject: DiarySubjectRef | null;
  date: IsoDate;
  kind: DiaryKind;
  body: string;
  dueOn: IsoDate | null;
  /** The author's name as the institute typed it (HW-20). */
  teacher: { name: string; nameBn: string | null } | null;
  editedAt: string | null;
  /**
   * Who changed the text last, when not its author (another writer of the pair, HW-28): the
   * guardian reads the words as theirs (HW-35). Null when unchanged or changed by the author.
   */
  editedBy: { name: string; nameBn: string | null } | null;
  /** Its photos, read through /me/children/:id/diary/:entryId/images/:position. */
  images: DiaryImageRef[];
  /** Homework checked: this child's status and the teacher's note (DI-2). */
  check: { status: DiaryCheckStatus; note: string | null } | null;
}

/** GET /me/children/:id/diary: seven days to `to`, today first, and homework due soon. */
export interface ChildDiary {
  today: IsoDate;
  from: IsoDate;
  to: IsoDate;
  /** The child's current-year section (null: none this year). */
  section: SectionRef | null;
  /** Newest day first; only days with entries. */
  days: { date: IsoDate; entries: ChildDiaryEntry[] }[];
  /** Homework due from today to {@link DIARY_DUE_SOON_DAYS} days ahead, soonest first. */
  dueSoon: ChildDiaryEntry[];
  /** This month (to today): homework checked "not done", by subject, most first (DI-2). */
  notDone: { subject: DiarySubjectRef | null; count: number }[];
}

/** One student on a check sheet. */
export interface DiaryCheckRow {
  student: {
    id: string;
    studentCode: string;
    nameBn: string | null;
    nameEn: string | null;
    roll: number | null;
  };
  status: DiaryCheckStatus;
  note: string | null;
}

/**
 * GET /diary/entries/:id/checks: the homework's students on its day (those who see it: the
 * subject's group, an elective's choosers), by roll, with the saved check or DONE.
 */
export interface DiaryCheckSheetView {
  today: IsoDate;
  entry: DiaryEntryView;
  rows: DiaryCheckRow[];
  /** Null: never saved. */
  saved: { version: number; submissionId: string; checkedBy: PersonRef; checkedAt: string } | null;
  /** This person may save it now (the entry's writers, a live entry, the check window). */
  canCheck: boolean;
}

/** PUT /diary/entries/:id/checks. */
export interface DiaryCheckSaveResponse {
  sheet: DiaryCheckSheetView;
  replayed: boolean;
}

/** GET /me/children/:id/diary/today: the dashboard line's counts (HW-31). */
export interface ChildDiaryToday {
  today: IsoDate;
  homework: number;
  classwork: number;
}

// ── The evening SMS settings (diary item 11, DI-3a, docs/diary.md) ──

/** The evening SMS's time when none is set. */
export const DIARY_EVENING_DEFAULT = '17:00';
export const DIARY_EVENING_TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/**
 * The latest evening time: an hour before the broadcasts' quiet hours (21:00), so the run (every
 * 5 minutes) and the SMS queue finish before them.
 */
export const DIARY_EVENING_LATEST = '20:00';

/**
 * "HH:MM" from the end of quiet hours (08:00) to `DIARY_EVENING_LATEST` (20:00). The database's
 * CHECK says the same (diary_settings_evening_time).
 */
export function eveningTimeAllowed(hhmm: string): boolean {
  return (
    DIARY_EVENING_TIME_RE.test(hhmm) && hhmm >= QUIET_HOURS.end && hhmm <= DIARY_EVENING_LATEST
  );
}

/** GET /diary/settings: the stored row, or the defaults with version 0 (no row yet). */
export interface DiarySettingsView {
  eveningSms: boolean;
  eveningTime: string;
  version: number;
}

/**
 * GET /diary/settings/estimate: what the evening SMS would cost this month (HW3). One SMS per
 * primary-guardian phone a working day; its text is 1 or 2 segments, so both are shown.
 */
export interface DiaryEveningEstimate {
  /** YYYY-MM, the institute's month. */
  month: string;
  /** Primary-guardian phones of ACTIVE students enrolled this year (siblings share one). */
  phones: number;
  /** Students whose primary guardian has no phone: they get nothing. */
  withoutPhone: number;
  /** The month's working days (the attendance calendar). */
  workingDays: number;
  /** The platform's price of one SMS segment, in paisa. */
  segmentPaisa: number;
  /** phones × working days at 1 segment, and at 2. */
  sms: { one: number; two: number };
  costPaisa: { one: number; two: number };
  /** The institute's daily SMS cap, and what the evening may use of it (10 % kept back). */
  dailyCap: number;
  eveningCap: number;
  /** Whether one evening's SMS fit in `eveningCap` (other SMS the same day aside). */
  fits: boolean;
}

// ── The evening SMS's run (diary item 11, DI-3b, HW3) ────────────────────────────────────────────

/** The run waits at most this long after the time set; later (or in quiet hours) it expires. */
export const DIARY_DIGEST_LATE_MINUTES = 180;
/** At most this many SMS parts per phone. */
export const DIARY_DIGEST_MAX_SEGMENTS = 2;
/**
 * A name shortened for the SMS keeps whole words up to this many characters (code points: a Bangla
 * vowel sign is one), at least one word.
 */
export const DIARY_DIGEST_NAME_MAX = 20;
/** A general homework note (no subject) in the evening SMS. */
export const DIARY_DIGEST_GENERAL = 'সাধারণ';

/** One child on a phone: their Bangla name and today's homework subjects (Bangla), in order. */
export interface DiaryDigestChild {
  name: string;
  subjects: readonly string[];
}

const codePoints = (text: string) => Array.from(text).length;

/** Whole words from the start, up to `DIARY_DIGEST_NAME_MAX` code points; the first word always. */
export function diaryDigestShortName(name: string): string {
  const [first = '', ...rest] = name.trim().split(/\s+/);
  let out = first;
  for (const word of rest) {
    if (codePoints(`${out} ${word}`) > DIARY_DIGEST_NAME_MAX) break;
    out = `${out} ${word}`;
  }
  return out;
}

/**
 * The evening SMS for one guardian phone (HW3): fixed Bangla, one line per child, at most 2 parts.
 * "আজকের বাড়ির কাজ — তাসনিম: বাংলা, গণিত। রাফি: ইংরেজি। বিস্তারিত অ্যাপে। <institute>". When
 * longer it drops the institute's name, then shortens the children's names, then lists fewer
 * subjects ("+২টি বিষয়"), the child with the most listed first (everyone keeps one before anyone
 * keeps none); at the very last, only the counts.
 */
export function diaryDigestText(children: readonly DiaryDigestChild[], institute: string): string {
  const fits = (text: string) => smsLength(text).segments <= DIARY_DIGEST_MAX_SEGMENTS;
  const n = (v: number) => formatCount(v, 'bn');
  const compose = (
    rows: readonly { name: string; shown: readonly string[]; hidden: number }[],
    withInstitute: boolean,
  ) => {
    const lines = rows.map(({ name, shown, hidden }) => {
      const more = hidden ? `${shown.length ? ', +' : ''}${n(hidden)}টি বিষয়` : '';
      return `${name}: ${shown.join(', ')}${more}`;
    });
    const tail = withInstitute && institute.trim() ? ` ${institute.trim()}` : '';
    return `আজকের বাড়ির কাজ — ${lines.join('। ')}। বিস্তারিত অ্যাপে।${tail}`;
  };
  const rows = children.map((c) => ({ name: c.name.trim(), shown: [...c.subjects], hidden: 0 }));
  for (const text of [compose(rows, true), compose(rows, false)]) if (fits(text)) return text;
  const short = rows.map((r) => ({ ...r, name: diaryDigestShortName(r.name) }));
  for (;;) {
    const text = compose(short, false);
    if (fits(text)) return text;
    const most = short.reduce<(typeof short)[number] | null>(
      // Ties go to the later child, so the first ones keep their subjects longest.
      (best, r) => (r.shown.length && (!best || r.shown.length >= best.shown.length) ? r : best),
      null,
    );
    if (!most) break;
    most.shown = most.shown.slice(0, -1);
    most.hidden += 1;
  }
  const subjects = children.reduce((sum, c) => sum + c.subjects.length, 0);
  return `আজকের বাড়ির কাজ — ${n(children.length)} জনের ${n(subjects)}টি বিষয়। বিস্তারিত অ্যাপে।`;
}

/**
 * GET /diary/settings/alerts: evening runs of the last 3 days that sent nothing: over the cap, or
 * too late (more than 3 hours, or in quiet hours: the job did not run in time).
 */
export interface DiaryEveningAlert {
  date: IsoDate;
  outcome: 'FAILED_OVER_CAP' | 'EXPIRED';
  /** FAILED_OVER_CAP: the SMS needed, and what the evening had left of the cap less the reserve. */
  needed: number | null;
  capLeft: number | null;
}

/**
 * GET /diary/entries/:id/sms (DI-3d, HW-14): a live entry for the broadcast composer (OWNER/ADMIN):
 * its class and section as the broadcast's target, and what the text is made of.
 */
export interface DiaryEntrySmsDraft {
  id: string;
  classLevelId: string;
  sectionId: string;
  section: SectionRef;
  /** Null: a general note. */
  subject: DiarySubjectRef | null;
  date: IsoDate;
  kind: DiaryKind;
  body: string;
}

/**
 * GET /me/diary/unread-count (DI-3c): live entries of the guardian's window (the last 7 days to
 * today) that their children see and they have not opened; by child, and in all (an entry two
 * children see counts once).
 */
export interface DiaryUnreadCount {
  count: number;
  children: Record<string, number>;
}
