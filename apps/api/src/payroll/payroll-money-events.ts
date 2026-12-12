import { Injectable, Module } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  addDays,
  advanceNumber,
  dateFromDb,
  dateToDb,
  payslipNumber,
  postingKey,
  todayAt,
  type IsoDate,
  type OpeningPayrollByHandReason,
  type PayrollPayoutMethod,
  type PostingSource,
} from '@jantrik/shared';
import {
  MONEY_EVENT_RANK,
  afterPosition,
  firstRows,
  type MoneyEventPageQuery,
  type MoneyEventRow,
} from '../common/money-event-page.js';
import { Db } from '../tenancy/db.service.js';

interface EventBase {
  /** `payroll-payslip:<id>`, `payroll-payout-void:<id>`, … */
  key: string;
  isVoid: boolean;
  /** The payslip, payout or repayment. */
  sourceId: string;
  /** When it happened: issued (a payslip), written (a payout, a repayment), or voided. */
  at: Date;
  /** Its day in the books: the approval's or the paid day, or the void's day. */
  day: IsoDate;
  /** The entry's own day, for a void too. */
  originalDay: IsoDate;
  /** Whether the entry is void now. */
  voidNow: boolean;
  amountPaisa: number;
  /** The fund in the books that pays it (null: the General fund). */
  fundId: string | null;
  employeeCode: string;
}

/** An issued payslip: its accrual journal (PB-9). `amountPaisa` is the gross. */
export interface PayslipEvent extends EventBase {
  kind: 'PAYSLIP';
  number: string;
  month: string;
  /** Each earning line (componentId null: a line by hand). */
  earnings: { componentId: string | null; amountPaisa: number }[];
  netPaisa: number;
  /**
   * Each advance recovery, in the fund its advance was given from (PB-29; null: the General fund;
   * review round 1 of #84): the books put it in that fund.
   */
  recoveries: { fundId: string | null; amountPaisa: number }[];
  otherDeductionsPaisa: number;
}

/** A payout, of a payslip's net or of an advance given. */
export interface PayoutEvent extends EventBase {
  kind: 'PAYOUT';
  target: 'PAYSLIP' | 'ADVANCE';
  method: PayrollPayoutMethod;
  /** The payslip's or the advance's number. */
  number: string;
}

/** An advance repaid in cash (or by bank, bKash, Nagad). */
export interface RepaymentEvent extends EventBase {
  kind: 'REPAYMENT';
  method: PayrollPayoutMethod;
  number: string;
}

/**
 * Whether a payroll audit entry is a write that gives the books an event (4c; review round 1 of
 * #84, PB-73): a run's approval (it issues the payslips), a payslip's void, a payout or its void
 * (an advance's too: an advance's money is its payout's entry) and a repayment or its void. The
 * books' queue runs after one of them commits; a draft's changes, a status kept in step (settled)
 * and the rest never queue a run (the nightly run catches anything missed).
 */
export function isPayrollMoneyWrite(entry: {
  entity: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  newValues?: unknown;
}): boolean {
  const status =
    entry.newValues && typeof entry.newValues === 'object'
      ? (entry.newValues as { status?: unknown }).status
      : undefined;
  switch (entry.entity) {
    case 'payroll_run':
      return entry.action === 'UPDATE' && status === 'APPROVED';
    case 'payroll_payslip':
      return entry.action === 'UPDATE' && status === 'VOID';
    case 'payroll_payout':
    case 'payroll_advance_repayment':
      return true;
    default:
      return false;
  }
}

/** A payroll money event, as the books post it (build program item 4c). */
export type PayrollMoneyEvent = PayslipEvent | PayoutEvent | RepaymentEvent;

/**
 * Payroll's part of the opening balances, as `PayrollMoneyEvents.opening` reads it (fund null:
 * the General fund); the books name the funds and the accounts (`OpeningPayrollView`).
 */
export interface PayrollOpening {
  advances: { fundId: string | null; outstandingPaisa: number; advances: number }[];
  payable: { fundId: string | null; payablePaisa: number; payslips: number }[];
  byHand: {
    advanceId: string;
    number: string;
    employeeCode: string;
    fundId: string | null;
    reason: OpeningPayrollByHandReason;
    givenOn: IsoDate;
    voidedOn: IsoDate | null;
    amountPaisa: number;
    recoveredBeforePaisa: number;
  }[];
}

/** An earning component, for the books' map of where its expense goes. */
export interface PayrollComponentInfo {
  id: string;
  nameBn: string;
  nameEn: string | null;
  isActive: boolean;
}

