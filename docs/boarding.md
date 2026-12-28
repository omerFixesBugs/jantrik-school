# Boarding and food

Module `BOARDING` (madrasa pack 2b; any institute may switch it on: a school with a hostel, a
madrasa without one). API: [`apps/api/src/boarding`](../apps/api/src/boarding). Rules shared by
the API, the web app, the seed and the tests:
[`packages/shared/src/boarding.ts`](../packages/shared/src/boarding.ts) and, for the charges, the
fees planner in [`fees.ts`](../packages/shared/src/fees.ts); shapes:
[`boarding-api.ts`](../packages/shared/src/boarding-api.ts). Web:
[`apps/web/src/app/(app)/boarding`](<../apps/web/src/app/(app)/boarding>). Tables, RLS and grants:
[database.md](database.md) → Boarding. The plan and its decisions (MB-1 to MB-19):
[plans/sprint-2-madrasa-phase-2.md](plans/sprint-2-madrasa-phase-2.md).

Kept light on purpose (MB-1): rooms, seats, meal plans, meal absences and monthly charges. No
inventory or kitchen stock. The platform switches the module on (free until self-serve step 2b, MB-2;
priced in the institute's plan since). Since build program item 8 the module also keeps the kitchen's bazar ledger (what was
bought, for how much, with photos of the shop's memo): [The bazar ledger](#the-bazar-ledger).

## Who does what (MB-13)

| Who               | May                                                                                                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OWNER, ADMIN      | rooms and meal plans (create, edit, close), seats (give, change room, end), members, absences; the bazar ledger (write, void, add photos)                       |
| ACCOUNTANT        | read everything (rooms, seats, meal plans, members, absences, the kitchen); the bazar ledger: write, and void or add a photo to their own entry that day (BZ-2) |
| TEACHER, GUARDIAN | no boarding route (403)                                                                                                                                         |

A hostel superintendent is an ADMIN for now (no own role).

## Rooms and seats

- **Rooms:** a name (unique among open rooms), optional building and floor, a capacity (1–100) and a
  note. A room is closed (deactivated) only when nobody holds a seat in it from today on, and its
  capacity never drops below the seats it holds on any day from today on (409 `ROOM_IN_USE`,
  `ROOM_FULL`). Never deleted.
- **A seat (an allotment):** a student, a room, an optional seat label (an identifier: ASCII
  `A-12`; typed loosely, Bangla digits and lower case accepted), the first day and, once ended, the
  last day held. The database refuses (and the service first, 409):
  - two seats of one student on any day (`SEAT_OVERLAP`, MB-3);
  - one label in one room held by two students on any day (`SEAT_TAKEN`: no double-booked seat);
  - more seats held in a room than its capacity on any day, also back-dated, also two at once
    (`ROOM_FULL`; under the room's row lock, review focus 5);
  - a seat in a closed room (`ROOM_INACTIVE`).
- **A room change** (`POST /boarding/allotments/:id/move`): the seat ends the day before the new
  one starts, in one transaction, so the month is charged once (MB-3). A planned end carries over.
- **Ending a seat** (`PATCH /boarding/allotments/:id/end`): the last day held. An end only moves
  earlier, never later and never reopens, and is made once: ending an ended seat again on the
  same day changes nothing (who ended it and why stay). The day before the start removes a seat
  given by mistake (never held). Before the office confirms, the end screen shows what the end
  would cancel and what blocks it (`GET /boarding/allotments/:id/end-preview?toDate`, changing
  nothing).
- **Seats and memberships are given under READ COMMITTED only** (the API's level, pinned whatever
  the database's default: MD-31, [database.md](database.md) → Querying → The isolation level): the
  one-seat-per-student and one-plan-per-student rules cannot hold under REPEATABLE READ, so a
  transaction at another level is refused with SQLSTATE 40001 (retry), as defence in depth. A new seat writes its room's
  row and a new membership its plan's, so a concurrent closing, capacity cut or seat fails instead
  of passing unseen (money review round 1 of #55).
- Back-dating is allowed: a seat from an earlier day makes the missing dues on the next ledger
  open, as any fee due.

## Charges are fee dues

A fee head has an **audience** (fees, Setup → Heads; chosen when the head is made, never changed:
MB-12; a wrong one is deactivated and a new head made):

- `ALL`: every enrolled student with an amount (every head before 2b, and the default);
- `BOARDERS`: students holding a seat on the due date;
- `MEAL_PLAN`: members of one meal plan on the due date.

Boarding and meal heads are monthly only (MB-14) and need BOARDING on (422 `BOARDING_OFF`). Their
amounts are per class level as every head (one row per level for a flat rate, MB-9). The fees
module generates, collects, fines, receipts and voids them exactly as any other due.

**The rule (review focus 4):** a boarding due for a month exists exactly when the student held a
seat on that due's due date (`from ≤ due date ≤ to`, an open seat runs on); a meal due likewise
with the membership. No proration (MB-8): the full month. The day tested is the **audience day**
(MB-17, changed in money review round 1 of #55): the due's own due date (the head's day of the
month, or later for a student admitted inside the month: the fees rule of 7 days to pay), but
never past the last day of the due's month (`audienceDay` in `fees.ts`). So a child admitted on
28 October with a seat from 1 November is not charged October, although October's due falls on 4
November. The planner, the fees service's cancellation and the database guards use the same day.
Examples, due day 15: joins on the 10th → charged; on the 20th → from the next month;
leaves on the 20th → charged; on the 10th → not; joins on the 15th or leaves on the 15th → charged;
a room change on the 15th → once; a month without a seat → not.

**How fees learn who boards (modules talk through interfaces):** the fees module's
`FeeAudienceRoster` (`apps/api/src/fees/fee-audience.ts`) is a port the boarding module registers
at start (`BoardingRoster`, as payments register `FeeOnlineHooks`). The due generator asks it only
when an active head has an audience, so an institute without one runs exactly as before. The
roster reads the seats and memberships in the same transaction (`FOR SHARE`, so a seat ending at
the same moment waits for these dues or they for it), and answers "nobody" when BOARDING is off
(MB-15: no new boarding dues; those already made stay, fees never deletes). The fees module never
reads the boarding tables; the boarding module never writes the fee tables.

**Ending or setting back a seat (MB-7):** in the same transaction, under the student's fee locks
(taken first: the payment's order), the boarding module asks
`FeeDuesService.cancelUnheldAudienceDues`: every open boarding due of the student whose audience
day is after the new last day and that no seat holds any more is cancelled (marked
`cancelled_unheld`), with the reason «সিট ছেড়েছে (seat ended)
<day>: <reason>», and audited by the fees module (`fee_due` UPDATE). If money was paid on one, the
whole change is refused (409 `PAID_BOARDING_DUE`, with the due): the office voids that payment
first, consciously; money is never silently orphaned. A deferred database trigger refuses the same
at commit (so a room change, which ends and starts in one transaction, passes); it takes the
student's fee lock and locks those dues, so a payment in flight is waited for. Memberships work
the same with their plan's meal dues.

**A month a seat's end cancelled comes back (MB-18, changed in money review rounds 1 and 2 of
#55):** a due cancelled by an end (`cancelled_unheld`, only ever on a boarding or meal head's due)
does not keep its period: fees' one-live-due key is a partial unique index over the dues that are
not `cancelled_unheld`. Giving a seat (or a membership, or a room change) makes the student's
dues at once, in the same transaction (with FEES on), so this year's months come back right away:
a seat removed as a mistake and given again, or a student who leaves on the 10th and returns on
the 12th, is charged those months again; the cancelled row stays as history. The generator plans
only the current academic year with active heads, so a month of an **earlier year**, a month of a
head closed meanwhile, and a month an **admin** cancelled (fees' own cancel keeps its period) are
not made again: the answer lists every held month that still has no live due (`unchargedDues`)
and the screen says so, for the office to charge by hand.

**An end never cancels a touched due (MB-28, round 2):** a due with money paid on it or a fine
waived refuses the end (409 `PAID_BOARDING_DUE` or `TOUCHED_BOARDING_DUE`, and the preview names
it). A remade month would be a new due at today's amount, its fine running from the old due date,
without the waiver; so the office voids the payment, or cancels that due by hand (then it keeps
its period), first. **A seat given in the wrong room is a room change**, not an end: change the
room from the seat's first day; the dues stay exactly as they are (the end screen says so).

**Lillah boarding (MB-11):** a poor boarder's seat and meal dues get a concession in fees
(`FREE_FULL`, 100 %, with a reason) and the madrasa records the cost as a lillah payment out in
donations ([donations.md](donations.md)). Nothing moves between the modules by itself.

## Meal plans, absences and the kitchen

- **Meal plans:** a Bangla name (unique among open plans), an optional English name, the meals
  (breakfast, lunch, dinner, sehri, iftar: MB-5). Closed only when nobody is on it from today on
  (409 `MEAL_PLAN_IN_USE`: its members would go on being charged), never deleted.
- **Members:** one plan per student at a time (a trigger, as seats); joined from a day, ended like a
  seat (later unpaid meal dues of that plan cancelled, MB-7). A member needs no seat (a day student
  on lunch only).
- **Absences** (MB-10): a member misses one meal on one day. Counts only, no money: a mistaken one
  is deleted (the only boarding row that is). Only a meal of the member's plan on a day they are a
  member (422 `NOT_A_MEMBER`); once per student, day and meal (409).
- **The kitchen count** (`GET /boarding/kitchen?date`, MB-16, MB-19): per meal some plan includes,
  the members that day whose plan has it, minus their absences. A member needs no seat to count
  (the plan said "with a seat"; a lunch-only day student eats too).

## The bazar ledger

Build program item 8 (plan: [plans/bazar-ledger.md](plans/bazar-ledger.md); decisions BZ-1 to BZ-17
in [decisions-pending.md](decisions-pending.md)). The kitchen's daily bazar and expenses, written
by whoever went to the bazar or the office afterwards, with photos of the shop's memo. Rules:
[`packages/shared/src/bazar.ts`](../packages/shared/src/bazar.ts) (the window, who may change,
totals); routes: [`apps/api/src/boarding/bazar.controller.ts`](../apps/api/src/boarding/bazar.controller.ts);
tables: [database.md](database.md) → The bazar ledger.

- **Not in the books yet (BZ-1).** Nothing here posts into the accounts. Until a read-only
  money-events interface lets the accounts post it (each entry a payment voucher, a void its
  reversal; a Tier C follow-up), the accountant enters the month's total as one payment voucher by
  hand. The month screen says so.
- **Who (BZ-2, MB-13):** OWNER and ADMIN write, void and add photos; an ACCOUNTANT writes, reads
  everything, and voids or adds a photo to their own entry only on the day they wrote it (403
  `NOT_OWN_ENTRY`, 409 `ENTRY_CLOSED`). "The day they wrote it" is kept on the entry
  (`recorded_on`, the API's today then, BZ-16) and compared with the API's today. TEACHER and
  GUARDIAN: 403. No role of its own (a hostel superintendent is an ADMIN; open question in BZ-2).
- **An entry:** the day it was spent (this month or the month before, never after today: 422
  `FUTURE_DATE`, `TOO_OLD`; the database refuses a future day too, BZ-3), a category (বাজার,
  জ্বালানি, রান্নার লোকের মজুরি, হাঁড়ি-পাতিল ও সরঞ্জাম, অন্যান্য: BZ-4), what was bought (free text,
  1–500, BZ-5), the amount (1 paisa to ৳10 lakh, BZ-6), how it was paid (cash, bKash, Nagad, bank,
  other; a reference for the non-cash ones, BZ-7), who bought it (a staff member of the institute,
  else 422 `BUYER_NOT_STAFF`, or a typed name: exactly one; the form chooses the person entering
  when they are staff, BZ-8), the shop and a note. Idempotent per `clientRequestId` (BZ-11): a
  retry returns the entry with `replayed`; the same id with other details is 422
  `IDEMPOTENCY_MISMATCH`. After a lost connection the form keeps the id and its fields locked, so
  saving again writes the entry once (BZ-15).
- **Corrections (BZ-9):** never an edit or a delete. An entry is voided once, with a reason of 3–500
  characters; it stays in the ledger, the CSV and the audit, marked, and leaves the totals. OWNER
  and ADMIN void entries dated inside the window; the accountant as above.
- **Memo photos (BZ-10):** up to four per entry (409 `TOO_MANY_PHOTOS`), through the image pipeline
  ([files.md](files.md), kind `BAZAR_MEMO`): any JPEG, PNG or WebP up to 5 MB, stored as a JPEG in
  a 1600 px box of at most 256 KB, its metadata (location, camera) dropped. Added to a live entry
  only (409 `ALREADY_VOID`), never changed or removed. Read by everyone who reads the ledger
  (`GET /boarding/bazar/entries/:id/photos/:photoId`). The phone opens its back camera straight
  away; the page shrinks the photo before sending it, and sends each photo on its own with its
  own request id, so a lost connection sends it again once.
- **The day and the month (BZ-12):** the day's entries and total by category; the month's total, by
  category and by day, the month's planned meals beside it (the kitchen count summed to today:
  information only, never divided into a cost per meal, BZ-13), a CSV (every entry, voided ones
  with their reason; formula-safe) and the printed ledger: A4 portrait, the institute's header,
  the live entries by day (with how each was paid and its reference, BZ-17) and the day's total,
  the totals by category, the voided ones counted in a note, and signature lines (prepared by, the
  accountant, the head by the profile's title, e.g. মুহতামিম).
- **Audit:** every write (`bazar_entry`: create, void, photo added), kept with the money logs.

## Screens

- `/boarding`: today's rooms (occupied, free), who holds which seat; give a seat, change a room,
  end a seat (OWNER/ADMIN). Tells what the fees module cancelled and any month left uncharged.
- `/boarding/meals`: the kitchen count and the absence sheet for a day (one tap per meal).
- `/boarding/setup` (OWNER/ADMIN): rooms, meal plans, their members.
- `/boarding/students/[id]`: one boarder's seats, meal plans and boarding and meal dues (from the
  fee ledger; paid at the fee counter).
- `/boarding/bazar?date=` (the bazar tab, phone first): the day's total and entries, ‹ › through
  the window; `/boarding/bazar/new` (an expense with its memo photos); `/boarding/bazar/entries/[id]`
  (one entry: photos, add a photo, void); `/boarding/bazar/month?month=` (the month, CSV);
  `/boarding/bazar/print?month=` (the printed ledger).

## Demo data

`nur-madrasa` has FEES and BOARDING on ([demo-accounts.md](demo-accounts.md) → Boarding).
