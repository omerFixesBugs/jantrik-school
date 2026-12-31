import { zeroModulePrices } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withPlatformSession, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  appClient,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  setSignedContext,
} from './helpers.js';

// Self-serve step 4a (docs/plans/self-serve-saas.md → "Part 3 as built: the trial lapse (4a)"):
// the self-serve marker (SS-4a.1), the trial settings (SS-4a.2), the exit kind (SS-4a.3) and
// platform_system_lapse() (SS-4a.4).
//
// The lapse acts on every eligible institute in the database, and CI runs this file beside the
// API's tests on one database that is never wiped (the API's trial job commits a lapse). So no
// institute of this file is ever committed eligible: each is committed platform-made (the only
// origin jantrik_app can give it) or with its trial in the future, which the run's quick look
// skips without locking it, and is made eligible only inside a transaction that is rolled back.
// Every count below is of this file's institutes, never of everything a run returned (its
// `pending` lists the API's committed lapses too).

const DENIED = /permission denied/i;
const CHECK = /violates check constraint/i;
const RLS = /row-level security/i;
const ROLLBACK = new Error('rolled back on purpose');
const plus = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const day = (d: Date | string | null) =>
  d === null ? null : typeof d === 'string' ? d : d.toISOString().slice(0, 10);

/** A row of the platform's audit list (platform_list_audit). */
interface ListedAudit {
  id: string;
  created_at: Date;
  action: string;
  actor: string;
  admin_name: string | null;
  target_tenant_id: string | null;
}

interface Lapsed {
  lapsed: { tenantId: string; accessEndsOn: string }[];
  /** Every open TRIAL_LAPSED exit not yet read-only, for the job's move (SF1). */
  pending: { tenantId: string; accessEndsOn: string }[];
}

