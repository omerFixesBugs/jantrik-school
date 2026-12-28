# Donations: lillah, zakat and donation funds

Module `DONATIONS` (madrasa pack 2a; plan: [plans/sprint-2-madrasa-phase-2.md](plans/sprint-2-madrasa-phase-2.md),
decisions MD-1 to MD-24 in [decisions-pending.md](decisions-pending.md)). API:
[`apps/api/src/donations`](../apps/api/src/donations). Rules shared by the API, the web app, the
seed and the tests: [`packages/shared/src/donations.ts`](../packages/shared/src/donations.ts);
request and response shapes: [`donations-api.ts`](../packages/shared/src/donations-api.ts). Web:
[`apps/web/src/app/(app)/donations`](<../apps/web/src/app/(app)/donations>). Tables, RLS and
grants: [database.md](database.md) → Donations.

Donations are **not fees**: a fee payment always belongs to a student and pays that student's
dues; a donation comes from anyone and goes into a fund. The two modules share no table. The money
rules are the same as fees ([fees.md](fees.md)): integer paisa, gap-free receipt numbers, void
instead of edit or delete, idempotent writes, audit, a daily closing.

The module is switched on by the platform. It was free until self-serve step 2b (MD-2); since
then it has a price in the institute's plan, ৳0 until a platform admin sets one
([platform.md](platform.md) → Subscriptions and billing).

## Who does what (MD-15)

| Who               | May                                                                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OWNER, ADMIN      | everything: funds setup, donors (create, edit), donations (record, void), pay out, move money, reports                                                                                    |
| ACCOUNTANT        | donors (create, search), record donations, print receipts, statements, their own daily closing                                                                                            |
| (item 6)          | managers: collectors, pledges and their changes, books, issues, returns, cancelled leaves; accountants: collect chanda, the month's list, receipts together, books, the donor-wise report |
| TEACHER, GUARDIAN | no donations route at all (403)                                                                                                                                                           |

