import { describe, expect, it } from 'vitest';
import {
  ASSESSMENT_PRESETS,
  aggregateComponent,
  assessmentSchemeProblems,
  schemeSubjectResult,
  type AssessmentComponentSpec,
  type AssessmentInstanceScore,
  type AssessmentSchemeSpec,
} from './assessment.js';

const component = (data: Partial<AssessmentComponentSpec> = {}): AssessmentComponentSpec => ({
  key: 'ct',
  kind: 'CLASS_TEST',
  fullMarks: 20,
  instances: 4,
  aggregation: 'AVERAGE',
  bestN: null,
  weight: 20,
  absentRule: 'EXCLUDED',
  ...data,
});

let order = 0;
/** An instance out of `full`: a number is marks, 'a' absent, 'a:12' absent made up, null blank. */
const at = (value: number | 'a' | `a:${number}` | null, full = 20): AssessmentInstanceScore => {
  order += 1;
  if (value === null) return { order, fullMarks: full, scoreH: null, absent: false, madeUpH: null };
  if (typeof value === 'number') {
    return {
      order,
      fullMarks: full,
      scoreH: Math.round(value * 100),
      absent: false,
      madeUpH: null,
    };
  }
  const madeUp = value === 'a' ? null : Math.round(Number(value.slice(2)) * 100);
  return { order, fullMarks: full, scoreH: null, absent: true, madeUpH: madeUp };
};

const scheme = (terms: AssessmentSchemeSpec['terms']): AssessmentSchemeSpec => ({ terms });
const exam = (key: string, weight: number): AssessmentComponentSpec =>
  component({
    key,
    kind: 'FINAL_EXAM',
    fullMarks: 100,
    instances: 1,
    aggregation: 'LATEST',
    weight,
    absentRule: 'ZERO',
  });

describe('assessmentSchemeProblems', () => {
  it('accepts every preset', () => {
    for (const preset of ASSESSMENT_PRESETS) {
      expect(assessmentSchemeProblems(preset), preset.key).toEqual([]);
    }
  });

  it('refuses term weights not adding to 100, and 0 or more than 4 terms', () => {
    const t = (key: string, weight: number) => ({
      key,
      weight,
      components: [exam(`${key}-x`, 100)],
    });
    expect(assessmentSchemeProblems(scheme([t('a', 40), t('b', 50)]))).toEqual([
      { code: 'TERM_WEIGHTS' },
    ]);
    expect(assessmentSchemeProblems(scheme([]))).toEqual([{ code: 'TERM_COUNT' }]);
    const five = [1, 2, 3, 4, 5].map((n) => t(`t${n}`, 20));
    expect(assessmentSchemeProblems(scheme(five))).toEqual([{ code: 'TERM_COUNT' }]);
    expect(assessmentSchemeProblems(scheme([t('a', 0), t('b', 100)]))).toEqual([
      { code: 'BAD_NUMBER', term: 0 },
    ]);
  });

  it('refuses an empty term, repeated keys, bad numbers, a wrong best-N and a wrong exam', () => {
    const problems = assessmentSchemeProblems(
      scheme([
        { key: 'empty', weight: 50, components: [] },
        {
          key: 'main',
          weight: 50,
          components: [
            component({ key: 'ct', fullMarks: 0 }),
            component({ key: 'ct' }),
            component({ key: 'best', aggregation: 'BEST_N', bestN: 5, instances: 4 }),
            component({ key: 'avg', bestN: 2 }),
            component({ key: 'half', weight: 2.5 }),
            exam('final', 80),
            { ...exam('final-2', 20), instances: 2 },
          ],
        },
      ]),
    );
    expect(problems).toEqual([
      { code: 'TERM_EMPTY', term: 0 },
      { code: 'BAD_NUMBER', term: 1, component: 0 },
      { code: 'DUPLICATE_KEY', term: 1, component: 1 },
      { code: 'BEST_N', term: 1, component: 2 },
      { code: 'BEST_N', term: 1, component: 3 },
      { code: 'BAD_NUMBER', term: 1, component: 4 },
      { code: 'EXAM_COMPONENT', term: 1, component: 6 },
      { code: 'TWO_EXAMS', term: 1 },
    ]);
  });
});

