'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  CARD_IMPORT_MAX_ROWS,
  CARD_MAX_ACTIVE,
  formatCount,
  formatIdentifier,
  type DevicePersonRef,
  type KioskCardFormat,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { cardKeys } from '@/lib/devices/cards';
import { useErrorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

/*
 * Pieces the Cards panel (a student's page, a staff member's dialog) and the cards page share
 * (phase 2 item 9b-1). Only `devices.cards` and the root texts: the student's page and the staff
 * list load this without the devices screens' texts.
 */

/** A person (a holder, or who added or ended a card) in the UI language. */
export const holderName = (ref: { name: string; nameBn: string | null }, locale: Locale): string =>
  locale === 'bn' ? (ref.nameBn ?? ref.name) : ref.name;

/** A card number: ASCII digits, left to right, never translated. */
export function CardNo({ value, className }: { value: string; className?: string }) {
  return (
    <span dir="ltr" className={cn('font-mono tracking-wide tabular-nums', className)}>
      {formatIdentifier(value)}
    </span>
  );
}

/** "নাম (S-0123)": a holder and, for a student, their code. */
export function HolderText({ person }: { person: DevicePersonRef }) {
  const locale = useLocale() as Locale;
  return (
    <span>
      <span className="font-medium">{holderName(person, locale)}</span>
      {person.studentCode && (
        <span className="text-muted-foreground">
          {' ('}
          <span dir="ltr" className="whitespace-nowrap tabular-nums">
            {formatIdentifier(person.studentCode)}
          </span>
          {')'}
        </span>
      )}
    </span>
  );
}

/** "3 to 20 digits" / "hexadecimal characters (0–9, A–F)": what a card number looks like here. */
export function useFormatWords() {
  const t = useTranslations('devices.cards.format');
  return useCallback((format: KioskCardFormat) => t(format), [t]);
}

/**
 * Error text for the cards API. `format` names what a number looks like here (CARD_FORMAT);
 * `self` tells "already theirs" apart from "someone else's" (CARD_TAKEN).
 */
export function useCardsError() {
  const t = useTranslations('devices.cards.errors');
  const formatWords = useFormatWords();
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  return useCallback(
    (error: unknown, opts: { format?: KioskCardFormat; self?: DevicePersonRef } = {}): string => {
      if (error instanceof ApiError) {
        const body = error.body as
          | {
              holder?: DevicePersonRef | null;
              max?: number;
              column?: string;
              fileFormat?: KioskCardFormat;
              format?: KioskCardFormat;
            }
          | undefined;
        switch (error.code) {
          case 'CARD_FORMAT':
            return t('CARD_FORMAT', { format: formatWords(opts.format ?? 'DECIMAL') });
          case 'CARD_TAKEN': {
            const holder = body?.holder;
            if (!holder) return t('CARD_TAKEN_UNKNOWN');
            const name = holderName(holder, locale);
            const self = opts.self && opts.self.kind === holder.kind && opts.self.id === holder.id;
            return t(self ? 'CARD_TAKEN_SELF' : 'CARD_TAKEN', { name });
          }
          case 'CARD_LIMIT':
            return t('CARD_LIMIT', { max: formatCount(body?.max ?? CARD_MAX_ACTIVE, locale) });
          case 'TOO_MANY_ROWS':
            return t('TOO_MANY_ROWS', { max: formatCount(CARD_IMPORT_MAX_ROWS, locale) });
          case 'CARD_FORMAT_MISMATCH':
            return t('CARD_FORMAT_MISMATCH', {
              file: body?.fileFormat ?? 'DECIMAL',
              format: body?.format ?? 'HEX',
            });
          case 'MISSING_COLUMNS':
            return t('MISSING_COLUMNS', { column: body?.column ?? 'card_no' });
          case 'DEVICE_ID_NEEDED':
          case 'NOT_IN_ROSTER':
          case 'CARD_ENDED':
          case 'STALE':
          case 'NOT_STAFF':
          case 'FILE_MISSING':
          case 'FILE_TYPE':
          case 'FILE_INVALID':
          case 'FILE_EMPTY':
          case 'NO_DATA_ROWS':
            return t(error.code);
        }
        if (error.status === 413) return t('FILE_TOO_LARGE');
        if (error.status === 404) return t('notFound');
        if (error.status === 400) return t('invalid');
      }
      return describe(error);
    },
    [t, formatWords, locale, describe],
  );
}

/** After a card change: every cards list and panel, and the people screen (a device ID given). */
export function useInvalidateCards() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    for (const key of [cardKeys.all, 'attendance-device-people', 'attendance-device-collisions'])
      void queryClient.invalidateQueries({ queryKey: [key] });
  }, [queryClient]);
}
