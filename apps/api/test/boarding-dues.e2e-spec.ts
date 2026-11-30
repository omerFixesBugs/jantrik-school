import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import { dateToDb } from '@jantrik/shared';
import type {
  BoardingAllotmentView,
  BoardingChangeResult,
  FeeDueView,
  FeeLedger,
  MealPlanMemberView,
} from '@jantrik/shared';
import { FeeDuesProcessor } from '../src/fees/dues/fee-dues.processor.js';
import { api, boardingSchool, day, type BoardingSchool } from './support/boarding.js';
import { createHarness, type Harness } from './support/harness.js';
import { platform, platformAdminCookie } from './support/platform.js';

/**
 * Boarding dues through the fees module (madrasa pack 2b, review focus 4): a boarding due for a
 * month exists exactly when the student held a seat on that month's due date (15th here), a meal
 * due exactly when they were on the plan. The ledger generates them; ending a seat cancels later
 * unpaid ones through the fees service and refuses over a paid one (MB-7).
 */
describe('boarding dues', () => {
  let h: Harness;
  let s: BoardingSchool;

  const admin = () => api(h, s.tokens.admin);
  const ledger = async (studentId: string) =>
    (await api(h, s.tokens.accountant).get(`/fees/students/${studentId}/ledger`).expect(200))
      .body as FeeLedger;
  /** The periods of a head's live dues on a student's ledger (cancelled ones left out). */
  const charged = async (studentId: string, headId = s.boardingHead.id) =>
    (await ledger(studentId)).dues
      .filter((d) => d.head.id === headId && d.status === 'OPEN')
      .map((d) => d.periodKey);
  const allot = async (studentId: string, fromDate: string, roomId = s.rooms.big) =>
    (
      (await admin().post('/boarding/allotments', { studentId, roomId, fromDate }).expect(201))
        .body as BoardingChangeResult<BoardingAllotmentView>
    ).item;
  const end = (id: string, toDate: string) =>
    admin().patch(`/boarding/allotments/${id}/end`, { toDate, reason: 'বাড়ি চলে গেছে' });

  beforeAll(async () => {
    h = await createHarness();
    s = await boardingSchool(h);
  });

  afterAll(() => h.close());

  it('the audience is on the head, fixed once created; the ledger names it', async () => {
    expect(s.boardingHead).toMatchObject({ audience: 'BOARDERS', mealPlan: null });
    expect(s.mealHead).toMatchObject({ audience: 'MEAL_PLAN', mealPlan: { id: s.fullBoard } });
    // A boarding head is monthly only, and its audience is not in the update.
    await admin()
      .patch(`/fees/heads/${s.boardingHead.id}`, { frequency: 'YEARLY', dueOffsetDays: 10 })
      .expect(422);
    const patched = await admin()
      .patch(`/fees/heads/${s.boardingHead.id}`, { audience: 'ALL', nameEn: 'Seat rent' })
      .expect(200);
    expect(patched.body.audience).toBe('BOARDERS');
    await admin()
      .post('/fees/heads', {
        nameBn: 'ভুল',
        nameEn: 'Wrong',
        kind: 'OTHER',
        frequency: 'YEARLY',
        dueOffsetDays: 0,
        audience: 'BOARDERS',
      })
      .expect(400);
  });

  it('joins on the 10th: that month is charged; on the 20th: from the next month', async () => {
    await allot(s.boarders[0]!, day(s.m.p, 10));
    expect(await charged(s.boarders[0]!)).toEqual([s.m.p, s.m.c]);
    await allot(s.boarders[1]!, day(s.m.p, 20));
    expect(await charged(s.boarders[1]!)).toEqual([s.m.c]);
    // A student without a seat has no boarding due; an ALL head would still charge everyone.
    expect(await charged(s.students[2]!.id)).toEqual([]);
  });

  it('leaves on the 20th: that month is charged; on the 10th: not; joins on the 3rd and leaves on the 12th: never', async () => {
    const a = await allot(s.boarders[2]!, day(s.m.p2, 1));
    await end(a.id, day(s.m.p, 20)).expect(200);
    expect(await charged(s.boarders[2]!)).toEqual([s.m.p2, s.m.p]);
    const b = await allot(s.boarders[3]!, day(s.m.p2, 1));
    await end(b.id, day(s.m.p, 10)).expect(200);
    expect(await charged(s.boarders[3]!)).toEqual([s.m.p2]);
    const c = await allot(s.boarders[4]!, day(s.m.p, 3));
    await end(c.id, day(s.m.p, 12)).expect(200);
    expect(await charged(s.boarders[4]!)).toEqual([]);
  });

  it('a room change on the 15th charges the month once; the ledger twice makes no duplicate', async () => {
    const a = await allot(s.boarders[5]!, day(s.m.p2, 1));
    expect(await charged(s.boarders[5]!)).toEqual([s.m.p2, s.m.p, s.m.c]);
    const moved = await admin()
      .post(`/boarding/allotments/${a.id}/move`, { roomId: s.rooms.small, onDate: day(s.m.p, 15) })
      .expect(201);
    expect((moved.body as BoardingChangeResult<BoardingAllotmentView>).cancelledDues).toEqual([]);
    expect(await charged(s.boarders[5]!)).toEqual([s.m.p2, s.m.p, s.m.c]);
    const count = () =>
      withTenant(h.prisma, s.tenantId, (tx) =>
        tx.feeDue.count({ where: { studentId: s.boarders[5]!, feeHeadId: s.boardingHead.id } }),
      );
    expect(await count()).toBe(3);
    await ledger(s.boarders[5]!);
    expect(await count()).toBe(3);
  });

  it('an end set back over generated dues cancels the later unpaid ones (reason kept), never the earlier', async () => {
    const st = s.boarders[6]!;
    const a = await allot(st, day(s.m.p2, 1));
    expect(await charged(st)).toEqual([s.m.p2, s.m.p, s.m.c]);
    const res = await end(a.id, day(s.m.p, 10)).expect(200);
    const result = res.body as BoardingChangeResult<BoardingAllotmentView>;
    expect(result.cancelledDues.map((d) => d.periodKey).sort()).toEqual([s.m.p, s.m.c]);
    const dues = (await ledger(st)).dues.filter((d) => d.head.id === s.boardingHead.id);
    expect(dues.map((d) => [d.periodKey, d.status])).toEqual([
      [s.m.p2, 'OPEN'],
      [s.m.p, 'CANCELLED'],
      [s.m.c, 'CANCELLED'],
    ]);
    expect(dues.find((d) => d.periodKey === s.m.p)!.cancelReason).toMatch(/seat ended/i);
    // Every cancellation is audited by the fees module.
    const audits = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'fee_due', entityId: { in: result.cancelledDues.map((d) => d.id) } },
      }),
    );
    expect(audits).toHaveLength(2);
    // A new seat over months a seat's end cancelled charges them again (MB-18 as changed in
    // money review round 1 of #55): nothing is left uncharged, and the months are open again.
    const again = await admin()
      .post('/boarding/allotments', {
        studentId: st,
        roomId: s.rooms.big,
        fromDate: day(s.m.p, 12),
      })
      .expect(201);
    expect((again.body as BoardingChangeResult<BoardingAllotmentView>).unchargedDues).toEqual([]);
    expect(await charged(st)).toEqual([s.m.p2, s.m.p, s.m.c]);
  });

  it('an end over a due with money on it is refused (409 PAID_BOARDING_DUE); nothing changes', async () => {
    const st = s.boarders[7]!;
    const a = await allot(st, day(s.m.p2, 1), s.rooms.small);
    const due = (await ledger(st)).dues.find(
      (d) => d.head.id === s.boardingHead.id && d.periodKey === s.m.p,
    ) as FeeDueView;
    await api(h, s.tokens.accountant)
      .post('/fees/payments', {
        studentId: st,
        dueIds: [due.id],
        amountPaisa: 5_000,
        expectedOutstandingPaisa: due.balance.total,
        clientRequestId: randomUUID(),
      })
      .expect(201);
    const refused = await end(a.id, day(s.m.p, 10)).expect(409);
    expect(refused.body.code).toBe('PAID_BOARDING_DUE');
    expect(await charged(st)).toEqual([s.m.p2, s.m.p, s.m.c]);
    const seat = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.boardingAllotment.findUniqueOrThrow({ where: { id: a.id } }),
    );
    expect(seat.toDate).toBeNull();
    // Ending after that due date keeps the paid month and cancels only the unpaid later one.
    const ok = await end(a.id, day(s.m.p, 20)).expect(200);
    expect(
      (ok.body as BoardingChangeResult<BoardingAllotmentView>).cancelledDues.map(
        (d) => d.periodKey,
      ),
    ).toEqual([s.m.c]);
  });

  it('meal dues follow the plan membership, not the seat; another plan is not charged', async () => {
    const st = s.students[2]!.id; // a day student: no seat
    const member = (
      (
        await admin()
          .post(`/boarding/meal-plans/${s.fullBoard}/members`, {
            studentId: st,
            fromDate: day(s.m.p, 10),
          })
          .expect(201)
      ).body as BoardingChangeResult<MealPlanMemberView>
    ).item;
    expect(await charged(st, s.mealHead.id)).toEqual([s.m.p, s.m.c]);
    expect(await charged(st, s.boardingHead.id)).toEqual([]);
    const res = await admin()
      .patch(`/boarding/meal-members/${member.id}/end`, { toDate: day(s.m.p, 20), reason: 'বাদ' })
      .expect(200);
    expect(
      (res.body as BoardingChangeResult<MealPlanMemberView>).cancelledDues.map((d) => d.periodKey),
    ).toEqual([s.m.c]);
    expect(await charged(st, s.mealHead.id)).toEqual([s.m.p]);
  });

  it('the nightly run gives the same dues as the ledger', async () => {
    const st = s.students[3]!.id; // class 9: no boarding amount, so no boarding due at all
    await allot(st, day(s.m.p2, 1), s.rooms.small);
    const fresh = s.students[0]!.id;
    await allot(fresh, day(s.m.p, 16), s.rooms.small);
    await h.app.get(FeeDuesProcessor).generateAll();
    const rows = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.feeDue.findMany({
        where: { studentId: { in: [st, fresh] }, feeHeadId: s.boardingHead.id },
        select: { studentId: true, periodKey: true },
      }),
    );
    expect(rows.filter((r) => r.studentId === st)).toEqual([]);
    expect(rows.filter((r) => r.studentId === fresh).map((r) => r.periodKey)).toEqual([s.m.c]);
    expect(await charged(fresh)).toEqual([s.m.c]);
  });

  it('BOARDING off: no new boarding dues (those already made stay); a boarding head is refused', async () => {
    const t = await boardingSchool(h);
    const st = t.boarders[0]!;
    await api(h, t.tokens.admin)
      .post('/boarding/allotments', {
        studentId: st,
        roomId: t.rooms.big,
        fromDate: day(t.m.p2, 1),
      })
      .expect(201);
    const cookie = await platformAdminCookie(h);
    await platform(h, cookie)
      .put(`/platform/institutes/${t.tenantId}/modules/BOARDING`)
      .send({ enabled: false })
      .expect(200);
    const dues = async (student: string) =>
      (
        (await api(h, t.tokens.accountant).get(`/fees/students/${student}/ledger`).expect(200))
          .body as FeeLedger
      ).dues.filter((d) => d.head.id === t.boardingHead.id);
    // Giving the seat made its dues at once (as a ledger open would, review round 2): they stay.
    expect((await dues(st)).map((d) => d.status)).toEqual(['OPEN', 'OPEN', 'OPEN']);
    // A seat that exists while BOARDING is off (written straight to the table) makes no due.
    const other = t.boarders[1]!;
    await withTenant(h.prisma, t.tenantId, (tx) =>
      tx.boardingAllotment.create({
        data: {
          tenantId: t.tenantId,
          studentId: other,
          roomId: t.rooms.small,
          fromDate: dateToDb(day(t.m.p2, 1)),
          createdById: t.userIds.admin,
        },
      }),
    );
    expect(await dues(other)).toEqual([]);
    await api(h, t.tokens.admin)
      .post('/fees/heads', {
        nameBn: 'আরেক সিট',
        nameEn: 'Another seat',
        kind: 'OTHER',
        frequency: 'MONTHLY',
        dueDay: 5,
        audience: 'BOARDERS',
      })
      .expect(422);
    await api(h, t.tokens.admin).get('/boarding/rooms').expect(403);
  });
});
