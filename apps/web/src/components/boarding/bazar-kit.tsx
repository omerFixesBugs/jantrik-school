'use client';

import {
  formatCount,
  formatDate,
  formatTaka,
  type BazarCategory,
  type BazarEntryView,
  type BazarMethod,
  type BazarPhotoView,
} from '@jantrik/shared';
import { CircleXIcon, ImageIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import type { AuthClient } from '@/lib/auth/auth-client';
import { useAuthedImage, useImageErrorMessage } from '@/lib/authed-image';
import { bazarPersonName } from '@/lib/bazar';
import { cn } from '@/lib/utils';
import { useBoardingError } from './kit';

// The bazar ledger's shared pieces (build program item 8, docs/plans/bazar-ledger.md).

/** An API error in words: the ledger's codes, then the image codes, then boarding's and the usual. */
export function useBazarError() {
  const t = useTranslations('boarding.bazar.errors');
  const image = useImageErrorMessage();
  const boarding = useBoardingError();
  return useCallback(
    (error: unknown): string => {
      if (error instanceof ApiError && error.code) {
        if (t.has(error.code)) return t(error.code);
        if (error.code.startsWith('IMAGE_') || error.code === 'STORAGE_FULL') return image(error);
      }
      if (error instanceof ApiError && error.status === 413) return image(error);
      return boarding(error);
    },
    [t, image, boarding],
  );
}

export function useBazarLabels() {
  const tCategory = useTranslations('boarding.bazar.category');
  const tMethod = useTranslations('boarding.bazar.method');
  return {
    category: (c: BazarCategory) => tCategory(c),
    method: (m: BazarMethod) => tMethod(m),
  };
}

/** The route of an entry's memo photo (an authenticated image, docs/files.md). */
export const memoPath = (entryId: string, photoId: string) =>
  `/boarding/bazar/entries/${entryId}/photos/${photoId}`;

/** A memo photo as a thumbnail (its file id is the image cache's version). */
export function MemoThumb({
  entryId,
  photo,
  alt,
  className,
}: {
  entryId: string;
  photo: BazarPhotoView;
  alt: string;
  className?: string;
}) {
  const url = useAuthedImage(memoPath(entryId, photo.id), photo.fileId);
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element -- a blob URL of an authenticated image
    <img
      src={url}
      alt={alt}
      width={photo.width}
      height={photo.height}
      className={cn('bg-muted rounded-md border object-cover', className)}
      data-testid="bazar-memo-thumb"
    />
  ) : (
    <span
      className={cn(
        'bg-muted inline-flex items-center justify-center rounded-md border',
        className,
      )}
      aria-label={alt}
      role="img"
    >
      <ImageIcon aria-hidden className="text-muted-foreground size-5" />
    </span>
  );
}

/** One entry on the day's list: what, how much, who, the memos; a void is marked, not hidden. */
export function EntryCard({ entry }: { entry: BazarEntryView }) {
  const t = useTranslations('boarding.bazar.common');
  const locale = useLocale() as Locale;
  const labels = useBazarLabels();
  const voided = entry.status === 'VOID';
  return (
    <li>
      <Link
        href={`/boarding/bazar/entries/${entry.id}`}
        className={cn(
          'bg-card hover:bg-muted/50 flex min-h-(--control-h) flex-col gap-1 rounded-xl border p-3 transition-colors',
          'focus-visible:ring-ring focus-visible:ring-3 focus-visible:outline-none',
        )}
        data-testid="bazar-entry"
        data-status={entry.status}
      >
        <span className="flex items-start justify-between gap-3">
          <span className={cn('min-w-0 font-medium break-words', voided && 'line-through')}>
            {entry.items}
          </span>
          <span
            className={cn(
              'shrink-0 font-semibold tabular-nums',
              voided && 'text-muted-foreground line-through',
            )}
            data-testid="bazar-entry-amount"
          >
            {formatTaka(entry.amountPaisa, locale)}
          </span>
        </span>
        <span className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span>{labels.category(entry.category)}</span>
          <span>{t('boughtBy', { name: bazarPersonName(entry.buyer, locale) })}</span>
          {entry.shopName && <span>{t('at', { shop: entry.shopName })}</span>}
          {entry.photos.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <ImageIcon aria-hidden className="size-3.5" />
              {t('photos', {
                count: formatCount(entry.photos.length, locale),
                n: entry.photos.length,
              })}
            </span>
          )}
          {voided && (
            <span className="text-destructive inline-flex items-center gap-1 font-medium">
              <CircleXIcon aria-hidden className="size-3.5" />
              {t('voided')}
            </span>
          )}
        </span>
        {voided && entry.void && (
          <span className="text-muted-foreground text-xs break-words">{entry.void.reason}</span>
        )}
      </Link>
    </li>
  );
}

/** A date as the ledger shows it (long form). */
export function useBazarDate() {
  const locale = useLocale() as Locale;
  return (date: string) => formatDate(date, locale);
}

/** A CSV the API makes (with the access token), saved under `filename`. */
export async function downloadCsv(client: AuthClient, path: string, filename: string) {
  const blob = await client.download(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
