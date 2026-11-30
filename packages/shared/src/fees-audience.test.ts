import { describe, expect, it } from 'vitest';
import {
  audienceDay,
  heldOn,
  planStudentDues,
  type DateRange,
  type PlanHead,
  type PlanInput,
  type StudentMealPlanRanges,
} from './fees.js';

// Madrasa pack 2b (docs/boarding.md, review focus 4): a BOARDERS due for month M exists exactly
// when the student held a seat on M's due date; a MEAL_PLAN due exactly when they were a member
// of that plan on it. Head due day 15 unless said. The existing planner tests (fees.test.ts) are
// untouched: a head without an audience is ALL and ignores seats and meal plans.

const head = (over: Partial<PlanHead> & { id: string }): PlanHead => ({
  frequency: 'MONTHLY',
  dueDay: 15,
  dueOffsetDays: 0,
  oneTimeFrom: null,
  siblingEligible: false,
  isActive: true,
  fine: { type: 'NONE', amountPaisa: 0, capPaisa: null },
  ...over,
});

const tuition = head({ id: 'tuition', dueDay: 10 });
const boarding = head({ id: 'boarding', audience: 'BOARDERS' });
const fullBoard = head({ id: 'meals-full', audience: 'MEAL_PLAN', mealPlanId: 'full' });
const lunchOnly = head({ id: 'meals-lunch', audience: 'MEAL_PLAN', mealPlanId: 'lunch' });

const input = (
  boarder: { seats?: DateRange[]; mealPlans?: StudentMealPlanRanges[] } = {},
  over: Partial<PlanInput> = {},
): PlanInput => ({
  asOf: '2026-06-30',
  upTo: null,
  duesFrom: '2026-01-01',
  sibling: null,
  year: { id: 'y26', startDate: '2026-01-01', endDate: '2026-12-31' },
  heads: [tuition, boarding, fullBoard, lunchOnly],
  terms: [],
  amounts: ['tuition', 'boarding', 'meals-full', 'meals-lunch'].map((id) => ({
    feeHeadId: id,
    classLevelId: 'c6',
    studyGroupId: null,
    amountPaisa: 100000,
  })),
  student: {
    id: 's1',
    admittedOn: '2025-01-05',
    classLevelId: 'c6',
    studyGroupId: null,
    siblingRank: null,
    ...boarder,
  },
  concessions: [],
  ...over,
});

/** The months a head charges (period keys), in order. */
const months = (plan: PlanInput, headId = 'boarding') =>
  planStudentDues(plan)
    .filter((d) => d.feeHeadId === headId)
    .map((d) => d.periodKey);

const seat = (from: string, to: string | null = null): DateRange => ({ from, to });

describe('heldOn (a seat or a membership on one day)', () => {
  it('both ends count; an open end runs on', () => {
    const r = [seat('2026-03-10', '2026-03-20')];
    expect(heldOn(r, '2026-03-09')).toBe(false);
    expect(heldOn(r, '2026-03-10')).toBe(true);
    expect(heldOn(r, '2026-03-20')).toBe(true);
    expect(heldOn(r, '2026-03-21')).toBe(false);
    expect(heldOn([seat('2026-03-10')], '2030-01-01')).toBe(true);
  });

  it('an allotment ended the day before it began (removed as a mistake) is never held', () => {
    expect(heldOn([seat('2026-03-10', '2026-03-09')], '2026-03-10')).toBe(false);
    expect(heldOn([seat('2026-03-10', '2026-03-09')], '2026-03-09')).toBe(false);
  });

  it('no ranges: never held', () => {
    expect(heldOn([], '2026-03-15')).toBe(false);
  });
});

