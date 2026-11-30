import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUDIT_ENTITIES,
  AUDIT_TWO_YEAR_ENTITIES,
  SMS_TEXT_REMOVED,
  withContext,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import { appClient, createTenant, ownerClient, randomPhone } from './helpers.js';

// Institute exit X3 (docs/exit.md → Retention; decisions X-J and X-K, approved 30 Nov 2026): an
// SMS's text becomes a marker 90 days after the row was made, the row goes after 13 months; an
// audit entry goes after 7 years (money and marks) or 2 years (everything else). The limits are
// fixed inside jantrik_auth definer functions that only jantrik_app may run, each for the signed
// institute only and in batches; restrictive policies hold jantrik_auth to the same limits.
//
// The ages are the rows' own times against the database's now(). A row is inserted and the
// function run in ONE transaction, so now() is the same for both and each limit is tested to the
// millisecond (created_at is timestamptz(3): `t` is now() cut to milliseconds, so a row at
// `t - limit` is exactly at the limit or just past it, and `t - limit + 1 ms` is always inside).
//
// Review round 2 (MF1): a period must not end early on the institute's calendar (Asia/Dhaka) nor
// on UTC's, so `t - limit` is the earlier of the two: the later moment a row's period ends.

type Status = 'QUEUED' | 'SENT' | 'FAILED' | 'CANCELLED' | 'HELD_OVER_LIMIT' | 'EXPIRED';

/**
 * created_at of a row `age` old plus `plusMs`: `age` before now() on whichever calendar (UTC or
 * Asia/Dhaka) gives the earlier time, so the row's period has ended on both.
 */
const AT = (age: string, plusMs = 0) => {
  const on = (zone: string) =>
    `((date_trunc('milliseconds', now()) AT TIME ZONE '${zone}') - interval '${age}') AT TIME ZONE '${zone}'`;
  return `(LEAST(${on('UTC')}, ${on('Asia/Dhaka')}) + interval '${plusMs} milliseconds')`;
};

