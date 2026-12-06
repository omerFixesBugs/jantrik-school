# Payroll (build program item 4)

Staff and teacher salaries: who is on payroll and how they are paid, salary structures and
increments, a month's pay run prepared by the people who keep the accounts and approved by the
owner, numbered payslips that never change, the salary sheet, and each person's own payslips.
Module **PAYROLL** (unpriced for now). Plans: [plans/payroll.md](plans/payroll.md) (PY-1 to PY-30,
approved) and [plans/payroll-build.md](plans/payroll-build.md) (the build plan); the choices made
while building are **PB-1…** in [decisions-pending.md](decisions-pending.md) → "Build program item
4: payroll". Tables: [database.md](database.md) → Payroll.

Item 4 is three stacked draft PRs (all Tier C, money): **4a** (setup, employees, structures,
runs, payslips, the sheet, my payslips), **4b** (payouts recorded only, advances and loans, the
bank advice and the bKash/Nagad lists) and **4c** (which fund pays it: payroll posts into the books). Not in item 4: deductions
from attendance (PY-22, later) and PY4 (provident fund, tax certificates, bonus runs).

## Who does what (PY-3, PY-4, PY-5, PY-29)

| Who               | May                                                                                                                                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OWNER             | everything: setup, employees and their payout accounts, structures, runs, **approval**, **payslip voids**; payouts and their voids, advances and loans and their voids                                                                                                                                            |
| ADMIN             | setup, employees and payout accounts, structures, runs; approval only when the setting allows it (off by default), and never for a run that holds their own payslip; no payslip voids; payouts and their voids, advances and loans and their voids (never their own)                                              |
| ACCOUNTANT        | read everything; prepare runs (create, compute again, lines by hand with a reason, leave a person out, accept arrears, cancel a draft); the sheet and its CSV; record payouts (one or many), the bank advice and the bKash/Nagad lists, cash repayments of an advance; no setup, no approval, no void, no advance |
| TEACHER, STAFF    | their own issued and void payslips and their own advances and loans only (`/me/payslips`)                                                                                                                                                                                                                         |
| GUARDIAN, STUDENT | nothing (403)                                                                                                                                                                                                                                                                                                     |

**Nobody changes their own pay** (PY-5): nobody puts themselves on payroll, changes their own
record or payout account, writes their own structure, adds or removes a line on their own payslip,
leaves themselves out, accepts their own arrears, or approves a run holding their own payslip. The
API says 403 `OWN_PAY`, and a database trigger (`payroll_own_pay_check`) compares the signed
request context's user with the employee's user, so a bug in the API cannot get around it. The
exception is the OWNER (their institute): their own changes are allowed and flagged on the approval
screen (`OWN_PAYSLIP`).

## Setup (`/payroll/setup`, OWNER and ADMIN)

- **Settings:** whether admins may approve (off), rounding to the taka (half up, the default) or
  to the paisa (PY-10), and a note printed on every payslip.
- **Components** (PY-7): earnings, deductions and the employer's share, each a fixed amount or a
  percent of the basic. "Create the usual components" (safe to repeat) makes মূল বেতন / Basic
  (the system basic: always a fixed earning), বাড়ি ভাড়া / House rent (50 % of basic), চিকিৎসা ভাতা
  / Medical allowance (৳500), যাতায়াত ভাতা / Conveyance (৳300) and বকেয়া / Arrears (used by the
  run, never in a structure) (PB-2: placeholders to verify with a madrasa). Components are
  deactivated, never deleted.

## Employees and payout accounts (`/payroll/employees`)

Any staff member with a staff profile may be put on payroll (PY-2), once, with an employee code
(ASCII, upper case, unique), a designation, the joining day and, later, the leaving day, a TIN,
and how the salary is paid: cash, bank (bank, branch, account and routing number), bKash or Nagad
(the wallet number) or cheque (PY-6). Numbers are typed as people have them (Bangla digits too);
they are kept in ASCII. A change of payout account is OWNER or ADMIN only, stamped
(`account_changed_at`), audited with the numbers **masked to their last 4 digits** (old and new),
and flagged on the next run's approval screen. **The fund that pays the person** (4c): the
General fund unless another is chosen (shown when the books have an open fund other than General
that may pay salaries; a restricted fund such as zakat only when accounts setup says it pays
salaries).

## Salary structures and increments (PY-8, PB-3)

A structure is a version of a person's salary **from a month on**: the basic (always) and other
components, each an amount or a percent of the basic. Versions are never edited: a new version
from a later month is an increment; a new version for a month that already has one replaces it
for that month (the latest written wins, PB-3). A version from a month already paid is a
back-dated increment: the next monthly run proposes the arrears (below).

