import { Injectable, NotFoundException } from '@nestjs/common';
import {
  addDays,
  addMonths,
  dateToDb,
  leaveBalances,
  leaveYearBounds,
  leaveYearOf,
  toCsv,
  type StaffLeaveOverview,
  type StaffLeavePersonYear,
  type StaffLeaveRegister,
  type StaffLeaveRegisterCsvQuery,
} from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';
import { workingDatesOn } from './staff-leave-calendar.js';
import { StaffLeaveService, typeView } from './staff-leave.service.js';

const CSV_LABELS = {
  bn: {
    name: 'নাম',
    taken: 'নেওয়া',
    left: 'বাকি',
    total: 'মোট নেওয়া',
    pending: 'অপেক্ষায়',
    over: 'বরাদ্দের বেশি',
  },
  en: {
    name: 'Name',
    taken: 'taken',
    left: 'left',
    total: 'Total taken',
    pending: 'Pending',
    over: 'Over the allowance',
  },
} as const;

/**
 * The leave register (SL-18): the institute's year (a row per person, each type's balance), a
 * person's year, the CSV, and who is on leave today and in a month. People listed: everyone who
 * may have leave, and anyone with an application that year.
 */
@Injectable()
export class StaffLeaveRegisterService {
  constructor(
    private readonly db: Db,
    private readonly leave: StaffLeaveService,
  ) {}

  async register(year?: number): Promise<StaffLeaveRegister> {
    const tx = this.db.tx;
    const c = await this.leave.caller();
    const y = year ?? leaveYearOf(c.today);
    const { from, to } = leaveYearBounds(y);
    const rows = await tx.staffLeaveApplication.findMany({
      where: { fromDate: { lte: dateToDb(to) }, toDate: { gte: dateToDb(from) } },
      select: { userId: true, leaveTypeId: true, status: true, fromDate: true, toDate: true },
    });
    const cal = await this.leave.calendar(c, [{ from, to }, ...rows.map(rangeOfRow)]);
    const allTypes = await tx.staffLeaveType.findMany({
      orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }, { id: 'asc' }],
    });
    const apps = rows.map((r) => ({
      userId: r.userId,
      typeId: r.leaveTypeId,
      status: r.status,
      workingDates: workingDatesOn(cal, rangeOfRow(r).from, rangeOfRow(r).to),
    }));
    // Retired types only when someone has days of them that year.
    const everyone = leaveBalances({ year: y, types: allTypes, applications: apps });
    const types = allTypes.filter(
      (t, i) => t.isActive || everyone[i]!.taken > 0 || everyone[i]!.pending > 0,
    );
    const eligible = await this.leave.eligiblePeople();
    const known = new Set(eligible.map((p) => p.userId));
    const others = [...new Set(rows.map((r) => r.userId))].filter((id) => !known.has(id));
    const people = [
      ...eligible,
      ...(others.length > 0 ? await this.leave.peopleOf(others) : []).map(
        ({ eligible: _e, ...p }) => p,
      ),
    ].sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
    return {
      year: y,
      today: c.today,
      types: types.map(typeView),
      people: people.map((p) => {
        const balances = leaveBalances({
          year: y,
          types,
          applications: apps.filter((a) => a.userId === p.userId),
        });
        return {
          ...p,
          balances,
          taken: balances.reduce((n, b) => n + b.taken, 0),
          pending: balances.reduce((n, b) => n + b.pending, 0),
        };
      }),
    };
  }

  /** UTF-8 with a BOM, CRLF line ends, ASCII digits; per type what was taken and what is left. */
  async csv(q: StaffLeaveRegisterCsvQuery): Promise<{ filename: string; csv: string }> {
    const reg = await this.register(q.year);
    const l = CSV_LABELS[q.locale];
    const typeName = (t: { nameBn: string; nameEn: string | null }) =>
      q.locale === 'bn' ? t.nameBn : (t.nameEn ?? t.nameBn);
    const rows: (string | number | null)[][] = [
      [
        l.name,
        ...reg.types.flatMap((t) => [`${typeName(t)}: ${l.taken}`, `${typeName(t)}: ${l.left}`]),
        l.total,
        l.pending,
        l.over,
      ],
      ...reg.people.map((p) => [
        q.locale === 'bn' ? (p.nameBn ?? p.name) : p.name,
        ...p.balances.flatMap((b) => [b.taken, b.left]),
        p.taken,
        p.pending,
        p.balances.reduce((n, b) => n + b.over, 0),
      ]),
    ];
    return { filename: `staff-leave-${reg.year}.csv`, csv: toCsv(rows) };
  }

  /** A person's year: deciders for anyone here, anyone else only for themselves (else 404). */
  async personYear(userId: string, year?: number): Promise<StaffLeavePersonYear> {
    const c = await this.leave.caller();
    if (!c.isDecider && userId !== c.me) throw new NotFoundException('Person not found');
    const [person] = await this.leave.peopleOf([userId]);
    if (!person) throw new NotFoundException('Person not found');
    const y = year ?? leaveYearOf(c.today);
    const { eligible: _e, ...ref } = person;
    return {
      year: y,
      today: c.today,
      person: ref,
      ...(await this.leave.personYear(userId, y, c)),
    };
  }

  /** Who is on leave today and in the month (default this one). */
  async overview(month?: string): Promise<StaffLeaveOverview> {
    const c = await this.leave.caller();
    const m = month ?? c.today.slice(0, 7);
    const from = `${m}-01`;
    const to = addDays(`${addMonths(m, 1)}-01`, -1);
    return {
      today: c.today,
      month: m,
      onLeaveToday: await this.leave.onLeave(c.today, c.today, c),
      inMonth: await this.leave.onLeave(from, to, c),
    };
  }
}

const rangeOfRow = (r: { fromDate: Date; toDate: Date }) => ({
  from: r.fromDate.toISOString().slice(0, 10),
  to: r.toDate.toISOString().slice(0, 10),
});
