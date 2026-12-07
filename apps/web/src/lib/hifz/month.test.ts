import { formatCount } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { lokmaText } from './month';

// The monthly report's lokma (HR-1, HR-7; review of #87): "not recorded" is never 0.

const f = (n: number) => formatCount(n, 'bn');
const totals = (lessons: number, lokma: number, lokmaNotRecorded: number) => ({
  lessons,
  mistakes: 0,
  stumbles: 0,
  lokma,
  lokmaNotRecorded,
});

describe('the lokma figure (tile and table)', () => {
  it('a month whose lessons were all heard before lokma was counted: "—", not ০', () => {
    expect(lokmaText(totals(6, 0, 6), f)).toBe('—');
  });

  it('some lessons without it: the sum over the rest, starred (the note says how many)', () => {
    expect(lokmaText(totals(6, 7, 2), f)).toBe('৭*');
  });

  it('every lesson with it: the sum; no lessons at all: ০', () => {
    expect(lokmaText(totals(6, 7, 0), f)).toBe('৭');
    expect(lokmaText(totals(6, 0, 0), f)).toBe('০');
    expect(lokmaText(totals(0, 0, 0), f)).toBe('০');
  });
});
