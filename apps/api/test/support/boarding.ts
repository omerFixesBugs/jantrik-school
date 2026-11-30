import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import { addDays, addMonths, dateToDb, type FeeHeadView, type IsoDate } from '@jantrik/shared';
import { feesSchool, type FeesSchool } from './fees.js';
import { bearer, http, type Harness } from './harness.js';

/**
 * Boarding test support (madrasa pack 2b): a fees school with BOARDING on, dues from the year's
 * start, a boarding head (BOARDERS, due day 15) and a meal head (MEAL_PLAN, due day 15) for class
 * 6, a room of 6, a room of 4 and a full-board plan, plus eight more class 6 students admitted long
 * ago (boarders[0..7]).
 */
export interface BoardingSchool extends FeesSchool {
  boarders: string[];
  boardingHead: FeeHeadView;
  mealHead: FeeHeadView;
  rooms: { big: string; small: string };
  fullBoard: string;
  /** 'YYYY-MM' two months ago, last month, this month. */
  m: { p2: string; p: string; c: string };
}

export const api = (h: Harness, token: string) => ({
  get: (path: string) => http(h).get(path).set(bearer(token)),
  post: (path: string, body: object = {}) => http(h).post(path).set(bearer(token)).send(body),
  patch: (path: string, body: object = {}) => http(h).patch(path).set(bearer(token)).send(body),
  put: (path: string, body: object) => http(h).put(path).set(bearer(token)).send(body),
  delete: (path: string) => http(h).delete(path).set(bearer(token)),
});

export async function boardingSchool(
  h: Harness,
  opts: { modules?: ('ATTENDANCE' | 'FEES' | 'EXAMS' | 'BOARDING')[] } = {},
): Promise<BoardingSchool> {
  const s = await feesSchool(h, { modules: opts.modules ?? ['FEES', 'BOARDING'] });
  const admin = api(h, s.tokens.admin);
  const boarders = await withTenant(h.prisma, s.tenantId, async (tx) => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const st = await tx.student.create({
        data: {
          tenantId: s.tenantId,
          studentCode: `BRD-${randomUUID().slice(0, 8)}`,
          nameBn: `বোর্ডার ${i}`,
          nameEn: `Boarder ${i}`,
          createdAt: dateToDb(addDays(s.yearStart, -400)),
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId: s.tenantId,
          studentId: st.id,
          academicYearId: s.yearId,
          classLevelId: s.class6,
          sectionId: s.sectionId,
          roll: 20 + i,
        },
      });
      ids.push(st.id);
    }
    return ids;
  });
  await admin
    .put('/fees/settings', {
      duesFrom: s.yearStart,
      receiptSmsEnabled: false,
      sibling: null,
      receiptNote: null,
    })
    .expect(200);
  const fullBoard = (
    await admin
      .post('/boarding/meal-plans', {
        nameBn: 'পূর্ণ বোর্ডিং',
        nameEn: 'Full board',
        meals: ['BREAKFAST', 'LUNCH', 'DINNER'],
      })
      .expect(201)
  ).body.id as string;
  const boardingHead = (
    await admin
      .post('/fees/heads', {
        nameBn: 'সিট ভাড়া',
        nameEn: 'Seat rent',
        kind: 'OTHER',
        frequency: 'MONTHLY',
        dueDay: 15,
        audience: 'BOARDERS',
      })
      .expect(201)
  ).body as FeeHeadView;
  const mealHead = (
    await admin
      .post('/fees/heads', {
        nameBn: 'খাবার',
        nameEn: 'Meals',
        kind: 'OTHER',
        frequency: 'MONTHLY',
        dueDay: 15,
        audience: 'MEAL_PLAN',
        mealPlanId: fullBoard,
      })
      .expect(201)
  ).body as FeeHeadView;
  await admin
    .put('/fees/amounts', {
      academicYearId: s.yearId,
      amounts: [
        { feeHeadId: boardingHead.id, classLevelId: s.class6, amountPaisa: 150000 },
        { feeHeadId: mealHead.id, classLevelId: s.class6, amountPaisa: 250000 },
      ],
    })
    .expect(200);
  const room = async (name: string, capacity: number) =>
    (await admin.post('/boarding/rooms', { name, capacity }).expect(201)).body.id as string;
  const current = s.today.slice(0, 7);
  return {
    ...s,
    boarders,
    boardingHead,
    mealHead,
    fullBoard,
    rooms: { big: await room('কক্ষ ১', 6), small: await room('কক্ষ ২', 4) },
    m: { p2: addMonths(current, -2), p: addMonths(current, -1), c: current },
  };
}

/** A day of a 'YYYY-MM' month. */
export const day = (month: string, d: number): IsoDate => `${month}-${String(d).padStart(2, '0')}`;
