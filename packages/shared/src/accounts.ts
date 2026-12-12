/**
 * Accounts (build program item 3, docs/accounts.md): the books. Rules shared by the API, the web
 * app, the seed and the tests: the voucher's shape, voucher numbers, and the reports' arithmetic.
 * Money is integer paisa; a balance is debit-positive (debits less credits) unless named
 * otherwise. The database enforces the voucher rules itself (migration 20261206220100_accounts);
 * `checkVoucher` mirrors them so a person gets a clear message before the database refuses.
 */
import { addDays, type IsoDate } from './dates.js';
import { daysBetween } from './fees.js';

export const ACCOUNT_KINDS = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** A cash or bank (and mobile money) account: its lines make the cash book or the bank book. */
export const ACCOUNT_BOOKS = ['CASH', 'BANK'] as const;
export type AccountBook = (typeof ACCOUNT_BOOKS)[number];

export const VOUCHER_TYPES = ['RECEIPT', 'PAYMENT', 'CONTRA', 'JOURNAL'] as const;
export type VoucherType = (typeof VOUCHER_TYPES)[number];

export const VOUCHER_PURPOSES = ['ORDINARY', 'OPENING', 'FUND_TRANSFER'] as const;
export type VoucherPurpose = (typeof VOUCHER_PURPOSES)[number];

export const VOUCHER_SIDES = ['DEBIT', 'CREDIT'] as const;
export type VoucherSide = (typeof VOUCHER_SIDES)[number];

export const VOUCHER_STATUSES = ['ACTIVE', 'VOID'] as const;
export type VoucherStatus = (typeof VOUCHER_STATUSES)[number];

/** ৳1 crore at most on one line (as a fee payment or a donation); the database checks it too. */
export const MAX_LINE_PAISA = 1_000_000_000;
/** The most lines one voucher entered by hand may have (the database allows 200). */
export const MAX_VOUCHER_LINES = 50;
/** A report covers at most 366 days: `to` at most 365 days after `from`. */
export const MAX_REPORT_SPAN_DAYS = 365;

/** The system keys the code relies on (the default chart's, docs/accounts.md). */
export const SYSTEM_ACCOUNTS = {
  cash: 'CASH',
  bank: 'BANK',
  mobile: 'MOBILE',
  openingBalance: 'OPENING_BALANCE',
  fundTransfers: 'FUND_TRANSFERS',
} as const;

/** The prefix of each voucher type's number: RV-2026-000012 (ASCII, as receipt numbers). */
export const VOUCHER_PREFIX: Record<VoucherType, string> = {
  RECEIPT: 'RV',
  PAYMENT: 'PV',
  CONTRA: 'CV',
  JOURNAL: 'JV',
};

/** A voucher's number as people read and copy it: `RV-2026-000012`. */
export function voucherNumber(type: VoucherType, year: number, seq: number): string {
  return `${VOUCHER_PREFIX[type]}-${year}-${String(seq).padStart(6, '0')}`;
}

/** Assets and expenses grow by debits; liabilities, equity and income by credits. */
export function debitNormal(kind: AccountKind): boolean {
  return kind === 'ASSET' || kind === 'EXPENSE';
}

/** Whether a report period is in order and at most 366 days long (the API refuses others). */
export function reportRangeOk(from: IsoDate, to: IsoDate): boolean {
  return from <= to && daysBetween(from, to) <= MAX_REPORT_SPAN_DAYS;
}

