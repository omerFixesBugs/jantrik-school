import { randomInt, randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  billingSubscriptionPayload,
  invoiceReference,
  zeroModulePrices,
  type BillingClaim,
  type BillingView,
  type IsoDate,
  type PlatformInvoiceDetail,
  type PlatformPackage,
  type PlatformPaymentClaim,
  type PlatformPaymentClaimDecision,
  type PlatformPaymentClaimPage,
  type PlatformSettings,
} from '@jantrik/shared';
import { PlatformSystemService } from '../src/platform/platform-system.js';
import { PlatformTrialsService } from '../src/platform/platform-trials.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomPhone,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Self-serve step 5b (docs/plans/self-serve-saas.md → "Part 4 as built: paying by bKash, checked
// by hand (5b)"): the owner's claim of a bKash payment (POST /billing/claims, SS-5b.2 to SS-5b.5),
// Jantrik's bKash number (SS-5b.1), "Payments to check" (SS-5b.7 to SS-5b.10) and the lift of a
// lapsed trial once its first invoice is paid (SS-5b.11), through the Nest app. The database's
// own tests (payment-claims.test.ts) hold every rule; these hold the routes, their refusals'
// answers, the read-only exemption, the daily limit and the jobs' wiring.
//
// Jantrik's bKash number is one platform setting: this file sets its own and puts the one it
// found back at the end. The invoices of the ACTIVE institutes here are written as the billing
// writes one (the owner role): they have no plan, so no run bills them. The lapsed trial is parked
// as in billing.e2e-spec.ts until just before its run.

/** The package's one band: a month, whole paisa (the test's own price; none is in code). */
const BAND_PAISA = 60_000;

/** A TrxID as bKash's look: 10 letters and digits (lower-case: the API upper-cases it). */
const trx = () => randomUUID().replace(/-/g, '').slice(0, 10).toLowerCase();

