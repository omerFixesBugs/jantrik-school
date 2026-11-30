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
// for TRIAL, ACTIVE and SUSPENDED institutes only (P9-H); NULL for anything else.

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

  async function school(
    opts: { status?: 'ACTIVE' | 'SUSPENDED' | 'TRIAL' | 'ARCHIVED'; name?: string } = {},
  ) {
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

  it('an ARCHIVED institute: NULL; SUSPENDED and TRIAL still answer (P9-H)', async () => {
    for (const [status, answers] of [
      ['ARCHIVED', false],
      ['SUSPENDED', true],
      ['TRIAL', true],
    ] as const) {
      const s = await school({ status: status === 'ARCHIVED' ? 'ACTIVE' : status });
      const { hash } = await issue(s);
      if (status === 'ARCHIVED') {
        // jantrik_app cannot change an institute's status (the platform does): as the owner.
        await withTenant(
          owner,
          s.tenantId,
          (tx) =>
            tx.$executeRaw`UPDATE tenants SET status = 'ARCHIVED' WHERE id = ${s.tenantId}::uuid`,
        );
      }
      expect((await verify(hash)) !== null).toBe(answers);
    }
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
