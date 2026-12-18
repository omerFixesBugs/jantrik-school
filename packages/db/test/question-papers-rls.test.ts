import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone, testYear } from './helpers.js';

// Question papers (phase 2 item 2b, docs/plans/phase2.md → Item 2 → 2b): forced RLS on
// question_papers, question_paper_items and question_paper_sets in two institutes; the composite
// keys (a paper of its exam subject's exam and subject, an item's question of the paper's subject
// and of the item's kind); RESTRICT (a used question, an exam subject with papers) and CASCADE (a
// paper's items and sets); the grants; the CHECKs. Runs as jantrik_app.

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const CHECK = (name: string) => new RegExp(name);

interface School {
  tenantId: string;
  examId: string;
  examSubjectId: string;
  subjectId: string;
  otherSubjectId: string;
  otherExamSubjectId: string;
  userId: string;
}

describe('question papers RLS', () => {
  let app: PrismaClient;
  let a: School;
  let b: School;
  let n = 0;

  const inTenant = <T>(s: School, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, s.tenantId, fn);

  const school = async (): Promise<School> => {
    const t = await createTenant(app, { modules: ['EXAMS'] });
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const [subject, other] = await tx.subject.findMany({
        where: { classLevelId: level.id },
        orderBy: { sortOrder: 'asc' },
        take: 2,
      });
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Teacher', NULL)::text AS id`;
      await tx.membership.create({ data: { tenantId: t.id, userId: user!.id, role: 'TEACHER' } });
      const exam = await tx.exam.create({
        data: {
          tenantId: t.id,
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
      });
      const examClass = await tx.examClass.create({
        data: { tenantId: t.id, examId: exam.id, classLevelId: level.id },
      });
      const examSubject = (subjectId: string) =>
        tx.examSubject.create({
          data: {
            tenantId: t.id,
            examId: exam.id,
            examClassId: examClass.id,
            classLevelId: level.id,
            subjectId,
            isElective: false,
            passRule: 'PER_COMPONENT',
          },
        });
      return {
        tenantId: t.id,
        examId: exam.id,
        examSubjectId: (await examSubject(subject!.id)).id,
        subjectId: subject!.id,
        otherSubjectId: other!.id,
        otherExamSubjectId: (await examSubject(other!.id)).id,
        userId: user!.id,
      };
    });
  };

  const paperData = (
    s: School,
    over: Partial<Prisma.QuestionPaperUncheckedCreateInput> = {},
  ): Prisma.QuestionPaperUncheckedCreateInput => ({
    tenantId: s.tenantId,
    examId: s.examId,
    examSubjectId: s.examSubjectId,
    subjectId: s.subjectId,
    title: `বার্ষিক পরীক্ষা ${n++}`,
    coveredParts: ['CQ', 'MCQ'],
    createdById: s.userId,
    updatedById: s.userId,
    ...over,
  });
  const paper = (s: School, over: Partial<Prisma.QuestionPaperUncheckedCreateInput> = {}) =>
    inTenant(s, (tx) =>
      tx.questionPaper.create({ data: paperData(s, over), select: { id: true } }),
    ).then((p) => p.id);

  const question = (s: School, kind: 'MCQ' | 'CQ' = 'MCQ', subjectId = s.subjectId) =>
    inTenant(s, (tx) =>
      tx.question.create({
        data: {
          tenantId: s.tenantId,
          subjectId,
          kind,
          language: 'bn',
          stem: `প্রশ্ন ${n++}`,
          ...(kind === 'MCQ'
            ? { options: ['ক', 'খ', 'গ', 'ঘ'], answer: 1 }
            : {
                cqTemplate: 'FOUR_LEVELS',
                parts: [1, 2, 3, 4].map((marks) => ({ text: `অংশ ${marks}`, marks })),
              }),
          createdById: s.userId,
          updatedById: s.userId,
        },
        select: { id: true },
      }),
    ).then((q) => q.id);

  const itemData = (
    s: School,
    paperId: string,
    questionId: string,
    over: Partial<Prisma.QuestionPaperItemUncheckedCreateInput> = {},
  ): Prisma.QuestionPaperItemUncheckedCreateInput => ({
    tenantId: s.tenantId,
    paperId,
    subjectId: s.subjectId,
    questionId,
    section: 'MCQ',
    sortOrder: 0,
    marks: 1,
    ...over,
  });
  const item = (
    s: School,
    paperId: string,
    questionId: string,
    over: Partial<Prisma.QuestionPaperItemUncheckedCreateInput> = {},
  ) =>
    inTenant(s, (tx) =>
      tx.questionPaperItem.create({
        data: itemData(s, paperId, questionId, over),
        select: { id: true },
      }),
    ).then((i) => i.id);

  const setData = (
    s: School,
    paperId: string,
    over: Partial<Prisma.QuestionPaperSetUncheckedCreateInput> = {},
  ): Prisma.QuestionPaperSetUncheckedCreateInput => ({
    tenantId: s.tenantId,
    paperId,
    setCode: 'খ',
    seed: 'paper:খ',
    itemOrder: ['i1', 'i2'],
    optionOrders: [
      [1, 0, 3, 2],
      [0, 1, 2, 3],
    ],
    answers: [2, 0],
    ...over,
  });
  const set = (
    s: School,
    paperId: string,
    over: Partial<Prisma.QuestionPaperSetUncheckedCreateInput> = {},
  ) =>
    inTenant(s, (tx) =>
      tx.questionPaperSet.create({ data: setData(s, paperId, over), select: { id: true } }),
    ).then((x) => x.id);

  beforeAll(async () => {
    app = appClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; another institute sees, changes and deletes none of A's", async () => {
    const paperId = await paper(a);
    const itemId = await item(a, paperId, await question(a));
    const setId = await set(a, paperId);
    expect(await app.questionPaper.findMany()).toEqual([]);
    expect(await app.questionPaperItem.findMany()).toEqual([]);
    expect(await app.questionPaperSet.findMany()).toEqual([]);
    await inTenant(b, async (tx) => {
      expect(await tx.questionPaper.findMany({ where: { id: paperId } })).toEqual([]);
      expect(await tx.questionPaperItem.findMany({ where: { id: itemId } })).toEqual([]);
      expect(await tx.questionPaperSet.findMany({ where: { id: setId } })).toEqual([]);
      expect((await tx.questionPaper.updateMany({ data: { title: 'x' } })).count).toBe(0);
      expect((await tx.questionPaperItem.updateMany({ data: { marks: 5 } })).count).toBe(0);
      expect(await tx.$executeRaw`DELETE FROM question_papers WHERE id = ${paperId}::uuid`).toBe(0);
      expect(
        await tx.$executeRaw`DELETE FROM question_paper_items WHERE id = ${itemId}::uuid`,
      ).toBe(0);
      expect(await tx.$executeRaw`DELETE FROM question_paper_sets WHERE id = ${setId}::uuid`).toBe(
        0,
      );
    });
    // A's institute written while in B: refused by the policy.
    await expect(
      inTenant(b, (tx) => tx.questionPaper.create({ data: paperData(a) })),
    ).rejects.toThrow(RLS);
    await expect(
      inTenant(b, (tx) =>
        tx.questionPaperSet.create({ data: setData(a, paperId, { setCode: 'গ', seed: 's' }) }),
      ),
    ).rejects.toThrow(RLS);
    await inTenant(a, async (tx) => {
      expect(await tx.questionPaper.count({ where: { id: paperId } })).toBe(1);
      expect(await tx.questionPaperItem.count({ where: { id: itemId } })).toBe(1);
      expect(await tx.questionPaperSet.count({ where: { id: setId } })).toBe(1);
    });
  });

  it("B's rows cannot point at A's exam subject, paper or question", async () => {
    const paperA = await paper(a);
    const questionA = await question(a);
    await expect(
      paper(b, { examId: a.examId, examSubjectId: a.examSubjectId, subjectId: a.subjectId }),
    ).rejects.toThrow(FK);
    const paperB = await paper(b);
    await expect(item(b, paperB, questionA)).rejects.toThrow(FK);
    await expect(item(b, paperA, await question(b))).rejects.toThrow(FK);
    await expect(set(b, paperA)).rejects.toThrow(FK);
  });

  it("a paper is of its exam subject's exam and subject; an item of the paper's subject and its kind", async () => {
    // The exam subject's subject is another: the key finds no such exam subject.
    await expect(paper(a, { subjectId: a.otherSubjectId })).rejects.toThrow(FK);
    await expect(
      paper(a, { examSubjectId: a.otherExamSubjectId, subjectId: a.subjectId }),
    ).rejects.toThrow(FK);
    const paperId = await paper(a);
    // Another subject's question, even naming that subject on the item: the paper is not of it.
    const other = await question(a, 'MCQ', a.otherSubjectId);
    await expect(item(a, paperId, other)).rejects.toThrow(FK);
    await expect(item(a, paperId, other, { subjectId: a.otherSubjectId })).rejects.toThrow(FK);
    // An MCQ in the CQ section (and a CQ in the MCQ one): the kind is part of the key.
    await expect(item(a, paperId, await question(a, 'MCQ'), { section: 'CQ' })).rejects.toThrow(FK);
    await expect(item(a, paperId, await question(a, 'CQ'))).rejects.toThrow(FK);
    // Each question once on a paper.
    const q = await question(a);
    await item(a, paperId, q);
    await expect(item(a, paperId, q, { sortOrder: 1 })).rejects.toThrow(UNIQUE);
    // One of each set per paper.
    await set(a, paperId);
    await expect(set(a, paperId)).rejects.toThrow(UNIQUE);
  });

  it('RESTRICT keeps a used question and an exam subject with papers; a paper takes its items and sets', async () => {
    const paperId = await paper(a);
    const q = await question(a);
    await item(a, paperId, q);
    await set(a, paperId);
    await expect(inTenant(a, (tx) => tx.question.delete({ where: { id: q } }))).rejects.toThrow(FK);
    await expect(
      inTenant(a, (tx) => tx.examSubject.delete({ where: { id: a.examSubjectId } })),
    ).rejects.toThrow(FK);
    // Archiving the question is fine: the paper keeps it.
    await inTenant(a, (tx) =>
      tx.question.update({
        where: { id: q },
        data: { archivedAt: new Date(), archivedById: a.userId },
      }),
    );
    await inTenant(a, async (tx) => {
      await tx.questionPaper.delete({ where: { id: paperId } });
      expect(await tx.questionPaperItem.count({ where: { paperId } })).toBe(0);
      expect(await tx.questionPaperSet.count({ where: { paperId } })).toBe(0);
      // Now unused, the question can go.
      await tx.question.delete({ where: { id: q } });
    });
  });

  it('grants: details, status, lock and seed change; the exam subject, subject, creator, question and sets never', async () => {
    const paperId = await paper(a);
    const itemId = await item(a, paperId, await question(a));
    const setId = await set(a, paperId);
    await inTenant(a, async (tx) => {
      await tx.questionPaper.update({
        where: { id: paperId },
        data: {
          title: 'নতুন শিরোনাম',
          language: 'en',
          mcqMinutes: 30,
          cqMinutes: 150,
          instructions: 'প্রথম লাইন\nদ্বিতীয় লাইন',
          cqAnswerCount: 7,
          coveredParts: ['MCQ'],
          setCount: 2,
          status: 'LOCKED',
          lockedAt: new Date(),
          lockedById: a.userId,
          updatedById: a.userId,
          version: 2,
          setSeed: 'a-seed',
          seedMcqs: 'the-mcqs',
        },
      });
      await tx.questionPaperItem.update({
        where: { id: itemId },
        data: { marks: 2, content: { stem: 'x' } },
      });
    });
    for (const sql of [
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE question_papers SET exam_subject_id = ${a.otherExamSubjectId}::uuid WHERE id = ${paperId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE question_papers SET subject_id = ${a.otherSubjectId}::uuid WHERE id = ${paperId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE question_papers SET created_by_id = ${a.userId}::uuid WHERE id = ${paperId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE question_paper_items SET section = 'CQ' WHERE id = ${itemId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE question_paper_items SET sort_order = 3 WHERE id = ${itemId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE question_paper_items SET paper_id = ${paperId}::uuid WHERE id = ${itemId}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE question_paper_sets SET answers = '[0, 0]' WHERE id = ${setId}::uuid`,
    ]) {
      await expect(inTenant(a, sql)).rejects.toThrow(DENIED);
    }
  });

  it('CHECKs: the paper', async () => {
    const add = (over: Partial<Prisma.QuestionPaperUncheckedCreateInput>) => paper(a, over);
    for (const [name, over] of [
      ['question_papers_title', { title: '  ' }],
      ['question_papers_title', { title: ' padded' }],
      ['question_papers_title', { title: 'a\nb' }],
      ['question_papers_title', { title: `a${String.fromCharCode(0x202e)}b` }],
      ['question_papers_title', { title: 'x'.repeat(201) }],
      ['question_papers_instructions', { instructions: '' }],
      ['question_papers_instructions', { instructions: `a${String.fromCharCode(7)}b` }],
      ['question_papers_language', { language: 'ar' }],
      ['question_papers_minutes', { mcqMinutes: 0 }],
      ['question_papers_minutes', { cqMinutes: 601 }],
      ['question_papers_cq_answer_count', { cqAnswerCount: 0 }],
      ['question_papers_covered_parts', { coveredParts: [] }],
      ['question_papers_covered_parts', { coveredParts: [''] }],
      ['question_papers_set_count', { setCount: 5 }],
      ['question_papers_set_count', { setCount: 0 }],
      ['question_papers_locked', { status: 'LOCKED' }],
      ['question_papers_locked', { lockedAt: new Date(), lockedById: a.userId }],
      ['question_papers_locked', { status: 'LOCKED', lockedAt: new Date() }],
      ['question_papers_version', { version: 0 }],
      ['question_papers_seed', { setSeed: 'a-seed' }],
      ['question_papers_seed', { seedMcqs: 'the-mcqs' }],
      ['question_papers_seed', { setSeed: '', seedMcqs: '' }],
      ['question_papers_seed', { setSeed: 'x'.repeat(201), seedMcqs: 'the-mcqs' }],
    ] as const) {
      await expect(
        add(over as Partial<Prisma.QuestionPaperUncheckedCreateInput>),
        name,
      ).rejects.toThrow(CHECK(name));
    }
    await add({ instructions: 'প্রথম লাইন\nদ্বিতীয় লাইন', language: 'en', setCount: 1 });
    await add({ setSeed: 'a-seed', seedMcqs: 'the-mcqs' });
  });

  it('CHECKs: an item and a set', async () => {
    const paperId = await paper(a);
    for (const [name, over] of [
      ['question_paper_items_marks', { marks: 0 }],
      ['question_paper_items_marks', { marks: 101 }],
      ['question_paper_items_sort_order', { sortOrder: -1 }],
      ['question_paper_items_sort_order', { sortOrder: 200 }],
      ['question_paper_items_content', { content: ['x'] }],
    ] as const) {
      await expect(
        item(
          a,
          paperId,
          await question(a),
          over as Partial<Prisma.QuestionPaperItemUncheckedCreateInput>,
        ),
        name,
      ).rejects.toThrow(CHECK(name));
    }
    for (const [name, over] of [
      ['question_paper_sets_set_code', { setCode: 'ঙ' }],
      ['question_paper_sets_seed', { setCode: 'ক' }],
      ['question_paper_sets_seed', { seed: null }],
      ['question_paper_sets_shape', { answers: [2] }],
      ['question_paper_sets_shape', { answers: [2, 4] }],
      ['question_paper_sets_shape', { answers: [2, 1.5] }],
      ['question_paper_sets_shape', { answers: { a: 1 } }],
      ['question_paper_sets_shape', { itemOrder: [1, 2] }],
      [
        'question_paper_sets_shape',
        {
          optionOrders: [
            [0, 1, 2],
            [0, 1, 2, 3],
          ],
        },
      ],
    ] as const) {
      await expect(
        set(a, paperId, over as Partial<Prisma.QuestionPaperSetUncheckedCreateInput>),
        name,
      ).rejects.toThrow(CHECK(name));
    }
    // Set ক is the builder's order: no seed.
    await set(a, paperId, { setCode: 'ক', seed: null });
    await set(a, paperId, {
      setCode: 'গ',
      seed: 'paper:গ',
      itemOrder: [],
      optionOrders: [],
      answers: [],
    });
  });
});
