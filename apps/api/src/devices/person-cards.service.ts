import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type TenantTx } from '@jantrik/db';
import {
  CARD_MAX_ACTIVE,
  CARDS_PAGE_SIZE,
  STAFF_ROLE_VALUES,
  normalizeCardNo,
  type AddCardResult,
  type CardAssignList,
  type CardAssignPerson,
  type CardEndReason,
  type CardHoldRefusal,
  type CardListStatus,
  type DevicePersonKind,
  type DevicePersonRef,
  type KioskCardFormat,
  type PersonCards,
  type PersonCardsList,
  type PersonCardView,
} from '@jantrik/shared';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import {
  DevicePeopleRoster,
  isUniqueViolation,
  personColumns,
  personKey,
  staffPersonRef,
  studentRef,
} from './device-people-roster.js';
import { DevicePeopleService } from './device-people.service.js';

/** Audit entities: one card (added, ended), and a CSV upload's batch. */
export const PERSON_CARD = 'person_card';
export const PERSON_CARDS_BATCH = 'person_cards_batch';

/** A card with its holder (names from students and staff_profiles only) and their class now. */
export const CARD_SELECT = {
  id: true,
  cardNo: true,
  note: true,
  studentId: true,
  staffUserId: true,
  createdAt: true,
  createdById: true,
  updatedAt: true,
  endedAt: true,
  endedById: true,
  endReason: true,
  student: {
    select: {
      id: true,
      nameBn: true,
      nameEn: true,
      studentCode: true,
      deletedAt: true,
      enrolments: {
        where: { academicYear: { isCurrent: true } },
        take: 1,
        select: {
          classLevel: { select: { id: true, nameBn: true, nameEn: true } },
          section: { select: { id: true, name: true } },
        },
      },
    },
  },
  staffProfile: { select: { userId: true, name: true, nameBn: true } },
} satisfies Prisma.PersonCardSelect;
export type CardRow = Prisma.PersonCardGetPayload<{ select: typeof CARD_SELECT }>;

/** The holder of a card row (always someone of this institute: the keys are composite). */
export const cardHolder = (r: CardRow): DevicePersonRef =>
  r.student ? studentRef(r.student) : staffPersonRef(r.staffUserId!, r.staffProfile!);
export const cardKey = (r: { studentId: string | null; staffUserId: string | null }) =>
  r.studentId ? personKey('STUDENT', r.studentId) : personKey('STAFF', r.staffUserId!);

/** 409 CARD_TAKEN: the number has an active holder here (maybe the person themselves). */
export const cardTaken = (holder: DevicePersonRef | null) =>
  apiError(409, 'CARD_TAKEN', 'Someone here holds this card', { holder });

