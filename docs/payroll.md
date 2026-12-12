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
| ADMIN             | setup, employees and payout accounts, structures, runs; approval only when the owner allows it (off by default; only the owner turns it on or off), never for a run holding their own payslip; no payslip voids; payouts and their voids, advances and loans and their voids (never their own)                    |
| ACCOUNTANT        | read everything; prepare runs (create, compute again, lines by hand with a reason, leave a person out, accept arrears, cancel a draft); the sheet and its CSV; record payouts (one or many), the bank advice and the bKash/Nagad lists, cash repayments of an advance; no setup, no approval, no void, no advance |
| TEACHER, STAFF    | their own issued and void payslips and their own advances and loans only (`/me/payslips`)                                                                                                                                                                                                                         |
| GUARDIAN, STUDENT | nothing (403)                                                                                                                                                                                                                                                                                                     |

**Nobody changes their own pay** (PY-5): nobody puts themselves on payroll, changes their own
record or payout account, writes their own structure, adds or removes a line on their own payslip,
leaves themselves out or puts themselves back, accepts their own arrears, names themselves in a
supplementary run, or approves a run holding their own payslip. The API says 403 `OWN_PAY` to each.
The database (`payroll_own_pay_check`, comparing the signed request context's user with the
employee's user) refuses most of them on its own, so a bug in the API cannot get around them:
one's own employee record and payout account, one's own structure, a line by hand added to one's
own payslip or a deduction by hand removed from it, leaving oneself out or putting oneself back
for a person's reason (the engine's `NO_STRUCTURE`, `PAID_ALREADY` and `NOTHING_TO_PAY` move as
the draft is computed), and approving a run that holds one's own payslip. Two are the API's alone
(PB-40), because the engine writes those rows itself each time anyone computes a draft: accepting
one's own arrears (an arrears line) and a supplementary run naming oneself (a payslip). The
exception is the OWNER (their institute): their own changes are allowed and flagged on the
approval screen (`OWN_PAYSLIP`).

## Setup (`/payroll/setup`, OWNER and ADMIN)

- **Settings:** whether admins may approve (off; only the owner turns it on or off, PB-38: the
  API and a trigger), rounding to the taka (half up, the default) or to the paisa (PY-10), and a
  note printed on every payslip.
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
that may pay salaries, or the person's fund is another; a restricted fund such as zakat, or one
holding a donation fund's money, only when accounts setup says it pays salaries; a person's fund
that can no longer pay shows as itself, marked "closed" or "no longer pays salaries").

## Salary structures and increments (PY-8, PB-3)

A structure is a version of a person's salary **from a month on**: the basic (always) and other
components, each an amount or a percent of the basic. Versions are never edited: a new version
from a later month is an increment; a new version for a month that already has one replaces it
for that month (the latest written wins, PB-3). A version from a month already paid is a
back-dated increment: the next monthly run proposes the arrears (below).

## Pay runs (`/payroll`, `/payroll/runs/[id]`)

- **Monthly** (one live a month: DRAFT or APPROVED): everyone employed in the month gets a draft
  payslip; someone with no structure for the month is listed, left out (`NO_STRUCTURE`), and so
  is someone whose month another run paid (`PAID_ALREADY`).
  **Supplementary** (any number): the people chosen (never the preparer, unless the owner); it
  computes the structure only for someone whose structure pay for that month no other run issued
  (never, or voided), otherwise it starts empty for lines by hand (PB-5, PB-36). A run is for this
  month, next month or an earlier one.
- **A month is paid once** (PB-36, PB-37): a person's structure pay for a month is on one live
  (issued) payslip only, and a month's arrears on one live arrears line only, whatever the runs; a
  void frees them. The engine leaves them out of every other draft, approval computes the draft
  again (below), and the database refuses a second one at commit.
