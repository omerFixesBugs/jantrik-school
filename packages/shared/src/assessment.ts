/**
 * Flexible assessment (docs/plans/flexible-assessment.md, FA1): a subject's final mark made from
 * small assessments (class tests, homework…) and the term exams, by an institute's scheme.
 *
 * Pure functions in hundredths of a mark, cut, never rounded (MP-32, FA-7):
 * - a component's aggregate is cut once (an average, a sum moved to a common full mark);
 * - the final mark is the exact weighted sum of the aggregates, cut once: p% in every part gives
 *   exactly p% of the subject's full marks;
 * - the report card's lines (terms, then components) are the exact values spread by the largest
 *   remainder, so they add up to the final mark.
 * A scheme of one exam at 100 (the NCTB standard preset) gives exactly the exam's own marks, for
 * any full marks (75, 50…): the result an institute without a scheme gets today.
 */

export const ASSESSMENT_KINDS = [
  'CLASS_TEST',
  'HOMEWORK',
  'CLASSWORK',
  'CLASS_PERFORMANCE',
  'PROJECT',
  'ORAL',
  'PRACTICAL',
  'TERM_EXAM',
  'FINAL_EXAM',
  'LESSON_EVAL',
  'HIFZ',
] as const;
export type AssessmentKind = (typeof ASSESSMENT_KINDS)[number];

/**
 * Where a component's marks come from: typed per instance (`ENTRY`), an exam's subject total
 * (`EXAM`), the daily lesson evaluation or the Hifz register (FA4). It follows from the kind.
 */
export type AssessmentSource = 'ENTRY' | 'EXAM' | 'LESSON_EVAL' | 'HIFZ';

export function assessmentSource(kind: AssessmentKind): AssessmentSource {
  switch (kind) {
    case 'TERM_EXAM':
    case 'FINAL_EXAM':
      return 'EXAM';
    case 'LESSON_EVAL':
      return 'LESSON_EVAL';
    case 'HIFZ':
      return 'HIFZ';
    default:
      return 'ENTRY';
  }
}

/** A feed: the part's marks come from another module's daily record (FA4). */
export type FeedSource = 'LESSON_EVAL' | 'HIFZ';

export const isFeed = (source: AssessmentSource): source is FeedSource =>
  source === 'LESSON_EVAL' || source === 'HIFZ';

/**
 * A feed's points table, as the scheme editor starts it (docs/plans/fa4-feeds.md): the feed's
 * marks (ABSENT aside: the part's absent rule) to whole points, 0 to {@link FEED_POINTS_MAX}, the
 * highest above 0. Its keys are the feed's marks. The Hifz table is FA4-H's default (14 Dec 2026),
 * to verify with a Qawmi teacher.
 */
export const DEFAULT_FEED_POINTS = {
  LESSON_EVAL: { GOOD: 3, AVERAGE: 2, WEAK: 1 },
  HIFZ: { GOOD: 3, FAIR: 2, WEAK: 1, REPEAT: 0 },
} as const satisfies Record<FeedSource, Record<string, number>>;
export const FEED_POINTS_MAX = 10;
export const FEED_MARKS = [
  ...new Set([
    ...Object.keys(DEFAULT_FEED_POINTS.LESSON_EVAL),
    ...Object.keys(DEFAULT_FEED_POINTS.HIFZ),
  ]),
] as ('GOOD' | 'AVERAGE' | 'WEAK' | 'FAIR' | 'REPEAT')[];

export const ASSESSMENT_AGGREGATIONS = ['AVERAGE', 'BEST_N', 'SUM', 'LATEST'] as const;
export type AssessmentAggregation = (typeof ASSESSMENT_AGGREGATIONS)[number];

/**
 * What an absence does (FA-3): `ZERO` counts 0; `EXCLUDED` leaves the instance out; `MAKE_UP`
 * leaves it out until a make-up mark is entered, which then counts (unresolved: a publish blocker).
 */
export const ABSENT_RULES = ['ZERO', 'EXCLUDED', 'MAKE_UP'] as const;
export type AbsentRule = (typeof ABSENT_RULES)[number];

