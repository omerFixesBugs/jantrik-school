import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  LessonEvalBook,
  LessonEvalBooksResponse,
  createLessonBookSchema,
  updateLessonBookSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { bookView } from './lesson-eval.service.js';

type CreateInput = z.output<typeof createLessonBookSchema>;
type UpdateInput = z.output<typeof updateLessonBookSchema>;

const duplicate = () =>
  apiError(409, 'DUPLICATE', 'This subject already has a book of this name', { field: 'nameBn' });

/**
 * A subject's books (docs/lesson-evaluation.md → Books), OWNER/ADMIN in setup. A subject with
 * active books is marked per book. Deactivated, never deleted; audited as `subject_book`.
 */
@Injectable()
export class LessonBooksService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
  ) {}

  /** A class's subjects with every book (inactive ones too), in their order. */
  async list(classLevelId: string): Promise<LessonEvalBooksResponse> {
    const subjects = await this.db.tx.subject.findMany({
      where: { classLevelId },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: {
        id: true,
        nameBn: true,
        nameEn: true,
        nameAr: true,
        isActive: true,
        books: { orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }] },
      },
    });
    return { subjects: subjects.map((s) => ({ ...s, books: s.books.map(bookView) })) };
  }

  async create(input: CreateInput): Promise<LessonEvalBook> {
    const tx = this.db.tx;
    const subject = await tx.subject.findUnique({
      where: { id: input.subjectId },
      select: { id: true },
    });
    if (!subject) throw new NotFoundException('Subject not found');
    if (
      await tx.subjectBook.findFirst({
        where: { subjectId: input.subjectId, nameBn: input.nameBn },
        select: { id: true },
      })
    ) {
      throw duplicate();
    }
    const row = await tx.subjectBook.create({
      data: { tenantId: this.context.requireTenantId(), ...input },
    });
    await this.audit.record({
      entity: 'subject_book',
      entityId: row.id,
      action: 'CREATE',
      newValues: input,
    });
    return bookView(row);
  }

  async update(id: string, input: UpdateInput): Promise<LessonEvalBook> {
    const tx = this.db.tx;
    const before = await tx.subjectBook.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Book not found');
    if (
      input.nameBn !== undefined &&
      (await tx.subjectBook.findFirst({
        where: { subjectId: before.subjectId, nameBn: input.nameBn, id: { not: id } },
        select: { id: true },
      }))
    ) {
      throw duplicate();
    }
    const data = Object.fromEntries(
      Object.entries(input).filter(([, v]) => v !== undefined),
    ) as Partial<UpdateInput>;
    const after = await tx.subjectBook.update({ where: { id }, data });
    const changed = (Object.keys(data) as (keyof UpdateInput)[]).filter(
      (k) => before[k] !== after[k],
    );
    if (changed.length > 0) {
      await this.audit.record({
        entity: 'subject_book',
        entityId: id,
        action: 'UPDATE',
        oldValues: Object.fromEntries(changed.map((k) => [k, before[k]])),
        newValues: Object.fromEntries(changed.map((k) => [k, after[k]])),
      });
    }
    return bookView(after);
  }
}