describe('planStudentDues with an audience (BOARDERS)', () => {
  it('joins on the 10th: that month is charged (10 ≤ 15), and every month after', () => {
    expect(months(input({ seats: [seat('2026-03-10')] }))).toEqual([
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
    ]);
  });

  it('joins on the 20th: that month is not charged, the next one is', () => {
    expect(months(input({ seats: [seat('2026-03-20')] }))).toEqual([
      '2026-04',
      '2026-05',
      '2026-06',
    ]);
  });

  it('leaves on the 20th: that month is charged, the next one is not', () => {
    expect(months(input({ seats: [seat('2026-01-01', '2026-03-20')] }))).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
    ]);
  });

  it('leaves on the 10th: that month is not charged (the seat ended before the 15th)', () => {
    expect(months(input({ seats: [seat('2026-01-01', '2026-03-10')] }))).toEqual([
      '2026-01',
      '2026-02',
    ]);
  });

  it('joins on the 3rd and leaves on the 12th: not charged at all', () => {
    expect(months(input({ seats: [seat('2026-03-03', '2026-03-12')] }))).toEqual([]);
  });

  it('joins on the 15th: charged (the due date itself counts)', () => {
    expect(months(input({ seats: [seat('2026-03-15')] }))[0]).toBe('2026-03');
  });

  it('leaves on the 15th: charged (the due date itself counts)', () => {
    expect(months(input({ seats: [seat('2026-01-01', '2026-03-15')] })).at(-1)).toBe('2026-03');
  });

  it('a room change on the 15th (one seat ends on the 14th, the next starts on the 15th): charged once', () => {
    const plan = input({ seats: [seat('2026-01-01', '2026-03-14'), seat('2026-03-15')] });
    const dues = planStudentDues(plan).filter((d) => d.feeHeadId === 'boarding');
    expect(dues.map((d) => d.periodKey)).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
    ]);
  });

  it('a gap over a whole month: that month is not charged', () => {
    const plan = input({ seats: [seat('2026-01-01', '2026-02-20'), seat('2026-04-01')] });
    expect(months(plan)).toEqual(['2026-01', '2026-02', '2026-04', '2026-05', '2026-06']);
  });

  it('an open-ended seat: every month from the first due date on or after it began', () => {
    expect(months(input({ seats: [seat('2026-02-16')] }))).toEqual([
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
    ]);
  });

  it('an end set back over a month: that month is no longer planned (the generator never adds it)', () => {
    // Ended on 31 May first, then set back to 10 May: May's due date (15 May) is no longer held.
    expect(months(input({ seats: [seat('2026-01-01', '2026-05-31')] })).at(-1)).toBe('2026-05');
    expect(months(input({ seats: [seat('2026-01-01', '2026-05-10')] })).at(-1)).toBe('2026-04');
  });

  it('a student without a seat gets no boarding due; a removed allotment counts as none', () => {
    expect(months(input())).toEqual([]);
    expect(months(input({ seats: [] }))).toEqual([]);
    expect(months(input({ seats: [seat('2026-03-10', '2026-03-09')] }))).toEqual([]);
  });

  it('paying ahead: future months only while the seat is held on their due dates', () => {
    const ahead = { asOf: '2026-06-30', upTo: '2026-09-30' };
    expect(months(input({ seats: [seat('2026-01-01')] }, ahead)).slice(-3)).toEqual([
      '2026-07',
      '2026-08',
      '2026-09',
    ]);
    expect(months(input({ seats: [seat('2026-01-01', '2026-08-01')] }, ahead)).at(-1)).toBe(
      '2026-07',
    );
  });

  it('uses the due date of the due itself: a late joiner gets 7 days, and a seat held on that day counts (MB-17)', () => {
    // Admitted on 12 March: March's due moves to 19 March (LATE_JOINER_GRACE_DAYS). A seat from
    // 18 March is held on it, so March is charged, exactly as the stored due date says.
    const plan = input({ seats: [seat('2026-03-18')] }, { asOf: '2026-03-31' });
    plan.student.admittedOn = '2026-03-12';
    const dues = planStudentDues(plan).filter((d) => d.feeHeadId === 'boarding');
    expect(dues).toEqual([
      expect.objectContaining({ periodKey: '2026-03', dueDate: '2026-03-19' }),
    ]);
    // A seat from 20 March is not held on 19 March: not charged.
    plan.student.seats = [seat('2026-03-20')];
    expect(planStudentDues(plan).some((d) => d.feeHeadId === 'boarding')).toBe(false);
  });

  it('a head with an audience that is not monthly never charges (the database refuses one: MB-14)', () => {
    const yearly = head({
      id: 'boarding',
      frequency: 'YEARLY',
      dueDay: null,
      dueOffsetDays: 0,
      audience: 'BOARDERS',
    });
    const plan = input({ seats: [seat('2026-01-01')] }, { heads: [tuition, yearly] });
    expect(months(plan)).toEqual([]);
  });

  it('ALL heads are unchanged: the same dues with and without seats or meal plans', () => {
    const without = planStudentDues(input()).filter((d) => d.feeHeadId === 'tuition');
    const withSeats = planStudentDues(
      input({
        seats: [seat('2026-03-03', '2026-03-12')],
        mealPlans: [{ planId: 'full', ranges: [seat('2026-01-01')] }],
      }),
    ).filter((d) => d.feeHeadId === 'tuition');
    expect(withSeats).toEqual(without);
    expect(without.map((d) => d.periodKey)).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
    ]);
    // A head with no audience at all (every head before 2b) is ALL.
    const legacy = { ...tuition };
    delete legacy.audience;
    expect(months(input({}, { heads: [legacy] }), 'tuition')).toHaveLength(6);
  });

  it('a concession still applies to a boarding due (a lillah boarder: FREE_FULL, MB-11)', () => {
    const plan = input(
      { seats: [seat('2026-01-01')] },
      {
        concessions: [
          {
            id: 'k1',
            feeHeadId: 'boarding',
            type: 'PERCENT',
            value: 100,
            validFrom: '2026-01-01',
            endedOn: null,
          },
        ],
      },
    );
    const dues = planStudentDues(plan).filter((d) => d.feeHeadId === 'boarding');
    expect(dues).toHaveLength(6);
    expect(dues.every((d) => d.concessionPaisa === 100000 && d.concessionId === 'k1')).toBe(true);
  });
});

