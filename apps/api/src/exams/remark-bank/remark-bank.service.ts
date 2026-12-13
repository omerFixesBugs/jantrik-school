import { Injectable, NotFoundException } from '@nestjs/common';
import {
  DEFAULT_REMARK_SNIPPETS,
  REMARK_LANGUAGES,
  REMARK_SNIPPETS_PER_LANGUAGE_MAX,
  type AddRemarkSnippetInput,
  type OrderRemarkSnippetsInput,
  type RemarkBank,
  type RemarkLanguage,
  type RemarkSnippetView,
  type UpdateRemarkSnippetInput,
} from '@jantrik/shared';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { RequestContext } from '../../common/request-context.js';
import { Db } from '../../tenancy/db.service.js';

const SELECT = {
  id: true,
  language: true,
  text: true,
  sortOrder: true,
  isActive: true,
} as const;

const view = (r: {
  id: string;
  language: string;
  text: string;
  sortOrder: number;
  isActive: boolean;
}): RemarkSnippetView => ({ ...r, language: r.language as RemarkLanguage });

/**
 * The report card comment bank (workload item 10a, docs/exams.md → The comment bank): comments
 * the class teacher inserts into a remark. Everyone who writes remarks reads it; OWNER/ADMIN edit
 * it (CB-1); there are no personal comments (CB-2). At its first use (no row at all) the default
 * comments are added; a comment is never deleted, only turned off, so that happens once. Every
 * write takes the institute's bank lock.
 */
@Injectable()
export class RemarkBankService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
  ) {}

  async list(): Promise<RemarkBank> {
    const tx = this.db.tx;
    if ((await tx.examRemarkSnippet.count()) === 0) {
      // A read-only institute (an exit) is read, never written: its bank stays empty.
      const tenant = await tx.tenant.findFirstOrThrow({ select: { status: true } });
      if (tenant.status !== 'ARCHIVED') {
        await this.lock();
        await this.seedIfEmpty();
      }
    }
    return { snippets: await this.all() };
  }

  async add(input: AddRemarkSnippetInput): Promise<RemarkBank> {
    const tx = this.db.tx;
    await this.lock();
    await this.seedIfEmpty();
    const same = await tx.examRemarkSnippet.findMany({
      where: { language: input.language },
      select: { text: true, sortOrder: true },
    });
    if (same.length >= REMARK_SNIPPETS_PER_LANGUAGE_MAX) {
      throw apiError(409, 'BANK_FULL', 'This language has the most comments the bank holds', {
        max: REMARK_SNIPPETS_PER_LANGUAGE_MAX,
      });
    }
    if (same.some((s) => s.text === input.text)) {
      throw apiError(409, 'DUPLICATE', 'The bank already has this comment');
    }
    const row = await tx.examRemarkSnippet.create({
      data: {
        tenantId: this.context.requireTenantId(),
        language: input.language,
        text: input.text,
        sortOrder: Math.max(-1, ...same.map((s) => s.sortOrder)) + 1,
      },
      select: SELECT,
    });
    await this.audit.record({
      entity: 'exam_remark_snippet',
      entityId: row.id,
      action: 'CREATE',
      newValues: { language: row.language, text: row.text },
    });
    return { snippets: await this.all() };
  }

  async update(id: string, input: UpdateRemarkSnippetInput): Promise<RemarkBank> {
    const tx = this.db.tx;
    await this.lock();
    const before = await tx.examRemarkSnippet.findUnique({ where: { id }, select: SELECT });
    if (!before) throw new NotFoundException('Comment not found');
    if (input.text !== undefined && input.text !== before.text) {
      const taken = await tx.examRemarkSnippet.findFirst({
        where: { language: before.language, text: input.text, id: { not: id } },
        select: { id: true },
      });
      if (taken) throw apiError(409, 'DUPLICATE', 'The bank already has this comment');
    }
    const after = await tx.examRemarkSnippet.update({
      where: { id },
      data: {
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
      },
      select: SELECT,
    });
    await this.audit.record({
      entity: 'exam_remark_snippet',
      entityId: id,
      action: 'UPDATE',
      oldValues: { text: before.text, isActive: before.isActive },
      newValues: { text: after.text, isActive: after.isActive },
    });
    return { snippets: await this.all() };
  }

  /** One language's comments in a new order: every one of them, each once. */
  async order(input: OrderRemarkSnippetsInput): Promise<RemarkBank> {
    const tx = this.db.tx;
    await this.lock();
    const rows = await tx.examRemarkSnippet.findMany({
      where: { language: input.language },
      select: { id: true, sortOrder: true },
    });
    const ids = new Set(rows.map((r) => r.id));
    if (rows.length !== input.ids.length || input.ids.some((x) => !ids.has(x))) {
      throw apiError(422, 'ORDER_MISMATCH', "The order must list each of the language's comments");
    }
    const was = new Map(rows.map((r) => [r.id, r.sortOrder]));
    for (const [i, id] of input.ids.entries()) {
      if (was.get(id) !== i) {
        await tx.examRemarkSnippet.update({ where: { id }, data: { sortOrder: i } });
      }
    }
    await this.audit.record({
      entity: 'exam_remark_snippet',
      entityId: this.context.requireTenantId(),
      action: 'UPDATE',
      newValues: { language: input.language, order: input.ids },
    });
    return { snippets: await this.all() };
  }

  // ─────────────────────────── Helpers ───────────────────────────

  private async lock(): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`remark-bank:${this.context.requireTenantId()}`}, 0))`;
  }

  /** The defaults, once: only while the bank has no row at all (call under the lock). */
  private async seedIfEmpty(): Promise<void> {
    const tx = this.db.tx;
    if ((await tx.examRemarkSnippet.count()) > 0) return;
    const tenantId = this.context.requireTenantId();
    const data = REMARK_LANGUAGES.flatMap((language) =>
      DEFAULT_REMARK_SNIPPETS[language].map((text, sortOrder) => ({
        tenantId,
        language,
        text,
        sortOrder,
      })),
    );
    await tx.examRemarkSnippet.createMany({ data });
    await this.audit.record({
      entity: 'exam_remark_snippet',
      entityId: tenantId,
      action: 'CREATE',
      newValues: { defaults: data.length },
    });
  }

  private async all(): Promise<RemarkSnippetView[]> {
    const rows = await this.db.tx.examRemarkSnippet.findMany({
      orderBy: [{ language: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
      select: SELECT,
    });
    return rows.map(view);
  }
}
