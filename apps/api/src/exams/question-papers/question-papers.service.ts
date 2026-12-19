import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  PAPER_SET_CODES,
  dateFromDb,
  mcqInSet,
  paperCheck,
  paperParts,
  paperSets,
  questionMarks,
  todayAt,
  type CqPart,
  type CqTemplate,
  type CreateQuestionPaper,
  type DrawQuestions,
  type DrawnQuestions,
  type ExamKind,
  type ExamStatus,
  type PaperCheck,
  type PaperExamSubject,
  type PaperQuestion,
  type PaperSetCode,
  type QuestionDifficulty,
  type QuestionKind,
  type QuestionLanguage,
  type QuestionPaperLanguage,
  type QuestionPaperList,
  type QuestionPaperOverview,
  type QuestionPaperPrint,
  type QuestionPaperStatus,
  type QuestionPaperSummary,
  type QuestionPaperView,
  type SaveQuestionPaperItems,
  type UpdateQuestionPaper,
} from '@jantrik/shared';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { Clock } from '../../common/clock.js';
import { RequestContext } from '../../common/request-context.js';
import { DocumentDataService } from '../../documents/document-data.service.js';
import { FILE_STORE, type FileStore } from '../../files/file-store.js';
import { staffNames, staffRef } from '../../staff/staff.module.js';
import { Db } from '../../tenancy/db.service.js';
import { ExamAccessService } from '../exam-access.service.js';
import { PaperBinAdapter } from './paper-bin.adapter.js';

/** The exam subject a paper hangs on, with what the checks and the screens need. */
const EXAM_SUBJECT = {
  id: true,
  examId: true,
  subjectId: true,
  examClass: {
    select: {
      exam: {
        select: {
          id: true,
          nameBn: true,
          nameEn: true,
          kind: true,
          startsOn: true,
          endsOn: true,
          status: true,
          academicYearId: true,
          academicYear: { select: { name: true } },
        },
      },
      classLevel: { select: { id: true, nameBn: true, nameEn: true } },
    },
  },
  subject: { select: { id: true, code: true, nameBn: true, nameEn: true } },
  components: {
    orderBy: { sortOrder: 'asc' },
    select: { key: true, kind: true, nameBn: true, nameEn: true, fullMarks: true },
  },
} as const satisfies Prisma.ExamSubjectSelect;

type ExamSubjectRaw = Prisma.ExamSubjectGetPayload<{ select: typeof EXAM_SUBJECT }>;
/** The exam subject with its exam and class at hand (through its exam class). */
type ExamSubjectRow = Omit<ExamSubjectRaw, 'examClass'> & ExamSubjectRaw['examClass'];

const PAPER = {
  id: true,
  examId: true,
  examSubjectId: true,
  subjectId: true,
  title: true,
  language: true,
  mcqMinutes: true,
  cqMinutes: true,
  instructions: true,
  cqAnswerCount: true,
  coveredParts: true,
  setCount: true,
  setSeed: true,
  seedMcqs: true,
  status: true,
  lockedAt: true,
  lockedById: true,
  createdById: true,
  updatedAt: true,
  version: true,
} as const satisfies Prisma.QuestionPaperSelect;

type PaperRow = Prisma.QuestionPaperGetPayload<{ select: typeof PAPER }>;

/** A question's columns a paper shows (the bank's, or the locked copy's). */
const QUESTION = {
  id: true,
  chapterId: true,
  kind: true,
  language: true,
  stem: true,
  statements: true,
  options: true,
  answer: true,
  cqTemplate: true,
  parts: true,
  difficulty: true,
  pictureFileId: true,
  archivedAt: true,
  version: true,
} as const satisfies Prisma.QuestionSelect;

type QuestionRow = Prisma.QuestionGetPayload<{ select: typeof QUESTION }>;

/** What a lock copies of each question into its item (P2-2.17): the print reads this. */
interface LockedContent {
  kind: QuestionKind;
  language: QuestionLanguage;
  chapterId: string | null;
  stem: string;
  statements: string[] | null;
  options: string[] | null;
  answer: number | null;
  cqTemplate: CqTemplate | null;
  parts: CqPart[] | null;
  difficulty: QuestionDifficulty;
  version: number;
}

const ITEM = {
  id: true,
  questionId: true,
  section: true,
  sortOrder: true,
  marks: true,
  content: true,
  question: { select: QUESTION },
} as const satisfies Prisma.QuestionPaperItemSelect;

type ItemRow = Prisma.QuestionPaperItemGetPayload<{ select: typeof ITEM }>;

interface Caller {
  userId: string;
  isAdmin: boolean;
}

/** A paper and what was checked to reach it. */
interface Loaded {
  caller: Caller;
  es: ExamSubjectRow;
  paper: PaperRow;
}

/**
 * Question papers (phase 2 item 2b, docs/exams.md → Question papers): built from the bank for an
 * exam subject by its teachers (P2-2.13), checked against the parts it covers (P2-2.14, P2-2.15),
 * locked by OWNER/ADMIN with its MCQ sets (P2-2.16, P2-2.17), unlocked only before the exam
 * (P2-2.18), printed only locked (P2-2.20). Staff only: the routes' roles refuse a guardian or a
 * student, and nothing else reads these tables. Every write and every print is audited
 * (`question_paper`, `question_paper_print`); a question's text is never in the audit.
 */
