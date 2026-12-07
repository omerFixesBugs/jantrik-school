import { createHash, randomUUID } from 'node:crypto';
import { addDays, addMonths, todayIn } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, ownerClient, randomPhone } from './helpers.js';

// The boarding bazar ledger (build program item 8, docs/plans/bazar-ledger.md): forced RLS on
// bazar_entries and bazar_entry_photos in two institutes; the grants (no DELETE, an entry's only
// UPDATE its void columns, photos insert-only); the CHECKs (the day spent inside the window of
// the day recorded, BZ-16); the triggers (created live, never a future day, voided once and
// nothing else, a photo only on a live entry, also while a void is in flight); the photo's
// kind-bound key and the BAZAR_MEMO caps on stored_files. Runs as jantrik_app (and the owner role
// where a rule must hold for it too).

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const CHECK = (name: string) => new RegExp(name);

interface Kitchen {
  tenantId: string;
  userId: string;
}

describe('bazar ledger RLS', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: Kitchen;
  let b: Kitchen;
  const today = () => todayIn('Asia/Dhaka');
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

  const kitchen = async (): Promise<Kitchen> => {
    const tenantId = (await createTenant(app, { modules: ['BOARDING'] })).id;
    return withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Hostel Admin');
      await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
      return { tenantId, userId };
    });
  };
  const inTenant = <T>(k: Kitchen, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, k.tenantId, fn);

  const entryData = (
    k: Kitchen,
    over: Partial<Prisma.BazarEntryUncheckedCreateInput> = {},
  ): Prisma.BazarEntryUncheckedCreateInput => ({
    tenantId: k.tenantId,
    spentOn: day(today()),
    recordedOn: day(today()),
    category: 'BAZAR',
    items: 'চাল ৫০ কেজি, ডাল ১০ কেজি',
    amountPaisa: 450_000,
    method: 'CASH',
    buyerName: 'আব্দুল করিম',
    recordedById: k.userId,
    clientRequestId: randomUUID(),
    ...over,
  });
  const addEntry = (k: Kitchen, over: Partial<Prisma.BazarEntryUncheckedCreateInput> = {}) =>
    inTenant(k, (tx) =>
      tx.bazarEntry.create({ data: entryData(k, over), select: { id: true } }),
    ).then((e) => e.id);

  const memo = (
    tx: TenantTx,
    k: Kitchen,
    opts: { kind?: 'BAZAR_MEMO' | 'LOGO'; mime?: string; size?: number } = {},
  ) => {
    const bytes = new Uint8Array(opts.size ?? 800).fill(7);
    return tx.storedFile
      .create({
        data: {
          tenantId: k.tenantId,
          kind: opts.kind ?? 'BAZAR_MEMO',
          mime: opts.mime ?? (opts.kind === 'LOGO' ? 'image/png' : 'image/jpeg'),
          bytes,
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).update(randomUUID()).digest('hex'),
          width: 1200,
          height: 1600,
        },
        select: { id: true },
      })
      .then((f) => f.id);
  };
  const photoData = (
    k: Kitchen,
    entryId: string,
    fileId: string,
    position: number,
    over: Partial<Prisma.BazarEntryPhotoUncheckedCreateInput> = {},
  ): Prisma.BazarEntryPhotoUncheckedCreateInput => ({
    tenantId: k.tenantId,
    entryId,
    fileId,
    position,
    addedById: k.userId,
    clientRequestId: randomUUID(),
    ...over,
  });
  const voidEntry = (tx: TenantTx, k: Kitchen, id: string, reason = 'ভুল দাম লেখা হয়েছিল') =>
    tx.$executeRaw`UPDATE bazar_entries SET status = 'VOID', voided_at = now(),
      voided_by_id = ${k.userId}::uuid, void_reason = ${reason}, updated_at = now()
      WHERE id = ${id}::uuid`;

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await kitchen();
    b = await kitchen();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it('no context sees nothing', async () => {
    const id = await addEntry(a);
    await inTenant(a, async (tx) => {
      const file = await memo(tx, a);
      await tx.bazarEntryPhoto.create({ data: photoData(a, id, file, 1) });
    });
    expect(await app.bazarEntry.findMany()).toEqual([]);
    expect(await app.bazarEntryPhoto.findMany()).toEqual([]);
  });

  it("another institute sees, changes and writes none of A's rows, and points at none of them", async () => {
    const id = await addEntry(a);
    const fileA = await inTenant(a, (tx) => memo(tx, a));
    const photo = await inTenant(a, (tx) =>
      tx.bazarEntryPhoto.create({ data: photoData(a, id, fileA, 1), select: { id: true } }),
    );
    await inTenant(b, async (tx) => {
      expect(await tx.bazarEntry.findMany({ where: { id } })).toEqual([]);
      expect(await tx.bazarEntryPhoto.findMany({ where: { id: photo.id } })).toEqual([]);
      expect(
        await tx.$executeRaw`UPDATE bazar_entries SET status = 'VOID' WHERE id = ${id}::uuid`,
      ).toBe(0);
    });
    // A's institute written while in B: refused by the policy.
    await expect(inTenant(b, (tx) => tx.bazarEntry.create({ data: entryData(a) }))).rejects.toThrow(
      RLS,
    );
    // B's own photo naming A's entry, or A's file: the composite keys find nothing.
    const entryB = await addEntry(b);
    await expect(
      inTenant(b, async (tx) =>
        tx.bazarEntryPhoto.create({ data: photoData(b, id, await memo(tx, b), 1) }),
      ),
    ).rejects.toThrow(/BAZAR_PHOTO_ENTRY_VOID|Foreign key constraint/);
    await expect(
      inTenant(b, (tx) => tx.bazarEntryPhoto.create({ data: photoData(b, entryB, fileA, 1) })),
    ).rejects.toThrow(FK);
  });

  it('grants: no DELETE; an entry changes only by its void columns; a photo never changes', async () => {
    const id = await addEntry(a);
    const fileId = await inTenant(a, (tx) => memo(tx, a));
    const photo = await inTenant(a, (tx) =>
      tx.bazarEntryPhoto.create({ data: photoData(a, id, fileId, 1), select: { id: true } }),
    );
    await expect(
      inTenant(a, (tx) => tx.$executeRaw`DELETE FROM bazar_entries WHERE id = ${id}::uuid`),
    ).rejects.toThrow(DENIED);
    await expect(
      inTenant(
        a,
        (tx) => tx.$executeRaw`DELETE FROM bazar_entry_photos WHERE id = ${photo.id}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    for (const set of [
      'amount_paisa = 1',
      "items = 'x'",
      "spent_on = '2000-01-01'",
      "recorded_on = '2000-01-01'",
      'buyer_user_id = NULL',
    ]) {
      await expect(
        inTenant(a, (tx) =>
          tx.$executeRawUnsafe(`UPDATE bazar_entries SET ${set} WHERE id = $1::uuid`, id),
        ),
      ).rejects.toThrow(DENIED);
    }
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE bazar_entry_photos SET position = 2 WHERE id = ${photo.id}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    // A file a photo holds cannot be deleted (the key restricts it).
    await expect(
      inTenant(a, (tx) => tx.$executeRaw`DELETE FROM stored_files WHERE id = ${fileId}::uuid`),
    ).rejects.toThrow(/foreign key/i);
  });

  it.each<[string, Partial<Prisma.BazarEntryUncheckedCreateInput>, string]>([
    ['a zero amount', { amountPaisa: 0 }, 'bazar_entries_amount'],
    ['more than ৳10 lakh', { amountPaisa: 100_000_001 }, 'bazar_entries_amount'],
    ['blank items', { items: '   ' }, 'bazar_entries_items'],
    ['items over 500', { items: 'x'.repeat(501) }, 'bazar_entries_items'],
    ['a bidi control in items', { items: 'চাল‮' }, 'bazar_entries_items'],
    ['a reference for cash', { reference: 'ABC123' }, 'bazar_entries_reference'],
    ['a malformed reference', { method: 'BKASH', reference: 'ab c' }, 'bazar_entries_reference'],
    ['no buyer', { buyerName: null }, 'bazar_entries_one_buyer'],
    ['a blank buyer name', { buyerName: '  ' }, 'bazar_entries_buyer_name'],
    ['a shop name over 100', { shopName: 'x'.repeat(101) }, 'bazar_entries_shop_name'],
    ['a note with a control character', { note: 'a\u0007b' }, 'bazar_entries_note'],
    [
      'a day before 2000',
      { spentOn: day('1999-12-31'), recordedOn: day('1999-12-31') },
      'bazar_entries_spent_on',
    ],
  ])('refuses %s', async (_name, over, rule) => {
    await expect(addEntry(a, over)).rejects.toThrow(CHECK(rule));
  });

  it('a staff buyer and a typed one are each fine, never both', async () => {
    await expect(addEntry(a, { buyerName: null, buyerUserId: a.userId })).resolves.toBeTruthy();
    await expect(addEntry(a, { buyerUserId: a.userId })).rejects.toThrow(
      CHECK('bazar_entries_one_buyer'),
    );
    await expect(addEntry(a, { method: 'NAGAD', reference: 'TRX-12345' })).resolves.toBeTruthy();
  });

  it('one request id once per institute (idempotency), and two institutes may share one', async () => {
    const clientRequestId = randomUUID();
    await addEntry(a, { clientRequestId });
    await expect(addEntry(a, { clientRequestId })).rejects.toThrow(UNIQUE);
    await expect(addEntry(b, { clientRequestId })).resolves.toBeTruthy();
  });

  it("never dated after the institute's today (its timezone), and created live only", async () => {
    await expect(addEntry(a, { spentOn: new Date(`${today()}T00:00:00Z`) })).resolves.toBeTruthy();
    await expect(
      addEntry(a, { spentOn: new Date(`${addDays(today(), 1)}T00:00:00Z`) }),
    ).rejects.toThrow(/BAZAR_ENTRY_FUTURE_DATE/);
    await expect(
      addEntry(a, {
        status: 'VOID',
        voidedAt: new Date(),
        voidedById: a.userId,
        voidReason: 'আগেই বাতিল',
      }),
    ).rejects.toThrow(/BAZAR_ENTRY_CREATED_LIVE/);
    // The day it was recorded is never after today either (the API's today, BZ-16).
    await expect(addEntry(a, { recordedOn: day(addDays(today(), 1)) })).rejects.toThrow(
      /BAZAR_ENTRY_RECORDED_FUTURE/,
    );
    // An old day recorded back then: the database allows it (the window is the API's).
    const old = addDays(today(), -400);
    await expect(addEntry(a, { spentOn: day(old), recordedOn: day(old) })).resolves.toBeTruthy();
  });

  it('the day spent lies in the window of the day recorded: its month before to that day (BZ-16)', async () => {
    const recorded = addDays(today(), -60);
    const from = `${addMonths(recorded.slice(0, 7), -1)}-01`;
    const at = (spent: string) => addEntry(a, { spentOn: day(spent), recordedOn: day(recorded) });
    await expect(at(recorded)).resolves.toBeTruthy();
    await expect(at(from)).resolves.toBeTruthy();
    await expect(at(addDays(from, -1))).rejects.toThrow(CHECK('bazar_entries_recorded_on'));
    await expect(at(addDays(recorded, 1))).rejects.toThrow(CHECK('bazar_entries_recorded_on'));
    // Recorded on 31 March: back to 1 February (a short month), never 31 January.
    await expect(
      addEntry(a, { spentOn: day('2025-02-01'), recordedOn: day('2025-03-31') }),
    ).resolves.toBeTruthy();
    await expect(
      addEntry(a, { spentOn: day('2025-01-31'), recordedOn: day('2025-03-31') }),
    ).rejects.toThrow(CHECK('bazar_entries_recorded_on'));
  });

  it('a void is ACTIVE → VOID once, complete, and nothing else changes (the owner role too)', async () => {
    const id = await addEntry(a);
    // Half a void: the CHECK.
    await expect(
      inTenant(
        a,
        (tx) => tx.$executeRaw`UPDATE bazar_entries SET status = 'VOID' WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(CHECK('bazar_entries_void'));
    await expect(inTenant(a, (tx) => voidEntry(tx, a, id, 'না'))).rejects.toThrow(
      CHECK('bazar_entries_void'),
    );
    await inTenant(a, (tx) => voidEntry(tx, a, id));
    await expect(inTenant(a, (tx) => voidEntry(tx, a, id, 'আবার বাতিল'))).rejects.toThrow(
      /BAZAR_ENTRY_VOID_ONLY/,
    );
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE bazar_entries SET status = 'ACTIVE', voided_at = NULL,
            voided_by_id = NULL, void_reason = NULL WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(/BAZAR_ENTRY_VOID_ONLY/);
    const live = await addEntry(a);
    await expect(
      withTenant(
        owner,
        a.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE bazar_entries SET status = 'VOID', voided_at = now(),
            voided_by_id = ${a.userId}::uuid, void_reason = 'ভুল', amount_paisa = 1
            WHERE id = ${live}::uuid`,
      ),
    ).rejects.toThrow(/BAZAR_ENTRY_VOID_ONLY/);
    await expect(
      withTenant(
        owner,
        a.tenantId,
        (tx) => tx.$executeRaw`UPDATE bazar_entries SET items = 'x' WHERE id = ${live}::uuid`,
      ),
    ).rejects.toThrow(/BAZAR_ENTRY_VOID_ONLY/);
  });

  it('photos: a memo file only, positions 1–4 once each, a file once, never on a voided entry', async () => {
    const id = await addEntry(a);
    await inTenant(a, async (tx) => {
      for (const position of [1, 2, 3, 4]) {
        await tx.bazarEntryPhoto.create({
          data: photoData(a, id, await memo(tx, a), position),
        });
      }
    });
    await expect(
      inTenant(a, async (tx) =>
        tx.bazarEntryPhoto.create({ data: photoData(a, id, await memo(tx, a), 5) }),
      ),
    ).rejects.toThrow(CHECK('bazar_entry_photos_position'));
    const other = await addEntry(a);
    await expect(
      inTenant(a, async (tx) =>
        tx.bazarEntryPhoto.create({ data: photoData(a, other, await memo(tx, a), 0) }),
      ),
    ).rejects.toThrow(CHECK('bazar_entry_photos_position'));
    const fileId = await inTenant(a, (tx) => memo(tx, a));
    await inTenant(a, (tx) => tx.bazarEntryPhoto.create({ data: photoData(a, other, fileId, 1) }));
    // The same position twice, the same file twice.
    await expect(
      inTenant(a, async (tx) =>
        tx.bazarEntryPhoto.create({ data: photoData(a, other, await memo(tx, a), 1) }),
      ),
    ).rejects.toThrow(UNIQUE);
    await expect(
      inTenant(a, (tx) => tx.bazarEntryPhoto.create({ data: photoData(a, id, fileId, 1) })),
    ).rejects.toThrow(UNIQUE);
    // A logo is not a memo: as its own kind the key finds no memo; as a memo kind the CHECK.
    const logo = await inTenant(a, (tx) => memo(tx, a, { kind: 'LOGO' }));
    await expect(
      inTenant(a, (tx) => tx.bazarEntryPhoto.create({ data: photoData(a, other, logo, 2) })),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(a, (tx) =>
        tx.bazarEntryPhoto.create({ data: photoData(a, other, logo, 2, { fileKind: 'LOGO' }) }),
      ),
    ).rejects.toThrow(CHECK('bazar_entry_photos_file_kind'));
    // A voided entry takes no photo.
    await inTenant(a, (tx) => voidEntry(tx, a, other));
    await expect(
      inTenant(a, async (tx) =>
        tx.bazarEntryPhoto.create({ data: photoData(a, other, await memo(tx, a), 2) }),
      ),
    ).rejects.toThrow(/BAZAR_PHOTO_ENTRY_VOID/);
  });

  it('a photo added while a void of its entry is in flight waits, then is refused', async () => {
    const id = await addEntry(a);
    const fileId = await inTenant(a, (tx) => memo(tx, a));
    const second = appClient();
    try {
      const results = await Promise.allSettled([
        inTenant(a, async (tx) => {
          await voidEntry(tx, a, id);
          // Hold the void a moment, so the photo's transaction waits for this commit.
          await tx.$executeRaw`SELECT pg_sleep(0.4)`;
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 100));
          return withTenant(second, a.tenantId, (tx) =>
            tx.bazarEntryPhoto.create({ data: photoData(a, id, fileId, 1) }),
          );
        })(),
      ]);
      expect(results[0]!.status).toBe('fulfilled');
      expect(results[1]!.status).toBe('rejected');
      expect(String((results[1] as PromiseRejectedResult).reason)).toMatch(
        /BAZAR_PHOTO_ENTRY_VOID/,
      );
    } finally {
      await second.$disconnect();
    }
  });

  it('a void waits for a photo in flight on its entry (the photo is kept)', async () => {
    const id = await addEntry(a);
    const fileId = await inTenant(a, (tx) => memo(tx, a));
    const second = appClient();
    try {
      const results = await Promise.allSettled([
        inTenant(a, async (tx) => {
          await tx.bazarEntryPhoto.create({ data: photoData(a, id, fileId, 1) });
          await tx.$executeRaw`SELECT pg_sleep(0.4)`;
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 100));
          const started = Date.now();
          await withTenant(second, a.tenantId, (tx) => voidEntry(tx, a, id));
          return Date.now() - started;
        })(),
      ]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      expect((results[1] as PromiseFulfilledResult<number>).value).toBeGreaterThanOrEqual(200);
    } finally {
      await second.$disconnect();
    }
    await inTenant(a, async (tx) => {
      expect(await tx.bazarEntryPhoto.count({ where: { entryId: id } })).toBe(1);
      expect((await tx.bazarEntry.findUniqueOrThrow({ where: { id } })).status).toBe('VOID');
    });
  });

  it('stored_files: a BAZAR_MEMO is a JPEG of at most 256 KB', async () => {
    await expect(inTenant(a, (tx) => memo(tx, a, { size: 262_144 }))).resolves.toMatch(
      /^[0-9a-f-]{36}$/,
    );
    await expect(inTenant(a, (tx) => memo(tx, a, { size: 262_145 }))).rejects.toThrow(
      CHECK('stored_files_size'),
    );
    await expect(inTenant(a, (tx) => memo(tx, a, { mime: 'image/png' }))).rejects.toThrow(
      CHECK('stored_files_mime'),
    );
    // The other kinds keep their own caps.
    await expect(inTenant(a, (tx) => memo(tx, a, { kind: 'LOGO', size: 102_401 }))).rejects.toThrow(
      CHECK('stored_files_size'),
    );
  });
});
