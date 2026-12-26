import {
  Inject,
  Injectable,
  InternalServerErrorException,
  type OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  questionMarks,
  recycleBinLabel,
  type CqPart,
  type QuestionKind,
  type RecycleBinPreviewBody,
} from '@jantrik/shared';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { FILE_STORE, type FileStore } from '../../files/file-store.js';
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
import { taughtSubjectIds } from './question-teachers.js';

/** A `questions` row as `to_jsonb` keeps it (the columns a restore checks). */
interface QuestionSnapshotRow {
  id: string;
  subject_id: string;
  chapter_id: string | null;
  kind: QuestionKind;
  language: string;
  stem: string;
  options: string[] | null;
  parts: CqPart[] | null;
  picture_file_id: string | null;
  difficulty: string;
  tags: string[];
  version: number;
}

/**
 * The question bank's kind of the recycle bin (phase 2 item 7a, P2-7a.1): a deleted question kept
 * 30 days with its picture's file held (P2-7a.6), restored under its own id by OWNER/ADMIN, or by
 * the teacher who deleted it while they still teach its subject (the owner, 20 Dec 2026).
 */
@Injectable()
export class QuestionBinAdapter implements RecycleBinAdapter, OnModuleInit {
  readonly kind = 'QUESTION' as const;

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly registry: RecycleBinRegistry,
    private readonly bin: RecycleBinService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /** Keeps the question (its row locked by the caller) in the bin; the item's id. */
  async keep(id: string): Promise<string> {
    const tx = this.db.tx;
    const row = await tx.question.findUniqueOrThrow({
      where: { id },
      select: {
        subjectId: true,
        kind: true,
        stem: true,
        parts: true,
        pictureFileId: true,
        subject: {
          select: {
            nameBn: true,
            nameEn: true,
            classLevel: { select: { nameBn: true, nameEn: true } },
          },
        },
        chapter: { select: { name: true } },
      },
    });
    const table = await snapshotTable(tx, 'questions', Prisma.sql`id = ${id}::uuid`);
    return this.bin.put({
      kind: 'QUESTION',
      entityId: id,
      label: recycleBinLabel(row.stem),
      summary: {
        kind: 'QUESTION',
        subjectId: row.subjectId,
        subject: { nameBn: row.subject.nameBn, nameEn: row.subject.nameEn },
        classLevel: {
          nameBn: row.subject.classLevel.nameBn,
          nameEn: row.subject.classLevel.nameEn,
        },
        chapter: row.chapter?.name ?? null,
        questionKind: row.kind as QuestionKind,
        marks: questionMarks({
          kind: row.kind as QuestionKind,
          parts: (row.parts as CqPart[] | null) ?? null,
        }),
        picture: row.pictureFileId !== null,
      },
      snapshot: { tables: [table] },
      heldFileIds: row.pictureFileId ? [row.pictureFileId] : [],
    });
  }

  /**
   * Its subject and chapter must still be there; its picture's file is held, so it is. A teacher
   * must still teach its subject, as for adding a question to it (403 NOT_ASSIGNED, P2-2.1).
   */
  async restore(item: LoadedBinItem, caller: BinCaller): Promise<void> {
    const tx = this.db.tx;
    const table = item.snapshot.tables[0]!;
    const q = this.row(item);
    if (await tx.question.findUnique({ where: { id: q.id }, select: { id: true } })) {
      throw restoreTaken('id');
    }
    if (!(await tx.subject.findUnique({ where: { id: q.subject_id }, select: { id: true } }))) {
      throw parentGone('subject');
    }
    if (!caller.isAdmin && !(await taughtSubjectIds(tx, caller.userId)).has(q.subject_id)) {
      throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this subject');
    }
    if (q.chapter_id) {
      const chapter = await tx.questionChapter.findUnique({
        where: { id: q.chapter_id },
        select: { subjectId: true },
      });
      if (!chapter || chapter.subjectId !== q.subject_id) {
        throw parentGone('chapter', {
          name: item.summary.kind === 'QUESTION' ? item.summary.chapter : null,
        });
      }
    }
    if (q.picture_file_id && !(await this.files.meta(q.picture_file_id))) {
      throw parentGone('picture');
    }
    await restoreTable(tx, table);
    // As the bank's own entries: never the text, only its length.
    await this.audit.record({
      entity: 'question',
      entityId: q.id,
      action: 'CREATE',
      newValues: {
        subjectId: q.subject_id,
        chapterId: q.chapter_id,
        kind: q.kind,
        language: q.language,
        difficulty: q.difficulty,
        tags: q.tags,
        stemLength: q.stem.length,
        version: q.version,
        restoredFrom: item.id,
      },
    });
  }

  /**
   * The question as it was. A teacher reads it only while they teach its subject, as the bank
   * shows them its questions (403 NOT_ASSIGNED; review round 3 of #168).
   */
  async preview(item: LoadedBinItem, caller: BinCaller): Promise<RecycleBinPreviewBody> {
    const q = this.row(item);
    if (!caller.isAdmin && !(await taughtSubjectIds(this.db.tx, caller.userId)).has(q.subject_id)) {
      throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this subject');
    }
    return {
      kind: 'QUESTION',
      stem: q.stem,
      options: q.options,
      parts: q.parts?.map((p) => ({ text: p.text, marks: p.marks })) ?? null,
    };
  }

  private row(item: LoadedBinItem): QuestionSnapshotRow {
    const rows = item.snapshot.tables[0]?.rows ?? [];
    const q = rows[0] as QuestionSnapshotRow | undefined;
    if (rows.length !== 1 || !q || q.id !== item.entityId) {
      throw new InternalServerErrorException('A question item without its question');
    }
    return q;
  }
}
