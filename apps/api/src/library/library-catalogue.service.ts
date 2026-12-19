import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  LIBRARY_LIMITS,
  dateFromDb,
  normalizeAccessionNo,
  normalizeIsbn,
  toAsciiDigits,
  type AddLibraryCopies,
  type CreateLibraryTitle,
  type LibraryCopyLookup,
  type LibraryLabel,
  type LibraryLabelsQuery,
  type LibraryLanguage,
  type LibraryTitleDetail,
  type LibraryTitleListItem,
  type LibraryTitlesPage,
  type LibraryTitlesQuery,
  type UpdateLibraryTitle,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { LibraryAccessService } from './library-access.service.js';
import { LibraryMembersService, memberKey } from './library-members.service.js';
import { LibrarySettingsService } from './library-settings.service.js';

const TITLE_SELECT = {
  id: true,
  title: true,
  authors: true,
  publisher: true,
  isbn: true,
  language: true,
  shelf: true,
  category: { select: { id: true, nameBn: true, nameEn: true } },
} satisfies Prisma.LibraryTitleSelect;

type TitleRow = Prisma.LibraryTitleGetPayload<{ select: typeof TITLE_SELECT }>;

/** The editable columns of a title (PATCH compares them with the row). */
const EDITABLE = [
  'title',
  'authors',
  'publisher',
  'edition',
  'publishedYear',
  'isbn',
  'categoryId',
  'language',
  'shelf',
  'note',
] as const;

/**
 * The catalogue (phase 2 item 4, P2-4.3, P2-4.4, P2-4.11): titles, their copies and accession
 * numbers, labels, and a scanned copy's lookup. Every staff role reads the titles; OWNER/ADMIN
 * add and edit them; keepers add copies. Every write is audited.
 */
