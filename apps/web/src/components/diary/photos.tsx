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
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ChooseImageButton, imageForm } from '@/components/image-upload';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useAuthedImage } from '@/lib/authed-image';
import { photoQueue, usePhotoQueue, type PhotoSend } from '@/lib/diary/photo-queue';
import { useErrorMessage } from '@/lib/hooks';

// Photos on diary entries (diary item 11, DI-1, docs/diary.md → Photos): at most 3 per entry,
// added after the entry is posted, uploaded only while online (one chosen offline waits in the
// page's queue while the page stays open, HW-17), copied on the server to the "also post to"
// sections' copies of the entry, never printed.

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
  onRemove?: (image: DiaryImageRef) => void;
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
          onRemove={onRemove && (() => onRemove(image))}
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
    async (entryId: string, entryIds: readonly string[]) => {
      if (entryIds.length === 0) return;
      try {
        const res = await client.api<DiaryImageCopyResponse>(
          `/diary/entries/${entryId}/images/copy`,
          { method: 'POST', json: { entryIds: [...entryIds] } },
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

/** The free position to try first (null: the entry has its 3). */
const freePosition = (images: readonly DiaryImageRef[]) => {
  const taken = new Set(images.map((i) => i.position));
  return [1, 2, 3].find((p) => !taken.has(p)) ?? null;
};

/**
 * One photo into the entry's first free position, never over another writer's (`expect=empty`):
 * when one was taken meanwhile, the answer's photos give the next one to try.
 */
async function sendPhoto(
  client: ReturnType<typeof useAuth>['client'],
  entryId: string,
  file: File,
  known: readonly DiaryImageRef[],
): Promise<DiaryEntryView | 'full'> {
  let images = known;
  for (let attempt = 0; attempt <= DIARY_MAX_IMAGES; attempt++) {
    const position = freePosition(images);
    if (position === null) return 'full';
    try {
      const res = await client.api<DiaryEntryResponse>(
        `/diary/entries/${entryId}/images/${position}?expect=empty`,
        { method: 'PUT', body: imageForm(file) },
      );
      return res.entry;
    } catch (error) {
      const now = takenAnswer(error);
      if (!now) throw error;
      images = now.images;
    }
  }
  return 'full';
}

/** The entry as it is now, from a 409 POSITION_TAKEN (null: another error). */
function takenAnswer(error: unknown): DiaryEntryView | null {
  if (!(error instanceof ApiError) || error.code !== 'POSITION_TAKEN') return null;
  return (error.body as { entry?: DiaryEntryView } | undefined)?.entry ?? null;
}

/**
 * The day screen's sender for the page's photo queue (lib/diary/photo-queue.ts): uploads, then
 * copies to the "also post to" entries chosen with the photo. Tried again when the connection or
 * the tab comes back, and every 30 s while photos wait.
 */
export function usePhotoSender(
  onChanged: (entries: DiaryEntryView[]) => void,
  imagesOf: (entryId: string) => readonly DiaryImageRef[],
) {
  const t = useTranslations('diary.photos');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const describe = usePhotoError();
  const copy = useCopyPhotos(onChanged);
  useEffect(() => {
    // Each entry's photos as last answered, so the next waiting photo starts at a free position.
    const latest = new Map<string, readonly DiaryImageRef[]>();
    const send: PhotoSend = async (photo) => {
      try {
        const known = latest.get(photo.entryId) ?? imagesOf(photo.entryId);
        const result = await sendPhoto(client, photo.entryId, photo.file, known);
        if (result === 'full') {
          toast.error(t('noRoom', { max: formatCount(DIARY_MAX_IMAGES, locale) }));
          return 'dropped';
        }
        latest.set(photo.entryId, result.images);
        onChanged([result]);
        await copy(photo.entryId, photo.copyTo);
        return 'sent';
      } catch (error) {
        if (error instanceof NetworkError) return 'offline';
        toast.error(describe(error));
        return 'dropped';
      }
    };
    const detach = photoQueue.attach(send);
    const retry = () => void photoQueue.flush();
    const onVisible = () => {
      if (document.visibilityState === 'visible') retry();
    };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(retry, 30_000);
    return () => {
      detach();
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [client, onChanged, imagesOf, copy, describe, t, locale]);
}

/**
 * A posted entry's photos for its writers: add (the camera or the gallery, shrunk in the browser
 * first; through the page's queue, so one chosen offline waits for the connection), remove, and
 * after each change the copy to `copyTo()` (the "also post to" sections' copies of this entry).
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
  const [removing, setRemoving] = useState(false);
  const queue = usePhotoQueue();
  const waiting = queue.items.filter((p) => p.entryId === entry.id).length;

  const add = (file: File) => photoQueue.add(entry.id, file, copyTo());

  const remove = async (image: DiaryImageRef) => {
    setRemoving(true);
    try {
      const res = await client.api<DiaryEntryResponse>(
        `/diary/entries/${entry.id}/images/${image.position}?expect=${image.id}`,
        { method: 'DELETE' },
      );
      onChanged([res.entry]);
      await copy(entry.id, copyTo());
    } catch (error) {
      const now = takenAnswer(error);
      if (now) {
        onChanged([now]);
        toast.error(t('changed'));
      } else {
        toast.error(describe(error));
      }
    } finally {
      setRemoving(false);
    }
  };

  const busy = removing || (queue.sending && waiting > 0);
  const room = DIARY_MAX_IMAGES - entry.images.length - waiting > 0;
  return (
    <div className="flex flex-col gap-2" data-testid="diary-photo-editor">
      <DiaryPhotos
        images={entry.images}
        pathOf={staffPhotoPath(entry.id)}
        onRemove={disabled ? undefined : (image) => void remove(image)}
        disabled={busy}
      />
      {waiting > 0 && (
        <p
          className="text-muted-foreground text-sm"
          role="status"
          data-testid="diary-photo-waiting"
        >
          {queue.sending ? t('sending') : t('waiting')}
        </p>
      )}
      {!disabled && room && (
        <div className="flex flex-wrap gap-2 print:hidden">
          <ChooseImageButton
            opaque
            capture="environment"
            onChoose={add}
            onTooLarge={() => toast.error(t('tooLarge'))}
            disabled={busy}
            testId="diary-photo-take"
          >
            <CameraIcon aria-hidden />
            {t('take')}
          </ChooseImageButton>
          <ChooseImageButton
            opaque
            onChoose={add}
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
