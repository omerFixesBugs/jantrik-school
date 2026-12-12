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
  payrollPostingMethod,
  payslipJournalLines,
  postingKey,
  postingMethodOf,
  receiptLines,
  reversedLines,
  type HeldPostingView,
  type HeldReason,
  type IsoDate,
  type OpeningPayrollView,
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
import { PayrollMoneyEvents, type PayrollMoneyEvent } from '../payroll/payroll-money-events.js';
import {
  firstRows,
  type MoneyEventPosition,
  type MoneyEventRow,
} from '../common/money-event-page.js';
import { AccountsPostingMaps, PostingHeld, lockPosting } from './accounts-posting-maps.service.js';
import { AccountsService, type VoucherToWrite } from './accounts.service.js';

/** A fees, donations or payroll (4c) money event. */
type MoneyEvent = FeeMoneyEvent | DonationMoneyEvent | PayrollMoneyEvent;

/** Which source's reader an event key belongs to. */
const readerOf = (source: string): 'fee' | 'donation' | 'payroll' =>
  source.startsWith('fee-') ? 'fee' : source.startsWith('payroll-') ? 'payroll' : 'donation';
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
/** Rows read per source query (review round 2 of #80: a long wait is read a page at a time). */
const PAGE = 500;
/** The waiting count stops here (`waitingMore`): the banner says "1 000+". */
export const WAITING_MAX = 1_000;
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
  /**
   * Held events tried again after the new ones (none unless given: only the nightly run, "Post
   * now" and the run after a hand-made change to the books, review round 2 of #80); never
   * counted for `complete`.
   */
  heldMax?: number;
  /** Read a week behind the cursor too (a late commit): the nightly run and "Post now". */
  sweep?: boolean;
  /** Rows read per source query (500; tests read smaller pages). */
  pageSize?: number;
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
    if (code === 'BOOK_BELOW_ZERO') return 'BOOK_LOW';
    if (code === 'FUND_RESTRICTED') return 'RESTRICTED';
    if (code && MAPPING_CODES.has(code)) return 'MAPPING';
    return 'ERROR';
  }
  const message = error instanceof Error ? error.message : '';
  if (message.includes('ACCOUNT_FUND_BALANCE_LOW')) return 'FUND_BALANCE_LOW';
  if (message.includes('ACCOUNT_BOOK_BELOW_ZERO')) return 'BOOK_LOW';
  if (message.includes('ACCOUNT_FUND_RESTRICTED:')) return 'RESTRICTED';
  if (message.includes('VOUCHER_LOCKED')) return 'LOCKED';
  return 'ERROR';
}

interface Plan {
  start: IsoDate;
  timezone: string;
  /** The database's now, when the plan was read. */
  now: Date;
  /** Events not tried yet, oldest first (`maxEvents` at most). */
  fresh: MoneyEvent[];
  /**
   * Where the events not read yet begin (the next new event past `maxEvents`, or the end of the
   * last page read); null when every event since the plan's start was read.
   */
  resume: Date | null;
  /** Keys of the held ones to try again, least recently tried first (`heldMax` at most). */
  held: string[];
}