describe('aggregateComponent', () => {
  it('AVERAGE cuts, never rounds: 15, 16, 16 of 20 → 15.66', () => {
    const a = aggregateComponent(component(), [at(15), at(16), at(16)]);
    expect(a).toEqual({
      counted: 3,
      taken: 3,
      blank: 0,
      unresolved: 0,
      aggregateH: 1566,
      outOf: 20,
    });
  });

  it('BEST_N counts the best N, and averages those counted when fewer (FA-4)', () => {
    const best2 = component({ aggregation: 'BEST_N', bestN: 2, instances: 3 });
    expect(aggregateComponent(best2, [at(12), at(18), at(17)]).aggregateH).toBe(1750);
    expect(aggregateComponent(best2, [at(12), at('a')]).aggregateH).toBe(1200);
  });

  it('SUM is out of the full marks × the instances planned, and capped there', () => {
    const sum = component({ aggregation: 'SUM', fullMarks: 10, instances: 3 });
    expect(aggregateComponent(sum, [at(8, 10), at(9, 10)])).toMatchObject({
      aggregateH: 1700,
      outOf: 30,
    });
    expect(aggregateComponent(sum, [at(8, 10), at(9, 10), at(10, 10), at(7, 10)]).aggregateH).toBe(
      3000,
    );
  });

  it('LATEST takes the instance with the highest order', () => {
    const latest = component({ aggregation: 'LATEST' });
    const [a, b, c] = [at(10), at(14), at(12)];
    expect(aggregateComponent(latest, [b!, c!, a!]).aggregateH).toBe(1200);
  });

  it('the absent rules: ZERO counts 0, EXCLUDED leaves out, MAKE_UP waits for the make-up', () => {
    const marks = () => [at(16), at('a'), at(null)];
    expect(aggregateComponent(component({ absentRule: 'ZERO' }), marks())).toEqual({
      counted: 2,
      taken: 2,
      blank: 1,
      unresolved: 0,
      aggregateH: 800,
      outOf: 20,
    });
    expect(aggregateComponent(component({ absentRule: 'EXCLUDED' }), marks())).toEqual({
      counted: 1,
      taken: 2,
      blank: 1,
      unresolved: 0,
      aggregateH: 1600,
      outOf: 20,
    });
    expect(aggregateComponent(component({ absentRule: 'MAKE_UP' }), marks())).toEqual({
      counted: 1,
      taken: 2,
      blank: 1,
      unresolved: 1,
      aggregateH: 1600,
      outOf: 20,
    });
    expect(
      aggregateComponent(component({ absentRule: 'MAKE_UP' }), [at(16), at('a:12')]),
    ).toMatchObject({
      counted: 2,
      unresolved: 0,
      aggregateH: 1400,
    });
    expect(aggregateComponent(component(), [at('a'), at(null)])).toMatchObject({
      counted: 0,
      aggregateH: null,
    });
  });

  it('one full mark kept; mixed full marks moved to the component full marks, cut', () => {
    expect(aggregateComponent(component({ fullMarks: 20 }), [at(7, 10), at(8, 10)])).toMatchObject({
      aggregateH: 750,
      outOf: 10,
    });
    // 7 of 10 → 14 of 20; 15 of 20; 7 of 15 → 9.33 of 20.
    expect(aggregateComponent(component(), [at(7, 10), at(15), at(7, 15)])).toMatchObject({
      aggregateH: Math.floor((1400 + 1500 + 933) / 3),
      outOf: 20,
    });
  });
});

describe('schemeSubjectResult', () => {
  const ct20exam80 = scheme([
    { key: 'annual', weight: 100, components: [component(), exam('final', 80)] },
  ]);

  it('class tests 20 + exam 80, out of 100 and scaled to 75', () => {
    const scores = { ct: [at(15), at(17), at('a'), at(null)], final: [at(62.5, 100)] };
    const r = schemeSubjectResult(ct20exam80, 100, scores);
    expect(r.terms[0]!.components.map((c) => [c.contributionH, c.shareH])).toEqual([
      [1600, 2000],
      [5000, 8000],
    ]);
    expect(r).toMatchObject({
      obtainedH: 6600,
      fullMarks: 100,
      blank: 1,
      unresolved: 0,
      noneCounted: [],
    });
    const r75 = schemeSubjectResult(ct20exam80, 75, scores);
    expect(r75.terms[0]!.components.map((c) => [c.contributionH, c.shareH])).toEqual([
      [1200, 1500],
      [3750, 6000],
    ]);
    expect(r75.obtainedH).toBe(4950);
  });

  it('half-yearly 40 + annual 60: each line cut once, the terms and the final exact sums', () => {
    const terms = scheme([
      { key: 'hy', weight: 40, components: [component({ key: 'ct1' }), exam('hy-exam', 80)] },
      { key: 'an', weight: 60, components: [component({ key: 'ct2' }), exam('final', 80)] },
    ]);
    const r = schemeSubjectResult(terms, 100, {
      ct1: [at(18)],
      'hy-exam': [at(70, 100)],
      ct2: [at(14), at(16)],
      final: [at(81, 100)],
    });
    expect(
      r.terms.map((t) => [t.contributionH, t.shareH, t.components.map((c) => c.contributionH)]),
    ).toEqual([
      [2960, 4000, [720, 2240]],
      [4788, 6000, [900, 3888]],
    ]);
    expect(r.obtainedH).toBe(7748);
  });

  it('a component with nothing counted contributes 0 and is named; make-ups still due are counted', () => {
    const r = schemeSubjectResult(
      scheme([
        {
          key: 'annual',
          weight: 100,
          components: [component({ absentRule: 'MAKE_UP' }), exam('final', 80)],
        },
      ]),
      100,
      { ct: [at('a')], final: [at(50, 100)] },
    );
    expect(r).toMatchObject({ obtainedH: 4000, unresolved: 1, noneCounted: ['ct'] });
  });

  it('the NCTB standard preset gives exactly the exam marks, for any full marks', () => {
    const nctb = ASSESSMENT_PRESETS.find((p) => p.key === 'nctb-standard')!;
    for (const full of [25, 30, 50, 75, 100, 150, 200]) {
      for (let h = 0; h <= full * 100; h += full <= 100 ? 1 : 7) {
        const final = [{ order: 1, fullMarks: full, scoreH: h, absent: false, madeUpH: null }];
        const r = schemeSubjectResult(nctb, full, { final });
        if (r.obtainedH !== h) expect(r.obtainedH, `${h} of ${full}`).toBe(h);
      }
      const absent = [{ order: 1, fullMarks: full, scoreH: null, absent: true, madeUpH: null }];
      expect(schemeSubjectResult(nctb, full, { final: absent }).obtainedH).toBe(0);
    }
  });
});
