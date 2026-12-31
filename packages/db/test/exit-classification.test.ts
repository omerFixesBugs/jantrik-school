import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EXIT_TABLES,
  EXPORTED_CLASSES,
  SECRET_LIKE_COLUMN,
  exportedTables,
  type ExitTableClass,
  type PrismaClient,
} from '../src/index.js';
import { ownerClient } from './helpers.js';

// Institute exit X1.1 (docs/exit.md → The table classification): every table of the schema is in
// exactly one class of docs/plans/institute-exit-export-delete.md, so the export (X1) and the purge
// (X2) cannot miss one. A new table fails here until it is classified in src/exit/tables.ts.

interface Column {
  table: string;
  column: string;
  type: string;
}

const TENANT_CLASSES: ExitTableClass[] = ['INSTITUTE', 'WORKING', 'JANTRIK_ACCOUNTS'];
const GLOBAL_CLASSES: ExitTableClass[] = ['PERSON', 'JANTRIK'];

describe('the exit classification of every table', () => {
  let owner: PrismaClient;
  let tables: { table: string; tenant: boolean }[];
  let columns: Column[];

  beforeAll(async () => {
    owner = ownerClient();
    tables = await owner.$queryRaw<{ table: string; tenant: boolean }[]>`
      SELECT c.relname AS table,
             EXISTS (SELECT 1 FROM pg_attribute a
                     WHERE a.attrelid = c.oid AND a.attname = 'tenant_id'
                       AND NOT a.attisdropped) AS tenant
      FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      ORDER BY 1`;
    columns = await owner.$queryRaw<Column[]>`
      SELECT c.relname AS table, a.attname AS column, t.typname AS type
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      JOIN pg_type t ON t.oid = a.atttypid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      ORDER BY 1, a.attnum`;
  });

  afterAll(async () => {
    await owner.$disconnect();
  });

  it('classifies every table of the schema (a new table fails here until it is classified)', () => {
    const missing = tables.map((t) => t.table).filter((t) => !(t in EXIT_TABLES));
    expect(missing, 'add these to packages/db/src/exit/tables.ts (docs/exit.md)').toEqual([]);
  });

  it('names no table that does not exist', () => {
    const known = new Set(tables.map((t) => t.table));
    expect(Object.keys(EXIT_TABLES).filter((t) => !known.has(t))).toEqual([]);
  });

  it('puts every tenant table in a tenant class and every global table in a global one', () => {
    const wrong = tables
      .filter(({ table, tenant }) => {
        const cls = EXIT_TABLES[table]?.class;
        if (!cls) return false;
        // tenants is the institute's own row (RLS on id): Jantrik's, reduced to a tombstone in X2.
        if (table === 'tenants') return cls !== 'JANTRIK';
        return tenant ? !TENANT_CLASSES.includes(cls) : !GLOBAL_CLASSES.includes(cls);
      })
      .map((t) => `${t.table}: ${EXIT_TABLES[t.table]!.class}`);
    expect(wrong).toEqual([]);
  });

  it('exports exactly the institute, working and Jantrik-accounts tables', () => {
    expect([...EXPORTED_CLASSES].sort()).toEqual([...TENANT_CLASSES].sort());
    const expected = tables
      .filter((t) => t.tenant && t.table !== 'tenants')
      .map((t) => t.table)
      .sort();
    expect(exportedTables().sort()).toEqual(expected);
  });

  it('every excluded or file column exists, and every reason is written down', () => {
    const known = new Set(columns.map((c) => `${c.table}.${c.column}`));
    const named = Object.entries(EXIT_TABLES).flatMap(([table, spec]) => [
      ...Object.entries(spec.exclude ?? {}).map(([column, reason]) => ({ table, column, reason })),
      ...(spec.file ? [{ table, column: spec.file.bytes, reason: 'file' }] : []),
    ]);
    expect(named.filter((n) => !known.has(`${n.table}.${n.column}`))).toEqual([]);
    expect(named.filter((n) => n.reason.trim().length < 4)).toEqual([]);
  });

  it('no exported table puts raw bytes in a CSV: every bytea column is a file or excluded', () => {
    const exported = new Set(exportedTables());
    const raw = columns
      .filter((c) => exported.has(c.table) && c.type === 'bytea')
      .filter((c) => {
        const spec = EXIT_TABLES[c.table]!;
        return spec.file?.bytes !== c.column && !(c.column in (spec.exclude ?? {}));
      })
      .map((c) => `${c.table}.${c.column}`);
    expect(raw).toEqual([]);
  });

  it('every secret-like column of an exported table is excluded or reviewed as not a secret', () => {
    // Credential hashes, ciphertexts and tokens never leave Jantrik (the plan's "never exported").
    // A new column whose name looks like one must be decided here: excluded, or listed under
    // `reviewed` with why it is the institute's own data.
    const exported = new Set(exportedTables());
    const undecided = columns
      .filter((c) => exported.has(c.table) && SECRET_LIKE_COLUMN.test(c.column))
      .filter((c) => {
        const spec = EXIT_TABLES[c.table]!;
        return !(c.column in (spec.exclude ?? {})) && !(c.column in (spec.reviewed ?? {}));
      })
      .map((c) => `${c.table}.${c.column}`);
    expect(undecided).toEqual([]);
    // The plan's list, by name.
    expect(EXIT_TABLES['payment_gateway_accounts']?.exclude).toHaveProperty(
      'credentials_ciphertext',
    );
    // The owner's decisions of 30 Nov 2026: Jantrik's key fingerprints and the QR lookup hash stay
    // out, harmless or not.
    expect(EXIT_TABLES['institute_exports']?.exclude).toHaveProperty('key_id');
    expect(EXIT_TABLES['issued_documents']?.exclude).toHaveProperty('verify_code_hash');
    expect(EXIT_TABLES['issued_documents']?.exclude).toHaveProperty('code_key_fp');
    for (const t of ['users', 'sessions', 'refresh_tokens', 'app_context_key']) {
      expect(EXPORTED_CLASSES.has(EXIT_TABLES[t]!.class), t).toBe(false);
    }
  });

  it('the pattern finds what it looks for', () => {
    for (const name of [
      'password_hash',
      'token_hash',
      'credentials_ciphertext',
      'totp_secret',
      'session_ref',
      'download_token',
      'otp_code',
      // Review round 1 of #58 (should-fix 9): keys, nonces, salts, signatures, MACs, PINs.
      'comm_key',
      'app_key',
      'hmac_key',
      'signing_key',
      'encryption_key',
      'webhook_key',
      'key',
      'nonce',
      'salt',
      'signature',
      'webhook_signature',
      'access_code',
      'pin',
      'device_pin',
      'jwt',
      'bearer',
      'cookie',
      'auth_header',
      'mac',
      'request_mac',
      // Review round 2 of #58 (nit 12).
      'passcode',
      'pwd',
      'admin_pwd',
      'api_keys',
      'signing_keys',
      'pin_code',
      'private',
      'iv',
      'aes_iv',
      // Security review of 30 Nov 2026 (should-fix): key ids and fingerprints, one-time and
      // verification codes, digests, encrypted data, tickets and links.
      'code_key_fp',
      'key_id',
      'key_fp',
      'key_material',
      'verify_code',
      'verification_code',
      'verify_url',
      'recovery_code',
      'login_code',
      'backup_code',
      'one_time_code',
      'onetime_code',
      'reset_code',
      'confirmation_code',
      'activation_code',
      'invite_code',
      'security_code',
      'qr_code',
      'qr_url',
      'fingerprint',
      'digest',
      'encrypted_payload',
      'passwd',
      'passphrase',
      'magic_link',
      'download_link',
      'checkout_url',
      'redirect_uri',
      'webhook_urls',
      'ticket',
      'challenge',
    ]) {
      expect(SECRET_LIKE_COLUMN.test(name), name).toBe(true);
    }
    for (const name of [
      'name_en',
      'sha256',
      'phone',
      'amount_paisa',
      'pinned',
      'design_id',
      'assigned_at',
      'keyboard_layout',
      'archive_reason',
      'is_active',
      'derivative',
      'monkeys',
      // Plain columns near the 30 Nov additions: a state is not a code, a preset is not a reset.
      'verified_at',
      'is_verified',
      'verified_by_id',
      'preset',
      'website',
      'code',
      'student_code',
      'return_code',
      'last_failure_code',
      'checksum',
      'turnkey_id',
    ]) {
      expect(SECRET_LIKE_COLUMN.test(name), name).toBe(false);
    }
  });

  it("the code hashes kept after an exit are Jantrik's, kept with the tombstone and never exported (6 Dec 2026)", () => {
    // The purge (X2b) copies a leaving institute's verification hashes here before it deletes
    // issued_documents, so the public page can say the institute left (docs/exit.md). They must
    // survive the purge: kept (JANTRIK, like tenant_exits), not deleted with the institute's rows.
    expect(EXIT_TABLES['exit_document_codes']?.class).toBe('JANTRIK');
    expect(exportedTables()).not.toContain('exit_document_codes');
    expect(tables.find((t) => t.table === 'exit_document_codes')).toEqual({
      table: 'exit_document_codes',
      tenant: false,
    });
  });

  it("the invoice SMS claims are Jantrik's, kept with the tombstone and never exported (self-serve 5c)", () => {
    // SS-5c.9: Jantrik's record that an invoice reminder went, as the trial reminders' claims.
    expect(EXIT_TABLES['platform_invoice_reminders']?.class).toBe('JANTRIK');
    expect(exportedTables()).not.toContain('platform_invoice_reminders');
    expect(tables.find((t) => t.table === 'platform_invoice_reminders')).toEqual({
      table: 'platform_invoice_reminders',
      tenant: false,
    });
  });

  it("the student tally is Jantrik's, never exported (self-serve 5a-5)", () => {
    // A transaction's change of an institute's active students until its commit, which records the
    // count and removes it: Jantrik's working rows, never committed, which no login may read.
    expect(EXIT_TABLES['billing_student_tallies']?.class).toBe('JANTRIK');
    expect(exportedTables()).not.toContain('billing_student_tallies');
    expect(tables.find((t) => t.table === 'billing_student_tallies')).toEqual({
      table: 'billing_student_tallies',
      tenant: false,
    });
  });

  it("the sign-up requests are Jantrik's and never exported (self-serve 6a)", () => {
    // SS-6a.6: who signed up and how far it got, before any institute exists: Jantrik's record.
    expect(EXIT_TABLES['signup_requests']?.class).toBe('JANTRIK');
    expect(exportedTables()).not.toContain('signup_requests');
    expect(tables.find((t) => t.table === 'signup_requests')).toEqual({
      table: 'signup_requests',
      tenant: false,
    });
  });

  it('every exported table has a primary key, so the export reads it in a fixed order', async () => {
    const rows = await owner.$queryRaw<{ table: string }[]>`
      SELECT c.relname AS table FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary)`;
    const keyed = new Set(rows.map((r) => r.table));
    expect(exportedTables().filter((t) => !keyed.has(t))).toEqual([]);
  });
});
