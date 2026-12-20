import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  balanceSheet as balanceSheetOf,
  cashFlow as cashFlowOf,
  financialYearSplit,
  formatFinancialYear,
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
  type IsoDate,
  type SheetTotals,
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
 * arithmetic is `balanceSheet` and `cashFlow` of @jantrik/shared; each report's sums come from
 * one SQL statement (one moment of the books), the chart and names after it, one query at a time
 * in the request's transaction. Neither adds a balancing figure: sides that differ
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
    // The financial year holding the day (the owner's decisions of 20 Dec 2026): the surplus of
    // earlier years and of this one, at the settings' start month.
    const split = financialYearSplit(
      q.asOf,
      settings.booksStartDate,
      settings.financialYearStartMonth,
    );
    const inFund = q.fundId ? Prisma.sql`AND l.fund_id = ${q.fundId}::uuid` : Prisma.empty;
    // Every account's and fund's debits and credits up to the day, the opening journal included
    // (it is dated the books' start): the trial balance's sums, apart for the days before the
    // year began (only an income or expense account's part counts apart: the earlier surplus).
    const sums = await tx.$queryRaw<
      { account_id: string; fund_id: string; earlier: boolean; debit: bigint; credit: bigint }[]
    >`
      SELECT l.account_id::text AS account_id, l.fund_id::text AS fund_id,
             (v.voucher_date < ${split.year.start}::date) AS earlier,
             COALESCE(SUM(l.amount_paisa) FILTER (WHERE l.side = 'DEBIT'), 0)::bigint AS debit,
             COALESCE(SUM(l.amount_paisa) FILTER (WHERE l.side = 'CREDIT'), 0)::bigint AS credit
      FROM public.voucher_lines l
      JOIN public.vouchers v ON v.id = l.voucher_id
      WHERE v.status = 'ACTIVE' AND v.voucher_date <= ${q.asOf}::date ${inFund}
      GROUP BY l.account_id, l.fund_id, earlier`;
    const totals: SheetTotals[] = sums.map((r) => ({
      accountId: r.account_id,
      fundId: r.fund_id,
      earlier: r.earlier,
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
      (first.earlierSurplusByFund[f.id] ?? 0) !== 0 ||
      (first.yearSurplusByFund[f.id] ?? 0) !== 0 ||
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
      financialYear: split.year,
      yearFrom: split.yearFrom,
      earlierSurplusByFund: sheet.earlierSurplusByFund,
      earlierSurplusPaisa: sheet.earlierSurplusPaisa,
      yearSurplusByFund: sheet.yearSurplusByFund,
      yearSurplusPaisa: sheet.yearSurplusPaisa,
      claimsByFund: sheet.claimsByFund,
      claimsPaisa: sheet.claimsPaisa,
      differenceByFund: sheet.differenceByFund,
      differencePaisa: sheet.differencePaisa,
      balanced: sheet.balanced,
      institute: { name },
    };
  }

  /**
   * A section's lines by group: the groups of its kind in their order, those holding a cash or
   * bank account first, then the cash and bank accounts with no group ("Other cash and bank",
   * `cashAndBank`; review round 1 of #170), then the other groups; each line by code; the other
   * accounts with no group last, as "Other …" (`group: null`).
   */
  private grouped(
    kind: AccountKind,
    lines: BalanceSheetResult['assets']['lines'],
    groups: GroupRow[],
    accounts: Map<string, AccountRow>,
    columns: FundPick[],
  ): BalanceSheetGroup[] {
    const isBook = (l: (typeof lines)[number]) => accounts.get(l.accountId)!.book !== null;
    const byGroup = new Map<string | null, typeof lines>();
    for (const line of lines) {
      const groupId = accounts.get(line.accountId)!.groupId;
      byGroup.set(groupId, [...(byGroup.get(groupId) ?? []), line]);
    }
    const holdsBook = (groupId: string) => (byGroup.get(groupId) ?? []).some(isBook);
    const ofKind = groups.filter((g) => g.kind === kind && byGroup.has(g.id));
    const loose = byGroup.get(null) ?? [];
    const entry = (
      group: GroupRow | null,
      cashAndBank: boolean,
      groupLines: typeof lines,
    ): BalanceSheetGroup => {
      const rows = groupLines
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
      return {
        group: group ? { id: group.id, nameBn: group.nameBn, nameEn: group.nameEn } : null,
        cashAndBank,
        rows,
        byFund,
        totalPaisa: rows.reduce((s, r) => s + r.totalPaisa, 0),
      };
    };
    const looseBooks = loose.filter(isBook);
    const looseOthers = loose.filter((l) => !isBook(l));
    return [
      ...ofKind.filter((g) => holdsBook(g.id)).map((g) => entry(g, false, byGroup.get(g.id)!)),
      ...(looseBooks.length ? [entry(null, true, looseBooks)] : []),
      ...ofKind.filter((g) => !holdsBook(g.id)).map((g) => entry(g, false, byGroup.get(g.id)!)),
      ...(looseOthers.length ? [entry(null, false, looseOthers)] : []),
    ];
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
    const otherBooks = bn ? 'অন্যান্য নগদ ও ব্যাংক' : 'Other cash and bank';
    const yearLabel = formatFinancialYear(r.financialYear.label, locale);
    const earlierShown =
      r.earlierSurplusPaisa !== 0 || Object.values(r.earlierSurplusByFund).some((v) => v !== 0);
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
        [g.group ? nameIn(locale, g.group) : g.cashAndBank ? otherBooks : other[kind]!],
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
        // The surplus by financial year (the owner, 20 Dec 2026): earlier years' (left out when
        // zero, as other zero lines are), then the year's; together the surplus to date.
        ...(earlierShown
          ? [
              [
                '',
                bn
                  ? 'পূর্ববর্তী অর্থবছরগুলোর উদ্বৃত্ত (ঘাটতি)'
                  : 'Surplus (deficit) of earlier financial years',
                ...cells(r.earlierSurplusByFund, r.earlierSurplusPaisa),
              ],
            ]
          : []),
        [
          '',
          bn
            ? `অর্থবছর ${yearLabel}-এর উদ্বৃত্ত (ঘাটতি)`
            : `Surplus (deficit) of financial year ${yearLabel}`,
          ...cells(r.yearSurplusByFund, r.yearSurplusPaisa),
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
    // One statement, so one moment of the books under READ COMMITTED (review round 1 of #170: a
    // voucher committed between three statements showed as a false difference). Its three parts:
    // the cash and bank accounts before the period, the opening journal folded in (it is dated
    // the books' start, on or before `from`); the same at the period's end; and the flows
    // (direct, by counter-account): in each live voucher of the period with a cash or bank line,
    // every other line, sign reversed. A contra has no other line; a journal without cash is not
    // read; the opening journal is the opening cash.
    const rows = await tx.$queryRaw<
      {
        part: 'opening' | 'closing' | 'flows';
        account_id: string;
        fund_id: string;
        paisa: bigint;
      }[]
    >`
      SELECT 'opening' AS part, l.account_id::text AS account_id, l.fund_id::text AS fund_id,
             COALESCE(SUM(${SIGNED}), 0)::bigint AS paisa
      FROM public.voucher_lines l
      JOIN public.vouchers v ON v.id = l.voucher_id
      JOIN public.accounts a ON a.id = l.account_id
      WHERE v.status = 'ACTIVE' AND a.book IS NOT NULL ${inFund}
        AND (v.voucher_date < ${q.from}::date
             OR (v.purpose = 'OPENING' AND v.voucher_date <= ${q.to}::date))
      GROUP BY l.account_id, l.fund_id
      UNION ALL
      SELECT 'closing', l.account_id::text, l.fund_id::text, COALESCE(SUM(${SIGNED}), 0)::bigint
      FROM public.voucher_lines l
      JOIN public.vouchers v ON v.id = l.voucher_id
      JOIN public.accounts a ON a.id = l.account_id
      WHERE v.status = 'ACTIVE' AND a.book IS NOT NULL ${inFund}
        AND v.voucher_date <= ${q.to}::date
      GROUP BY l.account_id, l.fund_id
      UNION ALL
      SELECT 'flows', l.account_id::text, l.fund_id::text, COALESCE(-SUM(${SIGNED}), 0)::bigint
      FROM public.voucher_lines l
      JOIN public.vouchers v ON v.id = l.voucher_id
      JOIN public.accounts a ON a.id = l.account_id
      WHERE v.status = 'ACTIVE' AND v.purpose <> 'OPENING' AND a.book IS NULL ${inFund}
        AND v.voucher_date BETWEEN ${q.from}::date AND ${q.to}::date
        AND EXISTS (
          SELECT 1 FROM public.voucher_lines c
          JOIN public.accounts ca ON ca.id = c.account_id
          WHERE c.voucher_id = v.id AND ca.book IS NOT NULL)
      GROUP BY l.account_id, l.fund_id`;
    const part = (name: 'opening' | 'closing' | 'flows') =>
      rows
        .filter((r) => r.part === name)
        .map((r): FundAccountAmount => ({
          accountId: r.account_id,
          fundId: r.fund_id,
          paisa: Number(r.paisa),
        }));
    const opening = part('opening');
    const closing = part('closing');
    const flows = part('flows');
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
      ? 'নির্ধারিত নিয়মে খাত: যাচাই করুন'
      : 'Classified by the default rule: check';
    // In and out in their own columns, both positive (the direct method's layout); a total, the
    // net or a book's balance in the third, a negative with a minus (takaText): every amount a
    // number a spreadsheet adds up (review round 1 of #170; the owner, 20 Dec 2026).
    const inOut = (paisa: number) => (paisa >= 0 ? [takaText(paisa), ''] : ['', takaText(-paisa)]);
    const net = (label: string, paisa: number) => ['', label, '', '', takaText(paisa)];
    const section = (title: string, total: string, s: CashFlowReport['operating']) => [
      [title],
      ...s.lines.map((l) => [
        l.account.code,
        nameIn(locale, l.account),
        ...inOut(l.paisa),
        '',
        l.flagged ? flagged : '',
      ]),
      [
        '',
        total,
        takaText(s.lines.reduce((t, l) => t + Math.max(l.paisa, 0), 0)),
        takaText(s.lines.reduce((t, l) => t - Math.min(l.paisa, 0), 0)),
        takaText(s.totalPaisa),
      ],
    ];
    const books = (pick: 'openingPaisa' | 'closingPaisa') =>
      r.books.map((b) => [b.account.code, nameIn(locale, b.account), '', '', takaText(b[pick])]);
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
          bn ? 'প্রাপ্তি' : 'In',
          bn ? 'প্রদান' : 'Out',
          bn ? 'নিট' : 'Net',
          bn ? 'নোট' : 'Note',
        ],
        net(bn ? 'প্রারম্ভিক নগদ ও ব্যাংক' : 'Opening cash and bank', r.openingPaisa),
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
          ? [net(bn ? 'তহবিলের মধ্যে স্থানান্তর' : 'Transfers between funds', r.transfersPaisa)]
          : []),
        net(bn ? 'নগদ ও ব্যাংকের নিট পরিবর্তন' : 'Net change in cash and bank', r.netPaisa),
        net(bn ? 'সমাপনী নগদ ও ব্যাংক' : 'Closing cash and bank', r.closingPaisa),
        ...books('closingPaisa'),
        // Never a balancing figure: a difference is listed as one, only when there is one.
        ...(r.differencePaisa === 0
          ? []
          : [
              net(
                bn ? 'পার্থক্য: হিসাব মিলছে না' : 'Difference: the sides do not agree',
                r.differencePaisa,
              ),
            ]),
      ]),
    };
  }
}
