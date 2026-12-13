'use client';

import {
  DIARY_MAX_IMAGES,
  formatCount,
  type DiaryEntryResponse,
  type DiaryEntryView,
  type DiaryImageCopyResponse,
  type DiaryImageRef,
} from '@jantrik/shared';
import { CameraIcon, ImageIcon, XIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChooseImageButton, imageForm } from '@/components/image-upload';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useAuthedImage } from '@/lib/authed-image';
import { useErrorMessage } from '@/lib/hooks';

// Photos on diary entries (diary item 11, DI-1, docs/diary.md → Photos): at most 3 per entry,
// added after the entry is posted, uploaded only while online (one chosen offline waits here
// while the page stays open, HW-17), copied on the server to the "also post to" sections' entries,
// never printed.

/** Where a photo's bytes come from: staff by the entry, a guardian through their child. */
export const staffPhotoPath = (entryId: string) => (position: number) =>
  `/diary/entries/${entryId}/images/${position}`;
export const childPhotoPath = (childId: string, entryId: string) => (position: number) =>
  `/me/children/${childId}/diary/${entryId}/images/${position}`;

function Thumb({
  path,
  image,
  onRemove,
  disabled,
}: {
  path: string;
  image: DiaryImageRef;
  onRemove?: () => void;
  disabled?: boolean;
}) {
  const t = useTranslations('diary.photos');
  const locale = useLocale() as Locale;
  const url = useAuthedImage(path, image.id);
  const alt = t('alt', { n: formatCount(image.position, locale) });
  return (
    <li className="relative" data-testid="diary-photo" data-position={image.position}>
      {url ? (
        <a href={url} target="_blank" rel="noopener" aria-label={`${alt}: ${t('open')}`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a blob URL of an authenticated image */}
          <img
            src={url}
            alt={alt}
            width={image.width}
            height={image.height}
            className="bg-muted aspect-[4/3] w-full rounded-md border object-cover"
          />
        </a>
      ) : (
        <span
          role="img"
          aria-label={alt}
          className="bg-muted inline-flex aspect-[4/3] w-full items-center justify-center rounded-md border"
        >
          <ImageIcon aria-hidden className="text-muted-foreground size-5" />
        </span>
      )}
      {onRemove && (
        <Button
          type="button"
          variant="secondary"
          size="icon"
          className="absolute end-1 top-1 size-11"
          aria-label={t('remove', { n: formatCount(image.position, locale) })}
          disabled={disabled}
          onClick={onRemove}
          data-testid="diary-photo-remove"
        >
          <XIcon aria-hidden />
        </Button>
      )}
    </li>
  );
}

/** An entry's photos as thumbnails, each opening full size. */
export function DiaryPhotos({
  images,
  pathOf,
  onRemove,
  disabled,
}: {
  images: DiaryImageRef[];
  pathOf: (position: number) => string;
  onRemove?: (position: number) => void;
  disabled?: boolean;
}) {
  if (images.length === 0) return null;
  return (
    <ul className="grid max-w-sm grid-cols-3 gap-2 print:hidden" data-testid="diary-photos">
      {images.map((image) => (
        <Thumb
          key={image.id}
          path={pathOf(image.position)}
          image={image}
          onRemove={onRemove && (() => onRemove(image.position))}
          disabled={disabled}
        />
      ))}
    </ul>
  );
}

/** The copy after "also post to": the entry's photos onto these entries (none: nothing sent). */
export function useCopyPhotos(onChanged: (entries: DiaryEntryView[]) => void) {
  const { client } = useAuth();
  const describe = usePhotoError();
  return useCallback(
    async (entryId: string, entryIds: string[]) => {
      if (entryIds.length === 0) return;
      try {
        const res = await client.api<DiaryImageCopyResponse>(
          `/diary/entries/${entryId}/images/copy`,
          { method: 'POST', json: { entryIds } },
        );
        onChanged(res.entries);
      } catch (error) {
        toast.error(describe(error));
      }
    },
    [client, describe, onChanged],
  );
}

function usePhotoError() {
  const t = useTranslations('diary.photos');
  const describe = useErrorMessage();
  return useCallback(
    (error: unknown) =>
      error instanceof ApiError && error.code === 'DIARY_STORAGE_FULL'
        ? t('full')
        : t('failed', { error: describe(error) }),
    [t, describe],
  );
}

