# Plan: donors and monthly chanda (build program item 6)

The owner's words (7 Dec 2026): "Donors and monthly chanda (money: Tier C, stacked on accounts, two
review rounds)." Spec: [research/competitor-matrix.md](../research/competitor-matrix.md) → "6.
Donors and monthly chanda", the four rows marked 6. Module **DONATIONS** for all of it (no new
module, no `platform_set_module` change, no new role). Stacked on the Tier C chain (#78 → #80 →
#81 → #82 → #84) because it shares the decisions file, database.md, the exit inventory and the
donations posting. Decisions DC-1… in [decisions-pending.md](../decisions-pending.md) → "Build
program item 6", decided alone (7 Dec 2026), for the owner to confirm.

## What is built

1. **Regular donors (মাসিক চাঁদা):** a pledge per donor and fund: an amount a month, the first
   month, an optional last month, an optional collector; active, paused or ended (never deleted;
   audited). Amount changes and pauses are versions "from a month on"; old months keep their
   amount. **Dues** = what the months up to the current month ask for − what was paid towards
   them; a reminder figure only (never an invoice, never posted).
2. **Collecting chanda is recording a donation:** `POST /donations/receipts` with `pledgeId` (and
   optionally a paper leaf). The donation is written by the existing `DonationsService.record`
   (receipt numbers, idempotency MD-29, TrxIDs MD-26, restricted funds, closing, audit and 3b's
   posting all unchanged); the same transaction records which months it pays
   (`donor_pledge_allocations`), oldest month with something left first. A void of the donation
   frees its months by itself (allocations of a void donation never count).
3. **Monthly donor list and receipts printed together:** a month's list of pledges (optionally a
   collector or a fund) with the month's amount, paid, remaining and earlier dues, on A4 with the
   institute's name and as CSV; already-recorded receipts printed together on A5 or 80 mm (a
   selection, a day's, a day's by who recorded them or by a field collector), the existing receipt
   repeated one a page.
4. **Paper receipt books:** books (a number, the printed leaf range, an optional fund), issued to a
   collector and returned; a donation recorded from a leaf names the book and leaf (each leaf once
   in the institute; a spoiled leaf cancelled with a reason); a book's reconciliation: used,
   cancelled and unused leaves and the money recorded against it. Our receipt number stays the
   official one; the leaf is printed on our receipt as a reference. Marked "(verify against a real
   madrasa's receipt book)".
5. **Donor-wise report:** per donor and fund, what was given by month over a period (≤ 12
   months), the pledge's asked, paid and dues for those months; screen, A4 and CSV. MD-25 masking
   everywhere (lists, report, CSV, print).

Not here (matrix "later"): sponsors of orphan or poor students; donor SMS (MD-11).

## Tables (one migration, band `20261207400000`–`…409999`)

All tenant tables: `tenant_id`, forced RLS with the wrapped `tenant_isolation` policy, composite
`ON DELETE RESTRICT ON UPDATE RESTRICT` keys, a leading `tenant_id` index, **no DELETE** grant,
`created_at`/`updated_at`. Names and texts use 2a's `donation_name_ok` / `donation_text_ok`.

| Table                      | Columns (besides id, tenant, times)                                                                                                    | Grants                                                        |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `donation_collectors`      | `user_id` → `staff_profiles (tenant_id, user_id)` **or** `name` (exactly one), `is_active`, `created_by_id`                            | SELECT, INSERT, UPDATE (name, is_active, updated_at)          |
| `donor_pledges`            | `donor_id`, `fund_id`, `collector_id` (nullable), `first_month`, `last_month` (nullable), `note`, `client_request_id`, `created_by_id` | SELECT, INSERT, UPDATE (collector_id, last_month, note, …)    |
| `donor_pledge_terms`       | `pledge_id`, `version` (1, 2, …), `from_month`, `amount_paisa` (NULL = paused), `client_request_id`, `created_by_id`                   | SELECT, INSERT                                                |
| `donor_pledge_allocations` | `donation_id`, `pledge_id`, `month`, `amount_paisa`                                                                                    | SELECT, INSERT                                                |
| `donation_receipt_books`   | `book_no` (unique), `first_leaf`, `last_leaf` (≤ 1000 leaves), `fund_id` (nullable), `note`, `created_by_id`                           | SELECT, INSERT, UPDATE (note, updated_at)                     |
| `donation_book_issues`     | `book_id`, `collector_id`, `issued_on`, `issued_by_id`, `returned_on`, `returned_by_id`, `return_note`                                 | SELECT, INSERT, UPDATE (returned_on, returned_by_id, note, …) |
| `donation_book_leaves`     | `book_id`, `leaf_no`, `status` (`donation_leaf_status`: USED, CANCELLED), `donation_id` (USED), `reason` (CANCELLED), `paper_date`, by | SELECT, INSERT                                                |

