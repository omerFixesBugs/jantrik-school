import { Injectable, NotFoundException } from '@nestjs/common';
import { searchStudentIds, type Prisma } from '@jantrik/db';
import {
  LIBRARY_LIMITS,
  STAFF_ROLE_VALUES,
  dateFromDb,
  daysOverdue,
  libraryDaysBetween,
  loanDaysFor,
  maxLoansFor,
  toAsciiDigits,
  type IsoDate,
  type LibraryClassOption,
  type LibraryLoanView,
  type LibraryMemberDetail,
  type LibraryMemberHit,
  type LibraryMemberInput,
  type LibraryMemberKind,
  type LibraryMemberRef,
  type LibraryMembersQuery,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { LibraryAccessService } from './library-access.service.js';
import { LibrarySettingsService } from './library-settings.service.js';

const NIL_UUID = '00000000-0000-0000-0000-000000000000';
/** Members found at once, per kind. */
const HITS = 20;

/** A loan as the views read it (with its copy and title). */
export const LOAN_SELECT = {
  id: true,
  studentId: true,
  staffUserId: true,
  issuedOn: true,
  dueOn: true,
  renewals: true,
  issuedById: true,
  closedAt: true,
  closedOn: true,
  closedAs: true,
  closeNote: true,
  copy: {
    select: {
      id: true,
      accessionNo: true,
      title: { select: { id: true, title: true, authors: true } },
    },
  },
} satisfies Prisma.LibraryLoanSelect;

export type LoanRow = Prisma.LibraryLoanGetPayload<{ select: typeof LOAN_SELECT }>;

/** The people a set of loans names: members, their guardians' phones and staff roles. */
export interface MemberRefs {
  members: Map<string, LibraryMemberRef>;
  guardianPhones: Map<string, string>;
  roles: Map<string, string[]>;
  names: Awaited<ReturnType<typeof staffNames>>;
}

/** The map key of a loan's member. */
export const memberKey = (r: { studentId: string | null; staffUserId: string | null }): string =>
  r.studentId ? `S:${r.studentId}` : `T:${r.staffUserId}`;

/**
 * The library's members (phase 2 item 4, P2-4.6): every ACTIVE student with a current-year
 * enrolment and every ACTIVE staff member with a staff profile, found by name, student number or
 * class, section and roll; a member's page; and the member refs every loan view shows.
 */
@Injectable()
export class LibraryMembersService {
  constructor(
    private readonly db: Db,
    private readonly access: LibraryAccessService,
    private readonly settings: LibrarySettingsService,
  ) {}

  /** The current academic year's id (a nil id when none is current, so nothing matches). */
  async yearId(): Promise<string> {
    const year = await this.db.tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { id: true },
    });
    return year?.id ?? NIL_UUID;
  }

  /** The member refs (and phones, roles, names) for loans (and anyone else named in `extra`). */
  async refs(
    loans: { studentId: string | null; staffUserId: string | null }[],
    extraStaff: string[] = [],
  ): Promise<MemberRefs> {
    const tx = this.db.tx;
    const studentIds = [...new Set(loans.flatMap((l) => (l.studentId ? [l.studentId] : [])))];
    const staffIds = [
      ...new Set([...loans.flatMap((l) => (l.staffUserId ? [l.staffUserId] : [])), ...extraStaff]),
    ];
    const yearId = await this.yearId();
    const students = studentIds.length
      ? await tx.student.findMany({
          where: { id: { in: studentIds } },
          select: {
            id: true,
            nameBn: true,
            nameEn: true,
            studentCode: true,
            enrolments: {
              where: { academicYearId: yearId },
              take: 1,
              select: {
                roll: true,
                classLevel: { select: { id: true, nameBn: true, nameEn: true } },
                section: { select: { id: true, name: true } },
              },
            },
            guardians: {
              where: { isPrimary: true },
              take: 1,
              select: { guardian: { select: { phone: true } } },
            },
          },
        })
      : [];
    const names = await staffNames(tx, staffIds);
    const memberships = staffIds.length
      ? await tx.membership.findMany({
          where: {
            userId: { in: staffIds },
            status: 'ACTIVE',
            role: { in: [...STAFF_ROLE_VALUES] },
          },
          select: { userId: true, role: true },
        })
      : [];
    const members = new Map<string, LibraryMemberRef>();
    const guardianPhones = new Map<string, string>();
    const roles = new Map<string, string[]>();
    for (const s of students) {
      const e = s.enrolments[0];
      members.set(`S:${s.id}`, {
        kind: 'STUDENT',
        id: s.id,
        nameBn: s.nameBn,
        nameEn: s.nameEn,
        studentCode: s.studentCode,
        classLevel: e?.classLevel ?? null,
        section: e?.section ?? null,
        roll: e?.roll ?? null,
      });
      const phone = s.guardians[0]?.guardian.phone;
      if (phone) guardianPhones.set(`S:${s.id}`, phone);
    }
    for (const id of staffIds) {
      const n = names.get(id);
      members.set(`T:${id}`, staffMember(id, n));
    }
    for (const m of memberships) {
      const list = roles.get(`T:${m.userId}`) ?? [];
      list.push(m.role);
      roles.set(`T:${m.userId}`, list);
    }
    return { members, guardianPhones, roles, names };
  }

  /** A loan row as the screens show it. */
  view(r: LoanRow, refs: MemberRefs, today: IsoDate): LibraryLoanView {
    const due = dateFromDb(r.dueOn);
    const closedOn = r.closedOn ? dateFromDb(r.closedOn) : null;
    const key = memberKey(r);
    return {
      id: r.id,
      copy: { id: r.copy.id, accessionNo: r.copy.accessionNo },
      title: r.copy.title,
      member: refs.members.get(key) ?? unknownMember(r),
      issuedOn: dateFromDb(r.issuedOn),
      dueOn: due,
      renewals: r.renewals,
      issuedBy: staffRef(refs.names, r.issuedById),
      closedAt: r.closedAt?.toISOString() ?? null,
      closedOn,
      closedAs: r.closedAs,
      closeNote: r.closeNote,
      daysOverdue: closedOn
        ? Math.max(0, libraryDaysBetween(due, closedOn))
        : daysOverdue(due, today),
    };
  }

  /**
   * A borrower who may borrow now (P2-4.6): an ACTIVE, undeleted student enrolled this year, or a
   * staff member with an ACTIVE staff membership and a profile. 404 for nobody here, 422
   * `MEMBER_NOT_ACTIVE` for someone who may not borrow.
   */
  async requireActive(member: LibraryMemberInput): Promise<void> {
    const standing = await this.standing(member);
    if (standing === 'NONE') {
      throw new NotFoundException(
        member.kind === 'STUDENT' ? 'Student not found' : 'Staff member not found',
      );
    }
    if (standing === 'INACTIVE') throw memberNotActive();
  }

  /**
   * A loan's member who may still renew (P2-4.8): a member as above; anyone else, who left or
   * was deleted, is 422 `MEMBER_NOT_ACTIVE`, so their book is only returned or marked lost.
   */
  async requireStillActive(member: LibraryMemberInput): Promise<void> {
    if ((await this.standing(member)) !== 'ACTIVE') throw memberNotActive();
  }

  /** Whether the person is a member now, here but may not borrow, or not here at all. */
  private async standing(member: LibraryMemberInput): Promise<'ACTIVE' | 'INACTIVE' | 'NONE'> {
    const tx = this.db.tx;
    if (member.kind === 'STUDENT') {
      const s = await tx.student.findFirst({
        where: { id: member.id, deletedAt: null },
        select: {
          status: true,
          enrolments: {
            where: { academicYearId: await this.yearId() },
            take: 1,
            select: { id: true },
          },
        },
      });
      if (!s) return 'NONE';
      return s.status === 'ACTIVE' && s.enrolments.length > 0 ? 'ACTIVE' : 'INACTIVE';
    }
    const profile = await tx.staffProfile.findUnique({
      where: { tenantId_userId: { tenantId: this.access.tenantId, userId: member.id } },
      select: { id: true },
    });
    if (!profile) return 'NONE';
    const active = await tx.membership.findFirst({
      where: { userId: member.id, status: 'ACTIVE', role: { in: [...STAFF_ROLE_VALUES] } },
      select: { id: true },
    });
    return active ? 'ACTIVE' : 'INACTIVE';
  }

  /** The `where` of a member's loans. */
  static whereMember(kind: LibraryMemberKind, id: string): Prisma.LibraryLoanWhereInput {
    return kind === 'STUDENT' ? { studentId: id } : { staffUserId: id };
  }

  /** GET /library/classes (OWNER/ADMIN and keepers): the active classes with this year's sections. */
  async classes(): Promise<LibraryClassOption[]> {
    await this.access.requireCirculate();
    const yearId = await this.yearId();
    const rows = await this.db.tx.classLevel.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        nameBn: true,
        nameEn: true,
        sections: {
          where: { academicYearId: yearId, isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true },
        },
      },
    });
    return rows;
  }

  // ─────────────────────────── Finding members ───────────────────────────

  /** GET /library/members (OWNER/ADMIN and keepers). */
  async search(q: LibraryMembersQuery): Promise<LibraryMemberHit[]> {
    await this.access.requireCirculate();
    const tx = this.db.tx;
    const yearId = await this.yearId();
    const byRoll = q.classLevelId || q.sectionId || q.roll !== undefined;
    const hits: { studentId: string | null; staffUserId: string | null }[] = [];

    if (q.kind !== 'STAFF' && (q.q || byRoll)) {
      const ids = q.q ? await searchStudentIds(tx, { term: toAsciiDigits(q.q), limit: 200 }) : null;
      if (!ids || ids.length > 0) {
        const enrolments = await tx.enrolment.findMany({
          where: {
            academicYearId: yearId,
            ...(ids ? { studentId: { in: ids } } : {}),
            ...(q.classLevelId ? { classLevelId: q.classLevelId } : {}),
            ...(q.sectionId ? { sectionId: q.sectionId } : {}),
            ...(q.roll !== undefined ? { roll: q.roll } : {}),
            student: { status: 'ACTIVE', deletedAt: null },
          },
          orderBy: [{ classLevel: { sortOrder: 'asc' } }, { roll: 'asc' }, { studentId: 'asc' }],
          take: HITS,
          select: { studentId: true },
        });
        hits.push(...enrolments.map((e) => ({ studentId: e.studentId, staffUserId: null })));
      }
    }
    if (q.kind !== 'STUDENT' && q.q && !byRoll) {
      const term = q.q;
      const profiles = await tx.staffProfile.findMany({
        where: {
          OR: [
            { name: { contains: term, mode: 'insensitive' } },
            { nameBn: { contains: term, mode: 'insensitive' } },
          ],
        },
        orderBy: [{ name: 'asc' }, { userId: 'asc' }],
        take: 100,
        select: { userId: true },
      });
      const active = new Set(
        (
          await tx.membership.findMany({
            where: {
              userId: { in: profiles.map((p) => p.userId) },
              status: 'ACTIVE',
              role: { in: [...STAFF_ROLE_VALUES] },
            },
            select: { userId: true },
          })
        ).map((m) => m.userId),
      );
      hits.push(
        ...profiles
          .filter((p) => active.has(p.userId))
          .slice(0, HITS)
          .map((p) => ({ studentId: null, staffUserId: p.userId })),
      );
    }
    if (hits.length === 0) return [];
    const refs = await this.refs(hits);
    const counts = await this.openCounts(hits, await this.access.today());
    return hits.map((h) => {
      const key = memberKey(h);
      return {
        ...(refs.members.get(key) ?? unknownMember(h)),
        openLoans: counts.get(key)?.open ?? 0,
        overdueLoans: counts.get(key)?.overdue ?? 0,
        roles: refs.roles.get(key) ?? [],
      };
    });
  }

  /** Open and late loans per member. */
  private async openCounts(
    members: { studentId: string | null; staffUserId: string | null }[],
    today: IsoDate,
  ): Promise<Map<string, { open: number; overdue: number }>> {
    const studentIds = members.flatMap((m) => (m.studentId ? [m.studentId] : []));
    const staffIds = members.flatMap((m) => (m.staffUserId ? [m.staffUserId] : []));
    const open = await this.db.tx.libraryLoan.findMany({
      where: {
        closedAt: null,
        OR: [{ studentId: { in: studentIds } }, { staffUserId: { in: staffIds } }],
      },
      select: { studentId: true, staffUserId: true, dueOn: true },
    });
    const out = new Map<string, { open: number; overdue: number }>();
    for (const l of open) {
      const key = memberKey(l);
      const c = out.get(key) ?? { open: 0, overdue: 0 };
      c.open += 1;
      if (dateFromDb(l.dueOn) < today) c.overdue += 1;
      out.set(key, c);
    }
    return out;
  }

  // ─────────────────────────── A member's page ───────────────────────────

  /** GET /library/members/students/:id and /staff/:userId (OWNER/ADMIN and keepers). */
  async detail(kind: LibraryMemberKind, id: string): Promise<LibraryMemberDetail> {
    await this.access.requireCirculate();
    const tx = this.db.tx;
    let active: boolean;
    if (kind === 'STUDENT') {
      const s = await tx.student.findFirst({
        where: { id, deletedAt: null },
        select: {
          status: true,
          enrolments: { where: { academicYearId: await this.yearId() }, select: { id: true } },
        },
      });
      if (!s) throw new NotFoundException('Student not found');
      active = s.status === 'ACTIVE' && s.enrolments.length > 0;
    } else {
      const profile = await tx.staffProfile.findUnique({
        where: { tenantId_userId: { tenantId: this.access.tenantId, userId: id } },
        select: { id: true },
      });
      if (!profile) throw new NotFoundException('Staff member not found');
      active =
        (await tx.membership.findFirst({
          where: { userId: id, status: 'ACTIVE', role: { in: [...STAFF_ROLE_VALUES] } },
          select: { id: true },
        })) !== null;
    }
    const where = LibraryMembersService.whereMember(kind, id);
    const [open, history, historyTotal] = await Promise.all([
      tx.libraryLoan.findMany({
        where: { ...where, closedAt: null },
        orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
        select: LOAN_SELECT,
      }),
      tx.libraryLoan.findMany({
        where: { ...where, closedAt: { not: null } },
        orderBy: [{ closedAt: 'desc' }, { id: 'desc' }],
        take: LIBRARY_LIMITS.history,
        select: LOAN_SELECT,
      }),
      tx.libraryLoan.count({ where: { ...where, closedAt: { not: null } } }),
    ]);
    const today = await this.access.today();
    const self =
      kind === 'STUDENT'
        ? { studentId: id, staffUserId: null }
        : { studentId: null, staffUserId: id };
    const refs = await this.refs(
      [self, ...open, ...history],
      [...open, ...history].map((l) => l.issuedById),
    );
    const rules = await this.settings.rules();
    const key = memberKey(self);
    const openViews = open.map((l) => this.view(l, refs, today));
    return {
      ...(refs.members.get(key) ?? unknownMember(self)),
      openLoans: open.length,
      overdueLoans: openViews.filter((l) => l.daysOverdue > 0).length,
      roles: refs.roles.get(key) ?? [],
      active,
      maxLoans: maxLoansFor(rules, kind),
      loanDays: loanDaysFor(rules, kind),
      open: openViews,
      history: history.map((l) => this.view(l, refs, today)),
      historyTotal,
      guardianPhone: refs.guardianPhones.get(key) ?? null,
      today,
    };
  }
}

function memberNotActive() {
  return apiError(422, 'MEMBER_NOT_ACTIVE', 'This person may not borrow now', { field: 'member' });
}

function staffMember(
  id: string,
  n: { name: string; nameBn: string | null } | undefined,
): LibraryMemberRef {
  return {
    kind: 'STAFF',
    id,
    nameBn: n?.nameBn ?? null,
    nameEn: n?.name ?? null,
    studentCode: null,
    classLevel: null,
    section: null,
    roll: null,
  };
}

/** A member the refs did not load (not expected): the id alone. */
function unknownMember(r: {
  studentId: string | null;
  staffUserId: string | null;
}): LibraryMemberRef {
  return r.studentId
    ? {
        kind: 'STUDENT',
        id: r.studentId,
        nameBn: null,
        nameEn: null,
        studentCode: null,
        classLevel: null,
        section: null,
        roll: null,
      }
    : staffMember(r.staffUserId ?? '', undefined);
}
