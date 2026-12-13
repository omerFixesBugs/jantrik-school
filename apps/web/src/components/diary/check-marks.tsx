'use client';

import {
  formatCount,
  type DiaryCheckCounts,
  type DiaryCheckStatus,
  type DiaryEntryView,
} from '@jantrik/shared';
import {
  CheckIcon,
  CircleSlashIcon,
  ClipboardCheckIcon,
  MinusIcon,
  XIcon,
  type LucideIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { ButtonLink } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { cn } from '@/lib/utils';

// Homework marks (diary item 11, DI-2) where they show outside the check screen: the day's entries
// and the guardian's page.

/** Each mark in words, an icon and a colour (never colour alone), as the register's. */
export const CHECK_STYLE: Record<
  DiaryCheckStatus,
  { icon: LucideIcon; row: string; pill: string }
> = {
  DONE: { icon: CheckIcon, row: 'bg-card', pill: 'bg-success-soft text-success' },
  NOT_DONE: {
    icon: XIcon,
    row: 'bg-destructive-soft',
    pill: 'bg-destructive text-destructive-foreground',
  },
  PARTLY: { icon: MinusIcon, row: 'bg-warning-soft/60', pill: 'bg-warning-soft text-warning' },
  EXCUSED: { icon: CircleSlashIcon, row: 'bg-muted/60', pill: 'bg-muted text-muted-foreground' },
};

/** A mark as a small pill (the conflict prompt, the guardian's entry). */
export function MarkChip({ who, status }: { who?: string; status: DiaryCheckStatus }) {
  const t = useTranslations('diary.check');
  const style = CHECK_STYLE[status];
  return (
    <span
      className={cn('inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5', style.pill)}
      data-testid="diary-check-mark"
      data-status={status}
    >
      {who && <span className="font-normal opacity-80">{who}:</span>}
      <style.icon aria-hidden className="size-3.5" />
      {t(`status.${status}`)}
    </span>
  );
}

/** "করেছে ২৩/২৫ · করেনি ২" from a saved sheet's counts; "এখনো দেখা হয়নি" before. */
export function useCheckSummary() {
  const t = useTranslations('diary.check');
  const locale = useLocale() as Locale;
  return (counts: DiaryCheckCounts | null): string => {
    if (!counts) return t('unchecked');
    const total = counts.DONE + counts.PARTLY + counts.NOT_DONE + counts.EXCUSED;
    const args = {
      done: formatCount(counts.DONE, locale),
      total: formatCount(total, locale),
      notDone: formatCount(counts.NOT_DONE, locale),
    };
    return counts.NOT_DONE > 0 ? t('summaryNotDone', args) : t('summary', args);
  };
}

/** A live homework's check: its summary and the way to the check screen (staff). */
export function CheckLink({ entry }: { entry: DiaryEntryView }) {
  const t = useTranslations('diary.check');
  const summary = useCheckSummary();
  if (entry.kind !== 'HOMEWORK' || entry.status !== 'LIVE') return null;
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden" data-testid="diary-check-link">
      <ButtonLink
        href={`/diary/check/${entry.id}`}
        variant="outline"
        size="sm"
        className="min-h-11"
      >
        <ClipboardCheckIcon aria-hidden />
        {t('open')}
      </ButtonLink>
      <span className="text-muted-foreground text-sm">{summary(entry.checks)}</span>
    </div>
  );
}
