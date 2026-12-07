# Payroll, item 4: the detailed build plan (4a, 4b, 4c)

**Status:** build plan for build program item 4 (7 Dec 2026). The sprint-level plan
[payroll.md](payroll.md) (PY-1 to PY-30) was **approved by the owner** with its recommended
defaults ([decisions-pending.md](../decisions-pending.md): "Plans: payroll (PY-1 to PY-30) …
approved; their 'verify' items wait for real samples"). This file is the detailed plan that
payroll.md asks for at each phase's start (exact tables, columns, migrations, TDD tasks). It does
not re-decide anything payroll.md decides; where it had to choose, the choice is recorded as
**PB-1…** in decisions-pending.md → "Build program item 4: payroll", each "decided alone (7 Dec
2026), for the owner to confirm".

**The owner's words (item 4):** "Staff and teacher salary (Tier C, money), from the approved
payroll plan: monthly pay, advances, deductions with reasons, increments, loans, which fund pays
it; payouts recorded only."

**Three stacked draft PRs, all Tier C** (money, a definer function, new tables; only the owner
merges):

| PR  | Scope                                                                                                                                                             | Branch                    | Stacked on                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------- |
| 4a  | PY0 + PY1: module PAYROLL, settings, components, employees, salary structures and increments, monthly runs, payslips, manual lines, arrears, sheet, "my payslips" | `feature/payroll`         | `feature/accounts-posting` (#80, itself on #78) |
| 4b  | PY2 + PY3's advances and loans: payouts (recorded only), bank advice, wallet lists, advances and loans with recovery and repayments                               | `feature/payroll-payouts` | 4a                                              |
| 4c  | "Which fund pays it": payroll money posts into the books through 3b's design                                                                                      | `feature/payroll-posting` | 4b                                              |

Why stacked on #80: (a) 4a redefines `platform_set_module`, and every redefinition must carry
every module of the latest definition (LESSON_EVAL and ACCOUNTS, #78) and be stacked on any open
PR that also redefines it (database.md → Daily lesson evaluation, "The rule for every later
change"); (b) 4c reuses 3b's posting (#80). When #78/#80 change, `origin/feature/accounts-posting`
is merged forward into 4a, then 4a into 4b, 4b into 4c (never a rebase).

**Not in item 4** (they wait for the "(verify)" answers in payroll.md): attendance-linked
deductions (PY3's first half: `StaffAttendanceMonthService`, PY-12 to PY-15) and PY4 (festival
bonuses, provident fund, TDS, MPO). Meanwhile a manual line covers a bonus or a TDS amount, with
its reason. No `attendance_deductions`, `pf_member_since` or TIN-based logic is built; the TIN is
stored only (optional, ASCII) because PY0 lists it.

**Migration band:** `20261207100000`–`20261207109999` (after 3b's `20261206220300`).

---

## Global rules (from payroll.md, unchanged)

- Integer paisa; percentages as basis points (1 % = 100). One rounding function
  (`roundPaisa`, PY-10: half up to a whole taka by default; the setting `PAISA` keeps paisa).
- Frozen after approval (a trigger for every role); void, never delete; gap-free numbers from a
  counter row in the same transaction (`PS-2026-000123`, `ADV-2026-0001`, PY-17), checked at
  commit (the counter's last number belongs to a row, as `voucher_counters_used`).
- Nobody changes their own pay (PY-5): the service answers 403 `OWN_PAY`, and a trigger compares
  the signed request context's user (`app_current_user_id()`, P1-J8) with the employee's user,
  allowing it only to a person with an ACTIVE OWNER membership (the PY-5 exception, flagged on the
  approval screen).
- Privacy: OWNER, ADMIN, ACCOUNTANT see salaries (PY-3); a person sees only their own ISSUED or
  VOID payslips; every payroll response `Cache-Control: no-store`; account and wallet numbers in
  audit rows masked to the last 4 digits; no salary in an SMS (PY-25), in another module's
  response or in a log.
- Code scans (`apps/api/src/payroll/payroll-scan.spec.ts`): the payroll tables (Prisma delegates
  `payroll*` and SQL `payroll_`) appear only under `apps/api/src/payroll` (and the posting reader
  in 4c, which is payroll's own file), by name or in brackets (`tx['payrollRun']`); nothing in
  `apps/api/src/payroll` imports an HTTP client (`axios`, `node-fetch`, `undici`, `fetch(`,
  `http`/`https`; statically, by `require` or by `import()`), the payments module or gateway code.
- Digits: Bangla digits for amounts, months, dates and counts in the bn UI; ASCII always for
  payslip and advance numbers, employee codes, account, routing and wallet numbers, TrxIDs and
  cheque numbers (`formatIdentifier`). `toAsciiDigits` on every typed number.
- No institute-type check; the usual components are data ("create the usual components").
- New screens in the v3 kit (docs/design.md); existing screens are not restyled (a field added to
  accounts setup in 4c, in its own style).

---

## 4a: module, setup, employees, structures, runs, payslips (PY0 + PY1)

### Migrations

1. `20261207100000_module_key_payroll`: `ALTER TYPE module_key ADD VALUE 'PAYROLL';` alone.
2. `20261207100100_payroll`: the 4a tables below, enums, RLS, grants, CHECKs, triggers.
3. `20261207100200_platform_module_payroll`: `platform_set_module` as `20261206220200` with
   `PAYROLL` added to the list (ATTENDANCE, FEES, EXAMS, HIFZ, DONATIONS, BOARDING, LESSON_EVAL,
   ACCOUNTS, PAYROLL); `CREATE OR REPLACE` as `jantrik_platform` (keeps the grants). No backfill:
   the upsert creates the row. Unpriced (`UNPRICED_MODULES`, PY-1).

### Enums

`payroll_component_kind` (EARNING, DEDUCTION, EMPLOYER), `payroll_calc` (FIXED,
PERCENT_OF_BASIC), `payroll_payout_method` (CASH, BANK, BKASH, NAGAD, CHEQUE; PY-18),
`payroll_employee_status` (ACTIVE, LEFT), `payroll_run_kind` (MONTHLY, BONUS, SUPPLEMENTARY),
`payroll_run_status` (DRAFT, APPROVED, CANCELLED), `payroll_payslip_status` (DRAFT, EXCLUDED,
ISSUED, VOID), `payroll_line_source` (STRUCTURE, MANUAL, ARREARS, ADVANCE_RECOVERY).

### Tables (all: `tenant_id`, forced RLS with the wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`, an index leading with `tenant_id`, composite foreign keys `ON DELETE RESTRICT ON UPDATE RESTRICT`, explicit grants)

**`payroll_settings`** (≤ 1 per institute; `UNIQUE (tenant_id)`)

| Column           | Type      | Rule                                            |
| ---------------- | --------- | ----------------------------------------------- |
| `admins_approve` | boolean   | default false (PY-4: OWNER only unless on)      |
| `rounding`       | text      | CHECK `TAKA` or `PAISA`, default `TAKA` (PY-10) |
| `payslip_note`   | text NULL | 1–300 characters after trimming                 |
| `updated_by_id`  | uuid NULL | the person (global user: a plain key)           |

Grants `SELECT, INSERT, UPDATE (admins_approve, rounding, payslip_note, updated_by_id,
updated_at)`. No settings row = the defaults (code). Proration is always by calendar days (PY-11;
no column until a second rule exists).

**`payroll_components`**

| Column                 | Type                   | Rule                                                                                                                                                   |
| ---------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name_bn`, `name_en`   | text, text NULL        | 1–60 after trimming; `UNIQUE (tenant_id, name_bn)`                                                                                                     |
| `kind`                 | payroll_component_kind | never updated (no UPDATE grant)                                                                                                                        |
| `calc`                 | payroll_calc           | the default for a new structure line                                                                                                                   |
| `default_amount_paisa` | int NULL               | 0 to ৳1 crore; only with FIXED                                                                                                                         |
| `default_basis_points` | int NULL               | 0–10000; only with PERCENT_OF_BASIC                                                                                                                    |
| `system_key`           | text NULL              | CHECK in (BASIC, ABSENCE, LATE, ADVANCE_RECOVERY, ARREARS, PF_EMPLOYEE, PF_EMPLOYER, TDS, FESTIVAL_BONUS); partial unique per institute; never updated |
| `taxable`              | boolean                | default false (PY4)                                                                                                                                    |
| `sort_order`           | int                    | 0–9999                                                                                                                                                 |
| `is_active`            | boolean                | deactivated, never deleted (no DELETE grant)                                                                                                           |

CHECK `payroll_components_basic`: `system_key = 'BASIC'` ⇒ `kind = EARNING AND calc = FIXED`;
`ARREARS` ⇒ EARNING; `ADVANCE_RECOVERY` ⇒ DEDUCTION. Grants `SELECT, INSERT, UPDATE (name_bn,
name_en, calc, default_amount_paisa, default_basis_points, taxable, sort_order, is_active,
updated_at)`. "Create the usual components" (PY-7, safe to repeat) makes মূল বেতন / Basic (BASIC),
বাড়ি ভাড়া / House rent (50 % of basic), চিকিৎসা ভাতা / Medical (৳500), যাতায়াত ভাতা / Conveyance
(৳300), বকেয়া / Arrears (ARREARS) and, from 4b, অগ্রিম কর্তন / Advance recovery (ADVANCE_RECOVERY)
(PB-2: only the system components item 4 uses; the amounts are placeholders, **verify**).

**`payroll_employees`** (one per staff profile on payroll, PY-2)

| Column                                        | Type                        | Rule                                                                                               |
| --------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------- |
| `user_id`                                     | uuid                        | composite FK → `staff_profiles (tenant_id, user_id)`; `UNIQUE (tenant_id, user_id)`; never updated |
| `employee_code`                               | text                        | `^[A-Z0-9][A-Z0-9-]{0,19}$`, `UNIQUE (tenant_id, employee_code)`                                   |
| `designation_bn`, `designation_en`            | text, text NULL             | 1–80                                                                                               |
| `joined_on`, `left_on`                        | date, date NULL             | `left_on >= joined_on`                                                                             |
| `status`                                      | payroll_employee_status     | CHECK `(status = 'LEFT') = (left_on IS NOT NULL)`                                                  |
| `payout_method`                               | payroll_payout_method       | default CASH                                                                                       |
| `bank_name`, `bank_branch`                    | text NULL                   | 1–80                                                                                               |
| `bank_account_no`                             | text NULL                   | `^[0-9A-Z-]{4,24}$`                                                                                |
| `bank_routing_no`                             | text NULL                   | `^[0-9]{9}$`                                                                                       |
| `wallet_no`                                   | text NULL                   | `^\+8801[3-9][0-9]{8}$`                                                                            |
| `tin`                                         | text NULL                   | `^[0-9]{12}$`                                                                                      |
| `account_changed_at`, `account_changed_by_id` | timestamptz NULL, uuid NULL | set by the service on every payout-account change (PY-6 flag)                                      |
| `created_by_id`                               | uuid                        |                                                                                                    |

CHECK `payroll_employees_payout_shape`: BANK needs `bank_name` and `bank_account_no`; BKASH and
NAGAD need `wallet_no`. Grants `SELECT, INSERT, UPDATE` (every column but `id`, `tenant_id`,
`user_id`, `created_by_id`, `created_at`). No DELETE. Trigger `payroll_employees_own_pay`
(BEFORE INSERT OR UPDATE): `payroll_own_pay_check(NEW.user_id)`.

**`payroll_own_pay_check(p_user uuid)`** (SECURITY INVOKER, `search_path` pinned): raises
`OWN_PAY` when `p_user = (SELECT app_current_user_id())` and that person has no ACTIVE OWNER
membership in the institute (memberships are readable through RLS). A context with no user (a job)
passes.

**`payroll_structures`** (immutable versions, PY0)

| Column           | Type      | Rule                                                               |
| ---------------- | --------- | ------------------------------------------------------------------ |
| `employee_id`    | uuid      | composite FK → `payroll_employees`                                 |
| `effective_from` | date      | the 1st of a month                                                 |
| `note`           | text NULL | 1–300                                                              |
| `created_by_id`  | uuid      |                                                                    |
| `created_xact`   | xid8      | default `pg_current_xact_id()`: lines only in the same transaction |

Grants `SELECT, INSERT`. The version in force for a month: the greatest `effective_from` ≤ the
month, ties by the latest `created_at` (a correction of a month is a newer version of the same
month, never an edit; PB-3). Trigger `payroll_structures_own_pay` (BEFORE INSERT): the employee's
user through `payroll_own_pay_check`.

**`payroll_structure_lines`**

| Column         | Type     | Rule                                |
| -------------- | -------- | ----------------------------------- |
| `structure_id` | uuid     | composite FK → `payroll_structures` |
| `component_id` | uuid     | composite FK → `payroll_components` |
| `amount_paisa` | int NULL | 0 to ৳1 crore                       |
| `basis_points` | int NULL | 0–10000                             |

CHECK exactly one of amount and basis points; `UNIQUE (tenant_id, structure_id, component_id)`.
Grants `SELECT, INSERT`. Trigger `payroll_structure_lines_guard`: only in the structure's own
transaction (`PAYROLL_STRUCTURE_FROZEN`); a BASIC line is an amount; a percent line is not BASIC.
The service requires exactly one BASIC line per version.

**`payroll_runs`**

| Column                                             | Type               | Rule                                                 |
| -------------------------------------------------- | ------------------ | ---------------------------------------------------- |
| `kind`                                             | payroll_run_kind   | MONTHLY or SUPPLEMENTARY from the API (BONUS is PY4) |
| `period`                                           | date               | the 1st of the month                                 |
| `title`                                            | text NULL          | 1–100                                                |
| `status`                                           | payroll_run_status | DRAFT → APPROVED or CANCELLED, once (trigger)        |
| `created_by_id`, `computed_at`                     | uuid, timestamptz  |                                                      |
| `approved_by_id`, `approved_at`                    | NULL               | set with APPROVED                                    |
| `cancelled_by_id`, `cancelled_at`, `cancel_reason` | NULL               | set with CANCELLED (reason 1–300)                    |

Partial unique index `payroll_runs_one_monthly`: `(tenant_id, period) WHERE kind = 'MONTHLY' AND
status IN ('DRAFT', 'APPROVED')`. Grants `SELECT, INSERT, UPDATE (title, status, computed_at,
approved_by_id, approved_at, cancelled_by_id, cancelled_at, cancel_reason, updated_at)`; no
DELETE. Trigger `payroll_runs_guard`: only DRAFT changes; APPROVED needs `approved_by_id` and every
non-EXCLUDED payslip ISSUED with a number (checked at commit by the deferred
`payroll_runs_approved_check`); an approver who is not an ACTIVE OWNER and holds a payslip in the
run → `OWN_PAY` (PY-4).

**`payroll_payslips`**

| Column                                                                                                              | Type                   | Rule                                                                |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------- |
| `run_id`, `employee_id`                                                                                             | uuid                   | composite FKs; `UNIQUE (tenant_id, run_id, employee_id)`            |
| `period`                                                                                                            | date                   | the run's (trigger)                                                 |
| `status`                                                                                                            | payroll_payslip_status | DRAFT, EXCLUDED (left out, with a reason), ISSUED, VOID             |
| `year`, `number`                                                                                                    | int NULL               | set exactly when ISSUED or VOID; `UNIQUE (tenant_id, year, number)` |
| `gross_paisa`, `deductions_paisa`, `employer_paisa`, `net_paisa`                                                    | int                    | ≥ 0; `net = gross − deductions`                                     |
| `shortfall_paisa`                                                                                                   | int                    | ≥ 0: deductions that did not fit (PY-21)                            |
| `days_in_month`, `days_paid`                                                                                        | int                    | 28–31; 0–days_in_month (PY-11)                                      |
| `structure_id`                                                                                                      | uuid NULL              | the version used                                                    |
| snapshots: `employee_code`, `name`, `name_bn`, `designation_bn`, `designation_en`, `payout_method`, `payout_masked` |                        | as printed (account masked to the last 4)                           |
| `exclude_reason`                                                                                                    | text NULL              | set exactly when EXCLUDED (1–300, or `NO_STRUCTURE`)                |
| `issued_at`                                                                                                         | timestamptz NULL       | with ISSUED                                                         |
| `voided_at`, `voided_by_id`, `void_reason`                                                                          | NULL                   | with VOID                                                           |

Grants `SELECT, INSERT, UPDATE` (the totals, snapshots, status, number, year, exclude, issue and
void columns), `DELETE`. Trigger `payroll_payslips_guard` (BEFORE INSERT, UPDATE, DELETE):
insert and delete only while the run is DRAFT (and a DRAFT or EXCLUDED payslip); a DRAFT or
EXCLUDED payslip changes only while the run is DRAFT (to ISSUED only with its number, in the
transaction that approves the run); ISSUED changes only to VOID (void columns only, reason
required); VOID never changes (`PAYROLL_PAYSLIP_FROZEN`).

**`payroll_payslip_lines`**

| Column                 | Type                   | Rule                                                            |
| ---------------------- | ---------------------- | --------------------------------------------------------------- |
| `payslip_id`           | uuid                   | composite FK                                                    |
| `line_no`              | int                    | 1–200; `UNIQUE (tenant_id, payslip_id, line_no)`                |
| `kind`                 | payroll_component_kind |                                                                 |
| `source`               | payroll_line_source    |                                                                 |
| `component_id`         | uuid NULL              | composite FK (STRUCTURE, ARREARS, ADVANCE_RECOVERY lines)       |
| `label_bn`, `label_en` | text, text NULL        | snapshots                                                       |
| `amount_paisa`         | int                    | 0 to ৳1 crore                                                   |
| `wanted_paisa`         | int                    | ≥ amount: what the line asked before the net-at-zero cap        |
| `basis_points`         | int NULL               | snapshot of a percent line                                      |
| `reason`               | text NULL              | MANUAL: required, 1–300 (the owner's "deductions with reasons") |
| `arrears_period`       | date NULL              | ARREARS: the month it pays (required exactly there)             |
| `created_by_id`        | uuid NULL              | MANUAL: who added it                                            |

Grants `SELECT, INSERT, DELETE`; no UPDATE. Trigger `payroll_payslip_lines_guard`: insert and
delete only while the payslip is DRAFT and its run DRAFT (`PAYROLL_PAYSLIP_FROZEN`); a MANUAL line
on the payslip of the person in the request context → `payroll_own_pay_check`.

**`payroll_number_counters`** (`UNIQUE (tenant_id, series, year)`; `series` CHECK in PAYSLIP,
ADVANCE): `next_value`, `issued_xact`; `payroll_number_counters_step` (starts at 2, moves by 1,
stamps the transaction) and the deferred `payroll_number_counters_used` (the last number belongs to
a payslip, from 4b also an advance: `PAYROLL_COUNTER_GAP`). Grants `SELECT, INSERT, UPDATE
(next_value, updated_at)`.

### The engine (`packages/shared/src/payroll.ts`, pure)

- `roundPaisa(numerator, denominator, rounding)`: half up to a whole taka (`TAKA`) or a paisa
  (`PAISA`), integers only (no float touches an amount; inputs stay below 2^53).
- `daysPaid(period, joinedOn, leftOn)`: calendar days employed in the month (PY-11).
- `computePayslip({ period, joinedOn, leftOn, rounding, lines, manual, arrears, recoveries })` →
  lines with `amountPaisa` and `wantedPaisa`, `grossPaisa`, `deductionsPaisa`, `employerPaisa`,
  `netPaisa`, `shortfallPaisa`, `daysInMonth`, `daysPaid`. Percent lines on the month's full basic;
  every structure line prorated by days paid ÷ days in the month and rounded once; manual lines as
  typed; deductions applied in order (structure, manual, recoveries), each reduced to what still
  fits so net never goes below zero (the rest is the shortfall, listed).
- `arrearsFor(...)`: for an approved month, what the structure now in force would have paid
  (earnings less structure deductions, same days) less what was paid (live payslips' STRUCTURE
  and ARREARS lines for that month); only a positive difference is proposed (PB-4).
- `previewString(payslips, flags)`: the canonical text of every payslip, line and total the
  approver sees, where each person's pay goes (method, masked account), each arrears line's month
  and the flags (sorted); the API hashes it (SHA-256, `createHash`) into the preview token (PB-7,
  PB-39).
- `payslipTooLarge(p)`: a gross above ৳2 crore or a line above ৳1 crore (422
  `AMOUNT_TOO_LARGE`, PB-42).
- Zod schemas and view types in `packages/shared/src/payroll-api.ts`.

### API (`apps/api/src/payroll`, module PAYROLL, `Cache-Control: no-store` on every route)

| Route                                                                                                                                                                                                         | Roles                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `GET payroll/setup` (settings, components, today)                                                                                                                                                             | OWNER, ADMIN, ACCOUNTANT                                                                                     |
| `PUT payroll/settings`, `POST payroll/components`, `POST payroll/components/defaults`, `PATCH payroll/components/:id`                                                                                         | OWNER, ADMIN                                                                                                 |
| `GET payroll/employees`, `GET payroll/employees/:id` (with structures), `GET payroll/staff` (profiles not yet on payroll)                                                                                     | OWNER, ADMIN, ACCOUNTANT                                                                                     |
| `POST payroll/employees`, `PATCH payroll/employees/:id`, `POST payroll/employees/:id/structures` (a version; `copyFrom` another employee's)                                                                   | OWNER, ADMIN                                                                                                 |
| `GET payroll/runs`, `POST payroll/runs` (MONTHLY or SUPPLEMENTARY), `GET payroll/runs/:id` (payslips, flags, proposals, the preview token), `POST payroll/runs/:id/recompute`, `POST payroll/runs/:id/cancel` | OWNER, ADMIN, ACCOUNTANT                                                                                     |
| `POST payroll/payslips/:id/lines` (manual, reason), `DELETE payroll/payslips/:id/lines/:lineId`, `POST payroll/payslips/:id/exclude` / `include`, `POST payroll/payslips/:id/arrears` (accept a proposal)     | OWNER, ADMIN, ACCOUNTANT                                                                                     |
| `POST payroll/runs/:id/approve {previewToken}`                                                                                                                                                                | OWNER (ADMIN if the setting allows; never with their own payslip)                                            |
| `POST payroll/payslips/:id/void {reason}`                                                                                                                                                                     | OWNER                                                                                                        |
| `GET payroll/payslips/:id`, `GET payroll/runs/:id/sheet`, `GET payroll/runs/:id/sheet/csv`                                                                                                                    | OWNER, ADMIN, ACCOUNTANT                                                                                     |
| `GET me/payslips`, `GET me/payslips/:id`                                                                                                                                                                      | any staff role with an employee record: own ISSUED and VOID only; another's id → 404; GUARDIAN/STUDENT → 403 |

- **Recompute** keeps the payslip rows (one per employee employed in the month), their MANUAL lines
  (a capped deduction's amount moves in place, PB-41), their accepted arrears months and their
  exclusions for a person's reason, and replaces every computed line; people no longer employed
  that month lose their draft payslip (manual lines with it; audited); someone whose month another
  run issued is left out (`PAID_ALREADY`, PB-36).
- **Approve**: in one transaction: the institute's approval lock (an advisory lock: one approval
  at a time, PB-35), the run's row `FOR UPDATE`, DRAFT checked, the approver allowed, the draft
  computed again, the preview token compared (409 `RUN_CHANGED`, nothing kept; the screen
  computes the run again), no own payslip (unless the OWNER), each non-excluded payslip with a
  gross above 0 numbered from the counter in employee-code order (gap-free), ISSUED; a payslip
  with gross 0 is EXCLUDED (`NOTHING_TO_PAY`); the run APPROVED. A run with nothing to issue →
  422 `RUN_EMPTY`.
- **The approval flags** (`GET payroll/runs/:id`): payout account changed since the last approved
  monthly run (before the first one: since the employee was added, PB-43), new on payroll, net moved more than 20 % from the last issued MONTHLY payslip, a structure
  version starting this month (the payslip's own structure, PB-43), manual lines, left out,
  pending arrears proposals, an OWNER's own payslip (PY-5).
- **Void** (OWNER, reason): an ISSUED payslip; the number stays used and prints VOID; from 4b only
  with no live payout (409 `PAYSLIP_PAID`).
- **SUPPLEMENTARY**: a run for a month and chosen employees (never the preparer, unless the
  OWNER: 403 `OWN_PAY`); it computes the structure only for an employee whose structure pay for
  that month no other run issued (a corrected payslip after a void), otherwise it starts empty for
  manual lines (PB-5, PB-36).
- Lock order (`payroll-locks.ts`): the request's advisory lock, the run row, the payslip rows by
  id, the employee rows by id, the counter.
- Audit entities: `payroll_settings`, `payroll_component`, `payroll_employee` (account numbers
  masked), `payroll_structure`, `payroll_run`, `payroll_payslip`, `payroll_payslip_line`; all
  `MONEY_MARKS` (7 years).

### Web (`/payroll`, v3 kit; bn first)

`/payroll` (runs, the month's state, create a run), `/payroll/setup` (settings, components),
`/payroll/employees` (list, add, edit, payout account), `/payroll/employees/[id]` (structures and
increments), `/payroll/runs/[id]` (the draft: payslips, manual lines with reasons, exclude,
arrears proposals, flags, approve; approved: numbers, void, print), `/payroll/runs/[id]/sheet`
(A4 landscape print + CSV), `/payroll/payslips/[id]/print` and `/payroll/runs/[id]/print` (A4,
black on white, the institute profile's header as the fee receipt: PB-6), `/me/payslips` and
`/me/payslips/[id]` (phone first). Navigation: "বেতন" under the money group for OWNER, ADMIN,
ACCOUNTANT; "আমার বেতন স্লিপ" for a staff person when PAYROLL is on.

### Tests (TDD: each failing test committed before its code)

1. `packages/shared/src/payroll.test.ts`: rounding half up (to the taka and to the paisa), days
   paid (a joiner, a leaver, both, February, a leap year), percent of basic, proration, manual
   lines, the net-at-zero cap and shortfall, the preview string's stability; properties over a
   seeded random set (net = earnings − deductions, net ≥ 0, the line order never changes a total,
   a month split at a leave and a rejoin adds up to the whole month within a taka per line,
   rounding stable), arrears.
2. `packages/db/test/payroll-rls.test.ts` (as `jantrik_app`): forced RLS of every table
   (two institutes), cross-tenant keys refused, grants (no DELETE of runs, employees, components,
   structures; no UPDATE of structures and lines), CHECKs (basis points, amounts, exactly one of
   amount and percent, codes ASCII, payout shapes, net = gross − deductions), own pay refused by
   the trigger (an ADMIN's own record, structure, manual line; an OWNER passes), structure lines
   only in their transaction, one live MONTHLY run per month (also two at once), a frozen ISSUED
   payslip and its lines, a draft's lines deletable and an approved run's not, payslip numbers
   gap-free under two concurrent approvals and a rollback, the counter's last number.
3. `apps/api/test/payroll.e2e-spec.ts`: roles (teacher, staff, guardian 403; module off 403;
   accountant reads but never sets up or approves), components and defaults, employees (own record
   refused, account change flagged and masked in audit), structures and increments, a run
   computed on known numbers, a joiner prorated, manual lines need a reason, exclusions, arrears
   proposed after a back-dated increment and accepted, approve with a stale token → 409, ADMIN
   approving with their own payslip → 403, numbers, void, a SUPPLEMENTARY run after a void, the
   sheet and its CSV bytes, "my payslips" (own only, another's 404, drafts absent, guardian 403),
   `no-store`, audit rows for every write.
4. `apps/api/src/payroll/payroll-scan.spec.ts`: the code scans.
5. `packages/db/test/platform-billing.test.ts` (PAYROLL off every invoice), `platform-institutes`
   (PAYROLL switches for an institute made before it, LESSON_EVAL and ACCOUNTS still do),
   `provision.test.ts`, `schema-safety.test.ts` (the eight tables), `exit-classification.test.ts`.

### Review round 1 of #81 (7 Dec 2026, PB-35 to PB-45)

- Migration `20261207100250_payroll_review` (no table or column): `payroll_settings_guard` (only
  an ACTIVE OWNER changes `admins_approve`); `payroll_runs_guard` again with who approves (the
  person named: an ACTIVE OWNER, or an ACTIVE ADMIN with `admins_approve`);
  `payroll_runs_approved_check` again (a CANCELLED run holds no ISSUED or VOID payslip); the
  deferred `payroll_payslips_issued_check` (an issued payslip's run is APPROVED; the employee row
  locked `FOR NO KEY UPDATE`; one ISSUED payslip with a structure per person and month,
  `PAYROLL_PAID_TWICE`; one ARREARS line on an ISSUED payslip per person and arrears month,
  `PAYROLL_ARREARS_TWICE`); `payroll_payslips_own_pay` (leaving out or putting back for a
  person's reason); `UPDATE (amount_paisa, updated_at)` on lines with `payroll_payslip_lines_amount`
  (nothing else moves; a draft only) and the deferred `payroll_payslip_lines_cut` (cut below what
  was wanted only at net 0); `payroll_payslip_lines_guard` again (a draft payslip of a person not
  employed in its month goes with its manual lines, whoever computes). 4a's counter check knows
  PAYSLIP numbers only; 4b's `20261207100300` redefines it for ADVANCE numbers.
- API: the approval lock and recompute; `PAID_ALREADY` for every run kind; arrears of a month
  issued once (PB-37); owner-only `adminsApprove` (403 `OWNER_ONLY`; `canSetApprovers` in the
  setup); a supplementary run never names the preparer; `AMOUNT_TOO_LARGE`; the sheet's
  `designationEn`.
- Web: on `RUN_CHANGED` the run screen computes the run again and says so; the payslip shows
  what a cut deduction wanted and the month's shortfall (PB-45); the admins-approve switch is the
  owner's.

### Review round 2 of #81 (7 Dec 2026, PB-63 to PB-66)

- Migration `20261207100260_payroll_review_arrears` (no table or column):
  `payroll_payslips_issued_check` again with `PAYROLL_ARREARS_PAID` (a month's pay from a
  structure is never issued while that month's arrears stand issued on another payslip).
- API: a payslip whose month's arrears a later payslip paid is voided only after it (409
  `ARREARS_PAID_LATER`); a typed reason is never an engine reason (422 `RESERVED_REASON`); an
  employer's share or a shortfall above ৳2 crore is `AMOUNT_TOO_LARGE`; the Bangla sheet CSV's
  status in Bangla; a payslip computed to what it holds is not written again and the computed
  lines go in one insert (approving 300 people: about 2.6 s locally, from 7.9 s). Tests: two
  approvals at once of runs paying the same month or the same arrears (200 and 409, never a 500).
- Tests: `packages/db/test/payroll-guards-rls.test.ts`, `apps/api/test/payroll-review.e2e-spec.ts`,
  `packages/shared/src/payroll.test.ts` (the preview string's new parts, too large, February and a
  31-day month by hand), the e2e proration in literal numbers, the scans' new samples, Playwright
  (a payslip with a shortfall on paper).

---

## 4b: payouts, advances and loans (PY2 + PY3's second half)

### Migration `20261207100300_payroll_payouts`

(After review round 1 of #81, `20261207100310_payroll_review_lines` redefines the lines guard with
this migration's recovery rule and 4a's review exemption for a leaver's draft payslip. After review
round 1 of #82, `20261207100320_payroll_payouts_review` adds the advance's request id, the
repayments' TrxID index, the wallet TrxID CHECKs, and redefines the advance check and the guards of
advances, payouts, repayments and lines: decisions PB-46 to PB-62.)

**`payroll_advances`**: `employee_id`; `kind` (`payroll_advance_kind`: ADVANCE, LOAN);
`year`, `number` (`ADV-2026-0001`, the ADVANCE counter, `UNIQUE (tenant_id, year, number)`);
`amount_paisa` (1 to ৳1 crore); `instalment_paisa` (1 to amount; an ADVANCE's instalment is its
amount); `first_period` (the 1st of a month); `given_on`; `opening` (an advance from before
Jantrik: no payout) and `opening_recovered_paisa` (0 to amount − 1; 0 unless opening); `reason`
(1–300); `status` (`payroll_advance_status`: ACTIVE, SETTLED, VOID); `settled_at`; `voided_*`;
`created_by_id`. Grants `SELECT, INSERT, UPDATE (status, settled_at, voided_at, voided_by_id,
void_reason, updated_at)`. Triggers: own pay (`payroll_own_pay_check`); status: ACTIVE ↔ SETTLED
only as the recovered total says, ACTIVE → VOID only with nothing recovered in Jantrik; the
deferred `payroll_advances_recovered_check`: recovered (opening + recovery lines of live ISSUED
payslips + live repayments) never above the amount (`PAYROLL_ADVANCE_OVER`).

**`payroll_payouts`**: exactly one of `payslip_id` and `advance_id` (CHECK); `employee_id`;
`amount_paisa` (> 0); `method` (payroll_payout_method); `reference` (upper case, ASCII,
`^[A-Z0-9][A-Z0-9/-]{3,39}$`; required for BKASH, NAGAD, BANK, CHEQUE); `paid_on` (never after
today, at most 31 days back: the service; PY-18); `account_masked` (a snapshot, last 4);
`client_request_id` (`UNIQUE (tenant_id, client_request_id)`); `batch_id` (pay many at once);
`recorded_by_id`; `status` (ACTIVE, VOID) and `voided_*`. Partial unique `(tenant_id, method,
reference) WHERE status = 'ACTIVE' AND method IN ('BKASH', 'NAGAD')` (TrxIDs as fees). Grants
`SELECT, INSERT, UPDATE (status, voided_at, voided_by_id, void_reason, updated_at)`. Triggers:
void only, once; own pay (`payroll_own_pay_check` on the payslip's employee's user); the deferred
`payroll_payouts_check`: a payslip's payout only to an ISSUED payslip and its live payouts never
above its net (`PAYROLL_OVERPAID`); an advance's payout never above its amount, never for an
opening one.

**`payroll_advance_repayments`**: `advance_id`, `amount_paisa` (> 0), `method` (CASH, BANK,
BKASH, NAGAD), `reference`, `paid_on`, `client_request_id` (unique), `recorded_by_id`, `status`,
`voided_*`. Grants `SELECT, INSERT, UPDATE (void columns)`. Void only; covered by the recovered
check.

`payroll_payslips_guard` gains: VOID only while the payslip has no live payout
(`PAYROLL_PAYSLIP_PAID`). `payroll_number_counters_used` gains the ADVANCE series.

### Rules

- **Payouts recorded only:** nothing is sent anywhere; the code scan holds. Partial payouts; a
  payslip's state is derived (unpaid, part paid, paid). A retry with the same `clientRequestId`
  returns the same payout (`replayed: true`; another body → 422 `IDEMPOTENCY_MISMATCH`).
- **TrxIDs:** typed loosely (spaces, lower case, Bangla digits), stored upper case; unique among
  live BKASH/NAGAD payouts per method under a per-TrxID advisory lock; free again after a void.
- **Pay many at once:** chosen payslips of a run, each paid its remaining net, one method, one day,
  one transaction, idempotent by `batchId` (all or nothing).
- **The bank advice:** `GET payroll/runs/:id/bank-advice` (BANK payslips: name, account,
  routing, bank, branch, the amount left to pay; a printed letter to the institute's bank) and
  `…/bank-advice/csv` (generic: `employee_code,name,bank,branch,account_no,routing_no,amount`;
  UTF-8 with a BOM, ASCII digits, formula-safe; PY-19 **verify a bank's format**); the bKash and
  Nagad lists `GET payroll/runs/:id/wallet-list?method=BKASH` (+ CSV). The full account numbers
  appear only on these OWNER/ADMIN/ACCOUNTANT pages, never in audit rows.
- **Advances and loans (PY-20):** OWNER and ADMIN give them (never to themselves); giving one
  records its payout in the same transaction (method, day); an opening balance at go-live has no
  payout and states what was already recovered. Interest-free; fixed instalments.
- **Recovery:** each MONTHLY draft adds an ADVANCE_RECOVERY line per ACTIVE advance whose
  `first_period` ≤ the month: the smaller of the instalment and what is left (amount − recovered,
  counting other DRAFT runs' lines of the same month as not recovered), then capped by what fits
  in the net (the shortfall listed). Approval settles an advance whose recovered total reaches its
  amount; a payslip's void gives its recovery back (SETTLED → ACTIVE).
- **Cash repayments** (ACCOUNTANT too): recorded against an advance, never above what is left;
  void only (OWNER, ADMIN).
- **Void an advance** (OWNER, ADMIN): only with nothing recovered in Jantrik; voids its payout.
- The run screen shows each payslip's paid and left, the run's totals and "x of y paid"; the
  payout list by day, method and recorder (PY-26: separate from the fee closing).

### Tests

- `packages/db/test/payroll-payouts-rls.test.ts`: RLS and grants of the three tables; overpay
  refused at commit under two concurrent payouts as `jantrik_app`; a payout to a DRAFT or VOID
  payslip refused; void only, once; a payslip with a live payout not voidable; TrxID unique among
  live, free after a void; advances: recovered never above the amount (concurrent repayments),
  numbers gap-free, own pay refused, status rules.
- `packages/shared/src/payroll.test.ts`: recovery never past what is left, capped by the net,
  properties.
- `apps/api/test/payroll-payouts.e2e-spec.ts`: a payout and a retry, partial payouts, the
  overpay refused, TrxID rules, void then pay again, pay many (all or nothing, replay), the bank
  CSV's bytes for a fixture, the wallet list, own payslip refused, roles; an advance and a loan
  given and recovered over months, capped by the net, settled, a void of a payslip giving the
  recovery back, cash repayments, an opening balance, own advance refused, audit.

---

## 4c: which fund pays it (payroll posts into the books)

### Migration `20261207100400_payroll_posting`

- `payroll_employees.paying_fund_id` (NULL = the General fund) and `payroll_payslips.fund_id`
  (set at the draft from the employee's default; a draft may override it, audited and flagged on
  the approval screen; frozen with the payslip): composite FKs → `account_funds (tenant_id, id)`.
  The fund is a reference only: payroll reads funds through `AccountsFundsReader` (an exported
  accounts service), never `account_funds` itself.
- `account_funds.pays_salaries boolean NOT NULL DEFAULT false`: accounts has no rule about
  salaries from a restricted fund, so a restricted fund pays salaries only when this flag is on
  (default off: zakat stays safe); an unrestricted fund always may. Set in accounts setup
  (OWNER/ADMIN, audited). Grants `UPDATE (pays_salaries)`.
- `posting_map_kind` + `PAYROLL_COMPONENT`, `PAYROLL_DEDUCTIONS`, `PAYROLL_PAYABLE`,
  `PAYROLL_ADVANCES`; `accounts_posting_maps.payroll_component_id` (composite FK →
  `payroll_components`), the shape CHECK extended, a partial unique per component and one per
  other payroll kind.
- The default chart gains **2002 salaries payable** (PAYABLES group, `SALARIES_PAYABLE`) and
  **4302 salary deductions and fines** (OTHER_INCOME, `SALARY_DEDUCTIONS`) as data
  (`accounts-chart.ts`); provisioning and a books start copy them. An institute whose books started
  before has neither: its maps screen offers "create the account" (or pick one) for each; until
  then its payroll events are HELD (MAPPING) with that reason. No backfill of any institute's data.

### Events (`apps/api/src/payroll/payroll-money-events.ts`, read only, a page at a time, as 3b's readers)

| Event (source key)              | Voucher, dated                     | Lines (in the payslip's fund)                                                                                                                                                       |
| ------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payroll-payslip:<id>` (issued) | journal, the approval day          | Dr each earning's expense (component map; default salaries 5001); Cr salaries payable (net); Cr staff advances (recoveries); Cr salary deductions (structure and manual deductions) |
| `payroll-payout:<id>` (payslip) | payment, its paid day              | Dr salaries payable; Cr the method's money account (3b's METHOD maps; CHEQUE → BANK)                                                                                                |
| `payroll-payout:<id>` (advance) | payment, its paid day              | Dr staff advances; Cr the method's money account (the employee's paying fund)                                                                                                       |
| `payroll-repayment:<id>`        | receipt, its paid day              | Dr the method's money account; Cr staff advances                                                                                                                                    |
| `…-void:<id>` of each           | the reversal, dated the void's day | 3b's mirror                                                                                                                                                                         |

- **Per payslip, not per run (PB-9):** a payslip is voided alone, and 3b's database rule needs a
  reversal to be the exact mirror of one posted voucher; per run and fund would leave a void with
  nothing to mirror.
- Employer lines (EMPLOYER components) are not posted (PY4's PF decides where they go). A payslip
  with gross 0 has no event.
- 3b's machinery unchanged: `accounts_postings` once per source key; after commit through the
  queue (the audit observer knows the payroll entities), before reports, "Post now", nightly;
  HELD with its reason (LOCKED, FUND_BALANCE_LOW, BOOK_LOW, RESTRICTED (a restricted fund without
  `pays_salaries`), MAPPING, ERROR) and the banner says so; BEFORE_START skips; ACCOUNTS off posts
  nothing and a later switch-on catches up from the books' start. A payroll write never waits for
  or fails because of a posting.
- `AccountsPostingService` reads payroll's events through `PayrollMoneyEvents` (exported by the
  payroll module, CLAUDE.md rule 4), as it reads fees' and donations'.

### Tests

- `packages/shared/src/accounts-posting.test.ts`: payroll keys, default maps, the journal's lines
  (balanced by construction), reversed lines.
- `packages/db/test/accounts-posting-rls.test.ts`: the new map kinds' shape, `pays_salaries`
  grant, a payslip's fund cross-tenant refused.
- `apps/api/test/payroll-posting.e2e-spec.ts`: a whole run approved and paid on known numbers →
  the vouchers' lines and **the trial balance** (expected figures typed in the test, not
  recomputed); idempotent posting and a replayed job; a partial payout; a recovery; a payslip's
  void reversed; a payout's void reversed; a short fund HELD (FUND_BALANCE_LOW) and shown in the
  status, then released after a fund transfer; a restricted fund refused for an employee or
  payslip, then allowed by `pays_salaries`; ACCOUNTS off: the payroll writes succeed and nothing
  posts, then a switch-on catches up; a payroll write succeeds while posting throws (accounts
  "down").
- `apps/web/e2e/payroll.spec.ts` (CI only): prepare and approve a run, record a payout, see it in
  the cash book.

---

## Docs (each PR updates its part)

`docs/payroll.md` (new), `docs/database.md` → Payroll, `docs/exit.md` (every new table
classified: INSTITUTE, counters WORKING), `docs/platform.md` (the module, unpriced),
`docs/accounts.md` → Posting (4c), `docs/decisions-pending.md` → Build program item 4 (PB-1…; PY-26
and PY-27 superseded by 4c), `docs/reports/build-program.md` (item 4).

## Size and order

4a is the largest (L): migrations and RLS tests first, then the engine, then the API, then the
screens. If the turns run short, each PR is committed and pushed at a green step, and the report
says exactly where it stopped. 4c may fold into 4b if 4b turns out small (not expected).
