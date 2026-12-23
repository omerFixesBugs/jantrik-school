import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrCreateUser,
  withContext,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import { appClient, asKiosk, createTenant, randomPhone } from './helpers.js';

// Phase 2 item 9c, review of #185 (Tier C): a kiosk login's request is signed as its own kind of
// context, the institute and the login and no person, never a job's. Every check that lets "no
// person" through as our own job asks for the job kind now, so a kiosk login's context fails
// closed there. kiosk_credentials has its own guard (who pairs, who revokes, who records a use).
// The other amended checks are tested next to their own tables (broadcasts, exports, payments,
// payroll); the kiosk functions in kiosk-punches.test.ts.

const newHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');

interface Side {
  tenantId: string;
  owner: string;
  admin: string;
  staff: string;
  kioskId: string;
  otherKioskId: string;
}

describe('a kiosk login’s context (9c, review of #185)', () => {
  let app: PrismaClient;
  let s: Side;

  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app, { status: 'ACTIVE', modules: ['ATTENDANCE'] })).id;
    return withTenant(app, tenantId, async (tx) => {
      const member = async (role: 'OWNER' | 'ADMIN' | 'STAFF') => {
        const userId = await findOrCreateUser(tx, randomPhone(), role);
        await tx.membership.create({ data: { tenantId, userId, role } });
        return userId;
      };
      const kiosk = (name: string) =>
        tx.attendanceDevice
          .create({
            data: { tenantId, kind: 'KIOSK', name, direction: 'BOTH' },
            select: { id: true },
          })
          .then((d) => d.id);
      return {
        tenantId,
        owner: await member('OWNER'),
        admin: await member('ADMIN'),
        staff: await member('STAFF'),
        kioskId: await kiosk('Gate kiosk'),
        otherKioskId: await kiosk('Office kiosk'),
      };
    });
  };

  const asPerson = <T>(userId: string, fn: (tx: TenantTx) => Promise<T>) =>
    withContext(app, { tenantId: s.tenantId, userId }, fn);
  const asJob = <T>(fn: (tx: TenantTx) => Promise<T>) => withTenant(app, s.tenantId, fn);

  /** A login of the kiosk, paired by the admin in their own request. */
  const newLogin = (deviceId = s.kioskId) =>
    asPerson(s.admin, (tx) =>
      tx.kioskCredential.create({
        data: {
          tenantId: s.tenantId,
          deviceId,
          tokenHash: newHash(),
          name: 'Gate tablet',
          createdById: s.admin,
        },
        select: { id: true },
      }),
    ).then((c) => c.id);

  beforeAll(async () => {
    app = appClient();
    s = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('names the institute and the login, no person, and is not a job; a job and a person are told apart', async () => {
    const login = randomUUID();
    const read = (tx: TenantTx) =>
      tx.$queryRaw<
        { tenant: string | null; person: string | null; login: string | null; job: boolean }[]
      >`
        SELECT (SELECT app_current_tenant_id())::text AS tenant,
               (SELECT app_current_user_id())::text AS person,
               (SELECT app_current_kiosk_credential_id())::text AS login,
               (SELECT app_current_is_job()) AS job`.then(([row]) => row);
    expect(await asKiosk(app, s.tenantId, read, login)).toEqual({
      tenant: s.tenantId,
      person: null,
      login,
      job: false,
    });
    expect(await asJob(read)).toEqual({
      tenant: s.tenantId,
      person: null,
      login: null,
      job: true,
    });
    expect(await asPerson(s.admin, read)).toEqual({
      tenant: s.tenantId,
      person: s.admin,
      login: null,
      job: false,
    });
    expect(await withContext(app, {}, read)).toEqual({
      tenant: null,
      person: null,
      login: null,
      job: false,
    });
  });

  it('app_current_context() reads the whole context in one check, as the accessors read it (review round 2 of #185, 5)', async () => {
    const login = randomUUID();
    const read = (tx: TenantTx) =>
      tx.$queryRaw<
        {
          tenant: string | null;
          person: string | null;
          kind: string | null;
          login: string | null;
        }[]
      >`
        SELECT c.tenant_id::text AS tenant, c.user_id::text AS person, c.kind,
               c.kiosk_credential_id::text AS login
        FROM public.app_current_context() c`.then(([row]) => row);
    expect(await asKiosk(app, s.tenantId, read, login)).toEqual({
      tenant: s.tenantId,
      person: null,
      kind: 'kiosk',
      login,
    });
    expect(await asJob(read)).toEqual({
      tenant: s.tenantId,
      person: null,
      kind: 'job',
      login: null,
    });
    expect(await asPerson(s.admin, read)).toEqual({
      tenant: s.tenantId,
      person: s.admin,
      kind: 'person',
      login: null,
    });
    expect(await withContext(app, {}, read)).toEqual({
      tenant: null,
      person: null,
      kind: null,
      login: null,
    });
    // A forged context is refused, as by every accessor.
    await expect(
      app.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.context', 'v2:job:x::::1:2:mac', true)`;
        return read(tx as unknown as TenantTx);
      }),
    ).rejects.toThrow(/invalid request context/);
  });

  it('cannot create an import in the owner’s name (P1-J8k): refused as a request is; a job still may', async () => {
    const insert = (tx: TenantTx) =>
      tx.$executeRaw`INSERT INTO student_imports (id, tenant_id, created_by_id, file_name, headers,
                                                  row_count, updated_at)
                     VALUES (${randomUUID()}::uuid, ${s.tenantId}::uuid, ${s.owner}::uuid,
                             'x.xlsx', '[]'::jsonb, 0, now())`;
    await expect(asKiosk(app, s.tenantId, insert)).rejects.toThrow(
      /created by the signed-in person only/,
    );
    expect(await asJob(insert)).toBe(1);
  });

  describe('kiosk_credentials’ guard', () => {
    it('a login is paired by an active OWNER or ADMIN in their own request, as themself, active and unused', async () => {
      const MAKER = /KIOSK_LOGIN_MAKER/;
      const data = (by: string, over: Record<string, unknown> = {}) => ({
        tenantId: s.tenantId,
        deviceId: s.kioskId,
        tokenHash: newHash(),
        name: 'Gate tablet',
        createdById: by,
        ...over,
      });
      await expect(
        asJob((tx) => tx.kioskCredential.create({ data: data(s.admin) })),
      ).rejects.toThrow(MAKER);
      await expect(
        asKiosk(app, s.tenantId, (tx) => tx.kioskCredential.create({ data: data(s.admin) })),
      ).rejects.toThrow(MAKER);
      await expect(
        asPerson(s.admin, (tx) => tx.kioskCredential.create({ data: data(s.owner) })),
      ).rejects.toThrow(MAKER);
      await expect(
        asPerson(s.staff, (tx) => tx.kioskCredential.create({ data: data(s.staff) })),
      ).rejects.toThrow(MAKER);
      for (const over of [
        { revokedAt: new Date(), revokedById: s.admin },
        { lastUsedAt: new Date() },
        { lastIp: '203.0.113.9' },
      ]) {
        await expect(
          asPerson(s.admin, (tx) => tx.kioskCredential.create({ data: data(s.admin, over) })),
          JSON.stringify(Object.keys(over)),
        ).rejects.toThrow(/KIOSK_LOGIN_FRESH/);
      }
      await asPerson(s.admin, (tx) => tx.kioskCredential.create({ data: data(s.admin) }));
      await asPerson(s.owner, (tx) => tx.kioskCredential.create({ data: data(s.owner) }));
    });

    it('revoked once and for good: by the signed person as themself, a job naming no one, or the login itself', async () => {
      const REVOKER = /KIOSK_LOGIN_REVOKER/;
      const revoke = (id: string, by: string | null) => (tx: TenantTx) =>
        tx.kioskCredential.update({
          where: { id },
          data: { revokedAt: new Date(), revokedById: by },
        });
      const one = await newLogin();
      await expect(asPerson(s.admin, revoke(one, s.owner))).rejects.toThrow(REVOKER);
      await expect(asPerson(s.admin, revoke(one, null))).rejects.toThrow(REVOKER);
      await expect(asJob(revoke(one, s.admin))).rejects.toThrow(REVOKER);
      await expect(asKiosk(app, s.tenantId, revoke(one, null))).rejects.toThrow(REVOKER);
      await asPerson(s.admin, revoke(one, s.admin));
      // Never back, never another time or revoker.
      for (const data of [
        { revokedAt: null, revokedById: null },
        { revokedAt: new Date(Date.now() + 60_000) },
        { revokedById: s.owner },
      ]) {
        await expect(
          asPerson(s.owner, (tx) => tx.kioskCredential.update({ where: { id: one }, data })),
          JSON.stringify(data),
        ).rejects.toThrow(/KIOSK_LOGIN_STAYS_REVOKED/);
      }
      await expect(
        asJob((tx) =>
          tx.kioskCredential.update({
            where: { id: one },
            data: { revokedAt: null, revokedById: null },
          }),
        ),
      ).rejects.toThrow(/KIOSK_LOGIN_STAYS_REVOKED/);
      // A job revokes naming no one (an institute closing, say).
      const two = await newLogin();
      await asJob(revoke(two, null));
      // The login gives itself up (a tablet paired again); never another login.
      const three = await newLogin();
      const four = await newLogin();
      await expect(asKiosk(app, s.tenantId, revoke(four, null), three)).rejects.toThrow(REVOKER);
      await asKiosk(app, s.tenantId, revoke(three, null), three);
      const rows = await asJob((tx) =>
        tx.kioskCredential.findMany({
          where: { id: { in: [one, two, three, four] } },
          select: { id: true, revokedAt: true, revokedById: true },
        }),
      );
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(byId[one]).toMatchObject({ revokedById: s.admin, revokedAt: expect.any(Date) });
      expect(byId[two]).toMatchObject({ revokedById: null, revokedAt: expect.any(Date) });
      expect(byId[three]).toMatchObject({ revokedById: null, revokedAt: expect.any(Date) });
      expect(byId[four]).toMatchObject({ revokedById: null, revokedAt: null });
    });

    it('a person revokes only as an active OWNER or ADMIN, as making a login needs (review round 2 of #185, nit 2)', async () => {
      const REVOKER = /KIOSK_LOGIN_REVOKER/;
      const revoke = (id: string, by: string) => (tx: TenantTx) =>
        tx.kioskCredential.update({
          where: { id },
          data: { revokedAt: new Date(), revokedById: by },
        });
      const disabledAdmin = await withTenant(app, s.tenantId, async (tx) => {
        const userId = await findOrCreateUser(tx, randomPhone(), 'Former admin');
        await tx.membership.create({
          data: { tenantId: s.tenantId, userId, role: 'ADMIN', status: 'DISABLED' },
        });
        return userId;
      });
      const one = await newLogin();
      await expect(asPerson(s.staff, revoke(one, s.staff))).rejects.toThrow(REVOKER);
      await expect(asPerson(disabledAdmin, revoke(one, disabledAdmin))).rejects.toThrow(REVOKER);
      await asPerson(s.owner, revoke(one, s.owner));
      const two = await newLogin();
      await asPerson(s.admin, revoke(two, s.admin));
    });

    it('a use is recorded by the login itself or a job, never in a person’s request', async () => {
      const USE = /KIOSK_LOGIN_USE/;
      const use = (id: string) => (tx: TenantTx) =>
        tx.kioskCredential.update({
          where: { id },
          data: { lastUsedAt: new Date(), lastIp: '203.0.113.7', updatedAt: new Date() },
        });
      const login = await newLogin();
      const other = await newLogin();
      await expect(asPerson(s.owner, use(login))).rejects.toThrow(USE);
      await expect(asKiosk(app, s.tenantId, use(login), other)).rejects.toThrow(USE);
      await asKiosk(app, s.tenantId, use(login), login);
      await asJob(use(other));
      // updated_at alone is anyone's.
      await asPerson(s.admin, (tx) =>
        tx.kioskCredential.update({ where: { id: login }, data: { updatedAt: new Date() } }),
      );
    });
  });
});
