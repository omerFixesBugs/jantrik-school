import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keepExitDocumentCodes, withContext, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createStudent, createTenant, ownerClient, testYear } from './helpers.js';

// Issued papers after an exit (owner, 6 Dec 2026; docs/exit.md → Not built here, X2b): the purge's
// first step, before issued_documents is deleted, copies the institute's verification hashes into
// exit_document_codes, so /v/<code> can still say the institute no longer uses Jantrik instead of
// "not found". keepExitDocumentCodes runs as the purge will: the schema owner's login in the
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

  it('the API login cannot run it: no privilege on the table', async () => {
    const a = await institute(1);
    await setStatus(a.id, 'ARCHIVED');
    await expect(withTenant(app, a.id, (tx) => keepExitDocumentCodes(tx, a.id))).rejects.toThrow(
      /permission denied/,
    );
    expect(await kept(a.id)).toEqual([]);
  });
});
