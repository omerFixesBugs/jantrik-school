import { Injectable, Module } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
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
import {
  MONEY_EVENT_RANK,
  afterPosition,
  firstRows,
  type MoneyEventPageQuery,
  type MoneyEventRow,
} from '../common/money-event-page.js';
import { Db } from '../tenancy/db.service.js';
import { FeeOnlineHooks, type GatewayAmounts } from './fee-online-hooks.js';
import { FeesModule } from './fees.module.js';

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
  paymentIntentId: true,
  allocations: {
    select: { principalPaisa: true, finePaisa: true, due: { select: { feeHeadId: true } } },
    orderBy: { id: 'asc' },
  },
} as const;

type PaymentRow = Prisma.FeePaymentGetPayload<{ select: typeof select }>;

/**
 * The fees module's money events, read for the books (build program item 3b,
 * docs/accounts.md → Posting). Read only: the fees module's own writes are untouched; the books
 * find its payments and voids here, in the caller's transaction (RLS: the institute's own). An
 * online payment's gateway charge comes from the payments module (FeeOnlineHooks.chargesOf,
 * review round 2 of #80: fees read none of its tables).
 */
@Injectable()
export class FeeMoneyEvents {
  constructor(
    private readonly db: Db,
    private readonly online: FeeOnlineHooks,
  ) {}

  /**
   * One page of events after `after` (oldest first, at most `limit` rows): payments recorded on
   * or after `fromDay` whose row was written at or after `since`, and voids made at or after
   * `since` (all when null); a void made before `fromDay` (the institute's day) is a row read
   * with no event.
   */
  async page(q: MoneyEventPageQuery): Promise<MoneyEventRow<FeeMoneyEvent>[]> {
    const tx = this.db.tx;
    // A void's day is in the institute's timezone: a day early is early enough for any of them.
    const dayBefore = dateToDb(addDays(q.fromDay, -1));
    const voidSince = q.since && q.since > dayBefore ? q.since : dayBefore;
    const paymentRank = MONEY_EVENT_RANK['fee-payment'];
    const voidRank = MONEY_EVENT_RANK['fee-payment-void'];
    const payments = await tx.feePayment.findMany({
      where: {
        AND: [
          { recordedOn: { gte: dateToDb(q.fromDay) } },
          q.since ? { createdAt: { gte: q.since } } : {},
          afterPosition('createdAt', paymentRank, q.after),
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      select,
    });
    const voids = await tx.feePayment.findMany({
      where: {
        AND: [{ voidedAt: { gte: voidSince } }, afterPosition('voidedAt', voidRank, q.after)],
      },
      orderBy: [{ voidedAt: 'asc' }, { id: 'asc' }],
      take: q.limit,
      select,
    });
    const charges = await this.charges([...payments, ...voids]);
    return firstRows<FeeMoneyEvent>(
      q.limit,
      payments.map((p) => ({
        pos: { at: p.createdAt, rank: paymentRank, id: p.id },
        event: this.paymentEvent(p, charges),
      })),
      voids.map((p) => {
        const day = todayAt(q.timezone, p.voidedAt!);
        return {
          pos: { at: p.voidedAt!, rank: voidRank, id: p.id },
          event: day >= q.fromDay ? this.voidEvent(p, day, charges) : null,
        };
      }),
    );
  }

  /** Every event of these payments, whatever their day; oldest first, a payment before its void. */
  async list(q: { ids: string[]; timezone: string }): Promise<FeeMoneyEvent[]> {
    if (!q.ids.length) return [];
    const rows = await this.db.tx.feePayment.findMany({ where: { id: { in: q.ids } }, select });
    const charges = await this.charges(rows);
    const events: FeeMoneyEvent[] = [];
    for (const p of rows) {
      events.push(this.paymentEvent(p, charges));
      if (p.voidedAt) events.push(this.voidEvent(p, todayAt(q.timezone, p.voidedAt), charges));
    }
    return events.sort(
      (a, b) => a.at.getTime() - b.at.getTime() || Number(a.isVoid) - Number(b.isVoid),
    );
  }

  /** The gateway's amounts of these payments' intents (the payments module's, read only). */
  private charges(rows: PaymentRow[]): Promise<Map<string, GatewayAmounts>> {
    const ids = [
      ...new Set(
        rows
          .filter((p) => p.channel === 'GATEWAY' && p.paymentIntentId)
          .map((p) => p.paymentIntentId!),
      ),
    ];
    return ids.length ? this.online.chargesOf(ids) : Promise.resolve(new Map());
  }

  private base(p: PaymentRow, charges: Map<string, GatewayAmounts>) {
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
    const gateway = p.paymentIntentId ? charges.get(p.paymentIntentId) : undefined;
    return {
      paymentId: p.id,
      originalDay: dateFromDb(p.recordedOn),
      voidNow: p.status === 'VOID',
      receiptNumber: receiptNumber(p.receiptYear, p.receiptNo),
      method: p.method,
      channel: p.channel,
      amountPaisa: p.amountPaisa,
      chargePaisa:
        p.channel === 'GATEWAY' && gateway
          ? gatewayChargePaisa({
              amountPaisa: p.amountPaisa,
              validatedPaisa: gateway.validatedPaisa,
              storePaisa: gateway.storePaisa,
            })
          : 0,
      paidOn: dateFromDb(p.paidOn),
      parts: [...parts.values()],
    };
  }

  private paymentEvent(p: PaymentRow, charges: Map<string, GatewayAmounts>): FeeMoneyEvent {
    const base = this.base(p, charges);
    return {
      ...base,
      key: postingKey('fee-payment', p.id),
      isVoid: false,
      at: p.createdAt,
      day: base.originalDay,
    };
  }

  private voidEvent(
    p: PaymentRow,
    day: IsoDate,
    charges: Map<string, GatewayAmounts>,
  ): FeeMoneyEvent {
    return {
      ...this.base(p, charges),
      key: postingKey('fee-payment-void', p.id),
      isVoid: true,
      at: p.voidedAt!,
      day,
    };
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

/**
 * The fees' money events for the books: a module of its own, so the books import only this (and
 * through it the fees module's FeeOnlineHooks, where the payments module answers for the charge).
 */
@Module({ imports: [FeesModule], providers: [FeeMoneyEvents], exports: [FeeMoneyEvents] })
export class FeeMoneyEventsModule {}
