import { describe, expect, it, vi } from 'vitest';
import { onDemand } from './on-demand';

/** An import() stand-in: each call fails or succeeds as the queue says, and is counted. */
function importer(results: ('fail' | 'ok')[]) {
  const calls = vi.fn(() =>
    results.shift() === 'ok'
      ? Promise.resolve({ Part: 'the part' })
      : Promise.reject(new Error('chunk failed')),
  );
  return calls;
}

describe('a part loaded on demand', () => {
  it('a failed load rejects, and the next load imports again (no full reload)', async () => {
    const calls = importer(['fail', 'ok']);
    const part = onDemand(calls);
    await expect(part.load()).rejects.toThrow('chunk failed');
    expect(part.value).toBeUndefined();
    await expect(part.load()).resolves.toEqual({ Part: 'the part' });
    expect(part.value).toEqual({ Part: 'the part' });
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it('loads at once while one is under way share one import; a loaded part is not imported again', async () => {
    const calls = importer(['ok']);
    const part = onDemand(calls);
    const [a, b] = await Promise.all([part.load(), part.load()]);
    expect(a).toBe(b);
    await part.load();
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('a preload that fails is silent, and a later load tries again', async () => {
    const calls = importer(['fail', 'ok']);
    const part = onDemand(calls);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      part.preload();
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).not.toHaveBeenCalled();
      await expect(part.load()).resolves.toEqual({ Part: 'the part' });
      expect(calls).toHaveBeenCalledTimes(2);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