const payslipInclude = {
  lines: {
    select: {
      kind: true,
      source: true,
      componentId: true,
      amountPaisa: true,
      advance: { select: { fundId: true } },
    },
  },
} as const;
const payoutInclude = {
  employee: { select: { employeeCode: true } },
  payslip: { select: { fundId: true, year: true, number: true } },
  advance: { select: { fundId: true, year: true, number: true } },
} as const;
const repaymentInclude = {
  employee: { select: { employeeCode: true } },
  advance: { select: { fundId: true, year: true, number: true } },
} as const;
type PayslipRow = Prisma.PayrollPayslipGetPayload<{ include: typeof payslipInclude }>;
type PayoutRow = Prisma.PayrollPayoutGetPayload<{ include: typeof payoutInclude }>;
type RepaymentRow = Prisma.PayrollAdvanceRepaymentGetPayload<{ include: typeof repaymentInclude }>;

/**
 * Payroll's money events, read for the books (build program item 4c, docs/accounts.md →
 * Posting). Read only: payroll's own writes are untouched; the books find issued payslips,
 * payouts, repayments and their voids here, in the caller's transaction (RLS: the institute's
 * own), a page at a time, as the fees' and the donations' readers.
 */
@Injectable()
export class PayrollMoneyEvents {
  constructor(private readonly db: Db) {}

  private base(
    source: PostingSource,
    voidSource: PostingSource,
    r: { id: string; status: string; voidedAt: Date | null },
    isVoid: boolean,
    at: Date,
    day: IsoDate,
    originalDay: IsoDate,
  ) {
    return {
      key: postingKey(isVoid ? voidSource : source, r.id),
      isVoid,
      sourceId: r.id,
      at: isVoid ? r.voidedAt! : at,
      day,
      originalDay,
      voidNow: r.status === 'VOID',
    };
  }

  private payslipEvent(p: PayslipRow, isVoid: boolean, day: IsoDate, tz: string): PayslipEvent {
    const earnings = p.lines
      .filter((l) => l.kind === 'EARNING')
      .map((l) => ({ componentId: l.componentId, amountPaisa: l.amountPaisa }));
    const recoveries = p.lines
      .filter((l) => l.kind === 'DEDUCTION' && l.source === 'ADVANCE_RECOVERY')
      .map((l) => ({
        fundId: l.advance ? l.advance.fundId : p.fundId,
        amountPaisa: l.amountPaisa,
      }));
    const other = p.lines
      .filter((l) => l.kind === 'DEDUCTION' && l.source !== 'ADVANCE_RECOVERY')
      .reduce((s, l) => s + l.amountPaisa, 0);
    return {
      ...this.base(
        'payroll-payslip',
        'payroll-payslip-void',
        p,
        isVoid,
        p.issuedAt!,
        day,
        todayAt(tz, p.issuedAt!),
      ),
      kind: 'PAYSLIP',
      amountPaisa: p.grossPaisa,
      fundId: p.fundId,
      employeeCode: p.employeeCode,
      number: payslipNumber(p.year!, p.number!),
      month: dateFromDb(p.period).slice(0, 7),
      earnings,
      netPaisa: p.netPaisa,
      recoveries,
      otherDeductionsPaisa: other,
    };
  }

  private payoutEvent(o: PayoutRow, isVoid: boolean, day: IsoDate): PayoutEvent {
    const of = o.payslip ?? o.advance!;
    return {
      ...this.base(
        'payroll-payout',
        'payroll-payout-void',
        o,
        isVoid,
        o.createdAt,
        day,
        dateFromDb(o.paidOn),
      ),
      kind: 'PAYOUT',
      target: o.payslip ? 'PAYSLIP' : 'ADVANCE',
      amountPaisa: o.amountPaisa,
      fundId: of.fundId,
      employeeCode: o.employee.employeeCode,
      method: o.method,
      number: o.payslip
        ? payslipNumber(o.payslip.year!, o.payslip.number!)
        : advanceNumber(o.advance!.year, o.advance!.number),
    };
  }

  private repaymentEvent(r: RepaymentRow, isVoid: boolean, day: IsoDate): RepaymentEvent {
    return {
      ...this.base(
        'payroll-repayment',
        'payroll-repayment-void',
        r,
        isVoid,
        r.createdAt,
        day,
        dateFromDb(r.paidOn),
      ),
      kind: 'REPAYMENT',
      amountPaisa: r.amountPaisa,
      fundId: r.advance.fundId,
      employeeCode: r.employee.employeeCode,
      method: r.method,
      number: advanceNumber(r.advance.year, r.advance.number),
    };
  }

