import { Injectable, Module } from '@nestjs/common';
import {
  addDays,
  dateFromDb,
  dateToDb,
  gatewayChargePaisa,
  postingKey,
  receiptNumber,
  todayAt,
  type FeePaymentChannel,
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
  channel: FeePaymentChannel;
  amountPaisa: number;
  /** An online payment's gateway charge (validated less store amount), 0 when none is known. */
  chargePaisa: number;
  paidOn: IsoDate;
  parts: FeeMoneyPart[];
}

const select = {
  id: true,
  receiptYear: true,
  receiptNo: true,
  method: true,
  channel: true,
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
  paymentIntent: { select: { validatedAmountPaisa: true, storeAmountPaisa: true } },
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
   * made on or after `fromDay` (the institute's day) and at or after `since`, also of payments
   * recorded before it (all of them when `since` is null); or, with `ids`, every event of those
   * payments, whatever their day. Oldest first; a payment before its void.
   */
  async list(q: {
    since: Date | null;
    fromDay: IsoDate;
    timezone: string;
    ids?: string[];
  }): Promise<FeeMoneyEvent[]> {
    const from = dateToDb(q.fromDay);
    // A void's day is in the institute's timezone: a day early is early enough for any of them.
    const dayBefore = dateToDb(addDays(q.fromDay, -1));
    const voidSince = q.since && q.since > dayBefore ? q.since : dayBefore;
    const where = q.ids
      ? { id: { in: q.ids } }
      : {
          OR: [
            { recordedOn: { gte: from }, ...(q.since ? { createdAt: { gte: q.since } } : {}) },
            { voidedAt: { gte: voidSince } },
          ],
        };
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
        channel: p.channel,
        amountPaisa: p.amountPaisa,
        chargePaisa:
          p.channel === 'GATEWAY' && p.paymentIntent
            ? gatewayChargePaisa({
                amountPaisa: p.amountPaisa,
                validatedPaisa: p.paymentIntent.validatedAmountPaisa,
                storePaisa: p.paymentIntent.storeAmountPaisa,
              })
            : 0,
        paidOn: dateFromDb(p.paidOn),
        parts: [...parts.values()],
      };
      const listed = q.ids !== undefined;
      if (listed || (base.originalDay >= q.fromDay && (!q.since || p.createdAt >= q.since))) {
        events.push({
          ...base,
          key: postingKey('fee-payment', p.id),
          isVoid: false,
          at: p.createdAt,
          day: base.originalDay,
        });
      }
      if (p.voidedAt) {
        const day = todayAt(q.timezone, p.voidedAt);
        if (listed || (day >= q.fromDay && (!q.since || p.voidedAt >= q.since))) {
          events.push({
            ...base,
            key: postingKey('fee-payment-void', p.id),
            isVoid: true,
            at: p.voidedAt,
            day,
          });
        }
      }
    }
    return events.sort(
      (a, b) => a.at.getTime() - b.at.getTime() || Number(a.isVoid) - Number(b.isVoid),
    );
  }

  /** One fee head, if it is the institute's (a map names it). */
  head(id: string): Promise<{ id: string; nameBn: string; isActive: boolean } | null> {
    return this.db.tx.feeHead.findUnique({
      where: { id },
      select: { id: true, nameBn: true, isActive: true },
    });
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
