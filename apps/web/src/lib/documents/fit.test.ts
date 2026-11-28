import { describe, expect, it } from 'vitest';
import { fitSize, partRanges } from './fit';

// Shrink to fit (decision P8-I) as a binary search on the 0.5 pt grid (review round 1 of #41),
// and a section's parts from the API's own count.

describe('fitSize', () => {
  it('finds the largest size on the 0.5 pt grid that fits, down to 6 pt', () => {
    // 12 pt that fits from 8.7 pt down: 12, 11.5 … 9, 8.5 → 8.5 pt.
    expect(fitSize(120, 60, 5, (s) => s <= 87)).toMatchObject({ size: 85, fits: true });
    expect(fitSize(120, 60, 5, () => true)).toMatchObject({ size: 120, fits: true });
    // Nothing fits: the smallest size, and it says so.
    expect(fitSize(120, 60, 5, () => false)).toMatchObject({ size: 60, fits: false });
    // A size off the grid still ends at 6 pt exactly.
    expect(fitSize(83, 60, 5, (s) => s <= 60)).toMatchObject({ size: 60, fits: true });
    expect(fitSize(50, 60, 5, () => false)).toMatchObject({ size: 50, fits: false });
  });

  it('measures a handful of times, not once a step', () => {
    let calls = 0;
    fitSize(720, 60, 5, (s) => {
      calls++;
      return s <= 61;
    });
    // 133 sizes from 72 pt to 6 pt: a binary search measures about log2(133) + 1 of them.
    expect(calls).toBeLessThanOrEqual(10);
  });
});

// Review round 2 of #41: the renderer sets the size it found without measuring again, and only
// when the search left another one applied.
it('says which size it tried last', () => {
  for (const limit of [120, 87, 61, 60, 59]) {
    const tried: number[] = [];
    const result = fitSize(120, 60, 5, (s) => {
      tried.push(s);
      return s <= limit;
    });
    expect(result.last, `limit ${limit}`).toBe(tried.at(-1));
  }
});

describe('partRanges', () => {
  it("splits the API's count into parts of 100", () => {
    expect(partRanges(160, 100)).toEqual([
      { part: 1, from: 1, to: 100 },
      { part: 2, from: 101, to: 160 },
    ]);
    expect(partRanges(100, 100)).toEqual([{ part: 1, from: 1, to: 100 }]);
    expect(partRanges(0, 100)).toEqual([]);
  });
});