describe('log retention (X-J, X-K)', () => {
  let app: PrismaClient;
  let owner: PrismaClient;

  beforeAll(() => {
    app = appClient();
    owner = ownerClient();
  });

  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  /** An SMS row of the context institute, `age` old; its body names it. */
  const sms = async (
    tx: TenantTx,
    tenantId: string,
    label: string,
    age: string,
    plusMs = 0,
    status: Status = 'SENT',
  ): Promise<string> => {
    const id = randomUUID();
    await tx.$executeRawUnsafe(
      `INSERT INTO sms_logs (id, tenant_id, phone, purpose, status, segments, body, local_date,
                             created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, 'ATTENDANCE_ABSENT', $4::sms_status, 1, $5,
               (${AT(age, plusMs)})::date, ${AT(age, plusMs)}, ${AT(age, plusMs)})`,
      id,
      tenantId,
      randomPhone(),
      status,
      `Rafi was absent (${label})`,
    );
    return id;
  };

  /** An audit entry of the context institute for `entity`, `age` old. */
  const audit = async (
    tx: TenantTx,
    tenantId: string,
    entity: string,
    age: string,
    plusMs = 0,
  ): Promise<string> => {
    const id = randomUUID();
    await tx.$executeRawUnsafe(
      `INSERT INTO audit_logs (id, tenant_id, entity, entity_id, action, new_values, created_at)
       VALUES ($1::uuid, $2::uuid, $3, gen_random_uuid(), 'UPDATE', '{"marks": 71}', ${AT(age, plusMs)})`,
      id,
      tenantId,
      entity,
    );
    return id;
  };

  const redact = async (tx: TenantTx, max = 1000) =>
    Number(
      (await tx.$queryRaw<{ n: number }[]>`SELECT retention_sms_redact(${max}::int) AS n`)[0]!.n,
    );
  const deleteSms = async (tx: TenantTx, max = 1000) =>
    Number(
      (await tx.$queryRaw<{ n: number }[]>`SELECT retention_sms_delete(${max}::int) AS n`)[0]!.n,
    );
  const deleteAudit = async (tx: TenantTx, max = 1000) =>
    Number(
      (await tx.$queryRaw<{ n: number }[]>`SELECT retention_audit_delete(${max}::int) AS n`)[0]!.n,
    );
  const bodies = async (tx: TenantTx, ids: string[]) => {
    const rows = await tx.smsLog.findMany({
      where: { id: { in: ids } },
      select: { id: true, body: true },
    });
    return ids.map((id) => rows.find((r) => r.id === id)?.body ?? null);
  };
  const smsLeft = async (tx: TenantTx, ids: string[]) =>
    (await tx.smsLog.findMany({ where: { id: { in: ids } }, select: { id: true } })).map(
      (r) => r.id,
    );
  const auditLeft = async (tx: TenantTx, ids: string[]) =>
    (await tx.auditLog.findMany({ where: { id: { in: ids } }, select: { id: true } })).map(
      (r) => r.id,
    );

  describe('an SMS text becomes the marker 90 days after the row was made', () => {
    it('day 89 kept, day 90 and 91 replaced, exactly at the limit', async () => {
      const t = await createTenant(app);
      await withTenant(app, t.id, async (tx) => {
        const day89 = await sms(tx, t.id, 'day 89', '89 days');
        const justInside = await sms(tx, t.id, 'one ms before day 90', '90 days', 1);
        const day90 = await sms(tx, t.id, 'day 90', '90 days');
        const day91 = await sms(tx, t.id, 'day 91', '91 days');
        const today = await sms(tx, t.id, 'today', '0 days');

        expect(await redact(tx)).toBe(2);
        expect(await bodies(tx, [day89, justInside, day90, day91, today])).toEqual([
          'Rafi was absent (day 89)',
          'Rafi was absent (one ms before day 90)',
          SMS_TEXT_REMOVED,
          SMS_TEXT_REMOVED,
          'Rafi was absent (today)',
        ]);
      });
    });

    it('keeps the text of an SMS still waiting to be sent (it would be sent as the marker)', async () => {
      const t = await createTenant(app);
      await withTenant(app, t.id, async (tx) => {
        const ids = await Promise.all(
          (['QUEUED', 'HELD_OVER_LIMIT', 'FAILED', 'CANCELLED', 'EXPIRED', 'SENT'] as const).map(
            (s) => sms(tx, t.id, s, '100 days', 0, s),
          ),
        );
        expect(await redact(tx)).toBe(4);
        expect(await bodies(tx, ids)).toEqual([
          'Rafi was absent (QUEUED)',
          'Rafi was absent (HELD_OVER_LIMIT)',
          SMS_TEXT_REMOVED,
          SMS_TEXT_REMOVED,
          SMS_TEXT_REMOVED,
          SMS_TEXT_REMOVED,
        ]);
        // The rest of the row stays: number, purpose, status, segments, cost, day.
        const kept = await tx.smsLog.findUniqueOrThrow({ where: { id: ids[5]! } });
        expect(kept).toMatchObject({ purpose: 'ATTENDANCE_ABSENT', status: 'SENT', segments: 1 });
        expect(kept.phone).toMatch(/^\+8801/);
      });
    });
  });

  describe('an SMS row is deleted 13 months after it was made', () => {
    it('12 months and 13 months less 1 ms kept; 13 and 14 months deleted, whatever the status', async () => {
      const t = await createTenant(app);
      await withTenant(app, t.id, async (tx) => {
        const month12 = await sms(tx, t.id, '12 months', '12 months');
        const justInside = await sms(tx, t.id, 'inside', '13 months', 1);
        const month13 = await sms(tx, t.id, '13 months', '13 months');
        const month14 = await sms(tx, t.id, '14 months', '14 months', 0, 'QUEUED');
        expect(await deleteSms(tx)).toBe(2);
        expect((await smsLeft(tx, [month12, justInside, month13, month14])).sort()).toEqual(
          [month12, justInside].sort(),
        );
      });
    });
  });

  describe('an audit entry is deleted after 2 years, or 7 for money and marks', () => {
    it('two-year entities: kept until exactly 2 years', async () => {
      const t = await createTenant(app);
      await withTenant(app, t.id, async (tx) => {
        const inside = await audit(tx, t.id, 'attendance_session', '2 years', 1);
        const at2 = await audit(tx, t.id, 'attendance_session', '2 years');
        const at3 = await audit(tx, t.id, 'student', '3 years');
        const recent = await audit(tx, t.id, 'student', '1 year');
        expect(await deleteAudit(tx)).toBe(2);
        expect((await auditLeft(tx, [inside, at2, at3, recent])).sort()).toEqual(
          [inside, recent].sort(),
        );
      });
    });

    it('money and marks entities: kept until exactly 7 years', async () => {
      const t = await createTenant(app);
      await withTenant(app, t.id, async (tx) => {
        const fee3 = await audit(tx, t.id, 'fee_payment', '3 years');
        // Review round 1: a promotion's PROMOTE/REPEAT decisions (SF1) and a change to a
        // published merit list (MF1) are results.
        const promotion3 = await audit(tx, t.id, 'promotion_run', '3 years');
        const moveUp3 = await audit(tx, t.id, 'admission_merit_move_up', '3 years');
        // Review round 2: a staff decision on an application (SF2), and who a device still holds
        // under an ID the app reads back from these entries (SF1).
        const decision3 = await audit(tx, t.id, 'admission_decision', '3 years');
        const devicePerson3 = await audit(tx, t.id, 'device_person', '3 years');
        const deviceBatch3 = await audit(tx, t.id, 'device_people_batch', '3 years');
        const devicePerson7 = await audit(tx, t.id, 'device_person', '7 years');
        const marksInside = await audit(tx, t.id, 'exam_mark_sheet', '7 years', 1);
        const marks7 = await audit(tx, t.id, 'exam_mark_sheet', '7 years');
        const donation8 = await audit(tx, t.id, 'donation', '8 years');
        expect(await deleteAudit(tx)).toBe(3);
        expect(
          (
            await auditLeft(tx, [
              fee3,
              promotion3,
              moveUp3,
              decision3,
              devicePerson3,
              deviceBatch3,
              devicePerson7,
              marksInside,
              marks7,
              donation8,
            ])
          ).sort(),
        ).toEqual(
          [fee3, promotion3, moveUp3, decision3, devicePerson3, deviceBatch3, marksInside].sort(),
        );
      });
    });

    it('an entity the database does not list as two-year is kept 7 years', async () => {
      const t = await createTenant(app);
      await withTenant(app, t.id, async (tx) => {
        const new3 = await audit(tx, t.id, 'a_new_entity', '3 years');
        const new7 = await audit(tx, t.id, 'a_new_entity', '7 years');
        expect(await deleteAudit(tx)).toBe(1);
        expect(await auditLeft(tx, [new3, new7])).toEqual([new3]);
      });
    });
  });

  describe('the cut-off: never early on the institute calendar or on UTC (review round 2, MF1)', () => {
    /** Whether a row made at `made` is past `period` when the run is at `run` (retention_cut). */
    const CASES = `
      SELECT label, made <= retention_cut(run, period) AS deleted
      FROM (VALUES
        ('SMS row made 1 Mar 2026 01:00 Dhaka: run 29 Mar 2027 01:00 Dhaka',
         interval '13 months', timestamptz '2026-03-01 01:00+06', timestamptz '2027-03-29 01:00:00.5+06'),
        ('SMS row made 1 Mar 2026 01:00 Dhaka: run 31 Mar 2027 01:00 Dhaka',
         interval '13 months', timestamptz '2026-03-01 01:00+06', timestamptz '2027-03-31 01:00:00.5+06'),
        ('SMS row made 1 Mar 2026 01:00 Dhaka: 1 ms before 1 Apr 2027 01:00 Dhaka',
         interval '13 months', timestamptz '2026-03-01 01:00+06', timestamptz '2027-04-01 00:59:59.999+06'),
        ('SMS row made 1 Mar 2026 01:00 Dhaka: run 1 Apr 2027 01:00 Dhaka',
         interval '13 months', timestamptz '2026-03-01 01:00+06', timestamptz '2027-04-01 01:00+06'),
        ('audit entry made 1 Mar 2026 00:30 Dhaka: run 29 Feb 2028 01:00 Dhaka',
         interval '2 years', timestamptz '2026-03-01 00:30+06', timestamptz '2028-02-29 01:00:00.5+06'),
        ('audit entry made 1 Mar 2026 00:30 Dhaka: run 1 Mar 2028 01:00 Dhaka',
         interval '2 years', timestamptz '2026-03-01 00:30+06', timestamptz '2028-03-01 01:00:00.5+06'),
        ('money entry made 1 Mar 2025 00:30 Dhaka: run 29 Feb 2032 01:00 Dhaka',
         interval '7 years', timestamptz '2025-03-01 00:30+06', timestamptz '2032-02-29 01:00:00.5+06'),
        ('money entry made 1 Mar 2025 00:30 Dhaka: run 1 Mar 2032 01:00 Dhaka',
         interval '7 years', timestamptz '2025-03-01 00:30+06', timestamptz '2032-03-01 01:00:00.5+06'),
        ('SMS row made 30 Jan 2026 20:00 UTC: run 28 Feb 2027 19:00 UTC',
         interval '13 months', timestamptz '2026-01-30 20:00Z', timestamptz '2027-02-28 19:00Z'),
        ('SMS row made 30 Jan 2026 20:00 UTC: run 1 Mar 2027 19:00 UTC',
         interval '13 months', timestamptz '2026-01-30 20:00Z', timestamptz '2027-03-01 19:00Z'),
        ('SMS text made 1 Mar 2026 01:00 Dhaka: 1 ms before 90 days',
         interval '90 days', timestamptz '2026-03-01 01:00+06', timestamptz '2026-05-30 00:59:59.999+06'),
        ('SMS text made 1 Mar 2026 01:00 Dhaka: 90 days',
         interval '90 days', timestamptz '2026-03-01 01:00+06', timestamptz '2026-05-30 01:00+06')
      ) AS c(label, period, made, run)`;

    it('the reviewer’s cases: kept until the period ends on both calendars', async () => {
      const rows = await app.$queryRawUnsafe<{ label: string; deleted: boolean }[]>(CASES);
      expect(rows.map((r) => [r.label, r.deleted])).toEqual([
        // Before: deleted 3 days early (UTC: 28 Feb + 13 months is 28 Mar).
        ['SMS row made 1 Mar 2026 01:00 Dhaka: run 29 Mar 2027 01:00 Dhaka', false],
        ['SMS row made 1 Mar 2026 01:00 Dhaka: run 31 Mar 2027 01:00 Dhaka', false],
        ['SMS row made 1 Mar 2026 01:00 Dhaka: 1 ms before 1 Apr 2027 01:00 Dhaka', false],
        ['SMS row made 1 Mar 2026 01:00 Dhaka: run 1 Apr 2027 01:00 Dhaka', true],
        // Before: deleted a day early (UTC: 28 Feb 2026 + 2 years is 29 Feb 2028 in Dhaka).
        ['audit entry made 1 Mar 2026 00:30 Dhaka: run 29 Feb 2028 01:00 Dhaka', false],
        ['audit entry made 1 Mar 2026 00:30 Dhaka: run 1 Mar 2028 01:00 Dhaka', true],
        ['money entry made 1 Mar 2025 00:30 Dhaka: run 29 Feb 2032 01:00 Dhaka', false],
        ['money entry made 1 Mar 2025 00:30 Dhaka: run 1 Mar 2032 01:00 Dhaka', true],
        // Dhaka's calendar alone would be early here (31 Jan 02:00 Dhaka + 13 months is 28 Feb).
        ['SMS row made 30 Jan 2026 20:00 UTC: run 28 Feb 2027 19:00 UTC', false],
        ['SMS row made 30 Jan 2026 20:00 UTC: run 1 Mar 2027 19:00 UTC', true],
        ['SMS text made 1 Mar 2026 01:00 Dhaka: 1 ms before 90 days', false],
        ['SMS text made 1 Mar 2026 01:00 Dhaka: 90 days', true],
      ]);
    });

    it('over four years of times made: never before the period ends on either calendar, at most 2 days after it in Dhaka', async () => {
      // A row made every 97 minutes (every time of day, every month end, the leap years 2028
      // and the 2 and 7 years after) and each period: still kept 1 ms before its period ends on
      // the calendar where it ends last, and gone 2 days after it ends in Dhaka.
      const rows = await app.$queryRaw<
        { period: string; rows: number; early: number; late: number }[]
      >`
        SELECT p.period::text AS period, count(*)::int AS rows,
               count(*) FILTER (WHERE made <= retention_cut(e.last_end - interval '1 millisecond', p.period))::int AS early,
               count(*) FILTER (WHERE made > retention_cut(e.dhaka_end + interval '2 days', p.period))::int AS late
        FROM (VALUES (interval '90 days'), (interval '13 months'), (interval '2 years'),
                     (interval '7 years')) AS p(period)
        CROSS JOIN generate_series(timestamptz '2025-01-01 00:00Z', timestamptz '2028-12-31 23:00Z',
                                   interval '97 minutes') AS made
        CROSS JOIN LATERAL (
          SELECT ((made AT TIME ZONE 'Asia/Dhaka') + p.period) AT TIME ZONE 'Asia/Dhaka' AS dhaka_end,
                 GREATEST(((made AT TIME ZONE 'UTC') + p.period) AT TIME ZONE 'UTC',
                          ((made AT TIME ZONE 'Asia/Dhaka') + p.period) AT TIME ZONE 'Asia/Dhaka') AS last_end
        ) AS e
        GROUP BY p.period ORDER BY min(made + p.period)`;
      expect(rows.map((r) => ({ ...r, rows: r.rows > 20_000 }))).toEqual(
        ['90 days', '1 year 1 mon', '2 years', '7 years'].map((period) => ({
          period,
          rows: true,
          early: 0,
          late: 0,
        })),
      );
    });

    it('the three functions and the three restrictive policies take it from retention_cut(now(), …)', async () => {
      const fns = await owner.$queryRaw<{ fn: string; periods: string[]; zones: number }[]>`
        SELECT p.proname::text AS fn,
               ARRAY(SELECT m[1] FROM regexp_matches(
                 p.prosrc, 'retention_cut\\(now\\(\\), interval ''([^'']+)''\\)', 'g') AS m) AS periods,
               (SELECT count(*)::int FROM regexp_matches(p.prosrc, 'AT TIME ZONE', 'gi')) AS zones
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('retention_sms_redact', 'retention_sms_delete', 'retention_audit_delete')
        ORDER BY 1`;
      expect(fns).toEqual([
        { fn: 'retention_audit_delete', periods: ['7 years', '2 years'], zones: 0 },
        { fn: 'retention_sms_delete', periods: ['13 months'], zones: 0 },
        { fn: 'retention_sms_redact', periods: ['90 days'], zones: 0 },
      ]);
      const policies = await owner.$queryRaw<{ policy: string; expr: string }[]>`
        SELECT c.relname || '.' || p.polname AS policy, pg_get_expr(p.polqual, p.polrelid) AS expr
        FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
        WHERE p.polname IN ('retention_redact_only', 'retention_delete_only')
        ORDER BY 1`;
      expect(policies.map((p) => p.policy)).toEqual([
        'audit_logs.retention_delete_only',
        'sms_logs.retention_delete_only',
        'sms_logs.retention_redact_only',
      ]);
      for (const p of policies) {
        expect(p.expr, p.policy).toMatch(/created_at <= (public\.)?retention_cut\(now\(\),\s/);
        expect(p.expr, p.policy).not.toMatch(/AT TIME ZONE|timezone\(/i);
      }
    });
  });

  it('does nothing for a deleted institute, even signed in its context (review round 2, nit 1)', async () => {
    const t = await createTenant(app);
    const ids = await withTenant(app, t.id, async (tx) => ({
      text: await sms(tx, t.id, 'old text', '100 days'),
      row: await sms(tx, t.id, 'old row', '14 months'),
      entry: await audit(tx, t.id, 'student', '3 years'),
    }));
    // The purge (X2b) owns a deleted institute's rows.
    await withTenant(owner, t.id, (tx) =>
      tx.tenant.update({ where: { id: t.id }, data: { status: 'DELETED' } }),
    );
    expect(
      await withTenant(app, t.id, async (tx) => [
        await deleteSms(tx),
        await redact(tx),
        await deleteAudit(tx),
      ]),
    ).toEqual([0, 0, 0]);
    await withTenant(app, t.id, async (tx) => {
      expect(await bodies(tx, [ids.text])).toEqual(['Rafi was absent (old text)']);
      expect(await smsLeft(tx, [ids.row])).toEqual([ids.row]);
      expect(await auditLeft(tx, [ids.entry])).toEqual([ids.entry]);
    });
  });

  it("never touches another institute's rows, and a second run changes nothing", async () => {
    const a = await createTenant(app);
    const b = await createTenant(app);
    const rowsOf = async (tenantId: string) =>
      withTenant(app, tenantId, async (tx) => ({
        text: await sms(tx, tenantId, 'old text', '100 days'),
        row: await sms(tx, tenantId, 'old row', '14 months'),
        entry: await audit(tx, tenantId, 'student', '3 years'),
      }));
    const ra = await rowsOf(a.id);
    const rb = await rowsOf(b.id);
    const run = (tenantId: string) =>
      withTenant(app, tenantId, async (tx) => [
        await deleteSms(tx),
        await redact(tx),
        await deleteAudit(tx),
      ]);

    expect(await run(a.id)).toEqual([1, 1, 1]);
    // B untouched by A's run.
    await withTenant(app, b.id, async (tx) => {
      expect(await bodies(tx, [rb.text])).toEqual(['Rafi was absent (old text)']);
      expect(await smsLeft(tx, [rb.row])).toEqual([rb.row]);
      expect(await auditLeft(tx, [rb.entry])).toEqual([rb.entry]);
    });
    // A again: nothing left to do, nothing changes.
    const before = await withTenant(owner, a.id, (tx) =>
      tx.smsLog.findUniqueOrThrow({ where: { id: ra.text }, select: { updatedAt: true } }),
    );
    expect(await run(a.id)).toEqual([0, 0, 0]);
    const after = await withTenant(owner, a.id, (tx) =>
      tx.smsLog.findUniqueOrThrow({ where: { id: ra.text }, select: { updatedAt: true } }),
    );
    expect(after).toEqual(before);
    expect(await run(b.id)).toEqual([1, 1, 1]);
  });

  it('works in batches of at most p_max rows, each run taking up where the last stopped', async () => {
    const t = await createTenant(app);
    await withTenant(app, t.id, async (tx) => {
      for (let i = 0; i < 5; i++) {
        await audit(tx, t.id, 'student', `${3 + i} years`);
        await sms(tx, t.id, `text ${i}`, `${100 + i} days`);
        await sms(tx, t.id, `row ${i}`, `${14 + i} months`);
      }
    });
    const batches = async (fn: (tx: TenantTx) => Promise<number>) => {
      const counts: number[] = [];
      for (let i = 0; i < 4; i++) counts.push(await withTenant(app, t.id, fn));
      return counts;
    };
    expect(await batches((tx) => deleteAudit(tx, 2))).toEqual([2, 2, 1, 0]);
    expect(await batches((tx) => deleteSms(tx, 2))).toEqual([2, 2, 1, 0]);
    expect(await batches((tx) => redact(tx, 2))).toEqual([2, 2, 1, 0]);
  });

  it('refuses a batch size outside 1 to 10000, and runs only inside an institute context', async () => {
    const t = await createTenant(app);
    for (const fn of ['retention_sms_redact', 'retention_sms_delete', 'retention_audit_delete']) {
      for (const max of [0, 10_001, null]) {
        await expect(
          withTenant(app, t.id, (tx) => tx.$queryRawUnsafe(`SELECT ${fn}($1::int)`, max)),
        ).rejects.toThrow(/p_max/);
      }
      await expect(
        withContext(app, {}, (tx) => tx.$queryRawUnsafe(`SELECT ${fn}(10)`)),
      ).rejects.toThrow(/institute context/);
    }
  });

  describe('privileges', () => {
    it('jantrik_app still cannot delete either log, rewrite the audit log, or change an SMS text or time', async () => {
      const t = await createTenant(app);
      const ids = await withTenant(app, t.id, async (tx) => ({
        text: await sms(tx, t.id, 'x', '100 days', 0, 'QUEUED'),
        entry: await audit(tx, t.id, 'student', '3 years'),
      }));
      const asApp = (sql: string) => withTenant(app, t.id, (tx) => tx.$executeRawUnsafe(sql));
      for (const sql of [
        'DELETE FROM sms_logs',
        'DELETE FROM audit_logs',
        `UPDATE audit_logs SET created_at = now() - interval '9 years'`,
        "UPDATE audit_logs SET entity = 'student'",
        "UPDATE sms_logs SET body = 'x'",
        `UPDATE sms_logs SET created_at = now() - interval '2 years'`,
        "UPDATE sms_logs SET phone = '+8801700000000'",
        'UPDATE sms_logs SET segments = 2',
        "UPDATE sms_logs SET dedupe_key = 'x'",
      ]) {
        await expect(asApp(sql), sql).rejects.toThrow(/permission denied/i);
      }
      // What sending needs still works.
      expect(
        await asApp(
          `UPDATE sms_logs SET status = 'SENT', sent_at = now(), cost_paisa = 35, error = NULL,
           send_after = now(), updated_at = now() WHERE id = '${ids.text}'`,
        ),
      ).toBe(1);
    });

    it('jantrik_app may update exactly the sending columns of sms_logs, and nothing of audit_logs', async () => {
      const rows = await owner.$queryRaw<{ table: string; column: string }[]>`
        SELECT table_name::text AS table, column_name::text AS column
        FROM information_schema.column_privileges
        WHERE grantee = 'jantrik_app' AND privilege_type = 'UPDATE'
          AND table_name IN ('sms_logs', 'audit_logs')
        ORDER BY 1, 2`;
      expect(rows).toEqual(
        ['cost_paisa', 'error', 'send_after', 'sent_at', 'status', 'updated_at'].map((column) => ({
          table: 'sms_logs',
          column,
        })),
      );
      const [table] = await owner.$queryRaw<{ sms: boolean; audit: boolean }[]>`
        SELECT has_table_privilege('jantrik_app', 'sms_logs', 'UPDATE') AS sms,
               has_table_privilege('jantrik_app', 'audit_logs', 'UPDATE') AS audit`;
      expect(table).toEqual({ sms: false, audit: false });
    });

    it("jantrik_auth's restrictive policies hold to each limit to the millisecond", async () => {
      const t = await createTenant(app);
      const marker = SMS_TEXT_REMOVED.replaceAll("'", "''");
      // Rows made as the owner, then the same transaction as jantrik_auth: one now() for both.
      const counts = await withTenant(owner, t.id, async (tx) => {
        const r = {
          textInside: await sms(tx, t.id, 'inside', '90 days', 1),
          textAt: await sms(tx, t.id, 'at', '90 days'),
          rowInside: await sms(tx, t.id, 'row inside', '13 months', 1),
          rowAt: await sms(tx, t.id, 'row at', '13 months'),
          otherInside: await audit(tx, t.id, 'student', '2 years', 1),
          otherAt: await audit(tx, t.id, 'student', '2 years'),
          moneyInside: await audit(tx, t.id, 'fee_payment', '7 years', 1),
          moneyAt: await audit(tx, t.id, 'fee_payment', '7 years'),
        };
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        const run = (sql: string) => tx.$executeRawUnsafe(sql);
        const text = (id: string) =>
          run(`UPDATE sms_logs SET body = '${marker}' WHERE id = '${id}'`);
        return {
          text: [await text(r.textInside), await text(r.textAt)],
          row: [
            await run(`DELETE FROM sms_logs WHERE id = '${r.rowInside}'`),
            await run(`DELETE FROM sms_logs WHERE id = '${r.rowAt}'`),
          ],
          audit: [
            await run(`DELETE FROM audit_logs WHERE id = '${r.otherInside}'`),
            await run(`DELETE FROM audit_logs WHERE id = '${r.otherAt}'`),
            await run(`DELETE FROM audit_logs WHERE id = '${r.moneyInside}'`),
            await run(`DELETE FROM audit_logs WHERE id = '${r.moneyAt}'`),
          ],
        };
      });
      expect(counts).toEqual({ text: [0, 1], row: [0, 1], audit: [0, 1, 0, 1] });
    });

    it('jantrik_auth may only remove what is past its limit (restrictive policies)', async () => {
      const t = await createTenant(app);
      const ids = await withTenant(app, t.id, async (tx) => ({
        recentText: await sms(tx, t.id, 'recent', '80 days'),
        oldText: await sms(tx, t.id, 'old', '100 days'),
        queued: await sms(tx, t.id, 'queued', '100 days', 0, 'QUEUED'),
        recentRow: await sms(tx, t.id, 'recent row', '12 months'),
        recentEntry: await audit(tx, t.id, 'student', '1 year'),
        moneyEntry: await audit(tx, t.id, 'fee_payment', '3 years'),
        oldEntry: await audit(tx, t.id, 'student', '3 years'),
      }));
      const asAuth = (sql: string) =>
        withTenant(owner, t.id, async (tx) => {
          await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
          return tx.$executeRawUnsafe(sql);
        });
      const marker = SMS_TEXT_REMOVED.replaceAll("'", "''");
      expect(
        await asAuth(`UPDATE sms_logs SET body = '${marker}' WHERE id = '${ids.recentText}'`),
      ).toBe(0);
      expect(
        await asAuth(`UPDATE sms_logs SET body = '${marker}' WHERE id = '${ids.queued}'`),
      ).toBe(0);
      await expect(
        asAuth(`UPDATE sms_logs SET body = 'other' WHERE id = '${ids.oldText}'`),
      ).rejects.toThrow(/row-level security/i);
      await expect(
        asAuth(`UPDATE sms_logs SET status = 'FAILED' WHERE id = '${ids.oldText}'`),
      ).rejects.toThrow(/permission denied/i);
      expect(await asAuth(`DELETE FROM sms_logs WHERE id = '${ids.recentRow}'`)).toBe(0);
      expect(await asAuth(`DELETE FROM audit_logs WHERE id = '${ids.recentEntry}'`)).toBe(0);
      expect(await asAuth(`DELETE FROM audit_logs WHERE id = '${ids.moneyEntry}'`)).toBe(0);
      // What is past its limit: allowed.
      expect(
        await asAuth(`UPDATE sms_logs SET body = '${marker}' WHERE id = '${ids.oldText}'`),
      ).toBe(1);
      expect(await asAuth(`DELETE FROM audit_logs WHERE id = '${ids.oldEntry}'`)).toBe(1);
    });

    it('the functions: jantrik_auth definers, pinned search_path, run by jantrik_app only', async () => {
      const rows = await owner.$queryRaw<
        { fn: string; owner: string; definer: boolean; pinned: boolean; runners: string[] }[]
      >`
        SELECT p.proname::text AS fn, pg_get_userbyid(p.proowner)::text AS owner,
               p.prosecdef AS definer,
               'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS pinned,
               ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                                'jantrik_ingest_app', 'jantrik_login_app']) AS r
                     WHERE has_function_privilege(r, p.oid, 'EXECUTE')
                       AND (r <> 'public' OR EXISTS (
                         SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                         WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))
                     ORDER BY 1) AS runners
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'retention\\_%'
          AND p.proname <> 'retention_cut'
        ORDER BY 1`;
      expect(rows).toEqual(
        [
          'retention_audit_delete',
          'retention_institutes',
          'retention_sms_delete',
          'retention_sms_redact',
        ].map((fn) => ({
          fn,
          owner: 'jantrik_auth',
          definer: true,
          pinned: true,
          runners: ['jantrik_app'],
        })),
      );
      // The cut-off (review round 2, MF1): arithmetic on its two arguments, no table read and no
      // definer, so any role may compute it.
      const [cut] = await owner.$queryRaw<{ definer: boolean; volatility: string; lang: string }[]>`
        SELECT p.prosecdef AS definer, p.provolatile::text AS volatility, l.lanname::text AS lang
        FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
        WHERE p.oid = 'public.retention_cut(timestamptz, interval)'::regprocedure`;
      expect(cut).toEqual({ definer: false, volatility: 'i', lang: 'sql' });
    });
  });

  describe('the institutes the daily job visits (retention_institutes)', () => {
    it('lists every institute, and only outside any institute or person context', async () => {
      const a = await createTenant(app);
      const b = await createTenant(app);
      const ids = await withContext(
        app,
        {},
        (tx) =>
          tx.$queryRaw<
            { id: string }[]
          >`SELECT institute_id::text AS id FROM retention_institutes()`,
      );
      expect(ids.map((r) => r.id)).toEqual(expect.arrayContaining([a.id, b.id]));
      await expect(
        withTenant(app, a.id, (tx) => tx.$queryRaw`SELECT * FROM retention_institutes()`),
      ).rejects.toThrow(/outside any context/);
      // A person's own context (no institute) is refused too.
      await expect(
        withContext(
          app,
          { userId: randomUUID() },
          (tx) => tx.$queryRaw`SELECT * FROM retention_institutes()`,
        ),
      ).rejects.toThrow(/outside any context/);
    });

    it('skips deleted institutes (the purge owns them)', async () => {
      const kept = await createTenant(app, { status: 'ARCHIVED' });
      const deleted = await createTenant(app);
      await withTenant(owner, deleted.id, (tx) =>
        tx.tenant.update({ where: { id: deleted.id }, data: { status: 'DELETED' } }),
      );
      const ids = (
        await withContext(
          app,
          {},
          (tx) =>
            tx.$queryRaw<
              { id: string }[]
            >`SELECT institute_id::text AS id FROM retention_institutes()`,
        )
      ).map((r) => r.id);
      expect(ids).toContain(kept.id);
      expect(ids).not.toContain(deleted.id);
    });

    it('accepted (X3-c): a request that clears its own context can list the ids', async () => {
      // set_config('app.context', '', true) is the empty context, which any SQL in a request may
      // set; the function then answers. It returns institute ids only (auth_resolve_tenant
      // already turns any slug into its id), so this is accepted, not closed.
      const t = await createTenant(app);
      const ids = await withTenant(app, t.id, async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.context', '', true)`;
        return tx.$queryRaw<
          { id: string }[]
        >`SELECT institute_id::text AS id FROM retention_institutes()`;
      });
      expect(ids.map((r) => r.id)).toContain(t.id);
    });
  });

  it('a partial index finds the SMS texts not yet removed (the daily redaction and its check)', async () => {
    const [index] = await owner.$queryRaw<{ def: string }[]>`
      SELECT pg_get_indexdef(i.indexrelid) AS def
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relname = 'sms_logs_text_kept'`;
    expect(index?.def).toContain('(tenant_id, created_at)');
    expect(index?.def).toContain(`WHERE (body <> '${SMS_TEXT_REMOVED}'::text)`);
  });

  describe('the classification of audit entities', () => {
    it("the database's two-year list is exactly the OTHER entities", async () => {
      const [row] = await app.$queryRaw<{ list: string[] }[]>`
        SELECT audit_two_year_entities() AS list`;
      expect([...row!.list].sort()).toEqual([...AUDIT_TWO_YEAR_ENTITIES]);
      expect(AUDIT_TWO_YEAR_ENTITIES).toContain('attendance_session');
      expect(AUDIT_TWO_YEAR_ENTITIES).not.toContain('fee_payment');
    });

    it('a published merit list and a promotion are results (review round 1, MF1 and SF1)', () => {
      const classOf = (e: string) => (AUDIT_ENTITIES as Record<string, string>)[e];
      expect(classOf('admission_merit_move_up')).toBe('MONEY_MARKS');
      expect(classOf('promotion_run')).toBe('MONEY_MARKS');
      // Review round 2 (SF2): a staff decision on an application (it can free a seat).
      expect(classOf('admission_decision')).toBe('MONEY_MARKS');
      // An application's own entries (its form: the applicant's personal data) stay 2 years.
      expect(classOf('admission_application')).toBe('OTHER');
    });

    it('the entries the app reads back are kept 7 years (review round 2, SF1)', async () => {
      // Who a device still holds under an ID nobody holds is read from these.
      for (const e of ['device_person', 'device_people_batch']) {
        expect((AUDIT_ENTITIES as Record<string, string>)[e], e).toBe('READ_BY_APP');
        expect(AUDIT_TWO_YEAR_ENTITIES, e).not.toContain(e);
      }
      const [row] = await app.$queryRaw<{ list: string[] }[]>`
        SELECT audit_two_year_entities() AS list`;
      expect(row!.list).not.toContain('device_person');
      expect(row!.list).not.toContain('device_people_batch');
    });

    it('every entity a database function writes to the audit log is classified', async () => {
      const INSERT = String.raw`INSERT INTO (public\.)?audit_logs\s*\(`;
      const ENTITY = String.raw`INSERT INTO (?:public\.)?audit_logs\s*\([^)]*\)\s*VALUES\s*\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*'([a-z_]+)'`;
      const rows = await owner.$queryRaw<{ fn: string; inserts: number; entities: string[] }[]>`
        SELECT p.proname::text AS fn,
               (SELECT count(*)::int FROM regexp_matches(p.prosrc, ${INSERT}, 'gi')) AS inserts,
               ARRAY(SELECT m[1] FROM regexp_matches(p.prosrc, ${ENTITY}, 'gi') AS m) AS entities
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc ~* ${INSERT}`;
      expect(rows.length).toBeGreaterThanOrEqual(10);
      // Each insert names its entity as a literal the check can read.
      expect(rows.filter((r) => r.entities.length !== r.inserts)).toEqual([]);
      const unclassified = rows.flatMap((r) =>
        r.entities.filter((e) => !(e in AUDIT_ENTITIES)).map((e) => `${r.fn}: ${e}`),
      );
      expect(unclassified).toEqual([]);
    });
  });
});
