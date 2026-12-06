import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  DOCUMENT_STUDENT_STATUSES,
  REGISTERED_KINDS,
  documentState,
  publicDocumentStatus,
} from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext, withTenant, type PrismaClient } from '../src/index.js';
import {
  appClient,
  createStudent,
  createTenant,
  ingestClient,
  loginClient,
  ownerClient,
  platformClient,
  testYear,
} from './helpers.js';

// Sprint 1 P9a (docs/plans/sprint-1-p9-documents-register.md, Task 5, review focus 1 and 2):
// document_verify(code_hash), the one definer function behind the public verification page, owned
// by the NOLOGIN jantrik_verify and run by jantrik_app with no context. It answers exactly the S32
// fields, VALID or REVOKED by the validity rule (P9-I), the institute's registered name (P9-G),
// for TRIAL, ACTIVE, SUSPENDED and read-only (ARCHIVED) institutes (P9-H as changed by the owner on
// 6 Dec 2026); for a DELETED institute never "revoked" (the owner's), only that it left and its
// registered name, also from the hashes the purge keeps in exit_document_codes (proposed,
// decisions-pending VX-b, VX-c); NULL for anything else.

/** The answer for an institute that is gone: the status and the registered name, nothing else. */
const LEFT_KEYS = ['instituteName', 'status'];

const S32_KEYS = [
  'classLabelBn',
  'classLabelEn',
  'instituteName',
  'issuedOn',
  'kind',
  'serialNo',
  'serialYear',
  'status',
  'studentNameBn',
  'studentNameEn',
];

const side = { v: 1, background: null, bands: null, elements: [] };
const sha = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());

