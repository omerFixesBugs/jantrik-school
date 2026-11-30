import { withTenant } from '@jantrik/db';
import { addDays } from '@jantrik/shared';
import type {
  BoarderView,
  BoardingAllotmentView,
  BoardingChangeResult,
  BoardingRoomsResponse,
  KitchenCountView,
  MealAbsenceSheet,
  MealPlanView,
} from '@jantrik/shared';
import { api, boardingSchool, day, type BoardingSchool } from './support/boarding.js';
import { feesSchool } from './support/fees.js';
import { createHarness, type Harness } from './support/harness.js';

/** The boarding module's own routes (madrasa pack 2b, docs/boarding.md). */
describe('boarding', () => {
  let h: Harness;
  let s: BoardingSchool;
  const admin = () => api(h, s.tokens.admin);

  beforeAll(async () => {
    h = await createHarness();
    s = await boardingSchool(h);
  });

  afterAll(() => h.close());

  it('roles: OWNER/ADMIN write, ACCOUNTANT reads, teachers and guardians have no route; module off is 403', async () => {
    const accountant = api(h, s.tokens.accountant);
    await accountant.get('/boarding/rooms').expect(200);
    await accountant.get('/boarding/kitchen').expect(200);
    await accountant.post('/boarding/rooms', { name: 'x', capacity: 2 }).expect(403);
    await accountant
      .post('/boarding/allotments', {
        studentId: s.boarders[0],
        roomId: s.rooms.big,
        fromDate: s.today,
      })
      .expect(403);
    for (const token of [s.tokens.teacher, s.tokens.guardian]) {
      await api(h, token).get('/boarding/rooms').expect(403);
      await api(h, token).get('/boarding/meal-plans').expect(403);
    }
    await api(h, s.tokens.owner).get('/boarding/rooms').expect(200);
    const off = await feesSchool(h);
    await api(h, off.tokens.admin).get('/boarding/rooms').expect(403);
  });

  it('rooms: occupancy and free seats today; capacity never below the seats held; closed only when empty', async () => {
    const room = (
      await admin().post('/boarding/rooms', { name: 'কক্ষ ৩', capacity: 2 }).expect(201)
    ).body.id as string;
    await admin().post('/boarding/rooms', { name: 'কক্ষ ৩', capacity: 2 }).expect(409);
    const allot = (studentId: string, seatLabel?: string) =>
      admin().post('/boarding/allotments', {
        studentId,
        roomId: room,
        seatLabel,
        fromDate: s.today,
      });
    await allot(s.boarders[0]!, 'a-১').expect(201);
    // One seat label, one student; one student, one seat.
    expect((await allot(s.boarders[1]!, 'A-1').expect(409)).body.code).toBe('SEAT_TAKEN');
    expect((await allot(s.boarders[0]!, 'A-2').expect(409)).body.code).toBe('SEAT_OVERLAP');
    await allot(s.boarders[1]!, 'A-2').expect(201);
    expect((await allot(s.boarders[2]!).expect(409)).body.code).toBe('ROOM_FULL');
    const list = (await api(h, s.tokens.accountant).get('/boarding/rooms').expect(200))
      .body as BoardingRoomsResponse;
    const view = list.rooms.find((r) => r.id === room)!;
    expect(view.occupants.map((o) => o.seatLabel)).toEqual(['A-1', 'A-2']);
    expect(view.free).toBe(0);
    expect(list.totals.occupied).toBeGreaterThanOrEqual(2);
    expect(
      (await admin().patch(`/boarding/rooms/${room}`, { capacity: 1 }).expect(409)).body.code,
    ).toBe('ROOM_FULL');
    expect(
      (await admin().patch(`/boarding/rooms/${room}`, { isActive: false }).expect(409)).body.code,
    ).toBe('ROOM_IN_USE');
    await admin()
      .patch(`/boarding/rooms/${room}`, { capacity: 3, building: 'পূর্ব ভবন' })
      .expect(200);
    // Another institute's room is not found.
    const other = await boardingSchool(h);
    await api(h, other.tokens.admin).patch(`/boarding/rooms/${room}`, { capacity: 5 }).expect(404);
    await api(h, other.tokens.admin)
      .post('/boarding/allotments', {
        studentId: other.boarders[0],
        roomId: room,
        fromDate: s.today,
      })
      .expect(404);
  });

  it('a seat removed as a mistake (ended the day before it began) frees the seat that very day', async () => {
    const res = await admin()
      .post('/boarding/allotments', {
        studentId: s.boarders[3]!,
        roomId: s.rooms.small,
        fromDate: s.today,
      })
      .expect(201);
    const item = (res.body as BoardingChangeResult<BoardingAllotmentView>).item;
    await admin()
      .patch(`/boarding/allotments/${item.id}/end`, {
        toDate: day(s.m.p2, 1),
        reason: 'ভুল',
      })
      .expect(422);
    const removed = await admin()
      .patch(`/boarding/allotments/${item.id}/end`, {
        toDate: addDays(s.today, -1),
        reason: 'ভুল ছাত্র',
      })
      .expect(200);
    expect((removed.body as BoardingChangeResult<BoardingAllotmentView>).item.removed).toBe(true);
    await admin()
      .patch(`/boarding/allotments/${item.id}/end`, { toDate: s.today, reason: 'আবার' })
      .expect(409);
    const boarder = (
      await api(h, s.tokens.accountant).get(`/boarding/students/${s.boarders[3]}`).expect(200)
    ).body as BoarderView;
    expect(boarder.allotments).toHaveLength(1);
    expect(boarder.allotments[0]!.removed).toBe(true);
  });

  it('meal plans, the absence sheet and the kitchen count (members minus absences, no seat needed)', async () => {
    const lunch = (
      await admin()
        .post('/boarding/meal-plans', { nameBn: 'শুধু দুপুর', meals: ['LUNCH', 'LUNCH'] })
        .expect(400)
    ).body;
    expect(lunch).toBeTruthy();
    const plan = (
      await admin()
        .post('/boarding/meal-plans', {
          nameBn: 'শুধু দুপুর',
          nameEn: 'Lunch only',
          meals: ['LUNCH'],
        })
        .expect(201)
    ).body as MealPlanView;
    const join = (studentId: string, planId: string) =>
      admin().post(`/boarding/meal-plans/${planId}/members`, { studentId, fromDate: s.today });
    await join(s.boarders[4]!, s.fullBoard).expect(201);
    await join(s.boarders[5]!, s.fullBoard).expect(201);
    await join(s.students[2]!.id, plan.id).expect(201);
    expect((await join(s.students[2]!.id, s.fullBoard).expect(409)).body.code).toBe(
      'MEAL_PLAN_OVERLAP',
    );
    const absent = await admin()
      .post('/boarding/absences', { studentId: s.boarders[4], date: s.today, meal: 'DINNER' })
      .expect(201);
    await admin()
      .post('/boarding/absences', { studentId: s.boarders[4], date: s.today, meal: 'DINNER' })
      .expect(409);
    // A lunch-only member has no breakfast to miss.
    await admin()
      .post('/boarding/absences', {
        studentId: s.students[2]!.id,
        date: s.today,
        meal: 'BREAKFAST',
      })
      .expect(422);
    const sheet = (
      await api(h, s.tokens.accountant).get(`/boarding/absences?date=${s.today}`).expect(200)
    ).body as MealAbsenceSheet;
    expect(sheet.members.length).toBeGreaterThanOrEqual(3);
    expect(sheet.absences.map((a) => a.meal)).toEqual(['DINNER']);
    const kitchen = (
      await api(h, s.tokens.accountant).get(`/boarding/kitchen?date=${s.today}`).expect(200)
    ).body as KitchenCountView;
    const count = (meal: string) => kitchen.meals.find((m) => m.meal === meal);
    expect(count('BREAKFAST')).toMatchObject({ members: 2, absent: 0, count: 2 });
    expect(count('LUNCH')).toMatchObject({ members: 3, absent: 0, count: 3 });
    expect(count('DINNER')).toMatchObject({ members: 2, absent: 1, count: 1 });
    // A mistaken absence is deleted.
    await admin().delete(`/boarding/absences/${absent.body.id}`).expect(200);
    const after = (await admin().get(`/boarding/kitchen?date=${s.today}`).expect(200))
      .body as KitchenCountView;
    expect(after.meals.find((m) => m.meal === 'DINNER')).toMatchObject({ count: 2 });
    const plans = (await admin().get('/boarding/meal-plans').expect(200)).body as MealPlanView[];
    expect(plans.find((p) => p.id === s.fullBoard)!.members).toBeGreaterThanOrEqual(2);
  });

  it('every write is audited', async () => {
    const entities = await withTenant(h.prisma, s.tenantId, async (tx) =>
      (
        await tx.auditLog.findMany({
          where: {
            entity: {
              in: [
                'boarding_room',
                'boarding_allotment',
                'meal_plan',
                'meal_plan_member',
                'meal_absence',
              ],
            },
          },
          select: { entity: true, action: true },
        })
      ).map((a) => `${a.entity}:${a.action}`),
    );
    for (const e of [
      'boarding_room:CREATE',
      'boarding_room:UPDATE',
      'boarding_allotment:CREATE',
      'boarding_allotment:UPDATE',
      'meal_plan:CREATE',
      'meal_plan_member:CREATE',
      'meal_absence:CREATE',
      'meal_absence:DELETE',
    ]) {
      expect(entities, e).toContain(e);
    }
  });
});
