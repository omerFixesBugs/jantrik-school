import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keepExitDocumentCodes, withContext, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createStudent, createTenant, ownerClient, testYear } from './helpers.js';

// Issued papers after an exit (6 Dec 2026, proposed: decisions-pending VX-f; docs/exit.md → Not
// built here, X2b): the purge's first step, before issued_documents is deleted, copies the
// institute's verification hashes into exit_document_codes, so /v/<code> can still say the
// institute no longer uses Jantrik instead of "not found". keepExitDocumentCodes runs as the purge will: the schema owner's login in the
// institute's own signed context (decision X-F). Only that institute's hashes, safe to run twice.

const side = { v: 1, background: null, bands: null, elements: [] };
const sha = (b: Uint8Array) => Buffer.from(createHash('sha256').update(b).digest());

describe('keepExitDocumentCodes (the purge step, X2b)', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let serial = 0;

  /** An institute with `n` issued documents; returns their hashes (hex). */
  async function institute(n: number) {
    const t = await createTenant(app);
    const templateId = await withTenant(app, t.id, async (tx) => {
      const tpl = await tx.documentTemplate.create({
        data: {
          tenantId: t.id,
          kind: 'TESTIMONIAL',
          name: 'Testimonial',
          locale: 'bn',
          page: 'A4',
          orientation: 'PORTRAIT',
          front: side,
          schemaVersion: 1,
        },
        select: { id: true },
      });
      await tx.documentTemplateVersion.create({
        data: {
          tenantId: t.id,
          templateId: tpl.id,
          version: 1,
          locale: 'bn',
          page: 'A4',
          orientation: 'PORTRAIT',
          front: side,
          schemaVersion: 1,
        },
      });
      return tpl.id;
    });
    const hashes: string[] = [];
    for (let i = 0; i < n; i++) {
      const { student } = await createStudent(app, t.id, `S-${randomUUID().slice(0, 6)}`);
      const hash = sha(randomBytes(16));
      await withTenant(app, t.id, (tx) =>
        tx.issuedDocument.create({
          data: {
            id: randomUUID(),
            tenantId: t.id,
            kind: 'TESTIMONIAL',
            studentId: student.id,
            templateId,
            templateVersion: 1,
            serialYear: testYear(),
            serialNo: ++serial,
            verifyCodeHash: hash,
            codeKeyFp: '0a1b2c3d',
            data: {},
            studentNameBn: 'রাফি',
            issuedOn: new Date(`${testYear()}-03-15`),
          },
        }),
      );
      hashes.push(hash.toString('hex'));
    }
    return { id: t.id, hashes: hashes.sort() };
  }

  const setStatus = (
    tenantId: string,
    status: 'ACTIVE' | 'TRIAL' | 'SUSPENDED' | 'ARCHIVED' | 'DELETED',
  ) =>
    withTenant(
      owner,
      tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE tenants SET status = ${status}::tenant_status WHERE id = ${tenantId}::uuid`,
    );
  /** As the purge will run it: the owner's login, the institute's signed context. */
  const keep = (tenantId: string) =>
    withTenant(owner, tenantId, (tx) => keepExitDocumentCodes(tx, tenantId));
  /** What the table holds for these institutes (the owner reads it: no RLS). */
  const kept = async (...tenantIds: string[]) =>
    (
      await owner.$queryRaw<{ hash: string; institute: string }[]>`
        SELECT encode(code_hash, 'hex') AS hash, institute_id::text AS institute
        FROM exit_document_codes WHERE institute_id = ANY (${tenantIds}::uuid[])
        ORDER BY 1`
    ).map((r) => `${r.institute}:${r.hash}`);
  const expected = (t: { id: string; hashes: string[] }) => t.hashes.map((h) => `${t.id}:${h}`);

  beforeAll(() => {
    app = appClient();
    owner = ownerClient();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it("copies only the signed institute's hashes, with the institute and nothing else", async () => {
    const a = await institute(3);
    const b = await institute(2);
    await setStatus(a.id, 'ARCHIVED');
    await setStatus(b.id, 'ARCHIVED');
    expect(await keep(a.id)).toBe(3);
    expect(await kept(a.id, b.id)).toEqual(expected(a).sort());
  });

  it('is safe to run twice, and again after the register rows are gone (a resumed purge)', async () => {
    const a = await institute(2);
    await setStatus(a.id, 'ARCHIVED');
    expect(await keep(a.id)).toBe(2);
    expect(await keep(a.id)).toBe(0);
    expect(await kept(a.id)).toEqual(expected(a).sort());
    // The purge then deletes the register; a run after that keeps what it kept.
    await withTenant(
      owner,
      a.id,
      (tx) => tx.$executeRaw`DELETE FROM issued_documents WHERE tenant_id = ${a.id}::uuid`,
    );
    expect(await keep(a.id)).toBe(0);
    expect(await kept(a.id)).toEqual(expected(a).sort());
  });

  it('runs for a DELETED institute too (the re-purge after a restore, X-I)', async () => {
    const a = await institute(1);
    await setStatus(a.id, 'ARCHIVED');
    await setStatus(a.id, 'DELETED');
    expect(await keep(a.id)).toBe(1);
    expect(await kept(a.id)).toEqual(expected(a));
  });

  it("refuses outside the institute's own signed context, and copies nothing", async () => {
    const a = await institute(1);
    const b = await institute(1);
    await setStatus(a.id, 'ARCHIVED');
    await setStatus(b.id, 'ARCHIVED');
    await expect(withContext(owner, {}, (tx) => keepExitDocumentCodes(tx, a.id))).rejects.toThrow(
      /signed context/,
    );
    await expect(withTenant(owner, b.id, (tx) => keepExitDocumentCodes(tx, a.id))).rejects.toThrow(
      /signed context/,
    );
    expect(await kept(a.id, b.id)).toEqual([]);
  });

  it('refuses an institute that is not leaving (TRIAL, ACTIVE, SUSPENDED)', async () => {
    for (const status of ['TRIAL', 'ACTIVE', 'SUSPENDED'] as const) {
      const a = await institute(1);
      await setStatus(a.id, status);
      await expect(keep(a.id), status).rejects.toThrow(/read-only or deleted/);
      expect(await kept(a.id)).toEqual([]);
    }
  });

  // It stops at the FOR SHARE lock on the institute (that needs UPDATE on tenants, which the API
  // login lacks), before exit_document_codes; no role but jantrik_verify has any right on that
  // table either (document-verify.test.ts).
  it('the API login cannot run it: it cannot lock the institute row', async () => {
    const a = await institute(1);
    await setStatus(a.id, 'ARCHIVED');
    await expect(withTenant(app, a.id, (tx) => keepExitDocumentCodes(tx, a.id))).rejects.toThrow(
      /permission denied for table tenants/,
    );
    expect(await kept(a.id)).toEqual([]);
  });

  // Review round 1 of #73 (nit): the institute's status is read FOR SHARE, so a cancel (which
  // updates the tenants row) cannot slip between the check and the copy; it waits for the commit.
  it("holds the institute's row until it commits: a concurrent status change waits", async () => {
    const a = await institute(1);
    await setStatus(a.id, 'ARCHIVED');
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((r) => (locked = r));
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    const copy = withTenant(owner, a.id, async (tx) => {
      await keepExitDocumentCodes(tx, a.id);
      locked();
      await held;
    });
    try {
      await isLocked;
      await expect(
        withTenant(owner, a.id, async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '300ms'`;
          await tx.$executeRaw`UPDATE tenants SET status = 'ACTIVE' WHERE id = ${a.id}::uuid`;
        }),
      ).rejects.toThrow(/lock timeout/);
    } finally {
      release();
      await copy;
    }
  });
});