describe('document_verify (P9a)', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let serial = 0;

  const verify = async (hash: Uint8Array | null) => {
    const [row] = await withContext(
      app,
      {},
      (tx) =>
        tx.$queryRaw<{ v: Record<string, unknown> | null }[]>`
        SELECT public.document_verify(${hash === null ? null : Buffer.from(hash)}::bytea) AS v`,
    );
    return row!.v;
  };

  async function school(opts: { status?: 'ACTIVE' | 'SUSPENDED' | 'TRIAL'; name?: string } = {}) {
    const t = await createTenant(app, {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.name ? { name: opts.name } : {}),
    });
    const templateId = await withTenant(app, t.id, async (tx) => {
      const tpl = await tx.documentTemplate.create({
        data: {
          tenantId: t.id,
          kind: 'ID_CARD',
          name: 'Card',
          locale: 'bn',
          page: 'CR80',
          orientation: 'LANDSCAPE',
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
          page: 'CR80',
          orientation: 'LANDSCAPE',
          front: side,
          schemaVersion: 1,
        },
      });
      return tpl.id;
    });
    return { tenantId: t.id, templateId };
  }

  /** Issue one document directly; returns the code's hash and the student. */
  async function issue(
    s: { tenantId: string; templateId: string },
    kind: 'ID_CARD' | 'TC' | 'TESTIMONIAL' = 'ID_CARD',
    studentId?: string,
  ) {
    const student =
      studentId ??
      (await createStudent(app, s.tenantId, `S-${randomUUID().slice(0, 6)}`)).student.id;
    const hash = sha(randomBytes(16));
    const id = randomUUID();
    await withTenant(app, s.tenantId, (tx) =>
      tx.issuedDocument.create({
        data: {
          id,
          tenantId: s.tenantId,
          kind,
          studentId: student,
          templateId: s.templateId,
          templateVersion: 1,
          serialYear: testYear(),
          serialNo: ++serial,
          verifyCodeHash: hash,
          codeKeyFp: '0a1b2c3d',
          data: { secret: 'the snapshot is never returned', dateOfBirth: '2014-03-09' },
          studentNameBn: 'রাফি আহমেদ',
          studentNameEn: 'Rafi Ahmed',
          classLabelBn: 'ষষ্ঠ শ্রেণি, ক',
          classLabelEn: 'Class Six, A',
          issuedOn: new Date(`${testYear()}-03-15`),
        },
      }),
    );
    return { hash, id, studentId: student };
  }

  const setStudent = (tenantId: string, id: string, data: Record<string, unknown>) =>
    withTenant(app, tenantId, (tx) => tx.student.update({ where: { id }, data }));

  // jantrik_app cannot change an institute's status (the platform and the exit do), nor delete a
  // register row or keep a hash (the purge will, as the schema owner in the institute's signed
  // context, X2b): these run as the owner.
  const setInstituteStatus = (
    tenantId: string,
    status: 'TRIAL' | 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED' | 'DELETED',
  ) =>
    withTenant(
      owner,
      tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE tenants SET status = ${status}::tenant_status WHERE id = ${tenantId}::uuid`,
    );
  /** The purge's delete of the register (X2b), as the owner in the institute's context. */
  const dropRegister = (tenantId: string) =>
    withTenant(
      owner,
      tenantId,
      (tx) => tx.$executeRaw`DELETE FROM issued_documents WHERE tenant_id = ${tenantId}::uuid`,
    );
  /** A hash kept for an institute, written directly (exit-document-codes.test.ts tests the copy). */
  const keepHash = (hash: Uint8Array, tenantId: string) =>
    owner.$executeRaw`
      INSERT INTO exit_document_codes (code_hash, institute_id)
      VALUES (${Buffer.from(hash)}, ${tenantId}::uuid)`;

  let a: { tenantId: string; templateId: string };

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await school({ name: 'Shapla High School' });
  });

  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  it('a live ID card of an ACTIVE student: VALID with exactly the S32 fields', async () => {
    const { hash } = await issue(a);
    const v = await verify(hash);
    expect(Object.keys(v!).sort()).toEqual(S32_KEYS);
    expect(v).toEqual({
      instituteName: 'Shapla High School',
      kind: 'ID_CARD',
      serialYear: testYear(),
      serialNo: serial,
      studentNameBn: 'রাফি আহমেদ',
      studentNameEn: 'Rafi Ahmed',
      classLabelBn: 'ষষ্ঠ শ্রেণি, ক',
      classLabelEn: 'Class Six, A',
      issuedOn: `${testYear()}-03-15`,
      status: 'VALID',
    });
  });

  it('a revoked card: REVOKED', async () => {
    const { hash, id } = await issue(a);
    await withTenant(app, a.tenantId, (tx) =>
      tx.issuedDocument.update({
        where: { id },
        data: { revokedAt: new Date(), revokeReason: 'LOST', revokeNote: 'never shown' },
      }),
    );
    const v = await verify(hash);
    expect(v!['status']).toBe('REVOKED');
    expect(JSON.stringify(v)).not.toMatch(/LOST|never shown/);
  });

  it("a leaver's ID card: REVOKED; their TC: VALID; after a return the TC is REVOKED and the card VALID", async () => {
    const card = await issue(a, 'ID_CARD');
    const tc = await issue(a, 'TC', card.studentId);
    expect((await verify(tc.hash))!['status']).toBe('REVOKED');
    await setStudent(a.tenantId, card.studentId, {
      status: 'TRANSFERRED',
      leftOn: new Date(`${testYear()}-03-15`),
    });
    expect((await verify(card.hash))!['status']).toBe('REVOKED');
    expect((await verify(tc.hash))!['status']).toBe('VALID');
    await setStudent(a.tenantId, card.studentId, { status: 'ACTIVE', leftOn: null });
    expect((await verify(card.hash))!['status']).toBe('VALID');
    expect((await verify(tc.hash))!['status']).toBe('REVOKED');
  });

  it("a deactivated student's documents: REVOKED (a testimonial too)", async () => {
    const card = await issue(a, 'ID_CARD');
    const testimonial = await issue(a, 'TESTIMONIAL', card.studentId);
    expect((await verify(testimonial.hash))!['status']).toBe('VALID');
    await setStudent(a.tenantId, card.studentId, { deletedAt: new Date() });
    expect((await verify(card.hash))!['status']).toBe('REVOKED');
    expect((await verify(testimonial.hash))!['status']).toBe('REVOKED');
  });

  it('an unknown hash, a 31- or 33-byte input and NULL: NULL', async () => {
    expect(await verify(sha(randomBytes(16)))).toBeNull();
    const { hash } = await issue(a);
    expect(await verify(hash.slice(0, 31))).toBeNull();
    expect(await verify(new Uint8Array([...hash, 0]))).toBeNull();
    expect(await verify(null)).toBeNull();
  });

  it('SUSPENDED, TRIAL and read-only (ARCHIVED) institutes answer (P9-H as changed on 6 Dec 2026)', async () => {
    for (const status of ['SUSPENDED', 'TRIAL', 'ARCHIVED'] as const) {
      const s = await school({ status: status === 'ARCHIVED' ? 'ACTIVE' : status });
      const { hash } = await issue(s);
      if (status === 'ARCHIVED') await setInstituteStatus(s.tenantId, 'ARCHIVED');
      expect(await verify(hash), status).toMatchObject({ status: 'VALID' });
    }
  });

  describe('during and after an exit (6 Dec 2026)', () => {
    it('read-only (ARCHIVED): the same S32 answer and the same validity rule', async () => {
      const s = await school({ name: 'Leaving High School' });
      const card = await issue(s, 'ID_CARD');
      const tc = await issue(s, 'TC', card.studentId);
      const revoked = await issue(s, 'TESTIMONIAL', card.studentId);
      const stayer = await issue(s, 'ID_CARD');
      await setStudent(s.tenantId, card.studentId, {
        status: 'TRANSFERRED',
        leftOn: new Date(`${testYear()}-03-15`),
      });
      await withTenant(app, s.tenantId, (tx) =>
        tx.issuedDocument.update({
          where: { id: revoked.id },
          data: { revokedAt: new Date(), revokeReason: 'WRONG_DATA' },
        }),
      );
      const before = await Promise.all([tc, card, revoked, stayer].map((d) => verify(d.hash)));
      await setInstituteStatus(s.tenantId, 'ARCHIVED');
      const after = await Promise.all([tc, card, revoked, stayer].map((d) => verify(d.hash)));
      // Exactly what the institute answered before it became read-only.
      expect(after).toEqual(before);
      const [tcAnswer, cardAnswer, revokedAnswer, stayerAnswer] = after;
      // A student who left keeps a valid TC: the school leaving does not revoke it.
      expect(Object.keys(tcAnswer!).sort()).toEqual(S32_KEYS);
      expect(tcAnswer).toMatchObject({
        instituteName: 'Leaving High School',
        kind: 'TC',
        status: 'VALID',
      });
      // As before: a leaver's ID card is not valid, a revoked paper stays revoked.
      expect(cardAnswer).toMatchObject({ kind: 'ID_CARD', status: 'REVOKED' });
      expect(revokedAnswer).toMatchObject({ kind: 'TESTIMONIAL', status: 'REVOKED' });
      expect(stayerAnswer).toMatchObject({ kind: 'ID_CARD', status: 'VALID' });
    });

    it('DELETED with the register row still there: only that it left and the registered name', async () => {
      const s = await school({ name: 'Gone Coaching Centre' });
      const tc = await issue(s, 'TC');
      const revoked = await issue(s, 'TESTIMONIAL', tc.studentId);
      await withTenant(app, s.tenantId, (tx) =>
        tx.issuedDocument.update({
          where: { id: revoked.id },
          data: { revokedAt: new Date(), revokeReason: 'LOST' },
        }),
      );
      await setInstituteStatus(s.tenantId, 'ARCHIVED');
      await setInstituteStatus(s.tenantId, 'DELETED');
      for (const d of [tc, revoked]) {
        const v = await verify(d.hash);
        expect(Object.keys(v!).sort()).toEqual(LEFT_KEYS);
        // Never "revoked": Jantrik can no longer check the paper, so it says nothing about it.
        expect(v).toEqual({ instituteName: 'Gone Coaching Centre', status: 'INSTITUTE_LEFT' });
      }
    });

    it('a kept hash, the register row gone, the institute DELETED: the left answer', async () => {
      const s = await school({ name: 'Purged School' });
      const { hash } = await issue(s, 'TC');
      await setInstituteStatus(s.tenantId, 'ARCHIVED');
      await keepHash(hash, s.tenantId);
      await dropRegister(s.tenantId);
      await setInstituteStatus(s.tenantId, 'DELETED');
      const v = await verify(hash);
      expect(Object.keys(v!).sort()).toEqual(LEFT_KEYS);
      expect(v).toEqual({ instituteName: 'Purged School', status: 'INSTITUTE_LEFT' });
    });

    it('a kept hash, the register row gone, the institute still ARCHIVED (a purge under way): the left answer', async () => {
      const s = await school({ name: 'Half Purged School' });
      const { hash } = await issue(s, 'TESTIMONIAL');
      await setInstituteStatus(s.tenantId, 'ARCHIVED');
      await keepHash(hash, s.tenantId);
      await dropRegister(s.tenantId);
      expect(await verify(hash)).toEqual({
        instituteName: 'Half Purged School',
        status: 'INSTITUTE_LEFT',
      });
    });

    it('a kept hash with its register row still there, ARCHIVED: the row answers first (the S32 fields)', async () => {
      const s = await school();
      const { hash } = await issue(s, 'TESTIMONIAL');
      await setInstituteStatus(s.tenantId, 'ARCHIVED');
      await keepHash(hash, s.tenantId);
      const v = await verify(hash);
      expect(Object.keys(v!).sort()).toEqual(S32_KEYS);
      expect(v!['status']).toBe('VALID');
    });

    it('a kept hash whose institute is TRIAL, ACTIVE or SUSPENDED and whose row is gone: NULL (not found)', async () => {
      for (const status of ['TRIAL', 'ACTIVE', 'SUSPENDED'] as const) {
        const s = await school({ status });
        const { hash } = await issue(s);
        await keepHash(hash, s.tenantId);
        await dropRegister(s.tenantId);
        expect(await verify(hash), status).toBeNull();
      }
    });

    it('bad input next to a kept hash: still NULL unless exactly 32 bytes', async () => {
      const s = await school();
      const { hash } = await issue(s);
      await setInstituteStatus(s.tenantId, 'ARCHIVED');
      await keepHash(hash, s.tenantId);
      await dropRegister(s.tenantId);
      await setInstituteStatus(s.tenantId, 'DELETED');
      expect(await verify(hash)).toMatchObject({ status: 'INSTITUTE_LEFT' });
      expect(await verify(hash.slice(0, 31))).toBeNull();
      expect(await verify(new Uint8Array([...hash, 0]))).toBeNull();
      expect(await verify(new Uint8Array(0))).toBeNull();
      expect(await verify(null)).toBeNull();
      expect(await verify(sha(randomBytes(16)))).toBeNull();
    });
  });

  it("B's document shows B's registered name even when B's profile names itself after A (P9-G)", async () => {
    const b = await school({ name: 'Impostor Coaching' });
    await withTenant(app, b.tenantId, (tx) =>
      tx.instituteProfile.create({
        data: {
          tenantId: b.tenantId,
          nameBn: 'শাপলা উচ্চ বিদ্যালয়',
          nameEn: 'Shapla High School',
        },
      }),
    );
    const { hash } = await issue(b);
    expect((await verify(hash))!['instituteName']).toBe('Impostor Coaching');
  });

  it('document_validity agrees with the shared documentState for every kind, status and flag', async () => {
    const rows = await owner.$queryRaw<
      { kind: string; status: string; revoked: boolean; deactivated: boolean; v: string | null }[]
    >`
      SELECT k::text AS kind, s::text AS status, r AS revoked, d AS deactivated,
             public.document_validity(k, r, s, d) AS v
      FROM unnest(${[...REGISTERED_KINDS]}::document_kind[]) k
      CROSS JOIN unnest(${[...DOCUMENT_STUDENT_STATUSES]}::student_status[]) s
      CROSS JOIN unnest(ARRAY[false, true]) r
      CROSS JOIN unnest(ARRAY[false, true]) d`;
    expect(rows).toHaveLength(REGISTERED_KINDS.length * DOCUMENT_STUDENT_STATUSES.length * 4);
    for (const row of rows) {
      const state = documentState(row.kind as never, {
        revoked: row.revoked,
        status: row.status as never,
        deactivated: row.deactivated,
      });
      expect([row, state.state === 'NOT_VALID' ? state.why : state.state]).toEqual([row, row.v]);
      expect(publicDocumentStatus(state)).toBe(row.v === 'VALID' ? 'VALID' : 'REVOKED');
    }
    // Anything unknown is not valid (STRICT: NULL, which document_verify reads as REVOKED).
    const [n] = await owner.$queryRaw<{ v: string | null }[]>`
      SELECT public.document_validity('ID_CARD', NULL, 'ACTIVE', false) AS v`;
    expect(n!.v).toBeNull();
  });

  describe('the role widens nothing (review focus 2)', () => {
    it('jantrik_app is not a member of jantrik_verify; the owner may SET ROLE but does not inherit it', async () => {
      const [r] = await app.$queryRaw<
        { app_member: boolean; owner_usage: boolean; owner_member: boolean }[]
      >`
        SELECT pg_has_role('jantrik_app', 'jantrik_verify', 'MEMBER') AS app_member,
               pg_has_role('jantrik_owner', 'jantrik_verify', 'USAGE') AS owner_usage,
               pg_has_role('jantrik_owner', 'jantrik_verify', 'MEMBER') AS owner_member`;
      expect(r).toEqual({ app_member: false, owner_usage: false, owner_member: true });
    });

    it('jantrik_app with no context still sees no issued_documents row (the TO jantrik_verify policies do not apply)', async () => {
      await issue(a);
      const rows = await withContext(
        app,
        {},
        (tx) => tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM issued_documents`,
      );
      expect(rows[0]!.n).toBe(0n);
      const tenants = await withContext(
        app,
        {},
        (tx) => tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM tenants`,
      );
      expect(tenants[0]!.n).toBe(0n);
    });

    it('the platform, receiver and login logins cannot run the function', async () => {
      for (const client of [platformClient(), ingestClient(), loginClient()]) {
        try {
          await expect(
            client.$queryRaw`SELECT public.document_verify(${Buffer.alloc(32)}::bytea)`,
          ).rejects.toThrow(/permission denied/);
        } finally {
          await client.$disconnect();
        }
      }
    });

    it('exit_document_codes: a platform table that only jantrik_verify may read, its two columns; nobody else holds anything', async () => {
      const [table] = await owner.$queryRaw<
        { rls: boolean; forced: boolean; owner: string; columns: string[] }[]
      >`
        SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
               c.relowner::regrole::text AS owner,
               ARRAY(SELECT a.attname::text FROM pg_attribute a
                     WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                     ORDER BY a.attnum) AS columns
        FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'exit_document_codes'`;
      // Jantrik's record, like tenant_exits: no tenant_id, no RLS, grants only. The hash and the
      // institute, nothing else (no kind, serial, student or date).
      expect(table).toEqual({
        rls: false,
        forced: false,
        owner: 'jantrik_owner',
        columns: ['code_hash', 'institute_id'],
      });
      // Every grant on the table and its columns but the owner's own.
      const grants = await owner.$queryRaw<{ grant: string }[]>`
        SELECT a.grantee::regrole::text || ':' || a.privilege_type || ':*' AS grant
        FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'exit_document_codes'
          AND a.grantee <> c.relowner
        UNION
        SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
               || ':' || a.privilege_type || ':' || att.attname
        FROM pg_class c
        JOIN pg_attribute att ON att.attrelid = c.oid AND att.attnum > 0 AND NOT att.attisdropped
        CROSS JOIN LATERAL aclexplode(att.attacl) a
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'exit_document_codes'
        ORDER BY 1`;
      expect(grants.map((g) => g.grant)).toEqual([
        'jantrik_verify:SELECT:code_hash',
        'jantrik_verify:SELECT:institute_id',
      ]);
      // What each login (and each function owner but jantrik_verify) can do, through any role.
      const roles = [
        'jantrik_app',
        'jantrik_platform_app',
        'jantrik_ingest_app',
        'jantrik_login_app',
        'jantrik_auth',
        'jantrik_search',
        'jantrik_platform',
        'jantrik_ingest',
        'jantrik_admission',
        'jantrik_payments',
      ];
      const reach = await owner.$queryRaw<{ role: string; any: boolean }[]>`
        SELECT r AS role,
               has_table_privilege(r, 'public.exit_document_codes',
                 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
               OR has_any_column_privilege(r, 'public.exit_document_codes',
                 'SELECT, INSERT, UPDATE, REFERENCES') AS any
        FROM unnest(${roles}::text[]) r ORDER BY 1`;
      expect(reach.filter((r) => r.any).map((r) => r.role)).toEqual([]);
      // And in practice, for the API's login in any context.
      const s = await school();
      for (const run of [
        () => withContext(app, {}, (tx) => tx.$queryRaw`SELECT code_hash FROM exit_document_codes`),
        () => withTenant(app, s.tenantId, (tx) => tx.$queryRaw`SELECT 1 FROM exit_document_codes`),
        () =>
          withTenant(
            app,
            s.tenantId,
            (tx) => tx.$executeRaw`
              INSERT INTO exit_document_codes (code_hash, institute_id)
              VALUES (${Buffer.alloc(32, 7)}, ${s.tenantId}::uuid)`,
          ),
        () => withTenant(app, s.tenantId, (tx) => tx.$executeRaw`DELETE FROM exit_document_codes`),
      ]) {
        await expect(run()).rejects.toThrow(/permission denied/);
      }
    });

    it('as jantrik_verify, exit_document_codes is read-only: no INSERT, UPDATE or DELETE', async () => {
      class Rollback extends Error {}
      await expect(
        owner.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SET LOCAL ROLE jantrik_verify');
          await tx.$queryRawUnsafe('SELECT code_hash, institute_id FROM exit_document_codes');
          throw new Rollback();
        }),
      ).rejects.toThrow(Rollback);
      for (const sql of [
        `INSERT INTO exit_document_codes (code_hash, institute_id) VALUES ('\\x00', gen_random_uuid())`,
        'UPDATE exit_document_codes SET institute_id = institute_id',
        'DELETE FROM exit_document_codes',
      ]) {
        await expect(
          owner.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL ROLE jantrik_verify');
            await tx.$executeRawUnsafe(sql);
            throw new Rollback();
          }),
        ).rejects.toThrow(/permission denied/);
      }
    });

    it('as jantrik_verify, the snapshot and every other column stay out of reach', async () => {
      class Rollback extends Error {}
      const tries = [
        'SELECT data FROM issued_documents',
        'SELECT revoke_reason FROM issued_documents',
        'SELECT revoke_note FROM issued_documents',
        'SELECT name_bn FROM students',
        'SELECT date_of_birth FROM students',
        'SELECT slug FROM tenants',
        'SELECT name_bn FROM institute_profiles',
        'SELECT phone FROM guardians',
        'UPDATE issued_documents SET revoked_at = now()',
        'INSERT INTO issued_documents (id) VALUES (gen_random_uuid())',
      ];
      for (const sql of tries) {
        await expect(
          owner.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL ROLE jantrik_verify');
            await tx.$queryRawUnsafe(sql);
            throw new Rollback();
          }),
        ).rejects.toThrow(/permission denied/);
      }
    });
  });
});
