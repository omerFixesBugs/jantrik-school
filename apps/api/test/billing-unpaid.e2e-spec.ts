import { randomInt, randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  billingSubscriptionPayload,
  invoiceReference,
  invoiceSmsText,
  type BillingClaim,
  type BillingNotice,
  type BillingView,
  type IsoDate,
  type PlatformInstituteExit,
  type PlatformInstitutePage,
  type PlatformInvoiceDetail,
  type PlatformInvoicePage,
  type PlatformSettings,
} from '@jantrik/shared';
import type { Job } from 'bullmq';
import { EXITS_OPEN_KEY } from '../src/exits/exit-queues.js';
import {
  PlatformTrialsProcessor,
  PlatformTrialsService,
  TRIAL_DAILY_JOB,
} from '../src/platform/platform-trials.js';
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

// Self-serve step 5c (docs/plans/self-serve-saas.md → "Part 4 as built: the unpaid grace and the
// invoice SMS (5c)"): through the Nest app, the daily job's unpaid lapse (SS-5c.1 to SS-5c.5) and
// its lift by the payment form and by a claim's approval (SS-5c.6), the read-only exemption for
// claims (SS-5c.8), /billing's `unpaid` state and read-only dates (SS-5c.11), and the invoice SMS
// to the fake provider (SS-5c.9, SS-5c.10). The database's own tests (unpaid-grace.test.ts) hold
// every rule and date; these hold the routes, the job's wiring and the texts.
//
// The real clock: the database counts the institute's day (Dhaka here), and the runs keep away
// from 00:00 in Dhaka. Only this file's institutes are checked. Each is written ACTIVE with its
// invoice in place (the owner role writes them as the billing writes one: no plan, so no run bills
// them), and every invoice left open is voided at the end, so no later run lapses or reminds them.

