import { Injectable, Module } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  addDays,
  dateFromDb,
  dateToDb,
  donationReceiptNumber,
  postingKey,
  todayAt,
  type DonationMethod,
  type IsoDate,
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
  /** `donation:<id>`, `donation-disbursement-void:<id>`, … */
  key: string;
  isVoid: boolean;
  /** The donation, disbursement or transfer. */
  sourceId: string;
  /** When it happened: the row was written, or it was voided. */
  at: Date;
  /** Its day in the books: the entry's own day, or the void's day (the institute's timezone). */
  day: IsoDate;
  /** The entry's own day, for a void too. */
  originalDay: IsoDate;
  /** Whether the entry is void now. */
  voidNow: boolean;
  amountPaisa: number;
}

export interface DonationEvent extends EventBase {
  kind: 'DONATION';
  fundId: string;
  method: DonationMethod;
  receiptNumber: string;
}

export interface DisbursementEvent extends EventBase {
  kind: 'DISBURSEMENT';
  fundId: string;
  purpose: string;
}

export interface TransferEvent extends EventBase {
  kind: 'TRANSFER';
  fromFundId: string;
  toFundId: string;
  reason: string;
}

/** A donations money event (money in, out, or between funds, or its void), as the books post it (3b). */
export type DonationMoneyEvent = DonationEvent | DisbursementEvent | TransferEvent;

export interface DonationFundInfo {
  id: string;
  kind: string;
  nameBn: string;
  nameEn: string | null;
  restricted: boolean;
  isActive: boolean;
}

interface Row {
  id: string;
  status: string;
  createdAt: Date;
  voidedAt: Date | null;
  amountPaisa: number;
}

/** One kind of entry: its table's rows and what makes them events. */
interface Stream<R extends Row> {
  source: 'donation' | 'donation-disbursement' | 'donation-transfer';
  voidSource: 'donation-void' | 'donation-disbursement-void' | 'donation-transfer-void';
  /** The rows matching `where`, in (time column, id) order, at most `take`. */
  read(where: object, orderBy: object[], take: number | undefined): Promise<R[]>;
  /** The entry's own day's column. */
  dayColumn: 'receivedOn' | 'paidOn' | 'transferredOn';
  day(r: R): Date;
  rest(r: R): Omit<DonationMoneyEvent, keyof EventBase>;
}

/**
 * The donations module's money events, read for the books (build program item 3b,
 * docs/accounts.md → Posting). Read only: the donations module's own writes are untouched; the
 * books find its donations, disbursements, transfers and their voids here, in the caller's
 * transaction (RLS: the institute's own).
 */
@Injectable()
export class DonationMoneyEvents {
  constructor(private readonly db: Db) {}

  private streams(): Stream<Row>[] {
    const tx = this.db.tx;
    const donations: Stream<
      Prisma.DonationGetPayload<{ include: { fund: { select: { receiptPrefix: true } } } }>
    > = {
      source: 'donation',
      voidSource: 'donation-void',
      read: (where, orderBy, take) =>
        tx.donation.findMany({
          where,
          orderBy,
          take,
          include: { fund: { select: { receiptPrefix: true } } },
        }),
      dayColumn: 'receivedOn',
      day: (d) => d.receivedOn,
      rest: (d) => ({
        kind: 'DONATION',
        fundId: d.fundId,
        method: d.method,
        receiptNumber: donationReceiptNumber(d.fund.receiptPrefix, d.receiptYear, d.receiptNo),
      }),
    };
    const disbursements: Stream<Prisma.FundDisbursementGetPayload<object>> = {
      source: 'donation-disbursement',
      voidSource: 'donation-disbursement-void',
      read: (where, orderBy, take) => tx.fundDisbursement.findMany({ where, orderBy, take }),
      dayColumn: 'paidOn',
      day: (d) => d.paidOn,
      rest: (d) => ({ kind: 'DISBURSEMENT', fundId: d.fundId, purpose: d.purpose }),
    };
    const transfers: Stream<Prisma.FundTransferGetPayload<object>> = {
      source: 'donation-transfer',
      voidSource: 'donation-transfer-void',
      read: (where, orderBy, take) => tx.fundTransfer.findMany({ where, orderBy, take }),
      dayColumn: 'transferredOn',
      day: (t) => t.transferredOn,
      rest: (t) => ({
        kind: 'TRANSFER',
        fromFundId: t.fromFundId,
        toFundId: t.toFundId,
        reason: t.reason,
      }),
    };
    return [donations, disbursements, transfers] as unknown as Stream<Row>[];
  }