/** FA-3's default: an exam's absence counts 0 (as today); a small assessment's is left out. */
export function defaultAbsentRule(kind: AssessmentKind): AbsentRule {
  return assessmentSource(kind) === 'EXAM' ? 'ZERO' : 'EXCLUDED';
}

export const ASSESSMENT_LIMITS = {
  terms: 4,
  componentsPerTerm: 12,
  /** A component's full marks, as set in a scheme. */
  fullMarks: 1000,
  /** An instance's or a subject's full marks: an exam subject may total up to 12 parts × 1000. */
  subjectFullMarks: 12_000,
  instances: 100,
  weight: 1000,
} as const;

export interface AssessmentComponentSpec {
  /** Unique in the scheme. */
  key: string;
  kind: AssessmentKind;
  /** Each instance's usual full marks (an exam brings its own subject full marks). */
  fullMarks: number;
  /** Instances planned ("3 of 4 taken"): not a limit, except as SUM's cap. */
  instances: number;
  aggregation: AssessmentAggregation;
  /** BEST_N only: how many count. */
  bestN: number | null;
  /** Its share of the term, in marks out of the term's total (FA-1: CT 20 + exam 80). */
  weight: number;
  absentRule: AbsentRule;
  /** A feed's points table (FA4): exactly its marks; absent (or null) for any other part. */
  points?: Readonly<Record<string, number>> | null;
}

export interface AssessmentTermSpec {
  key: string;
  /** Its share of the final mark, in percent; the terms add up to 100 (FA-2). */
  weight: number;
  components: AssessmentComponentSpec[];
}

export interface AssessmentSchemeSpec {
  terms: AssessmentTermSpec[];
}

// ── Checking a scheme ──

export type AssessmentSchemeProblemCode =
  | 'TERM_COUNT'
  | 'TERM_WEIGHTS'
  | 'TERM_EMPTY'
  | 'TOO_MANY_COMPONENTS'
  | 'DUPLICATE_KEY'
  | 'BAD_NUMBER'
  | 'BAD_VALUE'
  | 'BEST_N'
  | 'EXAM_COMPONENT'
  | 'TWO_EXAMS'
  /** A feed: one instance, AVERAGE, and an absent rule of ZERO or EXCLUDED (no make-up). */
  | 'FEED_COMPONENT'
  /** A feed without its exact points table, or another part with one. */
  | 'FEED_POINTS'
  /** A feed's term needs an exam: its last day ends the feed's window. */
  | 'FEED_NEEDS_EXAM';

export interface AssessmentSchemeProblem {
  code: AssessmentSchemeProblemCode;
  /** The term's index, and the component's within it, when the problem is theirs. */
  term?: number;
  component?: number;
}

const wholeIn = (n: number, min: number, max: number): boolean =>
  Number.isInteger(n) && n >= min && n <= max;

const known = <T extends string>(list: readonly T[], value: string): boolean =>
  (list as readonly string[]).includes(value);

