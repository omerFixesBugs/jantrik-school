import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addMonths,
  zeroModulePrices,
  type PlatformAuditEntry,
  type PlatformInvoiceDetail,
  type PlatformInvoicePage,
  type PlatformVoidHeld,
} from '@jantrik/shared';
import { Queue } from 'bullmq';
import {
  PlatformInvoicesJob,
  PlatformInvoicesProcessor,
  STUDENT_DAYS_JOB,
} from '../src/platform/platform-invoices-job.js';
import { PlatformSystemService } from '../src/platform/platform-system.js';
import {
  createHarness,
  createStudent,
  createTenant,
  testToday,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Self-serve step 3 (SS-3.3, SS-3.5): the system run through the Nest app, as step 5's monthly
// job will make it. PlatformSystemService runs platform_system_generate_invoices() in its own
// transaction on the platform login, with no platform session and no route: this month in
// Asia/Dhaka, issued today, audited as SYSTEM (cause MONTHLY_INVOICES). The prices are the test's
// own. Other test files may make institutes due meanwhile (CI runs the db tests beside these), so
// the counts are checked for this file's institute, not for every institute in the database.
// Since step 5a (SS-5a.8) a system run bills self-serve institutes only: this one is marked so.

/** YYYY-MM, `delta` months from this month in Asia/Dhaka, as the platform counts months. */
const month = (delta: number) => addMonths(testToday().slice(0, 7), delta);

describe('platform: the system run (self-serve step 3)', () => {
  let h: Harness;
  let cookie: string;
  const p = () => platform(h, cookie);

  beforeAll(async () => {
    h = await createHarness();
    cookie = await platformAdminCookie(h);
  });

  afterAll(async () => {
    await h.close();
  });

  it('creates this month’s invoices with no session, none on a second call, audited as SYSTEM', async () => {
    // The test database is never wiped: only this test's runs are read below, not an earlier
    // month's (the review of #212). A second back, for the clocks of Node and the database.
    const since = Date.now() - 1000;
    const t = await createTenant(h, { status: 'ACTIVE', modules: ['ATTENDANCE'] });
    for (let i = 0; i < 2; i++) await createStudent(h, t.id, `S-${i}`);
    // Self-serve, as step 6's sign-up will mark it (the owner role: no login role may, SS-4a.1).
    const owner = ownerClient();
    try {
      await withTenant(
        owner,
        t.id,
        (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`,
      );
    } finally {
      await owner.$disconnect();
    }
    await p()
      .put(`/platform/institutes/${t.id}/plan`)
      .send({
        planName: 'Standard',
        pricing: 'PER_STUDENT',
        modulePrices: { ...zeroModulePrices(), CORE: 1000, ATTENDANCE: 500 },
        minimumPaisa: 0,
        cycle: 'MONTHLY',
        dueDays: 10,
        trialEndsOn: null,
        // Billed from this month only: the system run needs no earlier month, and a past month's
        // run another test file commits meanwhile (CI runs the db tests beside these) cannot
        // bill this institute between this save and the exact reads below (review round 2).
        billingStartsOn: `${month(0)}-01`,
      })
      .expect(200);
    const invoices = async () =>
      (
        (await p().get(`/platform/invoices?tenantId=${t.id}`).expect(200))
          .body as PlatformInvoicePage
      ).items;

    const system = h.app.get(PlatformSystemService);
    const first = await system.generateInvoices();
    expect(first.created).toBeGreaterThanOrEqual(1);
    const [inv, ...more] = await invoices();
    expect(more).toEqual([]);
    expect(inv).toMatchObject({
      periodStart: `${month(0)}-01`,
      issuedOn: testToday(),
      status: 'ISSUED',
      totalPaisa: 2 * 1500,
    });
    const detail = (await p().get(`/platform/invoices/${inv!.id}`).expect(200))
      .body as PlatformInvoiceDetail;
    expect(detail.lines.map((l) => [l.kind, l.module, l.activeStudents, l.amountPaisa])).toEqual([
      ['MODULE', 'CORE', 2, 2000],
      ['MODULE', 'ATTENDANCE', 2, 1000],
    ]);
    // Self-serve (step 5a-2, SS-5a2.7): its per-student lines bill the average daily count (no
    // day recorded here: the students active now).
    expect(detail.averageStudents).toBe(true);

    // A second call: this institute's month is invoiced already.
    const second = await system.generateInvoices();
    expect(second.skipped.exists).toBeGreaterThanOrEqual(1);
    expect(await invoices()).toHaveLength(1);

    // Audited as SYSTEM: no admin, no ip, the cause.
    const reader = ownerClient();
    try {
      const logs = await reader.platformAuditLog.findMany({
        where: { targetTenantId: t.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(logs.map((l) => [l.action, l.actor])).toEqual([
        ['INSTITUTE_PLAN', 'ADMIN'],
        ['INVOICE_ISSUE', 'SYSTEM'],
      ]);
      expect(logs[1]).toMatchObject({
        adminId: null,
        ip: null,
        details: expect.objectContaining({ cause: 'MONTHLY_INVOICES', totalPaisa: 3000 }),
      });
    } finally {
      await reader.$disconnect();
    }
    // The platform's audit page shows this test's runs as SYSTEM: no admin, no ip, the cause.
    const audit = (await p().get('/platform/audit?limit=200').expect(200))
      .body as PlatformAuditEntry[];
    const runs = audit.filter(
      (e) =>
        e.action === 'INVOICES_GENERATE' &&
        e.actor === 'SYSTEM' &&
        Date.parse(e.createdAt) >= since,
    );
    expect(runs.length).toBeGreaterThanOrEqual(1);
    for (const run of runs) {
      expect(run).toMatchObject({ adminName: null, ip: null });
      expect(run.details).toMatchObject({ month: `${month(0)}-01`, cause: 'MONTHLY_INVOICES' });
    }
  });

  // Self-serve step 5a (SS-5a.9): the institutes a void holds off the latest monthly system run,
  // by name, for the platform's billing page.
  it('lists the institutes a void held off the latest system run', async () => {
    const t = await createTenant(h, { status: 'ACTIVE' });
    await createStudent(h, t.id, 'S-0');
    const owner = ownerClient();
    try {
      await withTenant(
        owner,
        t.id,
        (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`,
      );
    } finally {
      await owner.$disconnect();
    }
    await p()
      .put(`/platform/institutes/${t.id}/plan`)
      .send({
        planName: 'Standard',
        pricing: 'PER_STUDENT',
        modulePrices: { ...zeroModulePrices(), CORE: 1000 },
        minimumPaisa: 0,
        cycle: 'MONTHLY',
        dueDays: 10,
        trialEndsOn: null,
        billingStartsOn: `${month(0)}-01`,
      })
      .expect(200);
    const system = h.app.get(PlatformSystemService);
    await system.generateInvoices();
    const [inv] = (
      (await p().get(`/platform/invoices?tenantId=${t.id}`).expect(200)).body as PlatformInvoicePage
    ).items;
    await p()
      .post(`/platform/invoices/${inv!.id}/void`)
      .send({ reason: 'Wrong student count' })
      .expect(200);
    expect((await system.generateInvoices()).skipped.voided).toBeGreaterThanOrEqual(1);

    const held = (await p().get('/platform/invoices/void-held').expect(200))
      .body as PlatformVoidHeld;
    expect(held.month).toBe(`${month(0)}-01`);
    expect(held.runAt).not.toBeNull();
    expect(held.institutes).toContainEqual({ id: t.id, name: 'Test Institute', slug: t.slug });
    // A platform session only.
    await platform(h).get('/platform/invoices/void-held').expect(401);
  });

  // Self-serve 5a-2 (SS-5a2.2; the third security scan of 30 Dec 2026): an hour's tick adds one
  // sample at a random moment, and BullMQ itself keeps one per hour by its id (which it takes: no
  // ':'). On a queue of the test's own, which no worker reads, so no sample runs here.
  it('an hour’s tick adds one delayed sample to a real queue, and a second tick that hour none', async () => {
    const queue = new Queue(`student-days-check-${randomUUID()}`, {
      connection: { url: process.env['REDIS_URL']! },
      prefix: 'jantrik-test-check',
    });
    try {
      const processor = new PlatformInvoicesProcessor(queue, h.app.get(PlatformInvoicesJob));
      await processor.sampleLater(new Date('2027-01-15T04:00:00.000Z'));
      await processor.sampleLater(new Date('2027-01-15T04:20:00.000Z'));
      const jobs = await queue.getJobs(['delayed', 'waiting']);
      expect(jobs.map((j) => [j.id, j.name])).toEqual([
        ['student-days-2027-01-15-10', STUDENT_DAYS_JOB],
      ]);
      expect(jobs[0]!.opts.delay).toBeLessThan(55 * 60_000);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});