  private event(s: Stream<Row>, row: Row, isVoid: boolean, day: IsoDate): DonationMoneyEvent {
    return {
      ...s.rest(row),
      sourceId: row.id,
      originalDay: dateFromDb(s.day(row)),
      voidNow: row.status === 'VOID',
      amountPaisa: row.amountPaisa,
      key: postingKey(isVoid ? s.voidSource : s.source, row.id),
      isVoid,
      at: isVoid ? row.voidedAt! : row.createdAt,
      day,
    } as DonationMoneyEvent;
  }

  /**
   * One page of events after `after` (oldest first, at most `limit` rows): entries on or after
   * `fromDay` written at or after `since`, and voids made at or after `since` (all when null),
   * also of entries from before it; a void made before `fromDay` (the institute's day) is a row
   * read with no event. One stream after another, never two queries at once in one transaction.
   */
  async page(q: MoneyEventPageQuery): Promise<MoneyEventRow<DonationMoneyEvent>[]> {
    // A void's day is in the institute's timezone: a day early is early enough for any of them.
    const dayBefore = dateToDb(addDays(q.fromDay, -1));
    const voidSince = q.since && q.since > dayBefore ? q.since : dayBefore;
    const pages: MoneyEventRow<DonationMoneyEvent>[][] = [];
    for (const s of this.streams()) {
      const rank = MONEY_EVENT_RANK[s.source];
      const entries = await s.read(
        {
          AND: [
            { [s.dayColumn]: { gte: dateToDb(q.fromDay) } },
            q.since ? { createdAt: { gte: q.since } } : {},
            afterPosition('createdAt', rank, q.after),
          ],
        },
        [{ createdAt: 'asc' }, { id: 'asc' }],
        q.limit,
      );
      pages.push(
        entries.map((r) => ({
          pos: { at: r.createdAt, rank, id: r.id },
          event: this.event(s, r, false, dateFromDb(s.day(r))),
        })),
      );
      const voidRank = MONEY_EVENT_RANK[s.voidSource];
      const voids = await s.read(
        { AND: [{ voidedAt: { gte: voidSince } }, afterPosition('voidedAt', voidRank, q.after)] },
        [{ voidedAt: 'asc' }, { id: 'asc' }],
        q.limit,
      );
      pages.push(
        voids.map((r) => {
          const day = todayAt(q.timezone, r.voidedAt!);
          return {
            pos: { at: r.voidedAt!, rank: voidRank, id: r.id },
            event: day >= q.fromDay ? this.event(s, r, true, day) : null,
          };
        }),
      );
    }
    return firstRows(q.limit, ...pages);
  }

  /** Every event of these entries, whatever their day; oldest first, an entry before its void. */
  async list(q: { ids: string[]; timezone: string }): Promise<DonationMoneyEvent[]> {
    if (!q.ids.length) return [];
    const events: DonationMoneyEvent[] = [];
    for (const s of this.streams()) {
      for (const r of await s.read({ id: { in: q.ids } }, [{ id: 'asc' }], undefined)) {
        events.push(this.event(s, r, false, dateFromDb(s.day(r))));
        if (r.voidedAt) events.push(this.event(s, r, true, todayAt(q.timezone, r.voidedAt)));
      }
    }
    return events.sort(
      (a, b) => a.at.getTime() - b.at.getTime() || Number(a.isVoid) - Number(b.isVoid),
    );
  }

  /** The donation funds (for the books' map of where each fund's money goes). */
  funds(ids?: string[]): Promise<DonationFundInfo[]> {
    return this.db.tx.donationFund.findMany({
      where: ids ? { id: { in: ids } } : {},
      select: {
        id: true,
        kind: true,
        nameBn: true,
        nameEn: true,
        restricted: true,
        isActive: true,
      },
      orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { nameBn: 'asc' }],
    });
  }
}

/** The donations' money events for the books: a module of its own, so the books import only this. */
@Module({ providers: [DonationMoneyEvents], exports: [DonationMoneyEvents] })
export class DonationMoneyEventsModule {}
