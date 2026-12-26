import {
  WEBSITE_LIMITS as L,
  WEBSITE_PERSON_GROUPS,
  isPlainText,
  safeHref,
  websitePageBytes,
  type BiText,
  type WebsiteBlock,
  type WebsiteBlockType,
} from '@jantrik/shared';
import { ApiError } from '@/lib/api/errors';

/**
 * The page editor's working copy (phase 2 item 8c): each block with a key of its own, so a moved
 * block keeps its fields (and what is typed in them) as React moves it.
 */
export interface DraftBlock {
  key: string;
  block: WebsiteBlock;
}

let lastKey = 0;
const nextKey = () => `b${++lastKey}`;

export const toDraft = (blocks: readonly WebsiteBlock[]): DraftBlock[] =>
  blocks.map((block) => ({ key: nextKey(), block }));

export const draftBlocks = (draft: readonly DraftBlock[]): WebsiteBlock[] =>
  draft.map((d) => d.block);

const empty = (): BiText => ({ bn: '', en: '' });

/** A new block of a type, to be filled in (a picture block starts on the gallery's first). */
export function newBlock(type: WebsiteBlockType, firstPicture: string | null): DraftBlock {
  const block: WebsiteBlock = (() => {
    switch (type) {
      case 'heading':
        return { type, text: empty() };
      case 'text':
        return { type, text: empty() };
      case 'image':
        return { type, itemId: firstPicture ?? '' };
      case 'list':
        return { type, items: [empty()] };
      case 'link':
        return { type, label: empty(), url: '' };
      case 'contact':
        return { type };
      case 'posts':
        return { type, count: 5 };
      case 'gallery':
        return { type, album: null, count: 6 };
      case 'people':
        return { type, group: null };
    }
  })();
  return { key: nextKey(), block };
}

/** The list with the item at `from` moved by `by` places (unchanged when it would leave the list). */
export function moveItem<T>(list: readonly T[], from: number, by: number): T[] {
  const to = from + by;
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item!);
  return out;
}

/*
 * The editor's own check of a block, before it is sent: the rules of websiteBlockSchema (the
 * browser never loads zod, docs/design.md → Performance budget), which the API applies again; its
 * 400 names the block too (problemsFromError). blocks.test.ts holds the two to the same answers.
 */
const chars = (v: string) => [...v.replace(/\r\n?/g, '\n').trim()].length;
const textOk = (v: string, max: number, breaks: boolean) =>
  isPlainText(v.replace(/\r\n?/g, '\n'), breaks) && chars(v) <= max;
const biOk = (t: BiText, max: number, breaks = false) =>
  /\S/u.test(t.bn) && textOk(t.bn, max, breaks) && textOk(t.en, max, breaks);
const countOk = (n: number, max: number) => Number.isInteger(n) && n >= 1 && n <= max;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** websiteUrlSchema: at most L.url characters as typed, and as safeHref normalises it. */
const urlOk = (url: string) =>
  [...url.trim()].length <= L.url && (safeHref(url.trim())?.length ?? Infinity) <= L.url;

export function blockOk(b: WebsiteBlock): boolean {
  switch (b.type) {
    case 'heading':
      return biOk(b.text, L.heading);
    case 'text':
      return biOk(b.text, L.text, true);
    case 'image':
      return UUID.test(b.itemId);
    case 'list':
      return (
        b.items.length >= 1 &&
        b.items.length <= L.listItems &&
        b.items.every((i) => biOk(i, L.listItem))
      );
    case 'link':
      return biOk(b.label, L.linkLabel) && urlOk(b.url);
    case 'contact':
      return true;
    case 'posts':
      return countOk(b.count, L.postsInBlock);
    case 'gallery':
      return (b.album === null || textOk(b.album, L.album, false)) && countOk(b.count, L.pictures);
    case 'people':
      return b.group === null || (WEBSITE_PERSON_GROUPS as readonly string[]).includes(b.group);
    default:
      return false;
  }
}

/**
 * The picture blocks whose picture is no longer in the gallery (deleted since, P2-8c.13): the API
 * refuses the save with 422 PICTURE_NOT_FOUND, so the editor says so on the block first.
 */
export function missingPictures(
  blocks: readonly WebsiteBlock[],
  pictureIds: ReadonlySet<string>,
): Set<number> {
  const out = new Set<number>();
  blocks.forEach((b, i) => {
    if (b.type === 'image' && UUID.test(b.itemId) && !pictureIds.has(b.itemId)) out.add(i);
  });
  return out;
}

/**
 * The blocks the API would refuse (by position): the editor marks them and does not send. With
 * the gallery's ids, a picture block whose picture was deleted is one of them.
 */
export function blockProblems(
  blocks: readonly WebsiteBlock[],
  pictureIds?: ReadonlySet<string>,
): Set<number> {
  const out = pictureIds ? missingPictures(blocks, pictureIds) : new Set<number>();
  blocks.forEach((b, i) => {
    if (!blockOk(b)) out.add(i);
  });
  return out;
}

/**
 * The page's size as the API counts it (UTF-8 bytes of its blocks' JSON), against the budget
 * under the 100 KB body limit (P8-x6): the editor shows it as one types and does not send a page
 * over it (400 `page_too_big`).
 */
export function pageSize(blocks: readonly WebsiteBlock[]): {
  bytes: number;
  max: number;
  over: boolean;
  near: boolean;
} {
  const bytes = websitePageBytes(blocks);
  return { bytes, max: L.pageBytes, over: bytes > L.pageBytes, near: bytes > L.pageBytes * 0.8 };
}

/** Bytes as whole kilobytes (1000 bytes), rounded up so a page just over shows over. */
export const kilobytes = (bytes: number) => Math.ceil(bytes / 1000);

/** A 400 whose errors say the page is over its byte budget. */
export function pageTooBigError(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.status !== 400) return false;
  const errors = (e.body as { errors?: { message?: string }[] } | null)?.errors ?? [];
  return errors.some((err) => err.message === 'page_too_big');
}

/** The blocks a 400 names (its field paths `blocks.<n>.…`). */
export function problemsFromError(e: unknown): Set<number> {
  const out = new Set<number>();
  if (!(e instanceof ApiError) || e.status !== 400) return out;
  const errors = (e.body as { errors?: { path?: string }[] } | null)?.errors ?? [];
  for (const err of errors) {
    const m = /^blocks\.(\d+)/.exec(err.path ?? '');
    if (m) out.add(Number(m[1]));
  }
  return out;
}

/** A count field's value, kept within the block's limits. */
export function clampCount(value: string, max: number): number {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return 1;
  return Math.min(Math.max(n, 1), max);
}

export const MAX_POSTS_IN_BLOCK = L.postsInBlock;
export const MAX_PICTURES_IN_BLOCK = L.pictures;

/** The gallery's albums (by their Bangla name, as a gallery block names one), in first-seen order. */
export function albumsOf(pictures: readonly { album: BiText }[]): string[] {
  return [...new Set(pictures.map((p) => p.album.bn))];
}

/** Each picture's number within its album (1, 2, …), to name it where there is no caption. */
export function pictureNumbers(
  pictures: readonly { id: string; album: BiText }[],
): Map<string, number> {
  const seen = new Map<string, number>();
  const out = new Map<string, number>();
  for (const p of pictures) {
    const n = (seen.get(p.album.bn) ?? 0) + 1;
    seen.set(p.album.bn, n);
    out.set(p.id, n);
  }
  return out;
}
