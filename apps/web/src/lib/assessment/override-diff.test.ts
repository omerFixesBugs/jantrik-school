import {
  ASSESSMENT_PRESETS,
  assessmentSource,
  presetContent,
  type AssessmentSchemeContent,
} from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { schemeChanges } from './override-diff';

const clone = (c: AssessmentSchemeContent): AssessmentSchemeContent =>
  JSON.parse(JSON.stringify(c)) as AssessmentSchemeContent;

describe('schemeChanges (FA3b-1)', () => {
  // A preset with two terms, the first with a part entered by hand.
  const base = ASSESSMENT_PRESETS.map(presetContent).find(
    (c) =>
      c.terms.length > 1 &&
      c.terms[0]!.components.some((p) => assessmentSource(p.kind) === 'ENTRY'),
  )!;

  it('nothing for the same numbers', () => {
    expect(schemeChanges(base, clone(base))).toEqual([]);
  });

  it('a term share and a part’s numbers and combining, in the copy’s order', () => {
    const copy = clone(base);
    copy.terms[0]!.weight = base.terms[0]!.weight + 10;
    copy.terms[1]!.weight = base.terms[1]!.weight - 10;
    const part = copy.terms[0]!.components.find((c) => assessmentSource(c.kind) === 'ENTRY')!;
    const was = base.terms[0]!.components.find((c) => c.key === part.key)!;
    part.fullMarks = was.fullMarks + 5;
    part.aggregation = 'BEST_N';
    part.bestN = 1;
    expect(was.aggregation).not.toBe('BEST_N');
    const changes = schemeChanges(base, copy);
    expect(changes.map((c) => c.field)).toEqual([
      'termWeight',
      'fullMarks',
      'aggregation',
      'bestN',
      'termWeight',
    ]);
    expect(changes[1]).toMatchObject({
      part: { key: part.key },
      from: was.fullMarks,
      to: was.fullMarks + 5,
    });
  });

  it('skips what the base no longer has (an out-of-date copy)', () => {
    const copy = clone(base);
    // A change in each term; the first term's key is one the base no longer has.
    copy.terms[0]!.weight += 5;
    copy.terms[1]!.weight -= 5;
    copy.terms[0]!.key = 'gone';
    const changes = schemeChanges(base, copy);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ field: 'termWeight', term: { key: base.terms[1]!.key } });
  });
});