/** What is wrong with a scheme; empty when it can be used. */
export function assessmentSchemeProblems(spec: AssessmentSchemeSpec): AssessmentSchemeProblem[] {
  const problems: AssessmentSchemeProblem[] = [];
  const { terms } = spec;
  if (terms.length < 1 || terms.length > ASSESSMENT_LIMITS.terms) {
    problems.push({ code: 'TERM_COUNT' });
  }
  if (terms.some((t) => !wholeIn(t.weight, 1, 100))) {
    terms.forEach((t, term) => {
      if (!wholeIn(t.weight, 1, 100)) problems.push({ code: 'BAD_NUMBER', term });
    });
  } else if (terms.length > 0 && terms.reduce((n, t) => n + t.weight, 0) !== 100) {
    problems.push({ code: 'TERM_WEIGHTS' });
  }
  const keys = new Set<string>();
  terms.forEach((t, term) => {
    if (keys.has(t.key) || t.key.trim() === '') problems.push({ code: 'DUPLICATE_KEY', term });
    keys.add(t.key);
    if (t.components.length === 0) problems.push({ code: 'TERM_EMPTY', term });
    if (t.components.length > ASSESSMENT_LIMITS.componentsPerTerm) {
      problems.push({ code: 'TOO_MANY_COMPONENTS', term });
    }
    let exams = 0;
    const feeds: number[] = [];
    t.components.forEach((c, component) => {
      const at = { term, component };
      if (keys.has(c.key) || c.key.trim() === '') problems.push({ code: 'DUPLICATE_KEY', ...at });
      keys.add(c.key);
      if (
        !known(ASSESSMENT_KINDS, c.kind) ||
        !known(ASSESSMENT_AGGREGATIONS, c.aggregation) ||
        !known(ABSENT_RULES, c.absentRule)
      ) {
        problems.push({ code: 'BAD_VALUE', ...at });
        return;
      }
      if (
        !wholeIn(c.fullMarks, 1, ASSESSMENT_LIMITS.fullMarks) ||
        !wholeIn(c.instances, 1, ASSESSMENT_LIMITS.instances) ||
        !wholeIn(c.weight, 1, ASSESSMENT_LIMITS.weight)
      ) {
        problems.push({ code: 'BAD_NUMBER', ...at });
      }
      if (
        c.aggregation === 'BEST_N'
          ? c.bestN === null || !wholeIn(c.bestN, 1, c.instances)
          : c.bestN !== null
      ) {
        problems.push({ code: 'BEST_N', ...at });
      }
      if (assessmentSource(c.kind) === 'EXAM') {
        exams += 1;
        // One exam: its subject total, once; an absence counts 0, as today (there is no make-up).
        if (c.instances !== 1 || c.aggregation !== 'LATEST' || c.absentRule !== 'ZERO') {
          problems.push({ code: 'EXAM_COMPONENT', ...at });
        }
      }
      const source = assessmentSource(c.kind);
      if (isFeed(source)) {
        feeds.push(component);
        if (c.instances !== 1 || c.aggregation !== 'AVERAGE' || c.absentRule === 'MAKE_UP') {
          problems.push({ code: 'FEED_COMPONENT', ...at });
        }
        if (!feedPointsOk(source, c.points)) problems.push({ code: 'FEED_POINTS', ...at });
      } else if (c.points !== undefined && c.points !== null) {
        problems.push({ code: 'FEED_POINTS', ...at });
      }
    });
    if (exams > 1) problems.push({ code: 'TWO_EXAMS', term });
    if (exams === 0) {
      for (const component of feeds) problems.push({ code: 'FEED_NEEDS_EXAM', term, component });
    }
  });
  return problems;
}

/** Exactly the feed's marks, each whole from 0 to the most, the highest above 0. */
export function feedPointsOk(
  source: FeedSource,
  points: Readonly<Record<string, number>> | null | undefined,
): boolean {
  if (!points) return false;
  const marks = Object.keys(DEFAULT_FEED_POINTS[source]);
  const keys = Object.keys(points);
  return (
    keys.length === marks.length &&
    marks.every((m) => keys.includes(m) && wholeIn(points[m]!, 0, FEED_POINTS_MAX)) &&
    Math.max(...marks.map((m) => points[m]!)) > 0
  );
}

/** One day of a feed for one student: its mark (ABSENT, or one of the feed's marks). */
export interface FeedDay {
  /** YYYY-MM-DD. */
  date: string;
  mark: string;
}

/**
 * A feed's days as a part's instances (FA4): each evaluation (a day's kitab) one instance out of
 * the highest points,
 * worth its mark's points; ABSENT is an absence (the part's absent rule); a mark the table does
 * not name is left out. Ordered by date.
 */
export function feedInstances(
  points: Readonly<Record<string, number>>,
  days: readonly FeedDay[],
): AssessmentInstanceScore[] {
  const fullMarks = Math.max(...Object.values(points));
  return [...days]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .flatMap((d, order): AssessmentInstanceScore[] => {
      if (d.mark === 'ABSENT') {
        return [{ order, fullMarks, scoreH: null, absent: true, madeUpH: null }];
      }
      const p = points[d.mark];
      return p === undefined
        ? []
        : [{ order, fullMarks, scoreH: p * 100, absent: false, madeUpH: null }];
    });
}

/** An exact non-negative fraction. */
interface Exact {
  n: bigint;
  d: bigint;
}

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
const exact = (n: bigint, d: bigint): Exact => {
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
};
const plus = (a: Exact, b: Exact): Exact => exact(a.n * b.d + b.n * a.d, a.d * b.d);
const ZERO_EXACT: Exact = { n: 0n, d: 1n };

