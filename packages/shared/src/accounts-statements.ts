/**
 * The balance sheet and the cash flow statement (phase 2 item 7c, docs/accounts.md → Balance sheet
 * and cash flow): read-only arithmetic over the books, shared by the API and the tests. Money is
 * integer paisa throughout. Neither ever adds a balancing figure: when the sides differ, the
 * difference is returned for the report to show (and the API logs it).
 */
import {
  SYSTEM_ACCOUNTS,
  type AccountBook,
  type AccountKind,
  type FundAccountTotals,
  type LineDraft,
  type VoucherPurpose,
} from './accounts.js';
import type { IsoDate } from './dates.js';

export const CASH_FLOW_CLASSES = ['OPERATING', 'INVESTING', 'FINANCING'] as const;
export type CashFlowClass = (typeof CASH_FLOW_CLASSES)[number];

/**
 * The default chart's groups whose accounts move with running the institute day to day (staff
 * advances, payables, salaries payable): operating by default (P2-7c.4).
 */
export const OPERATING_GROUP_KEYS: readonly string[] = ['ADVANCES', 'PAYABLES'];

/** What the statements need to know of an account. */
export interface StatementAccount {
  id: string;
  kind: AccountKind;
  book: AccountBook | null;
  systemKey: string | null;
  /** The system key of the account's group (the default chart's ADVANCES, PAYABLES, …), if any. */
  groupSystemKey: string | null;
  /** The class set in the chart; null: the default rule. */
  cashFlowClass: CashFlowClass | null;
}

/**
 * Whether an account may carry a cash flow class (the database's `accounts_cash_flow_class`): a
 * cash or bank account is the cash itself, the opening balance account moves only in the opening
 * journal and the fund transfers account only between funds.
 */
export function cashFlowClassAllowed(a: Pick<StatementAccount, 'book' | 'systemKey'>): boolean {
  return (
    a.book === null &&
    a.systemKey !== SYSTEM_ACCOUNTS.openingBalance &&
    a.systemKey !== SYSTEM_ACCOUNTS.fundTransfers
  );
}

/**
 * The default rule for an account with no class set (P2-7c.4): income and expense are operating,
 * and so are the default chart's advances and payables groups; any other asset without a book
 * (land, a building, furniture, a fixed deposit) is investing; any other liability (a loan) and
 * every fund account (equity) is financing.
 */
export function defaultCashFlowClass(
  a: Pick<StatementAccount, 'kind' | 'groupSystemKey'>,
): CashFlowClass {
  if (a.kind === 'INCOME' || a.kind === 'EXPENSE') return 'OPERATING';
  if (a.groupSystemKey !== null && OPERATING_GROUP_KEYS.includes(a.groupSystemKey)) {
    return 'OPERATING';
  }
  return a.kind === 'ASSET' ? 'INVESTING' : 'FINANCING';
}

/** An account's class: the one set in the chart, or the default rule's (then `byDefault`). */
export function cashFlowClassOf(a: StatementAccount): {
  cashFlowClass: CashFlowClass;
  byDefault: boolean;
} {
  return a.cashFlowClass
    ? { cashFlowClass: a.cashFlowClass, byDefault: false }
    : { cashFlowClass: defaultCashFlowClass(a), byDefault: true };
}

/**
 * Paisa as taka with two decimals for a CSV cell, in integers only; a negative with a minus
 * (`-1234.05`), which the formula-safe `toCsv` writes as a plain number a spreadsheet adds up
 * (the owner, 20 Dec 2026).
 */
export function takaText(paisa: number): string {
  const abs = Math.abs(paisa);
  const taka = Math.trunc(abs / 100);
  const rest = abs - taka * 100;
  const text = `${taka}.${String(rest).padStart(2, '0')}`;
  return paisa < 0 ? `-${text}` : text;
}

const zeros = (fundIds: readonly string[]) =>
  Object.fromEntries(fundIds.map((f) => [f, 0])) as Record<string, number>;

const addTo = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [fund, v] of Object.entries(from)) into[fund] = (into[fund] ?? 0) + v;
};

// ─────────────────────────── The balance sheet ───────────────────────────

export interface BalanceSheetLine {
  accountId: string;
  /** In the kind's own direction: an asset's debits less credits, a liability's or fund's credits less debits. */
  byFund: Record<string, number>;
  totalPaisa: number;
  /**
   * Below zero against its kind: an asset with a credit balance (an overdrawn bank, AC-27) or a
   * liability with a debit balance, in a fund or in total. It stays where its kind puts it,
   * negative and marked (P2-7c.2).
   */
  odd: boolean;
}

