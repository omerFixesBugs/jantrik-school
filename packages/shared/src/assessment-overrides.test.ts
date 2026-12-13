import { beforeAll, describe, expect, it } from 'vitest';
import { ASSESSMENT_PRESETS } from './assessment.js';
import { overrideContent, overrideFits, presetContent } from './assessment-api.js';
import {
  decideAssessmentOverrideSchema,
  proposeAssessmentOverrideSchema,
} from './assessment-schema.js';

// Any preset with two terms and two parts in the first.
function twoTerms() {
  const preset = ASSESSMENT_PRESETS.map(presetContent).find(
    (c) => c.terms.length > 1 && c.terms[0]!.components.length > 1,
  );
  return preset!;
}
let base: ReturnType<typeof twoTerms>;
/** A deep copy of plain data (the package's TS libs have no structuredClone). */
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('teacher overrides (FA3b)', () => {
  beforeAll(() => {
    base = twoTerms();
  });

  it('a copy that changes only numbers fits, and keeps the names', () => {
    const copy = clone(base);
    copy.terms[0]!.weight += 10;
    copy.terms[0]!.components[0]!.weight += 5;
    copy.terms[0]!.components[0]!.nameEn = 'Something else';
    expect(overrideFits(base, copy)).toBe(true);
    const merged = overrideContent(base, copy);
    expect(merged.terms[0]!.weight).toBe(base.terms[0]!.weight + 10);
    expect(merged.terms[0]!.components[0]!.weight).toBe(base.terms[0]!.components[0]!.weight + 5);
    expect(merged.terms[0]!.components[0]!.nameEn).toBe(base.terms[0]!.components[0]!.nameEn);
    expect(overrideContent(base, base)).toEqual(base);
  });

  it('a copy that moves, adds or changes a part does not fit', () => {
    const swapped = clone(base);
    swapped.terms[0]!.components.reverse();
    expect(overrideFits(base, swapped)).toBe(false);
    const fewer = clone(base);
    fewer.terms[0]!.components.pop();
    expect(overrideFits(base, fewer)).toBe(false);
    const absent = clone(base);
    const part = absent.terms[0]!.components[0]!;
    part.absentRule = part.absentRule === 'ZERO' ? 'EXCLUDED' : 'ZERO';
    expect(overrideFits(base, absent)).toBe(false);
    const term = clone(base);
    term.terms[0]!.key = 'other';
    expect(overrideFits(base, term)).toBe(false);
    expect(overrideFits(base, { terms: base.terms.slice(1) })).toBe(false);
  });

  it('a rejection says why; a proposal is a valid scheme', () => {
    expect(decideAssessmentOverrideSchema.safeParse({ version: 1, approve: false }).success).toBe(
      false,
    );
    expect(
      decideAssessmentOverrideSchema.safeParse({ version: 1, approve: false, note: 'Too heavy' })
        .success,
    ).toBe(true);
    expect(decideAssessmentOverrideSchema.safeParse({ version: 1, approve: true }).success).toBe(
      true,
    );
    const ids = {
      sectionId: '0190a0a0-0000-7000-8000-000000000001',
      subjectId: '0190a0a0-0000-7000-8000-000000000002',
    };
    expect(proposeAssessmentOverrideSchema.safeParse({ ...ids, content: base }).success).toBe(true);
    const broken = clone(base);
    broken.terms[0]!.weight = -1;
    expect(proposeAssessmentOverrideSchema.safeParse({ ...ids, content: broken }).success).toBe(
      false,
    );
  });
});
