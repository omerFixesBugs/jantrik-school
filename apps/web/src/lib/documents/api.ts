'use client';

import type { DocumentKind } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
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

export { PX_PER_MM, useFitZoom } from './fit-zoom';
