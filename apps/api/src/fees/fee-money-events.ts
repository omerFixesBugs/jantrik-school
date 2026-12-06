import { Injectable, Module } from '@nestjs/common';
import {
  dateFromDb,
  dateToDb,
  postingKey,
  receiptNumber,
  todayAt,
  type FeePaymentMethod,
  type IsoDate,
} from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';

/** A fee payment's money in one fee head (its principal and its fine). */
export interface FeeMoneyPart {
  feeHeadId: string;
  principalPaisa: number;
  finePaisa: number;
}

/** A fee payment (money in) or its void (the money given back), as the books post it (3b). */
export interface FeeMoneyEvent {
  /** `fee-payment:<id>` or `fee-payment-void:<id>`. */
  key: string;
  isVoid: boolean;
  paymentId: string;
  /** When it happened: the payment's row was written, or the payment was voided. */
  at: Date;
  /** Its day in the books: the day the payment was recorded, or the void's day (the institute's timezone). */
  day: IsoDate;
  /** The payment's own day in the books (recorded on), for a void too. */
  originalDay: IsoDate;
  /** Whether the payment is void now. */
  voidNow: boolean;
  receiptNumber: string;
  method: FeePaymentMethod;
  amountPaisa: number;
  paidOn: IsoDate;
  parts: FeeMoneyPart[];
}

const select = {
  id: true,
  receiptYear: true,
  receiptNo: true,
  method: true,
  amountPaisa: true,
  paidOn: true,
  recordedOn: true,
  status: true,
  voidedAt: true,
  createdAt: true,
  allocations: {
    select: { principalPaisa: true, finePaisa: true, due: { select: { feeHeadId: true } } },
    orderBy: { id: 'asc' },
  },
} as const;

/**
 * The fees module's money events, read for the books (build program item 3b, docs/accounts.md →
 * Posting). Read only: the fees module's own writes are untouched; the books find its payments
 * and voids here, in the caller's transaction (RLS: the institute's own).
 */
@Injectable()
export class FeeMoneyEvents {
  constructor(private readonly db: Db) {}

  /**
   * Payments recorded on or after `fromDay` whose row was written at or after `since`, and voids
   * at or after `since` of payments recorded on or after `fromDay` (all of them when `since` is
   * null); or, with `ids`, every event of those payments. Oldest first; a payment before its void.
   */
  async list(q: {
    since: Date | null;
    fromDay: IsoDate;
    timezone: string;
    ids?: string[];
  }): Promise<FeeMoneyEvent[]> {
    const from = dateToDb(q.fromDay);
    const where = q.ids
      ? { id: { in: q.ids }, recordedOn: { gte: from } }
      : q.since
        ? {
            recordedOn: { gte: from },
            OR: [{ createdAt: { gte: q.since } }, { voidedAt: { gte: q.since } }],
          }
        : { recordedOn: { gte: from } };
    const rows = await this.db.tx.feePayment.findMany({ where, select });
    const events: FeeMoneyEvent[] = [];
    for (const p of rows) {
      const parts = new Map<string, FeeMoneyPart>();
      for (const a of p.allocations) {
        const part = parts.get(a.due.feeHeadId) ?? {
          feeHeadId: a.due.feeHeadId,
          principalPaisa: 0,
          finePaisa: 0,
        };
        part.principalPaisa += a.principalPaisa;
        part.finePaisa += a.finePaisa;
        parts.set(a.due.feeHeadId, part);
      }
      const base = {
        paymentId: p.id,
        originalDay: dateFromDb(p.recordedOn),
        voidNow: p.status === 'VOID',
        receiptNumber: receiptNumber(p.receiptYear, p.receiptNo),
        method: p.method,
        amountPaisa: p.amountPaisa,
        paidOn: dateFromDb(p.paidOn),
        parts: [...parts.values()],
      };
      if (q.ids || !q.since || p.createdAt >= q.since) {
        events.push({
          ...base,
          key: postingKey('fee-payment', p.id),
          isVoid: false,
          at: p.createdAt,
          day: base.originalDay,
        });
      }
      if (p.voidedAt && (q.ids || !q.since || p.voidedAt >= q.since)) {
        events.push({
          ...base,
          key: postingKey('fee-payment-void', p.id),
          isVoid: true,
          at: p.voidedAt,
          day: todayAt(q.timezone, p.voidedAt),
        });
      }
    }
    return events.sort(
      (a, b) => a.at.getTime() - b.at.getTime() || Number(a.isVoid) - Number(b.isVoid),
    );
  }

  /** The fee heads (for the books' map of where each head's money goes). */
  heads(): Promise<{ id: string; nameBn: string; nameEn: string; isActive: boolean }[]> {
    return this.db.tx.feeHead.findMany({
      select: { id: true, nameBn: true, nameEn: true, isActive: true },
      orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { nameBn: 'asc' }],
    });
  }
}

/** The fees' money events for the books: a module of its own, so the books import only this. */
@Module({ providers: [FeeMoneyEvents], exports: [FeeMoneyEvents] })
export class FeeMoneyEventsModule {}
