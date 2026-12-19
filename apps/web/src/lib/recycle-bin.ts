import type { BinName, RecycleBinItemView } from '@jantrik/shared';
import type { Locale } from '@/i18n/config';
import { idPart } from '@/lib/documents/ids';

/** The recycle bin's queries (phase 2 item 7a), keyed by the institute after this. */
export const RECYCLE_BIN_KEY = 'recycle-bin';

/**
 * Where restored work is found again: a question in its subject's bank, a paper in its builder, a
 * routine version in the routine's setup (its list of versions).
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
  }
}

/** A name kept at the delete, in the reader's language (the other one when that is empty). */
export const binName = (name: BinName, locale: Locale): string =>
  locale === 'bn' ? name.nameBn || name.nameEn : name.nameEn || name.nameBn;
