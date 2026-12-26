import { EXIT_TABLES, excludedColumns, exportedTables, type TenantTx } from '@jantrik/db';
import type { FileStore } from '../files/file-store.js';
import { CSV_BOM, exportCsvLine } from './export-csv.js';
import { exportReadme } from './export-readme.js';
import type { ExportZip, ZipEntryFacts } from './export-zip.js';

// What goes into an institute's full export (docs/exit.md → Format, decision X-D), read inside
// one read-only snapshot transaction of the institute's signed context: every statement is
// limited by RLS to that institute, and each also names it (tenant_id = the context's institute)
// as a second line. Tables are read in primary-key order through a cursor, a page at a time.

const PAGE = 1000;
const FILE_PAGE = 50;
const CURSOR = 'jantrik_export_rows';

/** The institute of the signed context, in every statement. */
const THIS_INSTITUTE = '(SELECT public.app_current_tenant_id())';

const quoteIdent = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Unexpected identifier: ${name}`);
  return `"${name}"`;
};

interface ColumnInfo {
  name: string;
  type: string;
  category: string;
}

export interface ManifestFile extends ZipEntryFacts {
  kind: 'table' | 'people' | 'file' | 'readme';
  table?: string;
  class?: string;
  rows?: number;
  columns?: string[];
}

export interface ExportInstitute {
  id: string;
  slug: string;
  name: string;
  timezone: string;
}

export interface ExportContents {
  files: ManifestFile[];
  rowCount: number;
  fileCount: number;
}

/**
 * The snapshot's settings. A cursor is planned for its first rows (cursor_tuple_fraction 0.1),
 * which made audit_logs walk the whole table's primary key, every institute's rows, and filter
 * by institute (1.1 s against 52 ms in review round 1 of #58): the export reads every row, so it
 * plans each cursor as a whole query.
 */
export async function prepareSnapshot(tx: TenantTx): Promise<void> {
  await tx.$executeRawUnsafe('SET LOCAL cursor_tuple_fraction = 1');
}

/** Reads one SELECT through a cursor, a page at a time. */
async function* pages<T>(tx: TenantTx, sql: string, size = PAGE): AsyncGenerator<T[]> {
  await tx.$executeRawUnsafe(`DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${sql}`);
  try {
    for (;;) {
      const rows = await tx.$queryRawUnsafe<T[]>(`FETCH FORWARD ${size} FROM ${CURSOR}`);
      if (rows.length === 0) return;
      yield rows;
    }
  } finally {
    await tx.$executeRawUnsafe(`CLOSE ${CURSOR}`);
  }
}

async function columnsOf(tx: TenantTx, table: string): Promise<ColumnInfo[]> {
  return tx.$queryRaw<ColumnInfo[]>`
    SELECT a.attname::text AS name, t.typname::text AS type, t.typcategory::text AS category
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
    WHERE a.attrelid = pg_catalog.to_regclass('public.' || pg_catalog.quote_ident(${table}))
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum`;
}

async function primaryKeyOf(tx: TenantTx, table: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ name: string }[]>`
    SELECT a.attname::text AS name
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
    WHERE i.indrelid = pg_catalog.to_regclass('public.' || pg_catalog.quote_ident(${table}))
      AND i.indisprimary
    ORDER BY pg_catalog.array_position(i.indkey::int2[], a.attnum)`;
  if (rows.length === 0) throw new Error(`No primary key: ${table}`);
  return rows.map((r) => r.name);
}

/**
 * The CSV columns of one table and the SQL that makes them: everything as text, booleans as
 * true/false, times in UTC (ISO) plus the institute's local time, money in paisa plus taka,
 * arrays as JSON. Excluded and byte columns are left out.
 */
export function csvColumns(
  table: string,
  columns: ColumnInfo[],
): { header: string[]; exprs: string[] } {
  const spec = EXIT_TABLES[table]!;
  const header: string[] = [];
  const exprs: string[] = [];
  for (const c of columns) {
    if (c.name in (spec.exclude ?? {}) || spec.file?.bytes === c.name) continue;
    if (c.type === 'bytea') throw new Error(`Unclassified bytes: ${table}.${c.name}`);
    const col = `t.${quoteIdent(c.name)}`;
    header.push(c.name);
    if (c.category === 'A') {
      exprs.push(`pg_catalog.array_to_json(${col})::text`);
    } else if (c.type === 'timestamptz') {
      exprs.push(`pg_catalog.to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);
      header.push(`${c.name}_local`);
      exprs.push(`pg_catalog.to_char(${col} AT TIME ZONE z.tz, 'YYYY-MM-DD HH24:MI:SS')`);
    } else if (c.type === 'timestamp') {
      exprs.push(`pg_catalog.to_char(${col}, 'YYYY-MM-DD"T"HH24:MI:SS.MS')`);
    } else if (c.type === 'date') {
      exprs.push(`pg_catalog.to_char(${col}, 'YYYY-MM-DD')`);
    } else if (c.type === 'bool') {
      exprs.push(`CASE WHEN ${col} THEN 'true' WHEN NOT ${col} THEN 'false' END`);
    } else if (/_paisa$/.test(c.name) && ['int2', 'int4', 'int8'].includes(c.type)) {
      exprs.push(`${col}::text`);
      header.push(c.name.replace(/_paisa$/, '_taka'));
      exprs.push(`((${col})::numeric / 100)::numeric(20, 2)::text`);
    } else {
      exprs.push(`${col}::text`);
    }
  }
  return { header, exprs };
}

