import { describe, expect, it } from 'vitest';
import { createTemplateSchema, saveTemplateSchema } from '../index.js';

// Request bodies of the documents API (sprint 1 P8, review round 1 of #41).

const COPY_OF = '01900000-0000-7000-8000-000000000001';

const save = (over: Record<string, unknown> = {}) => ({
  expectedVersion: 1,
  name: 'Card',
  locale: 'bn',
  page: 'CR80',
  orientation: 'LANDSCAPE',
  sheet: null,
  front: { v: 1, background: null, bands: null, elements: [] },
  back: null,
  ...over,
});

describe('template names', () => {
  it.each([
    ['a NUL', 'Card\u0000'],
    ['a lone surrogate', 'Card \ud800'],
    ['DEL', 'Card\u007f'],
    ['a bidi override', 'Card ‮2026'],
    ['an isolate', '⁦Card'],
  ])('refuses %s', (_name, name) => {
    expect(saveTemplateSchema.safeParse(save({ name })).success).toBe(false);
    expect(createTemplateSchema.safeParse({ copyOf: COPY_OF, name }).success).toBe(false);
  });

  it('keeps Bangla and folds line breaks and tabs into spaces', () => {
    const parsed = saveTemplateSchema.parse(save({ name: ' পরিচয়পত্র\n২০২৬\t ' }));
    expect(parsed.name).toBe('পরিচয়পত্র ২০২৬');
  });
});
