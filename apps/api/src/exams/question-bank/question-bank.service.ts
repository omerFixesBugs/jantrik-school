import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type Role } from '@jantrik/db';
import {
  QUESTION_PAGE_SIZE,
  dateToDb,
  questionMarks,
  todayAt,
  type CqPart,
  type CqTemplate,
  type CreateQuestion,
  type QuestionBankClass,
  type QuestionBankSubjects,
  type QuestionChapters,
  type QuestionDifficulty,
  type QuestionKind,
  type QuestionLanguage,
  type QuestionList,
  type QuestionView,
  type SaveQuestionChapters,
  type UpdateQuestion,
  type questionListQuerySchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { Clock } from '../../common/clock.js';
import { RequestContext } from '../../common/request-context.js';
import { FILE_STORE, type FileStore } from '../../files/file-store.js';
import { ImageUploads, type UploadedImage } from '../../files/files.module.js';
import { staffNames, staffRef } from '../../staff/staff.module.js';
import { Db } from '../../tenancy/db.service.js';
import { RequestTransaction } from '../../tenancy/request-transaction.service.js';
import { ExamAccessService } from '../exam-access.service.js';
import { QuestionBinAdapter } from './question-bin.adapter.js';

/** Who writes the bank (the routes' @Roles), checked again when a picture is stored. */
export const QUESTION_BANK_ROLES = ['OWNER', 'ADMIN', 'TEACHER'] as const satisfies readonly Role[];

type ListQuery = z.output<typeof questionListQuerySchema>;

/** OWNER/ADMIN: every subject; a teacher: the subjects they teach this year (P2-2.1). */
type Scope = { userId: string } & ({ all: true } | { all: false; subjectIds: Set<string> });

const SELECT = {
  id: true,
  subjectId: true,
  chapterId: true,
  kind: true,
  language: true,
  stem: true,
  statements: true,
  options: true,
  answer: true,
  explanation: true,
  cqTemplate: true,
  parts: true,
  pictureFileId: true,
  difficulty: true,
  tags: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  archivedAt: true,
  version: true,
} as const;

type Row = Prisma.QuestionGetPayload<{ select: typeof SELECT }>;

/** `%`, `_` and `\` taken literally in an ILIKE pattern. */
const likeLiteral = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * The question bank (phase 2 item 2a, docs/exams.md → The question bank): a subject's chapters and
 * its MCQ and creative questions, written by the subject's teachers and OWNER/ADMIN (P2-2.1),
 * shared by all of them (P2-2.2), never by another institute (ET-1, RLS). Every write is audited
 * (entities `question_chapter` and `question`; a question's text is never in the audit, only its
 * length). Papers (2b) pick from it.
 */
@Injectable()
export class QuestionBankService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: ExamAccessService,
    private readonly audit: AuditService,
    private readonly uploads: ImageUploads,
    private readonly transaction: RequestTransaction,
    private readonly clock: Clock,
    private readonly bin: QuestionBinAdapter,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  // ─────────────────────────── Subjects and chapters ───────────────────────────

  /** GET /question-bank/subjects: the classes and subjects the caller writes for, with counts. */
  async subjects(): Promise<QuestionBankSubjects> {
    const tx = this.db.tx;
    const scope = await this.scope();
    const subjects = await tx.subject.findMany({
      where: scope.all
        ? { isActive: true, classLevel: { isActive: true } }
        : { id: { in: [...scope.subjectIds] } },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: {
        id: true,
        code: true,
        nameBn: true,
        nameEn: true,
        nameAr: true,
        classLevel: {
          select: { id: true, nameBn: true, nameEn: true, nameAr: true, sortOrder: true },
        },
      },
    });
    const counts = await this.counts('subjectId', {
      subjectId: { in: subjects.map((s) => s.id) },
    });
    const classes = new Map<string, QuestionBankClass & { sortOrder: number }>();
    for (const s of subjects) {
      const c = s.classLevel;
      if (!classes.has(c.id)) {
        classes.set(c.id, {
          id: c.id,
          nameBn: c.nameBn,
          nameEn: c.nameEn,
          nameAr: c.nameAr,
          sortOrder: c.sortOrder,
          subjects: [],
        });
      }
      classes.get(c.id)!.subjects.push({
        id: s.id,
        code: s.code,
        nameBn: s.nameBn,
        nameEn: s.nameEn,
        nameAr: s.nameAr,
        questionCount: counts.get(s.id) ?? 0,
      });
    }
    return {
      classes: [...classes.values()]
        .sort((a, b) => a.sortOrder - b.sortOrder || a.nameEn.localeCompare(b.nameEn))
        .map(({ sortOrder: _order, ...c }) => c),
    };
  }

  /** GET /question-bank/chapters?subjectId=: the subject's chapters in order, with counts. */
  async chapters(subjectId: string): Promise<QuestionChapters> {
    await this.assertSubject(subjectId, await this.scope());
    return this.chapterList(subjectId);
  }

  /**
   * PUT /question-bank/chapters: the subject's chapters as one ordered list (P2-2.7). A listed id
   * keeps its chapter (renamed, moved); a new one has no id; one left out is removed, refused
   * while it has questions, archived ones too (409 CHAPTER_IN_USE). Under the subject's lock,
   * and only from the list as it is: a save from a list changed meanwhile (another teacher added
   * or renamed a chapter) is refused, 409 STALE with the current list (review of #161).
   */
  async saveChapters(input: SaveQuestionChapters): Promise<QuestionChapters> {
    const tx = this.db.tx;
    const tenantId = this.context.requireTenantId();
    await this.assertSubject(input.subjectId, await this.scope());
    await this.lockSubject(input.subjectId);
    const existing = await tx.questionChapter.findMany({
      where: { subjectId: input.subjectId },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, sortOrder: true },
    });
    if (chaptersVersion(existing) !== input.version) {
      throw apiError(409, 'STALE', 'The chapters were changed meanwhile', {
        chapters: await this.chapterList(input.subjectId),
      });
    }
    const byId = new Map(existing.map((c) => [c.id, c]));
    const unknown = input.chapters.find((c) => c.id !== null && !byId.has(c.id));
    if (unknown) {
      throw apiError(422, 'UNKNOWN_CHAPTER', 'A chapter is not one of this subject’s', {
        chapterId: unknown.id,
      });
    }
    const listed = new Set(input.chapters.flatMap((c) => (c.id ? [c.id] : [])));
    const removed = existing.filter((c) => !listed.has(c.id));
    if (removed.length > 0) {
      const used = await this.counts('chapterId', {
        chapterId: { in: removed.map((c) => c.id) },
        archivedAt: undefined,
      });
      const inUse = removed.find((c) => (used.get(c.id) ?? 0) > 0);
      if (inUse) {
        throw apiError(409, 'CHAPTER_IN_USE', 'A chapter with questions cannot be removed', {
          chapterId: inUse.id,
          name: inUse.name,
          questions: used.get(inUse.id),
        });
      }
      await tx.questionChapter.deleteMany({ where: { id: { in: removed.map((c) => c.id) } } });
    }
    // Renamed in two steps (a stand-in name first), so two chapters may swap their names.
    const renamed = input.chapters.filter((c) => c.id && byId.get(c.id)!.name !== c.name);
    for (const c of renamed) {
      await tx.questionChapter.update({ where: { id: c.id! }, data: { name: `~${c.id}` } });
    }
    let moved = false;
    for (const [sortOrder, c] of input.chapters.entries()) {
      if (!c.id) continue;
      const was = byId.get(c.id)!;
      if (was.name === c.name && was.sortOrder === sortOrder) continue;
      if (was.sortOrder !== sortOrder) moved = true;
      await tx.questionChapter.update({ where: { id: c.id }, data: { name: c.name, sortOrder } });
    }
    const added: { id: string; name: string }[] = [];
    for (const [sortOrder, c] of input.chapters.entries()) {
      if (c.id) continue;
      added.push(
        await tx.questionChapter.create({
          data: { tenantId, subjectId: input.subjectId, name: c.name, sortOrder },
          select: { id: true, name: true },
        }),
      );
    }
    for (const c of removed) {
      await this.audit.record({
        entity: 'question_chapter',
        entityId: c.id,
        action: 'DELETE',
        oldValues: { subjectId: input.subjectId, name: c.name },
      });
    }
    for (const c of renamed) {
      await this.audit.record({
        entity: 'question_chapter',
        entityId: c.id!,
        action: 'UPDATE',
        oldValues: { name: byId.get(c.id!)!.name },
        newValues: { name: c.name },
      });
    }
    for (const c of added) {
      await this.audit.record({
        entity: 'question_chapter',
        entityId: c.id,
        action: 'CREATE',
        newValues: { subjectId: input.subjectId, name: c.name },
      });
    }
    if (moved) {
      await this.audit.record({
        entity: 'question_chapter',
        entityId: input.subjectId,
        action: 'UPDATE',
        newValues: { subjectId: input.subjectId, order: input.chapters.map((c) => c.id) },
      });
    }
    return this.chapterList(input.subjectId);
  }

  // ─────────────────────────── Questions ───────────────────────────

  /**
   * GET /question-bank/questions: newest first, 50 a page. Without a subject: every subject the
   * caller writes for (a teacher never sees another subject's questions). One query with every
   * filter, the text search among them, then the page's rows (review of #161: never a list of
   * every matching id).
   */
  async list(query: ListQuery): Promise<QuestionList> {
    const tx = this.db.tx;
    const scope = await this.scope();
    let subjectIds: string[] | null = null;
    if (query.subjectId) {
      await this.assertSubject(query.subjectId, scope);
      subjectIds = [query.subjectId];
    } else if (!scope.all) {
      subjectIds = [...scope.subjectIds];
    }
    const empty = { questions: [], total: 0, page: query.page, pageSize: QUESTION_PAGE_SIZE };
    if (subjectIds?.length === 0) return empty;
    const where = listWhere(query, subjectIds);
    // The page and the count in one scan; a page past the end has no row to carry the count.
    const page = await tx.$queryRaw<{ id: string; total: number }[]>`
      SELECT id::text AS id, (count(*) OVER ())::int AS total FROM questions ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT ${QUESTION_PAGE_SIZE} OFFSET ${(query.page - 1) * QUESTION_PAGE_SIZE}`;
    let total = page[0]?.total ?? 0;
    if (page.length === 0 && query.page > 1) {
      const counted = await tx.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS total FROM questions ${where}`;
      total = counted[0]?.total ?? 0;
    }
    const ids = page.map((r) => r.id);
    const rows =
      ids.length > 0
        ? await tx.question.findMany({ where: { id: { in: ids } }, select: SELECT })
        : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
      questions: await this.views(ids.flatMap((id) => byId.get(id) ?? [])),
      total,
      page: query.page,
      pageSize: QUESTION_PAGE_SIZE,
    };
  }

  async get(id: string): Promise<QuestionView> {
    const row = await this.load(id, await this.scope());
    return (await this.views([row]))[0]!;
  }

  /** POST /question-bank/questions. */
  async create(input: CreateQuestion): Promise<QuestionView> {
    const scope = await this.scope();
    await this.assertSubject(input.subjectId, scope);
    await this.assertChapter(input.chapterId, input.subjectId);
    const row = await this.db.tx.question.create({
      data: {
        tenantId: this.context.requireTenantId(),
        subjectId: input.subjectId,
        kind: input.kind,
        ...content(input),
        createdById: scope.userId,
        updatedById: scope.userId,
      },
      select: SELECT,
    });
    await this.audit.record({
      entity: 'question',
      entityId: row.id,
      action: 'CREATE',
      newValues: summary(row),
    });
    return (await this.views([row]))[0]!;
  }

  /**
   * PATCH /question-bank/questions/:id: the whole content as edited, from `version` (409 STALE
   * when someone saved meanwhile). The subject and kind never change (422 KIND_FIXED).
   */
  async update(id: string, input: UpdateQuestion): Promise<QuestionView> {
    const tx = this.db.tx;
    const scope = await this.scope();
    const before = await this.load(id, scope);
    if (input.kind !== before.kind) {
      throw apiError(422, 'KIND_FIXED', 'A question’s kind never changes; add a new one');
    }
    await this.assertChapter(input.chapterId, before.subjectId);
    const { count } = await tx.question.updateMany({
      where: { id, version: input.version },
      data: { ...content(input), updatedById: scope.userId, version: { increment: 1 } },
    });
    if (count === 0) {
      throw apiError(409, 'STALE', 'Someone saved this question meanwhile', {
        question: (await this.views([before]))[0],
      });
    }
    const after = await tx.question.findUniqueOrThrow({ where: { id }, select: SELECT });
    await this.audit.record({
      entity: 'question',
      entityId: id,
      action: 'UPDATE',
      oldValues: summary(before),
      newValues: { ...summary(after), changed: changedFields(before, after) },
    });
    return (await this.views([after]))[0]!;
  }

  /**
   * DELETE /question-bank/questions/:id: only while no paper uses it (P2-2.8; 2b's paper items
   * refer to it with RESTRICT, so a used one answers 409 REFERENCE_CONFLICT and is archived
   * instead). Kept in the recycle bin first, in this transaction (phase 2 item 7a): its picture's
   * file stays, held by the bin's item until its purge (P2-7a.6).
   */
  async remove(id: string): Promise<void> {
    const tx = this.db.tx;
    await this.load(id, await this.scope());
    await this.lockQuestion(id);
    const row = await tx.question.findUniqueOrThrow({ where: { id }, select: SELECT });
    const binItemId = await this.bin.keep(id);
    await tx.question.delete({ where: { id }, select: { id: true } });
    await this.audit.record({
      entity: 'question',
      entityId: id,
      action: 'DELETE',
      oldValues: summary(row),
      newValues: { binItemId },
    });
  }

  /** POST …/archive and …/unarchive: out of the list and the papers' picker, or back. */
  async setArchived(id: string, archived: boolean): Promise<QuestionView> {
    const tx = this.db.tx;
    const scope = await this.scope();
    const before = await this.load(id, scope);
    if ((before.archivedAt !== null) === archived) return (await this.views([before]))[0]!;
    const after = await tx.question.update({
      where: { id },
      data: archived
        ? { archivedAt: new Date(), archivedById: scope.userId }
        : { archivedAt: null, archivedById: null },
      select: SELECT,
    });
    await this.audit.record({
      entity: 'question',
      entityId: id,
      action: 'UPDATE',
      newValues: { archived },
    });
    return (await this.views([after]))[0]!;
  }

  // ─────────────────────────── The picture ───────────────────────────

  /** The picture's file (null: none), for GET …/picture. */
  async pictureFileId(id: string): Promise<string | null> {
    return (await this.load(id, await this.scope())).pictureFileId;
  }

  /**
   * PUT …/picture, an @OwnTransaction route (docs/files.md): a short transaction refuses a wrong
   * question or a lost right before anything is decoded; the image is re-encoded holding no
   * database connection; one short transaction stores it and deletes the file it replaces.
   */
  async setPicture(id: string, upload: UploadedImage | undefined): Promise<QuestionView> {
    const roles = { roles: QUESTION_BANK_ROLES };
    await this.transaction.run(async () => {
      await this.load(id, await this.scope());
      await this.assertPictureFree(id);
    }, roles);
    const image = await this.uploads.prepare('QUESTION_IMAGE', upload);
    return this.transaction.run(async () => {
      const scope = await this.scope();
      await this.load(id, scope);
      await this.lockQuestion(id);
      await this.assertPictureFree(id);
      await this.files.lock();
      const tx = this.db.tx;
      const old = (await tx.question.findUniqueOrThrow({ where: { id }, select: SELECT }))
        .pictureFileId;
      const stored = await this.uploads.store(image, old);
      const after = await tx.question.update({
        where: { id },
        data: { pictureFileId: stored.id, updatedById: scope.userId },
        select: SELECT,
      });
      if (old) await this.files.delete(old);
      await this.audit.record({
        entity: 'question',
        entityId: id,
        action: 'UPDATE',
        oldValues: { pictureFileId: old },
        newValues: { pictureFileId: stored.id, sizeBytes: stored.sizeBytes },
      });
      return (await this.views([after]))[0]!;
    }, roles);
  }

  /** DELETE …/picture: a second one changes nothing. */
  async removePicture(id: string): Promise<QuestionView> {
    const tx = this.db.tx;
    const scope = await this.scope();
    await this.load(id, scope);
    await this.lockQuestion(id);
    await this.files.lock();
    const before = await tx.question.findUniqueOrThrow({ where: { id }, select: SELECT });
    if (!before.pictureFileId) return (await this.views([before]))[0]!;
    await this.assertPictureFree(id);
    const after = await tx.question.update({
      where: { id },
      data: { pictureFileId: null, updatedById: scope.userId },
      select: SELECT,
    });
    await this.files.delete(before.pictureFileId);
    await this.audit.record({
      entity: 'question',
      entityId: id,
      action: 'UPDATE',
      oldValues: { pictureFileId: before.pictureFileId },
      newValues: { pictureFileId: null },
    });
    return (await this.views([after]))[0]!;
  }

  // ─────────────────────────── Helpers ───────────────────────────

  private async scope(): Promise<Scope> {
    const caller = await this.access.caller();
    if (caller.isAdmin) return { userId: caller.userId, all: true };
    // P2-2.1: a subject teacher in any section of the class, in the current year.
    const rows = await this.db.tx.sectionSubjectTeacher.findMany({
      where: {
        userId: caller.userId,
        section: { isActive: true, academicYear: { isCurrent: true } },
      },
      select: { subjectId: true },
    });
    return { userId: caller.userId, all: false, subjectIds: new Set(rows.map((r) => r.subjectId)) };
  }

  /**
   * The question's row FOR UPDATE, before its picture's check: a paper's lock reads its questions
   * FOR SHARE, so the check and the lock never pass each other. Every write that takes both this
   * row and the files' lock (setting or removing the picture) takes the row first, so two of them
   * never wait on each other. Deleting the question takes no file lock: its picture stays, held by
   * its recycle bin item (P2-7a.6).
   */
  private async lockQuestion(id: string): Promise<void> {
    await this.db.tx.$queryRaw`SELECT id FROM questions WHERE id = ${id}::uuid FOR UPDATE`;
  }

  /**
   * P2-2.19: a locked paper prints its questions' pictures as they are, so a question's picture is
   * kept while a locked paper of an exam not yet over holds it (409 IN_LOCKED_PAPER, with how many:
   * the papers are not named, as the question's editor may not read them). Its text may change:
   * the lock copied it into the paper (P2-2.17).
   */
  private async assertPictureFree(id: string): Promise<void> {
    const tx = this.db.tx;
    const tenant = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    const today = dateToDb(todayAt(tenant.timezone, this.clock.now()));
    const papers = await tx.questionPaperItem.count({
      where: {
        questionId: id,
        paper: {
          status: 'LOCKED',
          examSubject: { examClass: { exam: { endsOn: { gte: today } } } },
        },
      },
    });
    if (papers > 0) {
      throw apiError(
        409,
        'IN_LOCKED_PAPER',
        'A locked paper prints this picture until its exam ends',
        { papers },
      );
    }
  }

  /** 404 for a subject this institute does not have; 403 NOT_ASSIGNED for another's teacher. */
  private async assertSubject(subjectId: string, scope: Scope): Promise<void> {
    const subject = await this.db.tx.subject.findUnique({
      where: { id: subjectId },
      select: { id: true },
    });
    if (!subject) throw apiError(404, 'NOT_FOUND', 'Subject not found');
    if (!scope.all && !scope.subjectIds.has(subjectId)) {
      throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this subject');
    }
  }

  private async assertChapter(chapterId: string | null, subjectId: string): Promise<void> {
    if (chapterId === null) return;
    const chapter = await this.db.tx.questionChapter.findUnique({
      where: { id: chapterId },
      select: { subjectId: true },
    });
    if (!chapter || chapter.subjectId !== subjectId) {
      throw apiError(422, 'UNKNOWN_CHAPTER', 'The chapter is not one of this subject’s');
    }
  }

  /** The question (404), if the caller writes its subject (403 NOT_ASSIGNED). */
  private async load(id: string, scope: Scope): Promise<Row> {
    const row = await this.db.tx.question.findUnique({ where: { id }, select: SELECT });
    if (!row) throw apiError(404, 'NOT_FOUND', 'Question not found');
    if (!scope.all && !scope.subjectIds.has(row.subjectId)) {
      throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this subject');
    }
    return row;
  }

  private async lockSubject(subjectId: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`question-bank:${this.context.requireTenantId()}:${subjectId}`}, 0))`;
  }

  /** Questions not archived, counted by subject or chapter. */
  private async counts(
    by: 'subjectId' | 'chapterId',
    where: Prisma.QuestionWhereInput,
  ): Promise<Map<string, number>> {
    const rows = await this.db.tx.question.groupBy({
      by: [by],
      where: { archivedAt: null, ...where },
      _count: { _all: true },
    });
    return new Map(rows.flatMap((r) => (r[by] ? [[r[by], r._count._all] as const] : [])));
  }

  private async chapterList(subjectId: string): Promise<QuestionChapters> {
    const tx = this.db.tx;
    const [chapters, counts, unchaptered] = await Promise.all([
      tx.questionChapter.findMany({
        where: { subjectId },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, sortOrder: true },
      }),
      this.counts('chapterId', { subjectId }),
      tx.question.count({ where: { subjectId, chapterId: null, archivedAt: null } }),
    ]);
    return {
      subjectId,
      chapters: chapters.map((c) => ({ ...c, questionCount: counts.get(c.id) ?? 0 })),
      unchaptered,
      version: chaptersVersion(chapters),
    };
  }

  private async views(rows: Row[]): Promise<QuestionView[]> {
    const tx = this.db.tx;
    const pictures = rows.flatMap((r) => (r.pictureFileId ? [r.pictureFileId] : []));
    const [names, metas] = await Promise.all([
      staffNames(tx, [...new Set(rows.map((r) => r.createdById))]),
      pictures.length > 0 ? this.files.metaMany(pictures) : Promise.resolve([]),
    ]);
    const meta = new Map(metas.map((m) => [m.id, m]));
    return rows.map((r) => {
      const parts = (r.parts as CqPart[] | null) ?? null;
      const picture = r.pictureFileId ? meta.get(r.pictureFileId) : undefined;
      return {
        id: r.id,
        subjectId: r.subjectId,
        chapterId: r.chapterId,
        kind: r.kind as QuestionKind,
        language: r.language as QuestionLanguage,
        stem: r.stem,
        statements: (r.statements as string[] | null) ?? null,
        options: (r.options as string[] | null) ?? null,
        answer: r.answer,
        explanation: r.explanation,
        cqTemplate: (r.cqTemplate as CqTemplate | null) ?? null,
        parts,
        marks: questionMarks({ kind: r.kind as QuestionKind, parts }),
        picture: picture ? { id: picture.id, width: picture.width, height: picture.height } : null,
        difficulty: r.difficulty as QuestionDifficulty,
        tags: r.tags,
        createdBy: staffRef(names, r.createdById),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
        archivedAt: r.archivedAt?.toISOString() ?? null,
        version: r.version,
      };
    });
  }
}

