import {
  WEBSITE_BLOCK_TYPES,
  WEBSITE_LIMITS,
  websiteBlockSchema,
  websiteBlocksSchema,
  type WebsiteBlock,
} from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  albumsOf,
  blockOk,
  blockProblems,
  clampCount,
  draftBlocks,
  kilobytes,
  missingPictures,
  moveItem,
  newBlock,
  pageSize,
  pageTooBigError,
  pictureNumbers,
  problemsFromError,
  toDraft,
} from './blocks';

const PIC = '0194d1a8-0000-7000-8000-000000000002';

describe('the page editor’s blocks', () => {
  it('a new block of each type is one the schema takes once its text is written', () => {
    for (const type of WEBSITE_BLOCK_TYPES) {
      const { block } = newBlock(type, PIC);
      const filled = JSON.parse(
        JSON.stringify(block)
          .replaceAll('"bn":""', '"bn":"লেখা"')
          .replace('"url":""', '"url":"https://example.org"'),
      ) as WebsiteBlock;
      expect(websiteBlockSchema.safeParse(filled).success, type).toBe(true);
    }
  });

  it('marks the blocks the API would refuse: empty text, a javascript: link, no picture', () => {
    const blocks: WebsiteBlock[] = [
      { type: 'heading', text: { bn: 'স্বাগতম', en: '' } },
      { type: 'text', text: { bn: '', en: '' } },
      { type: 'link', label: { bn: 'দেখুন', en: '' }, url: 'javascript:alert(1)' },
      { type: 'image', itemId: '' },
      { type: 'posts', count: 5 },
    ];
    expect([...blockProblems(blocks)]).toEqual([1, 2, 3]);
  });

  it('answers as the API’s schema does (the browser never loads zod)', () => {
    const bi = (bn: string, en = '') => ({ bn, en });
    const long = (n: number) => 'ক'.repeat(n);
    const samples: WebsiteBlock[] = [
      { type: 'heading', text: bi('স্বাগতম') },
      { type: 'heading', text: bi('') },
      { type: 'heading', text: bi('  ') },
      { type: 'heading', text: bi(long(120)) },
      { type: 'heading', text: bi(long(121)) },
      { type: 'heading', text: bi('দুই\nলাইন') },
      { type: 'heading', text: bi('ঠিক', long(121)) },
      { type: 'heading', text: bi('\u202eউল্টো') },
      { type: 'text', text: bi('দুই\r\nলাইন') },
      { type: 'text', text: bi(long(3000)) },
      { type: 'text', text: bi(long(3001)) },
      { type: 'text', text: bi('ঘণ্টা\u0007') },
      { type: 'image', itemId: PIC },
      { type: 'image', itemId: '' },
      { type: 'image', itemId: 'not-an-id' },
      { type: 'list', items: [] },
      { type: 'list', items: [bi('এক'), bi('দুই')] },
      { type: 'list', items: [bi('এক'), bi('')] },
      { type: 'list', items: Array.from({ length: 21 }, () => bi('লাইন')) },
      { type: 'link', label: bi('দেখুন'), url: 'https://example.org' },
      { type: 'link', label: bi('দেখুন'), url: 'http://example.org/a b' },
      { type: 'link', label: bi('দেখুন'), url: 'javascript:alert(1)' },
      { type: 'link', label: bi('দেখুন'), url: 'data:text/html,x' },
      { type: 'link', label: bi('দেখুন'), url: 'https://user:pw@example.org' },
      { type: 'link', label: bi(''), url: 'https://example.org' },
      // The address's length counts as typed and as safeHref writes it out (percent-encoded).
      { type: 'link', label: bi('দেখুন'), url: `https://example.org/${'a'.repeat(480)}` },
      { type: 'link', label: bi('দেখুন'), url: `https://example.org/${'a'.repeat(481)}` },
      { type: 'link', label: bi('দেখুন'), url: `https://example.org/${'ক'.repeat(60)}` },
      { type: 'link', label: bi('দেখুন'), url: `https://example.org/${'ক'.repeat(400)}` },
      { type: 'contact' },
      { type: 'posts', count: 1 },
      { type: 'posts', count: 50 },
      { type: 'posts', count: 0 },
      { type: 'posts', count: 51 },
      { type: 'posts', count: 2.5 },
      { type: 'gallery', album: null, count: 300 },
      { type: 'gallery', album: 'ক্রীড়া', count: 6 },
      { type: 'gallery', album: long(61), count: 6 },
      { type: 'gallery', album: null, count: 301 },
      { type: 'people', group: null },
      { type: 'people', group: 'TEACHER' },
      { type: 'people', group: 'COMMITTEE' },
      { type: 'people', group: 'PARENT' as never },
    ];
    for (const b of samples) {
      expect(blockOk(b), JSON.stringify(b).slice(0, 80)).toBe(
        websiteBlockSchema.safeParse(b).success,
      );
    }
  });

  it('marks a picture block whose picture was deleted from the gallery', () => {
    const GONE = '0194d1a8-0000-7000-8000-000000000009';
    const blocks: WebsiteBlock[] = [
      { type: 'image', itemId: PIC },
      { type: 'image', itemId: GONE },
      { type: 'image', itemId: '' },
      { type: 'contact' },
    ];
    const ids = new Set([PIC]);
    expect([...missingPictures(blocks, ids)]).toEqual([1]);
    expect([...blockProblems(blocks, ids)].sort()).toEqual([1, 2]);
    // Without the gallery's ids only the schema's own rules count.
    expect([...blockProblems(blocks)]).toEqual([2]);
  });

  it('counts the page’s bytes as the API does, and refuses a page over the budget', () => {
    const page = (n: number, chars: number): WebsiteBlock[] =>
      Array.from({ length: n }, () => ({ type: 'text', text: { bn: 'ক'.repeat(chars), en: '' } }));
    expect(pageSize([])).toMatchObject({ bytes: 2, over: false, near: false });
    // 30 full Bangla blocks: about 270 KB, far over 90 KB (the API's body limit is 100 KB).
    const full = page(WEBSITE_LIMITS.blocks, WEBSITE_LIMITS.text);
    expect(pageSize(full)).toMatchObject({ over: true, max: WEBSITE_LIMITS.pageBytes });
    expect(websiteBlocksSchema.safeParse(full).success).toBe(false);
    // The same answer as the schema on either side of the limit, and a warning before it.
    for (const chars of [2000, 2600, 2900, 3000]) {
      const blocks = page(10, chars);
      const size = pageSize(blocks);
      expect(size.over, String(chars)).toBe(!websiteBlocksSchema.safeParse(blocks).success);
      expect(size.near || !size.over).toBe(true);
    }
    expect(pageSize(page(10, 2600))).toMatchObject({ near: true, over: false });
    expect(kilobytes(90_000)).toBe(90);
    expect(kilobytes(90_001)).toBe(91);
    expect(kilobytes(2)).toBe(1);
  });

  it('knows a 400 for a page over its budget', () => {
    const big = new ApiError(400, 'VALIDATION', 'Bad', undefined, {
      errors: [{ path: 'blocks', message: 'page_too_big' }],
    });
    expect(pageTooBigError(big)).toBe(true);
    expect(pageTooBigError(new ApiError(400, 'VALIDATION', 'Bad', undefined, { errors: [] }))).toBe(
      false,
    );
    expect(pageTooBigError(new Error('x'))).toBe(false);
  });

  it('names the blocks a 400 refuses', () => {
    const e = new ApiError(400, 'VALIDATION', 'Bad', undefined, {
      errors: [
        { path: 'blocks.2.url', message: 'link_unsafe' },
        { path: 'blocks.0.text.bn', message: 'x' },
        { path: 'title.bn', message: 'x' },
      ],
    });
    expect([...problemsFromError(e)].sort()).toEqual([0, 2]);
    expect(problemsFromError(new Error('x')).size).toBe(0);
  });

  it('moves a block within the list, never out of it', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
  });

  it('keeps each block’s key as the blocks move, and gives the blocks back unchanged', () => {
    const blocks: WebsiteBlock[] = [{ type: 'contact' }, { type: 'posts', count: 3 }];
    const draft = toDraft(blocks);
    const moved = moveItem(draft, 0, 1);
    expect(moved.map((d) => d.key)).toEqual([draft[1]!.key, draft[0]!.key]);
    expect(draftBlocks(draft)).toEqual(blocks);
  });

  it('keeps a count within its limits', () => {
    expect(clampCount('7', 50)).toBe(7);
    expect(clampCount('0', 50)).toBe(1);
    expect(clampCount('999', 50)).toBe(50);
    expect(clampCount('', 50)).toBe(1);
  });

  it('lists the albums in first-seen order and numbers the pictures within each', () => {
    const pictures = [
      { id: 'a', album: { bn: 'ক্রীড়া', en: 'Sports' } },
      { id: 'b', album: { bn: 'বিজয় দিবস', en: '' } },
      { id: 'c', album: { bn: 'ক্রীড়া', en: 'Sports' } },
    ];
    expect(albumsOf(pictures)).toEqual(['ক্রীড়া', 'বিজয় দিবস']);
    expect([...pictureNumbers(pictures)]).toEqual([
      ['a', 1],
      ['b', 1],
      ['c', 2],
    ]);
  });
});
