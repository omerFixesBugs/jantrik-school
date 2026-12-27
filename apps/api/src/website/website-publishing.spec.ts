import { createHash } from 'node:crypto';
import { WEBSITE_LIMITS, WEBSITE_SNAPSHOT_VERSION, type WebsiteSnapshot } from '@jantrik/shared';
import {
  overPublicationCap,
  snapshotDigest,
  storedSnapshot,
  withLivePictures,
} from './website-publishing.js';

const PIC_A = '0194d1a8-0000-7000-8000-00000000000a';
const PIC_B = '0194d1a8-0000-7000-8000-00000000000b';

const snapshot = (): WebsiteSnapshot => ({
  version: WEBSITE_SNAPSHOT_VERSION,
  template: 'CLASSIC',
  theme: { preset: 'SCHOOL', accent: null },
  institute: { slug: 'shapla', name: { bn: 'শাপলা বিদ্যালয়', en: 'Shapla School' }, logo: null },
  contact: { address: null, phone: null, email: null, mapUrl: null, social: [] },
  description: null,
  menu: ['', 'about'],
  pages: [
    {
      kind: 'HOME',
      id: null,
      path: '',
      title: { bn: 'প্রচ্ছদ', en: 'Home' },
      inMenu: true,
      blocks: [{ type: 'image', itemId: PIC_A }],
    },
  ],
  posts: [],
  pictures: [
    {
      id: PIC_A,
      fileId: 'f-a',
      album: { bn: 'ক্রীড়া', en: '' },
      caption: { bn: '', en: '' },
      width: 1600,
      height: 1200,
    },
    {
      id: PIC_B,
      fileId: 'f-b',
      album: { bn: 'ক্রীড়া', en: '' },
      caption: { bn: '', en: '' },
      width: 800,
      height: 600,
    },
  ],
  people: [
    {
      id: 'p1',
      group: 'TEACHER',
      name: { bn: 'রহিমা', en: '' },
      designation: { bn: '', en: '' },
      pictureId: PIC_B,
    },
  ],
  admissionPath: '/apply/shapla',
});

/** JSON with every object's keys sorted, written here apart from the shared canonicalJson. */
function sortedJson(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v !== null && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
          )
        : v;
  return JSON.stringify(sort(value));
}

/** The same object with every key in the reverse order (as a jsonb read back may have it). */
function reversed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversed);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([k, v]) => [k, reversed(v)]),
    );
  }
  return value;
}

describe('a publication’s fingerprint (P2-8c.29)', () => {
  it('is the SHA-256 of the canonical JSON, lower-case hex, with its size in UTF-8 bytes', () => {
    const s = snapshot();
    const digest = snapshotDigest(s);
    expect(digest.hash).toMatch(/^[0-9a-f]{64}$/);
    // Bangla takes three bytes a letter: the size is bytes, not characters.
    const json = sortedJson(s);
    expect(digest.hash).toBe(createHash('sha256').update(json).digest('hex'));
    expect(digest.bytes).toBeGreaterThan(json.length);
    expect(digest.bytes).toBe(Buffer.byteLength(json, 'utf8'));
  });

  it('does not depend on key order, so a jsonb read back gives the same hash', () => {
    const s = snapshot();
    const again = reversed(s) as WebsiteSnapshot;
    expect(JSON.stringify(again)).not.toBe(JSON.stringify(s));
    expect(snapshotDigest(again)).toEqual(snapshotDigest(s));
  });

  it('changes with anything a visitor sees: a text, the order of pictures, the menu', () => {
    const base = snapshotDigest(snapshot()).hash;
    const text = snapshot();
    text.pages[0]!.title.en = 'Welcome';
    const order = snapshot();
    order.pictures.reverse();
    const menu = snapshot();
    menu.menu = [''];
    const caption = snapshot();
    caption.pictures[0]!.caption.bn = 'দৌড়';
    for (const changed of [text, order, menu, caption]) {
      expect(snapshotDigest(changed).hash).not.toBe(base);
    }
  });
});

describe('the size cap (P2-8c.29)', () => {
  it('allows exactly 4 000 000 bytes and refuses one more', () => {
    expect(WEBSITE_LIMITS.publicationBytes).toBe(4_000_000);
    expect(overPublicationCap(4_000_000)).toBe(false);
    expect(overPublicationCap(4_000_001)).toBe(true);
    expect(overPublicationCap(snapshotDigest(snapshot()).bytes)).toBe(false);
  });

  it('measures what would be stored: a snapshot of long Bangla notices goes over', () => {
    const s = snapshot();
    const body = 'ক'.repeat(5000);
    s.posts = Array.from({ length: 300 }, (_, i) => ({
      id: `post-${i}`,
      title: { bn: 'নোটিশ', en: 'Notice' },
      body: { bn: body, en: '' },
      postedOn: '2026-12-27',
      pinned: false,
    }));
    // 300 × 15 000 bytes of Bangla: 4.5 MB.
    expect(overPublicationCap(snapshotDigest(s).bytes)).toBe(true);
  });
});

describe('pictures deleted after publishing (P2-8c.32)', () => {
  it('leaves out a picture the gallery no longer has, and clears it from the people', () => {
    const s = snapshot();
    const live = withLivePictures(s, new Set([PIC_A]));
    expect(live.pictures.map((p) => p.id)).toEqual([PIC_A]);
    expect(live.people[0]!.pictureId).toBeNull();
    expect(live.people[0]!.name.bn).toBe('রহিমা');
    // The page still names it; the renderer shows nothing for a picture not in the list.
    expect(live.pages[0]!.blocks).toEqual(s.pages[0]!.blocks);
    // The stored snapshot is not changed.
    expect(s.pictures).toHaveLength(2);
    expect(s.people[0]!.pictureId).toBe(PIC_B);
  });

  it('keeps the snapshot as it is when every picture is still there', () => {
    const s = snapshot();
    expect(withLivePictures(s, new Set([PIC_A, PIC_B]))).toBe(s);
  });
});

describe('a stored snapshot', () => {
  it('is taken only when it still looks like version 2', () => {
    expect(storedSnapshot(snapshot())).not.toBeNull();
    expect(storedSnapshot(null)).toBeNull();
    expect(storedSnapshot([])).toBeNull();
    expect(storedSnapshot({ ...snapshot(), version: 1 })).toBeNull();
    expect(storedSnapshot({ ...snapshot(), pages: null })).toBeNull();
  });
});
