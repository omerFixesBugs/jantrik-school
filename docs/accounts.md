# Accounts: the books (build program item 3)

The institute's own books of account: a chart of accounts, funds, receipt, payment, contra and
journal vouchers, the opening balances, and the reports a madrasa's committee asks for (cash
book, day book, ledger, trial balance, income and expense, fund statement). Module `ACCOUNTS`
(unpriced for now, AC-2). Plan: [plans/accounts.md](plans/accounts.md); decisions AC-1… in
[decisions-pending.md](decisions-pending.md) → Build program item 3 (decided alone, for the owner
to confirm). Database: [database.md](database.md) → The books.

Item 3a (this part) is the books themselves, entered by hand. Item 3b posts the fees' and the
donations' money into them (a separate PR stacked on 3a).

## Who does what

|                                                     | OWNER | ADMIN | ACCOUNTANT | TEACHER, STAFF, GUARDIAN |
| --------------------------------------------------- | ----- | ----- | ---------- | ------------------------ |
| Read the books and every report, CSV, print         | yes   | yes   | yes        | no route                 |
| Enter vouchers and fund transfers                   | yes   | yes   | yes        | no                       |
| Start the books, the chart, funds, opening balances | yes   | yes   | no         | no                       |
| Void a voucher                                      | yes   | yes   | no         | no                       |
| The lock date                                       | yes   | no    | no         | no                       |

The API checks every role (`@Roles`), the module (`@RequireModule('ACCOUNTS')`) and the owner-only
lock date (in the service, 403 `OWNER_ONLY`). The screens hide what a person cannot do.

## The chart of accounts

Each account has a code (ASCII digits and capitals, up to 12; Bangla digits typed are turned to
ASCII), a Bangla name, an optional English name, a kind (asset, liability, equity — "funds and
opening balances" — income, expense), an optional group of the same kind, and for an asset an
optional book (`CASH` or `BANK`): the cash and bank accounts are the "money" of the books.
Mobile money (bKash, Nagad) is a bank-book account.

Every institute gets the default chart (11 groups, 23 accounts, the General fund) when it is
provisioned, and an institute made before item 3 when its books are started
(`copyDefaultChart`, `packages/db/src/reference-data/accounts-chart.ts`, AC-1). The copies are
the institute's own rows: renamed, extended, deactivated. Two accounts belong to the books
themselves and are used only by their own vouchers: **3001 opening balance** (the opening
journal) and **3101 fund transfers** (transfers between funds). A used account is deactivated,
never deleted; an unused one of the institute's own is deleted; a default account (one with a
system key) is never deleted, and the two above are never deactivated. An asset, liability or
equity account (cash, bank, advances, payables, …) closes only when its balance is 0 (422
`ACCOUNT_NOT_EMPTY`, with the balance; the database too); an income or expense account closes with
its balance (AC-29).

## Funds

Every line of every voucher names a fund. The **General fund** always exists, stays open and is
never restricted. A fund may be **restricted** (zakat, lillah): nothing is transferred out of it
to another fund; a restriction is never lifted. A fund closes only when its money is 0.

Each fund balances on its own (debits = credits per fund in every voucher), so each fund's
statement stands alone. A fund's **money** is its cash and bank lines (debits less credits) of
live vouchers; **no fund is ever below zero on any day** — not only today: a payment dated last
week, or the void of last week's receipt, must leave the fund at zero or more on every day from
its date on (AC-28). The database checks it at commit for every fund a write lowers, and the API
answers 409 `FUND_BALANCE_LOW` naming the fund, its lowest money and the day.

**No cash or bank account** goes below zero on any day either, whatever the funds: each account
with a book (cash, bank, mobile money) is checked the same way (409 `BOOK_BELOW_ZERO`, naming the
account). A bank account may be **allowed an overdraft** in setup (the owner or an admin, audited;
off by default for every account): then it may go below zero, though the fund still may not; it
is taken back only while the account is at zero or more on every day (409 `ACCOUNT_OVERDRAWN`).
Cash in hand never has one (AC-27).