Months are `date` columns holding the 1st (CHECK `extract(day) = 1`); the API speaks `YYYY-MM`.

**What the database refuses itself** (error codes `DONATION_…`, for `jantrik_app` and raw SQL):

- a month's amount is one SQL definition, `donor_pledge_month_amount(pledge, month)` (the latest
  version whose `from_month` ≤ the month; 0 when paused or outside first … last);
- **a month paid beyond its amount:** an allocation locks its pledge's row (a write) and refuses
  when the live allocations of that month (of donations not void) plus it exceed the month's
  amount (`DONATION_CHANDA_OVERPAID`), or the month asks nothing (`DONATION_CHANDA_MONTH`);
- an allocation only for a live donation of the pledge's donor and fund
  (`DONATION_CHANDA_PLEDGE`), only in the donation's own transaction (its fund's counter issued its
  number in this transaction, 2a's check: `DONATION_CHANDA_LATE`); at commit (deferred) a
  donation's allocations are of one pledge and add up to its amount exactly
  (`DONATION_CHANDA_AMOUNT`);
- a term: versions 1, 2, … without a gap under the pledge's lock; version 1 is the first month
  with an amount; later ones not before the first month nor after the last; a term that would leave
  a month paid beyond its new amount is refused (`DONATION_PLEDGE_MONTH_PAID`); a pledge without
  its first term at commit is refused (`DONATION_PLEDGE_NO_TERM`);
- a pledge's last month never before a month with a live allocation
  (`DONATION_PLEDGE_MONTH_PAID`), and at most one month before its first (no months: a mistake);
  its donor, fund, first month and creator never change; a new pledge needs an open fund;
- **a leaf used once:** unique `(tenant_id, book_id, leaf_no)` for used and cancelled leaves alike;
  a used leaf names one donation (unique), live and recorded in the same transaction, of the
  book's fund when the book has one (`DONATION_BOOK_FUND`); the leaf in the book's range
  (`DONATION_LEAF_RANGE`); the book issued at least once (`DONATION_BOOK_NOT_ISSUED`); a leaf row
  never changes;
- a book's range and fund never change; one open issue per book (partial unique); an issue
  returned once and never reopened (`DONATION_BOOK_RETURNED`); a collector active when given a
  book or a pledge (`DONATION_COLLECTOR_INACTIVE`).

No existing table, policy or grant changes. Exit: all seven `INSTITUTE`. Audit entities (all
`MONEY_MARKS`): `donor_pledge`, `donation_collector`, `donation_receipt_book`,
`donation_book_leaf`; a chanda donation's months and leaf are in the donation's own audit row.

## Locks (always in this order)

1. the request id's advisory lock (`donations-req:…`, 2a's), for a donation, a pledge and each
   pledge change;
2. a bKash/Nagad donation's TrxID lock (2a's, through `FeeTrxIds`);
3. the donation's fund FOR SHARE (2a's);
4. **the pledge's row, written** (`updated_at = updated_at`): a chanda donation, a term, an end;
   the triggers take the same;
5. **the receipt book's row FOR UPDATE:** a leaf used or cancelled, an issue, a return;
6. the receipt counter (2a's, last).

A void (2a, unchanged) takes no pledge lock: it only lowers what a month holds.

## API (module DONATIONS; OWNER, ADMIN, ACCOUNTANT unless "managers")

- `POST /donations/receipts` gains `pledgeId` and `paperLeaf { bookId, leafNo, paperDate? }`
  (optional; MD-29 compares them too). With a pledge the donor and fund are the pledge's
  (422 `PLEDGE_MISMATCH`); a payment the pledge's months cannot take (up to its end, at most 12
  months ahead) is 422 `CHANDA_TOO_MUCH` with the most it takes. The receipt gains `chanda` (the
  months and amounts) and `paperLeaf` (book and leaf numbers, ASCII).
