# Payroll: staff salaries (a plan for the owner's review)

**Status: plan only (night run 29 Nov 2026), not approved, no code.** The owner's task (night run,
priority 7): "If time remains, plans only: payroll, homework/diary." Written at the sprint level,
like [sprint-2-madrasa-pack.md](sprint-2-madrasa-pack.md). Each phase gets its own detailed plan
(exact columns, migrations, TDD tasks) at its start, approved before any code (as Sprint 1's S1).
Every phase touches the database and money, so every phase is **Tier C** (the merge policy of
#51): two review rounds, and only the owner merges. Bangladesh rules that could not be checked from
the repository are marked **(verify)** and listed under "What needs outside knowledge". Nothing
here is decided: every choice is a recommendation in "Decisions for the owner" (PY-1 to PY-30).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement each phase's detailed plan task by task.

**Goal:** an institute pays its teachers and staff from Jantrik: each person's salary structure
(basic, allowances, deductions), a monthly pay run the owner approves, payslips and the salary
sheet printed in Bangla, advances and loans recovered from pay, deductions for absences and late
days taken from staff attendance, and every payout recorded (cash, bank, bKash, Nagad, cheque), so
the institute can show who was paid what, when and how.

**Architecture:** a new module `PAYROLL` (its own key, Nest module `apps/api/src/payroll`, web area
`/payroll`, tenant tables with forced RLS). The pay calculation is one pure function in
`packages/shared` (unit and property tests), used by the API, the web preview and the tests. Money
follows the fees module's rules exactly ([fees.md](../fees.md)): integer paisa, void instead of
delete, audit on every write, gap-free numbers from a counter row in the same transaction. A
payslip is computed in a draft run, frozen when the run is approved (a trigger refuses any later
change), and paid by recorded payouts that never exceed it (a deferred database check). Payroll
reads staff attendance through the staff-attendance service, never its tables (CLAUDE.md rule 4).
**No payment is ever made by Jantrik:** money moves outside the app (cash, the bank, the bKash
app), and Jantrik records it.

**Tech stack:** unchanged. No new dependency: payslips print in the browser like receipts and ID
cards (P8-D); amounts in words reuse `amountInWords`.

**Spec:** the owner's night-run brief of 29 Nov 2026, restated below.

## Scope as asked

1. **Salary structures:** basic, allowances and deductions per person, changing from a month
   (increments), percent-of-basic components.
2. **Monthly pay runs:** a draft for the month, checked, approved, then frozen.
3. **Advances and loans:** given out, recovered by instalments from pay.
4. **Attendance-linked deductions** from staff attendance and the devices module
   ([devices.md](../devices.md) → Staff attendance).
5. **Payslips:** printed through the documents work ([documents.md](../documents.md)), plus the
   salary sheet.
6. **Disbursement by bank or bKash, recorded only:** no live payment or bank call.
7. **Bangladesh specifics (verify):** festival bonuses (the Eids), provident fund, income tax
   deducted at source (TDS) and its slabs.
8. **Money rules** from [fees.md](../fees.md): integer paisa, void not delete, audit, gap-free
   numbers.
9. **Module key and billing**, as the backlog's module-key note describes.
10. **Privacy:** who sees salaries: OWNER, ADMIN, ACCOUNTANT; a teacher sees only their own.

## What exists today (the plan builds on this)

Verified in the code on 29 Nov 2026 (`main` at `491e580e`), and on the open draft PRs named.

- **People:**
  - A staff member is a `staff_profiles` row (`schema.prisma:1332-1356`): `name`, `name_bn`,
    `phone`, `attendance_tracked`. No designation, joining date, bank details or tax number. The
    profile is created when an admin adds the person (`POST /staff`), before they accept the
    invitation (docs/auth.md → Staff invitations), and it is never deleted.
  - Roles are `memberships` rows: `OWNER`, `ADMIN`, `TEACHER`, `ACCOUNTANT`, `STAFF`, `GUARDIAN`,
    `STUDENT` (`schema.prisma:56-66`). One person may hold several (a teacher who is also the
    ACCOUNTANT, fees.md → Who does what).
  - Staff names come only from `staff_profiles`, never from `users` (decision #5, the code scan
    `apps/api/src/common/global-names.spec.ts`).
- **Staff attendance** (step 11, module ATTENDANCE):
  - `staff_attendance_days` (`schema.prisma:3214-3258`): one row per person per day, `PRESENT`,
    `ABSENT` or `LEAVE`, in and out times, `late_minutes`, `early_minutes`, the office hours it was
    judged by, `source` MANUAL or DEVICE; no DELETE.
  - **Days without a row are computed, never stored:** ABSENT on a past working day for a tracked
    person (devices.md → Staff attendance). So an institute with tracking on but no working device
    sees every tracked person absent every day.
  - The month: `staffMonth()` (`packages/shared/src/staff-attendance.ts:112`) gives per person the
    totals present, late, early, absent, leave, late minutes and early minutes
    (`StaffMonthTotals`, `:95-103`), with off days and holidays as OFF.
  - Every staff-attendance route is OWNER/ADMIN only
    (`apps/api/src/staff-attendance/staff-attendance.module.ts:42`); a person cannot see their own
    attendance yet.
  - Not built (backlog.md → Devices and staff attendance): a leave register, half days, per-person
    office hours, staff seeing their own attendance, and re-applying punches made before a staff
    member's device ID was set (M1: those days stay absent until their next punch).
- **Money patterns to copy:**
  - Gap-free numbers: `fee_receipt_counters` (`schema.prisma:2706-2719`), one row per institute
    and calendar year, updated inside the payment's transaction, so a rollback gives the number
    back (fees.md → Receipts; tested with concurrent payments and rollbacks).
  - Void only: `fee_payments` may be updated only on its void columns, and a trigger allows only
    ACTIVE to VOID, once (database.md → Fees).
  - A deferred constraint trigger checks at commit that allocations never exceed their payment
    (database.md → Fees); payroll needs the same for payouts against a payslip.
  - `clientRequestId` idempotency, TrxIDs typed loosely and stored upper case, unique among live
    payments per method (fees.md → bKash/Nagad without the gateway).
  - Lock order in one place (`apps/api/src/fees/fee-locks.ts`).
  - `amountInWords` (lakh and crore, `packages/shared/src/fees.ts:542`) and `formatTaka`
    (`packages/shared/src/format.ts:25`).
  - Payment methods today: `fee_payment_method` has CASH, BKASH, NAGAD and online kinds, no BANK or
    CHEQUE (`schema.prisma:2674-2684`).
  - Draft PR #54 (donations, Tier C) is the newest copy of these rules for money that is not a
    student's fee: its own module, receipts per fund and year, a DB-enforced "never below zero",
    void-only triggers, and two money review rounds. Payroll follows it.
- **Printing:** the browser prints; the API sends data, never PDFs (P8-D). The fee receipt
  (`apps/web/src/components/fees/receipt.tsx`) is A5 or 80 mm, black on white, Bangla digits for
  amounts, ASCII for numbers. P8 templates have kinds `ID_CARD`, `ADMIT_CARD`, `TC`, `TESTIMONIAL`,
  `MARKSHEET` (`schema.prisma:4225-4233`); the marksheet kind prints only a header and a footer
  band and the app draws the body (S29), which is the shape a payslip needs.
- **Modules and billing:**
  - `module_key` is CORE, ATTENDANCE, FEES, EXAMS on `main` (`schema.prisma:47-54`);
    `PLATFORM_MODULES` lists the switchable ones (`packages/shared/src/platform.ts:80`).
  - Billing has one price column per module in `tenant_subscriptions` (`schema.prisma:2174-2206`)
    and one invoice line kind per module (`schema.prisma:2237-2246`).
  - backlog.md → "Module keys for the sprint 1 features": every key must exist and be priced
    before the first paid invoice; adding one touches the enum, `PLATFORM_MODULES`,
    `platform_set_module`'s list, the price columns, `InvoiceLineKind`, the billing SQL, the
    guards and the `tenant_modules` rows.
  - Draft PR #53 (Hifz) set the pattern for a new key: its own enum migration, `platform_set_module`
    **upserts** the row (no backfill), and the key is listed in `UNPRICED_MODULES`, "free until
    the S3 billing change", with a billing test that pins it off every invoice.
- **Nothing about payroll yet:** no table, route, screen or doc mentions salaries, and neither
  backlog.md nor decisions-pending.md says anything about payroll (searched 29 Nov 2026). There is
  no expense or general-ledger module, no bank or bKash payout API (none is planned), and no
  religion or tax data on staff.

## Phase order

Each phase is its own branch from `main` and its own PR, with tests and green CI. Every phase is
Tier C (money), with two review rounds; the owner merges.

| #   | Phase                                                       | Scope    | Size | Needs                     | Review rounds    | Outside knowledge needed                           |
| --- | ----------------------------------------------------------- | -------- | ---- | ------------------------- | ---------------- | -------------------------------------------------- |
| PY0 | Module, employees, components, salary structures            | 1, 9, 10 | M    | — (#53's key pattern)     | 2 (DB, privacy)  | usual allowance names **(verify)**                 |
| PY1 | Pay runs, payslips, the salary sheet, "my payslips"         | 2, 5, 10 | L    | PY0                       | 2 (money, DB)    | rounding and proration practice **(verify)**       |
| PY2 | Payouts (recorded only) and the bank advice                 | 6, 8     | M    | PY1                       | 2 (money, DB)    | a bank's salary advice format **(verify)**         |
| PY3 | Deductions from elsewhere: attendance, advances and loans   | 3, 4     | L    | PY1, PY2                  | 2 (money, logic) | absence and late rules schools use **(verify)**    |
| PY4 | Bangladesh specifics: festival bonuses, provident fund, TDS | 7        | M    | PY1, PY2; owner's answers | 2 (money, tax)   | bonus, PF, TDS rules **(verify, before building)** |

PY0 to PY2 are the smallest useful payroll: structures, a monthly run, payslips and recorded
payouts. PY3 and PY4 can follow in a later sprint without changing them. PY4 does not start before
the owner answers its "(verify)" questions.

## Global constraints

Sprint 1's global constraints apply unchanged (new tenant tables, migrations, definer functions,
money, dates, data-not-types, modules and roles, slow work, audit, strings and digits, screens,
secrets, gates, local data). Additions for payroll:

- **Money:** integer paisa everywhere; percentages as integer basis points (1 % = 100). One
  rounding function in `packages/shared` (PY-10); no float ever touches an amount.
- **Frozen after approval:** an approved payslip and its lines never change (a trigger, for every
  role); a correction is a void plus a new payslip, or an adjustment in a later run. Drafts are the
  only payroll rows that may be replaced or deleted, and only while their run is DRAFT (trigger).
- **Void, never delete** for payslips, payouts, advances and repayments; no DELETE grant on them.
- **Gap-free numbers** for payslips and advances, from counter rows in the same transaction,
  tested with concurrency and rollbacks.
- **No live payment calls:** nothing in `apps/api/src/payroll` imports an HTTP client, the payments
  module or any gateway code (a code-scan test, like `no-type-keys.spec.ts`). No bank, bKash or
  Nagad credentials anywhere. A payout is typed (or imported) after the money moved outside.
- **Nobody changes their own pay:** no person creates or changes their own employee record,
  structure, advance or payout account, or records a payout to themselves, and an ADMIN never
  approves a run that holds their own payslip (PY-4, PY-5). Checked by the service (403 `OWN_PAY`)
  and by a trigger that compares the signed request context's user (P1-J8) with the employee's
  user. The recommended exception is an OWNER (it is their institute), whose own changes are
  flagged on the approval screen.
- **Privacy:**
  - Payroll tables are read only by the payroll services (a code scan, like
    `file-store-access.spec.ts`); no salary amount appears in any other module's response, in
    `staff_profiles`, on the dashboard of anyone without payroll access, in an SMS or in a log.
  - Payroll responses carry `Cache-Control: no-store`; the print pages keep nothing in local
    storage.
  - Bank account and wallet numbers appear in audit rows masked (last 4 digits only).
  - If the institute export (#58, X1) has merged, every new table is classified in its inventory
    test (salaries are institute data: exported, and deleted at exit).
- **Modules talk through interfaces:** payroll reads a person's month from an exported
  `StaffAttendanceMonthService` (built on `staffMonth`), never `staff_attendance_days`; attendance
  deductions need ATTENDANCE on as well as PAYROLL.
- **Dates and months:** a pay period is a month `YYYY-MM` in the institute's timezone; joining
  and leaving are calendar dates; "today" from the server (`todayIn`).
- **Digits:** amounts, months, dates and day counts in Bangla digits in the bn UI and on bn
  payslips; payslip and advance numbers, employee codes, bank account and routing numbers, wallet
  numbers, TINs, TrxIDs and cheque numbers in ASCII always (formatIdentifier). Bangla digits
  accepted in every amount and number input (`toAsciiDigits`).
- **Data, not types:** no institute-type check; the default components are data seeded when the
  module is first used, editable by the institute.

## Review focus

The failure modes most likely to bite. Each one's test is listed in the phase that owns the code.

1. **Paid twice or overpaid.** Two payouts for one payslip from two counters, a retried request,
   a payout after a void. Expected: live payouts never exceed the payslip's net (a deferred
   database check at commit, as `jantrik_app`, under concurrency); a retry returns the same payout;
   a voided payslip takes no payout (PY2).
2. **A salary changes after approval.** An edited structure or attendance day rewrites a payslip
   already printed and signed. Expected: approved payslips and lines are frozen (trigger); later
   changes appear only as proposals in the next draft (PY1, PY3).
3. **Self-dealing and diverted pay.** Someone raises their own salary, gives themselves an
   advance, changes a colleague's bank account to their own, or approves their own payslip.
   Expected: own-pay changes refused by service and trigger; payout-account changes since the last
   approved run are listed on the approval screen; only the OWNER approves by default (PY0, PY1).
4. **A wrong deduction.** An absence counted on a holiday, a day with no device data counted as
   absent, a late day counted twice (late and absent), a day corrected after approval, a person
   who joined mid-month charged for days before joining. Expected: property tests on the engine;
   days with no device data never deducted unless confirmed (PY3).
5. **A loan recovered past its amount**, or net pay below zero. Expected: recovery never exceeds
   the advance (deferred check), net never below zero (CHECK), a deduction that does not fit is
   carried and listed, never silently dropped (PY3).
6. **Salaries leak.** A teacher opens a colleague's payslip, an accountant of another institute
   guesses an id, a guardian calls a payroll route, a salary appears in another module's response
   or in a log. Expected: 404 for another person's payslip, 403 for roles without access, the code
   scans, a raw-response test like `no-global-names.e2e-spec.ts` (PY0, PY1).
7. **Numbers with gaps or repeats** under concurrent approvals and rollbacks (PY1, PY3).

---

## PY0: Module, employees, components and salary structures (no money moves)

**Goal:** the institute lists who is on payroll and what each person earns, with no behaviour
change for anything else.

- **Module key** `PAYROLL` (PY-1), following #53's pattern:
  - `module_key` gains `PAYROLL` in its own migration; `PLATFORM_MODULES` and
    `platform_set_module`'s list gain it (a definer function: Tier C), with the upsert, so no
    backfill is needed.
  - Listed in `UNPRICED_MODULES` (free) until the S3 billing change adds `payroll_paisa`, the
    `PAYROLL` invoice line kind and the billing SQL (backlog.md). A billing test pins it off every
    invoice until then.
  - `@RequireModule('PAYROLL')` and `@Roles` on every route; every page under `/payroll` belongs to
    the module.
- **Settings** `payroll_settings` (≤ 1 per institute): who approves (PY-4), the rounding rule
  (PY-10), the proration rule (PY-11), the attendance rules (PY3), the payslip language and paper,
  a note printed on every payslip.
- **Components** `payroll_components`: name bn/en, `kind` (`EARNING`, `DEDUCTION`, `EMPLOYER` for
  an employer's contribution that is not part of net pay), the default calculation (`FIXED` or
  `PERCENT_OF_BASIC` in basis points), `taxable` (for PY4), order, active.
  - System components carry a fixed `system_key` that the engine knows: `BASIC`, `ABSENCE`,
    `LATE`, `ADVANCE_RECOVERY`, `ARREARS`, `PF_EMPLOYEE`, `PF_EMPLOYER`, `TDS`, `FESTIVAL_BONUS`.
    They are data with a key, not code branches on names.
  - "Create the usual components" (as donations' "create the usual funds") adds মূল বেতন / Basic,
    বাড়ি ভাড়া / House rent, চিকিৎসা ভাতা / Medical allowance and যাতায়াত ভাতা / Conveyance
    (PY-7, **verify the usual list**), plus the system ones. Components are deactivated, never
    deleted; the kind and system key never change once used.
- **Employees** `payroll_employees` (one per staff profile on payroll, PY-2): composite foreign key
  to `staff_profiles (tenant_id, user_id)`; employee code (ASCII, unique per institute); designation
  bn/en (text); `joined_on`, `left_on`; the default payout (method, and either bank name, branch,
  account number and routing number, or a bKash/Nagad wallet number); TIN (optional, ASCII);
  `pf_member_since`; `attendance_deductions` (default off, PY-12); status `ACTIVE` or `LEFT`.
  - Any staff profile can be put on payroll, whatever its invitation state: a guard or cook who
    never signs in can be paid (PY-2). "My payslips" needs a sign-in, attendance deductions need an
    active, tracked staff role.
  - Payout account changes are OWNER/ADMIN only (PY-6), audited with masked numbers, and listed on
    the next approval screen.
- **Salary structures** `payroll_structures` + `payroll_structure_lines`: an immutable version per
  person and `effective_from` month (like `document_template_versions`); a line is a component with
  either an amount or a percent of basic (CHECK: exactly one). An increment is a new version from a
  month. A back-dated version never rewrites an approved payslip: PY1 proposes the arrears.
  - "Copy from another person", and a CSV import (preview with an error per row, then apply, as
    the device-people CSV: UTF-8 with a BOM, Bangla digits accepted, at most 1000 rows).
  - Pay scales or grades (the national scale) are not modelled (PY-8).
- **Who:** OWNER and ADMIN set up everything; ACCOUNTANT reads employees and structures (PY-3);
  TEACHER, STAFF, GUARDIAN: 403 on every `/payroll` route. Nobody creates or edits their own record
  or structure (PY-5).
- **Tests:** RLS of every table (two institutes, as `jantrik_app`); CHECKs (basis points 0–10000,
  amounts ≥ 0, exactly one of amount and percent, codes ASCII); own-pay refused by the service and
  by the trigger as `jantrik_app`; structure versions immutable; the CSV import (a bad row, a
  duplicate code, Bangla digits); the module guard; the billing test; the code scans (payroll
  tables only in payroll code; no HTTP client).
- **Docs:** a new `docs/payroll.md`; database.md → Payroll; platform.md (the module, unpriced).

## PY1: Monthly pay runs, payslips, the salary sheet, "my payslips"

**Goal:** the accountant prepares November's salaries in minutes, the owner checks and approves
them, and every person's payslip prints.

- **The engine** (`packages/shared/src/payroll.ts`, pure): `computePayslip(input)` takes the
  structure, the components, the month, the joining and leaving dates, the settings, manual lines,
  arrears and (from PY3) attendance and advances, and returns the lines, gross, total deductions,
  employer contributions and net.
  - Percent components are computed on the month's basic; every computed line is rounded once
    (PY-10).
  - Joining or leaving inside the month prorates by calendar days (PY-11).
  - Net is never below zero: a deduction that does not fit is reduced and the shortfall listed on
    the draft ("৳ x could not be recovered this month"), never silently dropped (PY-21).
  - Property tests: net = earnings − deductions; a month split by a leave and a rejoin adds up;
    rounding is stable; the order of lines never changes a total.
- **Runs** `payroll_runs`: `kind` (`MONTHLY`, `BONUS`, `SUPPLEMENTARY`), month, title, status
  (`DRAFT`, `APPROVED`, `CANCELLED`). At most one live MONTHLY run per month (partial unique index
  on DRAFT and APPROVED).
  - **Draft:** created for a month; computes every ACTIVE employee employed that month; may be
    recomputed any time while DRAFT (its payslips and lines are replaced; a trigger allows that
    only while the run is DRAFT). Manual lines (an extra allowance, a fine) need a reason and are
    audited; a person can be left out of a run with a reason.
  - **Arrears:** a structure version back-dated into months already approved gives an `ARREARS`
    proposal in the next draft (the difference per month), which the preparer accepts or removes.
  - **Approve** (`POST /payroll/runs/:id/approve {previewToken}`): the token is a hash of every
    line and total the approver saw (as broadcasts' preview token, S18), so anything changed since
    is 409 `RUN_CHANGED`. In one transaction: lock the run, check DRAFT, issue a payslip number to
    each payslip from the counter (gap-free per institute and calendar year, `PS-2026-000123`,
    PY-17), mark them ISSUED, the run APPROVED.
  - **The approval screen** flags what deserves a second look: payout accounts changed since the
    last approved run, people new on payroll, a net that moved more than 20 % from last month,
    structure versions starting this month, manual lines, people left out.
  - **Cancel** a draft (reason; kept, never deleted). **Void** an issued payslip (OWNER, reason)
    only while it has no live payout; its number stays used and prints VOID. A corrected payslip
    for that month comes from a SUPPLEMENTARY run (a new number).
- **Payslips** (print through the browser, P8-D):
  - A4, or A5 two to an A4 sheet; black on white; the institute's header from the P8 template
    kind `PAYSLIP` (header and footer bands, as the marksheet, S29) when the institute has one,
    else the institute profile (logo, name, address) as the fee receipt does (PY-28).
  - The body is payroll's own table: earnings, deductions, net, net in words (`amountInWords`),
    the employer's contributions (for information), the attendance counts used, the payout method
    with the account masked, the payslip number (ASCII), the month in Bangla, signature lines, VOID
    with the reason when voided.
  - Print one, a chosen set, or the whole run, in parts of 100 (as ID cards, P8-J).
- **The salary sheet** (বেতন শিট): A4 landscape, every person × every component, totals, and a
  signature column for those paid in cash (the usual paper register); CSV (UTF-8 with a BOM, ASCII
  digits, formula-safe cells, as the fee reports).
- **My payslips** (`GET /me/payslips`, `/me/payslips/:id`, web `/me/payslips`, phone first): any
  person with a staff membership and an employee record sees **only their own ISSUED or VOID**
  payslips; drafts never; another person's id is 404 (PY-3). A line on their dashboard when a new
  payslip is issued; no SMS (PY-25).
- **Who:** OWNER, ADMIN and ACCOUNTANT create, recompute and print drafts; approval is the OWNER's
  (or ADMIN's when the setting allows it, never for a run that holds their own payslip, PY-4); void
  is the OWNER's.
- **Dashboard** (OWNER/ADMIN/ACCOUNTANT only): "November: approved, 34 of 40 paid, ৳ x still to
  pay" once PY2 exists; before, "draft ready to approve".
- **Tests:** the engine's units and properties; one live MONTHLY run per month under concurrency;
  payslip numbers gap-free under two concurrent approvals and a rollback; approve with a stale
  token → 409; editing an issued payslip or line refused by the trigger as `jantrik_app`; a
  draft's lines deletable, an approved run's not; ADMIN approving with their own payslip → 403;
  "my payslips" (own only, another's → 404, drafts absent, guardian → 403); RLS; audit rows for
  every write.

## PY2: Payouts (recorded only) and the bank advice

**Goal:** every taka paid out is recorded against its payslip, by whatever channel it went, and the
run shows who is still unpaid.

- **Payouts** `payroll_payouts`: the payslip (or, from PY3, the advance) it pays (exactly one,
  CHECK); amount (> 0); method (`CASH`, `BANK`, `BKASH`, `NAGAD`, `CHEQUE`, PY-18); reference (the
  TrxID, the bank's reference or the cheque number); `paid_on` (never in the future; at most 31
  days back, audited, PY-18); who recorded it; a snapshot of the account paid to;
  `client_request_id`; status ACTIVE or VOID with a reason.
  - TrxIDs as fees: typed loosely (spaces, lower case, Bangla digits), stored upper case, unique
    among live payouts per method (partial unique index) under a per-TrxID lock.
  - **The database checks** (deferred constraint trigger at commit, as fee allocations): payouts
    only to ISSUED payslips; a payslip's live payouts never exceed its net. Void-only updates (a
    trigger), no DELETE.
  - Partial payouts are allowed (salaries paid in two parts when cash is short); a payslip's state
    is derived: unpaid, part paid, paid.
  - **Pay many at once:** "paid in cash" for chosen people of a run, from the salary sheet: one
    payout each, in one transaction, idempotent by a batch id.
- **Bank and wallet lists, no API:**
  - The bank advice: a printed letter to the institute's bank listing names, account numbers,
    routing numbers and amounts, plus the same as CSV (PY-19, **verify a bank's format**). After
    the bank pays, the accountant marks them paid with the bank's reference (one at a time or by
    CSV).
  - bKash and Nagad: a list of wallet numbers and amounts for the accountant to pay from the
    institute's own app or portal; the TrxIDs are then typed or imported back.
  - Nothing is sent to a bank, bKash or Nagad; no credentials are stored; the code scan from the
    global constraints holds.
- **The payout list:** by day, method and who recorded it (the cash that left the drawer). It is
  separate from the fee closing (PY-26).
- **Who:** OWNER, ADMIN and ACCOUNTANT record payouts; OWNER and ADMIN void them (reason). Nobody
  records a payout to their own payslip (PY-5).
- **Tests:** an overpay refused by the database under concurrency, as `jantrik_app`; a retry
  returns the same payout; a TrxID used twice refused, free again after a void; a payout to a
  void payslip refused; void then pay again; the batch is all or nothing; the bank CSV's bytes
  for a fixture; own payslip refused; RLS; audit.

## PY3: Deductions from elsewhere: attendance, advances and loans

**Goal:** absences and late days, and advance instalments, reach the draft by themselves, each
shown with its reason, and nothing is deducted that the institute did not mean.

- **Attendance-linked deductions** (PY-12 to PY-15):
  - Only with ATTENDANCE on, and only for employees whose `attendance_deductions` is on (default
    off) and who are tracked staff.
  - The draft reads each person's month through `StaffAttendanceMonthService` (totals and the
    day list). Rules are data in `payroll_settings`: the absence basis (basic or gross) and divisor
    (30, the days of the month, or the working days), the late rule (none, or every N late days =
    one day's deduction, early leaves counted with lates or not), each **(verify)**.
  - **Days without data are not deducted** (PY-13): a computed ABSENT on a day when none of the
    institute's devices recorded a punch, or before the person's device ID was confirmed on a
    device, is listed as "no data" and deducted only if the preparer confirms it.
  - LEAVE days are paid (PY-14); an unpaid day is entered as ABSENT with a reason until a leave
    register exists (backlog.md).
  - The payslip keeps a snapshot of the counts and days it used. An attendance day corrected after
    approval never changes that payslip: the next draft lists "attendance changed since approval"
    with the difference, and the preparer adds an adjustment line or not (PY-15).
  - The preparer may change a person's attendance line with a reason (audited).
- **Advances and loans** `payroll_advances` (PY-20):
  - `kind` ADVANCE (recovered from the next salary) or LOAN (instalments); amount; instalment;
    first month of recovery; a number (gap-free per institute and year, `ADV-2026-0001`); status
    ACTIVE, SETTLED, VOID; a reason.
  - The money given out is a payout (PY2) that names the advance. An advance existing before
    Jantrik is entered as an opening balance (no payout, with the amount already recovered).
  - **Recovery:** each MONTHLY draft adds an `ADVANCE_RECOVERY` line per active advance: the
    smaller of the instalment, what is left, and what fits in the net. Recovered = the lines of
    live ISSUED payslips + live cash repayments (`payroll_advance_repayments`, void only). A
    deferred database check: recovered never exceeds the amount. It is SETTLED when fully
    recovered; voiding a payslip gives its recovery back.
  - Interest-free; no interest calculation in this plan (PY-20).
  - Leaving: the last payslip recovers what fits; any rest stays an open balance on a report.
- **A cap on deductions** (PY-21, **verify**): the engine keeps total deductions within the
  setting's share of gross (default: whatever leaves net at or above zero), and lists what was
  held back.
- **Who:** OWNER and ADMIN give advances and loans (never to themselves, PY-5); ACCOUNTANT records
  their payout and cash repayments; the employee sees their own balance on "my payslips".
- **Tests:** engine properties (recovery never past the amount, net never below zero, a voided
  payslip returns its recovery); attendance with holidays, weekly off days, a mid-month joiner,
  LEAVE, an untracked person, ATTENDANCE off (no line), a "no data" day (not deducted), a
  correction after approval (listed, not applied); the deferred recovery check under concurrency
  as `jantrik_app`; advance numbers gap-free; RLS; audit.

## PY4: Festival bonuses, provident fund and income tax (after the owner's answers)

**Goal:** the yearly obligations a Bangladeshi institute has, built only once the owner has
confirmed the rules below. Until then PY0–PY3 already allow a bonus or a TDS amount as a manual
line.

- **Festival bonuses** (PY-22, **verify**):
  - A BONUS run (its own payslips and numbers, paid through PY2), e.g. "ঈদুল ফিতর বোনাস ২০২৭",
    with the festival's date and a rule: a percent of basic, or a fixed amount, per person.
  - Common practice to confirm: two Eid bonuses a year for Muslim staff (in government service each
    is one month's basic; MPO teachers get a share of basic **(verify the current share)**), and for
    Hindu, Buddhist and Christian staff the bonus at their own main festival (Durga Puja, Buddha
    Purnima, Christmas) **(verify each institute's practice)**; the Bangla New Year allowance
    (Boishakhi bhata, 20 % of basic in government service **(verify)**) the same way.
  - Who gets which bonus is picked by the preparer when the run is made (a saved group per
    festival); Jantrik stores no religion for staff (PY-22).
  - Eligibility (e.g. at least six months' service by the festival date, else prorated or none) is a
    setting **(verify)**.
- **Provident fund** (PY-23, **verify**):
  - `PF_EMPLOYEE` (a deduction, a percent of basic) and `PF_EMPLOYER` (the employer's matching
    contribution, shown on the payslip but not in net), from `pf_member_since`.
  - A PF register per person: contributions by month, an opening balance at go-live
    (`payroll_pf_openings`, void only), a printable statement.
  - Not in this plan: PF investment, interest, PF loans and the final settlement when someone
    leaves.
- **Income tax deducted at source** (PY-24, **verify**):
  - A `TDS` deduction per person per month: an amount the institute sets (from its tax adviser) in
    the structure, or per run. Jantrik does not compute tax by default.
  - A TDS register by month (who, how much) for the institute's deposit and its withholding
    return, and a yearly salary statement per person per fiscal year (July to June) for their own
    return **(verify the form and its fields)**.
  - A slab calculator (tax-free threshold, slabs, rebates per fiscal year) only if the owner wants
    it after confirming the current year's slabs; then the slabs are platform data per fiscal year
    (a global table written by platform admins), never constants in code.
- **MPO teachers** (PY-9, **verify**): the government pays the MPO share straight to the teacher's
  bank; the institute records only the share it pays itself.
- **Reports:** the salary register by month (component columns), a year per person, the PF
  register, the TDS register, the advances register; each with CSV (BOM, ASCII digits,
  formula-safe) and print.
- **Tests:** bonus proration and eligibility; PF employee and employer lines and the register's
  balance property; TDS lines and the register totals; the fiscal-year statement across a year
  boundary; RLS; audit.
- **Docs:** payroll.md (each rule, marked with what the owner confirmed and when).

---

## New tables at a glance

All tenant tables have forced RLS, `tenant_isolation`, composite keys, `ON UPDATE RESTRICT` foreign
keys, an index leading with `tenant_id`, explicit grants, an entry in `schema-safety.test.ts` and an
isolation test in `packages/db/test/payroll-*-rls.test.ts` (the database.md checklist).

| Table                        | Phase | Grants (jantrik_app)            | Note                                                     |
| ---------------------------- | ----- | ------------------------------- | -------------------------------------------------------- |
| `payroll_settings`           | PY0   | S I U                           | ≤ 1 per tenant                                           |
| `payroll_components`         | PY0   | S I U                           | deactivated, never deleted; kind and system key fixed    |
| `payroll_employees`          | PY0   | S I U                           | → `staff_profiles (tenant_id, user_id)`; own-pay trigger |
| `payroll_structures`         | PY0   | S I                             | immutable versions by `effective_from`                   |
| `payroll_structure_lines`    | PY0   | S I                             | amount or basis points (exactly one)                     |
| `payroll_runs`               | PY1   | S I, U by column (status)       | one live MONTHLY run per month                           |
| `payroll_payslips`           | PY1   | S I, U by column; D while DRAFT | frozen once ISSUED (trigger); void only                  |
| `payroll_payslip_lines`      | PY1   | S I; D while DRAFT              | label and amount snapshots; source of each line          |
| `payroll_number_counters`    | PY1   | S I U                           | per tenant, series (PAYSLIP, ADVANCE) and year           |
| `payroll_payouts`            | PY2   | S I, U by column (void)         | deferred check: never more than the payslip              |
| `payroll_advances`           | PY3   | S I, U by column (settle, void) | deferred check: recovery never past the amount           |
| `payroll_advance_repayments` | PY3   | S I, U by column (void)         | cash paid back outside a payslip                         |
| `payroll_pf_openings`        | PY4   | S I, U by column (void)         | opening PF balances at go-live                           |
| `payroll_tax_years`          | PY4   | global, S (platform writes)     | only if the slab calculator is chosen (PY-24)            |

**Changed tables and enums:**

- `module_key` + `PAYROLL` (own migration); `PLATFORM_MODULES`, `platform_set_module`'s list,
  `UNPRICED_MODULES` (PY0). `payroll_paisa` and `invoice_line_kind` + `PAYROLL` at the S3 billing
  change, not here.
- `document_kind` + `PAYSLIP` (own migration) and a preset pair `payslip-header-bn/en`, if PY-28
  keeps the template header (PY1).
- New audit entities `payroll_*`; no change to `audit_logs` itself.

**New database roles:** none. **New definer functions:** none beyond `platform_set_module`'s new
list.

## Environment variables

None.

## What needs outside knowledge

Nothing here needs an account. These need a person who runs a real institute's payroll, or a tax
adviser, before the phase that uses them; until then the defaults are placeholders marked
"(verify)" in the seed and the docs.

| What                                                                  | Needed for | Who                                       |
| --------------------------------------------------------------------- | ---------- | ----------------------------------------- |
| The usual allowances in a private school's and a madrasa's pay        | PY0        | Owner, from two institutes' salary sheets |
| Rounding (whole taka?) and proration for a mid-month join or leave    | PY1        | Owner                                     |
| A bank's salary advice format (letter and file)                       | PY2        | Owner, from the institute's bank          |
| How schools deduct for absences and lates (basis, divisor, "3 lates") | PY3        | Owner, from two institutes                |
| Limits on deductions for non-teaching staff (Labour Act 2006)         | PY3        | A lawyer (with #30's questions)           |
| Festival bonus practice: which festivals, how much, eligibility       | PY4        | Owner                                     |
| MPO: what the institute pays itself, what the government pays         | PY4        | Owner, from an MPO school                 |
| Provident fund rates and rules (employee and employer share)          | PY4        | Owner, from an institute with a PF        |
| TDS on salaries: the current slabs, the employer's duties and forms   | PY4        | A tax adviser                             |
| A revenue stamp on salary receipts above some amount                  | PY1        | A tax adviser                             |

## Decisions for the owner

Nothing here is decided. The **blocks** column names the first phase that needs the answer.

| #     | Decision                              | Recommended default                                                                                                                                                                                                                                  | Blocks |
| ----- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| PY-1  | Module and billing                    | A new key `PAYROLL`, free (`UNPRICED_MODULES`) until the S3 billing change; then priced per active student like the other modules (alternative: a flat monthly price)                                                                                | PY0    |
| PY-2  | Who can be on payroll                 | Any staff profile, invited or active, so people who never sign in can be paid; "my payslips" needs a sign-in; attendance deductions need a tracked, active staff role                                                                                | PY0    |
| PY-3  | Who sees salaries                     | OWNER, ADMIN and ACCOUNTANT see every salary (they prepare and pay it); a teacher or staff member sees only their own issued payslips; guardians never                                                                                               | PY0    |
| PY-4  | Who approves a run                    | The OWNER only; a setting lets ADMINs approve too, but never a run that holds their own payslip                                                                                                                                                      | PY1    |
| PY-5  | Changing one's own pay                | Nobody changes their own employee record, structure, advance or payout account, or records a payout to themselves (service and trigger); an OWNER may, flagged on the approval screen (alternative: no exception, another OWNER or an ADMIN does it) | PY0    |
| PY-6  | Who changes where a salary goes       | OWNER and ADMIN only, audited with masked numbers, and listed on the next approval screen ("account changed since last month")                                                                                                                       | PY0    |
| PY-7  | The starting components               | Basic, house rent, medical and conveyance, plus the system ones, editable per institute **(verify the names)**                                                                                                                                       | PY0    |
| PY-8  | Pay scales and grades                 | Not modelled: per-person structures with "copy from" and a CSV import                                                                                                                                                                                | PY0    |
| PY-9  | MPO teachers                          | Record only the share the institute pays; the government's MPO share stays outside Jantrik **(verify)**                                                                                                                                              | PY4    |
| PY-10 | Rounding                              | Each computed line rounded half up to a whole taka (stored in paisa) **(verify)**; alternative: to the paisa                                                                                                                                         | PY1    |
| PY-11 | Joining or leaving mid-month          | Prorate by calendar days employed ÷ days in the month **(verify)**                                                                                                                                                                                   | PY1    |
| PY-12 | Attendance deductions on or off       | Off by default, switched on per person; needs ATTENDANCE on                                                                                                                                                                                          | PY3    |
| PY-13 | Days without device data              | Never deducted unless the preparer confirms them (a computed absence on a day no device recorded anything, or before the person's ID was on a device)                                                                                                | PY3    |
| PY-14 | LEAVE days                            | Paid; an unpaid day is entered as ABSENT with a reason until a leave register exists                                                                                                                                                                 | PY3    |
| PY-15 | Attendance corrected after approval   | The payslip keeps its snapshot; the next draft lists the difference; the preparer adds an adjustment or not (never automatic)                                                                                                                        | PY3    |
| PY-16 | Run lifecycle                         | DRAFT (recompute freely) → APPROVED (numbered, frozen); a draft can be cancelled; an issued payslip voided only with no live payout; corrections in a SUPPLEMENTARY run                                                                              | PY1    |
| PY-17 | Payslip numbers                       | One gap-free series per institute and calendar year, issued at approval: `PS-2026-000123`; advances `ADV-2026-0001`                                                                                                                                  | PY1    |
| PY-18 | Payout methods and dates              | CASH, BANK, BKASH, NAGAD, CHEQUE, recorded only; partial payouts allowed; dated today or up to 31 days back (audited)                                                                                                                                | PY2    |
| PY-19 | The bank advice                       | A printed letter plus a generic CSV; a bank's own format added as data once one is known **(verify)**                                                                                                                                                | PY2    |
| PY-20 | Advances and loans                    | Interest-free, fixed monthly instalments, capped by what fits in net; opening balances at go-live                                                                                                                                                    | PY3    |
| PY-21 | A cap on deductions                   | Net never below zero; whatever does not fit is carried and listed; a legal share-of-wages cap only after the lawyer answers **(verify)**                                                                                                             | PY1    |
| PY-22 | Festival bonuses                      | BONUS runs; the preparer picks who gets which festival's bonus; no religion stored for staff; amount and eligibility per run **(verify the usual rules)**                                                                                            | PY4    |
| PY-23 | Provident fund                        | Employee and employer shares as percents of basic, a PF register and opening balances; no PF investment, interest or loans **(verify the rates)**                                                                                                    | PY4    |
| PY-24 | Income tax (TDS)                      | An amount per person per month set by the institute; registers and a yearly statement; no slab calculator until the slabs are confirmed **(verify)**                                                                                                 | PY4    |
| PY-25 | SMS about salaries                    | None: no salary amount ever goes by SMS; staff see a line on their dashboard                                                                                                                                                                         | PY1    |
| PY-26 | Payouts in the fee closing            | No: a separate payroll payout list by day and method; a combined cash book belongs to a later accounts module                                                                                                                                        | PY2    |
| PY-27 | Madrasa salaries from a donation fund | No automatic link: the madrasa records a fund disbursement separately (as M-21 / #54's rule)                                                                                                                                                         | PY2    |
| PY-28 | Payslip header                        | The P8 template kind `PAYSLIP` (header and footer bands, the body drawn by payroll); without a template, the institute profile's header as on receipts                                                                                               | PY1    |
| PY-29 | Who prepares                          | OWNER, ADMIN and ACCOUNTANT prepare drafts and record payouts; only OWNER and ADMIN set up structures and give advances                                                                                                                              | PY0    |
| PY-30 | Sprint split                          | PY0–PY2 first (the smallest useful payroll); PY3 next; PY4 only after the "(verify)" answers                                                                                                                                                         | —      |

## How each phase runs

As Sprint 1's "How each phase runs": branch `feature/payroll-pyN-<name>` from an up-to-date
`main`, a detailed plan approved first, TDD task by task (a failing test committed before each
money rule), the full gates, then **two review rounds** (round 1 on the phase, round 2 on round 1's
fixes; money, database and privacy each time), the PR as a draft with green CI, a report. Tier C:
only the owner merges.

## Risks

- **Bangladesh rules.** Bonus shares, PF rates, MPO practice, deduction limits and tax slabs vary
  by institute and change with each budget. A wrong default changes data, not code, but a wrong
  amount on a payslip is money. Mitigation: PY4 waits for the owner's answers; tax is an amount
  the institute sets, not a calculation, until the slabs are confirmed; payroll.md says Jantrik is
  not tax advice.
- **Privacy.** Salaries are the most sensitive data a school keeps, and office computers are
  shared. Mitigation: the access rules and code scans above, `no-store` responses, masked account
  numbers, the raw-response test, "my payslips" own-only.
- **Insider fraud.** The most likely payroll fraud is a changed payout account or a self-raise.
  Mitigation: own-pay refusals in the database, OWNER approval with change flags, every change
  audited.
- **Attendance quality.** No real device has been tested yet (devices.md → Verify on the real
  device), and days without a row count as absent. Mitigation: deductions off by default, "no data"
  days never deducted unless confirmed, every deduction shown with its days before approval.
- **Scope.** Payroll is close to the fees module in size. If a detailed plan shows a phase bigger
  than a reviewer can hold, it splits (Sprint 1's rule).
- **Billing.** A new key changes invoices once priced; the billing test pins it free until the S3
  change.

## Size

**XL in total**, about the size of the fees module (step 9): PY0 M, PY1 L, PY2 M, PY3 L, PY4 M. The
smallest useful slice (PY0–PY2) is L.

## Sources

- In this repository: CLAUDE.md, docs/fees.md (money rules), docs/devices.md (staff attendance),
  docs/documents.md (printing, the marksheet's bands), docs/database.md (Fees, Staff attendance, the
  checklist), docs/auth.md (staff invitations, access inside a role), docs/platform.md (modules,
  billing), docs/backlog.md (module keys, the staff attendance items), docs/plans/sprint-1.md
  (global constraints, S3, S18), docs/plans/sprint-2-madrasa-pack.md (format, M-21),
  `packages/db/prisma/schema.prisma`,
  `packages/shared/src/{staff-attendance,fees,format,platform}.ts`,
  `apps/api/src/staff-attendance/staff-attendance.module.ts`, `apps/api/src/fees/fee-locks.ts`.
- Draft PRs read for patterns: #53 (the HIFZ key, `UNPRICED_MODULES`, the upsert in
  `platform_set_module`), #54 (donations' money rules and review rounds), #51 (the merge tiers),
  #58 (the export inventory).
- Bangladesh practice (festival bonuses, Boishakhi allowance, MPO, provident fund, TDS on
  salaries, the Labour Act, revenue stamps): general knowledge, not checked against an official
  source during this run; every such item is marked **(verify)**.