## Pay runs (`/payroll`, `/payroll/runs/[id]`)

- **Monthly** (one live a month: DRAFT or APPROVED): everyone employed in the month gets a draft
  payslip; someone with no structure for the month is listed, left out (`NO_STRUCTURE`).
  **Supplementary** (any number): the people chosen; it computes the structure only for someone
  with no live payslip for that month (after a void), otherwise it starts empty for lines by hand
  (PB-5). A run is for this month, next month or an earlier one.
- **The engine** (`packages/shared/src/payroll.ts`, pure, tested with properties): a percent line
  on the month's full basic; every structure line prorated by **calendar days** paid ÷ days in the
  month (a joiner or leaver mid-month, PY-11) and rounded once (PY-10); lines by hand as typed;
  deductions applied in order (structure, by hand, then 4b's recoveries) and each cut to what
  still fits, so **net pay is never below zero**: what did not fit is the shortfall, listed on the
  payslip and flagged (PY-21). The employer's share is printed apart and never in the net.
- **A draft** may be computed again at any time ("compute again" after a structure or an employee
  changed): lines by hand, accepted arrears months and people left out stay; every computed line
  is written again.
- **Lines by hand** (PY-12): an earning or a deduction with a label, an amount and always a
  reason; audited; flagged.
- **Leave out** with a reason, **put back**.
- **Arrears** (PB-4): for each of the last 12 months a person was paid, what the structure now in
  force would have paid (earnings less structure deductions, the same days) less what was paid
  (that month's structure lines and arrears already paid for it); only a positive difference is
  proposed, and the preparer adds it to the payslip with a tap (an arrears line for that month).
- **The approval screen** shows the totals, the flags (payout account changed since the last
  approved monthly run, first payslip, net moved more than 20 % from the last issued one, a new
  structure this month, lines by hand, left out, arrears due and not added, a shortfall, the
  owner's own pay changed) and why approval is not open to the person (not the owner, their own
  payslip in the run, nothing to approve).
- **Approval** (PY-4, PB-7): the run's screen carries a preview token, the SHA-256 of the
  canonical text of every payslip and line shown; approval sends it back and is refused (409
  `RUN_CHANGED`) if anything changed since. In one transaction: each draft payslip with pay is
  **numbered** `PS-YYYY-NNNNNN` from the institute's counter (gap-free, employee-code order, the
  approval day's year: PB-8) and **issued**; a payslip with nothing to pay is left out
  (`NOTHING_TO_PAY`); the run is approved. Approved payslips and their lines **never change** (a
  trigger, for every role).
- **Void** (OWNER, with a reason, PY-16): an issued payslip becomes VOID; its number stays used and
  it prints VOID. The person is paid again by a supplementary run (or an adjustment next month).
  From 4b a payslip with a live payout cannot be voided.
- **Cancel** a draft run (with a reason): kept, nothing in it is paid.

## The salary sheet and payslips

- **The salary sheet** (`/payroll/runs/[id]/sheet`): a row a person, a column a component (lines
  by hand in "other earnings" and "other deductions"), gross, deductions, net and the payslip
  number; void payslips struck through and out of the totals; A4 landscape on paper with
  signature lines, and the same as CSV (UTF-8 with BOM, ASCII digits, taka with two decimals,
  formula-safe; `salary-sheet-YYYY-MM.csv`).
- **Payslips** (`/payroll/payslips/[id]/print`, `/payroll/runs/[id]/print`): A4 portrait, one a
  page, black on white, with the institute's name as the fee receipt prints it (PB-6: no PAYSLIP
  document template, which would not be cheap), the person, the month, the days paid, how they are
  paid (the account masked to its last 4), earnings and deductions line by line, gross, deductions,
  the net, the employer's share apart, the settings' note, VOID with the reason, and signature
  lines.
- **My payslips** (`/me/payslips`, any staff role while PAYROLL is on): the person's own issued and
  void payslips, newest first, phone first, each printable. Another person's payslip, or a draft,
  is "not found" (404, never 403). No salary is ever sent by SMS (PY-25).

## Payouts, recorded only (4b: PY-18, PY-19, PY-26)

**Jantrik never sends money.** The institute pays as it always has (cash, its bank, its own bKash
or Nagad app, a cheque) and records here what it paid. Nothing in payroll calls a bank, a wallet
or a gateway, and nothing is sent by SMS.

- **The payments panel** on an approved run (`/payroll/runs/[id]`, OWNER, ADMIN and ACCOUNTANT):
  every issued payslip with its net, what is paid and what is left (unpaid, part paid, paid), the
  run's totals and the payouts recorded, newest first.
- **A payout** (one payslip): the amount (by default what is left; **partial payouts** allowed,
  never more than what is left: 422 `OVERPAID`), the method (the person's own by default: cash,
  bank, bKash, Nagad, cheque), the reference and the day paid (today or up to 31 days back:
  `PAID_ON_FUTURE`, `PAID_ON_TOO_OLD`). The reference is required for everything but cash: a
  bKash or Nagad **TrxID** (8 to 20 letters and digits, typed with spaces or hyphens and kept
  without them, upper case; one TrxID is never on two live payouts: 409 `TRXID_USED`), a bank
  transfer's or a cheque's reference (4 to 40 letters, digits, `/` and `-`). The account paid to is
  kept on the payout, masked to its last 4. A repeated request (the same request id) gives back the
  first payout; the same id with something else is 422 `IDEMPOTENCY_MISMATCH`.
- **Pay many at once** (cash, bank or cheque; never a wallet, whose TrxIDs differ person by
  person): the payslips chosen, each paid what is left on it, in one go with one reference and one
  day. Any payslip not issued or with nothing left refuses the whole batch (`NOT_ISSUED`,
  `NOTHING_LEFT`, with the payslip). A repeated batch id gives back the first batch.
- **Void a payout** (OWNER or ADMIN, with a reason): it stays listed, struck through, and stops
  counting; its TrxID may then be used again. An advance's payout is voided only with the advance
  (`ADVANCE_PAYOUT`). **A payslip with a live payout cannot be voided** (`PAYSLIP_PAID`): void the
  payouts first.
- **The bank advice** (`/payroll/runs/[id]/bank-advice`, PY-19, **verify a bank's format**): a
  letter to the institute's bank, A4 portrait, listing everyone paid by bank on the run with their
  bank, branch, account and routing numbers (in full: the institute's own letter) and what is left
  to pay; the people paid by bank with no account number are listed apart. The same as a generic
  CSV (`bank-advice-YYYY-MM.csv`: `employee_code,name,bank,branch,account_no,routing_no,amount`;
  UTF-8 with BOM, ASCII digits, taka with two decimals, formula-safe). Nothing is sent to the bank.
- **The bKash and Nagad lists** (`/payroll/runs/[id]/wallet-list?method=BKASH|NAGAD`): who is paid
  by the wallet, the wallet number and what is left, to send from the institute's own app or
  portal; the TrxIDs are then recorded one by one. CSV `bkash-list-YYYY-MM.csv`
  (`employee_code,name,wallet_no,amount`, the wallet number as `01…`).
- **The payout list** (`/payroll/payouts`, PY-26: apart from the fee closing): salary and advance
  payouts between two days (at most a year), with totals by method and by who recorded them; void
  ones struck through and out of the totals.

## Advances and loans (4b: PY-20)

- **Given** by the OWNER or an ADMIN (never to themselves: `OWN_PAY`) at `/payroll/advances`: an
  **advance** (recovered whole from the next pay: the instalment is the amount) or a **loan**
  (interest-free, a fixed monthly instalment), the first month recovered
  (never before the month it is given: `FIRST_MONTH_EARLY`), the day given and a reason. Numbered
  `ADV-YYYY-NNNN` (gap-free, the year of the day it is recorded). The money given is recorded as
  its payout (the method, reference and day as for a salary payout).
- **An opening balance** (PY-20, at go-live): an advance or loan given before Jantrik, with what
  was already recovered; no payout is recorded for it.
- **Recovery from pay:** a monthly draft run puts an **advance recovery** line (অগ্রিম কর্তন) on
  the person's payslip for each live advance from its first month, oldest first: the instalment,
  never more than what is left, and like every deduction cut to what fits under the net (PY-21:
  what does not fit is the shortfall, listed and flagged, and is recovered later). The line counts
  once the payslip is issued; a voided payslip gives its recovery back. If an advance changed
  between computing and approving (repaid, voided), approval is refused (409 `RECOVERY_CHANGED`):
  compute the draft again.
- **Repaid in cash** (OWNER, ADMIN or ACCOUNTANT; cash, bank, bKash or Nagad, the same reference
  and day rules), never more than what is left (`REPAYMENT_TOO_MUCH`). A repayment is voided by the
  OWNER or an ADMIN with a reason.
- **SETTLED** by itself when everything is recovered, and back to ACTIVE if a recovery or repayment
  is voided. **Void** an advance (OWNER or ADMIN, a reason) only when nothing was recovered or
  repaid (`ADVANCE_RECOVERED`); its payout is voided with it.
- **The person** sees their own advances and loans and what is left on My payslips.

## Which fund pays it: payroll in the books (4c; PY-26 and PY-27 superseded)

With ACCOUNTS on and the books started, payroll's money posts into the books by itself, through
the books' own posting ([accounts.md](accounts.md) → Posting from payroll): each issued payslip
is a journal on its approval day (each earning to its expense account; the net owed to salaries
payable, the advance recoveries to staff advances, every other deduction to salary deductions),
each payout a payment and each repayment a receipt on its paid day, each void its reversal on the
void's day. Nothing changes in payroll's own screens or writes: a payroll write never waits for or
fails because of the books, and with ACCOUNTS off nothing posts (switched on, the books catch up).

- **The fund:** a person's paying fund (General by default, on the employee); a draft payslip may
  be paid from another fund for that month only (the run screen, audited, flagged "paid from a
  fund chosen for this month" for the approver); an issued payslip shows the fund it was paid
  from. An advance stays in the fund of the person on the day it was given.
- **A restricted fund** (zakat, lillah) pays salaries only when the owner or an admin turns on
  "pays salaries" for it in accounts setup; otherwise it is refused (`FUND_RESTRICTED`) and not
  offered. Turned off later, what is still to post from that fund waits (RESTRICTED) in the
  books' banner.
- **A fund short of money** in the books: the payout waits (FUND_BALANCE_LOW) until money is
  moved in; the payout itself is recorded as usual (Jantrik never sends money).
- This supersedes PY-26's "a combined cash book belongs to a later accounts module" (the books'
  cash book now has payroll's money; the payout list stays apart from the fee closing) and PY-27's
  "no automatic link" (a madrasa's salaries from a donation fund are posted from that fund in the
  books when it pays salaries).

## Privacy

- Every payroll response is `Cache-Control: no-store`; the screens keep nothing on the device.
- Payroll tables are read only by `apps/api/src/payroll` (a code scan,
  `payroll-scan.spec.ts`); nothing there imports an HTTP client, the payments module, a gateway
  or SMS: nothing is sent anywhere.
- Account and wallet numbers in audit rows are masked to their last 4 digits; payslips snapshot
  only the masked account.
- Names on payslips come from staff profiles, never from `users`.

## The database's rules (`20261207100100_payroll`)

Forced RLS on every table; column-level grants (no DELETE on anything but draft payslips and
their lines); CHECKs on codes, payout shapes, wallet, routing and TIN numbers, the net (gross less
deductions), numbers only on issued or void payslips, reasons on lines by hand and exclusions;
triggers for own pay, frozen structures (lines only in the version's own transaction), one basic a
structure, frozen runs and payslips, a void only from ISSUED and touching only the void's fields,
payslips inserted or deleted only in a draft run, and numbers taken from the counter in the same
transaction; deferred checks that an approved run has every payslip numbered and that the counter
moved exactly as many numbers as it handed out. Tested as `jantrik_app` in
`packages/db/test/payroll-rls.test.ts` (concurrency and rollbacks included).

## The database's rules for payouts and advances (`20261207100300_payroll_payouts`)

Forced RLS on `payroll_payouts`, `payroll_advances` and `payroll_advance_repayments`; grants of
SELECT and INSERT, and UPDATE only on the status and void columns (no DELETE). CHECKs: a payout is
for exactly one payslip or one advance; amounts above zero; a reference on everything but cash
(`^[A-Z0-9][A-Z0-9/-]{3,39}$`); a void has its time, who and a reason; an advance's instalment is
its amount; an opening balance's recovered part is below the amount; a recovery line has its
advance and only a recovery line has one. A unique index: one live bKash or Nagad TrxID an
institute. Triggers: own pay on every insert; a payout only on an ISSUED payslip of the same
person or an ACTIVE advance that is not an opening balance; payouts, advances and repayments change
only by a void (an advance also between ACTIVE and SETTLED); advance numbers from the counter in
the same transaction; a paid payslip is never voided (`PAYROLL_PAYSLIP_PAID`). Deferred checks, at
commit, with the payslip or advance row locked `FOR NO KEY UPDATE` (so two payouts at once queue
rather than both fitting): the live payouts on a payslip never exceed its net; an advance's
recoveries, repayments and opening part never exceed the amount, SETTLED exactly when all of it is
recovered, a void only with nothing recovered; the counter moved exactly as many advance numbers as
it handed out. Tested as `jantrik_app` in `packages/db/test/payroll-payouts-rls.test.ts`
(concurrent payouts included).