/**
 * A posted entry's photos for its writers: add (the camera or the gallery, shrunk in the browser
 * first), remove, and after each change the copy to `copyTo()` (the "also post to" sections'
 * entries of this pair and kind).
 */
export function DiaryPhotoEditor({
  entry,
  copyTo,
  onChanged,
  disabled,
}: {
  entry: DiaryEntryView;
  copyTo: () => string[];
  onChanged: (entries: DiaryEntryView[]) => void;
  disabled: boolean;
}) {
  const t = useTranslations('diary.photos');
  const { client } = useAuth();
  const describe = usePhotoError();
  const copy = useCopyPhotos(onChanged);
  const [busy, setBusy] = useState(false);
  // Photos chosen while offline: sent when the connection is back, while this page stays open.
  const [waiting, setWaiting] = useState<File[]>([]);
  // The photos as last answered (an upload right after another picks the next free position).
  const images = useRef(entry.images);
  useEffect(() => {
    images.current = entry.images;
  }, [entry.images]);

  const upload = useCallback(
    async (file: File): Promise<'done' | 'offline' | 'failed'> => {
      const taken = new Set(images.current.map((i) => i.position));
      const position = [1, 2, 3].find((p) => !taken.has(p));
      if (!position) return 'failed';
      try {
        const res = await client.api<DiaryEntryResponse>(
          `/diary/entries/${entry.id}/images/${position}`,
          { method: 'PUT', body: imageForm(file) },
        );
        images.current = res.entry.images;
        onChanged([res.entry]);
        await copy(entry.id, copyTo());
        return 'done';
      } catch (error) {
        if (error instanceof NetworkError) return 'offline';
        toast.error(describe(error));
        return 'failed';
      }
    },
    [client, entry.id, onChanged, copy, copyTo, describe],
  );

  const add = async (file: File) => {
    if (!navigator.onLine) {
      setWaiting((w) => [...w, file]);
      return;
    }
    setBusy(true);
    const result = await upload(file);
    if (result === 'offline') setWaiting((w) => [...w, file]);
    setBusy(false);
  };

  useEffect(() => {
    if (waiting.length === 0) return;
    const flush = async () => {
      setBusy(true);
      const left: File[] = [];
      for (const file of waiting) {
        if ((await upload(file)) === 'offline') left.push(file);
      }
      setWaiting(left);
      setBusy(false);
    };
    window.addEventListener('online', flush);
    return () => window.removeEventListener('online', flush);
  }, [waiting, upload]);

  const remove = async (position: number) => {
    setBusy(true);
    try {
      const res = await client.api<DiaryEntryResponse>(
        `/diary/entries/${entry.id}/images/${position}`,
        { method: 'DELETE' },
      );
      images.current = res.entry.images;
      onChanged([res.entry]);
      await copy(entry.id, copyTo());
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const room = DIARY_MAX_IMAGES - entry.images.length - waiting.length > 0;
  return (
    <div className="flex flex-col gap-2" data-testid="diary-photo-editor">
      <DiaryPhotos
        images={entry.images}
        pathOf={staffPhotoPath(entry.id)}
        onRemove={disabled ? undefined : (p) => void remove(p)}
        disabled={busy}
      />
      {waiting.length > 0 && (
        <p
          className="text-muted-foreground text-sm"
          role="status"
          data-testid="diary-photo-waiting"
        >
          {t('waiting')}
        </p>
      )}
      {!disabled && room && (
        <div className="flex flex-wrap gap-2 print:hidden">
          <ChooseImageButton
            opaque
            capture="environment"
            onChoose={(file) => void add(file)}
            onTooLarge={() => toast.error(t('tooLarge'))}
            disabled={busy}
            testId="diary-photo-take"
          >
            <CameraIcon aria-hidden />
            {t('take')}
          </ChooseImageButton>
          <ChooseImageButton
            opaque
            onChoose={(file) => void add(file)}
            onTooLarge={() => toast.error(t('tooLarge'))}
            disabled={busy}
            testId="diary-photo-choose"
          >
            {t('choose')}
          </ChooseImageButton>
        </div>
      )}
    </div>
  );
}
