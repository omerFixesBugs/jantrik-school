import { Injectable, InternalServerErrorException, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  RECYCLE_BIN_PREVIEW_QUESTIONS,
  paperParts,
  recycleBinLabel,
  type RecycleBinPreviewBody,
} from '@jantrik/shared';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import {
  parentGone,
  restoreTable,
  restoreTaken,
  snapshotTable,
} from '../../recycle-bin/bin-rows.js';
import {
  RecycleBinRegistry,
  type BinCaller,
  type LoadedBinItem,
  type RecycleBinAdapter,
} from '../../recycle-bin/recycle-bin.registry.js';
import { RecycleBinService } from '../../recycle-bin/recycle-bin.service.js';
import { Db } from '../../tenancy/db.service.js';
import { taughtSubjectIds } from '../question-bank/question-teachers.js';
import { teachesSubjectInYear } from './paper-teachers.js';

/** A `question_papers` row as `to_jsonb` keeps it (the columns a restore checks). */
interface PaperSnapshotRow {
  id: string;
  exam_id: string;
  exam_subject_id: string;
  subject_id: string;
  title: string;
  instructions: string | null;
  covered_parts: string[];
  status: string;
}

interface ItemSnapshotRow {
  question_id: string;
  section: 'MCQ' | 'CQ';
  sort_order: number;
  marks: number;
}

/**
 * The question papers' kind of the recycle bin (phase 2 item 7a, P2-7a.1): a deleted draft paper
 * with its items (and its sets, none for a draft) kept 30 days; restored as a DRAFT under the
 * checks of making a new one in its exam subject (P2-2.21, P2-7a.3).
 */
@Injectable()
export class PaperBinAdapter implements RecycleBinAdapter, OnModuleInit {
  readonly kind = 'QUESTION_PAPER' as const;

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly registry: RecycleBinRegistry,
    private readonly bin: RecycleBinService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /** Keeps the paper (its row locked by the caller) and its items in the bin; the item's id. */
  async keep(paperId: string): Promise<string> {
    const tx = this.db.tx;
    const paper = await tx.questionPaper.findUniqueOrThrow({
      where: { id: paperId },
      select: {
        title: true,
        examId: true,
        examSubjectId: true,
        examSubject: {
          select: {
            subject: { select: { nameBn: true, nameEn: true } },
            examClass: {
              select: {
                exam: { select: { nameBn: true, nameEn: true } },
                classLevel: { select: { nameBn: true, nameEn: true } },
              },
            },
          },
        },
      },
    });
    const of = Prisma.sql`paper_id = ${paperId}::uuid`;
    const tables = [
      await snapshotTable(tx, 'question_papers', Prisma.sql`id = ${paperId}::uuid`),
      await snapshotTable(tx, 'question_paper_items', of),
      await snapshotTable(tx, 'question_paper_sets', of),
    ];
    const items = tables[1]!.rows as unknown as ItemSnapshotRow[];
    const { examClass, subject } = paper.examSubject;
    return this.bin.put({
      kind: 'QUESTION_PAPER',
      entityId: paperId,
      label: recycleBinLabel(paper.title),
      summary: {
        kind: 'QUESTION_PAPER',
        examId: paper.examId,
        examSubjectId: paper.examSubjectId,
        exam: { nameBn: examClass.exam.nameBn, nameEn: examClass.exam.nameEn },
        subject: { nameBn: subject.nameBn, nameEn: subject.nameEn },
        classLevel: { nameBn: examClass.classLevel.nameBn, nameEn: examClass.classLevel.nameEn },
        mcq: items.filter((i) => i.section === 'MCQ').length,
        cq: items.filter((i) => i.section === 'CQ').length,
      },
      snapshot: { tables },
      heldFileIds: [],
    });
  }