@Injectable()
export class QuestionPapersService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: ExamAccessService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly documentData: DocumentDataService,
    private readonly bin: PaperBinAdapter,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  // ─────────────────────────── Lists ───────────────────────────

  /**
   * GET /exams/papers: the exams in setup or open, each with its classes and the subjects the
   * caller builds papers for (OWNER/ADMIN every one; a teacher those they teach in a section of
   * the exam's year, P2-2.13), each with its papers.
   */
  async overview(): Promise<QuestionPaperOverview> {
    const tx = this.db.tx;
    const caller = await this.caller();
    const taught = caller.isAdmin ? null : await this.taught(caller.userId);
    if (taught && taught.size === 0) return { exams: [] };
    const exams = await tx.exam.findMany({
      where: { status: { in: ['SETUP', 'OPEN'] } },
      orderBy: [{ startsOn: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        nameBn: true,
        nameEn: true,
        kind: true,
        startsOn: true,
        endsOn: true,
        status: true,
        academicYearId: true,
        classes: {
          select: {
            classLevel: { select: { id: true, nameBn: true, nameEn: true, sortOrder: true } },
            subjects: {
              orderBy: { sortOrder: 'asc' },
              select: {
                id: true,
                subject: { select: { id: true, code: true, nameBn: true, nameEn: true } },
                components: {
                  orderBy: { sortOrder: 'asc' },
                  select: { key: true, kind: true, nameBn: true, nameEn: true, fullMarks: true },
                },
                questionPapers: {
                  orderBy: { createdAt: 'asc' },
                  select: { id: true, title: true, status: true, lockedAt: true },
                },
              },
            },
          },
        },
      },
    });
    return {
      exams: exams.flatMap((e) => {
        const classes = e.classes
          .sort((a, b) => a.classLevel.sortOrder - b.classLevel.sortOrder)
          .map((c) => ({
            id: c.classLevel.id,
            nameBn: c.classLevel.nameBn,
            nameEn: c.classLevel.nameEn,
            subjects: c.subjects
              .filter((s) => !taught || taught.has(`${e.academicYearId}:${s.subject.id}`))
              .map((s) => ({
                examSubjectId: s.id,
                subject: s.subject,
                parts: paperParts(s.components),
                papers: s.questionPapers.map((p) => ({
                  id: p.id,
                  title: p.title,
                  status: p.status as QuestionPaperStatus,
                  lockedAt: p.lockedAt?.toISOString() ?? null,
                })),
              })),
          }))
          .filter((c) => c.subjects.length > 0);
        if (classes.length === 0) return [];
        return [
          {
            id: e.id,
            nameBn: e.nameBn,
            nameEn: e.nameEn,
            kind: e.kind as ExamKind,
            startsOn: dateFromDb(e.startsOn),
            endsOn: dateFromDb(e.endsOn),
            status: e.status as ExamStatus,
            classes,
          },
        ];
      }),
    };
  }

  /** GET /exams/:id/subjects/:examSubjectId/papers. */
  async list(examId: string, examSubjectId: string): Promise<QuestionPaperList> {
    const caller = await this.caller();
    const es = await this.examSubject(examId, examSubjectId, caller);
    const rows = await this.db.tx.questionPaper.findMany({
      where: { examSubjectId },
      orderBy: { createdAt: 'asc' },
      select: PAPER,
    });
    const counts = await this.db.tx.questionPaperItem.groupBy({
      by: ['paperId', 'section'],
      where: { paperId: { in: rows.map((r) => r.id) } },
      _count: { _all: true },
    });
    const names = await this.names(rows);
    return {
      examSubject: examSubjectView(es),
      papers: rows.map((r) =>
        summary(r, names, (section) => {
          const c = counts.find((x) => x.paperId === r.id && x.section === section);
          return c?._count._all ?? 0;
        }),
      ),
      canCreate: es.exam.status !== 'ARCHIVED' && paperParts(es.components).length > 0,
    };
  }

  // ─────────────────────────── A paper ───────────────────────────

  /** POST …/papers: a draft covering the parts asked for (default: all a paper can cover). */
  async create(
    examId: string,
    examSubjectId: string,
    input: CreateQuestionPaper,
  ): Promise<QuestionPaperView> {
    const caller = await this.caller();
    const es = await this.examSubject(examId, examSubjectId, caller);
    assertNotArchived(es);
    const coveredParts = input.coveredParts ?? paperParts(es.components).map((p) => p.key);
    if (coveredParts.length === 0) {
      throw apiError(422, 'NO_PAPER_PARTS', 'The subject has no MCQ, CQ or written part yet');
    }
    assertParts(es, coveredParts);
    const row = await this.db.tx.questionPaper.create({
      data: {
        tenantId: this.context.requireTenantId(),
        examId,
        examSubjectId,
        subjectId: es.subjectId,
        ...details(input),
        coveredParts,
        createdById: caller.userId,
        updatedById: caller.userId,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'question_paper',
      entityId: row.id,
      action: 'CREATE',
      newValues: { examSubjectId, ...details(input), coveredParts },
    });
    return this.get(examId, examSubjectId, row.id);
  }

  async get(examId: string, examSubjectId: string, paperId: string): Promise<QuestionPaperView> {
    return this.view(await this.load(examId, examSubjectId, paperId));
  }

  /** PATCH …/papers/:paperId: the details, from `version` (409 STALE); a draft only. */
  async update(
    examId: string,
    examSubjectId: string,
    paperId: string,
    input: UpdateQuestionPaper,
  ): Promise<QuestionPaperView> {
    const loaded = await this.load(examId, examSubjectId, paperId, { forUpdate: true });
    assertEditable(loaded, input.version);
    assertParts(loaded.es, input.coveredParts);
    const before = loaded.paper;
    await this.db.tx.questionPaper.update({
      where: { id: paperId },
      data: {
        ...details(input),
        coveredParts: input.coveredParts,
        updatedById: loaded.caller.userId,
        version: { increment: 1 },
      },
    });
    const old = { ...details(before), coveredParts: before.coveredParts };
    const now = { ...details(input), coveredParts: input.coveredParts };
    await this.audit.record({
      entity: 'question_paper',
      entityId: paperId,
      action: 'UPDATE',
      oldValues: old,
      newValues: {
        ...now,
        version: before.version + 1,
        changed: (Object.keys(now) as (keyof typeof now)[]).filter(
          (k) => JSON.stringify(old[k]) !== JSON.stringify(now[k]),
        ),
      },
    });
    return this.get(examId, examSubjectId, paperId);
  }

  /**
   * PUT …/papers/:paperId/items: the whole list in paper order (MCQs first, each section in the
   * order sent), from `version` (409 STALE). Each question is of the paper's subject (422
   * WRONG_SUBJECT); an archived one only if the paper had it already (422 ARCHIVED_QUESTION).
   */
  async saveItems(
    examId: string,
    examSubjectId: string,
    paperId: string,
    input: SaveQuestionPaperItems,
  ): Promise<QuestionPaperView> {
    const tx = this.db.tx;
    const loaded = await this.load(examId, examSubjectId, paperId, { forUpdate: true });
    assertEditable(loaded, input.version);
    const ids = input.items.map((i) => i.questionId);
    const questions = await tx.question.findMany({
      where: { id: { in: ids } },
      select: { id: true, subjectId: true, kind: true, archivedAt: true },
    });
    const byId = new Map(questions.map((q) => [q.id, q]));
    const before = await tx.questionPaperItem.findMany({
      where: { paperId },
      select: { questionId: true },
    });
    const had = new Set(before.map((i) => i.questionId));
    for (const id of ids) {
      const q = byId.get(id);
      if (!q) throw apiError(404, 'NOT_FOUND', 'Question not found', { questionId: id });
      if (q.subjectId !== loaded.es.subjectId) {
        throw apiError(422, 'WRONG_SUBJECT', 'A question is not of this subject', {
          questionId: id,
        });
      }
      if (q.archivedAt && !had.has(id)) {
        throw apiError(422, 'ARCHIVED_QUESTION', 'An archived question cannot be added', {
          questionId: id,
        });
      }
    }
    const ordered = [
      ...input.items.filter((i) => byId.get(i.questionId)!.kind === 'MCQ'),
      ...input.items.filter((i) => byId.get(i.questionId)!.kind === 'CQ'),
    ];
    await tx.questionPaperItem.deleteMany({ where: { paperId } });
    if (ordered.length > 0) {
      await tx.questionPaperItem.createMany({
        data: ordered.map((i, sortOrder) => ({
          tenantId: this.context.requireTenantId(),
          paperId,
          subjectId: loaded.es.subjectId,
          questionId: i.questionId,
          section: byId.get(i.questionId)!.kind,
          sortOrder,
          marks: i.marks,
        })),
      });
    }
    await tx.questionPaper.update({
      where: { id: paperId },
      data: { updatedById: loaded.caller.userId, version: { increment: 1 } },
    });
    const now = new Set(ids);
    await this.audit.record({
      entity: 'question_paper',
      entityId: paperId,
      action: 'UPDATE',
      newValues: {
        items: ordered.length,
        mcq: ordered.filter((i) => byId.get(i.questionId)!.kind === 'MCQ').length,
        cq: ordered.filter((i) => byId.get(i.questionId)!.kind === 'CQ').length,
        added: ids.filter((id) => !had.has(id)),
        removed: [...had].filter((id) => !now.has(id)),
        version: loaded.paper.version + 1,
      },
    });
    return this.get(examId, examSubjectId, paperId);
  }

  /**
   * DELETE …/papers/:paperId: a draft only (P2-2.21); its items go with it. Kept in the recycle
   * bin first, in this transaction (phase 2 item 7a): OWNER/ADMIN may restore it for 30 days.
   */
  async remove(examId: string, examSubjectId: string, paperId: string): Promise<void> {
    const loaded = await this.load(examId, examSubjectId, paperId, { forUpdate: true });
    assertEditable(loaded, loaded.paper.version);
    const items = await this.db.tx.questionPaperItem.count({ where: { paperId } });
    const binItemId = await this.bin.keep(paperId);
    await this.db.tx.questionPaper.delete({ where: { id: paperId } });
    await this.audit.record({
      entity: 'question_paper',
      entityId: paperId,
      action: 'DELETE',
      oldValues: { examSubjectId, title: loaded.paper.title, items },
      newValues: { binItemId },
    });
  }

  /**
   * POST …/papers/:paperId/draw: `count` questions of a kind at random from the chapters asked for
   * (none: all), never archived ones nor those excluded. Reads only.
   */
  async draw(
    examId: string,
    examSubjectId: string,
    paperId: string,
    input: DrawQuestions,
  ): Promise<DrawnQuestions> {
    const loaded = await this.load(examId, examSubjectId, paperId);
    const conditions: Prisma.Sql[] = [
      Prisma.sql`subject_id = ${loaded.es.subjectId}::uuid`,
      Prisma.sql`kind = ${input.kind}::question_kind`,
      Prisma.sql`archived_at IS NULL`,
    ];
    if (input.exclude.length > 0) {
      conditions.push(Prisma.sql`id <> ALL(${input.exclude}::uuid[])`);
    }
    if (input.chapterIds.length > 0) {
      const ids = input.chapterIds.filter((c) => c !== 'none');
      const none = input.chapterIds.includes('none');
      conditions.push(
        Prisma.sql`(chapter_id = ANY(${ids}::uuid[])${none ? Prisma.sql` OR chapter_id IS NULL` : Prisma.empty})`,
      );
    }
    const where = Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`;
    const tx = this.db.tx;
    // One query at a time: the request's transaction holds a single connection.
    const drawn = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM questions ${where} ORDER BY random() LIMIT ${input.count}`;
    const counted = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM questions ${where}`;
    const rows = await tx.question.findMany({
      where: { id: { in: drawn.map((d) => d.id) } },
      select: QUESTION,
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
      questions: await this.questionViews(drawn.flatMap((d) => byId.get(d.id) ?? [])),
      available: counted[0]?.n ?? 0,
    };
  }

  // ─────────────────────────── Lock and unlock ───────────────────────────

  /**
   * POST …/papers/:paperId/lock (OWNER/ADMIN, P2-2.17): a draft that fits its parts, from the
   * version and questions the head reviewed (409 STALE), no other locked paper covering one of
   * its parts (409 PART_TAKEN). Copies each question into its item and makes the sets: from the
   * paper's last seed when its MCQs are the ones that seed was drawn for (P2-2.18: a re-lock after
   * an unlock that changed no MCQ keeps every set, so printed copies keep their key), else, or
   * when the head asks for new sets (`newSets`, after a leak), from a new one. The seed is kept on
   * the paper and audited.
   */
  async lock(
    examId: string,
    examSubjectId: string,
    paperId: string,
    input: { version: number; questionsVersion: string; newSets: boolean },
  ): Promise<QuestionPaperView> {
    const tx = this.db.tx;
    await this.lockExamSubject(examSubjectId);
    // The exam's setup changes parts holding its row FOR UPDATE: none changes under this lock, and
    // once it is in, the setup sees the paper locked (409 PAPER_LOCKED).
    await tx.$queryRaw`SELECT id FROM exams WHERE id = ${examId}::uuid FOR SHARE`;
    const loaded = await this.load(examId, examSubjectId, paperId, { forUpdate: true });
    assertAdmin(loaded.caller);
    assertEditable(loaded, input.version);
    // The questions stay as they are until their copies are in; one edited or given another picture
    // since the head looked is 409 STALE (`questionsVersion` reads both).
    await tx.$queryRaw`
      SELECT q.id FROM questions q JOIN question_paper_items i ON i.question_id = q.id
      WHERE i.paper_id = ${paperId}::uuid FOR SHARE OF q`;
    const items = await this.items(paperId);
    if (questionsVersion(items) !== input.questionsVersion) {
      throw apiError(409, 'STALE', 'A question of the paper was changed meanwhile');
    }
    const check = this.check(loaded, items);
    if (!check.ready) {
      throw apiError(422, 'PAPER_NOT_READY', 'The paper does not fit its parts yet', { check });
    }
    const taken = await tx.questionPaper.findFirst({
      where: {
        examSubjectId,
        status: 'LOCKED',
        id: { not: paperId },
        coveredParts: { hasSome: loaded.paper.coveredParts },
      },
      select: { id: true, title: true },
    });
    if (taken) {
      throw apiError(409, 'PART_TAKEN', 'Another locked paper covers one of these parts', {
        paperId: taken.id,
        title: taken.title,
      });
    }
    for (const item of items) {
      await tx.questionPaperItem.update({
        where: { id: item.id },
        data: { content: lockedContent(item.question) as unknown as Prisma.InputJsonObject },
      });
    }
    const mcqItems = items.filter((i) => i.section === 'MCQ');
    const mcqs = mcqItems.map((i) => ({ id: i.id, answer: i.question.answer ?? 0 }));
    // The shuffle reads only the seed and the MCQs' places: the same questions in the same order
    // under the same seed make the same sets (and keys) again.
    const seedMcqs = mcqList(mcqItems.map((i) => i.questionId));
    const seedReused = !input.newSets && keepsSets(loaded.paper, seedMcqs);
    const seed = seedReused ? loaded.paper.setSeed! : randomUUID();
    const sets = paperSets(mcqs, loaded.paper.setCount, seed);
    await tx.questionPaperSet.createMany({
      data: sets.map((s) => ({
        tenantId: this.context.requireTenantId(),
        paperId,
        setCode: s.setCode,
        seed: s.seed,
        itemOrder: s.order,
        optionOrders: s.optionOrders,
        answers: s.answers,
      })),
    });
    await tx.questionPaper.update({
      where: { id: paperId },
      data: {
        status: 'LOCKED',
        lockedAt: this.clock.now(),
        lockedById: loaded.caller.userId,
        setSeed: seed,
        seedMcqs,
        updatedById: loaded.caller.userId,
        version: { increment: 1 },
      },
    });
    await this.audit.record({
      entity: 'question_paper',
      entityId: paperId,
      action: 'UPDATE',
      oldValues: { status: 'DRAFT', version: loaded.paper.version, seed: loaded.paper.setSeed },
      newValues: {
        status: 'LOCKED',
        version: loaded.paper.version + 1,
        sets: sets.map((s) => s.setCode),
        mcq: check.mcq.count,
        cq: check.cq.count,
        seed,
        seedReused,
        newSets: input.newSets,
      },
    });
    return this.get(examId, examSubjectId, paperId);
  }

  /**
   * POST …/papers/:paperId/unlock (OWNER/ADMIN, P2-2.18): only before the exam's first day in the
   * institute's calendar (409 EXAM_STARTED), with a reason (audited). The sets and the copies go;
   * the paper is a draft again. Its seed stays, for a re-lock of the same MCQs.
   */
  async unlock(
    examId: string,
    examSubjectId: string,
    paperId: string,
    reason: string,
  ): Promise<QuestionPaperView> {
    const tx = this.db.tx;
    const loaded = await this.load(examId, examSubjectId, paperId, { forUpdate: true });
    assertAdmin(loaded.caller);
    if (loaded.paper.status !== 'LOCKED') {
      throw apiError(409, 'NOT_LOCKED', 'The paper is not locked');
    }
    assertNotArchived(loaded.es);
    if ((await this.today()) >= dateFromDb(loaded.es.exam.startsOn)) {
      throw apiError(409, 'EXAM_STARTED', 'A paper is unlocked only before the exam starts', {
        startsOn: dateFromDb(loaded.es.exam.startsOn),
      });
    }
    await tx.questionPaperSet.deleteMany({ where: { paperId } });
    await tx.questionPaperItem.updateMany({
      where: { paperId },
      data: { content: Prisma.DbNull },
    });
    await tx.questionPaper.update({
      where: { id: paperId },
      data: {
        status: 'DRAFT',
        lockedAt: null,
        lockedById: null,
        updatedById: loaded.caller.userId,
        version: { increment: 1 },
      },
    });
    await this.audit.record({
      entity: 'question_paper',
      entityId: paperId,
      action: 'UPDATE',
      oldValues: {
        status: 'LOCKED',
        lockedAt: loaded.paper.lockedAt?.toISOString() ?? null,
        lockedById: loaded.paper.lockedById,
        version: loaded.paper.version,
      },
      newValues: { status: 'DRAFT', reason, version: loaded.paper.version + 1 },
    });
    return this.get(examId, examSubjectId, paperId);
  }

  // ─────────────────────────── Print ───────────────────────────

  /**
   * GET …/papers/:paperId/print?set= (P2-2.20): a locked paper as the set prints, from the copies
   * the lock made; each opening audited (who, which set, when). The paper is read FOR SHARE (an
   * unlock waits for it); one that no longer fits its exam subject's parts does not print (409
   * PARTS_CHANGED: unlock, fix and lock again).
   */
  async print(
    examId: string,
    examSubjectId: string,
    paperId: string,
    setCode: PaperSetCode,
  ): Promise<QuestionPaperPrint> {
    const tx = this.db.tx;
    const loaded = await this.load(examId, examSubjectId, paperId, { forShare: true });
    const { paper, es } = loaded;
    if (paper.status !== 'LOCKED' || !paper.lockedAt) {
      throw apiError(409, 'NOT_LOCKED', 'Only a locked paper prints');
    }
    const items = await this.items(paperId);
    const check = this.check(loaded, items);
    if (!check.ready) {
      throw apiError(409, 'PARTS_CHANGED', 'The paper no longer fits its subject’s parts', {
        check,
      });
    }
    const sets = await tx.questionPaperSet.findMany({
      where: { paperId },
      select: { setCode: true, itemOrder: true, optionOrders: true, answers: true },
    });
    const set = sets.find((s) => s.setCode === setCode);
    if (!set) throw apiError(404, 'NO_SUCH_SET', 'The paper has no such set', { setCode });
    const byId = new Map(items.map((i) => [i.id, i]));
    const pictures = await this.pictures(items.map((i) => i.question));
    const order = set.itemOrder as string[];
    const optionOrders = set.optionOrders as number[][];
    const answers = set.answers as number[];
    const mcq = order.map((itemId, i) => {
      const item = byId.get(itemId)!;
      const c = item.content as unknown as LockedContent;
      const printed = mcqInSet(
        { options: c.options ?? [], answer: c.answer ?? 0, statements: c.statements },
        optionOrders[i]!,
      );
      return {
        number: i + 1,
        language: c.language,
        stem: c.stem,
        statements: c.statements,
        options: printed.options,
        marks: item.marks,
        picture: pictures.get(item.question.id) ?? null,
        itemId,
      };
    });
    const cq = items
      .filter((i) => i.section === 'CQ')
      .map((item, i) => {
        const c = item.content as unknown as LockedContent;
        return {
          number: i + 1,
          language: c.language,
          stem: c.stem,
          parts: c.parts ?? [],
          marks: item.marks,
          picture: pictures.get(item.question.id) ?? null,
          itemId: item.id,
        };
      });
    const common = await this.documentData.commonFor(false);
    await this.audit.record({
      entity: 'question_paper_print',
      entityId: paperId,
      action: 'CREATE',
      newValues: { setCode, version: paper.version, examSubjectId },
    });
    return {
      paperId,
      title: paper.title,
      language: paper.language as QuestionPaperLanguage,
      setCode,
      sets: PAPER_SET_CODES.filter((code) => sets.some((s) => s.setCode === code)),
      version: paper.version,
      lockedAt: paper.lockedAt.toISOString(),
      institute: {
        nameBn: common.institute.nameBn,
        nameEn: common.institute.nameEn,
        addressBn: common.institute.addressBn,
        addressEn: common.institute.addressEn,
        eiin: common.institute.eiin,
        logoFileId: common.images.logo?.fileId ?? null,
      },
      exam: {
        nameBn: es.exam.nameBn,
        nameEn: es.exam.nameEn,
        academicYear: es.exam.academicYear.name,
      },
      classLevel: { nameBn: es.classLevel.nameBn, nameEn: es.classLevel.nameEn },
      subject: { code: es.subject.code, nameBn: es.subject.nameBn, nameEn: es.subject.nameEn },
      mcq: { minutes: paper.mcqMinutes, fullMarks: check.mcq.target, questions: mcq },
      cq: {
        minutes: paper.cqMinutes,
        fullMarks: check.cq.target,
        answerCount: check.cq.answerCount,
        questions: cq,
      },
      instructions: paper.instructions,
      key: mcq.map((q, i) => ({ number: q.number, answer: answers[i]!, language: q.language })),
    };
  }

  /** GET …/items/:itemId/picture: the item's question's picture (null: none). */
  async pictureFileId(
    examId: string,
    examSubjectId: string,
    paperId: string,
    itemId: string,
  ): Promise<string | null> {
    await this.load(examId, examSubjectId, paperId);
    const item = await this.db.tx.questionPaperItem.findFirst({
      where: { id: itemId, paperId },
      select: { question: { select: { pictureFileId: true } } },
    });
    if (!item) throw apiError(404, 'NOT_FOUND', 'Item not found');
    return item.question.pictureFileId;
  }

  // ─────────────────────────── Helpers ───────────────────────────

  private async caller(): Promise<Caller> {
    const c = await this.access.caller();
    return { userId: c.userId, isAdmin: c.isAdmin };
  }

  /** "<year>:<subject>" for each subject the teacher teaches in an active section of a year. */
  private async taught(userId: string): Promise<Set<string>> {
    const rows = await this.db.tx.sectionSubjectTeacher.findMany({
      where: { userId, section: { isActive: true } },
      select: { subjectId: true, section: { select: { academicYearId: true } } },
    });
    return new Set(rows.map((r) => `${r.section.academicYearId}:${r.subjectId}`));
  }

  /**
   * The exam subject (404 unless of this exam and institute), if the caller builds its papers: an
   * OWNER/ADMIN, or a teacher of its subject in a section of the exam's year (403 NOT_ASSIGNED).
   */
  private async examSubject(
    examId: string,
    examSubjectId: string,
    caller: Caller,
  ): Promise<ExamSubjectRow> {
    const raw = await this.db.tx.examSubject.findFirst({
      where: { id: examSubjectId, examId },
      select: EXAM_SUBJECT,
    });
    if (!raw) throw apiError(404, 'NOT_FOUND', 'Exam subject not found');
    const { examClass, ...rest } = raw;
    const es: ExamSubjectRow = { ...rest, ...examClass };
    if (!caller.isAdmin) {
      const teaches = await this.db.tx.sectionSubjectTeacher.count({
        where: {
          userId: caller.userId,
          subjectId: es.subjectId,
          section: { isActive: true, academicYearId: es.exam.academicYearId },
        },
      });
      if (teaches === 0) throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this subject');
    }
    return es;
  }

  /** The paper of this exam subject (404), the row locked for a write (or a print). */
  private async load(
    examId: string,
    examSubjectId: string,
    paperId: string,
    opts: { forUpdate?: boolean; forShare?: boolean } = {},
  ): Promise<Loaded> {
    const caller = await this.caller();
    const es = await this.examSubject(examId, examSubjectId, caller);
    if (opts.forUpdate) {
      await this.db.tx.$queryRaw`
        SELECT id FROM question_papers WHERE id = ${paperId}::uuid FOR UPDATE`;
    } else if (opts.forShare) {
      await this.db.tx.$queryRaw`
        SELECT id FROM question_papers WHERE id = ${paperId}::uuid FOR SHARE`;
    }
    const paper = await this.db.tx.questionPaper.findFirst({
      where: { id: paperId, examSubjectId },
      select: PAPER,
    });
    if (!paper) throw apiError(404, 'NOT_FOUND', 'Paper not found');
    return { caller, es, paper };
  }

  /** One lock at a time per exam subject: two heads never lock papers of one part together. */
  private async lockExamSubject(examSubjectId: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`question-papers:${this.context.requireTenantId()}:${examSubjectId}`}, 0))`;
  }

  private items(paperId: string): Promise<ItemRow[]> {
    return this.db.tx.questionPaperItem.findMany({
      where: { paperId },
      orderBy: { sortOrder: 'asc' },
      select: ITEM,
    });
  }

  /** The marks check; a CQ's parts are the lock's copy's, else the bank's. */
  private check(loaded: Loaded, items: ItemRow[]): PaperCheck {
    return paperCheck({
      parts: loaded.es.components,
      covered: loaded.paper.coveredParts,
      items: items.map((i) => {
        const section = i.section as QuestionKind;
        const parts = i.content
          ? (i.content as unknown as LockedContent).parts
          : (i.question.parts as CqPart[] | null);
        return {
          section,
          marks: i.marks,
          partsMarks: section === 'CQ' ? questionMarks({ kind: 'CQ', parts }) : null,
        };
      }),
      cqAnswerCount: loaded.paper.cqAnswerCount,
    });
  }

  private async today() {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return todayAt(t.timezone, this.clock.now());
  }

  private names(rows: { createdById: string; lockedById: string | null }[]) {
    return staffNames(this.db.tx, [
      ...new Set(rows.flatMap((r) => [r.createdById, ...(r.lockedById ? [r.lockedById] : [])])),
    ]);
  }

  /** Each question's current picture, by question id. */
  private async pictures(
    questions: { id: string; pictureFileId: string | null }[],
  ): Promise<Map<string, { id: string; width: number; height: number }>> {
    const ids = questions.flatMap((q) => (q.pictureFileId ? [q.pictureFileId] : []));
    if (ids.length === 0) return new Map();
    const metas = new Map((await this.files.metaMany(ids)).map((m) => [m.id, m]));
    return new Map(
      questions.flatMap((q) => {
        const m = q.pictureFileId ? metas.get(q.pictureFileId) : undefined;
        return m ? [[q.id, { id: m.id, width: m.width, height: m.height }] as const] : [];
      }),
    );
  }

  private async questionViews(rows: QuestionRow[]): Promise<PaperQuestion[]> {
    const pictures = await this.pictures(rows);
    return rows.map((r) => paperQuestion(r, null, pictures.get(r.id) ?? null));
  }

  private async view(loaded: Loaded): Promise<QuestionPaperView> {
    const { paper, es, caller } = loaded;
    const items = await this.items(paper.id);
    const names = await this.names([paper]);
    const pictures = await this.pictures(items.map((i) => i.question));
    const sets = await this.db.tx.questionPaperSet.findMany({
      where: { paperId: paper.id },
      select: { setCode: true },
    });
    const today = await this.today();
    const check = this.check(loaded, items);
    const draft = paper.status === 'DRAFT';
    const open = es.exam.status !== 'ARCHIVED';
    const count = (section: QuestionKind) => items.filter((i) => i.section === section).length;
    return {
      ...summary(paper, names, count),
      language: paper.language as QuestionPaperLanguage,
      mcqMinutes: paper.mcqMinutes,
      cqMinutes: paper.cqMinutes,
      instructions: paper.instructions,
      cqAnswerCount: paper.cqAnswerCount,
      setCount: paper.setCount,
      examSubject: examSubjectView(es),
      items: items.map((i) => ({
        id: i.id,
        section: i.section as QuestionKind,
        marks: i.marks,
        question: paperQuestion(
          i.question,
          (i.content as LockedContent | null) ?? null,
          pictures.get(i.question.id) ?? null,
          // Once locked, the view shows no key: sets খ–ঘ's come only from the audited print (set
          // ক's is the builder's order, which the subject's teachers know by design; P2-2.20).
          { answer: draft },
        ),
      })),
      check,
      sets: PAPER_SET_CODES.filter((code) => sets.some((s) => s.setCode === code)),
      questionsVersion: questionsVersion(items),
      keepsSets:
        draft &&
        keepsSets(
          paper,
          mcqList(items.filter((i) => i.section === 'MCQ').map((i) => i.questionId)),
        ),
      can: {
        edit: draft && open,
        lock: draft && open && caller.isAdmin && check.ready,
        unlock: !draft && open && caller.isAdmin && today < dateFromDb(es.exam.startsOn),
        print: !draft && check.ready,
        delete: draft && open,
      },
    };
  }
}

function examSubjectView(es: ExamSubjectRow): PaperExamSubject {
  return {
    id: es.id,
    exam: {
      id: es.exam.id,
      nameBn: es.exam.nameBn,
      nameEn: es.exam.nameEn,
      kind: es.exam.kind as ExamKind,
      startsOn: dateFromDb(es.exam.startsOn),
      endsOn: dateFromDb(es.exam.endsOn),
      status: es.exam.status as ExamStatus,
    },
    classLevel: es.classLevel,
    subject: es.subject,
    parts: paperParts(es.components),
  };
}

function summary(
  r: PaperRow,
  names: Map<string, { name: string; nameBn: string | null }>,
  count: (section: QuestionKind) => number,
): QuestionPaperSummary {
  return {
    id: r.id,
    examId: r.examId,
    examSubjectId: r.examSubjectId,
    title: r.title,
    status: r.status as QuestionPaperStatus,
    coveredParts: r.coveredParts,
    mcqCount: count('MCQ'),
    cqCount: count('CQ'),
    lockedAt: r.lockedAt?.toISOString() ?? null,
    lockedBy: r.lockedById ? staffRef(names, r.lockedById) : null,
    createdBy: staffRef(names, r.createdById),
    updatedAt: r.updatedAt.toISOString(),
    version: r.version,
  };
}

/** A question as a paper shows it: the copy a lock made, else the bank's; the answer if asked. */
function paperQuestion(
  q: QuestionRow,
  locked: LockedContent | null,
  picture: PaperQuestion['picture'],
  show: { answer: boolean } = { answer: true },
): PaperQuestion {
  const c: LockedContent = locked ?? lockedContent(q);
  return {
    id: q.id,
    chapterId: c.chapterId,
    kind: c.kind,
    language: c.language,
    stem: c.stem,
    statements: c.statements,
    options: c.options,
    answer: show.answer ? c.answer : null,
    cqTemplate: c.cqTemplate,
    parts: c.parts,
    marks: questionMarks({ kind: c.kind, parts: c.parts }),
    difficulty: c.difficulty,
    picture,
    archived: q.archivedAt !== null,
    version: c.version,
  };
}

function lockedContent(q: QuestionRow): LockedContent {
  return {
    kind: q.kind as QuestionKind,
    language: q.language as QuestionLanguage,
    chapterId: q.chapterId,
    stem: q.stem,
    statements: (q.statements as string[] | null) ?? null,
    options: (q.options as string[] | null) ?? null,
    answer: q.answer,
    cqTemplate: (q.cqTemplate as CqTemplate | null) ?? null,
    parts: (q.parts as CqPart[] | null) ?? null,
    difficulty: q.difficulty as QuestionDifficulty,
    version: q.version,
  };
}

/** What a seed was drawn for: the MCQs' question ids in paper order, digested. */
function mcqList(questionIds: string[]): string {
  return createHash('sha256').update(JSON.stringify(questionIds)).digest('base64url');
}

/** A lock now would make the last lock's sets again: its seed was drawn for these MCQs. */
function keepsSets(paper: PaperRow, mcqs: string): boolean {
  return paper.setSeed !== null && paper.seedMcqs === mcqs;
}

/**
 * The paper's questions as the caller saw them (ids, versions, marks and pictures in order),
 * fingerprinted. The picture is in it as a picture change does not raise a question's version.
 */
function questionsVersion(items: ItemRow[]): string {
  const list = items.map((i) => [
    i.questionId,
    i.question.version,
    i.marks,
    i.question.pictureFileId,
  ]);
  return createHash('sha256').update(JSON.stringify(list)).digest('base64url');
}

/** The columns a create or a details' edit writes. */
function details(input: {
  title: string;
  language: string;
  mcqMinutes: number | null;
  cqMinutes: number | null;
  instructions: string | null;
  cqAnswerCount: number | null;
  setCount: number;
}) {
  return {
    title: input.title,
    language: input.language,
    mcqMinutes: input.mcqMinutes,
    cqMinutes: input.cqMinutes,
    instructions: input.instructions,
    cqAnswerCount: input.cqAnswerCount,
    setCount: input.setCount,
  };
}

function assertNotArchived(es: ExamSubjectRow): void {
  if (es.exam.status === 'ARCHIVED') throw apiError(409, 'ARCHIVED', 'The exam is archived');
}

/** A draft of an exam not archived, at the version the caller started from. */
function assertEditable(loaded: Loaded, version: number): void {
  assertNotArchived(loaded.es);
  if (loaded.paper.status === 'LOCKED') {
    throw apiError(409, 'PAPER_LOCKED', 'A locked paper is not changed; unlock it first');
  }
  if (loaded.paper.version !== version) {
    throw apiError(409, 'STALE', 'Someone saved this paper meanwhile', {
      version: loaded.paper.version,
    });
  }
}

function assertAdmin(caller: Caller): void {
  if (!caller.isAdmin) {
    throw apiError(403, 'FORBIDDEN', 'Only the owner or an admin locks and unlocks a paper');
  }
}

/** Every covered part is one of the exam subject's that a paper can cover (422 UNKNOWN_PART). */
function assertParts(es: ExamSubjectRow, keys: readonly string[]): void {
  const allowed = new Set(paperParts(es.components).map((p) => p.key));
  const unknown = keys.find((k) => !allowed.has(k));
  if (unknown !== undefined) {
    throw apiError(
      422,
      'UNKNOWN_PART',
      'A part is not one of the subject’s MCQ, CQ or written parts',
      {
        key: unknown,
      },
    );
  }
}