An accountant sees a donor's name and phone **masked** (`017•••••201`) only, never the address
or the note (MD-25), and finds a donor by phone only with the whole number (as fees, decision
#19). A receipt never shows a donor's phone (MD-9).

## Funds

- A fund has a **kind** (`ZAKAT`, `LILLAH`, `SADAQAH`, `GENERAL`, `CONSTRUCTION`, `HIDES`,
  `OTHER`), a Bangla name (English optional), a **receipt prefix** (1–4 capital letters, unique in
  the institute) and an order. The kind and the prefix never change.
- **Restricted** funds keep their money apart: nothing is ever transferred out of them, and every
  payment out of them names who received it. **Zakat and lillah are always restricted** (MD-4).
  Any other fund may be made restricted (Qurbani hides, for example); a restriction is never
  lifted, by anyone.
- "Create the usual funds" makes যাকাত তহবিল (Z), লিল্লাহ তহবিল (L) and সাধারণ দান (G) when the
  institute has no fund with that prefix (MD-5). Funds are closed (deactivated), never deleted; a
  closed fund takes nothing new but keeps its balance and statement (MD-18).

## Donors

Someone who gives: a name (as typed, any script), an optional mobile number, address and note. A
donor is not a student, guardian or user (MD-8) and is never deleted. A donation may be anonymous
(no donor).

## Donations and receipts

`POST /donations/receipts`: a fund, an amount, how it was given (`CASH`, `BKASH`, `NAGAD`,
`BANK`, `OTHER`), a reference (a bKash or Nagad TrxID is required, counts once among live
donations and is never a fee too, MD-26 below; a cheque or bank reference is optional and may
repeat; cash has none), the donor (an existing one, a new one, or nobody) and a note.

- **Dated the day it is recorded** in the institute's timezone (MD-10; no back-dating in 2a).
- **Receipt numbers per fund and calendar year** (MD-7): `Z-2026-000012`. The number comes from a
  counter row (`donation_receipt_counters`) updated in the donation's transaction, so a donation
  that rolls back gives its number back: **no gaps** (tested with 30 donations at once and 5
  rolled back).
- **Idempotent:** `clientRequestId` is new for every attempt and reused by a retry, which gets the
  same receipt (`replayed: true`, no second audit row) only when every field and the person match
  (MD-29); anything else is 422 `IDEMPOTENCY_MISMATCH`. Checked under an advisory lock on the id, so two retries in
  flight never both write.
- **The receipt** (A5 or 80 mm thermal, black on white, like the fee receipt): the institute, the
  fund's name and kind, the receipt number (ASCII), the date, the donor's name (or "anonymous"),
  the amount in figures and words (Bangla digits and words in bn), the method and reference, who
  received it, and VOID with the reason once voided. No SMS in 2a (MD-11).

## Paying out and moving money

- **Pay out** (`POST /donations/disbursements`, OWNER/ADMIN): a fund, an amount, a purpose and the
  beneficiary: a student of the institute or a typed name (never both). **A restricted fund pays a
  named beneficiary only** (MD-12); an unrestricted fund may pay without one.
- **Move money** (`POST /donations/transfers`, OWNER/ADMIN): from one fund to another, with a
  reason. **Never out of a restricted fund**; into one is allowed. The web form lists only active,
  unrestricted funds as the source.
- **No fund ever goes below zero** (MD-13): a payment out, a transfer out, the void of a donation
  and the void of a transfer in are refused (409 `FUND_BALANCE_LOW`, with the balance) when they
  would. A bounced donation that was already spent is covered first by a transfer into its fund
  (allowed), then voided.

## Voids

Money is never edited or deleted. OWNER/ADMIN void a donation (on its receipt), a payment out or a
transfer (on the fund's statement), once, with a reason (409 `ALREADY_VOID` the second time). A
voided entry stays listed, struck through, and no longer counts. Voiding gives no money back by
itself: refunds happen outside the app. Voiding a transfer into a restricted fund only returns
money that came from the other fund, and only while the fund stays at or above zero (MD-14).

## Balances

A fund's balance is **live donations − live payments out + live transfers in − live transfers
out** (voids never count). It has one definition, the SQL function
`donation_fund_balance(fund_id)` (MD-22), which every figure of the API and every database check
uses. `fundBalance` in `packages/shared` does the same arithmetic for tests and screens.

## What the database enforces itself (review focus 1)

The service checks every rule first, with a clear error code; the database refuses the same
things for any caller, the API's own login (`jantrik_app`) included
(migration `20261129130100_donations`):

- `donation_funds_restricted_kinds`: zakat and lillah are restricted;
- trigger `donation_funds_guard`: a fund's kind, prefix, institute and creator never change; a
  restriction is never lifted (for every role);
- trigger `donation_entries_insert_guard`: entries are created live; **no transfer out of a
  restricted fund**; a restricted fund's payment out names its beneficiary;
- trigger `donation_entries_void_only`: ACTIVE → VOID once, nothing else changes;
- balance triggers: after a payment out, a transfer, or the void of a donation or of a transfer,
  the fund it lowers is locked and its balance must be at or above zero;
- grants: no DELETE on any donations table; money rows may only be updated on their void columns.

Tests: `packages/db/test/donations-rls.test.ts` (as `jantrik_app` in two institutes) and
`packages/db/test/donations-balance-property.test.ts` (5 seeds × 150 random donations, payments
out, transfers and voids: the database accepts and refuses exactly as an independent model, every
balance equals the model's, none is negative, nothing ever left zakat or lillah by transfer).

Since money review rounds 1 and 2 (migrations `20261129130300` to `20261129130800`), the
database also refuses:

- any entry into or out of a **closed fund**;
- a donation whose **receipt number** is not the one its fund's counter just issued in the same
  transaction (the counter's `issued_xact`, the top-level transaction, so a savepoint is fine);
- a counter that does not start at receipt 1 or moves by anything but one (no skipped or reused
  numbers, also from raw SQL);
- a bKash/Nagad TrxID not in the fees form;
- a name with control, separator or format characters (Bangla's joiners allowed), blank-looking
  letters (the Hangul fillers, the blank Braille pattern), or nothing but spaces and punctuation.

Every lock that guards a balance is a **write** of the fund's row (a payment out, a transfer, a
void; the triggers do the same), so a transaction at REPEATABLE READ or SERIALIZABLE fails to
serialize (409 `BUSY`) instead of reading an old balance. The API's own transactions are READ
COMMITTED whatever the database's default (MD-31, [database.md](database.md) → Querying → The
isolation level); the write stays as defence in depth. A donation only takes its fund FOR SHARE
(it never lowers a balance).

**NOT VALID CHECKs** (`20261129130400`, `20261129130600`): PostgreSQL checks them on every new or
changed row, and the fund lock's `UPDATE … updated_at = updated_at` changes the fund's row. So a
fund row written before those rules that breaks them (an invisible name) blocks every payment out,
transfer and void of that fund until it is renamed. That can only happen on a scratch or test
database: production has no donation rows from before these migrations.

## What only the service checks

These rules are the API's, not the database's (a raw SQL writer as `jantrik_app` could break
them; nothing else writes these tables):

- **The date:** an entry is dated the day it is recorded in the institute's timezone (MD-10), and
  a void is stamped when it is made. The database cannot know "today": the end-to-end suite runs
  on a fixed day only the API knows (`JANTRIK_TEST_TODAY`).
- **Idempotency:** a retry is answered only when every field and the person match (otherwise 422
  `IDEMPOTENCY_MISMATCH`).
- **One bKash/Nagad TrxID is never both a donation and a fee** (MD-26, both directions since the
  day run of 30 Nov 2026). The modules ask each other's services, never each other's tables:
  - a donation is refused (409 `TRX_USED`) when the fees module counts its TrxID (a live fee
    payment, or a waiting or verified submission), through the fees module's `FeeTrxIds.inUse`;
  - the fees module refuses (409 `TRX_ID_USED`) a TrxID a live donation uses, through this
    module's `DonationTrxIds.inUse` (`apps/api/src/donations/donation-trx-ids.ts`, in a small Nest
    module of its own, `DonationTrxIdsModule`, so `FeesModule` imports it while this module
    imports `FeesModule`): on a submission, its verification and every bKash/Nagad payment
    recorded, the gateway's too ([fees.md](fees.md) → bKash/Nagad without the gateway). Donations
    check their own TrxIDs through the same reader (MD-17).

  Both checks run under the fees module's per-TrxID lock (below), at READ COMMITTED only, so
  whichever commits first, the other sees it: the two never both commit, in either order or at
  once. A voided donation frees its TrxID for fees; a voided fee payment or a rejected submission
  frees it for donations. The fees side checks donations whether DONATIONS is on or off. Cheque,
  bank and other references are never compared.

- **Who may:** roles (MD-15), donor phones masked and addresses and notes hidden for an accountant
  (MD-9, MD-25), a disbursement's student not deleted.

## Monthly chanda (build program item 6)

Regular donors (মাসিক চাঁদা): a **pledge** per donor and fund, an amount a month from a first
month, optionally a last month and a collector (build plan: [plans/donor-chanda.md](plans/donor-chanda.md),
decisions DC-1 to DC-33 in [decisions-pending.md](decisions-pending.md) → "Build program item 6").
Rules shared by the API, the web app and the tests: [`chanda.ts`](../packages/shared/src/chanda.ts);
shapes: [`chanda-api.ts`](../packages/shared/src/chanda-api.ts). Same module, no new role: OWNER
and ADMIN add collectors and pledges and change them; an ACCOUNTANT collects chanda and sees and
prints the lists and the report (DC-1).

- **Collectors** (`/donations/collectors`): a staff member, or a named person without an account
  (DC-3). Never deleted; made inactive once their books are back (409 `COLLECTOR_HOLDS_BOOK`); a
  staff member added again while inactive is active again (DC-28).
- **A pledge** (`POST /donations/pledges`, an existing donor or a new one): one live pledge per
  donor and fund (409 `PLEDGE_EXISTS`); the first month within a year of the current one, the month
  it is made by default (DC-5, DC-6). Its donor, fund and first month never change.
- **Changes from a month on** (`POST /donations/pledges/:id/terms`, DC-7): a new amount, a pause or
  a resume, from the current month at the earliest; each is a new version (1, 2, …) and past months
  keep their amount. A paused month asks nothing. **An end** (`POST …/end`, DC-8) names the last
  month (never before a month already paid; at most the month before the first: a mistake), or
  `null` to open it again. An end moved later, or removed, never makes a past month ask: only
  while the old last month is last month or later (DC-22, else 422 `PLEDGE_REOPEN_PAST`: a new
  pledge starts from now), and only in an open fund (the database refuses it too: DC-30). An end
  set to the wrong past month is mended by a new pledge from the month after it (DC-31: the
  pledge's page fills the form). An end keeps its request id's record (DC-23).
- **What a month asks** is one SQL definition, `donor_pledge_month_amount(pledge, month)`: the
  latest version whose `from_month` is not after the month; 0 when paused, before the first month
  or after the last. `chanda.ts` mirrors it for the screens.
- **Dues** (DC-10) = what the months up to the current one ask − what live donations paid towards
  them, never below 0 (money paid ahead shown apart). A reminder, never an invoice, never posted.
- **Collecting chanda is recording a donation** (DC-2): `POST /donations/receipts` with `pledgeId`
  (the pledge's donor and fund, else 422 `PLEDGE_MISMATCH`), optionally `chandaFrom` (the month
  the donor names) and `paperLeaf`. The donation is written exactly as any other (receipt number,
  MD-29, TrxIDs, restricted funds, closing, audit, 3b's posting) and, in the same transaction,
  `donor_pledge_allocations` record which months it pays: **the oldest month with something left
  first**, or from the named month (earlier dues stay due), a part payment leaving its last month
  part paid, up to the end or 12 months ahead (DC-9). More than that is 422 `CHANDA_TOO_MUCH` with
  `maxPaisa`. The receipt shows the months and amounts (`chanda`) and the paper leaf.
- **A void frees its months** (DC-11): allocations of a void donation never count.
- **The month's list** (`GET /donations/chanda/month?month&collectorId&fundId`, and `/csv`,
  DC-15): each pledge that asks something that month or still has earlier dues, with the month's
  amount, paid, earlier dues and what to collect; A4 with the institute's name, a blank
  "collected" column and signature lines; CSV in bn or en. The month is 24 back to 12 ahead of the
  current one (422 `CHANDA_MONTH_RANGE`, DC-21); earlier dues never count a month after the
  current one, and are summed per version, never month by month. A closed fund's pledges are not
  on it, nor in its totals: nobody can pay them (DC-33).
- **Receipts printed together** (`GET /donations/receipts/batch`, DC-16): recorded receipts only,
  chosen ones by id or a day's (optionally of who recorded them, or of a field collector), at most
  200, in receipt order (`total` says how many matched); the web page prints them on A5 (one a
  sheet) or 80 mm (one after another). A field collector's receipts (DC-25): those written on a
  leaf the database recorded as theirs (they held the book, or were its last holder, when the leaf
  was recorded), and any other chanda recorded with them as the pledge's collector; a later
  change of collector or a book issued again never moves a receipt.
- **The donor-wise report** (`GET /donations/reports/donors?from&to&donorId&fundId`, and `/csv`,
  DC-17): at most 12 months; per donor and fund, live donations by the month received, and for a
  pledge what its months in the period (up to the current month) asked, what was paid and the
  dues. Accountants see phones masked, no addresses or notes, on paper and in CSVs too (DC-18).
  A closed fund's rows are marked "fund closed" and their dues are apart from the collectable
  total (`closedDuesPaisa`), as on the donors list (DC-33).
- **Closing a fund** (DC-27): only once each pledge of it has ended. **A fund whose pledges have
  paid the current month cannot close until next month**: an end is never before a paid month
  (DC-8), so such a pledge is live until the month has passed; to close sooner, void the payment
  for the month (or ahead) first, then end the pledge.
- **One request id, one request** (DC-32): an id already used by another kind of request
  (a donation, a payment out, a transfer, a pledge, a change, an end, an issue or a return) is 422
  `IDEMPOTENCY_MISMATCH`.

**What the database refuses itself** (migration `20261207400000_donor_chanda`, raw SQL and
`jantrik_app` alike): a month paid beyond what it asks (`DONATION_CHANDA_OVERPAID`; the
allocation trigger writes the pledge's row first, so two payments of one pledge wait for each
other), an allocation of a month that asks nothing (`DONATION_CHANDA_MONTH`), of another donor's or
fund's donation or a void one (`DONATION_CHANDA_PLEDGE`), outside the donation's own transaction
(`DONATION_CHANDA_LATE`: the fund's counter issued its number in this transaction), a donation's
allocations of two pledges or not adding up to its amount (deferred, `DONATION_CHANDA_AMOUNT`); a
version out of sequence, before the first month or after the last, or leaving a month overpaid
(`DONATION_PLEDGE_MONTH_PAID`); a pledge without its first version at commit; a last month before a
paid month; any change of a pledge's donor, fund, first month or creator, of a version, or of an
allocation; a new pledge into a closed fund; an inactive collector given a pledge or a book; a
month more than 12 months after the donation's month (`DONATION_CHANDA_AHEAD`, DC-24); a
pledge opened again, or its end moved later, in a closed fund (`DONATION_FUND_INACTIVE`, DC-30). The
database also records each month's collector (the pledge's, whatever is sent: DC-25). Rules that
need the institute's current month are the API's alone (DC-24): a change never from a past month
(DC-7), a first month within a year (DC-6), the re-open rule (DC-22), the month's list bounds
(DC-21) and a fund never closed while a pledge of it has not ended (409 `FUND_HAS_PLEDGES`,
DC-27).

## Paper receipt books (build program item 6)

Printed books of leaves that collectors carry (DC-12…DC-14). **Our receipt number stays the
official one**; a leaf is a reference printed on our receipt (book and leaf in ASCII). The book's
layout here (a number, a leaf range of at most 1 000, one fund or any) is **(verify against a real
madrasa's receipt book)**.

- **A book** (`POST /donations/books`, managers): its number (A–Z, digits, hyphens; Bangla digits
  accepted), its leaves, optionally a fund (then only that fund's donations). Range and fund never
  change; the number is unique in the institute (409 `BOOK_NO_TAKEN`). Books may share leaf
  numbers (DC-29): a book whose leaves overlap another's lists them (`overlaps`) when it is made
  and on its page, as a warning ("if your books share one numbering, check this"); nothing is
  refused until a real madrasa's book layout is verified (DC-12).
- **Issued and returned** (`POST …/:id/issue`, `…/return`, managers, DC-13): with one active
  collector at a time (409 `BOOK_ISSUED`), returned once, issued again afterwards; every issue
  stays in its history. Each names a request id whose record is kept (DC-23; a return's note
  too, DC-32): a late retry is answered and never applied again. The web's leaf picker offers returned books too, marked, for a
  leaf written before the return (DC-13).
- **A leaf is recorded once** (DC-14): used by one donation (`paperLeaf` on the donation, after the
  book was issued at least once; the leaf in range, `LEAF_RANGE`; of the book's fund, `BOOK_FUND`;
  its own date today or within a year, information only, `LEAF_DATE`), or cancelled by a manager
  with a reason (`POST …/:id/leaves`). A second use is 409 `LEAF_USED` (saying the receipt or the
  reason). A leaf never changes; a voided donation's leaf stays used.
- **The reconciliation** (`GET /donations/books/:id`): used, cancelled and unused leaves (with the
  unused ranges), the money recorded on it (live, and void apart), every leaf with its receipt or
  reason, the issues; printable for the committee.

The database refuses the same itself: the unique `(tenant_id, book_id, leaf_no)`, a leaf out of
range (`DONATION_LEAF_RANGE`), of a book never issued (`DONATION_BOOK_NOT_ISSUED`), of another
fund (`DONATION_BOOK_FUND`), of a void donation or outside its transaction, a paper date after the
donation's day or more than 365 days before it (`DONATION_LEAF_DATE`, DC-24), any change of a
leaf, a second open issue, an issue reopened (`DONATION_BOOK_RETURNED`) or before the last return. It
keeps only what is certain about books (DC-29): a book number once in the institute, a leaf once in
its book. It records each leaf's
collector (DC-25), and each end's, issue's and return's request (`donation_chanda_requests`,
checked against the state it left).

## Locks (always in this order)

1. the request id's advisory lock (`donations-req:<tenant>:<id>`), for writes;
2. for a bKash/Nagad donation, the fees module's per-TrxID advisory lock
   (`fees-trx:<tenant>:<method>:<TrxID>`, through `FeeTrxIds`, which refuses to run outside READ
   COMMITTED: 409 `TRANSACTION_ISOLATION`, defence in depth since the API's transactions are
   pinned there, MD-31). The fees module takes the same lock before it
   asks `DonationTrxIds` (MD-26). A donation's void takes no TrxID lock: until it commits, a fee
   of that TrxID is refused (the safe side);
3. the fund rows, in ascending id order: **written** (`updated_at = updated_at`) by a payment out,
   a transfer (both funds), a void (the fund it lowers; a transfer's void both funds) and a fund
   edit, and the triggers write the fund they check the same way; a donation takes its fund
   **FOR SHARE** only (it never lowers a balance), so donations do not wait on each other;
4. **a pledge's row, written** (`updated_at = updated_at`): a chanda donation, an amount change or
   pause, an end (item 6); the allocation, version and request triggers write it the same way, so
   two payments of one pledge, or a payment and a change or an end, wait for each other;
5. **a receipt book's row, written**: a leaf used (a donation from a paper leaf) or cancelled, an
   issue, a return (item 6); the leaf, issue and request triggers write it the same way;
6. the receipt counter row (through the upsert), for a donation only.

Item 6's other advisory locks, taken right after the request id's: `donations-collector:<tenant>`
(adding a collector), `donations-pledges:<tenant>:<donorId>` (a pledge made with an existing
donor, and every end or re-open: one live pledge per donor and fund) and
`donations-book:<tenant>:<bookNo>` (adding a book). A pledge made, ended or opened again then takes
its fund's row FOR SHARE (step 3), so a fund's closing waits for it or is seen by it (DC-27); the
pledge trigger takes it FOR SHARE too when an end moves later or is removed (DC-30). A void takes no pledge or book lock: it only lowers what a month holds.

## Reports

- **Funds** (`GET /donations/funds`): each fund's balance and this month's money in (donations,
  transfers in) and out (payments out, transfers out).
- **A fund's statement** (`GET /donations/funds/:id/statement?from&to`, and `/csv`; at most 366
  days, MD-28): every entry counts on its own day and **its void counts on the day the void was
  made**, as a reversal line (MD-23, as the closing), so a day once closed never changes and never
  shows the fund below zero. The opening balance is everything dated before `from` less the voids
  made before it; money in and out; the closing balance (for a period ending today, the fund's
  balance). The CSV has a BOM, ASCII digits and formula-safe cells, in bn or en.
- **The day's donations** (`GET /donations/receipts?date&page&pageSize`): newest first, in pages
  of at most 100 (MD-28).
- **The daily closing** (`GET /donations/closing?date&collectorId`): per collector, the donations
  recorded that day, the voids made that day (deducted on the day they are made, so a closed day
  never changes), by method and by fund, kept, and cash in hand. An accountant sees their own only
  (403 `OWN_CLOSING_ONLY`). It is separate from the fees closing (MD-16).

## Not here (later)

Sponsors of orphan or poor students, a collector role (DC-20), online donations through the
payment gateway (a public donation page), donor SMS (MD-11), voucher
numbers for payments out (MD-19), back-dating (MD-10), paying a poor student's fees from a fund
automatically (until then: a fee concession plus a recorded payment out, MD-20), in-kind gifts
(recorded when sold, MD-20).

**Fiqh** (what zakat may be spent on, tamlik) is the madrasa's responsibility: the app keeps the
money apart, demands a beneficiary for restricted funds and reports every taka.

## Demo data

`pnpm db:seed` gives the demo madrasa `nur-madrasa` the module, a donations accountant
(`01331000003`), the usual funds plus Qurbani hides (restricted), three donors, ten donations over
the last three weeks (one voided, two today), a zakat payment to a student, a lillah payment to the
boarding and a general → lillah transfer ([demo-accounts.md](demo-accounts.md) → Donations).