// ── One component's aggregate ──

/** One instance's entry for one student (an exam: its subject total). */
export interface AssessmentInstanceScore {
  /** Later instances have larger values (the date, then the order of creation): LATEST. */
  order: number;
  /** Whole marks, 1 to 1000. */
  fullMarks: number;
  /** Null with `absent` false: not entered yet. 0 to the full marks, in hundredths. */
  scoreH: number | null;
  absent: boolean;
  /** MAKE_UP: the make-up mark, once entered (0 to the full marks, in hundredths). */
  madeUpH: number | null;
}

export interface ComponentAggregate {
  /** Instances counted: marks, made-up marks, and absences under ZERO. */
  counted: number;
  /** Instances with an entry (marks or absent). */
  taken: number;
  /** Instances not entered yet: never counted. */
  blank: number;
  /** MAKE_UP absences still without a make-up mark. */
  unresolved: number;
  /** Out of `outOf` marks, in hundredths; null when nothing counted. */
  aggregateH: number | null;
  /** Whole marks. */
  outOf: number;
}

const markOk = (h: number | null, fullMarks: number) =>
  h === null || (Number.isInteger(h) && h >= 0 && h <= fullMarks * 100);

/**
 * A component's aggregate for one student, from every instance of the component (the student's
 * blank and absent ones too). Instances that share one full mark keep it ("17 of 20"); with mixed
 * full marks each mark is first moved to the component's full marks (cut). BEST_N with fewer
 * counted than N averages those counted (FA-4). LATEST takes the highest order (a tie: the higher
 * mark). SUM adds the marks (each moved to the common full mark, the sum cut once), out of that
 * full mark × the instances planned, capped there. Marks outside 0 to the full marks are refused (RangeError): the API checks them first.
 */
export function aggregateComponent(
  spec: AssessmentComponentSpec,
  instances: readonly AssessmentInstanceScore[],
): ComponentAggregate {
  for (const i of instances) {
    if (
      !wholeIn(i.fullMarks, 1, ASSESSMENT_LIMITS.subjectFullMarks) ||
      !markOk(i.scoreH, i.fullMarks) ||
      !markOk(i.madeUpH, i.fullMarks)
    ) {
      throw new RangeError(`An instance of ${spec.key} has marks outside its full marks`);
    }
  }
  let blank = 0;
  let taken = 0;
  let unresolved = 0;
  const counted: { order: number; fullMarks: number; markH: number }[] = [];
  for (const i of instances) {
    if (!i.absent && i.scoreH === null) {
      blank += 1;
      continue;
    }
    taken += 1;
    if (!i.absent) {
      counted.push({ order: i.order, fullMarks: i.fullMarks, markH: i.scoreH! });
    } else if (spec.absentRule === 'ZERO') {
      counted.push({ order: i.order, fullMarks: i.fullMarks, markH: 0 });
    } else if (spec.absentRule === 'MAKE_UP') {
      if (i.madeUpH !== null) {
        counted.push({ order: i.order, fullMarks: i.fullMarks, markH: i.madeUpH });
      } else {
        unresolved += 1;
      }
    }
  }
  // Every instance decides the full mark, so one component reads the same for every student.
  const fulls = new Set(instances.map((i) => i.fullMarks));
  const base = fulls.size === 1 ? instances[0]!.fullMarks : spec.fullMarks;
  const outOf = spec.aggregation === 'SUM' ? base * spec.instances : base;
  let aggregateH: number | null = null;
  if (counted.length > 0) {
    const norm = counted.map((c) => ({
      order: c.order,
      h: c.fullMarks === base ? c.markH : Math.floor((c.markH * base) / c.fullMarks),
    }));
    const average = (hs: number[]) => Math.floor(hs.reduce((a, b) => a + b, 0) / hs.length);
    switch (spec.aggregation) {
      case 'AVERAGE':
        aggregateH = average(norm.map((n) => n.h));
        break;
      case 'BEST_N': {
        const best = norm.map((n) => n.h).sort((a, b) => b - a);
        aggregateH = average(best.slice(0, Math.max(1, spec.bestN ?? 1)));
        break;
      }
      case 'SUM': {
        // Σ markH × base / fullMarks, exact, then cut once.
        const sum = counted.reduce(
          (a, c) => plus(a, exact(BigInt(c.markH) * BigInt(base), BigInt(c.fullMarks))),
          ZERO_EXACT,
        );
        aggregateH = Math.min(Number(sum.n / sum.d), outOf * 100);
        break;
      }
      case 'LATEST':
        aggregateH = norm.reduce((a, n) =>
          n.order > a.order || (n.order === a.order && n.h > a.h) ? n : a,
        ).h;
        break;
    }
  }
  return { counted: counted.length, taken, blank, unresolved, aggregateH, outOf };
}

