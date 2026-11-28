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
    ['a bidi override', 'Card \u202e2026'],
    ['an isolate', '\u2066Card'],
    ['a C1 next line', 'Card\u0085'],
  ])('refuses %s', (_name, name) => {
    expect(saveTemplateSchema.safeParse(save({ name })).success).toBe(false);
    expect(createTemplateSchema.safeParse({ copyOf: COPY_OF, name }).success).toBe(false);
  });

  it('keeps Bangla written with ZWNJ and ZWJ', () => {
    expect(saveTemplateSchema.parse(save({ name: 'র‌্যাব কার্ড' })).name).toBe('র‌্যাব কার্ড');
    expect(saveTemplateSchema.safeParse(save({ name: 'ক্‍ষ' })).success).toBe(true);
  });

  it('keeps Bangla and folds line breaks and tabs into spaces', () => {
    const parsed = saveTemplateSchema.parse(save({ name: ' পরিচয়পত্র\n২০২৬\t ' }));
    expect(parsed.name).toBe('পরিচয়পত্র ২০২৬');
  });
});

describe('saving a template', () => {
  it('needs the back and the sheet given, null for none: omitting one is refused', () => {
    expect(saveTemplateSchema.safeParse(save()).success).toBe(true);
    const { back: _back, ...noBack } = save();
    expect(saveTemplateSchema.safeParse(noBack).success).toBe(false);
    const { sheet: _sheet, ...noSheet } = save();
    expect(saveTemplateSchema.safeParse(noSheet).success).toBe(false);
  });
});
