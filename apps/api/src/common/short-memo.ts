import type { Clock } from './clock.js';

/**
 * One value, the same for every caller, kept a short while by the clock (self-serve step 6b,
 * review round 1: the sign-up options). The callers of the same moment share one read; a read
 * that fails is not kept, so the next caller reads again; a clock set back reads again too.
 */
export class ShortMemo<T> {
  private kept: { at: number; value: Promise<T> } | null = null;

  constructor(
    private readonly clock: Clock,
    private readonly ttlMs: number,
  ) {}

  get(read: () => Promise<T>): Promise<T> {
    const now = this.clock.now().getTime();
    const kept = this.kept;
    if (kept && now >= kept.at && now < kept.at + this.ttlMs) return kept.value;
    const value = read();
    const mine = { at: now, value };
    this.kept = mine;
    value.catch(() => {
      if (this.kept === mine) this.kept = null;
    });
    return value;
  }
}