// Review round 1 of #73 (SF2): the purge's first step cannot be skipped silently. A register row
// is deleted only once its hash is kept for its own institute (trigger
// issued_documents_keep_code_first); papers are revoked, never deleted, and jantrik_app has no
// DELETE, so only the purge (the owner's login) and tests ever delete one.
describe('issued_documents: a row is deleted only after its hash is kept', () => {
  let app: PrismaClient;
  let owner: PrismaClient;

  const issuedIn = async (tenantId: string) => {
    const [row] = await withTenant(
      owner,
      tenantId,
      (tx) => tx.$queryRaw<{ id: string; hash: Buffer }[]>`
        SELECT id::text AS id, verify_code_hash AS hash FROM issued_documents
        WHERE tenant_id = ${tenantId}::uuid`,
    );
    return row!;
  };
  const drop = (tenantId: string) =>
    withTenant(
      owner,
      tenantId,
      (tx) => tx.$executeRaw`DELETE FROM issued_documents WHERE tenant_id = ${tenantId}::uuid`,
    );

  beforeAll(() => {
    app = appClient();
    owner = ownerClient();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  /** One institute with one issued testimonial, read-only. */
  async function leaving() {
    const t = await createTenant(app);
    const { student } = await createStudent(app, t.id, `S-${randomUUID().slice(0, 6)}`);
    await withTenant(app, t.id, async (tx) => {
      const tpl = await tx.documentTemplate.create({
        data: {
          tenantId: t.id,
          kind: 'TESTIMONIAL',
          name: 'Testimonial',
          locale: 'bn',
          page: 'A4',
          orientation: 'PORTRAIT',
          front: side,
          schemaVersion: 1,
        },
        select: { id: true },
      });
      await tx.documentTemplateVersion.create({
        data: {
          tenantId: t.id,
          templateId: tpl.id,
          version: 1,
          locale: 'bn',
          page: 'A4',
          orientation: 'PORTRAIT',
          front: side,
          schemaVersion: 1,
        },
      });
      await tx.issuedDocument.create({
        data: {
          id: randomUUID(),
          tenantId: t.id,
          kind: 'TESTIMONIAL',
          studentId: student.id,
          templateId: tpl.id,
          templateVersion: 1,
          serialYear: testYear(),
          serialNo: 1,
          verifyCodeHash: sha(randomBytes(16)),
          codeKeyFp: '0a1b2c3d',
          data: {},
          studentNameBn: 'রাফি',
          issuedOn: new Date(`${testYear()}-03-15`),
        },
      });
    });
    await withTenant(
      owner,
      t.id,
      (tx) => tx.$executeRaw`UPDATE tenants SET status = 'ARCHIVED' WHERE id = ${t.id}::uuid`,
    );
    return t.id;
  }

  it('refuses, as the owner, to delete a row whose hash is not kept, naming the step', async () => {
    const a = await leaving();
    await expect(drop(a)).rejects.toThrow(/keepExitDocumentCodes/);
    expect((await issuedIn(a)).id).toBeTruthy();
  });

  it('refuses a hash kept for another institute', async () => {
    const a = await leaving();
    const b = await leaving();
    const { hash } = await issuedIn(a);
    await owner.$executeRaw`
      INSERT INTO exit_document_codes (code_hash, institute_id) VALUES (${hash}, ${b}::uuid)`;
    await expect(drop(a)).rejects.toThrow(/keepExitDocumentCodes/);
  });

  it('deletes once keepExitDocumentCodes kept the hash', async () => {
    const a = await leaving();
    expect(await withTenant(owner, a, (tx) => keepExitDocumentCodes(tx, a))).toBe(1);
    expect(await drop(a)).toBe(1);
  });

  it('the guard is a plain trigger function: invoker rights, a pinned search_path, PUBLIC cannot run it', async () => {
    const [fn] = await owner.$queryRaw<
      { definer: boolean; config: string[] | null; public_exec: boolean; trigger: string }[]
    >`
      SELECT p.prosecdef AS definer, p.proconfig AS config,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
             (SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t
               WHERE t.tgfoid = p.oid AND NOT t.tgisinternal) AS trigger
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname = 'issued_documents_keep_code_first'`;
    expect(fn).toEqual({
      definer: false,
      config: ['search_path=pg_catalog, public, pg_temp'],
      public_exec: false,
      trigger: expect.stringMatching(
        /BEFORE DELETE ON public\.issued_documents FOR EACH ROW EXECUTE FUNCTION issued_documents_keep_code_first\(\)/,
      ),
    });
  });
});
