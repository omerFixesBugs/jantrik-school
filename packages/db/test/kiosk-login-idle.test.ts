import { randomBytes } from 'node:crypto';
import { KIOSK_LOGIN_IDLE_DAYS } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrCreateUser,
  withContext,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import { appClient, asKiosk, createTenant, ownerClient, randomPhone } from './helpers.js';

// Phase 2 item 9c, the owner's answer of 23 Dec 2026 (Tier C; docs/plans/phase2.md → P2-9.18): a
// kiosk login unused for KIOSK_LOGIN_IDLE_DAYS days stops working, and the database refuses it on
// its own. Its last use is last_used_at, or created_at if it was never used. One helper,
// kiosk_credential_active(revoked_at, last_used_at, created_at), is the rule everywhere: in
// kiosk_store_punches and kiosk_seen (read under the kiosk's lock), and in kiosk_credentials_guard
// (an ended login records no use, so nothing brings it back). The state is computed: no job marks
// it. The fixtures set last_used_at back as a job, and created_at as the schema owner.

/** A refusal: its SQLSTATE and its message, as the driver reports a raised exception. */
const refused = (sqlState: string, marker: string) =>
  new RegExp(`Code: \`${sqlState}\`\\. Message: \`${marker}`);
const LOGIN_REFUSED = refused('42501', 'KIOSK_LOGIN_REFUSED');
const ENDED = refused('42501', 'KIOSK_LOGIN_ENDED');

/** Yesterday noon in Dhaka: a "now" the kiosk functions take (a "now" in the past is allowed). */
const DAY = new Date(Date.now() + 6 * 3600_000 - 86_400_000).toISOString().slice(0, 10);
const NOON = new Date(`${DAY}T12:00:00+06:00`);
const tap = (u: string) => [{ u, t: `${DAY} 11:59:00`, d: 'IN' }];

const store = (tx: TenantTx, deviceId: string, rows: object[]) =>
  tx.$queryRaw<{ stored: boolean }[]>`
    SELECT * FROM kiosk_store_punches(${deviceId}::uuid, ${NOON}::timestamptz,
      ${JSON.stringify(rows)}::jsonb)`;
const seen = (tx: TenantTx, deviceId: string) =>
  tx.$executeRaw`SELECT kiosk_seen(${deviceId}::uuid, ${NOON}::timestamptz)`;

