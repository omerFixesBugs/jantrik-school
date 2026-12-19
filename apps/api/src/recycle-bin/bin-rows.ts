import { Prisma, RECYCLE_BIN_TABLE_NAMES, type RecycleBinTable, type TenantTx } from '@jantrik/db';
import { apiError } from '../common/api-error.js';

/**
 * One table's rows in a recycle bin snapshot (phase 2 item 7a, P2-7a.1): every column of each row
 * as `to_jsonb` gives it, with the table's columns and their types as they were at the delete, so
 * a restore notices a table changed since (409 RESTORE_SCHEMA_CHANGED) instead of guessing.
 */
export interface BinTable {
  table: RecycleBinTable;
  columns: string[];
  types: string[];
  rows: Record<string, unknown>[];
}

/** A kind's rows, parents first (RECYCLE_BIN_TABLES). */
export interface BinSnapshot {
  tables: BinTable[];
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

/** A snapshot table's name as SQL: only the bin's own list (never a name from a request). */
function tableSql(table: string): Prisma.Sql {
  if (!RECYCLE_BIN_TABLE_NAMES.has(table) || !IDENT.test(table)) {
    throw new Error(`Not a recycle bin table: ${table}`);
  }
  return Prisma.raw(`public.${table}`);
}

/** The table's columns and types in order, as the catalog has them now. */
async function tableShape(
  tx: TenantTx,
  table: RecycleBinTable,
): Promise<{ columns: string[]; types: string[] }> {
  tableSql(table);
  const rows = await tx.$queryRaw<{ name: string; type: string }[]>`
    SELECT a.attname::text AS name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = ${`public.${table}`}::regclass AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum`;
  return { columns: rows.map((r) => r.name), types: rows.map((r) => r.type) };
}

/**
 * The rows of `table` that `where` picks (RLS keeps them to the institute), every column, in id
 * order. Called by the module that owns the table, inside its delete's transaction, before the
 * delete (rule 4: no module reads another's tables).
 */
export async function snapshotTable(
  tx: TenantTx,
  table: RecycleBinTable,
  where: Prisma.Sql,
): Promise<BinTable> {
  const shape = await tableShape(tx, table);
  const [row] = await tx.$queryRaw<{ rows: Record<string, unknown>[] }[]>`
    SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]'::jsonb) AS rows
    FROM ${tableSql(table)} t WHERE ${where}`;
  return { table, ...shape, rows: row!.rows };
}

/**
 * 409 RESTORE_SCHEMA_CHANGED unless the table's columns and their types are now those of the
 * snapshot, and each row has exactly those columns. The service checks every table of an item
 * before its kind's code reads a row (review round 1 of #168, S1: a column renamed or added since
 * would otherwise reach that code as undefined). Returns the table's columns.
 */
export async function assertShape(tx: TenantTx, t: BinTable): Promise<string[]> {
  const live = await tableShape(tx, t.table);
  const same =
    Array.isArray(t.columns) &&
    Array.isArray(t.types) &&
    Array.isArray(t.rows) &&
    live.columns.length === t.columns.length &&
    live.columns.every((c, i) => c === t.columns[i] && live.types[i] === t.types[i]) &&
    t.rows.every(
      (r) =>
        Object.keys(r).length === live.columns.length &&
        live.columns.every((c) => Object.hasOwn(r, c)),
    );
  if (!same) {
    throw apiError(409, 'RESTORE_SCHEMA_CHANGED', 'The table changed since the delete', {
      table: t.table,
    });
  }
  return live.columns;
}

/**
 * Writes a snapshot table's rows back, each under its own id with every column as it was but
 * `updated_at` (now), in one INSERT (P2-7a.3). Refused with nothing written: 409
 * RESTORE_SCHEMA_CHANGED when the table is not as the snapshot has it (`assertShape`, again); a
 * unique key now taken, 409 RESTORE_TAKEN; a row it points at gone, 409 RESTORE_PARENT_GONE (the
 * adapters check their parents first and name them; these are the database's backstops). Returns
 * the rows written.
 */
export async function restoreTable(tx: TenantTx, t: BinTable): Promise<number> {
  const liveColumns = await assertShape(tx, t);
  if (t.rows.length === 0) return 0;
  if (liveColumns.some((c) => !IDENT.test(c))) throw new Error(`Odd column in ${t.table}`);
  const table = tableSql(t.table);
  const columns = Prisma.raw(liveColumns.map((c) => `"${c}"`).join(', '));
  const values = Prisma.raw(
    liveColumns.map((c) => (c === 'updated_at' ? 'now()' : `r."${c}"`)).join(', '),
  );
  try {
    return await tx.$executeRaw`
      INSERT INTO ${table} (${columns})
      SELECT ${values} FROM jsonb_populate_recordset(NULL::${table}, ${JSON.stringify(t.rows)}::jsonb) AS r`;
  } catch (error) {
    const code = pgCode(error);
    if (code === '23505') {
      throw apiError(409, 'RESTORE_TAKEN', 'Something made since the delete has its place', {
        table: t.table,
      });
    }
    if (code === '23503') {
      throw apiError(409, 'RESTORE_PARENT_GONE', 'Something it belongs to is gone', {
        table: t.table,
        parent: null,
      });
    }
    throw error;
  }
}

/** The PostgreSQL error code of a failed query, through Prisma's or the pg adapter's wrapping. */
export function pgCode(error: unknown): string | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = error.meta as
      | {
          code?: unknown;
          driverAdapterError?: { cause?: { originalCode?: unknown; code?: unknown } };
        }
      | undefined;
    const cause = meta?.driverAdapterError?.cause;
    for (const c of [cause?.originalCode, meta?.code, cause?.code]) {
      if (typeof c === 'string' && /^[0-9A-Z]{5}$/.test(c)) return c;
    }
    if (error.code === 'P2002') return '23505';
    if (error.code === 'P2003') return '23503';
  }
  const message = error instanceof Error ? error.message : '';
  if (/duplicate key value|unique constraint/i.test(message)) return '23505';
  if (/foreign key constraint/i.test(message)) return '23503';
  return null;
}

/**
 * 409 RESTORE_PARENT_GONE naming what the work belonged to and is gone since (a subject, chapter,
 * exam subject, section, room …; P2-7a.3), with what the screen needs to say it.
 */
export function parentGone(parent: string, extra: Record<string, unknown> = {}) {
  return apiError(409, 'RESTORE_PARENT_GONE', `Its ${parent} is gone`, { parent, ...extra });
}

/** 409 RESTORE_TAKEN: what the work held (its id, a routine's date) is used since. */
export function restoreTaken(what: string, extra: Record<string, unknown> = {}) {
  return apiError(409, 'RESTORE_TAKEN', `Its ${what} is used since the delete`, {
    taken: what,
    ...extra,
  });
}
