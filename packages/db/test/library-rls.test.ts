import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createStudent, createTenant, randomPhone } from './helpers.js';

// Phase 2 item 4, the library (docs/plans/phase2.md → P2-4): forced RLS on the six library tables
// in two institutes; every composite key stays inside the institute (the category, the title, the
// copy with its title, the student, the staff member's profile); the grants (nothing is deleted, a
// loan's history columns never change, a copy keeps its number); the CHECKs; one open loan per
// copy. Runs as jantrik_app.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const FK = /foreign key/i;
const UNIQUE = /Unique constraint/i;

interface Side {
  tenantId: string;
  userId: string;
  studentId: string;
  categoryId: string;
  titleId: string;
  copyId: string;
}

describe('library RLS', () => {
  let app: PrismaClient;
  let a: Side;
  let b: Side;

  /** An institute with a staff member (membership and profile), a student, a category, a title. */
  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app)).id;
    const { student } = await createStudent(app, tenantId, `S-${randomUUID().slice(0, 6)}`);
    return withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Keeper');
      await tx.membership.create({ data: { tenantId, userId, role: 'TEACHER' } });
      await tx.staffProfile.create({
        data: { tenantId, userId, name: 'Keeper', phone: randomPhone() },
      });
      const category = await tx.libraryCategory.create({
        data: { tenantId, nameBn: 'বিজ্ঞান', nameEn: 'Science' },
      });
      const title = await tx.libraryTitle.create({
        data: { tenantId, title: 'আমার বাংলা বই', categoryId: category.id, createdById: userId },
      });
      const copy = await tx.libraryCopy.create({
        data: { tenantId, titleId: title.id, accessionNo: 'L-000001', createdById: userId },
      });
      return {
        tenantId,
        userId,
        studentId: student.id,
        categoryId: category.id,
        titleId: title.id,
        copyId: copy.id,
      };
    });
  };

  const loanData = (s: Side, over: Record<string, unknown> = {}) => ({
    tenantId: s.tenantId,
    copyId: s.copyId,
    titleId: s.titleId,
    studentId: s.studentId,
    issuedOn: new Date('2026-10-01'),
    dueOn: new Date('2026-10-15'),
    issuedById: s.userId,
    ...over,
  });
  const loan = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) => tx.libraryLoan.create({ data: loanData(s, over) }));
  const copy = (s: Side, accessionNo: string, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.libraryCopy.create({
        data: {
          tenantId: s.tenantId,
          titleId: s.titleId,
          accessionNo,
          createdById: s.userId,
          ...over,
        },
      }),
    );
  const closed = (s: Side) => ({
    closedAt: new Date(),
    closedOn: new Date('2026-10-10'),
    closedById: s.userId,
    closedAs: 'RETURNED' as const,
  });

  beforeAll(async () => {
    app = appClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; B sees, changes and writes none of A's rows", async () => {
    const l = await loan(a, closed(a));
    const settings = await withTenant(app, a.tenantId, (tx) =>
      tx.librarySettings.create({ data: { tenantId: a.tenantId } }),
    );
    const keeper = await withTenant(app, a.tenantId, (tx) =>
      tx.libraryKeeper.create({
        data: { tenantId: a.tenantId, userId: a.userId, addedById: a.userId },
      }),
    );
    expect(await app.libraryLoan.findMany()).toEqual([]);
    expect(await app.libraryTitle.findMany()).toEqual([]);
    expect(await app.libraryCopy.findMany()).toEqual([]);
    expect(await app.librarySettings.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.libraryLoan.findMany({ where: { id: l.id } })).toEqual([]);
      expect(await tx.libraryTitle.findMany({ where: { id: a.titleId } })).toEqual([]);
      expect(await tx.libraryCopy.findMany({ where: { id: a.copyId } })).toEqual([]);
      expect(await tx.libraryCategory.findMany({ where: { id: a.categoryId } })).toEqual([]);
      expect(await tx.librarySettings.findMany({ where: { id: settings.id } })).toEqual([]);
      expect(await tx.libraryKeeper.findMany({ where: { id: keeper.id } })).toEqual([]);
      expect(
        (await tx.libraryCopy.updateMany({ where: { id: a.copyId }, data: { state: 'LOST' } }))
          .count,
      ).toBe(0);
      expect(
        (await tx.libraryTitle.updateMany({ where: { id: a.titleId }, data: { title: 'x' } }))
          .count,
      ).toBe(0);
      expect(
        (
          await tx.librarySettings.updateMany({
            where: { id: settings.id },
            data: { lastAccessionNo: 99 },
          })
        ).count,
      ).toBe(0);
    });
    // B cannot write a row into A.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.libraryCategory.create({ data: { tenantId: a.tenantId, nameBn: 'অন্য' } }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.libraryTitle.create({
          data: { tenantId: a.tenantId, title: 'অন্য', createdById: b.userId },
        }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.librarySettings.create({ data: { tenantId: a.tenantId } }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.libraryLoan.create({ data: loanData(a) })),
    ).rejects.toThrow(RLS);
  });

  it("B's rows cannot point at A's category, title, copy, student or staff member", async () => {
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.libraryTitle.create({
          data: {
            tenantId: b.tenantId,
            title: 'x',
            categoryId: a.categoryId,
            createdById: b.userId,
          },
        }),
      ),
    ).rejects.toThrow(FK);
    await expect(copy(b, 'L-000900', { titleId: a.titleId })).rejects.toThrow(FK);
    await expect(loan(b, { copyId: a.copyId, titleId: a.titleId })).rejects.toThrow(FK);
    await expect(loan(b, { studentId: a.studentId })).rejects.toThrow(FK);
    // A's staff member has no profile in B: the composite key refuses them as B's borrower or keeper.
    await expect(loan(b, { studentId: null, staffUserId: a.userId })).rejects.toThrow(FK);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.libraryKeeper.create({
          data: { tenantId: b.tenantId, userId: a.userId, addedById: b.userId },
        }),
      ),
    ).rejects.toThrow(FK);
    // A loan's title is its copy's: another title of the same institute is refused.
    const other = await withTenant(app, a.tenantId, (tx) =>
      tx.libraryTitle.create({
        data: { tenantId: a.tenantId, title: 'অন্য বই', createdById: a.userId },
      }),
    );
    await expect(loan(a, { titleId: other.id })).rejects.toThrow(FK);
  });

  it('nothing is deleted; a loan keeps its history, a copy its number and title', async () => {
    const c = await copy(a, 'L-000100');
    const l = await loan(a, { copyId: c.id });
    const t = a.tenantId;
    await expect(
      withTenant(app, t, (tx) => tx.libraryLoan.delete({ where: { id: l.id } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.libraryCopy.delete({ where: { id: c.id } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.libraryTitle.delete({ where: { id: a.titleId } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.libraryCategory.delete({ where: { id: a.categoryId } })),
    ).rejects.toThrow(DENIED);
    for (const data of [
      { studentId: b.studentId },
      { issuedOn: new Date('2026-09-01') },
      { issuedById: b.userId },
      { copyId: a.copyId },
    ]) {
      await expect(
        withTenant(app, t, (tx) => tx.libraryLoan.update({ where: { id: l.id }, data })),
      ).rejects.toThrow(DENIED);
    }
    await expect(
      withTenant(app, t, (tx) =>
        tx.libraryCopy.update({ where: { id: c.id }, data: { accessionNo: 'L-000101' } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) =>
        tx.libraryTitle.update({ where: { id: a.titleId }, data: { createdById: b.userId } }),
      ),
    ).rejects.toThrow(DENIED);
    // The columns that do change, change: a renewal, then the return.
    await withTenant(app, t, (tx) =>
      tx.libraryLoan.update({
        where: { id: l.id },
        data: { dueOn: new Date('2026-10-29'), renewals: 1, lastRenewedAt: new Date() },
      }),
    );
    await withTenant(app, t, (tx) =>
      tx.libraryLoan.update({ where: { id: l.id }, data: { ...closed(a), closeNote: 'ঠিক আছে' } }),
    );
  });

  it('one open loan per copy; a closed one does not count', async () => {
    const c = await copy(a, 'L-000200');
    await loan(a, { copyId: c.id, ...closed(a) });
    await loan(a, { copyId: c.id });
    await expect(loan(a, { copyId: c.id })).rejects.toThrow(UNIQUE);
    // The same number twice in one institute is refused; in another it is its own.
    await expect(copy(a, 'L-000200')).rejects.toThrow(UNIQUE);
    await copy(b, 'L-000200');
  });

  it('the CHECKs: one borrower, dates, closing all at once, the number, the ISBN, the rules', async () => {
    const c = await copy(a, 'L-000300');
    await expect(loan(a, { copyId: c.id, staffUserId: a.userId })).rejects.toThrow(CHECK);
    await expect(loan(a, { copyId: c.id, studentId: null })).rejects.toThrow(CHECK);
    await expect(loan(a, { copyId: c.id, dueOn: new Date('2026-09-30') })).rejects.toThrow(CHECK);
    await expect(
      loan(a, { copyId: c.id, closedAt: new Date(), closedAs: 'RETURNED' }),
    ).rejects.toThrow(CHECK);
    await expect(loan(a, { copyId: c.id, closeNote: 'x' })).rejects.toThrow(CHECK);
    await expect(loan(a, { copyId: c.id, renewals: 1 })).rejects.toThrow(CHECK);
    // A staff member of A borrows too (exactly one borrower).
    await loan(a, { copyId: c.id, studentId: null, staffUserId: a.userId });

    for (const bad of ['l-000001', ' L-1', 'L 1', '-L1', 'L-০১', `L-${'1'.repeat(30)}`]) {
      await expect(copy(a, bad), bad).rejects.toThrow(CHECK);
    }
    await copy(a, 'LIB/2024.7-12');

    const title = (over: Record<string, unknown>) =>
      withTenant(app, a.tenantId, (tx) =>
        tx.libraryTitle.create({
          data: { tenantId: a.tenantId, title: 'বই', createdById: a.userId, ...over },
        }),
      );
    for (const isbn of ['978-0-306-40615-7', '97803064061', '123456789x', '1234567890123']) {
      await expect(title({ isbn }), isbn).rejects.toThrow(CHECK);
    }
    await title({ isbn: '9780306406157' });
    await title({ isbn: '080442957X' });
    await expect(title({ title: ' বই' })).rejects.toThrow(CHECK);
    await expect(title({ language: 'fr' })).rejects.toThrow(CHECK);
    await expect(title({ publishedYear: 99 })).rejects.toThrow(CHECK);

    const settings = (over: Record<string, unknown>) =>
      withTenant(app, b.tenantId, (tx) =>
        tx.librarySettings.upsert({
          where: { tenantId: b.tenantId },
          create: { tenantId: b.tenantId, ...over },
          update: over,
        }),
      );
    await expect(settings({ studentLoanDays: 0 })).rejects.toThrow(CHECK);
    await expect(settings({ staffMaxLoans: 51 })).rejects.toThrow(CHECK);
    await expect(settings({ maxRenewals: 11 })).rejects.toThrow(CHECK);
    await expect(settings({ accessionPrefix: 'l' })).rejects.toThrow(CHECK);
    await settings({ accessionPrefix: 'LIB', lastAccessionNo: 12 });

    // A keeper is removed with who removed them, or not at all.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.libraryKeeper.create({
          data: {
            tenantId: b.tenantId,
            userId: b.userId,
            addedById: b.userId,
            removedAt: new Date(),
          },
        }),
      ),
    ).rejects.toThrow(CHECK);
  });
});
