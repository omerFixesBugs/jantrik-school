import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// Phase 2 item 6, the asset register (docs/plans/phase2.md → P2-6): forced RLS on the five asset
// tables in two institutes; every composite key stays inside the institute (the category, the
// location, the custodian's staff profile, the asset, a resolved problem of the same asset); the
// grants (nothing is deleted, an asset keeps its tag and creator, the log is append-only but for a
// problem's closing columns); the CHECKs; one tag per institute and one closing per problem. Runs
// as jantrik_app.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const FK = /foreign key/i;
const UNIQUE = /Unique constraint/i;

interface Side {
  tenantId: string;
  userId: string;
  categoryId: string;
  locationId: string;
  assetId: string;
}

describe('asset register RLS', () => {
  let app: PrismaClient;
  let a: Side;
  let b: Side;

  /** An institute with a staff member (membership and profile), a category, a location, an asset. */
  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app)).id;
    return withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Office');
      await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
      await tx.staffProfile.create({
        data: { tenantId, userId, name: 'Office', phone: randomPhone() },
      });
      const category = await tx.assetCategory.create({
        data: { tenantId, nameBn: 'আসবাব', nameEn: 'Furniture' },
      });
      const location = await tx.assetLocation.create({
        data: { tenantId, nameBn: 'অফিস কক্ষ', nameEn: 'Office' },
      });
      const asset = await tx.asset.create({
        data: {
          tenantId,
          tagCode: 'A-000001',
          name: 'চেয়ার',
          categoryId: category.id,
          locationId: location.id,
          custodianUserId: userId,
          createdById: userId,
        },
      });
      return {
        tenantId,
        userId,
        categoryId: category.id,
        locationId: location.id,
        assetId: asset.id,
      };
    });
  };

  const asset = (s: Side, tagCode: string, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.asset.create({
        data: { tenantId: s.tenantId, tagCode, name: 'টেবিল', createdById: s.userId, ...over },
      }),
    );
  const entry = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.assetLogEntry.create({
        data: {
          tenantId: s.tenantId,
          assetId: s.assetId,
          kind: 'NOTE',
          happenedOn: new Date('2026-12-01'),
          byUserId: s.userId,
          note: 'ঠিক আছে',
          ...over,
        } as never,
      }),
    );

  beforeAll(async () => {
    app = appClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; B sees, changes and writes none of A's rows", async () => {
    const note = await entry(a);
    const settings = await withTenant(app, a.tenantId, (tx) =>
      tx.assetSettings.create({ data: { tenantId: a.tenantId } }),
    );
    expect(await app.asset.findMany()).toEqual([]);
    expect(await app.assetLogEntry.findMany()).toEqual([]);
    expect(await app.assetCategory.findMany()).toEqual([]);
    expect(await app.assetLocation.findMany()).toEqual([]);
    expect(await app.assetSettings.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.asset.findMany({ where: { id: a.assetId } })).toEqual([]);
      expect(await tx.assetLogEntry.findMany({ where: { id: note.id } })).toEqual([]);
      expect(await tx.assetCategory.findMany({ where: { id: a.categoryId } })).toEqual([]);
      expect(await tx.assetLocation.findMany({ where: { id: a.locationId } })).toEqual([]);
      expect(await tx.assetSettings.findMany({ where: { id: settings.id } })).toEqual([]);
      expect(
        (await tx.asset.updateMany({ where: { id: a.assetId }, data: { status: 'LOST' } })).count,
      ).toBe(0);
      expect(
        (await tx.assetLocation.updateMany({ where: { id: a.locationId }, data: { nameBn: 'x' } }))
          .count,
      ).toBe(0);
      expect(
        (
          await tx.assetLogEntry.updateMany({
            where: { id: note.id },
            data: { closedAt: new Date(), closedById: b.userId },
          })
        ).count,
      ).toBe(0);
      expect(
        (
          await tx.assetSettings.updateMany({
            where: { id: settings.id },
            data: { lastTagNo: 99 },
          })
        ).count,
      ).toBe(0);
    });
    // B cannot write a row into A.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.assetCategory.create({ data: { tenantId: a.tenantId, nameBn: 'অন্য' } }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.assetLocation.create({ data: { tenantId: a.tenantId, nameBn: 'অন্য' } }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.asset.create({
          data: { tenantId: a.tenantId, tagCode: 'X-1', name: 'x', createdById: b.userId },
        }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.assetSettings.create({ data: { tenantId: a.tenantId } }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.assetLogEntry.create({
          data: {
            tenantId: a.tenantId,
            assetId: a.assetId,
            kind: 'NOTE',
            happenedOn: new Date('2026-12-01'),
            byUserId: b.userId,
            note: 'x',
          },
        }),
      ),
    ).rejects.toThrow(RLS);
  });

  it("B's rows cannot point at A's category, location, custodian, asset or problem", async () => {
    await expect(asset(b, 'B-000010', { categoryId: a.categoryId })).rejects.toThrow(FK);
    await expect(asset(b, 'B-000011', { locationId: a.locationId })).rejects.toThrow(FK);
    // A's staff member has no profile in B: the composite key refuses them as B's custodian.
    await expect(asset(b, 'B-000012', { custodianUserId: a.userId })).rejects.toThrow(FK);
    await expect(entry(b, { assetId: a.assetId })).rejects.toThrow(FK);
    // A RESOLVED entry closes a problem of its own asset only.
    const problem = await entry(a, { kind: 'PROBLEM', note: 'ভাঙা পা' });
    await expect(
      entry(b, { kind: 'RESOLVED', problemId: problem.id, note: 'মেরামত' }),
    ).rejects.toThrow(FK);
    const other = await asset(a, 'A-000500');
    await expect(
      entry(a, { assetId: other.id, kind: 'RESOLVED', problemId: problem.id, note: 'মেরামত' }),
    ).rejects.toThrow(FK);
  });

  it('nothing is deleted; an asset keeps its tag and creator; the log is append-only', async () => {
    const t = a.tenantId;
    const note = await entry(a);
    await expect(
      withTenant(app, t, (tx) => tx.assetLogEntry.delete({ where: { id: note.id } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.asset.delete({ where: { id: a.assetId } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.assetCategory.delete({ where: { id: a.categoryId } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.assetLocation.delete({ where: { id: a.locationId } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) =>
        tx.asset.update({ where: { id: a.assetId }, data: { tagCode: 'A-000002' } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) =>
        tx.asset.update({ where: { id: a.assetId }, data: { createdById: b.userId } }),
      ),
    ).rejects.toThrow(DENIED);
    for (const data of [
      { note: 'বদল' },
      { kind: 'PROBLEM' as const },
      { happenedOn: new Date('2026-11-01') },
      { byUserId: b.userId },
    ]) {
      await expect(
        withTenant(app, t, (tx) => tx.assetLogEntry.update({ where: { id: note.id }, data })),
      ).rejects.toThrow(DENIED);
    }
    // What does change, changes: the asset's details, and a problem's closing.
    await withTenant(app, t, (tx) =>
      tx.asset.update({
        where: { id: a.assetId },
        data: { condition: 'POOR', status: 'IN_REPAIR', nextServiceOn: new Date('2027-01-10') },
      }),
    );
    const problem = await entry(a, { kind: 'PROBLEM', note: 'নড়বড়ে' });
    await withTenant(app, t, (tx) =>
      tx.assetLogEntry.update({
        where: { id: problem.id },
        data: { closedAt: new Date(), closedById: a.userId },
      }),
    );
  });

  it('one tag per institute; one closing per problem', async () => {
    await asset(a, 'A-000200');
    await expect(asset(a, 'A-000200')).rejects.toThrow(UNIQUE);
    await asset(b, 'A-000200');
    const problem = await entry(a, { kind: 'PROBLEM', note: 'আলো জ্বলে না' });
    await entry(a, { kind: 'RESOLVED', problemId: problem.id, note: 'বাল্ব বদলানো' });
    await expect(
      entry(a, { kind: 'RESOLVED', problemId: problem.id, note: 'আবার' }),
    ).rejects.toThrow(UNIQUE);
  });

  it('the CHECKs: the tag, texts, the serial, dates, each kind of entry, the prefix', async () => {
    for (const bad of ['a-000001', ' A-1', 'A 1', '-A1', 'A/1', 'A-০১', `A-${'1'.repeat(17)}`]) {
      await expect(asset(a, bad), bad).rejects.toThrow(CHECK);
    }
    await asset(a, 'OLD.2019-07');
    await asset(a, `A-${'1'.repeat(16)}`);
    await expect(asset(a, 'A-000300', { name: ' চেয়ার' })).rejects.toThrow(CHECK);
    await expect(asset(a, 'A-000301', { name: 'x'.repeat(121) })).rejects.toThrow(CHECK);
    await expect(asset(a, 'A-000302', { serialNo: 'SN ১২৩' })).rejects.toThrow(CHECK);
    await expect(asset(a, 'A-000303', { serialNo: ' SN1' })).rejects.toThrow(CHECK);
    await asset(a, 'A-000304', { serialNo: 'SN-12 ab/9' });
    await expect(asset(a, 'A-000305', { acquiredOn: new Date('1899-12-31') })).rejects.toThrow(
      CHECK,
    );
    await expect(asset(a, 'A-000306', { nextServiceOn: new Date('2101-01-01') })).rejects.toThrow(
      CHECK,
    );
    await expect(asset(a, 'A-000307', { note: 'লাইন\u0007' })).rejects.toThrow(CHECK);
    await asset(a, 'A-000308', { note: 'প্রথম লাইন\nদ্বিতীয় লাইন' });

    // A note on what a person writes; a CHANGE has `changes` and may have no note.
    await expect(entry(a, { note: null })).rejects.toThrow(CHECK);
    await expect(entry(a, { changes: { status: { from: 'IN_USE', to: 'LOST' } } })).rejects.toThrow(
      CHECK,
    );
    await expect(entry(a, { kind: 'CHANGE', note: null })).rejects.toThrow(CHECK);
    await expect(entry(a, { kind: 'CHANGE', note: null, changes: ['status'] })).rejects.toThrow(
      CHECK,
    );
    await entry(a, {
      kind: 'CHANGE',
      note: null,
      changes: { status: { from: 'IN_USE', to: 'LOST' } },
    });
    // RESOLVED exactly with a problem; only a PROBLEM is closed, with who closed it.
    await expect(entry(a, { kind: 'RESOLVED' })).rejects.toThrow(CHECK);
    const problem = await entry(a, { kind: 'PROBLEM', note: 'ফাটল' });
    await expect(entry(a, { problemId: problem.id })).rejects.toThrow(CHECK);
    await expect(entry(a, { closedAt: new Date(), closedById: a.userId })).rejects.toThrow(CHECK);
    await expect(entry(a, { kind: 'PROBLEM', closedAt: new Date() })).rejects.toThrow(CHECK);

    const settings = (over: Record<string, unknown>) =>
      withTenant(app, b.tenantId, (tx) =>
        tx.assetSettings.upsert({
          where: { tenantId: b.tenantId },
          create: { tenantId: b.tenantId, ...over },
          update: over,
        }),
      );
    await expect(settings({ tagPrefix: 'a' })).rejects.toThrow(CHECK);
    await expect(settings({ tagPrefix: 'ABCDEFGHI' })).rejects.toThrow(CHECK);
    await expect(settings({ lastTagNo: -1 })).rejects.toThrow(CHECK);
    await settings({ tagPrefix: 'FUR', lastTagNo: 12 });
    await settings({ tagPrefix: '' });

    const location = (nameBn: string) =>
      withTenant(app, b.tenantId, (tx) =>
        tx.assetLocation.create({ data: { tenantId: b.tenantId, nameBn } }),
      );
    await expect(location('')).rejects.toThrow(CHECK);
    await expect(location('ক'.repeat(61))).rejects.toThrow(CHECK);
    await location('বিজ্ঞানাগার');
    await expect(location('বিজ্ঞানাগার')).rejects.toThrow(UNIQUE);
  });
});
