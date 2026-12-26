import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EXIT_TABLES,
  RECYCLE_BIN_TABLES,
  findOrCreateUser,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import { appClient, createTenant, ownerClient, randomPhone } from './helpers.js';

// Phase 2 item 7a, the recycle bin (docs/plans/phase2.md → Item 7a, docs/recycle-bin.md): forced RLS
// on recycle_bin_items in two institutes; the grants (the app never writes an item's times or its
// restore at insert, restores only the two columns, and deletes only through the restrictive policy
// recycle_bin_purge_only: 30 days after the delete, or once the institute is DELETED, for every
// role, the owner too); the CHECKs; one live item per deleted row. Then P2-7a.2: no table that a
// foreign key would empty or unlink when a root row goes is left out of its kind's snapshot, and
// no snapshot table has a column the export leaves out. Rows are made old by inserting them old as
// the owner (X3-g's way), never by moving the clock.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const UNIQUE = /Unique constraint|duplicate key/i;
const DAYS_31 = `interval '31 days'`;

interface Side {
  tenantId: string;
  userId: string;
}

describe('recycle bin RLS', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: Side;
  let b: Side;

  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app)).id;
    const userId = await withTenant(app, tenantId, async (tx) => {
      const id = await findOrCreateUser(tx, randomPhone(), 'Office');
      await tx.membership.create({ data: { tenantId, userId: id, role: 'ADMIN' } });
      return id;
    });
    return { tenantId, userId };
  };

  /** An item written as the app writes it (the times are the database's defaults). */
  const item = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.recycleBinItem.create({
        data: {
          tenantId: s.tenantId,
          kind: 'QUESTION',
          entityId: randomUUID(),
          label: 'নিউটনের প্রথম সূত্র কী?',
          summary: { kind: 'QUESTION' },
          snapshot: { tables: [] },
          heldFileIds: [],
          deletedById: s.userId,
          ...over,
        },
      }),
    );

  /**
   * An item deleted `age` ago (an SQL interval expression), inserted as the owner in the
   * institute's context.
   */
  const oldItem = async (tx: TenantTx, s: Side, age: string): Promise<string> => {
    const id = randomUUID();
    await tx.$executeRawUnsafe(
      `INSERT INTO recycle_bin_items (id, tenant_id, kind, entity_id, label, summary, snapshot,
                                      deleted_by_id, deleted_at, purge_after)
       VALUES ($1::uuid, $2::uuid, 'QUESTION', gen_random_uuid(), 'old', '{}', '{"tables": []}',
               $3::uuid, now() - (${age}), now() - (${age}) + interval '30 days')`,
      id,
      s.tenantId,
      s.userId,
    );
    return id;
  };

  const left = async (client: PrismaClient, s: Side, ids: string[]) =>
    (
      await withTenant(client, s.tenantId, (tx) =>
        tx.recycleBinItem.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      )
    ).map((r) => r.id);

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  it("no context sees nothing; B sees, changes and writes none of A's items", async () => {
    const mine = await item(a);
    expect(await app.recycleBinItem.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.recycleBinItem.findMany({ where: { id: mine.id } })).toEqual([]);
      expect(
        (
          await tx.recycleBinItem.updateMany({
            where: { id: mine.id },
            data: { restoredAt: new Date(), restoredById: b.userId },
          })
        ).count,
      ).toBe(0);
    });
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.recycleBinItem.create({ data: itemData(a) })),
    ).rejects.toThrow(RLS);
    // Even an item already due is not B's to delete.
    const due = await withTenant(owner, a.tenantId, (tx) => oldItem(tx, a, DAYS_31));
    expect(
      await withTenant(app, b.tenantId, (tx) =>
        tx.recycleBinItem.deleteMany({ where: { id: { in: [mine.id, due] } } }),
      ),
    ).toEqual({ count: 0 });
    expect(await left(app, a, [mine.id, due])).toEqual(expect.arrayContaining([mine.id, due]));
  });

  it("the times are the database's: the delete's, and 30 days after it", async () => {
    const row = await item(a);
    const [db] = await withTenant(
      app,
      a.tenantId,
      (tx) =>
        tx.$queryRaw<{ now: Date; exact: boolean }[]>`
        SELECT now() AS now,
               purge_after = deleted_at + interval '30 days' AS exact
        FROM recycle_bin_items WHERE id = ${row.id}::uuid`,
    );
    expect(db!.exact).toBe(true);
    expect(Math.abs(row.deletedAt.getTime() - db!.now.getTime())).toBeLessThan(60_000);
    expect(row.restoredAt).toBeNull();
  });

  it('the app writes an item but never its times or its restore at insert', async () => {
    for (const data of [
      { deletedAt: new Date('2020-01-01') },
      { purgeAfter: new Date('2020-01-31') },
      { restoredAt: new Date(), restoredById: a.userId },
    ]) {
      await expect(item(a, data), JSON.stringify(data)).rejects.toThrow(DENIED);
    }
    // Updates: the restore's two columns (and updated_at) only.
    const row = await item(a);
    for (const data of [
      { label: 'অন্য' },
      { snapshot: { tables: [{ table: 'questions' }] } },
      { summary: { kind: 'X' } },
      { heldFileIds: [randomUUID()] },
      { entityId: randomUUID() },
      { kind: 'ROUTINE_VERSION' as const },
      { deletedById: b.userId },
      { deletedAt: new Date('2020-01-01') },
      { purgeAfter: new Date('2020-01-31') },
    ]) {
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.recycleBinItem.update({ where: { id: row.id }, data }),
        ),
        JSON.stringify(data),
      ).rejects.toThrow(DENIED);
    }
    const restored = await withTenant(app, a.tenantId, (tx) =>
      tx.recycleBinItem.update({
        where: { id: row.id },
        data: { restoredAt: new Date(), restoredById: a.userId },
      }),
    );
    expect(restored.restoredById).toBe(a.userId);
    // The grants, exactly.
    const [grants] = await app.$queryRaw<{ insert: string[]; update: string[]; table: string[] }[]>`
      SELECT
        array(SELECT column_name::text FROM information_schema.column_privileges
              WHERE table_name = 'recycle_bin_items' AND grantee = 'jantrik_app'
                AND privilege_type = 'INSERT' ORDER BY 1) AS insert,
        array(SELECT column_name::text FROM information_schema.column_privileges
              WHERE table_name = 'recycle_bin_items' AND grantee = 'jantrik_app'
                AND privilege_type = 'UPDATE' ORDER BY 1) AS update,
        array(SELECT privilege_type::text FROM information_schema.table_privileges
              WHERE table_name = 'recycle_bin_items' AND grantee = 'jantrik_app' ORDER BY 1)
          AS table`;
    expect(grants!.insert).toEqual(
      [
        'created_at',
        'deleted_by_id',
        'entity_id',
        'held_file_ids',
        'id',
        'kind',
        'label',
        'snapshot',
        'summary',
        'tenant_id',
        'updated_at',
      ].sort(),
    );
    expect(grants!.update).toEqual(['restored_at', 'restored_by_id', 'updated_at']);
    expect(grants!.table).toEqual(['DELETE', 'SELECT']);
  });

  it('a restore is for good: the app restores once, never clears or rewrites it (the update guard)', async () => {
    const row = await item(a);
    const update = (data: Record<string, unknown>) =>
      withTenant(app, a.tenantId, (tx) =>
        tx.recycleBinItem.updateMany({ where: { id: row.id }, data }),
      );
    // Not restored yet: the app's one update is the restore.
    await expect(update({ updatedAt: new Date() })).rejects.toThrow(/RECYCLE_BIN_RESTORE_ONLY/);
    expect(await update({ restoredAt: new Date(), restoredById: a.userId })).toEqual({ count: 1 });
    const first = await withTenant(app, a.tenantId, (tx) =>
      tx.recycleBinItem.findUniqueOrThrow({
        where: { id: row.id },
        select: { restoredAt: true, restoredById: true },
      }),
    );
    // Restored: never cleared, nor its person or time rewritten, nor touched at all.
    for (const data of [
      { restoredAt: null, restoredById: null },
      { restoredAt: null },
      { restoredById: b.userId },
      { restoredAt: new Date(Date.now() + 60_000) },
      { updatedAt: new Date() },
    ]) {
      await expect(update(data), JSON.stringify(data)).rejects.toThrow(/RECYCLE_BIN_RESTORED/);
    }
    // A row lock still reaches it (the purge locks restored items too).
    expect(
      await withTenant(
        app,
        a.tenantId,
        (tx) =>
          tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM recycle_bin_items WHERE id = ${row.id}::uuid FOR UPDATE`,
      ),
    ).toEqual([{ id: row.id }]);
    const kept = await withTenant(app, a.tenantId, (tx) =>
      tx.recycleBinItem.findUniqueOrThrow({
        where: { id: row.id },
        select: { restoredAt: true, restoredById: true },
      }),
    );
    expect(kept).toEqual(first);
    expect(kept.restoredById).toBe(a.userId);
    // The table's owner is not bound (migrations; tests that age an item).
    expect(
      await withTenant(owner, a.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE recycle_bin_items
           SET deleted_at = deleted_at - interval '1 day', purge_after = purge_after - interval '1 day'
           WHERE id = $1::uuid`,
          row.id,
        ),
      ),
    ).toBe(1);
  });

  it('the update guard: a plain plpgsql trigger, not a definer, with its search_path pinned', async () => {
    const [fn] = await owner.$queryRaw<
      { definer: boolean; config: string[] | null; public_exec: boolean; trigger: string }[]
    >`
      SELECT p.prosecdef AS definer, p.proconfig AS config,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
             (SELECT t.tgname::text FROM pg_trigger t
              WHERE t.tgfoid = p.oid AND t.tgrelid = 'public.recycle_bin_items'::regclass) AS trigger
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'recycle_bin_items_update_guard'`;
    expect(fn).toEqual({
      definer: false,
      config: ['search_path=pg_catalog, public, pg_temp'],
      public_exec: false,
      trigger: 'recycle_bin_items_update_guard',
    });
  });

  it('recycle_bin_purge_only: an item goes at 30 days, not before, for the app and the owner', async () => {
    // To the millisecond, as the owner (the exit's purge runs as the owner) in one transaction, so
    // now() is the same for the insert and the delete (the columns keep milliseconds).
    const almost = await withTenant(owner, a.tenantId, async (tx) => {
      const ids = {
        almost: await oldItem(tx, a, `interval '30 days' - interval '1 millisecond'`),
        past: await oldItem(tx, a, `interval '30 days' + interval '1 millisecond'`),
      };
      expect(
        await tx.recycleBinItem.deleteMany({ where: { id: { in: Object.values(ids) } } }),
      ).toEqual({ count: 1 });
      expect(
        (await tx.recycleBinItem.findMany({ where: { id: { in: Object.values(ids) } } })).map(
          (r) => r.id,
        ),
      ).toEqual([ids.almost]);
      return ids.almost;
    });
    expect(almost).toBeTruthy();
    // The app, by days: an item of 29 days and a fresh one stay, one of 31 goes.
    const fresh = (await item(a)).id;
    const ids = await withTenant(owner, a.tenantId, async (tx) => ({
      d29: await oldItem(tx, a, `interval '29 days'`),
      d31: await oldItem(tx, a, DAYS_31),
    }));
    const all = [fresh, ids.d29, ids.d31];
    expect(
      await withTenant(owner, a.tenantId, (tx) =>
        tx.recycleBinItem.deleteMany({ where: { id: { in: [fresh, ids.d29] } } }),
      ),
    ).toEqual({ count: 0 });
    expect(
      await withTenant(app, a.tenantId, (tx) =>
        tx.recycleBinItem.deleteMany({ where: { id: { in: all } } }),
      ),
    ).toEqual({ count: 1 });
    expect((await left(app, a, all)).sort()).toEqual([fresh, ids.d29].sort());
    // A restored item is no different: it stays listed until its day (P2-7a.4).
    await withTenant(app, a.tenantId, (tx) =>
      tx.recycleBinItem.update({
        where: { id: ids.d29 },
        data: { restoredAt: new Date(), restoredById: a.userId },
      }),
    );
    expect(
      await withTenant(app, a.tenantId, (tx) =>
        tx.recycleBinItem.deleteMany({ where: { id: ids.d29 } }),
      ),
    ).toEqual({ count: 0 });
  });

  it("a DELETED institute's items may go at once (the exit's purge, X2b)", async () => {
    const c = await side();
    const fresh = (await item(c)).id;
    await withTenant(owner, c.tenantId, (tx) =>
      tx.tenant.update({ where: { id: c.tenantId }, data: { status: 'DELETED' } }),
    );
    expect(
      await withTenant(owner, c.tenantId, (tx) =>
        tx.recycleBinItem.deleteMany({ where: { id: fresh } }),
      ),
    ).toEqual({ count: 1 });
    // Read-only (ARCHIVED) is not deleted: nothing goes early there.
    const d = await side();
    const kept = (await item(d)).id;
    await withTenant(owner, d.tenantId, (tx) =>
      tx.tenant.update({ where: { id: d.tenantId }, data: { status: 'ARCHIVED' } }),
    );
    expect(
      await withTenant(owner, d.tenantId, (tx) =>
        tx.recycleBinItem.deleteMany({ where: { id: kept } }),
      ),
    ).toEqual({ count: 0 });
  });

  it('the policy is restrictive, for DELETE, for every role', async () => {
    const policies = await owner.$queryRaw<
      { policyname: string; permissive: string; cmd: string; roles: string[] }[]
    >`
      SELECT policyname, permissive, cmd, roles::text[] AS roles FROM pg_policies
      WHERE tablename = 'recycle_bin_items' ORDER BY policyname`;
    expect(policies).toEqual([
      {
        policyname: 'recycle_bin_purge_only',
        permissive: 'RESTRICTIVE',
        cmd: 'DELETE',
        roles: ['public'],
      },
      { policyname: 'tenant_isolation', permissive: 'PERMISSIVE', cmd: 'ALL', roles: ['public'] },
    ]);
  });

  it('one item not restored per deleted row; a restored one leaves room for the next', async () => {
    const entityId = randomUUID();
    const first = await item(a, { entityId });
    await expect(item(a, { entityId })).rejects.toThrow(UNIQUE);
    // Another kind, or another institute, is another row.
    await item(a, { entityId, kind: 'QUESTION_PAPER' });
    await item(b, { entityId });
    await withTenant(app, a.tenantId, (tx) =>
      tx.recycleBinItem.update({
        where: { id: first.id },
        data: { restoredAt: new Date(), restoredById: a.userId },
      }),
    );
    await item(a, { entityId });
  });

  it('the CHECKs: the 30 days, the restore, the label, the JSON, the held files', async () => {
    const bad = async (over: Record<string, unknown>) =>
      withTenant(app, a.tenantId, (tx) => tx.recycleBinItem.create({ data: itemData(a, over) }));
    for (const label of ['', ' x', 'x ', 'a\nb', 'a\u202Eb', 'x'.repeat(201)]) {
      await expect(bad({ label }), JSON.stringify(label)).rejects.toThrow(CHECK);
    }
    await bad({ label: 'x'.repeat(200) });
    await expect(bad({ summary: [] })).rejects.toThrow(CHECK);
    await expect(bad({ snapshot: { rows: [] } })).rejects.toThrow(CHECK);
    await expect(bad({ snapshot: [] })).rejects.toThrow(CHECK);
    await expect(
      bad({ heldFileIds: Array.from({ length: 11 }, () => randomUUID()) }),
    ).rejects.toThrow(CHECK);
    // As the owner (who may write the times): the 30 days and the restore's pair.
    const raw = (columns: string, values: string) =>
      withTenant(owner, a.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `INSERT INTO recycle_bin_items (id, tenant_id, kind, entity_id, label, summary, snapshot,
                                          deleted_by_id${columns})
           VALUES (gen_random_uuid(), $1::uuid, 'QUESTION', gen_random_uuid(), 'x', '{}',
                   '{"tables": []}', $2::uuid${values})`,
          a.tenantId,
          a.userId,
        ),
      );
    await expect(raw(', purge_after', `, now() + interval '29 days'`)).rejects.toThrow(CHECK);
    await expect(raw(', deleted_at', `, now() - interval '31 days'`)).rejects.toThrow(CHECK);
    await expect(raw(', restored_at', ', now()')).rejects.toThrow(CHECK);
    await expect(raw(', restored_by_id', `, '${a.userId}'::uuid`)).rejects.toThrow(CHECK);
    await expect(
      raw(', restored_at, restored_by_id', `, now() - interval '1 day', '${a.userId}'::uuid`),
    ).rejects.toThrow(CHECK);
    await expect(raw(', held_file_ids', ', ARRAY[NULL]::uuid[]')).rejects.toThrow(CHECK);
    await raw(', restored_at, restored_by_id', `, now(), '${a.userId}'::uuid`);
  });
});

