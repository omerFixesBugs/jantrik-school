/**
 * Drafts of a small assessment's marks (a class test column), kept on the phone like the exam
 * mark sheets' (lib/exams/sheet-drafts.ts): written on every keystroke, keyed by user, tenant and
 * column, holding only the column's own data (student id, roll, name, what was typed), removed
 * once the server confirms the draft's exact submissionId, or after 14 days.
 */

const PREFIX = 'jantrik.assessment:';
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export interface ColumnDraftStudent {
  id: string;
  roll: number | null;
  nameBn: string | null;
  nameEn: string | null;
}

/** What was typed: studentId → text ('' not entered, 'a'/'অ' absent), and make-up marks. */
export interface ColumnCells {
  values: Record<string, string>;
  madeUp: Record<string, string>;
}

export interface ColumnDraft extends ColumnCells {
  v: 1;
  userId: string;
  tenantId: string;
  assessmentId: string;
  sectionId: string;
  subjectId: string;
  /** Server version the draft is based on. */
  baseVersion: number;
  /** New for every change, so a retry of an old revision can't be mistaken for this one. */
  submissionId: string;
  roster: ColumnDraftStudent[];
  /** draft: only on the phone; pending: sent, waiting for the server to confirm. */
  state: 'draft' | 'pending';
  /** What recent unanswered sends carried (at most 5), to recognise our own lost save. */
  sent?: ColumnCells[];
  updatedAt: number;
}

export interface ColumnDraftKey {
  userId: string;
  tenantId: string;
  assessmentId: string;
}

export const columnDraftKey = (k: ColumnDraftKey): string =>
  `${PREFIX}${k.userId}:${k.tenantId}:${k.assessmentId}`;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function parse(raw: string | null): ColumnDraft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as ColumnDraft;
    return d?.v === 1 && typeof d.submissionId === 'string' && d.values && d.madeUp ? d : null;
  } catch {
    return null;
  }
}

function remove(key: string) {
  try {
    storage()?.removeItem(key);
  } catch {
    // ignore
  }
}

export function readColumnDraft(k: ColumnDraftKey): ColumnDraft | null {
  return parse(storage()?.getItem(columnDraftKey(k)) ?? null);
}

/** Returns false if the phone refused to store it (full or blocked storage). */
export function writeColumnDraft(d: ColumnDraft): boolean {
  try {
    storage()?.setItem(columnDraftKey(d), JSON.stringify({ ...d, updatedAt: Date.now() }));
    return storage() !== null;
  } catch {
    return false;
  }
}

/** Remove the draft only if it still is the revision the server confirmed. */
export function removeColumnDraftIfConfirmed(k: ColumnDraftKey, submissionId: string): void {
  if (readColumnDraft(k)?.submissionId === submissionId) remove(columnDraftKey(k));
}

export function removeColumnDraft(k: ColumnDraftKey): void {
  remove(columnDraftKey(k));
}

/** How many column drafts are on this phone, any user (the "can't reach the server" screen). */
export function countAllColumnDrafts(): number {
  const s = storage();
  if (!s) return 0;
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  const now = Date.now();
  return keys.filter((key) => {
    const d = parse(s.getItem(key));
    if (!d || now - d.updatedAt > MAX_AGE_MS) {
      remove(key);
      return false;
    }
    return true;
  }).length;
}