/** The default report period: the month so far (from the 1st to today). */
export function monthSoFar(today: IsoDate): { from: IsoDate; to: IsoDate } {
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

/** The day before a date (an opening balance is everything before `from`). */
export const dayBefore = (date: IsoDate): IsoDate => addDays(date, -1);

// ─────────────────────────── Vouchers ───────────────────────────

export interface LineDraft {
  accountId: string;
  fundId: string;
  side: VoucherSide;
  amountPaisa: number;
}

export interface AccountRule {
  id: string;
  kind: AccountKind;
  book: AccountBook | null;
  systemKey: string | null;
  isActive: boolean;
}

export type VoucherProblem =
  | 'LINES'
  | 'AMOUNT'
  | 'ACCOUNT_UNKNOWN'
  | 'ACCOUNT_INACTIVE'
  | 'UNBALANCED'
  | 'TYPE_RULE'
  | 'SYSTEM_ACCOUNT';

export type VoucherCheck = { ok: true } | { ok: false; problem: VoucherProblem; fundId?: string };

const signed = (l: { side: VoucherSide; amountPaisa: number }) =>
  l.side === 'DEBIT' ? l.amountPaisa : -l.amountPaisa;

/** Debits and credits of a set of lines. */
export function voucherTotals(lines: readonly Pick<LineDraft, 'side' | 'amountPaisa'>[]): {
  debitPaisa: number;
  creditPaisa: number;
} {
  let debitPaisa = 0;
  let creditPaisa = 0;
  for (const l of lines) {
    if (l.side === 'DEBIT') debitPaisa += l.amountPaisa;
    else creditPaisa += l.amountPaisa;
  }
  return { debitPaisa, creditPaisa };
}

/** Each fund's debits less credits in a set of lines (every one must be 0 in a voucher). */
export function fundNets(lines: readonly LineDraft[]): Map<string, number> {
  const nets = new Map<string, number>();
  for (const l of lines) nets.set(l.fundId, (nets.get(l.fundId) ?? 0) + signed(l));
  return nets;
}

/**
 * How a voucher changes each fund's money (its cash and bank lines, debits less credits): the
 * funds it lowers are the ones the database checks at commit (no fund below zero).
 */
export function moneyChanges(
  lines: readonly LineDraft[],
  accounts: ReadonlyMap<string, Pick<AccountRule, 'book'>>,
): Map<string, number> {
  const changes = new Map<string, number>();
  for (const l of lines) {
    if (!accounts.get(l.accountId)?.book) continue;
    changes.set(l.fundId, (changes.get(l.fundId) ?? 0) + signed(l));
  }
  return changes;
}

/**
 * The database's voucher rules (the commit-time check of 20261206220100_accounts), for a clear
 * message first: two lines at least (and at most {@link MAX_VOUCHER_LINES} by hand), whole paisa
 * from 1 to ৳1 crore a line, known and active accounts, every fund balanced on its own, and the
 * type's rule: a RECEIPT debits only cash and bank accounts and credits none of them, a PAYMENT the
 * reverse, a CONTRA touches only them, an ordinary JOURNAL none of them. The opening balance and
 * fund transfer accounts are used only by their own vouchers.
 */
export function checkVoucher(input: {
  type: VoucherType;
  purpose?: VoucherPurpose;
  lines: readonly LineDraft[];
  accounts: ReadonlyMap<string, AccountRule>;
  maxLines?: number;
}): VoucherCheck {
  const purpose = input.purpose ?? 'ORDINARY';
  const { lines } = input;
  if (lines.length < 2 || lines.length > (input.maxLines ?? MAX_VOUCHER_LINES)) {
    return { ok: false, problem: 'LINES' };
  }
  let bookDebit = false;
  let bookCredit = false;
  let otherDebit = false;
  let otherCredit = false;
  for (const l of lines) {
    if (!Number.isInteger(l.amountPaisa) || l.amountPaisa < 1 || l.amountPaisa > MAX_LINE_PAISA) {
      return { ok: false, problem: 'AMOUNT' };
    }
    const account = input.accounts.get(l.accountId);
    if (!account) return { ok: false, problem: 'ACCOUNT_UNKNOWN' };
    if (!account.isActive) return { ok: false, problem: 'ACCOUNT_INACTIVE' };
    if (
      (account.systemKey === SYSTEM_ACCOUNTS.openingBalance && purpose !== 'OPENING') ||
      (account.systemKey === SYSTEM_ACCOUNTS.fundTransfers && purpose !== 'FUND_TRANSFER')
    ) {
      return { ok: false, problem: 'SYSTEM_ACCOUNT' };
    }
    const book = account.book !== null;
    if (book && l.side === 'DEBIT') bookDebit = true;
    if (book && l.side === 'CREDIT') bookCredit = true;
    if (!book && l.side === 'DEBIT') otherDebit = true;
    if (!book && l.side === 'CREDIT') otherCredit = true;
  }
  for (const [fundId, net] of fundNets(lines)) {
    if (net !== 0) return { ok: false, problem: 'UNBALANCED', fundId };
  }
  const typeOk =
    input.type === 'RECEIPT'
      ? !bookCredit && !otherDebit
      : input.type === 'PAYMENT'
        ? !bookDebit && !otherCredit
        : input.type === 'CONTRA'
          ? !otherDebit && !otherCredit
          : purpose !== 'ORDINARY' || (!bookDebit && !bookCredit);
  if (!typeOk || (purpose !== 'ORDINARY' && input.type !== 'JOURNAL')) {
    return { ok: false, problem: 'TYPE_RULE' };
  }
  return { ok: true };
}

/**
 * The lines of a transfer between funds (a JOURNAL through the FUND_TRANSFERS account, so each
 * fund balances on its own): the money leaves `fromAccount` in the source fund and arrives in
 * `toAccount` in the destination fund.
 */
export function fundTransferLines(input: {
  fromFundId: string;
  toFundId: string;
  fromAccountId: string;
  toAccountId: string;
  transfersAccountId: string;
  amountPaisa: number;
}): LineDraft[] {
  const { amountPaisa } = input;
  return [
    { accountId: input.transfersAccountId, fundId: input.fromFundId, side: 'DEBIT', amountPaisa },
    { accountId: input.fromAccountId, fundId: input.fromFundId, side: 'CREDIT', amountPaisa },
    { accountId: input.toAccountId, fundId: input.toFundId, side: 'DEBIT', amountPaisa },
    { accountId: input.transfersAccountId, fundId: input.toFundId, side: 'CREDIT', amountPaisa },
  ];
}

/**
 * The opening journal's lines: the balances typed (assets as debits, liabilities as credits, any
 * account on either side) plus, in each fund, one line on the opening balance account that
 * balances that fund. A fund whose typed lines already balance gets none.
 */
export function openingLines(
  typed: readonly LineDraft[],
  openingBalanceAccountId: string,
): LineDraft[] {
  const lines = [...typed];
  for (const [fundId, net] of fundNets(typed)) {
    if (net === 0) continue;
    lines.push({
      accountId: openingBalanceAccountId,
      fundId,
      side: net > 0 ? 'CREDIT' : 'DEBIT',
      amountPaisa: Math.abs(net),
    });
  }
  return lines;
}

// ─────────────────────────── Reports ───────────────────────────

export interface Movement {
  debitPaisa: number;
  creditPaisa: number;
}

/** The balance after each movement, from an opening balance (debit-positive). */
export function runningBalances(openingPaisa: number, movements: readonly Movement[]): number[] {
  let balance = openingPaisa;
  return movements.map((m) => {
    balance += m.debitPaisa - m.creditPaisa;
    return balance;
  });
}

export interface DatedMovement extends Movement {
  date: IsoDate;
}

export interface DaySummary {
  date: IsoDate;
  debitPaisa: number;
  creditPaisa: number;
  closingPaisa: number;
}

/** A cash or bank book's days: each day's money in and out and its closing balance, in order. */
export function daySummaries(openingPaisa: number, rows: readonly DatedMovement[]): DaySummary[] {
  const days: DaySummary[] = [];
  let balance = openingPaisa;
  for (const r of rows) {
    balance += r.debitPaisa - r.creditPaisa;
    const last = days.at(-1);
    if (last && last.date === r.date) {
      last.debitPaisa += r.debitPaisa;
      last.creditPaisa += r.creditPaisa;
      last.closingPaisa = balance;
    } else {
      days.push({
        date: r.date,
        debitPaisa: r.debitPaisa,
        creditPaisa: r.creditPaisa,
        closingPaisa: balance,
      });
    }
  }
  return days;
}

export interface AccountTotals extends Movement {
  accountId: string;
}

export interface TrialBalanceRow {
  accountId: string;
  debitPaisa: number;
  creditPaisa: number;
}

/**
 * The trial balance: each account's balance in the debit or the credit column (an account at 0
 * is left out), and both columns' totals, which are equal for any set of balanced vouchers.
 */
export function trialBalance(rows: readonly AccountTotals[]): {
  rows: TrialBalanceRow[];
  totalDebitPaisa: number;
  totalCreditPaisa: number;
} {
  const out: TrialBalanceRow[] = [];
  let totalDebitPaisa = 0;
  let totalCreditPaisa = 0;
  for (const r of rows) {
    const balance = r.debitPaisa - r.creditPaisa;
    if (balance === 0) continue;
    const row = {
      accountId: r.accountId,
      debitPaisa: balance > 0 ? balance : 0,
      creditPaisa: balance < 0 ? -balance : 0,
    };
    totalDebitPaisa += row.debitPaisa;
    totalCreditPaisa += row.creditPaisa;
    out.push(row);
  }
  return { rows: out, totalDebitPaisa, totalCreditPaisa };
}

export interface FundAccountTotals extends AccountTotals {
  fundId: string;
}

export interface IncomeExpenseLine {
  accountId: string;
  byFund: Record<string, number>;
  totalPaisa: number;
}

export interface IncomeExpenseResult {
  income: IncomeExpenseLine[];
  expense: IncomeExpenseLine[];
  incomeByFund: Record<string, number>;
  expenseByFund: Record<string, number>;
  incomePaisa: number;
  expensePaisa: number;
  /** Income less expense, per fund; a deficit is below zero. */
  surplusByFund: Record<string, number>;
  surplusPaisa: number;
}

/**
 * The income and expense statement: each income account's credits less debits and each expense
 * account's debits less credits, per fund and in total; the surplus (or deficit, below zero) per
 * fund and in total. Accounts of other kinds are ignored; an account at 0 in every fund is left
 * out. The per-fund columns always add up to the total.
 */
export function incomeExpense(
  rows: readonly FundAccountTotals[],
  kinds: ReadonlyMap<string, AccountKind>,
  fundIds: readonly string[],
): IncomeExpenseResult {
  const zero = () => Object.fromEntries(fundIds.map((f) => [f, 0])) as Record<string, number>;
  const lines = new Map<string, IncomeExpenseLine & { kind: AccountKind }>();
  for (const r of rows) {
    const kind = kinds.get(r.accountId);
    if (kind !== 'INCOME' && kind !== 'EXPENSE') continue;
    const amount = kind === 'INCOME' ? r.creditPaisa - r.debitPaisa : r.debitPaisa - r.creditPaisa;
    let line = lines.get(r.accountId);
    if (!line) {
      line = { accountId: r.accountId, byFund: zero(), totalPaisa: 0, kind };
      lines.set(r.accountId, line);
    }
    line.byFund[r.fundId] = (line.byFund[r.fundId] ?? 0) + amount;
    line.totalPaisa += amount;
  }
  const result: IncomeExpenseResult = {
    income: [],
    expense: [],
    incomeByFund: zero(),
    expenseByFund: zero(),
    incomePaisa: 0,
    expensePaisa: 0,
    surplusByFund: zero(),
    surplusPaisa: 0,
  };
  for (const { kind, ...line } of lines.values()) {
    if (Object.values(line.byFund).every((v) => v === 0)) continue;
    const income = kind === 'INCOME';
    (income ? result.income : result.expense).push(line);
    const byFund = income ? result.incomeByFund : result.expenseByFund;
    for (const [fund, v] of Object.entries(line.byFund)) byFund[fund] = (byFund[fund] ?? 0) + v;
    if (income) result.incomePaisa += line.totalPaisa;
    else result.expensePaisa += line.totalPaisa;
  }
  for (const fund of Object.keys(result.surplusByFund)) {
    result.surplusByFund[fund] =
      (result.incomeByFund[fund] ?? 0) - (result.expenseByFund[fund] ?? 0);
  }
  result.surplusPaisa = result.incomePaisa - result.expensePaisa;
  return result;
}

export interface FundMoneyMovement {
  fundId: string;
  /** Money in and out on cash and bank lines, without the transfers between funds. */
  inPaisa: number;
  outPaisa: number;
  transfersInPaisa: number;
  transfersOutPaisa: number;
}

export interface FundStatementRow extends FundMoneyMovement {
  openingPaisa: number;
  closingPaisa: number;
}

/** A fund's statement: opening money, in, out, transfers in and out, closing. */
export function fundStatementRow(openingPaisa: number, m: FundMoneyMovement): FundStatementRow {
  return {
    ...m,
    openingPaisa,
    closingPaisa: openingPaisa + m.inPaisa - m.outPaisa + m.transfersInPaisa - m.transfersOutPaisa,
  };
}