@Injectable()
export class LibraryCatalogueService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: LibraryAccessService,
    private readonly settings: LibrarySettingsService,
    private readonly members: LibraryMembersService,
  ) {}

  // ─────────────────────────── Reading ───────────────────────────

  /** GET /library/titles (every staff role): search, a category, pages of 50. */
  async list(q: LibraryTitlesQuery): Promise<LibraryTitlesPage> {
    const tx = this.db.tx;
    const and: Prisma.LibraryTitleWhereInput[] = [];
    if (q.categoryId) and.push({ categoryId: q.categoryId });
    if (q.q) {
      const term = q.q;
      const or: Prisma.LibraryTitleWhereInput[] = [
        { title: { contains: term, mode: 'insensitive' } },
        { authors: { contains: term, mode: 'insensitive' } },
        { publisher: { contains: term, mode: 'insensitive' } },
      ];
      const isbn = normalizeIsbn(term);
      if (isbn) or.push({ isbn });
      else {
        const digits = toAsciiDigits(term).replace(/[\s-]/g, '');
        if (/^[0-9]{4,13}$/.test(digits)) or.push({ isbn: { contains: digits } });
      }
      const accession = normalizeAccessionNo(term);
      if (accession) or.push({ copies: { some: { accessionNo: accession } } });
      and.push({ OR: or });
    }
    const where: Prisma.LibraryTitleWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      tx.libraryTitle.findMany({
        where,
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: TITLE_SELECT,
      }),
      tx.libraryTitle.count({ where }),
    ]);
    const counts = await this.copyCounts(rows.map((r) => r.id));
    return {
      items: rows.map((r) => listItem(r, counts.get(r.id))),
      page: q.page,
      pageSize: q.pageSize,
      total,
    };
  }

  /**
   * GET /library/titles/:id (every staff role): its copies. Who has a copy out, and a damaged or
   * lost copy's note, are for OWNER/ADMIN and the keepers only.
   */
  async detail(id: string): Promise<LibraryTitleDetail> {
    const tx = this.db.tx;
    const c = await this.access.caller();
    const row = await tx.libraryTitle.findUnique({
      where: { id },
      select: {
        ...TITLE_SELECT,
        edition: true,
        publishedYear: true,
        note: true,
        createdById: true,
        createdAt: true,
        updatedAt: true,
        copies: {
          orderBy: [{ accessionNo: 'asc' }],
          select: {
            id: true,
            accessionNo: true,
            state: true,
            stateNote: true,
            stateChangedAt: true,
            updatedAt: true,
            loans: {
              where: { closedAt: null },
              take: 1,
              select: { id: true, studentId: true, staffUserId: true, issuedOn: true, dueOn: true },
            },
          },
        },
      },
    });
    if (!row) throw new NotFoundException('Title not found');
    // Who has a copy, and what happened to it, is the keepers' business, not every teacher's.
    const loans = c.circulate ? row.copies.flatMap((x) => x.loans) : [];
    const refs = await this.members.refs(loans, [row.createdById]);
    const counts = await this.copyCounts([row.id]);
    return {
      ...listItem(row, counts.get(row.id)),
      edition: row.edition,
      publishedYear: row.publishedYear,
      note: row.note,
      createdBy: staffRef(refs.names, row.createdById),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      copyList: row.copies.map((x) => {
        const l = c.circulate ? x.loans[0] : undefined;
        return {
          id: x.id,
          accessionNo: x.accessionNo,
          state: x.state,
          stateNote: c.circulate ? x.stateNote : null,
          stateChangedAt: x.stateChangedAt.toISOString(),
          updatedAt: x.updatedAt.toISOString(),
          loan: l
            ? {
                id: l.id,
                member: refs.members.get(memberKey(l))!,
                issuedOn: dateFromDb(l.issuedOn),
                dueOn: dateFromDb(l.dueOn),
              }
            : null,
        };
      }),
      today: await this.access.today(),
    };
  }

  /** GET /library/copies/lookup?accessionNo= (OWNER/ADMIN and keepers): a scanned copy. */
  async lookup(accessionNo: string): Promise<LibraryCopyLookup> {
    await this.access.requireCirculate();
    const tx = this.db.tx;
    const copy = await tx.libraryCopy.findUnique({
      where: { tenantId_accessionNo: { tenantId: this.access.tenantId, accessionNo } },
      select: {
        id: true,
        accessionNo: true,
        state: true,
        title: { select: { id: true, title: true, authors: true } },
        loans: {
          where: { closedAt: null },
          take: 1,
          select: {
            id: true,
            studentId: true,
            staffUserId: true,
            issuedOn: true,
            dueOn: true,
            renewals: true,
          },
        },
      },
    });
    if (!copy) throw copyNotFound(accessionNo);
    const l = copy.loans[0];
    const refs = await this.members.refs(l ? [l] : []);
    return {
      id: copy.id,
      accessionNo: copy.accessionNo,
      state: copy.state,
      title: copy.title,
      loan: l
        ? {
            id: l.id,
            member: refs.members.get(memberKey(l))!,
            issuedOn: dateFromDb(l.issuedOn),
            dueOn: dateFromDb(l.dueOn),
            renewals: l.renewals,
          }
        : null,
      today: await this.access.today(),
    };
  }

  /** GET /library/labels (OWNER/ADMIN and keepers): a title's copies, or the newest added. */
  async labels(q: LibraryLabelsQuery): Promise<LibraryLabel[]> {
    await this.access.requireCirculate();
    const rows = await this.db.tx.libraryCopy.findMany({
      where: { state: { not: 'WITHDRAWN' }, ...(q.titleId ? { titleId: q.titleId } : {}) },
      orderBy: q.titleId
        ? [{ accessionNo: 'asc' }]
        : [{ createdAt: 'desc' }, { accessionNo: 'desc' }],
      take: LIBRARY_LIMITS.labels,
      select: { id: true, accessionNo: true, state: true, title: { select: { title: true } } },
    });
    return rows.map((r) => ({
      copyId: r.id,
      accessionNo: r.accessionNo,
      title: r.title.title,
      state: r.state,
    }));
  }

  // ─────────────────────────── Writing ───────────────────────────

  /** POST /library/titles (OWNER/ADMIN): the title and its first copies (P2-4.11). */
  async create(input: CreateLibraryTitle): Promise<LibraryTitleDetail> {
    const me = await this.access.requireManage();
    const tx = this.db.tx;
    if (input.categoryId) await this.settings.requireActiveCategory(input.categoryId);
    const { copies: count, accessionNos, ...fields } = input;
    if (accessionNos) checkTypedNumbers(accessionNos);
    const title = await tx.libraryTitle.create({
      data: { tenantId: this.access.tenantId, ...fields, createdById: me.userId },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'library_title',
      entityId: title.id,
      action: 'CREATE',
      newValues: fields,
    });
    if (accessionNos?.length) await this.addCopiesTo(title.id, me.userId, { accessionNos });
    else if (count > 0) await this.addCopiesTo(title.id, me.userId, { count });
    return this.detail(title.id);
  }

  /** PATCH /library/titles/:id (OWNER/ADMIN): the fields changed, from a fresh copy (409 STALE). */
  async update(id: string, input: UpdateLibraryTitle): Promise<LibraryTitleDetail> {
    await this.access.requireManage();
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM public.library_titles WHERE id = ${id}::uuid FOR UPDATE`;
    const old = await tx.libraryTitle.findUnique({ where: { id } });
    if (!old) throw new NotFoundException('Title not found');
    if (old.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this title meanwhile: reload and try again');
    }
    const next: Record<string, unknown> = {};
    const was: Record<string, unknown> = {};
    for (const key of EDITABLE) {
      const value = input[key];
      if (value === undefined || value === old[key]) continue;
      next[key] = value;
      was[key] = old[key];
    }
    if (Object.keys(next).length === 0) return this.detail(id);
    if (next['categoryId']) await this.settings.requireActiveCategory(next['categoryId'] as string);
    await tx.libraryTitle.update({
      where: { id },
      data: next as Prisma.LibraryTitleUncheckedUpdateInput,
      select: { id: true },
    });
    await this.audit.record({
      entity: 'library_title',
      entityId: id,
      action: 'UPDATE',
      oldValues: was as Prisma.InputJsonValue,
      newValues: next as Prisma.InputJsonValue,
    });
    return this.detail(id);
  }

  /** POST /library/titles/:id/copies (OWNER/ADMIN and keepers): N auto-numbered, or typed ones. */
  async addCopies(titleId: string, input: AddLibraryCopies): Promise<LibraryTitleDetail> {
    const me = await this.access.requireCirculate();
    const title = await this.db.tx.libraryTitle.findUnique({
      where: { id: titleId },
      select: { id: true },
    });
    if (!title) throw new NotFoundException('Title not found');
    await this.addCopiesTo(titleId, me.userId, input);
    return this.detail(titleId);
  }

  /**
   * Writes the copies under the counter's lock (P2-4.4): typed numbers must be short enough for a
   * label (422 `ACCESSION_TOO_LONG`) and free (409 `ACCESSION_TAKEN` with the taken ones); auto
   * numbers skip any taken. One audit row for the batch, on the title.
   */
  private async addCopiesTo(
    titleId: string,
    userId: string,
    input: { count?: number; accessionNos?: string[] },
  ): Promise<void> {
    const tx = this.db.tx;
    let numbers: string[];
    if (input.accessionNos) {
      checkTypedNumbers(input.accessionNos);
      await this.settings.lockCounter();
      numbers = input.accessionNos;
      const taken = await tx.libraryCopy.findMany({
        where: { accessionNo: { in: numbers } },
        select: { accessionNo: true },
      });
      if (taken.length > 0) {
        throw apiError(409, 'ACCESSION_TAKEN', 'A copy already has this number', {
          field: 'accessionNos',
          accessionNos: taken.map((t) => t.accessionNo).sort(),
        });
      }
    } else {
      numbers = await this.settings.allocate(input.count ?? 0);
    }
    const tenantId = this.access.tenantId;
    await tx.libraryCopy.createMany({
      data: numbers.map((accessionNo) => ({ tenantId, titleId, accessionNo, createdById: userId })),
    });
    // One row on the title for the batch (like exam_candidates on its exam): how many and which.
    await this.audit.record({
      entity: 'library_title',
      entityId: titleId,
      action: 'UPDATE',
      newValues: { copiesAdded: numbers.length, accessionNos: numbers },
    });
  }

  // ─────────────────────────── Helpers ───────────────────────────

  private async copyCounts(
    titleIds: string[],
  ): Promise<Map<string, { copies: number; available: number }>> {
    const out = new Map<string, { copies: number; available: number }>();
    if (titleIds.length === 0) return out;
    const groups = await this.db.tx.libraryCopy.groupBy({
      by: ['titleId', 'state'],
      where: { titleId: { in: titleIds } },
      _count: { _all: true },
    });
    for (const g of groups) {
      const c = out.get(g.titleId) ?? { copies: 0, available: 0 };
      if (g.state !== 'WITHDRAWN') c.copies += g._count._all;
      if (g.state === 'AVAILABLE') c.available += g._count._all;
      out.set(g.titleId, c);
    }
    return out;
  }
}

export function copyNotFound(accessionNo: string) {
  return apiError(404, 'COPY_NOT_FOUND', 'No copy has this number', { accessionNo });
}

/** Typed numbers for new copies: at most `typedAccessionNo` long (422 `ACCESSION_TOO_LONG`). */
function checkTypedNumbers(numbers: string[]): void {
  const max = LIBRARY_LIMITS.typedAccessionNo;
  const long = numbers.filter((n) => n.length > max);
  if (long.length > 0) {
    throw apiError(422, 'ACCESSION_TOO_LONG', `A typed number is at most ${max} characters`, {
      field: 'accessionNos',
      accessionNos: long,
      max,
    });
  }
}

function listItem(
  r: TitleRow,
  counts: { copies: number; available: number } | undefined,
): LibraryTitleListItem {
  return {
    id: r.id,
    title: r.title,
    authors: r.authors,
    publisher: r.publisher,
    isbn: r.isbn,
    language: r.language as LibraryLanguage,
    shelf: r.shelf,
    category: r.category,
    copies: counts?.copies ?? 0,
    available: counts?.available ?? 0,
  };
}
