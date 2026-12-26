import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUDIT_ENTITIES,
  AUDIT_TWO_YEAR_ENTITIES,
  findOrCreateUser,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// OMR sheets (exam tools part 3a, docs/plans/exam-tools.md → 2 → 3a): forced RLS on omr_keys and
// omr_scans in two institutes; the composite keys (a key of its institute's exam subject, answers of
// a candidate of the exam subject's own exam); CASCADE (a key goes with its exam subject) and
// RESTRICT (answers keep their exam subject and candidate); one confirmed and one pending row per
// candidate and part; the grants (no DELETE; the subject, the student and the part never change);
// the CHECKs (a confirmed row keeps the mark it wrote). Runs as jantrik_app.

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const CHECK = (name: string) => new RegExp(name);

interface School {
  tenantId: string;
  examId: string;
  otherExamId: string;
  examSubjectId: string;
  /** An exam subject of the other exam. */
  otherExamSubjectId: string;
  studentId: string;
  /** A student not on the exam's roster. */
  outsiderId: string;
  userId: string;
}

describe('OMR keys and answers RLS', () => {
  let app: PrismaClient;
  let a: School;
  let b: School;

  const inTenant = <T>(s: School, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, s.tenantId, fn);

  const school = async (): Promise<School> => {
    const t = await createTenant(app, { modules: ['EXAMS'] });
    const tenantId = t.id;
    return withTenant(app, tenantId, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_9' } });
      const section = await tx.section.create({
        data: { tenantId, academicYearId: year.id, classLevelId: level.id, name: 'A' },
      });
      const [subject] = await tx.subject.findMany({
        where: { classLevelId: level.id },
        orderBy: { sortOrder: 'asc' },
        take: 1,
      });
      const userId = await findOrCreateUser(tx, randomPhone(), 'Teacher');
      const student = await tx.student.create({
        data: { tenantId, studentCode: `S-${randomUUID().slice(0, 8)}`, nameEn: 'S' },
      });
      const outsider = await tx.student.create({
        data: { tenantId, studentCode: `O-${randomUUID().slice(0, 8)}`, nameEn: 'O' },
      });
      const exam = async (nameEn: string) => {
        const e = await tx.exam.create({
          data: {
            tenantId,
            academicYearId: year.id,
            kind: 'ANNUAL',
            nameBn: 'বার্ষিক',
            nameEn,
            startsOn: new Date('2026-11-01'),
            endsOn: new Date('2026-11-20'),
            resultMode: 'GPA',
            meritOrder: ['GPA'],
            failedRanking: 'AFTER_PASSED',
            status: 'OPEN',
          },
        });
        const examClass = await tx.examClass.create({
          data: { tenantId, examId: e.id, classLevelId: level.id },
        });
        const es = await tx.examSubject.create({
          data: {
            tenantId,
            examId: e.id,
            examClassId: examClass.id,
            classLevelId: level.id,
            subjectId: subject!.id,
            isElective: false,
            passRule: 'PER_COMPONENT',
          },
        });
        return { examId: e.id, examSubjectId: es.id };
      };
      const annual = await exam('Annual');
      const test = await exam('Test');
      await tx.examCandidate.create({
        data: {
          tenantId,
          examId: annual.examId,
          studentId: student.id,
          classLevelId: level.id,
          sectionId: section.id,
        },
      });
      return {
        tenantId,
        examId: annual.examId,
        otherExamId: test.examId,
        examSubjectId: annual.examSubjectId,
        otherExamSubjectId: test.examSubjectId,
        studentId: student.id,
        outsiderId: outsider.id,
        userId,
      };
    });
  };

  const keyData = (
    s: School,
    over: Partial<Prisma.OmrKeyUncheckedCreateInput> = {},
  ): Prisma.OmrKeyUncheckedCreateInput => ({
    tenantId: s.tenantId,
    examSubjectId: s.examSubjectId,
    partKey: 'MCQ',
    setCode: 'A',
    questionCount: 4,
    answers: [0, 1, 2, 3],
    updatedById: s.userId,
    ...over,
  });
  const key = (s: School, over: Partial<Prisma.OmrKeyUncheckedCreateInput> = {}) =>
    inTenant(s, (tx) => tx.omrKey.create({ data: keyData(s, over), select: { id: true } })).then(
      (k) => k.id,
    );

  const scanData = (
    s: School,
    over: Partial<Prisma.OmrScanUncheckedCreateInput> = {},
  ): Prisma.OmrScanUncheckedCreateInput => ({
    tenantId: s.tenantId,
    examId: s.examId,
    examSubjectId: s.examSubjectId,
    studentId: s.studentId,
    partKey: 'MCQ',
    setCode: 'A',
    answers: [0, -1, -2, 3],
    source: 'TYPED',
    enteredById: s.userId,
    confirmedAt: new Date(),
    confirmedById: s.userId,
    scoreH: 2000,
    ...over,
  });
  const scan = (s: School, over: Partial<Prisma.OmrScanUncheckedCreateInput> = {}) =>
    inTenant(s, (tx) => tx.omrScan.create({ data: scanData(s, over), select: { id: true } })).then(
      (x) => x.id,
    );

  /** A fresh part key per test, so the unique keys of one test never meet another's rows. */
  let n = 0;
  const part = () => `MCQ${n++}`;

  beforeAll(async () => {
    app = appClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; another institute sees and changes none of A's", async () => {
    const p = part();
    const keyId = await key(a, { partKey: p });
    const scanId = await scan(a, { partKey: p });
    expect(await app.omrKey.findMany()).toEqual([]);
    expect(await app.omrScan.findMany()).toEqual([]);
    await inTenant(b, async (tx) => {
      expect(await tx.omrKey.findMany({ where: { id: keyId } })).toEqual([]);
      expect(await tx.omrScan.findMany({ where: { id: scanId } })).toEqual([]);
      expect((await tx.omrKey.updateMany({ data: { answers: [3, 3, 3, 3] } })).count).toBe(0);
      expect((await tx.omrScan.updateMany({ data: { setCode: 'B' } })).count).toBe(0);
    });
    // A's institute written while in B: refused by the policy.
    await expect(inTenant(b, (tx) => tx.omrKey.create({ data: keyData(a) }))).rejects.toThrow(RLS);
    await expect(inTenant(b, (tx) => tx.omrScan.create({ data: scanData(a) }))).rejects.toThrow(
      RLS,
    );
    await inTenant(a, async (tx) => {
      expect(await tx.omrKey.count({ where: { id: keyId } })).toBe(1);
      expect(await tx.omrScan.count({ where: { id: scanId } })).toBe(1);
    });
  });

  it("B's rows cannot point at A's exam subject or candidate", async () => {
    await expect(key(b, { examSubjectId: a.examSubjectId })).rejects.toThrow(FK);
    await expect(
      scan(b, { examId: a.examId, examSubjectId: a.examSubjectId, studentId: a.studentId }),
    ).rejects.toThrow(FK);
    // B's own exam subject with A's student: no such candidate in B.
    await expect(scan(b, { studentId: a.studentId })).rejects.toThrow(FK);
  });

  it("answers are of a candidate of the exam subject's own exam", async () => {
    // A student not on the roster.
    await expect(scan(a, { partKey: part(), studentId: a.outsiderId })).rejects.toThrow(FK);
    // The other exam's subject, said to be of this exam: no such exam subject.
    await expect(scan(a, { partKey: part(), examSubjectId: a.otherExamSubjectId })).rejects.toThrow(
      FK,
    );
    // The other exam's subject with its own exam: the student is not its candidate.
    await expect(
      scan(a, { partKey: part(), examId: a.otherExamId, examSubjectId: a.otherExamSubjectId }),
    ).rejects.toThrow(FK);
  });

  it('one key per part and set; one confirmed and one pending row per candidate and part', async () => {
    const p = part();
    await key(a, { partKey: p });
    await expect(key(a, { partKey: p })).rejects.toThrow(UNIQUE);
    await key(a, { partKey: p, setCode: 'B' });
    await scan(a, { partKey: p });
    await expect(scan(a, { partKey: p, setCode: 'B' })).rejects.toThrow(UNIQUE);
    await scan(a, {
      partKey: p,
      confirmedAt: null,
      confirmedById: null,
      scoreH: null,
      source: 'CAMERA',
    });
    await expect(
      scan(a, {
        partKey: p,
        confirmedAt: null,
        confirmedById: null,
        scoreH: null,
        source: 'CAMERA',
      }),
    ).rejects.toThrow(UNIQUE);
  });

  it('a key goes with its exam subject; answers keep theirs', async () => {
    const p = part();
    const otherKey = await key(a, { partKey: p, examSubjectId: a.otherExamSubjectId });
    await key(a, { partKey: p });
    await scan(a, { partKey: p });
    await inTenant(a, async (tx) => {
      // The exam subject with answers stays (candidates are never deleted: no grant).
      await expect(
        tx.$executeRaw`DELETE FROM exam_subjects WHERE id = ${a.examSubjectId}::uuid`,
      ).rejects.toThrow(/foreign key/i);
    });
    // The other exam's subject, with only a key: removed, the key with it.
    await inTenant(a, async (tx) => {
      await tx.examSubject.delete({ where: { id: a.otherExamSubjectId } });
      expect(await tx.omrKey.count({ where: { id: otherKey } })).toBe(0);
    });
    // Put it back for the other tests.
    await inTenant(a, async (tx) => {
      const examClass = await tx.examClass.findFirstOrThrow({ where: { examId: a.otherExamId } });
      const es = await tx.examSubject.create({
        data: {
          tenantId: a.tenantId,
          examId: a.otherExamId,
          examClassId: examClass.id,
          classLevelId: examClass.classLevelId,
          subjectId: (await tx.examSubject.findFirstOrThrow({ where: { id: a.examSubjectId } }))
            .subjectId,
          isElective: false,
          passRule: 'PER_COMPONENT',
        },
      });
      a.otherExamSubjectId = es.id;
    });
  });

  it('grants: the key and the answers change; their subject, student and part never; no DELETE', async () => {
    const p = part();
    const keyId = await key(a, { partKey: p });
    const scanId = await scan(a, {
      partKey: p,
      confirmedAt: null,
      confirmedById: null,
      scoreH: null,
    });
    await inTenant(a, async (tx) => {
      await tx.omrKey.update({
        where: { id: keyId },
        data: { questionCount: 2, answers: [3, 2], source: 'PAPER', updatedById: a.userId },
      });
      await tx.omrScan.update({
        where: { id: scanId },
        data: {
          setCode: 'C',
          answers: [1, 1],
          source: 'CSV',
          enteredById: a.userId,
          confirmedAt: new Date(),
          confirmedById: a.userId,
          scoreH: 1500,
        },
      });
    });
    for (const sql of [
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE omr_keys SET exam_subject_id = ${a.otherExamSubjectId}::uuid WHERE id = ${keyId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE omr_keys SET part_key = 'CQ' WHERE id = ${keyId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE omr_keys SET set_code = 'D' WHERE id = ${keyId}::uuid`,
      (tx: TenantTx) => tx.$executeRaw`DELETE FROM omr_keys WHERE id = ${keyId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE omr_scans SET student_id = ${a.outsiderId}::uuid WHERE id = ${scanId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE omr_scans SET exam_subject_id = ${a.otherExamSubjectId}::uuid WHERE id = ${scanId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE omr_scans SET part_key = 'CQ' WHERE id = ${scanId}::uuid`,
      (tx: TenantTx) => tx.$executeRaw`DELETE FROM omr_scans WHERE id = ${scanId}::uuid`,
    ]) {
      await expect(inTenant(a, sql)).rejects.toThrow(DENIED);
    }
  });

  it('CHECKs: a key', async () => {
    for (const [name, over] of [
      ['omr_keys_set_code', { setCode: 'E' }],
      ['omr_keys_set_code', { setCode: 'ক' }],
      ['omr_keys_part_key', { partKey: '' }],
      ['omr_keys_part_key', { partKey: ' MCQ' }],
      ['omr_keys_part_key', { partKey: 'x'.repeat(41) }],
      ['omr_keys_answers', { questionCount: 0, answers: [] }],
      ['omr_keys_answers', { questionCount: 101, answers: Array.from({ length: 101 }, () => 0) }],
      ['omr_keys_answers', { questionCount: 3 }],
      ['omr_keys_answers', { answers: [0, 1, 2, 4] }],
      ['omr_keys_answers', { answers: [0, 1, 2, -1] }],
    ] as const) {
      await expect(
        key(a, { partKey: part(), ...(over as Partial<Prisma.OmrKeyUncheckedCreateInput>) }),
        name,
      ).rejects.toThrow(CHECK(name));
    }
    for (const sql of [
      (tx: TenantTx) =>
        tx.$executeRaw`INSERT INTO omr_keys (id, tenant_id, exam_subject_id, part_key, set_code, question_count, answers, updated_by_id)
          VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.examSubjectId}::uuid, 'MCQN', 'A', 1, NULL, ${a.userId}::uuid)`,
      (tx: TenantTx) =>
        tx.$executeRaw`INSERT INTO omr_keys (id, tenant_id, exam_subject_id, part_key, set_code, question_count, answers, updated_by_id)
          VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.examSubjectId}::uuid, 'MCQN', 'A', 2, '{0,NULL}', ${a.userId}::uuid)`,
      (tx: TenantTx) =>
        tx.$executeRaw`INSERT INTO omr_keys (id, tenant_id, exam_subject_id, part_key, set_code, question_count, answers, updated_by_id)
          VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.examSubjectId}::uuid, 'MCQN', 'A', 4, '{{0,1},{2,3}}', ${a.userId}::uuid)`,
    ]) {
      await expect(inTenant(a, sql)).rejects.toThrow(CHECK('omr_keys_answers'));
    }
    await key(a, {
      partKey: part(),
      questionCount: 100,
      answers: Array.from({ length: 100 }, (_, i) => i % 4),
    });
  });

  it('CHECKs: answers', async () => {
    for (const [name, over] of [
      ['omr_scans_set_code', { setCode: 'E' }],
      ['omr_scans_part_key', { partKey: '' }],
      ['omr_scans_answers', { answers: [] }],
      ['omr_scans_answers', { answers: [0, 4] }],
      ['omr_scans_answers', { answers: [0, -3] }],
      ['omr_scans_answers', { answers: Array.from({ length: 101 }, () => 0) }],
      ['omr_scans_confirmed_by', { confirmedById: null }],
      ['omr_scans_confirmed_by', { confirmedAt: null, scoreH: null }],
      // A confirmed row keeps the MCQ mark it wrote (ET-3a.11); a pending one has none yet.
      ['omr_scans_score', { scoreH: null }],
      ['omr_scans_score', { scoreH: -1 }],
      ['omr_scans_score', { confirmedAt: null, confirmedById: null }],
    ] as const) {
      await expect(
        scan(a, { partKey: part(), ...(over as Partial<Prisma.OmrScanUncheckedCreateInput>) }),
        name,
      ).rejects.toThrow(CHECK(name));
    }
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`INSERT INTO omr_scans (id, tenant_id, exam_id, exam_subject_id, student_id, part_key, set_code, answers, source, entered_by_id)
            VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.examId}::uuid, ${a.examSubjectId}::uuid, ${a.studentId}::uuid, 'MCQN', 'A', '{0,NULL}', 'TYPED', ${a.userId}::uuid)`,
      ),
    ).rejects.toThrow(CHECK('omr_scans_answers'));
    await scan(a, { partKey: part(), answers: [-2, -1, 0, 1, 2, 3] });
  });

  it("their audit entries are kept with the marks' (the owner, 24 Dec 2026)", async () => {
    for (const e of ['omr_key', 'omr_scan'] as const) {
      expect(AUDIT_ENTITIES[e], e).toBe(AUDIT_ENTITIES.exam_mark_sheet);
      expect(AUDIT_TWO_YEAR_ENTITIES, e).not.toContain(e);
    }
    // The database keeps every entity not on its two-year list 7 years: nothing to change there.
    const [row] = await app.$queryRaw<{ list: string[] }[]>`
      SELECT audit_two_year_entities() AS list`;
    expect(row!.list).not.toContain('omr_key');
    expect(row!.list).not.toContain('omr_scan');
  });
});