  /**
   * Back as the draft it was, if a new paper could be made in its exam subject now: the exam
   * subject is there, the caller builds its papers (a teacher of its subject in the exam's year:
   * 403 NOT_ASSIGNED, P2-2.21; the owner, 20 Dec 2026), its exam is not archived (409 ARCHIVED),
   * every part it covers is still one of the subject's, and every question on it is in the bank
   * (one in the bin: restore it first).
   */
  async restore(item: LoadedBinItem, caller: BinCaller): Promise<void> {
    const tx = this.db.tx;
    const p = this.paper(item);
    if (p.status !== 'DRAFT') throw new InternalServerErrorException('Only drafts are deleted');
    if (await tx.questionPaper.findUnique({ where: { id: p.id }, select: { id: true } })) {
      throw restoreTaken('id');
    }
    const es = await tx.examSubject.findFirst({
      where: { id: p.exam_subject_id, examId: p.exam_id },
      select: {
        subjectId: true,
        examClass: { select: { exam: { select: { status: true, academicYearId: true } } } },
        components: {
          select: { key: true, kind: true, nameBn: true, nameEn: true, fullMarks: true },
        },
      },
    });
    if (!es || es.subjectId !== p.subject_id) throw parentGone('examSubject');
    if (
      !caller.isAdmin &&
      !(await teachesSubjectInYear(
        tx,
        caller.userId,
        es.subjectId,
        es.examClass.exam.academicYearId,
      ))
    ) {
      throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this subject');
    }
    if (es.examClass.exam.status === 'ARCHIVED') {
      throw apiError(409, 'ARCHIVED', 'The exam is archived');
    }
    const parts = new Set(paperParts(es.components).map((c) => c.key));
    const part = p.covered_parts.find((k) => !parts.has(k));
    if (part !== undefined) throw parentGone('part', { key: part });
    const items = this.items(item);
    const ids = items.map((i) => i.question_id);
    const found = new Set(
      (await tx.question.findMany({ where: { id: { in: ids } }, select: { id: true } })).map(
        (q) => q.id,
      ),
    );
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length > 0) {
      // The caller's own items named ("restore them first"); another person's only counted, for
      // an owner or admin to restore (review round 3 of #168: never its id or label).
      const inBin = await this.bin.liveItems('QUESTION', missing, caller);
      throw parentGone('question', {
        missing: missing.length,
        inBin: inBin.filter((b) => b.yours).map((b) => ({ binItemId: b.id, label: b.label })),
        inBinNotYours: inBin.filter((b) => !b.yours).length,
      });
    }
    for (const table of item.snapshot.tables) await restoreTable(tx, table);
    await this.audit.record({
      entity: 'question_paper',
      entityId: p.id,
      action: 'CREATE',
      newValues: {
        examSubjectId: p.exam_subject_id,
        title: p.title,
        coveredParts: p.covered_parts,
        items: items.length,
        restoredFrom: item.id,
      },
    });
  }

  /**
   * The title, instructions and the first questions' first lines (from the bank, or the bin). A
   * teacher reads it only while they build the subject's papers (403 NOT_ASSIGNED), and sees a
   * question in another person's bin item only as such, with no line (review round 3 of #168).
   */
  async preview(item: LoadedBinItem, caller: BinCaller): Promise<RecycleBinPreviewBody> {
    const p = this.paper(item);
    await this.assertTeaches(p, caller);
    const items = [...this.items(item)].sort((a, b) => a.sort_order - b.sort_order);
    const shown = items.slice(0, RECYCLE_BIN_PREVIEW_QUESTIONS);
    const ids = shown.map((i) => i.question_id);
    const stems = new Map(
      (
        await this.db.tx.question.findMany({
          where: { id: { in: ids } },
          select: { id: true, stem: true },
        })
      ).map((q) => [q.id, recycleBinLabel(q.stem)]),
    );
    const live = await this.bin.liveItems(
      'QUESTION',
      ids.filter((id) => !stems.has(id)),
      caller,
    );
    const binned = new Map(live.filter((b) => b.yours).map((b) => [b.entityId, b.label]));
    const notYours = new Set(live.filter((b) => !b.yours).map((b) => b.entityId));
    return {
      kind: 'QUESTION_PAPER',
      title: p.title,
      instructions: p.instructions,
      questions: shown.map((i) => ({
        section: i.section,
        line: stems.get(i.question_id) ?? binned.get(i.question_id) ?? '',
        marks: i.marks,
        inBin: !stems.has(i.question_id) && binned.has(i.question_id),
        inBinNotYours: !stems.has(i.question_id) && notYours.has(i.question_id),
      })),
      more: items.length - shown.length,
    };
  }

  /**
   * A teacher reads a paper of theirs only while they build its subject's papers: in a section of
   * its exam's year, or (its exam gone) of the current year; else 403 NOT_ASSIGNED.
   */
  private async assertTeaches(p: PaperSnapshotRow, caller: BinCaller): Promise<void> {
    if (caller.isAdmin) return;
    const tx = this.db.tx;
    const exam = await tx.exam.findUnique({
      where: { id: p.exam_id },
      select: { academicYearId: true },
    });
    const teaches = exam
      ? await teachesSubjectInYear(tx, caller.userId, p.subject_id, exam.academicYearId)
      : (await taughtSubjectIds(tx, caller.userId)).has(p.subject_id);
    if (!teaches) throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this subject');
  }

  private paper(item: LoadedBinItem): PaperSnapshotRow {
    const rows = item.snapshot.tables[0]?.rows ?? [];
    const p = rows[0] as unknown as PaperSnapshotRow | undefined;
    if (rows.length !== 1 || !p || p.id !== item.entityId) {
      throw new InternalServerErrorException('A paper item without its paper');
    }
    return p;
  }

  private items(item: LoadedBinItem): ItemSnapshotRow[] {
    return (item.snapshot.tables[1]?.rows ?? []) as unknown as ItemSnapshotRow[];
  }
}
