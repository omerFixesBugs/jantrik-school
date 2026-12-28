import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withPlatformSession, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient, newPlatformSession, ownerClient, platformClient } from './helpers.js';

// Self-serve step 2c (SS-2c.1 to SS-2c.3, SS-2c.7): the list of packages, Jantrik's own. Global
// tables only jantrik_platform has rights on; set through audited platform functions. No package
// is written in code: the list starts empty, and these are the tests' own (a package is never
// deleted, so the ones made here are named apart and found by id).

const DENIED = /permission denied/i;
const ROLLBACK = new Error('rolled back on purpose');

interface Band {
  upToStudents: number | null;
  pricePaisa: number;
}
interface Listed {
  id: string;
  nameBn: string;
  nameEn: string;
  modules: string[];
  onSale: boolean;
  sortOrder: number;
  bands: Band[];
  institutes: number;
  updatedAt: string;
  updatedBy: string | null;
}

const BANDS: Band[] = [
  { upToStudents: 200, pricePaisa: 150_000 },
  { upToStudents: 500, pricePaisa: 300_000 },
  { upToStudents: null, pricePaisa: 500_000 },
];

describe('platform packages', () => {
  let app: PrismaClient;
  let platform: PrismaClient;
  let owner: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  const asPlatform = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    withPlatformSession(platform, session.tokenHash, fn);
  /** One platform transaction, always rolled back; returns what `fn` returned. */
  const rolledBack = async <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> => {
    let result: { value: T } | undefined;
    await asPlatform(async (tx) => {
      result = { value: await fn(tx) };
      throw ROLLBACK;
    }).catch((error: unknown) => {
      if (error !== ROLLBACK) throw error;
    });
    return result!.value;
  };
  const list = async (tx: TenantTx) => {
    const [row] = await tx.$queryRaw<{ v: Listed[] }[]>`SELECT platform_list_packages() AS v`;
    return row!.v;
  };
  const create = async (
    tx: TenantTx,
    input: { nameBn?: unknown; nameEn?: unknown; modules?: unknown; bands?: unknown },
    onSale: boolean | null = false,
  ) => {
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT platform_create_package(${input.nameBn === undefined ? 'মানক' : input.nameBn}::text,
        ${input.nameEn === undefined ? `Standard ${randomUUID().slice(0, 6)}` : input.nameEn}::text,
        ${JSON.stringify(input.modules ?? ['ATTENDANCE'])}::jsonb,
        ${JSON.stringify(input.bands ?? BANDS)}::jsonb, ${onSale}::boolean, '127.0.0.1')::text AS id`;
    return row!.id;
  };
  const update = (tx: TenantTx, p: Listed, change: Partial<Listed>, seen = p.updatedAt) => {
    const next = { ...p, ...change };
    return tx.$executeRaw`SELECT platform_update_package(${p.id}::uuid, ${next.nameBn},
      ${next.nameEn}, ${JSON.stringify(next.modules)}::jsonb, ${JSON.stringify(next.bands)}::jsonb,
      ${next.onSale}, ${seen}::timestamptz, '127.0.0.1')`;
  };
  const move = (tx: TenantTx, id: string, direction: string) =>
    tx.$executeRaw`SELECT platform_move_package(${id}::uuid, ${direction}, '127.0.0.1')`;
  /** This transaction's audit entries of `action` (as the platform reads them). */
  const auditOf = async (tx: TenantTx, action: string, since: Date) => {
    const rows = await tx.$queryRaw<
      { action: string; entity_id: string | null; created_at: Date; details: unknown }[]
    >`SELECT * FROM platform_list_audit(NULL, NULL, 100)`;
    return rows
      .filter((r) => r.action === action && r.created_at >= since)
      .map((r) => ({ id: r.entity_id, details: r.details }));
  };

  beforeAll(async () => {
    app = appClient();
    platform = platformClient();
    owner = ownerClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), platform.$disconnect(), owner.$disconnect()]);
  });

  it('every package function refuses without a platform session', async () => {
    const id = randomUUID();
    for (const sql of [
      `SELECT platform_list_packages()`,
      `SELECT platform_create_package('a', 'a', '[]', '[{"upToStudents": null, "pricePaisa": 0}]', false, NULL)`,
      `SELECT platform_update_package('${id}', 'a', 'a', '[]', '[]', false, now(), NULL)`,
      `SELECT platform_move_package('${id}', 'UP', NULL)`,
      `SELECT platform_check_package('${id}', now())`,
      `SELECT platform_set_billing_models('BOTH', NULL)`,
    ]) {
      await expect(platform.$queryRawUnsafe(sql)).rejects.toThrow(/platform session required/);
    }
  });

  it('only jantrik_platform has rights on the list; nobody deletes a package', async () => {
    const [row] = await owner.$queryRaw<{ granted: string[] }[]>`
      SELECT ARRAY(
        SELECT t || ':' || r || ':' || p
        FROM unnest(ARRAY['platform_packages', 'platform_package_bands']) AS t
        CROSS JOIN unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform',
                                'jantrik_platform_app', 'jantrik_login_app',
                                'jantrik_ingest_app']) AS r
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
        WHERE has_table_privilege(r, t, p)
        ORDER BY 1) AS granted`;
    expect(row!.granted).toEqual([
      'platform_package_bands:jantrik_platform:DELETE',
      'platform_package_bands:jantrik_platform:INSERT',
      'platform_package_bands:jantrik_platform:SELECT',
      'platform_packages:jantrik_platform:INSERT',
      'platform_packages:jantrik_platform:SELECT',
      'platform_packages:jantrik_platform:UPDATE',
    ]);
    await expect(app.$queryRaw`SELECT * FROM platform_packages`).rejects.toThrow(DENIED);
    await expect(app.$queryRaw`SELECT billing_models FROM platform_settings`).rejects.toThrow(
      DENIED,
    );
    // The helpers are for the platform functions only.
    const [fns] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT f || ':' || r
                   FROM unnest(ARRAY['package_input_ok(text, text, jsonb, jsonb)',
                                     'package_modules_of(jsonb)',
                                     'package_snapshot(uuid)']) AS f
                   CROSS JOIN unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform',
                                           'jantrik_platform_app']) AS r
                   WHERE has_function_privilege(r, f, 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(fns!.who).toEqual([
      'package_input_ok(text, text, jsonb, jsonb):jantrik_platform',
      'package_modules_of(jsonb):jantrik_platform',
      'package_snapshot(uuid):jantrik_platform',
    ]);
  });

  it('creates a package last in the list, off sale unless asked, audited with its values', async () => {
    const since = new Date(Date.now() - 1000);
    const { listed, audit, sortOrders } = await rolledBack(async (tx) => {
      const id = await create(tx, {
        nameBn: '  মানক  ',
        nameEn: ' Standard ',
        // Any order, stored in module_key's.
        modules: ['FEES', 'ATTENDANCE'],
      });
      const all = await list(tx);
      return {
        listed: all.find((p) => p.id === id)!,
        audit: await auditOf(tx, 'PACKAGE_CREATE', since),
        sortOrders: all.map((p) => p.sortOrder),
      };
    });
    expect(listed).toMatchObject({
      nameBn: 'মানক',
      nameEn: 'Standard',
      modules: ['ATTENDANCE', 'FEES'],
      onSale: false,
      bands: BANDS,
      institutes: 0,
      updatedBy: expect.any(String),
    });
    expect(listed.sortOrder).toBe(Math.max(...sortOrders));
    // Other test files make packages too: only this one's entry.
    expect(audit.filter((a) => a.id === listed.id)).toEqual([
      {
        id: listed.id,
        details: {
          after: {
            name_bn: 'মানক',
            name_en: 'Standard',
            modules: ['ATTENDANCE', 'FEES'],
            on_sale: false,
            bands: BANDS.map((b) => ({
              up_to_students: b.upToStudents,
              price_paisa: b.pricePaisa,
            })),
          },
        },
      },
    ]);
  });

  it('valid bands only: at least one, rising, one open band last, whole paisa in range', async () => {
    const open = { upToStudents: null, pricePaisa: 0 };
    for (const bands of [
      [], // none
      [{ upToStudents: 200, pricePaisa: 100 }], // no open band
      [open, { upToStudents: 200, pricePaisa: 100 }], // the open band not last
      [open, open], // two open bands
      [{ upToStudents: 200, pricePaisa: 1 }, { upToStudents: 200, pricePaisa: 2 }, open], // equal
      [{ upToStudents: 500, pricePaisa: 1 }, { upToStudents: 200, pricePaisa: 2 }, open], // falling
      [{ upToStudents: 0, pricePaisa: 1 }, open], // below 1
      [{ upToStudents: 1_000_001, pricePaisa: 1 }, open], // above 10,00,000
      [{ upToStudents: 20.5, pricePaisa: 1 }, open], // a fraction of a student
      [{ upToStudents: '200', pricePaisa: 1 }, open], // not a number
      [{ upToStudents: null, pricePaisa: -1 }],
      [{ upToStudents: null, pricePaisa: 100_000_001 }],
      [{ upToStudents: null, pricePaisa: 10.5 }],
      [{ upToStudents: null, pricePaisa: '100' }],
      [{ upToStudents: null }], // no price
      [{ pricePaisa: 100 }], // the open band's count left out
      [{ upToStudents: null, pricePaisa: 100, extra: 1 }], // an unknown key
      [...Array.from({ length: 20 }, (_, i) => ({ upToStudents: i + 1, pricePaisa: 1 })), open], // 21 bands
      { upToStudents: null, pricePaisa: 0 }, // not a list
    ]) {
      await expect(rolledBack((tx) => create(tx, { bands }))).rejects.toThrow(
        /PLATFORM_BAD_PACKAGE/,
      );
    }
    // 20 bands are fine.
    await rolledBack((tx) =>
      create(tx, {
        bands: [
          ...Array.from({ length: 19 }, (_, i) => ({ upToStudents: i + 1, pricePaisa: 1 })),
          open,
        ],
      }),
    );
  });

  it('a whole number written with a fraction (5.0) is that number, made and edited', async () => {
    // JSON as a client may send it (JSON.stringify would drop the ".0"): accepted as whole, so it
    // is stored as one, never a 500.
    const bands =
      '[{"upToStudents": 5.0, "pricePaisa": 100.0}, {"upToStudents": null, "pricePaisa": 200.00}]';
    const stored = await rolledBack(async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        SELECT platform_create_package('ক', ${`Fraction ${randomUUID().slice(0, 6)}`},
          '[]'::jsonb, ${bands}::jsonb, false, NULL)::text AS id`;
      const made = (await list(tx)).find((p) => p.id === row!.id)!;
      await tx.$executeRaw`SELECT platform_update_package(${made.id}::uuid, ${made.nameBn},
        ${made.nameEn}, '["FEES"]'::jsonb,
        '[{"upToStudents": 7.0, "pricePaisa": 300.0}, {"upToStudents": null, "pricePaisa": 400.0}]'::jsonb,
        false, ${made.updatedAt}::timestamptz, NULL)`;
      return { made, edited: (await list(tx)).find((p) => p.id === row!.id)! };
    });
    expect(stored.made.bands).toEqual([
      { upToStudents: 5, pricePaisa: 100 },
      { upToStudents: null, pricePaisa: 200 },
    ]);
    expect(stored.edited.bands).toEqual([
      { upToStudents: 7, pricePaisa: 300 },
      { upToStudents: null, pricePaisa: 400 },
    ]);
  });

  it('valid names and modules only: never CORE, no duplicate or unknown key', async () => {
    for (const input of [
      { nameBn: '' },
      { nameEn: '   ' },
      { nameEn: 'x'.repeat(61) },
      { nameBn: null },
      { modules: ['CORE'] },
      { modules: ['FEES', 'FEES'] },
      { modules: ['NOT_A_MODULE'] },
      { modules: [1] },
      { modules: { FEES: true } },
    ]) {
      await expect(rolledBack((tx) => create(tx, input))).rejects.toThrow(/PLATFORM_BAD_PACKAGE/);
    }
    await expect(rolledBack((tx) => create(tx, {}, null))).rejects.toThrow(/PLATFORM_BAD_PACKAGE/);
    // No module: CORE only.
    await rolledBack((tx) => create(tx, { modules: [] }));
    // The table refuses CORE too.
    const id = await asPlatform((tx) => create(tx, { nameEn: `Core check ${randomUUID()}` }));
    await expect(
      owner.$executeRaw`UPDATE platform_packages SET modules = '{CORE}' WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/platform_packages_modules/);
  });

  it('edits: audited with the old and new values; nothing changed, nothing written; a stale form is refused', async () => {
    const since = new Date(Date.now() - 1000);
    const id = await asPlatform((tx) => create(tx, {}));
    const before = (await asPlatform(list)).find((p) => p.id === id)!;
    // Nothing changed: nothing written.
    await asPlatform((tx) => update(tx, before, {}));
    expect((await asPlatform(list)).find((p) => p.id === id)!.updatedAt).toBe(before.updatedAt);
    await asPlatform((tx) =>
      update(tx, before, {
        nameEn: `${before.nameEn} plus`,
        modules: ['ATTENDANCE', 'EXAMS'],
        bands: [{ upToStudents: null, pricePaisa: 9000 }],
        onSale: true,
      }),
    );
    const after = (await asPlatform(list)).find((p) => p.id === id)!;
    expect(after).toMatchObject({
      nameEn: `${before.nameEn} plus`,
      modules: ['ATTENDANCE', 'EXAMS'],
      bands: [{ upToStudents: null, pricePaisa: 9000 }],
      onSale: true,
    });
    expect(after.updatedAt).not.toBe(before.updatedAt);
    // The form loaded before that change: refused, nothing overwritten.
    await expect(asPlatform((tx) => update(tx, before, { nameEn: 'Overwrite' }))).rejects.toThrow(
      /PLATFORM_STALE/,
    );
    await expect(asPlatform((tx) => update(tx, after, { bands: [] }))).rejects.toThrow(
      /PLATFORM_BAD_PACKAGE/,
    );
    await expect(
      asPlatform((tx) => update(tx, { ...after, id: randomUUID() }, {})),
    ).rejects.toThrow(/PLATFORM_NOT_FOUND/);
    const audit = await asPlatform((tx) => auditOf(tx, 'PACKAGE_UPDATE', since));
    expect(audit.filter((a) => a.id === id)).toEqual([
      {
        id,
        details: {
          before: expect.objectContaining({
            name_en: before.nameEn,
            modules: ['ATTENDANCE'],
            on_sale: false,
          }),
          after: {
            name_bn: before.nameBn,
            name_en: `${before.nameEn} plus`,
            modules: ['ATTENDANCE', 'EXAMS'],
            on_sale: true,
            bands: [{ up_to_students: null, price_paisa: 9000 }],
          },
        },
      },
    ]);
  });

  it('moves a package one place up or down, audited; at the end, nothing is written', async () => {
    const since = new Date(Date.now() - 1000);
    const { order, audit } = await rolledBack(async (tx) => {
      const a = await create(tx, {});
      const b = await create(tx, {});
      const ids = () => list(tx).then((all) => all.map((p) => p.id));
      const start = await ids();
      await move(tx, b, 'UP'); // b before a
      const swapped = await ids();
      await move(tx, b, 'UP'); // b before the one before a, if any
      await move(tx, a, 'DOWN'); // a is last: nothing
      const first = (await ids())[0]!;
      await move(tx, first, 'UP'); // already first: nothing
      return {
        order: { start, swapped, a, b },
        audit: await auditOf(tx, 'PACKAGE_ORDER', since),
      };
    });
    // Other test files may add packages meanwhile: places are read relative to a and b.
    const at = order.start.indexOf(order.b);
    expect(order.start[at - 1]).toBe(order.a);
    expect(order.swapped.indexOf(order.b)).toBe(order.swapped.indexOf(order.a) - 1);
    expect(
      audit
        .filter((x) => x.id === order.b || x.id === order.a)
        .map((x) => x.details as { from: number; to: number })
        // One transaction: the entries share a time, so they are put in order here.
        .sort((x, y) => y.from - x.from),
    ).toEqual(
      at > 1
        ? [
            { from: at, to: at - 1 },
            { from: at - 1, to: at - 2 },
          ]
        : [{ from: 1, to: 0 }],
    );
    await expect(asPlatform((tx) => move(tx, randomUUID(), 'UP'))).rejects.toThrow(
      /PLATFORM_NOT_FOUND/,
    );
    for (const direction of ['LEFT', 'up', '']) {
      await expect(
        rolledBack(async (tx) => move(tx, await create(tx, {}), direction)),
      ).rejects.toThrow(/PLATFORM_BAD_PACKAGE/);
    }
  });

  it('a new institute’s package check: on sale and as seen; it holds the package, so an edit waits for it', async () => {
    const [fn] = await owner.$queryRaw<
      { owner: string; definer: boolean; config: string[]; who: string[] }[]
    >`
      SELECT pg_get_userbyid(p.proowner)::text AS owner, p.prosecdef AS definer,
             p.proconfig AS config,
             ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_login_app', 'jantrik_ingest_app']) AS r
                   WHERE has_function_privilege(r, p.oid, 'EXECUTE') ORDER BY 1) AS who
      FROM pg_proc p
      WHERE p.oid = 'platform_check_package(uuid, timestamptz)'::regprocedure`;
    expect(fn).toEqual({
      owner: 'jantrik_platform',
      definer: true,
      config: ['search_path=pg_catalog, public, pg_temp'],
      who: ['jantrik_platform_app'],
    });
    const check = (tx: TenantTx, id: string, seen: string | null) =>
      tx.$executeRaw`SELECT platform_check_package(${id}::uuid, ${seen}::timestamptz)`;
    const onSale = await asPlatform((tx) => create(tx, {}, true));
    const offSale = await asPlatform((tx) => create(tx, {}, false));
    const [p, off] = await asPlatform(async (tx) => {
      const all = await list(tx);
      return [all.find((x) => x.id === onSale)!, all.find((x) => x.id === offSale)!];
    });
    await asPlatform((tx) => check(tx, p.id, p.updatedAt));
    for (const [id, seen] of [
      [randomUUID(), p.updatedAt], // not in the list
      [p.id, null], // no time seen
      [off.id, off.updatedAt], // off sale
    ] as const) {
      await expect(asPlatform((tx) => check(tx, id, seen))).rejects.toThrow(/PLATFORM_BAD_PACKAGE/);
    }
    await expect(
      asPlatform((tx) => check(tx, p.id, new Date(Date.parse(p.updatedAt) - 1000).toISOString())),
    ).rejects.toThrow(/PLATFORM_STALE/);

    // Two connections: the check holds the package until its transaction ends (the institute is
    // made and registered meanwhile), and an edit waits for that.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inCheck!: (pid: number) => void;
    const checkPid = new Promise<number>((r) => (inCheck = r));
    const held = asPlatform(async (tx) => {
      await check(tx, p.id, p.updatedAt);
      const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      inCheck(me!.pid);
      await gate;
    });
    const pid = await checkPid;
    let edited = false;
    const edit = asPlatform((tx) => update(tx, p, { nameEn: `${p.nameEn} new` })).then(
      () => (edited = true),
    );
    for (let i = 0; ; i++) {
      const [w] = await owner.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity a
                        WHERE ${pid}::int = ANY (pg_blocking_pids(a.pid))) AS waiting`;
      if (w!.waiting) break;
      if (i > 200) throw new Error('the edit never waited for the check');
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(edited).toBe(false);
    release();
    await held;
    await edit;
    // Then the edit is made, and the package the form showed is stale.
    const after = (await asPlatform(list)).find((x) => x.id === p.id)!;
    expect(after.nameEn).toBe(`${p.nameEn} new`);
    await expect(asPlatform((tx) => check(tx, p.id, p.updatedAt))).rejects.toThrow(
      /PLATFORM_STALE/,
    );
  });

  it('billing models: BOTH at first, set and audited, nothing else allowed', async () => {
    const since = new Date(Date.now() - 1000);
    const [col] = await owner.$queryRaw<{ d: string }[]>`
      SELECT column_default AS d FROM information_schema.columns
      WHERE table_name = 'platform_settings' AND column_name = 'billing_models'`;
    expect(col!.d).toBe("'BOTH'::billing_models");
    const { was, now, audit } = await rolledBack(async (tx) => {
      const settings = async () =>
        (
          await tx.$queryRaw<
            { v: { billingModels: string } }[]
          >`SELECT platform_get_settings() AS v`
        )[0]!.v.billingModels;
      const before = await settings();
      await tx.$executeRaw`SELECT platform_set_billing_models('PACKAGES', '127.0.0.1')`;
      return {
        was: before,
        now: await settings(),
        audit: await auditOf(tx, 'SETTINGS_BILLING_MODELS', since),
      };
    });
    expect(now).toBe('PACKAGES');
    expect(audit.map((a) => a.details)).toEqual([{ from: was, to: 'PACKAGES' }]);
    for (const bad of ['', 'ALL', 'modules', null]) {
      await expect(
        rolledBack((tx) => tx.$executeRaw`SELECT platform_set_billing_models(${bad}, NULL)`),
      ).rejects.toThrow(/PLATFORM_BAD_BILLING_MODELS/);
    }
  });
});
