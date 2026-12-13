# Fees

Module `FEES`. API: [`apps/api/src/fees`](../apps/api/src/fees). Rules shared by the API, the web
app, the seed and the tests: [`packages/shared/src/fees.ts`](../packages/shared/src/fees.ts);
request and response shapes: [`fees-api.ts`](../packages/shared/src/fees-api.ts). Web:
[`apps/web/src/app/(app)/fees`](<../apps/web/src/app/(app)/fees>) and
[`/children/[id]/fees`](<../apps/web/src/app/(app)/children>) for guardians. Tables, RLS and
grants: [database.md](database.md) → Fees.

Donations (lillah, zakat and other funds) are **not fees**: they come from anyone, not a
student, and live in their own module and tables ([donations.md](donations.md)); one bKash/Nagad
TrxID is never both a fee and a donation (MD-26, below). Boarding and meal
charges **are** fees: ordinary monthly dues of heads with an audience ([boarding.md](boarding.md)).

Money is integer paisa everywhere. Dates are calendar dates in the tenant's timezone; "today"
always comes from the server. The bKash gateway (tokenized checkout) is not built yet: see
[backlog.md](backlog.md).

## Who does what

| Who                          | May                                                                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OWNER                        | everything below, and the only one who changes **where money goes**: the institute's bKash/Nagad numbers                                                        |
| ADMIN                        | setup (heads, amounts, terms, concessions, families, settings), cancel a due, waive a fine, recalculate, void a payment, reminders, see the numbers (read only) |
| ACCOUNTANT                   | the counter (find a student, ledger, collect cash), receipts, daily closing (their own), verify/reject bKash/Nagad transfers, reports                           |
| TEACHER (without ACCOUNTANT) | no fee route at all (403)                                                                                                                                       |
| GUARDIAN                     | their own children's fees (`/me/children/:id/fees`, 404 for any other child): dues, receipts, paying online, "I paid by bKash/Nagad"                            |

One person may hold TEACHER and ACCOUNTANT together (a class teacher who collects fees): fee
access comes from ACCOUNTANT only, teaching rights stay those of a teacher. The staff page has a
one-step "give fee collection" action.

