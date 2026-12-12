'use client';

import {
  DIARY_KIND_LABELS,
  diaryKindLabelKey,
  formatDate,
  type DiaryEntryView,
  type DiaryKind,
  type DiarySubjectRef,
  type NonWorkingDay,
  type PersonRef,
  type SectionRef,
} from '@jantrik/shared';
import { RotateCcwIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';

// The diary's words used everywhere (the day, the week, the guardian's page): only the
// `diary.common` texts, so the child's page loads nothing more.

/** A kind's word as this institute calls it (labels, HW-21): "বাড়ির কাজ" / "ক্লাসের পড়া". */
export function useKindWord() {
  const label = useLabel();
  const locale = useLocale() as Locale;
  return useCallback(
    (kind: DiaryKind) => {
      const key = diaryKindLabelKey(kind) as keyof typeof DIARY_KIND_LABELS;
      return label(key, DIARY_KIND_LABELS[key][locale === 'bn' ? 0 : 1]);
    },
    [label, locale],
  );
}

/** A section as people say it: "নবম শ্রেণি, ক". */
export const sectionText = (s: SectionRef, locale: Locale): string =>
  `${displayName(s.classLevel.nameBn, s.classLevel.nameEn, locale)}, ${s.name}`;

/** A subject's name, or the general note's words. */
export function useSubjectText() {
  const t = useTranslations('diary.common');
  const locale = useLocale() as Locale;
  return (s: DiarySubjectRef | null): string =>
    s ? displayName(s.nameBn, s.nameEn, locale) : t('general');
}

/** A subject's name with its Arabic name beside it when set (the guardian's page, the print). */
export function SubjectName({ subject }: { subject: DiarySubjectRef | null }) {
  const name = useSubjectText();
  return (
    <span className="font-semibold">
      {name(subject)}
      {subject?.nameAr && (
        <span className="text-muted-foreground ms-2 font-normal" dir="rtl" lang="ar">
          {subject.nameAr}
        </span>
      )}
    </span>
  );
}

/** An entry's text as typed: line breaks kept, any script's direction, links as text (HW-7). */
export function EntryText({ body, className }: { body: string; className?: string }) {
  return (
    <p dir="auto" className={cn('break-words whitespace-pre-wrap', className)}>
      {body}
    </p>
  );
}

/** A weekly off day or a holiday, said once. */
export function useNonWorkingText() {
  const t = useTranslations('diary.common');
  const locale = useLocale() as Locale;
  return (day: NonWorkingDay | null): string | null =>
    !day
      ? null
      : day.reason === 'OFF_DAY'
        ? t('offDay')
        : t('holiday', { name: displayName(day.nameBn, day.nameEn, locale) });
}

/** A due day: "জমা মঙ্গলবার, ৯ ডিসেম্বর". */
export function useDueText() {
  const t = useTranslations('diary.common');
  const locale = useLocale() as Locale;
  return (date: string) => t('dueOn', { date: formatDate(date, locale, 'full') });
}

/**
 * "লিখেছেন X · সম্পাদিত", or "লিখেছেন X · বদলেছেন Y" when another writer of the pair changed the
 * text last (HW-35): whose words these are now.
 */
export function useByline() {
  const t = useTranslations('diary.common');
  return useCallback(
    (author: string | null, editedAt: string | null, editor: string | null): string =>
      [
        author ? t('by', { name: author }) : null,
        editedAt ? (editor ? t('editedBy', { name: editor }) : t('edited')) : null,
      ]
        .filter(Boolean)
        .join(' · '),
    [t],
  );
}

/** Who changed a live entry's text last, when not its author (staff views; HW-35). */
export const editorOf = (e: DiaryEntryView): PersonRef | null =>
  e.status === 'LIVE' && e.editedAt && e.savedBy.id !== e.author.id ? e.savedBy : null;

export function DiaryLoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('diary.common');
  return (
    <Alert variant="destructive" data-testid="diary-load-error">
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span className="flex-1">{t('loadError')}</span>
        <Button size="sm" variant="outline" className="min-h-11" onClick={onRetry}>
          <RotateCcwIcon aria-hidden />
          {t('retry')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