/**
 * Posting the fees' and the donations' money into the books (build program item 3b,
 * docs/accounts.md → Posting). Each money event is posted once, by its source key, in its own
 * transaction, one posting at a time per institute (an advisory lock in each posting's
 * transaction; two runs may overlap, and the source key makes that harmless). A failure holds that
 * event (HELD, with the reason) and never stops the others; held events are tried again only by
 * the nightly run, "Post now" and the run after a hand-made change to the books (review round 2
 * of #80), and nothing here ever touches a fee payment or a donation. Runs after a payment's or
 * a donation's commit (the queue), before a report and on "Post now" (as no one, before the
 * request's transaction), after a hand-made change and nightly. The sources are read a page at a
 * time (by time, stream and id), so a long wait is never read whole.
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
    private readonly payroll: PayrollMoneyEvents,
  ) {}

  // ─────────────────────────── Reading ───────────────────────────

  private async state() {
    const s = await this.db.tx.accountsSettings.findFirst();
    if (!s) return null;
    const { timezone } = await this.accounts.today();
    return { start: dateFromDb(s.booksStartDate), cursor: s.postingCursor, timezone };
  }

  /** Every event of these sources, whatever their day; oldest first. */
  private async events(
    timezone: string,
    ids: { fee: string[]; donation: string[]; payroll: string[] },
  ): Promise<MoneyEvent[]> {
    const fee = await this.fees.list({ ids: ids.fee, timezone });
    const donation = await this.donations.list({ ids: ids.donation, timezone });
    const payroll = await this.payroll.list({ ids: ids.payroll, timezone });
    return [...fee, ...donation, ...payroll].sort(
      (a, b) => a.at.getTime() - b.at.getTime() || Number(a.isVoid) - Number(b.isVoid),
    );
  }

  /**
   * One page of both sources' rows after `after` (oldest first, at most `limit`), and whether
   * more may follow.
   */
  private async page(
    st: { start: IsoDate; timezone: string },
    since: Date | null,
    after: MoneyEventPosition | null,
    limit: number,
  ): Promise<{ rows: MoneyEventRow<MoneyEvent>[]; more: boolean }> {
    const q = { since, fromDay: st.start, timezone: st.timezone, after, limit };
    const fee = await this.fees.page(q);
    const donation = await this.donations.page(q);
    const payroll = await this.payroll.page(q);
    return {
      rows: firstRows<MoneyEvent>(limit, fee, donation, payroll),
      more: fee.length + donation.length + payroll.length >= limit,
    };
  }

  /**
   * The events since `since` that have no posting row yet, a page at a time, oldest first: each
   * page's new ones go to `take`, which says whether to read on.
   */
  private async scan(
    st: { start: IsoDate; timezone: string },
    since: Date | null,
    pageSize: number,
    take: (fresh: { pos: MoneyEventPosition; event: MoneyEvent }[]) => boolean,
  ): Promise<{ last: MoneyEventPosition | null; done: boolean }> {
    let after: MoneyEventPosition | null = null;
    for (;;) {
      const { rows, more } = await this.page(st, since, after, pageSize);
      const known = await this.rows(rows.flatMap((r) => (r.event ? [r.event.key] : [])));
      const fresh = rows.flatMap((r) =>
        r.event && !known.has(r.event.key) ? [{ pos: r.pos, event: r.event }] : [],
      );
      const last: MoneyEventPosition | null = rows.at(-1)?.pos ?? after;
      if (!take(fresh)) return { last, done: false };
      if (!more) return { last, done: true };
      after = last;
    }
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
  async status(opts: { waitingMax?: number } = {}): Promise<PostingStatusView> {
    const st = await this.state();
    if (!st) return { waiting: 0, waitingMore: false, held: [], heldCount: 0, preStartVoids: [] };
    const max = opts.waitingMax ?? WAITING_MAX;
    let waiting = 0;
    let waitingMore = false;
    await this.scan(st, swept(st.cursor), PAGE, (fresh) => {
      waiting += fresh.length;
      if (waiting > max) {
        waiting = max;
        waitingMore = true;
        return false;
      }
      return true;
    });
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
      waiting,
      waitingMore,
      held: held.map(heldView).filter((h): h is HeldPostingView => h !== null),
      heldCount,
      preStartVoids,
    };
  }

  /**
   * `GET /accounts/postings/opening-payroll` (OWNER/ADMIN; review rounds 1 and 2 of #84, PB-69,
   * PB-82, PB-83): payroll's part of the opening balances. What payroll recorded before the
   * books' start is never posted, while what follows it is (a recovery or a repayment credits
   * staff advances, a payout debits salaries payable): staff advances and salaries payable
   * outstanding at the start belong in the opening balances, per fund, in payroll's accounts;
   * the opening advances they cannot settle are listed for a voucher by hand.
   */
  async openingPayroll(): Promise<OpeningPayrollView> {
    const st = await this.state();
    const empty: OpeningPayrollView = {
      advances: { accountId: null, funds: [] },
      payable: { accountId: null, funds: [] },
      byHand: [],
    };
    if (!st) return empty;
    const o = await this.payroll.opening({ fromDay: st.start, timezone: st.timezone });
    const advancesAccountId = await this.maps.salaryMapAccountId('PAYROLL_ADVANCES');
    const payableAccountId = await this.maps.salaryMapAccountId('PAYROLL_PAYABLE');
    const ids = new Set(
      [...o.advances, ...o.payable, ...o.byHand].flatMap((r) => (r.fundId ? [r.fundId] : [])),
    );
    const funds = await this.db.tx.accountFund.findMany({
      where: { OR: [{ isGeneral: true }, { id: { in: [...ids] } }] },
      orderBy: [{ isGeneral: 'desc' }, { sortOrder: 'asc' }, { nameBn: 'asc' }],
      select: {
        id: true,
        nameBn: true,
        nameEn: true,
        isGeneral: true,
        restricted: true,
        isActive: true,
      },
    });
    const general = funds.find((f) => f.isGeneral);
    const fundOf = (id: string | null) => (id ? funds.find((f) => f.id === id) : general);
    /** Sums per books fund (null: General), in the funds' order. */
    const perFund = <T extends { fundId: string | null }, V extends object>(
      rows: T[],
      add: (sum: V | undefined, r: T) => V,
    ) => {
      const by = new Map<string, V>();
      for (const r of rows) {
        const f = fundOf(r.fundId);
        if (f) by.set(f.id, add(by.get(f.id), r));
      }
      return funds.flatMap((fund) => {
        const v = by.get(fund.id);
        return v ? [{ fund, ...v }] : [];
      });
    };
    return {
      advances: {
        accountId: advancesAccountId,
        funds: perFund(
          o.advances,
          (sum: { outstandingPaisa: number; advances: number } | undefined, r) => ({
            outstandingPaisa: (sum?.outstandingPaisa ?? 0) + r.outstandingPaisa,
            advances: (sum?.advances ?? 0) + r.advances,
          }),
        ),
      },
      payable: {
        accountId: payableAccountId,
        funds: perFund(
          o.payable,
          (sum: { payablePaisa: number; payslips: number } | undefined, r) => ({
            payablePaisa: (sum?.payablePaisa ?? 0) + r.payablePaisa,
            payslips: (sum?.payslips ?? 0) + r.payslips,
          }),
        ),
      },
      byHand: o.byHand.flatMap(({ fundId, ...r }) => {
        const fund = fundOf(fundId);
        return fund ? [{ ...r, fund }] : [];
      }),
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
    const of = (r: 'fee' | 'donation' | 'payroll') =>
      keyed.filter((x) => readerOf(x.k.source) === r).map((x) => x.k.id);
    const events = await this.events(st.timezone, {
      fee: of('fee'),
      donation: of('donation'),
      payroll: of('payroll'),
    });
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
   * tried yet, oldest first (read a page at a time, `maxEvents` at most), each in its own
   * transaction; the cursor moves to just before the run's moment once every event read has its
   * row (`complete`), or else up to the first event left (review round 2 of #80); then, apart, up
   * to `heldMax` held ones again (least recently tried first, so events held for good never starve
   * the others; none unless given), which never decide
   * `complete`, so held events never starve new ones nor keep a job queueing itself.
   * `budgetMs` stops a short run early (the rest waits for the next). Never throws for one event;
   * throws only when the database cannot be reached or the institute is closed.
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
    const plan = await this.jobs.run(tenantId, () => this.plan(opts));
    if (!plan) return result;
    // Where the events not posted by this run begin (null: none are left).
    let left = plan.resume;
    for (const e of plan.fresh) {
      if (outOfTime()) {
        left = e.at;
        break;
      }
      const outcome = await this.postOne(tenantId, e);
      if (outcome === 'POSTED') result.posted += 1;
      else if (outcome === 'SKIPPED') result.skipped += 1;
      else if (outcome === 'HELD') result.held += 1;
    }
    result.complete = left === null;
    // Every event before the new cursor has its row now (posted, skipped or held): the cursor
    // moves to just before the plan's moment, or to the first event left if that is earlier
    // (never back; not at all if the books' start moved meanwhile). A late commit before it is
    // found by the week the nightly run, "Post now" and the status read behind it.
    const margin = new Date(plan.now.getTime() - POSTING_CURSOR_MARGIN_MS);
    const cursor = left && left < margin ? left : margin;
    await this.jobs.run(
      tenantId,
      () =>
        this.db.tx.$executeRaw`
        UPDATE public.accounts_settings
        SET posting_cursor = GREATEST(COALESCE(posting_cursor, '-infinity'::timestamptz), ${cursor})
        WHERE books_start_date = ${dateToDb(plan.start)}`,
    );
    if (plan.held.length > 0 && !outOfTime()) {
      const again = await this.jobs.run(tenantId, () => this.heldEvents(plan));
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

  /** "Post now"'s answer: what the run did (PostNowGuard, before the transaction), the status. */
  async runView(r: { posted: number; skipped: number; held: number }): Promise<PostingRunView> {
    return { ...(await this.status()), posted: r.posted, skipped: r.skipped, newlyHeld: r.held };
  }

  private async plan(opts: PostingRunOptions): Promise<Plan | null> {
    const st = await this.state();
    if (!st) return null;
    const [{ now }] = (await this.db.tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`) as [
      { now: Date },
    ];
    const max = opts.maxEvents ?? Number.POSITIVE_INFINITY;
    const fresh: MoneyEvent[] = [];
    let next = null as Date | null;
    const read = await this.scan(
      st,
      opts.sweep === true ? swept(st.cursor) : st.cursor,
      opts.pageSize ?? PAGE,
      (page) => {
        for (const r of page) {
          if (fresh.length >= max) {
            next = r.pos.at;
            return false;
          }
          fresh.push(r.event);
        }
        return true;
      },
    );
    const heldMax = opts.heldMax ?? 0;
    const held =
      heldMax > 0
        ? await this.db.tx.accountsPosting.findMany({
            where: { status: 'HELD' },
            // Least recently tried first: every failed try stamps `updated_at` (hold()).
            orderBy: [{ updatedAt: 'asc' }, { eventDay: 'asc' }, { sourceKey: 'asc' }],
            select: { sourceKey: true },
            take: heldMax,
          })
        : [];
    return {
      start: st.start,
      timezone: st.timezone,
      now,
      fresh,
      // Unread events begin at the next new one past `maxEvents`, or where the last page ended.
      resume: next ?? (read.done ? null : (read.last?.at ?? null)),
      held: held.map((h) => h.sourceKey),
    };
  }

  /**
   * The held keys' events, read again from their sources whatever their day (one dated before a
   * later start is then skipped, BEFORE_START).
   */
  private async heldEvents(plan: Plan): Promise<MoneyEvent[]> {
    const ids = { fee: new Set<string>(), donation: new Set<string>(), payroll: new Set<string>() };
    for (const key of plan.held) {
      const k = parsePostingKey(key);
      if (!k) continue;
      ids[readerOf(k.source)].add(k.id);
    }
    const wanted = new Set(plan.held);
    const events = await this.events(plan.timezone, {
      fee: [...ids.fee],
      donation: [...ids.donation],
      payroll: [...ids.payroll],
    });
    return events.filter((e) => wanted.has(e.key));
  }

  /** One event in its own transaction; if it cannot be posted, its HELD row in another. */
  private async postOne(tenantId: string, e: MoneyEvent): Promise<Outcome> {
    try {
      return await this.jobs.run(tenantId, () => this.post(e));
    } catch (error) {
      if (error instanceof InstituteClosedError) throw error;
      const reason = heldReason(error);
      const changed = await this.jobs.run(tenantId, () => this.hold(e, reason));
      // Logged once, when it comes to be held for an unknown failure (not at every try after).
      if (changed && reason === 'ERROR') {
        this.logger.error(`Posting ${e.key} failed: ${(error as Error).message}`);
      }
      return 'HELD';
    }
  }

  /**
   * Write (or move) the event's row to HELD, unless it became final meanwhile; whether its state
   * changed (a new row or another reason). A held row tried again and failing for the same reason
   * is stamped (`updated_at`), so it goes to the back of the held ones tried again: one held for
   * good (a locked day) never takes the turn of one that can post now (verification of round 2
   * of #80).
   */
  private async hold(e: MoneyEvent, reason: HeldReason): Promise<boolean> {
    const tx = this.db.tx;
    await lockPosting(tx);
    const row = await tx.accountsPosting.findFirst({ where: { sourceKey: e.key } });
    if (row && row.status !== 'HELD') return false;
    if (row) {
      if (row.reason === reason) {
        await tx.$executeRaw`
          UPDATE public.accounts_postings SET updated_at = now() WHERE id = ${row.id}::uuid`;
        return false;
      }
      await tx.accountsPosting.update({ where: { id: row.id }, data: { reason } });
      return true;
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
    return true;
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
   * start takes the money out after it: a reversal built from the maps of the void's day. An
   * event's vouchers (a payment and its charge, or their reversals) are written together: every
   * row lock of both before either's counter (review round 2 of #80).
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
      const { main, charge, restrict } = await this.vouchersFor(e);
      const note = `বাতিল (খাতা শুরুর আগের লেনদেন, ${e.originalDay})`;
      // The charge's reversal first (it gives money back to the fund), then the payment's.
      const written = await this.write(
        [
          ...(charge
            ? [reversed(charge, e, chargeKey(e, 'fee-payment-charge-void'), null, note)]
            : []),
          reversed(main, e, e.key, null, note),
        ],
        restrict,
      );
      return this.finish(e, row, { voucherId: written.at(-1)!.id });
    }
    if (!e.isVoid) {
      if (e.voidNow) return this.finish(e, row, { skipped: 'VOIDED' });
      await this.accounts.checkDate(e.day, settings);
      const { main, charge, restrict } = await this.vouchersFor(e);
      const [written] = await this.write([main, ...(charge ? [charge] : [])], restrict);
      return this.finish(e, row, { voucherId: written!.id });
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
    const written = await this.write(
      [
        ...(chargeOf
          ? [await this.reversalOf(chargeOf.id, e, chargeKey(e, 'fee-payment-charge-void'))]
          : []),
        await this.reversalOf(original.voucherId!, e, e.key),
      ],
      new Set(),
    );
    return this.finish(e, row, { voucherId: written.at(-1)!.id });
  }

  /**
   * An event's vouchers, together (AccountsService.writeVouchers); a books fund to restrict (its
   * donation fund was restricted later) is restricted under their locks.
   */
  private write(vs: VoucherToWrite[], restrict: ReadonlySet<string>) {
    const funds = [...restrict];
    return this.accounts.writeVouchers(vs, {
      lockFunds: funds,
      underLocks: funds.length ? () => this.maps.restrictFunds(funds) : undefined,
    });
  }

  /**
   * The event's voucher as posted from today's maps, and for an online fee payment with a known
   * gateway charge, the charge: a payment from the gateway's money account to gateway charges, in
   * the fund that got most of the money. With the books funds to restrict that the maps found.
   */
  private async vouchersFor(e: MoneyEvent): Promise<{
    main: VoucherToWrite;
    charge: VoucherToWrite | null;
    restrict: ReadonlySet<string>;
  }> {
    const t = await this.maps.targets();
    const main = await this.voucherFor(e, t);
    if (!isFee(e) || e.chargePaisa <= 0) return { main, charge: null, restrict: t.restrict };
    const money = main.lines
      .filter((l) => l.side === 'DEBIT')
      .reduce((a, b) => (b.amountPaisa > a.amountPaisa ? b : a));
    return {
      main,
      restrict: t.restrict,
      charge: {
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
    };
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
      // Payroll (4c): a payslip's accrual journal (PB-9), a payout, a repayment.
      case 'PAYSLIP': {
        // A void built here (of a payslip from before the books' start) takes the expense back:
        // no fund's restriction stops it (review round 1 of #84, PB-71).
        const fundId = await t.salaryFund(e.fundId, !e.isVoid);
        // Each recovery in its advance's fund (PB-67): the money left that fund when the advance
        // was given (checked then), so no restriction holds its recovery.
        const funds = new Map<string | null, string>([[e.fundId, fundId]]);
        const recoveries: { fundId: string; amountPaisa: number }[] = [];
        for (const r of e.recoveries) {
          if (!funds.has(r.fundId)) funds.set(r.fundId, await t.salaryFund(r.fundId, false));
          recoveries.push({ fundId: funds.get(r.fundId)!, amountPaisa: r.amountPaisa });
        }
        const recovered = recoveries.some((r) => r.amountPaisa > 0);
        // An account is needed only for a part that is there (books started before 4c may lack
        // 4302 and post every payslip without other deductions).
        const lines = payslipJournalLines({
          fundId,
          earnings: e.earnings.map((l) => ({
            accountId: t.salaryExpense(l.componentId),
            amountPaisa: l.amountPaisa,
          })),
          payableAccountId: e.netPaisa > 0 ? t.salaryAccount('PAYROLL_PAYABLE') : '',
          netPaisa: e.netPaisa,
          advancesAccountId: recovered ? t.salaryAccount('PAYROLL_ADVANCES') : '',
          recoveries,
          deductionsAccountId:
            e.otherDeductionsPaisa > 0 ? t.salaryAccount('PAYROLL_DEDUCTIONS') : '',
          otherDeductionsPaisa: e.otherDeductionsPaisa,
        });
        if (!lines) throw new PostingHeld('ERROR', `Payslip ${e.number} does not balance`);
        return {
          ...base,
          type: 'JOURNAL',
          narration: clip(`বেতন — ${e.number} (${e.employeeCode}, ${e.month})`),
          lines,
        };
      }
      case 'PAYOUT': {
        // Money out of the fund; a void built here (of a payout from before the books' start)
        // brings it back, and no restriction stops money coming in (PB-71).
        const fundId = await t.salaryFund(e.fundId, !e.isVoid);
        const owed = t.salaryAccount(
          e.target === 'PAYSLIP' ? 'PAYROLL_PAYABLE' : 'PAYROLL_ADVANCES',
        );
        const money = t.method(payrollPostingMethod(e.method));
        return {
          ...base,
          type: 'PAYMENT',
          narration: clip(
            e.target === 'PAYSLIP'
              ? `বেতন পরিশোধ — ${e.number} (${e.employeeCode})`
              : `অগ্রিম প্রদান — ${e.number} (${e.employeeCode})`,
          ),
          lines: [
            { accountId: owed, fundId, side: 'DEBIT', amountPaisa: e.amountPaisa },
            { accountId: money, fundId, side: 'CREDIT', amountPaisa: e.amountPaisa },
          ],
        };
      }
      case 'REPAYMENT': {
        // Money coming back: no fund's restriction stops it. A void built here (of a repayment
        // from before the books' start) takes it out again, as an advance does (PB-71).
        const fundId = await t.salaryFund(e.fundId, e.isVoid);
        return {
          ...base,
          type: 'RECEIPT',
          narration: clip(`অগ্রিম ফেরত — ${e.number} (${e.employeeCode})`),
          lines: [
            {
              accountId: t.method(payrollPostingMethod(e.method)),
              fundId,
              side: 'DEBIT',
              amountPaisa: e.amountPaisa,
            },
            {
              accountId: t.salaryAccount('PAYROLL_ADVANCES'),
              fundId,
              side: 'CREDIT',
              amountPaisa: e.amountPaisa,
            },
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