The accountant searches by guardian phone but sees it **masked** (`018•••••101`), and only a whole
number searches by phone (a part of a number would let them reveal the hidden digits one guess at
a time). OWNER/ADMIN see phones in full (decision #19).

## Setup (OWNER/ADMIN)

- **Settings:** the month dues start (`dues_from`, the 1st of a month; nothing is generated
  before it is set, so switching fees on mid-year never back-charges), receipt SMS (on by
  default), the sibling rule (fixed or %, from the n-th child, default 2nd), a note printed on
  every receipt.
- **Heads:** name (bn/en), kind (admission, tuition, exam, session, other), frequency:
  - MONTHLY: due on a day of each month (1–28);
  - PER_TERM: the year's terms (each with an opening date and a due date);
  - YEARLY: due a number of days after the year starts;
  - ONE_TIME: due a number of days after admission, charged only to students admitted on or
    after "charge from" (empty: never automatically).
    Late fine per head: none, a fixed amount once late, or an amount per day up to a cap. Heads
    are deactivated, never deleted (a deactivated head frees its name).
- **Audience** (madrasa pack 2b, [boarding.md](boarding.md)): who a head charges, chosen when it is
  made and never changed (MB-12): `ALL` (every enrolled student with an amount: every head before
  2b, and the default), `BOARDERS` (students holding a seat on the due date) or `MEAL_PLAN`
  (members of one meal plan on it). Boarding and meal heads are monthly only and need the BOARDING
  module (422 `BOARDING_OFF`).
- **Amounts:** per year, head and class level; a study-group row overrides the class row (0 =
  free for that group). "Copy from another year" fills only what is missing.
- **Concessions:** per student, head and year: fixed or %, full (100 %) or half (50 %) free
  studentship, a scholarship (needs a reason); from a date; ended (with a reason), never deleted.
  Concessions on one head never overlap in time.
- **Families (siblings):** students who share a guardian phone are only **suggested**: guardians
  often give a relative's phone. The sibling discount applies only to a family an OWNER/ADMIN
  confirmed; members are removed with a reason. Inside a family the student in the highest class
  pays full; ties go to the earlier admission. A due gets the larger of the manual concession and
  the sibling discount: they never stack.

Every setup change is audited.

## Dues

A due is what one student owes for one head and period (`YYYY-MM`, `T:<term>`, `Y`, `ONCE`). It
exists when the period has started (or is paid ahead at the counter), starts on or after
`dues_from`, has not ended before the student was admitted, and the student's class (or group)
has an amount for an active head. A student admitted inside a period gets at least 7 days to pay.
A head with an audience (2b) also needs the seat or the meal plan membership held on that due's
due date; the generator asks the boarding module through `FeeAudienceRoster` (only when such a
head exists, so other institutes run exactly as before). Ending a seat cancels the later unpaid
boarding dues it no longer holds, or is refused over a paid one (409 `PAID_BOARDING_DUE`, MB-7).
Such a due (`cancelled_unheld`, only on a boarding or meal head's due) does not keep its period:
a seat that holds the month again makes it again in the current academic year (one live due per
student, head, year and period); a month of an earlier year is listed to the office, not made
again. An admin's cancel keeps it, as below. A due someone touched (paid, or a fine waived) is
never cancelled by an end: the end is refused.

**The admission date** the dues count from (sprint 1 P3, decision P3-K, review focus 5) is the day
the student was created, except for a child **admitted into a year that has not started and is not
current yet** (in December, for January), by staff or from an application (from an application also
when that year is already current, P3-a18): `admit()` then records that year's start in
`students.admission_date_for_dues`, and the dues of that year and later ones count from it (for an
earlier year, from the later of the creation day and that year's start, P3-a19). So their
admission fee is due `year start + offset` (not already late, not skipped because the fee "charges
from" 1 January) and their first month is due on its usual day (no late-joiner days). Nothing is
derived: imports, existing students and admissions into the current year keep the creation day
exactly as before (`duesAdmissionDate` in `packages/shared/src/fees.ts`; sibling ranks still order
by the creation time). **Before deploying:** no data check is needed: the column is added empty
for every existing student, so no existing student's dues change. See [admission.md](admission.md).

- **Generated idempotently:** insert … ON CONFLICT DO NOTHING on student + head + year + period
  (a one-time fee once ever), so a due is never created twice.
- **Correctness never depends on the nightly job.** Opening a ledger (counter, guardian) generates
  that student's dues; reminders generate their students' first; reports queue the day's run.
  The nightly run (00:30 Asia/Dhaka, queue `fees`) visits only institutes listed in Redis
  (`fees:tenants`, re-listed whenever fees are used), 500 students per transaction, with no person
  acting (audit rows have no actor).
- **Snapshots:** a due copies its amount, concession and fine rule when it is created. Later setup
  changes apply to new periods. "Recalculate unpaid dues" (OWNER/ADMIN) rewrites only untouched
  dues (nothing paid, no fine waived): for a few students now (e.g. a family just confirmed), for
  the whole institute in the background.
- **Cancel** (OWNER/ADMIN, reason): only a due with nothing paid; it stays visible, struck
  through, and is never generated again. A cancelled due never changes again (database trigger).

## One-off charges

A charge another module makes for one student, once (workload item 2, DR-B, the first: a
document request's fee). `FeeChargesService.chargeOnce` takes the fee locks, finds the current
academic year (409 `NO_CURRENT_YEAR`), checks the head is an active `OTHER` head for every
student (audience `ALL`: a boarding or meal head's dues follow a seat or a plan) (422
`HEAD_NOT_USABLE`) and creates a due due today with no fine, period `DOC:<request id>` (the
`fee_dues_period_key` CHECK allows `YYYY-MM`, `T:<uuid>`, `DOC:<uuid>`, `Y` and `ONCE`). The plan
never makes or recalculates such a due (it is not in any class's amounts), so a fee change leaves
it alone. It is paid like any due (counter, gateway, bKash/Nagad) and cancelled through
`cancelDue` (refused once anything is paid, and while an online or bKash/Nagad payment of it is
being checked: 409 `PAYMENT_PENDING`). Audited as `fee_due` CREATE with `oneOff`. The UI
calls the period "Document request".

## Fines and balances

`dueBalance()` in `fees.ts`:

- days late = (the day the principal was fully paid, or today) − the due date;
- FLAT: the amount once a day late; PER_DAY: days × the amount, at most the cap;
- owed fine = accrued − fine paid − fine waived (never below 0); a waiver of "all" stops it for
  good;
- the fine stops on the payer's date of the payment that completed the principal; a partial
  payment does not stop it; voiding that payment starts it again.

## Collecting cash (the counter)

`POST /fees/payments` for one student: choose dues (and periods to pay ahead), an amount up to
what they owe (partial payments allowed). Principal is paid oldest due first, then fines.

- The counter sends what it showed as owed; if it moved meanwhile: 409 `DUES_CHANGED`.
- `clientRequestId` is new for every attempt; a retried request returns the same receipt.
- Locks, always in this order: the tenant's fee lock (shared), the student's (then an online
  payment intent's row), a TrxID's, the receipt counter row, the SMS lock (`fee-locks.ts`).
- The cached totals on a due (paid principal and fine, the day the principal was cleared, waived
  fine) are re-derived from the allocations of live payments and the waivers, never incremented.
  A deferred database trigger checks every allocation at commit: never to a void payment or a
  cancelled due, never more than the payment.

### Scanning an ID card (workload item 1, 13 Dec 2026)

The QR on a student's ID card (its verification URL, docs/documents.md) opens their ledger at the
counter. A USB scanner types the URL and Enter into the counter's search; a phone reads the QR
with the camera (the browser's own Barcode Detection API: Chrome on Android, macOS and ChromeOS;
the button is shown only where it works, so Windows desktops and iPhones use a USB scanner or
type). Nothing new to install. A USB scanner types through the computer's keyboard layout: keep it
on English (Avro or Bijoy in Bangla mode mangles the URL; Caps Lock does not matter).

- `GET /fees/students/by-card?code=…` (OWNER/ADMIN/ACCOUNTANT, FEES): the URL or the bare code
  (any case, grouped or not; any origin, since only the code's hash finds the card). The answer
  is the counter's usual student hit.
- Only this institute's ID cards count (a TC or marksheet QR is not a card): 404
  `CARD_NOT_FOUND` otherwise, also for a deleted student. A cancelled card (lost and reissued):
  409 `CARD_REVOKED` (lost and reissued, or cancelled in the register), so the office asks for
  the current card.
- A leaver's live card (transferred, graduated) still opens their ledger: dues may be left to
  collect, though the register shows the card as no longer valid.
- The fees module asks the documents module's `IdCardLookup` (its own small Nest module, like
  `DonationTrxIdsModule`), never the `issued_documents` table itself.
- A card's code never goes into the page address (it is the card's secret, and Back must not
  open the student again). After a failed scan at a desk the text is selected, so the next scan
  replaces it. A bare code is taken as a card only when it starts with a digit (as every code
  does), so a long name is still searched as a name.

## Receipts

- Numbered per institute and **calendar year** of the day it was recorded: `2026-000123`. The
  number comes from a counter row updated inside the payment's transaction, so a payment that
  rolls back gives its number back: **no gaps** (tested with concurrent payments and rollbacks).
- Bangla receipt (`components/fees/receipt.tsx`): A5 or 80 mm thermal, named `@page` rules, black
  on white; amounts and dates in Bangla digits, the receipt number, ID and TrxID in ASCII; the
  amount in words (`amountInWords`, lakh/crore).
- After commit, an SMS to the primary guardian (fixed Bangla text, at most 2 SMS), under the
  institute's daily SMS cap, its cost logged when sent. A receipt SMS that has not gone out when
  its payment is voided is cancelled.

## Voids

Payments are never edited or deleted. OWNER/ADMIN void one, once, with a reason
(`POST /fees/payments/:id/void`): its dues owe again (and their fines run again), the receipt
shows VOID with the reason, a linked bKash/Nagad submission becomes VOIDED (its TrxID free again).
Audited. Voiding gives no money back by itself: refunds happen outside the app.

## Daily closing

`GET /fees/closing?date`: per collector and method. A payment counts on the day it was recorded;
a void is deducted on the day it is made (listed with the payment's own date), so a closed day
never changes afterwards. Totals: collected, voided, net. An accountant sees only their own.
Online payments are under no collector (the guardian paid them; P7a-V) but on a line of their
own, "Online (SSLCommerz)" (`online`: count, by method, voids made that day, net), in the
whole-institute closing only (OWNER/ADMIN, no collector chosen; P7b-L). It counts in collected and
net, never in cash in hand (the money went to the SSLCommerz account); an accountant's own
closing, or one collector's, has none.

## Online payments (SSLCommerz)

Sprint 1 P7a, sandbox only. The owner saves, tests and switches on the institute's SSLCommerz
store (Setup → Online payments); guardians then pay chosen dues of their child online, in full
(S22): the request names dues, never an amount; the server computes what they owe today (fines
included) and keeps what each owed (the snapshot). A payment is posted only after SSLCommerz's own
validation API confirmed our transaction ID, BDT and the exact amount, at low risk, and the dues
still owe exactly the snapshot; anything else waits for review with the money recorded and no
receipt (S23). Everything about it: [payments.md](payments.md).

- **Channel `GATEWAY`** (S21): methods `BKASH`, `NAGAD`, `ROCKET`, `CARD` or `OTHER_ONLINE` (from
  SSLCommerz's card type), the TrxID is SSLCommerz's `bank_tran_id` (its own format, P7a-I), no
  sender, and the payment names its intent (one live payment per intent). `recordPayment` takes it
  from the payments module only, in a job acting as the guardian who paid.
- **Paid on the checkout day** (P7a-E): the fines were counted to that day, so a payment that
  crosses midnight is not refused; recorded on the day it arrives (its receipt number's year).
- **Receipts:** "অনলাইনে (SSLCommerz) · <method>", the bank's and our transaction IDs, "paid
  online" instead of a collector; the same receipt SMS (P7a-U).
- **The counter** sees a due being paid online (`onlinePending`, a badge) and still takes cash;
  the online money then waits for review (`DUES_CHANGED`), never on a due, never twice.
- **Voids:** voiding an online payment sends its online payment back to review (`VOIDED`, P7a-G).
- **A TrxID a donation holds** (MD-26): a bKash or Nagad gateway payment whose `bank_tran_id` a
  live donation of that method uses (compared exactly as stored) is not posted: settle sends it to
  review as `DUPLICATE`, the money recorded on it, and applying it is 409 `TRX_ID_USED` until the
  donation is voided.
- **Daily closing:** online payments are under no collector (P7a-V) and have their own line in the
  whole-institute closing (P7b-L, above); the collections report by collector shows them as one
  "Online (SSLCommerz)" line.
- **Reconciliation (P7b):** SSLCommerz is asked about every online payment by our transaction ID
  at +5 min, +30 min, +2 h and +25 h, so a lost notification still ends in a receipt or in review;
  what never completed expires at +25 h.
- **Who resolves (P7b-D):** an online payment SSLCommerz confirmed but that did not match waits in
  the review queue (Fees → Online payments → to check). The OWNER or an ADMIN applies the money to
  chosen dues of the child (a gateway payment, dated the day SSLCommerz took the money, P7b-F),
  records it as refunded outside the app, or dismisses what holds no money; an ACCOUNTANT sees the
  queue and may ask SSLCommerz again. Money is never dismissed and never applied twice.
- **Reports:** the online payments report (Reports → Online payments: by the day each was
  started and where it stands now, with SSLCommerz's charges, S24; CSV and print) and the
  dashboard's "to check" count, which includes the queue (P7b-M).
- **Locks:** step 2a, the intent's row, after the student's lock (`fee-locks.ts`).

## bKash/Nagad without the gateway

1. The OWNER lists the institute's own numbers (personal, merchant or agent).
2. A guardian (or staff, for a student) submits the amount, the TrxID and the sender's number for
   chosen dues. TrxIDs are typed loosely (spaces, lower case, Bangla digits) and stored upper case.
   At most 5 waiting per child, 20 per person per hour. Each submission carries a
   `clientRequestId`: a retry whose answer was lost (no answer, or a 5xx) reuses it and gets the
   saved submission back, never "TrxID already used". The same id with other details, or from
   another person, is refused (422 `IDEMPOTENCY_MISMATCH`).
3. Staff check it in the institute's own app, then **verify** (a payment and receipt dated the day
   it was submitted, so a fine stops there; the dues may be re-picked if they were paid meanwhile)
   or **reject** with a reason.

A TrxID is open once per method (waiting or verified submissions, live payments): checked under a
per-TrxID lock and by partial unique indexes; free again after a reject or a void. The sender's
number is masked for the accountant.

**A TrxID a live donation uses is refused too** (MD-26, both directions since the day run of 30
Nov 2026; [donations.md](donations.md)), with the same 409 `TRX_ID_USED`:

- **Where:** submitting (a guardian, or staff for a student), verifying a submission, and every
  live bKash/Nagad payment `recordPayment` writes (a verified transfer, and the gateway's: below).
  The counter takes cash only and has no TrxID.
- **How:** the fees module asks the donations module's `DonationTrxIds` (never its tables) through
  `FeeTrxIds.lockAgainstDonations`, under the same per-TrxID lock a donation takes before it checks
  fees (`FeeTrxIds.lock`). Whichever commits first, the other sees it, so a fee and a donation of
  one TrxID never both commit, in either order or at once (tested both ways with the lock held).
- **The same TrxID:** the same method and the same characters as stored (`normalizeTrxId`: a
  donation's bKash/Nagad TrxID takes the fees form). A Nagad donation never blocks a bKash fee.
  Cheque, bank and other donation references, and cash, are never compared.
- **Live:** a voided donation frees its TrxID. The DONATIONS module being off changes nothing: the
  donations, and their money, still exist.
- **READ COMMITTED only:** the check reads after the lock, so every fees path that takes a TrxID
  refuses any other isolation level (409 `TRANSACTION_ISOLATION`; MD-27, MD26-e). The API's
  requests and jobs run READ COMMITTED, pinned whatever the database's default (MD-31,
  [database.md](database.md) → Querying → The isolation level), so the refusal is defence in
  depth; the only other transaction, the export's read-only snapshot, takes no TrxID.

Tests: `apps/api/test/fees-donation-trxid.e2e-spec.ts` (and the gateway's in
`payments-review.e2e-spec.ts`).

## Reports and reminders

- Due list by class/section, defaulters (overdue for at least N days and ৳ amount), collections by
  day, month, head, method or collector (money kept: void payments left out). CSV with a BOM,
  ASCII digits and formula-safe cells; print. The due list (and the dashboard's overdue) covers
  students still here: active, not deleted, enrolled this year. A student who left keeps their
  arrears on their own ledger.
- Reminders (OWNER/ADMIN): a preview gives the students, those without a phone, those already
  reminded, segments, cost and what today's SMS cap leaves; sending needs the same count (409
  `PREVIEW_CHANGED`) and runs in the background. One reminder per student per overdue period
  (dedupe key `fee-reminder:<student>:<latest overdue due>`); cancelled at send time if they paid.
- Dashboard card: this month so far against the same days of last month, overdue (amount and
  students, as the defaulters list counts them), transfers waiting to be checked.

## A new academic year (sprint 1 P5, S16, S17)

Rules of the promotion itself: [promotion.md](promotion.md).

- **Nothing moves (S17).** A promotion creates, changes and moves no due and no payment (tested).
  Old dues stay on their year:
  - a promoted student or a repeater, once enrolled in the new year (and once it is current),
    is on the due list with them; the row's `previousYearsPaisa` (and the totals', and a
    "previous years" column and CSV column) says how much of it is from earlier years;
  - the staff ledger and the guardian's fees page mark such dues "previous year" (the ledger's
    `currentYearId` names the current year), with a subtotal on the staff ledger;
  - a leaver leaves the due list and gets no new dues, but keeps the ledger and can pay at the
    counter.
- **Leavers with dues** (Reports → "Leavers with dues", `GET /fees/reports/leavers-with-dues` and
  `/csv`, OWNER/ADMIN/ACCOUNTANT, P5-K): everyone who owes but is not on the due list: leavers
  (with status and date), ACTIVE students not enrolled in the current year ("not carried over"),
  and deactivated students; each with the balance of all their open dues (every year) and their
  latest class. Phones masked for the accountant; the CSV as the other reports (BOM, ASCII digits,
  formula-safe).
- **The admission fee is never charged again** (one ONE_TIME due per student and head across all
  years); a YEARLY fee is charged each year.
- **Copies into the new year** (OWNER/ADMIN, the wizard's fee step; each can run again and keeps
  what is there; only into a year that starts later, and terms and concessions only from the
  year just before it, `422 YEAR_ORDER`):
  - amounts: `POST /fees/amounts/copy` (missing rows only);
  - terms: `POST /fees/terms/copy`, exactly one year later (29 Feb → 28 Feb); a term of the same
    Bangla name already in the new year is skipped; dates that fall outside the new year are
    copied and counted (`outsideYear`, P5-M);
  - concessions: `POST /fees/concessions/copy` (off by default in the wizard): those still
    running on the old year's last day, for students still ACTIVE and enrolled in the new year,
    from the new year's first day; one already there on that head is skipped (P5-N); one ending
    in the new year keeps its end date. The audit row lists the copied student and head pairs.

## Transfer certificates (sprint 1 P9b, S25)

The documents module asks the fees module what a leaving student owes, never the fee tables
([documents.md](documents.md) → Transfer certificates): `FeeBalanceReader.owedToday(studentId)`
(`apps/api/src/fees/fee-balance-reader.ts`, exported by `FeesModule`).

- **The ledger's answer:** it takes the fee locks as the counter does (the tenant's shared lock,
  then the student's) and keeps them to the end of the TC's transaction, generates the dues the
  student should have by today exactly as the ledger does (a month nobody opened yet still
  counts), then sums `dueBalance` over the open dues as of today. Null without FEES.
- **It writes nothing else:** no payment, and no due beyond that generation (tested: the ledger
  opened afterwards generates nothing more and lists no payment; a refused TC rolls the generation
  back with it).
- **Lock order, step 0:** the TC holds the student's row `FOR NO KEY UPDATE` before the fee locks,
  so no fee path may lock or update the students row after taking them (`fee-locks.ts`). A counter
  payment for that student waits for the TC's transaction (tested).
- **`pending(studentId)`:** dues an online payment in progress names and bKash/Nagad submissions
  waiting, shown on the TC's dues step so nobody overrides the dues or takes cash twice.
- **The TC's rule (S25, P9-M):** above zero a TC is still allowed, with a reason of 10–500
  characters kept with the balance in the TC's snapshot and its audit row; a balance different
  from the one the person saw is `DUES_CHANGED` (as at the counter). Only at zero does the paper
  say "All dues paid". Leaving with the TC stops new dues (only ACTIVE students get dues); what
  is owed stays on the ledger and in "Leavers with dues".

## SMS

Receipts and reminders share the institute's daily SMS cap with absent SMS (one budget; the cap is
set on the attendance settings page for now: design-backlog.md). Fixed Bangla templates in
`fees.ts` (`receiptSmsText`, `reminderSmsText`).

## Demo data

`pnpm db:seed` sets up Shapla (see [demo-accounts.md](demo-accounts.md) → Fees): an admin, an
accountant, a teacher who collects fees, four heads, amounts, terms, a sibling suggestion, a half
free studentship and the institute's numbers, plus an SSLCommerz account not set up and online
payments waiting in the review queue (demo-accounts.md → Online payments). Alo has FEES on with
nothing set up.
