import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  proposeBoardExamYear,
  todayAt,
  type boardExamYearSchema,
  type createBoardMarhalaSchema,
  type createExamBoardSchema,
  type ExamBoardsResponse,
  type ExamBoardView,
  type updateBoardExamYearSchema,
  type updateBoardMarhalaSchema,
  type updateExamBoardSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { ImageUploads, type UploadedImage } from '../files/files.module.js';
import { Db } from '../tenancy/db.service.js';
import { RequestTransaction } from '../tenancy/request-transaction.service.js';
import { boardRef } from './board-views.js';

type CreateBoard = z.output<typeof createExamBoardSchema>;
type UpdateBoard = z.output<typeof updateExamBoardSchema>;
type CreateMarhala = z.output<typeof createBoardMarhalaSchema>;
type UpdateMarhala = z.output<typeof updateBoardMarhalaSchema>;
type CreateYear = z.output<typeof boardExamYearSchema>;
type UpdateYear = z.output<typeof updateBoardExamYearSchema>;

/** Who may change boards (the routes' @Roles), checked again when the logo is stored. */
export const BOARD_EDITORS = ['OWNER', 'ADMIN'] as const;

const duplicate = (field: string, message: string) =>
  apiError(409, 'DUPLICATE', message, { field });
const inUse = (message: string) => apiError(409, 'IN_USE', message);
const boardNameTaken = () => duplicate('nameBn', 'A board of this name exists');
const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** Only the fields given, for a PATCH. */
function given<T extends object>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** The fields a PATCH changed, as the audit keeps them. */
function changes<T extends Record<string, unknown>>(before: T, after: T, keys: (keyof T)[]) {
  const changed = keys.filter((k) => before[k] !== after[k]);
  return {
    changed: changed.length > 0,
    oldValues: Object.fromEntries(changed.map((k) => [k, before[k]])) as Prisma.InputJsonObject,
    newValues: Object.fromEntries(changed.map((k) => [k, after[k]])) as Prisma.InputJsonObject,
  };
}

const BOARD_ORDER = [{ sortOrder: 'asc' }, { nameBn: 'asc' }, { id: 'asc' }] as const;

/**
 * An institute's exam boards, their marhalas and exam years (build program item 7,
 * docs/plans/board-registration.md; BR-2 to BR-4, BR-14, BR-16). OWNER/ADMIN, module EXAMS.
 * Audited as `exam_board`, `exam_board_marhala` and `board_exam_year`.
 */
