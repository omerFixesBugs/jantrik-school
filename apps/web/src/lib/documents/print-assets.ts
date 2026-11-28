import type { DocumentFont, Layout } from '@jantrik/shared';

// Pure helpers of the document print page (sprint 1 P8, review focus 4): photos 20 a request,
// scaled in the browser to the size they print at, and the faces a template uses. The hook that
// fetches is use-print-assets.ts.

/** Print resolution photos are scaled to. */
export const PRINT_DPI = 300;

/** `ids` in groups of `size` (the photo route takes at most 20). */
export function chunk<T>(ids: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** Pixels at 300 dpi for a length in 0.1 mm. */
export const printPixels = (tenthsMm: number): number => Math.ceil((tenthsMm / 254) * PRINT_DPI);

/**
 * The box (in pixels at 300 dpi) the largest student photo of the template prints in, front or
 * back; null when no side shows the photo (then none is fetched).
 */
export function photoPrintBox(sides: (Layout | null)[]): { width: number; height: number } | null {
  let box: { width: number; height: number } | null = null;
  for (const side of sides) {
    for (const e of side?.elements ?? []) {
      if (e.type !== 'image' || e.source !== 'student.photo') continue;
      // A quarter turn prints the box's height across.
      const turned = e.rotate === 90 || e.rotate === 270;
      const width = printPixels(turned ? e.h : e.w);
      const height = printPixels(turned ? e.w : e.h);
      if (!box || width * height > box.width * box.height) box = { width, height };
    }
  }
  return box;
}

/** The institute images a template shows. */
export function institutionImages(sides: (Layout | null)[]): ('logo' | 'signature' | 'seal')[] {
  const used = new Set<'logo' | 'signature' | 'seal'>();
  for (const side of sides) {
    for (const e of side?.elements ?? []) {
      if (e.type !== 'image') continue;
      if (e.source === 'institute.logo') used.add('logo');
      if (e.source === 'institute.signature') used.add('signature');
      if (e.source === 'institute.seal') used.add('seal');
    }
  }
  return [...used];
}

/** Each face and weight the template's text uses, so the page can wait for them. */
export function usedFaces(sides: (Layout | null)[]): { font: DocumentFont; weight: number }[] {
  const seen = new Map<string, { font: DocumentFont; weight: number }>();
  for (const side of sides) {
    for (const e of side?.elements ?? []) {
      if (e.type === 'text') seen.set(`${e.font}:${e.weight}`, { font: e.font, weight: e.weight });
    }
  }
  return [...seen.values()];
}

/**
 * The size to scale a photo to: it fits `box` by covering it (the element may crop), never
 * larger than the photo itself; null when the photo is already small enough.
 */
export function scaledSize(
  photo: { width: number; height: number },
  box: { width: number; height: number },
): { width: number; height: number } | null {
  const scale = Math.max(box.width / photo.width, box.height / photo.height);
  if (scale >= 1) return null;
  return {
    width: Math.max(1, Math.round(photo.width * scale)),
    height: Math.max(1, Math.round(photo.height * scale)),
  };
}

/**
 * The images of a photo batch answer: the parts named by a requested student id that are
 * images. Anything else in the answer is ignored.
 */
export function photoParts(form: FormData, requested: readonly string[]): Map<string, Blob> {
  const wanted = new Set(requested);
  const out = new Map<string, Blob>();
  for (const [name, value] of form.entries()) {
    if (!wanted.has(name) || typeof value === 'string') continue;
    if (!/^image\/(jpeg|png|webp)$/.test(value.type)) continue;
    out.set(name, value);
  }
  return out;
}

/** Only object URLs this page made: the renderer never takes another address. */
export const isObjectUrl = (url: unknown): url is string =>
  typeof url === 'string' && url.startsWith('blob:');

/** Where the images of one print stand: for which data (`key`), what is ready, what failed. */
export interface LoadState<K> {
  /** The print data this load is for (its identity); null before any. */
  key: K | null;
  institute: Readonly<Record<string, string | null>>;
  photos: ReadonlyMap<string, string>;
  /** Photos ready. */
  loaded: number;
  done: boolean;
  failed: boolean;
}

export const EMPTY_LOAD: LoadState<never> = {
  key: null,
  institute: {},
  photos: new Map(),
  loaded: 0,
  done: false,
  failed: false,
};

/**
 * The load as it stands for `key`: the state when it is that data's, else a fresh one (nothing
 * ready, nothing failed). Another part's data never inherits the previous part's "done" (review
 * round 2 of #41).
 */
export function currentLoad<K>(state: LoadState<K>, key: K | null | undefined): LoadState<K> {
  return state.key === (key ?? null) ? state : { ...EMPTY_LOAD, key: key ?? null };
}