- `GET /donations/receipts/batch?ids=…` or `?date&recordedById&collectorId` (≤ 200 receipts).
- `GET /donations/collectors`; managers `POST /donations/collectors`, `PATCH …/:id`.
- `GET /donations/pledges?donorId&collectorId&fundId`, `GET /donations/pledges/:id` (the months
  with amount, paid, remaining and their receipts; the terms); managers `POST /donations/pledges`
  (an existing donor or a new one), `PATCH …/:id` (collector, note), `POST …/:id/terms` (amount
  from a month, pause from a month, resume from a month), `POST …/:id/end` (last month, or none).
- `GET /donations/chanda/month?month&collectorId&fundId` and `…/csv`.
- `GET /donations/books`, `GET /donations/books/:id` (reconciliation); managers `POST
/donations/books`, `POST …/:id/issue`, `POST …/:id/return`, `POST …/:id/leaves` (cancel a leaf).
- `GET /donations/reports/donors?from&to&donorId&fundId` and `…/csv` (months `YYYY-MM`, ≤ 12).
- Accountants: donor phones masked, no address, no donor or pledge note (MD-25); 403 on every
  manager route; teachers and guardians 403 everywhere; another institute's ids 404.

## Shared (`packages/shared/src/chanda.ts`, `chanda-api.ts`)

Month arithmetic (`YYYY-MM`), `monthAmount(terms, …)`, `pledgeMonths`, `pledgeDues`,
`spreadChanda` (oldest month with something left first; paused months skipped; up to the end or 12
months ahead), `pledgeStatus`, `unusedLeafRanges`, book number normalising; zod schemas and the
response types. Unit tests on hand-computed numbers: an amount change, a pause and a resume, a
mid-month start, the year boundary, a part payment, an advance, several months at once, the cap.

## Screens (v3 kit, Bangla first, light, 390 px)

New tabs in the donations area: **মাসিক চাঁদা** (`/donations/chanda`: the month's list, print,
CSV; managers "new regular donor"), **রসিদ** (`/donations/receipts`: the day's receipts to tick
and print together), **রসিদ বই** (`/donations/books`), **দাতা রিপোর্ট**
(`/donations/report`). New pages: `/donations/chanda/new` (managers), `/donations/chanda/[id]`
(the pledge: collect chanda, the months, changes for managers), `/donations/receipts/print`,
`/donations/books/[id]`. Existing screens gain only fields in their own style: the receipt shows
the months paid and the paper leaf; the donors list shows a donor's chanda dues; setup gains the
collectors section (managers).

## Tests

- **DB** (`packages/db/test/chanda-rls.test.ts`): forced RLS and grants of the seven tables (two
  institutes), the CHECKs, every trigger above; **concurrency**: two chanda payments for the same
  pledge month at once (one refused), a leaf used twice at once (one refused), a void freeing its
  months (then paid again), a term against an allocation in flight; `schema-safety.test.ts` lists
  the tables; the exit classification.
- **API e2e** (`apps/api/test/chanda.e2e-spec.ts`, `chanda-books.e2e-spec.ts`): every route; roles
  OWNER/ADMIN/ACCOUNTANT/TEACHER/GUARDIAN; masking; another institute refused; idempotency;
  spreads, advances, part payments, voids freeing months; the books end to end; batch receipts;
  the month list and donor report on hand-computed numbers (FakeClock across a year boundary);
  **a chanda donation posts into the books exactly as a donation does**, through 3b's run.
- **Shared unit tests** (`chanda.test.ts`); **web unit tests** for the month list's and report's
  helpers; **Playwright** (`apps/web/e2e/chanda.spec.ts`, CI only): an admin makes a regular donor
  with a pledge, a book and a collector; an accountant records two months' chanda from a paper
  leaf, prints the month's list and several receipts at once; the donor-wise report shows the dues.

## Decisions

Recorded as DC-1… (see decisions-pending.md). The main ones: roles (MD-15: managers set up,
accountants record and print), no new role (a collector is a staff member or a named person),
the date (MD-10: the day it is recorded; the leaf's date is information only), months
(Asia/Dhaka calendar months; the month a pledge is made counts), changes only from the current
month on, oldest-first spread with a 12-month advance cap, dues never negative (paid ahead shown
apart), a voided donation's leaf stays used, leaves cancelled by managers only.
