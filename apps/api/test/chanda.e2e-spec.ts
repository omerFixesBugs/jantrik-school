import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  type ChandaMonthList,
  type CollectorView,
  type DonationReceipt,
  type DonorReport,
  type DonorView,
  type PledgeDetail,
  type PledgesResponse,
  type ReceiptBatch,
} from '@jantrik/shared';
import type { Queue } from 'bullmq';
import { ACCOUNTS_POSTING_QUEUE } from '../src/accounts/accounts-posting.processor.js';
import { chandaApi } from './support/chanda.js';
import { FakeClock } from './support/clock.js';
import { donationsSchool, type DonationsSchool } from './support/donations.js';
import { createHarness, randomPhone, type Harness } from './support/harness.js';

/**
 * Monthly chanda (build program item 6, docs/donations.md → Monthly chanda): collectors, regular
 * donors' pledges and their changes, chanda recorded as donations (the months it pays, voids
 * freeing them), the month's list, the donor-wise report and receipts printed together, on
 * hand-computed numbers. The clock starts on 20 December 2026 and crosses into January 2027.
 * The database's own rules are tested as jantrik_app in packages/db (chanda-rls).
 */
describe('monthly chanda', () => {
  const clock = new FakeClock('2026-12-20T04:00:00.000Z');
  let h: Harness;
  let s: DonationsSchool;
  let admin: ReturnType<typeof chandaApi>;
  let accountant: ReturnType<typeof chandaApi>;
  let general: string;
  let lillah: string;
  let zakat: string;
  let karim: CollectorView;
  let donor: DonorView;
  let donorPhone: string;
  /** ৳500 a month from October 2026, general fund, collected by Karim. */
  let p1: PledgeDetail;
  /** ৳1 000 a month from December 2026, lillah fund, a new donor. */
  let p2: PledgeDetail;
  let pay1: DonationReceipt;
  let pay2: DonationReceipt;
  /** June 2027's ৳700, paid on 20 December. */
  let pay3: DonationReceipt;

  const audit = (entity: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );

  beforeAll(async () => {
    h = await createHarness({ clock });
    s = await donationsSchool(h);
    admin = chandaApi(h, s.tokens.admin);
    accountant = chandaApi(h, s.tokens.accountant);
    await admin.post('/donations/funds/defaults').expect(201);
    general = (await admin.fund('G')).id;
    lillah = (await admin.fund('L')).id;
    zakat = (await admin.fund('Z')).id;
    donorPhone = randomPhone();
    donor = (
      await admin
        .post('/donations/donors', {
          name: 'হাজী আব্দুর রহমান',
          phone: donorPhone,
          address: 'বাজার রোড',
        })
        .expect(201)
    ).body as DonorView;
  });

  afterAll(async () => {
    await h.close();
  });

  describe('who may', () => {
    it('teachers and guardians have no route; accountants none of the managers’ ones', async () => {
      const id = randomUUID();
      for (const token of [s.tokens.teacher, s.tokens.guardian]) {
        const api = chandaApi(h, token);
        for (const path of [
          '/donations/collectors',
          '/donations/pledges',
          `/donations/pledges/${id}`,
          '/donations/chanda/month',
          '/donations/chanda/month/csv',
          '/donations/books',
          `/donations/books/${id}`,
          '/donations/reports/donors?from=2026-10&to=2026-12',
          `/donations/receipts/batch?ids=${id}`,
        ]) {
          await api.get(path).expect(403);
        }
      }
      for (const [path, body] of [
        ['/donations/collectors', { name: 'করিম' }],
        ['/donations/pledges', {}],
        [`/donations/pledges/${id}/terms`, {}],
        [`/donations/pledges/${id}/end`, {}],
        ['/donations/books', {}],
        [`/donations/books/${id}/issue`, {}],
        [`/donations/books/${id}/return`, {}],
        [`/donations/books/${id}/leaves`, {}],
      ] as const) {
        await accountant.post(path, body).expect(403);
      }
      await accountant.patch(`/donations/pledges/${id}`, { note: 'x' }).expect(403);
      await accountant.patch(`/donations/collectors/${id}`, { isActive: false }).expect(403);
    });

    it('the module off: 403 for everyone', async () => {
      const off = await donationsSchool(h, { modules: ['ATTENDANCE'] });
      await chandaApi(h, off.tokens.owner).get('/donations/pledges').expect(403);
      await chandaApi(h, off.tokens.owner).get('/donations/chanda/month').expect(403);
    });
  });

  describe('collectors', () => {
    it('a staff member or a named person; the same again is the same collector', async () => {
      karim = await admin.collector({ name: 'আব্দুল করিম' });
      expect(karim).toMatchObject({ kind: 'NAMED', name: 'আব্দুল করিম', isActive: true });
      expect((await admin.collector({ name: 'আব্দুল করিম' })).id).toBe(karim.id);
      const staff = await admin.collector({ userId: s.userIds.accountant });
      expect(staff).toMatchObject({ kind: 'STAFF', userId: s.userIds.accountant });
      expect((await admin.collector({ userId: s.userIds.accountant })).id).toBe(staff.id);
      // Both, or neither: refused by the schema.
      await admin
        .post('/donations/collectors', { name: 'x y', userId: s.userIds.owner })
        .expect(400);
      await admin.post('/donations/collectors', {}).expect(400);
      // Not a staff member of this institute.
      const other = await donationsSchool(h);
      await admin.post('/donations/collectors', { userId: other.userIds.admin }).expect(404);
      const list = (await accountant.get('/donations/collectors').expect(200))
        .body as CollectorView[];
      expect(list.map((c) => c.id).sort()).toEqual([karim.id, staff.id].sort());
      expect(await audit('donation_collector')).toHaveLength(2);
    });

    it('a named person’s name changes; a staff member’s comes from their profile; deactivated, not deleted', async () => {
      const temp = await admin.collector({ name: 'মৌসুমি সংগ্রাহক' });
      const renamed = (
        await admin
          .patch(`/donations/collectors/${temp.id}`, { name: 'রমজানের সংগ্রাহক' })
          .expect(200)
      ).body as CollectorView;
      expect(renamed.name).toBe('রমজানের সংগ্রাহক');
      await admin
        .patch(`/donations/collectors/${temp.id}`, { name: 'আব্দুল করিম' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('NAME_TAKEN'));
      const staff = (await accountant.get('/donations/collectors').expect(200)).body.find(
        (c: CollectorView) => c.kind === 'STAFF',
      ) as CollectorView;
      await admin
        .patch(`/donations/collectors/${staff.id}`, { name: 'নতুন নাম' })
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('COLLECTOR_STAFF_NAME'));
      const off = (
        await admin.patch(`/donations/collectors/${temp.id}`, { isActive: false }).expect(200)
      ).body as CollectorView;
      expect(off.isActive).toBe(false);
    });
  });

  describe('pledges', () => {
    it('a regular donor: an existing donor or a new one; the first month within a year of now', async () => {
      p1 = await admin.pledge({
        donorId: donor.id,
        fundId: general,
        amountPaisa: 50_000,
        firstMonth: '2026-10',
        collectorId: karim.id,
        note: 'নাম প্রকাশ করবেন না',
      });
      expect(p1).toMatchObject({
        firstMonth: '2026-10',
        lastMonth: null,
        status: 'ACTIVE',
        amountPaisa: 50_000,
        currentMonth: '2026-12',
        today: '2026-12-20',
        note: 'নাম প্রকাশ করবেন না',
        collector: { id: karim.id },
        dues: {
          askedPaisa: 150_000,
          paidPaisa: 0,
          duesPaisa: 150_000,
          aheadPaisa: 0,
          monthsBehind: 3,
        },
      });
      expect(p1.terms).toMatchObject([{ version: 1, fromMonth: '2026-10', amountPaisa: 50_000 }]);
      // The months up to 12 ahead, each with its amount.
      expect(p1.months[0]).toMatchObject({ month: '2026-10', amountPaisa: 50_000, paidPaisa: 0 });
      expect(p1.months.at(-1)!.month).toBe('2027-12');
      expect(p1.maxPaymentPaisa).toBe(50_000 * 15);
      p2 = await admin.pledge({
        newDonor: { name: 'মাওলানা ইউসুফ', phone: randomPhone() },
        fundId: lillah,
        amountPaisa: 100_000,
        firstMonth: '2026-12',
      });
      expect(p2.donor.name).toBe('মাওলানা ইউসুফ');
      // Twelve months back at most, twelve ahead at most.
      for (const firstMonth of ['2025-11', '2028-01']) {
        await admin
          .post('/donations/pledges', {
            donorId: donor.id,
            fundId: zakat,
            amountPaisa: 10_000,
            firstMonth,
            clientRequestId: randomUUID(),
          })
          .expect(422)
          .expect((r) => expect(r.body.code).toBe('PLEDGE_MONTH'));
      }
      const audits = await audit('donor_pledge');
      expect(audits.map((a) => a.action)).toEqual(['CREATE', 'CREATE']);
    });

    it('a retry is the same pledge; another request with its id is refused; one live pledge per donor and fund', async () => {
      const clientRequestId = randomUUID();
      const body = {
        donorId: donor.id,
        fundId: zakat,
        amountPaisa: 20_000,
        firstMonth: '2027-02',
        clientRequestId,
      };
      const first = await admin.pledge(body);
      expect(first.status).toBe('NOT_STARTED');
      expect((await admin.pledge(body)).id).toBe(first.id);
      await admin
        .post('/donations/pledges', { ...body, amountPaisa: 30_000 })
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
      await admin
        .post('/donations/pledges', { ...body, clientRequestId: randomUUID() })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('PLEDGE_EXISTS'));
      // An inactive collector, a closed fund.
      const gone = (await admin.get('/donations/collectors').expect(200)).body.find(
        (c: CollectorView) => !c.isActive,
      ) as CollectorView;
      await admin
        .post('/donations/pledges', {
          newDonor: { name: 'নতুন দাতা' },
          fundId: general,
          amountPaisa: 10_000,
          firstMonth: '2026-12',
          collectorId: gone.id,
          clientRequestId: randomUUID(),
        })
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('COLLECTOR_INACTIVE'));
    });

    it('an accountant sees the donor’s phone masked, no address and no note', async () => {
      const mine = (await accountant.get('/donations/pledges').expect(200)).body as PledgesResponse;
      const row = mine.pledges.find((p) => p.id === p1.id)!;
      expect(row.donor.phone).not.toBe(donorPhone);
      expect(row.donor.phone).toContain('•');
      expect(row.note).toBeNull();
      expect((await accountant.detail(p1.id)).note).toBeNull();
      const theirs = (await admin.get('/donations/pledges').expect(200)).body as PledgesResponse;
      expect(theirs.pledges.find((p) => p.id === p1.id)!.donor.phone).toBe(donorPhone);
      // Filters.
      const byCollector = (
        await accountant.get(`/donations/pledges?collectorId=${karim.id}`).expect(200)
      ).body as PledgesResponse;
      expect(byCollector.pledges.map((p) => p.id)).toEqual([p1.id]);
      const byDonor = (await accountant.get(`/donations/pledges?donorId=${donor.id}`).expect(200))
        .body as PledgesResponse;
      expect(byDonor.pledges).toHaveLength(2);
    });

    it('the collector and the note change (managers); audited', async () => {
      const changed = (
        await admin.patch(`/donations/pledges/${p2.id}`, { collectorId: karim.id }).expect(200)
      ).body as PledgeDetail;
      expect(changed.collector?.id).toBe(karim.id);
      const back = (
        await admin.patch(`/donations/pledges/${p2.id}`, { collectorId: null }).expect(200)
      ).body as PledgeDetail;
      expect(back.collector).toBeNull();
      expect((await audit('donor_pledge')).filter((a) => a.action === 'UPDATE')).toHaveLength(2);
    });
  });

  describe('collecting chanda is recording a donation', () => {
    it('two months at once, the oldest first; the receipt shows them', async () => {
      pay1 = await accountant.pay(p1, 100_000);
      expect(pay1.receiptNumber).toBe('G-2026-000001');
      expect(pay1.chanda).toEqual({
        pledgeId: p1.id,
        months: [
          { month: '2026-10', amountPaisa: 50_000 },
          { month: '2026-11', amountPaisa: 50_000 },
        ],
      });
      expect(pay1.paperLeaf).toBeNull();
      const [created] = (await audit('donation')).filter((a) => a.entityId === pay1.id);
      expect(created!.newValues).toMatchObject({
        pledgeId: p1.id,
        chandaMonths: [
          { month: '2026-10', amountPaisa: 50_000 },
          { month: '2026-11', amountPaisa: 50_000 },
        ],
      });
      expect((await accountant.detail(p1.id)).dues).toMatchObject({
        duesPaisa: 50_000,
        monthsBehind: 1,
      });
    });

    it('from a month the donor names, into months ahead; part of a month', async () => {
      pay2 = await accountant.pay(p1, 70_000, { chandaFrom: '2027-01' });
      expect(pay2.chanda!.months).toEqual([
        { month: '2027-01', amountPaisa: 50_000 },
        { month: '2027-02', amountPaisa: 20_000 },
      ]);
      const now = await accountant.detail(p1.id);
      expect(now.dues).toMatchObject({ duesPaisa: 50_000, aheadPaisa: 70_000, monthsBehind: 1 });
      const feb = now.months.find((m) => m.month === '2027-02')!;
      expect(feb).toMatchObject({ amountPaisa: 50_000, paidPaisa: 20_000, remainingPaisa: 30_000 });
      expect(feb.payments).toEqual([
        {
          donationId: pay2.id,
          receiptNumber: pay2.receiptNumber,
          amountPaisa: 20_000,
          receivedOn: '2026-12-20',
        },
      ]);
      // Dec ৳500 + Feb ৳300 + Mar…Dec 2027 (10 × ৳500).
      expect(now.maxPaymentPaisa).toBe(580_000);
    });

    it('more than the months can take, another donor or fund, a new donor: refused, nothing written', async () => {
      await accountant
        .post('/donations/receipts', {
          fundId: general,
          donorId: donor.id,
          pledgeId: p1.id,
          amountPaisa: 580_001,
          method: 'CASH',
          clientRequestId: randomUUID(),
        })
        .expect(422)
        .expect((r) => {
          expect(r.body.code).toBe('CHANDA_TOO_MUCH');
          expect(r.body.maxPaisa).toBe(580_000);
        });
      await accountant.pay({ ...p1, fund: { ...p1.fund, id: lillah } }, 1_000, {}, 422);
      await accountant.pay({ ...p1, donor: { ...p1.donor, id: p2.donor.id } }, 1_000, {}, 422);
      await accountant
        .post('/donations/receipts', {
          fundId: general,
          pledgeId: p1.id,
          amountPaisa: 1_000,
          method: 'CASH',
          clientRequestId: randomUUID(),
        })
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('PLEDGE_MISMATCH'));
      await accountant
        .post('/donations/receipts', {
          fundId: general,
          newDonor: { name: 'কেউ' },
          pledgeId: p1.id,
          amountPaisa: 1_000,
          method: 'CASH',
          clientRequestId: randomUUID(),
        })
        .expect(400);
      // chandaFrom without a pledge.
      await accountant.donate(general, 1_000, { chandaFrom: '2026-12' }, 400);
      // Another institute's pledge.
      const other = await donationsSchool(h);
      await chandaApi(h, other.tokens.admin).post('/donations/funds/defaults').expect(201);
      const theirGeneral = (await chandaApi(h, other.tokens.admin).fund('G')).id;
      await chandaApi(h, other.tokens.accountant)
        .post('/donations/receipts', {
          fundId: theirGeneral,
          pledgeId: p1.id,
          amountPaisa: 1_000,
          method: 'CASH',
          clientRequestId: randomUUID(),
        })
        .expect(404);
      await chandaApi(h, other.tokens.admin).get(`/donations/pledges/${p1.id}`).expect(404);
      await chandaApi(h, other.tokens.admin)
        .post(`/donations/pledges/${p1.id}/terms`, {
          kind: 'PAUSE',
          fromMonth: '2027-01',
          clientRequestId: randomUUID(),
        })
        .expect(404);
      expect((await accountant.detail(p1.id)).dues.paidPaisa).toBe(100_000);
    });

    it('a retry is the same receipt; the same id with another pledge or month is refused', async () => {
      const clientRequestId = randomUUID();
      const first = await accountant.pay(p2, 100_000, { clientRequestId });
      expect(first.chanda!.months).toEqual([{ month: '2026-12', amountPaisa: 100_000 }]);
      const again = await accountant.pay(p2, 100_000, { clientRequestId });
      expect(again).toMatchObject({ id: first.id, replayed: true });
      await accountant
        .post('/donations/receipts', {
          fundId: lillah,
          donorId: p2.donor.id,
          amountPaisa: 100_000,
          method: 'CASH',
          clientRequestId,
        })
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
      await accountant
        .post('/donations/receipts', {
          fundId: lillah,
          donorId: p2.donor.id,
          pledgeId: p2.id,
          chandaFrom: '2027-01',
          amountPaisa: 100_000,
          method: 'CASH',
          clientRequestId,
        })
        .expect(422);
      // A plain donation is the same as ever: no months, no leaf.
      const plain = await accountant.donate(general, 5_000, { donorId: donor.id });
      expect(plain.chanda).toBeNull();
      expect(plain.paperLeaf).toBeNull();
    });

    it('two payments of one pledge at once never pay a month twice', async () => {
      const p = await admin.pledge({
        newDonor: { name: 'একসাথে দুইবার' },
        fundId: general,
        amountPaisa: 30_000,
        firstMonth: '2026-12',
      });
      const [a, b] = await Promise.all([accountant.pay(p, 30_000), accountant.pay(p, 30_000)]);
      expect([a.chanda!.months[0]!.month, b.chanda!.months[0]!.month].sort()).toEqual([
        '2026-12',
        '2027-01',
      ]);
      const after = await accountant.detail(p.id);
      for (const m of after.months) expect(m.paidPaisa).toBeLessThanOrEqual(m.amountPaisa);
    });
  });

  describe('changes from a month on', () => {
    it('never in the past; never leaving a month paid beyond its new amount', async () => {
      await admin
        .post(`/donations/pledges/${p1.id}/terms`, {
          kind: 'AMOUNT',
          fromMonth: '2026-11',
          amountPaisa: 60_000,
          clientRequestId: randomUUID(),
        })
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('TERM_MONTH'));
      await admin
        .post(`/donations/pledges/${p1.id}/terms`, {
          kind: 'AMOUNT',
          fromMonth: '2027-01',
          amountPaisa: 30_000,
          clientRequestId: randomUUID(),
        })
        .expect(409)
        .expect((r) => {
          expect(r.body.code).toBe('PLEDGE_MONTH_PAID');
          expect(r.body.month).toBe('2027-01');
        });
    });

    it('a raise, a pause and a resume; old months keep their amount', async () => {
      const clientRequestId = randomUUID();
      const raised = (
        await admin
          .post(`/donations/pledges/${p1.id}/terms`, {
            kind: 'AMOUNT',
            fromMonth: '2027-02',
            amountPaisa: 70_000,
            clientRequestId,
          })
          .expect(200)
      ).body as PledgeDetail;
      // A retry is the same change; another with its id is refused.
      await admin
        .post(`/donations/pledges/${p1.id}/terms`, {
          kind: 'AMOUNT',
          fromMonth: '2027-02',
          amountPaisa: 70_000,
          clientRequestId,
        })
        .expect(200);
      await admin
        .post(`/donations/pledges/${p1.id}/terms`, {
          kind: 'PAUSE',
          fromMonth: '2027-02',
          clientRequestId,
        })
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
      expect(raised.terms).toHaveLength(2);
      await admin.term(p1.id, { kind: 'PAUSE', fromMonth: '2027-04' });
      const resumed = await admin.term(p1.id, {
        kind: 'AMOUNT',
        fromMonth: '2027-06',
        amountPaisa: 70_000,
      });
      const asks = Object.fromEntries(resumed.months.map((m) => [m.month, m.amountPaisa]));
      expect(asks).toMatchObject({
        '2026-10': 50_000,
        '2026-12': 50_000,
        '2027-01': 50_000,
        '2027-02': 70_000,
        '2027-03': 70_000,
        '2027-04': 0,
        '2027-05': 0,
        '2027-06': 70_000,
      });
      expect(resumed.terms.map((t) => [t.version, t.fromMonth, t.amountPaisa])).toEqual([
        [1, '2026-10', 50_000],
        [2, '2027-02', 70_000],
        [3, '2027-04', null],
        [4, '2027-06', 70_000],
      ]);
      // A paused month takes no chanda.
      pay3 = await accountant.pay(p1, 70_000, { chandaFrom: '2027-04' });
      expect(pay3.chanda!.months).toEqual([{ month: '2027-06', amountPaisa: 70_000 }]);
    });

    it('an end never before a paid month; reopened; a pledge never deleted', async () => {
      await admin
        .post(`/donations/pledges/${p1.id}/end`, {
          lastMonth: '2027-01',
          clientRequestId: randomUUID(),
        })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('PLEDGE_MONTH_PAID'));
      const ended = await admin.end(p1.id, '2027-08');
      expect(ended).toMatchObject({ lastMonth: '2027-08', status: 'ACTIVE' });
      expect(ended.months.at(-1)!.month).toBe('2027-08');
      // The same end again changes nothing.
      expect((await admin.end(p1.id, '2027-08')).lastMonth).toBe('2027-08');
      const open = await admin.end(p1.id, null);
      expect(open.lastMonth).toBeNull();
    });

    it('a void of a chanda donation frees its months at once', async () => {
      await admin
        .post(`/donations/receipts/${pay1.id}/void`, { reason: 'ভুল দাতার নামে লেখা' })
        .expect(200);
      const freed = await accountant.detail(p1.id);
      expect(freed.months.find((m) => m.month === '2026-10')).toMatchObject({
        paidPaisa: 0,
        payments: [],
      });
      expect(freed.dues).toMatchObject({ duesPaisa: 150_000, monthsBehind: 3 });
      // The void receipt still says which months it was for.
      const voided = (await accountant.get(`/donations/receipts/${pay1.id}`).expect(200))
        .body as DonationReceipt;
      expect(voided.status).toBe('VOID');
      expect(voided.chanda!.months).toHaveLength(2);
    });
  });

  describe('the month’s list', () => {
    it('each regular donor’s month: asked, paid, left, earlier dues; by collector; CSV', async () => {
      const list = (await accountant.get('/donations/chanda/month').expect(200))
        .body as ChandaMonthList;
      expect(list.month).toBe('2026-12');
      const r1 = list.rows.find((r) => r.pledgeId === p1.id)!;
      expect(r1).toMatchObject({
        monthAmountPaisa: 50_000,
        monthPaidPaisa: 0,
        monthRemainingPaisa: 50_000,
        earlierDuesPaisa: 100_000,
        toCollectPaisa: 150_000,
        collector: { id: karim.id },
      });
      expect(r1.donor.phone).toContain('•');
      const r2 = list.rows.find((r) => r.pledgeId === p2.id)!;
      expect(r2).toMatchObject({
        monthAmountPaisa: 100_000,
        monthPaidPaisa: 100_000,
        monthRemainingPaisa: 0,
        earlierDuesPaisa: 0,
        toCollectPaisa: 0,
      });
      // The zakat pledge starts in February: not in December's list.
      expect(list.rows.some((r) => r.fund.id === zakat)).toBe(false);
      expect(list.totals.monthAmountPaisa).toBe(
        list.rows.reduce((sum, r) => sum + r.monthAmountPaisa, 0),
      );
      const karims = (
        await accountant.get(`/donations/chanda/month?collectorId=${karim.id}`).expect(200)
      ).body as ChandaMonthList;
      expect(karims.rows.map((r) => r.pledgeId)).toEqual([p1.id]);
      const feb = (await accountant.get('/donations/chanda/month?month=2027-02').expect(200))
        .body as ChandaMonthList;
      expect(feb.rows.some((r) => r.fund.id === zakat)).toBe(true);
      const csv = await accountant.get('/donations/chanda/month/csv?month=2026-12').expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.headers['content-disposition']).toContain('chanda-2026-12.csv');
      expect(csv.text).toContain('হাজী আব্দুর রহমান');
      expect(csv.text).toContain('1500.00');
      expect(csv.text).not.toContain(donorPhone.slice(3));
      const en = await accountant.get('/donations/chanda/month/csv?locale=en').expect(200);
      expect(en.text).toContain('To collect');
    });
  });

  describe('the new year', () => {
    it('dues run across the year; a January receipt starts the new year’s numbers', async () => {
      clock.set('2027-01-05T04:00:00.000Z');
      const p = await accountant.detail(p1.id);
      expect(p.currentMonth).toBe('2027-01');
      // Oct, Nov, Dec left; January paid; February part-paid ahead.
      expect(p.dues).toMatchObject({ duesPaisa: 150_000, monthsBehind: 3, aheadPaisa: 90_000 });
      const paid = await accountant.pay(p1, 150_000);
      expect(paid.receiptNumber).toBe('G-2027-000001');
      expect(paid.chanda!.months.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12']);
    });

    it('the donor-wise report: given by month, the pledge’s asked, paid and dues', async () => {
      const report = (
        await accountant
          .get(`/donations/reports/donors?from=2026-10&to=2027-01&donorId=${donor.id}`)
          .expect(200)
      ).body as DonorReport;
      expect(report.months).toEqual(['2026-10', '2026-11', '2026-12', '2027-01']);
      const g = report.rows.find((r) => r.fund.id === general)!;
      // December: ৳700 (pay 2) + ৳700 (June's advance) + ৳50 plain; pay 1 is void.
      expect(g.byMonth).toEqual([0, 0, 70_000 + 70_000 + 5_000, 150_000]);
      expect(g.givenPaisa).toBe(295_000);
      expect(g.pledge).toEqual({ askedPaisa: 200_000, paidPaisa: 200_000, duesPaisa: 0 });
      expect(g.donor.phone).toContain('•');
      const z = report.rows.find((r) => r.fund.id === zakat)!;
      // Starts in February: nothing asked yet.
      expect(z).toMatchObject({ givenPaisa: 0, pledge: { askedPaisa: 0, duesPaisa: 0 } });
      const all = (
        await accountant.get('/donations/reports/donors?from=2026-12&to=2027-01').expect(200)
      ).body as DonorReport;
      expect(all.rows.some((r) => r.donor.id === p2.donor.id)).toBe(true);
      expect(all.totals.givenPaisa).toBe(all.rows.reduce((t, r) => t + r.givenPaisa, 0));
      await accountant.get('/donations/reports/donors?from=2026-01&to=2027-01').expect(400);
      await accountant.get('/donations/reports/donors?from=2027-01&to=2026-12').expect(400);
      const csv = await accountant
        .get(`/donations/reports/donors/csv?from=2026-10&to=2027-01&donorId=${donor.id}`)
        .expect(200);
      expect(csv.headers['content-disposition']).toContain('donors-2026-10-2027-01.csv');
      expect(csv.text).toContain('2950.00');
      expect(csv.text).not.toContain(donorPhone.slice(3));
    });
  });

  describe('receipts printed together', () => {
    it('a selection, a day’s, by who recorded them, by a field collector: recorded receipts only', async () => {
      const day = '2026-12-20';
      const byIds = (
        await accountant.get(`/donations/receipts/batch?ids=${pay2.id},${pay1.id}`).expect(200)
      ).body as ReceiptBatch;
      expect(byIds.receipts.map((r) => r.id)).toEqual([pay1.id, pay2.id]);
      expect(byIds.total).toBe(2);
      const daily = (await accountant.get(`/donations/receipts/batch?date=${day}`).expect(200))
        .body as ReceiptBatch;
      // Live receipts of the day only.
      expect(daily.receipts.every((r) => r.status === 'ACTIVE' && r.receivedOn === day)).toBe(true);
      expect(daily.receipts.some((r) => r.id === pay1.id)).toBe(false);
      expect(daily.receipts.some((r) => r.id === pay2.id)).toBe(true);
      const mine = (
        await accountant
          .get(`/donations/receipts/batch?date=${day}&recordedById=${s.userIds.accountant}`)
          .expect(200)
      ).body as ReceiptBatch;
      expect(mine.total).toBe(daily.total);
      const nobody = (
        await accountant
          .get(`/donations/receipts/batch?date=${day}&recordedById=${s.userIds.owner}`)
          .expect(200)
      ).body as ReceiptBatch;
      expect(nobody.receipts).toEqual([]);
      const karims = (
        await accountant
          .get(`/donations/receipts/batch?date=${day}&collectorId=${karim.id}`)
          .expect(200)
      ).body as ReceiptBatch;
      // Karim's pledge's chanda of the day: pay 2 and June's (pay 1 is void), in receipt order.
      expect(karims.receipts.map((r) => r.id)).toEqual([pay2.id, pay3.id]);
      expect(karims.total).toBe(2);
      // Neither or both; an unknown receipt; more than 200.
      await accountant.get('/donations/receipts/batch').expect(400);
      await accountant.get(`/donations/receipts/batch?ids=${pay1.id}&date=${day}`).expect(400);
      await accountant.get(`/donations/receipts/batch?ids=${randomUUID()}`).expect(404);
      const many = Array.from({ length: 201 }, () => randomUUID()).join(',');
      await accountant.get(`/donations/receipts/batch?ids=${many}`).expect(400);
      // The single receipt route still answers.
      await accountant.get(`/donations/receipts/${pay2.id}`).expect(200);
    });
  });

  describe('posting into the books', () => {
    it('a chanda donation posts exactly as the same donation without a pledge', async () => {
      const queue = h.app.get<Queue>(getQueueToken(ACCOUNTS_POSTING_QUEUE));
      await queue.pause();
      try {
        const o = await donationsSchool(h, { modules: ['DONATIONS', 'ACCOUNTS'] });
        const oa = chandaApi(h, o.tokens.admin);
        await oa.post('/donations/funds/defaults').expect(201);
        await oa
          .post('/accounts/setup/start', { booksStartDate: addDays(o.today, -10) })
          .expect(201);
        const fund = (await oa.fund('G')).id;
        const p = await oa.pledge({
          newDonor: { name: 'নিয়মিত দাতা' },
          fundId: fund,
          amountPaisa: 25_000,
          firstMonth: '2027-01',
        });
        const acc = chandaApi(h, o.tokens.accountant);
        const chanda = await acc.pay(p, 25_000);
        const plain = await acc.donate(fund, 25_000, { donorId: p.donor.id });
        await acc.post('/accounts/postings/sync').expect(200);
        const lines = (donationId: string) =>
          withTenant(h.prisma, o.tenantId, async (tx) => {
            const vouchers = await tx.voucher.findMany({
              where: { sourceKey: `donation:${donationId}` },
              include: {
                lines: { include: { account: true, fund: true }, orderBy: { lineNo: 'asc' } },
              },
            });
            return vouchers.map((v) => ({
              type: v.type,
              date: v.voucherDate,
              lines: v.lines.map((l) => [
                l.account.systemKey ?? l.account.code,
                l.fund.nameBn,
                l.side,
                l.amountPaisa,
              ]),
            }));
          });
        const a = await lines(chanda.id);
        expect(a).toHaveLength(1);
        expect(a).toEqual(await lines(plain.id));
      } finally {
        await queue.resume();
      }
    });
  });

  describe('review round 1 of #88 (DC-21 onward)', () => {
    let o: DonationsSchool;
    let oa: ReturnType<typeof chandaApi>;
    let oc: ReturnType<typeof chandaApi>;
    let g: string;
    let l: string;

    beforeAll(async () => {
      clock.set('2027-01-05T04:00:00.000Z');
      o = await donationsSchool(h);
      oa = chandaApi(h, o.tokens.admin);
      oc = chandaApi(h, o.tokens.accountant);
      await oa.post('/donations/funds/defaults').expect(201);
      g = (await oa.fund('G')).id;
      l = (await oa.fund('L')).id;
    });

    it('the month’s list: 24 months back to 12 ahead (422), years 2000 to 2099 (400); dues not yet due never count (DC-21)', async () => {
      // ৳300 a month from December, nothing paid; the current month is January 2027.
      const p = await oa.pledge({
        newDonor: { name: 'দূরের মাস' },
        fundId: g,
        amountPaisa: 30_000,
        firstMonth: '2026-12',
      });
      for (const month of ['2024-12', '2028-02']) {
        for (const path of ['/donations/chanda/month', '/donations/chanda/month/csv']) {
          await oc
            .get(`${path}?month=${month}`)
            .expect(422)
            .expect((r) => {
              expect(r.body.code).toBe('CHANDA_MONTH_RANGE');
              expect(r.body).toMatchObject({ min: '2025-01', max: '2028-01' });
            });
        }
      }
      for (const month of ['9999-12', '1999-12', '2027-13']) {
        await oc.get(`/donations/chanda/month?month=${month}`).expect(400);
      }
      // The furthest month: its earlier dues are December's and January's, never February's on.
      const far = (await oc.get('/donations/chanda/month?month=2028-01').expect(200))
        .body as ChandaMonthList;
      expect(far.rows.find((r) => r.pledgeId === p.id)).toMatchObject({
        monthAmountPaisa: 30_000,
        earlierDuesPaisa: 60_000,
        toCollectPaisa: 90_000,
      });
      const june = (await oc.get('/donations/chanda/month?month=2027-06').expect(200))
        .body as ChandaMonthList;
      expect(june.rows.find((r) => r.pledgeId === p.id)!.earlierDuesPaisa).toBe(60_000);
      const first = (await oc.get('/donations/chanda/month?month=2025-01').expect(200))
        .body as ChandaMonthList;
      expect(first.rows).toEqual([]);
      // The report's months and the month a payment starts at: the same years.
      await oc.get('/donations/reports/donors?from=9999-01&to=9999-12').expect(400);
      await oc.pay(p, 30_000, { chandaFrom: '1999-12' }, 400);
    });

    it('a pledge ended months ago is not opened again (a new one starts now); one ended last month is (DC-22)', async () => {
      const donor = (await oa.post('/donations/donors', { name: 'পুরনো দাতা' }).expect(201))
        .body as DonorView;
      // ৳500 a month from January 2026, ended March 2026.
      const old = await oa.pledge({
        donorId: donor.id,
        fundId: g,
        amountPaisa: 50_000,
        firstMonth: '2026-01',
        lastMonth: '2026-03',
      });
      expect(old).toMatchObject({ status: 'ENDED', dues: { askedPaisa: 150_000 } });
      for (const lastMonth of [null, '2027-06', '2026-04']) {
        await oa
          .post(`/donations/pledges/${old.id}/end`, { lastMonth, clientRequestId: randomUUID() })
          .expect(422)
          .expect((r) => expect(r.body.code).toBe('PLEDGE_REOPEN_PAST'));
      }
      // April to December never ask.
      expect((await oa.detail(old.id)).dues).toMatchObject({
        askedPaisa: 150_000,
        duesPaisa: 150_000,
        monthsBehind: 3,
      });
      // A new pledge of the same donor and fund, from this month.
      const fresh = await oa.pledge({
        donorId: donor.id,
        fundId: g,
        amountPaisa: 50_000,
        firstMonth: '2027-01',
      });
      expect(fresh.dues.askedPaisa).toBe(50_000);
      // Ended last month: open again from this month on (no past month asks again).
      const recent = await oa.pledge({
        newDonor: { name: 'সদ্য বন্ধ' },
        fundId: g,
        amountPaisa: 20_000,
        firstMonth: '2026-11',
        lastMonth: '2026-12',
      });
      const reopened = await oa.end(recent.id, null);
      expect(reopened).toMatchObject({ lastMonth: null, status: 'ACTIVE' });
      expect(reopened.dues.askedPaisa).toBe(60_000);
    });

    it('an end’s request id: a retry is never applied again; reused otherwise, refused (DC-23)', async () => {
      const p = await oa.pledge({
        newDonor: { name: 'একই অনুরোধ' },
        fundId: g,
        amountPaisa: 10_000,
        firstMonth: '2027-01',
      });
      const other = await oa.pledge({
        newDonor: { name: 'অন্য দাতা' },
        fundId: g,
        amountPaisa: 10_000,
        firstMonth: '2027-01',
      });
      const endId = randomUUID();
      expect((await oa.end(p.id, '2027-03', 200, endId)).lastMonth).toBe('2027-03');
      const openId = randomUUID();
      expect((await oa.end(p.id, null, 200, openId)).lastMonth).toBeNull();
      // The end's retry arriving after the re-open: the same answer, the pledge stays open.
      expect((await oa.end(p.id, '2027-03', 200, endId)).lastMonth).toBeNull();
      expect((await oa.end(p.id, null, 200, openId)).lastMonth).toBeNull();
      for (const [id, lastMonth] of [
        [p.id, '2027-04'],
        [p.id, null],
        [other.id, '2027-03'],
      ] as const) {
        await oa
          .post(`/donations/pledges/${id}/end`, { lastMonth, clientRequestId: endId })
          .expect(422)
          .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
      }
      // The same end again with a new id changes nothing, and is answered.
      expect((await oa.end(p.id, null)).lastMonth).toBeNull();
      const updates = await withTenant(h.prisma, o.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { entity: 'donor_pledge', entityId: p.id, action: 'UPDATE' },
          orderBy: { createdAt: 'asc' },
        }),
      );
      expect(updates.map((u) => u.newValues)).toEqual([
        { lastMonth: '2027-03' },
        { lastMonth: null },
      ]);
      expect((await oa.detail(other.id)).lastMonth).toBeNull();
    });

    it('a fund with live pledges is not closed: 409 saying how many (DC-27)', async () => {
      const live = await oa.pledge({
        newDonor: { name: 'চলমান' },
        fundId: l,
        amountPaisa: 10_000,
        firstMonth: '2027-01',
      });
      const later = await oa.pledge({
        newDonor: { name: 'পরে শুরু' },
        fundId: l,
        amountPaisa: 10_000,
        firstMonth: '2027-03',
      });
      await oa.pledge({
        newDonor: { name: 'শেষ হয়ে গেছে' },
        fundId: l,
        amountPaisa: 10_000,
        firstMonth: '2026-10',
        lastMonth: '2026-12',
      });
      await oa
        .patch(`/donations/funds/${l}`, { isActive: false })
        .expect(409)
        .expect((r) => {
          expect(r.body.code).toBe('FUND_HAS_PLEDGES');
          expect(r.body.pledges).toBe(2);
        });
      // Other changes of the fund are as ever.
      await oa.patch(`/donations/funds/${l}`, { sortOrder: 9 }).expect(200);
      await oa.end(live.id, '2026-12');
      await oa.end(later.id, '2027-02');
      await oa.patch(`/donations/funds/${l}`, { isActive: false }).expect(200);
      await oa.pledge(
        { newDonor: { name: 'নতুন' }, fundId: l, amountPaisa: 10_000, firstMonth: '2027-01' },
        422,
      );
    });

    it('a payment racing an end: the months paid and the last month always agree', async () => {
      for (let i = 0; i < 3; i++) {
        const p = await oa.pledge({
          newDonor: { name: `একসাথে ${i + 1}` },
          fundId: g,
          amountPaisa: 10_000,
          firstMonth: '2027-01',
        });
        const [end, pay] = await Promise.all([
          oa.post(`/donations/pledges/${p.id}/end`, {
            lastMonth: '2027-01',
            clientRequestId: randomUUID(),
          }),
          oc.post('/donations/receipts', {
            fundId: g,
            donorId: p.donor.id,
            pledgeId: p.id,
            amountPaisa: 20_000,
            method: 'CASH',
            clientRequestId: randomUUID(),
          }),
        ]);
        const after = await oa.detail(p.id);
        if (end.status === 200) {
          // The end first: the payment could take January only.
          expect(pay.status).toBe(422);
          expect(pay.body.code).toBe('CHANDA_TOO_MUCH');
          expect(after).toMatchObject({ lastMonth: '2027-01', dues: { paidPaisa: 0 } });
        } else {
          // The payment first: February is paid, so the end is refused.
          expect(end.status).toBe(409);
          expect(end.body.code).toBe('PLEDGE_MONTH_PAID');
          expect(pay.status).toBe(201);
          expect((pay.body as DonationReceipt).chanda!.months.map((m) => m.month)).toEqual([
            '2027-01',
            '2027-02',
          ]);
          expect(after.lastMonth).toBeNull();
        }
      }
    });

    it('a day’s receipts over 200: the first 200 in receipt order, the total says how many', async () => {
      const busy = await donationsSchool(h);
      const api = chandaApi(h, busy.tokens.admin);
      await api.post('/donations/funds/defaults').expect(201);
      const fund = (await api.fund('G')).id;
      const ids: string[] = [];
      for (let i = 0; i < 201; i++) ids.push((await api.donate(fund, 100 + i)).id);
      const batch = (await api.get('/donations/receipts/batch?date=2027-01-05').expect(200))
        .body as ReceiptBatch;
      expect(batch.total).toBe(201);
      expect(batch.receipts.map((r) => r.id)).toEqual(ids.slice(0, 200));
      expect(batch.receipts.at(-1)!.receiptNumber).toBe('G-2027-000200');
    }, 180_000);

    it('a staff member added again is that collector, active again (DC-28)', async () => {
      const staff = await oa.collector({ userId: o.userIds.accountant });
      await oa.patch(`/donations/collectors/${staff.id}`, { isActive: false }).expect(200);
      const again = await oa.collector({ userId: o.userIds.accountant });
      expect(again).toMatchObject({ id: staff.id, kind: 'STAFF', isActive: true });
      // The same again: nothing more.
      expect((await oa.collector({ userId: o.userIds.accountant })).isActive).toBe(true);
      const audits = await withTenant(h.prisma, o.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { entity: 'donation_collector', entityId: staff.id },
          orderBy: { createdAt: 'asc' },
        }),
      );
      expect(audits.map((a) => [a.action, a.newValues])).toEqual([
        ['CREATE', expect.objectContaining({ kind: 'STAFF' })],
        ['UPDATE', { isActive: false }],
        ['UPDATE', { isActive: true }],
      ]);
      // A named person's name is not who they are: an inactive one's name makes a new collector.
      const named = await oa.collector({ name: 'পুরনো সংগ্রাহক' });
      await oa.patch(`/donations/collectors/${named.id}`, { isActive: false }).expect(200);
      expect((await oa.collector({ name: 'পুরনো সংগ্রাহক' })).id).not.toBe(named.id);
    });
  });

  describe('review round 2 of #88 (DC-29 onward)', () => {
    let o: DonationsSchool;
    let oa: ReturnType<typeof chandaApi>;
    let oc: ReturnType<typeof chandaApi>;
    let g: string;
    let z: string;

    beforeAll(async () => {
      clock.set('2027-01-05T04:00:00.000Z');
      o = await donationsSchool(h);
      oa = chandaApi(h, o.tokens.admin);
      oc = chandaApi(h, o.tokens.accountant);
      await oa.post('/donations/funds/defaults').expect(201);
      g = (await oa.fund('G')).id;
      z = (await oa.fund('Z')).id;
    });

    it('a closed fund’s dues stay off the month’s list and outside what is to collect (DC-33)', async () => {
      // ৳500 a month January to March 2026 into zakat, ended with nothing paid.
      const donor = (await oa.post('/donations/donors', { name: 'বন্ধ তহবিলের দাতা' }).expect(201))
        .body as DonorView;
      const closed = await oa.pledge({
        donorId: donor.id,
        fundId: z,
        amountPaisa: 50_000,
        firstMonth: '2026-01',
        lastMonth: '2026-03',
      });
      // And a live one into the general fund: ৳100 from January 2027.
      const live = await oa.pledge({
        newDonor: { name: 'চলমান দাতা' },
        fundId: g,
        amountPaisa: 10_000,
        firstMonth: '2027-01',
      });
      const before = (await oc.get('/donations/chanda/month').expect(200)).body as ChandaMonthList;
      expect(before.rows.find((r) => r.pledgeId === closed.id)!.earlierDuesPaisa).toBe(150_000);
      // Its pledge has ended: the fund closes (DC-27 counts live pledges only).
      await oa.patch(`/donations/funds/${z}`, { isActive: false }).expect(200);
      const list = (await oc.get('/donations/chanda/month').expect(200)).body as ChandaMonthList;
      expect(list.rows.map((r) => r.pledgeId)).toEqual([live.id]);
      expect(list.totals).toMatchObject({ earlierDuesPaisa: 0, toCollectPaisa: 10_000 });
      const csv = await oc.get('/donations/chanda/month/csv').expect(200);
      expect(csv.text).not.toContain('বন্ধ তহবিলের দাতা');
      // The donors list: a closed fund's dues apart.
      const found = (
        await oa.get(`/donations/donors?q=${encodeURIComponent('বন্ধ তহবিলের')}`).expect(200)
      ).body as DonorView[];
      expect(found.find((d) => d.id === donor.id)!.chanda).toEqual({
        pledges: 0,
        duesPaisa: 0,
        closedDuesPaisa: 150_000,
      });
      // The donor-wise report: the row marked, its dues outside the totals' dues.
      const report = (await oc.get('/donations/reports/donors?from=2026-01&to=2026-12').expect(200))
        .body as DonorReport;
      expect(report.rows.find((r) => r.donor.id === donor.id)).toMatchObject({
        fundClosed: true,
        pledge: { askedPaisa: 150_000, paidPaisa: 0, duesPaisa: 150_000 },
      });
      expect(report.rows.find((r) => r.donor.id === live.donor.id)!.fundClosed).toBe(false);
      expect(report.totals).toMatchObject({
        askedPaisa: 150_000,
        duesPaisa: 0,
        closedDuesPaisa: 150_000,
      });
      const en = await oc
        .get('/donations/reports/donors/csv?from=2026-01&to=2026-12&locale=en')
        .expect(200);
      expect(en.text).toContain('fund closed');
      // Its chanda is still refused.
      await oc
        .post('/donations/receipts', {
          fundId: z,
          donorId: donor.id,
          pledgeId: closed.id,
          amountPaisa: 50_000,
          method: 'CASH',
          clientRequestId: randomUUID(),
        })
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('FUND_INACTIVE'));
    });

    it('a request id is one request’s, whatever its kind (DC-32)', async () => {
      const p = await oa.pledge({
        newDonor: { name: 'এক অনুরোধ' },
        fundId: g,
        amountPaisa: 10_000,
        firstMonth: '2027-01',
      });
      const endId = randomUUID();
      await oa.end(p.id, '2027-06', 200, endId);
      const refused = (r: { body: { code: string } }) =>
        expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH');
      // The end's id for a pledge, a change or a donation: refused, nothing written.
      await oa
        .post('/donations/pledges', {
          newDonor: { name: 'অন্য দাতা' },
          fundId: g,
          amountPaisa: 10_000,
          firstMonth: '2027-01',
          clientRequestId: endId,
        })
        .expect(422)
        .expect(refused);
      await oa
        .post(`/donations/pledges/${p.id}/terms`, {
          kind: 'PAUSE',
          fromMonth: '2027-03',
          clientRequestId: endId,
        })
        .expect(422)
        .expect(refused);
      await oc
        .post('/donations/receipts', {
          fundId: g,
          amountPaisa: 100,
          method: 'CASH',
          clientRequestId: endId,
        })
        .expect(422)
        .expect(refused);
      // A pledge's id for a change of it; a donation's for an end.
      const body = {
        newDonor: { name: 'নতুন অনুরোধ' },
        fundId: g,
        amountPaisa: 10_000,
        firstMonth: '2027-01',
        clientRequestId: randomUUID(),
      };
      const q = await oa.pledge(body);
      await oa
        .post(`/donations/pledges/${q.id}/terms`, {
          kind: 'AMOUNT',
          fromMonth: '2027-01',
          amountPaisa: 10_000,
          clientRequestId: body.clientRequestId,
        })
        .expect(422)
        .expect(refused);
      const giftId = randomUUID();
      await oc.donate(g, 100, { clientRequestId: giftId });
      await oa
        .post(`/donations/pledges/${p.id}/end`, { lastMonth: '2027-05', clientRequestId: giftId })
        .expect(422)
        .expect(refused);
      // Nothing was applied; each one's own retry is still answered.
      const now = await oa.detail(p.id);
      expect(now.lastMonth).toBe('2027-06');
      expect(now.terms).toHaveLength(1);
      expect((await oa.end(p.id, '2027-06', 200, endId)).lastMonth).toBe('2027-06');
      expect((await oa.pledge(body)).id).toBe(q.id);
      expect((await oc.donate(g, 100, { clientRequestId: giftId })).replayed).toBe(true);
    });
  });
});
