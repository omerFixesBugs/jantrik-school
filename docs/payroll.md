# Payroll (build program item 4)

Staff and teacher salaries: who is on payroll and how they are paid, salary structures and
increments, a month's pay run prepared by the people who keep the accounts and approved by the
owner, numbered payslips that never change, the salary sheet, and each person's own payslips.
Module **PAYROLL** (unpriced for now). Plans: [plans/payroll.md](plans/payroll.md) (PY-1 to PY-30,
approved) and [plans/payroll-build.md](plans/payroll-build.md) (the build plan); the choices made
while building are **PB-1…** in [decisions-pending.md](decisions-pending.md) → "Build program item
4: payroll". Tables: [database.md](database.md) → Payroll.

Item 4 is three stacked draft PRs (all Tier C, money): **4a** (this part: setup, employees,
structures, runs, payslips, the sheet, my payslips), **4b** (payouts recorded only, advances and
loans) and **4c** (which fund pays it: payroll posts into the books). Not in item 4: deductions
from attendance (PY-22, later) and PY4 (provident fund, tax certificates, bonus runs).

## Who does what (PY-3, PY-4, PY-5, PY-29)

| Who               | May                                                                                                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OWNER             | everything: setup, employees and their payout accounts, structures, runs, **approval**, **voids**                                                                                             |
| ADMIN             | setup, employees and payout accounts, structures, runs; approval only when the setting allows it (off by default), and never for a run that holds their own payslip; no voids                 |
| ACCOUNTANT        | read everything; prepare runs (create, compute again, lines by hand with a reason, leave a person out, accept arrears, cancel a draft); the sheet and its CSV; no setup, no approval, no void |
| TEACHER, STAFF    | their own issued and void payslips only (`/me/payslips`)                                                                                                                                      |
| GUARDIAN, STUDENT | nothing (403)                                                                                                                                                                                 |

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
and flagged on the next run's approval screen.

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