  /**
   * One page of events after `after` (oldest first, at most `limit` rows): payslips issued, and
   * payouts and repayments written, at or after `since` (all when null) on or after `fromDay`;
   * voids made at or after `since`, also of entries from before `fromDay`; a row whose event day
   * is before `fromDay` (in the institute's timezone) is read with no event. One stream after
   * another, never two queries at once in one transaction.
   */
  async page(q: MoneyEventPageQuery): Promise<MoneyEventRow<PayrollMoneyEvent>[]> {
    const tx = this.db.tx;
    // A day is in the institute's timezone: a day early is early enough for any of them.
    const dayBefore = dateToDb(addDays(q.fromDay, -1));
    const stampSince = q.since && q.since > dayBefore ? q.since : dayBefore;
    const pages: MoneyEventRow<PayrollMoneyEvent>[][] = [];
    const voidsOf = <R extends { id: string; voidedAt: Date | null }>(
      rows: R[],
      rank: number,
      event: (r: R, day: IsoDate) => PayrollMoneyEvent,
    ) =>
      rows.map((r) => {
        const day = todayAt(q.timezone, r.voidedAt!);
        return {
          pos: { at: r.voidedAt!, rank, id: r.id },
          event: day >= q.fromDay ? event(r, day) : null,
        };
      });

    // Payslips: issued (the approval's day), and voided.
    const slipRank = MONEY_EVENT_RANK['payroll-payslip'];
    const issued = await tx.payrollPayslip.findMany({
      where: {
        AND: [
          { status: { in: ['ISSUED', 'VOID'] }, grossPaisa: { gt: 0 } },
          { issuedAt: { gte: stampSince } },
          afterPosition('issuedAt', slipRank, q.after),
        ],
      },
      orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      include: payslipInclude,
    });
    pages.push(
      issued.map((p) => {
        const day = todayAt(q.timezone, p.issuedAt!);
        return {
          pos: { at: p.issuedAt!, rank: slipRank, id: p.id },
          event: day >= q.fromDay ? this.payslipEvent(p, false, day, q.timezone) : null,
        };
      }),
    );
    const slipVoidRank = MONEY_EVENT_RANK['payroll-payslip-void'];
    const slipVoids = await tx.payrollPayslip.findMany({
      where: {
        AND: [
          { status: 'VOID', grossPaisa: { gt: 0 } },
          { voidedAt: { gte: stampSince } },
          afterPosition('voidedAt', slipVoidRank, q.after),
        ],
      },
      orderBy: [{ voidedAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      include: payslipInclude,
    });
    pages.push(
      voidsOf(slipVoids, slipVoidRank, (p, day) => this.payslipEvent(p, true, day, q.timezone)),
    );

    // Payouts (of a payslip or an advance), and their voids.
    const payoutRank = MONEY_EVENT_RANK['payroll-payout'];
    const payouts = await tx.payrollPayout.findMany({
      where: {
        AND: [
          { paidOn: { gte: dateToDb(q.fromDay) } },
          q.since ? { createdAt: { gte: q.since } } : {},
          afterPosition('createdAt', payoutRank, q.after),
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      include: payoutInclude,
    });
    pages.push(
      payouts.map((o) => ({
        pos: { at: o.createdAt, rank: payoutRank, id: o.id },
        event: this.payoutEvent(o, false, dateFromDb(o.paidOn)),
      })),
    );
    const payoutVoidRank = MONEY_EVENT_RANK['payroll-payout-void'];
    const payoutVoids = await tx.payrollPayout.findMany({
      where: {
        AND: [
          { voidedAt: { gte: stampSince } },
          afterPosition('voidedAt', payoutVoidRank, q.after),
        ],
      },
      orderBy: [{ voidedAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      include: payoutInclude,
    });
    pages.push(voidsOf(payoutVoids, payoutVoidRank, (o, day) => this.payoutEvent(o, true, day)));

    // Repayments, and their voids.
    const repayRank = MONEY_EVENT_RANK['payroll-repayment'];
    const repayments = await tx.payrollAdvanceRepayment.findMany({
      where: {
        AND: [
          { paidOn: { gte: dateToDb(q.fromDay) } },
          q.since ? { createdAt: { gte: q.since } } : {},
          afterPosition('createdAt', repayRank, q.after),
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      include: repaymentInclude,
    });
    pages.push(
      repayments.map((r) => ({
        pos: { at: r.createdAt, rank: repayRank, id: r.id },
        event: this.repaymentEvent(r, false, dateFromDb(r.paidOn)),
      })),
    );
    const repayVoidRank = MONEY_EVENT_RANK['payroll-repayment-void'];
    const repayVoids = await tx.payrollAdvanceRepayment.findMany({
      where: {
        AND: [{ voidedAt: { gte: stampSince } }, afterPosition('voidedAt', repayVoidRank, q.after)],
      },
      orderBy: [{ voidedAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      include: repaymentInclude,
    });
    pages.push(voidsOf(repayVoids, repayVoidRank, (r, day) => this.repaymentEvent(r, true, day)));
    return firstRows(q.limit, ...pages);
  }

  /** Every event of these entries, whatever their day; oldest first, an entry before its void. */
  async list(q: { ids: string[]; timezone: string }): Promise<PayrollMoneyEvent[]> {
    if (!q.ids.length) return [];
    const tx = this.db.tx;
    const events: PayrollMoneyEvent[] = [];
    const tz = q.timezone;
    for (const p of await tx.payrollPayslip.findMany({
      where: { id: { in: q.ids }, status: { in: ['ISSUED', 'VOID'] }, grossPaisa: { gt: 0 } },
      include: payslipInclude,
    })) {
      events.push(this.payslipEvent(p, false, todayAt(tz, p.issuedAt!), tz));
      if (p.voidedAt) events.push(this.payslipEvent(p, true, todayAt(tz, p.voidedAt), tz));
    }
    for (const o of await tx.payrollPayout.findMany({
      where: { id: { in: q.ids } },
      include: payoutInclude,
    })) {
      events.push(this.payoutEvent(o, false, dateFromDb(o.paidOn)));
      if (o.voidedAt) events.push(this.payoutEvent(o, true, todayAt(tz, o.voidedAt)));
    }
    for (const r of await tx.payrollAdvanceRepayment.findMany({
      where: { id: { in: q.ids } },
      include: repaymentInclude,
    })) {
      events.push(this.repaymentEvent(r, false, dateFromDb(r.paidOn)));
      if (r.voidedAt) events.push(this.repaymentEvent(r, true, todayAt(tz, r.voidedAt)));
    }
    return events.sort(
      (a, b) => a.at.getTime() - b.at.getTime() || Number(a.isVoid) - Number(b.isVoid),
    );
  }

  /**
   * Payroll's part of the opening balances (review rounds 1 and 2 of #84, PB-69, PB-82, PB-83):
   * what was outstanding at the books' start (`fromDay`), as Jantrik recorded it then; the books
   * skip all of it (before the start) while what follows it posts. An entry counts when it was
   * live at the start (not void, or voided on or after it: that void posts its reversal).
   *
   * - Staff advances, per fund (null: General): every advance given before the start (an opening
   *   one, or one given in Jantrik, its payout before the start), less what was recovered before
   *   Jantrik and what Jantrik recorded before the start (a recovery on a payslip issued, a
   *   repayment paid, before it).
   * - Salaries payable, per payslip fund: each payslip issued before the start, its net less its
   *   payouts paid before it (a payout is never before its approval).
   * - By hand: each opening advance given on or after the start (the books never see it given),
   *   and each one live at the start but voided since (the books keep what they hold for it).
   */
  async opening(q: { fromDay: IsoDate; timezone: string }): Promise<PayrollOpening> {
    const tx = this.db.tx;
    const start = dateToDb(q.fromDay);
    // A day is in the institute's timezone: a day late is late enough for any of them.
    const dayAfter = dateToDb(addDays(q.fromDay, 1));
    const before = (at: Date | null) => at !== null && todayAt(q.timezone, at) < q.fromDay;
    const liveAtStart = (r: { status: string; voidedAt: Date | null }) =>
      r.status !== 'VOID' || !before(r.voidedAt);

    const advances = await tx.payrollAdvance.findMany({
      where: { OR: [{ givenOn: { lt: start } }, { opening: true }] },
      select: {
        id: true,
        fundId: true,
        amountPaisa: true,
        openingRecoveredPaisa: true,
        opening: true,
        givenOn: true,
        status: true,
        voidedAt: true,
        year: true,
        number: true,
        employee: { select: { employeeCode: true } },
      },
      orderBy: [{ year: 'asc' }, { number: 'asc' }],
    });
    const atStart = advances.filter((a) => a.givenOn < start && liveAtStart(a));
    const counted = new Set(atStart.map((a) => a.id));
    const taken = new Map<string, number>();
    const take = (id: string | null, n: number) => {
      if (id && counted.has(id)) taken.set(id, (taken.get(id) ?? 0) + n);
    };
    const lines = await tx.payrollPayslipLine.findMany({
      where: {
        source: 'ADVANCE_RECOVERY',
        advanceId: { not: null },
        payslip: { status: { in: ['ISSUED', 'VOID'] }, issuedAt: { lt: dayAfter } },
      },
      select: {
        advanceId: true,
        amountPaisa: true,
        payslip: { select: { status: true, issuedAt: true, voidedAt: true } },
      },
    });
    for (const l of lines) {
      if (before(l.payslip.issuedAt) && liveAtStart(l.payslip)) take(l.advanceId, l.amountPaisa);
    }
    const repayments = await tx.payrollAdvanceRepayment.findMany({
      where: { paidOn: { lt: start } },
      select: { advanceId: true, amountPaisa: true, status: true, voidedAt: true },
    });
    for (const r of repayments) if (liveAtStart(r)) take(r.advanceId, r.amountPaisa);
    const owed = new Map<string | null, { outstandingPaisa: number; advances: number }>();
    for (const a of atStart) {
      const left = a.amountPaisa - a.openingRecoveredPaisa - (taken.get(a.id) ?? 0);
      if (left === 0) continue;
      const f = owed.get(a.fundId) ?? { outstandingPaisa: 0, advances: 0 };
      f.outstandingPaisa += left;
      f.advances += 1;
      owed.set(a.fundId, f);
    }

    const byHand: PayrollOpening['byHand'] = [];
    for (const a of advances) {
      if (!a.opening) continue;
      const given = a.givenOn >= start;
      if (!given && !(a.status === 'VOID' && counted.has(a.id))) continue;
      byHand.push({
        advanceId: a.id,
        number: advanceNumber(a.year, a.number),
        employeeCode: a.employee.employeeCode,
        fundId: a.fundId,
        reason: given ? 'GIVEN_AFTER_START' : 'VOIDED_AFTER_START',
        givenOn: dateFromDb(a.givenOn),
        voidedOn: a.voidedAt ? todayAt(q.timezone, a.voidedAt) : null,
        amountPaisa: given ? a.amountPaisa : a.amountPaisa - a.openingRecoveredPaisa,
        recoveredBeforePaisa: a.openingRecoveredPaisa,
      });
    }

    const slips = (
      await tx.payrollPayslip.findMany({
        where: {
          status: { in: ['ISSUED', 'VOID'] },
          grossPaisa: { gt: 0 },
          issuedAt: { lt: dayAfter },
        },
        select: {
          id: true,
          fundId: true,
          netPaisa: true,
          status: true,
          issuedAt: true,
          voidedAt: true,
        },
      })
    ).filter((p) => before(p.issuedAt) && liveAtStart(p));
    const paid = new Map<string, number>();
    const slipIds = new Set(slips.map((p) => p.id));
    for (const o of await tx.payrollPayout.findMany({
      where: { payslipId: { not: null }, paidOn: { lt: start } },
      select: { payslipId: true, amountPaisa: true, status: true, voidedAt: true },
    })) {
      if (slipIds.has(o.payslipId!) && liveAtStart(o)) {
        paid.set(o.payslipId!, (paid.get(o.payslipId!) ?? 0) + o.amountPaisa);
      }
    }
    const payable = new Map<string | null, { payablePaisa: number; payslips: number }>();
    for (const p of slips) {
      const left = p.netPaisa - (paid.get(p.id) ?? 0);
      if (left === 0) continue;
      const f = payable.get(p.fundId) ?? { payablePaisa: 0, payslips: 0 };
      f.payablePaisa += left;
      f.payslips += 1;
      payable.set(p.fundId, f);
    }
    return {
      advances: [...owed].map(([fundId, f]) => ({ fundId, ...f })),
      payable: [...payable].map(([fundId, f]) => ({ fundId, ...f })),
      byHand,
    };
  }

  /** The earning components (for the books' map of where each one's expense goes). */
  components(ids?: string[]): Promise<PayrollComponentInfo[]> {
    return this.db.tx.payrollComponent.findMany({
      where: { kind: 'EARNING', ...(ids ? { id: { in: ids } } : {}) },
      select: { id: true, nameBn: true, nameEn: true, isActive: true },
      orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { nameBn: 'asc' }],
    });
  }
}

/** Payroll's money events for the books: a module of its own, so the books import only this. */
@Module({ providers: [PayrollMoneyEvents], exports: [PayrollMoneyEvents] })
export class PayrollMoneyEventsModule {}