const ZONE = `CROSS JOIN (SELECT timezone AS tz FROM public.tenants WHERE id = ${THIS_INSTITUTE}) z`;

/** Writes one table as data/<table>.csv. */
async function writeTable(tx: TenantTx, zip: ExportZip, table: string): Promise<ManifestFile> {
  const { header, exprs } = csvColumns(table, await columnsOf(tx, table));
  const order = (await primaryKeyOf(tx, table)).map((c) => `t.${quoteIdent(c)}`).join(', ');
  const select = exprs.map((e, i) => `${e} AS c${i}`).join(', ');
  const sql =
    `SELECT ${select} FROM public.${quoteIdent(table)} t ${ZONE} ` +
    `WHERE t.tenant_id = ${THIS_INSTITUTE} ORDER BY ${order}`;
  const entry = zip.entry(`data/${table}.csv`, { compress: true });
  await entry.write(CSV_BOM + exportCsvLine(header));
  let rows = 0;
  for await (const page of pages<Record<string, string | null>>(tx, sql)) {
    rows += page.length;
    await entry.write(
      page.map((r) => exportCsvLine(header.map((_h, i) => r[`c${i}`] ?? null))).join(''),
    );
  }
  const facts = await entry.end();
  return {
    ...facts,
    kind: 'table',
    table,
    class: EXIT_TABLES[table]!.class,
    rows,
    columns: header,
  };
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const ext = (mime: string) => EXTENSIONS[mime] ?? 'bin';

/** Writes a table's byte column as files (admission photos): files/<dir>/<id>.<ext>. */
async function writeTableFiles(
  tx: TenantTx,
  zip: ExportZip,
  table: string,
): Promise<ManifestFile[]> {
  const spec = EXIT_TABLES[table]!.file!;
  const order = (await primaryKeyOf(tx, table)).map((c) => `t.${quoteIdent(c)}`).join(', ');
  const sql =
    `SELECT t.${quoteIdent(spec.name)}::text AS name, t.${quoteIdent(spec.mime)}::text AS mime, ` +
    `t.${quoteIdent(spec.bytes)} AS bytes FROM public.${quoteIdent(table)} t ` +
    `WHERE t.tenant_id = ${THIS_INSTITUTE} ORDER BY ${order}`;
  const out: ManifestFile[] = [];
  for await (const page of pages<{ name: string; mime: string; bytes: Uint8Array }>(
    tx,
    sql,
    FILE_PAGE,
  )) {
    for (const row of page) {
      const facts = await zip.put(`files/${spec.dir}/${row.name}.${ext(row.mime)}`, row.bytes, {
        compress: false,
      });
      out.push({ ...facts, kind: 'file', table });
    }
  }
  return out;
}

/** The table whose bytes only the FileStore reads (docs/files.md), named by the classification. */
export const FILE_STORE_TABLE = Object.keys(EXIT_TABLES).find((t) => EXIT_TABLES[t]!.fileStore)!;

const KIND_DIRS: Record<string, string> = {
  STUDENT_PHOTO: 'student-photo',
  APPLICANT_PHOTO: 'applicant-photo',
  LOGO: 'logo',
  SIGNATURE: 'signature',
  SEAL: 'seal',
  DOCUMENT_ASSET: 'document-asset',
  BAZAR_MEMO: 'bazar-memo',
  DIARY_IMAGE: 'diary-image',
  QUESTION_IMAGE: 'question-image',
  SUPPORT_SCREENSHOT: 'support-screenshot',
  WEBSITE_IMAGE: 'website-image',
};

/** The stored images, through the FileStore (only it touches their table, docs/files.md). */
async function writeStoredFiles(files: FileStore, zip: ExportZip): Promise<ManifestFile[]> {
  const out: ManifestFile[] = [];
  let after: string | null = null;
  for (;;) {
    const page = await files.exportPage(after, FILE_PAGE);
    if (page.length === 0) return out;
    for (const f of page) {
      const dir = KIND_DIRS[f.kind] ?? f.kind.toLowerCase().replace(/_/g, '-');
      const facts = await zip.put(`files/${dir}/${f.id}.${ext(f.mime)}`, f.bytes, {
        compress: false,
      });
      out.push({ ...facts, kind: 'file', table: FILE_STORE_TABLE });
    }
    after = page[page.length - 1]!.id;
  }
}

// ─────────────────────────── people/: the friendlier lists ───────────────────────────

const PEOPLE: { path: string; header: string[]; sql: string }[] = [
  {
    path: 'people/students.csv',
    header: [
      'student_code',
      'name_bn',
      'name_en',
      'status',
      'gender',
      'date_of_birth',
      'birth_registration_no',
      'father_name_bn',
      'father_name_en',
      'mother_name_bn',
      'mother_name_en',
      'present_address',
      'permanent_address',
      'academic_year',
      'class_bn',
      'class_en',
      'section',
      'roll',
      'guardians',
      'primary_guardian_phone',
      'left_on',
      'leave_reason',
    ],
    sql: `SELECT s.student_code AS c0, s.name_bn AS c1, s.name_en AS c2, s.status::text AS c3,
        s.gender::text AS c4, pg_catalog.to_char(s.date_of_birth, 'YYYY-MM-DD') AS c5,
        s.birth_registration_no AS c6, s.father_name_bn AS c7, s.father_name_en AS c8,
        s.mother_name_bn AS c9, s.mother_name_en AS c10, s.present_address AS c11,
        s.permanent_address AS c12, e.year_name AS c13, e.class_bn AS c14, e.class_en AS c15,
        e.section AS c16, e.roll::text AS c17,
        (SELECT pg_catalog.string_agg(
                  coalesce(g.name_bn, g.name_en, '') || ' (' || sg.relation::text || ', ' ||
                  coalesce(g.phone, '') || ')', '; ' ORDER BY sg.is_primary DESC, g.id)
           FROM public.student_guardians sg JOIN public.guardians g ON g.id = sg.guardian_id
          WHERE sg.student_id = s.id AND sg.tenant_id = ${THIS_INSTITUTE}) AS c18,
        (SELECT g.phone FROM public.student_guardians sg JOIN public.guardians g ON g.id = sg.guardian_id
          WHERE sg.student_id = s.id AND sg.tenant_id = ${THIS_INSTITUTE}
          ORDER BY sg.is_primary DESC, g.id LIMIT 1) AS c19,
        pg_catalog.to_char(s.left_on, 'YYYY-MM-DD') AS c20, s.leave_reason AS c21
      FROM public.students s
      LEFT JOIN LATERAL (
        SELECT y.name AS year_name, cl.name_bn AS class_bn, cl.name_en AS class_en,
               sec.name AS section, en.roll
          FROM public.enrolments en
          JOIN public.academic_years y ON y.id = en.academic_year_id
          JOIN public.class_levels cl ON cl.id = en.class_level_id
          LEFT JOIN public.sections sec ON sec.id = en.section_id
         WHERE en.student_id = s.id AND en.tenant_id = ${THIS_INSTITUTE}
         ORDER BY y.is_current DESC, y.start_date DESC LIMIT 1) e ON true
      WHERE s.tenant_id = ${THIS_INSTITUTE} AND s.deleted_at IS NULL
      ORDER BY s.student_code, s.id`,
  },
  {
    path: 'people/staff.csv',
    header: ['name', 'name_bn', 'phone', 'roles', 'membership', 'added_on'],
    sql: `SELECT sp.name AS c0, sp.name_bn AS c1, sp.phone AS c2,
        (SELECT pg_catalog.string_agg(m.role::text, ', ' ORDER BY m.role::text)
           FROM public.memberships m
          WHERE m.user_id = sp.user_id AND m.tenant_id = ${THIS_INSTITUTE}
            AND m.role::text <> 'GUARDIAN') AS c3,
        (SELECT pg_catalog.string_agg(DISTINCT m.status::text, ', ')
           FROM public.memberships m
          WHERE m.user_id = sp.user_id AND m.tenant_id = ${THIS_INSTITUTE}
            AND m.role::text <> 'GUARDIAN') AS c4,
        pg_catalog.to_char(sp.created_at AT TIME ZONE z.tz, 'YYYY-MM-DD') AS c5
      FROM public.staff_profiles sp ${ZONE}
      WHERE sp.tenant_id = ${THIS_INSTITUTE}
      ORDER BY sp.name, sp.id`,
  },
  {
    path: 'people/guardians.csv',
    header: ['name_bn', 'name_en', 'phone', 'email', 'occupation', 'address', 'children'],
    sql: `SELECT g.name_bn AS c0, g.name_en AS c1, g.phone AS c2, g.email AS c3,
        g.occupation AS c4, g.address AS c5,
        (SELECT pg_catalog.string_agg(s.student_code || ' ' || coalesce(s.name_bn, s.name_en, ''),
                                      '; ' ORDER BY s.student_code)
           FROM public.student_guardians sg JOIN public.students s ON s.id = sg.student_id
          WHERE sg.guardian_id = g.id AND sg.tenant_id = ${THIS_INSTITUTE}) AS c6
      FROM public.guardians g
      WHERE g.tenant_id = ${THIS_INSTITUTE}
      ORDER BY g.name_en, g.id`,
  },
];

async function writePeople(tx: TenantTx, zip: ExportZip): Promise<ManifestFile[]> {
  const out: ManifestFile[] = [];
  for (const list of PEOPLE) {
    const entry = zip.entry(list.path, { compress: true });
    await entry.write(CSV_BOM + exportCsvLine(list.header));
    let rows = 0;
    for await (const page of pages<Record<string, string | null>>(tx, list.sql)) {
      rows += page.length;
      await entry.write(
        page.map((r) => exportCsvLine(list.header.map((_h, i) => r[`c${i}`] ?? null))).join(''),
      );
    }
    out.push({ ...(await entry.end()), kind: 'people', rows, columns: list.header });
  }
  return out;
}

/**
 * Writes the whole export into `zip` (README and manifest last, as they describe the rest). Runs
 * in the snapshot transaction `tx`; `files` works in the same transaction.
 */
export async function writeInstituteExport(input: {
  tx: TenantTx;
  files: FileStore;
  zip: ExportZip;
  institute: ExportInstitute;
  exportId: string;
  createdAt: Date;
  requestedBy: 'OWNER' | 'PLATFORM';
}): Promise<ExportContents> {
  const { tx, zip } = input;
  // The context is the institute this export is for, or nothing is written at all.
  const [ctx] = await tx.$queryRaw<{ tenant: string | null }[]>`
    SELECT (SELECT public.app_current_tenant_id())::text AS tenant`;
  if (ctx?.tenant !== input.institute.id) throw new Error('EXPORT_CONTEXT_MISMATCH');
  await prepareSnapshot(tx);

  const written: ManifestFile[] = [];
  for (const table of exportedTables()) written.push(await writeTable(tx, zip, table));
  written.push(...(await writePeople(tx, zip)));
  written.push(...(await writeStoredFiles(input.files, zip)));
  for (const table of exportedTables().filter((t) => EXIT_TABLES[t]!.file)) {
    written.push(...(await writeTableFiles(tx, zip, table)));
  }
  const excluded = excludedColumns();
  const readme = await zip.put('README.md', exportReadme({ ...input, files: written, excluded }), {
    compress: true,
  });
  written.push({ ...readme, kind: 'readme' });
  const rowCount = written.reduce((n, f) => n + (f.kind === 'table' ? (f.rows ?? 0) : 0), 0);
  const fileCount = written.filter((f) => f.kind === 'file').length;
  const manifest = {
    format: 'jantrik-institute-export',
    formatVersion: 1,
    exportId: input.exportId,
    createdAt: input.createdAt.toISOString(),
    requestedBy: input.requestedBy,
    institute: input.institute,
    snapshot: 'every table as of one moment (one REPEATABLE READ transaction)',
    rowCount,
    fileCount,
    files: written,
    excludedColumns: excluded,
  };
  await zip.put('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, { compress: true });
  return { files: written, rowCount, fileCount };
}
