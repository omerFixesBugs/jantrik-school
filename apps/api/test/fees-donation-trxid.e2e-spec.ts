import { randomUUID } from 'node:crypto';
import { createPrismaClient, withTenant } from '@jantrik/db';
import type {
  DonationFundsResponse,
  DonationReceipt,
  FeeHeadView,
  FeeGuardianView,
  FeeMobileAccountView,
  FeeReceipt,
  FeeSubmissionView,
} from '@jantrik/shared';
import { DonationTrxIds } from '../src/donations/donation-trx-ids.js';
import { lockTrxId } from '../src/fees/fee-locks.js';
import { FeeTrxIds } from '../src/fees/fee-trx-ids.js';
import type { Db } from '../src/tenancy/db.service.js';
import { insertDonation } from './support/donations.js';
import { feesSchool, type FeesSchool } from './support/fees.js';
import { bearer, createHarness, http, randomPhone, type Harness } from './support/harness.js';
import { platform, platformAdminCookie } from './support/platform.js';

/**
 * MD-26, the reverse direction (day run 30 Nov 2026): the fees module refuses a bKash/Nagad TrxID
 * a live donation uses, as donations already refuse one the fees module counts. Asked through the
 * donations module's DonationTrxIds (never its tables), under the fees module's own per-TrxID lock
 * (FeeTrxIds.lock, READ COMMITTED only), so a fee and a donation of one TrxID never both commit.
 * Every fees path that takes a TrxID: a guardian's submission, staff recording one, verifying one;
 * the gateway's paths (settle, applying from review) are in payments-review.e2e-spec.ts.
 */