- **The engine** (`packages/shared/src/payroll.ts`, pure, tested with properties): a percent line
  on the month's full basic; every structure line prorated by **calendar days** paid ÷ days in the
  month (a joiner or leaver mid-month, PY-11) and rounded once (PY-10); lines by hand as typed;
  deductions applied in order (structure, by hand, then 4b's recoveries) and each cut to what
  still fits, so **net pay is never below zero**: what did not fit is the shortfall, listed on the
  payslip and flagged (PY-21). The employer's share is printed apart and never in the net. A
  payslip above ৳2 crore gross, employer's share or shortfall, or a line above ৳1 crore, is
  refused (422 `AMOUNT_TOO_LARGE`, PB-42, PB-65).
- **A draft** may be computed again at any time ("compute again" after a structure or an employee
  changed): lines by hand, accepted arrears months and people left out (for a person's reason)
  stay; every computed line is written again. A line by hand keeps its row: only a deduction's
  amount moves as the cap moves (PB-41).
- **Lines by hand** (PY-12): an earning or a deduction with a label, an amount and always a
  reason; audited; flagged.
- **Leave out** with a reason, **put back**. A typed reason is never one of the engine's
  (`NO_STRUCTURE`, `PAID_ALREADY`, `NOTHING_TO_PAY`: 422 `RESERVED_REASON`, PB-64).
- **Arrears** (PB-4): for each of the last 12 months a person was paid, what the structure now in
  force would have paid (earnings less structure deductions, the same days) less what was paid
  (that month's structure lines); only a positive difference is proposed, and the preparer adds
  it to the payslip with a tap (an arrears line for that month). A month's arrears are paid once:
  once issued, that month is not proposed again, and a later correction of it is a line by hand
  (PB-37).
- **The approval screen** shows the totals, the flags (payout account changed since the last
  approved monthly run, or before the first one since the person was put on payroll; first
  payslip; net moved more than 20 % from the last issued one; the payslip's structure starts this
  month; lines by hand; left out; arrears due and not added; a shortfall; the owner's own pay
  changed: PB-43) and why approval is not open to the person (not the owner, their own
  payslip in the run, nothing to approve).
- **Approval** (PY-4, PB-7, PB-35): the run's screen carries a preview token, the SHA-256 of the
  canonical text of every payslip and line shown, where each person's pay goes (the method and
  the masked account), each arrears line's month and the flags (PB-39). Approvals in an institute
  go one at a time; each computes the draft again from today's inputs and is refused (409
  `RUN_CHANGED`) unless it is still what the approver saw: a line or a person left out, a
  structure corrected, a new employee, a leaving day, a payout account, or a month or its arrears
  issued by another run meanwhile. Nothing is kept from a refused approval: the screen computes
  the run again and shows it, and the approver checks it and approves again. In one transaction: each draft payslip with pay is
  **numbered** `PS-YYYY-NNNNNN` from the institute's counter (gap-free, employee-code order, the
  approval day's year: PB-8) and **issued**; a payslip with nothing to pay is left out
  (`NOTHING_TO_PAY`); the run is approved. Approved payslips and their lines **never change** (a
  trigger, for every role). The database checks at commit that the approver is an active owner (or
  an active admin when allowed), that a payslip is issued only in an approved run, and that each
  month and each month's arrears is paid once. Approving 300 people took about 2.6 s on a
  developer's machine (an API test holds it under half the request's 15 s).
- **Void** (OWNER, with a reason, PY-16): an issued payslip becomes VOID; its number stays used and
  it prints VOID. The person is paid again by a supplementary run (or an adjustment next month).
  A payslip whose month's arrears a later payslip paid is voided only after that one (409
  `ARREARS_PAID_LATER`, naming it): paid again at the new structure, the month would pay its
  arrears twice; the database refuses the month's pay again while they stand (PB-63). Voiding the
  arrears payslip also gives back the other arrears months it paid (and, from 4b, its advance
  recoveries); a supplementary re-issue carries neither: they come back in the next monthly run
  (arrears within its 12-month lookback), or by hand. A void waits for an approval in flight (one
  at a time, PB-76). From 4b a payslip with a live payout cannot be voided.
- **Cancel** a draft run (with a reason): kept, nothing in it is paid.

## The salary sheet and payslips

- **The salary sheet** (`/payroll/runs/[id]/sheet`): a row a person, a column a component (lines
  by hand in "other earnings" and "other deductions"), gross, deductions, net and the payslip
  number; void payslips struck through and out of the totals; A4 landscape on paper with
  signature lines, and the same as CSV (UTF-8 with BOM, ASCII digits, taka with two decimals,
  formula-safe; `salary-sheet-YYYY-MM.csv`; the status in the CSV's language: PB-66).
- **Payslips** (`/payroll/payslips/[id]/print`, `/payroll/runs/[id]/print`): A4 portrait, one a
  page, black on white, with the institute's name as the fee receipt prints it (PB-6: no PAYSLIP
  document template, which would not be cheap), the person, the month, the days paid, how they are
  paid (the account masked to its last 4), earnings and deductions line by line (a deduction the
  pay did not cover shows what was due and what was not deducted), gross, deductions, the net,
  what was not deducted this month (the shortfall, PB-45), the employer's share apart, the
  settings' note, VOID with the reason, and signature lines. The designation is in the screen's
  language (English where there is one), on the sheet and its CSV too.
