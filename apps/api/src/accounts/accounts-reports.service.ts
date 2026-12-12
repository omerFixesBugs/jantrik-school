import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  dateFromDb,
  dateToDb,
  daySummaries,
  fundStatementRow,
  incomeExpense,
  monthSoFar,
  runningBalances,
  toCsv,
  trialBalance,
  voucherNumber,
  type AccountKind,
  type AccountsOverview,
  type DayBook,
  type FundsReport,
  type FundsReportRow,
  type IncomeExpenseGroup,
  type IncomeExpenseLine,
  type IncomeExpenseReport,
  type IsoDate,
  type LedgerReport,
  type TrialBalanceReport,
} from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';
import { AccountsService, accountRef } from './accounts.service.js';

type Locale = 'bn' | 'en';
type Named = { nameBn: string; nameEn: string | null };
type FundPick = { id: string; nameBn: string; nameEn: string | null };

const taka = (paisa: number) => (paisa / 100).toFixed(2);
const nameIn = (locale: Locale, n: Named) => (locale === 'bn' ? n.nameBn : (n.nameEn ?? n.nameBn));
const fundPick = (f: FundPick): FundPick => ({ id: f.id, nameBn: f.nameBn, nameEn: f.nameEn });

/** Debit-positive amount of a line, in SQL. */
const SIGNED = Prisma.sql`CASE WHEN l.side = 'DEBIT' THEN l.amount_paisa ELSE -l.amount_paisa END`;

interface TotalsRow {
  account_id: string;
  fund_id: string;
  debit: bigint;
  credit: bigint;
}

/**
 * The books' reports (docs/accounts.md → Reports): a ledger (and the cash and bank books), the
 * day book, the trial balance, the income and expense statement for the committee and the funds'
 * statement, each on screen and as CSV. Live vouchers only: a void voucher is in no total (the
 * day book lists it, marked). The opening journal is folded into the opening balances.
 */
@Injectable()
export class AccountsReportsService {
  constructor(
    private readonly db: Db,
    private readonly books: AccountsService,
  ) {}

  /** Each account's (and fund's) debits and credits on live vouchers matching `where`. */
  private async totals(
    where: Prisma.Sql,
  ): Promise<{ accountId: string; fundId: string; debitPaisa: number; creditPaisa: number }[]> {
    const rows = await this.db.tx.$queryRaw<TotalsRow[]>`
      SELECT l.account_id::text AS account_id, l.fund_id::text AS fund_id,
             COALESCE(SUM(l.amount_paisa) FILTER (WHERE l.side = 'DEBIT'), 0)::bigint AS debit,
             COALESCE(SUM(l.amount_paisa) FILTER (WHERE l.side = 'CREDIT'), 0)::bigint AS credit
      FROM public.voucher_lines l
      JOIN public.vouchers v ON v.id = l.voucher_id
      WHERE v.status = 'ACTIVE' AND ${where}
      GROUP BY l.account_id, l.fund_id`;
    return rows.map((r) => ({
      accountId: r.account_id,
      fundId: r.fund_id,
      debitPaisa: Number(r.debit),
      creditPaisa: Number(r.credit),
    }));
  }

  private async fund(id: string | undefined) {
    if (!id) return null;
    const f = await this.db.tx.accountFund.findUnique({ where: { id } });
    if (!f) throw new NotFoundException('Fund not found');
    return fundPick(f);
  }

  // ─────────────────────────── Ledger, cash and bank books ───────────────────────────

