import { withTenant } from '@jantrik/db';
import {
  addDays,
  dateToDb,
  type BoardingAllotmentView,
  type BoardingChangeResult,
  type BoardingEndPreview,
  type FeeLedger,
} from '@jantrik/shared';
import { api, boardingSchool, day, type BoardingSchool } from './support/boarding.js';
import { createHarness, type Harness } from './support/harness.js';

/**
 * Money review round 2 of #55 (boarding) through the API: a month no run will make again is
 * listed when a seat holds it again (item 1); a due with a fine waiver is not cancelled by an end
 * (item 3), and a wrong room is corrected by a room change from the first day, which keeps the
 * dues; the student's locks use the stored id, whatever case the request used (item 5).
 */
describe('boarding: money review round 2', () => {
  let h: Harness;
  let s: BoardingSchool;

  const as = (school: BoardingSchool) => api(h, school.tokens.admin);
  const ledger = async (school: BoardingSchool, studentId: string) =>
    (await api(h, school.tokens.accountant).get(`/fees/students/${studentId}/ledger`).expect(200))
      .body as FeeLedger;
  const allot = async (
    school: BoardingSchool,
    studentId: string,
    fromDate: string,
    roomId?: string,
  ) =>
    (
      await as(school)
        .post('/boarding/allotments', { studentId, roomId: roomId ?? school.rooms.big, fromDate })
        .expect(201)
    ).body as BoardingChangeResult<BoardingAllotmentView>;
  const end = (school: BoardingSchool, id: string, toDate: string) =>
    as(school).patch(`/boarding/allotments/${id}/end`, { toDate, reason: 'বাড়ি চলে গেছে' });

  beforeAll(async () => {
    h = await createHarness();
    s = await boardingSchool(h);
  });

  afterAll(() => h.close());

  describe('item 1: a month no run makes again is listed when a seat holds it', () => {
    it('the head was deactivated meanwhile: the months come back as uncharged, not silently', async () => {
      const t = await boardingSchool(h);
      const st = t.boarders[0]!;
      const a = (await allot(t, st, day(t.m.p2, 1))).item;
      await ledger(t, st);
      await end(t, a.id, day(t.m.p2, 10)).expect(200);
      await as(t).patch(`/fees/heads/${t.boardingHead.id}`, { isActive: false }).expect(200);
      const again = await allot(t, st, day(t.m.p2, 11), t.rooms.small);
      expect(again.unchargedDues.map((d) => d.periodKey)).toEqual([t.m.p2, t.m.p, t.m.c]);
    });

    it('a month of an earlier academic year (the generator plans only the current one) is listed', async () => {
      const t = await boardingSchool(h);
      const st = t.boarders[0]!;
      // The year before the current one, and its last month's boarding due, cancelled by an end.
      const lastDay = addDays(t.yearStart, -1);
      const month = lastDay.slice(0, 7);
      await withTenant(h.prisma, t.tenantId, async (tx) => {
        const year = await tx.academicYear.create({
          data: {
            tenantId: t.tenantId,
            name: `old-${month}`,
            startDate: dateToDb(addDays(t.yearStart, -365)),
            endDate: dateToDb(lastDay),
            isCurrent: false,
          },
        });
        const due = await tx.feeDue.create({
          data: {
            tenantId: t.tenantId,
            studentId: st,
            feeHeadId: t.boardingHead.id,
            academicYearId: year.id,
            periodKey: month,
            periodStart: dateToDb(`${month}-01`),
            dueDate: dateToDb(`${month}-15`),
            amountPaisa: 150000,
            fineType: 'NONE',
            fineAmountPaisa: 0,
          },
        });
        await tx.feeDue.update({
          where: { id: due.id },
          data: {
            status: 'CANCELLED',
            cancelledAt: new Date(),
            cancelledById: t.userIds.admin,
            cancelReason: 'সিট ছেড়েছে (seat ended)',
            cancelledUnheld: true,
          },
        });
      });
      const again = await allot(t, st, `${month}-06`);
      expect(again.unchargedDues.map((d) => d.periodKey)).toEqual([month]);
      // This year's months are made by the ledger (not listed).
      expect((await ledger(t, st)).dues.filter((d) => d.status === 'OPEN').length).toBeGreaterThan(
        0,
      );
    });
  });

  describe('item 3: an end does not cancel a due someone touched; a wrong room is a room change', () => {
    it('a due with a fine waiver refuses the end (409 TOUCHED_BOARDING_DUE) and the preview names it', async () => {
      const st = s.boarders[1]!;
      const a = (await allot(s, st, day(s.m.p2, 1))).item;
      const due = (await ledger(s, st)).dues.find(
        (d) => d.head.id === s.boardingHead.id && d.periodKey === s.m.p,
      )!;
      await as(s)
        .post(`/fees/dues/${due.id}/waive-fine`, { amountPaisa: null, reason: 'মাফ' })
        .expect(200);
      const preview = (
        await as(s)
          .get(`/boarding/allotments/${a.id}/end-preview?toDate=${day(s.m.p, 10)}`)
          .expect(200)
      ).body as BoardingEndPreview;
      expect(preview.blockedBy.map((d) => d.periodKey)).toEqual([s.m.p]);
      const refused = await end(s, a.id, day(s.m.p, 10)).expect(409);
      expect(refused.body.code).toBe('TOUCHED_BOARDING_DUE');
      // Nothing was cancelled.
      expect((await ledger(s, st)).dues.filter((d) => d.status === 'CANCELLED')).toEqual([]);
    });

    it('a seat given in the wrong room is moved from its first day: the same dues stay, none cancelled', async () => {
      const st = s.boarders[2]!;
      const a = (await allot(s, st, day(s.m.p2, 1))).item;
      const before = (await ledger(s, st)).dues.filter((d) => d.head.id === s.boardingHead.id);
      const moved = await as(s)
        .post(`/boarding/allotments/${a.id}/move`, {
          roomId: s.rooms.small,
          onDate: day(s.m.p2, 1),
        })
        .expect(201);
      expect((moved.body as BoardingChangeResult<BoardingAllotmentView>).cancelledDues).toEqual([]);
      const after = (await ledger(s, st)).dues.filter((d) => d.head.id === s.boardingHead.id);
      expect(after.map((d) => [d.id, d.status])).toEqual(before.map((d) => [d.id, 'OPEN']));
    });
  });

  it('item 5: an upper-case student id takes the same fee lock as a payment (the stored id)', async () => {
    const st = s.boarders[3]!;
    let released = false;
    const holder = h.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtextextended(${`fees:${s.tenantId}:${st}`}, 0))`;
        await new Promise((r) => setTimeout(r, 1500));
        released = true;
      },
      { timeout: 10_000 },
    );
    await new Promise((r) => setTimeout(r, 200));
    const res = await allot(s, st.toUpperCase(), s.today);
    // The seat waited for the student's fee lock (a payment's), so it never interleaves with one.
    expect(released).toBe(true);
    expect(res.item.student.id).toBe(st);
    await holder;
  });
});