@Injectable()
export class ExamBoardsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly uploads: ImageUploads,
    @Inject(FILE_STORE) private readonly files: FileStore,
    private readonly transaction: RequestTransaction,
    private readonly clock: Clock,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  async list(): Promise<ExamBoardsResponse> {
    const tx = this.db.tx;
    const boards = await tx.examBoard.findMany({ orderBy: [...BOARD_ORDER], select: { id: true } });
    const [views, tenant, calendar] = await Promise.all([
      this.views(boards.map((b) => b.id)),
      tx.tenant.findFirstOrThrow({ select: { timezone: true } }),
      tx.calendarSettings.findFirst({ select: { hijriAdjustDays: true } }),
    ]);
    const today = todayAt(tenant.timezone, this.clock.now());
    return {
      boards: views,
      proposedYear: proposeBoardExamYear(today, calendar?.hijriAdjustDays ?? 0),
    };
  }

  /** One board as GET /exam-boards shows it (404 for none). */
  async one(id: string): Promise<ExamBoardView> {
    const [view] = await this.views([id]);
    if (!view) throw new NotFoundException('Board not found');
    return view;
  }

  private async views(ids: string[]): Promise<ExamBoardView[]> {
    if (ids.length === 0) return [];
    const tx = this.db.tx;
    const boards = await tx.examBoard.findMany({
      where: { id: { in: ids } },
      orderBy: [...BOARD_ORDER],
      include: {
        marhalas: {
          orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }, { id: 'asc' }],
          include: { _count: { select: { lists: true } } },
        },
        years: { orderBy: { hijriYear: 'desc' } },
      },
    });
    const yearIds = boards.flatMap((b) => b.years.map((y) => y.id));
    const counts = yearIds.length
      ? await tx.boardCandidate.groupBy({
          by: ['examYearId'],
          where: { examYearId: { in: yearIds } },
          _count: { _all: true },
        })
      : [];
    const count = new Map(counts.map((c) => [c.examYearId, c._count._all]));
    return boards.map((b) => ({
      ...boardRef(b),
      sortOrder: b.sortOrder,
      isActive: b.isActive,
      marhalas: b.marhalas.map((m) => ({
        id: m.id,
        nameBn: m.nameBn,
        nameEn: m.nameEn,
        nameAr: m.nameAr,
        classLevelId: m.classLevelId,
        sortOrder: m.sortOrder,
        isActive: m.isActive,
        listCount: m._count.lists,
      })),
      years: b.years.map((y) => ({
        id: y.id,
        hijriYear: y.hijriYear,
        gregorianYear: y.gregorianYear,
        candidateCount: count.get(y.id) ?? 0,
      })),
    }));
  }

  // ─────────────────────────── Boards ───────────────────────────

  private async board(id: string) {
    const board = await this.db.tx.examBoard.findUnique({ where: { id } });
    if (!board) throw new NotFoundException('Board not found');
    return board;
  }

  private async boardNameFree(nameBn: string, except?: string) {
    const other = await this.db.tx.examBoard.findFirst({
      where: { nameBn, ...(except ? { id: { not: except } } : {}) },
      select: { id: true },
    });
    if (other) throw boardNameTaken();
  }

  /**
   * A board write; the name's unique key (BR-22) settles two writes of one name at once, and the
   * loser gets the same 409 as the check before it (the only key a create or a PATCH can break).
   */
  private async nameKept<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (isUniqueViolation(error)) throw boardNameTaken();
      throw error;
    }
  }

  async createBoard(input: CreateBoard): Promise<ExamBoardView> {
    await this.boardNameFree(input.nameBn);
    const row = await this.nameKept(() =>
      this.db.tx.examBoard.create({ data: { tenantId: this.tenantId, ...input } }),
    );
    await this.audit.record({
      entity: 'exam_board',
      entityId: row.id,
      action: 'CREATE',
      newValues: input,
    });
    return this.one(row.id);
  }

  async updateBoard(id: string, input: UpdateBoard): Promise<ExamBoardView> {
    const before = await this.board(id);
    if (input.nameBn !== undefined) await this.boardNameFree(input.nameBn, id);
    const data = given(input);
    const after = await this.nameKept(() => this.db.tx.examBoard.update({ where: { id }, data }));
    const diff = changes(before, after, Object.keys(data) as (keyof typeof before)[]);
    if (diff.changed) {
      await this.audit.record({
        entity: 'exam_board',
        entityId: id,
        action: 'UPDATE',
        oldValues: diff.oldValues,
        newValues: diff.newValues,
      });
    }
    return this.one(id);
  }

  /** Only with no exam year (BR-14); its marhalas and its logo go with it. */
  async deleteBoard(id: string): Promise<void> {
    const tx = this.db.tx;
    const before = await this.board(id);
    if (await tx.boardExamYear.findFirst({ where: { boardId: id }, select: { id: true } })) {
      throw inUse('This board has exam years: deactivate it instead');
    }
    if (before.logoFileId) await this.files.lock();
    const marhalas = await tx.examBoardMarhala.findMany({ where: { boardId: id } });
    await tx.examBoardMarhala.deleteMany({ where: { boardId: id } });
    await tx.examBoard.delete({ where: { id } });
    if (before.logoFileId) await this.files.delete(before.logoFileId);
    await this.audit.record({
      entity: 'exam_board',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        ...boardRef(before),
        sortOrder: before.sortOrder,
        isActive: before.isActive,
        marhalas: marhalas.map((m) => ({ id: m.id, nameBn: m.nameBn })),
      },
    });
  }

  // ─────────────────────────── The logo (BR-16) ───────────────────────────

  async logoId(id: string): Promise<string | null> {
    return (await this.board(id)).logoFileId;
  }

  /**
   * Sets (or replaces) the board's logo; the replaced file is deleted in the same transaction.
   * An @OwnTransaction route, as the institute's logo: the image is decoded holding no database
   * connection, then one short transaction stores it (the file lock before reading the old id).
   */
  async setLogo(id: string, upload: UploadedImage | undefined): Promise<ExamBoardView> {
    // A lost role, a suspended institute or another institute's board costs no decoding.
    await this.transaction.run(() => this.board(id), { roles: BOARD_EDITORS });
    const image = await this.uploads.prepare('LOGO', upload);
    return this.transaction.run(
      async () => {
        await this.files.lock();
        const board = await this.board(id);
        const oldId = board.logoFileId;
        const stored = await this.uploads.store(image, oldId);
        await this.db.tx.examBoard.update({
          where: { id },
          data: { logoFileId: stored.id },
          select: { id: true },
        });
        if (oldId) await this.files.delete(oldId);
        await this.audit.record({
          entity: 'exam_board',
          entityId: id,
          action: 'UPDATE',
          oldValues: { logoFileId: oldId },
          newValues: { logoFileId: stored.id },
        });
        return this.one(id);
      },
      { roles: BOARD_EDITORS },
    );
  }

  async removeLogo(id: string): Promise<ExamBoardView> {
    await this.files.lock();
    const board = await this.board(id);
    if (board.logoFileId) {
      await this.db.tx.examBoard.update({
        where: { id },
        data: { logoFileId: null },
        select: { id: true },
      });
      await this.files.delete(board.logoFileId);
      await this.audit.record({
        entity: 'exam_board',
        entityId: id,
        action: 'UPDATE',
        oldValues: { logoFileId: board.logoFileId },
        newValues: { logoFileId: null },
      });
    }
    return this.one(id);
  }

  // ─────────────────────────── Marhalas (BR-3) ───────────────────────────

  private async classExists(classLevelId: string | null | undefined) {
    if (!classLevelId) return;
    const found = await this.db.tx.classLevel.findUnique({
      where: { id: classLevelId },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Class not found');
  }

  private async marhalaNameFree(boardId: string, nameBn: string, except?: string) {
    const other = await this.db.tx.examBoardMarhala.findFirst({
      where: { boardId, nameBn, ...(except ? { id: { not: except } } : {}) },
      select: { id: true },
    });
    if (other) throw duplicate('nameBn', 'This board has a marhala of this name');
  }

  async createMarhala(boardId: string, input: CreateMarhala): Promise<ExamBoardView> {
    await this.board(boardId);
    await this.classExists(input.classLevelId);
    await this.marhalaNameFree(boardId, input.nameBn);
    const row = await this.db.tx.examBoardMarhala.create({
      data: { tenantId: this.tenantId, boardId, ...input },
    });
    await this.audit.record({
      entity: 'exam_board_marhala',
      entityId: row.id,
      action: 'CREATE',
      newValues: { boardId, ...input },
    });
    return this.one(boardId);
  }

  private async marhala(id: string) {
    const row = await this.db.tx.examBoardMarhala.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Marhala not found');
    return row;
  }

  async updateMarhala(id: string, input: UpdateMarhala): Promise<ExamBoardView> {
    const before = await this.marhala(id);
    await this.classExists(input.classLevelId);
    if (input.nameBn !== undefined) await this.marhalaNameFree(before.boardId, input.nameBn, id);
    const data = given(input);
    const after = await this.db.tx.examBoardMarhala.update({ where: { id }, data });
    const diff = changes(before, after, Object.keys(data) as (keyof typeof before)[]);
    if (diff.changed) {
      await this.audit.record({
        entity: 'exam_board_marhala',
        entityId: id,
        action: 'UPDATE',
        oldValues: diff.oldValues,
        newValues: diff.newValues,
      });
    }
    return this.one(before.boardId);
  }

  /** Only with no list in any year (BR-14); otherwise deactivate it. */
  async deleteMarhala(id: string): Promise<ExamBoardView> {
    const tx = this.db.tx;
    const before = await this.marhala(id);
    if (
      await tx.boardRegistrationList.findFirst({ where: { marhalaId: id }, select: { id: true } })
    ) {
      throw inUse('This marhala has lists: deactivate it instead');
    }
    await tx.examBoardMarhala.delete({ where: { id } });
    await this.audit.record({
      entity: 'exam_board_marhala',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        boardId: before.boardId,
        nameBn: before.nameBn,
        nameEn: before.nameEn,
        nameAr: before.nameAr,
        classLevelId: before.classLevelId,
      },
    });
    return this.one(before.boardId);
  }

  // ─────────────────────────── Exam years (BR-4) ───────────────────────────

  private async hijriYearFree(boardId: string, hijriYear: number, except?: string) {
    const other = await this.db.tx.boardExamYear.findFirst({
      where: { boardId, hijriYear, ...(except ? { id: { not: except } } : {}) },
      select: { id: true },
    });
    if (other) throw duplicate('hijriYear', 'This board has this exam year');
  }

  async createYear(boardId: string, input: CreateYear): Promise<ExamBoardView> {
    await this.board(boardId);
    await this.hijriYearFree(boardId, input.hijriYear);
    const row = await this.db.tx.boardExamYear.create({
      data: { tenantId: this.tenantId, boardId, ...input },
    });
    await this.audit.record({
      entity: 'board_exam_year',
      entityId: row.id,
      action: 'CREATE',
      newValues: { boardId, ...input },
    });
    return this.one(boardId);
  }

  private async year(id: string) {
    const row = await this.db.tx.boardExamYear.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Exam year not found');
    return row;
  }

  /**
   * The Hijri and Gregorian year, audited. Refused (409 YEAR_FINAL) while a list of the year is
   * final: its forms went to the board with this year on them (BR-24). The year's row is locked
   * first, as finalizing a list locks it, so no list turns final in between.
   */
  async updateYear(id: string, input: UpdateYear): Promise<ExamBoardView> {
    const tx = this.db.tx;
    await tx.$queryRaw`
      SELECT id FROM public.board_exam_years WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await this.year(id);
    if (input.hijriYear !== undefined)
      await this.hijriYearFree(before.boardId, input.hijriYear, id);
    const changing =
      (input.hijriYear !== undefined && input.hijriYear !== before.hijriYear) ||
      (input.gregorianYear !== undefined && input.gregorianYear !== before.gregorianYear);
    if (
      changing &&
      (await tx.boardRegistrationList.findFirst({
        where: { examYearId: id, finalizedAt: { not: null } },
        select: { id: true },
      }))
    ) {
      throw apiError(
        409,
        'YEAR_FINAL',
        'A list of this exam year is final: reopen it to change the year',
      );
    }
    const data = given(input);
    const after = await this.db.tx.boardExamYear.update({ where: { id }, data });
    const diff = changes(before, after, Object.keys(data) as (keyof typeof before)[]);
    if (diff.changed) {
      await this.audit.record({
        entity: 'board_exam_year',
        entityId: id,
        action: 'UPDATE',
        oldValues: diff.oldValues,
        newValues: diff.newValues,
      });
    }
    return this.one(before.boardId);
  }

  /**
   * Only with no candidate (BR-14); its lists (markaz and fees only) go with it. The year row is
   * locked first, as every list write locks it, so no registration slips in between.
   */
  async deleteYear(id: string): Promise<ExamBoardView> {
    const tx = this.db.tx;
    const before = await this.year(id);
    await tx.$queryRaw`
      SELECT id FROM public.board_exam_years WHERE id = ${id}::uuid FOR UPDATE`;
    if (await tx.boardCandidate.findFirst({ where: { examYearId: id }, select: { id: true } })) {
      throw inUse('This exam year has candidates');
    }
    const lists = await tx.boardRegistrationList.findMany({ where: { examYearId: id } });
    await tx.boardRegistrationList.deleteMany({ where: { examYearId: id } });
    await tx.boardExamYear.delete({ where: { id } });
    await this.audit.record({
      entity: 'board_exam_year',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        boardId: before.boardId,
        hijriYear: before.hijriYear,
        gregorianYear: before.gregorianYear,
        lists: lists.map((l) => ({
          id: l.id,
          marhalaId: l.marhalaId,
          markazNameBn: l.markazNameBn,
          markazCode: l.markazCode,
          registrationFeePaisa: l.registrationFeePaisa,
          examFeePaisa: l.examFeePaisa,
        })),
      },
    });
    return this.one(before.boardId);
  }
}
