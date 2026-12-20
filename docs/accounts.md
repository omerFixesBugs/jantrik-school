# Accounts: the books (build program item 3)

The institute's own books of account: a chart of accounts, funds, receipt, payment, contra and
journal vouchers, the opening balances, and the reports a madrasa's committee asks for (cash
book, day book, ledger, trial balance, income and expense, fund statement). Module `ACCOUNTS`
(unpriced for now, AC-2). Plan: [plans/accounts.md](plans/accounts.md); decisions AC-1… in
[decisions-pending.md](decisions-pending.md) → Build program item 3 (decided alone, for the owner
to confirm). Database: [database.md](database.md) → The books.

Item 3a is the books themselves, entered by hand. Item 3b posts the fees' and the donations'
money into them (a separate PR stacked on 3a; [Posting](#posting-from-fees-and-donations-3b)).
Phase 2 item 7c adds the balance sheet and the cash flow statement, read from the same books
([below](#the-balance-sheet-and-cash-flow-phase-2-item-7c)).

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

Every institute gets the default chart (11 groups, 26 accounts with 3b's gateway charges 5205
and 4c's salaries payable 2002 and salary deductions 4302, the General fund) when it is
provisioned, and an institute made before item 3 when its books are started
(`copyDefaultChart`, `packages/db/src/reference-data/accounts-chart.ts`, AC-1). The copies are
the institute's own rows: renamed, extended, deactivated. Two accounts belong to the books
themselves and are used only by their own vouchers: **3001 opening balance** (the opening
journal) and **3101 fund transfers** (transfers between funds). A used account is deactivated,
never deleted; an unused one of the institute's own is deleted; a default account (one with a
system key) is never deleted, and the two above are never deactivated. An asset, liability or
equity account (cash, bank, advances, payables, …) closes only when its balance is 0 (422
`ACCOUNT_NOT_EMPTY`, with the balance; the database too); an income or expense account closes with
its balance (AC-29). An account without a book (but 3001 and 3101) may carry a **cash flow class**
(phase 2 item 7c: operating, investing, financing, or the default for its kind and group); set by
OWNER/ADMIN in the chart.

Two admins never undo each other's edit of an account (review of #170): the chart lists each
account's `updatedAt`, and `PATCH chart/:id` sends it back with only the fields changed (a UTC
instant, `…Z`; a missing or malformed one is a 400). The account is locked first (`FOR NO KEY
UPDATE`, so a voucher line's foreign key check still passes), then compared: a change made
meanwhile answers 409 `STALE`. Only the fields that differ are written and audited, and
`updated_at` moves on with each write. The setup page sends only what changed, from the copy the
rename form opened on; on `STALE` the form keeps what was typed and offers a reload, and a row's
switch (close, overdraft) refreshes the chart. The "Cash flow" choice (phase 2 item 7c) goes
through the same check: it sends only `cashFlowClass` with the row's `updatedAt`, one write per
row at a time; on `STALE` the row says the choice was not saved and offers Reload, never a silent
overwrite. Groups and funds are edited as before (no version check yet); the books' settings take
it for the financial year's start month ([below](#the-balance-sheet-and-cash-flow-phase-2-item-7c)).

## Funds

Every line of every voucher names a fund. The **General fund** always exists, stays open and is
never restricted. A fund may be **restricted** (zakat, lillah): nothing is transferred out of it
to another fund; a restriction is never lifted. A fund closes only when its money is 0. A
restricted fund **pays salaries** only when setup says so (`pays_salaries`, OWNER/ADMIN, audited;
off by default, so zakat stays safe; 4c): an unrestricted fund always may.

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

**CSV negatives are numbers** (the owner, 20 Dec 2026, in every report's CSV, not only these):
the one cell writer, `csvCell` (`packages/shared/src/csv.ts`, through `toCsv`), writes a cell that
is exactly an ASCII number (`^-?\d+(\.\d+)?$`, e.g. `-120.00`, `-5`) as is, so a spreadsheet adds
it up; every other cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return still gets
a leading `'` (`-1+1`, `-cmd`, `-1e5`, `- 5` stay text). Before, a negative such as a ledger's
credit balance or a deficit was written as text (`'-120.00`), which SUM skipped. The institute
export (docs/exit.md) has its own writer with the same rule already.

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
- **Balance sheet** (`…/balance-sheet?asOf[&fundId]`) and **cash flow** (`…/cash-flow?from&to[&fundId]`),
  phase 2 item 7c: [below](#the-balance-sheet-and-cash-flow-phase-2-item-7c).

## The balance sheet and cash flow (phase 2 item 7c)

Two more reports of the same books (decisions P2-7c.1…6 in
[plans/phase2.md](plans/phase2.md) → Item 7c; a Tier C draft, the owner merges). Read only: no
voucher, posting, fund rule or other report changes. The arithmetic is pure, in
`packages/shared/src/accounts-statements.ts` (`balanceSheet`, `cashFlow`, `cashFlowRows`,
`defaultCashFlowClass`, `cashFlowClassAllowed`); the API
(`apps/api/src/accounts/accounts-statements.service.ts`) only sums lines in SQL, each report's
sums in one statement (one moment of the books under READ COMMITTED: a voucher committing while a
report reads is either wholly in it or not), and hands the sums to it. Both run the short posting first (the posting banner), both 409 `NOT_STARTED` before
the books start; a day after today is 422 `FUTURE_DATE`, a day before the start 422
`BEFORE_START` (with `booksStartDate`), an unknown fund 404, a bad date or more than 366 days 400.

- **Balance sheet** (`GET /accounts/reports/balance-sheet?asOf[&fundId]`, `/csv`;
  `/accounts/reports/balance-sheet?asOf&fund`): each account's balance on live vouchers to the
  day, the opening journal included. **Assets** (ASSET, debit less credit) by group, the groups
  holding a cash or bank account first, then any cash or bank account with no group ("Other cash
  and bank"); **liabilities** (LIABILITY, credit less debit); **funds**
  (EQUITY: opening balances, fund transfers, any other); then the **surplus (deficit)** by
  financial year (the owner's decisions of 20 Dec 2026), two lines that add up to the income less
  expense from the books' start (no year-end closing: nothing is carried into a fund):
  - "Surplus (deficit) of earlier financial years": from the books' start to the day before the
    financial year holding `asOf` began; left out when zero in total and in every fund (the books
    started in the year), as other zero lines are;
  - "Surplus (deficit) of financial year 2026–27": from that year's start, or the books' start if
    later (`yearFrom`), to `asOf`; always shown, with its period and a link "Income and expense by
    period" (that report opens on its own period).

  The year starts on the 1st of the books' **financial year start month**
  (`accounts_settings.financial_year_start_month`, 1–12, **July** by default:
  July–June); `financialYearOf(day, startMonth)` (`packages/shared/src/financial-year.ts`) gives
  its start, end and label ("2026–27", the end year in two digits; start month 1 is the calendar
  year, "2026"), and `financialYearSplit` the two periods. The label shows through
  `formatFinancialYear` (Bangla digits in bn) on screen, in print and in the CSV. The API's one
  statement of sums groups each account apart for the days before the year began (`earlier`);
  `balanceSheet` counts that part of the income and expense accounts as the earlier surplus. The
  answer keeps `surplusByFund`/`surplusPaisa` (their sum) and adds `financialYear`, `yearFrom`,
  `earlierSurplus…` and `yearSurplus…`. The **start month** is set in setup ("The books' dates",
  OWNER/ADMIN): `PATCH /accounts/setup` with `financialYearStartMonth` (1–12, else 400). Every
  settings write, the start and the lock date included, carries the settings' `updatedAt` (else
  400; review round 2 of #170): #175's version check, the row always locked first and then read,
  409 `STALE` from an older copy, only the changed fields written and audited as
  `accounts_settings`, `updated_at` moving on with each write. The setup page's start month and
  the lock date's Save and Remove send it, one settings write at a time, and say "not saved,
  Reload" on 409 STALE. (The books' first start is `POST setup/start`, with no row to compare.) "Liabilities, funds and surplus" equals the assets, in total and in each fund: a
  column per fund (only the funds with a figure) and the total for all funds, one column for one
  fund. Odd balances stay where the kind puts them, negative and marked ("credit balance" on an
  asset such as an overdrawn bank, "debit balance" on a liability); an account with no group sits
  under "Other assets" ("Other liabilities", "Other funds"); zero lines are left out. If the two
  sides ever differ the report shows the difference in red and the API logs an error: never a
  balancing figure.

- **Cash flow** (`GET /accounts/reports/cash-flow?from&to[&fundId]`, `/csv`;
  `/accounts/reports/cash-flow?from&to&fund`), the **direct** method by counter-account: opening
  money (the cash and bank books before `from`, or the opening journal when `from` is the start),
  each book's opening and closing; then, in every live voucher of the period that has a cash or
  bank line (not the opening journal), each line on another account, its sign reversed, is money
  in or out for that account, so a voucher's flows add up to its change in cash. A contra (cash to
  bank) is no flow. Fund transfers' account (3101) is "transfers between funds": zero in total,
  shown in one fund's view. Flows by class (operating, investing, financing), each by account,
  with each class's net; then the net change and the closing money. Opening + flows + transfers =
  closing, in total and in each fund; a difference would show in red.
- **Classification** (`accounts.cash_flow_class`, NULL = the default): INCOME and EXPENSE
  operating; the default chart's ADVANCES and PAYABLES groups (staff advances, payables, salaries
  payable) operating; any other ASSET without a book investing (furniture, land, a fixed
  deposit); any other LIABILITY (a loan) and EQUITY financing. `PATCH /accounts/chart/:id` takes
  `cashFlowClass` (a class, or null for the default; OWNER/ADMIN, audited as `account`); a book
  account or 3001/3101 is refused (422 `CASH_FLOW_CLASS`; the database too). A non-operating line
  classified by default is marked in the report (and its CSV note) with a link to the chart, so a
  wrong default shows.
- **Format**: Bangla digits, dates and taka through the shared formatters; A4 print with the
  income and expense report's signature lines. CSV (`balance-sheet-<asOf>.csv`,
  `cash-flow-<from>-<to>.csv`): BOM, code and account, a column per fund (balance sheet, all
  funds), the total, a note (odd balance, by default). The cash flow's lines in "In" and "Out"
  columns, both positive (the direct method's layout), the totals, books and net in "Net". Taka
  with two decimals (`takaText`); a negative with a minus, `-120.00`, a plain number (above:
  CSV negatives are numbers; round 1 wrote it in brackets, `(120.00)`, replaced by the owner's
  decision of 20 Dec 2026).
- **Cost**: one statement of indexed sums per report (the cash flow's in three parts joined by
  `UNION ALL`), then the chart and names, sequential in one transaction. On a scratch database
  with 5,000 vouchers (about 10,000 lines) the balance sheet's sum took about 17 ms and the cash
  flow's three parts about 80 ms in all.

## Posting from fees and donations (3b)

The fees' and the donations' money enters the books by itself. Their write paths are unchanged:
the books read their money events (`FeeMoneyEvents`, `apps/api/src/fees/fee-money-events.ts`;
`DonationMoneyEvents`, `apps/api/src/donations/donation-money-events.ts`, read only, in the
books' transaction, a page at a time) and write vouchers of their own. An online payment's
gateway amounts come from the payments module (`FeeOnlineHooks.chargesOf`, read only): the fees
module reads none of its tables. A posting never blocks a fee payment or a donation: it runs
after their commit, in other transactions.

**Events** (each with a source key, `fee-payment:<id>`, `donation-void:<id>`, …):

| Event                                 | Voucher, dated                         | Lines                                                                                               |
| ------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Fee payment                           | receipt, its recorded day              | Dr the method's money account; Cr each fee head's income (principal) and late fines, in their funds |
| Its gateway charge (online)           | payment, the same day                  | Dr gateway charges 5205, Cr the gateway's money account, in the fund that got most of the money     |
| Donation                              | receipt, its received day              | Dr the method's money account, Cr the fund's income account, in the fund's books fund               |
| Payment from a donation fund          | payment, its paid day                  | Dr the fund's payout account, Cr cash, in the fund's books fund                                     |
| Transfer between funds                | fund-transfer journal, its day         | cash of one books fund to cash of the other, through the fund transfers account                     |
| A void of any of them                 | the reversal, dated **the void's day** | the posted voucher's lines with every side swapped; a receipt turns payment and back                |
| A void of money from before the start | a reversal, dated the void's day       | the voucher the original would get from today's maps, every side swapped (AC-33)                    |

- **Once, by the source key.** `accounts_postings` has one row per event (unique per institute):
  POSTED with its voucher (the voucher carries the same `source_key`), SKIPPED (VOIDED: voided
  before it was posted, so neither it nor its void enters the books; BEFORE_START: its day is
  before the books' start, also a held one after the start moved past it), or HELD with a reason.
  POSTED and SKIPPED never change. One posting at a time per institute (an advisory lock in each
  posting's transaction); two runs may overlap, and the source key makes that harmless. An
  event's two vouchers (an online payment and its charge, or their reversals) are written
  together: every fund and account lock of both is taken before either's counter, then each one's
  counter and row in type order (`AccountsService.writeVouchers`, AC-40), so a hand-made voucher
  never deadlocks with a posting.
- **Held, never lost:** LOCKED (its day is on or before the lock date; the owner can move the lock
  back), FUND_BALANCE_LOW (the books fund would go below zero on some day, e.g. a payment from a
  donation fund whose money in the books is lower), BOOK_LOW (a cash or bank account would go
  below zero on some day, unless a bank account is allowed an overdraft, 3a's AC-27),
  RESTRICTED (money would leave a restricted fund, below), MAPPING (the account or fund is closed
  or does not fit), ERROR (anything else; logged once each time it comes to be held). A held event
  never stops the others. Held events are tried again **only** by the nightly run, by "Post now"
  and by the run queued after a person's hand-made change to the books (a voucher or its void,
  the opening, a fund transfer, a map, the settings such as the lock date, an account or a fund),
  never after an ordinary fee payment or donation nor before a report (AC-39); they are tried
  after the new events, least recently tried first (a failed try puts an event at the back, so one
  held for good never takes the turn of one that can post now), and never make a run "incomplete",
  so a job never queues itself again for them (AC-35).
- **When:** after a fee payment's or a donation's commit (the audit record's observer queues a
  run, `accounts-posting`, a few seconds later; only for an institute with ACCOUNTS on; the
  after-commit callback starts the queueing and returns at once, so the payment's answer never
  waits for it, and a failure there is logged and never reaches the payment); after a person's
  hand-made change to the books (a run that also tries the held ones, AC-39); before every report
  and the overview (a short run of at most 100 new events and 3 s, in a guard before the report's
  own transaction, as no one: the report then never waits more than 5 s and never fails for it,
  AC-37); on demand ("Post now", `POST /accounts/postings/sync`: the run in a guard before the
  request's transaction, as no one, then the status in it); nightly at 02:30 Asia/Dhaka for every
  institute with ACCOUNTS on and its books started. The nightly run and "Post now" also read a
  week behind the cursor: an event whose transaction committed after a run had passed its time is
  still posted, and the status counts it as waiting meanwhile (AC-36). Nothing posts before the
  books are started.
- **A page at a time:** each source is read by (time, stream, row id), 500 rows a query, so a long
  wait is never read whole; a run takes the oldest events up to its limit and moves the cursor up
  to the first event it left (never past 5 minutes before now); the status counts the waiting
  events up to 1 000 (the banner then says "more than 1 000", AC-41).
- **Before the books' start:** money from before it is in the opening balances, never posted
  again. Its void after the start takes the money out after it: posted on the void's day as the
  reversal of the voucher today's maps would give the original (no voucher to point at), and
  listed for 30 days under the banner ("voids of money from before the books' start"). A transfer
  into a restricted fund from before the start, voided after it, is held (RESTRICTED, a reason of
  its own since review round 2), as is a transfer out of a donation fund restricted after the
  transfer was made: neither ever posts, and the event stays listed; for the books to show it, the
  amount is entered by hand as the committee decides (a way for the owner to dismiss such an event
  is open, AC-33). Nothing leaves a restricted fund except the mirror of a posted transfer
  (AC-33); the banner says so, with no link to the maps.
- **The books' start freezes once the first posting exists** (a posted voucher is live, and the
  start moves only while nothing is live). Moving it before that clears the posting's cursor.
- **The report says when money waits:** the banner above the overview and every report (and on
  paper) counts the events not in the books yet and lists the held ones with the reason; OWNER and
  ADMIN get a link to the maps when one is held for its mapping. Each report's answer carries that
  status as of the report (`posting`), so the banner and its print match the report.
- **A posted voucher is never voided in the books** (409 `POSTED`): the source's void posts
  the reversal, which the database holds to be the exact mirror of the posted voucher, once
  (AC-31). A closed (locked) day never changes: the reversal is dated the void's day.

**Where the money goes** (`accounts_posting_maps`, OWNER/ADMIN in setup; defaults until set):

- Each payment method's money account: cash (and "other") → cash 1001; bKash, Nagad, Rocket →
  mobile money 1201; card, other online, bank → bank 1101. A fee paid **online through the
  gateway** (SSLCommerz) follows the `GATEWAY` map whatever its instrument (bank 1101 by default:
  the gateway settles to the bank, not to the institute's bKash number); its gateway charge
  (validated amount less store amount, as the online payments report counts it) is a payment of
  its own to gateway charges 5205 (other expenses 5901 for books started before 3b), so the bank
  is not overstated; a void reverses both (AC-34).
- Each fee head: fee income 4001 in the General fund; late fines: 4002 in the General fund.
- Each donation fund: an income account by its kind (zakat 4102, lillah 4103, others 4101), a
  payout account (help paid out 5401) and **its own books fund**, linked once and never changed.
  At its first posting it links to an open books fund of the same name and restriction that no
  other map uses (never the General fund), or a new books fund of its name is made. A
  restricted donation fund's money stays in a restricted books fund: at every posting, a donation
  fund restricted later restricts its books fund too (under the posting's ordered row locks,
  AC-40), and a link to the General fund holds the event (MAPPING). The owner can link one before its first posting, never to the General fund
  (422 `MAP_GENERAL`). A books fund holds a donation fund's money or fees, never both (409
  `FUND_MIXED` for a fee head or fines map onto a linked fund, and back).
- Payments from donation funds and transfers between them use the cash method's account (the
  donations module records no method for them).
- A change applies to money posted from then on; a posted voucher never changes.

## Posting from payroll (4c)

Payroll's money enters the books through the same posting, unchanged: the books read payroll's
money events (`PayrollMoneyEvents`, `apps/api/src/payroll/payroll-money-events.ts`, read only,
in the books' transaction, a page at a time) and write vouchers of their own; payroll reads no
table of the books and the books none of payroll's. A payroll write never waits for a posting
and never fails because of one (the queueing after commit is the fees' and donations').

| Event (source key)                        | Voucher, dated                         | Lines (in the fund that pays it)                                                                                                                                                                                                                            |
| ----------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payslip issued (`payroll-payslip`)        | journal, the approval day              | Dr each earning's expense account (one line an account); Cr salaries payable (the net), staff advances (advance recoveries) and salary deductions (every other deduction); no zero line; a recovery of an advance from another fund is in that fund (below) |
| Salary payout (`payroll-payout`)          | payment, its paid day                  | Dr salaries payable; Cr the method's money account (3b's method maps; a cheque is the bank's)                                                                                                                                                               |
| Advance or loan payout (`payroll-payout`) | payment, its paid day                  | Dr staff advances; Cr the method's money account                                                                                                                                                                                                            |
| Advance repaid (`payroll-repayment`)      | receipt, its paid day                  | Dr the method's money account; Cr staff advances                                                                                                                                                                                                            |
| A void of any of them (`…-void`)          | the reversal, dated **the void's day** | the posted voucher's lines with every side swapped                                                                                                                                                                                                          |

- **Per payslip, not per run (PB-9):** a payslip is voided alone, and a reversal must mirror one
  posted voucher. **Employer lines (EMPLOYER components) are not posted** (PY4 decides where they
  go; the maps' payroll section says so); a payslip with nothing to pay is never issued, so it has
  no event.
- **A recovery of an advance from another fund (PB-67, review round 1 of #84).** An advance keeps
  the fund it was given from (PB-29), so its recovery on a payslip paid from another fund is
  posted in the advance's fund: there, Dr expense and Cr staff advances with the recovered amount
  (that fund bears that part of the salary: its money paid it when the advance was given); in the
  payslip's fund, Dr expense with the rest of the gross, Cr salaries payable (the net), staff
  advances (the recoveries of advances from that fund) and salary deductions. The expense taken
  into another fund comes from the earnings' accounts in the payslip's order (the basic's first;
  a second earning's account only when the first is used up). Every fund balances (AC-3) and the
  void is the exact mirror. No restriction holds the other fund's part (its money left with the
  advance, checked then). E.g. ৳2 000 from General recovered on an ৳8 000 payslip paid from zakat:
  zakat Dr salaries ৳6 000, Cr payable ৳6 000; General Dr salaries ৳2 000, Cr staff advances
  ৳2 000.
- **Which fund pays it.** Each person has a paying fund (`payroll_employees.paying_fund_id`; none:
  the General fund), set on the employee by the OWNER or an ADMIN. A draft payslip takes it when
  computed; the preparer may choose another fund for that month only (`PUT
/payroll/payslips/:id/fund`, audited, flagged `FUND_CHOSEN` on the approval screen; computing the
  draft again keeps the choice), and it is frozen with the payslip. Its payouts are in the
  payslip's fund. An advance keeps the person's fund of the day it was given; its payout and
  repayments are in that fund. Only an open fund may be chosen, and a restricted one, or one
  holding a donation fund's money (a DONATION_FUND map points at it; review round 1 of #84,
  PB-68), only with "pays salaries" on (422 `FUND_CLOSED`, `FUND_RESTRICTED`, `FUND_DONATION`;
  the database checks the same, `PAYROLL_FUND_*`, for a person's fund, a chosen payslip fund and
  an advance's fund). An advance is refused while the person's fund cannot pay (409
  `ADVANCE_FUND_CANNOT_PAY`, with `fundId` and `because`; PB-72). Choosing the person's own fund
  on a payslip is "the person's own" (never flagged). Payroll reads the funds through
  `AccountsFundsReader` (`apps/api/src/accounts/accounts-funds-reader.ts`), never `account_funds`
  itself: every fund, each with `canPaySalaries`, so a payslip's or a person's fund always shows
  by its own name (marked when it can no longer pay).
- **Held, as 3b:** FUND_BALANCE_LOW (a payout from a fund whose money in the books is lower: it
  posts once money is moved in, e.g. a fund transfer), BOOK_LOW, LOCKED, RESTRICTED (a payslip or a
  payout in a restricted fund, or one holding a donation fund's money, whose "pays salaries" is
  off now; a repayment, money coming in, never waits for it), MAPPING (an account missing or
  closed; below), ERROR. The banner says so, with the maps' link for MAPPING.
- **A void of money from before the books' start** (3b's rule: a reversal built from today's maps;
  PB-71): its restriction follows the void's own direction: a payout's or a payslip's void (money
  or the expense coming back) is never held for it; a repayment's void (money going out for an
  advance) waits (RESTRICTED) as an advance's payout would.
- **ACCOUNTS off:** payroll works and nothing is queued or posted; switched on, the next run posts
  everything from the books' start (what is before it is skipped, BEFORE_START, as 3b).
- **Payroll's part of the opening balances (PB-69; review round 2 of #84, PB-82, PB-83).** What
  payroll recorded before the books' start is never posted, while what follows it is: a recovery
  or a repayment credits staff advances (1301), a payout debits salaries payable (2002). What was
  outstanding at the start belongs in the **opening balances**, each in its fund: `GET
/accounts/postings/opening-payroll` (OWNER/ADMIN) and the opening balances screen show it as
  Jantrik recorded it then (an entry counts when it was live at the start: not void, or voided on
  or after it, a void that posts its reversal; nothing after the start moves it), with payroll's
  account for each. Until entered, 1301 or 2002 may be off; not automatic (an automatic way is
  proposed in #84 for the owner to decide):
  - **staff advances** (a debit): every advance given before the start, an opening one (given
    before Jantrik, no payout) or one given in Jantrik (its payout before the start), less what was
    recovered before Jantrik and what Jantrik recorded before the start (a recovery on a payslip
    issued, a repayment paid, before it);
  - **salaries payable** (a credit): each payslip issued before the start, its net less its payouts
    paid before it (a payout is never before its approval);
  - **a voucher by hand** for each opening advance the opening balances cannot settle (listed
    there): one given on or after the start (a payment: Dr 1301, Cr where it was paid from; what
    was recovered before Jantrik is credited to 1301 with those months' salaries); one live at the
    start but voided after it (counted at the start; the books hold its amount less what was
    recovered before Jantrik: set the opening balances again that much lower while the start is
    not locked, or a journal crediting 1301).
- **Only payroll's money writes queue a run (PB-73):** an approval, a payslip's void, a payout or
  its void and a repayment or its void (`isPayrollMoneyWrite`); a draft's changes never do (the
  nightly run catches anything missed).

**Where payroll's money goes** (`accounts_posting_maps`, OWNER/ADMIN in setup; defaults until
set):

- Each earning component: an expense account (salaries 5001 by default).
- Salaries payable: a liability account (2002 by default). Staff advances: an asset account
  without a book (1301). Salary deductions: an income or a liability account (4302 by default;
  a liability when the deductions are owed to someone else).
- Books started before 4c have no 2002 or 4302 (their chart was copied before): setup offers
  "create 2002 …" or "create 4302 …" or a pick; until then a payslip waits (MAPPING) with that
  reason. "Create" is one request (`POST /accounts/postings/maps/payroll-account`, PB-74): the
  open account of that code when the books have one (picked), else the default's (the chart's own
  add, with its code, names and group), mapped in the same transaction; a closed account of that
  code is refused (409 `CODE_TAKEN`: reopen it in the chart, or pick another).
- A change applies to money posted from then on; a posted voucher never changes.

## API

`/accounts` (module ACCOUNTS): `GET overview`, `GET setup` (chart, groups, funds, settings,
today), `GET funds`, `GET vouchers?from&to[&type]&page&pageSize`, `GET vouchers/:id`,
`POST vouchers`, `POST fund-transfers`, `GET reports/{ledger,day-book,trial-balance,
income-expense,funds,balance-sheet,cash-flow}[/csv]` (the last two: phase 2 item 7c); OWNER/ADMIN: `POST setup/start`, `PATCH setup` (start date while
nothing is live; lock date OWNER only; 7c: the financial year's start month; every write with the
settings' `updatedAt`, else 400, 409 `STALE` from an older copy), `POST|PATCH|DELETE chart/:id` (`PATCH` with the
account's `updatedAt`, else 409 `STALE`; 7c: it takes `cashFlowClass`), `POST|PATCH|DELETE
groups/:id`, `POST|PATCH funds/:id` (4c: `paysSalaries`), `PUT opening`, `POST vouchers/:id/void`. Posting (3b):
`GET postings` (what waits, the held ones), `POST postings/sync`, `GET postings/maps`; OWNER/ADMIN
`PUT postings/maps` (one map: a method, a fee head, the fines or a donation fund; 4c: a payroll
component, salaries payable, staff advances or salary deductions), `POST
postings/maps/payroll-account` (4c, review round 1 of #84) and `GET postings/opening-payroll` (4c,
review rounds 1 and 2 of #84).

## Screens

`/accounts` (overview and quick entry), `/accounts/vouchers` (list), `/accounts/vouchers/new`
(a simple two-field form for a receipt, payment or contra; "several lines" and every journal show
each line), `/accounts/vouchers/:id` (print with signature lines, void), `/accounts/transfer`,
`/accounts/reports/…` (7c: `balance-sheet`, `cash-flow`), `/accounts/setup` (start, lock date,
7c's financial year start month with this financial year shown,
funds, chart with 7c's "Cash flow" choice on an account without a book, and in 3b the posting
maps; 4c: payroll's maps and the "pays salaries" of a restricted fund or one holding a donation
fund's money) and `/accounts/setup/opening` (4c: payroll's part, staff advances and salaries payable at the
books' start per fund, and the opening advances for a voucher by hand). The posting banner (3b) shows above the overview and every
report while money waits or is held.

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
  book and a balanced trial balance; (3b) a donation posted into the day book, the posting maps in
  setup; (7c) the balance sheet balanced for all funds and for the zakat fund, and the cash flow
  from the books' start ending at the cash and bank books' money.
- 7c: `packages/shared/src/accounts-statements.test.ts` (classes, odd balances, the difference,
  transfers in one fund's view, flags) and the property test in `accounts.test.ts` extended (the
  sheet balances and the flows add up, in total and in each fund; a contra and the opening journal
  give no flow; review round 1 of #170: three books, receipts and payments on several books in
  one or two funds, classes set at random, and the cash flow's closing on a day equal to the
  sheet's cash and bank lines that day, in total, per fund and per book);
  `packages/db/test/accounts-rls.test.ts` (the `cash_flow_class` CHECK and grant; the
  `financial_year_start_month` default, CHECK and grant);
  `apps/api/test/accounts.e2e-spec.ts` → "the balance sheet and the cash flow" (both reports'
  numbers typed for the known data set, all funds and one, the CSVs in bn and en, roles, the
  module off, not started, bad input, the classification: a loan and furniture, flags, odd bank
  balance, audit) and "… a second book, by hand" (three books, three funds, a void, a contra
  between banks; a bank with no group listed with the money; a voucher committed while the cash
  flow reads makes no difference); `apps/web/src/lib/accounts-reports.test.ts` (a report's day
  from the URL).
- 7c, the owner's decisions of 20 Dec 2026: `packages/shared/src/financial-year.test.ts`
  (`financialYearOf` at 30 June and 1 July, 29 February, start months 1 and 12, the century, a bad
  month; `financialYearSplit` with the books started in an earlier year and in the middle of one;
  the label and month names in Bangla digits); `accounts-statements.test.ts` (the split on known
  books) and the property test in `accounts.test.ts` (40 seeds, vouchers over 500 days, every
  start month on two days, each month's earlier part not zero on some day: the two parts add up
  to the old line, each the income less expense of its own days, the sheet balanced,
  in total and in each fund); `packages/shared/src/csv.test.ts` (`-120.00`, `-5` written as
  numbers; `-1+1`, `-cmd`, `=1`, `+1`, `@x`, `-1e5`, `- 5` and more still escaped);
  `apps/api/test/accounts.e2e-spec.ts` → "the surplus by financial year" (the settings' month and
  `updatedAt`, roles, bounds, 409 STALE, two at once, the audit; "Remove the lock" waiting for
  another session's uncommitted lock date, then 409 STALE; the sheet's two parts per fund,
  on the year's first day and the day before; the CSV's lines in bn and en), "CSV: a negative is a
  plain number" (the ledger's credit balance, a deficit in income and expense) and the balance
  sheet's and cash flow's CSV negatives; "two admins editing one account" → a rename and a cash
  flow class from the old copy (409 STALE, nothing lost); `apps/web/src/lib/accounts-chart.test.ts`
  (the cash flow choice's body) and `accounts-settings.test.ts` (the start month's and the lock
  date's bodies); `apps/web/e2e/accounts.spec.ts` (the 2026–27 line; January makes it the
  calendar year; a lock saved and removed). A settings PATCH without `updatedAt` is 400
  (`accounts.test.ts` schemas, "the lock date" e2e).
- 3b: `packages/shared/src/accounts-posting.test.ts` (keys, default maps, receipt and reversed
  lines); `packages/db/test/accounts-posting-rls.test.ts` (forced RLS, grants, the status checks,
  final rows, the maps' shape and fixed fund link, a posted transfer's reversal out of a restricted
  fund, the cursor cleared when the start moves); `apps/api/test/accounts-posting.e2e-spec.ts`
  (posted once by head and fine, voids reversed or skipped, maps and roles, donations' link,
  payout and transfers, held FUND_BALANCE_LOW and LOCKED then released, a report posts first,
  the after-commit queue; review round 2: a BOOK_LOW payout in a report's banner left alone by an
  ordinary job and tried after a hand-made voucher, "Post now" as no one, RESTRICTED, paging and
  the bounded waiting count, a books fund restricted under the ordered locks against a hand-made
  write, an answer never waiting for the queue; its verification: held ones tried least recently
  tried first, a transfer out of a fund restricted after it held as RESTRICTED, two vouchers of one
  type written together); `apps/api/test/accounts-posting-online.e2e-spec.ts`
  (an online payment and its charge, settled or applied from review, voided; round 2: the two
  vouchers written together against a hand-made write, the charge read through the payments
  module's hook).
- 4c: `packages/shared/src/payroll-posting.test.ts` (keys, defaults, the maps' and funds'
  schemas, a payslip's journal: balanced, no zero line, a property test);
  `packages/db/test/payroll-posting-rls.test.ts` (a person's and a payslip's fund: closed,
  restricted, another institute's, frozen once issued; payroll's maps' shapes, one each, the
  component fixed); `apps/api/test/payroll-posting.e2e-spec.ts` (a month approved and paid on
  known numbers: every voucher's lines and the trial balance typed in the test; once only; voids
  reversed; a repayment; which fund pays it, a short fund held then released; a missing payable
  account held then mapped; ACCOUNTS off, then on; the queueing down; review round 2 of #84:
  payroll's part of the opening balances on hand-computed numbers, entered so the books agree
  with payroll; a payslip from before the start voided after it; two "create 2002" at once);
  `apps/web/e2e/payroll.spec.ts` (CI: payroll's maps in setup at 390 px).