  async ledger(q: {
    from: IsoDate;
    to: IsoDate;
    accountId: string;
    fundId?: string;
  }): Promise<LedgerReport> {
    const tx = this.db.tx;
    const account = await tx.account.findUnique({ where: { id: q.accountId } });
    if (!account) throw new NotFoundException('Account not found');
    const fund = await this.fund(q.fundId);
    const inFund = q.fundId ? Prisma.sql`AND l.fund_id = ${q.fundId}::uuid` : Prisma.empty;
    const [opening] = await tx.$queryRaw<{ opening: bigint }[]>`
      SELECT COALESCE(SUM(${SIGNED}), 0)::bigint AS opening
      FROM public.voucher_lines l
      JOIN public.vouchers v ON v.id = l.voucher_id
      WHERE l.account_id = ${q.accountId}::uuid ${inFund} AND v.status = 'ACTIVE'
        AND (v.voucher_date < ${q.from}::date
             OR (v.purpose = 'OPENING' AND v.voucher_date <= ${q.to}::date))`;
    const openingPaisa = Number(opening!.opening);
    const lines = await tx.voucherLine.findMany({
      where: {
        accountId: q.accountId,
        ...(q.fundId ? { fundId: q.fundId } : {}),
        voucher: {
          status: 'ACTIVE',
          purpose: { not: 'OPENING' },
          voucherDate: { gte: dateToDb(q.from), lte: dateToDb(q.to) },
        },
      },
      include: { voucher: true, fund: true },
      orderBy: [
        { voucher: { voucherDate: 'asc' } },
        { voucher: { createdAt: 'asc' } },
        { voucherId: 'asc' },
        { lineNo: 'asc' },
      ],
    });
    const moves = lines.map((l) => ({
      date: dateFromDb(l.voucher.voucherDate),
      debitPaisa: l.side === 'DEBIT' ? l.amountPaisa : 0,
      creditPaisa: l.side === 'CREDIT' ? l.amountPaisa : 0,
    }));
    const balances = runningBalances(openingPaisa, moves);
    const debitPaisa = moves.reduce((s, m) => s + m.debitPaisa, 0);
    const creditPaisa = moves.reduce((s, m) => s + m.creditPaisa, 0);
    return {
      account: accountRef(account),
      fund,
      from: q.from,
      to: q.to,
      openingPaisa,
      rows: lines.map((l, i) => ({
        date: moves[i]!.date,
        voucherId: l.voucherId,
        number: voucherNumber(l.voucher.type, l.voucher.year, l.voucher.number),
        type: l.voucher.type,
        narration: l.voucher.narration,
        fund: fundPick(l.fund),
        note: l.note,
        debitPaisa: moves[i]!.debitPaisa,
        creditPaisa: moves[i]!.creditPaisa,
        balancePaisa: balances[i]!,
      })),
      days: account.book ? daySummaries(openingPaisa, moves) : [],
      debitPaisa,
      creditPaisa,
      closingPaisa: openingPaisa + debitPaisa - creditPaisa,
    };
  }

  async ledgerCsv(
    q: { from: IsoDate; to: IsoDate; accountId: string; fundId?: string },
    locale: Locale,
  ): Promise<{ filename: string; csv: string }> {
    const r = await this.ledger(q);
    const bn = locale === 'bn';
    return {
      filename: `ledger-${r.account.code}-${r.from}-${r.to}.csv`,
      csv: toCsv([
        [`${r.account.code} ${nameIn(locale, r.account)}`, r.fund ? nameIn(locale, r.fund) : ''],
        bn
          ? ['তারিখ', 'ভাউচার', 'বিবরণ', 'তহবিল', 'ডেবিট', 'ক্রেডিট', 'স্থিতি']
          : ['Date', 'Voucher', 'Narration', 'Fund', 'Debit', 'Credit', 'Balance'],
        [
          r.from,
          '',
          bn ? 'প্রারম্ভিক স্থিতি' : 'Opening balance',
          '',
          '',
          '',
          taka(r.openingPaisa),
        ],
        ...r.rows.map((row) => [
          row.date,
          row.number,
          row.note ? `${row.narration} (${row.note})` : row.narration,
          nameIn(locale, row.fund),
          row.debitPaisa ? taka(row.debitPaisa) : '',
          row.creditPaisa ? taka(row.creditPaisa) : '',
          taka(row.balancePaisa),
        ]),
        ['', '', bn ? 'মোট' : 'Total', '', taka(r.debitPaisa), taka(r.creditPaisa), ''],
        [r.to, '', bn ? 'সমাপনী স্থিতি' : 'Closing balance', '', '', '', taka(r.closingPaisa)],
      ]),
    };
  }

  // ─────────────────────────── Day book ───────────────────────────