describe('fees refuse a TrxID a live donation uses (MD-26)', () => {
  let h: Harness;
  let s: FeesSchool;
  let bkash: FeeMobileAccountView;
  let nagad: FeeMobileAccountView;
  let fundId: string;

  const api = (token: string) => ({
    get: (path: string) => http(h).get(path).set(bearer(token)),
    post: (path: string, body: object = {}) => http(h).post(path).set(bearer(token)).send(body),
    put: (path: string, body: object) => http(h).put(path).set(bearer(token)).send(body),
  });
  const childView = async (studentId: string, token: string) =>
    (await api(token).get(`/me/children/${studentId}/fees`).expect(200)).body as FeeGuardianView;
  /** A guardian's "I paid" for the child's first open due (৳1 of it): the response. */
  const guardianSubmission = async (
    studentId: string,
    trxId: string,
    opts: { method?: 'BKASH' | 'NAGAD'; token?: string } = {},
  ) => {
    const token = opts.token ?? s.tokens.guardian;
    const method = opts.method ?? 'BKASH';
    const due = (await childView(studentId, token)).ledger.dues.find(
      (d) => d.status === 'OPEN' && d.balance.total > 0,
    )!;
    return api(token).post(`/me/children/${studentId}/fees/submissions`, {
      method,
      accountId: method === 'BKASH' ? bkash.id : nagad.id,
      amountPaisa: 100,
      trxId,
      senderPhone: '01811222333',
      dueIds: [due.id],
      clientRequestId: randomUUID(),
    });
  };
  const submitted = async (...args: Parameters<typeof guardianSubmission>) => {
    const res = await guardianSubmission(...args);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as FeeSubmissionView;
  };
  const refusedFee = async (...args: Parameters<typeof guardianSubmission>) => {
    const res = await guardianSubmission(...args);
    expect([res.status, res.body.code]).toEqual([409, 'TRX_ID_USED']);
  };
  /** A bKash/Nagad donation through the donations API (DONATIONS is on here). */
  const donation = (method: 'BKASH' | 'NAGAD' | 'BANK' | 'OTHER', reference: string) =>
    api(s.tokens.accountant).post('/donations/receipts', {
      fundId,
      amountPaisa: 5_000,
      method,
      reference,
      clientRequestId: randomUUID(),
    });
  const voidDonation = (id: string) =>
    api(s.tokens.admin)
      .post(`/donations/receipts/${id}/void`, { reason: 'ভুল করে লেখা হয়েছিল' })
      .expect(200);
  const live = (trxId: string) =>
    withTenant(h.prisma, s.tenantId, async (tx) => ({
      submissions: await tx.feeMobileSubmission.count({
        where: { trxId, status: { in: ['PENDING', 'VERIFIED'] } },
      }),
      payments: await tx.feePayment.count({ where: { trxId, status: 'ACTIVE' } }),
      donations: await tx.donation.count({ where: { reference: trxId, status: 'ACTIVE' } }),
    }));
  const trx = (prefix: string) =>
    `${prefix}${randomUUID().replace(/-/g, '').slice(0, 8)}`.toUpperCase();

  beforeAll(async () => {
    h = await createHarness();
    s = await feesSchool(h, { modules: ['FEES', 'ATTENDANCE', 'DONATIONS'] });
    const admin = api(s.tokens.admin);
    const tuition = (
      await admin
        .post('/fees/heads', {
          nameBn: 'মাসিক বেতন',
          nameEn: 'Monthly tuition',
          kind: 'TUITION',
          frequency: 'MONTHLY',
          dueDay: 10,
        })
        .expect(201)
    ).body as FeeHeadView;
    await admin
      .put('/fees/amounts', {
        academicYearId: s.yearId,
        amounts: [{ feeHeadId: tuition.id, classLevelId: s.class6, amountPaisa: 100000 }],
      })
      .expect(200);
    await admin
      .put('/fees/settings', {
        duesFrom: `${s.months.previous}-01`,
        receiptSmsEnabled: false,
        sibling: null,
        receiptNote: null,
      })
      .expect(200);
    const owner = api(s.tokens.owner);
    bkash = (
      await owner
        .post('/fees/mobile-accounts', { method: 'BKASH', phone: randomPhone(), kind: 'PERSONAL' })
        .expect(201)
    ).body as FeeMobileAccountView;
    nagad = (
      await owner
        .post('/fees/mobile-accounts', { method: 'NAGAD', phone: randomPhone(), kind: 'PERSONAL' })
        .expect(201)
    ).body as FeeMobileAccountView;
    await admin.post('/donations/funds/defaults').expect(201);
    const funds = (await admin.get('/donations/funds').expect(200)).body as DonationFundsResponse;
    fundId = funds.funds.find((f) => f.receiptPrefix === 'G')!.id;
  });

  afterAll(() => h.close());

  it("a guardian's submission: refused while a live bKash donation has the TrxID, as typed loosely; Nagad's is another; free once the donation is voided", async () => {
    const id = trx('DG');
    const given = ((await donation('BKASH', id).expect(201)).body as DonationReceipt).id;
    const typed = `${id.slice(0, 4).toLowerCase()} ${id.slice(4)}`;
    await refusedFee(s.students[0]!.id, typed);
    // The same characters under the other service are another transaction.
    await submitted(s.students[0]!.id, id, { method: 'NAGAD' });
    expect(await live(id)).toEqual({ submissions: 1, payments: 0, donations: 1 });

    await voidDonation(given);
    const sent = await submitted(s.students[0]!.id, id);
    expect(sent).toMatchObject({ method: 'BKASH', trxId: id, status: 'PENDING' });
  });

  it('staff recording a transfer for a student: refused the same way (a Nagad donation)', async () => {
    const id = trx('DS');
    await donation('NAGAD', id).expect(201);
    const due = (await childView(s.students[1]!.id, s.tokens.guardian)).ledger.dues.find(
      (d) => d.status === 'OPEN' && d.balance.total > 0,
    )!;
    const res = await api(s.tokens.accountant)
      .post('/fees/submissions', {
        studentId: s.students[1]!.id,
        method: 'NAGAD',
        accountId: nagad.id,
        amountPaisa: 100,
        trxId: id,
        senderPhone: randomPhone(),
        dueIds: [due.id],
        clientRequestId: randomUUID(),
      })
      .expect(409);
    expect(res.body.code).toBe('TRX_ID_USED');
    expect(await live(id)).toEqual({ submissions: 0, payments: 0, donations: 1 });
  });

  it('verifying a waiting submission whose TrxID a live donation holds: refused, nothing paid; verified once the donation is voided', async () => {
    const id = trx('DV');
    const sub = await submitted(s.students[1]!.id, id);
    // The donations API refuses it now (the forward check, MD-26) ...
    expect((await donation('BKASH', id).expect(409)).body.code).toBe('TRX_USED');
    // ... but such a pair can exist (written before fees checked donations, or by hand).
    const given = await insertDonation(h, s.tenantId, {
      method: 'BKASH',
      reference: id,
      collectedById: s.userIds.accountant,
    });
    const refused = await api(s.tokens.accountant)
      .post(`/fees/submissions/${sub.id}/verify`, { clientRequestId: randomUUID() })
      .expect(409);
    expect(refused.body.code).toBe('TRX_ID_USED');
    expect(await live(id)).toEqual({ submissions: 1, payments: 0, donations: 1 });

    await voidDonation(given);
    const receipt = (
      await api(s.tokens.accountant)
        .post(`/fees/submissions/${sub.id}/verify`, { clientRequestId: randomUUID() })
        .expect(200)
    ).body as FeeReceipt;
    expect(receipt).toMatchObject({ method: 'BKASH', channel: 'MOBILE_MANUAL', trxId: id });
    expect(await live(id)).toEqual({ submissions: 1, payments: 1, donations: 0 });
  });

  it('other references are untouched: a cheque or other reference on a donation, a voided one, and cash at the counter', async () => {
    const cheque = trx('CQ');
    const other = trx('OT');
    await donation('BANK', cheque).expect(201);
    await donation('OTHER', other).expect(201);
    await submitted(s.students[2]!.id, cheque, { token: s.tokens.otherGuardian });
    await submitted(s.students[2]!.id, other, { token: s.tokens.otherGuardian, method: 'NAGAD' });
    // Cash at the counter has no TrxID at all.
    const due = (await childView(s.students[2]!.id, s.tokens.otherGuardian)).ledger.dues.find(
      (d) => d.status === 'OPEN' && d.balance.total > 0,
    )!;
    const cash = (
      await api(s.tokens.accountant)
        .post('/fees/payments', {
          studentId: s.students[2]!.id,
          dueIds: [due.id],
          amountPaisa: 100,
          expectedOutstandingPaisa: due.balance.total,
          clientRequestId: randomUUID(),
        })
        .expect(201)
    ).body as FeeReceipt;
    expect(cash).toMatchObject({ method: 'CASH', trxId: null });
  });

  it('the DONATIONS module switched off: a live donation still refuses its TrxID (the money exists)', async () => {
    const id = trx('DM');
    await donation('BKASH', id).expect(201);
    const cookie = await platformAdminCookie(h);
    const p = () => platform(h, cookie);
    await p()
      .put(`/platform/institutes/${s.tenantId}/modules/DONATIONS`)
      .send({ enabled: false })
      .expect(200);
    try {
      await api(s.tokens.accountant).get('/donations/funds').expect(403);
      await refusedFee(s.students[0]!.id, id);
    } finally {
      await p()
        .put(`/platform/institutes/${s.tenantId}/modules/DONATIONS`)
        .send({ enabled: true })
        .expect(200);
    }
  });

  /**
   * One TrxID sent at once as a fee and as a donation. A transaction of the test holds the TrxID's
   * lock (the fees module's key) while the first request, then the second, queue behind it
   * (PostgreSQL grants a lock to its waiters in turn), so each order is tested, not left to chance.
   */
  describe('a fee submission and a donation of one TrxID at once: exactly one commits', () => {
    const holder = createPrismaClient(process.env['DATABASE_URL']!, { max: 1 });
    afterAll(() => holder.$disconnect());

    const hold = async (method: 'BKASH' | 'NAGAD', trxId: string) => {
      let locked!: () => void;
      let release!: () => void;
      const isLocked = new Promise<void>((resolve) => (locked = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      const done = withTenant(
        holder,
        s.tenantId,
        async (tx) => {
          await lockTrxId(tx, method, trxId);
          locked();
          await released;
        },
        { timeout: 60_000 },
      );
      await isLocked;
      return async () => {
        release();
        await done;
      };
    };
    /** Requests waiting for that TrxID's lock. */
    const waiting = async (method: 'BKASH' | 'NAGAD', trxId: string) => {
      const key = `fees-trx:${s.tenantId}:${method}:${trxId}`;
      const [row] = await h.prisma.$queryRaw<{ n: number }[]>`
        WITH k AS (SELECT hashtextextended(${key}, 0) AS v)
        SELECT count(*)::int AS n FROM pg_catalog.pg_locks, k
        WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
          AND classid::bigint = ((k.v >> 32) & 4294967295)
          AND objid::bigint = (k.v & 4294967295)`;
      return row!.n;
    };
    const queued = (method: 'BKASH' | 'NAGAD', trxId: string, n: number) =>
      vi.waitFor(async () => expect(await waiting(method, trxId)).toBe(n), {
        timeout: 15_000,
        interval: 20,
      });

    it('the submission first: it commits, the donation is refused', async () => {
      const id = trx('RF');
      const release = await hold('BKASH', id);
      const fee = guardianSubmission(s.students[1]!.id, id);
      await queued('BKASH', id, 1);
      const gift = donation('BKASH', id).then((r) => r);
      await queued('BKASH', id, 2);
      await release();
      const [feeRes, giftRes] = await Promise.all([fee, gift]);
      expect([feeRes.status, giftRes.status, giftRes.body.code]).toEqual([201, 409, 'TRX_USED']);
      expect(await live(id)).toEqual({ submissions: 1, payments: 0, donations: 0 });
    });

    it('the donation first: it commits, the submission is refused', async () => {
      const id = trx('RD');
      const release = await hold('BKASH', id);
      const gift = donation('BKASH', id).then((r) => r);
      await queued('BKASH', id, 1);
      const fee = guardianSubmission(s.students[2]!.id, id, { token: s.tokens.otherGuardian });
      await queued('BKASH', id, 2);
      await release();
      const [giftRes, feeRes] = await Promise.all([gift, fee]);
      expect([giftRes.status, feeRes.status, feeRes.body.code]).toEqual([201, 409, 'TRX_ID_USED']);
      expect(await live(id)).toEqual({ submissions: 0, payments: 0, donations: 1 });
    });
  });

  // MD-27 and MD-31: the check reads after the lock, so it is right only at READ COMMITTED. Every
  // transaction of the API is pinned there (MD-31), so a session left at REPEATABLE READ no longer
  // reaches the check; the fees module's own check still refuses any other level (defence in
  // depth, as FeeTrxIds.lock does for donations), e.g. the export's read-only snapshot.
  describe("the fees module's donation check runs only at READ COMMITTED", () => {
    const inTransaction = async (
      session: 'READ COMMITTED' | 'REPEATABLE READ',
      trxId: string,
      snapshot = false,
    ) => {
      const client = createPrismaClient(process.env['DATABASE_URL']!, { max: 1 });
      await client.$executeRawUnsafe(
        `SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL ${session}`,
      );
      try {
        return await withTenant(
          client,
          s.tenantId,
          async (tx) => {
            const db = { tx } as unknown as Db;
            await new FeeTrxIds(db, new DonationTrxIds(db)).lockAgainstDonations('BKASH', trxId);
            return 'free';
          },
          { snapshot },
        );
      } finally {
        await client.$disconnect();
      }
    };

    it('answers at READ COMMITTED (free, or 409 for a live donation), also with the session left at REPEATABLE READ', async () => {
      const taken = trx('IL');
      await insertDonation(h, s.tenantId, {
        method: 'BKASH',
        reference: taken,
        collectedById: s.userIds.accountant,
      });
      expect(await inTransaction('READ COMMITTED', trx('IF'))).toBe('free');
      await expect(inTransaction('READ COMMITTED', taken)).rejects.toMatchObject({
        response: { code: 'TRX_ID_USED' },
      });
      // MD-31: the session's default no longer changes the API's transactions.
      expect(await inTransaction('REPEATABLE READ', trx('IR'))).toBe('free');
      await expect(inTransaction('REPEATABLE READ', taken)).rejects.toMatchObject({
        response: { code: 'TRX_ID_USED' },
      });
    });

    it('refuses in the read-only REPEATABLE READ snapshot', async () => {
      await expect(inTransaction('READ COMMITTED', trx('IS'), true)).rejects.toMatchObject({
        response: { code: 'TRANSACTION_ISOLATION' },
      });
    });
  });
});
