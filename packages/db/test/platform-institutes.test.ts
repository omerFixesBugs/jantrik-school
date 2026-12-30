import { randomUUID } from 'node:crypto';
import { PLATFORM_MODULES, dateToDb, todayIn, zeroModulePrices } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withPlatformSession, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  appClient,
  createStudent,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  randomPhone,
} from './helpers.js';

// Institutes from the platform side (step 8, part 2): the platform functions see metadata and
// counts only (column grants), an institute cannot change its own status, modules or plan, and
// every platform write is audited on both sides. See docs/platform.md.

const DENIED = /permission denied/i;
/** Every module's price (self-serve step 2b): CORE ৳10, ATTENDANCE ৳5, the others 0. */
const PRICES = JSON.stringify({ ...zeroModulePrices(), CORE: 1000, ATTENDANCE: 500 });

describe('platform institute functions', () => {
  let app: PrismaClient;
  let platform: PrismaClient;
  let owner: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  const asPlatform = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    withPlatformSession(platform, session.tokenHash, fn);
  const detail = (tenantId: string) =>
    asPlatform(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: Record<string, unknown> }[]>`
        SELECT platform_get_institute(${tenantId}::uuid) AS v`;
      return row!.v;
    });
  const register = (tenantId: string, opts: { trialEndsOn?: string | null } = {}) =>
    asPlatform(
      (tx) => tx.$executeRaw`SELECT platform_register_institute(${tenantId}::uuid, 'Standard',
        'PER_STUDENT', ${PRICES}::jsonb, 0, 0, NULL, NULL, 'MONTHLY', 0, 10,
        ${opts.trialEndsOn ?? null}::date,
        NULL, NULL, '{"by":"test"}'::jsonb, '127.0.0.1')`,
    );
  const setStatus = (tenantId: string, action: string, reason = 'testing the status') =>
    asPlatform(async (tx) => {
      const [row] = await tx.$queryRaw<{ s: string }[]>`
        SELECT platform_set_institute_status(${tenantId}::uuid, ${action}, ${reason}, '127.0.0.1') AS s`;
      return row!.s;
    });
  const list = (filters: {
    search?: string;
    type?: string;
    status?: string;
    trialEnded?: boolean;
  }) =>
    asPlatform(
      (tx) => tx.$queryRaw<
        {
          id: string;
          name: string;
          status: string;
          owner_name: string | null;
          owner_status: string | null;
          active_students: bigint;
          sms_this_month: bigint;
          total: bigint;
        }[]
      >`SELECT * FROM platform_list_institutes(${filters.search ?? null}, ${filters.type ?? null},
          ${filters.status ?? null}, NULL, ${filters.trialEnded ?? null}::boolean, NULL, 0, 100)`,
    );
  /** The modules platform_set_module switches: the names in its `p_module NOT IN (...)` list. */
  const setModuleAllowList = async () => {
    const [def] = await owner.$queryRaw<{ src: string }[]>`
      SELECT prosrc AS src FROM pg_proc WHERE proname = 'platform_set_module'`;
    const inList = /p_module NOT IN \(([^)]*)\)/.exec(def!.src);
    expect(inList, 'platform_set_module has no p_module NOT IN (...) list').not.toBeNull();
    return [...inList![1]!.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]!);
  };

  beforeAll(async () => {
    app = appClient();
    platform = platformClient();
    owner = ownerClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), platform.$disconnect(), owner.$disconnect()]);
  });

  it('an institute cannot change its own status, modules or plan', async () => {
    const t = await createTenant(app, { status: 'SUSPENDED' });
    await expect(
      withTenant(app, t.id, (tx) =>
        tx.tenant.update({ where: { id: t.id }, data: { status: 'ACTIVE' } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t.id, (tx) => tx.$executeRaw`DELETE FROM tenants WHERE id = ${t.id}::uuid`),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t.id, (tx) =>
        tx.tenantModule.updateMany({ data: { enabled: true }, where: {} }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t.id, (tx) => tx.$executeRaw`DELETE FROM tenant_modules`),
    ).rejects.toThrow(DENIED);
    // Nor add a module row later: only the provisioning insert (no rows yet) may. The policy is
    // checked on the proposed row even when it would conflict.
    await expect(
      withTenant(
        app,
        t.id,
        (tx) => tx.$executeRaw`INSERT INTO tenant_modules (id, tenant_id, module_key, enabled)
          VALUES (gen_random_uuid(), ${t.id}::uuid, 'FEES', true) ON CONFLICT DO NOTHING`,
      ),
    ).rejects.toThrow(/row-level security/i);
    await expect(
      withTenant(app, t.id, (tx) =>
        tx.tenantSubscription.create({ data: { tenantId: t.id, studentLimit: null } }),
      ),
    ).rejects.toThrow(DENIED);
  });

  it('module rows: one provisioning insert, never a later one (even for a module without a row)', async () => {
    const type = await app.instituteType.findFirstOrThrow();
    const id = randomUUID();
    const tenant = (tx: TenantTx) =>
      tx.tenant.create({
        data: { id, slug: `m-${id.slice(0, 8)}`, name: 'Modules', instituteTypeId: type.id },
      });
    // Rows only for CORE, as an institute provisioned before every module got a row.
    await expect(
      withTenant(app, id, async (tx) => {
        await tenant(tx);
        await tx.tenantModule.createMany({ data: [{ tenantId: id, moduleKey: 'CORE' }] });
        // FEES has no row, and still cannot be added.
        await tx.tenantModule.create({ data: { tenantId: id, moduleKey: 'FEES' } });
      }),
    ).rejects.toThrow(/row-level security/i);
    // The first insert of an institute's module rows is the provisioning one, and passes.
    await withTenant(app, id, async (tx) => {
      await tenant(tx);
      await tx.tenantModule.createMany({
        data: [
          { tenantId: id, moduleKey: 'CORE' },
          { tenantId: id, moduleKey: 'FEES', enabled: false },
        ],
      });
    });
  });

  it('an institute reads its own plan and limits, never another one’s', async () => {
    const a = await createTenant(app);
    const b = await createTenant(app);
    await register(a.id);
    await register(b.id);
    const seen = await withTenant(app, a.id, (tx) => tx.tenantSubscription.findMany());
    expect(seen.map((s) => s.tenantId)).toEqual([a.id]);
    await expect(
      withTenant(app, a.id, (tx) =>
        tx.tenantSubscription.updateMany({ data: { studentLimit: 1 } }),
      ),
    ).rejects.toThrow(DENIED);
  });

  it('every new function refuses without a platform session', async () => {
    const id = randomUUID();
    const calls = [
      `SELECT platform_institute_options()`,
      `SELECT * FROM platform_list_institutes(NULL, NULL, NULL, NULL, NULL, NULL, 0, 10)`,
      `SELECT platform_get_institute('${id}')`,
      `SELECT platform_register_institute('${id}', NULL, 'FLAT', '{}', 0, 0, NULL, NULL, 'MONTHLY', 0, 10, NULL, NULL, NULL, NULL, NULL)`,
      `SELECT platform_set_institute_status('${id}', 'SUSPEND', 'a reason', NULL)`,
      `SELECT platform_set_module('${id}', 'FEES', true, NULL)`,
      `SELECT platform_set_limits('${id}', NULL, NULL, NULL)`,
    ];
    for (const sql of calls) {
      await expect(platform.$queryRawUnsafe(sql)).rejects.toThrow(/platform session required/);
    }
  });

  it('the platform functions’ owner can read counting columns only, never names or contents', async () => {
    const [row] = await owner.$queryRaw<{ allowed: string[]; denied: string[] }[]>`
      WITH c(tbl, col) AS (VALUES
        ('students', 'status'), ('students', 'deleted_at'), ('sms_logs', 'segments'),
        ('staff_profiles', 'name'), ('staff_profiles', 'phone'),
        ('students', 'name_bn'), ('students', 'name_en'), ('students', 'father_name_bn'),
        ('students', 'birth_registration_no'), ('students', 'present_address'),
        ('sms_logs', 'phone'), ('sms_logs', 'body'), ('student_imports', 'rows'),
        ('student_imports', 'results'), ('student_imports', 'file_name'),
        ('audit_logs', 'old_values'), ('audit_logs', 'new_values'), ('memberships', 'id'))
      SELECT
        ARRAY(SELECT tbl || '.' || col FROM c
              WHERE has_column_privilege('jantrik_platform', tbl, col, 'SELECT')) AS allowed,
        ARRAY(SELECT t FROM unnest(ARRAY['guardians', 'student_guardians', 'enrolments',
                                         'attendance_records', 'users', 'sessions'])
                        AS t
              WHERE has_any_column_privilege('jantrik_platform', t, 'SELECT')) AS denied`;
    expect(row!.allowed.sort()).toEqual([
      'sms_logs.segments',
      'staff_profiles.name',
      'staff_profiles.phone',
      'students.deleted_at',
      'students.status',
    ]);
    expect(row!.denied).toEqual([]);
  });

  // Phase 2 item 7b (P2-7b.3): the platform now also reads a ticket's metadata, subject and messages,
  // which the institute wrote to Jantrik on purpose, and the trial requests. Nothing else widens:
  // these are the only institute tables it has any right on.
  it('support (7b): reads tickets, their messages and trial requests; no other institute table gains a right', async () => {
    const [row] = await owner.$queryRaw<{ tables: string[]; support: string[] }[]>`
      SELECT
        ARRAY(SELECT c.relname::text FROM pg_class c
              WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
                AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                            AND a.attname = 'tenant_id' AND NOT a.attisdropped)
                AND (has_any_column_privilege('jantrik_platform', c.oid, 'SELECT')
                     OR has_any_column_privilege('jantrik_platform', c.oid, 'INSERT')
                     OR has_any_column_privilege('jantrik_platform', c.oid, 'UPDATE'))
              ORDER BY 1) AS tables,
        ARRAY(SELECT tbl || '.' || col FROM (VALUES
                ('support_tickets', 'subject'), ('support_tickets', 'status'),
                ('support_ticket_messages', 'body'), ('support_ticket_messages', 'author'),
                ('module_trial_requests', 'module_key'), ('module_trial_requests', 'requested_by_id'))
                AS c(tbl, col)
              WHERE has_column_privilege('jantrik_platform', tbl, col, 'SELECT')) AS support`;
    expect(row!.tables).toEqual([
      'attendance_sessions',
      'audit_logs',
      'institute_exports',
      'memberships',
      'module_trial_requests',
      'platform_invoice_lines',
      'platform_invoices',
      // Self-serve step 5b (SS-5b.6): the owners' bKash claims, read by "Payments to check" and
      // decided by its two definers.
      'platform_payment_claims',
      'platform_payments',
      'sms_logs',
      'staff_profiles',
      // The owner's decision of 20 Dec 2026 (7b screenshots): platform_get_support_screenshot reads
      // a screenshot attached to a ticket (one policy on stored_files, SUPPORT_SCREENSHOT files
      // with a support_ticket_screenshots row only: support-screenshots-rls.test.ts).
      'stored_files',
      'student_imports',
      'students',
      'support_ticket_messages',
      'support_ticket_screenshots',
      'support_tickets',
      // Self-serve step 5a (SS-5a.14): the billing ledger and the setting history, written only
      // by the billing definers (generate_invoices, billing_record_setting).
      'tenant_billing_periods',
      'tenant_billing_settings',
      // Self-serve step 5a-3 (SS-5a3.4): a yearly plan's months, written only by the billing
      // helper and the top-up invoice (generate_invoices, billing_top_up_invoice).
      'tenant_billing_year_months',
      // Self-serve step 2b (SS-2b.3): the institute's own prices, written by the plan functions.
      'tenant_module_prices',
      'tenant_modules',
      // Self-serve step 2c (SS-2c.4): the institute's copy of its package's bands, written by the
      // plan functions (tenant-package-bands-rls.test.ts).
      'tenant_package_bands',
      // Self-serve step 5a-2 (SS-5a2.1): each day's active students, inserted only by the daily
      // job (billing_record_student_days inside platform_system_record_student_days) and the
      // trigger on students (billing_students_changed).
      'tenant_student_days',
      'tenant_subscriptions',
    ]);
    expect(row!.support).toHaveLength(6);
    // It closes a request (status) and changes a ticket's status and last message: never what the
    // institute wrote, never a message.
    const [writes] = await owner.$queryRaw<{ granted: string[] }[]>`
      SELECT ARRAY(SELECT tbl || '.' || col FROM (VALUES
          ('support_tickets', 'subject'), ('support_tickets', 'number'),
          ('support_tickets', 'institute_seen_at'), ('support_tickets', 'opened_by_id'),
          ('support_ticket_messages', 'body'), ('module_trial_requests', 'module_key'),
          ('module_trial_requests', 'requested_by_id'), ('module_trial_requests', 'module_off_since'))
          AS c(tbl, col)
        WHERE has_column_privilege('jantrik_platform', tbl, col, 'UPDATE')) AS granted`;
    expect(writes!.granted).toEqual([]);
  });

  it('lists with search (wildcards are literal), filters, the owner and counts', async () => {
    const token = randomUUID().slice(0, 8);
    const plain = await createTenant(app, { name: `AxB ${token}` });
    const odd = await createTenant(app, { name: `A_B 100% ${token}`, status: 'TRIAL' });
    await withTenant(app, odd.id, async (tx) => {
      const user = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Owner Person', NULL)::text AS id`;
      await tx.membership.create({
        data: { tenantId: odd.id, userId: user[0]!.id, role: 'OWNER', status: 'INVITED' },
      });
      await tx.staffProfile.create({
        data: { tenantId: odd.id, userId: user[0]!.id, name: 'Owner Person', phone: randomPhone() },
      });
    });
    const { student } = await createStudent(app, odd.id, 'S-1');
    await createStudent(app, odd.id, 'S-2');
    await withTenant(app, odd.id, async (tx) => {
      await tx.student.update({ where: { id: student.id }, data: { deletedAt: new Date() } });
      await tx.smsLog.create({
        data: {
          tenantId: odd.id,
          phone: randomPhone(),
          purpose: 'ATTENDANCE_ABSENT',
          status: 'SENT',
          segments: 1,
          body: 'x',
          // Today in the institute's timezone, as "this month" is counted (not the UTC date).
          localDate: dateToDb(todayIn('Asia/Dhaka')),
        },
      });
    });
    await register(odd.id, { trialEndsOn: '2020-01-01' });

    const all = await list({ search: token });
    expect(all.map((r) => r.id).sort()).toEqual([plain.id, odd.id].sort());
    expect(Number(all[0]!.total)).toBe(2);
    expect((await list({ search: `A_B` })).map((r) => r.id)).not.toContain(plain.id);
    expect((await list({ search: `100% ${token}` })).map((r) => r.id)).toEqual([odd.id]);

    const [row] = await list({ search: token, status: 'TRIAL' });
    expect(row).toMatchObject({
      id: odd.id,
      owner_name: 'Owner Person',
      owner_status: 'INVITED',
      active_students: 1n,
      sms_this_month: 1n,
    });
    expect((await list({ search: token, trialEnded: true })).map((r) => r.id)).toEqual([odd.id]);
    expect(await list({ search: token, type: 'NO_SUCH_TYPE' })).toEqual([]);
  });

  it('detail: metadata, modules, plan, owners and counts; never a student name', async () => {
    const t = await createTenant(app, { modules: ['ATTENDANCE'] });
    await createStudent(app, t.id, 'S-NAME');
    await register(t.id);
    const d = await detail(t.id);
    expect(d).toMatchObject({
      id: t.id,
      status: 'TRIAL',
      subscription: {
        planName: 'Standard',
        pricing: 'PER_STUDENT',
        modulePrices: { ...zeroModulePrices(), CORE: 1000, ATTENDANCE: 500 },
        minimumPaisa: 0,
      },
      counts: { activeStudents: 1, smsThisMonth: 0 },
    });
    expect(d['modules']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'CORE', enabled: true }),
        expect.objectContaining({ key: 'ATTENDANCE', enabled: true }),
      ]),
    );
    expect(JSON.stringify(d)).not.toContain('Student S-NAME');
    await expect(detail(randomUUID())).rejects.toThrow(/PLATFORM_NOT_FOUND/);
  });

  it('registers once, with a platform audit entry and a price row for every module', async () => {
    const t = await createTenant(app);
    await register(t.id);
    await expect(register(t.id)).rejects.toThrow(/PLATFORM_ALREADY_REGISTERED/);
    const prices = await withTenant(app, t.id, (tx) =>
      tx.tenantModulePrice.findMany({ orderBy: { moduleKey: 'asc' } }),
    );
    expect(Object.fromEntries(prices.map((p) => [p.moduleKey, p.unitPaisa]))).toEqual(
      JSON.parse(PRICES),
    );
    // A missing price is refused, before anything is written.
    const other = await createTenant(app);
    const { HIFZ: _hifz, ...missing } = JSON.parse(PRICES) as Record<string, number>;
    await expect(
      asPlatform(
        (tx) => tx.$executeRaw`SELECT platform_register_institute(${other.id}::uuid, 'Standard',
          'PER_STUDENT', ${JSON.stringify(missing)}::jsonb, 0, 0, NULL, NULL, 'MONTHLY', 0, 10,
          NULL, NULL, NULL, '{}'::jsonb, NULL)`,
      ),
    ).rejects.toThrow(/PLATFORM_BAD_PRICES/);
    const logs = await owner.platformAuditLog.findMany({ where: { targetTenantId: t.id } });
    expect(logs.map((l) => [l.action, l.adminId])).toEqual([['INSTITUTE_CREATE', session.adminId]]);
  });

  it('suspend and reactivate return to the earlier status, audited on both sides', async () => {
    const t = await createTenant(app, { status: 'TRIAL' });
    await expect(setStatus(t.id, 'SUSPEND', 'no')).rejects.toThrow(/PLATFORM_REASON_REQUIRED/);
    expect(await setStatus(t.id, 'SUSPEND', 'unpaid invoice')).toBe('SUSPENDED');
    await expect(setStatus(t.id, 'SUSPEND')).rejects.toThrow(/PLATFORM_BAD_STATUS/);
    expect(await detail(t.id)).toMatchObject({ status: 'SUSPENDED', suspendedFrom: 'TRIAL' });
    expect(await setStatus(t.id, 'REACTIVATE', 'paid')).toBe('TRIAL');
    expect(await detail(t.id)).toMatchObject({ status: 'TRIAL', suspendedFrom: null });
    await expect(setStatus(t.id, 'REACTIVATE')).rejects.toThrow(/PLATFORM_BAD_STATUS/);

    const platformLogs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(platformLogs.map((l) => l.action)).toEqual([
      'INSTITUTE_SUSPEND',
      'INSTITUTE_REACTIVATE',
    ]);
    const own = await withTenant(app, t.id, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'tenant' }, orderBy: { createdAt: 'asc' } }),
    );
    expect(own.map((l) => [l.actorUserId, l.newValues])).toEqual([
      [
        null,
        expect.objectContaining({
          status: 'SUSPENDED',
          via: 'platform',
          reason: 'unpaid invoice',
          platformAdminId: session.adminId,
        }),
      ],
      [null, expect.objectContaining({ status: 'TRIAL', via: 'platform' })],
    ]);
  });

  it('modules: CORE stays on; a change is audited, a repeat is a no-op', async () => {
    const t = await createTenant(app);
    const setModule = (module: string, enabled: boolean) =>
      asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
          SELECT platform_set_module(${t.id}::uuid, ${module}, ${enabled}, NULL) AS changed`;
        return row!.changed;
      });
    await expect(setModule('CORE', false)).rejects.toThrow(/PLATFORM_CORE_REQUIRED/);
    await expect(setModule('NOPE', true)).rejects.toThrow(/PLATFORM_BAD_MODULE/);
    expect(await setModule('FEES', true)).toBe(true);
    expect(await setModule('FEES', true)).toBe(false);
    expect(await setModule('FEES', false)).toBe(true);
    const modules = await withTenant(app, t.id, (tx) =>
      tx.tenantModule.findMany({ where: { moduleKey: 'FEES' } }),
    );
    expect(modules).toEqual([expect.objectContaining({ enabled: false, enabledAt: null })]);
    const logs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => l.action)).toEqual(['INSTITUTE_MODULE_ON', 'INSTITUTE_MODULE_OFF']);
  });

  it('HIFZ (madrasa pack 1b): switched on for an institute made before it, which has no row', async () => {
    const t = await createTenant(app);
    // An institute provisioned before HIFZ existed has no HIFZ row (no backfill): remove the row
    // provisioning now writes, as the owner role in the institute's context.
    await withTenant(owner, t.id, (tx) =>
      tx.tenantModule.deleteMany({ where: { moduleKey: 'HIFZ' } }),
    );
    const setModule = (enabled: boolean) =>
      asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
          SELECT platform_set_module(${t.id}::uuid, 'HIFZ', ${enabled}, NULL) AS changed`;
        return row!.changed;
      });
    // Off is already the state of a missing row: nothing to do, nothing audited.
    expect(await setModule(false)).toBe(false);
    expect(await setModule(true)).toBe(true);
    const rows = await withTenant(app, t.id, (tx) =>
      tx.tenantModule.findMany({ where: { moduleKey: 'HIFZ' } }),
    );
    expect(rows).toEqual([expect.objectContaining({ enabled: true, enabledAt: expect.any(Date) })]);
    expect(await setModule(false)).toBe(true);
    const logs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => [l.action, l.entityId])).toEqual([
      ['INSTITUTE_MODULE_ON', 'HIFZ'],
      ['INSTITUTE_MODULE_OFF', 'HIFZ'],
    ]);
    // The institute still cannot add or change a module row itself.
    await expect(
      withTenant(app, t.id, (tx) =>
        tx.tenantModule.updateMany({ where: { moduleKey: 'HIFZ' }, data: { enabled: true } }),
      ),
    ).rejects.toThrow(DENIED);
  });

  it('limits: set on an institute without a plan, read by the institute', async () => {
    const t = await createTenant(app);
    await asPlatform(
      (tx) => tx.$executeRaw`SELECT platform_set_limits(${t.id}::uuid, 50, 20, NULL)`,
    );
    const [sub] = await withTenant(app, t.id, (tx) => tx.tenantSubscription.findMany());
    expect(sub).toMatchObject({ planName: null, studentLimit: 50, smsDailyCap: 20 });
    await expect(
      asPlatform((tx) => tx.$executeRaw`SELECT platform_set_limits(${t.id}::uuid, 0, NULL, NULL)`),
    ).rejects.toThrow(/tenant_subscriptions_student_limit/);
  });

  it('DONATIONS (madrasa pack 2a): switched on for an institute made before it, which has no row', async () => {
    const t = await createTenant(app);
    // An institute provisioned before DONATIONS existed has no DONATIONS row (no backfill): remove
    // the row provisioning now writes, as the owner role in the institute's context.
    await withTenant(owner, t.id, (tx) =>
      tx.tenantModule.deleteMany({ where: { moduleKey: 'DONATIONS' } }),
    );
    const setModule = (module: string, enabled: boolean) =>
      asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
          SELECT platform_set_module(${t.id}::uuid, ${module}, ${enabled}, NULL) AS changed`;
        return row!.changed;
      });
    expect(await setModule('DONATIONS', false)).toBe(false);
    expect(await setModule('DONATIONS', true)).toBe(true);
    const rows = await withTenant(app, t.id, (tx) =>
      tx.tenantModule.findMany({ where: { moduleKey: 'DONATIONS' } }),
    );
    expect(rows).toEqual([expect.objectContaining({ enabled: true, enabledAt: expect.any(Date) })]);
    expect(await setModule('DONATIONS', false)).toBe(true);
    // A name the module_key type does not have is refused as a bad module, never a cast error.
    await expect(setModule('NO_SUCH_MODULE', true)).rejects.toThrow(/PLATFORM_BAD_MODULE/);
    const logs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => [l.action, l.entityId])).toEqual([
      ['INSTITUTE_MODULE_ON', 'DONATIONS'],
      ['INSTITUTE_MODULE_OFF', 'DONATIONS'],
    ]);
  });

  it('BOARDING (madrasa pack 2b): switched on for an institute made before it; the last definition lists every module', async () => {
    const t = await createTenant(app);
    await withTenant(owner, t.id, (tx) =>
      tx.tenantModule.deleteMany({ where: { moduleKey: 'BOARDING' } }),
    );
    const setModule = (module: string, enabled: boolean) =>
      asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
          SELECT platform_set_module(${t.id}::uuid, ${module}, ${enabled}, NULL) AS changed`;
        return row!.changed;
      });
    expect(await setModule('BOARDING', true)).toBe(true);
    const rows = await withTenant(app, t.id, (tx) =>
      tx.tenantModule.findMany({ where: { moduleKey: 'BOARDING' } }),
    );
    expect(rows).toEqual([expect.objectContaining({ enabled: true, enabledAt: expect.any(Date) })]);
    // DONATIONS still switches (2a's value), and a name the type lacks is refused as a bad module.
    expect(await setModule('DONATIONS', true)).toBe(true);
    await expect(setModule('NO_SUCH_MODULE', true)).rejects.toThrow(/PLATFORM_BAD_MODULE/);
    // The function's own list names HIFZ (1b), DONATIONS (2a) and BOARDING (2b).
    expect(await setModuleAllowList()).toEqual(
      expect.arrayContaining(['ATTENDANCE', 'FEES', 'EXAMS', 'HIFZ', 'DONATIONS', 'BOARDING']),
    );
  });

  it('LESSON_EVAL (build program item 2, DL-1): switched on for an institute made before it', async () => {
    const t = await createTenant(app);
    await withTenant(owner, t.id, (tx) =>
      tx.tenantModule.deleteMany({ where: { moduleKey: 'LESSON_EVAL' } }),
    );
    const setModule = (module: string, enabled: boolean) =>
      asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
          SELECT platform_set_module(${t.id}::uuid, ${module}, ${enabled}, NULL) AS changed`;
        return row!.changed;
      });
    expect(await setModule('LESSON_EVAL', false)).toBe(false);
    expect(await setModule('LESSON_EVAL', true)).toBe(true);
    const rows = await withTenant(app, t.id, (tx) =>
      tx.tenantModule.findMany({ where: { moduleKey: 'LESSON_EVAL' } }),
    );
    expect(rows).toEqual([expect.objectContaining({ enabled: true, enabledAt: expect.any(Date) })]);
    expect(await setModule('LESSON_EVAL', false)).toBe(true);
    // BOARDING still switches (2b's value), and a name the type lacks is refused as a bad module.
    expect(await setModule('BOARDING', true)).toBe(true);
    await expect(setModule('NO_SUCH_MODULE', true)).rejects.toThrow(/PLATFORM_BAD_MODULE/);
    const logs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => [l.action, l.entityId])).toEqual([
      ['INSTITUTE_MODULE_ON', 'LESSON_EVAL'],
      ['INSTITUTE_MODULE_OFF', 'LESSON_EVAL'],
      ['INSTITUTE_MODULE_ON', 'BOARDING'],
    ]);
  });

  it("platform_set_module's list is exactly PLATFORM_MODULES (CORE is refused on its own)", async () => {
    // A later module only adds itself to PLATFORM_MODULES and to the function's list; a definition
    // that drops another's module (docs/database.md, the platform_set_module rule) fails here.
    expect((await setModuleAllowList()).sort()).toEqual([...PLATFORM_MODULES].sort());
    expect(PLATFORM_MODULES).not.toContain('CORE');
  });

  it('ACCOUNTS (build program item 3, AC-2): switched on for an institute made before it, and off again', async () => {
    const t = await createTenant(app);
    await withTenant(owner, t.id, (tx) =>
      tx.tenantModule.deleteMany({ where: { moduleKey: 'ACCOUNTS' } }),
    );
    const setModule = (module: string, enabled: boolean) =>
      asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
          SELECT platform_set_module(${t.id}::uuid, ${module}, ${enabled}, NULL) AS changed`;
        return row!.changed;
      });
    expect(await setModule('ACCOUNTS', false)).toBe(false);
    expect(await setModule('ACCOUNTS', true)).toBe(true);
    const rows = await withTenant(app, t.id, (tx) =>
      tx.tenantModule.findMany({ where: { moduleKey: 'ACCOUNTS' } }),
    );
    expect(rows).toEqual([expect.objectContaining({ enabled: true, enabledAt: expect.any(Date) })]);
    expect(await setModule('ACCOUNTS', false)).toBe(true);
    // LESSON_EVAL (#77) still switches: this definition kept it.
    expect(await setModule('LESSON_EVAL', true)).toBe(true);
    const logs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => [l.action, l.entityId])).toEqual([
      ['INSTITUTE_MODULE_ON', 'ACCOUNTS'],
      ['INSTITUTE_MODULE_OFF', 'ACCOUNTS'],
      ['INSTITUTE_MODULE_ON', 'LESSON_EVAL'],
    ]);
  });

  it('PAYROLL (build program item 4, PY-1): switched on for an institute made before it; ACCOUNTS and LESSON_EVAL still switch', async () => {
    const t = await createTenant(app);
    await withTenant(owner, t.id, (tx) =>
      tx.tenantModule.deleteMany({ where: { moduleKey: 'PAYROLL' } }),
    );
    const setModule = (module: string, enabled: boolean) =>
      asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
          SELECT platform_set_module(${t.id}::uuid, ${module}, ${enabled}, NULL) AS changed`;
        return row!.changed;
      });
    expect(await setModule('PAYROLL', false)).toBe(false);
    expect(await setModule('PAYROLL', true)).toBe(true);
    const rows = await withTenant(app, t.id, (tx) =>
      tx.tenantModule.findMany({ where: { moduleKey: 'PAYROLL' } }),
    );
    expect(rows).toEqual([expect.objectContaining({ enabled: true, enabledAt: expect.any(Date) })]);
    expect(await setModule('PAYROLL', false)).toBe(true);
    // ACCOUNTS (#78) and LESSON_EVAL (#77) still switch: this definition kept them.
    expect(await setModule('ACCOUNTS', true)).toBe(true);
    expect(await setModule('LESSON_EVAL', true)).toBe(true);
    const logs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => [l.action, l.entityId])).toEqual([
      ['INSTITUTE_MODULE_ON', 'PAYROLL'],
      ['INSTITUTE_MODULE_OFF', 'PAYROLL'],
      ['INSTITUTE_MODULE_ON', 'ACCOUNTS'],
      ['INSTITUTE_MODULE_ON', 'LESSON_EVAL'],
    ]);
  });

  it('DIARY (build program item 10b, HW-1): switched on for an institute made before it; PAYROLL and LESSON_EVAL still switch', async () => {
    const t = await createTenant(app);
    await withTenant(owner, t.id, (tx) =>
      tx.tenantModule.deleteMany({ where: { moduleKey: 'DIARY' } }),
    );
    const setModule = (module: string, enabled: boolean) =>
      asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
          SELECT platform_set_module(${t.id}::uuid, ${module}, ${enabled}, NULL) AS changed`;
        return row!.changed;
      });
    expect(await setModule('DIARY', false)).toBe(false);
    expect(await setModule('DIARY', true)).toBe(true);
    const rows = await withTenant(app, t.id, (tx) =>
      tx.tenantModule.findMany({ where: { moduleKey: 'DIARY' } }),
    );
    expect(rows).toEqual([expect.objectContaining({ enabled: true, enabledAt: expect.any(Date) })]);
    expect(await setModule('DIARY', false)).toBe(true);
    // PAYROLL (#81) and LESSON_EVAL (#77) still switch: this definition kept every module.
    expect(await setModule('PAYROLL', true)).toBe(true);
    expect(await setModule('LESSON_EVAL', true)).toBe(true);
    const logs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => [l.action, l.entityId])).toEqual([
      ['INSTITUTE_MODULE_ON', 'DIARY'],
      ['INSTITUTE_MODULE_OFF', 'DIARY'],
      ['INSTITUTE_MODULE_ON', 'PAYROLL'],
      ['INSTITUTE_MODULE_ON', 'LESSON_EVAL'],
    ]);
  });

  // The phase 2 keys (the owner, 20 Dec 2026) and self-serve step 2a's (SS-2a): each switch, and
  // the definition before still switching (every name was kept).
  it.each([
    {
      when: 'ADMISSION_CRM, LIBRARY, TRANSPORT and ASSETS (the owner, 20 Dec 2026)',
      KEYS: ['ADMISSION_CRM', 'LIBRARY', 'TRANSPORT', 'ASSETS'],
      kept: 'DIARY',
    },
    {
      when: 'ADMISSION, NOTICES, DOCUMENTS and ONLINE_PAYMENTS (self-serve step 2a)',
      KEYS: ['ADMISSION', 'NOTICES', 'DOCUMENTS', 'ONLINE_PAYMENTS'],
      kept: 'ASSETS',
    },
  ] as const)(
    '$when: each on and off for an institute made before them, audited on both sides; CORE refused, $kept kept',
    async ({ KEYS, kept }) => {
      expect(await setModuleAllowList()).toEqual(expect.arrayContaining([...KEYS]));
      const t = await createTenant(app);
      // An institute made before the keys has no row for them (no backfill): "off".
      await withTenant(owner, t.id, (tx) =>
        tx.tenantModule.deleteMany({ where: { moduleKey: { in: [...KEYS] } } }),
      );
      const setModule = (module: string, enabled: boolean) =>
        asPlatform(async (tx) => {
          const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
          SELECT platform_set_module(${t.id}::uuid, ${module}, ${enabled}, '127.0.0.1') AS changed`;
          return row!.changed;
        });
      for (const key of KEYS) {
        expect(await setModule(key, false)).toBe(false);
        expect(await setModule(key, true)).toBe(true);
        expect(await setModule(key, true)).toBe(false);
        const rows = await withTenant(app, t.id, (tx) =>
          tx.tenantModule.findMany({ where: { moduleKey: key } }),
        );
        expect(rows).toEqual([
          expect.objectContaining({ enabled: true, enabledAt: expect.any(Date) }),
        ]);
        expect(await setModule(key, false)).toBe(true);
        const off = await withTenant(app, t.id, (tx) =>
          tx.tenantModule.findMany({ where: { moduleKey: key } }),
        );
        expect(off).toEqual([expect.objectContaining({ enabled: false, enabledAt: null })]);
      }
      await expect(setModule('CORE', false)).rejects.toThrow(/PLATFORM_CORE_REQUIRED/);
      // A key of the definition this one replaces still switches: every name was kept.
      expect(await setModule(kept, true)).toBe(true);

      const platformLogs = await owner.platformAuditLog.findMany({
        where: { targetTenantId: t.id },
        orderBy: { createdAt: 'asc' },
      });
      const switched = KEYS.flatMap((k) => [
        ['INSTITUTE_MODULE_ON', k],
        ['INSTITUTE_MODULE_OFF', k],
      ]);
      expect(platformLogs.map((l) => [l.action, l.entityId])).toEqual([
        ...switched,
        ['INSTITUTE_MODULE_ON', kept],
      ]);
      expect(platformLogs.every((l) => l.adminId === session.adminId && l.ip === '127.0.0.1')).toBe(
        true,
      );
      // The institute's own log: the same changes, no actor, naming the platform admin.
      const instituteLogs = await withTenant(owner, t.id, (tx) =>
        tx.auditLog.findMany({ where: { entity: 'tenant_module' }, orderBy: { createdAt: 'asc' } }),
      );
      expect(
        instituteLogs.map((l) => [
          l.actorUserId,
          (l.oldValues as { module: string; enabled: boolean }).enabled,
          l.newValues,
        ]),
      ).toEqual([
        ...KEYS.flatMap((k) => [
          [
            null,
            false,
            { module: k, enabled: true, via: 'platform', platformAdminId: session.adminId },
          ],
          [
            null,
            true,
            { module: k, enabled: false, via: 'platform', platformAdminId: session.adminId },
          ],
        ]),
        [
          null,
          false,
          { module: kept, enabled: true, via: 'platform', platformAdminId: session.adminId },
        ],
      ]);
    },
  );
});
