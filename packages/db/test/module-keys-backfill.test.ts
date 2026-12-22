import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient, createTenant, ownerClient, setSignedContext } from './helpers.js';

// Module keys, the owner's answer of 22 Dec 2026 (docs/plans/phase2.md → Module keys, P2-MK.3):
// every institute that exists at deploy, except a DELETED one, gets ADMISSION_CRM, LIBRARY,
// TRANSPORT and ASSETS on; a row already there is kept; each row written is audited on both
// sides. The migration's own file is run here as the migration role runs it (one script, as the
// schema owner), inside an owner transaction that is always rolled back: the script reaches every
// institute in the database, and other test files' institutes (some lack the rows on purpose)
// must never see it.

const MIGRATION = path.resolve(
  import.meta.dirname,
  '../prisma/migrations/20261222064700_module_keys_on_for_existing/migration.sql',
);
const SQL = readFileSync(MIGRATION, 'utf8');
const KEYS = ['ADMISSION_CRM', 'LIBRARY', 'TRANSPORT', 'ASSETS'] as const;
const ROLLBACK = new Error('rolled back on purpose');

describe('module keys: the four on for existing institutes (migration)', () => {
  let app: PrismaClient;
  let owner: PrismaClient;

  /** An owner transaction that is always rolled back; returns what `fn` returned. */
  const rolledBack = async <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> => {
    let result: { value: T } | undefined;
    await owner
      .$transaction(
        async (tx) => {
          result = { value: await fn(tx) };
          throw ROLLBACK;
        },
        { timeout: 60_000 },
      )
      .catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
    return result!.value;
  };
  const runMigration = (tx: TenantTx) => tx.$executeRawUnsafe(SQL);

  /**
   * The institute's rows for the four (in the enum's order, KEYS') and both audit trails, read as
   * the owner in its context.
   */
  const stateOf = async (tx: TenantTx, tenantId: string) => {
    await setSignedContext(tx, { tenantId });
    const modules = await tx.tenantModule.findMany({
      where: { moduleKey: { in: [...KEYS] } },
      orderBy: { moduleKey: 'asc' },
      select: { moduleKey: true, enabled: true, enabledAt: true },
    });
    const instituteLogs = await tx.auditLog.findMany({
      where: { entity: 'tenant_module' },
      orderBy: { id: 'asc' },
    });
    const platformLogs = await tx.platformAuditLog.findMany({
      where: { targetTenantId: tenantId },
      orderBy: { id: 'asc' },
    });
    return { modules, instituteLogs, platformLogs };
  };

  /** An institute made before the keys: provisioned, then its four rows removed (no row = off). */
  const madeBefore = async (status?: 'ARCHIVED' | 'DELETED') => {
    const t = await createTenant(app);
    await withTenant(owner, t.id, async (tx) => {
      await tx.tenantModule.deleteMany({ where: { moduleKey: { in: [...KEYS] } } });
      if (status) await tx.tenant.update({ where: { id: t.id }, data: { status } });
    });
    return t.id;
  };

  beforeAll(() => {
    app = appClient();
    owner = ownerClient();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it('runs as jantrik_platform and adds no grant, policy, role or function', () => {
    const code = SQL.replace(/--.*$/gm, '');
    expect(code).toMatch(/^\s*SET ROLE jantrik_platform;/);
    expect(code.trimEnd()).toMatch(/RESET ROLE;$/);
    expect(code).not.toMatch(/\b(GRANT|REVOKE|CREATE|ALTER|DROP|POLICY|DELETE)\b/i);
    // Inserts only: a row already there is never changed.
    expect(code).toMatch(/ON CONFLICT \(tenant_id, module_key\) DO NOTHING/);
    expect(code).not.toMatch(/DO\s+UPDATE|UPDATE\s+(public\.)?\w+\s+SET/i);
  });

  it('an institute without rows for the four gets all four on, audited once each on both sides; an ARCHIVED one too', async () => {
    const before = await madeBefore();
    const archived = await madeBefore('ARCHIVED');
    const [a, b] = await rolledBack(async (tx) => {
      await runMigration(tx);
      return [await stateOf(tx, before), await stateOf(tx, archived)];
    });
    for (const [tenantId, s] of [
      [before, a!],
      [archived, b!],
    ] as const) {
      expect(s.modules).toEqual(
        KEYS.map((moduleKey) => ({ moduleKey, enabled: true, enabledAt: expect.any(Date) })),
      );
      expect(
        s.platformLogs.map((l) => [l.actor, l.adminId, l.action, l.entity, l.entityId, l.details]),
      ).toEqual(
        expect.arrayContaining(
          KEYS.map((k) => [
            'CLI',
            null,
            'INSTITUTE_MODULE_ON',
            'tenant_module',
            k,
            { module: k, via: 'migration' },
          ]),
        ),
      );
      expect(s.platformLogs).toHaveLength(KEYS.length);
      expect(s.platformLogs.every((l) => l.ip === null)).toBe(true);
      expect(
        s.instituteLogs.map((l) => [
          l.actorUserId,
          l.entityId,
          l.action,
          l.oldValues,
          l.newValues,
        ]),
      ).toEqual(
        expect.arrayContaining(
          KEYS.map((k) => [
            null,
            tenantId,
            'UPDATE',
            { module: k, enabled: false },
            { module: k, enabled: true, via: 'migration' },
          ]),
        ),
      );
      expect(s.instituteLogs).toHaveLength(KEYS.length);
    }
  });

  it('a row already there, off or on, is kept and not audited; only the missing ones are written', async () => {
    // Made now: an explicit row for each key, ASSETS chosen (on), the other three off.
    const t = await createTenant(app, { modules: ['ATTENDANCE', 'ASSETS'] });
    const kept = await withTenant(owner, t.id, async (tx) => {
      await tx.tenantModule.deleteMany({ where: { moduleKey: 'TRANSPORT' } });
      return tx.tenantModule.findFirstOrThrow({
        where: { moduleKey: 'ASSETS' },
        select: { enabledAt: true },
      });
    });
    const s = await rolledBack(async (tx) => {
      await runMigration(tx);
      return stateOf(tx, t.id);
    });
    expect(s.modules).toEqual([
      { moduleKey: 'ADMISSION_CRM', enabled: false, enabledAt: null },
      { moduleKey: 'LIBRARY', enabled: false, enabledAt: null },
      { moduleKey: 'TRANSPORT', enabled: true, enabledAt: expect.any(Date) },
      { moduleKey: 'ASSETS', enabled: true, enabledAt: kept.enabledAt },
    ]);
    expect(s.platformLogs.map((l) => [l.action, l.entityId])).toEqual([
      ['INSTITUTE_MODULE_ON', 'TRANSPORT'],
    ]);
    expect(s.instituteLogs.map((l) => l.newValues)).toEqual([
      { module: 'TRANSPORT', enabled: true, via: 'migration' },
    ]);
  });

  it('a new institute (an off row for each) keeps the four off, with no audit row', async () => {
    const t = await createTenant(app);
    const s = await rolledBack(async (tx) => {
      await runMigration(tx);
      return stateOf(tx, t.id);
    });
    expect(s.modules).toEqual(
      KEYS.map((moduleKey) => ({ moduleKey, enabled: false, enabledAt: null })),
    );
    expect(s.platformLogs).toEqual([]);
    expect(s.instituteLogs).toEqual([]);
  });

  it('a DELETED institute gets nothing', async () => {
    const deleted = await madeBefore('DELETED');
    const s = await rolledBack(async (tx) => {
      await runMigration(tx);
      return stateOf(tx, deleted);
    });
    expect(s).toEqual({ modules: [], instituteLogs: [], platformLogs: [] });
  });

  it('a second run changes nothing and audits nothing', async () => {
    const before = await madeBefore();
    const [first, second] = await rolledBack(async (tx) => {
      await runMigration(tx);
      const once = await stateOf(tx, before);
      await runMigration(tx);
      return [once, await stateOf(tx, before)];
    });
    expect(first!.modules.every((m) => m.enabled)).toBe(true);
    expect(first!.platformLogs).toHaveLength(KEYS.length);
    expect(first!.instituteLogs).toHaveLength(KEYS.length);
    expect(second).toEqual(first);
  });
});
