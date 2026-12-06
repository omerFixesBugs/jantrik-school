import { randomUUID } from 'node:crypto';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  dateFromDb,
  dateToDb,
  fundTransferLines,
  parsePostingKey,
  originalSource,
  postingKey,
  receiptLines,
  reversedLines,
  type HeldPostingView,
  type HeldReason,
  type IsoDate,
  type PostingRunView,
  type PostingStatusView,
  type ReceiptPart,
  type SkippedReason,
  type VoucherType,
} from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { InstituteClosedError, TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import {
  DonationMoneyEvents,
  type DonationMoneyEvent,
} from '../donations/donation-money-events.js';
import { FeeMoneyEvents, type FeeMoneyEvent } from '../fees/fee-money-events.js';
import { AccountsPostingMaps, PostingHeld, lockPosting } from './accounts-posting-maps.service.js';
import { AccountsService, type VoucherToWrite } from './accounts.service.js';

/** A fees or donations money event. */
type MoneyEvent = FeeMoneyEvent | DonationMoneyEvent;
type PostingRow = Prisma.AccountsPostingGetPayload<object>;
type Outcome = 'POSTED' | 'SKIPPED' | 'HELD' | 'DONE';

/**
 * How far behind now the cursor stays: longer than any request or job transaction (15 s), so an
 * event written before the cursor has committed by the time a run reads past it.
 */
export const POSTING_CURSOR_MARGIN_MS = 5 * 60_000;
const HELD_LIST = 50;
const KEYS_PER_QUERY = 1_000;

const isFee = (e: MoneyEvent): e is FeeMoneyEvent => !('kind' in e);

/** Text for a narration: one line, at most `max` characters. */
const clip = (s: string, max = 300) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

const MAPPING_CODES = new Set([
  'FUND_UNKNOWN',
  'FUND_INACTIVE',
  'FUND_RESTRICTED',
  'SYSTEM_ACCOUNT_MISSING',
  'LINES',
  'AMOUNT',
  'ACCOUNT_UNKNOWN',
  'ACCOUNT_INACTIVE',
  'UNBALANCED',
  'TYPE_RULE',
  'SYSTEM_ACCOUNT',
]);

/** Why a posting failed, as a held reason. */
export function heldReason(error: unknown): HeldReason {
  if (error instanceof PostingHeld) return error.reason;
  if (error instanceof HttpException) {
    const code = (error.getResponse() as { code?: string }).code;
    if (code === 'LOCKED') return 'LOCKED';
    if (code === 'FUND_BALANCE_LOW') return 'FUND_BALANCE_LOW';
    if (code && MAPPING_CODES.has(code)) return 'MAPPING';
    return 'ERROR';
  }
  const message = error instanceof Error ? error.message : '';
  if (message.includes('ACCOUNT_FUND_BALANCE_LOW')) return 'FUND_BALANCE_LOW';
  if (message.includes('VOUCHER_LOCKED')) return 'LOCKED';
  return 'ERROR';
}

interface Plan {
  start: IsoDate;
  timezone: string;
  /** The database's now, when the plan was read. */
  now: Date;
  /** Events not tried yet, oldest first. */
  fresh: MoneyEvent[];
  /** Keys of the held ones (tried again). */
  held: string[];
}

/**
 * Posting the fees' and the donations' money into the books (build program item 3b,
 * docs/accounts.md → Posting). Each money event is posted once, by its source key, in its own
 * transaction (one at a time per institute); a failure holds that event (HELD, with the reason,
 * tried again at every run) and never stops the others, and nothing here ever touches a fee
 * payment or a donation. Runs after a payment's or a donation's commit (the queue), before a
 * report (a short run), on demand and nightly.
 */
@Injectable()
export class AccountsPostingService {
  private readonly logger = new Logger(AccountsPostingService.name);

  constructor(
    private readonly db: Db,
    private readonly jobs: TenantJobRunner,
    private readonly access: TenantAccessService,
    private readonly accounts: AccountsService,
    private readonly maps: AccountsPostingMaps,
    private readonly fees: FeeMoneyEvents,
    private readonly donations: DonationMoneyEvents,
  ) {}

  // ─────────────────────────── Reading ───────────────────────────

  private async state() {
    const s = await this.db.tx.accountsSettings.findFirst();
    if (!s) return null;
    const { timezone } = await this.accounts.today();
    return { start: dateFromDb(s.booksStartDate), cursor: s.postingCursor, timezone };
  }

  /** Events since the cursor (or, with ids, those sources' events), oldest first. */
  private async events(
    st: { start: IsoDate; cursor: Date | null; timezone: string },
    ids?: { fee: string[]; donation: string[] },
  ): Promise<MoneyEvent[]> {
    const q = { since: st.cursor, fromDay: st.start, timezone: st.timezone };
    const [fee, donation] = await Promise.all([
      !ids || ids.fee.length ? this.fees.list({ ...q, ids: ids?.fee }) : [],
      !ids || ids.donation.length ? this.donations.list({ ...q, ids: ids?.donation }) : [],
    ]);
    return [...fee, ...donation].sort(
      (a, b) => a.at.getTime() - b.at.getTime() || Number(a.isVoid) - Number(b.isVoid),
    );
  }

  /** The posting rows of these keys. */
  private async rows(keys: string[]): Promise<Map<string, PostingRow>> {
    const out = new Map<string, PostingRow>();
    for (let i = 0; i < keys.length; i += KEYS_PER_QUERY) {
      const rows = await this.db.tx.accountsPosting.findMany({
        where: { sourceKey: { in: keys.slice(i, i + KEYS_PER_QUERY) } },
      });
      for (const r of rows) out.set(r.sourceKey, r);
    }
    return out;
  }

  /** `GET /accounts/postings`: events not tried yet, and the held ones (request transaction). */
  async status(): Promise<PostingStatusView> {
    const st = await this.state();
    if (!st) return { waiting: 0, held: [], heldCount: 0 };
    const events = await this.events(st);
    const known = await this.rows(events.map((e) => e.key));
    const tx = this.db.tx;
    const [held, heldCount] = await Promise.all([
      tx.accountsPosting.findMany({
        where: { status: 'HELD' },
        orderBy: [{ eventDay: 'desc' }, { sourceKey: 'asc' }],
        take: HELD_LIST,
      }),
      tx.accountsPosting.count({ where: { status: 'HELD' } }),
    ]);
    return {
      waiting: events.filter((e) => !known.has(e.key)).length,
      held: held.map(heldView).filter((h): h is HeldPostingView => h !== null),
      heldCount,
    };
  }

  // ─────────────────────────── Running ───────────────────────────

  /**
   * Post what waits for one institute (its books started, ACCOUNTS on): events not tried yet and
   * the held ones, oldest first, each in its own transaction; then the cursor moves, if every
   * event read got its row. `maxEvents` / `budgetMs` stop a short run early (the rest waits for
   * the next). Never throws for one event; throws only when the database cannot be reached.
   */
  async run(
    tenantId: string,
    opts: { maxEvents?: number; budgetMs?: number } = {},
  ): Promise<{ posted: number; skipped: number; held: number; complete: boolean }> {
    const result = { posted: 0, skipped: 0, held: 0, complete: true };
    const modules = await this.access.getEnabledModules(tenantId);
    if (!modules.includes('ACCOUNTS')) return result;
    const began = Date.now();
    const plan = await this.jobs.run(tenantId, () => this.plan());
    if (!plan) return result;
    let todo = plan.fresh;
    if (plan.held.length) {
      const again = await this.jobs.run(tenantId, () => this.heldEvents(plan));
      const fresh = new Set(plan.fresh.map((e) => e.key));
      todo = [...again.filter((e) => !fresh.has(e.key)), ...plan.fresh].sort(
        (a, b) => a.at.getTime() - b.at.getTime() || Number(a.isVoid) - Number(b.isVoid),
      );
    }
    let done = 0;
    for (const e of todo) {
      if (
        (opts.maxEvents !== undefined && done >= opts.maxEvents) ||
        (opts.budgetMs !== undefined && Date.now() - began > opts.budgetMs)
      ) {
        result.complete = false;
        break;
      }
      const outcome = await this.postOne(tenantId, e);
      done += 1;
      if (outcome === 'POSTED') result.posted += 1;
      else if (outcome === 'SKIPPED') result.skipped += 1;
      else if (outcome === 'HELD') result.held += 1;
    }
    if (result.complete) {
      // Every event read has its row now (posted, skipped or held): the cursor moves to just
      // before the plan's moment (never back; not at all if the books' start moved meanwhile).
      const cursor = new Date(plan.now.getTime() - POSTING_CURSOR_MARGIN_MS);
      await this.jobs.run(
        tenantId,
        () =>
          this.db.tx.$executeRaw`
          UPDATE public.accounts_settings
          SET posting_cursor = GREATEST(COALESCE(posting_cursor, '-infinity'::timestamptz), ${cursor})
          WHERE books_start_date = ${dateToDb(plan.start)}`,
      );
    }
    return result;
  }

  /**
   * `POST /accounts/postings/sync` and the short run before a report (inside a request: each
   * event still gets its own transaction). A failure is logged; the status says what waits.
   */
  async catchUp(
    tenantId: string,
    opts: { maxEvents: number; budgetMs: number },
  ): Promise<{ posted: number; skipped: number; held: number; complete: boolean }> {
    try {
      return await this.run(tenantId, opts);
    } catch (error) {
      this.logger.error(`Posting for ${tenantId} failed: ${(error as Error).message}`);
      return { posted: 0, skipped: 0, held: 0, complete: false };
    }
  }

  async runView(
    tenantId: string,
    opts: { maxEvents: number; budgetMs: number },
  ): Promise<PostingRunView> {
    const r = await this.catchUp(tenantId, opts);
    return { ...(await this.status()), posted: r.posted, skipped: r.skipped, newlyHeld: r.held };
  }

  private async plan(): Promise<Plan | null> {
    const st = await this.state();
    if (!st) return null;
    const [{ now }] = (await this.db.tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`) as [
      { now: Date },
    ];
    const events = await this.events(st);
    const known = await this.rows(events.map((e) => e.key));
    const held = await this.db.tx.accountsPosting.findMany({
      where: { status: 'HELD' },
      select: { sourceKey: true },
    });
    return {
      start: st.start,
      timezone: st.timezone,
      now,
      fresh: events.filter((e) => !known.has(e.key)),
      held: held.map((h) => h.sourceKey),
    };
  }

  /** The held keys' events, read again from their sources. */
  private async heldEvents(plan: Plan): Promise<MoneyEvent[]> {
    const fee: string[] = [];
    const donation: string[] = [];
    for (const key of plan.held) {
      const k = parsePostingKey(key);
      if (!k) continue;
      (k.source.startsWith('fee-') ? fee : donation).push(k.id);
    }
    const wanted = new Set(plan.held);
    const events = await this.events(
      { start: plan.start, cursor: null, timezone: plan.timezone },
      { fee: [...new Set(fee)], donation: [...new Set(donation)] },
    );
    return events.filter((e) => wanted.has(e.key));
  }

  /** One event in its own transaction; if it cannot be posted, its HELD row in another. */
  private async postOne(tenantId: string, e: MoneyEvent): Promise<Outcome> {
    try {
      return await this.jobs.run(tenantId, () => this.post(e));
    } catch (error) {
      if (error instanceof InstituteClosedError) throw error;
      const reason = heldReason(error);
      if (reason === 'ERROR') {
        this.logger.error(`Posting ${e.key} failed: ${(error as Error).message}`);
      }
      await this.jobs.run(tenantId, () => this.hold(e, reason));
      return 'HELD';
    }
  }

  /** Write (or move) the event's row to HELD, unless it became final meanwhile. */
  private async hold(e: MoneyEvent, reason: HeldReason): Promise<void> {
    const tx = this.db.tx;
    await lockPosting(tx);
    const row = await tx.accountsPosting.findFirst({ where: { sourceKey: e.key } });
    if (row && row.status !== 'HELD') return;
    if (row) {
      if (row.reason !== reason) {
        await tx.accountsPosting.update({ where: { id: row.id }, data: { reason } });
      }
      return;
    }
    await tx.accountsPosting.create({
      data: {
        tenantId: await this.tenantId(),
        sourceKey: e.key,
        eventDay: dateToDb(e.day),
        amountPaisa: e.amountPaisa,
        status: 'HELD',
        reason,
      },
    });
  }

  private async tenantId(): Promise<string> {
    const [row] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT app_current_tenant_id()::text AS id`;
    return row!.id;
  }

  /** Mark an event final (POSTED with its voucher, or SKIPPED) from no row or a HELD one. */
  private async finish(
    e: { key: string; day: IsoDate; amountPaisa: number },
    row: PostingRow | null,
    outcome: { voucherId: string } | { skipped: SkippedReason },
  ): Promise<Outcome> {
    const data =
      'voucherId' in outcome
        ? { status: 'POSTED' as const, voucherId: outcome.voucherId, reason: null }
        : { status: 'SKIPPED' as const, voucherId: null, reason: outcome.skipped };
    if (row) {
      await this.db.tx.accountsPosting.update({ where: { id: row.id }, data });
    } else {
      await this.db.tx.accountsPosting.create({
        data: {
          tenantId: await this.tenantId(),
          sourceKey: e.key,
          eventDay: dateToDb(e.day),
          amountPaisa: e.amountPaisa,
          ...data,
        },
      });
    }
    return data.status;
  }

  /**
   * Post one event (the institute's posting lock held): a payment, a donation, a disbursement
   * or a transfer as a voucher of its day; a void as the reversal of the posted voucher, dated
   * the void's day (a closed day never changes). An event voided before it was posted never
   * enters the books (both SKIPPED, VOIDED).
   */
  private async post(e: MoneyEvent): Promise<Outcome> {
    const tx = this.db.tx;
    await lockPosting(tx);
    const row = await tx.accountsPosting.findFirst({ where: { sourceKey: e.key } });
    if (row && row.status !== 'HELD') return 'DONE';
    const settings = await this.accounts.settings();
    if (!settings) return 'DONE';
    if (e.originalDay < settings.booksStartDate) {
      return this.finish(e, row, { skipped: 'BEFORE_START' });
    }
    if (!e.isVoid) {
      if (e.voidNow) return this.finish(e, row, { skipped: 'VOIDED' });
      await this.accounts.checkDate(e.day, settings);
      const voucher = await this.voucherFor(e);
      const written = await this.accounts.writeVoucher(voucher);
      return this.finish(e, row, { voucherId: written.id });
    }
    // A void: the original's row decides.
    const parsed = parsePostingKey(e.key)!;
    const originalKey = postingKey(originalSource(parsed.source), parsed.id);
    const original = await tx.accountsPosting.findFirst({ where: { sourceKey: originalKey } });
    const originalEvent = { key: originalKey, day: e.originalDay, amountPaisa: e.amountPaisa };
    if (!original || original.status === 'HELD') {
      await this.finish(originalEvent, original, { skipped: 'VOIDED' });
      return this.finish(e, row, { skipped: 'VOIDED' });
    }
    if (original.status === 'SKIPPED') return this.finish(e, row, { skipped: 'VOIDED' });
    await this.accounts.checkDate(e.day, settings);
    const reversal = await this.reversalOf(original.voucherId!, e);
    const written = await this.accounts.writeVoucher(reversal);
    return this.finish(e, row, { voucherId: written.id });
  }

  private async voucherFor(e: MoneyEvent): Promise<VoucherToWrite> {
    const t = await this.maps.targets();
    const base = {
      purpose: 'ORDINARY' as const,
      date: e.day,
      clientRequestId: randomUUID(),
      createdById: null,
      sourceKey: e.key,
    };
    if (isFee(e)) {
      const parts: ReceiptPart[] = [];
      for (const p of e.parts) {
        const head = t.feeHead(p.feeHeadId);
        parts.push({ ...head, amountPaisa: p.principalPaisa });
        parts.push({ ...t.fines(), amountPaisa: p.finePaisa });
      }
      // Allocations never add up to less than the payment (the fees service allocates all of
      // it); if they ever did, the rest is fee income in the General fund.
      const rest = e.amountPaisa - parts.reduce((s, p) => s + p.amountPaisa, 0);
      if (rest > 0) {
        parts.push({ accountId: t.account('FEE_INCOME'), fundId: t.general, amountPaisa: rest });
      }
      return {
        ...base,
        type: 'RECEIPT',
        narration: clip(`ফি আদায় — রসিদ ${e.receiptNumber}`),
        lines: receiptLines(t.method(e.method), parts),
      };
    }
    switch (e.kind) {
      case 'DONATION': {
        const f = await t.donationFund(e.fundId);
        return {
          ...base,
          type: 'RECEIPT',
          narration: clip(`দান — রসিদ ${e.receiptNumber}`),
          lines: receiptLines(t.method(e.method), [
            { accountId: f.accountId, fundId: f.fundId, amountPaisa: e.amountPaisa },
          ]),
        };
      }
      case 'DISBURSEMENT': {
        const f = await t.donationFund(e.fundId);
        const cash = t.method('CASH');
        return {
          ...base,
          type: 'PAYMENT',
          narration: clip(`তহবিল থেকে ব্যয় — ${e.purpose}`),
          lines: [
            {
              accountId: f.payoutAccountId,
              fundId: f.fundId,
              side: 'DEBIT',
              amountPaisa: e.amountPaisa,
            },
            { accountId: cash, fundId: f.fundId, side: 'CREDIT', amountPaisa: e.amountPaisa },
          ],
        };
      }
      case 'TRANSFER': {
        const from = await t.donationFund(e.fromFundId);
        const to = await t.donationFund(e.toFundId);
        const cash = t.method('CASH');
        return {
          ...base,
          type: 'JOURNAL',
          purpose: 'FUND_TRANSFER',
          narration: clip(`তহবিল স্থানান্তর — ${e.reason}`),
          lines: fundTransferLines({
            fromFundId: from.fundId,
            toFundId: to.fundId,
            fromAccountId: cash,
            toAccountId: cash,
            transfersAccountId: t.account('FUND_TRANSFERS'),
            amountPaisa: e.amountPaisa,
          }),
        };
      }
    }
  }

  /** The posted voucher's reversal: every line's side swapped, the type turned round. */
  private async reversalOf(voucherId: string, e: MoneyEvent): Promise<VoucherToWrite> {
    const tx = this.db.tx;
    const original = await tx.voucher.findUniqueOrThrow({
      where: { id: voucherId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    const turned: Record<VoucherType, VoucherType> = {
      RECEIPT: 'PAYMENT',
      PAYMENT: 'RECEIPT',
      CONTRA: 'CONTRA',
      JOURNAL: 'JOURNAL',
    };
    return {
      type: turned[original.type],
      purpose: original.purpose,
      date: e.day,
      narration: clip(`বাতিল — ${original.narration}`),
      lines: reversedLines(
        original.lines.map((l) => ({
          accountId: l.accountId,
          fundId: l.fundId,
          side: l.side,
          amountPaisa: l.amountPaisa,
        })),
      ),
      clientRequestId: randomUUID(),
      createdById: null,
      sourceKey: e.key,
      reversesId: original.id,
    };
  }
}

function heldView(r: PostingRow): HeldPostingView | null {
  const k = parsePostingKey(r.sourceKey);
  if (!k || !r.reason) return null;
  return {
    sourceKey: r.sourceKey,
    source: k.source,
    sourceId: k.id,
    eventDay: dateFromDb(r.eventDay),
    amountPaisa: r.amountPaisa,
    reason: r.reason as HeldReason,
  };
}