/**
 * The list's filters as one WHERE (RLS keeps it to the institute; `subjectIds` to the caller's
 * subjects). `q` (case-insensitive, `%` and `_` literal) is looked for in the stem, the
 * explanation, the statements and options and the parts' text, with Bangla digits read as ASCII
 * on both sides (the schema gave `q` ASCII digits), so "2023" finds "২০২৩" (review of #161).
 */
function listWhere(query: ListQuery, subjectIds: string[] | null): Prisma.Sql {
  const conditions: Prisma.Sql[] = [];
  if (subjectIds) conditions.push(Prisma.sql`subject_id = ANY(${subjectIds}::uuid[])`);
  if (query.chapterId === 'none') conditions.push(Prisma.sql`chapter_id IS NULL`);
  else if (query.chapterId) conditions.push(Prisma.sql`chapter_id = ${query.chapterId}::uuid`);
  if (query.kind) conditions.push(Prisma.sql`kind = ${query.kind}::question_kind`);
  if (query.difficulty) {
    conditions.push(Prisma.sql`difficulty = ${query.difficulty}::question_difficulty`);
  }
  if (query.tag) conditions.push(Prisma.sql`${query.tag} = ANY(tags)`);
  if (query.archived === 'false') conditions.push(Prisma.sql`archived_at IS NULL`);
  if (query.archived === 'true') conditions.push(Prisma.sql`archived_at IS NOT NULL`);
  if (query.q) {
    const like = `%${likeLiteral(query.q)}%`;
    const matches = (text: Prisma.Sql) =>
      Prisma.sql`translate(${text}, '০১২৩৪৫৬৭৮৯', '0123456789') ILIKE ${like}`;
    // Each statement, option and part on its own as plain text: never the JSON around them, so
    // `[`, `"` or `\` match only text that holds them (review 2 of #161).
    conditions.push(Prisma.sql`(
      ${matches(Prisma.sql`stem`)}
      OR ${matches(Prisma.sql`explanation`)}
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(
          COALESCE(statements, '[]'::jsonb) || COALESCE(options, '[]'::jsonb)
        ) AS e(text)
        WHERE ${matches(Prisma.sql`e.text`)})
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(parts, '[]'::jsonb)) AS p(part)
        WHERE ${matches(Prisma.sql`p.part ->> 'text'`)})
    )`);
  }
  return conditions.length > 0
    ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`
    : Prisma.empty;
}

/**
 * A subject's chapter list fingerprinted (ids, names and order, in the list's order): what a PUT
 * must start from. Question counts are not in it (a new question changes no chapter).
 */
function chaptersVersion(chapters: { id: string; name: string; sortOrder: number }[]): string {
  const list = chapters.map((c) => [c.id, c.name, c.sortOrder]);
  return createHash('sha256').update(JSON.stringify(list)).digest('base64url');
}

/** The columns a create or an edit writes, by kind (the other kind's are null). */
function content(input: CreateQuestion | UpdateQuestion) {
  const common = {
    chapterId: input.chapterId,
    language: input.language,
    stem: input.stem,
    explanation: input.explanation,
    difficulty: input.difficulty,
    tags: input.tags,
  };
  return input.kind === 'MCQ'
    ? {
        ...common,
        statements: input.statements ?? Prisma.DbNull,
        options: input.options,
        answer: input.answer,
        cqTemplate: null,
        parts: Prisma.DbNull,
      }
    : {
        ...common,
        statements: Prisma.DbNull,
        options: Prisma.DbNull,
        answer: null,
        cqTemplate: input.cqTemplate,
        parts: input.parts,
      };
}

/** What the audit keeps of a question: never its text, only its length (as the diary's body). */
function summary(r: Row) {
  return {
    subjectId: r.subjectId,
    chapterId: r.chapterId,
    kind: r.kind,
    language: r.language,
    difficulty: r.difficulty,
    tags: r.tags,
    stemLength: r.stem.length,
    version: r.version,
  };
}

const EDITABLE = [
  'chapterId',
  'language',
  'stem',
  'statements',
  'options',
  'answer',
  'explanation',
  'cqTemplate',
  'parts',
  'difficulty',
  'tags',
] as const;

/** The fields an edit changed (by their JSON). */
function changedFields(before: Row, after: Row): string[] {
  return EDITABLE.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
}
