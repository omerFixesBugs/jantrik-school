import type { HifzLessonKind, IsoDate } from '@jantrik/shared';
import type { LessonForm, TilawatForm } from './entry';

/**
 * Hifz drafts, kept on the phone so an ustad never loses a lesson on bad internet (as the
 * attendance drafts in lib/attendance/drafts.ts).
 *
 * - One draft per user, institute, halaqa and day (`jantrik.hifz:<user>:<tenant>:<section>:<date>`),
 *   holding the lessons and tilawat records not confirmed yet, each with its own submissionId.
 * - Written synchronously on every change (localStorage), so even a killed tab keeps it.
 * - Holds only what the screen needs offline: student id, roll and name, and the lesson. Never
 *   phone numbers, photos or guardian details.
 * - A lesson is removed once the server confirms its exact submissionId; drafts older than 7 days
 *   are removed.
 */

const PREFIX = 'jantrik.hifz:';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface HifzDraftStudent {
  id: string;
  roll: number | null;
  nameBn: string | null;
  nameEn: string | null;
}

/** What the day screen keeps: a lesson of a kind, or the day's tilawat and remark (HR-4). */
export type HifzEntryKind = HifzLessonKind | 'TILAWAT';

export interface HifzDraftEntry<F extends LessonForm | TilawatForm = LessonForm | TilawatForm> {
  form: F;
  /** The version it was based on; null for a lesson not heard yet. */
  baseVersion: number | null;
  /** New for every change, so a retry of an old revision can't be mistaken for this one. */
  submissionId: string;
  /** draft: only on the phone; pending: sent, waiting for the server to confirm. */
  state: 'draft' | 'pending';
  /** Submission ids sent whose answer never came (the server may hold one: then it was ours). */
  sent?: string[];
}

export interface HifzDraft {
  v: 1;
  userId: string;
  tenantId: string;
  sectionId: string;
  /** The halaqa as shown when the lessons were heard (for lists while offline). */
  sectionName: string;
  /** The day, from the server (never the device clock). */
  date: IsoDate;
  /** `${studentId}:${kind}` → the lesson (or `${studentId}:TILAWAT` → the tilawat). */
  entries: Record<string, HifzDraftEntry>;
  students: HifzDraftStudent[];
  updatedAt: number;
}

export interface HifzDraftKey {
  userId: string;
  tenantId: string;
  sectionId: string;
  date: IsoDate;
}

export const hifzDraftKey = (k: HifzDraftKey): string =>
  `${PREFIX}${k.userId}:${k.tenantId}:${k.sectionId}:${k.date}`;

export const entryKey = (studentId: string, kind: HifzEntryKind): string => `${studentId}:${kind}`;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // blocked storage (some private modes)
  }
}

function parse(raw: string | null): HifzDraft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as HifzDraft;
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

export function readHifzDraft(k: HifzDraftKey): HifzDraft | null {
  return parse(storage()?.getItem(hifzDraftKey(k)) ?? null);
}

/** Returns false if the phone refused to store it (full or blocked storage). */
function write(d: HifzDraft): boolean {
  const s = storage();
  if (!s) return false;
  try {
    if (Object.keys(d.entries).length === 0) s.removeItem(hifzDraftKey(d));
    else s.setItem(hifzDraftKey(d), JSON.stringify({ ...d, updatedAt: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

/** Keep one lesson or tilawat (and its student's name, for lists while offline). */
export function writeHifzEntry(
  k: HifzDraftKey & { sectionName: string },
  student: HifzDraftStudent,
  kind: HifzEntryKind,
  entry: HifzDraftEntry,
): boolean {
  const d: HifzDraft = readHifzDraft(k) ?? {
    v: 1,
    ...k,
    entries: {},
    students: [],
    updatedAt: Date.now(),
  };
  d.entries[entryKey(student.id, kind)] = entry;
  if (!d.students.some((x) => x.id === student.id)) d.students.push(student);
  return write(d);
}

/** Remove a lesson only if it still is the revision the server confirmed (or any, without one). */
export function removeHifzEntry(
  k: HifzDraftKey,
  studentId: string,
  kind: HifzEntryKind,
  confirmedSubmissionId?: string,
): void {
  const d = readHifzDraft(k);
  const key = entryKey(studentId, kind);
  const e = d?.entries[key];
  if (!d || !e) return;
  if (confirmedSubmissionId !== undefined && e.submissionId !== confirmedSubmissionId) return;
  delete d.entries[key];
  const left = new Set(Object.keys(d.entries).map((x) => x.split(':')[0]));
  d.students = d.students.filter((x) => left.has(x.id));
  write(d);
}

/** This user's drafts in this institute, newest first. */
export function listHifzDrafts(userId: string, tenantId: string): HifzDraft[] {
  return keys()
    .map((key) => parse(storage()!.getItem(key)))
    .filter((d): d is HifzDraft => !!d && d.userId === userId && d.tenantId === tenantId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * How many lessons wait on this phone, any user. For the "can't reach the server" screen, which
 * has no session: a number only, never names.
 */
export function countAllHifzDrafts(): number {
  const s = storage();
  return keys().reduce((n, key) => n + Object.keys(parse(s!.getItem(key))!.entries).length, 0);
}
