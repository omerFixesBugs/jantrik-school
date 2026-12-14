import { createHash, randomUUID } from 'node:crypto';
import { addDays, dateToDb, todayIn } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// Photos on diary entries (diary item 11, DI-1, docs/plans/diary-item-11.md): forced RLS on
// diary_entry_images in two institutes; the grants (SELECT, INSERT, DELETE, no UPDATE); the
// photo's kind-bound key to a DIARY_IMAGE file, positions 1–3 once each, a file used once (the
// DIARY_IMAGE caps on stored_files: files-rls.test.ts). Runs as jantrik_app.

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const CHECK = (name: string) => new RegExp(name);

interface School {
  tenantId: string;
  sectionId: string;
  classLevelId: string;
  subjectId: string;
  userId: string;
}

describe('diary photos RLS', () => {
  let app: PrismaClient;
  let a: School;
  let b: School;

  const inTenant = <T>(s: School, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, s.tenantId, fn);

  const school = async (): Promise<School> => {
    const t = await createTenant(app, { modules: ['DIARY'] });
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const subject = await tx.subject.findFirstOrThrow({ where: { classLevelId: level.id } });
      const section = await tx.section.create({
        data: { tenantId: t.id, academicYearId: year.id, classLevelId: level.id, name: 'ক' },
      });
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Teacher', NULL)::text AS id`;
      await tx.membership.create({ data: { tenantId: t.id, userId: user!.id, role: 'TEACHER' } });
      return {
        tenantId: t.id,
        sectionId: section.id,
        classLevelId: level.id,
        subjectId: subject.id,
        userId: user!.id,
      };
    });
  };

  const today = todayIn('Asia/Dhaka');
  let day = 0;
  const addEntry = (s: School) =>
    inTenant(s, (tx) =>
      tx.diaryEntry.create({
        data: {
          tenantId: s.tenantId,
          sectionId: s.sectionId,
          classLevelId: s.classLevelId,
          subjectId: s.subjectId,
          // A fresh past day each call: the one-live-entry indexes never meet by accident.
          entryDate: dateToDb(addDays(today, -300 + day++)),
          kind: 'HOMEWORK',
          body: 'বোর্ডের ছবি দেখো',
          createdById: s.userId,
          updatedById: s.userId,
          lastSubmissionId: randomUUID(),
        },
        select: { id: true },
      }),
    ).then((e) => e.id);

  const file = (
    tx: TenantTx,
    s: School,
    opts: { kind?: 'DIARY_IMAGE' | 'BAZAR_MEMO' | 'LOGO'; mime?: string; size?: number } = {},
  ) => {
    const bytes = new Uint8Array(opts.size ?? 800).fill(7);
    return tx.storedFile
      .create({
        data: {
          tenantId: s.tenantId,
          kind: opts.kind ?? 'DIARY_IMAGE',
          mime: opts.mime ?? (opts.kind === 'LOGO' ? 'image/png' : 'image/jpeg'),
          bytes,
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).update(randomUUID()).digest('hex'),
          width: 1600,
          height: 1200,
        },
        select: { id: true },
      })
      .then((f) => f.id);
  };
  const imageData = (
    s: School,
    entryId: string,
    fileId: string,
    position: number,
    over: Partial<Prisma.DiaryEntryImageUncheckedCreateInput> = {},
  ): Prisma.DiaryEntryImageUncheckedCreateInput => ({
    tenantId: s.tenantId,
    entryId,
    fileId,
    position,
    addedById: s.userId,
    ...over,
  });

  beforeAll(async () => {
    app = appClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; another institute sees, removes and points at none of A's photos", async () => {
    const id = await addEntry(a);
    const fileA = await inTenant(a, (tx) => file(tx, a));
    const image = await inTenant(a, (tx) =>
      tx.diaryEntryImage.create({ data: imageData(a, id, fileA, 1), select: { id: true } }),
    );
    expect(await app.diaryEntryImage.findMany()).toEqual([]);
    await inTenant(b, async (tx) => {
      expect(await tx.diaryEntryImage.findMany({ where: { id: image.id } })).toEqual([]);
      expect(
        await tx.$executeRaw`DELETE FROM diary_entry_images WHERE id = ${image.id}::uuid`,
      ).toBe(0);
    });
    // A's institute written while in B: refused by the policy.
    await expect(
      inTenant(b, (tx) => tx.diaryEntryImage.create({ data: imageData(a, id, fileA, 2) })),
    ).rejects.toThrow(RLS);
    // B's own photo naming A's entry, or A's file: the composite keys find nothing.
    const entryB = await addEntry(b);
    await expect(
      inTenant(b, async (tx) =>
        tx.diaryEntryImage.create({ data: imageData(b, id, await file(tx, b), 1) }),
      ),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(b, (tx) => tx.diaryEntryImage.create({ data: imageData(b, entryB, fileA, 1) })),
    ).rejects.toThrow(FK);
    await inTenant(a, async (tx) => {
      expect(await tx.diaryEntryImage.count({ where: { id: image.id } })).toBe(1);
    });
  });

  it('grants: a photo is added and removed, never changed', async () => {
    const id = await addEntry(a);
    const fileId = await inTenant(a, (tx) => file(tx, a));
    const image = await inTenant(a, (tx) =>
      tx.diaryEntryImage.create({ data: imageData(a, id, fileId, 1), select: { id: true } }),
    );
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE diary_entry_images SET position = 2 WHERE id = ${image.id}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    // Removed: the row, then its file (nothing points at it any more).
    await inTenant(a, async (tx) => {
      await tx.diaryEntryImage.delete({ where: { id: image.id } });
      await tx.storedFile.delete({ where: { id: fileId } });
    });
    await inTenant(a, async (tx) => {
      expect(await tx.diaryEntryImage.count({ where: { entryId: id } })).toBe(0);
    });
  });

  it('a photo: a DIARY_IMAGE file only, positions 1–3 once each, a file once, kept while used', async () => {
    const id = await addEntry(a);
    const other = await addEntry(a);
    for (const position of [1, 2, 3]) {
      await inTenant(a, async (tx) =>
        tx.diaryEntryImage.create({ data: imageData(a, id, await file(tx, a), position) }),
      );
    }
    for (const position of [0, 4]) {
      await expect(
        inTenant(a, async (tx) =>
          tx.diaryEntryImage.create({ data: imageData(a, other, await file(tx, a), position) }),
        ),
      ).rejects.toThrow(CHECK('diary_entry_images_position'));
    }
    const fileId = await inTenant(a, (tx) => file(tx, a));
    await inTenant(a, (tx) => tx.diaryEntryImage.create({ data: imageData(a, other, fileId, 1) }));
    // Position 1 again, or the same file on another entry.
    await expect(
      inTenant(a, async (tx) =>
        tx.diaryEntryImage.create({ data: imageData(a, other, await file(tx, a), 1) }),
      ),
    ).rejects.toThrow(UNIQUE);
    await expect(
      inTenant(a, (tx) => tx.diaryEntryImage.create({ data: imageData(a, id, fileId, 1) })),
    ).rejects.toThrow(UNIQUE);
    // Another kind's file: the kind-bound key, and the CHECK when the kind is named.
    const memo = await inTenant(a, (tx) => file(tx, a, { kind: 'BAZAR_MEMO' }));
    await expect(
      inTenant(a, (tx) => tx.diaryEntryImage.create({ data: imageData(a, other, memo, 2) })),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(a, (tx) =>
        tx.diaryEntryImage.create({
          data: imageData(a, other, memo, 2, { fileKind: 'BAZAR_MEMO' }),
        }),
      ),
    ).rejects.toThrow(CHECK('diary_entry_images_file_kind'));
    // A file a photo uses cannot be deleted first.
    await expect(
      inTenant(a, (tx) => tx.storedFile.delete({ where: { id: fileId } })),
    ).rejects.toThrow(FK);
  });
});
