import { randomUUID } from 'node:crypto';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  addDays,
  dateFromDb,
  dateToDb,
  fundTransferLines,
  parsePostingKey,
  originalSource,
  postingKey,
  postingMethodOf,
  receiptLines,
  reversedLines,
  type HeldPostingView,
  type HeldReason,
  type IsoDate,
  type PostingRunView,
  type PostingStatusView,
  type PreStartVoidView,
  type ReceiptPart,
  type SkippedReason,
  type VoucherType,
} from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import {
  InstituteClosedError,
  TenantJobRunner,
  isInstituteClosed,
} from '../tenancy/tenant-job-runner.service.js';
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
/**
 * How far behind the cursor a sweep reads (the nightly run, "Post now" and the status): an event
 * whose transaction committed after a run had moved the cursor past its time (a clock or a long
 * transaction) is still found; the source keys make the overlap cheap (review round 1 of #80).
 */
export const POSTING_SWEEP_MS = 7 * 24 * 60 * 60_000;
const HELD_LIST = 50;
/** Held events tried again per run unless the caller says otherwise. */
const HELD_PER_RUN = 100;
/** How long a void of money from before the start shows as a note. */
const PRE_START_NOTE_DAYS = 30;
const PRE_START_LIST = 20;
const KEYS_PER_QUERY = 1_000;

/** What a run may do. */
export interface PostingRunOptions {
  /** New events at most (the rest waits for the next run: the run is not `complete`). */
  maxEvents?: number;
  /** Time at most, checked between events (new and held alike). */
  budgetMs?: number;
  /** Held events tried again after the new ones (default 100); never counted for `complete`. */
  heldMax?: number;
  /** Read a week behind the cursor too (a late commit): the nightly run and "Post now". */
  sweep?: boolean;
}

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
    if (code === 'BOOK_BELOW_ZERO') return 'CASH_LOW';
    if (code && MAPPING_CODES.has(code)) return 'MAPPING';
    return 'ERROR';
  }
  const message = error instanceof Error ? error.message : '';
  if (message.includes('ACCOUNT_FUND_BALANCE_LOW')) return 'FUND_BALANCE_LOW';
  if (message.includes('ACCOUNT_BOOK_BELOW_ZERO')) return 'CASH_LOW';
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
  /** Keys of the held ones, oldest day first (tried again after the new ones). */
  held: string[];
}