export interface BalanceSheetSection {
  lines: BalanceSheetLine[];
  byFund: Record<string, number>;
  totalPaisa: number;
}

/**
 * An account's debits and credits in one fund, as the balance sheet reads them. `earlier`: of
 * vouchers dated before the financial year that holds the sheet's day began; only an income or
 * expense account's flag counts (the surplus of earlier years), the others are summed as one.
 */
export interface SheetTotals extends FundAccountTotals {
  earlier?: boolean;
}

export interface BalanceSheetResult {
  assets: BalanceSheetSection;
  liabilities: BalanceSheetSection;
  /** The fund accounts (equity): the opening balances, the transfers between funds, any other. */
  funds: BalanceSheetSection;
  /** Income less expense from the books' start (a deficit below zero): the two parts below. */
  surplusByFund: Record<string, number>;
  surplusPaisa: number;
  /**
   * The owner's decision of 20 Dec 2026: the surplus split by financial year. Of earlier years:
   * the rows flagged `earlier` (from the books' start to the day before the year began).
   */
  earlierSurplusByFund: Record<string, number>;
  earlierSurplusPaisa: number;
  /** Of the financial year holding the day: every other row (from its start, or the books'). */
  yearSurplusByFund: Record<string, number>;
  yearSurplusPaisa: number;
  /** Liabilities + funds + surplus. */
  claimsByFund: Record<string, number>;
  claimsPaisa: number;
  /**
   * Assets less (liabilities + funds + surplus): 0 in every fund whenever every voucher balances
   * in each fund (the database's rule). Never added anywhere as a balancing figure.
   */
  differenceByFund: Record<string, number>;
  differencePaisa: number;
  balanced: boolean;
}

/**
 * The balance sheet (P2-7c.1, P2-7c.2) from each account's and fund's debits and credits on live
 * vouchers up to the day (the opening journal included): assets, liabilities and funds by account
 * in a column per fund (`fundIds`, in order) and the total, plus the surplus to date (income less
 * expense from the books' start), split into earlier financial years' and the year's by the rows'
 * `earlier` flag (the owner, 20 Dec 2026; the two add up to it). An account at 0 in every fund is
 * left out; an odd balance stays in its kind's section, negative and marked. Totals that do not
 * agree are reported in `difference*`, never balanced away.
 */
export function balanceSheet(
  rows: readonly SheetTotals[],
  accounts: ReadonlyMap<string, Pick<StatementAccount, 'id' | 'kind'>>,
  fundIds: readonly string[],
): BalanceSheetResult {
  const lines = new Map<string, BalanceSheetLine & { kind: AccountKind }>();
  const surplus = { earlier: zeros(fundIds), year: zeros(fundIds) };
  const surplusTotal = { earlier: 0, year: 0 };
  for (const r of rows) {
    const kind = accounts.get(r.accountId)?.kind;
    if (!kind) continue;
    const debitBalance = r.debitPaisa - r.creditPaisa;
    if (kind === 'INCOME' || kind === 'EXPENSE') {
      // Income adds to the surplus (credit balance), expense takes from it (debit balance).
      const part = r.earlier ? 'earlier' : 'year';
      surplus[part][r.fundId] = (surplus[part][r.fundId] ?? 0) - debitBalance;
      surplusTotal[part] -= debitBalance;
      continue;
    }
    const amount = kind === 'ASSET' ? debitBalance : -debitBalance;
    let line = lines.get(r.accountId);
    if (!line) {
      line = { accountId: r.accountId, byFund: zeros(fundIds), totalPaisa: 0, odd: false, kind };
      lines.set(r.accountId, line);
    }
    line.byFund[r.fundId] = (line.byFund[r.fundId] ?? 0) + amount;
    line.totalPaisa += amount;
  }
  const section = (): BalanceSheetSection => ({ lines: [], byFund: zeros(fundIds), totalPaisa: 0 });
  const assets = section();
  const liabilities = section();
  const funds = section();
  for (const { kind, ...line } of lines.values()) {
    const cells = Object.values(line.byFund);
    if (cells.every((v) => v === 0) && line.totalPaisa === 0) continue;
    line.odd =
      (kind === 'ASSET' || kind === 'LIABILITY') &&
      (line.totalPaisa < 0 || cells.some((v) => v < 0));
    const s = kind === 'ASSET' ? assets : kind === 'LIABILITY' ? liabilities : funds;
    s.lines.push(line);
    addTo(s.byFund, line.byFund);
    s.totalPaisa += line.totalPaisa;
  }
  const surplusByFund = zeros(fundIds);
  addTo(surplusByFund, surplus.earlier);
  addTo(surplusByFund, surplus.year);
  const surplusPaisa = surplusTotal.earlier + surplusTotal.year;
  const claimsByFund = zeros(fundIds);
  addTo(claimsByFund, liabilities.byFund);
  addTo(claimsByFund, funds.byFund);
  addTo(claimsByFund, surplusByFund);
  const claimsPaisa = liabilities.totalPaisa + funds.totalPaisa + surplusPaisa;
  const differenceByFund = zeros(fundIds);
  for (const fund of new Set([...Object.keys(assets.byFund), ...Object.keys(claimsByFund)])) {
    differenceByFund[fund] = (assets.byFund[fund] ?? 0) - (claimsByFund[fund] ?? 0);
  }
  const differencePaisa = assets.totalPaisa - claimsPaisa;
  return {
    assets,
    liabilities,
    funds,
    surplusByFund,
    surplusPaisa,
    earlierSurplusByFund: surplus.earlier,
    earlierSurplusPaisa: surplusTotal.earlier,
    yearSurplusByFund: surplus.year,
    yearSurplusPaisa: surplusTotal.year,
    claimsByFund,
    claimsPaisa,
    differenceByFund,
    differencePaisa,
    balanced: differencePaisa === 0 && Object.values(differenceByFund).every((v) => v === 0),
  };
}