// ── A subject's final mark ──

export interface ComponentOutcome {
  key: string;
  aggregate: ComponentAggregate;
  /** Its line on the report card, in the subject's marks (hundredths): the lines add up. */
  contributionH: number;
  /** The most it can contribute, in the subject's marks (hundredths): the shares add up. */
  shareH: number;
}

export interface TermOutcome {
  key: string;
  components: ComponentOutcome[];
  /** The sum of its components' lines. */
  contributionH: number;
  /** Its weight in the subject's marks (hundredths). */
  shareH: number;
}

export interface SchemeSubjectResult {
  /** The final mark, out of `fullMarks`: graded as today (bands, GPA rules, division). */
  obtainedH: number;
  fullMarks: number;
  terms: TermOutcome[];
  /** Entries not made yet, across the components. */
  blank: number;
  /** MAKE_UP absences without a make-up mark (a publish blocker). */
  unresolved: number;
  /** Components where nothing counted for this student: they contribute 0. */
  noneCounted: string[];
}

/**
 * Whole hundredths for `parts` that add up to `total`: each part cut, then the hundredths left
 * over go one each to the parts with the largest remainders (the earlier first on a tie). With
 * `caps`, parts that would pass their cap come last, so a line rarely reads above its share.
 */
function spread(parts: readonly Exact[], total: bigint, caps?: readonly number[]): number[] {
  const lines = parts.map((p) => p.n / p.d);
  const left = Number(total - lines.reduce((a, b) => a + b, 0n));
  if (left < 0 || left > parts.length) throw new RangeError('The lines cannot add up');
  const order = parts
    .map((_, i) => i)
    .sort((a, b) => {
      const ra = parts[a]!.n % parts[a]!.d;
      const rb = parts[b]!.n % parts[b]!.d;
      if (caps) {
        const overA = Number(lines[a]!) + 1 > caps[a]!;
        const overB = Number(lines[b]!) + 1 > caps[b]!;
        if (overA !== overB) return overA ? 1 : -1;
      }
      const cmp = rb * parts[a]!.d - ra * parts[b]!.d;
      return cmp > 0n ? 1 : cmp < 0n ? -1 : a - b;
    });
  for (const i of order.slice(0, left)) lines[i]! += 1n;
  return lines.map(Number);
}

/**
 * A subject's final mark by a scheme, out of the subject's full marks. `scores` holds each
 * component's instances for the student, by component key (an exam component: one instance,
 * the exam's subject total out of its own full marks). The scheme must have no problems.
 *
 * Each aggregate is cut once; the final mark is the exact weighted sum of the aggregates, cut
 * once (FA-7). A student at p% in every component gets exactly p% of the full marks. The report
 * card's lines (terms, then each term's components) are the exact values spread by the largest
 * remainder, so they add up to the final mark and, at full marks, equal the shares.
 */
