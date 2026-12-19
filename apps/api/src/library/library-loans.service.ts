import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  LIBRARY_LIMITS,
  addDays,
  copyStateProblem,
  dateFromDb,
  dateToDb,
  defaultDueOn,
  emptyCopyStateCounts,
  formatBdPhone,
  issueDatesProblem,
  loanDaysFor,
  maxLoansFor,
  renewedDueOn,
  stateChangeNeedsAdmin,
  toCsv,
  type IsoDate,
  type IssueLibraryLoan,
  type LibraryActivity,
  type LibraryCopyState,
  type LibraryCopyStateChange,
  type LibraryLoanResult,
  type LibraryMemberKind,
  type LibraryMostBorrowed,
  type LibraryOverdue,
  type LibraryOverdueQuery,
  type LibraryReportQuery,
  type LibrarySummary,
  type LibraryTitleDetail,
  type RenewLibraryLoan,
  type ReturnLibraryCopy,
  type ReturnLibraryLoan,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { LibraryAccessService } from './library-access.service.js';
import { LibraryCatalogueService, copyNotFound } from './library-catalogue.service.js';
import { LOAN_SELECT, LibraryMembersService, memberKey } from './library-members.service.js';
import { LibrarySettingsService } from './library-settings.service.js';

/** A copy row under its lock. */
interface LockedCopy {
  id: string;
  titleId: string;
  accessionNo: string;
  state: LibraryCopyState;
  updatedAt: Date;
}

/** A loan row under its lock. */
interface LockedLoan {
  id: string;
  copyId: string;
  studentId: string | null;
  staffUserId: string | null;
  dueOn: IsoDate;
  renewals: number;
  closed: boolean;
}

/** Recent issues and returns on the home page. */
const RECENT = 15;
/** Titles on the most-borrowed list. */
const MOST_BORROWED = 20;

const ROLE_LABELS: Record<string, { bn: string; en: string }> = {
  OWNER: { bn: 'প্রতিষ্ঠান প্রধান', en: 'Owner' },
  ADMIN: { bn: 'প্রশাসক', en: 'Admin' },
  TEACHER: { bn: 'শিক্ষক', en: 'Teacher' },
  ACCOUNTANT: { bn: 'হিসাবরক্ষক', en: 'Accountant' },
  STAFF: { bn: 'কর্মী', en: 'Staff' },
};

/**
 * Lending (phase 2 item 4, P2-4.5, P2-4.8, P2-4.9, P2-4.10): issue, return, renew, a copy's state
 * by hand, the overdue list and its CSV, and the home page's counts. OWNER/ADMIN and keepers only.
 *
 * Locks: a copy's row first, then its loan's, then (issue) the member's advisory lock — always in
 * that order, so two desks never wait on each other. The partial unique index on open loans backs
 * the one-open-loan-per-copy rule if a path ever forgot the lock.
 */