// ─────────────────────────── The cash flow statement ───────────────────────────

/** An amount of one account in one fund. */
export interface FundAccountAmount {
  accountId: string;
  fundId: string;
  paisa: number;
}

/**
 * What the cash flow statement reads (the API aggregates each in SQL): the cash and bank accounts'
 * balances before the period (the opening journal folded in) and at its end, and the flows: in
 * each live voucher of the period with a cash or bank line, every other line's amount with its
 * sign reversed (debits less credits, negated: cash in above zero, out below).
 */
export interface CashFlowRows {
  opening: FundAccountAmount[];
  closing: FundAccountAmount[];
  flows: FundAccountAmount[];
}

/** A live voucher as the statements read it (the property tests build the rows from these). */
export interface StatementVoucher {
  date: IsoDate;
  purpose: VoucherPurpose;
  lines: readonly LineDraft[];
}

const signedPaisa = (l: Pick<LineDraft, 'side' | 'amountPaisa'>) =>
  l.side === 'DEBIT' ? l.amountPaisa : -l.amountPaisa;

/**
 * The cash flow's rows from vouchers (live ones), as the API's SQL reads them (P2-7c.3): the
 * opening is every cash and bank line before `from` plus the opening journal (dated on or before
 * `to`); the closing every one up to `to`; the flows are the other lines of the period's vouchers
 * that have a cash or bank line, the opening journal excepted, sign reversed. A contra has no other
 * line (no flow); a journal without cash none either.
 */
export function cashFlowRows(
  vouchers: readonly StatementVoucher[],
  accounts: ReadonlyMap<string, Pick<StatementAccount, 'book'>>,
  from: IsoDate,
  to: IsoDate,
): CashFlowRows {
  const sums = () => new Map<string, FundAccountAmount>();
  const opening = sums();
  const closing = sums();
  const flows = sums();
  const add = (into: Map<string, FundAccountAmount>, l: LineDraft, paisa: number) => {
    const key = `${l.accountId}|${l.fundId}`;
    const row = into.get(key) ?? { accountId: l.accountId, fundId: l.fundId, paisa: 0 };
    row.paisa += paisa;
    into.set(key, row);
  };
  const isBook = (l: LineDraft) => !!accounts.get(l.accountId)?.book;
  for (const v of vouchers) {
    const openingJournal = v.purpose === 'OPENING';
    if (v.date > to) continue;
    const hasCash = v.lines.some(isBook);
    for (const l of v.lines) {
      if (isBook(l)) {
        if (v.date < from || openingJournal) add(opening, l, signedPaisa(l));
        add(closing, l, signedPaisa(l));
      } else if (hasCash && !openingJournal && v.date >= from) {
        add(flows, l, -signedPaisa(l));
      }
    }
  }
  return {
    opening: [...opening.values()],
    closing: [...closing.values()],
    flows: [...flows.values()],
  };
}

