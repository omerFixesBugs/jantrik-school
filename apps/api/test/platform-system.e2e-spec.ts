import {
  addMonths,
  zeroModulePrices,
  type PlatformAuditEntry,
  type PlatformInvoiceDetail,
  type PlatformInvoicePage,
} from '@jantrik/shared';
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

    // A second call: this institute's month is invoiced already.
    const second = await system.generateInvoices();
    expect(second.skipped.exists).toBeGreaterThanOrEqual(1);
    expect(await invoices()).toHaveLength(1);

    // Audited as SYSTEM: no admin, no ip, the cause.
    const owner = ownerClient();
    try {
      const logs = await owner.platformAuditLog.findMany({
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
      await owner.$disconnect();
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
});
