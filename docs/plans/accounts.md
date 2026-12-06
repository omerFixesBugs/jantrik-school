# Build program item 3: accounts (the books)

Two stacked PRs, both **Tier C** (money, a definer function, the platform's switch), both drafts;
only the owner merges. Branches `feature/accounts` (3a) and `feature/accounts-posting` (3b, on 3a).
#77 (the platform switch for LESSON_EVAL) is merged; 3a redefines `platform_set_module` after it. Decisions AC-1 to AC-n in
[decisions-pending.md](../decisions-pending.md), decided alone (6 Dec 2026), for the owner to
confirm. Migrations in the band `20261206220000`–`20261206229999`.

## The owner's words

"Accounts (Tier C, money): chart of accounts, receipt/payment/journal/contra vouchers, cash book,
day book, ledger, trial balance, income-expense statement for the committee, funds with transfers;
fees and donations post into it."

How the market does it ([research/competitor-matrix.md](../research/competitor-matrix.md) §5,
Sabaq): daily income and expense by head with cash in hand and in bank; a chart of accounts; four
voucher types; trial balance, ledger, day and cash books, income and expense report; funds kept
apart (general, lillah boarding, zakat), a fund can't go below zero; opening balances instead of
typing old records; reports by fund for the audit; view-only or entry rights by permission.

## What is reused

- Donations (docs/donations.md): the fund lock as a **write** of the fund's row, balances that the
  database enforces in triggers, the gap-free counter with `issued_xact` and its step trigger, the
  void-only trigger (compared as jsonb), idempotent writes by `clientRequestId` under an advisory
  lock, the statement and CSV patterns.
- Fees (docs/fees.md): voids by OWNER/ADMIN with a reason, CSV with a BOM, ASCII digits and
  formula-safe cells, A4 print, the deferred constraint trigger checked at commit.
- `todayAt(timezone, clock)` for "never in the future"; `formatTaka`, `formatDate`,
  `formatIdentifier`; `amountInWords` on the voucher print.

## 3a: the books

### 1. The module `ACCOUNTS`

`module_key` + `ACCOUNTS`, alone (`20261206220000`). Every route `@RequireModule('ACCOUNTS')`, every
page gated on it. **The platform's switch** (`20261206220200`): `platform_set_module` as #77 defines
it with `'ACCOUNTS'` added to its list (nothing else changes), `PLATFORM_MODULES` and
`UNPRICED_MODULES` + ACCOUNTS, the platform's module word. Unpriced: the billing SQL is unchanged.

### 2. Tables (`20261206220100_accounts`), all tenant tables with the full checklist

Forced RLS with the wrapped `tenant_isolation` policy, composite keys `ON DELETE RESTRICT ON UPDATE
RESTRICT`, CHECKs that test nullable columns with `IS [NOT] NULL` first, hidden-character CHECKs on
texts (the donations regex), invoker triggers with a pinned `search_path` and no context call.

- **`accounts_settings`** (one row per institute): `books_start_date` (the opening day),
  `lock_date` (nullable: on or before it nothing is entered or voided), `updated_by_id`. Grants
  `SELECT, INSERT, UPDATE (books_start_date, lock_date, updated_by_id, updated_at)`; no DELETE.
  CHECK: the lock date is not before the day before the start.
- **`account_groups`**: `name_bn`, `name_en`, `kind`, `sort_order`, `system_key` (nullable,
  unique). `UNIQUE (tenant_id, id, kind)` so an account's group has its kind. Grants `SELECT,
INSERT, UPDATE (names, sort_order, updated_at), DELETE` (an unused group; the key refuses one in
  use).
- **`accounts`** (the chart): `code` (ASCII `^[0-9A-Z][0-9A-Z.-]{0,11}$`, unique), `name_bn`,
  `name_en`, `kind` (`account_kind`: ASSET, LIABILITY, EQUITY, INCOME, EXPENSE), `group_id`
  (composite with the kind → `account_groups (tenant_id, id, kind)`), `book` (`account_book`: CASH
  or BANK, ASSET only: the cash and bank books), `system_key` (nullable, unique: the accounts the
  code needs, e.g. CASH, OPENING_BALANCE, FUND_TRANSFERS), `is_active`. Grants `SELECT, INSERT,
UPDATE (code, names, group_id, is_active, updated_at), DELETE` (unused only: the lines' key
  refuses a used one; used accounts are deactivated). Kind, book and system key never change (no
  grant).
- **`account_funds`**: `name_bn`, `name_en`, `is_general` (exactly one per institute: partial
  unique), `restricted` (never lifted: trigger), `is_active`, `sort_order`. Grants `SELECT,
INSERT, UPDATE (names, restricted, is_active, sort_order, updated_at)`; no DELETE (history).
- **`voucher_counters`**: per institute, type and year; `next_value`, `issued_xact` and the step
  trigger of donations (starts at 1, moves by one, nothing else changes).
- **`vouchers`**: `type` (`voucher_type`: RECEIPT, PAYMENT, CONTRA, JOURNAL), `purpose`
  (`voucher_purpose`: ORDINARY, OPENING, FUND_TRANSFER), `year`, `number`, `voucher_date`,
  `narration`, `client_request_id` (unique), `created_by_id` (NULL only for a posted voucher),
  `created_xact` (set by the insert trigger), `source_key` and `reverses_id` (3b's posting; NULL in
  3a), `status` ACTIVE/VOID with `voided_at`, `voided_by_id`, `void_reason`. Unique
  `(tenant_id, type, year, number)`; one live opening journal (partial unique). Grants `SELECT,
INSERT, UPDATE (void columns)`; no DELETE.
- **`voucher_lines`**: `voucher_id`, `line_no`, `account_id`, `fund_id`, `side` (DEBIT, CREDIT),
  `amount_paisa` (1–1 000 000 000), `note`. Grants `SELECT, INSERT` only (append-only).

### 3. What the database enforces (review focus)

- **Insert guard on vouchers:** created live; the number is the one its counter issued in this
  same transaction (`issued_xact`); the date on or after the books' start and after the lock date
  (no settings row: refused); `created_xact` recorded.
- **Insert guard on lines:** only into a voucher created in this same transaction and still live;
  the account and the fund active.
- **Void-only trigger:** ACTIVE → VOID once, nothing else changes (jsonb compare); never a voucher
  dated on or before the lock date; never a posted voucher (`source_key`: only its source reverses
  it, 3b).
- **The deferred constraint trigger `vouchers_check`** (at commit, once per voucher written):
  - at least two lines; **debits equal credits in each fund** (so in total): every fund is a
    self-balancing set of books, which makes per-fund reports and the fund's balance exact;
  - the type's rule: RECEIPT debits only cash/bank accounts and credits none; PAYMENT credits
    only cash/bank accounts and debits none; CONTRA touches only cash/bank accounts; an ordinary
    JOURNAL touches none (opening balances and fund transfers may);
  - OPENING_BALANCE only in the opening journal, FUND_TRANSFERS only in a fund transfer; a fund
    transfer never takes money out of a restricted fund;
  - **no fund below zero:** every fund the voucher touches is locked (its row written, in id
    order), then its money (the cash and bank lines of live vouchers, debits less credits) must be
    at or above zero; the error names the fund and the balance. Also on a void.
- Balance: `account_fund_money(fund)` (SQL, STABLE, invoker) is the one definition, used by the
  API and the trigger.

### 4. API (`apps/api/src/accounts`), module ACCOUNTS

Roles: OWNER, ADMIN, ACCOUNTANT enter vouchers and fund transfers and read every report; OWNER and
ADMIN set up (chart, funds, the books' start, opening balances) and void; the lock date is the
OWNER's. TEACHER, STAFF, GUARDIAN: 403. Every write audited (`account`, `account_group`,
`account_fund`, `accounts_settings`, `voucher`).

- `GET /accounts/setup`; `POST /accounts/setup/start` (the books' start date; copies the default
  chart and the General fund when missing); `PATCH /accounts/setup` (start date while no voucher;
  lock date, OWNER); chart and funds CRUD (`/accounts/chart/...`, `/accounts/funds/...`);
  `PUT /accounts/opening` (the opening journal: replaces the live one by a void and a new one).
- `POST /accounts/vouchers` (idempotent by `clientRequestId`), `GET /accounts/vouchers?from&to&type`,
  `GET /accounts/vouchers/:id`, `POST /accounts/vouchers/:id/void`; `POST /accounts/fund-transfers`.
- Reports, each with `/csv` (BOM, formula-safe, bn or en): `cash-book` (a cash or bank account,
  day by day, running balance), `day-book` (a day's vouchers), `ledger` (any account, a range,
  optional fund, opening and running balance), `trial-balance` (as of a day, optional fund),
  `income-expense` (a range, by group and head, per fund and in total, surplus or deficit),
  `funds` (per fund: opening, in, out, transfers in and out, closing). Ranges at most 366 days.
- Service checks every rule first with a clear code (`UNBALANCED`, `TYPE_RULE`,
  `FUND_BALANCE_LOW` with the fund and balance, `LOCKED`, `FUTURE_DATE`, `BEFORE_START`,
  `ACCOUNT_INACTIVE`, `ALREADY_VOID`, `IDEMPOTENCY_MISMATCH`), under the same locks the triggers
  take (request id advisory lock, then fund rows written in id order, then the counter).

### 5. Shared (`packages/shared/src/accounts*.ts`)

Zod schemas and response types; the voucher rules (`checkVoucher`) used by the API, the form and
the tests; the voucher number (`RV-2026-000012`, ASCII); report arithmetic as pure functions:
running balances, the trial balance, the income and expense statement, the fund statement, with
property tests (debits = credits for any balanced set of vouchers; a ledger's closing = opening +
movements; surplus = income − expense, the per-fund columns adding up to the total).

### 6. Screens (`/accounts`, v3 kit, Bangla first)

Overview (fund balances, cash and bank, links), vouchers (list by day range and type; the entry
form for the four types with a balance bar; the voucher with its print and void), fund transfer,
the six reports (on screen, A4 print with the institute's name and, for the committee's income
and expense statement, signature lines for the accountant, the head and the committee; CSV), and
setup (start the books, the lock date, chart of accounts, funds, opening balances). Bangla digits
for amounts and dates in bn; ASCII voucher numbers and codes.

### 7. The default chart (data, AC-1)

Copied when an institute is provisioned and, for an older institute, when its books are started:
groups and accounts (cash in hand, a bank account, mobile money, staff advances, payables, opening
balance, fund transfers, fee income, late fines, donations: general, zakat, lillah; event (mahfil)
income, other income; salaries, food and bazar, utilities, rent, repairs, stationery, event
expense, help paid out, other expenses) and the General fund. Names to verify with an accountant.

### 8. Tests (TDD)

- shared: schemas, `checkVoucher`, numbers, report arithmetic (unit and property tests).
- db (`accounts-rls.test.ts`, `accounts-review.test.ts`): two institutes, no context, grants (no
  DELETE on money, column grants), the cross-tenant keys, every trigger: unbalanced per fund,
  type rules, a fund below zero (also by a void, and two concurrent payments from one fund), the
  counter (30 concurrent vouchers and rollbacks: no gaps), the lock date, void rules;
  `schema-safety.test.ts` and the exit classification list the tables; the platform switch.
- API e2e (`accounts.e2e-spec.ts`): roles, every voucher type, the lock date, future dates,
  voids, idempotency, each report's numbers on a known data set, CSV bytes.
- Playwright (`accounts.spec.ts`, CI only): enter a receipt and a payment, see the cash book and
  the trial balance.
- Demo: the demo madrasa gets ACCOUNTS, its books started with opening balances and a few vouchers.

## 3b: fees and donations post into the books

Without touching the fees and donations write paths (CLAUDE.md rule 4):

- **Read methods** in each module (service interfaces): `FeeMoneyEvents` (fee payments and their
  voids) and `DonationMoneyEvents` (donations, payouts, transfers and their voids): `count(fromDay)`,
  `list(fromDay, after, limit)`, `get(key)`. Each event has a stable key (`fee-payment:<id>`,
  `fee-void:<id>`, `donation:<id>`, `donation-void:<id>`, …), its day (the day recorded; a void's
  day is the day it was made), the method or channel, the amount and what it paid (fee heads,
  principal and fines).
- **`accounts_postings`** (tenant table): one row per source key (unique), `POSTED` (with its
  voucher), `SKIPPED` (before the books' start, or a transfer inside one accounts fund) or `HELD`
  (with the reason: the lock date, a fund below zero, a mapping that points at an inactive
  account); a posted row never changes. Posted vouchers carry the same `source_key` (unique).
- **Mappings** (accounts setup, with defaults in code when no row): fee head → income account and
  fund (default: fee income, General); late fines → the fines account; payment method or channel →
  cash, bank or mobile-money account (cash → cash in hand; bKash, Nagad, Rocket → mobile money;
  card, online and the gateway → bank); donation fund → accounts fund (one to one; by default a
  linked fund made with the donation fund's name and restriction), income account (by kind) and
  payout account (help paid out).
- **A source void posts a reversing voucher** dated the day of the void (AC: not a void of the
  posted voucher), mirroring the posted voucher's lines: it counts on the day the void was made, as
  the fees and donations closings count it, so a closed day and the lock date never move.
- **When:** after commit through the queue (the accounts module observes the audit entries of
  fee payments, donations, payouts and transfers and enqueues a sync job after commit: nothing in
  the fees or donations code changes, and the enqueue can never fail their request), on demand
  before a report (`POST /accounts/postings/sync`), and nightly. Each event posts in its own
  transaction under the institute's posting lock; a refusal is recorded as HELD and never stops
  the others.
- **Waiting:** `count(source events since the books' start) − count(posted or skipped)`; every
  report and the overview say how many are waiting and why (held reasons), with "post now".
- Tests: idempotent posting (twice, concurrently), replays, voids and reversals, held and released
  (lock date moved, money moved in), the waiting count, mappings, roles; the fees and donations
  e2e suites unchanged and green.

**As built (departures from this plan):** the read interface is one `list({ since, fromDay,
timezone, ids? })` per module (events written or voided since a cursor, or those sources' events
for the held ones) instead of `count` / `list` / `get`; the void keys are `<source>-void:<id>`
(`fee-payment-void:…`); SKIPPED is BEFORE_START or VOIDED (an event voided before it was posted:
neither it nor its void enters the books; a transfer inside one books fund cannot happen, the
link being one to one); HELD adds ERROR; "waiting" is the events since the cursor without a row,
the held ones counted apart; a donation fund links at its first posting to an open books fund of
the same name and restriction (or a new one). Review round 1 (AC-33…AC-38): voids of money from
before the start are listed by their own day and posted; held ones are tried apart after the new
ones; the nightly run sweeps a week behind the cursor; the run before a report is a guard before
its transaction; online payments map by channel with the gateway's charge as an expense; HELD
adds CASH_LOW. Review round 2 (AC-39…AC-41): the read interface became `page({ since, fromDay,
timezone, after, limit })` (by time, stream and row id) and `list({ ids, timezone })`; the
charge comes through `FeeOnlineHooks.chargesOf`; an event's two vouchers are written together
(`writeVouchers`); held events are tried again only nightly, on "Post now" (a guard before its
transaction, as no one) and after a hand-made change; CASH_LOW became BOOK_LOW and RESTRICTED was
added; the waiting count stops at 1 000. Its verification: held ones are tried least recently
tried first (a failed try stamps the row), two vouchers of one type written together are each
numbered in turn, and the RESTRICTED text no longer promises a fix (a way for the owner to dismiss
such an event is open). Docs: [accounts.md](../accounts.md) → Posting, AC-18…AC-26, AC-33…AC-41.

## Not in this item

Balance sheet, fixed assets and depreciation, year closing, loans and shop credit (the matrix's
"later"); a view-only accountant (roles only today); budget; bank reconciliation; payroll's posting
(item 4 pays salaries through these books: a payroll payout will post as a PAYMENT voucher the
same way 3b posts fees).