- **My payslips** (`/me/payslips`, any staff role while PAYROLL is on): the person's own issued and
  void payslips, newest first, phone first, each printable. Another person's payslip, or a draft,
  is "not found" (404, never 403). No salary is ever sent by SMS (PY-25).

## Payouts, recorded only (4b: PY-18, PY-19, PY-26)

**Jantrik never sends money.** The institute pays as it always has (cash, its bank, its own bKash
or Nagad app, a cheque) and records here what it paid. Nothing in payroll calls a bank, a wallet
or a gateway, and nothing is sent by SMS.

- **The payments panel** on an approved run (`/payroll/runs/[id]`, OWNER, ADMIN and ACCOUNTANT):
  every issued payslip with its net, what is paid and what is left (unpaid, part paid, paid, or
  nothing due for a net of ৳0, counted as paid: PB-53), the run's totals and the payouts recorded,
  newest first.
- **A payout** (one payslip): the amount (by default what is left; **partial payouts** allowed,
  never more than what is left: 422 `OVERPAID`), the method (the person's own by default: cash,
  bank, bKash, Nagad, cheque), the reference and the day paid (today or up to 31 days back:
  `PAID_ON_FUTURE`, `PAID_ON_TOO_OLD`; never before the day the run was approved:
  `PAID_BEFORE_APPROVAL`, PB-59). The reference is required for everything but cash: a
  bKash or Nagad **TrxID** (8 to 20 letters and digits, typed with spaces or hyphens and kept
  without them, upper case; one TrxID is never on two live payouts, nor on a payout and a live
  advance repayment: 409 `TRXID_USED`, read under the fees module's per-TrxID lock so a payout and
  a repayment of one TrxID at once queue, PB-77), a bank
  transfer's or a cheque's reference (4 to 40 letters, digits, `/` and `-`). The account paid to is
  kept on the payout, masked to its last 4. A repeated request (the same request id, every field
  the same and the same person) gives back the first payout, and two clicks at once wait for each
  other (PB-57); the same id with something else is 422 `IDEMPOTENCY_MISMATCH`.
- **Pay many at once** (cash, bank or cheque; never a wallet, whose TrxIDs differ person by
  person): the payslips chosen, each paid what is left on it as the screen showed it, in one go
  with one reference and one day. Any payslip not issued or with nothing left refuses the whole
  batch (`NOT_ISSUED`, `NOTHING_LEFT`, with the payslip), and so does one whose amount left changed
  since (409 `AMOUNT_CHANGED`, with what is left now; the screen reloads: PB-58). A repeated batch
  id gives back the first batch. At most 300 payslips at once (PB-80): the screen starts with at
  most 300 of the method and refuses more chosen by hand; the rest go in a second batch.
- **Void a payout** (OWNER or ADMIN, with a reason): it stays listed, struck through, and stops
  counting; its TrxID may then be used again. An advance's payout is voided only with the advance
  (`ADVANCE_PAYOUT`). **A payslip with a live payout cannot be voided** (`PAYSLIP_PAID`): void the
  payouts first.
