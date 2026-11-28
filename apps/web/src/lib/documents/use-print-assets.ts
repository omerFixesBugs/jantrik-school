'use client';

import { PHOTOS_PER_REQUEST, type IdCardPrintData } from '@jantrik/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SideImages } from '@/components/documents/document-side';
import { useAuth } from '@/lib/auth/auth-provider';
import {
  EMPTY_LOAD,
  chunk,
  currentLoad,
  institutionImages,
  photoParts,
  photoPrintBox,
  scaledSize,
  type LoadState,
} from './print-assets';

// The images of one print (sprint 1 P8, review focus 4): the institute's logo, signature and seal
// from their routes, the photos 20 a request (POST /documents/photos), each scaled in the browser
// to the size it prints at (300 dpi) and decoded before the page may print. Every object URL is
// this page's own and lives until the page closes (no shared cache that could revoke one).

export interface PrintAssets {
  institute: SideImages;
  photos: ReadonlyMap<string, string>;
  /** Photos ready, of how many. */
  loaded: number;
  total: number;
  done: boolean;
  failed: boolean;
}

/** A blob scaled down to cover `box` (JPEG), or the blob itself when it is small enough. */
async function scaled(blob: Blob, box: { width: number; height: number }): Promise<Blob> {
  if (typeof createImageBitmap !== 'function') return blob;
  try {
    const bitmap = await createImageBitmap(blob);
    const size = scaledSize({ width: bitmap.width, height: bitmap.height }, box);
    if (!size) {
      bitmap.close();
      return blob;
    }
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return blob;
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    bitmap.close();
    return await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b ?? blob), 'image/jpeg', 0.9),
    );
  } catch {
    return blob;
  }
}

export function usePrintAssets(data: IdCardPrintData | undefined): PrintAssets {
  const { client } = useAuth();
  const urls = useRef<string[]>([]);
  const [state, setState] = useState<LoadState<IdCardPrintData>>(EMPTY_LOAD);
  // The load of this data only: another part's data starts empty (not done, nothing failed, no
  // photos), whatever the last one reached (review round 2 of #41). The page also remounts its
  // body per part; this keeps the hook right on its own.
  const load = currentLoad(state, data);

  // Every URL made here is revoked when the page goes, not before.
  useEffect(() => {
    const made = urls.current;
    return () => made.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  useEffect(() => {
    if (!data) return;
    let live = true;
    // Changes to this data's load; a late answer for other data changes nothing.
    const update = (change: Partial<LoadState<IdCardPrintData>>) =>
      setState((s) => (live ? { ...currentLoad(s, data), ...change } : s));
    const decoded = async (blob: Blob): Promise<string> => {
      const url = URL.createObjectURL(blob);
      urls.current.push(url);
      const img = new Image();
      img.src = url;
      await img.decode().catch(() => undefined);
      return url;
    };
    void (async () => {
      const sides = [data.template.front, data.template.back];
      const box = photoPrintBox(sides);
      const wanted = box ? data.students.filter((s) => s.photo).map((s) => s.student.id) : [];
      let failed = false;

      const institute: Record<string, string | null> = {};
      for (const slot of institutionImages(sides)) {
        if (!data.common.images[slot]) continue;
        try {
          institute[`institute.${slot}`] = await decoded(
            await client.download(`/institute/profile/${slot}`),
          );
        } catch {
          failed = true;
        }
      }
      if (!live) return;
      update({ institute });

      const photos = new Map<string, string>();
      for (const group of chunk(wanted, PHOTOS_PER_REQUEST)) {
        try {
          const form = await client.formData('/documents/photos', {
            method: 'POST',
            json: { studentIds: group },
          });
          for (const [id, blob] of photoParts(form, group)) {
            photos.set(id, await decoded(await scaled(blob, box!)));
          }
        } catch {
          failed = true;
        }
        if (!live) return;
        update({ photos: new Map(photos), loaded: photos.size });
      }
      update({ done: true, failed });
    })();
    return () => {
      live = false;
    };
  }, [client, data]);

  // How many photos the print waits for: the students with one, when a side shows the photo.
  const total = useMemo(
    () =>
      data && photoPrintBox([data.template.front, data.template.back])
        ? data.students.filter((s) => s.photo).length
        : 0,
    [data],
  );
  return {
    institute: load.institute,
    photos: load.photos,
    loaded: load.loaded,
    total,
    done: load.done,
    failed: load.failed,
  };
}
