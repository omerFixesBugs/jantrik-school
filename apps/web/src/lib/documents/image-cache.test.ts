import { describe, expect, it } from 'vitest';
import { ImageCache, withRetryAfter } from './image-cache';

// Review round 2 of #41 (nit 2): a 429 from the photo throttle is waited out once (Retry-After,
// at most 30 s) instead of printing without photos, and photos decoded for one part are kept for
// the page, so going back to a part fetches nothing again.

const tooMany = (retryAfter?: number) =>
  Object.assign(new Error('Too many requests'), { status: 429, retryAfter });

describe('withRetryAfter', () => {
  it('waits the Retry-After of a 429 once, then asks again', async () => {
    const waits: number[] = [];
    let calls = 0;
    const result = await withRetryAfter(
      async () => {
        calls++;
        if (calls === 1) throw tooMany(7);
        return 'photos';
      },
      async (s) => {
        waits.push(s);
      },
    );
    expect(result).toBe('photos');
    expect(calls).toBe(2);
    expect(waits).toEqual([7]);
  });

  it('waits at most 30 s, and at least 1 s without a Retry-After', async () => {
    const waits: number[] = [];
    const sleep = async (s: number) => {
      waits.push(s);
    };
    let first = true;
    await withRetryAfter(async () => {
      if (first) {
        first = false;
        throw tooMany(600);
      }
      return 1;
    }, sleep);
    first = true;
    await withRetryAfter(async () => {
      if (first) {
        first = false;
        throw tooMany(undefined);
      }
      return 1;
    }, sleep);
    expect(waits).toEqual([30, 1]);
  });

  it('gives up after the one retry, and never waits for other errors', async () => {
    const waits: number[] = [];
    const sleep = async (s: number) => {
      waits.push(s);
    };
    await expect(
      withRetryAfter(async () => {
        throw tooMany(2);
      }, sleep),
    ).rejects.toMatchObject({ status: 429 });
    expect(waits).toEqual([2]);
    await expect(
      withRetryAfter(async () => {
        throw Object.assign(new Error('boom'), { status: 500 });
      }, sleep),
    ).rejects.toMatchObject({ status: 500 });
    expect(waits).toEqual([2]);
  });
});

describe('ImageCache', () => {
  it('keeps object URLs by key until it is cleared, then revokes each once', () => {
    const revoked: string[] = [];
    const cache = new ImageCache((u) => revoked.push(u));
    cache.set('photo:a', 'blob:a');
    cache.set('photo:b', 'blob:b');
    expect(cache.get('photo:a')).toBe('blob:a');
    expect(cache.get('photo:c')).toBeUndefined();
    // A key set twice keeps the first URL and revokes the second (nothing leaks).
    cache.set('photo:a', 'blob:a2');
    expect(cache.get('photo:a')).toBe('blob:a');
    expect(revoked).toEqual(['blob:a2']);
    cache.clear();
    expect(revoked.sort()).toEqual(['blob:a', 'blob:a2', 'blob:b']);
    expect(cache.get('photo:b')).toBeUndefined();
  });
});