/** An item's columns as the app writes them, for `create`. */
function itemData(s: Side, over: Record<string, unknown> = {}) {
  return {
    tenantId: s.tenantId,
    kind: 'QUESTION' as const,
    entityId: randomUUID(),
    label: 'x',
    summary: {},
    snapshot: { tables: [] },
    heldFileIds: [],
    deletedById: s.userId,
    ...over,
  };
}

describe('the recycle bin holds every row a delete takes (P2-7a.2)', () => {
  let owner: PrismaClient;

  beforeAll(() => {
    owner = ownerClient();
  });

  afterAll(async () => {
    await owner.$disconnect();
  });

  /** Foreign keys pointing at `table`: from which table, and what a delete of `table`'s row does. */
  const referencing = (table: string) =>
    owner.$queryRaw<{ child: string; action: string; name: string }[]>`
      SELECT c.conrelid::regclass::text AS child, c.confdeltype::text AS action,
             c.conname::text AS name
      FROM pg_constraint c
      WHERE c.contype = 'f' AND c.confrelid = ${`public.${table}`}::regclass`;

  it('the kinds are the enum recycle_bin_kind', async () => {
    const rows = await owner.$queryRaw<{ v: string }[]>`
      SELECT unnest(enum_range(NULL::recycle_bin_kind))::text AS v`;
    expect(rows.map((r) => r.v).sort()).toEqual(Object.keys(RECYCLE_BIN_TABLES).sort());
  });

  it("every key that cascades or sets NULL from a snapshot table comes from that kind's list", async () => {
    for (const [kind, tables] of Object.entries(RECYCLE_BIN_TABLES)) {
      const listed = new Set<string>(tables);
      for (const table of tables) {
        for (const fk of await referencing(table)) {
          // CASCADE, SET NULL, SET DEFAULT: the delete changes the child row unseen.
          if (!['c', 'n', 'd'].includes(fk.action)) continue;
          expect(listed.has(fk.child), `${kind}: ${fk.name} (${fk.child} → ${table})`).toBe(true);
        }
      }
    }
  });

  it('parents first: each table after the root points at one listed before it', async () => {
    for (const [kind, tables] of Object.entries(RECYCLE_BIN_TABLES)) {
      for (const [i, table] of tables.entries()) {
        if (i === 0) continue;
        const parents = await owner.$queryRaw<{ parent: string }[]>`
          SELECT c.confrelid::regclass::text AS parent FROM pg_constraint c
          WHERE c.contype = 'f' AND c.conrelid = ${`public.${table}`}::regclass`;
        const earlier = new Set<string>(tables.slice(0, i));
        expect(
          parents.some((p) => earlier.has(p.parent)),
          `${kind}: ${table}`,
        ).toBe(true);
      }
    }
  });

  it('no snapshot table has a column the export leaves out (the bin is exported)', () => {
    for (const tables of Object.values(RECYCLE_BIN_TABLES)) {
      for (const table of tables) {
        const exit = EXIT_TABLES[table];
        expect(exit?.class, table).toBe('INSTITUTE');
        expect(Object.keys(exit?.exclude ?? {}), table).toEqual([]);
        expect(exit?.file, table).toBeUndefined();
        expect(exit?.fileStore, table).toBeUndefined();
      }
    }
    expect(EXIT_TABLES['recycle_bin_items']?.class).toBe('INSTITUTE');
  });
});