describe('the audience day: the 7-day grace never reaches into the next month (review round 1 of #55, item 2)', () => {
  it('audienceDay is the due date, but never later than the last day of the period’s month', () => {
    expect(audienceDay('2026-03-19', '2026-03-01')).toBe('2026-03-19');
    expect(audienceDay('2026-11-04', '2026-10-01')).toBe('2026-10-31');
    expect(audienceDay('2027-01-04', '2026-12-01')).toBe('2026-12-31');
    expect(audienceDay('2026-03-04', '2026-02-01')).toBe('2026-02-28');
  });

  it('admitted 28 Oct, seat and meal plan from 1 Nov: October is not charged (no October day held), November is', () => {
    const plan = input(
      {
        seats: [seat('2026-11-01')],
        mealPlans: [{ planId: 'full', ranges: [seat('2026-11-01')] }],
      },
      { asOf: '2026-11-30' },
    );
    plan.student.admittedOn = '2026-10-28';
    expect(months(plan)).toEqual(['2026-11']);
    expect(months(plan, 'meals-full')).toEqual(['2026-11']);
    // The month's ALL head still gets its grace into November, as before.
    const tuitionOct = planStudentDues(plan).find(
      (d) => d.feeHeadId === 'tuition' && d.periodKey === '2026-10',
    );
    expect(tuitionOct?.dueDate).toBe('2026-11-04');
  });

  it('admitted 28 Dec with a seat from 1 Jan of the next year: the old year’s December is not charged', () => {
    const plan = input({ seats: [seat('2027-01-01')] }, { asOf: '2026-12-31' });
    plan.student.admittedOn = '2026-12-28';
    expect(months(plan)).toEqual([]);
  });

  it('admitted 28 Oct with a seat from 28 Oct: October is charged (held on 31 Oct), its due still on 4 Nov', () => {
    const plan = input({ seats: [seat('2026-10-28')] }, { asOf: '2026-11-30' });
    plan.student.admittedOn = '2026-10-28';
    const dues = planStudentDues(plan).filter((d) => d.feeHeadId === 'boarding');
    expect(dues.map((d) => [d.periodKey, d.dueDate])).toEqual([
      ['2026-10', '2026-11-04'],
      ['2026-11', '2026-11-15'],
    ]);
  });
});

describe('planStudentDues with an audience (MEAL_PLAN)', () => {
  it('a member is charged for their own plan only, not for another plan', () => {
    const plan = input({ mealPlans: [{ planId: 'full', ranges: [seat('2026-03-01')] }] });
    expect(months(plan, 'meals-full')).toEqual(['2026-03', '2026-04', '2026-05', '2026-06']);
    expect(months(plan, 'meals-lunch')).toEqual([]);
    // Meal plans do not need a seat, and a seat is not a meal plan.
    expect(months(plan, 'boarding')).toEqual([]);
  });

  it('a membership that ends before the due date is not charged that month', () => {
    const plan = input({
      mealPlans: [{ planId: 'full', ranges: [seat('2026-01-01', '2026-03-14')] }],
    });
    expect(months(plan, 'meals-full')).toEqual(['2026-01', '2026-02']);
  });

  it('a change of plan on the 15th: the old plan up to February, the new one from March', () => {
    const plan = input({
      mealPlans: [
        { planId: 'full', ranges: [seat('2026-01-01', '2026-03-14')] },
        { planId: 'lunch', ranges: [seat('2026-03-15')] },
      ],
    });
    expect(months(plan, 'meals-full')).toEqual(['2026-01', '2026-02']);
    expect(months(plan, 'meals-lunch')).toEqual(['2026-03', '2026-04', '2026-05', '2026-06']);
  });

  it('a MEAL_PLAN head without a plan never charges', () => {
    const broken = head({ id: 'meals-full', audience: 'MEAL_PLAN', mealPlanId: null });
    const plan = input(
      { mealPlans: [{ planId: 'full', ranges: [seat('2026-01-01')] }] },
      { heads: [broken] },
    );
    expect(months(plan, 'meals-full')).toEqual([]);
  });
});
