# Sprint 2, madrasa pack phase 2: donations (lillah, zakat) and boarding (implementation plan)

**Status: detailed plan (night run 2026-11-29), written and (for 2a) built in the same run at the
owner's request. Tier C: money. Only the owner merges; every PR stays a draft.** The owner's brief
of 29 Nov 2026 (night run, priority 3) says: "Madrasa pack phase 2: boarding and food (seats, meal
plans, monthly charges into fees), and lillah/zakat/donation accounts kept separate from fees.
Money code: two review rounds."

It details the sprint-level plan [sprint-2-madrasa-pack.md](sprint-2-madrasa-pack.md) (#15): its M4
(donations) and M5 (boarding), with review focus 1 (zakat leaks) and 4 (boarders charged wrongly).
It follows the format and the decisions of [phase 1](sprint-2-madrasa-phase-1.md) (MP-1 to MP-32,
MH-1 to MH-9). The owner's two items are two PRs, stacked on phase 1:

| PR  | Branch                         | Scope                                                    | Migrations band  | Base                                                                    |
| --- | ------------------------------ | -------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------- |
| 2a  | `feature/madrasa-2a-donations` | M4: funds, donors, donations, disbursements, transfers   | `202611291300xx` | `feature/madrasa-1c-hijri` (1a, 1c; 1b merged later by the coordinator) |
| 2b  | `feature/madrasa-2b-boarding`  | M5: rooms, seats, meal plans, boarding dues through fees | `202611291400xx` | 2a after its two review rounds                                          |

Decisions taken alone are **MD-1 to MD-24** (donations) and **MB-1 to MB-16** (boarding) at the
end; each is also in [decisions-pending.md](../decisions-pending.md) as "decided alone (night run
29 Nov 2026), for the owner to confirm".

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this
> plan task by task (the night run forbids subagents; the coordinator runs the reviews). Steps use
> checkbox (`- [ ]`) syntax for tracking.

**CLAUDE.md, three notes.**