@Injectable()
export class LibraryLoansService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: LibraryAccessService,
    private readonly settings: LibrarySettingsService,
    private readonly members: LibraryMembersService,
    private readonly catalogue: LibraryCatalogueService,
  ) {}

  // ─────────────────────────── Issue ───────────────────────────

  /**
   * POST /library/loans (P2-4.8): the copy must be on the shelf (409 `COPY_NOT_AVAILABLE` with its
   * state), the member active, the dates allowed (422 `ISSUE_DATE` / `DUE_DATE`; `ISSUE_DATE` with
   * `returnedOn` for a date before the copy came back from its last loan); a member with a late
   * book (409 `MEMBER_OVERDUE`) or at the limit (409 `LOAN_LIMIT`) borrows only with an
   * OWNER/ADMIN's `override`, which the audit row records.
   */
  async issue(input: IssueLibraryLoan): Promise<LibraryLoanResult> {
    const me = await this.access.requireCirculate();
    if (input.override && !me.manage) throw overrideAdminOnly();
    const tx = this.db.tx;
    const copy = await this.lockCopyByNo(input.accessionNo);
    if (copy.state !== 'AVAILABLE') {
      throw apiError(409, 'COPY_NOT_AVAILABLE', 'This copy is not on the shelf', {
        field: 'accessionNo',
        state: copy.state,
      });
    }
    const member = input.member;
    await this.members.requireActive(member);
    const tenantId = this.access.tenantId;
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`library-member:${tenantId}:${member.kind}:${member.id}`}, 0))`;

    const rules = await this.settings.rules();
    const today = await this.access.today();
    const loanDays = loanDaysFor(rules, member.kind);
    const issuedOn = input.issuedOn ?? today;
    const dueOn = input.dueOn ?? defaultDueOn(issuedOn, loanDays);
    const problem = issueDatesProblem(issuedOn, dueOn, today, loanDays);
    if (problem === 'ISSUE_DATE') {
      throw apiError(
        422,
        'ISSUE_DATE',
        `The issue date is today or up to ${LIBRARY_LIMITS.backdateDays} days back`,
        { field: 'issuedOn' },
      );
    }
    if (problem === 'DUE_DATE') {
      throw apiError(422, 'DUE_DATE', 'The due date is before the usual one or too far ahead', {
        field: 'dueOn',
        earliest: defaultDueOn(issuedOn, loanDays),
        latest: addDays(issuedOn, LIBRARY_LIMITS.dueDays),
      });
    }
    // A paper register's loan may not start before the copy came back from its last one.
    const last = await tx.libraryLoan.findFirst({
      where: { copyId: copy.id, closedOn: { not: null } },
      orderBy: [{ closedOn: 'desc' }],
      select: { closedOn: true },
    });
    const returnedOn = last?.closedOn ? dateFromDb(last.closedOn) : null;
    if (returnedOn && issuedOn < returnedOn) {
      throw apiError(422, 'ISSUE_DATE', 'The copy came back after this date', {
        field: 'issuedOn',
        returnedOn,
      });
    }

    const open = await tx.libraryLoan.findMany({
      where: { ...LibraryMembersService.whereMember(member.kind, member.id), closedAt: null },
      select: { dueOn: true },
    });
    const late = open.filter((l) => dateFromDb(l.dueOn) < today).length;
    const limit = maxLoansFor(rules, member.kind);
    const overrides: string[] = [];
    if (late > 0) {
      if (!input.override) {
        throw apiError(409, 'MEMBER_OVERDUE', 'This member has a late book', { overdue: late });
      }
      overrides.push('MEMBER_OVERDUE');
    }
    if (open.length >= limit) {
      if (!input.override) {
        throw apiError(409, 'LOAN_LIMIT', 'This member has as many books as allowed', {
          limit,
          open: open.length,
        });
      }
      overrides.push('LOAN_LIMIT');
    }

    const now = this.access.now();
    const loan = await tx.libraryLoan.create({
      data: {
        tenantId,
        copyId: copy.id,
        titleId: copy.titleId,
        studentId: member.kind === 'STUDENT' ? member.id : null,
        staffUserId: member.kind === 'STAFF' ? member.id : null,
        issuedOn: dateToDb(issuedOn),
        issuedAt: now,
        issuedById: me.userId,
        dueOn: dateToDb(dueOn),
      },
      select: { id: true },
    });
    await tx.libraryCopy.update({
      where: { id: copy.id },
      data: { state: 'ON_LOAN', stateNote: null, stateChangedAt: now },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'library_loan',
      entityId: loan.id,
      action: 'CREATE',
      newValues: {
        copyId: copy.id,
        accessionNo: copy.accessionNo,
        member: { kind: member.kind, id: member.id },
        issuedOn,
        dueOn,
        ...(overrides.length ? { overrides } : {}),
      },
    });
    return this.result(loan.id, today);
  }

  // ─────────────────────────── Return ───────────────────────────

  /** POST /library/loans/return: a scanned copy back (409 `NOT_ON_LOAN` with its state). */
  async returnByAccession(input: ReturnLibraryCopy): Promise<LibraryLoanResult> {
    const me = await this.access.requireCirculate();
    const copy = await this.lockCopyByNo(input.accessionNo);
    const loan = await this.lockOpenLoan(copy.id);
    if (!loan) {
      throw apiError(409, 'NOT_ON_LOAN', 'This copy is not out', {
        field: 'accessionNo',
        state: copy.state,
      });
    }
    return this.close(copy, loan, me.userId, 'RETURNED', input);
  }

  /** POST /library/loans/:id/return: one loan back (409 `LOAN_CLOSED`). */
  async returnLoan(id: string, input: ReturnLibraryLoan): Promise<LibraryLoanResult> {
    const me = await this.access.requireCirculate();
    const { copy, loan } = await this.lockLoanById(id);
    if (loan.closed) throw loanClosed();
    return this.close(copy, loan, me.userId, 'RETURNED', input);
  }

  /**
   * Closes a locked open loan: returned (the copy back on the shelf, or DAMAGED with the note) or
   * lost (the copy LOST). Audited on the loan and, when the copy does not go back on the shelf, on
   * the copy.
   */
  private async close(
    copy: LockedCopy,
    loan: LockedLoan,
    userId: string,
    as: 'RETURNED' | 'LOST',
    input: { damaged?: boolean; note?: string | null },
  ): Promise<LibraryLoanResult> {
    const tx = this.db.tx;
    const now = this.access.now();
    const today = await this.access.today();
    const note = input.note ?? null;
    await tx.libraryLoan.update({
      where: { id: loan.id },
      data: {
        closedAt: now,
        closedOn: dateToDb(today),
        closedById: userId,
        closedAs: as,
        closeNote: note,
      },
      select: { id: true },
    });
    const state: LibraryCopyState =
      as === 'LOST' ? 'LOST' : input.damaged ? 'DAMAGED' : 'AVAILABLE';
    const stateNote = state === 'AVAILABLE' ? null : note;
    await tx.libraryCopy.update({
      where: { id: copy.id },
      data: { state, stateNote, stateChangedAt: now },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'library_loan',
      entityId: loan.id,
      action: 'UPDATE',
      oldValues: { closedAt: null },
      newValues: {
        closedOn: today,
        closedAs: as,
        closeNote: note,
        accessionNo: copy.accessionNo,
        copyState: state,
      },
    });
    // Off the shelf (damaged or lost): a change of the copy's state, audited on the copy too.
    if (state !== 'AVAILABLE') await this.recordCopyState(copy, state, stateNote);
    return this.result(loan.id, today);
  }

  // ─────────────────────────── Renew ───────────────────────────

  /**
   * POST /library/loans/:id/renew (P2-4.8): the due date moves on by the loan days, up to the
   * renewals allowed (409 `RENEWAL_LIMIT`); a late loan (409 `LOAN_OVERDUE`) only with an
   * OWNER/ADMIN's `override`, from today. A member who left (422 `MEMBER_NOT_ACTIVE`, override or
   * not) only returns the book, or it is marked lost.
   */
  async renew(id: string, input: RenewLibraryLoan): Promise<LibraryLoanResult> {
    const me = await this.access.requireCirculate();
    if (input.override && !me.manage) throw overrideAdminOnly();
    const { loan } = await this.lockLoanById(id);
    if (loan.closed) throw loanClosed();
    const kind: LibraryMemberKind = loan.studentId ? 'STUDENT' : 'STAFF';
    await this.members.requireStillActive({ kind, id: (loan.studentId ?? loan.staffUserId)! });
    const rules = await this.settings.rules();
    if (loan.renewals >= rules.maxRenewals) {
      throw apiError(409, 'RENEWAL_LIMIT', 'This loan was renewed as often as allowed', {
        limit: rules.maxRenewals,
      });
    }
    const today = await this.access.today();
    const late = loan.dueOn < today;
    if (late && !input.override) {
      throw apiError(409, 'LOAN_OVERDUE', 'A late book is returned, not renewed', {
        dueOn: loan.dueOn,
      });
    }
    const dueOn = renewedDueOn(loan.dueOn, today, loanDaysFor(rules, kind));
    await this.db.tx.libraryLoan.update({
      where: { id: loan.id },
      data: {
        dueOn: dateToDb(dueOn),
        renewals: loan.renewals + 1,
        lastRenewedAt: this.access.now(),
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'library_loan',
      entityId: loan.id,
      action: 'UPDATE',
      oldValues: { dueOn: loan.dueOn, renewals: loan.renewals },
      newValues: {
        dueOn,
        renewals: loan.renewals + 1,
        ...(late ? { overrides: ['LOAN_OVERDUE'] } : {}),
      },
    });
    return this.result(loan.id, today);
  }

  // ─────────────────────────── A copy's state ───────────────────────────

  /**
   * POST /library/copies/:id/state (P2-4.5): lost, damaged, withdrawn or back on the shelf, from a
   * fresh copy (409 `STALE`). A copy out changes only to LOST, which closes its loan as lost; any
   * other change while out is 409 `COPY_ON_LOAN`. Withdrawing, and bringing a withdrawn copy
   * back, is OWNER/ADMIN's (403 `LIBRARY_ADMIN_ONLY`).
   */
  async setCopyState(copyId: string, input: LibraryCopyStateChange): Promise<LibraryTitleDetail> {
    const me = await this.access.requireCirculate();
    const copy = await this.lockCopyById(copyId);
    if (copy.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this copy meanwhile: reload and try again');
    }
    const problem = copyStateProblem(copy.state, input.state);
    if (problem === 'COPY_ON_LOAN') {
      throw apiError(409, 'COPY_ON_LOAN', 'This copy is out: take it back first', {
        state: copy.state,
      });
    }
    if (problem === 'SAME_STATE') {
      throw apiError(409, 'SAME_STATE', 'The copy is already in this state', {
        state: copy.state,
      });
    }
    if (stateChangeNeedsAdmin(copy.state, input.state) && !me.manage) {
      throw apiError(403, 'LIBRARY_ADMIN_ONLY', 'Only the owner or an admin');
    }
    const note = input.note ?? null;
    if (copy.state === 'ON_LOAN') {
      const loan = await this.lockOpenLoan(copy.id);
      if (loan) {
        // Closing the loan as lost audits the copy's change too.
        await this.close(copy, loan, me.userId, 'LOST', { note });
        return this.catalogue.detail(copy.titleId);
      }
    }
    await this.db.tx.libraryCopy.update({
      where: { id: copy.id },
      data: { state: input.state, stateNote: note, stateChangedAt: this.access.now() },
      select: { id: true },
    });
    await this.recordCopyState(copy, input.state, note);
    return this.catalogue.detail(copy.titleId);
  }

  private async recordCopyState(
    copy: LockedCopy,
    state: LibraryCopyState,
    note: string | null,
  ): Promise<void> {
    await this.audit.record({
      entity: 'library_copy',
      entityId: copy.id,
      action: 'UPDATE',
      oldValues: { state: copy.state },
      newValues: { state, stateNote: note, accessionNo: copy.accessionNo },
    });
  }

  // ─────────────────────────── The overdue list ───────────────────────────

  /** GET /library/overdue (P2-4.9): open loans past their due date, the latest first. */
  async overdue(q: LibraryOverdueQuery): Promise<LibraryOverdue> {
    await this.access.requireCirculate();
    const today = await this.access.today();
    const rows = await this.db.tx.libraryLoan.findMany({
      where: await this.overdueWhere(q, today),
      orderBy: [{ dueOn: 'asc' }, { issuedAt: 'asc' }, { id: 'asc' }],
      take: LIBRARY_LIMITS.overdueRows + 1,
      select: LOAN_SELECT,
    });
    const truncated = rows.length > LIBRARY_LIMITS.overdueRows;
    if (truncated) rows.length = LIBRARY_LIMITS.overdueRows;
    const refs = await this.members.refs(
      rows,
      rows.map((r) => r.issuedById),
    );
    return {
      today,
      truncated,
      rows: rows.map((r) => {
        const key = memberKey(r);
        return {
          ...this.members.view(r, refs, today),
          guardianPhone: refs.guardianPhones.get(key) ?? null,
          roles: refs.roles.get(key) ?? [],
        };
      }),
    };
  }

  private async overdueWhere(
    q: LibraryOverdueQuery,
    today: IsoDate,
  ): Promise<Prisma.LibraryLoanWhereInput> {
    const where: Prisma.LibraryLoanWhereInput = {
      closedAt: null,
      dueOn: { lt: dateToDb(today) },
    };
    const byClass = q.classLevelId !== undefined || q.sectionId !== undefined;
    if (q.kind === 'STAFF') where.staffUserId = { not: null };
    if (q.kind === 'STUDENT' || byClass) where.studentId = { not: null };
    if (byClass) {
      where.student = {
        enrolments: {
          some: {
            academicYearId: await this.members.yearId(),
            ...(q.classLevelId ? { classLevelId: q.classLevelId } : {}),
            ...(q.sectionId ? { sectionId: q.sectionId } : {}),
          },
        },
      };
    }
    return where;
  }

  /**
   * GET /library/overdue.csv: the same list as CSV (UTF-8 with a BOM, ASCII digits, phones as
   * 01XXX-XXXXXX; class, section and roll headed with the institute's own words; cells that start
   * like a formula are escaped by `toCsv`).
   */
  async overdueCsv(
    q: LibraryOverdueQuery,
    locale: 'bn' | 'en',
  ): Promise<{ text: string; truncated: boolean }> {
    const list = await this.overdue(q);
    const words = await this.labels(locale);
    const header =
      locale === 'bn'
        ? [
            'দিন দেরি',
            'ফেরতের তারিখ',
            'সদস্য',
            'ধরন',
            'শিক্ষার্থী নম্বর',
            words['class_level'] ?? 'শ্রেণি',
            words['section'] ?? 'শাখা',
            words['roll'] ?? 'রোল',
            'অভিভাবকের মোবাইল',
            'বই',
            'অ্যাক্সেশন নম্বর',
            'দেওয়ার তারিখ',
          ]
        : [
            'Days overdue',
            'Due',
            'Member',
            'Kind',
            'Student no.',
            words['class_level'] ?? 'Class',
            words['section'] ?? 'Section',
            words['roll'] ?? 'Roll',
            'Guardian phone',
            'Book',
            'Accession no.',
            'Issued',
          ];
    const name = (m: { nameBn: string | null; nameEn: string | null }) =>
      (locale === 'bn' ? (m.nameBn ?? m.nameEn) : (m.nameEn ?? m.nameBn)) ?? '';
    const text = toCsv([
      header,
      ...list.rows.map((r) => {
        const m = r.member;
        const kind =
          m.kind === 'STUDENT'
            ? locale === 'bn'
              ? 'শিক্ষার্থী'
              : 'Student'
            : r.roles.map((role) => ROLE_LABELS[role]?.[locale] ?? role).join(', ');
        return [
          r.daysOverdue,
          r.dueOn,
          name(m),
          kind,
          m.studentCode,
          m.classLevel ? name({ nameBn: m.classLevel.nameBn, nameEn: m.classLevel.nameEn }) : '',
          m.section?.name ?? '',
          m.roll,
          r.guardianPhone ? formatBdPhone(r.guardianPhone) : '',
          r.title.title,
          r.copy.accessionNo,
          r.issuedOn,
        ];
      }),
    ]);
    return { text, truncated: list.truncated };
  }

  /** Class, section and roll as the institute calls them: its own, else its type's (as routine). */
  private async labels(locale: 'bn' | 'en'): Promise<Record<string, string>> {
    const tx = this.db.tx;
    const keys = ['class_level', 'section', 'roll'];
    const tenant = await tx.tenant.findFirstOrThrow({ select: { instituteTypeId: true } });
    const [own, defaults] = await Promise.all([
      tx.tenantLabel.findMany({ where: { key: { in: keys } } }),
      tx.templateLabel.findMany({
        where: { instituteTypeId: tenant.instituteTypeId, key: { in: keys } },
      }),
    ]);
    const out: Record<string, string> = {};
    for (const key of keys) {
      const row = own.find((x) => x.key === key) ?? defaults.find((x) => x.key === key);
      if (row) out[key] = locale === 'bn' ? row.valueBn : row.valueEn;
    }
    return out;
  }

  // ─────────────────────────── The home page ───────────────────────────

  /** GET /library/summary (P2-4.10): counts, and the latest issues and returns. */
  async summary(): Promise<LibrarySummary> {
    await this.access.requireCirculate();
    const tx = this.db.tx;
    const today = await this.access.today();
    const day = dateToDb(today);
    const [titles, groups, overdue, dueToday, issued, closed] = await Promise.all([
      tx.libraryTitle.count(),
      tx.libraryCopy.groupBy({ by: ['state'], _count: { _all: true } }),
      tx.libraryLoan.count({ where: { closedAt: null, dueOn: { lt: day } } }),
      tx.libraryLoan.count({ where: { closedAt: null, dueOn: day } }),
      tx.libraryLoan.findMany({
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        take: RECENT,
        select: { ...LOAN_SELECT, issuedAt: true },
      }),
      tx.libraryLoan.findMany({
        where: { closedAt: { not: null } },
        orderBy: [{ closedAt: 'desc' }, { id: 'desc' }],
        take: RECENT,
        select: LOAN_SELECT,
      }),
    ]);
    const byState = emptyCopyStateCounts();
    for (const g of groups) byState[g.state] = g._count._all;
    const copies = Object.entries(byState)
      .filter(([state]) => state !== 'WITHDRAWN')
      .reduce((sum, [, n]) => sum + n, 0);
    const refs = await this.members.refs([...issued, ...closed]);
    const activity = (
      r: (typeof closed)[number],
      kind: LibraryActivity['kind'],
      at: Date,
    ): LibraryActivity => ({
      kind,
      at: at.toISOString(),
      loanId: r.id,
      title: r.copy.title.title,
      accessionNo: r.copy.accessionNo,
      member: this.members.view(r, refs, today).member,
    });
    const recent = [
      ...issued.map((r) => activity(r, 'ISSUED', r.issuedAt)),
      ...closed.map((r) => activity(r, r.closedAs === 'LOST' ? 'LOST' : 'RETURNED', r.closedAt!)),
    ]
      .sort((a, b) => (a.at === b.at ? b.loanId.localeCompare(a.loanId) : b.at.localeCompare(a.at)))
      .slice(0, RECENT);
    return { today, titles, copies, byState, overdue, dueToday, recent };
  }

  /**
   * GET /library/most-borrowed?from&to (P2-4.10): titles by loans issued in the range (the last
   * 30 days by default; at most 366 days, 400 past that like the leads report).
   */
  async mostBorrowed(q: LibraryReportQuery): Promise<LibraryMostBorrowed> {
    await this.access.requireCirculate();
    const tx = this.db.tx;
    const today = await this.access.today();
    const to = q.to ?? (q.from && q.from > today ? q.from : today);
    const from = q.from ?? addDays(to, -29);
    if (to > addDays(from, LIBRARY_LIMITS.reportDays - 1)) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Validation failed',
        errors: [{ path: 'from', message: `At most ${LIBRARY_LIMITS.reportDays} days` }],
      });
    }
    const groups = await tx.libraryLoan.groupBy({
      by: ['titleId'],
      where: { issuedOn: { gte: dateToDb(from), lte: dateToDb(to) } },
      _count: { titleId: true },
      orderBy: [{ _count: { titleId: 'desc' } }, { titleId: 'asc' }],
      take: MOST_BORROWED,
    });
    const titles = await tx.libraryTitle.findMany({
      where: { id: { in: groups.map((g) => g.titleId) } },
      select: { id: true, title: true, authors: true },
    });
    const byId = new Map(titles.map((t) => [t.id, t]));
    return {
      from,
      to,
      rows: groups.flatMap((g) => {
        const title = byId.get(g.titleId);
        return title ? [{ title, loans: g._count.titleId }] : [];
      }),
    };
  }

  // ─────────────────────────── Locks and reads ───────────────────────────

  /** A copy by its number, locked (404 `COPY_NOT_FOUND`). */
  private async lockCopyByNo(accessionNo: string): Promise<LockedCopy> {
    const rows = await this.db.tx.$queryRaw<CopyRow[]>`
      SELECT id, title_id, accession_no, state::text AS state, updated_at
        FROM public.library_copies WHERE accession_no = ${accessionNo} FOR UPDATE`;
    if (!rows[0]) throw copyNotFound(accessionNo);
    return lockedCopy(rows[0]);
  }

  /** A copy by id, locked (404). */
  private async lockCopyById(id: string): Promise<LockedCopy> {
    const rows = await this.db.tx.$queryRaw<CopyRow[]>`
      SELECT id, title_id, accession_no, state::text AS state, updated_at
        FROM public.library_copies WHERE id = ${id}::uuid FOR UPDATE`;
    if (!rows[0]) throw new NotFoundException('Copy not found');
    return lockedCopy(rows[0]);
  }

  /** A copy's open loan, locked (after the copy's lock), or null. */
  private async lockOpenLoan(copyId: string): Promise<LockedLoan | null> {
    const rows = await this.db.tx.$queryRaw<LoanLockRow[]>`
      SELECT id, copy_id, student_id, staff_user_id, due_on, renewals, closed_at
        FROM public.library_loans WHERE copy_id = ${copyId}::uuid AND closed_at IS NULL FOR UPDATE`;
    return rows[0] ? lockedLoan(rows[0]) : null;
  }

  /** A loan by id with its copy, the copy locked first (404). */
  private async lockLoanById(id: string): Promise<{ copy: LockedCopy; loan: LockedLoan }> {
    const head = await this.db.tx.libraryLoan.findUnique({
      where: { id },
      select: { copyId: true },
    });
    if (!head) throw new NotFoundException('Loan not found');
    const copy = await this.lockCopyById(head.copyId);
    const rows = await this.db.tx.$queryRaw<LoanLockRow[]>`
      SELECT id, copy_id, student_id, staff_user_id, due_on, renewals, closed_at
        FROM public.library_loans WHERE id = ${id}::uuid FOR UPDATE`;
    if (!rows[0]) throw new NotFoundException('Loan not found');
    return { copy, loan: lockedLoan(rows[0]) };
  }

  /** The loan after a write, as the screens show it. */
  private async result(loanId: string, today: IsoDate): Promise<LibraryLoanResult> {
    const row = await this.db.tx.libraryLoan.findUniqueOrThrow({
      where: { id: loanId },
      select: { ...LOAN_SELECT, copy: { select: { ...LOAN_SELECT.copy.select, state: true } } },
    });
    const refs = await this.members.refs([row], [row.issuedById]);
    return { loan: this.members.view(row, refs, today), copyState: row.copy.state, today };
  }
}

interface CopyRow {
  id: string;
  title_id: string;
  accession_no: string;
  state: string;
  updated_at: Date;
}

interface LoanLockRow {
  id: string;
  copy_id: string;
  student_id: string | null;
  staff_user_id: string | null;
  due_on: Date;
  renewals: number;
  closed_at: Date | null;
}

const lockedCopy = (r: CopyRow): LockedCopy => ({
  id: r.id,
  titleId: r.title_id,
  accessionNo: r.accession_no,
  state: r.state as LibraryCopyState,
  updatedAt: r.updated_at,
});

const lockedLoan = (r: LoanLockRow): LockedLoan => ({
  id: r.id,
  copyId: r.copy_id,
  studentId: r.student_id,
  staffUserId: r.staff_user_id,
  dueOn: dateFromDb(r.due_on),
  renewals: Number(r.renewals),
  closed: r.closed_at !== null,
});

function overrideAdminOnly() {
  return apiError(403, 'OVERRIDE_ADMIN_ONLY', 'Only the owner or an admin may override the rules');
}

function loanClosed() {
  return apiError(409, 'LOAN_CLOSED', 'This loan is already closed');
}