describe('self-serve step 5b: paying by bKash, checked by hand', () => {
  let h: Harness;
  let cookie: string;
  let before: string | null;
  /** This file's own number, in the +880 form the API keeps (a random 01[3-9] mobile). */
  const bkash = `+8801${randomInt(3, 10)}${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
  const p = () => platform(h, cookie);

  const asOwnerRole = async (id: string, sql: Parameters<typeof withTenant>[2]) => {
    const owner = ownerClient();
    try {
      await withTenant(owner, id, sql);
    } finally {
      await owner.$disconnect();
    }
  };
  /** Self-serve, as step 6's sign-up will mark it (SS-4a.1). */
  const markSelfServe = (id: string) =>
    asOwnerRole(
      id,
      (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${id}::uuid`,
    );
  /** An ISSUED invoice of this month, written as the billing writes one. */
  const invoiceFor = async (id: string, totalPaisa = 50_000): Promise<string> => {
    let invoiceId = '';
    await asOwnerRole(id, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO platform_invoices (id, tenant_id, period_start, period_end, cycle, issued_on,
                                       due_on, total_paisa)
        SELECT gen_random_uuid(), ${id}::uuid, date_trunc('month', d)::date,
               (date_trunc('month', d) + interval '1 month - 1 day')::date, 'MONTHLY', d, d + 10,
               ${totalPaisa}
        FROM (SELECT (now() AT TIME ZONE 'Asia/Dhaka')::date AS d) x
        RETURNING id::text`;
      invoiceId = row!.id;
    });
    return invoiceId;
  };
  const login = async (phone: string) => {
    await h.redis.del(`rl:otp-phone-cooldown:${phone}`, `rl:otp-phone-15m:${phone}`);
    return (await otpLogin(h, phone)).accessToken;
  };
  /** An institute with an OWNER and an ADMIN, self-serve unless said, and an open invoice. */
  const institute = async ({ selfServe = true, totalPaisa = 50_000 } = {}) => {
    const t = await createTenant(h, { modules: ['ATTENDANCE'], bare: true });
    const owner = await login((await addMember(h, t.id, { roles: ['OWNER'] })).phone);
    const admin = await login((await addMember(h, t.id, { roles: ['ADMIN'] })).phone);
    if (selfServe) await markSelfServe(t.id);
    const invoiceId = await invoiceFor(t.id, totalPaisa);
    // Each institute's daily claims start at none (a rerun's are another institute's).
    await h.redis.del(`rl:billing-claim:${t.id}`);
    return { id: t.id, owner, admin, invoiceId };
  };
  const view = async (token: string) =>
    (await http(h).get('/billing').set(bearer(token)).expect(200)).body as BillingView;
  const claim = (
    token: string,
    body: { invoiceId: string; trxId?: string; senderNumber?: string; amountPaisa?: number },
  ) =>
    http(h)
      .post('/billing/claims')
      .set(bearer(token))
      .send({ trxId: trx(), senderNumber: randomPhone(), amountPaisa: 20_000, ...body });
  /** Every claim of `tenantId` with `status` on "Payments to check", page by page. */
  const listed = async (tenantId: string, status = 'PENDING') => {
    const mine: PlatformPaymentClaim[] = [];
    for (let page = 1; ; page++) {
      const body = (
        await p()
          .get(`/platform/payment-claims?status=${status}&page=${page}&pageSize=100`)
          .expect(200)
      ).body as PlatformPaymentClaimPage;
      mine.push(...body.items.filter((c) => c.tenant.id === tenantId));
      if (page * body.pageSize >= body.total) return mine;
    }
  };
  const approve = (id: string, amountPaisa: number) =>
    p().post(`/platform/payment-claims/${id}/approve`).send({ amountPaisa });
  const reject = (id: string, reason: string) =>
    p().post(`/platform/payment-claims/${id}/reject`).send({ reason });
  const invoice = async (id: string) =>
    (await p().get(`/platform/invoices/${id}`).expect(200)).body as PlatformInvoiceDetail;
  const platformLogs = async (id: string, action: string) => {
    const owner = ownerClient();
    try {
      return await owner.platformAuditLog.findMany({
        where: { targetTenantId: id, action },
        orderBy: { createdAt: 'asc' },
      });
    } finally {
      await owner.$disconnect();
    }
  };
  const setBkash = (bkashNumber: string | null) =>
    p().put('/platform/settings/bkash-number').send({ bkashNumber });

  beforeAll(async () => {
    h = await createHarness();
    cookie = await platformAdminCookie(h);
    before = ((await p().get('/platform/settings').expect(200)).body as PlatformSettings)
      .bkashNumber;
    await setBkash(bkash).expect(200);
  });

  afterAll(async () => {
    await setBkash(before).expect(200);
    await h.close();
  });

  it('Jantrik’s bKash number: set by a platform admin in the +880 form, audited; a bad one refused', async () => {
    const local = `0${bkash.slice(4, 8)}-${bkash.slice(8)}`;
    for (const bad of ['12345', '+8801211000000', '']) {
      await setBkash(bad).expect(400);
    }
    const set = (await setBkash(local).expect(200)).body as PlatformSettings;
    expect(set.bkashNumber).toBe(bkash);
    // Only an admin's session: an institute's token or none is refused.
    const t = await institute();
    await platform(h)
      .put('/platform/settings/bkash-number')
      .send({ bkashNumber: null })
      .expect(401);
    await platform(h)
      .put('/platform/settings/bkash-number')
      .set(bearer(t.owner))
      .send({ bkashNumber: null })
      .expect(401);
    const owner = ownerClient();
    try {
      const audits = await owner.platformAuditLog.findMany({
        where: { action: 'SETTINGS_BKASH_NUMBER' },
        orderBy: { createdAt: 'desc' },
        take: 20,
      });
      expect(audits.some((a) => (a.details as { to?: string }).to === bkash)).toBe(true);
    } finally {
      await owner.$disconnect();
    }
  });

  describe('an ACTIVE self-serve institute’s owner', () => {
    let t: Awaited<ReturnType<typeof institute>>;
    let first: BillingClaim;

    beforeAll(async () => {
      t = await institute({ totalPaisa: 50_000 });
    });

    it('GET /billing: Jantrik’s number, the invoice’s reference, no claims yet', async () => {
      const v = await view(t.owner);
      expect(v.bkashNumber).toBe(bkash);
      expect(v.invoices).toEqual([
        expect.objectContaining({
          id: t.invoiceId,
          reference: invoiceReference(t.invoiceId),
          status: 'ISSUED',
          totalPaisa: 50_000,
          paidPaisa: 0,
        }),
      ]);
      expect(v.claims).toEqual([]);
    });

    it('claims: waiting, the TrxID upper-cased and the number in +880 form; on /billing; staff refused', async () => {
      const trxId = trx();
      const res = await claim(t.owner, {
        invoiceId: t.invoiceId,
        trxId: ` ${trxId} `,
        senderNumber: '01711-000001',
        amountPaisa: 20_000,
      }).expect(201);
      first = res.body as BillingClaim;
      expect(first).toEqual({
        id: expect.any(String),
        invoiceId: t.invoiceId,
        trxId: trxId.toUpperCase(),
        senderNumber: '+8801711000001',
        amountPaisa: 20_000,
        status: 'PENDING',
        rejectReason: null,
        createdAt: expect.any(String),
        decidedAt: null,
      });
      expect((await view(t.owner)).claims).toEqual([first]);
      // OWNER only, as /billing.
      await claim(t.admin, { invoiceId: t.invoiceId }).expect(403);
      // In the institute's own log too (read in its context: the log's row-level security).
      let actions: string[] = [];
      await asOwnerRole(t.id, async (tx) => {
        const logs = await tx.auditLog.findMany({
          where: { entity: 'platform_payment_claim', entityId: first.id },
        });
        actions = logs.map((l) => l.action);
      });
      expect(actions).toEqual(['CREATE']);
    });

    it('refuses a second claim on a waiting invoice, a TrxID claimed anywhere, more than is due, another institute’s invoice, a bad body', async () => {
      const waiting = await claim(t.owner, { invoiceId: t.invoiceId }).expect(409);
      expect(waiting.body).toMatchObject({ code: 'CLAIM_WAITING' });
      // The same TrxID from another institute: the same answer whoever holds it.
      const u = await institute();
      const taken = await claim(u.owner, { invoiceId: u.invoiceId, trxId: first.trxId }).expect(
        409,
      );
      expect(taken.body).toMatchObject({ code: 'CLAIM_TRX_TAKEN' });
      const tooMuch = await claim(u.owner, { invoiceId: u.invoiceId, amountPaisa: 50_001 }).expect(
        422,
      );
      expect(tooMuch.body).toMatchObject({ code: 'CLAIM_BAD_AMOUNT' });
      // Row-level security hides another institute's invoice.
      await claim(u.owner, { invoiceId: t.invoiceId }).expect(404);
      for (const bad of [
        { invoiceId: 'nope' },
        { invoiceId: u.invoiceId, trxId: 'ABC' },
        { invoiceId: u.invoiceId, senderNumber: '12345' },
        { invoiceId: u.invoiceId, amountPaisa: 0 },
      ]) {
        await claim(u.owner, bad).expect(400);
      }
    });

    it('"Payments to check": the waiting claim with its invoice and claimant; no session or an institute token refused', async () => {
      await platform(h).get('/platform/payment-claims').expect(401);
      await platform(h).get('/platform/payment-claims').set(bearer(t.owner)).expect(401);
      const [row] = await listed(t.id);
      expect(row).toMatchObject({
        id: first.id,
        tenant: { id: t.id },
        invoice: {
          id: t.invoiceId,
          reference: invoiceReference(t.invoiceId),
          status: 'ISSUED',
          totalPaisa: 50_000,
          paidPaisa: 0,
        },
        amountPaisa: 20_000,
        trxId: first.trxId,
        senderNumber: '+8801711000001',
        status: 'PENDING',
        claimedBy: { name: expect.any(String) },
        decidedAt: null,
        decidedBy: null,
        paymentId: null,
      });
      // No session: approving and rejecting are refused too.
      await platform(h)
        .post(`/platform/payment-claims/${first.id}/approve`)
        .send({ amountPaisa: 1 })
        .expect(401);
      await platform(h)
        .post(`/platform/payment-claims/${first.id}/reject`)
        .set(bearer(t.owner))
        .send({ reason: 'Not found in bKash' })
        .expect(401);
    });

    it('rejects with a reason the owner sees; the TrxID is free again; a decided claim is 409', async () => {
      await reject(first.id, ' ab ').expect(400);
      const done = (await reject(first.id, 'No such payment in our bKash statement').expect(200))
        .body as PlatformPaymentClaimDecision;
      expect(done).toEqual({ id: first.id, status: 'REJECTED', paymentId: null });
      expect((await reject(first.id, 'Again, by mistake').expect(409)).body).toMatchObject({
        code: 'CLAIM_DECIDED',
      });
      expect((await approve(first.id, 20_000).expect(409)).body).toMatchObject({
        code: 'CLAIM_DECIDED',
      });
      const [shown] = (await view(t.owner)).claims;
      expect(shown).toMatchObject({
        id: first.id,
        status: 'REJECTED',
        rejectReason: 'No such payment in our bKash statement',
        decidedAt: expect.any(String),
      });
      expect((await platformLogs(t.id, 'PAYMENT_CLAIM_REJECT')).length).toBe(1);
      expect(await listed(t.id)).toEqual([]);
      // Claimed again with the same TrxID.
      const again = (
        await claim(t.owner, {
          invoiceId: t.invoiceId,
          trxId: first.trxId,
          amountPaisa: 20_000,
        }).expect(201)
      ).body as BillingClaim;
      first = again;
    });

    it('approves: a bKash payment of the confirmed amount, the TrxID its reference, used once by either path', async () => {
      const done = (await approve(first.id, 15_000).expect(200))
        .body as PlatformPaymentClaimDecision;
      expect(done).toEqual({ id: first.id, status: 'APPROVED', paymentId: expect.any(String) });
      const inv = await invoice(t.invoiceId);
      expect(inv).toMatchObject({ status: 'ISSUED', paidPaisa: 15_000 });
      expect(inv.payments).toEqual([
        expect.objectContaining({
          id: done.paymentId,
          amountPaisa: 15_000,
          method: 'BKASH',
          reference: first.trxId,
        }),
      ]);
      expect((await approve(first.id, 15_000).expect(409)).body).toMatchObject({
        code: 'CLAIM_DECIDED',
      });
      const v = await view(t.owner);
      expect(v.invoices[0]).toMatchObject({ paidPaisa: 15_000, status: 'ISSUED' });
      expect(v.claims[0]).toMatchObject({ id: first.id, status: 'APPROVED' });
      expect((await platformLogs(t.id, 'PAYMENT_CLAIM_APPROVE')).length).toBe(1);
      // Its TrxID is taken now: claimed again (any institute), or typed on the payment form.
      const taken = await claim(t.owner, { invoiceId: t.invoiceId, trxId: first.trxId }).expect(
        409,
      );
      expect(taken.body).toMatchObject({ code: 'CLAIM_TRX_TAKEN' });
      const u = await institute();
      const form = await p()
        .post(`/platform/invoices/${u.invoiceId}/payments`)
        .send({
          amountPaisa: 100,
          method: 'BKASH',
          reference: ` ${first.trxId.toLowerCase()}`,
          paidOn: inv.issuedOn,
        })
        .expect(409);
      expect(form.body).toMatchObject({ code: 'BKASH_REFERENCE_USED' });
      // A self-serve institute's bKash payment needs a TrxID as its reference (the security
      // review of b32a06a1): words around one, a placeholder or none are refused.
      for (const reference of [`TRX ${first.trxId} PAID`, 'N/A', undefined]) {
        const shape = await p()
          .post(`/platform/invoices/${u.invoiceId}/payments`)
          .send({ amountPaisa: 100, method: 'BKASH', reference, paidOn: inv.issuedOn })
          .expect(422);
        expect(shape.body, String(reference)).toMatchObject({ code: 'BKASH_REFERENCE_SHAPE' });
      }
    });

    it('more than is left to pay is refused on approval; two approvals at once make one payment', async () => {
      const c = (await claim(t.owner, { invoiceId: t.invoiceId, amountPaisa: 35_000 }).expect(201))
        .body as BillingClaim;
      expect((await approve(c.id, 35_001).expect(422)).body).toMatchObject({ code: 'BAD_AMOUNT' });
      const results = await Promise.all([approve(c.id, 35_000), approve(c.id, 35_000)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const inv = await invoice(t.invoiceId);
      expect(inv).toMatchObject({ status: 'PAID', paidPaisa: 50_000 });
      expect(inv.payments).toHaveLength(2);
      // Paid: no claim on it now.
      const closed = await claim(t.owner, { invoiceId: t.invoiceId }).expect(409);
      expect(closed.body).toMatchObject({ code: 'CLAIM_INVOICE_CLOSED' });
    });
  });

  // SS-5a4.5 (the review of #221, round 2; default, owner to confirm, 31 Dec 2026): an admin's
  // void waits for the owner's bKash claim on the invoice, so a month paid by bKash is never
  // billed again with its claim left waiting.
  it('a void while the owner’s claim waits is 409 HAS_PENDING_CLAIM, in words, and changes nothing; once the claim is rejected the void goes through, and a claim on it is 409 CLAIM_INVOICE_CLOSED', async () => {
    const t = await institute({ totalPaisa: 30_000 });
    const waiting = (
      await claim(t.owner, { invoiceId: t.invoiceId, amountPaisa: 30_000 }).expect(201)
    ).body as BillingClaim;
    const voidIt = () =>
      p().post(`/platform/invoices/${t.invoiceId}/void`).send({ reason: 'issued by mistake' });
    const refused = await voidIt().expect(409);
    expect(refused.body).toMatchObject({
      code: 'HAS_PENDING_CLAIM',
      message:
        'This invoice has a bKash claim waiting. Reject the claim to void the invoice; once a claim is approved, the invoice has a payment and cannot be voided.',
    });
    expect(await invoice(t.invoiceId)).toMatchObject({ status: 'ISSUED', voidReason: null });
    expect(await listed(t.id)).toEqual([expect.objectContaining({ id: waiting.id })]);
    expect(await platformLogs(t.id, 'INVOICE_VOID')).toEqual([]);
    await reject(waiting.id, 'Not on our bKash statement').expect(200);
    const voided = (await voidIt().expect(200)).body as PlatformInvoiceDetail;
    expect(voided).toMatchObject({ status: 'VOID', voidReason: 'issued by mistake' });
    expect(await platformLogs(t.id, 'INVOICE_VOID')).toHaveLength(1);
    const closed = await claim(t.owner, { invoiceId: t.invoiceId }).expect(409);
    expect(closed.body).toMatchObject({ code: 'CLAIM_INVOICE_CLOSED' });
  });

  it('the daily limit: every claim that passes the API’s checks counts; the 11th is 429', async () => {
    const t = await institute();
    await claim(t.owner, { invoiceId: t.invoiceId }).expect(201);
    for (let i = 2; i <= 10; i++) {
      const res = await claim(t.owner, { invoiceId: t.invoiceId }).expect(409);
      expect(res.body).toMatchObject({ code: 'CLAIM_WAITING' });
    }
    const limited = await claim(t.owner, { invoiceId: t.invoiceId }).expect(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('a platform-made institute is refused: 409 CLAIM_CLOSED; /billing shows no number', async () => {
    const t = await institute({ selfServe: false });
    const res = await claim(t.owner, { invoiceId: t.invoiceId }).expect(409);
    expect(res.body).toMatchObject({ code: 'CLAIM_CLOSED' });
    expect((await view(t.owner)).bkashNumber).toBeNull();
  });

  it('while Jantrik’s number is not set: /billing shows none, a claim is 409 CLAIM_NOT_OPEN', async () => {
    const t = await institute();
    await setBkash(null).expect(200);
    try {
      expect((await view(t.owner)).bkashNumber).toBeNull();
      const res = await claim(t.owner, { invoiceId: t.invoiceId }).expect(409);
      expect(res.body).toMatchObject({ code: 'CLAIM_NOT_OPEN' });
    } finally {
      await setBkash(bkash).expect(200);
    }
    await claim(t.owner, { invoiceId: t.invoiceId }).expect(201);
  });

  describe('a lapsed trial: claimed from read-only, approved, lifted', () => {
    let trials: PlatformTrialsService;
    let pkg: PlatformPackage;
    let lapsed: { id: string; owner: string; invoiceId: string; total: number };
    let pending: BillingClaim;

    /** Today in Dhaka as the database counts it (institutes here are in Dhaka). */
    const dbToday = async (): Promise<IsoDate> => {
      const [row] = await h.prisma.$queryRaw<{ d: IsoDate }[]>`
        SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
      return row!.d;
    };
    /** Waits past 00:00 in Dhaka when it is less than a minute away (the database's clock). */
    const awayFromMidnight = async () => {
      const [row] = await h.prisma.$queryRaw<{ s: number }[]>`
        SELECT extract(epoch FROM (date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka')
                                   + interval '1 day') - (now() AT TIME ZONE 'Asia/Dhaka'))::float8 AS s`;
      if (row!.s < 60) await new Promise((r) => setTimeout(r, (row!.s + 1) * 1000));
    };
    const plan = (id: string, trialEndsOn: IsoDate) =>
      p()
        .put(`/platform/institutes/${id}/plan`)
        .send({
          planName: 'Standard',
          pricing: 'PER_STUDENT',
          modulePrices: zeroModulePrices(),
          minimumPaisa: 0,
          cycle: 'MONTHLY',
          dueDays: 10,
          trialEndsOn,
          billingStartsOn: null,
        })
        .expect(200);

    beforeAll(async () => {
      trials = h.app.get(PlatformTrialsService);
      pkg = (
        await p()
          .post('/platform/packages')
          .send({
            nameBn: 'বিকাশ পরীক্ষা',
            nameEn: `bKash ${randomUUID().slice(0, 8)}`,
            modules: ['ATTENDANCE'],
            bands: [{ upToStudents: null, pricePaisa: BAND_PAISA }],
            onSale: true,
          })
          .expect(201)
      ).body as PlatformPackage;
      const t = await createTenant(h, { status: 'TRIAL', modules: ['ATTENDANCE'], bare: true });
      const owner = await addMember(h, t.id, { roles: ['OWNER'] });
      await plan(t.id, addDays(await dbToday(), 5)); // parked
      await markSelfServe(t.id);
      const token = await login(owner.phone);
      await h.redis.del(`rl:billing-claim:${t.id}`);
      // Ended two days ago: the day's run lapses it and makes it read-only.
      await awayFromMidnight();
      await plan(t.id, addDays(await dbToday(), -2));
      expect((await trials.run()).failures).toBe(0);
      // The owner chooses this file's package: its first invoice is issued with the choice.
      for (let attempt = 1; ; attempt++) {
        const v = await view(token);
        const res = await http(h)
          .put('/billing/subscription')
          .set(bearer(token))
          .send(
            billingSubscriptionPayload({
              packageId: pkg.id,
              modules: [],
              version: v.version,
              offerVersion: v.offer?.version ?? '0'.repeat(32),
            }),
          );
        if (res.status === 409 && res.body.code === 'BILLING_CHANGED' && attempt < 3) continue;
        expect(res.status).toBe(200);
        break;
      }
      const v = await view(token);
      expect(v).toMatchObject({ state: 'waiting', status: 'ARCHIVED' });
      const [first] = v.invoices;
      lapsed = { id: t.id, owner: token, invoiceId: first!.id, total: first!.totalPaisa };
    });

    afterAll(async () => {
      // Off sale again for the other test files (a package is never deleted).
      const list = (await p().get('/platform/packages').expect(200)).body as PlatformPackage[];
      const mine = list.find((x) => x.id === pkg.id)!;
      await p()
        .put(`/platform/packages/${mine.id}`)
        .send({
          nameBn: mine.nameBn,
          nameEn: mine.nameEn,
          modules: mine.modules,
          bands: mine.bands,
          onSale: false,
          updatedAt: mine.updatedAt,
        })
        .expect(200);
    });

    it('the read-only owner may claim (the exemption); every other write is still refused', async () => {
      pending = (
        await claim(lapsed.owner, {
          invoiceId: lapsed.invoiceId,
          amountPaisa: lapsed.total,
        }).expect(201)
      ).body as BillingClaim;
      const other = await http(h)
        .post('/plan/module-requests')
        .set(bearer(lapsed.owner))
        .send({ module: 'FEES' })
        .expect(403);
      expect(other.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
      expect((await view(lapsed.owner)).status).toBe('ARCHIVED');
    });

    it('approved in full: the exit is cancelled by the system (INVOICE_PAID) and the institute is ACTIVE at once', async () => {
      await approve(pending.id, lapsed.total).expect(200);
      const v = await view(lapsed.owner);
      expect(v).toMatchObject({ status: 'ACTIVE', state: 'active' });
      expect(v.invoices[0]).toMatchObject({ status: 'PAID', paidPaisa: lapsed.total });
      const cancelled = await platformLogs(lapsed.id, 'INSTITUTE_EXIT_CANCELLED');
      expect(cancelled.map((r) => [r.actor, (r.details as { cause?: string }).cause])).toEqual([
        ['SYSTEM', 'INVOICE_PAID'],
      ]);
      // Writes are open again: not refused as read-only.
      const write = await http(h)
        .post('/plan/module-requests')
        .set(bearer(lapsed.owner))
        .send({ module: 'FEES' });
      expect(write.body?.code).not.toBe('INSTITUTE_READ_ONLY');
    });

    it('the trial job’s lift finds nothing left to lift; a second run changes nothing', async () => {
      const lifted = await h.app.get(PlatformSystemService).lift();
      expect(lifted.lifted).not.toContain(lapsed.id);
      expect((await trials.run()).failures).toBe(0);
      expect((await view(lapsed.owner)).status).toBe('ACTIVE');
      expect((await platformLogs(lapsed.id, 'INSTITUTE_EXIT_CANCELLED')).length).toBe(1);
    });
  });
});
