import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient as GeneratedPrismaClient } from '../src/generated/prisma/client.js';
import {
  CLIENT_OMIT,
  createPrismaClient,
  loginStartupVerdict,
  readLoginPrivileges,
  tenantClient,
  withContext,
  withPlatformSession,
  withTenant,
  type PrismaClient,
  type TenantTx,
  type TxOptions,
} from '../src/index.js';
import { allot, institute, room, today } from './boarding-support.js';
import { APP_URL, superuserUrl } from './env.js';
import { appClient, withTenantAt } from './helpers.js';

// MD-31: every transaction the app opens runs at READ COMMITTED, whatever the database, a role,
// the server or the session says, because several money paths lock first and read after the lock
// (fund locks MD-27, the fees TrxID check MD26-e, boarding seats MB-24): at REPEATABLE READ or
// SERIALIZABLE the read after the lock would see the snapshot taken before the wait. The one
// exception is the institute export's read-only REPEATABLE READ snapshot (X1-d).

type Level = { level: string; read_only: string };
const levelOf = async (tx: TenantTx): Promise<Level> => {
  const [row] = await tx.$queryRaw<Level[]>`
    SELECT current_setting('transaction_isolation') AS level,
           current_setting('transaction_read_only') AS read_only`;
  return row!;
};
const READ_COMMITTED = { level: 'read committed', read_only: 'off' };
const SNAPSHOT = { level: 'repeatable read', read_only: 'on' };
/** Any 64 hex digits: withPlatformSession only sets it (the platform functions check it). */
const PLATFORM_HASH = 'ab'.repeat(32);
/** The start-up check's refusal of a connection without the start-up option (MD-31). */
const lostOption = (level: string, source: string) =>
  `default_transaction_isolation is ${level} from "${source}", not read committed from the ` +
  'start-up option ("client"; MD-31: the option was lost, e.g. to a connection pooler)';
/** A well-formed tenant id nobody has (the refusals come before it is used). */
const NOBODY = '00000000-0000-4000-8000-000000000000';

