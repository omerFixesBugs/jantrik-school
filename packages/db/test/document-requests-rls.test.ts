import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, ownerClient } from './helpers.js';

// Guardians' TC and testimonial requests (workload item 2, DR-A; docs/documents.md → Requests):
// forced RLS on document_requests in two institutes, the grants (no DELETE, UPDATE of the decision's
// columns only), one open request per student and kind, and the CHECKs. Runs as jantrik_app.

const DENIED = /permission denied/i;
const CHECK = /check constraint/i;

interface School {
  tenantId: string;
  studentId: string;
  otherStudentId: string;
}

describe('document requests RLS', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: School;
  let b: School;
  let codes = 0;

  const school = async (): Promise<School> => {
    const t = await createTenant(app);
    return withTenant(app, t.id, async (tx) => {
      const student = () =>
        tx.student.create({
          data: { tenantId: t.id, studentCode: `R-${++codes}`, nameEn: `Student ${codes}` },
          select: { id: true },
        });
      const [s1, s2] = [await student(), await student()];
      return { tenantId: t.id, studentId: s1.id, otherStudentId: s2.id };
    });
  };

  const data = (
    s: School,
    over: Partial<Prisma.DocumentRequestUncheckedCreateInput> = {},
  ): Prisma.DocumentRequestUncheckedCreateInput => ({
    tenantId: s.tenantId,
    studentId: s.studentId,
    kind: 'TC',
    details: { reason: 'বাবার বদলি', newInstitute: null },
    ...over,
  });
  const add = (s: School, over: Partial<Prisma.DocumentRequestUncheckedCreateInput> = {}) =>
    withTenant(app, s.tenantId, (tx) => tx.documentRequest.create({ data: data(s, over) }));
  const set = (s: School, id: string, change: Prisma.DocumentRequestUncheckedUpdateInput) =>
    withTenant(app, s.tenantId, (tx) => tx.documentRequest.update({ where: { id }, data: change }));
  const decided = () => ({ decidedAt: new Date() });

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it("no context sees nothing; another institute sees, changes and writes none of A's", async () => {
    const r = await add(a);
    expect(await app.documentRequest.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.documentRequest.findMany()).toEqual([]);
      expect(
        (await tx.documentRequest.updateMany({ data: { status: 'APPROVED', ...decided() } })).count,
      ).toBe(0);
    });
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.documentRequest.create({ data: data(a) })),
    ).rejects.toThrow(/row-level security/i);
    // B's own request naming A's student: the composite key finds nothing.
    await expect(add(b, { studentId: a.studentId })).rejects.toThrow(/Foreign key constraint/i);
    await set(a, r.id, { status: 'CANCELLED', ...decided() });
  });

  it('never deleted; the asked-for columns never change', async () => {
    const r = await add(a, { studentId: a.otherStudentId });
    await expect(
      withTenant(app, a.tenantId, (tx) => tx.documentRequest.delete({ where: { id: r.id } })),
    ).rejects.toThrow(DENIED);
    for (const change of [
      { details: { reason: 'অন্য কারণ', newInstitute: null } },
      { kind: 'TESTIMONIAL' as const },
      { studentId: a.studentId },
      { requestedById: null },
    ]) {
      await expect(set(a, r.id, change)).rejects.toThrow(DENIED);
    }
    await set(a, r.id, { status: 'CANCELLED', ...decided() });
  });

  it('one open request per student and kind; a closed one frees it', async () => {
    const first = await add(a);
    await expect(add(a)).rejects.toThrow(/Unique constraint/i);
    await add(a, { kind: 'TESTIMONIAL', details: { exam: 'SSC', year: 2026 } });
    await set(a, first.id, { status: 'APPROVED', ...decided() });
    await expect(add(a)).rejects.toThrow(/Unique constraint/i);
    await set(a, first.id, { status: 'REJECTED', rejectReason: 'বকেয়া আছে' });
    await add(a);
  });

  it('the CHECKs: details an object of at most 4 KB, a reason only on a rejection, a paper only once issued, a decision once out of REQUESTED', async () => {
    await expect(add(a, { studentId: a.otherStudentId, details: ['x'] })).rejects.toThrow(CHECK);
    await expect(
      add(a, { studentId: a.otherStudentId, details: { reason: 'x'.repeat(5000) } }),
    ).rejects.toThrow(CHECK);
    await expect(
      add(a, { studentId: a.otherStudentId, rejectReason: 'কেন', ...decided() }),
    ).rejects.toThrow(CHECK);
    const r = await add(a, { studentId: a.otherStudentId });
    // Out of REQUESTED needs its decision time; a rejection needs a reason, and not a blank one.
    await expect(set(a, r.id, { status: 'APPROVED' })).rejects.toThrow(CHECK);
    await expect(set(a, r.id, { status: 'REJECTED', ...decided() })).rejects.toThrow(CHECK);
    await expect(
      set(a, r.id, { status: 'REJECTED', rejectReason: '   ', ...decided() }),
    ).rejects.toThrow(CHECK);
    // ISSUED without its paper.
    await expect(set(a, r.id, { status: 'ISSUED', ...decided() })).rejects.toThrow(CHECK);
    await set(a, r.id, { status: 'CANCELLED', ...decided() });
  });
});