/**
 * Posting the fees' and the donations' money into the books (build program item 3b,
 * docs/accounts.md → Posting). Each money event is posted once, by its source key, in its own
 * transaction, one posting at a time per institute (an advisory lock in each posting's
 * transaction; two runs may overlap, and the source key makes that harmless). A failure holds that
 * event (HELD, with the reason, tried again by later runs after the new events) and never stops
 * the others, and nothing here ever touches a fee payment or a donation. Runs after a payment's or
 * a donation's commit (the queue), before a report (a short run, as no one, before the report's
 * transaction), on demand and nightly.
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

  /** Events since `since` (or, with ids, those sources' events), oldest first. */
  private async events(
    st: { start: IsoDate; since: Date | null; timezone: string },
    ids?: { fee: string[]; donation: string[] },
  ): Promise<MoneyEvent[]> {
    const q = { since: st.since, fromDay: st.start, timezone: st.timezone };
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

  /**
   * `GET /accounts/postings` and every report's answer: events not tried yet (since a week before
   * the cursor, so a late commit shows), the held ones, and the recent voids of money from before
   * the books' start (request transaction).
   */
  async status(): Promise<PostingStatusView> {
    const st = await this.state();
    if (!st) return { waiting: 0, held: [], heldCount: 0, preStartVoids: [] };
    const events = await this.events({ ...st, since: swept(st.cursor) });
    const known = await this.rows(events.map((e) => e.key));
    const tx = this.db.tx;
    const [held, heldCount, preStartVoids] = await Promise.all([
      tx.accountsPosting.findMany({
        where: { status: 'HELD' },
        orderBy: [{ eventDay: 'desc' }, { sourceKey: 'asc' }],
        take: HELD_LIST,
      }),
      tx.accountsPosting.count({ where: { status: 'HELD' } }),
      this.preStartVoids(st),
    ]);
    return {
      waiting: events.filter((e) => !known.has(e.key)).length,
      held: held.map(heldView).filter((h): h is HeldPostingView => h !== null),
      heldCount,
      preStartVoids,
    };
  }

  /** The last 30 days' reversals posted for voids of money from before the books' start. */
  private async preStartVoids(st: {
    start: IsoDate;
    timezone: string;
  }): Promise<PreStartVoidView[]> {
    const { today } = await this.accounts.today();
    const rows = await this.db.tx.voucher.findMany({
      where: {
        reversesId: null,
        sourceKey: { contains: '-void:' },
        NOT: { sourceKey: { startsWith: 'fee-payment-charge' } },
        voucherDate: { gte: dateToDb(addDays(today, -PRE_START_NOTE_DAYS)) },
      },
      orderBy: [{ voucherDate: 'desc' }, { createdAt: 'desc' }],
      take: PRE_START_LIST,
      select: {
        id: true,
        sourceKey: true,
        voucherDate: true,
        lines: { where: { side: 'DEBIT' }, select: { amountPaisa: true } },
      },
    });
    const keyed = rows
      .map((r) => ({ r, k: parsePostingKey(r.sourceKey!) }))
      .filter((x): x is { r: (typeof rows)[number]; k: NonNullable<typeof x.k> } => x.k !== null);
    if (!keyed.length) return [];
    // The originals' own days, read from their sources.
    const fee = keyed.filter((x) => x.k.source.startsWith('fee-')).map((x) => x.k.id);
    const donation = keyed.filter((x) => !x.k.source.startsWith('fee-')).map((x) => x.k.id);
    const events = await this.events({ ...st, since: null }, { fee, donation });
    const days = new Map(events.map((e) => [e.key, e.originalDay]));
    return keyed.map(({ r, k }) => ({
      sourceKey: r.sourceKey!,
      source: k.source,
      sourceId: k.id,
      eventDay: dateFromDb(r.voucherDate),
      originalDay: days.get(r.sourceKey!) ?? dateFromDb(r.voucherDate),
      amountPaisa: r.lines.reduce((t, l) => t + l.amountPaisa, 0),
      voucherId: r.id,
    }));
  }

  // ─────────────────────────── Running ───────────────────────────

  /**
   * Post what waits for one institute (its books started, ACCOUNTS on): first the events not
   * tried yet, oldest first, each in its own transaction, and the cursor moves once every one read
   * has its row (`complete`); then, apart, the held ones again (oldest day first, `heldMax` at
   * most), which never decide `complete`, so held events never starve new ones nor keep a job
   * queueing itself (review round 1 of #80). `maxEvents` / `budgetMs` stop a short run early (the
   * rest waits for the next). Never throws for one event; throws only when the database cannot be
   * reached or the institute is closed.
   */
  async run(
    tenantId: string,
    opts: PostingRunOptions = {},
  ): Promise<{ posted: number; skipped: number; held: number; complete: boolean }> {
    const result = { posted: 0, skipped: 0, held: 0, complete: true };
    const modules = await this.access.getEnabledModules(tenantId);
    if (!modules.includes('ACCOUNTS')) return result;
    const began = Date.now();
    const outOfTime = () => opts.budgetMs !== undefined && Date.now() - began > opts.budgetMs;
    const plan = await this.jobs.run(tenantId, () => this.plan(opts.sweep === true));
    if (!plan) return result;
    let done = 0;
    for (const e of plan.fresh) {
      if ((opts.maxEvents !== undefined && done >= opts.maxEvents) || outOfTime()) {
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
    const heldMax = Math.min(opts.heldMax ?? HELD_PER_RUN, plan.held.length);
    if (heldMax > 0 && !outOfTime()) {
      const again = await this.jobs.run(tenantId, () => this.heldEvents(plan, heldMax));
      for (const e of again) {
        if (outOfTime()) break;
        const outcome = await this.postOne(tenantId, e);
        if (outcome === 'POSTED') result.posted += 1;
        else if (outcome === 'SKIPPED') result.skipped += 1;
      }
    }
    return result;
  }

  /**
   * `POST /accounts/postings/sync` and the short run before a report (inside a request: each
   * event still gets its own transaction). A failure is logged; the status says what waits.
   */
  async catchUp(
    tenantId: string,
    opts: PostingRunOptions,
  ): Promise<{ posted: number; skipped: number; held: number; complete: boolean }> {
    try {
      return await this.run(tenantId, opts);
    } catch (error) {
      // A read-only (archived) institute posts nothing, quietly: its reports are still read.
      if (!isInstituteClosed(error)) {
        this.logger.error(`Posting for ${tenantId} failed: ${(error as Error).message}`);
      }
      return { posted: 0, skipped: 0, held: 0, complete: false };
    }
  }

  async runView(tenantId: string, opts: PostingRunOptions): Promise<PostingRunView> {
    const r = await this.catchUp(tenantId, opts);
    return { ...(await this.status()), posted: r.posted, skipped: r.skipped, newlyHeld: r.held };
  }

  private async plan(sweep: boolean): Promise<Plan | null> {
    const st = await this.state();
    if (!st) return null;
    const [{ now }] = (await this.db.tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`) as [
      { now: Date },
    ];
    const events = await this.events({ ...st, since: sweep ? swept(st.cursor) : st.cursor });
    const known = await this.rows(events.map((e) => e.key));
    const held = await this.db.tx.accountsPosting.findMany({
      where: { status: 'HELD' },
      orderBy: [{ eventDay: 'asc' }, { sourceKey: 'asc' }],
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

  /**
   * The first `max` held keys' events, read again from their sources whatever their day (one
   * dated before a later start is then skipped, BEFORE_START).
   */
  private async heldEvents(plan: Plan, max: number): Promise<MoneyEvent[]> {
    const keys = plan.held.slice(0, max);
    const fee: string[] = [];
    const donation: string[] = [];
    for (const key of keys) {
      const k = parsePostingKey(key);
      if (!k) continue;
      (k.source.startsWith('fee-') ? fee : donation).push(k.id);
    }
    const wanted = new Set(keys);
    const events = await this.events(
      { start: plan.start, since: null, timezone: plan.timezone },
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
   * or a transfer as a voucher of its day (an online payment's gateway charge as a payment of its
   * own); a void as the reversal of the posted voucher(s), dated the void's day (a closed day never
   * changes). An event voided before it was posted never enters the books (both SKIPPED, VOIDED).
   * Money from before the books' start is theirs (the opening balances), but its void after the
   * start takes the money out after it: a reversal built from the maps of the void's day.
   */
  private async post(e: MoneyEvent): Promise<Outcome> {
    const tx = this.db.tx;
    await lockPosting(tx);
    const row = await tx.accountsPosting.findFirst({ where: { sourceKey: e.key } });
    if (row && row.status !== 'HELD') return 'DONE';
    const settings = await this.accounts.settings();
    if (!settings) return 'DONE';
    if (e.originalDay < settings.booksStartDate) {
      if (!e.isVoid || e.day < settings.booksStartDate) {
        return this.finish(e, row, { skipped: 'BEFORE_START' });
      }
      await this.accounts.checkDate(e.day, settings);
      const [main, charge] = await this.vouchersFor(e);
      const note = `বাতিল (খাতা শুরুর আগের লেনদেন, ${e.originalDay})`;
      if (charge) {
        await this.accounts.writeVoucher(
          reversed(charge, e, chargeKey(e, 'fee-payment-charge-void'), null, note),
        );
      }
      const written = await this.accounts.writeVoucher(reversed(main, e, e.key, null, note));
      return this.finish(e, row, { voucherId: written.id });
    }
    if (!e.isVoid) {
      if (e.voidNow) return this.finish(e, row, { skipped: 'VOIDED' });
      await this.accounts.checkDate(e.day, settings);
      const [main, charge] = await this.vouchersFor(e);
      const written = await this.accounts.writeVoucher(main);
      if (charge) await this.accounts.writeVoucher(charge);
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
    // The charge's reversal first (it gives money back to the fund), then the payment's.
    const chargeOf = isFee(e)
      ? await tx.voucher.findFirst({
          where: { sourceKey: chargeKey(e, 'fee-payment-charge') },
          select: { id: true },
        })
      : null;
    if (chargeOf) {
      await this.accounts.writeVoucher(
        await this.reversalOf(chargeOf.id, e, chargeKey(e, 'fee-payment-charge-void')),
      );
    }
    const reversal = await this.reversalOf(original.voucherId!, e, e.key);
    const written = await this.accounts.writeVoucher(reversal);
    return this.finish(e, row, { voucherId: written.id });
  }

  /**
   * The event's voucher as posted from today's maps, and for an online fee payment with a known
   * gateway charge, the charge: a payment from the gateway's money account to gateway charges, in
   * the fund that got most of the money.
   */
  private async vouchersFor(e: MoneyEvent): Promise<[VoucherToWrite, VoucherToWrite | null]> {
    const t = await this.maps.targets();
    const main = await this.voucherFor(e, t);
    if (!isFee(e) || e.chargePaisa <= 0) return [main, null];
    const money = main.lines
      .filter((l) => l.side === 'DEBIT')
      .reduce((a, b) => (b.amountPaisa > a.amountPaisa ? b : a));
    return [
      main,
      {
        type: 'PAYMENT',
        purpose: 'ORDINARY',
        date: e.day,
        narration: clip(`পেমেন্ট গেটওয়ে চার্জ — রসিদ ${e.receiptNumber}`),
        lines: [
          {
            accountId: t.gatewayCharges(),
            fundId: money.fundId,
            side: 'DEBIT',
            amountPaisa: e.chargePaisa,
          },
          {
            accountId: money.accountId,
            fundId: money.fundId,
            side: 'CREDIT',
            amountPaisa: e.chargePaisa,
          },
        ],
        clientRequestId: randomUUID(),
        createdById: null,
        sourceKey: chargeKey(e, 'fee-payment-charge'),
      },
    ];
  }

  private async voucherFor(
    e: MoneyEvent,
    t: Awaited<ReturnType<AccountsPostingMaps['targets']>>,
  ): Promise<VoucherToWrite> {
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
        lines: receiptLines(t.method(postingMethodOf(e.method, e.channel)), parts),
      };
    }
    switch (e.kind) {
      case 'DONATION': {
        const f = await t.donationFund(e.fundId);
        return {
          ...base,
          type: 'RECEIPT',
          narration: clip(`দান — রসিদ ${e.receiptNumber}`),
          lines: receiptLines(t.method(postingMethodOf(e.method)), [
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

  /** The posted voucher's reversal (its exact mirror, AC-31), keyed `sourceKey`. */
  private async reversalOf(
    voucherId: string,
    e: MoneyEvent,
    sourceKey: string,
  ): Promise<VoucherToWrite> {
    const original = await this.db.tx.voucher.findUniqueOrThrow({
      where: { id: voucherId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    return reversed(
      {
        type: original.type,
        purpose: original.purpose,
        date: e.day,
        narration: original.narration,
        lines: original.lines.map((l) => ({
          accountId: l.accountId,
          fundId: l.fundId,
          side: l.side,
          amountPaisa: l.amountPaisa,
        })),
        clientRequestId: randomUUID(),
        createdById: null,
        sourceKey,
      },
      e,
      sourceKey,
      original.id,
      'বাতিল',
    );
  }
}

const TURNED: Record<VoucherType, VoucherType> = {
  RECEIPT: 'PAYMENT',
  PAYMENT: 'RECEIPT',
  CONTRA: 'CONTRA',
  JOURNAL: 'JOURNAL',
};

/** A voucher undone on the event's day: every side swapped, the type turned round. */
function reversed(
  v: VoucherToWrite,
  e: MoneyEvent,
  sourceKey: string,
  reversesId: string | null,
  note: string,
): VoucherToWrite {
  return {
    type: TURNED[v.type],
    purpose: v.purpose,
    date: e.day,
    narration: clip(`${note} — ${v.narration}`),
    lines: reversedLines(v.lines),
    clientRequestId: randomUUID(),
    createdById: null,
    sourceKey,
    ...(reversesId ? { reversesId } : {}),
  };
}

/** The key of an online fee payment's gateway charge voucher, or of its reversal. */
function chargeKey(e: MoneyEvent, source: 'fee-payment-charge' | 'fee-payment-charge-void') {
  return postingKey(source, isFee(e) ? e.paymentId : (e as DonationMoneyEvent).sourceId);
}

/** A week behind the cursor (null stays null: everything). */
function swept(cursor: Date | null): Date | null {
  return cursor ? new Date(cursor.getTime() - POSTING_SWEEP_MS) : null;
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
