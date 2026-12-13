import {
  DIARY_CHECK_STATUSES,
  type DiaryCheckCounts,
  type DiaryCheckRow,
  type DiaryCheckSheetView,
  type DiaryCheckStatus,
  type DiaryChecksInput,
  ROUTINE_TEXT_HIDDEN,
} from '@jantrik/shared';

/**
 * Checking homework on the phone (diary item 11, DI-2): the attendance register's twin. A tap
 * cycles a student's mark; the marks and their base version are kept on the phone until the
 * server has them, so bad internet loses nothing.
 *
 * - One draft per user, institute and homework entry (`jantrik.diaryCheck:<user>:<tenant>:<entry>`).
 * - Holds ids, marks and notes only: never names or phone numbers. Drafts older than 7 days are
 *   dropped when read.
 */

/** The tap order: done, then the usual change (not done), then partly, then excused. */
export const CHECK_CYCLE: readonly DiaryCheckStatus[] = ['DONE', 'NOT_DONE', 'PARTLY', 'EXCUSED'];

export const nextCheckStatus = (s: DiaryCheckStatus): DiaryCheckStatus =>
  CHECK_CYCLE[(CHECK_CYCLE.indexOf(s) + 1) % CHECK_CYCLE.length]!;

/** A student's mark as on screen: the note as typed ('' for none). */
export interface CheckMark {
  status: DiaryCheckStatus;
  note: string;
}
export type CheckMarks = Readonly<Record<string, CheckMark>>;

/** The marks the server holds (everyone done before the first save). */
export const marksOf = (sheet: DiaryCheckSheetView): CheckMarks =>
  Object.fromEntries(
    sheet.rows.map((r) => [r.student.id, { status: r.status, note: r.note ?? '' }]),
  );

const DONE: CheckMark = { status: 'DONE', note: '' };
const same = (a: CheckMark, b: CheckMark) =>
  a.status === b.status && a.note.trim() === b.note.trim();

/** The roster's marks from these ones: a student new to the roster starts done. */
export const onRoster = (sheet: DiaryCheckSheetView, marks: CheckMarks): CheckMarks =>
  Object.fromEntries(sheet.rows.map((r) => [r.student.id, marks[r.student.id] ?? DONE]));

/** Whether these marks differ from what the server holds. */
export const differsFrom = (sheet: DiaryCheckSheetView, marks: CheckMarks): boolean => {
  const server = marksOf(sheet);
  return sheet.rows.some((r) => !same(server[r.student.id]!, marks[r.student.id] ?? DONE));
};

export const countMarks = (sheet: DiaryCheckSheetView, marks: CheckMarks): DiaryCheckCounts => {
  const counts = Object.fromEntries(DIARY_CHECK_STATUSES.map((s) => [s, 0])) as DiaryCheckCounts;
  for (const r of sheet.rows) counts[(marks[r.student.id] ?? DONE).status] += 1;
  return counts;
};

/** A note as the server keeps it: whitespace runs as one space, hidden marks (an RLM) dropped. */
const HIDDEN = new RegExp(ROUTINE_TEXT_HIDDEN.source, 'g');
export const plainNote = (note: string) => note.replace(/\s+/g, ' ').replace(HIDDEN, '').trim();

/** The save request: every student of the roster once, in its order; an empty note is none. */
export const checkInput = (
  sheet: DiaryCheckSheetView,
  marks: CheckMarks,
  baseVersion: number | null,
  submissionId: string,
): DiaryChecksInput => ({
  submissionId,
  baseVersion,
  rows: sheet.rows.map((r) => {
    const m = marks[r.student.id] ?? DONE;
    const note = plainNote(m.note);
    return { studentId: r.student.id, status: m.status, note: note === '' ? null : note };
  }),
});

/** For the conflict dialog: the students whose mark differs from the one just saved elsewhere. */
export const checkDifferences = (
  marks: CheckMarks,
  server: DiaryCheckSheetView,
): { student: DiaryCheckRow['student']; mine: CheckMark; theirs: CheckMark }[] => {
  const theirs = marksOf(server);
  return server.rows.flatMap((r) => {
    const mine = marks[r.student.id] ?? DONE;
    return same(mine, theirs[r.student.id]!)
      ? []
      : [{ student: r.student, mine, theirs: theirs[r.student.id]! }];
  });
};

// ─────────────────────────── The phone's copy ───────────────────────────

const PREFIX = 'jantrik.diaryCheck:';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface CheckDraftKey {
  userId: string;
  tenantId: string;
  entryId: string;
}

export interface CheckDraft {
  v: 1;
  /** The version the marks were based on (null: before the first save). */
  baseVersion: number | null;
  marks: Record<string, CheckMark>;
  updatedAt: number;
}

const keyOf = (k: CheckDraftKey) => `${PREFIX}${k.userId}:${k.tenantId}:${k.entryId}`;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // blocked storage (some private modes)
  }
}

/** Drops every check draft older than 7 days (or unreadable), on any entry: they hold notes. */
export function sweepCheckDrafts(now = Date.now()): void {
  const s = storage();
  if (!s) return;
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    try {
      const d = JSON.parse(s.getItem(key) ?? '') as Partial<CheckDraft>;
      if (typeof d.updatedAt !== 'number' || now - d.updatedAt > MAX_AGE_MS) s.removeItem(key);
    } catch {
      s.removeItem(key);
    }
  }
}

export function readCheckDraft(k: CheckDraftKey, now = Date.now()): CheckDraft | null {
  sweepCheckDrafts(now);
  const s = storage();
  const raw = s?.getItem(keyOf(k));
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as CheckDraft;
    if (d?.v !== 1 || typeof d.marks !== 'object' || d.marks === null) throw new Error('shape');
    if (now - d.updatedAt > MAX_AGE_MS) throw new Error('old');
    const marks: Record<string, CheckMark> = {};
    for (const [id, m] of Object.entries(d.marks)) {
      if (CHECK_CYCLE.includes(m?.status) && typeof m.note === 'string') marks[id] = m;
    }
    return { ...d, marks };
  } catch {
    s?.removeItem(keyOf(k));
    return null;
  }
}

export function writeCheckDraft(
  k: CheckDraftKey,
  baseVersion: number | null,
  marks: CheckMarks,
  now = Date.now(),
): void {
  try {
    const d: CheckDraft = { v: 1, baseVersion, marks: { ...marks }, updatedAt: now };
    storage()?.setItem(keyOf(k), JSON.stringify(d));
  } catch {
    // A full or blocked storage: the marks stay on screen only.
  }
}

export function removeCheckDraft(k: CheckDraftKey): void {
  storage()?.removeItem(keyOf(k));
}

/**
 * Where the screen starts: a kept draft's marks (for the students still on the roster) on its own
 * base version, so a sheet saved elsewhere meanwhile meets the conflict prompt; else, or when the
 * draft holds what the server holds, or the sheet is read-only, the server's.
 */
export function startCheck(
  sheet: DiaryCheckSheetView,
  kept: CheckDraft | null,
): { marks: CheckMarks; baseVersion: number | null; restored: boolean } {
  const server = sheet.saved?.version ?? null;
  // A sheet this person cannot save shows the server's marks, never a draft it cannot send.
  if (kept && sheet.canCheck) {
    const marks = onRoster(sheet, { ...marksOf(sheet), ...kept.marks });
    // Marks the server already holds leave nothing to keep.
    if (differsFrom(sheet, marks)) return { marks, baseVersion: kept.baseVersion, restored: true };
  }
  return { marks: marksOf(sheet), baseVersion: server, restored: false };
}