The database checks the money once per voucher at commit (a void's check, and the check of the
voucher's last line, after every line is in; the lines are numbered 1, 2, … without a gap, so a
line added later is the last again and checked again): each check reads the fund's or the
account's whole history, so a 50-line payment costs one check per fund and account it lowers,
not one per line (review round 2 of #78).

A **closed** fund or account takes no new line, and a voucher on one is not voided (409
`VOID_CLOSED`: open it first, so a void never brings money back into a closed fund).

A **fund transfer** is a journal through the fund transfers account: the money leaves one fund's
cash or bank account and arrives in another fund's (four lines, two per fund). The database holds
it to that shape: only cash, bank and the fund transfers account, at least two funds, the money in
total unchanged (AC-30).

## Vouchers

| Type    | Number           | Rule                                                                  |
| ------- | ---------------- | --------------------------------------------------------------------- |
| Receipt | `RV-2026-000012` | debits only cash/bank accounts, credits none of them                  |
| Payment | `PV-…`           | credits only cash/bank accounts, debits none of them                  |
| Contra  | `CV-…`           | only cash/bank accounts                                               |
| Journal | `JV-…`           | no cash/bank account (except a fund transfer and the opening journal) |

- At least 2 lines (50 by hand, 200 for the opening journal); each one debit or credit of 1 paisa
  to ৳1 crore; debits = credits in each fund (a deferred constraint trigger at commit).
- **Numbers** are gap-free per type and calendar year (a counter row in the same transaction; a
  rolled-back voucher gives its number back; at commit the counter's last number must belong to a
  voucher, AC-29). Numbers are ASCII identifiers in both languages.
- **Dates:** never after today (the institute's timezone), never before the books' start, never on
  or before the **lock date** (the owner's; at most yesterday, at least the start).
- **Never edited, never deleted.** A mistake is voided (OWNER/ADMIN, once, with a reason): the
  voucher stays in the list and the day book, marked, and counts in no total. A void that would
  take a fund or a cash or bank account below zero on any day from the voucher's date is refused
  (a second click on void is told `ALREADY_VOID`), and so is
  a void of a voucher with a line on a closed fund or account. A voucher posted from fees or
  donations (3b) is never voided here: its source's void posts the reversal, which the database
  holds to be the exact mirror of a live posted voucher, once (AC-31).
- Idempotent per `clientRequestId`: a retry gets the same voucher (`replayed: true`); the same id
  with another body (or another person) is 422 `IDEMPOTENCY_MISMATCH`.
- Every write is audited (`voucher`, `account`, `account_group`, `account_fund`,
  `accounts_settings`).

## The opening balances

One opening journal, dated the books' start (the database refuses another date): the balances
typed (assets as debits, liabilities as credits, in their funds; only asset, liability and equity
accounts) and, in each fund, one line on the opening balance account that balances that fund. Setting them again replaces the live journal (its void and the new one, in one
transaction, the funds' money checked on the result) while the start is not locked. The reports
fold the opening journal into the opening balance.

## Reports

All on screen (Bangla digits for amounts and dates in Bangla), A4 print and CSV (UTF-8 with BOM,
taka with two decimals, formula-safe). Live vouchers only. At most 366 days a period.

- **Cash book / bank book / ledger** (`GET /accounts/reports/ledger?accountId&from&to[&fundId]`):
  the opening balance (everything before `from`, the opening journal included), each line with the
  balance after it (Dr/Cr), the totals and the closing balance; for a cash or bank account each
  day's in, out and closing balance.
- **Day book** (`…/day-book?date`): every voucher of the day with its lines; voids listed and
  marked, not counted.
- **Trial balance** (`…/trial-balance?asOf[&fundId]`): each account's balance in the debit or the
  credit column; both totals agree.
- **Income and expense** (`…/income-expense?from&to`): for the committee: income and expense by
  group and account, a column per fund and the total, the surplus or deficit; signature lines
  (accountant, head/muhtamim, for the committee) on paper.
- **Fund statement** (`…/funds?from&to`): each fund's opening money, in, out, transfers in and
  out, closing (each voucher's net movement in the fund).
- **Overview** (`GET /accounts/overview`): funds' money, each cash and bank account's balance,
  this month's income and expense.

## API

`/accounts` (module ACCOUNTS): `GET overview`, `GET setup` (chart, groups, funds, settings,
today), `GET funds`, `GET vouchers?from&to[&type]&page&pageSize`, `GET vouchers/:id`,
`POST vouchers`, `POST fund-transfers`, `GET reports/{ledger,day-book,trial-balance,
income-expense,funds}[/csv]`; OWNER/ADMIN: `POST setup/start`, `PATCH setup` (start date while
nothing is live; lock date OWNER only), `POST|PATCH|DELETE chart/:id`, `POST|PATCH|DELETE
groups/:id`, `POST|PATCH funds/:id`, `PUT opening`, `POST vouchers/:id/void`.

## Screens

`/accounts` (overview and quick entry), `/accounts/vouchers` (list), `/accounts/vouchers/new`
(a simple two-field form for a receipt, payment or contra; "several lines" and every journal show
each line), `/accounts/vouchers/:id` (print with signature lines, void), `/accounts/transfer`,
`/accounts/reports/…`, `/accounts/setup` (start, lock date, funds, chart) and
`/accounts/setup/opening`.

## Tests

- `packages/shared/src/accounts.test.ts`: the rules, the schemas, the report arithmetic, a
  property test (random balanced vouchers: the trial balance agrees, the income and expense
  columns add up to the totals, a running balance ends at the closing balance).
- `packages/db/test/accounts-rls.test.ts`: forced RLS on the seven tables, cross-tenant keys,
  grants (no UPDATE or DELETE of money), balance per fund, type rules, system accounts, no fund
  below zero (also two payments at once), gap-free numbers under concurrency with rollbacks, the
  start and the lock date, void rules, the opening journal.
- `packages/db/test/accounts-rules.test.ts` (review rounds 1 and 2): a line added after `SET
CONSTRAINTS ALL IMMEDIATE`, every day's money (a back-dated payment, the void of an older
  receipt), every book (cash, bank, mobile money) and a bank account's overdraft, closing funds
  and accounts (a balance-sheet account at 0; a close against a voucher in flight, and a close and
  a void in flight, each way), line numbers without a gap, a 50-line voucher, later lines and voids
  still checked, the opening journal's date, the counter's last number, the transfer and opening
  shapes, a reversal's mirror (once).
- `apps/api/test/accounts.e2e-spec.ts`: roles, every voucher type, fund transfers, dates, the
  lock date, voids, idempotency, every report's numbers on one known data set, CSV; every day's
  money, every book and the overdraft (roles, audit), closed funds and accounts, a second click on
  void.
- `apps/web/e2e/accounts.spec.ts` (CI): a receipt and a payment at 390 px in Bangla, the cash
  book and a balanced trial balance.
