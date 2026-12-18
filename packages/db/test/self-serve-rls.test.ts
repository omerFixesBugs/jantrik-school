import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type ModuleKey, type PrismaClient } from '../src/index.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// Phase 2 item 1, self-serve UX (docs/plans/phase2.md → P2-1): forced RLS on
// setup_checklist_states and module_trial_requests in two institutes, their grants (the checklist
// row is only hidden or shown again, never deleted; a request is never changed or withdrawn by the
// institute), one open request per module, and never CORE. Runs as jantrik_app.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;

describe('self-serve RLS', () => {
  let app: PrismaClient;
  let a: string;
  let b: string;
  let ownerA: string;
  let ownerB: string;

  const OFF_SINCE = new Date('2026-10-01T00:00:00Z');
  const request = (
    tenantId: string,
    requestedById: string,
    moduleKey: ModuleKey = 'HIFZ',
    moduleOffSince = OFF_SINCE,
  ) =>
    withTenant(app, tenantId, (tx) =>
      tx.moduleTrialRequest.create({
        data: { tenantId, moduleKey, requestedById, moduleOffSince },
      }),
    );

  beforeAll(async () => {
    app = appClient();
    a = (await createTenant(app)).id;
    b = (await createTenant(app)).id;
    ownerA = await withTenant(app, a, (tx) => findOrCreateUser(tx, randomPhone(), 'Owner A'));
    ownerB = await withTenant(app, b, (tx) => findOrCreateUser(tx, randomPhone(), 'Owner B'));
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("the checklist row: no context sees nothing; B sees, changes and writes none of A's", async () => {
    const row = await withTenant(app, a, (tx) =>
      tx.setupChecklistState.create({ data: { tenantId: a, hiddenAt: new Date() } }),
    );
    expect(await app.setupChecklistState.findMany()).toEqual([]);
    await withTenant(app, b, async (tx) => {
      expect(await tx.setupChecklistState.findMany()).toEqual([]);
      expect((await tx.setupChecklistState.updateMany({ data: { hiddenAt: null } })).count).toBe(0);
    });
    await expect(
      withTenant(app, b, (tx) => tx.setupChecklistState.create({ data: { tenantId: a } })),
    ).rejects.toThrow(RLS);
    expect(
      await withTenant(app, a, (tx) =>
        tx.setupChecklistState.findUniqueOrThrow({ where: { id: row.id } }),
      ),
    ).toMatchObject({ hiddenAt: expect.any(Date) });
  });

  it('the checklist row is shown again by an update, never deleted; one per institute', async () => {
    const t = (await createTenant(app)).id;
    const row = await withTenant(app, t, (tx) =>
      tx.setupChecklistState.create({ data: { tenantId: t, hiddenAt: new Date() } }),
    );
    await withTenant(app, t, (tx) =>
      tx.setupChecklistState.update({ where: { id: row.id }, data: { hiddenAt: null } }),
    );
    await expect(
      withTenant(app, t, (tx) => tx.setupChecklistState.delete({ where: { id: row.id } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) =>
        tx.setupChecklistState.update({ where: { id: row.id }, data: { createdAt: new Date() } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.setupChecklistState.create({ data: { tenantId: t } })),
    ).rejects.toThrow(/Unique constraint/i);
  });

  it("a request: no context sees nothing; B sees, changes and writes none of A's", async () => {
    const r = await request(a, ownerA);
    expect(await app.moduleTrialRequest.findMany()).toEqual([]);
    await withTenant(app, b, async (tx) => {
      expect(await tx.moduleTrialRequest.findMany()).toEqual([]);
    });
    await expect(
      withTenant(app, b, (tx) =>
        tx.moduleTrialRequest.create({
          data: {
            tenantId: a,
            moduleKey: 'DIARY',
            requestedById: ownerB,
            moduleOffSince: OFF_SINCE,
          },
        }),
      ),
    ).rejects.toThrow(RLS);
    expect(
      await withTenant(app, a, (tx) => tx.moduleTrialRequest.count({ where: { id: r.id } })),
    ).toBe(1);
  });

  it('the institute never changes or withdraws a request', async () => {
    const t = (await createTenant(app)).id;
    const r = await request(t, ownerA, 'PAYROLL');
    await expect(
      withTenant(app, t, (tx) =>
        tx.moduleTrialRequest.update({ where: { id: r.id }, data: { status: 'CLOSED' } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.moduleTrialRequest.delete({ where: { id: r.id } })),
    ).rejects.toThrow(DENIED);
  });

  it('one open request per module, off-period and institute; never CORE', async () => {
    const t = (await createTenant(app)).id;
    await request(t, ownerA, 'ACCOUNTS');
    await expect(request(t, ownerA, 'ACCOUNTS')).rejects.toThrow(/Unique constraint/i);
    // Another module, the same module in another institute, or in a later off-period, is fine.
    await request(t, ownerA, 'BOARDING');
    await request(b, ownerB, 'ACCOUNTS');
    await request(t, ownerA, 'ACCOUNTS', new Date('2026-11-01T00:00:00Z'));
    await expect(
      withTenant(app, t, (tx) =>
        tx.moduleTrialRequest.create({
          data: {
            tenantId: t,
            moduleKey: 'CORE',
            requestedById: ownerA,
            moduleOffSince: OFF_SINCE,
          },
        }),
      ),
    ).rejects.toThrow(/check constraint/i);
  });
});