describe('self-serve step 4a: the trial lapse', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  /** One transaction, always rolled back; returns what `fn` returned. */
  const rolledBack = async <T>(client: PrismaClient, fn: (tx: TenantTx) => Promise<T>) => {
    let result: { value: T } | undefined;
    await client
      .$transaction(async (tx) => {
        result = { value: await fn(tx as unknown as TenantTx) };
        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
    return result!.value;
  };
  /** Today in Asia/Dhaka as the database counts it (every test institute is in Dhaka). */
  const todayIn = async (tx: TenantTx | PrismaClient) => {
    const [row] = await tx.$queryRaw<{ d: string }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
    return row!.d;
  };
  /**
   * The owner login runs what follows as jantrik_platform, the platform functions' owner (a
   * definer runs alike for every caller it lets in; the platform login's own right is tested
   * below), with the test admin's session for the admin's functions. `asOwner` goes back to the
   * owner role in an institute's signed context, as withTenant does, for what only step 6's
   * sign-up will do (the marker) and to read the institute's own rows.
   */
  const asPlatformRole = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', ${session.tokenHash}, true)`;
  };
  const asOwner = async (tx: TenantTx, tenantId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await setSignedContext(tx, { tenantId });
  };
  /** Self-serve, as step 6's sign-up will mark it (the owner role here: no login role may). */
  const markSelfServe = async (tx: TenantTx, tenantId: string) => {
    await asOwner(tx, tenantId);
    await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${tenantId}::uuid`;
  };
  /** A plan with this trial end (an admin's plan save), in the caller's transaction. */
  const planIn = async (tx: TenantTx, tenantId: string, trialEndsOn: string | null) => {
    await asPlatformRole(tx);
    await tx.$executeRaw`SELECT platform_set_plan(${tenantId}::uuid, 'Standard', 'PER_STUDENT',
      ${JSON.stringify(zeroModulePrices())}::jsonb, 0::int, 0::int, NULL::uuid,
      NULL::timestamptz, 'MONTHLY', 0::int, 10::int, ${trialEndsOn}::date, NULL::date,
      '127.0.0.1')`;
  };
  /** The system run, as the platform module makes it: no platform session. */
  const lapseIn = async (tx: TenantTx) => {
    await tx.$executeRaw`SELECT set_config('app.platform_session', '', true)`;
    const [row] = await tx.$queryRaw<{ v: Lapsed }[]>`SELECT platform_system_lapse() AS v`;
    return row!.v;
  };
  /** What a run lapsed of `ids`, in the run's order. */
  const mine = (run: Lapsed, ids: string[]) => run.lapsed.filter((l) => ids.includes(l.tenantId));
  /** What a run gave the job to move of `ids`, in the run's order. */
  const pendingOf = (run: Lapsed, ids: string[]) =>
    run.pending.filter((l) => ids.includes(l.tenantId));
  /** The institutes' exits as stored (as jantrik_platform, which reads the table). */
  const exitsIn = async (tx: TenantTx, ids: string[]) => {
    await asPlatformRole(tx);
    return tx.$queryRaw<
      {
        institute_id: string;
        kind: string;
        requested_by: string | null;
        reason: string;
        access_ends_on: Date;
        export_until: Date;
        delete_after: Date;
        archived_at: Date | null;
        cancelled_at: Date | null;
      }[]
    >`
      SELECT institute_id::text, kind::text, requested_by::text, reason, access_ends_on,
             export_until, delete_after, archived_at, cancelled_at
      FROM tenant_exits WHERE institute_id = ANY (${ids}::uuid[])
      ORDER BY requested_at, id`;
  };
  const trialSchool = async () => {
    const t = await createTenant(app, { status: 'TRIAL' });
    return t.id;
  };

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    platform = platformClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect(), platform.$disconnect()]);
  });

  // ─────────────────────────── The marker (SS-4a.1) ───────────────────────────

  it('the marker: an institute the app creates is PLATFORM, and no login role can set or change it', async () => {
    const id = await trialSchool();
    const t = await withTenant(owner, id, (tx) =>
      tx.tenant.findUniqueOrThrow({ where: { id }, select: { origin: true } }),
    );
    expect(t.origin).toBe('PLATFORM');
    // jantrik_app inserts institutes, but only PLATFORM ones (a restrictive policy); since
    // self-serve step 6a, also the one SELF_SERVE institute a sign-up planned (signup-requests.test.ts).
    const insert = (origin: string) =>
      withTenant(
        app,
        id,
        (tx) => tx.$executeRaw`INSERT INTO tenants (id, slug, name, institute_type_id, origin)
          SELECT gen_random_uuid(), 'ss4a-' || substr(md5(random()::text), 1, 8), 'Mine',
                 institute_type_id, ${origin}::tenant_origin
          FROM tenants WHERE id = ${id}::uuid`,
      );
    await expect(insert('SELF_SERVE')).rejects.toThrow(RLS);
    // Nor update it (UPDATE on tenants was revoked from it in part 2 of the platform).
    await expect(
      withTenant(app, id, (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE'`),
    ).rejects.toThrow(DENIED);
    // Nor may the platform functions' owner: a sign-up's institute is SELF_SERVE from its insert
    // (self-serve step 6a), so nothing ever flips an origin.
    await expect(
      rolledBack(owner, async (tx) => {
        await asPlatformRole(tx);
        await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${id}::uuid`;
      }),
    ).rejects.toThrow(DENIED);
    // By the catalogue: nobody but the tables' owner may update the column, and the policy holds
    // every insert of the app's role, whatever other policy allows.
    const writers = await owner.$queryRaw<{ grantee: string }[]>`
      SELECT grantee FROM information_schema.column_privileges
      WHERE table_name = 'tenants' AND column_name = 'origin' AND privilege_type = 'UPDATE'
        AND grantee <> 'jantrik_owner'
      ORDER BY 1`;
    expect(writers).toEqual([]);
    const [policy] = await owner.$queryRaw<
      { permissive: string; roles: string[]; cmd: string; check: string }[]
    >`
      SELECT permissive, roles::text[] AS roles, cmd, with_check AS check FROM pg_policies
      WHERE tablename = 'tenants' AND policyname = 'app_insert_platform_origin'`;
    expect(policy).toEqual({
      permissive: 'RESTRICTIVE',
      roles: ['jantrik_app'],
      cmd: 'INSERT',
      check:
        "((origin = 'PLATFORM'::tenant_origin) OR ((origin = 'SELF_SERVE'::tenant_origin) AND " +
        "(status = 'TRIAL'::tenant_status) AND (suspended_at IS NULL) AND " +
        "(created_at <= (statement_timestamp() + '00:01:00'::interval)) AND " +
        "(timezone = 'Asia/Dhaka'::text) AND " +
        '(id = ( SELECT app_current_tenant_id() AS app_current_tenant_id)) AND ' +
        '(slug = ( SELECT signup_planned_slug() AS signup_planned_slug))))',
    });
  });

  it('the platform reads the marker on the institute page and filters the list by it', async () => {
    const ss = await trialSchool();
    const made = await trialSchool();
    const seen = await rolledBack(owner, async (tx) => {
      const today = await todayIn(tx);
      await markSelfServe(tx, ss);
      await planIn(tx, ss, plus(today, 5));
      await planIn(tx, made, plus(today, 5));
      const [detail] = await tx.$queryRaw<{ v: { origin: string } }[]>`
        SELECT platform_get_institute(${ss}::uuid) AS v`;
      const [other] = await tx.$queryRaw<{ v: { origin: string } }[]>`
        SELECT platform_get_institute(${made}::uuid) AS v`;
      const list = async (filter: string | null) =>
        (
          await tx.$queryRaw<{ id: string; origin: string }[]>`
            SELECT id::text, origin FROM platform_list_institutes(NULL, NULL, NULL, NULL, NULL,
              NULL, 0, 100, ${filter})
            WHERE id = ANY (${[ss, made]}::uuid[])`
        ).map((r) => [r.id, r.origin]);
      // The previous release's eight-argument call still resolves (SS-4a.9).
      const [old] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM platform_list_institutes(NULL, NULL, NULL, NULL, NULL,
          NULL, 0, 100) WHERE id = ANY (${[ss, made]}::uuid[])`;
      return {
        origins: [detail!.v.origin, other!.v.origin],
        all: await list(null),
        selfServe: await list('ALL'),
        inTrial: await list('TRIAL'),
        lapsed: await list('LAPSED'),
        unknown: await list('NOT_A_FILTER'),
        old: old!.n,
      };
    });
    expect(seen.origins).toEqual(['SELF_SERVE', 'PLATFORM']);
    expect(seen.all).toHaveLength(2);
    expect(seen.selfServe).toEqual([[ss, 'SELF_SERVE']]);
    expect(seen.inTrial).toEqual([[ss, 'SELF_SERVE']]);
    expect(seen.lapsed).toEqual([]);
    expect(seen.unknown).toEqual([]);
    expect(seen.old).toBe(2);
  });

  // ─────────────────────────── The trial settings (SS-4a.2) ───────────────────────────

  it('the trial settings: 15 days and 30 SMS a day, set together within their ranges, audited', async () => {
    const defaults = await owner.$queryRaw<{ column: string; value: string }[]>`
      SELECT column_name AS column, column_default AS value FROM information_schema.columns
      WHERE table_name = 'platform_settings'
        AND column_name IN ('trial_days', 'trial_sms_daily_cap')
      ORDER BY 1`;
    expect(defaults).toEqual([
      { column: 'trial_days', value: '15' },
      { column: 'trial_sms_daily_cap', value: '30' },
    ]);
    // The settings row is global (the API's tests set it too): set and read in a rolled-back
    // transaction, so neither side sees the other's values.
    const set = await rolledBack(owner, async (tx) => {
      await asPlatformRole(tx);
      const [before] = await tx.$queryRaw<{ v: { trialDays: number; trialSmsDailyCap: number } }[]>`
        SELECT platform_get_settings() AS v`;
      await tx.$executeRaw`SELECT platform_set_trial_settings(21, 0, '127.0.0.1')`;
      const [after] = await tx.$queryRaw<{ v: { trialDays: number; trialSmsDailyCap: number } }[]>`
        SELECT platform_get_settings() AS v`;
      const audit = await tx.$queryRaw<
        { actor: string; admin_id: string | null; details: unknown; ip: string | null }[]
      >`
        SELECT actor::text, admin_id::text, details, ip FROM platform_audit_logs
        WHERE action = 'SETTINGS_TRIAL' AND admin_id = ${session.adminId}::uuid`;
      return { before: before!.v, after: after!.v, audit };
    });
    expect(set.after).toMatchObject({ trialDays: 21, trialSmsDailyCap: 0 });
    expect(set.audit).toEqual([
      {
        actor: 'ADMIN',
        admin_id: session.adminId,
        ip: '127.0.0.1',
        details: {
          from: { trialDays: set.before.trialDays, trialSmsDailyCap: set.before.trialSmsDailyCap },
          to: { trialDays: 21, trialSmsDailyCap: 0 },
        },
      },
    ]);
    // Out of range: 7 to 60 days (SS-7), 0 to 100 SMS a day (SS-4a.2). Nothing is written.
    for (const [days, cap] of [
      [6, 30],
      [61, 30],
      [15, -1],
      [15, 101],
      [null, 30],
      [15, null],
    ] as const) {
      await expect(
        withPlatformSession(
          platform,
          session.tokenHash,
          (tx) =>
            tx.$executeRaw`SELECT platform_set_trial_settings(${days}::int, ${cap}::int, NULL)`,
        ),
        `${days}, ${cap}`,
      ).rejects.toThrow(/PLATFORM_BAD_TRIAL_SETTINGS/);
    }
    // The table's own CHECKs, whatever a function does (as the owner role, nothing committed).
    for (const sql of [
      'UPDATE platform_settings SET trial_days = 6',
      'UPDATE platform_settings SET trial_days = 61',
      'UPDATE platform_settings SET trial_sms_daily_cap = 101',
      'UPDATE platform_settings SET trial_sms_daily_cap = -1',
    ]) {
      await expect(owner.$executeRawUnsafe(sql), sql).rejects.toThrow(CHECK);
    }
    // An admin's session only; the institutes' role reads neither column.
    await expect(
      platform.$executeRaw`SELECT platform_set_trial_settings(20, 30, NULL)`,
    ).rejects.toThrow(/platform session required/);
    await expect(app.$queryRaw`SELECT trial_days FROM platform_settings`).rejects.toThrow(DENIED);
    await expect(app.$queryRaw`SELECT trial_sms_daily_cap FROM platform_settings`).rejects.toThrow(
      DENIED,
    );
  });

  // ─────────────────────────── The exit kind (SS-4a.3) ───────────────────────────

  it('the exit kind: ADMIN by default; an admin exit names its admin, a system exit never does', async () => {
    const id = await trialSchool();
    const [column] = await owner.$queryRaw<{ value: string; nullable: string }[]>`
      SELECT column_default AS value, is_nullable AS nullable FROM information_schema.columns
      WHERE table_name = 'tenant_exits' AND column_name = 'kind'`;
    expect(column).toEqual({ value: "'ADMIN'::exit_kind", nullable: 'NO' });
    const base = {
      instituteId: id,
      reason: 'kind test',
      accessEndsOn: new Date('2027-02-01T00:00:00Z'),
      exportUntil: new Date('2027-03-03T00:00:00Z'),
      deleteAfter: new Date('2027-03-03T00:00:00Z'),
    };
    for (const data of [
      { requestedById: null }, // ADMIN (the default) with no admin
      { requestedById: null, kind: 'ADMIN' as const },
      { requestedById: session.adminId, kind: 'TRIAL_LAPSED' as const },
      { requestedById: session.adminId, kind: 'UNPAID' as const },
    ]) {
      await expect(
        rolledBack(owner, (tx) => tx.tenantExit.create({ data: { ...base, ...data } })),
        JSON.stringify(data),
      ).rejects.toThrow(CHECK);
    }
    // Each fitting shape is stored (rolled back: the institute keeps no exit).
    for (const data of [
      { requestedById: session.adminId },
      { requestedById: null, kind: 'TRIAL_LAPSED' as const },
      { requestedById: null, kind: 'UNPAID' as const },
    ]) {
      const kind = await rolledBack(owner, async (tx) => {
        const e = await tx.tenantExit.create({ data: { ...base, ...data } });
        return e.kind;
      });
      expect(kind).toBe(data.kind ?? 'ADMIN');
    }
  });

  it('the platform lists a system exit with no requester and its kind; the owners read its kind', async () => {
    const id = await trialSchool();
    const seen = await rolledBack(owner, async (tx) => {
      const today = await todayIn(tx);
      await markSelfServe(tx, id);
      await planIn(tx, id, plus(today, -1));
      await lapseIn(tx);
      await asPlatformRole(tx);
      const [row] = await tx.$queryRaw<{ v: Record<string, unknown>[] }[]>`
        SELECT platform_institute_exits(${id}::uuid) AS v`;
      // As the owners' notice reads it: the institute's signed context (the function's owner
      // here; the app's role has EXECUTE, tested in exits.test.ts).
      await asOwner(tx, id);
      await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
      const own = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT * FROM auth_my_institute_exit()`;
      return { today, listed: row!.v, own };
    });
    expect(seen.listed).toEqual([
      expect.objectContaining({
        kind: 'TRIAL_LAPSED',
        requestedBy: null,
        reason: `The free trial ended on ${plus(seen.today, -1)}.`,
        accessEndsOn: seen.today,
        cancelledAt: null,
      }),
    ]);
    expect(seen.own).toHaveLength(1);
    expect(seen.own[0]).toMatchObject({ kind: 'TRIAL_LAPSED', archived_at: null });
    expect(Object.keys(seen.own[0]!).sort()).toEqual([
      'access_ends_on',
      'archived_at',
      'delete_after',
      'export_until',
      'kind',
    ]);
  });

  // ─────────────────────────── platform_system_lapse (SS-4a.4) ───────────────────────────

  it('lapses a self-serve trial past its end with no open exit, and skips every other institute', async () => {
    // Committed platform-made with no plan: the run's quick look skips each without a lock.
    const ids = {
      yesterday: await trialSchool(),
      missedDays: await trialSchool(),
      platformMade: await trialSchool(),
      active: (await createTenant(app, { status: 'ACTIVE' })).id,
      suspended: await trialSchool(),
      endsToday: await trialSchool(),
      noTrialEnd: await trialSchool(),
      noPlan: await trialSchool(),
      openExit: await trialSchool(),
    };
    const all = Object.values(ids);
    const seen = await rolledBack(owner, async (tx) => {
      const today = await todayIn(tx);
      for (const [name, id] of Object.entries(ids)) {
        if (name !== 'platformMade') await markSelfServe(tx, id);
      }
      await planIn(tx, ids.yesterday, plus(today, -1));
      await planIn(tx, ids.missedDays, plus(today, -5));
      await planIn(tx, ids.platformMade, plus(today, -1));
      await planIn(tx, ids.active, plus(today, -1));
      await planIn(tx, ids.suspended, plus(today, -1));
      await tx.$queryRaw`SELECT platform_set_institute_status(${ids.suspended}::uuid, 'SUSPEND',
        'a test suspension', NULL)`;
      await planIn(tx, ids.endsToday, today);
      await planIn(tx, ids.noTrialEnd, null);
      await planIn(tx, ids.openExit, plus(today, -1));
      const [slug] = await tx.$queryRaw<{ slug: string }[]>`
        SELECT slug FROM tenants WHERE id = ${ids.openExit}::uuid`;
      await tx.$queryRaw`SELECT platform_record_exit(${ids.openExit}::uuid, ${slug!.slug},
        'leaving anyway', ${today}::date, ${plus(today, 5)}::date, NULL, NULL, '127.0.0.1')`;
      const first = await lapseIn(tx);
      const exits = await exitsIn(tx, all);
      const statuses = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id::text, status::text FROM tenants WHERE id = ANY (${all}::uuid[])`;
      // A second run: the exits are open, so nothing new (idempotent).
      const second = await lapseIn(tx);
      const exitsAfter = await exitsIn(tx, all);
      return { today, first, exits, statuses, second, exitsAfter };
    });
    expect(mine(seen.first, all)).toEqual([
      { tenantId: ids.yesterday, accessEndsOn: seen.today },
      { tenantId: ids.missedDays, accessEndsOn: seen.today },
    ]);
    // For the job's move: the two lapsed now (the admin's exit is not the job's).
    expect(pendingOf(seen.first, all)).toEqual(mine(seen.first, all));
    const exitOf = (id: string) => seen.exits.filter((e) => e.institute_id === id);
    for (const [id, trialEnd] of [
      [ids.yesterday, plus(seen.today, -1)],
      [ids.missedDays, plus(seen.today, -5)],
    ] as const) {
      const [e, ...more] = exitOf(id);
      expect(more).toEqual([]);
      // Access ends the day after the trial, but never before today (a run that missed days);
      // 30 days to export (SS-10); deletable from that day.
      expect({
        kind: e!.kind,
        requestedBy: e!.requested_by,
        reason: e!.reason,
        access: day(e!.access_ends_on),
        export: day(e!.export_until),
        delete: day(e!.delete_after),
        archived: e!.archived_at,
        cancelled: e!.cancelled_at,
      }).toEqual({
        kind: 'TRIAL_LAPSED',
        requestedBy: null,
        reason: `The free trial ended on ${trialEnd}.`,
        access: seen.today,
        export: plus(seen.today, 30),
        delete: plus(seen.today, 30),
        archived: null,
        cancelled: null,
      });
    }
    // The others: no exit, but the admin's one already open.
    for (const name of [
      'platformMade',
      'active',
      'suspended',
      'endsToday',
      'noTrialEnd',
      'noPlan',
    ]) {
      expect(exitOf(ids[name as keyof typeof ids]), name).toEqual([]);
    }
    expect(exitOf(ids.openExit).map((e) => [e.kind, e.requested_by])).toEqual([
      ['ADMIN', session.adminId],
    ]);
    // The move to read-only is the API's (the exit's existing path): the status is unchanged.
    const status = Object.fromEntries(seen.statuses.map((s) => [s.id, s.status]));
    expect([status[ids.yesterday], status[ids.missedDays]]).toEqual(['TRIAL', 'TRIAL']);
    expect(mine(seen.second, all)).toEqual([]);
    expect(seen.exitsAfter).toEqual(seen.exits);
    // Not moved yet (rolled back before any move): the second run gives them to the job again.
    expect(pendingOf(seen.second, all)).toEqual(mine(seen.first, all));
  });

  // The review of #213 (SF1): the move is the API's, after the lapse commits. A worker that stops
  // after the commit, or a move that fails, would leave the institute in TRIAL with its access
  // ended, and the next run would not lapse it again (its exit is open). So each run also returns
  // every open TRIAL_LAPSED exit not yet read-only, as the move decides it.
  it('returns every open TRIAL_LAPSED exit not yet read-only for the move, those it lapsed now among them', async () => {
    const ids = {
      earlier: await trialSchool(),
      now: await trialSchool(),
      moved: await trialSchool(),
      extended: await trialSchool(),
      adminExit: await trialSchool(),
    };
    const all = Object.values(ids);
    const seen = await rolledBack(owner, async (tx) => {
      const today = await todayIn(tx);
      for (const id of all) await markSelfServe(tx, id);
      for (const id of [ids.earlier, ids.moved, ids.extended]) {
        await planIn(tx, id, plus(today, -1));
      }
      // An admin's exit, its access ending today and not moved yet: the platform route's move.
      await planIn(tx, ids.adminExit, plus(today, 5));
      const [slug] = await tx.$queryRaw<{ slug: string }[]>`
        SELECT slug FROM tenants WHERE id = ${ids.adminExit}::uuid`;
      await tx.$queryRaw`SELECT platform_record_exit(${ids.adminExit}::uuid, ${slug!.slug},
        'leaving', ${today}::date, ${today}::date, NULL, NULL, '127.0.0.1')`;
      const first = await lapseIn(tx);
      // Read-only by the exit's move (in its own signed context, as the API makes it).
      await asOwner(tx, ids.moved);
      await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
      const [move] = await tx.$queryRaw<{ archived: boolean }[]>`
        SELECT archived FROM auth_archive_due_exit(${today}::date)`;
      // The trial moved on, then the lapse cancelled (SS-4a.6).
      await planIn(tx, ids.extended, plus(today, 10));
      await tx.$queryRaw`SELECT platform_cancel_exit(${ids.extended}::uuid, 'more days', '127.0.0.1')`;
      // A trial that ended yesterday, found by the next run.
      await planIn(tx, ids.now, plus(today, -1));
      const second = await lapseIn(tx);
      return { today, first, moved: move!.archived, second };
    });
    const at = (id: string) => ({ tenantId: id, accessEndsOn: seen.today });
    expect(mine(seen.first, all)).toEqual([ids.earlier, ids.moved, ids.extended].map(at));
    expect(pendingOf(seen.first, all)).toEqual(mine(seen.first, all));
    expect(seen.moved).toBe(true);
    // The second run lapses one; the job moves it and the one the first run left unmoved, but
    // not the one read-only, the cancelled one or the admin's.
    expect(mine(seen.second, all)).toEqual([at(ids.now)]);
    expect(pendingOf(seen.second, all)).toEqual([at(ids.earlier), at(ids.now)]);
  });

  it('audits each lapse as SYSTEM with cause TRIAL_LAPSED, and in the institute’s own log', async () => {
    const id = await trialSchool();
    const seen = await rolledBack(owner, async (tx) => {
      const today = await todayIn(tx);
      await markSelfServe(tx, id);
      await planIn(tx, id, plus(today, -2));
      await lapseIn(tx);
      const [exit] = await exitsIn(tx, [id]);
      const [exitId] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM tenant_exits WHERE institute_id = ${id}::uuid`;
      const platformRows = await tx.$queryRaw<
        {
          actor: string;
          admin_id: string | null;
          action: string;
          entity: string;
          entity_id: string;
          details: Record<string, unknown>;
          ip: string | null;
        }[]
      >`
        SELECT actor::text, admin_id::text, action, entity, entity_id, details, ip
        FROM platform_audit_logs
        WHERE target_tenant_id = ${id}::uuid AND action = 'INSTITUTE_EXIT_RECORDED'`;
      // As the platform's audit page reads it, paged with its cursor back to this transaction's
      // start (other files' rows committed meanwhile come first, newest first).
      const [now] = await tx.$queryRaw<{ t: Date }[]>`SELECT now()::timestamptz(3) AS t`;
      const listed: { actor: string; admin_name: string | null }[] = [];
      let cursor: ListedAudit | undefined;
      for (let page = 0; page < 50; page++) {
        const rows = await tx.$queryRaw<ListedAudit[]>`
          SELECT id, created_at, action, actor, admin_name, target_tenant_id::text
          FROM platform_list_audit(${cursor?.created_at ?? null}::timestamptz,
            ${cursor?.id ?? null}::uuid, 200)`;
        for (const r of rows) {
          if (r.target_tenant_id === id && r.action === 'INSTITUTE_EXIT_RECORDED') {
            listed.push({ actor: r.actor, admin_name: r.admin_name });
          }
        }
        cursor = rows.at(-1);
        if (!cursor || cursor.created_at.getTime() < now!.t.getTime()) break;
      }
      await asOwner(tx, id);
      const own = await tx.auditLog.findMany({ where: { entity: 'tenant_exit' } });
      return { today, exit, exitId: exitId!.id, platformRows, listed, own };
    });
    const dates = {
      trialEndsOn: plus(seen.today, -2),
      accessEndsOn: seen.today,
      exportUntil: plus(seen.today, 30),
      deleteAfter: plus(seen.today, 30),
    };
    expect(seen.platformRows).toEqual([
      {
        actor: 'SYSTEM',
        admin_id: null,
        action: 'INSTITUTE_EXIT_RECORDED',
        entity: 'tenant_exit',
        entity_id: seen.exitId,
        ip: null,
        details: {
          cause: 'TRIAL_LAPSED',
          kind: 'TRIAL_LAPSED',
          reason: seen.exit!.reason,
          status: 'TRIAL',
          ...dates,
        },
      },
    ]);
    expect(seen.listed).toEqual([{ actor: 'SYSTEM', admin_name: null }]);
    expect(seen.own).toEqual([
      expect.objectContaining({
        action: 'CREATE',
        actorUserId: null,
        entityId: seen.exitId,
        newValues: { kind: 'TRIAL_LAPSED', reason: seen.exit!.reason, via: 'system', ...dates },
      }),
    ]);
  });

  it('a trial moved while the run waits for the institute is not lapsed: it locks, then reads', async () => {
    // Committed self-serve with its trial in the future: parked, the quick look skips it.
    const id = await trialSchool();
    const today = await todayIn(owner);
    await owner.$transaction(async (tx) => {
      await markSelfServe(tx as unknown as TenantTx, id);
      await planIn(tx as unknown as TenantTx, id, plus(today, 10));
    });
    // A plan save holds the institute (as platform_set_plan does): here the owner role, which
    // holds the row first and only then moves the trial (another file's run that reaches the
    // institute meanwhile waits for this hold too, and then skips it).
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: (pid: number) => void;
    const holder = new Promise<number>((r) => (held = r));
    const save = owner.$transaction(
      async (raw) => {
        const tx = raw as unknown as TenantTx;
        await setSignedContext(tx, { tenantId: id });
        await tx.$queryRaw`SELECT 1 FROM tenants WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
        const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        held(me!.pid);
        await gate;
        await tx.$executeRaw`UPDATE tenant_subscriptions SET trial_ends_on = ${plus(today, 20)}::date
          WHERE tenant_id = ${id}::uuid`;
      },
      { timeout: 30_000 },
    );
    const savePid = await holder;
    // While it is held, the trial ends yesterday (committed): the run's quick look finds it.
    await withTenant(
      owner,
      id,
      (tx) =>
        tx.$executeRaw`UPDATE tenant_subscriptions SET trial_ends_on = ${plus(today, -1)}::date
        WHERE tenant_id = ${id}::uuid`,
    );
    let runPid!: (pid: number) => void;
    const runner = new Promise<number>((r) => (runPid = r));
    const run = rolledBack(platform, async (tx) => {
      const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      runPid(me!.pid);
      return lapseIn(tx);
    });
    const pid = await runner;
    // Waiting for the save: on it, or on another file's committed run (the API's trial e2e, run
    // beside these in CI) that itself waits for the save, holding an institute this run reaches
    // first. Either way this run reads the trial only after the save commits.
    for (let i = 0; ; i++) {
      const [w] = await owner.$queryRaw<{ waiting: boolean }[]>`
        SELECT ${savePid}::int = ANY (pg_blocking_pids(${pid}::int))
          OR EXISTS (SELECT 1 FROM unnest(pg_blocking_pids(${pid}::int)) AS b(p)
                     WHERE ${savePid}::int = ANY (pg_blocking_pids(b.p))) AS waiting`;
      if (w!.waiting) break;
      if (i > 200) throw new Error('the run never waited for the plan save');
      await new Promise((r) => setTimeout(r, 25));
    }
    release();
    await save;
    const result = await run;
    // It read the moved trial under its lock: not lapsed.
    expect(mine(result, [id])).toEqual([]);
    // Parked again (its trial in 20 days); a later run skips it without a lock.
    const [exits] = await owner.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM tenant_exits WHERE institute_id = ${id}::uuid`;
    expect(exits!.n).toBe(0);
    // No trial end at all from here: no run of any file ever finds it.
    await withTenant(
      owner,
      id,
      (tx) =>
        tx.$executeRaw`UPDATE tenant_subscriptions SET trial_ends_on = NULL
        WHERE tenant_id = ${id}::uuid`,
    );
  });

  it('needs no session, but only the platform login may run it, and only under READ COMMITTED', async () => {
    const res = await rolledBack(platform, async (tx) => {
      const [none] = await tx.$queryRaw<{ s: string | null }[]>`
        SELECT current_setting('app.platform_session', true) AS s`;
      expect(none!.s ?? '').toBe('');
      const [row] = await tx.$queryRaw<{ v: Lapsed }[]>`SELECT platform_system_lapse() AS v`;
      return row!.v;
    });
    expect(res).toEqual({ lapsed: expect.any(Array), pending: expect.any(Array) });
    await expect(app.$queryRaw`SELECT platform_system_lapse()`).rejects.toThrow(DENIED);
    const [grants] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_login_app', 'jantrik_ingest_app']) AS r
                   WHERE has_function_privilege(r, 'platform_system_lapse()', 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(grants!.who).toEqual(['jantrik_platform_app']);
    // At any other level it refuses before it reads anything (as the billing helper).
    for (const isolationLevel of ['RepeatableRead', 'Serializable'] as const) {
      await expect(
        platform.$transaction((tx) => tx.$queryRaw`SELECT platform_system_lapse()`, {
          isolationLevel,
        }),
        isolationLevel,
      ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
    }
  });
});
