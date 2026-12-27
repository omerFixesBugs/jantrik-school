import { formatWithOptions } from 'node:util';
import { Logger } from '@nestjs/common';
import type { PrismaClient, TenantTx } from '@jantrik/db';
import type { Redis } from 'ioredis';

// Finding a sentinel wherever a device's request could have left it: every text-like column of
// the database, every Redis key and value, and everything printed. The device receivers' e2e specs
// (devices-ingest*.e2e-spec.ts) plant biometric-looking payloads and look for them here.

/** `table.column` of every text-like column in public that contains one of `needles`. */
export async function findInDatabase(tx: PrismaClient | TenantTx, needles: string[]) {
  const columns = await tx.$queryRaw<{ table: string; column: string; type: string }[]>`
    SELECT c.table_name AS table, c.column_name AS column, c.data_type AS type
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.data_type IN ('text', 'character varying', 'character', 'json', 'jsonb', 'bytea',
                          'ARRAY', 'USER-DEFINED')`;
  expect(columns.length).toBeGreaterThan(100);
  const id = (name: string) => `"${name.replace(/"/g, '""')}"`;
  const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
  const matches = (c: { column: string; type: string }) =>
    '(' +
    needles
      .map((_, i) =>
        c.type === 'bytea'
          ? `position(convert_to($${i + 1}, 'UTF8') in ${id(c.column)}) > 0`
          : `strpos(${id(c.column)}::text, $${i + 1}) > 0`,
      )
      .join(' OR ') +
    ')';
  // One scan per table (a query per column takes 25 times as long).
  const tables = new Map<string, typeof columns>();
  for (const c of columns) tables.set(c.table, [...(tables.get(c.table) ?? []), c]);
  const sql = [...tables]
    .map(([table, cols]) => {
      const labels = cols.map(
        (c) => `CASE WHEN ${matches(c)} THEN ${literal(`${table}.${c.column}`)} END`,
      );
      return (
        `SELECT f AS found FROM (SELECT ARRAY[${labels.join(', ')}] AS fs ` +
        `FROM public.${id(table)} WHERE ${cols.map(matches).join(' OR ')}) x, ` +
        `unnest(x.fs) AS f WHERE f IS NOT NULL`
      );
    })
    .join('\nUNION ALL\n');
  const rows = await tx.$queryRawUnsafe<{ found: string }[]>(sql, ...needles);
  return [...new Set(rows.map((r) => r.found))];
}

/**
 * Captures everything that could print until the mocks are restored: the streams, Nest's
 * Logger and console (vitest replaces console with its own, which does not write to
 * process.stdout). Each value is kept whole: objects to any depth, and Buffers and byte arrays
 * (inside objects too) also as UTF-8 text, base64 and hex, which printing would show only as
 * truncated hex.
 */
export function captureOutput(): string[] {
  const output: string[] = [];
  const textOf = (args: unknown[]) => {
    const bytes: string[] = [];
    const seen = new WeakSet<object>();
    const walk = (value: unknown): void => {
      if (value instanceof Uint8Array) {
        const b = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        bytes.push(b.toString('utf8'), b.toString('base64'), b.toString('hex'));
      } else if (value !== null && typeof value === 'object' && !seen.has(value)) {
        seen.add(value);
        const items =
          value instanceof Map
            ? [...value.keys(), ...value.values()]
            : value instanceof Set
              ? [...value]
              : Object.values(value);
        items.forEach(walk);
      }
    };
    args.forEach(walk);
    return [formatWithOptions({ depth: Infinity }, ...args), ...bytes].join('\n');
  };
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown) => {
      output.push(textOf([chunk]));
      return true;
    }) as typeof stream.write);
  }
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
    const original = Logger.prototype[level];
    vi.spyOn(Logger.prototype, level).mockImplementation(function (
      this: Logger,
      ...args: unknown[]
    ) {
      output.push(textOf(args));
      return (original as (...a: unknown[]) => void).apply(this, args);
    });
  }
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      output.push(textOf(args));
    });
  }
  return output;
}

/** Every key in the test Redis database whose name or value contains one of `needles`. */
export async function findInRedis(redis: Redis, needles: string[]) {
  const found: string[] = [];
  const has = (value: Buffer | string) => needles.some((n) => Buffer.from(value).includes(n));
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'COUNT', 1000);
    cursor = next;
    for (const key of keys) {
      const type = await redis.type(key);
      let values: (Buffer | string)[] = [];
      if (type === 'string') values = [(await redis.getBuffer(key)) ?? ''];
      else if (type === 'list') values = await redis.lrangeBuffer(key, 0, -1);
      else if (type === 'hash') {
        const hash = await redis.hgetallBuffer(key);
        values = [...Object.keys(hash), ...Object.values(hash)];
      } else if (type === 'set') values = await redis.smembersBuffer(key);
      else if (type === 'zset') values = await redis.zrangeBuffer(key, 0, -1);
      else if (type === 'stream') {
        const entries = (await redis.xrangeBuffer(key, '-', '+')) as unknown[];
        values = (entries.flat(Infinity) as unknown[]).filter(
          (v): v is Buffer | string => Buffer.isBuffer(v) || typeof v === 'string',
        );
      } else if (type !== 'none') throw new Error(`Unexpected Redis type ${type} at ${key}`);
      if (has(key) || values.some(has)) found.push(key);
    }
  } while (cursor !== '0');
  return found;
}
