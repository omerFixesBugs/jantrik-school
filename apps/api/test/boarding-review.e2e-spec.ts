import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  type BoardingAllotmentView,
  type BoardingChangeResult,
  type BoardingEndPreview,
  type FeeAmountsMatrix,
  type FeeLedger,
  type MealPlanMemberView,
} from '@jantrik/shared';
import { api, boardingSchool, day, type BoardingSchool } from './support/boarding.js';
import { createHarness, type Harness } from './support/harness.js';

/**
 * Money review round 1 of #55 (boarding) through the API: a month a seat's end cancelled comes
 * back when a seat holds it again (item 1), and the end says first what it will cancel; the 7-day
 * grace never charges a month without a seat (item 2); a meal plan closes only when empty (item
 * 4); an end is made once (item 8); the amounts screen names the meal plans (item 9).
 */
describe('boarding: money review round 1', () => {
  let h: Harness;
  let s: BoardingSchool;
  const admin = () => api(h, s.tokens.admin);
  const ledger = async (studentId: string) =>
    (await api(h, s.tokens.accountant).get(`/fees/students/${studentId}/ledger`).expect(200))
      .body as FeeLedger;
  /** A head's dues on a student's ledger, `period:STATUS`, in order. */
  const dues = async (studentId: string, headId = s.boardingHead.id) =>
    (await ledger(studentId)).dues
      .filter((d) => d.head.id === headId)
      .map((d) => `${d.periodKey}:${d.status}`);
  const open = async (studentId: string, headId = s.boardingHead.id) =>
    (await dues(studentId, headId)).filter((x) => x.endsWith(':OPEN')).map((x) => x.slice(0, 7));
  const allot = async (studentId: string, fromDate: string, roomId = s.rooms.big) =>
    (await admin().post('/boarding/allotments', { studentId, roomId, fromDate }).expect(201))
      .body as BoardingChangeResult<BoardingAllotmentView>;
  const end = (id: string, toDate: string, reason = 'বাড়ি চলে গেছে') =>
    admin().patch(`/boarding/allotments/${id}/end`, { toDate, reason });

  let roll = 90;
  /** A class 6 student created (admitted) on a given day. */
  const admittedOn = (on: string) =>
    withTenant(h.prisma, s.tenantId, async (tx) => {
      const st = await tx.student.create({
        data: {
          tenantId: s.tenantId,
          studentCode: `GR-${randomUUID().slice(0, 8)}`,
          nameEn: 'Late joiner',
          createdAt: new Date(`${on}T06:00:00Z`),
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId: s.tenantId,
          studentId: st.id,
          academicYearId: s.yearId,
          classLevelId: s.class6,
          sectionId: s.sectionId,
          roll: roll++,
        },
      });
      return st.id;
    });

  beforeAll(async () => {
    h = await createHarness();
    s = await boardingSchool(h);
  });

  afterAll(() => h.close());

  describe('item 1: a month cancelled by a seat’s end comes back when a seat holds it again', () => {
    it('a seat given in the wrong room, removed as a mistake and given again: every month is charged again', async () => {
      const st = s.boarders[0]!;
      const wrong = (await allot(st, day(s.m.p2, 1))).item;
      expect(await open(st)).toEqual([s.m.p2, s.m.p, s.m.c]);
      const removed = await end(wrong.id, addDays(day(s.m.p2, 1), -1), 'ভুল কক্ষ').expect(200);
      expect(
        (removed.body as BoardingChangeResult<BoardingAllotmentView>).cancelledDues,
      ).toHaveLength(3);
      expect(await open(st)).toEqual([]);
      const right = await allot(st, day(s.m.p2, 1), s.rooms.small);
      expect(right.unchargedDues).toEqual([]);
      expect(await open(st)).toEqual([s.m.p2, s.m.p, s.m.c]);
      // The cancelled rows stay as history; one live due per month.
      expect((await dues(st)).filter((x) => x.endsWith(':CANCELLED'))).toHaveLength(3);
      await ledger(st);
      expect(await open(st)).toEqual([s.m.p2, s.m.p, s.m.c]);
    });

    it('a student who leaves on the 10th and comes back on the 12th is charged that month (due on the 15th)', async () => {
      const st = s.boarders[1]!;
      const a = (await allot(st, day(s.m.p2, 1))).item;
      await ledger(st);
      await end(a.id, day(s.m.p, 10)).expect(200);
      expect(await open(st)).toEqual([s.m.p2]);
      await allot(st, day(s.m.p, 12));
      expect(await open(st)).toEqual([s.m.p2, s.m.p, s.m.c]);
    });

    it('a due an admin cancelled is never made again, even when a seat holds its month', async () => {
      const st = s.boarders[2]!;
      await allot(st, day(s.m.p2, 1));
      const due = (await ledger(st)).dues.find(
        (d) => d.head.id === s.boardingHead.id && d.periodKey === s.m.p,
      )!;
      await admin().post(`/fees/dues/${due.id}/cancel`, { reason: 'মাফ করা হলো' }).expect(200);
      await ledger(st);
      expect(await dues(st)).toEqual([`${s.m.p2}:OPEN`, `${s.m.p}:CANCELLED`, `${s.m.c}:OPEN`]);
    });

    it('the end says first what it will cancel (and what blocks it), changing nothing', async () => {
      const st = s.boarders[3]!;
      const a = (await allot(st, day(s.m.p2, 1))).item;
      await ledger(st);
      const preview = (
        await admin()
          .get(`/boarding/allotments/${a.id}/end-preview?toDate=${day(s.m.p, 10)}`)
          .expect(200)
      ).body as BoardingEndPreview;
      expect(preview.cancels.map((d) => d.periodKey)).toEqual([s.m.p, s.m.c]);
      expect(preview.blockedBy).toEqual([]);
      expect(await open(st)).toEqual([s.m.p2, s.m.p, s.m.c]);
      // A paid one is named as what blocks the end.
      const due = (await ledger(st)).dues.find(
        (d) => d.head.id === s.boardingHead.id && d.periodKey === s.m.p,
      )!;
      await api(h, s.tokens.accountant)
        .post('/fees/payments', {
          studentId: st,
          dueIds: [due.id],
          amountPaisa: 5_000,
          expectedOutstandingPaisa: due.balance.total,
          clientRequestId: randomUUID(),
        })
        .expect(201);
      const blocked = (
        await admin()
          .get(`/boarding/allotments/${a.id}/end-preview?toDate=${day(s.m.p, 10)}`)
          .expect(200)
      ).body as BoardingEndPreview;
      expect(blocked.blockedBy.map((d) => d.periodKey)).toEqual([s.m.p]);
      // A meal plan membership's end says the same.
      const m = (
        (
          await admin()
            .post(`/boarding/meal-plans/${s.fullBoard}/members`, {
              studentId: st,
              fromDate: day(s.m.p2, 1),
            })
            .expect(201)
        ).body as BoardingChangeResult<MealPlanMemberView>
      ).item;
      await ledger(st);
      const meals = (
        await admin()
          .get(`/boarding/meal-members/${m.id}/end-preview?toDate=${day(s.m.p, 20)}`)
          .expect(200)
      ).body as BoardingEndPreview;
      expect(meals.cancels.map((d) => d.periodKey)).toEqual([s.m.c]);
    });
  });

  describe('item 2: the 7-day grace never charges a month in which no seat was held', () => {
    it('admitted on the 28th, seat and meal plan from the 1st of the next month: that month only', async () => {
      const st = await admittedOn(day(s.m.p2, 28));
      await allot(st, day(s.m.p, 1));
      await admin()
        .post(`/boarding/meal-plans/${s.fullBoard}/members`, {
          studentId: st,
          fromDate: day(s.m.p, 1),
        })
        .expect(201);
      expect(await open(st)).toEqual([s.m.p, s.m.c]);
      expect(await open(st, s.mealHead.id)).toEqual([s.m.p, s.m.c]);
    });

    it('a seat ending on its month’s last day keeps that month’s due (due later by the grace), cancels the next', async () => {
      const st = await admittedOn(day(s.m.p2, 28));
      const a = (await allot(st, day(s.m.p2, 28))).item;
      const first = (await ledger(st)).dues.find(
        (d) => d.head.id === s.boardingHead.id && d.periodKey === s.m.p2,
      )!;
      expect(first.dueDate > addDays(`${s.m.p}-01`, -1)).toBe(true); // moved into the next month
      const lastDay = addDays(`${s.m.p}-01`, -1);
      const res = await end(a.id, lastDay).expect(200);
      expect(
        (res.body as BoardingChangeResult<BoardingAllotmentView>).cancelledDues.map(
          (d) => d.periodKey,
        ),
      ).toEqual([s.m.p, s.m.c]);
      expect(await open(st)).toEqual([s.m.p2]);
    });
  });

  it('item 4: a meal plan is not closed while anyone is on it (409 MEAL_PLAN_IN_USE)', async () => {
    const plan = (
      await admin()
        .post('/boarding/meal-plans', { nameBn: 'রাতের খাবার', meals: ['DINNER'] })
        .expect(201)
    ).body as { id: string };
    const m = (
      (
        await admin()
          .post(`/boarding/meal-plans/${plan.id}/members`, {
            studentId: s.boarders[5],
            fromDate: s.today,
          })
          .expect(201)
      ).body as BoardingChangeResult<MealPlanMemberView>
    ).item;
    const refused = await admin().patch(`/boarding/meal-plans/${plan.id}`, { isActive: false });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('MEAL_PLAN_IN_USE');
    await admin()
      .patch(`/boarding/meal-members/${m.id}/end`, {
        toDate: addDays(s.today, -1),
        reason: 'ভুল করে দেওয়া',
      })
      .expect(200);
    await admin().patch(`/boarding/meal-plans/${plan.id}`, { isActive: false }).expect(200);
  });

  it('item 8: ending an ended seat again on the same day changes nothing', async () => {
    const a = (await allot(s.boarders[6]!, day(s.m.p2, 1))).item;
    await end(a.id, day(s.m.p2, 20), 'প্রথম কারণ').expect(200);
    const again = await end(a.id, day(s.m.p2, 20), 'দ্বিতীয় কারণ').expect(200);
    expect((again.body as BoardingChangeResult<BoardingAllotmentView>).item.endReason).toBe(
      'প্রথম কারণ',
    );
    const audits = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.count({ where: { entity: 'boarding_allotment', entityId: a.id } }),
    );
    expect(audits).toBe(2); // the CREATE and the one end
  });

  it('item 9: the amounts screen names a meal head’s plan', async () => {
    const grid = (await admin().get(`/fees/amounts?academicYearId=${s.yearId}`).expect(200))
      .body as FeeAmountsMatrix;
    const meals = grid.heads.find((x) => x.id === s.mealHead.id)!;
    expect(meals.mealPlan).toEqual({
      id: s.fullBoard,
      nameBn: 'পূর্ণ বোর্ডিং',
      nameEn: 'Full board',
    });
  });
});
