'use client';

import type { DocumentKind } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState, type RefCallback } from 'react';
import { ApiError } from '@/lib/api/errors';
import { useErrorMessage } from '@/lib/hooks';

// Documents in the web app (sprint 1 P8): query keys, the error words, a screen scale for pages.

export const documentKeys = {
  all: (tenantId: string | undefined) => ['documents', tenantId] as const,
  templates: (tenantId: string | undefined, kind: DocumentKind | 'all', archived: boolean) =>
    ['documents', tenantId, 'templates', kind, archived] as const,
  presets: (tenantId: string | undefined) => ['documents', tenantId, 'presets'] as const,
};

/** The order kinds are listed in. */
export const KIND_ORDER: DocumentKind[] = [
  'ID_CARD',
  'ADMIT_CARD',
  'MARKSHEET',
  'TC',
  'TESTIMONIAL',
];

/** An API error in the documents' words (their codes), else the usual message. */
export function useDocumentError() {
  const t = useTranslations('documents.common.errors');
  const describe = useErrorMessage();
  return useCallback(
    (e: unknown): string =>
      e instanceof ApiError && e.code && t.has(e.code) ? t(e.code) : describe(e),
    [t, describe],
  );
}

/** CSS pixels per millimetre (96 dpi). */
export const PX_PER_MM = 96 / 25.4;

/**
 * A screen scale (CSS zoom, at most 1) so a page `widthMm` wide fits its container: an A4 sheet
 * on a 390 px phone. Print ignores it (globals.css sets zoom 1 on paper).
 */
export function useFitZoom(widthMm: number): [RefCallback<HTMLElement>, number] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    if (!el) return;
    const fit = () => {
      const available = el.clientWidth;
      if (available > 0) setZoom(Math.min(1, available / (widthMm * PX_PER_MM)));
    };
    // The observer reports the first size as soon as it starts.
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, widthMm]);
  return [setEl, zoom];
}
