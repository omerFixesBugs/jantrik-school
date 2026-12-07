import { Injectable, NotFoundException } from '@nestjs/common';
import type { BoardCandidate, BoardRegistrationList, Prisma } from '@jantrik/db';
import {
  BOARD_SERIAL_MAX,
  boardFeeTotals,
  boardYearTotal,
  candidateDefaults,
  dateFromDb,
  dateToDb,
  type BoardCandidateView,
  type BoardListResponse,
  type BoardPlacement,
  type BoardRegisterStudentsResponse,
  type BoardYearResponse,
  type boardCandidateUpdateSchema,
  type boardListSettingsSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import {
  boardRef,
  findMarhala,
  findYear,
  instituteHeader,
  listStates,
  marhalaRef,
  placements,
  yearRef,
} from './board-views.js';

type ListSettings = z.output<typeof boardListSettingsSchema>;
type CandidateUpdate = z.output<typeof boardCandidateUpdateSchema>;

const listFinal = () =>
  apiError(409, 'LIST_FINAL', 'The list is final: reopen it to change who is on it or the order');

const SETTINGS = [
  'markazNameBn',
  'markazNameAr',
  'markazCode',
  'registrationFeePaisa',
  'examFeePaisa',
] as const;

const FORM_FIELDS = [
  'nameBn',
  'nameEn',
  'nameAr',
  'fatherNameBn',
  'fatherNameEn',
  'fatherNameAr',
  'motherNameBn',
  'motherNameEn',
  'motherNameAr',
  'dateOfBirth',
  'registrationNo',
] as const;

/** A candidate's form fields as the audit keeps them (the birth date as a date). */
const formValues = (c: BoardCandidate) =>
  Object.fromEntries(
    FORM_FIELDS.map((f) => {
      const v = c[f];
      return [f, v instanceof Date ? dateFromDb(v) : v];
    }),
  ) as Record<(typeof FORM_FIELDS)[number], string | null>;

/**
 * An exam year's lists: the markaz and the fees (information only, BR-5), the candidates and their
 * gap-free serials (BR-6 to BR-9, BR-15). Every write locks the exam year's row first (FOR NO KEY
 * UPDATE: the candidates' and the lists' foreign keys still take their KEY SHARE), so
 * registrations, reorders, removals and state changes of one year take turns, and a serial is
 * computed after the lock; the deferrable unique key backs it. Audited as
 * `board_registration_list` and `board_candidate`.
 */
@Injectable()
export class BoardListsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  /** The exam year's row, locked for this transaction's list writes (404 for none). */
  private async lockYear(id: string) {
    const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.board_exam_years WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    if (rows.length === 0) throw new NotFoundException('Exam year not found');
  }

  private list(examYearId: string, marhalaId: string) {
    return this.db.tx.boardRegistrationList.findUnique({
      where: {
        tenantId_examYearId_marhalaId: { tenantId: this.tenantId, examYearId, marhalaId },
      },
    });
  }

  /** The list, created empty on its first write (under the year's lock). */
  private async ensureList(
    year: { id: string; boardId: string },
    marhalaId: string,
  ): Promise<{ list: BoardRegistrationList; created: boolean }> {
    const found = await this.list(year.id, marhalaId);
    if (found) return { list: found, created: false };
    const list = await this.db.tx.boardRegistrationList.create({
      data: { tenantId: this.tenantId, boardId: year.boardId, examYearId: year.id, marhalaId },
    });
    return { list, created: true };
  }

  private candidates(listId: string) {
    return this.db.tx.boardCandidate.findMany({
      where: { listId },
      orderBy: { serialNo: 'asc' },
    });
  }

  // ─────────────────────────── Reading ───────────────────────────

  /** The year: its board and each marhala's list (every active marhala, and any with a list). */
  async year(id: string): Promise<BoardYearResponse> {
    const tx = this.db.tx;
    const year = await findYear(tx, id);
    const [marhalas, lists, counts] = await Promise.all([
      tx.examBoardMarhala.findMany({
        where: { boardId: year.boardId },
        orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }, { id: 'asc' }],
      }),
      tx.boardRegistrationList.findMany({ where: { examYearId: id } }),
      tx.boardCandidate.groupBy({
        by: ['listId'],
        where: { examYearId: id },
        _count: { _all: true },
      }),
    ]);
    const byMarhala = new Map(lists.map((l) => [l.marhalaId, l]));
    const count = new Map(counts.map((c) => [c.listId, c._count._all]));
    const shown = marhalas.filter((m) => m.isActive || byMarhala.has(m.id));
    const states = await listStates(
      tx,
      shown.map((m) => byMarhala.get(m.id) ?? null),
    );
    const rows = shown.map((m, i) => {
      const state = states[i]!;
      const candidateCount = state.id ? (count.get(state.id) ?? 0) : 0;
      return {
        ...state,
        marhala: marhalaRef(m),
        candidateCount,
        totals: boardFeeTotals(state, candidateCount),
      };
    });
    return {
      board: boardRef(year.board),
      year: yearRef(year),
      lists: rows,
      total: boardYearTotal(
        rows.map((r) => ({ candidateCount: r.candidateCount, totalPaisa: r.totals.totalPaisa })),
      ),
    };
  }

  /** A marhala's list in a year: markaz, fees, state, candidates by serial, the print header. */
  async get(yearId: string, marhalaId: string): Promise<BoardListResponse> {
    const tx = this.db.tx;
    const year = await findYear(tx, yearId);
    const marhala = await findMarhala(tx, year.boardId, marhalaId);
    const list = await this.list(yearId, marhalaId);
    const rows = list ? await this.candidates(list.id) : [];
    const students = rows.length
      ? await tx.student.findMany({
          where: { id: { in: rows.map((r) => r.studentId) } },
          select: { id: true, studentCode: true },
        })
      : [];
    const code = new Map(students.map((s) => [s.id, s.studentCode]));
    const [[state], placed, institute] = await Promise.all([
      listStates(tx, [list]),
      placements(
        tx,
        rows.map((r) => r.studentId),
      ),
      instituteHeader(tx),
    ]);
    const candidates: BoardCandidateView[] = rows.map((r) => ({
      id: r.id,
      studentId: r.studentId,
      studentCode: code.get(r.studentId) ?? '',
      serialNo: r.serialNo,
      ...formValues(r),
      registeredFrom:
        r.classNameBn !== null && r.classNameEn !== null
          ? {
              classNameBn: r.classNameBn,
              classNameEn: r.classNameEn,
              sectionName: r.sectionName,
              rollNo: r.roll === null ? null : String(r.roll),
            }
          : null,
      placement: placed.get(r.studentId) ?? null,
    }));
    return {
      board: boardRef(year.board),
      year: yearRef(year),
      marhala: marhalaRef(marhala),
      list: state!,
      candidates,
      totals: boardFeeTotals(state!, candidates.length),
      institute,
    };
  }

  /**
   * A class's (or one section's) active students this academic year, each with where they are
   * registered with this board this exam year (BR-15).
   */
  async students(
    yearId: string,
    marhalaId: string,
    classLevelId: string,
    sectionId: string | undefined,
  ): Promise<BoardRegisterStudentsResponse> {
    const tx = this.db.tx;
    const year = await findYear(tx, yearId);
    await findMarhala(tx, year.boardId, marhalaId);
    const enrolments = await tx.enrolment.findMany({
      where: {
        classLevelId,
        ...(sectionId ? { sectionId } : {}),
        academicYear: { isCurrent: true },
        student: { status: 'ACTIVE', deletedAt: null },
      },
      select: {
        studentId: true,
        student: { select: { studentCode: true, nameBn: true, nameEn: true } },
      },
    });
    const ids = enrolments.map((e) => e.studentId);
    const [placed, registered] = await Promise.all([
      placements(tx, ids),
      ids.length
        ? tx.boardCandidate.findMany({
            where: { examYearId: yearId, studentId: { in: ids } },
            select: {
              studentId: true,
              serialNo: true,
              list: {
                select: {
                  marhala: { select: { id: true, nameBn: true, nameEn: true, nameAr: true } },
                },
              },
            },
          })
        : [],
    ]);
    const where = new Map(registered.map((r) => [r.studentId, r]));
    const students = enrolments.map((e) => {
      const r = where.get(e.studentId);
      return {
        id: e.studentId,
        studentCode: e.student.studentCode,
        nameBn: e.student.nameBn,
        nameEn: e.student.nameEn,
        placement: placed.get(e.studentId)!,
        registered: r ? { marhala: r.list.marhala, serialNo: r.serialNo } : null,
      };
    });
    students.sort(
      (a, b) =>
        (a.placement.sectionName ?? '').localeCompare(b.placement.sectionName ?? '') ||
        rollKey(a.placement.rollNo) - rollKey(b.placement.rollNo) ||
        a.studentCode.localeCompare(b.studentCode),
    );
    return { students };
  }

  // ─────────────────────────── The list's markaz, fees and state ───────────────────────────

  /** The markaz and the fees (information only): also on a final list. Creates the list. */
  async saveSettings(
    yearId: string,
    marhalaId: string,
    input: ListSettings,
  ): Promise<BoardListResponse> {
    const tx = this.db.tx;
    const year = await findYear(tx, yearId);
    await findMarhala(tx, year.boardId, marhalaId);
    await this.lockYear(yearId);
    const { list, created } = await this.ensureList(year, marhalaId);
    const changed = SETTINGS.filter((k) => list[k] !== input[k]);
    if (changed.length > 0) {
      await tx.boardRegistrationList.update({ where: { id: list.id }, data: input });
    }
    if (created || changed.length > 0) {
      await this.audit.record({
        entity: 'board_registration_list',
        entityId: list.id,
        action: created ? 'CREATE' : 'UPDATE',
        ...(created
          ? { newValues: { examYearId: yearId, marhalaId, ...input } }
          : {
              oldValues: Object.fromEntries(changed.map((k) => [k, list[k]])),
              newValues: Object.fromEntries(changed.map((k) => [k, input[k]])),
            }),
      });
    }
    return this.get(yearId, marhalaId);
  }

  /** Freezes the serials and who is on the list (BR-7); 422 EMPTY_LIST for none. */
  async finalize(yearId: string, marhalaId: string): Promise<BoardListResponse> {
    const tx = this.db.tx;
    const year = await findYear(tx, yearId);
    await findMarhala(tx, year.boardId, marhalaId);
    await this.lockYear(yearId);
    const list = await this.list(yearId, marhalaId);
    const count = list ? await tx.boardCandidate.count({ where: { listId: list.id } }) : 0;
    if (!list || count === 0) throw apiError(422, 'EMPTY_LIST', 'The list has no candidates');
    if (!list.finalizedAt) {
      const userId = this.context.requirePrincipal().userId;
      const after = await tx.boardRegistrationList.update({
        where: { id: list.id },
        data: { finalizedAt: new Date(), finalizedById: userId },
      });
      await this.audit.record({
        entity: 'board_registration_list',
        entityId: list.id,
        action: 'UPDATE',
        oldValues: { finalizedAt: null },
        newValues: { finalizedAt: after.finalizedAt!.toISOString(), candidates: count },
      });
    }
    return this.get(yearId, marhalaId);
  }

  /** Back to a draft (audited): forms already printed carry the old serials (BR-7). */
  async reopen(yearId: string, marhalaId: string): Promise<BoardListResponse> {
    const tx = this.db.tx;
    const year = await findYear(tx, yearId);
    await findMarhala(tx, year.boardId, marhalaId);
    await this.lockYear(yearId);
    const list = await this.list(yearId, marhalaId);
    if (list?.finalizedAt) {
      await tx.boardRegistrationList.update({
        where: { id: list.id },
        data: { finalizedAt: null, finalizedById: null },
      });
      await this.audit.record({
        entity: 'board_registration_list',
        entityId: list.id,
        action: 'UPDATE',
        oldValues: { finalizedAt: list.finalizedAt.toISOString() },
        newValues: { finalizedAt: null },
      });
    }
    return this.get(yearId, marhalaId);
  }

  // ─────────────────────────── Candidates ───────────────────────────

  /**
   * Registers students, appended in the order sent (BR-7), each with the form's copy (BR-8).
   * 409 LIST_FINAL, 409 ALREADY_REGISTERED (with this board this exam year, any marhala),
   * 422 NOT_ACTIVE (not an active student of the current year), 409 INACTIVE (the board or the
   * marhala deactivated), 422 LIST_FULL.
   */
  async register(
    yearId: string,
    marhalaId: string,
    studentIds: string[],
  ): Promise<BoardListResponse> {
    const tx = this.db.tx;
    const year = await findYear(tx, yearId);
    const marhala = await findMarhala(tx, year.boardId, marhalaId);
    if (!year.board.isActive || !marhala.isActive) {
      throw apiError(409, 'INACTIVE', 'The board or the marhala is deactivated');
    }
    await this.lockYear(yearId);
    const students = await tx.student.findMany({
      where: { id: { in: studentIds } },
      select: {
        id: true,
        status: true,
        deletedAt: true,
        nameBn: true,
        nameEn: true,
        fatherNameBn: true,
        fatherNameEn: true,
        motherNameBn: true,
        motherNameEn: true,
        dateOfBirth: true,
        guardians: {
          where: { relation: { in: ['FATHER', 'MOTHER'] } },
          orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
          select: { relation: true, guardian: { select: { nameBn: true, nameEn: true } } },
        },
        enrolments: { where: { academicYear: { isCurrent: true } }, select: { id: true } },
      },
    });
    if (students.length !== studentIds.length) throw new NotFoundException('Student not found');
    const inactive = students.filter(
      (s) => s.status !== 'ACTIVE' || s.deletedAt !== null || s.enrolments.length === 0,
    );
    if (inactive.length > 0) {
      throw apiError(422, 'NOT_ACTIVE', 'Only active students of this year can be registered', {
        studentIds: inactive.map((s) => s.id),
      });
    }
    const already = await tx.boardCandidate.findMany({
      where: { examYearId: yearId, studentId: { in: studentIds } },
      select: { studentId: true },
    });
    if (already.length > 0) {
      throw apiError(409, 'ALREADY_REGISTERED', 'Already registered with this board this year', {
        studentIds: already.map((a) => a.studentId),
      });
    }
    const { list, created } = await this.ensureList(year, marhalaId);
    if (list.finalizedAt) throw listFinal();
    const last = await tx.boardCandidate.aggregate({
      where: { listId: list.id },
      _max: { serialNo: true },
    });
    const start = last._max.serialNo ?? 0;
    if (start + studentIds.length > BOARD_SERIAL_MAX) {
      throw apiError(422, 'LIST_FULL', `A list holds at most ${BOARD_SERIAL_MAX} candidates`);
    }
    // Each student's Arabic names from the latest earlier candidacy that has them (any board).
    const earlier = await tx.boardCandidate.findMany({
      where: {
        studentId: { in: studentIds },
        OR: [
          { nameAr: { not: null } },
          { fatherNameAr: { not: null } },
          { motherNameAr: { not: null } },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { studentId: true, nameAr: true, fatherNameAr: true, motherNameAr: true },
    });
    const byId = new Map(students.map((s) => [s.id, s]));
    // The class, section and roll now, kept on the candidate (BR-21).
    const placed = await placements(tx, studentIds);
    const data = studentIds.map((studentId, i) => {
      const s = byId.get(studentId)!;
      const form = candidateDefaults(
        {
          nameBn: s.nameBn,
          nameEn: s.nameEn,
          fatherNameBn: s.fatherNameBn,
          fatherNameEn: s.fatherNameEn,
          motherNameBn: s.motherNameBn,
          motherNameEn: s.motherNameEn,
          dateOfBirth: s.dateOfBirth ? dateFromDb(s.dateOfBirth) : null,
          guardians: s.guardians.map((g) => ({ relation: g.relation, ...g.guardian })),
        },
        earlier.filter((e) => e.studentId === studentId),
      );
      return {
        tenantId: this.tenantId,
        examYearId: yearId,
        listId: list.id,
        studentId,
        serialNo: start + i + 1,
        ...form,
        dateOfBirth: form.dateOfBirth ? dateToDb(form.dateOfBirth) : null,
        ...registeredFrom(placed.get(studentId)),
      };
    });
    const rows = await tx.boardCandidate.createManyAndReturn({ data });
    if (created) {
      await this.audit.record({
        entity: 'board_registration_list',
        entityId: list.id,
        action: 'CREATE',
        newValues: { examYearId: yearId, marhalaId },
      });
    }
    for (const r of rows) {
      await this.audit.record({
        entity: 'board_candidate',
        entityId: r.id,
        action: 'CREATE',
        newValues: {
          listId: list.id,
          studentId: r.studentId,
          serialNo: r.serialNo,
          ...formValues(r),
        },
      });
    }
    return this.get(yearId, marhalaId);
  }

  /**
   * The whole new order (draft only). 409 LIST_CHANGED unless `expectedIds` is the list's order
   * now and `candidateIds` holds the same candidates: an order made from an older copy of the
   * list (another tab reordered, registered or removed since) does not win (BR-23).
   */
  async reorder(
    yearId: string,
    marhalaId: string,
    candidateIds: string[],
    expectedIds: string[],
  ): Promise<BoardListResponse> {
    const tx = this.db.tx;
    const year = await findYear(tx, yearId);
    await findMarhala(tx, year.boardId, marhalaId);
    await this.lockYear(yearId);
    const list = await this.list(yearId, marhalaId);
    const rows = list ? await this.candidates(list.id) : [];
    const current = rows.map((r) => r.id);
    const members = new Set(current);
    const same =
      current.length === expectedIds.length &&
      current.every((id, i) => expectedIds[i] === id) &&
      candidateIds.length === current.length &&
      candidateIds.every((id) => members.has(id));
    if (!list || !same) {
      throw apiError(409, 'LIST_CHANGED', 'The list changed: reload it and order it again');
    }
    if (list.finalizedAt) throw listFinal();
    if (current.some((id, i) => candidateIds[i] !== id)) {
      // One statement: the serial key is checked at its end (DEFERRABLE), so serials may pass
      // through each other's values on the way.
      await tx.$executeRaw`
        UPDATE public.board_candidates c
           SET serial_no = v.serial_no::int, updated_at = now()
          FROM unnest(${candidateIds}::uuid[]) WITH ORDINALITY AS v(id, serial_no)
         WHERE c.id = v.id AND c.list_id = ${list.id}::uuid AND c.serial_no <> v.serial_no`;
      await this.audit.record({
        entity: 'board_registration_list',
        entityId: list.id,
        action: 'UPDATE',
        oldValues: { order: current },
        newValues: { order: candidateIds },
      });
    }
    return this.get(yearId, marhalaId);
  }

  private async candidate(id: string) {
    const row = await this.db.tx.boardCandidate.findUnique({
      where: { id },
      include: { list: true },
    });
    if (!row) throw new NotFoundException('Candidate not found');
    return row;
  }

  /** The form's fields and the registration number: also on a final list (BR-7, BR-9). */
  async updateCandidate(id: string, input: CandidateUpdate): Promise<BoardListResponse> {
    const tx = this.db.tx;
    const found = await this.candidate(id);
    await this.lockYear(found.examYearId);
    const before = await this.candidate(id);
    if (
      input.registrationNo &&
      (await tx.boardCandidate.findFirst({
        where: {
          examYearId: before.examYearId,
          registrationNo: input.registrationNo,
          id: { not: id },
        },
        select: { id: true },
      }))
    ) {
      throw apiError(409, 'DUPLICATE', 'This registration number is already used this year', {
        field: 'registrationNo',
      });
    }
    const data: Prisma.BoardCandidateUncheckedUpdateInput = {};
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined) continue;
      Object.assign(data, {
        [key]: key === 'dateOfBirth' && value !== null ? dateToDb(value as string) : value,
      });
    }
    const after = await tx.boardCandidate.update({ where: { id }, data });
    const old = formValues(before);
    const next = formValues(after);
    const changed = FORM_FIELDS.filter((f) => old[f] !== next[f]);
    if (changed.length > 0) {
      await this.audit.record({
        entity: 'board_candidate',
        entityId: id,
        action: 'UPDATE',
        oldValues: Object.fromEntries(changed.map((f) => [f, old[f]])),
        newValues: Object.fromEntries(changed.map((f) => [f, next[f]])),
      });
    }
    return this.get(before.examYearId, before.list.marhalaId);
  }

  /** Draft only (409 LIST_FINAL); the serials after it close up (BR-7). */
  async removeCandidate(id: string): Promise<BoardListResponse> {
    const tx = this.db.tx;
    const found = await this.candidate(id);
    await this.lockYear(found.examYearId);
    const before = await this.candidate(id);
    if (before.list.finalizedAt) throw listFinal();
    await tx.boardCandidate.delete({ where: { id } });
    await tx.$executeRaw`
      UPDATE public.board_candidates
         SET serial_no = serial_no - 1, updated_at = now()
       WHERE list_id = ${before.listId}::uuid AND serial_no > ${before.serialNo}`;
    await this.audit.record({
      entity: 'board_candidate',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        listId: before.listId,
        studentId: before.studentId,
        serialNo: before.serialNo,
        ...formValues(before),
      },
    });
    return this.get(before.examYearId, before.list.marhalaId);
  }
}

/** The candidate's copy of the class, section and roll at registration (none: not placed). */
function registeredFrom(p: BoardPlacement | undefined) {
  return p
    ? {
        classNameBn: p.classNameBn,
        classNameEn: p.classNameEn,
        sectionName: p.sectionName,
        roll: p.rollNo === null ? null : Number(p.rollNo),
      }
    : {};
}

/** A roll as a number for ordering (none last). */
function rollKey(roll: string | null): number {
  const n = roll === null ? NaN : Number(roll);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}
