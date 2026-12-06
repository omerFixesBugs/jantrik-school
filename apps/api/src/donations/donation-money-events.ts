import { Injectable, Module } from '@nestjs/common';
import {
  addDays,
  dateFromDb,
  dateToDb,
  donationReceiptNumber,
  postingKey,
  todayAt,
  type DonationMethod,
  type IsoDate,
  type PostingSource,
} from '@jantrik/shared';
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

/**
 * The donations module's money events, read for the books (build program item 3b,
 * docs/accounts.md → Posting). Read only: the donations module's own writes are untouched; the
 * books find its donations, disbursements, transfers and their voids here, in the caller's
 * transaction (RLS: the institute's own).
 */
@Injectable()
export class DonationMoneyEvents {
  constructor(private readonly db: Db) {}

  /**
   * Entries on or after `fromDay` written at or after `since`, and voids made on or after
   * `fromDay` (the institute's day) and at or after `since`, also of entries from before it (all
   * of them when `since` is null); or, with `ids`, every event of those entries, whatever their
   * day. Oldest first; an entry before its void.
   */
  async list(q: {
    since: Date | null;
    fromDay: IsoDate;
    timezone: string;
    ids?: string[];
  }): Promise<DonationMoneyEvent[]> {
    const from = dateToDb(q.fromDay);
    // A void's day is in the institute's timezone: a day early is early enough for any of them.
    const dayBefore = dateToDb(addDays(q.fromDay, -1));
    const voidSince = q.since && q.since > dayBefore ? q.since : dayBefore;
    const created = q.since ? { createdAt: { gte: q.since } } : {};
    const voided = { voidedAt: { gte: voidSince } };
    const byId = q.ids ? { id: { in: q.ids } } : null;
    const tx = this.db.tx;
    const [donations, disbursements, transfers] = await Promise.all([
      tx.donation.findMany({
        where: byId ?? { OR: [{ receivedOn: { gte: from }, ...created }, voided] },
        include: { fund: { select: { receiptPrefix: true } } },
      }),
      tx.fundDisbursement.findMany({
        where: byId ?? { OR: [{ paidOn: { gte: from }, ...created }, voided] },
      }),
      tx.fundTransfer.findMany({
        where: byId ?? { OR: [{ transferredOn: { gte: from }, ...created }, voided] },
      }),
    ]);
    const listed = q.ids !== undefined;
    const events: DonationMoneyEvent[] = [];
    const push = <T extends DonationMoneyEvent['kind']>(
      source: PostingSource,
      voidSource: PostingSource,
      row: Row,
      originalDay: IsoDate,
      rest: Omit<Extract<DonationMoneyEvent, { kind: T }>, keyof EventBase>,
    ) => {
      const base = {
        sourceId: row.id,
        originalDay,
        voidNow: row.status === 'VOID',
        amountPaisa: row.amountPaisa,
        ...rest,
      };
      if (listed || (originalDay >= q.fromDay && (!q.since || row.createdAt >= q.since))) {
        events.push({
          ...base,
          key: postingKey(source, row.id),
          isVoid: false,
          at: row.createdAt,
          day: originalDay,
        } as unknown as DonationMoneyEvent);
      }
      if (row.voidedAt) {
        const day = todayAt(q.timezone, row.voidedAt);
        if (listed || (day >= q.fromDay && (!q.since || row.voidedAt >= q.since))) {
          events.push({
            ...base,
            key: postingKey(voidSource, row.id),
            isVoid: true,
            at: row.voidedAt,
            day,
          } as unknown as DonationMoneyEvent);
        }
      }
    };
    for (const d of donations) {
      push<'DONATION'>('donation', 'donation-void', d, dateFromDb(d.receivedOn), {
        kind: 'DONATION',
        fundId: d.fundId,
        method: d.method,
        receiptNumber: donationReceiptNumber(d.fund.receiptPrefix, d.receiptYear, d.receiptNo),
      });
    }
    for (const d of disbursements) {
      push<'DISBURSEMENT'>(
        'donation-disbursement',
        'donation-disbursement-void',
        d,
        dateFromDb(d.paidOn),
        { kind: 'DISBURSEMENT', fundId: d.fundId, purpose: d.purpose },
      );
    }
    for (const t of transfers) {
      push<'TRANSFER'>(
        'donation-transfer',
        'donation-transfer-void',
        t,
        dateFromDb(t.transferredOn),
        { kind: 'TRANSFER', fromFundId: t.fromFundId, toFundId: t.toFundId, reason: t.reason },
      );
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