describe('MD-31: READ COMMITTED pinned', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  // As ALTER DATABASE … SET default_transaction_isolation (or the server's setting) would, for one
  // login made for this file: the other test files share the database and run at the same time.
  describe('a login whose stored default is REPEATABLE READ', () => {
    let su: PrismaClient;
    let rr: PrismaClient;
    let rrUrl = '';
    const role = `md31_rr_${randomBytes(6).toString('hex')}`;

    beforeAll(async () => {
      su = createPrismaClient(superuserUrl());
      const password = randomBytes(18).toString('hex');
      // It expires within the hour (review round 1 of #67, N4): a crashed run leaves no working
      // login on the shared cluster.
      const until = new Date(Date.now() + 3_600_000).toISOString();
      await su.$executeRawUnsafe(
        `CREATE ROLE ${role} LOGIN PASSWORD '${password}' VALID UNTIL '${until}'`,
      );
      // No GRANT CONNECT on the database: PUBLIC has it, and a GRANT on the database at the same
      // time as another test file's failed with XX000 "tuple concurrently updated" (review round
      // 2 of #67).
      await su.$executeRawUnsafe(`GRANT jantrik_app TO ${role}`);
      await su.$executeRawUnsafe(
        `ALTER ROLE ${role} SET default_transaction_isolation = 'repeatable read'`,
      );
      const url = new URL(APP_URL);
      url.username = role;
      url.password = password;
      rrUrl = url.toString();
      rr = createPrismaClient(rrUrl);
    });

    afterAll(async () => {
      await rr?.$disconnect();
      await su.$executeRawUnsafe(`DROP ROLE IF EXISTS ${role}`);
      await su.$disconnect();
    });

    it('the setting is real: a plain connection of that login runs REPEATABLE READ', async () => {
      const plain = new pg.Client({ connectionString: rrUrl });
      await plain.connect();
      try {
        await plain.query('BEGIN');
        const { rows } = await plain.query<{ level: string }>(
          "SELECT current_setting('transaction_isolation') AS level",
        );
        expect(rows[0]!.level).toBe('repeatable read');
        await plain.query('ROLLBACK');
      } finally {
        await plain.end();
      }
    });

    it('withContext, withTenant and a context with nobody run READ COMMITTED', async () => {
      const s = await institute(app);
      expect(await withTenant(rr, s.tenantId, levelOf)).toEqual(READ_COMMITTED);
      expect(await withContext(rr, { tenantId: s.tenantId, userId: s.userId }, levelOf)).toEqual(
        READ_COMMITTED,
      );
      expect(await withContext(rr, { userId: s.userId }, levelOf)).toEqual(READ_COMMITTED);
      expect(await withContext(rr, {}, levelOf)).toEqual(READ_COMMITTED);
    });

    it('withPlatformSession, a bare $transaction and a statement outside any transaction run READ COMMITTED', async () => {
      expect(await withPlatformSession(rr, PLATFORM_HASH, levelOf)).toEqual(READ_COMMITTED);
      expect(await rr.$transaction(levelOf)).toEqual(READ_COMMITTED);
      // The device receiver's ingest_* calls and the logins' lookups run so (no transaction).
      const [row] = await rr.$queryRaw<{ level: string }[]>`
        SELECT current_setting('transaction_isolation') AS level`;
      expect(row!.level).toBe('read committed');
    });

    it('a boarding seat (MB-24) is given through withTenant and tenantClient: it was refused with 40001', async () => {
      const s = await institute(app);
      const r = await withTenant(app, s.tenantId, (tx) => room(tx, s, 4));
      await withTenant(rr, s.tenantId, (tx) => allot(tx, s, s.students[0]!, r, today()));
      await tenantClient(rr, s.tenantId).boardingAllotment.create({
        data: {
          tenantId: s.tenantId,
          studentId: s.students[1]!,
          roomId: r,
          fromDate: new Date(today()),
          createdById: s.userId,
        },
      });
      // The database's own guard stays (defence in depth): a transaction really at REPEATABLE
      // READ, opened some other way, is still refused.
      await expect(
        withTenantAt(rr, s.tenantId, 'REPEATABLE READ', (tx) =>
          allot(tx, s, s.students[2]!, r, today()),
        ),
      ).rejects.toThrow(/BOARDING_READ_COMMITTED/);
    });

    it('the export snapshot is still REPEATABLE READ and read-only', async () => {
      const s = await institute(app);
      expect(await withTenant(rr, s.tenantId, levelOf, { snapshot: true })).toEqual(SNAPSHOT);
    });

    // Review round 1 of #67 (S2): statements outside a transaction rely on the start-up option
    // alone. A connection that lost it (a pooler that drops `options`) is refused at start-up by
    // every service's check (readLoginPrivileges → loginStartupVerdict), here and in production.
    it('a connection that lost the start-up option is refused at start-up; ours passes', async () => {
      const plain = new GeneratedPrismaClient({
        adapter: new PrismaPg({ connectionString: rrUrl, max: 1 }),
        omit: CLIENT_OMIT,
      }) as unknown as PrismaClient;
      try {
        const lost = await readLoginPrivileges(plain);
        expect([lost.defaultIsolation, lost.defaultIsolationSource]).toEqual([
          'repeatable read',
          'user',
        ]);
        for (const production of [false, true]) {
          const verdict = loginStartupVerdict(lost, { production });
          expect(verdict.connection).toEqual([lostOption('repeatable read', 'user')]);
          expect(verdict.problems).toEqual(expect.arrayContaining(verdict.connection));
        }
      } finally {
        await plain.$disconnect();
      }
      const ours = await readLoginPrivileges(rr);
      expect([ours.defaultIsolation, ours.defaultIsolationSource]).toEqual([
        'read committed',
        'client',
      ]);
      expect(loginStartupVerdict(ours, { production: false }).problems).toEqual([]);
    });
  });

  // Review round 2 of #67 (should-fix 1): with READ COMMITTED as the server's own default, a
  // connection without the start-up option is READ COMMITTED too, until someone sets ALTER
  // DATABASE or ROLE … default_transaction_isolation: then new connections would follow it
  // unseen. So the start-up check wants the start-up option itself as the setting's source.
  it('a connection without the start-up option is refused even when the default is READ COMMITTED', async () => {
    const plain = new GeneratedPrismaClient({
      adapter: new PrismaPg({ connectionString: APP_URL, max: 1 }),
      omit: CLIENT_OMIT,
    }) as unknown as PrismaClient;
    try {
      const lost = await readLoginPrivileges(plain);
      expect(lost.defaultIsolation).toBe('read committed');
      expect(lost.defaultIsolationSource).not.toBe('client');
      for (const production of [false, true]) {
        expect(loginStartupVerdict(lost, { production }).connection).toEqual([
          lostOption('read committed', lost.defaultIsolationSource),
        ]);
      }
    } finally {
      await plain.$disconnect();
    }
    const ours = await readLoginPrivileges(app);
    expect([ours.defaultIsolation, ours.defaultIsolationSource]).toEqual([
      'read committed',
      'client',
    ]);
    expect(loginStartupVerdict(ours, { production: false }).problems).toEqual([]);
  });

  // What an SQL injection could leave on a pooled connection (docs/database.md → The request
  // context): a session default changed with SET SESSION CHARACTERISTICS. One connection, so the
  // next transaction gets it.
  describe('a session left at another level', () => {
    const sessionAt = async (level: string) => {
      const client = createPrismaClient(APP_URL, { max: 1 });
      await client.$executeRawUnsafe(
        `SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL ${level}`,
      );
      return client;
    };

    for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
      it(`${level}: withContext, withTenant, withPlatformSession and a bare $transaction still run READ COMMITTED`, async () => {
        const s = await institute(app);
        const client = await sessionAt(level);
        try {
          expect(await withTenant(client, s.tenantId, levelOf)).toEqual(READ_COMMITTED);
          expect(
            await withContext(client, { tenantId: s.tenantId, userId: s.userId }, levelOf),
          ).toEqual(READ_COMMITTED);
          expect(await withContext(client, {}, levelOf)).toEqual(READ_COMMITTED);
          expect(await withPlatformSession(client, PLATFORM_HASH, levelOf)).toEqual(READ_COMMITTED);
          expect(await client.$transaction(levelOf)).toEqual(READ_COMMITTED);
          expect(await withTenant(client, s.tenantId, levelOf, { snapshot: true })).toEqual(
            SNAPSHOT,
          );
        } finally {
          await client.$disconnect();
        }
      });
    }

    it('what the pin does not cover: a statement outside any transaction follows the session', async () => {
      const client = await sessionAt('REPEATABLE READ');
      try {
        const [row] = await client.$queryRaw<{ level: string }[]>`
          SELECT current_setting('transaction_isolation') AS level`;
        expect(row!.level).toBe('repeatable read');
      } finally {
        await client.$disconnect();
      }
    });
  });

  describe('the one exception: the read-only snapshot', () => {
    it('is REPEATABLE READ and read-only, with or without a person; a write is refused', async () => {
      const s = await institute(app);
      expect(await withTenant(app, s.tenantId, levelOf, { snapshot: true })).toEqual(SNAPSHOT);
      expect(
        await withContext(app, { tenantId: s.tenantId, userId: s.userId }, levelOf, {
          snapshot: true,
        }),
      ).toEqual(SNAPSHOT);
      await expect(
        withTenant(app, s.tenantId, (tx) => room(tx, s, 1), { snapshot: true }),
      ).rejects.toThrow(/read-only transaction|25006/);
      expect(await withTenant(app, s.tenantId, levelOf, { snapshot: false })).toEqual(
        READ_COMMITTED,
      );
    });

    it('sees one moment: a row committed while it runs is not in it', async () => {
      const s = await institute(app);
      const rooms = async (tx: TenantTx) => {
        const [row] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM boarding_rooms`;
        return row!.n;
      };
      const [before, after] = await withTenant(
        app,
        s.tenantId,
        async (tx) => {
          const before = await rooms(tx);
          await withTenant(app, s.tenantId, (other) => room(other, s, 2));
          return [before, await rooms(tx)];
        },
        { snapshot: true },
      );
      expect(after).toBe(before);
      expect(await withTenant(app, s.tenantId, rooms)).toBe(before + 1);
    });
  });

  describe('a caller cannot choose another level', () => {
    /** A client that must never be asked for a transaction: the refusal comes first. */
    const never = {
      $transaction: () => {
        throw new Error('a transaction was opened');
      },
    } as unknown as PrismaClient;
    const asked = (options: Record<string, unknown>) => options as unknown as TxOptions;

    for (const level of ['Serializable', 'RepeatableRead', 'ReadCommitted', 'ReadUncommitted']) {
      it(`isolationLevel ${level}: refused before a transaction opens`, async () => {
        const options = asked({ isolationLevel: level });
        await expect(withContext(never, {}, levelOf, options)).rejects.toThrow(
          /isolationLevel.*MD-31/,
        );
        await expect(withTenant(never, NOBODY, levelOf, options)).rejects.toThrow(
          /isolationLevel.*MD-31/,
        );
        await expect(withPlatformSession(never, PLATFORM_HASH, levelOf, options)).rejects.toThrow(
          /isolationLevel.*MD-31/,
        );
      });
    }

    it('an unknown option, or a snapshot that is not true or false, is refused', async () => {
      await expect(withContext(never, {}, levelOf, asked({ readOnly: false }))).rejects.toThrow(
        /readOnly.*MD-31/,
      );
      await expect(withContext(never, {}, levelOf, asked({ snapshot: 'yes' }))).rejects.toThrow(
        /snapshot/,
      );
    });

    it('the platform never takes a snapshot', async () => {
      await expect(
        withPlatformSession(never, PLATFORM_HASH, levelOf, asked({ snapshot: true })),
      ).rejects.toThrow(/snapshot.*MD-31/);
    });
  });

  // The level is read back in the round trip the context already makes, so a driver or Prisma
  // version that stopped setting it would fail closed instead of running at the database default.
  describe('the level is checked, not assumed', () => {
    /** A client whose transactions run at `level`, whatever they are asked for. */
    const forcing = (client: PrismaClient, level: 'ReadCommitted' | 'RepeatableRead') =>
      ({
        $transaction: (fn: never, options?: object) =>
          client.$transaction(fn, { ...options, isolationLevel: level }),
      }) as unknown as PrismaClient;

    it('a context transaction that is not READ COMMITTED is refused', async () => {
      const s = await institute(app);
      const rr = forcing(app, 'RepeatableRead');
      for (const run of [
        () => withTenant(rr, s.tenantId, levelOf),
        () => withContext(rr, { userId: s.userId }, levelOf),
        () => withContext(rr, {}, levelOf),
        () => withPlatformSession(rr, PLATFORM_HASH, levelOf),
      ]) {
        await expect(run()).rejects.toThrow(/not READ COMMITTED/);
      }
    });

    it('a snapshot that is not REPEATABLE READ is refused', async () => {
      const s = await institute(app);
      await expect(
        withTenant(forcing(app, 'ReadCommitted'), s.tenantId, levelOf, { snapshot: true }),
      ).rejects.toThrow(/not a REPEATABLE READ snapshot/);
    });
  });
});

// ───────────── No other code chooses an isolation level ─────────────
// The level is set in one place (packages/db/src/tenancy/isolation.ts, and client.ts's defaults
// for every connection and every $transaction). Anywhere else in the API or the database package,
// choosing one (Prisma's isolationLevel, SET TRANSACTION ISOLATION LEVEL, a session or database
// default) or opening a transaction by hand (BEGIN, START TRANSACTION, which would skip Prisma's
// own SET) is refused here. Reading the level (`current_setting('transaction_isolation')`, the
// fees TrxID guard) is fine.

const ROOT = path.resolve(import.meta.dirname, '../../..');
const SCANNED = ['apps/api/src', 'packages/db/src'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'generated']);
const ALLOWED = new Set(['packages/db/src/tenancy/isolation.ts', 'packages/db/src/client.ts']);
const CHOOSES = new RegExp(
  [
    String.raw`isolationLevel`,
    // The SQL forms (SET TRANSACTION, BEGIN [WORK | TRANSACTION] … ISOLATION LEVEL), not the
    // words in prose (a message pointing at "The isolation level" in the docs).
    String.raw`\b(TRANSACTION|BEGIN|WORK)\s+ISOLATION\s+LEVEL`,
    String.raw`SESSION\s+CHARACTERISTICS`,
    // Setting the level or the default (SET, ALTER … SET, set_config, a `-c` option); reading
    // either with current_setting is fine (the fees TrxID guard, the start-up check).
    String.raw`\b(default_)?transaction_isolation['"]?\s*(=|\bTO\b)`,
    String.raw`set_config\(\s*'(default_)?transaction_isolation'`,
    String.raw`START\s+TRANSACTION`,
    String.raw`['"\x60;]\s*BEGIN\b`,
  ].join('|'),
  // Over the whole file, not line by line (review round 1 of #67, S1): SQL spans lines, and `\s`
  // spans them too.
  'gi',
);

/** Where the samples below stand (no allowance applies there). */
const SAMPLE_FILE = 'apps/api/src/sample.ts';

/** Comments blanked out, line numbers kept. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** The read-only snapshot is the export job's only (review round 2 of #67, nit 7). */
const ASKS_SNAPSHOT = /\bsnapshot\s*:\s*true\b/g;
const SNAPSHOT_ALLOWED = 'apps/api/src/exports/institute-export.processor.ts';

/**
 * The lines (1-based) where `code`, standing in `file`, chooses a level, opens a transaction by
 * hand or asks for the snapshot: each match of the whole comment-stripped source, by the line it
 * starts on.
 */
function choicesIn(code: string, file = SAMPLE_FILE): number[] {
  const source = withoutComments(code);
  const matches = [
    ...(ALLOWED.has(file) ? [] : source.matchAll(CHOOSES)),
    ...(file === SNAPSHOT_ALLOWED ? [] : source.matchAll(ASKS_SNAPSHOT)),
  ];
  return matches.map((m) => source.slice(0, m.index).split('\n').length).sort((a, b) => a - b);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return SKIP_DIRS.has(name) ? [] : sourceFiles(full);
    return /\.ts$/.test(name) && !/\.(test|spec)\.ts$/.test(name) ? [full] : [];
  });
}

describe('MD-31: no other code chooses an isolation level', () => {
  it('finds none outside isolation.ts and client.ts', () => {
    const problems: string[] = [];
    for (const dir of SCANNED) {
      for (const file of sourceFiles(path.join(ROOT, dir))) {
        const rel = path.relative(ROOT, file).replaceAll('\\', '/');
        const source = readFileSync(file, 'utf8');
        const lines = source.split('\n');
        for (const n of choicesIn(source, rel))
          problems.push(`${rel}:${n}: ${lines[n - 1]!.trim()}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('the scan finds what it looks for', () => {
    const caught = [
      "await prisma.$transaction(fn, { isolationLevel: 'Serializable' });",
      'await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;',
      "await c.$executeRawUnsafe('SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL X');",
      'await tx.$executeRawUnsafe("SET default_transaction_isolation = \'serializable\'");',
      "await tx.$executeRawUnsafe('SET transaction_isolation = 1');",
      "await tx.$queryRaw`SELECT set_config('transaction_isolation', 'serializable', true)`;",
      "await tx.$queryRaw`SELECT set_config('default_transaction_isolation', 'serializable', false)`;",
      `await su.$executeRawUnsafe("ALTER ROLE x SET default_transaction_isolation TO 'serializable'");`,
      "const options = '-c default_transaction_isolation=serializable';",
      "await client.query('BEGIN');",
      'await tx.$executeRaw`START TRANSACTION`;',
      // Review round 1 of #67 (S1): SQL over several lines, and BEGIN after another statement.
      'await tx.$executeRawUnsafe(`\n  BEGIN;\n  SELECT 1`);',
      'await tx.$executeRaw`\n START\n TRANSACTION`;',
      'await tx.$executeRaw`SET TRANSACTION ISOLATION\n LEVEL SERIALIZABLE`;',
      "await tx.$executeRawUnsafe('COMMIT; BEGIN');",
      'await tx.$executeRaw`begin work isolation level serializable`;',
    ];
    for (const code of caught) expect(choicesIn(code), code).not.toEqual([]);
    const allowed = [
      "SELECT current_setting('transaction_isolation') AS level",
      "SELECT current_setting('default_transaction_isolation') AS default_isolation",
      '// a comment may say isolationLevel or BEGIN',
      'this.context.beginTransaction(tx);',
      "'The login itself may be right; see docs/database.md → Querying → The isolation level.'",
      'await tx.$executeRaw`SET TRANSACTION READ ONLY`;',
    ];
    for (const code of allowed) expect(choicesIn(code), code).toEqual([]);
  });

  // Review round 2 of #67 (nit 7): the snapshot is the export's only, by the scan, not only by
  // convention.
  it('allows { snapshot: true } only in the export job', () => {
    const code = 'await this.jobs.run(tenantId, fn, { snapshot: true, timeoutMs: 1 });';
    expect(choicesIn(code, 'apps/api/src/fees/fee-jobs.ts')).toEqual([1]);
    expect(choicesIn(code, 'packages/db/src/tenancy/isolation.ts')).toEqual([1]);
    expect(choicesIn('const o = {\n  snapshot:\n    true,\n};')).toEqual([2]);
    expect(choicesIn(code, 'apps/api/src/exports/institute-export.processor.ts')).toEqual([]);
    expect(choicesIn('{ snapshot: opts.snapshot === true }')).toEqual([]);
  });

  it('names the line where a match starts', () => {
    const code = [
      'const a = 1;',
      '// BEGIN in a comment',
      'await tx.$executeRaw`SET TRANSACTION ISOLATION',
      '  LEVEL SERIALIZABLE`;',
      'await tx.$executeRawUnsafe(`',
      '  BEGIN;`);',
    ].join('\n');
    expect(choicesIn(code)).toEqual([3, 5]);
  });
});