export interface CashFlowLine {
  accountId: string;
  /** Cash in above zero, out below. */
  paisa: number;
  cashFlowClass: CashFlowClass;
  /** Classified by the default rule (no class set in the chart). */
  byDefault: boolean;
  /**
   * A line outside operating by the default rule: marked, so a wrong default shows (P2-7c.4).
   */
  flagged: boolean;
}

export interface CashFlowSection {
  lines: CashFlowLine[];
  totalPaisa: number;
}

export interface CashFlowResult {
  /** Each cash and bank account with money at either end: its opening and closing balances. */
  books: { accountId: string; openingPaisa: number; closingPaisa: number }[];
  openingPaisa: number;
  operating: CashFlowSection;
  investing: CashFlowSection;
  financing: CashFlowSection;
  /** The fund transfers account's flows: 0 in total, money between funds in one fund's view. */
  transfersPaisa: number;
  netPaisa: number;
  /** From the books: the cash and bank accounts at the period's end. */
  closingPaisa: number;
  /**
   * The closing less (opening + net flows): 0 whenever every voucher balances in each fund. Never
   * added anywhere as a balancing figure.
   */
  differencePaisa: number;
}

/**
 * The cash flow statement (direct, P2-7c.3, P2-7c.4) of the rows given (every fund, or one fund's
 * with `fundId`): the opening cash, the flows by class then by account, the transfers between
 * funds apart, and the closing cash from the books; an account whose flows add up to 0 is left
 * out. Opening + flows = closing for any set of balanced vouchers, in total and in each fund;
 * a difference is reported, never balanced away.
 */
export function cashFlow(
  rows: CashFlowRows,
  accounts: ReadonlyMap<string, StatementAccount>,
  fundId?: string,
): CashFlowResult {
  const inView = (r: FundAccountAmount) => fundId === undefined || r.fundId === fundId;
  const byAccount = (list: readonly FundAccountAmount[]) => {
    const out = new Map<string, number>();
    for (const r of list) {
      if (inView(r)) out.set(r.accountId, (out.get(r.accountId) ?? 0) + r.paisa);
    }
    return out;
  };
  const opening = byAccount(rows.opening);
  const closing = byAccount(rows.closing);
  const books = [...new Set([...opening.keys(), ...closing.keys()])]
    .map((accountId) => ({
      accountId,
      openingPaisa: opening.get(accountId) ?? 0,
      closingPaisa: closing.get(accountId) ?? 0,
    }))
    .filter((b) => b.openingPaisa !== 0 || b.closingPaisa !== 0);
  const openingPaisa = [...opening.values()].reduce((s, v) => s + v, 0);
  const closingPaisa = [...closing.values()].reduce((s, v) => s + v, 0);
  const sections: Record<CashFlowClass, CashFlowSection> = {
    OPERATING: { lines: [], totalPaisa: 0 },
    INVESTING: { lines: [], totalPaisa: 0 },
    FINANCING: { lines: [], totalPaisa: 0 },
  };
  let transfersPaisa = 0;
  let netPaisa = 0;
  for (const [accountId, paisa] of byAccount(rows.flows)) {
    netPaisa += paisa;
    const account = accounts.get(accountId);
    if (account?.systemKey === SYSTEM_ACCOUNTS.fundTransfers) {
      transfersPaisa += paisa;
      continue;
    }
    if (paisa === 0) continue;
    // An account the chart no longer has cannot happen (lines keep their accounts): financing,
    // marked, so it would show.
    const { cashFlowClass, byDefault } = account
      ? cashFlowClassOf(account)
      : { cashFlowClass: 'FINANCING' as const, byDefault: true };
    const section = sections[cashFlowClass];
    section.lines.push({
      accountId,
      paisa,
      cashFlowClass,
      byDefault,
      flagged: byDefault && cashFlowClass !== 'OPERATING',
    });
    section.totalPaisa += paisa;
  }
  return {
    books,
    openingPaisa,
    operating: sections.OPERATING,
    investing: sections.INVESTING,
    financing: sections.FINANCING,
    transfersPaisa,
    netPaisa,
    closingPaisa,
    differencePaisa: closingPaisa - (openingPaisa + netPaisa),
  };
}