export function schemeSubjectResult(
  spec: AssessmentSchemeSpec,
  subjectFullMarks: number,
  scores: Readonly<Record<string, readonly AssessmentInstanceScore[] | undefined>>,
): SchemeSubjectResult {
  if (!wholeIn(subjectFullMarks, 1, ASSESSMENT_LIMITS.subjectFullMarks)) {
    throw new RangeError('A subject needs whole full marks for a scheme');
  }
  const full = BigInt(subjectFullMarks) * 100n;
  // The terms' weights out of their sum: 100 for a stored scheme; FA3 counts the terms so far.
  const weights = BigInt(spec.terms.reduce((n, t) => n + t.weight, 0));
  if (weights <= 0n) throw new RangeError('A scheme needs terms with weight');
  let blank = 0;
  let unresolved = 0;
  const noneCounted: string[] = [];
  const terms = spec.terms.map((term) => {
    const termTotal = BigInt(term.components.reduce((n, c) => n + c.weight, 0));
    const components = term.components.map((c) => {
      const aggregate = aggregateComponent(c, scores[c.key] ?? []);
      blank += aggregate.blank;
      unresolved += aggregate.unresolved;
      if (aggregate.aggregateH === null) noneCounted.push(c.key);
      // (weight / termTotal) of (term weight / the terms' weights) of the full marks, in hundredths.
      const share = exact(BigInt(c.weight) * BigInt(term.weight) * full, termTotal * weights);
      // aggregateH / (outOf × 100) of the share.
      const value =
        aggregate.aggregateH === null
          ? ZERO_EXACT
          : exact(BigInt(aggregate.aggregateH) * share.n, BigInt(aggregate.outOf) * 100n * share.d);
      return { key: c.key, aggregate, share, value };
    });
    return {
      key: term.key,
      components,
      share: exact(BigInt(term.weight) * full, weights),
      value: components.reduce((a, c) => plus(a, c.value), ZERO_EXACT),
    };
  });
  // The terms' shares add up to the full marks even when their weights do not divide it (FA3:
  // the terms so far, e.g. 30 + 40 of 100).
  const termShares = spread(
    terms.map((t) => t.share),
    full,
  );
  const totalExact = terms.reduce((a, t) => plus(a, t.value), ZERO_EXACT);
  const obtainedH = totalExact.n / totalExact.d;
  const termLines = spread(
    terms.map((t) => t.value),
    obtainedH,
  );
  return {
    obtainedH: Number(obtainedH),
    fullMarks: subjectFullMarks,
    terms: terms.map((t, i): TermOutcome => {
      const shares = spread(
        t.components.map((c) => c.share),
        BigInt(termShares[i]!),
      );
      const lines = spread(
        t.components.map((c) => c.value),
        BigInt(termLines[i]!),
        shares,
      );
      return {
        key: t.key,
        components: t.components.map((c, j) => ({
          key: c.key,
          aggregate: c.aggregate,
          contributionH: lines[j]!,
          shareH: shares[j]!,
        })),
        contributionH: termLines[i]!,
        shareH: termShares[i]!,
      };
    }),
    blank,
    unresolved,
    noneCounted,
  };
}

// ── Presets (FA-10: each to verify against a real sample) ──

export interface AssessmentNames {
  bn: string;
  en: string;
}

export interface AssessmentPreset {
  key: string;
  name: AssessmentNames;
  terms: (Omit<AssessmentTermSpec, 'components'> & {
    name: AssessmentNames;
    components: (AssessmentComponentSpec & { name: AssessmentNames })[];
  })[];
}

const N = {
  annual: { bn: 'বার্ষিক', en: 'Annual' },
  halfYearly: { bn: 'অর্ধবার্ষিক', en: 'Half-yearly' },
  annualExam: { bn: 'বার্ষিক পরীক্ষা', en: 'Annual exam' },
  halfYearlyExam: { bn: 'অর্ধবার্ষিক পরীক্ষা', en: 'Half-yearly exam' },
  classTests: { bn: 'শ্রেণি পরীক্ষা', en: 'Class tests' },
  homework: { bn: 'বাড়ির কাজ', en: 'Homework' },
  classwork: { bn: 'শ্রেণির কাজ', en: 'Classwork' },
  performance: { bn: 'শ্রেণিতে অংশগ্রহণ', en: 'Class performance' },
  project: { bn: 'প্রকল্প', en: 'Project' },
  weekly: { bn: 'সাপ্তাহিক পরীক্ষা', en: 'Weekly tests' },
} satisfies Record<string, AssessmentNames>;

const exam = (key: string, kind: 'TERM_EXAM' | 'FINAL_EXAM', weight: number) => ({
  key,
  name: kind === 'FINAL_EXAM' ? N.annualExam : N.halfYearlyExam,
  kind,
  fullMarks: 100,
  instances: 1,
  aggregation: 'LATEST' as const,
  bestN: null,
  weight,
  absentRule: 'ZERO' as const,
});

