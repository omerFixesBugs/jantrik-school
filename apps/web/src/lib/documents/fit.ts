// Pure helpers of the print page (sprint 1 P8): shrink to fit as a search, and a section's parts.

/**
 * The largest font size on the grid `size`, `size − step`, … (never under `min`, which is always a
 * candidate) for which `fits` is true, by a binary search: a handful of measurements instead of
 * one a step (review round 1 of #41). `fits` must be monotonic (smaller never overflows more).
 * When nothing fits, the smallest size and `fits: false` (the page outlines and counts it).
 */
export function fitSize(
  size: number,
  min: number,
  step: number,
  fits: (size: number) => boolean,
): { size: number; fits: boolean } {
  if (size <= min) return { size, fits: fits(size) };
  // Candidates by index: 0 is `size`, `last` is `min`.
  const last = Math.ceil((size - min) / step);
  const at = (k: number) => Math.max(min, size - k * step);
  if (fits(size)) return { size, fits: true };
  if (!fits(min)) return { size: min, fits: false };
  // fits(at(lo)) is false, fits(at(hi)) is true; find the first index that fits.
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (fits(at(mid))) hi = mid;
    else lo = mid;
  }
  return { size: at(hi), fits: true };
}

/** A section's parts of `perPart` students, from the API's own count of who prints. */
export function partRanges(
  total: number,
  perPart: number,
): { part: number; from: number; to: number }[] {
  const out: { part: number; from: number; to: number }[] = [];
  for (let from = 1, part = 1; from <= total; from += perPart, part++) {
    out.push({ part, from, to: Math.min(total, from + perPart - 1) });
  }
  return out;
}