/** Card rows → views, naming who added and ended them (one query for the names). */
export async function cardViews(tx: TenantTx, rows: CardRow[]): Promise<PersonCardView[]> {
  const ids = new Set<string>();
  for (const r of rows) {
    ids.add(r.createdById);
    if (r.endedById) ids.add(r.endedById);
  }
  const names = await staffNames(tx, [...ids]);
  return rows.map((r) => {
    const enrolment = r.student?.enrolments[0];
    return {
      id: r.id,
      cardNo: r.cardNo,
      note: r.note,
      holder: cardHolder(r),
      classLevel: enrolment?.classLevel ?? null,
      section: enrolment?.section ?? null,
      createdAt: r.createdAt.toISOString(),
      createdBy: staffRef(names, r.createdById),
      endedAt: r.endedAt?.toISOString() ?? null,
      endedBy: r.endedById ? staffRef(names, r.endedById) : null,
      endReason: r.endReason,
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

/**
 * RFID cards (phase 2 item 9b-1, P2-9.2, P2-9.5): OWNER/ADMIN find, add and end the cards students
 * and staff hold. Adding takes the institute's device-people lock first (as every device-ID write
 * does), so the checks (who holds the number, how many cards the person has, their device ID) and
 * the write see one another whole; the partial unique index is the last guard. A person without a
 * device ID gets the default one through DevicePeopleService. Card numbers are read only here.
 */
@Injectable()
export class PersonCardsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly settings: AttendanceSettingsService,
    private readonly roster: DevicePeopleRoster,
    private readonly people: DevicePeopleService,
  ) {}

  /** The institute's card format (DECIMAL by default). */
  async format(): Promise<KioskCardFormat> {
    return (await this.settings.load()).settings.kioskCardFormat;
  }

  /**
   * Newest first, CARDS_PAGE_SIZE a page. `q` finds a card number (its digits anywhere, or the
   * number it normalises to), a name or a student code.
   */
  async list(query: {
    q?: string;
    status: CardListStatus;
    kind?: DevicePersonKind;
    page: number;
  }): Promise<PersonCardsList> {
    const tx = this.db.tx;
    const cardFormat = await this.format();
    const where: Prisma.PersonCardWhereInput = {
      ...(query.status === 'ACTIVE'
        ? { endedAt: null }
        : query.status === 'ENDED'
          ? { endedAt: { not: null } }
          : {}),
      ...(query.kind === 'STUDENT'
        ? { studentId: { not: null } }
        : query.kind === 'STAFF'
          ? { staffUserId: { not: null } }
          : {}),
      ...(query.q ? { OR: searchClauses(query.q, cardFormat) } : {}),
    };
    const total = await tx.personCard.count({ where });
    const rows = await tx.personCard.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * CARDS_PAGE_SIZE,
      take: CARDS_PAGE_SIZE,
      select: CARD_SELECT,
    });
    return {
      cards: await cardViews(tx, rows),
      total,
      page: query.page,
      pageSize: CARDS_PAGE_SIZE,
      cardFormat,
    };
  }

  /**
   * One person's cards: active (oldest first) and ended (newest ending first). Someone who can hold
   * no new card is shown with `canHold` false and why (`cannotHold`): a deleted student, a student
   * without a device ID outside this year's roster, a former staff member. Someone not of this
   * institute is 404.
   */
  async person(input: { studentId?: string; staffUserId?: string }): Promise<PersonCards> {
    const tx = this.db.tx;
    const columns = input.studentId
      ? { studentId: input.studentId }
      : { staffUserId: input.staffUserId! };
    const id = await tx.devicePerson.findFirst({ where: columns, select: { deviceUserId: true } });
    let person: DevicePersonRef;
    let cannotHold: CardHoldRefusal | null = null;
    if (input.studentId) {
      const s = await tx.student.findFirst({
        where: { id: input.studentId },
        select: { id: true, nameBn: true, nameEn: true, studentCode: true, deletedAt: true },
      });
      if (!s) throw new NotFoundException('Student not found');
      person = studentRef(s);
      if (s.deletedAt !== null) cannotHold = 'DELETED';
      else if (!id && !(await this.inRoster(s.id))) cannotHold = 'NOT_IN_ROSTER';
    } else {
      const p = await tx.staffProfile.findFirst({
        where: { userId: input.staffUserId },
        select: { userId: true, name: true, nameBn: true },
      });
      if (!p) throw new NotFoundException('Staff member not found');
      person = staffPersonRef(p.userId, p);
      if (!(await this.roster.activeStaffRoles([p.userId])).has(p.userId)) cannotHold = 'NOT_STAFF';
    }
    const rows = await tx.personCard.findMany({
      where: columns,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CARD_SELECT,
    });
    const views = await cardViews(tx, rows);
    return {
      person,
      deviceUserId: id?.deviceUserId ?? null,
      canHold: cannotHold === null,
      cannotHold,
      active: views.filter((v) => v.endedAt === null),
      ended: views
        .filter((v) => v.endedAt !== null)
        .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!)),
      cardFormat: await this.format(),
      maxActive: CARD_MAX_ACTIVE,
    };
  }

  /**
   * Tap to assign's list (P2-9.5 (3), P2-9.17): this year's active sections for the picker and,
   * when asked, a section's active students in roll order (then by code) or the active staff as
   * the people screen lists them, each with their device ID and active cards. A section that is
   * not one of this year's active ones here is 404.
   */
  async assignList(query: { sectionId?: string; staff: boolean }): Promise<CardAssignList> {
    const tx = this.db.tx;
    const sections = await tx.section.findMany({
      where: { academicYear: { isCurrent: true }, isActive: true },
      orderBy: [{ classLevel: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        classLevel: { select: { id: true, nameBn: true, nameEn: true } },
      },
    });
    const listed: Omit<CardAssignPerson, 'deviceUserId' | 'cards'>[] = [];
    if (query.sectionId !== undefined) {
      if (!sections.some((s) => s.id === query.sectionId)) {
        throw new NotFoundException('Section not found');
      }
      const enrolments = await tx.enrolment.findMany({
        where: {
          sectionId: query.sectionId,
          academicYear: { isCurrent: true },
          student: { deletedAt: null, status: 'ACTIVE' },
        },
        orderBy: [{ roll: { sort: 'asc', nulls: 'last' } }, { student: { studentCode: 'asc' } }],
        select: {
          roll: true,
          student: { select: { id: true, nameBn: true, nameEn: true, studentCode: true } },
        },
      });
      for (const e of enrolments) {
        listed.push({ person: studentRef(e.student), roll: e.roll, roles: [] });
      }
    } else if (query.staff) {
      const profiles = await tx.staffProfile.findMany({
        orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
        select: { userId: true, name: true, nameBn: true },
      });
      const roles = await this.roster.activeStaffRoles(profiles.map((p) => p.userId));
      for (const p of profiles) {
        const mine = roles.get(p.userId);
        if (!mine) continue;
        listed.push({
          person: staffPersonRef(p.userId, p),
          roll: null,
          roles: STAFF_ROLE_VALUES.filter((r) => mine.has(r)),
        });
      }
    }
    const studentIds = listed.flatMap((l) => (l.person.kind === 'STUDENT' ? [l.person.id] : []));
    const staffIds = listed.flatMap((l) => (l.person.kind === 'STAFF' ? [l.person.id] : []));
    const among = { OR: [{ studentId: { in: studentIds } }, { staffUserId: { in: staffIds } }] };
    const ids =
      listed.length === 0
        ? []
        : await tx.devicePerson.findMany({
            where: among,
            select: { deviceUserId: true, studentId: true, staffUserId: true },
          });
    const cards =
      listed.length === 0
        ? []
        : await tx.personCard.findMany({
            where: { ...among, endedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, cardNo: true, updatedAt: true, studentId: true, staffUserId: true },
          });
    const idOf = new Map(ids.map((r) => [cardKey(r), r.deviceUserId]));
    const cardsOf = new Map<string, CardAssignPerson['cards']>();
    for (const c of cards) {
      const list = cardsOf.get(cardKey(c)) ?? [];
      list.push({ id: c.id, cardNo: c.cardNo, updatedAt: c.updatedAt.toISOString() });
      cardsOf.set(cardKey(c), list);
    }
    const keyOf = (p: DevicePersonRef) => personKey(p.kind, p.id);
    return {
      sections,
      people: listed.map((l) => ({
        ...l,
        deviceUserId: idOf.get(keyOf(l.person)) ?? null,
        cards: cardsOf.get(keyOf(l.person)) ?? [],
      })),
      cardFormat: await this.format(),
      maxActive: CARD_MAX_ACTIVE,
    };
  }

  /**
   * Add a card (P2-9.2): the number normalised with the institute's format (422 CARD_FORMAT); one
   * with an active holder is 409 CARD_TAKEN, naming them; a fourth active card is 409 CARD_LIMIT;
   * someone without a device ID gets the default one, or 409 DEVICE_ID_NEEDED when it is not free
   * (409 NOT_IN_ROSTER for a student outside this year's roster, who has no default).
   */
  async add(input: {
    studentId?: string;
    staffUserId?: string;
    cardNo: string;
    note: string | null;
  }): Promise<AddCardResult> {
    const tx = this.db.tx;
    await this.roster.lock();
    const key = input.studentId
      ? await this.people.studentKey(input.studentId)
      : await this.people.staffKey(input.staffUserId!);
    const cardNo = normalizeCardNo(input.cardNo, await this.format());
    if (cardNo === null) throw apiError(422, 'CARD_FORMAT', 'Not a card number');
    const held = await tx.personCard.findFirst({
      where: { cardNo, endedAt: null },
      select: CARD_SELECT,
    });
    if (held) throw cardTaken(cardHolder(held));
    const columns = personColumns(key);
    const active = await tx.personCard.count({ where: { ...columns, endedAt: null } });
    if (active >= CARD_MAX_ACTIVE) {
      throw apiError(409, 'CARD_LIMIT', `At most ${CARD_MAX_ACTIVE} active cards a person`, {
        max: CARD_MAX_ACTIVE,
      });
    }
    const ids = await this.people.idsFor([key]);
    const current = ids.current.get(key);
    const given = current === undefined ? ids.defaults.get(key) : undefined;
    if (current === undefined && input.studentId && !(await this.inRoster(input.studentId))) {
      throw apiError(
        409,
        'NOT_IN_ROSTER',
        "Not in this year's roster and no device ID: make the student active and enrol them first",
      );
    }
    if (current === undefined && given === undefined) {
      throw apiError(
        409,
        'DEVICE_ID_NEEDED',
        'No device ID, and the default one is not free: set an ID first',
      );
    }
    const me = this.context.requirePrincipal();
    let row: CardRow;
    try {
      row = await tx.personCard.create({
        data: {
          tenantId: me.tenantId!,
          ...columns,
          cardNo,
          note: input.note,
          createdById: me.userId,
        },
        select: CARD_SELECT,
      });
    } catch (error) {
      // The lock makes this unlikely; the index is the real guard.
      if (isUniqueViolation(error)) throw cardTaken(null);
      throw error;
    }
    const queued =
      given === undefined ? 0 : await this.people.giveDefaults([{ key, deviceUserId: given }]);
    await this.audit.record({
      entity: PERSON_CARD,
      entityId: row.id,
      action: 'CREATE',
      newValues: { ...columns, cardNo, note: input.note },
    });
    const [card] = await cardViews(tx, [row]);
    return {
      card: card!,
      deviceUserId: (current ?? given)!,
      deviceIdGiven: given !== undefined,
      queued,
    };
  }

  /** Whether the student is on this year's roster (ACTIVE, not deleted, enrolled this year). */
  private async inRoster(studentId: string): Promise<boolean> {
    const n = await this.db.tx.enrolment.count({
      where: {
        studentId,
        academicYear: { isCurrent: true },
        student: { deletedAt: null, status: 'ACTIVE' },
      },
    });
    return n > 0;
  }

  /**
   * End a card with a reason (its row stays). Only from the copy last read: another `updatedAt`
   * is 409 STALE; a card ended already is 409 CARD_ENDED; another institute's is 404.
   */
  async end(
    id: string,
    input: { reason: CardEndReason; updatedAt: string },
  ): Promise<PersonCardView> {
    const tx = this.db.tx;
    const me = this.context.requirePrincipal();
    // Compare-and-set on the version read: one statement, so two admins cannot both end it.
    const { count } = await tx.personCard.updateMany({
      where: { id, endedAt: null, updatedAt: new Date(input.updatedAt) },
      data: { endedAt: new Date(), endedById: me.userId, endReason: input.reason },
    });
    const row = await tx.personCard.findFirst({ where: { id }, select: CARD_SELECT });
    if (!row) throw new NotFoundException('Card not found');
    if (count === 0) {
      if (row.endedAt !== null) throw apiError(409, 'CARD_ENDED', 'This card was ended already');
      throw apiError(409, 'STALE', 'Someone changed this card meanwhile: reload and try again');
    }
    await this.audit.record({
      entity: PERSON_CARD,
      entityId: row.id,
      action: 'UPDATE',
      oldValues: { endedAt: null },
      newValues: {
        ...personColumns(cardKey(row)),
        cardNo: row.cardNo,
        endedAt: row.endedAt!.toISOString(),
        endReason: input.reason,
      },
    });
    const [view] = await cardViews(tx, [row]);
    return view!;
  }
}

/** A search's ways in: the card number (digits, or as normalised), names and student codes. */
function searchClauses(q: string, format: KioskCardFormat): Prisma.PersonCardWhereInput[] {
  const text = { contains: q, mode: 'insensitive' as const };
  const out: Prisma.PersonCardWhereInput[] = [
    { student: { OR: [{ nameBn: text }, { nameEn: text }, { studentCode: text }] } },
    { staffProfile: { OR: [{ name: text }, { nameBn: text }] } },
  ];
  const digits = q.replace(/[\s:-]/g, '');
  if (/^\d+$/.test(digits)) {
    out.push({ cardNo: { contains: digits.replace(/^0+(?=\d)/, '') } });
  }
  const normalised = normalizeCardNo(q, format);
  if (normalised !== null) out.push({ cardNo: normalised });
  return out;
}