- **The bank advice** (`/payroll/runs/[id]/bank-advice`, PY-19, **verify a bank's format**): a
  letter to the institute's bank, A4 portrait, listing everyone paid by bank on the run with their
  bank, branch, account and routing numbers (in full: the institute's own letter) and what is left
  to pay; the people paid by bank with no account number are listed apart. Accounts changed after
  the approval are printed in a section of their own, each marked "check before sending money",
  with their subtotal, and stay in the letter's total (PB-54). The same as a generic CSV
  (`bank-advice-YYYY-MM.csv`:
  `employee_code,name,bank,branch,account_no,routing_no,amount,account_changed`; UTF-8 with BOM,
  ASCII digits, taka with two decimals, formula-safe), the accounts changed after the approval
  last and marked `yes` in the last column, as on paper (PB-79); the screen notes that a
  spreadsheet may drop leading zeros, so open it as text (PB-61). Nothing is sent to the bank.
- **The bKash and Nagad lists** (`/payroll/runs/[id]/wallet-list?method=BKASH|NAGAD`): who is paid
  by the wallet, the wallet number and what is left, to send from the institute's own app or
  portal; the TrxIDs are then recorded one by one. A wallet payee with no wallet number is named
  apart, out of the list and its total (PB-55). CSV `bkash-list-YYYY-MM.csv`
  (`employee_code,name,wallet_no,amount,account_changed`, the wallet number as `01…`; a number
  changed after the approval last and marked `yes`, PB-79). There is no import of TrxIDs or "mark
  paid" from a file (PB-62).
- **The payout list** (`/payroll/payouts`, PY-26: apart from the fee closing): salary and advance
  payouts between two days (at most a year), with totals by method and by who recorded them over
  the whole range; void ones struck through and out of the totals. The newest 500 are listed, and
  the screen says how many there are when there are more (PB-56).

## Advances and loans (4b: PY-20)

- **Given** by the OWNER or an ADMIN (never to themselves: `OWN_PAY`) at `/payroll/advances`: an
  **advance** (recovered whole from the next pay: the instalment is the amount) or a **loan**
  (interest-free, a fixed monthly instalment), the first month recovered
  (never before the month it is given: `FIRST_MONTH_EARLY`), the day given and a reason. Numbered
  `ADV-YYYY-NNNN` (gap-free, the year of the day it is recorded). The money given is recorded as
  its payout (the method, reference and day as for a salary payout), in full and with it (the
  ACCOUNTANT records neither: PB-62). Nobody with a leaving date is given one (409
  `EMPLOYEE_LEFT`, PB-60). A retry with the same request id, every field the same and the same
  person, returns the advance given (PB-46).
- **An opening balance** (PY-20, at go-live): an advance or loan given before Jantrik, with what
  was already recovered; no payout is recorded for it. Recorded by the OWNER or an ADMIN until
  the institute's first approved monthly run, by the OWNER alone after it (403
  `OPENING_OWNER_ONLY`, PB-47); always by a person, never a job or the seed, and queued with
  approvals: one recorded while an approval is in flight waits for it, then sees it (PB-78).
- **Recovery from pay:** a monthly draft run puts an **advance recovery** line (অগ্রিম কর্তন) on
  the person's payslip for each live advance from its first month, oldest first: the instalment,
  never more than what is left, and like every deduction cut to what fits under the net (PY-21:
  what does not fit is the shortfall, listed and flagged, and is recovered later). The line counts
  once the payslip is issued; a voided payslip gives its recovery back. If an advance changed
  between computing and approving (repaid, voided), approval, which computes the draft again, is
  refused (409 `RUN_CHANGED`, PB-35) and the screen shows the draft computed again; each recovery
  is still checked against its advance just before issuing (409 `RECOVERY_CHANGED`).
- **Repaid in cash** (OWNER, ADMIN or ACCOUNTANT; cash, bank, bKash or Nagad, the same reference
  and day rules, and never before the day the advance was given: 422 `REPAID_BEFORE_GIVEN`,
  PB-81), never more than what is left (`REPAYMENT_TOO_MUCH`). A bKash or Nagad TrxID is one
  transfer: never on another live repayment or payout, nor one the fees or donations module counts
  (409 `TRXID_USED`, PB-48, PB-77; the other way round is not checked yet: a fee or a donation can
  still reuse a repayment's or a payout's TrxID, PB-48). A repayment is voided by the OWNER or an
  ADMIN with a reason.
- **SETTLED** by itself when everything is recovered, and back to ACTIVE if a recovery or repayment
  is voided. **Void** an advance (OWNER or ADMIN, a reason) only when nothing was recovered or
  repaid (`ADVANCE_RECOVERED`); its payout is voided with it.
- **The person** sees their own advances and loans and what is left on My payslips (a load that
  fails says so, with a retry).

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
  fund chosen for this month" for the approver): every fund that may pay salaries is offered but
  the person's own, so General is offered whenever their fund is another (choosing their own
  fund is "their own", never flagged); a fund that can no longer pay shows by its own name,
  marked. An issued payslip shows the fund it was paid from. An advance stays in the fund of the
  person on the day it was given, and is refused while that fund cannot pay salaries
  (`ADVANCE_FUND_CANNOT_PAY`: change the person's fund first, or let the fund pay salaries).
- **An advance recovered on a payslip paid from another fund** (review round 1 of #84): the
  recovery is posted in the advance's fund (that fund bears that part of the salary; the payslip's
  fund the rest), every fund balanced ([accounts.md](accounts.md) → Posting from payroll).
- **A restricted fund** (zakat, lillah), **or one holding a donation fund's money** (a donation
  fund's money posts into it, even an unrestricted one such as construction), pays salaries only
  when the owner or an admin turns on "pays salaries" for it in accounts setup; otherwise it is
  refused (`FUND_RESTRICTED`, `FUND_DONATION`) and offered only marked. Turned off later (or
  linked to a donation fund later), what is still to post from that fund waits (RESTRICTED) in the
  books' banner.
- **Before the books' start** (the books may start after payroll did, or before it; review
  round 2 of #84): what payroll recorded before the start is never posted, while what follows it
  is. Staff advances outstanding at the start (opening advances, given before Jantrik, and
  advances given in Jantrik before the start) and salaries payable at the start (payslips issued
  before it, less what was paid before it) belong in the books' opening balances, each in its
  fund, as they stood at the start. The opening balances screen shows both with their accounts,
  and lists the opening advances a voucher by hand settles (given after the books' start, or
  voided after it). The advances screen says so when an opening advance is entered.
- **Employer lines** (EMPLOYER components) are not posted into the books (PY4).
- **A fund short of money** in the books: the payout waits (FUND_BALANCE_LOW) until money is
  moved in; the payout itself is recorded as usual (Jantrik never sends money).
- This supersedes PY-26's "a combined cash book belongs to a later accounts module" (the books'
  cash book now has payroll's money; the payout list stays apart from the fee closing) and PY-27's
  "no automatic link" (a madrasa's salaries from a donation fund are posted from that fund in the
  books when it pays salaries).

## Privacy

- Every payroll response is `Cache-Control: no-store`; the screens keep nothing on the device.
- Payroll tables are read only by `apps/api/src/payroll` (a code scan,
  `payroll-scan.spec.ts`: delegates by name or in brackets, relations, raw SQL); nothing there
  imports an HTTP client (statically, by `require` or by `import()`), the payments module, a
  gateway or SMS: nothing is sent anywhere.
- Account and wallet numbers in audit rows are masked to their last 4 digits; payslips snapshot
  only the masked account.
- Names on payslips come from staff profiles, never from `users`.

## The database's rules (`20261207100100_payroll`)

Forced RLS on every table; column-level grants (no DELETE on anything but draft payslips and
their lines); CHECKs on codes, payout shapes, wallet, routing and TIN numbers, the net (gross less
deductions), numbers only on issued or void payslips, reasons on lines by hand and exclusions;
unique indexes for at most one basic a structure (one BASIC component an institute, each
component once a structure; the API requires the basic); triggers for own pay, frozen structures
(lines only in the version's own transaction), frozen runs and payslips, a void only from ISSUED
and touching only the void's fields, payslips inserted or deleted only in a draft run, and numbers taken from the counter in the same
transaction; deferred checks that an approved run has every payslip numbered and that the counter
moved exactly as many numbers as it handed out. Tested as `jantrik_app` in
`packages/db/test/payroll-rls.test.ts` (concurrency and rollbacks included).

Review round 1 of #81 (`20261207100250_payroll_review`, PB-35 to PB-45): only the owner turns
"admins approve" on or off; a run is approved by the person named, an active owner or (when
allowed) an active admin; a payslip is issued only in an approved run, and a cancelled run holds
none; at commit, a person's structure pay for a month is issued once and a month's arrears once
(two approvals at once queue on the person's row; a void frees them); leaving out or putting back
for a person's reason is own pay; only a line's amount moves in place, on a draft, and is cut
below what was wanted only when nothing is left to pay (net 0); a draft payslip of a person not
employed in its month goes with its lines whoever computes the draft. Tested as `jantrik_app` in
`packages/db/test/payroll-guards-rls.test.ts` (direct SQL, two approvals at once).

Review round 2 of #81 (`20261207100260_payroll_review_arrears`, PB-63): at commit, a month's pay
from a structure is never issued while that month's arrears stand issued on another payslip of the
person (`PAYROLL_ARREARS_PAID`). Tested in the same file.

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
(concurrent payouts and repayments included, each first transaction held open at its check).

Review round 1 of #82 (`20261207100320_payroll_payouts_review`, PB-46 to PB-52): every advance
has its request id, unique in the institute; an opening balance is written by the owner or an
admin before the institute's first approved monthly run and by the owner after it; a bKash or
Nagad TrxID is on one live repayment of its method, and in the wallet form (8 to 20 upper-case
letters and digits) on payouts and repayments; nobody but the owner voids their own payout,
repayment or advance; a recovery line is on a monthly payslip only; at commit, a live advance given
in Jantrik has live payouts of exactly its amount. Tested as `jantrik_app` in
`packages/db/test/payroll-payouts-review.test.ts`.

Review round 2 of #82 (`20261207100330_payroll_payouts_review_2`, PB-78): an opening balance is
written only with a person in the request (never a job or the seed), and the advances guard takes
the institute's approvals' lock in shared mode before it reads whether a monthly run is approved
(an approval takes it exclusive), so an approval in flight commits first and is seen. Tested as
`jantrik_app` in `packages/db/test/payroll-payouts-review.test.ts` (the approval's transaction held
open); the API's side in `apps/api/test/payroll-payouts-review-2.e2e-spec.ts`.