- **Hostel is outside the MVP.** CLAUDE.md says "Do NOT build hostel, transport, AI tutor, virtual
  labs yet". Boarding (2b) is a hostel. It is planned and will be built because **the owner asked
  for it explicitly** in the brief above (the sprint plan's decision M-1 asked exactly this). It is
  kept light (MB-1): seats, meal plans, monthly charges and meal absences; no inventory, kitchen or
  purchasing.
- **Approval first.** CLAUDE.md asks for a plan and the owner's approval before any database or
  money change. The owner's brief asks for the plan and the build in one run, so this plan is the
  first commit of PR 2a and the build follows it (as MP-30). Money PRs are **Tier C**: only the
  owner merges, after two review rounds by the coordinator.
- **Modules talk through service interfaces.** Boarding charges become fee dues through a fees
  service interface (2b), never by writing `fee_dues` from the boarding module.

**Goal:** a madrasa records every taka a donor gives into the right fund (zakat, lillah, general
or its own), prints a numbered receipt per fund, spends from each fund with a record of who
received it, moves money between funds only where allowed, and can show at any time that zakat and
lillah stayed what they are (2a). Its boarders get a seat and a meal plan, and their boarding and
meal charges appear as ordinary monthly fee dues exactly for the months they held a seat (2b).

**Architecture:** donations are a module (`DONATIONS`) with six tenant tables under forced RLS.
Every money rule of fees is copied (integer paisa, gap-free receipt numbers, void instead of delete,
idempotent writes, audit), and **fund separation is enforced by the database**: triggers refuse a
transfer out of a restricted fund, a restricted disbursement without a beneficiary, any operation
or void that would take a fund below zero, and any change to a fund's kind or its restriction.
Boarding is a module (`BOARDING`) with its own tables; its charges are fee heads with an audience
(`BOARDERS`, `MEAL_PLAN`), and the fees due generator asks the boarding module, through a service
interface, who held a seat on each due date.

**Tech stack:** unchanged (NestJS, Prisma 7 / PostgreSQL 16, Next.js 16 with the v3 kit,
next-intl, zod 4, Vitest, Playwright). No new dependency (the property test uses a small seeded
PRNG written in the test, not a library).

---

## What exists today (verified at `feature/madrasa-1c-hijri` = `206744f2`, 29 Nov 2026)

- **Fees** ([fees.md](../fees.md), `apps/api/src/fees`):
  - `fee_payments.student_id` is `NOT NULL`: a fee payment always belongs to a student, so a
    donation from someone who is not a student cannot be a fee payment (the sprint plan's reason
    for separate tables).
  - Receipt numbers: `fee_receipt_counters (tenant_id, year)` upserted inside the payment's
    transaction (`FeeCollectionService.nextReceiptNo`), so a rolled-back payment gives its number
    back; tested with 30 concurrent payments and 5 rolled back (`fees-collect.e2e-spec.ts`
    "receipt numbers stay gap-free…", `fees-payments-rls.test.ts`).
  - Voids: `fee_payments_void_only` trigger (ACTIVE → VOID once), column-level UPDATE grants on the
    void columns only, no DELETE grant, `void` CHECK (all void fields set exactly when VOID).
  - Idempotency: `client_request_id` unique per tenant; a retry returns the same receipt
    (`replayed: true`), the same id with other details is 422 `IDEMPOTENCY_MISMATCH`.
  - Daily closing per collector and method; a void is deducted on the day it is made.
  - Receipt component `apps/web/src/components/fees/receipt.tsx` (A5 / 80 mm, `.print-area`,
    named `@page` rules, black on white, amounts in words with `amountInWords`).
  - The due generator: `planStudentDues` in `packages/shared/src/fees.ts` (pure), called by
    `FeeDuesService.ensureForStudents` with `insert … on conflict do nothing` on (student, head,
    year, period). Heads have `frequency` (MONTHLY with a `due_day` 1–28, PER_TERM, YEARLY,
    ONE_TIME) and amounts per class level / group. Every head today applies to every enrolled
    student who has an amount (2b adds the audience).
- **Module keys** (1b's pattern, branch `feature/madrasa-1b-hifz`, not yet merged here):
  - `ALTER TYPE module_key ADD VALUE 'HIFZ'` alone in its migration (`20261129110000`).
  - `platform_set_module` re-created (CREATE OR REPLACE as `jantrik_platform`, same signature)
    with `HIFZ` in its list (`20261129110200`); it upserts the `tenant_modules` row, so **no
    backfill**: an institute without a row has the module off.
  - `PLATFORM_MODULES` + `HIFZ`, `UNPRICED_MODULES = ['HIFZ']` (never on an invoice until the S3
    billing change, MP-14), `ModuleKey` in `packages/shared/src/api.ts`, the platform screens'
    "free for now" line, the audit list's module names.
  - `provisionTenant` creates a `tenant_modules` row for **every** `ModuleKey` value, so a new
    institute gets a DONATIONS row (off unless asked).
- **The demo madrasa** `nur-madrasa` (1a): QAWMI, modules ATTENDANCE and EXAMS, an owner
  (`01331000001`, password login in the specs) and an ustad (`01331000002`), twelve students. 1b
  adds HIFZ and three Hifz students. No accountant, no fees.
- **Error mapping:** `PrismaErrorFilter` maps P2002 to 409 `DUPLICATE`, deadlocks and lock
  timeouts to 409 `BUSY`; a trigger's `RAISE` reaches the client as a 500 unless the service
  checked first. So every database rule below is also checked by the service first, under the
  same locks, with a clear error code; the triggers are the safety net.
- **docs/database.md** still holds two copies of itself (phase 1's note); 2a adds its section to
  the second (current) copy only.

## Global constraints (both PRs)

- **Money:** integer paisa (`int`, one entry at most ৳1 crore = 1 000 000 000 paisa, as fees);
  sums are `bigint` in SQL and `number` in TypeScript (far below 2^53). Never a float.
- **Void, never edit or delete:** money rows have no DELETE grant and UPDATE only on their void
  columns; a trigger allows ACTIVE → VOID once and keeps the money columns unchanged.
- **Gap-free receipts:** a counter row upserted in the same transaction as the money row.
- **Idempotent writes:** every money write carries a `clientRequestId` (new per attempt; a retry
  reuses it), checked under an advisory lock on that id, so two retries in flight never both write.
- **Audit:** every create, update and void (`AuditService.record`, in the request transaction).
- **Every new tenant table:** `tenant_id`, `@@unique([tenantId, id])`, composite
  `ON DELETE RESTRICT ON UPDATE RESTRICT` foreign keys to tenant tables, an index leading with
  `tenant_id`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, the wrapped `tenant_isolation` policy
  (`(SELECT app_current_tenant_id())`), explicit minimal grants, CHECKs, an entry in
  `schema-safety.test.ts` and an isolation test (database.md → "Checklist").
- **No institute-type checks:** donations and boarding are modules any institute may switch on (a
  school with a hostel, a madrasa without one). The kinds of funds are data of the module.
- **Digits:** amounts, counts and dates in Bangla digits in the bn UI; receipt numbers, seat labels,
  phone numbers and transaction references are identifiers (ASCII).
- **Strings** via next-intl keys in bn and en; screens use the v3 kit; light theme first, good on a
  360–390 px phone, never forced dark.
- **Tests first** for every money rule (a failing test committed before the code where practical).

## Review focus (for the coordinator's two review rounds)

1. **2a, zakat leaks into another fund** (the sprint plan's focus 1). Through a transfer, a
   disbursement booked to the wrong fund, a voided donation that still counts, or a void that takes
   money out. Expected: the database refuses every transfer out of a restricted fund (tested as
   `jantrik_app`, bypassing the API); a fund's restriction can never be lifted and its kind never
   changes; every fund's balance equals its donations minus disbursements plus transfers in minus
   transfers out, voids excluded (property test over random operations); no operation and no void
   ever takes a fund below zero, also under concurrency.
2. **2a, receipt numbers.** Gap-free per fund and year under concurrency and rollback; a retried
   request returns the same receipt; void twice refused.
3. **2a, RLS and grants** of the six tables, as `jantrik_app` in two institutes; no DELETE; the
   column grants.
4. **2b, boarders charged for months they were not boarders, or not charged** (the sprint plan's
   focus 4). Expected: a boarding due exists for a month exactly when the student held a seat on
   that month's due date (join and leave mid-month tests, both sides of the due day; a room change;
   a gap; an end back-dated over a generated due).
5. **2b, capacity:** never more live seats in a room than its capacity on any day, under
   concurrent allotments.

---

## PR 2a: lillah, zakat and donation funds

### 2a. What it adds

- **Module `DONATIONS`** (MD-1), switched on by the platform like HIFZ; free until the S3 billing
  change (MD-2: `UNPRICED_MODULES`, no price column, no invoice line).
- **Funds** (`donation_funds`): name (bn, optional en), kind (`ZAKAT | LILLAH | SADAQAH | GENERAL |
CONSTRUCTION | HIDES | OTHER`, MD-3), a receipt prefix (1–4 capital letters, unique per
  institute, never changed: MD-6), **restricted** (ZAKAT and LILLAH always; any other fund may be
  made restricted; never lifted: MD-4), active or deactivated (never deleted). "Create the usual
  funds" makes যাকাত তহবিল (Z), লিল্লাহ তহবিল (L) and সাধারণ দান (G) when missing (MD-5).
- **Donors who are not students** (`donors`): a name (as typed, any script), an optional phone
  (E.164), optional address and note; no link to students or guardians (MD-8). A donation may also
  be anonymous (no donor).
- **Donations** (`donations`): fund, donor (optional), amount, method (`CASH | BKASH | NAGAD | BANK
| OTHER`), reference (TrxID, cheque or bank reference; required for bKash and Nagad, none for
  cash), note, the day received (today, from the server: MD-10), the collector, a receipt number
  **per fund and calendar year** (`Z-2026-000012`, MD-7), void with a reason.
- **Disbursements** (`fund_disbursements`): fund, amount, the day paid (today), purpose (text), a
  beneficiary (a student of the institute, or a name), note; **a restricted fund's disbursement
  needs a beneficiary** (MD-12). Void with a reason.
- **Transfers** (`fund_transfers`): from one fund to another, amount, reason; **never out of a
  restricted fund** (into one is allowed). Void with a reason (MD-14).
- **No fund below zero** (MD-13): a disbursement, a transfer out, or the void of a donation or of a
  transfer in that would leave the fund below zero is refused (409 `FUND_BALANCE_LOW`).
- **Printable receipts** (A5 / 80 mm), with the fund's name, the receipt number, the donor's name
  (never their phone: MD-9), the amount in figures and words, the method and reference, the
  collector, VOID with the reason.
- **Reports:** the funds overview (balance, this month in and out), a fund statement for a period
  (opening balance, each entry, closing balance; voided entries listed but not counted; CSV), and
  the donations daily closing per collector, method and fund (MD-16).
- **The demo madrasa** gets DONATIONS, an accountant, the usual funds, donors and a month of
  entries (one voided donation, a zakat disbursement to a student, a general → lillah transfer).

### 2a. Who does what (MD-15)

| Who               | May                                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| OWNER             | everything below                                                                                                       |
| ADMIN             | funds setup, donors (create, edit), donations (record, void), disbursements and transfers (record, void), every report |
| ACCOUNTANT        | donors (create, search; phones masked), record donations, print receipts, reports, their own closing                   |
| TEACHER, GUARDIAN | no donations route at all (403)                                                                                        |

Donor phones are personal data: an accountant sees them masked (`018•••••101`, as fees, decision
#19) and only a whole number searches by phone.

### 2a. Database

Migrations (band `202611291300xx`; each created with `migrate dev --create-only` against the
scratch DB `jantrik_s27m2a_test`, renamed into the band, hand-written SQL appended):

1. **`20261129130000_module_key_donations`**: `ALTER TYPE "module_key" ADD VALUE 'DONATIONS';`
   alone (a new enum value cannot be used in the transaction that adds it).
2. **`20261129130100_donations`**:
   - Enums `donation_fund_kind`, `donation_method`, `donation_entry_status` (`ACTIVE`, `VOID`).
   - **`donation_funds`**: id, tenant_id, kind, name_bn, name_en (nullable), receipt_prefix,
     restricted, is_active (true), sort_order (0), created_by_id → users, timestamps.
     Unique `(tenant_id, id)`, `(tenant_id, receipt_prefix)`, `(tenant_id, name_bn) WHERE
is_active`. CHECKs: names 1–80 characters without control or bidi characters;
     `receipt_prefix ~ '^[A-Z]{1,4}$'`; `restricted OR kind NOT IN ('ZAKAT', 'LILLAH')`.
     Grants `SELECT, INSERT, UPDATE (name_bn, name_en, restricted, is_active, sort_order,
updated_at)`; no DELETE. Trigger `donation_funds_guard` (BEFORE UPDATE): kind, prefix and
     tenant never change; `restricted` never goes from true to false (for every role, the owner's
     too).
   - **`donors`**: id, tenant_id, name (1–120), phone (nullable, `^\+8801[3-9][0-9]{8}$`), address
     (≤ 200), note (≤ 300), created_by_id, timestamps. Index `(tenant_id, phone)`. Grants `SELECT,
INSERT, UPDATE (name, phone, address, note, updated_at)`; no DELETE.
   - **`donation_receipt_counters`**: id, tenant_id, fund_id, year (2000–2200), next_value (≥ 1),
     timestamps. Unique `(tenant_id, fund_id, year)`. FK `(tenant_id, fund_id) → donation_funds`.
     Grants `SELECT, INSERT, UPDATE (next_value, updated_at)`; no DELETE.
   - **`donations`**: id, tenant_id, fund_id, donor_id (nullable), amount_paisa (1–1 000 000 000),
     method, reference (nullable, `^[A-Z0-9-]{3,30}$`), received_on `date`, receipt_year,
     receipt_no (≥ 1), note (≤ 300), collected_by_id → users, client_request_id, status (ACTIVE),
     voided_at, voided_by_id, void_reason, timestamps.
     - Unique `(tenant_id, fund_id, receipt_year, receipt_no)`, `(tenant_id, client_request_id)`,
       and `(tenant_id, method, reference) WHERE status = 'ACTIVE' AND method IN ('BKASH','NAGAD')`
       (a bKash/Nagad TrxID counts once among live donations, as fees). Indexes `(tenant_id,
received_on)`, `(tenant_id, fund_id, status)`, `(tenant_id, donor_id)`.
     - FKs `(tenant_id, fund_id) → donation_funds`, `(tenant_id, donor_id) → donors`, users for
       the collector and the voider; all `ON DELETE RESTRICT ON UPDATE RESTRICT`.
     - CHECKs: `receipt_year = EXTRACT(YEAR FROM received_on)`; CASH has no reference; BKASH and
       NAGAD have one; the void fields set exactly when VOID (reason 3–500 characters, as fees).
     - Grants `SELECT, INSERT, UPDATE (status, voided_at, voided_by_id, void_reason,
updated_at)`; no DELETE.
   - **`fund_disbursements`**: id, tenant_id, fund_id, amount_paisa, paid_on `date`, purpose
     (1–200), student_id (nullable, FK `(tenant_id, student_id) → students`), beneficiary_name
     (nullable, 1–120), note, recorded_by_id, client_request_id, status, void fields, timestamps.
     CHECK: not both a student and a name. Grants as donations; no DELETE.
   - **`fund_transfers`**: id, tenant_id, from_fund_id, to_fund_id, amount_paisa, transferred_on
     `date`, reason (3–500), recorded_by_id, client_request_id, status, void fields, timestamps.
     CHECK `from_fund_id <> to_fund_id`. Indexes `(tenant_id, from_fund_id, status)`,
     `(tenant_id, to_fund_id, status)`. Grants as donations; no DELETE.
   - **Functions and triggers** (plain invoker plpgsql with `SET search_path = pg_catalog, public,
pg_temp`, `REVOKE ALL … FROM PUBLIC`; RLS applies inside them; no context call, so no per-row
     signature check):
     - `donation_fund_balance(p_fund uuid) RETURNS bigint` (SQL, STABLE, `GRANT EXECUTE` to
       `jantrik_app`): Σ live donations − Σ live disbursements + Σ live transfers in − Σ live
       transfers out. **The one definition of a balance**: the API's overview, statement and
       checks call it, and so do the triggers.
     - `donation_fund_require_balance(p_fund uuid)`: locks the fund's row (`FOR UPDATE`), then
       raises `DONATION_FUND_BALANCE_LOW` (`check_violation`) if its balance is below zero. The
       lock makes two concurrent debits queue; the balance is read after the lock in a new
       statement, so it sees the other transaction's committed row (READ COMMITTED).
     - `donation_entries_insert_guard` (BEFORE INSERT on the three money tables): a row is created
       ACTIVE. On `fund_transfers` it also locks the source fund and **refuses a restricted source**
       (`DONATION_FUND_RESTRICTED`, `check_violation`); on `fund_disbursements` it refuses a
       restricted fund's row without a beneficiary (`DONATION_BENEFICIARY_REQUIRED`).
     - `donation_entries_void_only` (BEFORE UPDATE on the three): ACTIVE → VOID once; the money
       columns (fund(s), amount, date, receipt number) never change.
     - Balance triggers (AFTER, row level): `fund_disbursements` INSERT → the fund;
       `fund_transfers` INSERT → the source; `fund_transfers` UPDATE to VOID → the destination;
       `donations` UPDATE to VOID → the fund. Each calls `donation_fund_require_balance`.
   - RLS on all six: `ENABLE` + `FORCE`, `tenant_isolation` with the wrapped call in USING and
     WITH CHECK.
3. **`20261129130200_platform_module_donations`**: `platform_set_module` re-created (CREATE OR
   REPLACE as `jantrik_platform`, same signature, same body) with the list `ATTENDANCE, FEES,
EXAMS, HIFZ, DONATIONS` **and** a check that the value exists in `module_key`
   (`enum_range`). On this branch HIFZ is not a value yet, so it is refused as
   `PLATFORM_BAD_MODULE`; once 1b is merged in, both work, whichever function ran last. (1b's
   `20261129110200` sorts before this one, so in the merged chain this definition is the final
   one.)

Prisma: `DONATIONS` in `ModuleKey`; the six models with `@@map`, composite relations, the partial
unique indexes as `where: raw(...)`; relations on `Tenant`, `User`, `Student`.

### 2a. Locks (the order, always)

1. the advisory lock on the request id (`donations-req:<tenant>:<clientRequestId>`), for writes;
2. the fund rows, `FOR UPDATE`, in ascending id order (a transfer and its void lock both funds);
3. the receipt counter row (through the upsert), for a donation only.

Nothing locks a counter before a fund, so there is no cycle. A donation does not lock its fund
(it never lowers a balance); its void does.

### 2a. Shared (`packages/shared`)

- `donations.ts` (rules, pure, tests first): `DONATION_FUND_KINDS`, `RESTRICTED_FUND_KINDS`
  (ZAKAT, LILLAH), `DEFAULT_DONATION_FUNDS` (MD-5), `DONATION_METHODS`,
  `donationReceiptNumber(prefix, year, seq)` → `Z-2026-000012`, `normalizeDonationReference`
  (spaces and Bangla digits out, upper case), `fundBalance(entries)` (the same arithmetic as the
  SQL function, for the property test's model and the web's previews), `canTransferFrom(fund)`.
- `donations-api.ts`: zod schemas (create fund, update fund, donor, donation, disbursement,
  transfer, void, statement and closing queries) and the response types (`DonationFundView`,
  `DonationReceipt`, `FundStatement`, `DonationClosing`, `DonorView`).
- `ModuleKey` + `DONATIONS`; `PLATFORM_MODULES` + `DONATIONS`; `UNPRICED_MODULES` (as 1b).

### 2a. API (`apps/api/src/donations`, module DONATIONS on every route)

| Route                                        | Who                                  | Does                                                               |
| -------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------ |
| `GET /donations/funds`                       | OWNER, ADMIN, ACCOUNTANT             | funds with balance, this month's in and out                        |
| `POST /donations/funds`                      | OWNER, ADMIN                         | create a fund                                                      |
| `POST /donations/funds/defaults`             | OWNER, ADMIN                         | create the usual funds that are missing (idempotent)               |
| `PATCH /donations/funds/:id`                 | OWNER, ADMIN                         | names, order, active; restricted only false → true (422 otherwise) |
| `GET /donations/funds/:id/statement?from&to` | OWNER, ADMIN, ACCOUNTANT             | opening balance, entries, closing balance                          |
| `GET /donations/funds/:id/statement/csv`     | OWNER, ADMIN, ACCOUNTANT             | the same as CSV (BOM, ASCII digits, formula-safe)                  |
| `GET /donations/donors?q=`                   | OWNER, ADMIN, ACCOUNTANT             | search by name, or by a whole phone number                         |
| `POST /donations/donors`                     | OWNER, ADMIN, ACCOUNTANT             | create a donor                                                     |
| `PATCH /donations/donors/:id`                | OWNER, ADMIN                         | edit a donor                                                       |
| `POST /donations/receipts`                   | OWNER, ADMIN, ACCOUNTANT             | record a donation → its receipt (idempotent by `clientRequestId`)  |
| `GET /donations/receipts?date=`              | OWNER, ADMIN, ACCOUNTANT             | the day's donations                                                |
| `GET /donations/receipts/:id`                | OWNER, ADMIN, ACCOUNTANT             | a receipt                                                          |
| `POST /donations/receipts/:id/void`          | OWNER, ADMIN                         | void with a reason (409 `ALREADY_VOID`, 409 `FUND_BALANCE_LOW`)    |
| `POST /donations/disbursements`              | OWNER, ADMIN                         | record (422 `BENEFICIARY_REQUIRED`, 409 `FUND_BALANCE_LOW`)        |
| `POST /donations/disbursements/:id/void`     | OWNER, ADMIN                         | void with a reason                                                 |
| `POST /donations/transfers`                  | OWNER, ADMIN                         | record (422 `FUND_RESTRICTED`, 409 `FUND_BALANCE_LOW`)             |
| `POST /donations/transfers/:id/void`         | OWNER, ADMIN                         | void with a reason (409 `FUND_BALANCE_LOW` on the destination)     |
| `GET /donations/closing?date&collectorId`    | OWNER, ADMIN (any); ACCOUNTANT (own) | per collector, method and fund; voids on the day made              |

Rules: a deactivated fund takes no donation, disbursement or transfer (422 `FUND_INACTIVE`); a
disbursement's student must be of the institute (404 otherwise; RLS and the composite key make
another institute's impossible); a retry with the same `clientRequestId` returns the same entry
(`replayed: true`, no audit); the same id with other details is 422 `IDEMPOTENCY_MISMATCH`; every
write and void is audited (`donation_fund`, `donor`, `donation`, `fund_disbursement`,
`fund_transfer`).

### 2a. Web (`apps/web/src/app/(app)/donations`, module DONATIONS)

- **`/donations`** (OWNER, ADMIN, ACCOUNTANT): the funds as cards (balance, a "restricted" badge,
  this month in and out), the actions (receive; and for OWNER/ADMIN disburse, transfer), today's
  donations.
- **`/donations/receive`** (phone first): fund, amount (Bangla digits accepted, `MoneyField`),
  donor (search by name or whole phone; or a new donor inline; or anonymous), method, reference,
  note → the receipt.
- **`/donations/receipts/[id]`**: the receipt (A5 / 80 mm, remembered), print, void (OWNER/ADMIN).
- **`/donations/funds/[id]`**: the statement for a month (opening, entries, closing; voided rows
  struck through), CSV, void buttons on disbursements and transfers (OWNER/ADMIN).
- **`/donations/disburse`** and **`/donations/transfer`** (OWNER/ADMIN): forms; the transfer's
  source list offers only unrestricted active funds and explains why zakat and lillah are absent.
- **`/donations/setup`** (OWNER/ADMIN): the funds list, create, edit, deactivate, "create the usual
  funds".
- **`/donations/donors`**: search, create, edit (OWNER/ADMIN).
- **`/donations/closing`**: the day's closing.
- Navigation item `donations` (group money, module DONATIONS, roles OWNER/ADMIN/ACCOUNTANT); i18n
  in `messages/donations/donations.{bn,en}.json`.

### 2a. Seed

`nur-madrasa` gets DONATIONS (MD-21), an accountant **হিসাবরক্ষক `01331000003`** (password login
only; no spec of another file uses it), the usual funds, three donors (one without a phone), ten
donations over the last weeks (one voided), a zakat disbursement to a student, a lillah
disbursement to a named beneficiary and a general → lillah transfer. Skipped when the slug exists,
like the rest of the demo; run only on the scratch DB, twice.

### 2a. Tests

- **DB** (`packages/db/test/donations-rls.test.ts`, as `jantrik_app`):
  - two institutes: nothing of one is visible to or writable by the other; a composite key to
    another institute's fund or student is refused;
  - no DELETE on any of the six tables; the column grants (a donation's amount cannot be
    updated); a fund's kind and prefix cannot be updated; restricted cannot be lifted, also as the
    owner role; a ZAKAT or LILLAH fund cannot be created unrestricted;
  - **the transfer trigger**: zakat → general refused, lillah → general refused, a fund made
    restricted later refused, general → zakat allowed; a restricted disbursement without a
    beneficiary refused; a row created VOID refused; void twice refused; a void that changes the
    amount refused;
  - **below zero**: a disbursement above the balance refused; two concurrent disbursements of 60
    from a fund of 100 → exactly one commits (two connections);
  - receipt counters: gap-free per fund and year with concurrent inserts and rollbacks.
- **The balance property test** (`packages/db/test/donations-balance-property.test.ts`):
  - 5 seeds × 200 random operations on 4 funds (zakat, lillah, general, construction): donate,
    disburse (with or without a beneficiary), transfer (any pair, restricted sources included),
    void a random live entry (any of the three kinds).
  - An independent model in the test (live entries per fund, `fundBalance` from shared) predicts
    whether each operation must be accepted (restricted source → refused; no beneficiary on a
    restricted fund → refused; below zero → refused; void of a void → refused) and the database
    must agree, every time.
  - After every operation: `donation_fund_balance` of every fund equals the model; no balance is
    negative; a refused operation left no row; a restricted fund's balance has never decreased
    through a transfer (Σ live transfers out of it is 0).
  - The seed is printed on failure, so a counterexample can be replayed.
- **Shared** (`donations.test.ts`): receipt number format, reference normalisation, `fundBalance`,
  `canTransferFrom`, the default funds.
- **API** (`apps/api/test/donations.e2e-spec.ts`, `donations-roles.e2e-spec.ts`): module off →
  403; roles (teacher and guardian 403 everywhere; accountant 403 on void, disburse, transfer and
  setup; accountant sees masked phones); receipt numbers gap-free per fund with 30 concurrent
  donations and 5 rolled back (a test route that records and then fails); a retry returns the
  same receipt; IDEMPOTENCY_MISMATCH; void twice 409; zakat → general 422 `FUND_RESTRICTED`; a
  restricted disbursement without a beneficiary 422; above the balance 409; the void of a donation
  already spent 409; the statement (opening, closing, voided rows not counted) and its CSV; the
  closing (a void counted on the day it is made); audit rows for every write.
- **Playwright** (`apps/web/e2e/donations.spec.ts`, the madrasa owner signs in once, the
  accountant once, both by password): bn at 390 px: receive a zakat donation from a new donor and
  see receipt `Z-…` with the amount in words; the transfer form offers no zakat or lillah source;
  the funds page shows the new balance; en at 1366 px: a fund statement; the accountant sees no
  void, disburse or transfer button; layout checks.

### 2a. Tasks (TDD; commit and push after each)

- [x] **T1. The plan** (this file), decisions in decisions-pending.md, the PR as a draft.
- [x] **T2. Shared rules** (`donations.ts`): failing tests first, then the code; the API schemas and
      views (`donations-api.ts`); `ModuleKey`, `PLATFORM_MODULES`, `UNPRICED_MODULES`.
- [x] **T3. DB tests first** (`donations-rls.test.ts`, the property test), committed failing (the
      tables do not exist).
- [x] **T4. Migrations and schema**, `db:generate`, the drift check, the DB tests green,
      schema-safety entries, the platform function and its test.
- [x] **T5. API e2e tests first**, then the service and controllers.
- [x] **T6. Web**: pages, receipt, i18n, navigation, the platform's module switch.
- [x] **T7. Seed** the demo madrasa's donations; run twice on the scratch DB; demo-accounts.md.
- [x] **T8. Playwright** `donations.spec.ts`.
- [x] **T9. Docs** (`docs/donations.md` new; database.md, platform.md, fees.md "what is not a
      fee", decisions), the gates per package, push, CI green.

### 2a. Risks

- **A trigger and the service disagree** (the service lets through what the trigger refuses: a
  500). Mitigation: the service checks under the same locks with the same function
  (`donation_fund_balance`); the API tests cover each refusal through the service; the DB tests
  cover each through raw SQL.
- **Fiqh** (what zakat may be spent on, tamlik) is the madrasa's responsibility: the app keeps
  the money apart, demands a beneficiary for restricted funds and reports it; docs/donations.md
  says so.
- **A wrong default fund** (HIDES restricted or not) only changes what the institute creates; any
  fund can be made restricted later, never the reverse.

---

## PR 2b: boarding and food

Branch `feature/madrasa-2b-boarding` from 2a's tip (17df3db6; 2a's review fixes are merged in by
the coordinator). Migrations band `202611291400xx`. Built in the same night run; the decisions
taken while building are MB-17 to MB-23 (decisions-pending.md).

### 2b. Model (MB-1 to MB-6)

- **Rooms** hold **seats**; a student holds at most one live seat (an **allotment**: room, seat
  label, from, to). Moving rooms ends one allotment and starts the next on the same day.
- **Meal plans** (full board, lunch only, …): names, the meals included (data), and the student's
  **membership** (plan, from, to). A boarder is assumed to eat; only absences are recorded.
- **Charges are fee dues.** A fee head gains an **audience**: `ALL` (today's behaviour),
  `BOARDERS` (charged to students holding a seat) or `MEAL_PLAN` (charged to members of one plan).
  Boarding and meal heads are MONTHLY only (CHECK). The fees module generates, collects, fines,
  receipts and voids them exactly as any other due.
- **The rule (review focus 4):** a `BOARDERS` due for month M exists **exactly when the student
  held a live seat on M's due date** (`from ≤ due date` and (`to` is NULL or `due date ≤ to`));
  a `MEAL_PLAN` due likewise with the plan's membership. No proration (MB-8: the full month, as
  M-24). The amount comes from the head's amounts per class level as today (one amount for all
  boarders is one row per class level; MB-9).
- **Lillah boarding** (MB-11): a poor boarder's boarding and meal dues get a concession
  (`FREE_FULL`, with a reason) in fees, and the madrasa records the cost as a lillah disbursement
  (2a). No automatic money movement between the modules (M-21).

### 2b. Database

1. **`20261129140000_module_key_boarding`**: `ALTER TYPE "module_key" ADD VALUE 'BOARDING';` alone.
2. **`20261129140100_boarding`** (module BOARDING; all tenant tables, forced RLS, wrapped policy,
   composite `RESTRICT` keys, schema-safety entries):
   - `boarding_rooms` (S I U, no D; deactivated): name (1–40, unique among active), building and
     floor (optional text), `capacity` (1–100), note.
   - `boarding_allotments` (S I, U by column to end, no D): student, room, seat_label (ASCII
     `^[A-Z0-9-]{1,10}$`, optional), `from_date`, `to_date` (nullable), ended_by_id, end_reason,
     created_by_id. An **exclusion constraint** (`btree_gist` is not installed, so a trigger
     instead: MB-4) refuses two allotments of one student whose date ranges overlap; a second
     trigger, under the room's row lock, refuses an allotment that would put the room above its
     capacity on any day of its range; a third refuses moving `to_date` earlier than any boarding
     due already generated for a later due date unless that due is unpaid (then the service cancels
     it first, MB-7). Unique `(tenant_id, room_id, seat_label, from_date)` among live rows.
   - `meal_plans` (S I U, no D): name bn/en, meals (a text array from `MEAL_KINDS` in shared:
     `BREAKFAST, LUNCH, DINNER, SEHRI, IFTAR`; CHECK not empty), active.
   - `meal_plan_members` (S I, U by column to end, no D): student, plan, from, to; one live
     membership per student at a time (trigger, as allotments).
   - `meal_absences` (S I D: a mistaken absence is deleted, it moves no money; MB-10): student,
     date, meal, reason; unique (tenant, student, date, meal).
3. **`20261129140200_fee_head_audience`**: enum `fee_head_audience` (`ALL`, `BOARDERS`,
   `MEAL_PLAN`); `fee_heads.audience` (NOT NULL DEFAULT `ALL`, so every existing head keeps its
   behaviour, no backfill), `fee_heads.meal_plan_id` (nullable, composite FK to `meal_plans`).
   CHECKs: `audience <> 'ALL' → frequency = 'MONTHLY'`; `(audience = 'MEAL_PLAN') = (meal_plan_id
IS NOT NULL)`. `audience` and `meal_plan_id` join `fee_heads`' column grants for INSERT only
   (a head's audience never changes once created: MB-12; a wrong one is deactivated).
4. **`20261129140300_platform_module_boarding`**: `platform_set_module` with BOARDING added (as 2a).

### 2b. The fees integration (money logic; its own tests and review)

- **Shared, pure** (`packages/shared/src/fees.ts`): `PlanInput` gains, per student,
  `seats: DateRange[]` and `mealPlans: { planId, ranges: DateRange[] }[]`; `PlanHead` gains
  `audience` and `mealPlanId`. `planStudentDues` keeps a `BOARDERS` period only if
  `heldOn(seats, period.dueDate)`; a `MEAL_PLAN` one only if `heldOn(plan's ranges, dueDate)`.
  `heldOn(ranges, day)` = some range with `from ≤ day ≤ (to ?? ∞)`. Nothing else in the planner
  changes (ALL heads ignore both).
- **The interface** (modular monolith): `BoardingRosterPort` in the fees module
  (`seatsOf(studentIds, from, to)`, `mealPlansOf(...)`), implemented by the boarding module and
  provided to `FeeDuesService`; when BOARDING is off, the port answers "no seats" and no boarding
  head produces dues. The fees module never reads `boarding_*` tables; the boarding module never
  writes `fee_*` tables.
- **Ending or back-dating a seat** (MB-7): `PATCH /boarding/allotments/:id/end {toDate}` asks the
  fees module (`FeeDuesService.cancelUnpaidBoardingDues(studentId, after: toDate)`, a new service
  method) to cancel, with the reason "seat ended", every **untouched** BOARDERS due of that student
  whose due date is after `toDate` and on which nothing is paid; if one has a live payment the end
  is refused (409 `PAID_BOARDING_DUE`, with the due) so the office voids or keeps it consciously.
  Starting a seat back-dated generates the missing dues on the next ledger open, as today.
- **Tests first** (shared `fees.test.ts`, head due day 15 unless said):
  - joins on the 10th → that month charged (10 ≤ 15); joins on the 20th → that month not charged,
    the next one charged;
  - leaves on the 20th → that month charged; leaves on the 10th → not charged (seat ended before
    the 15th); joins on the 3rd and leaves on the 12th → not charged; joins on the 15th → charged
    (the due date itself counts); leaves on the 15th → charged;
  - a room change on the 15th (one allotment ends on the 14th, the next starts on the 15th) →
    charged once (one due per period: the generator's idempotency);
  - a gap over a whole month → that month not charged; a seat open-ended → every month from the
    first due date on or after `from`;
  - `ALL` heads unchanged (every existing planner test stays green untouched);
  - `MEAL_PLAN`: a member of another plan is not charged; a member whose membership ends before the
    due date is not charged.
- **API e2e** (`boarding-dues.e2e-spec.ts`): the same join and leave cases through the ledger
  (dues appear when the ledger opens); ending a seat cancels the untouched later due; a paid one
  refuses the end; BOARDING off → no boarding dues; the nightly run gives the same dues.

### 2b. API, web, seed

- `/boarding/rooms` (S I U), `/boarding/allotments` (allot, move, end), `/boarding/meal-plans`,
  `/boarding/meal-plans/:id/members`, `/boarding/absences?date` (the daily sheet), `/boarding/
kitchen?date` (counts per meal for a day), reports (occupancy, free seats). OWNER/ADMIN write;
  a `BOARDING` duty for TEACHER is not added (MB-13: a hostel superintendent is an ADMIN for now);
  ACCOUNTANT reads.
- Web: rooms and seats (who is where, free seats), allot / move / end, meal plan members, the meal
  absence sheet (phone first), the kitchen count; fee head setup gets the audience choice.
- Seed: the demo madrasa gets BOARDING, two rooms (capacity 6 and 4), seven boarders, a full-board
  plan and a boarding head (MONTHLY, due day 10) and a meal head; one lillah boarder with a
  FREE_FULL concession.
- Playwright `boarding.spec.ts` (the madrasa owner, once): allot a seat; the student's fee ledger
  shows the boarding due; end the seat; the kitchen count.

### 2b. Tasks

- [x] T1. Shared planner: failing join/leave tests, then `heldOn` and the audience in the planner.
- [x] T2. Migrations, schema, RLS tests (capacity under concurrency, overlap refused), schema-safety.
- [x] T3. The port and the fees changes (generator, cancel on end), e2e tests first.
- [x] T4. Boarding API, e2e tests first; the platform switch.
- [x] T5. Web, i18n; seed (twice on the scratch DB); Playwright.
- [x] T6. Docs (`docs/boarding.md`, fees.md "audience", database.md, decisions), gates, CI.

### 2b. Risks

- **A due generated before a seat ended stays charged.** Mitigation: MB-7 and its tests.
- **Changing the planner breaks existing dues.** Mitigation: `audience` defaults to `ALL`; every
  existing planner and dues test stays untouched and green.
- **Two allotments at once overfill a room.** Mitigation: the room's row lock in the trigger and a
  concurrency test as `jantrik_app`.

---

## New and changed tables at a glance

| Table / type                | PR  | Kind   | Grants (jantrik_app)             | Note                                                |
| --------------------------- | --- | ------ | -------------------------------- | --------------------------------------------------- |
| `module_key` (enum)         | 2a  | —      | —                                | + `DONATIONS`                                       |
| `donation_funds`            | 2a  | tenant | S I, U by column, no D           | kind and prefix fixed; restricted never lifted      |
| `donors`                    | 2a  | tenant | S I, U by column, no D           | personal data (phone)                               |
| `donation_receipt_counters` | 2a  | tenant | S I, U (next_value), no D        | per fund and year                                   |
| `donations`                 | 2a  | tenant | S I, U void columns, no D        | gap-free receipts                                   |
| `fund_disbursements`        | 2a  | tenant | S I, U void columns, no D        | beneficiary required for restricted funds (trigger) |
| `fund_transfers`            | 2a  | tenant | S I, U void columns, no D        | never out of a restricted fund (trigger)            |
| `module_key` (enum)         | 2b  | —      | —                                | + `BOARDING`                                        |
| `boarding_rooms`            | 2b  | tenant | S I U, no D                      |                                                     |
| `boarding_allotments`       | 2b  | tenant | S I, U by column (end), no D     | overlap and capacity triggers                       |
| `meal_plans`                | 2b  | tenant | S I U, no D                      |                                                     |
| `meal_plan_members`         | 2b  | tenant | S I, U by column (end), no D     |                                                     |
| `meal_absences`             | 2b  | tenant | S I D                            | no money effect                                     |
| `fee_heads`                 | 2b  | tenant | + `audience`, `meal_plan_id` (I) | default `ALL`: existing heads unchanged             |

## Decisions taken alone (night run 29 Nov 2026), for the owner to confirm

Each is the narrower or safer choice; each is also in decisions-pending.md.

| #               | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MD-1            | **A module key `DONATIONS`**, switched on by the platform (as HIFZ, MP-14's pattern); no backfill (`platform_set_module` upserts).                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| MD-2            | **Free until the S3 billing change**: `UNPRICED_MODULES`, no price column or invoice line in 2a.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| MD-3            | **Fund kinds** as the sprint plan's M-17: ZAKAT, LILLAH, SADAQAH, GENERAL, CONSTRUCTION, HIDES, OTHER.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| MD-4            | **ZAKAT and LILLAH are always restricted** (a CHECK); any other fund may be made restricted; **a restriction is never lifted**, by anyone (a trigger, the owner role included).                                                                                                                                                                                                                                                                                                                                                                                      |
| MD-5            | **The usual funds** are three: যাকাত তহবিল (Z), লিল্লাহ তহবিল (L), সাধারণ দান (G), made by one button when missing; the institute adds others (Qurbani hides, construction) itself and chooses whether they are restricted.                                                                                                                                                                                                                                                                                                                                          |
| MD-6            | **A receipt prefix per fund**, 1–4 capital letters, unique per institute, never changed (printed receipts keep their meaning).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| MD-7            | **Receipt numbers per fund and calendar year** (M-18: separate receipt books), `Z-2026-000012`, gap-free; the year of the day it was recorded.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| MD-8            | **Donors stand alone**: a name, an optional phone, address and note; no link to students, guardians or users; anonymous donations have no donor. Donors are never deleted (they carry history).                                                                                                                                                                                                                                                                                                                                                                      |
| MD-9            | **The receipt shows the donor's name, never their phone.** Accountants see donor phones masked and search only by a whole number (decision #19's rule).                                                                                                                                                                                                                                                                                                                                                                                                              |
| MD-10           | **No back-dating in 2a**: a donation, disbursement or transfer is dated the day it is recorded (server's today in the institute's timezone).                                                                                                                                                                                                                                                                                                                                                                                                                         |
| MD-11           | **No donor SMS in 2a** (M-20 said "off by default"): no `sms_purpose` value, no cost.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| MD-12           | **A restricted fund's disbursement needs a beneficiary**: a student of the institute or a typed name (a trigger). Unrestricted funds may spend without one (a purpose is always required).                                                                                                                                                                                                                                                                                                                                                                           |
| MD-13           | **No fund ever goes below zero** (M-19): disbursements, transfers out, and the voids of donations and of transfers in are refused when they would; checked by the service and by triggers under the fund's row lock. A bounced donation already spent is covered first by a transfer into the fund (allowed) and then voided.                                                                                                                                                                                                                                        |
| MD-14           | **Transfers may be voided** (a correction): voiding a transfer into a restricted fund is allowed only while that fund stays at or above zero, so it can only return money that came from the other fund.                                                                                                                                                                                                                                                                                                                                                             |
| MD-15           | **Roles:** OWNER/ADMIN set up funds, edit donors, void, disburse and transfer; ACCOUNTANT records donations, creates donors, prints and reads reports; TEACHER and GUARDIAN have no route.                                                                                                                                                                                                                                                                                                                                                                           |
| MD-16           | **The donations closing is its own report** (per collector, method and fund; voids on the day made); the fees closing is not changed (modules do not read each other's tables).                                                                                                                                                                                                                                                                                                                                                                                      |
| MD-17           | **A bKash/Nagad TrxID counts once** among live donations (as fees); bank and other references are not unique (cheque numbers repeat across banks).                                                                                                                                                                                                                                                                                                                                                                                                                   |
| MD-18           | **Deactivated funds** take no new entry; their balance and statement stay visible.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| MD-19           | **No voucher numbers for disbursements in 2a**: each has its id and appears on the statement.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| MD-20           | **Paying a poor student's fees from a fund stays manual** (M-21): a fee concession plus a recorded disbursement; no automatic money movement. In-kind gifts are recorded when sold (M-22).                                                                                                                                                                                                                                                                                                                                                                           |
| MD-21           | **The demo madrasa** gets DONATIONS, an accountant (`01331000003`) and a month of entries; no spec but donations.spec signs in as the accountant.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| MD-22           | **One balance definition**: the SQL function `donation_fund_balance`, used by the triggers and every API figure.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| MD-23           | **Statements by date range**; the opening balance is the balance of everything live recorded before `from`.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| MD-24           | **The plan and the build in one run** (the owner's brief), against CLAUDE.md's "approval first": the PR stays a draft; money is Tier C, so only the owner merges.                                                                                                                                                                                                                                                                                                                                                                                                    |
| MD-23 (changed) | **Statements count a void on the day it is made:** a voided entry stays on its own day and counts there, and its void is a reversal line on the day of the void (as the daily closing), so a day once closed never changes and never shows a fund below zero. The opening balance is everything dated before `from` less the voids made before it. Was: voids not counted at all, which could show an earlier day below zero.                                                                                                                                        |
| MD-25           | **Accountants see a donor's name and masked phone only:** no address and no note (a home address, "do not publish my name"); OWNER/ADMIN see them.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| MD-26           | **A bKash/Nagad TrxID the fees module counts refuses the donation:** checked through the fees module's `FeeTrxIds` under its own per-TrxID lock (a live fee payment, or a waiting or verified submission); donation TrxIDs take the fees form (6–20 letters and digits). **The reverse direction is not built:** the fees module does not yet refuse a TrxID a live donation uses (it would change existing fee money code: submissions, verification, recording). For the owner to decide; noted in backlog.md.                                                     |
| MD-27           | **The fund lock is a write:** every lock of a fund row (service and triggers) updates the row (`updated_at = updated_at`), so a transaction at REPEATABLE READ or SERIALIZABLE fails to serialize (409 `BUSY`, retry) instead of reading an old balance. Transactions are not refused for running at REPEATABLE READ.                                                                                                                                                                                                                                                |
| MD-28           | **Bounded reads:** a statement covers at most 366 days; the day's donations come in pages of at most 100 (50 by default).                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| MD-29           | **Idempotency compares everything:** a retry is answered from the saved entry only when every field and the person (collector or recorder) match; a new donor matches only the donor that request created (its audit row records it). Otherwise 422 `IDEMPOTENCY_MISMATCH`.                                                                                                                                                                                                                                                                                          |
| MD-30           | **The database also refuses:** an entry into or out of a closed fund, a donation receipt number not just issued by its counter in the same transaction, and a name made only of invisible characters or punctuation (every format character but Bangla's joiners). It does not check "today" (the e2e suite runs on a fixed day only the API knows): docs/donations.md lists the rules only the service keeps.                                                                                                                                                       |
| MD-31           | **Pin request transactions to READ COMMITTED (not done; for the owner):** pin request transactions to READ COMMITTED in withContext (`prisma.$transaction(fn, { isolationLevel: 'ReadCommitted' })`). This closes the lock-then-read class for fees and donations, but touches the request context, which is Tier C. Not done; owner to decide. Meanwhile the fees TrxID check (`FeeTrxIds`) refuses to run outside READ COMMITTED (409 `TRANSACTION_ISOLATION`), and every fund lock is a write (MD-27).                                                            |
| MD-30 (changed) | **What the database refuses, after round 2:** also blank-looking letters (the Hangul fillers U+115F, U+1160, U+3164, U+FFA0 and the blank Braille pattern U+2800) and every format character outside the BMP (tag characters and the others); a counter that does not start at receipt 1 or moves by anything but one; and the receipt check uses the counter's `issued_xact` (the top-level transaction), so a released savepoint is fine. The API now requires a letter or a decimal digit (`\p{L}`, `\p{Nd}`) in a name, as the database refuses a name like "½". |
| MD-28 (changed) | **Bounded reads, on screen too:** the statement's date fields never allow more than 366 days or a day after today (`statementBounds`); a refused period is shown under the fields, which stay; the day's donations list says "x–y of N" and pages.                                                                                                                                                                                                                                                                                                                   |
| MD-32           | **Ids in lower case:** the donation request schemas and route ids lower-case UUIDs (as the database returns them), so a retry with upper-case ids is a replay.                                                                                                                                                                                                                                                                                                                                                                                                       |
| MB-1            | **Boarding is built although CLAUDE.md puts hostel outside the MVP**, because the owner asked for it (brief of 29 Nov); kept light: seats, meal plans, monthly charges, meal absences; no inventory, kitchen stock or purchasing.                                                                                                                                                                                                                                                                                                                                    |
| MB-2            | **A module key `BOARDING`**, free until the S3 billing change (as MD-1, MD-2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| MB-3            | **One live seat per student**; a room change ends one allotment and starts the next on the same day.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| MB-4            | **Overlap and capacity by triggers under the room's row lock** (`btree_gist` is not installed and no extension is added).                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| MB-5            | **Meal plans as data** (meals from a fixed list: breakfast, lunch, dinner, sehri, iftar); one live membership per student.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| MB-6            | **Rooms have a capacity and optional building/floor**; gender of a room is not modelled in 2b (a note field).                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| MB-7            | **Ending a seat cancels later untouched boarding dues**, through the fees service; an end over a due with a live payment is refused (409), so money is never silently orphaned.                                                                                                                                                                                                                                                                                                                                                                                      |
| MB-8            | **No proration**: the full month when the seat is held on the due date (M-24).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| MB-9            | **Boarding amounts per class level**, as every fee head today (one row per level for a flat rate).                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| MB-10           | **Meal absences** are recorded for counts only (M-23); a mistaken one may be deleted (no money effect).                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| MB-11           | **Lillah boarding** = a FREE_FULL concession on the boarding and meal dues plus a lillah disbursement (2a); no automatic movement.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| MB-12           | **A head's audience never changes** once created (INSERT-only columns); a wrong one is deactivated and a new head made.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| MB-13           | **No superintendent role**: OWNER/ADMIN manage boarding; ACCOUNTANT reads.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| MB-14           | **Audiences are MONTHLY only** (a one-time "seat deposit" is an ordinary ONE_TIME head for all, or a manual concession).                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| MB-15           | **BOARDING off → no boarding dues are generated**; dues already generated stay (fees never deletes).                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| MB-16           | **The kitchen count** for a day = members of plans including that meal, with a seat that day, minus absences.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## Self-review

- **Spec coverage:** lillah/zakat/donation accounts kept separate from fees → 2a (own tables and
  module; fees untouched); fund separation enforced by the database → the transfer, beneficiary,
  restriction and balance triggers, tested as `jantrik_app`; balance = donations − disbursements ±
  transfers, voids excluded → `donation_fund_balance` and the property test; gap-free receipts →
  counters per fund and year, the concurrency and rollback tests; printable receipts → the receipt
  page; voids, audit, RLS and the checklist → every table; seats, meal plans and monthly charges
  into fees → 2b (audience, the port, the rule "a seat on the due date"), with join and leave tests
  on both sides of the due day; the scope conflict → recorded (MB-1); two review rounds → the
  coordinator, Tier C.
- **Not planned on purpose:** online donations (P7's gateway, later), donor SMS (MD-11), voucher
  numbers (MD-19), back-dating (MD-10), boarding inventory and kitchen stock (MB-1), proration
  (MB-8).
