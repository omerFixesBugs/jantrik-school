import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// The question bank (phase 2 item 2a, docs/plans/phase2.md → Item 2): forced RLS on
// question_chapters and questions in two institutes; the grants (a question's subject, kind and
// creator never change; a chapter's subject never changes); the composite keys (a chapter of the
// question's own subject, a QUESTION_IMAGE file of the same institute, used once); a chapter or a
// file in use is kept (RESTRICT); and the CHECKs on each kind's shape. Runs as jantrik_app.

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const CHECK = (name: string) => new RegExp(name);

interface School {
  tenantId: string;
  subjectId: string;
  otherSubjectId: string;
  userId: string;
}

describe('question bank RLS', () => {
  let app: PrismaClient;
  let a: School;
  let b: School;
  let n = 0;

  const inTenant = <T>(s: School, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, s.tenantId, fn);

  const school = async (): Promise<School> => {
    const t = await createTenant(app, { modules: ['EXAMS'] });
    return withTenant(app, t.id, async (tx) => {
      const level = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const [subject, other] = await tx.subject.findMany({
        where: { classLevelId: level.id },
        orderBy: { sortOrder: 'asc' },
        take: 2,
      });
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Teacher', NULL)::text AS id`;
      await tx.membership.create({ data: { tenantId: t.id, userId: user!.id, role: 'TEACHER' } });
      return {
        tenantId: t.id,
        subjectId: subject!.id,
        otherSubjectId: other!.id,
        userId: user!.id,
      };
    });
  };

  const chapter = (s: School, over: Partial<Prisma.QuestionChapterUncheckedCreateInput> = {}) =>
    inTenant(s, (tx) =>
      tx.questionChapter.create({
        data: { tenantId: s.tenantId, subjectId: s.subjectId, name: `অধ্যায় ${n++}`, ...over },
        select: { id: true },
      }),
    ).then((c) => c.id);

  const mcq = (
    s: School,
    over: Partial<Prisma.QuestionUncheckedCreateInput> = {},
  ): Prisma.QuestionUncheckedCreateInput => ({
    tenantId: s.tenantId,
    subjectId: s.subjectId,
    kind: 'MCQ',
    language: 'bn',
    stem: 'বাংলাদেশের রাজধানী কোনটি?',
    options: ['ঢাকা', 'চট্টগ্রাম', 'খুলনা', 'রাজশাহী'],
    answer: 0,
    createdById: s.userId,
    updatedById: s.userId,
    ...over,
  });

  const cq = (
    s: School,
    over: Partial<Prisma.QuestionUncheckedCreateInput> = {},
  ): Prisma.QuestionUncheckedCreateInput => ({
    tenantId: s.tenantId,
    subjectId: s.subjectId,
    kind: 'CQ',
    language: 'bn',
    stem: 'উদ্দীপকটি পড়ো।',
    cqTemplate: 'FOUR_LEVELS',
    parts: [1, 2, 3, 4].map((marks) => ({ text: `অংশ ${marks}`, marks })),
    createdById: s.userId,
    updatedById: s.userId,
    ...over,
  });

  const add = (s: School, data: Prisma.QuestionUncheckedCreateInput) =>
    inTenant(s, (tx) => tx.question.create({ data, select: { id: true } })).then((q) => q.id);

  const file = (
    tx: TenantTx,
    s: School,
    kind: 'QUESTION_IMAGE' | 'DIARY_IMAGE' = 'QUESTION_IMAGE',
  ) => {
    const bytes = new Uint8Array(500).fill(9);
    return tx.storedFile
      .create({
        data: {
          tenantId: s.tenantId,
          kind,
          mime: 'image/jpeg',
          bytes,
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).update(randomUUID()).digest('hex'),
          width: 800,
          height: 600,
        },
        select: { id: true },
      })
      .then((f) => f.id);
  };

  beforeAll(async () => {
    app = appClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; another institute sees, changes and deletes none of A's", async () => {
    const chapterId = await chapter(a);
    const id = await add(a, mcq(a, { chapterId }));
    expect(await app.question.findMany()).toEqual([]);
    expect(await app.questionChapter.findMany()).toEqual([]);
    await inTenant(b, async (tx) => {
      expect(await tx.question.findMany({ where: { id } })).toEqual([]);
      expect(await tx.questionChapter.findMany({ where: { id: chapterId } })).toEqual([]);
      expect((await tx.question.updateMany({ data: { stem: 'x' } })).count).toBe(0);
      expect((await tx.questionChapter.updateMany({ data: { name: 'x' } })).count).toBe(0);
      expect(await tx.$executeRaw`DELETE FROM questions WHERE id = ${id}::uuid`).toBe(0);
      expect(
        await tx.$executeRaw`DELETE FROM question_chapters WHERE id = ${chapterId}::uuid`,
      ).toBe(0);
    });
    // A's institute written while in B: refused by the policy.
    await expect(add(b, mcq(a))).rejects.toThrow(RLS);
    await expect(chapter(b, { tenantId: a.tenantId, subjectId: a.subjectId })).rejects.toThrow(RLS);
    await inTenant(a, async (tx) => {
      expect(await tx.question.count({ where: { id } })).toBe(1);
      expect(await tx.questionChapter.count({ where: { id: chapterId } })).toBe(1);
    });
  });

  it("B's rows cannot point at A's subject, chapter or file", async () => {
    const chapterA = await chapter(a);
    const fileA = await inTenant(a, (tx) => file(tx, a));
    await expect(chapter(b, { subjectId: a.subjectId })).rejects.toThrow(FK);
    await expect(add(b, mcq(b, { subjectId: a.subjectId }))).rejects.toThrow(FK);
    await expect(add(b, mcq(b, { chapterId: chapterA }))).rejects.toThrow(FK);
    await expect(add(b, mcq(b, { pictureFileId: fileA }))).rejects.toThrow(FK);
  });

  it("a question's chapter is one of its own subject's; a chapter with questions is kept", async () => {
    const other = await chapter(a, { subjectId: a.otherSubjectId });
    await expect(add(a, mcq(a, { chapterId: other }))).rejects.toThrow(FK);
    const own = await chapter(a);
    const id = await add(a, mcq(a, { chapterId: own }));
    await expect(
      inTenant(a, (tx) => tx.questionChapter.delete({ where: { id: own } })),
    ).rejects.toThrow(FK);
    // Moved to no chapter, the chapter can go.
    await inTenant(a, async (tx) => {
      await tx.question.update({ where: { id }, data: { chapterId: null } });
      await tx.questionChapter.delete({ where: { id: own } });
    });
    // A chapter name is used once per subject; the same name in another subject is another chapter.
    const name = `একই নাম ${n++}`;
    await chapter(a, { name });
    await expect(chapter(a, { name })).rejects.toThrow(UNIQUE);
    await chapter(a, { name, subjectId: a.otherSubjectId });
  });

  it('grants: the text, chapter, tags and archive change; the subject, kind and creator never', async () => {
    const id = await add(a, mcq(a));
    await inTenant(a, (tx) =>
      tx.question.update({
        where: { id },
        data: {
          stem: 'নতুন প্রশ্ন',
          tags: ['ঢা. বো. ২০২৩'],
          difficulty: 'HARD',
          archivedAt: new Date(),
          archivedById: a.userId,
          version: 2,
        },
      }),
    );
    for (const sql of [
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE questions SET subject_id = ${a.otherSubjectId}::uuid WHERE id = ${id}::uuid`,
      (tx: TenantTx) => tx.$executeRaw`UPDATE questions SET kind = 'CQ' WHERE id = ${id}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE questions SET created_by_id = ${a.userId}::uuid WHERE id = ${id}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE question_chapters SET subject_id = ${a.otherSubjectId}::uuid`,
    ]) {
      await expect(inTenant(a, sql)).rejects.toThrow(DENIED);
    }
    // An unused question is deleted; a renamed, moved chapter too.
    const chapterId = await chapter(a);
    await inTenant(a, async (tx) => {
      await tx.questionChapter.update({
        where: { id: chapterId },
        data: { name: `নতুন ${n++}`, sortOrder: 4 },
      });
      await tx.questionChapter.delete({ where: { id: chapterId } });
      await tx.question.delete({ where: { id } });
    });
  });

  it('a picture: a QUESTION_IMAGE file of the institute, used once, kept while used', async () => {
    const fileId = await inTenant(a, (tx) => file(tx, a));
    const id = await add(a, mcq(a, { pictureFileId: fileId }));
    await expect(add(a, mcq(a, { pictureFileId: fileId }))).rejects.toThrow(UNIQUE);
    await expect(
      inTenant(a, (tx) => tx.storedFile.delete({ where: { id: fileId } })),
    ).rejects.toThrow(FK);
    // A diary photo is not a question's picture: the kind is fixed, and the key carries it.
    const diary = await inTenant(a, (tx) => file(tx, a, 'DIARY_IMAGE'));
    await expect(add(a, mcq(a, { pictureFileId: diary }))).rejects.toThrow(FK);
    await expect(
      add(a, mcq(a, { pictureFileId: diary, pictureFileKind: 'DIARY_IMAGE' })),
    ).rejects.toThrow(CHECK('questions_picture_file_kind'));
    // Removed: the question's reference first, then its file.
    await inTenant(a, async (tx) => {
      await tx.question.update({ where: { id }, data: { pictureFileId: null } });
      await tx.storedFile.delete({ where: { id: fileId } });
    });
  });

  it("CHECKs: each kind's shape", async () => {
    const shape = CHECK('questions_shape');
    const bad: [string, Prisma.QuestionUncheckedCreateInput][] = [
      ['three options', mcq(a, { options: ['a', 'b', 'c'] })],
      ['a number as an option', mcq(a, { options: ['a', 'b', 'c', 4] })],
      ['no answer', mcq(a, { answer: null })],
      ['answer 4', mcq(a, { answer: 4 })],
      ['one statement', mcq(a, { statements: ['i'] })],
      ['six statements', mcq(a, { statements: ['1', '2', '3', '4', '5', '6'] })],
      ['an MCQ with parts', mcq(a, { parts: [{ text: 'x', marks: 1 }] })],
      ['an MCQ with a template', mcq(a, { cqTemplate: 'FREE' })],
      ['a CQ with options', cq(a, { options: ['a', 'b', 'c', 'd'] })],
      ['a CQ with an answer', cq(a, { answer: 1 })],
      ['a CQ without a template', cq(a, { cqTemplate: null })],
      ['another template', cq(a, { cqTemplate: 'BOARD' })],
      ['NCTB with three parts', cq(a, { parts: [1, 2, 3].map((m) => ({ text: 'x', marks: m })) })],
      ['NCTB out of order', cq(a, { parts: [4, 3, 2, 1].map((m) => ({ text: 'x', marks: m })) })],
      ['no parts', cq(a, { cqTemplate: 'FREE', parts: [] })],
      [
        'eleven parts',
        cq(a, { cqTemplate: 'FREE', parts: Array(11).fill({ text: 'x', marks: 1 }) }),
      ],
      ['a part of 0', cq(a, { cqTemplate: 'FREE', parts: [{ text: 'x', marks: 0 }] })],
      ['a part of 21', cq(a, { cqTemplate: 'FREE', parts: [{ text: 'x', marks: 21 }] })],
      ['a part of 2.5', cq(a, { cqTemplate: 'FREE', parts: [{ text: 'x', marks: 2.5 }] })],
      ['a part without text', cq(a, { cqTemplate: 'FREE', parts: [{ marks: 2 }] })],
    ];
    for (const [what, data] of bad) {
      await expect(add(a, data), what).rejects.toThrow(shape);
    }
    await add(a, mcq(a, { statements: ['i', 'ii', 'iii'], answer: 3 }));
    await add(
      a,
      cq(a, {
        cqTemplate: 'FREE',
        parts: [
          { text: 'x', marks: 20 },
          { text: 'y', marks: 1 },
        ],
      }),
    );
  });

  it('CHECKs: text, language, tags, archive, version; chapter names and order', async () => {
    for (const [name, data] of [
      ['questions_stem', mcq(a, { stem: '   ' })],
      ['questions_stem', mcq(a, { stem: ' padded' })],
      ['questions_stem', mcq(a, { stem: `a${String.fromCharCode(7)}b` })],
      ['questions_stem', mcq(a, { stem: `a${String.fromCharCode(0x202e)}b` })],
      ['questions_stem', mcq(a, { stem: 'x'.repeat(4001) })],
      ['questions_explanation', mcq(a, { explanation: '' })],
      ['questions_language', mcq(a, { language: 'ur' })],
      ['questions_tags', mcq(a, { tags: Array.from({ length: 11 }, (_, i) => `t${i}`) })],
      ['questions_tags', mcq(a, { tags: [''] })],
      ['questions_archived', mcq(a, { archivedAt: new Date() })],
      ['questions_archived', mcq(a, { archivedById: a.userId })],
      ['questions_version', mcq(a, { version: 0 })],
    ] as const) {
      await expect(add(a, data), name).rejects.toThrow(CHECK(name));
    }
    // Lines in a stem are kept; a line-less field refuses them (chapters).
    await add(a, mcq(a, { stem: 'প্রথম লাইন\nদ্বিতীয় লাইন', language: 'ar' }));
    for (const name of ['   ', ' padded', 'a\nb', 'x'.repeat(101)]) {
      await expect(chapter(a, { name }), name).rejects.toThrow(CHECK('question_chapters_name'));
    }
    await expect(chapter(a, { sortOrder: -1 })).rejects.toThrow(
      CHECK('question_chapters_sort_order'),
    );
  });
});
