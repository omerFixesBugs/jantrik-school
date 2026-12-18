import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// Phase 2 item 3, the admission CRM (docs/plans/phase2.md → P2-3): forced RLS on
// admission_lead_sources, admission_leads and admission_lead_activities in two institutes; every
// composite key stays inside the institute (the class, the source, the counselor's staff profile,
// the application, the lead); the grants (a source and a lead are never deleted, the timeline is
// append-only); the CHECKs and the one-live-lead index. Runs as jantrik_app.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const FK = /foreign key/i;
const UNIQUE = /Unique constraint/i;

interface Side {
  tenantId: string;
  userId: string;
  classLevelId: string;
  sourceId: string;
}

describe('admission leads RLS', () => {
  let app: PrismaClient;
  let a: Side;
  let b: Side;

  /** An institute with a staff member (membership and profile), a source and its first class. */
  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app)).id;
    return withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Counselor');
      await tx.membership.create({ data: { tenantId, userId, role: 'STAFF' } });
      await tx.staffProfile.create({
        data: { tenantId, userId, name: 'Counselor', phone: randomPhone() },
      });
      const classLevel = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const source = await tx.admissionLeadSource.create({
        data: { tenantId, nameBn: 'ফোন কল', nameEn: 'Phone call' },
      });
      return { tenantId, userId, classLevelId: classLevel.id, sourceId: source.id };
    });
  };

  const leadData = (s: Side, over: Record<string, unknown> = {}) => ({
    tenantId: s.tenantId,
    childName: 'রাফি',
    nameKey: 'রাফি',
    phone: randomPhone(),
    classLevelId: s.classLevelId,
    sourceId: s.sourceId,
    createdById: s.userId,
    ...over,
  });
  const lead = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) => tx.admissionLead.create({ data: leadData(s, over) }));

  beforeAll(async () => {
    app = appClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; B sees, changes and writes none of A's rows", async () => {
    const l = await lead(a, { counselorUserId: a.userId });
    const act = await withTenant(app, a.tenantId, (tx) =>
      tx.admissionLeadActivity.create({
        data: {
          tenantId: a.tenantId,
          leadId: l.id,
          kind: 'CALL',
          at: new Date(),
          byUserId: a.userId,
          note: 'ফোন ধরেনি',
          stageBefore: 'NEW',
          stageAfter: 'CONTACTED',
        },
      }),
    );
    expect(await app.admissionLead.findMany()).toEqual([]);
    expect(await app.admissionLeadSource.findMany()).toEqual([]);
    expect(await app.admissionLeadActivity.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.admissionLead.findMany({ where: { id: l.id } })).toEqual([]);
      expect(await tx.admissionLeadSource.findMany({ where: { id: a.sourceId } })).toEqual([]);
      expect(await tx.admissionLeadActivity.findMany({ where: { id: act.id } })).toEqual([]);
      expect(
        (await tx.admissionLead.updateMany({ where: { id: l.id }, data: { note: 'x' } })).count,
      ).toBe(0);
      expect(
        (
          await tx.admissionLeadSource.updateMany({
            where: { id: a.sourceId },
            data: { isActive: false },
          })
        ).count,
      ).toBe(0);
    });
    // B cannot write a row into A, in any of the three tables.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.admissionLeadSource.create({ data: { tenantId: a.tenantId, nameBn: 'অন্য' } }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.admissionLead.create({ data: leadData(a) })),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.admissionLeadActivity.create({
          data: {
            tenantId: a.tenantId,
            leadId: l.id,
            kind: 'CALL',
            at: new Date(),
            byUserId: b.userId,
            note: 'x',
            stageBefore: 'NEW',
            stageAfter: 'CONTACTED',
          },
        }),
      ),
    ).rejects.toThrow(RLS);
  });

  it("B's lead cannot point at A's class, source, counselor or lead", async () => {
    await expect(lead(b, { classLevelId: a.classLevelId })).rejects.toThrow(FK);
    await expect(lead(b, { sourceId: a.sourceId })).rejects.toThrow(FK);
    // A's staff member has no profile in B: the composite key refuses them as B's counselor.
    await expect(lead(b, { counselorUserId: a.userId })).rejects.toThrow(FK);
    const l = await lead(a);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.admissionLeadActivity.create({
          data: {
            tenantId: b.tenantId,
            leadId: l.id,
            kind: 'CALL',
            at: new Date(),
            byUserId: b.userId,
            note: 'x',
            stageBefore: 'NEW',
            stageAfter: 'CONTACTED',
          },
        }),
      ),
    ).rejects.toThrow(FK);
  });

  it("B's lead cannot link A's application or A's cycle", async () => {
    const ids = await withTenant(app, a.tenantId, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const cycle = await tx.admissionCycle.create({
        data: {
          tenantId: a.tenantId,
          academicYearId: year.id,
          nameBn: 'ভর্তি',
          opensAt: new Date('2026-01-01T00:00:00Z'),
          closesAt: new Date('2027-01-31T00:00:00Z'),
        },
      });
      const cc = await tx.admissionCycleClass.create({
        data: { tenantId: a.tenantId, cycleId: cycle.id, classLevelId: a.classLevelId },
      });
      const application = await tx.admissionApplication.create({
        data: {
          tenantId: a.tenantId,
          cycleId: cycle.id,
          cycleClassId: cc.id,
          applicationNo: '2027-0001',
          source: 'STAFF',
          nameBn: 'রাফি',
          nameKey: 'রাফি',
          dateOfBirth: new Date('2019-05-01'),
          gender: 'MALE',
          guardianNameBn: 'করিম',
          guardianRelation: 'FATHER',
          phone: randomPhone(),
          submittedAt: new Date(),
        },
      });
      return { cycleId: cycle.id, applicationId: application.id };
    });
    await expect(lead(b, { cycleId: ids.cycleId })).rejects.toThrow(FK);
    await expect(
      lead(b, { stage: 'APPLIED', applicationId: ids.applicationId, appliedAt: new Date() }),
    ).rejects.toThrow(FK);
    // In A, one lead per application.
    await lead(a, { stage: 'APPLIED', applicationId: ids.applicationId, appliedAt: new Date() });
    await expect(
      lead(a, { stage: 'APPLIED', applicationId: ids.applicationId, appliedAt: new Date() }),
    ).rejects.toThrow(UNIQUE);
  });

  it('a source and a lead are never deleted; the timeline is append-only; the creator stays', async () => {
    const l = await lead(a);
    const act = await withTenant(app, a.tenantId, (tx) =>
      tx.admissionLeadActivity.create({
        data: {
          tenantId: a.tenantId,
          leadId: l.id,
          kind: 'VISIT',
          at: new Date(),
          byUserId: a.userId,
          note: 'এসেছিলেন',
          stageBefore: 'NEW',
          stageAfter: 'VISITED',
        },
      }),
    );
    const t = a.tenantId;
    await expect(
      withTenant(app, t, (tx) => tx.admissionLead.delete({ where: { id: l.id } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.admissionLeadSource.delete({ where: { id: a.sourceId } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) =>
        tx.admissionLeadActivity.update({ where: { id: act.id }, data: { note: 'বদল' } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.admissionLeadActivity.delete({ where: { id: act.id } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) =>
        tx.admissionLead.update({ where: { id: l.id }, data: { createdById: b.userId } }),
      ),
    ).rejects.toThrow(DENIED);
    // The columns that do change, change.
    await withTenant(app, t, (tx) =>
      tx.admissionLead.update({
        where: { id: l.id },
        data: { stage: 'CONTACTED', note: 'আবার ফোন করবেন', counselorUserId: a.userId },
      }),
    );
  });

  it('the CHECKs: the phone, a reason exactly when LOST, APPLIED with its application, no follow-up once closed', async () => {
    await expect(lead(a, { phone: '01711000000' })).rejects.toThrow(CHECK);
    await expect(lead(a, { childName: ' রাফি' })).rejects.toThrow(CHECK);
    await expect(lead(a, { stage: 'LOST' })).rejects.toThrow(CHECK);
    await expect(lead(a, { lostReason: 'অন্য স্কুলে' })).rejects.toThrow(CHECK);
    await lead(a, { stage: 'LOST', lostReason: 'অন্য স্কুলে' });
    await expect(lead(a, { stage: 'APPLIED' })).rejects.toThrow(CHECK);
    await expect(
      lead(a, { stage: 'LOST', lostReason: 'x', nextFollowUpOn: new Date('2027-01-05') }),
    ).rejects.toThrow(CHECK);
    await lead(a, { nextFollowUpOn: new Date('2027-01-05') });
    const l = await lead(a);
    // A contact needs a note; only CONVERTED makes a lead APPLIED.
    const activity = (over: Record<string, unknown>) =>
      withTenant(app, a.tenantId, (tx) =>
        tx.admissionLeadActivity.create({
          data: {
            tenantId: a.tenantId,
            leadId: l.id,
            kind: 'CALL',
            at: new Date(),
            byUserId: a.userId,
            note: 'কথা হয়েছে',
            stageBefore: 'NEW',
            stageAfter: 'CONTACTED',
            ...over,
          },
        }),
      );
    await expect(activity({ note: null })).rejects.toThrow(CHECK);
    await expect(activity({ stageAfter: 'APPLIED' })).rejects.toThrow(CHECK);
    await expect(activity({ kind: 'CONVERTED' })).rejects.toThrow(CHECK);
    await activity({ kind: 'CHANGE', note: null, stageAfter: 'LOST' });
  });

  it('one live lead per phone and child; a lost or applied one does not count', async () => {
    const phone = randomPhone();
    await lead(a, { phone, stage: 'LOST', lostReason: 'আগ্রহ নেই' });
    await lead(a, { phone });
    await expect(lead(a, { phone })).rejects.toThrow(UNIQUE);
    // Another child on the same phone, or the same child in another institute, is fine.
    await lead(a, { phone, childName: 'রিয়া', nameKey: 'রিয়া' });
    await lead(b, { phone });
  });
});
