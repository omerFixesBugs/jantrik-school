import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  balanceSheet as balanceSheetOf,
  cashFlow as cashFlowOf,
  takaText,
  toCsv,
  type AccountKind,
  type AccountsSettingsView,
  type BalanceSheetGroup,
  type BalanceSheetReport,
  type BalanceSheetSectionView,
  type BalanceSheetResult,
  type CashFlowLineView,
  type CashFlowReport,
  type CashFlowSection,
  type FundAccountAmount,
  type FundAccountTotals,
  type IsoDate,
  type StatementAccount,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { AccountsService, accountRef } from './accounts.service.js';

type Locale = 'bn' | 'en';
type Named = { nameBn: string; nameEn: string | null };
type FundPick = { id: string; nameBn: string; nameEn: string | null };
type GroupRow = { id: string; nameBn: string; nameEn: string | null; kind: AccountKind };
type AccountRow = Prisma.AccountGetPayload<{ include: { group: { select: { systemKey: true } } } }>;

const nameIn = (locale: Locale, n: Named) => (locale === 'bn' ? n.nameBn : (n.nameEn ?? n.nameBn));
const fundPick = (f: FundPick): FundPick => ({ id: f.id, nameBn: f.nameBn, nameEn: f.nameEn });

/** Debit-positive amount of a line, in SQL. */
const SIGNED = Prisma.sql`CASE WHEN l.side = 'DEBIT' THEN l.amount_paisa ELSE -l.amount_paisa END`;

/**
 * The balance sheet and the cash flow statement (phase 2 item 7c, docs/accounts.md → Balance sheet
 * and cash flow): two read-only reports of the books, each on screen and as CSV, after the short
 * posting run (the controller's PostFirstGuard) like every report. Live vouchers only. The
 * arithmetic is `balanceSheet` and `cashFlow` of @jantrik/shared; the sums come from SQL, one
 * query at a time in the request's transaction. Neither adds a balancing figure: sides that differ
 * are shown and logged as an error.
 */
@Injectable()
export class AccountsStatementsService {
  private readonly logger = new Logger(AccountsStatementsService.name);

  constructor(
    private readonly db: Db,
    private readonly books: AccountsService,
    private readonly context: RequestContext,
  ) {}

  /** A report's day: from the books' start (409 NOT_STARTED before it is set) to today. */
  private checkDay(date: IsoDate, settings: AccountsSettingsView, today: IsoDate): void {
    if (date > today) throw apiError(422, 'FUTURE_DATE', 'A report is never of a day after today');
    if (date < settings.booksStartDate) {
      throw apiError(422, 'BEFORE_START', 'A report starts on or after the books’ start', {
        booksStartDate: settings.booksStartDate,
      });
    }
  }

  private async fund(id: string | undefined): Promise<FundPick | null> {
    if (!id) return null;
    const f = await this.db.tx.accountFund.findUnique({ where: { id } });
    if (!f) throw new NotFoundException('Fund not found');
    return fundPick(f);
  }

  /** The chart as the statements read it (every account, open or closed: history counts). */
  private async chart(): Promise<{ rows: AccountRow[]; map: Map<string, StatementAccount> }> {
    const rows = await this.db.tx.account.findMany({
      include: { group: { select: { systemKey: true } } },
      orderBy: { code: 'asc' },
    });
    const map = new Map<string, StatementAccount>(
      rows.map((a) => [
        a.id,
        {
          id: a.id,
          kind: a.kind,
          book: a.book,
          systemKey: a.systemKey,
          groupSystemKey: a.group?.systemKey ?? null,
          cashFlowClass: a.cashFlowClass,
        },
      ]),
    );
    return { rows, map };
  }

  private async instituteName(): Promise<string> {
    return (await this.db.tx.tenant.findFirstOrThrow({ select: { name: true } })).name;
  }

  // ─────────────────────────── The balance sheet ───────────────────────────

