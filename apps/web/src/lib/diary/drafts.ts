import { DIARY_GENERAL, type DiaryKind, type IsoDate } from '@jantrik/shared';

/**
 * Class diary drafts, kept on the phone so a teacher never loses what they typed on bad internet
 * (as the Hifz and lesson evaluation drafts).
 *
 * - One draft per user, institute, section, subject (or the general note), day and kind
 *   (`jantrik.diary:<user>:<tenant>:<section>:<subject or general>:<date>:<kind>`).
 * - Written synchronously on every keystroke (localStorage), so even a killed tab keeps it.
 * - Holds ids, the text and the due day only: never names or phone numbers.
 * - Removed once the server confirms its exact submissionId; drafts older than 7 days are removed.
 */

const PREFIX = 'jantrik.diary:';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface DiaryDraftKey {
  userId: string;
  tenantId: string;
  sectionId: string;
  /** Null: the section's general note. */
  subjectId: string | null;
  date: IsoDate;
  kind: DiaryKind;
}

export interface DiaryDraftEntry {
  body: string;
  dueOn: IsoDate | null;
  /** The version it was based on; null for a day and kind with no live entry. */
  baseVersion: number | null;
  /** New for every change, so a retry of an old revision can't be mistaken for this one. */
  submissionId: string;
  /** draft: only on the phone; pending: sent, waiting for the server to confirm. */
  state: 'draft' | 'pending';
  /** Submission ids sent whose answer never came (the server may hold one: then it was ours). */
  sent?: string[];
}

export interface DiaryDraft extends DiaryDraftKey, DiaryDraftEntry {
  v: 1;
  updatedAt: number;
}

export const diaryDraftKey = (k: DiaryDraftKey): string =>
  `${PREFIX}${k.userId}:${k.tenantId}:${k.sectionId}:${k.subjectId ?? DIARY_GENERAL}:${k.date}:${k.kind}`;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // blocked storage (some private modes)
  }
}

function parse(raw: string | null): DiaryDraft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as DiaryDraft;
    return d?.v === 1 && typeof d.body === 'string' && typeof d.submissionId === 'string'
      ? d
      : null;
  } catch {
    return null;
  }
}

/** Every stored draft (any user), dropping expired or unreadable ones. */
function all(): DiaryDraft[] {
  const s = storage();
  if (!s) return [];
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  const now = Date.now();
  const out: DiaryDraft[] = [];
  for (const key of keys) {
    const d = parse(s.getItem(key));
    if (!d || now - d.updatedAt > MAX_AGE_MS) {
      try {
        s.removeItem(key);
      } catch {
        // ignore
      }
    } else {
      out.push(d);
    }
  }
  return out;
}

export function readDiaryDraft(k: DiaryDraftKey): DiaryDraft | null {
  const d = parse(storage()?.getItem(diaryDraftKey(k)) ?? null);
  return d && Date.now() - d.updatedAt <= MAX_AGE_MS ? d : null;
}

/** Keep one entry's draft. Returns false if the phone refused to store it (full or blocked). */
export function writeDiaryDraft(k: DiaryDraftKey, entry: DiaryDraftEntry): boolean {
  const s = storage();
  if (!s) return false;
  const d: DiaryDraft = {
    v: 1,
    userId: k.userId,
    tenantId: k.tenantId,
    sectionId: k.sectionId,
    subjectId: k.subjectId,
    date: k.date,
    kind: k.kind,
    ...entry,
    updatedAt: Date.now(),
  };
  try {
    s.setItem(diaryDraftKey(k), JSON.stringify(d));
    return true;
  } catch {
    return false;
  }
}

/** Remove a draft only if it still is the revision the server confirmed (or any, without one). */
export function removeDiaryDraft(k: DiaryDraftKey, confirmedSubmissionId?: string): void {
  const s = storage();
  if (!s) return;
  const d = readDiaryDraft(k);
  if (!d) return;
  if (confirmedSubmissionId !== undefined && d.submissionId !== confirmedSubmissionId) return;
  try {
    s.removeItem(diaryDraftKey(k));
  } catch {
    // ignore
  }
}

/** This person's drafts in this institute (the list shows them on their section and day). */
export function listDiaryDrafts(userId: string, tenantId: string): DiaryDraft[] {
  return all().filter((d) => d.userId === userId && d.tenantId === tenantId);
}

/**
 * How many diary entries wait on this phone, any user. For the "can't reach the server" screen,
 * which has no session: a number only.
 */
export function countAllDiaryDrafts(): number {
  return all().length;
}
