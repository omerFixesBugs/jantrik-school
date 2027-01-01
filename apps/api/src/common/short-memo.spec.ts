import { describe, expect, it } from 'vitest';
import { Clock } from './clock.js';
import { ShortMemo } from './short-memo.js';

// A value the same for everyone, kept a few seconds (self-serve step 6b, review round 1: the
// sign-up options): one read for the callers of the same moment, read again once its time is up,
// a failed read never kept.

class At extends Clock {
  constructor(private t: number) {
    super();
  }
  override now() {
    return new Date(this.t);
  }
  advance(ms: number) {
    this.t += ms;
  }
}

describe('ShortMemo', () => {
  it('reads once while its time runs, then again', async () => {
    const clock = new At(1_000_000);
    const memo = new ShortMemo<number>(clock, 5_000);
    let reads = 0;
    const read = () => Promise.resolve(++reads);
    expect(await memo.get(read)).toBe(1);
    clock.advance(4_999);
    expect(await memo.get(read)).toBe(1);
    clock.advance(1);
    expect(await memo.get(read)).toBe(2);
    expect(reads).toBe(2);
  });

  it('callers of the same moment share one read', async () => {
    const memo = new ShortMemo<string>(new At(0), 5_000);
    let reads = 0;
    let finish: (v: string) => void = () => undefined;
    const read = () => {
      reads += 1;
      return new Promise<string>((resolve) => (finish = resolve));
    };
    const a = memo.get(read);
    const b = memo.get(read);
    finish('x');
    expect(await Promise.all([a, b])).toEqual(['x', 'x']);
    expect(reads).toBe(1);
  });

  it('a failed read is not kept: the next caller reads again', async () => {
    const memo = new ShortMemo<string>(new At(0), 5_000);
    await expect(memo.get(() => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(await memo.get(() => Promise.resolve('up'))).toBe('up');
  });

  it('a clock set back reads again (never keeps a value longer than its time)', async () => {
    const clock = new At(10_000);
    const memo = new ShortMemo<number>(clock, 5_000);
    let reads = 0;
    const read = () => Promise.resolve(++reads);
    await memo.get(read);
    clock.advance(-1);
    expect(await memo.get(read)).toBe(2);
  });
});