const entry = (
  key: string,
  name: AssessmentNames,
  kind: AssessmentKind,
  fullMarks: number,
  instances: number,
  weight: number,
  best: number | null = null,
) => ({
  key,
  name,
  kind,
  fullMarks,
  instances,
  aggregation: best === null ? ('AVERAGE' as const) : ('BEST_N' as const),
  bestN: best,
  weight,
  absentRule: defaultAbsentRule(kind),
});

/** The presets an institute copies into its own schemes and may then edit. */
export const ASSESSMENT_PRESETS: readonly AssessmentPreset[] = [
  {
    // Exactly today's result: what an institute without a scheme gets.
    key: 'standard',
    name: { bn: 'সাধারণ: বার্ষিক পরীক্ষা ১০০', en: 'Standard: annual exam 100' },
    terms: [
      {
        key: 'annual',
        name: N.annual,
        weight: 100,
        components: [exam('final', 'FINAL_EXAM', 100)],
      },
    ],
  },
  {
    key: 'ct20-exam80',
    name: { bn: 'শ্রেণি পরীক্ষা ২০ + পরীক্ষা ৮০', en: 'Class tests 20 + exam 80' },
    terms: [
      {
        key: 'annual',
        name: N.annual,
        weight: 100,
        components: [
          entry('ct', N.classTests, 'CLASS_TEST', 20, 4, 20),
          exam('final', 'FINAL_EXAM', 80),
        ],
      },
    ],
  },
  {
    key: 'ct20-exam80-terms',
    name: {
      bn: 'অর্ধবার্ষিক ৪০ + বার্ষিক ৬০ (প্রতিটিতে শ্রেণি পরীক্ষা ২০)',
      en: 'Half-yearly 40 + annual 60 (class tests 20 in each)',
    },
    terms: [
      {
        key: 'half-yearly',
        name: N.halfYearly,
        weight: 40,
        components: [
          entry('ct-1', N.classTests, 'CLASS_TEST', 20, 2, 20),
          exam('half-yearly-exam', 'TERM_EXAM', 80),
        ],
      },
      {
        key: 'annual',
        name: N.annual,
        weight: 60,
        components: [
          entry('ct-2', N.classTests, 'CLASS_TEST', 20, 2, 20),
          exam('final', 'FINAL_EXAM', 80),
        ],
      },
    ],
  },
  {
    key: 'continuous-30-70',
    name: { bn: 'ধারাবাহিক মূল্যায়ন ৩০ + পরীক্ষা ৭০', en: 'Continuous assessment 30 + exam 70' },
    terms: [
      {
        key: 'annual',
        name: N.annual,
        weight: 100,
        components: [
          entry('ct', N.classTests, 'CLASS_TEST', 20, 4, 10),
          entry('homework', N.homework, 'HOMEWORK', 10, 10, 5),
          entry('classwork', N.classwork, 'CLASSWORK', 10, 10, 5),
          entry('performance', N.performance, 'CLASS_PERFORMANCE', 10, 2, 5),
          entry('project', N.project, 'PROJECT', 20, 1, 5),
          exam('final', 'FINAL_EXAM', 70),
        ],
      },
    ],
  },
  {
    // Today's Qawmi result (division mode is the exam's); the lesson evaluation can be added (FA4).
    key: 'befaq',
    name: { bn: 'বেফাক: বার্ষিক পরীক্ষা ১০০', en: 'Befaq: annual exam 100' },
    terms: [
      {
        key: 'annual',
        name: N.annual,
        weight: 100,
        components: [exam('final', 'FINAL_EXAM', 100)],
      },
    ],
  },
  {
    key: 'weekly-tests',
    name: { bn: 'সাপ্তাহিক পরীক্ষা: ১০টির সেরা ৮টি', en: 'Weekly tests: best 8 of 10' },
    terms: [
      {
        key: 'course',
        name: { bn: 'কোর্স', en: 'Course' },
        weight: 100,
        components: [entry('weekly', N.weekly, 'CLASS_TEST', 20, 10, 100, 8)],
      },
    ],
  },
];
