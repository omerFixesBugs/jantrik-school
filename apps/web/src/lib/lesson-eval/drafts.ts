import type { IsoDate, LessonMark } from '@jantrik/shared';

/**
 * Lesson evaluation drafts, kept on the phone so a teacher never loses a mark on bad internet (as
 * the Hifz drafts in lib/hifz/drafts.ts).
 *
 * - One draft per user, institute, section, subject, book and month
 *   (`jantrik.lessonEval:<user>:<tenant>:<section>:<subject>:<book or ->:<month>`), holding the marks
 *   not confirmed yet, each with its own submissionId.
 * - Written synchronously on every change (localStorage), so even a killed tab keeps it.
 * - Holds ids, dates and marks only: never names, phone numbers or photos.
 * - A mark is removed once the server confirms its exact submissionId; drafts older than 7 days
 *   are removed.
 */

const PREFIX = 'jantrik.lessonEval:';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface LessonEvalDraftEntry {
  /** Null: cleared. */
  mark: LessonMark | null;
  /** The version it was based on; null for a day never marked. */
  baseVersion: number | null;
  /** New for every change, so a retry of an old revision can't be mistaken for this one. */
  submissionId: string;
  /** draft: only on the phone; pending: sent, waiting for the server to confirm. */
  state: 'draft' | 'pending';
  /** Submission ids sent whose answer never came (the server may hold one: then it was ours). */
  sent?: string[];
}

export interface LessonEvalDraftKey {
  userId: string;
  tenantId: string;
  sectionId: string;
  subjectId: string;
  bookId: string | null;
  month: string;
}

export interface LessonEvalDraft extends LessonEvalDraftKey {
  v: 1;
  /** `${studentId}:${date}` → the mark. */
  entries: Record<string, LessonEvalDraftEntry>;
  updatedAt: number;
}

export const lessonEvalDraftKey = (k: LessonEvalDraftKey): string =>
  `${PREFIX}${k.userId}:${k.tenantId}:${k.sectionId}:${k.subjectId}:${k.bookId ?? '-'}:${k.month}`;

export const cellKey = (studentId: string, date: IsoDate): string => `${studentId}:${date}`;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // blocked storage (some private modes)
  }
}

function parse(raw: string | null): LessonEvalDraft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as LessonEvalDraft;
    return d?.v === 1 && typeof d.entries === 'object' && d.entries !== null ? d : null;
  } catch {
    return null;
  }
}

/** Every stored draft key (any user), dropping expired, unreadable or empty ones. */
function keys(): string[] {
  const s = storage();
  if (!s) return [];
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (key?.startsWith(PREFIX)) out.push(key);
  }
  const now = Date.now();
  return out.filter((key) => {
    const d = parse(s.getItem(key));
    if (!d || now - d.updatedAt > MAX_AGE_MS || Object.keys(d.entries).length === 0) {
      try {
        s.removeItem(key);
      } catch {
        // ignore
      }
      return false;
    }
    return true;
  });
}

export function readLessonEvalDraft(k: LessonEvalDraftKey): LessonEvalDraft | null {
  return parse(storage()?.getItem(lessonEvalDraftKey(k)) ?? null);
}

/** Returns false if the phone refused to store it (full or blocked storage). */
function write(d: LessonEvalDraft): boolean {
  const s = storage();
  if (!s) return false;
  try {
    if (Object.keys(d.entries).length === 0) s.removeItem(lessonEvalDraftKey(d));
    else s.setItem(lessonEvalDraftKey(d), JSON.stringify({ ...d, updatedAt: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

/** Keep one mark. */
export function writeLessonEvalEntry(
  k: LessonEvalDraftKey,
  studentId: string,
  date: IsoDate,
  entry: LessonEvalDraftEntry,
): boolean {
  const d: LessonEvalDraft = readLessonEvalDraft(k) ?? {
    v: 1,
    userId: k.userId,
    tenantId: k.tenantId,
    sectionId: k.sectionId,
    subjectId: k.subjectId,
    bookId: k.bookId,
    month: k.month,
    entries: {},
    updatedAt: Date.now(),
  };
  d.entries[cellKey(studentId, date)] = entry;
  return write(d);
}

/** Remove a mark only if it still is the revision the server confirmed (or any, without one). */
export function removeLessonEvalEntry(
  k: LessonEvalDraftKey,
  studentId: string,
  date: IsoDate,
  confirmedSubmissionId?: string,
): void {
  const d = readLessonEvalDraft(k);
  const key = cellKey(studentId, date);
  const e = d?.entries[key];
  if (!d || !e) return;
  if (confirmedSubmissionId !== undefined && e.submissionId !== confirmedSubmissionId) return;
  delete d.entries[key];
  write(d);
}

/**
 * This person's sheets in this institute with marks waiting on this phone (a sheet's marks are
 * sent when it opens): the sheet screen links to each one that is not open.
 */
export function listLessonEvalDrafts(
  userId: string,
  tenantId: string,
): (LessonEvalDraftKey & { count: number })[] {
  const s = storage();
  return keys()
    .map((key) => parse(s!.getItem(key))!)
    .filter((d) => d.userId === userId && d.tenantId === tenantId)
    .map((d) => ({
      userId: d.userId,
      tenantId: d.tenantId,
      sectionId: d.sectionId,
      subjectId: d.subjectId,
      bookId: d.bookId,
      month: d.month,
      count: Object.keys(d.entries).length,
    }));
}

/**
 * How many marks wait on this phone, any user. For the "can't reach the server" screen, which has
 * no session: a number only.
 */
export function countAllLessonEvalDrafts(): number {
  const s = storage();
  return keys().reduce((n, key) => n + Object.keys(parse(s!.getItem(key))!.entries).length, 0);
}
