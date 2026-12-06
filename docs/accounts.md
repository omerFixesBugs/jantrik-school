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
system key) is never deleted, and the two above are never deactivated.

## Funds

Every line of every voucher names a fund. The **General fund** always exists, stays open and is
never restricted. A fund may be **restricted** (zakat, lillah): nothing is transferred out of it
to another fund; a restriction is never lifted. A fund closes only when its money is 0.

Each fund balances on its own (debits = credits per fund in every voucher), so each fund's
statement stands alone. A fund's **money** is its cash and bank lines (debits less credits) of
live vouchers; **no fund ever goes below zero** — the database checks it at commit for every fund
a voucher lowers, and the API answers 409 `FUND_BALANCE_LOW` naming the fund and its money.

A **fund transfer** is a journal through the fund transfers account: the money leaves one fund's
cash or bank account and arrives in another fund's (four lines, two per fund).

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
  rolled-back voucher gives its number back). Numbers are ASCII identifiers in both languages.
- **Dates:** never after today (the institute's timezone), never before the books' start, never on
  or before the **lock date** (the owner's; at most yesterday, at least the start).
- **Never edited, never deleted.** A mistake is voided (OWNER/ADMIN, once, with a reason): the
  voucher stays in the list and the day book, marked, and counts in no total. A void that would
  take a fund below zero is refused. A voucher posted from fees or donations (3b) is never voided
  here: its source's void posts the reversal.
- Idempotent per `clientRequestId`: a retry gets the same voucher (`replayed: true`); the same id
  with another body (or another person) is 422 `IDEMPOTENCY_MISMATCH`.
- Every write is audited (`voucher`, `account`, `account_group`, `account_fund`,
  `accounts_settings`).

## The opening balances

One opening journal, dated the books' start: the balances typed (assets as debits, liabilities as
credits, in their funds) and, in each fund, one line on the opening balance account that balances
that fund. Setting them again replaces the live journal (its void and the new one, in one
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
- `apps/api/test/accounts.e2e-spec.ts`: roles, every voucher type, fund transfers, dates, the
  lock date, voids, idempotency, every report's numbers on one known data set, CSV.
- `apps/web/e2e/accounts.spec.ts` (CI): a receipt and a payment at 390 px in Bangla, the cash
  book and a balanced trial balance.