describe('a kiosk login unused for 30 days (9c, the owner’s answer of 23 Dec)', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let tenantId: string;
  let admin: string;

  /** An active kiosk of the institute (its own punches and last seen). */
  const newKiosk = () =>
    withTenant(app, tenantId, (tx) =>
      tx.attendanceDevice.create({
        data: { tenantId, kind: 'KIOSK', name: 'Gate kiosk', direction: 'BOTH' },
        select: { id: true },
      }),
    ).then((d) => d.id);
  /** A login of the kiosk, paired by the admin in their own request. */
  const newLogin = (deviceId: string) =>
    withContext(app, { tenantId, userId: admin }, (tx) =>
      tx.kioskCredential.create({
        data: {
          tenantId,
          deviceId,
          tokenHash: randomBytes(32).toString('hex'),
          name: 'Gate tablet',
          createdById: admin,
        },
        select: { id: true },
      }),
    ).then((c) => c.id);
  /** Its last use, `ago` (an SQL interval) before the database's now: as a job, as the API may. */
  const lastUsed = (id: string, ago: string) =>
    withTenant(
      app,
      tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE kiosk_credentials SET last_used_at = now() - ${ago}::interval
                       WHERE id = ${id}::uuid`,
    );
  /** Paired `ago` before the database's now (created_at is the schema owner's to change). */
  const pairedAgo = (id: string, ago: string) =>
    withTenant(
      owner,
      tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE kiosk_credentials SET created_at = now() - ${ago}::interval
                       WHERE id = ${id}::uuid`,
    );
  const asLogin = <T>(login: string, fn: (tx: TenantTx) => Promise<T>) =>
    asKiosk(app, tenantId, fn, login);
  const kioskState = (deviceId: string) =>
    withTenant(app, tenantId, async (tx) => ({
      punches: await tx.devicePunch.count({ where: { deviceId } }),
      lastSeenAt: (await tx.attendanceDevice.findUniqueOrThrow({ where: { id: deviceId } }))
        .lastSeenAt,
    }));
  const idle = `${KIOSK_LOGIN_IDLE_DAYS} days`;

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    tenantId = (await createTenant(app, { status: 'ACTIVE', modules: ['ATTENDANCE'] })).id;
    admin = await withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Office');
      await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
      return userId;
    });
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it('the helper: active up to KIOSK_LOGIN_IDLE_DAYS (shared) days after its last use, to the instant; never once revoked', async () => {
    const [row] = await app.$queryRaw<Record<string, boolean>[]>`
      SELECT kiosk_credential_active(NULL, now() - ${idle}::interval, now() - interval '400 days')
               AS used_edge,
             kiosk_credential_active(NULL, now() - ${idle}::interval - interval '1 millisecond',
                                     now()) AS used_past,
             kiosk_credential_active(NULL, NULL, now() - ${idle}::interval) AS never_edge,
             kiosk_credential_active(NULL, NULL, now() - ${idle}::interval - interval '1 millisecond')
               AS never_past,
             kiosk_credential_active(NULL, now(), now() - interval '400 days') AS used_now,
             kiosk_credential_active(now(), now(), now()) AS revoked`;
    expect(row).toEqual({
      used_edge: true,
      used_past: false,
      never_edge: true,
      never_past: false,
      used_now: true,
      revoked: false,
    });
  });

  it('kiosk_store_punches and kiosk_seen refuse a login unused for 30 days and a second, used or never used (42501)', async () => {
    const kiosk = await newKiosk();
    const used = await newLogin(kiosk);
    await lastUsed(used, `${idle} 1 second`);
    const never = await newLogin(kiosk);
    await pairedAgo(never, `${idle} 1 second`);
    for (const login of [used, never]) {
      await expect(
        asLogin(login, (tx) => store(tx, kiosk, tap('901'))),
        login,
      ).rejects.toThrow(LOGIN_REFUSED);
      await expect(
        asLogin(login, (tx) => seen(tx, kiosk)),
        login,
      ).rejects.toThrow(LOGIN_REFUSED);
    }
    expect(await kioskState(kiosk)).toEqual({ punches: 0, lastSeenAt: null });
  });

  it('a second short of 30 days still works, and its use moves the 30 days on', async () => {
    const kiosk = await newKiosk();
    const used = await newLogin(kiosk);
    await lastUsed(used, `${idle} -1 second`);
    const never = await newLogin(kiosk);
    await pairedAgo(never, `${idle} -1 second`);
    for (const login of [used, never]) {
      await asLogin(login, async (tx) => {
        expect(await seen(tx, kiosk)).toBe(1);
        // The API records the use as the login itself, by the same rule (KioskTransaction).
        expect(
          await tx.$executeRaw`
            UPDATE kiosk_credentials SET last_used_at = now(), updated_at = now()
            WHERE id = ${login}::uuid
              AND kiosk_credential_active(revoked_at, last_used_at, created_at)`,
        ).toBe(1);
      });
    }
    const rows = await withTenant(
      app,
      tenantId,
      (tx) =>
        tx.$queryRaw<{ id: string; active: boolean; fresh: boolean }[]>`
          SELECT id::text, kiosk_credential_active(revoked_at, last_used_at, created_at) AS active,
                 now() - last_used_at < interval '1 minute' AS fresh
          FROM kiosk_credentials WHERE device_id = ${kiosk}::uuid ORDER BY created_at, id`,
    );
    expect(rows.map((r) => [r.active, r.fresh])).toEqual([
      [true, true],
      [true, true],
    ]);
    expect(
      (await asLogin(used, (tx) => store(tx, kiosk, tap('902')))).map((r) => r.stored),
    ).toEqual([true]);
  });

  it('an ended login (unused for 30 days, or revoked) records no use, not even its own or a job’s: nothing brings it back', async () => {
    const kiosk = await newKiosk();
    const expired = await newLogin(kiosk);
    await lastUsed(expired, `${idle} 1 second`);
    const revoked = await newLogin(kiosk);
    await withTenant(app, tenantId, (tx) =>
      tx.kioskCredential.update({ where: { id: revoked }, data: { revokedAt: new Date() } }),
    );
    const use = (id: string) => (tx: TenantTx) =>
      tx.kioskCredential.update({
        where: { id },
        data: { lastUsedAt: new Date(), lastIp: '203.0.113.7' },
      });
    for (const login of [expired, revoked]) {
      await expect(asLogin(login, use(login)), login).rejects.toThrow(ENDED);
      await expect(withTenant(app, tenantId, use(login)), login).rejects.toThrow(ENDED);
    }
  });

  it('an expired login is still revoked, by a person (as themself) or a job, and stays revoked', async () => {
    const kiosk = await newKiosk();
    const one = await newLogin(kiosk);
    await lastUsed(one, `${idle} 1 second`);
    const done = await withContext(app, { tenantId, userId: admin }, (tx) =>
      tx.kioskCredential.update({
        where: { id: one },
        data: { revokedAt: new Date(), revokedById: admin },
      }),
    );
    expect(done.revokedById).toBe(admin);
    const two = await newLogin(kiosk);
    await pairedAgo(two, `${idle} 1 second`);
    const byJob = await withTenant(app, tenantId, (tx) =>
      tx.kioskCredential.update({ where: { id: two }, data: { revokedAt: new Date() } }),
    );
    expect(byJob.revokedAt).not.toBeNull();
  });
});
