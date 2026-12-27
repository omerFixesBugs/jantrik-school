import type { WebsitePublishingView } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  canTakeOffline,
  megabytes,
  offersTakeOffline,
  previewVersion,
  publishBlock,
  publishingSummary,
  sizeLevel,
} from './publishing';

const view = (over: Partial<WebsitePublishingView> = {}): WebsitePublishingView => ({
  state: 'NEVER',
  latestSeq: 0,
  published: null,
  offline: null,
  draftChanged: true,
  draftHash: 'a'.repeat(64),
  draftBytes: 120_000,
  maxBytes: 4_000_000,
  today: 0,
  maxPerDay: 30,
  ...over,
});
const published = (over: Partial<WebsitePublishingView> = {}) =>
  view({
    state: 'PUBLISHED',
    latestSeq: 2,
    published: { seq: 2, at: '2026-12-27T04:00:00.000Z', by: null, bytes: 120_000 },
    draftChanged: false,
    ...over,
  });

describe('the publishing card’s state text', () => {
  it('never published: the state alone, never "changes not yet published"', () => {
    expect(publishingSummary(view())).toEqual({ state: 'NEVER', changed: false });
  });

  it('published: "changes not yet published" only when the draft differs', () => {
    expect(publishingSummary(published())).toEqual({ state: 'PUBLISHED', changed: false });
    expect(publishingSummary(published({ draftChanged: true }))).toEqual({
      state: 'PUBLISHED',
      changed: true,
    });
  });

  it('offline: the state, and the changes since the last publish', () => {
    const off = published({ state: 'OFFLINE', latestSeq: 3, draftChanged: true });
    expect(publishingSummary(off)).toEqual({ state: 'OFFLINE', changed: true });
  });
});

describe('what the buttons allow', () => {
  it('an ADMIN never publishes or takes offline (P2-8c.9)', () => {
    expect(publishBlock(view(), false)).toBe('notOwner');
    expect(offersTakeOffline(published(), false)).toBe(false);
    expect(canTakeOffline(published(), false)).toBe(false);
  });

  it('the owner publishes a new or changed draft; nothing to publish when it is the same', () => {
    expect(publishBlock(view(), true)).toBeNull();
    expect(publishBlock(published(), true)).toBe('nothing');
    expect(publishBlock(published({ draftChanged: true }), true)).toBeNull();
  });

  it('after offline the same content may be published again', () => {
    expect(publishBlock(published({ state: 'OFFLINE', draftChanged: false }), true)).toBeNull();
  });

  it('over the size cap or the daily cap, publishing is off', () => {
    expect(publishBlock(view({ draftBytes: 4_000_001 }), true)).toBe('tooBig');
    expect(publishBlock(view({ draftBytes: 4_000_000 }), true)).toBeNull();
    expect(publishBlock(view({ today: 30 }), true)).toBe('todayFull');
    expect(canTakeOffline(published({ today: 30 }), true)).toBe(false);
    expect(offersTakeOffline(published({ today: 30 }), true)).toBe(true);
  });

  it('take offline only while published', () => {
    expect(offersTakeOffline(view(), true)).toBe(false);
    expect(offersTakeOffline(published(), true)).toBe(true);
    expect(canTakeOffline(published(), true)).toBe(true);
    expect(offersTakeOffline(published({ state: 'OFFLINE' }), true)).toBe(false);
  });
});

describe('the size', () => {
  it('in megabytes, one decimal, rounded up, never 0', () => {
    expect(megabytes(1)).toBe(0.1);
    expect(megabytes(120_000)).toBe(0.2);
    expect(megabytes(1_234_567)).toBe(1.3);
    expect(megabytes(4_000_000)).toBe(4);
    expect(megabytes(4_000_001)).toBe(4.1);
  });

  it('near from 80 %, over past the cap', () => {
    expect(sizeLevel(3_199_999, 4_000_000)).toBe('ok');
    expect(sizeLevel(3_200_000, 4_000_000)).toBe('near');
    expect(sizeLevel(4_000_000, 4_000_000)).toBe('near');
    expect(sizeLevel(4_000_001, 4_000_000)).toBe('over');
  });
});

describe('the preview’s version', () => {
  it('is the draft unless the published one is asked for', () => {
    expect(previewVersion(null)).toBe('draft');
    expect(previewVersion('draft')).toBe('draft');
    expect(previewVersion('PUBLISHED')).toBe('draft');
    expect(previewVersion('published')).toBe('published');
  });
});
