'use client';

import { formatCount, type HifzQuality, type HifzSpan } from '@jantrik/shared';
import { RotateCcwIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { cn } from '@/lib/utils';

// Hifz words used everywhere (the ustad's day, reports, the guardian's dashboard): only the
// `hifz.common` texts, so the dashboard loads nothing more.

/** "৭ পারা, পৃষ্ঠা ১২–১৩", "১–৩ পারা": a lesson's span in words (Bangla digits in bn). */
export function useSpanText() {
  const t = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  return (s: HifzSpan): string => {
    const f = (n: number) => formatCount(n, locale);
    if (s.paraFrom === s.paraTo) {
      if (s.pageFrom === null && s.pageTo === null) return t('spanPara', { para: f(s.paraFrom) });
      if (s.pageFrom !== null && s.pageTo !== null && s.pageFrom !== s.pageTo)
        return t('spanPages', { para: f(s.paraFrom), from: f(s.pageFrom), to: f(s.pageTo) });
      return t('spanPage', { para: f(s.paraFrom), from: f(s.pageFrom ?? s.pageTo ?? 1) });
    }
    if (s.pageFrom === null && s.pageTo === null)
      return t('spanParas', { from: f(s.paraFrom), to: f(s.paraTo) });
    return t('spanAcross', {
      fromPara: f(s.paraFrom),
      fromPage: f(s.pageFrom ?? 1),
      toPara: f(s.paraTo),
      toPage: f(s.pageTo ?? 1),
    });
  };
}

export const QUALITY_TONE: Record<HifzQuality, string> = {
  GOOD: 'bg-success-soft text-success border-success/40',
  FAIR: 'bg-info-soft text-info border-info/40',
  WEAK: 'bg-warning-soft text-warning border-warning/40',
  REPEAT: 'bg-destructive-soft text-destructive border-destructive/40',
};

/** A quality as a small pill (word and colour). */
export function QualityPill({ quality }: { quality: HifzQuality }) {
  const t = useTranslations('hifz.common');
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
        QUALITY_TONE[quality],
      )}
    >
      {t(`quality.${quality}`)}
    </span>
  );
}

/** A part that failed to load, with a retry. */
export function HifzLoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('hifz.common');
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