  async balanceSheet(q: { asOf: IsoDate; fundId?: string }): Promise<BalanceSheetReport> {
    const tx = this.db.tx;
    const settings = await this.books.requireStarted();
    const { today } = await this.books.today();
    this.checkDay(q.asOf, settings, today);
    const fund = await this.fund(q.fundId);
    const inFund = q.fundId ? Prisma.sql`AND l.fund_id = ${q.fundId}::uuid` : Prisma.empty;
    // Every account's and fund's debits and credits up to the day, the opening journal included
    // (it is dated the books' start): the trial balance's sums.
    const sums = await tx.$queryRaw<
      { account_id: string; fund_id: string; debit: bigint; credit: bigint }[]
    >`
      SELECT l.account_id::text AS account_id, l.fund_id::text AS fund_id,
             COALESCE(SUM(l.amount_paisa) FILTER (WHERE l.side = 'DEBIT'), 0)::bigint AS debit,
             COALESCE(SUM(l.amount_paisa) FILTER (WHERE l.side = 'CREDIT'), 0)::bigint AS credit
      FROM public.voucher_lines l
      JOIN public.vouchers v ON v.id = l.voucher_id
      WHERE v.status = 'ACTIVE' AND v.voucher_date <= ${q.asOf}::date ${inFund}
      GROUP BY l.account_id, l.fund_id`;
    const totals: FundAccountTotals[] = sums.map((r) => ({
      accountId: r.account_id,
      fundId: r.fund_id,
      debitPaisa: Number(r.debit),
      creditPaisa: Number(r.credit),
    }));
    const { rows: accounts, map } = await this.chart();
    const groups = await tx.accountGroup.findMany({
      orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }],
    });
    const allFunds = await tx.accountFund.findMany({
      orderBy: [{ isGeneral: 'desc' }, { sortOrder: 'asc' }, { nameBn: 'asc' }],
    });
    const name = await this.instituteName();

    // The columns: the funds with anything on the sheet (one fund with `fundId`). A fund whose
    // every balance is 0 adds nothing, so its rows are dropped with its column.
    const candidates = fund
      ? [fund]
      : allFunds.filter((f) => totals.some((t) => t.fundId === f.id));
    const first = balanceSheetOf(
      totals,
      map,
      candidates.map((f) => f.id),
    );
    const shown = (f: FundPick) =>
      fund !== null ||
      first.surplusByFund[f.id] !== 0 ||
      [first.assets, first.liabilities, first.funds].some((s) =>
        s.lines.some((l) => (l.byFund[f.id] ?? 0) !== 0),
      );
    const columns = candidates.filter(shown).map(fundPick);
    const kept = new Set(columns.map((f) => f.id));
    const sheet = balanceSheetOf(
      totals.filter((t) => kept.has(t.fundId)),
      map,
      columns.map((f) => f.id),
    );
    if (!sheet.balanced) this.logImbalance('balance sheet', q.asOf, sheet);

    const byId = new Map(accounts.map((a) => [a.id, a]));
    const section = (
      kind: AccountKind,
      s: BalanceSheetResult['assets'],
    ): BalanceSheetSectionView => ({
      groups: this.grouped(kind, s.lines, groups, byId, columns),
      byFund: s.byFund,
      totalPaisa: s.totalPaisa,
    });
    return {
      asOf: q.asOf,
      booksStartDate: settings.booksStartDate,
      fund,
      funds: columns,
      assets: section('ASSET', sheet.assets),
      liabilities: section('LIABILITY', sheet.liabilities),
      equity: section('EQUITY', sheet.funds),
      surplusByFund: sheet.surplusByFund,
      surplusPaisa: sheet.surplusPaisa,
      claimsByFund: sheet.claimsByFund,
      claimsPaisa: sheet.claimsPaisa,
      differenceByFund: sheet.differenceByFund,
      differencePaisa: sheet.differencePaisa,
      balanced: sheet.balanced,
      institute: { name },
    };
  }

  /**
   * A section's lines by group: the groups of its kind in their order (for assets, those holding a
   * cash or bank account first), each line by code; the accounts with no group last, as "Other …"
   * (`group: null`).
   */
  private grouped(
    kind: AccountKind,
    lines: BalanceSheetResult['assets']['lines'],
    groups: GroupRow[],
    accounts: Map<string, AccountRow>,
    columns: FundPick[],
  ): BalanceSheetGroup[] {
    const byGroup = new Map<string | null, typeof lines>();
    for (const line of lines) {
      const groupId = accounts.get(line.accountId)!.groupId;
      byGroup.set(groupId, [...(byGroup.get(groupId) ?? []), line]);
    }
    const holdsBook = (groupId: string) =>
      (byGroup.get(groupId) ?? []).some((l) => accounts.get(l.accountId)!.book !== null);
    const ordered = groups
      .filter((g) => g.kind === kind && byGroup.has(g.id))
      .map((g, i) => ({ g, i }))
      .sort((a, b) => Number(holdsBook(b.g.id)) - Number(holdsBook(a.g.id)) || a.i - b.i)
      .map(({ g }) => g);
    const out: BalanceSheetGroup[] = [];
    for (const g of [...ordered, ...(byGroup.has(null) ? [null] : [])]) {
      const rows = byGroup
        .get(g?.id ?? null)!
        .map((l) => ({
          account: accountRef(accounts.get(l.accountId)!),
          byFund: l.byFund,
          totalPaisa: l.totalPaisa,
          odd: l.odd,
        }))
        .sort((a, b) => a.account.code.localeCompare(b.account.code));
      const byFund = Object.fromEntries(columns.map((f) => [f.id, 0])) as Record<string, number>;
      for (const r of rows) {
        for (const [f, v] of Object.entries(r.byFund)) byFund[f] = (byFund[f] ?? 0) + v;
      }
      out.push({
        group: g ? { id: g.id, nameBn: g.nameBn, nameEn: g.nameEn } : null,
        rows,
        byFund,
        totalPaisa: rows.reduce((s, r) => s + r.totalPaisa, 0),
      });
    }
    return out;
  }

  /** Sides that differ (never expected: the database balances every voucher in each fund). */
  private logImbalance(
    report: string,
    when: string,
    detail: { differencePaisa: number; differenceByFund?: Record<string, number> },
  ): void {
    this.logger.error(
      `The ${report} of ${this.context.requireTenantId()} (${when}) does not balance: ` +
        `difference ${detail.differencePaisa} paisa` +
        (detail.differenceByFund ? `, by fund ${JSON.stringify(detail.differenceByFund)}` : ''),
    );
  }

  async balanceSheetCsv(
    q: { asOf: IsoDate; fundId?: string },
    locale: Locale,
  ): Promise<{ filename: string; csv: string }> {
    const r = await this.balanceSheet(q);
    const bn = locale === 'bn';
    // One fund: one amount column; every fund: a column per fund and the total.
    const perFund = r.fund === null;
    const cells = (byFund: Record<string, number>, total: number) => [
      ...(perFund ? r.funds.map((f) => takaText(byFund[f.id] ?? 0)) : []),
      takaText(total),
    ];
    const other: Record<string, string> = bn
      ? { ASSET: 'অন্যান্য সম্পদ', LIABILITY: 'অন্যান্য দায়', EQUITY: 'অন্যান্য তহবিল' }
      : { ASSET: 'Other assets', LIABILITY: 'Other liabilities', EQUITY: 'Other funds' };
    const oddNote = (kind: string) =>
      kind === 'ASSET'
        ? bn
          ? 'ক্রেডিট স্থিতি'
          : 'Credit balance'
        : bn
          ? 'ডেবিট স্থিতি'
          : 'Debit balance';
    const section = (
      kind: AccountKind,
      title: string,
      total: string,
      s: BalanceSheetSectionView,
    ) => [
      [title],
      ...s.groups.flatMap((g) => [
        [g.group ? nameIn(locale, g.group) : other[kind]!],
        ...g.rows.map((row) => [
          row.account.code,
          nameIn(locale, row.account),
          ...cells(row.byFund, row.totalPaisa),
          row.odd ? oddNote(kind) : '',
        ]),
      ]),
      ['', total, ...cells(s.byFund, s.totalPaisa)],
    ];
    return {
      filename: `balance-sheet-${r.asOf}.csv`,
      csv: toCsv([
        [r.institute.name],
        [
          bn ? `স্থিতিপত্র, ${r.asOf} পর্যন্ত` : `Balance sheet as of ${r.asOf}`,
          r.fund ? nameIn(locale, r.fund) : '',
        ],
        [
          bn ? 'কোড' : 'Code',
          bn ? 'হিসাব' : 'Account',
          ...(perFund ? r.funds.map((f) => nameIn(locale, f)) : []),
          bn ? 'মোট' : 'Total',
          bn ? 'নোট' : 'Note',
        ],
        ...section('ASSET', bn ? 'সম্পদ' : 'Assets', bn ? 'মোট সম্পদ' : 'Total assets', r.assets),
        ...section(
          'LIABILITY',
          bn ? 'দায়' : 'Liabilities',
          bn ? 'মোট দায়' : 'Total liabilities',
          r.liabilities,
        ),
        ...section(
          'EQUITY',
          bn ? 'তহবিল ও প্রারম্ভিক স্থিতি' : 'Funds and opening balances',
          bn ? 'মোট তহবিল' : 'Total funds',
          r.equity,
        ),
        [
          '',
          bn ? 'উদ্বৃত্ত (ঘাটতি), বইয়ের শুরু থেকে' : 'Surplus (deficit) since the books’ start',
          ...cells(r.surplusByFund, r.surplusPaisa),
        ],
        [
          '',
          bn ? 'দায়, তহবিল ও উদ্বৃত্ত' : 'Liabilities, funds and surplus',
          ...cells(r.claimsByFund, r.claimsPaisa),
        ],
        // Never a balancing figure: a difference is listed as one, only when there is one.
        ...(r.balanced
          ? []
          : [
              [
                '',
                bn ? 'পার্থক্য: হিসাব মিলছে না' : 'Difference: the sides do not agree',
                ...cells(r.differenceByFund, r.differencePaisa),
              ],
            ]),
      ]),
    };
  }

  // ─────────────────────────── The cash flow statement ───────────────────────────

  async cashFlow(q: { from: IsoDate; to: IsoDate; fundId?: string }): Promise<CashFlowReport> {
    const tx = this.db.tx;
    const settings = await this.books.requireStarted();
    const { today } = await this.books.today();
    this.checkDay(q.to, settings, today);
    this.checkDay(q.from, settings, today);
    const fund = await this.fund(q.fundId);
    const inFund = q.fundId ? Prisma.sql`AND l.fund_id = ${q.fundId}::uuid` : Prisma.empty;
    const amounts = (rows: { account_id: string; fund_id: string; paisa: bigint }[]) =>
      rows.map((r): FundAccountAmount => ({
        accountId: r.account_id,
        fundId: r.fund_id,
        paisa: Number(r.paisa),
      }));
    // The cash and bank accounts before the period, the opening journal folded in (it is dated
    // the books' start, on or before `from`), and at its end.
    const opening = amounts(
      await tx.$queryRaw<{ account_id: string; fund_id: string; paisa: bigint }[]>`
        SELECT l.account_id::text AS account_id, l.fund_id::text AS fund_id,
               COALESCE(SUM(${SIGNED}), 0)::bigint AS paisa
        FROM public.voucher_lines l
        JOIN public.vouchers v ON v.id = l.voucher_id
        JOIN public.accounts a ON a.id = l.account_id
        WHERE v.status = 'ACTIVE' AND a.book IS NOT NULL ${inFund}
          AND (v.voucher_date < ${q.from}::date
               OR (v.purpose = 'OPENING' AND v.voucher_date <= ${q.to}::date))
        GROUP BY l.account_id, l.fund_id`,
    );
    const closing = amounts(
      await tx.$queryRaw<{ account_id: string; fund_id: string; paisa: bigint }[]>`
        SELECT l.account_id::text AS account_id, l.fund_id::text AS fund_id,
               COALESCE(SUM(${SIGNED}), 0)::bigint AS paisa
        FROM public.voucher_lines l
        JOIN public.vouchers v ON v.id = l.voucher_id
        JOIN public.accounts a ON a.id = l.account_id
        WHERE v.status = 'ACTIVE' AND a.book IS NOT NULL ${inFund}
          AND v.voucher_date <= ${q.to}::date
        GROUP BY l.account_id, l.fund_id`,
    );
    // The flows (direct, by counter-account): in each live voucher of the period with a cash or
    // bank line, every other line, sign reversed. A contra has no other line; a journal without
    // cash is not read; the opening journal is the opening cash.
    const flows = amounts(
      await tx.$queryRaw<{ account_id: string; fund_id: string; paisa: bigint }[]>`
        SELECT l.account_id::text AS account_id, l.fund_id::text AS fund_id,
               COALESCE(-SUM(${SIGNED}), 0)::bigint AS paisa
        FROM public.voucher_lines l
        JOIN public.vouchers v ON v.id = l.voucher_id
        JOIN public.accounts a ON a.id = l.account_id
        WHERE v.status = 'ACTIVE' AND v.purpose <> 'OPENING' AND a.book IS NULL ${inFund}
          AND v.voucher_date BETWEEN ${q.from}::date AND ${q.to}::date
          AND EXISTS (
            SELECT 1 FROM public.voucher_lines c
            JOIN public.accounts ca ON ca.id = c.account_id
            WHERE c.voucher_id = v.id AND ca.book IS NOT NULL)
        GROUP BY l.account_id, l.fund_id`,
    );
    const { rows: accounts, map } = await this.chart();
    const name = await this.instituteName();
    const r = cashFlowOf({ opening, closing, flows }, map, q.fundId);
    if (r.differencePaisa !== 0) {
      this.logImbalance('cash flow', `${q.from} to ${q.to}`, {
        differencePaisa: r.differencePaisa,
      });
    }
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const section = (s: CashFlowSection) => ({
      lines: s.lines
        .map((l): CashFlowLineView => ({
          account: accountRef(byId.get(l.accountId)!),
          paisa: l.paisa,
          cashFlowClass: l.cashFlowClass,
          byDefault: l.byDefault,
          flagged: l.flagged,
        }))
        .sort((a, b) => a.account.code.localeCompare(b.account.code)),
      totalPaisa: s.totalPaisa,
    });
    return {
      from: q.from,
      to: q.to,
      fund,
      books: r.books
        .map((b) => ({
          account: accountRef(byId.get(b.accountId)!),
          openingPaisa: b.openingPaisa,
          closingPaisa: b.closingPaisa,
        }))
        .sort((a, b) => a.account.code.localeCompare(b.account.code)),
      openingPaisa: r.openingPaisa,
      operating: section(r.operating),
      investing: section(r.investing),
      financing: section(r.financing),
      transfersPaisa: r.transfersPaisa,
      netPaisa: r.netPaisa,
      closingPaisa: r.closingPaisa,
      differencePaisa: r.differencePaisa,
      institute: { name },
    };
  }

  async cashFlowCsv(
    q: { from: IsoDate; to: IsoDate; fundId?: string },
    locale: Locale,
  ): Promise<{ filename: string; csv: string }> {
    const r = await this.cashFlow(q);
    const bn = locale === 'bn';
    const flagged = bn
      ? 'নির্ধারিত নিয়মে শ্রেণি: যাচাই করুন'
      : 'Classified by the default rule: check';
    const section = (title: string, total: string, s: CashFlowReport['operating']) => [
      [title],
      ...s.lines.map((l) => [
        l.account.code,
        nameIn(locale, l.account),
        takaText(l.paisa),
        l.flagged ? flagged : '',
      ]),
      ['', total, takaText(s.totalPaisa)],
    ];
    const books = (pick: 'openingPaisa' | 'closingPaisa') =>
      r.books.map((b) => [b.account.code, nameIn(locale, b.account), takaText(b[pick])]);
    return {
      filename: `cash-flow-${r.from}-${r.to}.csv`,
      csv: toCsv([
        [r.institute.name],
        [
          bn ? `নগদ প্রবাহ বিবরণী ${r.from} থেকে ${r.to}` : `Cash flow ${r.from} to ${r.to}`,
          r.fund ? nameIn(locale, r.fund) : '',
        ],
        [
          bn ? 'কোড' : 'Code',
          bn ? 'হিসাব' : 'Account',
          bn ? 'টাকা' : 'Amount',
          bn ? 'নোট' : 'Note',
        ],
        ['', bn ? 'প্রারম্ভিক নগদ ও ব্যাংক' : 'Opening cash and bank', takaText(r.openingPaisa)],
        ...books('openingPaisa'),
        ...section(
          bn ? 'পরিচালন কার্যক্রম' : 'Operating activities',
          bn ? 'পরিচালন কার্যক্রমে নিট নগদ' : 'Net cash from operating activities',
          r.operating,
        ),
        ...section(
          bn ? 'বিনিয়োগ কার্যক্রম' : 'Investing activities',
          bn ? 'বিনিয়োগ কার্যক্রমে নিট নগদ' : 'Net cash from investing activities',
          r.investing,
        ),
        ...section(
          bn ? 'অর্থায়ন কার্যক্রম' : 'Financing activities',
          bn ? 'অর্থায়ন কার্যক্রমে নিট নগদ' : 'Net cash from financing activities',
          r.financing,
        ),
        ...(r.fund || r.transfersPaisa !== 0
          ? [
              [
                '',
                bn ? 'তহবিলের মধ্যে স্থানান্তর' : 'Transfers between funds',
                takaText(r.transfersPaisa),
              ],
            ]
          : []),
        ['', bn ? 'নগদের নিট পরিবর্তন' : 'Net change in cash', takaText(r.netPaisa)],
        ['', bn ? 'সমাপনী নগদ ও ব্যাংক' : 'Closing cash and bank', takaText(r.closingPaisa)],
        ...books('closingPaisa'),
        // Never a balancing figure: a difference is listed as one, only when there is one.
        ...(r.differencePaisa === 0
          ? []
          : [
              [
                '',
                bn ? 'পার্থক্য: হিসাব মিলছে না' : 'Difference: the sides do not agree',
                takaText(r.differencePaisa),
              ],
            ]),
      ]),
    };
  }
}