  async dayBook(date: IsoDate): Promise<DayBook> {
    const vouchers = await this.db.tx.voucher.findMany({
      where: { voucherDate: dateToDb(date) },
      include: { lines: { orderBy: { lineNo: 'asc' }, include: { account: true, fund: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const views = await this.books.views(vouchers);
    const live = views.filter((v) => v.status === 'ACTIVE');
    const sum = (side: 'DEBIT' | 'CREDIT') =>
      live.reduce(
        (s, v) => s + v.lines.reduce((t, l) => t + (l.side === side ? l.amountPaisa : 0), 0),
        0,
      );
    return { date, vouchers: views, debitPaisa: sum('DEBIT'), creditPaisa: sum('CREDIT') };
  }

  async dayBookCsv(date: IsoDate, locale: Locale): Promise<{ filename: string; csv: string }> {
    const r = await this.dayBook(date);
    const bn = locale === 'bn';
    return {
      filename: `day-book-${date}.csv`,
      csv: toCsv([
        bn
          ? ['ভাউচার', 'বিবরণ', 'হিসাব কোড', 'হিসাব', 'তহবিল', 'ডেবিট', 'ক্রেডিট', 'অবস্থা']
          : ['Voucher', 'Narration', 'Code', 'Account', 'Fund', 'Debit', 'Credit', 'Status'],
        ...r.vouchers.flatMap((v) =>
          v.lines.map((l) => [
            v.number,
            l.note ? `${v.narration} (${l.note})` : v.narration,
            l.account.code,
            nameIn(locale, l.account),
            nameIn(locale, l.fund),
            l.side === 'DEBIT' ? taka(l.amountPaisa) : '',
            l.side === 'CREDIT' ? taka(l.amountPaisa) : '',
            v.status === 'VOID' ? (bn ? 'বাতিল' : 'Void') : '',
          ]),
        ),
        [bn ? 'মোট' : 'Total', '', '', '', '', taka(r.debitPaisa), taka(r.creditPaisa), ''],
      ]),
    };
  }

  // ─────────────────────────── Trial balance ───────────────────────────

  async trialBalance(q: { asOf: IsoDate; fundId?: string }): Promise<TrialBalanceReport> {
    const tx = this.db.tx;
    const fund = await this.fund(q.fundId);
    const inFund = q.fundId ? Prisma.sql`AND l.fund_id = ${q.fundId}::uuid` : Prisma.empty;
    const totals = await this.totals(Prisma.sql`v.voucher_date <= ${q.asOf}::date ${inFund}`);
    const byAccount = new Map<
      string,
      { accountId: string; debitPaisa: number; creditPaisa: number }
    >();
    for (const t of totals) {
      const a = byAccount.get(t.accountId) ?? {
        accountId: t.accountId,
        debitPaisa: 0,
        creditPaisa: 0,
      };
      a.debitPaisa += t.debitPaisa;
      a.creditPaisa += t.creditPaisa;
      byAccount.set(t.accountId, a);
    }
    const accounts = await tx.account.findMany({
      where: { id: { in: [...byAccount.keys()] } },
      orderBy: { code: 'asc' },
    });
    const tb = trialBalance(accounts.map((a) => byAccount.get(a.id)!));
    const refs = new Map(accounts.map((a) => [a.id, accountRef(a)]));
    return {
      asOf: q.asOf,
      fund,
      rows: tb.rows.map((r) => ({
        account: refs.get(r.accountId)!,
        debitPaisa: r.debitPaisa,
        creditPaisa: r.creditPaisa,
      })),
      debitPaisa: tb.totalDebitPaisa,
      creditPaisa: tb.totalCreditPaisa,
    };
  }

  async trialBalanceCsv(
    q: { asOf: IsoDate; fundId?: string },
    locale: Locale,
  ): Promise<{ filename: string; csv: string }> {
    const r = await this.trialBalance(q);
    const bn = locale === 'bn';
    return {
      filename: `trial-balance-${r.asOf}.csv`,
      csv: toCsv([
        [
          bn ? `রেওয়ামিল, ${r.asOf} পর্যন্ত` : `Trial balance as of ${r.asOf}`,
          r.fund ? nameIn(locale, r.fund) : '',
        ],
        bn ? ['কোড', 'হিসাব', 'ডেবিট', 'ক্রেডিট'] : ['Code', 'Account', 'Debit', 'Credit'],
        ...r.rows.map((row) => [
          row.account.code,
          nameIn(locale, row.account),
          row.debitPaisa ? taka(row.debitPaisa) : '',
          row.creditPaisa ? taka(row.creditPaisa) : '',
        ]),
        ['', bn ? 'মোট' : 'Total', taka(r.debitPaisa), taka(r.creditPaisa)],
      ]),
    };
  }

  // ─────────────────────────── Income and expense ───────────────────────────

  async incomeExpense(q: { from: IsoDate; to: IsoDate }): Promise<IncomeExpenseReport> {
    const tx = this.db.tx;
    const totals = await this.totals(
      Prisma.sql`v.purpose <> 'OPENING' AND v.voucher_date BETWEEN ${q.from}::date AND ${q.to}::date`,
    );
    const [accounts, groups, funds, tenant] = await Promise.all([
      tx.account.findMany({
        where: {
          id: { in: [...new Set(totals.map((t) => t.accountId))] },
          kind: { in: ['INCOME', 'EXPENSE'] },
        },
        orderBy: { code: 'asc' },
      }),
      tx.accountGroup.findMany({ orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }] }),
      tx.accountFund.findMany({
        orderBy: [{ isGeneral: 'desc' }, { sortOrder: 'asc' }, { nameBn: 'asc' }],
      }),
      tx.tenant.findFirstOrThrow({ select: { name: true } }),
    ]);
    const kinds = new Map<string, AccountKind>(accounts.map((a) => [a.id, a.kind]));
    const usedFunds = new Set(totals.filter((t) => kinds.has(t.accountId)).map((t) => t.fundId));
    const fundList = funds.filter((f) => usedFunds.has(f.id)).map(fundPick);
    const ie = incomeExpense(
      totals,
      kinds,
      fundList.map((f) => f.id),
    );
    const accountById = new Map(accounts.map((a) => [a.id, a]));
    const section = (lines: IncomeExpenseLine[], byFund: Record<string, number>, total: number) => {
      const out: IncomeExpenseGroup[] = [];
      const grouped = new Map<string | null, IncomeExpenseLine[]>();
      for (const line of lines) {
        const groupId = accountById.get(line.accountId)!.groupId;
        grouped.set(groupId, [...(grouped.get(groupId) ?? []), line]);
      }
      const ordered: (string | null)[] = [
        ...groups.map((g) => g.id).filter((id) => grouped.has(id)),
        ...(grouped.has(null) ? [null] : []),
      ];
      for (const groupId of ordered) {
        const rows = grouped
          .get(groupId)!
          .map((l) => ({
            account: accountRef(accountById.get(l.accountId)!),
            byFund: l.byFund,
            totalPaisa: l.totalPaisa,
          }))
          .sort((a, b) => a.account.code.localeCompare(b.account.code));
        const g = groupId ? groups.find((x) => x.id === groupId)! : null;
        const groupByFund = Object.fromEntries(fundList.map((f) => [f.id, 0])) as Record<
          string,
          number
        >;
        for (const r of rows)
          for (const [f, v] of Object.entries(r.byFund)) groupByFund[f] = (groupByFund[f] ?? 0) + v;
        out.push({
          group: g ? { id: g.id, nameBn: g.nameBn, nameEn: g.nameEn } : null,
          rows,
          byFund: groupByFund,
          totalPaisa: rows.reduce((s, r) => s + r.totalPaisa, 0),
        });
      }
      return { groups: out, byFund, totalPaisa: total };
    };
    return {
      from: q.from,
      to: q.to,
      funds: fundList,
      income: section(ie.income, ie.incomeByFund, ie.incomePaisa),
      expense: section(ie.expense, ie.expenseByFund, ie.expensePaisa),
      surplusByFund: ie.surplusByFund,
      surplusPaisa: ie.surplusPaisa,
      institute: { name: tenant.name },
    };
  }

  async incomeExpenseCsv(
    q: { from: IsoDate; to: IsoDate },
    locale: Locale,
  ): Promise<{ filename: string; csv: string }> {
    const r = await this.incomeExpense(q);
    const bn = locale === 'bn';
    const fundCells = (byFund: Record<string, number>) =>
      r.funds.map((f) => taka(byFund[f.id] ?? 0));
    const section = (title: string, s: IncomeExpenseReport['income']) => [
      [title],
      ...s.groups.flatMap((g) => [
        ...(g.group ? [[nameIn(locale, g.group)]] : []),
        ...g.rows.map((row) => [
          row.account.code,
          nameIn(locale, row.account),
          ...fundCells(row.byFund),
          taka(row.totalPaisa),
        ]),
      ]),
      [
        '',
        bn ? `মোট ${title}` : `Total ${title.toLowerCase()}`,
        ...fundCells(s.byFund),
        taka(s.totalPaisa),
      ],
    ];
    return {
      filename: `income-expense-${r.from}-${r.to}.csv`,
      csv: toCsv([
        [r.institute.name],
        [
          bn
            ? `আয়-ব্যয় বিবরণী ${r.from} থেকে ${r.to}`
            : `Income and expense ${r.from} to ${r.to}`,
        ],
        [
          bn ? 'কোড' : 'Code',
          bn ? 'হিসাব' : 'Account',
          ...r.funds.map((f) => nameIn(locale, f)),
          bn ? 'মোট' : 'Total',
        ],
        ...section(bn ? 'আয়' : 'Income', r.income),
        ...section(bn ? 'ব্যয়' : 'Expense', r.expense),
        [
          '',
          bn ? 'উদ্বৃত্ত (ঘাটতি)' : 'Surplus (deficit)',
          ...fundCells(r.surplusByFund),
          taka(r.surplusPaisa),
        ],
      ]),
    };
  }

  // ─────────────────────────── Funds ───────────────────────────

  async fundsReport(q: { from: IsoDate; to: IsoDate }): Promise<FundsReport> {
    const tx = this.db.tx;
    const [openings, moves, funds] = await Promise.all([
      tx.$queryRaw<{ fund_id: string; opening: bigint }[]>`
        SELECT l.fund_id::text AS fund_id, COALESCE(SUM(${SIGNED}), 0)::bigint AS opening
        FROM public.voucher_lines l
        JOIN public.vouchers v ON v.id = l.voucher_id
        JOIN public.accounts a ON a.id = l.account_id
        WHERE v.status = 'ACTIVE' AND a.book IS NOT NULL
          AND (v.voucher_date < ${q.from}::date
               OR (v.purpose = 'OPENING' AND v.voucher_date <= ${q.to}::date))
        GROUP BY l.fund_id`,
      // Each voucher's net money in each fund: in or out, a transfer's apart.
      tx.$queryRaw<{ fund_id: string; in_p: bigint; out_p: bigint; t_in: bigint; t_out: bigint }[]>`
        SELECT x.fund_id::text AS fund_id,
          COALESCE(SUM(x.net) FILTER (WHERE x.purpose <> 'FUND_TRANSFER' AND x.net > 0), 0)::bigint AS in_p,
          COALESCE(-SUM(x.net) FILTER (WHERE x.purpose <> 'FUND_TRANSFER' AND x.net < 0), 0)::bigint AS out_p,
          COALESCE(SUM(x.net) FILTER (WHERE x.purpose = 'FUND_TRANSFER' AND x.net > 0), 0)::bigint AS t_in,
          COALESCE(-SUM(x.net) FILTER (WHERE x.purpose = 'FUND_TRANSFER' AND x.net < 0), 0)::bigint AS t_out
        FROM (
          SELECT l.fund_id, v.id, v.purpose, SUM(${SIGNED}) AS net
          FROM public.voucher_lines l
          JOIN public.vouchers v ON v.id = l.voucher_id
          JOIN public.accounts a ON a.id = l.account_id
          WHERE v.status = 'ACTIVE' AND a.book IS NOT NULL AND v.purpose <> 'OPENING'
            AND v.voucher_date BETWEEN ${q.from}::date AND ${q.to}::date
          GROUP BY l.fund_id, v.id, v.purpose
        ) x
        GROUP BY x.fund_id`,
      tx.accountFund.findMany({
        orderBy: [{ isGeneral: 'desc' }, { sortOrder: 'asc' }, { nameBn: 'asc' }],
      }),
    ]);
    const opening = new Map(openings.map((o) => [o.fund_id, Number(o.opening)]));
    const move = new Map(moves.map((m) => [m.fund_id, m]));
    const rows: FundsReportRow[] = [];
    for (const f of funds) {
      const m = move.get(f.id);
      const row = fundStatementRow(opening.get(f.id) ?? 0, {
        fundId: f.id,
        inPaisa: Number(m?.in_p ?? 0),
        outPaisa: Number(m?.out_p ?? 0),
        transfersInPaisa: Number(m?.t_in ?? 0),
        transfersOutPaisa: Number(m?.t_out ?? 0),
      });
      const quiet = row.openingPaisa === 0 && row.closingPaisa === 0 && !m;
      if (!f.isActive && quiet) continue;
      rows.push({
        fund: {
          ...fundPick(f),
          isGeneral: f.isGeneral,
          restricted: f.restricted,
          isActive: f.isActive,
        },
        openingPaisa: row.openingPaisa,
        inPaisa: row.inPaisa,
        outPaisa: row.outPaisa,
        transfersInPaisa: row.transfersInPaisa,
        transfersOutPaisa: row.transfersOutPaisa,
        closingPaisa: row.closingPaisa,
      });
    }
    const sum = (k: keyof Omit<FundsReportRow, 'fund'>) => rows.reduce((s, r) => s + r[k], 0);
    return {
      from: q.from,
      to: q.to,
      rows,
      totals: {
        openingPaisa: sum('openingPaisa'),
        inPaisa: sum('inPaisa'),
        outPaisa: sum('outPaisa'),
        transfersInPaisa: sum('transfersInPaisa'),
        transfersOutPaisa: sum('transfersOutPaisa'),
        closingPaisa: sum('closingPaisa'),
      },
    };
  }

  async fundsReportCsv(
    q: { from: IsoDate; to: IsoDate },
    locale: Locale,
  ): Promise<{ filename: string; csv: string }> {
    const r = await this.fundsReport(q);
    const bn = locale === 'bn';
    const cells = (x: Omit<FundsReportRow, 'fund'>) => [
      taka(x.openingPaisa),
      taka(x.inPaisa),
      taka(x.outPaisa),
      taka(x.transfersInPaisa),
      taka(x.transfersOutPaisa),
      taka(x.closingPaisa),
    ];
    return {
      filename: `funds-${r.from}-${r.to}.csv`,
      csv: toCsv([
        bn
          ? ['তহবিল', 'প্রারম্ভিক', 'জমা', 'খরচ', 'স্থানান্তর এসেছে', 'স্থানান্তর গেছে', 'সমাপনী']
          : ['Fund', 'Opening', 'In', 'Out', 'Transfers in', 'Transfers out', 'Closing'],
        ...r.rows.map((row) => [nameIn(locale, row.fund), ...cells(row)]),
        [bn ? 'মোট' : 'Total', ...cells(r.totals)],
      ]),
    };
  }

  // ─────────────────────────── Overview ───────────────────────────

  /** The books at a glance: funds' money, each cash and bank account, this month's totals. */
  async overview(): Promise<AccountsOverview> {
    const tx = this.db.tx;
    const [{ today }, settings, funds] = await Promise.all([
      this.books.today(),
      this.books.settings(),
      this.books.funds(),
    ]);
    const month = monthSoFar(today);
    const [bookAccounts, balances, monthTotals] = await Promise.all([
      tx.account.findMany({
        where: { book: { not: null }, isActive: true },
        orderBy: { code: 'asc' },
      }),
      this.totals(Prisma.sql`v.voucher_date <= ${today}::date`),
      this.totals(
        Prisma.sql`v.purpose <> 'OPENING' AND v.voucher_date BETWEEN ${month.from}::date AND ${month.to}::date`,
      ),
    ]);
    const balance = new Map<string, number>();
    for (const t of balances) {
      balance.set(t.accountId, (balance.get(t.accountId) ?? 0) + t.debitPaisa - t.creditPaisa);
    }
    const kinds = new Map(
      (
        await tx.account.findMany({
          where: { id: { in: [...new Set(monthTotals.map((t) => t.accountId))] } },
          select: { id: true, kind: true },
        })
      ).map((a) => [a.id, a.kind]),
    );
    const ie = incomeExpense(monthTotals, kinds, []);
    return {
      today,
      settings,
      funds,
      books: bookAccounts.map((a) => ({
        account: accountRef(a),
        balancePaisa: balance.get(a.id) ?? 0,
      })),
      month: { incomePaisa: ie.incomePaisa, expensePaisa: ie.expensePaisa },
    };
  }
}
