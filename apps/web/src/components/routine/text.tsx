'use client';

import {
  formatDate,
  formatPeriodOrdinal,
  formatPeriodTime,
  type PersonRef,
  type RoutineSectionRef,
  type RoutineVersionState,
  type RoutineVersionView,
} from '@jantrik/shared';
import { RotateCcwIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { Pill, type PillTone } from '@/components/kit/pill';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';
import { sectionText } from '@/lib/routine/week';

// The routine's words used everywhere (the week, the editor, the print, the dashboard card, the
// guardian's page): only `routine.common`, so the dashboard loads nothing more.

/** The institute's words: class, section and subject ("কিতাব" in a Qawmi madrasa). */
export function useRoutineWords() {
  const t = useTranslations('routine.common');
  const label = useLabel();
  return {
    classLevel: (opts?: { inText?: boolean }) => label('class_level', t('classLevel'), opts),
    section: (opts?: { inText?: boolean }) => label('section', t('section'), opts),
    subject: (opts?: { inText?: boolean }) => label('subject', t('subject'), opts),
  };
}

/** Day names by ISO weekday: "শনিবার" / "শনি". */
export function useDayNames() {
  const t = useTranslations('routine.common');
  return {
    long: useCallback((weekday: number) => t(`days.${weekday}`), [t]),
    short: useCallback((weekday: number) => t(`daysShort.${weekday}`), [t]),
  };
}

export const personName = (p: PersonRef | null, locale: Locale): string =>
  p ? (locale === 'bn' ? (p.nameBn ?? p.name) : p.name) || p.nameBn || '' : '';

export function useSectionText() {
  const locale = useLocale() as Locale;
  return useCallback((s: RoutineSectionRef) => sectionText(s, locale), [locale]);
}

/** A period's head: "১ম" and "সকাল ৭:৩০–৮:১০" (a break: its label or "বিরতি"). */
export function usePeriodWords() {
  const t = useTranslations('routine.common');
  const locale = useLocale() as Locale;
  return {
    ordinal: useCallback(
      (n: number | null, label: string | null) =>
        n === null ? (label ?? t('break')) : formatPeriodOrdinal(n, locale),
      [locale, t],
    ),
    time: useCallback(
      (start: string, end: string) => formatPeriodTime(start, end, locale),
      [locale],
    ),
  };
}

const STATE_TONE: Record<RoutineVersionState, PillTone> = {
  CURRENT: 'success',
  UPCOMING: 'info',
  PAST: 'neutral',
};

export function VersionStatePill({ state }: { state: RoutineVersionState }) {
  const t = useTranslations('routine.common');
  return (
    <Pill tone={STATE_TONE[state]} className="shrink-0">
      {t(`states.${state}`)}
    </Pill>
  );
}

/** "১ জানুয়ারি ২০২৬ থেকে ৩০ জুন ২০২৬". */
export function useValidity() {
  const t = useTranslations('routine.common');
  const locale = useLocale() as Locale;
  return useCallback(
    (v: Pick<RoutineVersionView, 'validFrom' | 'validTo'>) =>
      t('validity', { from: formatDate(v.validFrom, locale), to: formatDate(v.validTo, locale) }),
    [locale, t],
  );
}

export function RoutineLoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('routine.common');
  return (
    <Alert variant="destructive" data-testid="routine-load-error">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>{t('loadError')}</span>
        <Button variant="outline" size="sm" className="min-h-11" onClick={onRetry}>
          <RotateCcwIcon aria-hidden />
          {t('retry')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
