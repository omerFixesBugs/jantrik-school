import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createStudent, createTenant, testYear } from './helpers.js';

// Sprint 1 P9a (docs/plans/sprint-1-p9-documents-register.md, Task 1): issued_documents (the
// register: insert-only history, a one-way revocation, one live ID card or TC per student) and
// document_serial_counters. Isolation, the composite foreign keys, the CHECKs, the uniques, the
// column grants and the restrictive policy that freezes a revoked row.

const RLS = /row-level security/;
const UNIQUE = /Unique constraint|duplicate key/;
const DENIED = /permission denied/;
const CHECK = /violates check constraint|check constraint/i;
const FK = /Foreign key constraint|foreign key/i;

const side = { v: 1, background: null, bands: null, elements: [] };
const today = () => new Date(`${testYear()}-03-15`);

interface Fixture {
  tenantId: string;
  studentId: string;
  templateId: string;
  examId: string;
}

describe('the issued documents register (P9a)', () => {
  let app: PrismaClient;
  let a: Fixture;
  let b: Fixture;
  let serial = 0;

  async function fixture(): Promise<Fixture> {
    const tenantId = (await createTenant(app)).id;
    const { student, year } = await createStudent(app, tenantId, `S-${randomUUID().slice(0, 6)}`);
    return withTenant(app, tenantId, async (tx) => {
      const template = await tx.documentTemplate.create({
        data: {
          tenantId,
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
          tenantId,
          templateId: template.id,
          version: 1,
          locale: 'bn',
          page: 'CR80',
          orientation: 'LANDSCAPE',
          front: side,
          schemaVersion: 1,
        },
      });
      const exam = await tx.exam.create({
        data: {
          tenantId,
          academicYearId: year.id,
          kind: 'ANNUAL',
          nameBn: 'বার্ষিক',
          nameEn: 'Annual',
          startsOn: new Date(`${testYear()}-11-01`),
          endsOn: new Date(`${testYear()}-11-20`),
          resultMode: 'GPA',
          meritOrder: ['GPA', 'ROLL'],
          failedRanking: 'AFTER_PASSED',
        },
        select: { id: true },
      });
      return { tenantId, studentId: student.id, templateId: template.id, examId: exam.id };
    });
  }

  /** One register row's fields; `over` replaces any of them. */
  const row = (f: Fixture, over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    tenantId: f.tenantId,
    kind: 'ID_CARD' as const,
    studentId: f.studentId,
    templateId: f.templateId,
    templateVersion: 1,
    serialYear: testYear(),
    serialNo: ++serial,
    verifyCodeHash: new Uint8Array(createHash('sha256').update(randomBytes(16)).digest()),
    codeKeyFp: '0a1b2c3d',
    data: { student: { nameBn: 'ছাত্র' } },
    studentNameBn: 'ছাত্র',
    studentNameEn: 'Student',
    classLabelBn: 'ষষ্ঠ শ্রেণি',
    classLabelEn: 'Class Six',
    issuedOn: today(),
    ...over,
  });

  const insert = (f: Fixture, over: Record<string, unknown> = {}, tenantId = f.tenantId) =>
    withTenant(app, tenantId, (tx) =>
      tx.issuedDocument.create({
        data: row(f, over) as never,
        select: { id: true },
      }),
    ).then((r) => r.id);

  /** A fresh student of A (so the one-live-card rule does not get in the way). */
  const newStudent = async (f: Fixture) =>
    (await createStudent(app, f.tenantId, `S-${randomUUID().slice(0, 6)}`)).student.id;

  beforeAll(async () => {
    app = appClient();
    a = await fixture();
    b = await fixture();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  describe('isolation', () => {
    it("A's rows are invisible in B's context and with no context", async () => {
      const id = await insert(a, { studentId: await newStudent(a) });
      const inB = await withTenant(app, b.tenantId, (tx) =>
        tx.issuedDocument.findMany({ where: { id }, select: { id: true } }),
      );
      expect(inB).toEqual([]);
      const none = await withContext(app, {}, (tx) =>
        tx.issuedDocument.findMany({ select: { id: true } }),
      );
      expect(none).toEqual([]);
      const counters = await withContext(app, {}, (tx) =>
        tx.documentSerialCounter.findMany({ select: { id: true } }),
      );
      expect(counters).toEqual([]);
    });

    it("a row cannot be written into another institute's context", async () => {
      await expect(insert(a, {}, b.tenantId)).rejects.toThrow(RLS);
    });
  });

  describe('foreign keys stay inside the institute', () => {
    it("B's student, template version, exam or row are refused", async () => {
      await expect(insert(a, { studentId: b.studentId })).rejects.toThrow(FK);
      await expect(insert(a, { templateId: b.templateId })).rejects.toThrow(FK);
      await expect(insert(a, { templateVersion: 2 })).rejects.toThrow(FK);
      await expect(
        insert(a, { kind: 'MARKSHEET', examId: b.examId, studentId: await newStudent(a) }),
      ).rejects.toThrow(FK);
      const bRow = await insert(b, {
        studentId: (await createStudent(app, b.tenantId, 'S-x1')).student.id,
      });
      await expect(
        insert(a, { reissueOfId: bRow, studentId: await newStudent(a) }),
      ).rejects.toThrow(FK);
    });

    it("A's own exam is accepted for a marksheet", async () => {
      await expect(
        insert(a, { kind: 'MARKSHEET', examId: a.examId, studentId: await newStudent(a) }),
      ).resolves.toBeTruthy();
    });
  });

  describe('CHECKs', () => {
    it.each([
      ['an admit card', { kind: 'ADMIT_CARD' }],
      ['a 31-byte hash', { verifyCodeHash: new Uint8Array(31) }],
      ['a fingerprint that is not 8 hex characters', { codeKeyFp: 'ABCDEFGH' }],
      ['revoked without a reason', { revokedAt: new Date() }],
      ['a reason without revocation', { revokeReason: 'LOST' }],
      ['a note without revocation', { revokeNote: 'x' }],
      ['a marksheet without an exam', { kind: 'MARKSHEET' }],
      ['an ID card with an exam', { examId: 'EXAM' }],
      ['no student name', { studentNameBn: null, studentNameEn: null }],
      ['a name over 200 characters', { studentNameEn: 'x'.repeat(201) }],
      ['a class over 120 characters', { classLabelBn: 'x'.repeat(121) }],
      ['a serial year other than the issue date', { serialYear: testYear() - 1 }],
      ['a serial number 0', { serialNo: 0 }],
      ['a print count 0', { printCount: 0 }],
      ['data that is not an object', { data: [1, 2] }],
      ['data over 128 KB', { data: { x: 'y'.repeat(131_073) } }],
    ])('refuses %s', async (_what, over) => {
      const o = { ...over } as Record<string, unknown>;
      if (o['examId'] === 'EXAM') o['examId'] = a.examId;
      await expect(insert(a, { studentId: await newStudent(a), ...o })).rejects.toThrow(CHECK);
    });

    it('refuses a reissue of itself', async () => {
      const id = randomUUID();
      await expect(
        insert(a, { id, reissueOfId: id, studentId: await newStudent(a) }),
      ).rejects.toThrow(CHECK);
    });

    it('accepts a revoked row with its reason and a note of at most 500 characters', async () => {
      await expect(
        insert(a, {
          studentId: await newStudent(a),
          revokedAt: new Date(),
          revokeReason: 'LOST',
          revokeNote: 'x'.repeat(500),
        }),
      ).resolves.toBeTruthy();
      await expect(
        insert(a, {
          studentId: await newStudent(a),
          revokedAt: new Date(),
          revokeReason: 'LOST',
          revokeNote: 'x'.repeat(501),
        }),
      ).rejects.toThrow(CHECK);
    });
  });

  describe('uniques', () => {
    it('the same code hash twice is refused, also across institutes', async () => {
      const hash = new Uint8Array(createHash('sha256').update(randomBytes(16)).digest());
      await insert(a, { verifyCodeHash: hash, studentId: await newStudent(a) });
      await expect(
        insert(a, { verifyCodeHash: hash, studentId: await newStudent(a) }),
      ).rejects.toThrow(UNIQUE);
      const bStudent = (await createStudent(app, b.tenantId, `S-${randomUUID().slice(0, 6)}`))
        .student.id;
      await expect(insert(b, { verifyCodeHash: hash, studentId: bStudent })).rejects.toThrow(
        UNIQUE,
      );
    });

    it('the same serial of a kind and year twice is refused; another kind may use it', async () => {
      const no = ++serial;
      await insert(a, { serialNo: no, studentId: await newStudent(a) });
      await expect(insert(a, { serialNo: no, studentId: await newStudent(a) })).rejects.toThrow(
        UNIQUE,
      );
      await expect(
        insert(a, { serialNo: no, kind: 'TC', studentId: await newStudent(a) }),
      ).resolves.toBeTruthy();
    });

    it('one live ID card and one live TC per student; a revoked one does not block a new one', async () => {
      const s = await newStudent(a);
      await insert(a, { studentId: s });
      await expect(insert(a, { studentId: s })).rejects.toThrow(UNIQUE);
      await insert(a, { studentId: s, kind: 'TC' });
      await expect(insert(a, { studentId: s, kind: 'TC' })).rejects.toThrow(UNIQUE);
      // Testimonials are checked by the service (the exam is in data): two live are possible here.
      await insert(a, { studentId: s, kind: 'TESTIMONIAL' });
      await insert(a, { studentId: s, kind: 'TESTIMONIAL' });
      const t = await newStudent(a);
      await insert(a, { studentId: t, revokedAt: new Date(), revokeReason: 'LOST' });
      await expect(insert(a, { studentId: t })).resolves.toBeTruthy();
    });

    it('one live marksheet per student and exam', async () => {
      const s = await newStudent(a);
      await insert(a, { studentId: s, kind: 'MARKSHEET', examId: a.examId });
      await expect(
        insert(a, { studentId: s, kind: 'MARKSHEET', examId: a.examId }),
      ).rejects.toThrow(UNIQUE);
    });

    it('a row is reissued at most once', async () => {
      const s = await newStudent(a);
      const old = await insert(a, {
        studentId: s,
        revokedAt: new Date(),
        revokeReason: 'REPLACED',
      });
      await insert(a, { studentId: s, reissueOfId: old });
      await expect(
        insert(a, {
          studentId: s,
          reissueOfId: old,
          revokedAt: new Date(),
          revokeReason: 'LOST',
        }),
      ).rejects.toThrow(UNIQUE);
    });
  });

  describe('grants and the frozen revoked row', () => {
    it('the app cannot DELETE a row, nor UPDATE what was issued', async () => {
      const id = await insert(a, { studentId: await newStudent(a) });
      await withTenant(app, a.tenantId, async (tx) => {
        await expect(
          tx.$executeRaw`DELETE FROM issued_documents WHERE id = ${id}::uuid`,
        ).rejects.toThrow(DENIED);
      });
      for (const set of [
        `data = '{}'::jsonb`,
        `serial_no = 999999`,
        `verify_code_hash = '\\x00'::bytea`,
        `student_name_bn = 'অন্য'`,
        `issued_on = '2001-01-01'`,
        `student_id = student_id`,
        `template_version = 1`,
        `kind = 'TC'`,
        `reissue_of_id = NULL`,
      ]) {
        await expect(
          withTenant(app, a.tenantId, (tx) =>
            tx.$executeRawUnsafe(`UPDATE issued_documents SET ${set} WHERE id = $1::uuid`, id),
          ),
        ).rejects.toThrow(DENIED);
      }
    });

    it('a live row can be printed again and revoked; after that nothing changes (zero rows)', async () => {
      const id = await insert(a, { studentId: await newStudent(a) });
      const printed = await withTenant(
        app,
        a.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE issued_documents SET print_count = print_count + 1,
          last_printed_at = now() WHERE id = ${id}::uuid`,
      );
      expect(printed).toBe(1);
      const revoked = await withTenant(
        app,
        a.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE issued_documents SET revoked_at = now(), revoke_reason = 'LOST',
          revoke_note = 'হারিয়ে গেছে' WHERE id = ${id}::uuid`,
      );
      expect(revoked).toBe(1);
      for (const set of [
        'print_count = print_count + 1',
        'revoked_at = NULL, revoke_reason = NULL, revoke_note = NULL',
        "revoke_reason = 'OTHER'",
      ]) {
        const n = await withTenant(app, a.tenantId, (tx) =>
          tx.$executeRawUnsafe(`UPDATE issued_documents SET ${set} WHERE id = $1::uuid`, id),
        );
        expect(n).toBe(0);
      }
      const after = await withTenant(app, a.tenantId, (tx) =>
        tx.issuedDocument.findUniqueOrThrow({
          where: { id },
          select: { printCount: true, revokeReason: true, revokeNote: true },
        }),
      );
      expect(after).toEqual({ printCount: 2, revokeReason: 'LOST', revokeNote: 'হারিয়ে গেছে' });
    });

    it('counters: SELECT, INSERT, UPDATE of the next value; no DELETE', async () => {
      await withTenant(app, a.tenantId, async (tx) => {
        const [r] = await tx.$queryRaw<{ n: number }[]>`
          INSERT INTO document_serial_counters (id, tenant_id, kind, year, next_value, updated_at)
          VALUES (gen_random_uuid(), ${a.tenantId}::uuid, 'ID_CARD', 2001, 2, now())
          ON CONFLICT (tenant_id, kind, year)
          DO UPDATE SET next_value = document_serial_counters.next_value + 1, updated_at = now()
          RETURNING next_value - 1 AS n`;
        expect(r!.n).toBe(1);
      });
      await expect(
        withTenant(
          app,
          a.tenantId,
          (tx) => tx.$executeRaw`DELETE FROM document_serial_counters WHERE year = 2001`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        withTenant(
          app,
          a.tenantId,
          (tx) => tx.$executeRaw`UPDATE document_serial_counters SET year = 2002 WHERE year = 2001`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        withTenant(
          app,
          a.tenantId,
          (tx) =>
            tx.$executeRaw`INSERT INTO document_serial_counters (id, tenant_id, kind, year, next_value, updated_at)
            VALUES (gen_random_uuid(), ${a.tenantId}::uuid, 'ADMIT_CARD', 2001, 2, now())`,
        ),
      ).rejects.toThrow(CHECK);
      await expect(
        withTenant(
          app,
          a.tenantId,
          (tx) =>
            tx.$executeRaw`INSERT INTO document_serial_counters (id, tenant_id, kind, year, next_value, updated_at)
            VALUES (gen_random_uuid(), ${a.tenantId}::uuid, 'TC', 1999, 2, now())`,
        ),
      ).rejects.toThrow(CHECK);
    });
  });
});
