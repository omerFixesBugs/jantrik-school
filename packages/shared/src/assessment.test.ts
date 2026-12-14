import { describe, expect, it } from 'vitest';
import {
  ASSESSMENT_PRESETS,
  DEFAULT_FEED_POINTS,
  aggregateComponent,
  assessmentSchemeProblems,
  feedInstances,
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

  it('the terms so far (FA3): the first of 40 + 60 alone is that term at 100', () => {
    const half = scheme([
      { key: 'hy', weight: 40, components: [component({ key: 'ct1' }), exam('hy-exam', 80)] },
    ]);
    const alone = scheme([
      { key: 'hy', weight: 100, components: [component({ key: 'ct1' }), exam('hy-exam', 80)] },
    ]);
    const scores = { ct1: [at(17)], 'hy-exam': [at(63.5, 100)] };
    expect(schemeSubjectResult(half, 100, scores)).toEqual(schemeSubjectResult(alone, 100, scores));
  });

  it('terms so far of 30 + 40: the shares still add up, and no line passes its share', () => {
    const two = scheme([
      { key: 't1', weight: 30, components: [component({ key: 'ct1' }), exam('e1', 80)] },
      { key: 't2', weight: 40, components: [component({ key: 'ct2' }), exam('e2', 80)] },
    ]);
    const full = schemeSubjectResult(two, 100, {
      ct1: [at(20)],
      e1: [at(100, 100)],
      ct2: [at(20)],
      e2: [at(100, 100)],
    });
    expect(full.obtainedH).toBe(10000);
    expect(full.terms.reduce((n, t) => n + t.shareH, 0)).toBe(10000);
    for (const t of full.terms) {
      expect(t.contributionH).toBe(t.shareH);
      expect(t.components.reduce((n, c) => n + c.shareH, 0)).toBe(t.shareH);
    }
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
    const nctb = ASSESSMENT_PRESETS.find((p) => p.key === 'standard')!;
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

describe('review round 1 (#112): exact final marks, checked marks, the full mark for all', () => {
  const FULLS = [25, 30, 50, 60, 70, 75, 80, 100, 150];

  /** Every instance of every component at p% (an exam: out of the subject's own full marks). */
  const everywhere = (spec: AssessmentSchemeSpec, full: number, p: number) =>
    Object.fromEntries(
      spec.terms.flatMap((t) =>
        t.components.map((c) => {
          const exam = c.kind === 'TERM_EXAM' || c.kind === 'FINAL_EXAM';
          const fm = exam ? full : c.fullMarks;
          const n = exam ? 1 : c.instances;
          return [
            c.key,
            Array.from({ length: n }, (_, i) => ({
              order: i,
              fullMarks: fm,
              scoreH: p * fm,
              absent: false,
              madeUpH: null,
            })),
          ];
        }),
      ),
    );

  it('p% in every part gives exactly p% of the full marks, for every preset', () => {
    for (const preset of ASSESSMENT_PRESETS) {
      for (const full of FULLS) {
        for (const p of [0, 33, 40, 50, 60, 70, 80, 100]) {
          const r = schemeSubjectResult(preset, full, everywhere(preset, full, p));
          expect(r.obtainedH, `${preset.key} ${p}% of ${full}`).toBe(p * full);
          const lines = r.terms.flatMap((t) => t.components.map((c) => c.contributionH));
          expect(lines.reduce((a, b) => a + b, 0)).toBe(r.obtainedH);
          expect(r.terms.reduce((a, t) => a + t.contributionH, 0)).toBe(r.obtainedH);
          const shares = r.terms.flatMap((t) => t.components.map((c) => c.shareH));
          expect(shares.reduce((a, b) => a + b, 0)).toBe(full * 100);
          if (p === 100) expect(lines).toEqual(shares);
        }
      }
    }
  });

  it('a term total that is not 100: CT 10 + exam 50 at 40% and at full marks', () => {
    const odd = scheme([
      { key: 'annual', weight: 100, components: [component({ weight: 10 }), exam('final', 50)] },
    ]);
    expect(schemeSubjectResult(odd, 100, everywhere(odd, 100, 40)).obtainedH).toBe(4000);
    const top = schemeSubjectResult(odd, 100, everywhere(odd, 100, 100));
    expect(top.obtainedH).toBe(10_000);
    expect(top.terms[0]!.components.map((c) => [c.contributionH, c.shareH])).toEqual([
      [1667, 1667],
      [8333, 8333],
    ]);
  });

  it('refuses marks outside the full marks, negative marks and an instance without full marks', () => {
    const bad: AssessmentInstanceScore[] = [
      { order: 1, fullMarks: 10, scoreH: 1800, absent: false, madeUpH: null },
      { order: 1, fullMarks: 20, scoreH: -100, absent: false, madeUpH: null },
      { order: 1, fullMarks: 20, scoreH: null, absent: true, madeUpH: 5000 },
      { order: 1, fullMarks: 0, scoreH: 0, absent: false, madeUpH: null },
      { order: 1, fullMarks: 20, scoreH: 12.5, absent: false, madeUpH: null },
    ];
    for (const i of bad) {
      expect(() => aggregateComponent(component(), [i]), JSON.stringify(i)).toThrow(RangeError);
    }
  });

  it('the full mark comes from every instance, absent and blank ones too', () => {
    // CT 1 out of 10, CT 2 out of 20: both students read "of 20".
    const absentInCt2 = aggregateComponent(component(), [at(7, 10), at('a')]);
    const sat = aggregateComponent(component(), [at(7, 10), at(14)]);
    expect([absentInCt2.outOf, absentInCt2.aggregateH]).toEqual([20, 1400]);
    expect([sat.outOf, sat.aggregateH]).toEqual([20, 1400]);
  });

  it('SUM with mixed full marks moves each mark to the common full mark (round 2)', () => {
    const sum = component({ aggregation: 'SUM', fullMarks: 10, instances: 3 });
    // 10/10, 5/5, 5/5: every test full → 30 of 30.
    expect(aggregateComponent(sum, [at(10, 10), at(5, 5), at(5, 5)])).toMatchObject({
      aggregateH: 3000,
      outOf: 30,
    });
    // 15/20, 15/20, 0/10 → 7.5 + 7.5 + 0 of 30: 50%, each test counting the same.
    expect(aggregateComponent(sum, [at(15), at(15), at(0, 10)]).aggregateH).toBe(1500);
    // Cut once: 1 of 30, 1 of 30 and 1 of 15, moved to 10, are 0.333…, 0.333… and 0.666…:
    // 1.33 in all (cutting each first would give 1.32).
    expect(aggregateComponent(sum, [at(1, 30), at(1, 30), at(1, 15)]).aggregateH).toBe(133);
  });

  it('exam subjects up to 12 parts × 1000 marks, as the exam setup allows', () => {
    const nctb = ASSESSMENT_PRESETS.find((p) => p.key === 'standard')!;
    const final = [{ order: 1, fullMarks: 1200, scoreH: 98_765, absent: false, madeUpH: null }];
    expect(schemeSubjectResult(nctb, 1200, { final }).obtainedH).toBe(98_765);
  });

  it('a line reads above its share only when nothing else can take the hundredth', () => {
    // Round 2's case: CW 20 of 20 read 16.67 of 16.66.
    const s = scheme([
      {
        key: 'hy',
        weight: 50,
        components: [
          component({ key: 'ct', weight: 10 }),
          component({ key: 'hw', kind: 'HOMEWORK', weight: 10 }),
          component({ key: 'cw', kind: 'CLASSWORK', weight: 10 }),
        ],
      },
      { key: 'an', weight: 50, components: [exam('final', 100)] },
    ]);
    const r = schemeSubjectResult(s, 100, {
      ct: [at(14.5)],
      hw: [at(15)],
      cw: [at(20)],
      final: [at(50, 100)],
    });
    for (const c of r.terms[0]!.components) {
      expect(c.contributionH, c.key).toBeLessThanOrEqual(c.shareH);
    }
    expect(r.terms[0]!.components.reduce((a, c) => a + c.contributionH, 0)).toBe(
      r.terms[0]!.contributionH,
    );
  });

  it('LATEST on a tie of order takes the higher mark, whatever the order given', () => {
    const latest = component({ aggregation: 'LATEST' });
    const a = { order: 5, fullMarks: 20, scoreH: 1000, absent: false, madeUpH: null };
    const b = { ...a, scoreH: 1800 };
    expect(aggregateComponent(latest, [a, b]).aggregateH).toBe(1800);
    expect(aggregateComponent(latest, [b, a]).aggregateH).toBe(1800);
  });

  it('refuses unknown values, and an exam whose absence is not 0', () => {
    const one = (c: AssessmentComponentSpec) =>
      assessmentSchemeProblems(scheme([{ key: 't', weight: 100, components: [c] }]));
    expect(one(component({ aggregation: 'MEDIAN' as never }))).toEqual([
      { code: 'BAD_VALUE', term: 0, component: 0 },
    ]);
    expect(one(component({ kind: 'QUIZ' as never }))).toEqual([
      { code: 'BAD_VALUE', term: 0, component: 0 },
    ]);
    expect(one({ ...exam('final', 100), absentRule: 'MAKE_UP' })).toEqual([
      { code: 'EXAM_COMPONENT', term: 0, component: 0 },
    ]);
  });
});

describe('FA4: the lesson evaluation feed', () => {
  const lessons = (data: Partial<AssessmentComponentSpec> = {}) =>
    component({
      key: 'lessons',
      kind: 'LESSON_EVAL',
      instances: 1,
      weight: 20,
      points: { ...DEFAULT_FEED_POINTS.LESSON_EVAL },
      ...data,
    });
  const term = (...components: AssessmentComponentSpec[]) =>
    scheme([{ key: 'annual', weight: 100, components }]);
  const codes = (s: AssessmentSchemeSpec) => assessmentSchemeProblems(s).map((p) => p.code);

  it('accepts a feed beside an exam, and refuses one in a term without an exam', () => {
    expect(codes(term(lessons(), exam('exam', 80)))).toEqual([]);
    expect(assessmentSchemeProblems(term(component({ key: 'ct' }), lessons()))).toEqual([
      { code: 'FEED_NEEDS_EXAM', term: 0, component: 1 },
    ]);
  });

  it('a feed is one instance, averaged, without make-up', () => {
    for (const data of [
      { instances: 3 },
      { aggregation: 'SUM' as const },
      { aggregation: 'BEST_N' as const, bestN: 1 },
      { absentRule: 'MAKE_UP' as const },
    ]) {
      expect(codes(term(lessons(data), exam('exam', 80)))).toContain('FEED_COMPONENT');
    }
    expect(codes(term(lessons({ absentRule: 'ZERO' }), exam('exam', 80)))).toEqual([]);
  });

  it('the points table: exactly the marks, whole 0 to 10, the highest above 0', () => {
    for (const points of [
      undefined,
      null,
      { GOOD: 3, AVERAGE: 2 },
      { GOOD: 3, AVERAGE: 2, WEAK: 1, FAIR: 1 },
      { GOOD: 11, AVERAGE: 2, WEAK: 1 },
      { GOOD: 2.5, AVERAGE: 2, WEAK: 1 },
      { GOOD: -1, AVERAGE: 0, WEAK: 0 },
      { GOOD: 0, AVERAGE: 0, WEAK: 0 },
    ] as (Readonly<Record<string, number>> | null | undefined)[]) {
      expect(codes(term(lessons({ points }), exam('exam', 80)))).toEqual(['FEED_POINTS']);
    }
    expect(
      codes(term(lessons({ points: { GOOD: 0, AVERAGE: 0, WEAK: 10 } }), exam('exam', 80))),
    ).toEqual([]);
    // Any other part refuses a table.
    expect(codes(term(component({ points: { GOOD: 3 } }), exam('exam', 80)))).toEqual([
      'FEED_POINTS',
    ]);
  });

  it('each day is one instance out of the highest points; ABSENT by the absent rule', () => {
    const days = [
      { date: '2027-02-03', mark: 'WEAK' },
      { date: '2027-02-01', mark: 'GOOD' },
      { date: '2027-02-02', mark: 'ABSENT' },
      { date: '2027-02-04', mark: 'AVERAGE' },
    ];
    const inst = feedInstances(DEFAULT_FEED_POINTS.LESSON_EVAL, days);
    expect(inst.map((i) => [i.order, i.fullMarks, i.scoreH, i.absent])).toEqual([
      [0, 3, 300, false],
      [1, 3, null, true],
      [2, 3, 100, false],
      [3, 3, 200, false],
    ]);
    // Excluded: (3 + 1 + 2) / 3 = 2 of 3. Zero: 6 / 4 = 1.5 of 3.
    expect(aggregateComponent(lessons(), inst).aggregateH).toBe(200);
    expect(aggregateComponent(lessons({ absentRule: 'ZERO' }), inst).aggregateH).toBe(150);
    // A mark the table does not name is left out (a Hifz mark in a lesson table).
    expect(
      feedInstances(DEFAULT_FEED_POINTS.LESSON_EVAL, [{ date: '2027-02-01', mark: 'FAIR' }]),
    ).toEqual([]);
  });

  it('lessons 20 + exam 80: the average of points scaled to the weight, cut once', () => {
    const spec = term(lessons(), exam('exam', 80));
    // GOOD, GOOD, AVERAGE: 8 / 3 = 2.66 of 3 → 2.66 / 3 × 20 = 17.73; exam 70 of 100 → 56.
    const r = schemeSubjectResult(spec, 100, {
      lessons: feedInstances(DEFAULT_FEED_POINTS.LESSON_EVAL, [
        { date: '2027-02-01', mark: 'GOOD' },
        { date: '2027-02-02', mark: 'GOOD' },
        { date: '2027-02-03', mark: 'AVERAGE' },
      ]),
      exam: [at(70, 100)],
    });
    expect(r.terms[0]!.components.map((c) => c.contributionH)).toEqual([1773, 5600]);
    expect(r.obtainedH).toBe(7373);
    // An earlier term as published: its aggregate as one instance gives the same line.
    const again = schemeSubjectResult(spec, 100, {
      lessons: [{ order: 0, fullMarks: 3, scoreH: 266, absent: false, madeUpH: null }],
      exam: [at(70, 100)],
    });
    expect(again.obtainedH).toBe(7373);
    // No lesson marks at all: nothing counted, named.
    const none = schemeSubjectResult(spec, 100, { lessons: [], exam: [at(70, 100)] });
    expect(none.noneCounted).toEqual(['lessons']);
    expect(none.obtainedH).toBe(5600);
  });

  it('FA4-H: Hifz lessons by quality; every lesson REPEAT counts 0, unlike no lesson at all', () => {
    const spec = term(
      lessons({ kind: 'HIFZ', points: { ...DEFAULT_FEED_POINTS.HIFZ } }),
      exam('exam', 80),
    );
    const hifz = (marks: string[]) =>
      feedInstances(
        DEFAULT_FEED_POINTS.HIFZ,
        marks.map((mark, i) => ({ date: `2027-02-0${i + 1}`, mark })),
      );
    expect(hifz(['GOOD', 'FAIR', 'WEAK', 'REPEAT']).map((x) => [x.fullMarks, x.scoreH])).toEqual([
      [3, 300],
      [3, 200],
      [3, 100],
      [3, 0],
    ]);
    // (3 + 2 + 1 + 0) / 4 = 1.5 of 3 → 10 of 20; the exam 56.
    expect(
      schemeSubjectResult(spec, 100, {
        lessons: hifz(['GOOD', 'FAIR', 'WEAK', 'REPEAT']),
        exam: [at(70, 100)],
      }).obtainedH,
    ).toBe(6600);
    // Every lesson to repeat: counted, 0 (no "nothing counted" warning).
    const repeat = schemeSubjectResult(spec, 100, {
      lessons: hifz(['REPEAT', 'REPEAT']),
      exam: [at(70, 100)],
    });
    expect(repeat.noneCounted).toEqual([]);
    expect(repeat.obtainedH).toBe(5600);
    // No lesson: nothing counted, named.
    const none = schemeSubjectResult(spec, 100, { lessons: [], exam: [at(70, 100)] });
    expect(none.noneCounted).toEqual(['lessons']);
  });
});
