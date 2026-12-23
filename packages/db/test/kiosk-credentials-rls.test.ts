import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant, ownerClient, randomPhone } from './helpers.js';

// Phase 2 item 9c, a kiosk login without a person (Tier C; docs/plans/phase2.md → P2-9.18):
// forced RLS on kiosk_credentials in two institutes; the composite key to the kiosk stays inside
// the institute; the grants (never deleted; only the use and revoke columns change; the receiver's
// role reads four columns, never the hash); the CHECKs. Runs as jantrik_app.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const FK = /foreign key/i;
const UNIQUE = /Unique constraint/i;

/** A fresh token's SHA-256, hex (what the API stores; the token itself is never stored). */
const newHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');

interface Side {
  tenantId: string;
  userId: string;
  kioskId: string;
}

describe('kiosk credentials RLS', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: Side;
  let b: Side;

  /** An institute with an admin and an active kiosk. */
  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app, { status: 'ACTIVE', modules: ['ATTENDANCE'] })).id;
    return withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Office');
      await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
      const kiosk = await tx.attendanceDevice.create({
        data: { tenantId, kind: 'KIOSK', name: 'Gate kiosk', direction: 'BOTH' },
        select: { id: true },
      });
      return { tenantId, userId, kioskId: kiosk.id };
    });
  };

  const loginData = (s: Side, over: Record<string, unknown> = {}) => ({
    tenantId: s.tenantId,
    deviceId: s.kioskId,
    tokenHash: newHash(),
    name: 'Gate tablet',
    createdById: s.userId,
    ...over,
  });
  const add = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) => tx.kioskCredential.create({ data: loginData(s, over) }));
  const revoked = (s: Side) => ({ revokedAt: new Date(), revokedById: s.userId });

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it("no context sees nothing; B sees, finds by hash, changes and writes none of A's logins", async () => {
    const login = await add(a);
    expect(await app.kioskCredential.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.kioskCredential.findMany({ where: { id: login.id } })).toEqual([]);
      expect(await tx.kioskCredential.count({ where: { tokenHash: login.tokenHash } })).toBe(0);
      expect(
        (await tx.kioskCredential.updateMany({ where: { id: login.id }, data: revoked(b) })).count,
      ).toBe(0);
    });
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.kioskCredential.create({ data: loginData(a, { createdById: b.userId }) }),
      ),
    ).rejects.toThrow(RLS);
    // A still has its login, active, found by its hash.
    const still = await withTenant(app, a.tenantId, (tx) =>
      tx.kioskCredential.findUniqueOrThrow({ where: { tokenHash: login.tokenHash } }),
    );
    expect([still.id, still.revokedAt]).toEqual([login.id, null]);
  });

  it("B's logins cannot point at A's kiosk", async () => {
    await expect(add(b, { deviceId: a.kioskId })).rejects.toThrow(FK);
    await add(b);
  });

  it('a hash is one login in the whole database', async () => {
    const login = await add(a);
    await expect(add(a, { tokenHash: login.tokenHash })).rejects.toThrow(UNIQUE);
    await expect(add(b, { tokenHash: login.tokenHash })).rejects.toThrow(UNIQUE);
  });

  it('nothing is deleted; only the use and revoke columns and updated_at change', async () => {
    const login = await add(a);
    const t = a.tenantId;
    await expect(
      withTenant(app, t, (tx) => tx.kioskCredential.delete({ where: { id: login.id } })),
    ).rejects.toThrow(DENIED);
    for (const data of [
      { tokenHash: newHash() },
      { name: 'Other tablet' },
      { createdById: b.userId },
      { createdAt: new Date() },
    ]) {
      await expect(
        withTenant(app, t, (tx) => tx.kioskCredential.update({ where: { id: login.id }, data })),
        JSON.stringify(data),
      ).rejects.toThrow(DENIED);
    }
    // The kiosk is part of the composite key: moving a login to another kiosk is refused too.
    const other = await withTenant(app, t, (tx) =>
      tx.attendanceDevice.create({
        data: { tenantId: t, kind: 'KIOSK', name: 'Office kiosk', direction: 'BOTH' },
        select: { id: true },
      }),
    );
    await expect(
      withTenant(
        app,
        t,
        (tx) =>
          tx.$executeRaw`UPDATE kiosk_credentials SET device_id = ${other.id}::uuid
                       WHERE id = ${login.id}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    const used = await withTenant(app, t, (tx) =>
      tx.kioskCredential.update({
        where: { id: login.id },
        data: { lastUsedAt: new Date(), lastIp: '203.0.113.7' },
      }),
    );
    expect(used.lastIp).toBe('203.0.113.7');
    const done = await withTenant(app, t, (tx) =>
      tx.kioskCredential.update({ where: { id: login.id }, data: revoked(a) }),
    );
    expect(done.revokedById).toBe(a.userId);
    expect(done.updatedAt.getTime()).toBeGreaterThanOrEqual(login.updatedAt.getTime());
  });

  it('a lowercase hex SHA-256, a plain name, and the revoke all or none', async () => {
    for (const tokenHash of [
      newHash().toUpperCase(),
      newHash().slice(1),
      `${newHash()}0`,
      `${newHash().slice(1)}g`,
      '',
    ]) {
      await expect(add(a, { tokenHash }), tokenHash).rejects.toThrow(
        /kiosk_credentials_token_hash/,
      );
    }
    for (const name of [
      '',
      '   ',
      ' padded',
      'padded ',
      'two\nlines',
      'tab\there',
      'x'.repeat(61),
      '\u202Eevil',
      // The zod schema's marks too (review of #185, nit 8): Arabic letter mark, LRM, RLM, the
      // line and paragraph separators, the byte-order mark.
      'a\u061Cb',
      'a\u200Eb',
      'a\u200Fb',
      'a\u2028b',
      'a\u2029b',
      'a\uFEFFb',
    ]) {
      await expect(add(a, { name }), JSON.stringify(name)).rejects.toThrow(
        /kiosk_credentials_name/,
      );
    }
    await add(a, { name: 'x'.repeat(60) });
    await add(a, { name: 'অফিসের ট্যাব' });
    for (const data of [{ revokedAt: new Date() }, { revokedById: a.userId }]) {
      await expect(add(a, data), JSON.stringify(Object.keys(data))).rejects.toThrow(
        /kiosk_credentials_revoked/,
      );
    }
    const login = await add(a);
    await expect(
      withTenant(app, a.tenantId, (tx) =>
        tx.kioskCredential.update({ where: { id: login.id }, data: { revokedAt: new Date() } }),
      ),
    ).rejects.toThrow(/kiosk_credentials_revoked/);
    // Every message is a CHECK's.
    await expect(add(a, { name: '' })).rejects.toThrow(CHECK);
  });

  it('the grants: jantrik_app reads and adds; the receiver role reads four columns, never the hash; no other login role', async () => {
    const rows = await owner.$queryRaw<{ role: string; col: string; sel: boolean; upd: boolean }[]>`
      SELECT r.role, a.attname AS col,
             has_column_privilege(r.role, 'kiosk_credentials', a.attname, 'SELECT') AS sel,
             has_column_privilege(r.role, 'kiosk_credentials', a.attname, 'UPDATE') AS upd
      FROM unnest(ARRAY['jantrik_app', 'jantrik_ingest']) AS r(role)
      CROSS JOIN pg_attribute a
      WHERE a.attrelid = 'kiosk_credentials'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY 1, 2`;
    const of = (role: string, what: 'sel' | 'upd') =>
      rows.filter((r) => r.role === role && r[what]).map((r) => r.col);
    expect(of('jantrik_app', 'sel')).toEqual(
      rows.filter((r) => r.role === 'jantrik_app').map((r) => r.col),
    );
    expect(of('jantrik_app', 'upd')).toEqual([
      'last_ip',
      'last_used_at',
      'revoked_at',
      'revoked_by_id',
      'updated_at',
    ]);
    expect(of('jantrik_ingest', 'sel')).toEqual(['device_id', 'id', 'revoked_at', 'tenant_id']);
    expect(of('jantrik_ingest', 'upd')).toEqual([]);
    const [table] = await owner.$queryRaw<Record<string, boolean>[]>`
      SELECT has_table_privilege('jantrik_app', 'kiosk_credentials', 'INSERT') AS app_insert,
             has_table_privilege('jantrik_app', 'kiosk_credentials', 'DELETE') AS app_delete,
             has_table_privilege('jantrik_app', 'kiosk_credentials', 'TRUNCATE') AS app_truncate,
             has_table_privilege('jantrik_ingest', 'kiosk_credentials', 'INSERT') AS ingest_insert,
             has_table_privilege('jantrik_ingest_app', 'kiosk_credentials', 'SELECT') AS ingest_app,
             has_table_privilege('jantrik_platform_app', 'kiosk_credentials', 'SELECT') AS platform,
             has_column_privilege('jantrik_platform', 'kiosk_credentials', 'token_hash', 'SELECT')
               AS platform_hash,
             has_table_privilege('jantrik_auth', 'kiosk_credentials', 'SELECT') AS auth`;
    expect(table).toEqual({
      app_insert: true,
      app_delete: false,
      app_truncate: false,
      ingest_insert: false,
      ingest_app: false,
      platform: false,
      platform_hash: false,
      auth: false,
    });
  });
});