describe('self-serve step 5c: the unpaid grace and the invoice SMS', () => {
  let h: Harness;
  let cookie: string;
  let trials: PlatformTrialsService;
  let before: string | null;
  /** This file's own bKash number (a random 01[3-9] mobile), set for the claims. */
  const bkash = `+8801${randomInt(3, 10)}${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
  /** Every invoice written here, voided at the end if still open. */
  const written: string[] = [];
  const p = () => platform(h, cookie);

  const asOwnerRole = async (id: string, sql: Parameters<typeof withTenant>[2]) => {
    const owner = ownerClient();
    try {
      await withTenant(owner, id, sql);
    } finally {
      await owner.$disconnect();
    }
  };
  /** Today in Dhaka as the database counts it. */
  const dbToday = async (): Promise<IsoDate> => {
    const [row] = await h.prisma.$queryRaw<{ d: IsoDate }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
    return row!.d;
  };
  /** Waits past 00:00 in Dhaka when it is less than two minutes away (the database's clock). */
  const awayFromMidnight = async () => {
    const [row] = await h.prisma.$queryRaw<{ s: number }[]>`
      SELECT extract(epoch FROM (date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka')
                                 + interval '1 day') - (now() AT TIME ZONE 'Asia/Dhaka'))::float8 AS s`;
    if (row!.s < 120) await new Promise((r) => setTimeout(r, (row!.s + 1) * 1000));
  };
  const login = async (phone: string) => {
    await h.redis.del(`rl:otp-phone-cooldown:${phone}`, `rl:otp-phone-15m:${phone}`);
    return (await otpLogin(h, phone)).accessToken;
  };
  /**
   * An ISSUED invoice of `total`, issued and due on the days given, as the billing writes one, on
   * its issue day (or now, if `written: 'now'`: a back-dated invoice, whose grace counts from
   * today; the review of #220, round 1, S2).
   */
  const invoiceFor = async (
    id: string,
    o: { issuedOn: IsoDate; dueOn: IsoDate; totalPaisa: number; written?: 'now' },
  ): Promise<string> => {
    let invoiceId = '';
    const writtenNow = o.written === 'now';
    await asOwnerRole(id, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO platform_invoices (id, tenant_id, period_start, period_end, cycle, issued_on,
                                       due_on, total_paisa, created_at)
        SELECT gen_random_uuid(), ${id}::uuid, date_trunc('month', d)::date,
               (date_trunc('month', d) + interval '1 month - 1 day')::date, 'MONTHLY', d,
               ${o.dueOn}::date, ${o.totalPaisa},
               CASE WHEN ${writtenNow}::boolean THEN now()
                    ELSE least((d + time '09:00') AT TIME ZONE 'Asia/Dhaka', now()) END
        FROM (SELECT ${o.issuedOn}::date AS d) x
        RETURNING id::text`;
      invoiceId = row!.id;
    });
    written.push(invoiceId);
    return invoiceId;
  };
  /** A self-serve ACTIVE institute with an owner (and more owners or an admin if asked). */
  const institute = async (o: { owners?: number; admin?: boolean; selfServe?: boolean } = {}) => {
    const t = await createTenant(h, { modules: ['ATTENDANCE'], bare: true });
    const owners: string[] = [];
    for (let i = 0; i < (o.owners ?? 1); i++) {
      owners.push((await addMember(h, t.id, { roles: ['OWNER'] })).phone);
    }
    const admin = o.admin ? (await addMember(h, t.id, { roles: ['ADMIN'] })).phone : null;
    if (o.selfServe !== false) {
      await asOwnerRole(
        t.id,
        (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`,
      );
    }
    await h.redis.del(`rl:billing-claim:${t.id}`);
    return { id: t.id, slug: t.slug, owners, admin };
  };
  const view = async (token: string) =>
    (await http(h).get('/billing').set(bearer(token)).expect(200)).body as BillingView;
  const notice = async (token: string) =>
    (await http(h).get('/me/billing-notice').set(bearer(token)).expect(200)).body as BillingNotice;
  const claim = (token: string, invoiceId: string, amountPaisa: number) =>
    http(h)
      .post('/billing/claims')
      .set(bearer(token))
      .send({
        invoiceId,
        trxId: randomUUID().replace(/-/g, '').slice(0, 10),
        senderNumber: randomPhone(),
        amountPaisa,
      });
  const exitsOf = async (id: string) =>
    (await p().get(`/platform/institutes/${id}/exits`).expect(200)).body as PlatformInstituteExit[];
  const platformLogs = async (id: string, action: string) => {
    const owner = ownerClient();
    try {
      return (
        await owner.platformAuditLog.findMany({
          where: { targetTenantId: id, action },
          orderBy: { createdAt: 'asc' },
        })
      ).map((r) => [r.actor, (r.details as { cause?: string }).cause]);
    } finally {
      await owner.$disconnect();
    }
  };
  const listed = async (slug: string, selfServe?: string) =>
    (
      (
        await p()
          .get('/platform/institutes')
          .query({ search: slug, ...(selfServe ? { selfServe } : {}) })
          .expect(200)
      ).body as PlatformInstitutePage
    ).items;
  const setBkash = (bkashNumber: string | null) =>
    p().put('/platform/settings/bkash-number').send({ bkashNumber });

  beforeAll(async () => {
    h = await createHarness();
    cookie = await platformAdminCookie(h);
    trials = h.app.get(PlatformTrialsService);
    before = ((await p().get('/platform/settings').expect(200)).body as PlatformSettings)
      .bkashNumber;
    await setBkash(bkash).expect(200);
  });

  afterAll(async () => {
    // Nothing left open for a later run to lapse or remind: voided, or (partly paid) paid.
    for (const id of written) {
      const inv = (await p().get(`/platform/invoices/${id}`).expect(200))
        .body as PlatformInvoiceDetail;
      if (inv.status !== 'ISSUED') continue;
      if (inv.paidPaisa > 0) {
        await p()
          .post(`/platform/invoices/${id}/payments`)
          .send({
            amountPaisa: inv.totalPaisa - inv.paidPaisa,
            method: 'CASH',
            paidOn: await dbToday(),
          })
          .expect(200);
      } else {
        await p()
          .post(`/platform/invoices/${id}/void`)
          .send({ reason: 'The unpaid grace test is over.' })
          .expect(200);
      }
    }
    await setBkash(before).expect(200);
    await h.close();
  });

  describe('lapsed by the daily job, lifted by the payment form', () => {
    let t: Awaited<ReturnType<typeof institute>>;
    let token: string;
    let invoiceId: string;
    let today: IsoDate;

    beforeAll(async () => {
      t = await institute();
      token = await login(t.owners[0]!);
      await awayFromMidnight();
      today = await dbToday();
      // Due 15 days ago: today is its lapse day.
      invoiceId = await invoiceFor(t.id, {
        issuedOn: addDays(today, -25),
        dueOn: addDays(today, -15),
        totalPaisa: 50_000,
      });
    });

    it('records an UNPAID exit as the system: read-only from tomorrow, 60 days to export, listed for the sweep', async () => {
      const run = await trials.run();
      expect(run.failures).toBe(0);
      expect(run.unpaid).toBeGreaterThanOrEqual(1);
      expect(await dbToday()).toBe(today);
      const [exit, ...more] = await exitsOf(t.id);
      expect(more).toEqual([]);
      expect(exit).toMatchObject({
        kind: 'UNPAID',
        requestedBy: null,
        reason: `Invoice ${invoiceReference(invoiceId)}, due on ${addDays(today, -15)}, was not paid in time.`,
        accessEndsOn: addDays(today, 1),
        exportUntil: addDays(today, 61),
        deleteAfter: addDays(today, 61),
        archivedAt: null,
        cancelledAt: null,
      });
      expect(await platformLogs(t.id, 'INSTITUTE_EXIT_RECORDED')).toEqual([
        ['SYSTEM', 'INVOICE_UNPAID'],
      ]);
      // Listed for the 00:05 sweep, which makes it read-only tomorrow.
      expect(await h.redis.zscore(EXITS_OPEN_KEY, t.id.toLowerCase())).not.toBeNull();
      // The platform's list: the new filter, and the open exit's kind for the badge.
      const [row] = await listed(t.slug, 'UNPAID');
      expect(row).toMatchObject({ id: t.id, openExit: { kind: 'UNPAID' } });
      expect(await listed(t.slug, 'LAPSED')).toEqual([]);
      // The owner's /billing: the unpaid state and the day read-only starts.
      const v = await view(token);
      expect(v).toMatchObject({
        state: 'unpaid',
        status: 'ACTIVE',
        readOnlyFrom: addDays(today, 1),
      });
      expect(v.invoices[0]).toMatchObject({ id: invoiceId, status: 'ISSUED', readOnlyFrom: null });
      // A second run records nothing more.
      expect((await trials.run()).failures).toBe(0);
      expect(await exitsOf(t.id)).toHaveLength(1);
    });

    it('the payment form lifts it at once: the exit cancelled by the system (INVOICE_PAID)', async () => {
      await p()
        .post(`/platform/invoices/${invoiceId}/payments`)
        .send({ amountPaisa: 50_000, method: 'CASH', paidOn: today })
        .expect(200);
      const [exit] = await exitsOf(t.id);
      expect(exit!.cancelledAt).not.toBeNull();
      expect(exit!.cancelledBy).toBeNull();
      expect(await platformLogs(t.id, 'INSTITUTE_EXIT_CANCELLED')).toEqual([
        ['SYSTEM', 'INVOICE_PAID'],
      ]);
      const v = await view(token);
      expect(v).toMatchObject({ state: 'active', status: 'ACTIVE', readOnlyFrom: null });
      expect(await listed(t.slug, 'UNPAID')).toEqual([]);
    });
  });

  describe('read-only after an unpaid lapse: the owner reads and claims, nothing else', () => {
    let t: Awaited<ReturnType<typeof institute>>;
    let token: string;
    let invoiceId: string;
    let today: IsoDate;
    let pending: BillingClaim;

    beforeAll(async () => {
      t = await institute({ admin: true });
      token = await login(t.owners[0]!);
      await awayFromMidnight();
      today = await dbToday();
      invoiceId = await invoiceFor(t.id, {
        issuedOn: addDays(today, -26),
        dueOn: addDays(today, -16),
        totalPaisa: 70_000,
      });
      // Yesterday's run lapsed it (its lapse day), as the database's function at that moment:
      // its access ended today.
      const owner = ownerClient();
      try {
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
          await tx.$queryRaw`
            SELECT public.billing_unpaid_lapse(now() - interval '1 day', ${t.id}::uuid)::text AS v`;
        });
      } finally {
        await owner.$disconnect();
      }
    });

    it('the day’s job moves it to read-only (its access ended today)', async () => {
      const run = await trials.run();
      expect(run.failures).toBe(0);
      expect(run.redriven).toBeGreaterThanOrEqual(1);
      expect(run.readOnly).toBeGreaterThanOrEqual(1);
      const [exit] = await exitsOf(t.id);
      expect(exit).toMatchObject({ kind: 'UNPAID', accessEndsOn: today });
      expect(exit!.archivedAt).not.toBeNull();
    });

    it('GET /billing shows the unpaid state; a claim is allowed; the plan and every other write are refused', async () => {
      const v = await view(token);
      expect(v).toMatchObject({ state: 'unpaid', status: 'ARCHIVED', readOnlyFrom: today });
      const plan = await http(h)
        .put('/billing/subscription')
        .set(bearer(token))
        .send(
          billingSubscriptionPayload({
            packageId: null,
            modules: [],
            version: v.version,
            offerVersion: '0'.repeat(32),
          }),
        )
        .expect(403);
      expect(plan.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
      const other = await http(h)
        .post('/plan/module-requests')
        .set(bearer(token))
        .send({ module: 'FEES' })
        .expect(403);
      expect(other.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
      pending = (await claim(token, invoiceId, 70_000).expect(201)).body as BillingClaim;
      expect(pending).toMatchObject({ invoiceId, status: 'PENDING' });
    });

    it('approved in full: lifted at once, ACTIVE, writes open again', async () => {
      await p()
        .post(`/platform/payment-claims/${pending.id}/approve`)
        .send({ amountPaisa: 70_000 })
        .expect(200);
      const v = await view(token);
      expect(v).toMatchObject({ state: 'active', status: 'ACTIVE' });
      expect(await platformLogs(t.id, 'INSTITUTE_EXIT_CANCELLED')).toEqual([
        ['SYSTEM', 'INVOICE_PAID'],
      ]);
      const write = await http(h)
        .post('/plan/module-requests')
        .set(bearer(token))
        .send({ module: 'FEES' });
      expect(write.body?.code).not.toBe('INSTITUTE_READ_ONLY');
    });
  });

  describe('the invoice SMS', () => {
    let today: IsoDate;
    /** Issued today, due in 10 days: its issue-day SMS (bn, two owners and an admin). */
    let issued: Awaited<ReturnType<typeof institute>> & { invoiceId: string; token: string };
    /** Due 7 days ago, partly paid: the last SMS (en), with the day read-only starts. */
    let overdue: Awaited<ReturnType<typeof institute>> & { invoiceId: string; token: string };
    /** A platform-made institute's invoice, and a self-serve one with a claim waiting: none. */
    let made: Awaited<ReturnType<typeof institute>>;
    let waiting: Awaited<ReturnType<typeof institute>> & { invoiceId: string; token: string };
    /** What each phone had before the runs (sign-in codes). */
    const seen = new Map<string, number>();
    const since = (phone: string) => h.sms.sentTo(phone).slice(seen.get(phone) ?? 0);

    beforeAll(async () => {
      await awayFromMidnight();
      today = await dbToday();
      const a = await institute({ owners: 2, admin: true });
      issued = {
        ...a,
        invoiceId: await invoiceFor(a.id, {
          issuedOn: today,
          dueOn: addDays(today, 10),
          totalPaisa: 50_000,
        }),
        token: await login(a.owners[0]!),
      };
      const b = await institute();
      await asOwnerRole(
        b.id,
        (tx) => tx.$executeRaw`UPDATE tenants SET default_locale = 'en' WHERE id = ${b.id}::uuid`,
      );
      const bInvoice = await invoiceFor(b.id, {
        issuedOn: addDays(today, -17),
        dueOn: addDays(today, -7),
        totalPaisa: 80_000,
      });
      overdue = { ...b, invoiceId: bInvoice, token: await login(b.owners[0]!) };
      await p()
        .post(`/platform/invoices/${bInvoice}/payments`)
        .send({ amountPaisa: 30_000, method: 'CASH', paidOn: today })
        .expect(200);
      made = await institute({ selfServe: false });
      await invoiceFor(made.id, { issuedOn: today, dueOn: addDays(today, 10), totalPaisa: 50_000 });
      const c = await institute();
      const cInvoice = await invoiceFor(c.id, {
        issuedOn: addDays(today, -11),
        dueOn: addDays(today, -1),
        totalPaisa: 40_000,
      });
      waiting = { ...c, invoiceId: cInvoice, token: await login(c.owners[0]!) };
      await claim(waiting.token, cInvoice, 40_000).expect(201);
      for (const x of [issued, overdue, made, waiting]) {
        for (const phone of [...x.owners, ...(x.admin ? [x.admin] : [])]) {
          seen.set(phone, h.sms.sentTo(phone).length);
        }
      }
    });

    it('/billing shows each open invoice’s read-only day, later with a claim waiting', async () => {
      const [o] = (await view(overdue.token)).invoices;
      expect(o).toMatchObject({
        id: overdue.invoiceId,
        readOnlyFrom: addDays(today, 9),
        readOnlyDelayed: false,
      });
      const [w] = (await view(waiting.token)).invoices;
      expect(w).toMatchObject({
        id: waiting.invoiceId,
        readOnlyFrom: addDays(today, 18),
        readOnlyDelayed: true,
      });
      // Not past its due date yet: no day (the database decides it, as it counts the grace).
      const [i] = (await view(issued.token)).invoices;
      expect(i).toMatchObject({ id: issued.invoiceId, readOnlyFrom: null, readOnlyDelayed: false });
    });

    it('one SMS to each active owner, with what is left to pay, the due date and the reference, once', async () => {
      await awayFromMidnight();
      expect(await dbToday()).toBe(today);
      const first = await trials.run();
      const second = await trials.run();
      await h.app.get(PlatformTrialsProcessor).process({ name: TRIAL_DAILY_JOB } as Job);
      expect(await dbToday()).toBe(today);
      expect(first.failures).toBe(0);
      expect(first.invoiceReminded).toBeGreaterThanOrEqual(2);
      expect(second).toMatchObject({ failures: 0, invoiceReminded: 0 });

      const bn = invoiceSmsText({
        locale: 'bn',
        kind: 'ISSUE',
        duePaisa: 50_000,
        dueOn: addDays(today, 10),
        reference: invoiceReference(issued.invoiceId),
        readOnlyOn: addDays(today, 26),
        name: 'Test Institute',
      });
      const en = invoiceSmsText({
        locale: 'en',
        kind: 'OVERDUE',
        duePaisa: 50_000,
        dueOn: addDays(today, -7),
        reference: invoiceReference(overdue.invoiceId),
        readOnlyOn: addDays(today, 9),
        name: 'Test Institute',
      });
      expect(en).toContain(invoiceReference(overdue.invoiceId));
      for (const phone of issued.owners) {
        await vi.waitFor(() => expect(since(phone)).toEqual([bn]), { timeout: 10_000 });
      }
      await vi.waitFor(() => expect(since(overdue.owners[0]!)).toEqual([en]), { timeout: 10_000 });
      // Nothing more arrives; nothing for an admin, a platform-made institute, or a claim waiting.
      await new Promise((r) => setTimeout(r, 500));
      for (const phone of issued.owners) expect(since(phone)).toHaveLength(1);
      expect(since(issued.admin!)).toEqual([]);
      expect(since(made.owners[0]!)).toEqual([]);
      expect(since(waiting.owners[0]!)).toEqual([]);
      // Logged as Jantrik's own SMS (not the institute's), with their purpose.
      const owner = ownerClient();
      try {
        const logs = await owner.platformSmsLog.findMany({
          where: {
            phone: { in: [...issued.owners, overdue.owners[0]!] },
            purpose: 'INVOICE_REMINDER',
          },
          select: { phone: true, status: true },
        });
        expect(logs.map((l) => l.status).sort()).toEqual(['SENT', 'SENT', 'SENT']);
      } finally {
        await owner.$disconnect();
      }
    });
  });

  // The review of #220, round 1 (S2, N1): /billing's read-only day is the institute's (the earliest
  // lapse day of its open invoices, + 1), under every invoice past its due date; a back-dated
  // invoice counts its grace from the day it was written. Last in the file: no later run sees them.
  describe('the read-only day on /billing is the institute’s; a back-dated invoice’s grace', () => {
    it('two open invoices past their due dates show the older one’s day; one written today with old dates shows none', async () => {
      await awayFromMidnight();
      const today = await dbToday();
      const two = await institute();
      // A month apart (one invoice a month): the older given 35 days to pay.
      const older = await invoiceFor(two.id, {
        issuedOn: addDays(today, -45),
        dueOn: addDays(today, -10),
        totalPaisa: 50_000,
      });
      const newer = await invoiceFor(two.id, {
        issuedOn: addDays(today, -12),
        dueOn: addDays(today, -2),
        totalPaisa: 50_000,
      });
      const back = await institute();
      const backInvoice = await invoiceFor(back.id, {
        issuedOn: addDays(today, -40),
        dueOn: addDays(today, -30),
        totalPaisa: 50_000,
        written: 'now',
      });
      const twoToken = await login(two.owners[0]!);
      const shown = (await view(twoToken)).invoices;
      expect(shown.map((i) => [i.id, i.dueOn, i.readOnlyFrom, i.readOnlyDelayed]).sort()).toEqual(
        [
          [older, addDays(today, -10), addDays(today, 6), false],
          [newer, addDays(today, -2), addDays(today, 6), false],
        ].sort(),
      );
      const backToken = await login(back.owners[0]!);
      const [b] = (await view(backToken)).invoices;
      // The review of #220, round 2, N-b (default, owner to confirm): the owner sees the due day
      // the grace counts from (as the SMS gives it), the platform the printed one and that day.
      expect(b).toMatchObject({ id: backInvoice, dueOn: addDays(today, 10), readOnlyFrom: null });
      expect(await notice(backToken)).toEqual({ overdue: null });
      expect(await notice(twoToken)).toEqual({
        overdue: { count: 2, duePaisa: 100_000, oldestDueOn: addDays(today, -10) },
      });
      const detail = (await p().get(`/platform/invoices/${backInvoice}`).expect(200))
        .body as PlatformInvoiceDetail;
      expect(detail).toMatchObject({ dueOn: addDays(today, -30), graceDueOn: addDays(today, 10) });
      const page = (await p().get('/platform/invoices').query({ tenantId: back.id }).expect(200))
        .body as PlatformInvoicePage;
      expect(page.items.map((i) => [i.id, i.dueOn, i.graceDueOn])).toEqual([
        [backInvoice, addDays(today, -30), addDays(today, 10)],
      ]);
      const plain = (await p().get(`/platform/invoices/${older}`).expect(200))
        .body as PlatformInvoiceDetail;
      expect(plain).toMatchObject({ dueOn: addDays(today, -10), graceDueOn: null });
      // A platform-made institute's: the printed days everywhere (5c is for self-serve only).
      const made = await institute({ selfServe: false });
      const madeInvoice = await invoiceFor(made.id, {
        issuedOn: addDays(today, -40),
        dueOn: addDays(today, -30),
        totalPaisa: 50_000,
        written: 'now',
      });
      const madeToken = await login(made.owners[0]!);
      const [m] = (await view(madeToken)).invoices;
      expect(m).toMatchObject({ id: madeInvoice, dueOn: addDays(today, -30) });
      expect(await notice(madeToken)).toEqual({
        overdue: { count: 1, duePaisa: 50_000, oldestDueOn: addDays(today, -30) },
      });
      expect(
        (
          (await p().get(`/platform/invoices/${madeInvoice}`).expect(200))
            .body as PlatformInvoiceDetail
        ).graceDueOn,
      ).toBeNull();
    });

    // The review of #220, round 2, N-c: past its due day means after it, by the institute's day.
    it('due today: not past due, no read-only day; due yesterday: past due, read-only 16 days after it', async () => {
      await awayFromMidnight();
      const today = await dbToday();
      const edge = await institute();
      // A month apart (one invoice a month).
      const yesterday = await invoiceFor(edge.id, {
        issuedOn: addDays(today, -41),
        dueOn: addDays(today, -1),
        totalPaisa: 50_000,
      });
      const dueToday = await invoiceFor(edge.id, {
        issuedOn: addDays(today, -10),
        dueOn: today,
        totalPaisa: 50_000,
      });
      const shown = (await view(await login(edge.owners[0]!))).invoices;
      expect(shown.map((i) => [i.id, i.dueOn, i.readOnlyFrom]).sort()).toEqual(
        [
          [yesterday, addDays(today, -1), addDays(today, 15)],
          [dueToday, today, null],
        ].sort(),
      );
    });
  });
});
