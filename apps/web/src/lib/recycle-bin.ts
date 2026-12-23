import {
  RECYCLE_BIN_KINDS,
  RECYCLE_BIN_TEACHER_KINDS,
  recycleBinTeacherRestores,
  type BinName,
  type RecycleBinItemView,
  type RecycleBinKind,
  type RecycleBinSectionFull,
  type Role,
} from '@jantrik/shared';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { idPart } from '@/lib/documents/ids';

/** The recycle bin's queries (phase 2 item 7a), keyed by the institute after this. */
export const RECYCLE_BIN_KEY = 'recycle-bin';

/**
 * The first keys of the queries that show a kind's work (the exams' and the routine's own, a
 * student's profile and the lists), read again after a restore so the link opens on the work as
 * it is now, not a cached list without it.
 */
export const RESTORED_QUERY_ROOTS: Readonly<Record<RecycleBinKind, readonly string[]>> = {
  QUESTION: ['exams'],
  QUESTION_PAPER: ['exams'],
  ROUTINE_VERSION: ['routine'],
  STUDENT: ['student', 'students'],
};

/**
 * Where restored work is found again: a question in its subject's bank, a paper in its builder, a
 * routine version in the routine's setup (its list of versions), a student in their profile.
 */
export function restoredHref(item: Pick<RecycleBinItemView, 'entityId' | 'summary'>): string {
  const s = item.summary;
  switch (s.kind) {
    case 'QUESTION':
      return `/exams/questions?subject=${idPart(s.subjectId)}`;
    case 'QUESTION_PAPER':
      return `/exams/${idPart(s.examId)}/papers/${idPart(item.entityId)}?subject=${idPart(s.examSubjectId)}`;
    case 'ROUTINE_VERSION':
      return '/routine/setup';
    case 'STUDENT':
      return `/students/${idPart(item.entityId)}`;
  }
}

/**
 * The whole bin is an owner's or an admin's; anyone else the bin lets in (a teacher, the owner's
 * decision of 20 Dec 2026) sees only what they deleted, titled "Items you deleted".
 */
export const binSeesAll = (roles: readonly Role[]): boolean =>
  roles.includes('OWNER') || roles.includes('ADMIN');

/** The kinds to filter by: every kind for the whole bin, else the kinds a teacher deletes. */
export const binKinds = (roles: readonly Role[]): readonly RecycleBinKind[] =>
  binSeesAll(roles) ? RECYCLE_BIN_KINDS : RECYCLE_BIN_TEACHER_KINDS;

/** This person may restore an item of the kind (the API decides; this only hides the button). */
export const binCanRestore = (kind: RecycleBinKind, roles: readonly Role[]): boolean =>
  binSeesAll(roles) || recycleBinTeacherRestores(kind);

/**
 * What a row offers: Restore to who may (binCanRestore) on or before its last day, the
 * institute's `today` (the API answers RESTORE_TOO_LATE after it); else why not.
 */
export function binRestoreState(
  item: Pick<RecycleBinItemView, 'kind' | 'restoredAt' | 'lastDay'>,
  roles: readonly Role[],
  today: string,
): 'restore' | 'restored' | 'tooLate' | 'adminOnly' {
  if (item.restoredAt !== null) return 'restored';
  if (!binCanRestore(item.kind, roles)) return 'adminOnly';
  return today > item.lastDay ? 'tooLate' : 'restore';
}

/**
 * A student's restore refused because their section is full (409 SECTION_FULL, the owner's
 * decision of 22 Dec 2026): its name and numbers, for "Restore anyway"; null for anything else.
 */
export function sectionFullOf(e: unknown): RecycleBinSectionFull | null {
  if (!(e instanceof ApiError) || e.status !== 409 || e.code !== 'SECTION_FULL') return null;
  const b = (e.body ?? {}) as Partial<Record<keyof RecycleBinSectionFull, unknown>>;
  if (
    typeof b.sectionId !== 'string' ||
    typeof b.sectionName !== 'string' ||
    typeof b.capacity !== 'number' ||
    typeof b.enrolled !== 'number'
  ) {
    return null;
  }
  return {
    sectionId: b.sectionId,
    sectionName: b.sectionName,
    capacity: b.capacity,
    enrolled: b.enrolled,
  };
}

/** A name kept at the delete, in the reader's language (the other one when that is empty). */
export const binName = (name: BinName, locale: Locale): string =>
  locale === 'bn' ? name.nameBn || name.nameEn : name.nameEn || name.nameBn;
