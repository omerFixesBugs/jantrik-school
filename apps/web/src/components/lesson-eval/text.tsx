'use client';

import {
  LESSON_MARKS,
  LESSON_MARK_LABELS,
  formatCount,
  lessonMarkLabelKey,
  type LessonMark,
  type LessonMarkTotals,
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

// Lesson evaluation words used everywhere (the sheet, the print, the guardian's pages): only the
// `lessonEval.common` texts, so the dashboard loads nothing more.

/**
 * A mark's word and short form as this institute calls them (tenant labels, renamed on the
 * labels screen): "ভালো" / "ভা". The code's defaults when the institute has none yet.
 */
export function useMarkWords() {
  const label = useLabel();
  const locale = useLocale() as Locale;
  const word = useCallback(
    (mark: LessonMark, short = false) => {
      const key = lessonMarkLabelKey(mark, short) as keyof typeof LESSON_MARK_LABELS;
      return label(key, LESSON_MARK_LABELS[key][locale === 'bn' ? 0 : 1]);
    },
    [label, locale],
  );
  return {
    word: useCallback((mark: LessonMark) => word(mark), [word]),
    short: useCallback((mark: LessonMark) => word(mark, true), [word]),
  };
}

/** The institute's word for a subject ("বিষয়", "কিতাব"), a translated word until it loads. */
export function useSubjectWord() {
  const t = useTranslations('lessonEval.common');
  const label = useLabel();
  return (opts?: { inText?: boolean }) => label('subject', t('subject'), opts);
}

/** The institute's word for a book ("বই", "কিতাব"). */
export function useBookWord() {
  const label = useLabel();
  const locale = useLocale() as Locale;
  return (opts?: { inText?: boolean }) =>
    label('book', LESSON_MARK_LABELS.book[locale === 'bn' ? 0 : 1], opts);
}

/**
 * Each mark's tone. Never colour alone: every cell also shows the mark's short form, and every
 * chip its word.
 */
export const MARK_TONE: Record<LessonMark, string> = {
  GOOD: 'bg-success-soft text-success border-success/40',
  AVERAGE: 'bg-primary-soft text-primary-ink border-primary/40',
  WEAK: 'bg-warning-soft text-warning border-warning/40',
  ABSENT: 'bg-muted text-muted-foreground border-border',
};

/** A mark's short form in its tone (the grid's cell, the legend's key). */
export function MarkCode({
  mark,
  className,
  title,
}: {
  mark: LessonMark;
  className?: string;
  title?: string;
}) {
  const { short } = useMarkWords();
  return (
    <span
      className={cn(
        'inline-flex h-7 min-w-7 items-center justify-center rounded border px-0.5 text-xs font-semibold',
        MARK_TONE[mark],
        className,
      )}
      title={title}
    >
      {short(mark)}
    </span>
  );
}

/** "ভালো ১২ · মোটামুটি ৩ · দুর্বল ১ · অনুপস্থিত ০": totals in words, each in its tone. */
export function TotalsLine({
  totals,
  className,
  testId,
}: {
  totals: LessonMarkTotals;
  className?: string;
  testId?: string;
}) {
  const locale = useLocale() as Locale;
  const { word } = useMarkWords();
  return (
    <ul className={cn('flex flex-wrap gap-1.5', className)} data-testid={testId}>
      {LESSON_MARKS.map((m) => (
        <li
          key={m}
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-sm',
            MARK_TONE[m],
          )}
          data-mark={m}
        >
          <span>{word(m)}</span>
          <span className="font-numeric font-semibold">{formatCount(totals[m], locale)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The legend: each short form with its word (the institute's words), and the empty cell. */
export function MarkLegend({ className }: { className?: string }) {
  const t = useTranslations('lessonEval.common');
  const { word } = useMarkWords();
  return (
    <ul
      className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-sm', className)}
      aria-label={t('legend')}
      data-testid="lesson-legend"
    >
      {LESSON_MARKS.map((m) => (
        <li key={m} className="flex items-center gap-1.5">
          <MarkCode mark={m} className="lesson-code" />
          <span>{word(m)}</span>
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="bg-card inline-block size-7 rounded border" />
        <span>{t('emptyCell')}</span>
      </li>
    </ul>
  );
}

/** A subject's name (and its book's) as one line: "উর্দু · উর্দু কী পহেলী". */
export function subjectBookName(
  subject: { nameBn: string; nameEn: string },
  book: { nameBn: string; nameEn: string | null } | null,
  locale: Locale,
): string {
  const s = displayName(subject.nameBn, subject.nameEn, locale);
  return book ? `${s} · ${displayName(book.nameBn, book.nameEn, locale)}` : s;
}

/** A part that failed to load, with a retry. */
export function LessonLoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('lessonEval.common');
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{t('loadError')}</span>
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RotateCcwIcon aria-hidden />
          {t('retry')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
