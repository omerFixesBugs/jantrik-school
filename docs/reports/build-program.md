# Build program: feature-complete against the market (from 6 Dec 2026)

The owner's brief of 6 Dec 2026: make Jantrik feature-complete against the market, starting with
Qawmi madrasas, building first and showing madrasas after. The spec is
[research/competitor-matrix.md](../research/competitor-matrix.md). Each item has its own plan in
`docs/plans` and its own PR(s); plans that follow the owner's list go ahead without waiting, with
decisions recorded with safe defaults. Tier A and B PRs are merged by Claude; Tier C PRs wait as
drafts for the owner.

One entry per item, added when the item is done.

## Step 0: the competitor matrix (done)

- **Done:** [research/competitor-matrix.md](../research/competitor-matrix.md): Sabaq, Bench
  Education, eShkul, Pipilika Soft and Shikkha read from their public pages; EdunoX could not be
  read (a parked domain and a refused listing).
- **PR:** the competitor matrix (docs, Tier A).
- **Waits for the owner:** nothing. Worth knowing: Sabaq covers every madrasa item of the program;
  no school product showed a madrasa feature.

## Item 1: the Qawmi structure (done, draft PR)

- **Done:** departments (বিভাগ in a Qawmi madrasa, স্তর elsewhere), a generic optional grouping of
  the classes with its setup tab, the class dialog's department and the class list grouped by
  department, and a students filter; the QAWMI template as four departments (নূরানী / মক্তব,
  নাযেরা, হিফযুল কুরআন, কিতাব) with real jamaats, the Hifz tracker on the Hifz jamaat
  (হিফয জামাত); the Hijri academic year as an option (QAWMI's default), proposing 1 Shawwal to the
  last day of Shaban in the year dialogs; the Hifz audit (the class's name was the problem: fixed
  in the data, and two texts now use the institute's words). Docs: [madrasa.md](../madrasa.md) →
  Departments, [calendar.md](../calendar.md) → The Hijri academic year,
  [database.md](../database.md), [exit.md](../exit.md), [hifz.md](../hifz.md); plan
  [plans/qawmi-structure.md](../plans/qawmi-structure.md).
- **PR:** [#75](https://github.com/omerFixesBugs/jantrik-school/pull/75) (Tier B, draft).
- **Waits for the owner:** decisions QS-1 to QS-16 ([decisions-pending.md](../decisions-pending.md)),
  above all the template names and subjects to verify with a Qawmi madrasa (QS-3, QS-4), the
  7-year audit retention of the two new entities until the database lists them (QS-12) and the
  new study-group word গ্রুপ (QS-13). A local reseed is needed to see the departments in the demo
  madrasa. Not done: Hijri-month fees (Tier C), a Hijri first year from the platform form.

## Item 2: daily lesson evaluation (done, #76 merged)

- **Done:** the module LESSON_EVAL (unpriced); a subject's books (setup → books, never deleted);
  one mark a day per student, subject and book, GOOD, AVERAGE, WEAK or ABSENT in the institute's
  own words (renamable on the labels screen, with short forms); idempotent saves with conflicts,
  never a day to come, the teachers' 7-day window and OWNER/ADMIN late edits audited; the month
  grid at desk width and a day view on phones with marks kept on the phone and sent again; the
  A4 landscape print with the legend, the Hijri months and signature lines; the guardian's page and
  a line on the child's card; demo data in `nur-madrasa`. Docs:
  [lesson-evaluation.md](../lesson-evaluation.md), [database.md](../database.md),
  [exit.md](../exit.md), [demo-accounts.md](../demo-accounts.md); plan
  [plans/daily-lesson-evaluation.md](../plans/daily-lesson-evaluation.md).
- **PR:** [#76](https://github.com/omerFixesBugs/jantrik-school/pull/76) (Tier B, merged). Review
  round 1: the "no book (earlier)" sheet stays readable, rolls in ASCII digits, a left sheet's late
  answers change nothing on the phone, a deactivated section read only, distinct mark words, more
  tests (DL-16 to DL-18).
- **Waits for the owner:** the platform's switch for the module, draft PR
  [#77](https://github.com/omerFixesBugs/jantrik-school/pull/77) (DL-1, Tier C; without it only a
  reseeded demo or a newly provisioned institute has the module), decisions DL-1 to DL-18
  ([decisions-pending.md](../decisions-pending.md)), above all the demo book titles (DL-11) and the
  edit window (DL-5). A local reseed is needed to see it in the demo madrasa. Not done: daily SMS or
  WhatsApp results, off days on the grid, past years' sheets.

## Item 3: accounts (done, draft PRs #78 and #80)

- **Done (3a, the books):** the module ACCOUNTS (unpriced) and its platform switch
  (`platform_set_module` redefined after #77 with ACCOUNTS added); the default chart (11 groups,
  23 accounts, 24 with 3b's gateway charges) and the General fund for every institute; funds,
  restricted ones included, with transfers; no fund below zero on any day, nor a cash or bank
  account unless it is a bank account allowed an overdraft; receipt, payment, contra and journal
  vouchers with gap-free numbers per type and year, balanced in each fund, void only, never on or
  before the owner's lock date; the opening balances; the cash and bank books, ledger, day book,
  trial balance, income and expense for the committee (a column per fund, signature lines) and the
  fund statement, each on screen, A4 and CSV; demo books in `nur-madrasa`.
- **Done (3b, posting):** fee payments, donations, payments from donation funds and transfers
  between them (and their voids, as reversals dated the void's day) post into the books by
  themselves, once each by a source key, without a change to the fees or donations write paths:
  after their commit (the queue), before every report, on demand and nightly; held events (lock
  date, a fund's money, a book below zero, a restricted fund, a map, an error) wait with their
  reason, are tried again least recently tried first, and the reports say so; where the money goes
  is mapped in setup with defaults; online payments go to the bank with the gateway's charge as an
  expense; a void after the start of money from before it is posted.
- **Reviews:** two review rounds of both PRs and a verification, all fixed (AC-27 to AC-41).
  Docs: [accounts.md](../accounts.md), [database.md](../database.md) → The books,
  [exit.md](../exit.md), [demo-accounts.md](../demo-accounts.md); plan
  [plans/accounts.md](../plans/accounts.md).
- **PRs:** [#78](https://github.com/omerFixesBugs/jantrik-school/pull/78) (3a, Tier C, draft) and
  [#80](https://github.com/omerFixesBugs/jantrik-school/pull/80) (3b, Tier C, draft, stacked on
  #78: merge #78 first). Any other open PR that redefines `platform_set_module` must be stacked on
  #78.
- **Waits for the owner:** decisions AC-1 to AC-41 ([decisions-pending.md](../decisions-pending.md);
  AC-33 on come with #80), above all the default chart's names (AC-1), the owner-only lock date
  (AC-7), the reversal dated the void's day (AC-18), the audit-observer hook that queues the
  posting (AC-19), the cash posting of donation payouts (AC-24), AC-27 (rewritten: no book below
  zero unless a bank account allows an overdraft), the posting of a void of money from before the
  books' start (AC-33), when held events are tried again (AC-39) and the long wait read a page at
  a time (AC-41). A local reseed is needed to see the books in the demo madrasa.
- **Not done:** balance sheet, fiscal year, bank reconciliation, budget; a way for the owner to
  dismiss a permanently held event (with a reason, audited); `(created_at, id)` paging indexes on
  the fees and donations tables; a test of the archived institute's log. Payroll's posting is
  item 4, in progress.

## Item 4: payroll (in progress, draft PRs)

- **Done (4a):** the module PAYROLL (unpriced) and its platform switch (`platform_set_module`
  redefined after 3b with PAYROLL added); settings (admins approve or not, rounding), components
  with "create the usual components"; employees from staff profiles with codes and payout
  accounts (cash, bank, bKash, Nagad, cheque; changes flagged and audited masked); salary
  structures as versions by month (increments; back-dated ones propose arrears); monthly and
  supplementary runs computed by a pure engine (calendar-day proration, rounding half up to the
  taka, percent of basic, net never below zero with the shortfall listed), lines by hand with a
  reason, people left out with a reason, the approval screen's flags, approval by the owner with
  the preview token, gap-free payslip numbers, payslips frozen in the database, voids by the owner,
  the salary sheet on A4 and CSV, payslips on A4, and each person's own payslips; nobody changes
  their own pay (the API and a trigger). Review round 1 of #81: approval computes the draft again
  and refuses a stale one; a month's pay and a month's arrears are paid once whatever the run
  (the API and the database); only the owner lets admins approve; the payslip shows the
  shortfall. Review round 2 of #81: a month whose arrears were paid later is voided only after
  them (the API and the database); the engine's reasons are never typed; an employer's share and
  a shortfall bounded; the Bangla sheet CSV's status in Bangla; approval's lines in one insert. Docs: [payroll.md](../payroll.md),
  [database.md](../database.md) → Payroll, [exit.md](../exit.md),
  [demo-accounts.md](../demo-accounts.md); plans [plans/payroll.md](../plans/payroll.md) and
  [plans/payroll-build.md](../plans/payroll-build.md).
- **Done (4b):** payouts recorded only (cash, bank, bKash, Nagad, cheque; Jantrik sends no money
  anywhere): partial payouts, never more than the net (a deferred check in the database, locked
  against two at once), TrxIDs checked and never on two live payouts, retries safe, pay many at
  once, voids with a reason, a paid payslip never voided; the bank advice letter (A4) with a
  generic CSV and the bKash/Nagad lists, marking an account changed after approval; the payout
  list by day, method and recorder; advances and interest-free loans with their payout, recovered
  from monthly pay by instalments capped by the net, repaid in cash, opening balances, settled by
  themselves, voided only while nothing is recovered; each person's own advances on My payslips.
  Review round 1 of #82: every advance retried safely by its request id, opening balances the
  owner's after go-live, a repayment's TrxID once (across payouts, fees and donations), own pay
  and recovery rules in the database, a net of 0 shown as nothing due, the bank advice's changed
  accounts printed apart, the payout list's totals over the whole range, pay many with the
  confirmed amounts. Docs as 4a, plus decisions PB-15 to PB-25 and PB-46 to PB-62.
- **Not built in 4b:** the ACCOUNTANT recording an advance's payout (an advance is given with its
  payout by the OWNER or an ADMIN); importing a CSV of TrxIDs or marking payouts paid from a
  file; fees and donations asking payroll about a TrxID (payroll asks them). PB-48, PB-62.
- **Done (4c, which fund pays it):** payroll posts into the books through 3b's posting
  (read-only `PayrollMoneyEvents`; per payslip a journal on its approval day, each payout a payment,
  each repayment a receipt, each void its reversal on the void's day); a person's paying fund and
  a draft payslip's fund for one month (flagged); a restricted fund pays salaries only with "pays
  salaries" on (accounts setup; the API and the database refuse otherwise); held FUND_BALANCE_LOW,
  RESTRICTED or MAPPING until fixed; the default chart gains 2002 salaries payable and 4302 salary
  deductions (books started before get "create" in the maps screen); payroll's maps in setup.
  Tested on known numbers with the trial balance typed in the test. Docs:
  [accounts.md](../accounts.md) → Posting from payroll, [payroll.md](../payroll.md),
  [database.md](../database.md), [exit.md](../exit.md); decisions PB-9 and PB-26 to PB-34; PY-26
  and PY-27 superseded.
- **PRs:** [#81](https://github.com/omerFixesBugs/jantrik-school/pull/81) (4a, Tier C, draft,
  stacked on #80); [#82](https://github.com/omerFixesBugs/jantrik-school/pull/82) (4b, Tier C,
  draft, stacked on #81); [#84](https://github.com/omerFixesBugs/jantrik-school/pull/84) (4c, Tier
  C, draft, stacked on #82).
- **Waits for the owner:** decisions PB-1 to PB-66 ([decisions-pending.md](../decisions-pending.md)),
  above all the usual components' amounts (PB-2), the institute's name as the payslip header
  (PB-6), the numbers' year (PB-8), who voids payouts (PB-17) and a bank's own advice format
  (PY-19, PB-18), "pays salaries" for restricted funds (PB-27) and where deductions go (PB-31).
  A local reseed is needed to switch PAYROLL on in the demo
  madrasa. Not in item 4: deductions from attendance (PY-22) and PY4 (provident fund, tax
  certificates, bonus runs).

## Item 5: the full Hifz register (done, draft PR)

- **Done:** lokma (লোকমা, the word given) counted per lesson beside mistakes and stumbles, in a
  table of its own (`hifz_lesson_prompts`, so no grant on `hifz_lessons` changes), old lessons
  "not recorded"; the daily tilawat and the ustad's remark as a fourth block on the ustad's phone,
  saved and kept offline with the lessons; the weekly shabina, Saturday to Friday, on a new week
  screen; the monthly report on screen and on A4 portrait (institute header, Hijri months, the
  ustad's and the head's signature lines), for staff and guardians; blank and filled day and week
  sheets on A4 landscape with the ustad's signature line; the guardian view as a HIFZ setting, on
  by default, the API refusing every guardian Hifz route (403) when off; demo data in
  `nur-madrasa`. Docs: [hifz.md](../hifz.md) → The register, [database.md](../database.md),
  [exit.md](../exit.md), [demo-accounts.md](../demo-accounts.md); plan
  [plans/hifz-register.md](../plans/hifz-register.md).
- **PR:** [#87](https://github.com/omerFixesBugs/jantrik-school/pull/87) (Tier B, draft): four
  new tenant tables, new routes and screens in HIFZ; no grant, policy, definer or request context
  on an existing table, no module, money or auth. Review round 1: no must-fix; both should-fix and
  the nits applied (HR-13 to HR-15 recorded).
- **Waits for the owner:** decisions HR-1 to HR-15 ([decisions-pending.md](../decisions-pending.md)),
  above all the layouts marked "(verify against a real madrasa's register)": the tilawat span
  (HR-4), the shabina's whole paras and Saturday-to-Friday week (HR-5), the monthly print (HR-8)
  and the day and week sheets (HR-9); the 7-year audit retention of `hifz_settings` until the
  database lists it (HR-11); and a moved student's register following him (HR-13). A local reseed
  is needed to see the demo register. Not done: Hifz tests with merit lists (out of scope), a Hifz
  SMS, offline drafts on the weekly shabina form, a per-madrasa shabina day.

## Item 6: donors and monthly chanda (done, draft PR #88)

- **Done:** regular donors' monthly chanda in the DONATIONS module (no new module or role):
  collectors (a staff member or a named person), a pledge per donor and fund with versions from a
  month on (an amount, a pause, a resume), ends and reopenings, never deleted, all audited; dues as
  a reminder only (never an invoice, never posted). Collecting chanda is recording a donation
  through the existing path (receipt numbers, TrxIDs, closing, audit and 3b's posting unchanged)
  plus, in the same transaction, the months it pays: the oldest first, or from a month the donor
  names; part payments, advances up to 12 months, several months at once; a void frees its months.
  The month's list by collector and fund (A4 with the institute's name and signature lines, CSV);
  recorded receipts printed together on A5 or 80 mm (chosen ones, or a day's by recorder or field
  collector). Paper receipt books: stocked, issued, returned, each leaf recorded once (a spoiled one
  cancelled with a reason), the reconciliation with used, cancelled, unused leaves and the money;
  our receipt number stays the official one (book layout marked "(verify against a real madrasa's
  receipt book)"). The donor-wise report (≤ 12 months; given by month, the pledge's asked, paid and
  dues; screen, A4, CSV). Accountants see phones masked and no notes (MD-25). The database refuses
  a month paid beyond its amount, a leaf used twice, and every fixed column changing, itself.
  Docs: [donations.md](../donations.md) → Monthly chanda and Paper receipt books,
  [database.md](../database.md) → Donations, [exit.md](../exit.md); plan
  [plans/donor-chanda.md](../plans/donor-chanda.md).
- **PR:** [#88](https://github.com/omerFixesBugs/jantrik-school/pull/88) (Tier C, draft, stacked
  on #84; merge order #78 → #80 → #81 → #82 → #84 → #88). Review round 1: the must-fix (the month's
  list bounded, 24 back to 12 ahead, its dues never counting months not due) and the four
  should-fix and the nits applied (DC-21 to DC-28 recorded; a new table of request records).
  Review round 2 (no must-fix): books may share leaf numbers, an overlap only a warning (DC-29,
  replacing DC-26); a closed fund's dues off the month's list and apart elsewhere (DC-33); the
  nits applied (DC-30 to DC-32).
- **Waits for the owner:** decisions DC-1 to DC-33
  ([decisions-pending.md](../decisions-pending.md)), above all the receipt book's layout and
  whether books share one numbering (DC-12, DC-29), a long-ended pledge never opened again (DC-22),
  a voided donation's leaf staying used (DC-14), the 12-month advance cap (DC-9) and whether field
  collectors should sign in (DC-20, an open question). No demo data was added: a local reseed is
  not needed. Not in item 6: sponsors of orphan or poor students, donor SMS.

## Item 7: Befaq board registration (done, draft PR)

- **Done:** Exams → বোর্ড নিবন্ধন for OWNER/ADMIN (the EXAMS module, no new module): boards with
  names and address in Bangla, English and Arabic, the logo through the image pipeline and the
  institute's Ilhaq number; marhalas per board linked to the class that usually sits them; exam
  years in Hijri with Gregorian; per year and marhala the markaz and the board's fees (information
  only: never dues, never in the books); candidates registered from a class's students with
  gap-free serials (reorder while a draft, frozen once final), the form's own copy of the names in
  three scripts with the birth date, and the board's registration number; printed registration
  forms (all, ticked or a serial range; A4 portrait) and the candidate list with the fee total (A4
  landscape), Arabic right to left; demo Befaq with six marhalas in `nur-madrasa`. Docs:
  [exams.md](../exams.md) → Board registration, [madrasa.md](../madrasa.md),
  [database.md](../database.md), [exit.md](../exit.md), [demo-accounts.md](../demo-accounts.md);
  plan [plans/board-registration.md](../plans/board-registration.md).
- **PR:** [#89](https://github.com/omerFixesBugs/jantrik-school/pull/89) (Tier B, draft): five
  new tenant tables, new routes and screens under EXAMS; no grant, policy, column, definer or
  request context on an existing table, no module, money or auth.
- **Waits for the owner:** decisions BR-1 to BR-19 ([decisions-pending.md](../decisions-pending.md)),
  above all every layout marked "(verify against a real Befaq form)": the registration form
  (BR-10) and the candidate list (BR-11); the demo's marhala names and classes (BR-3), the exam
  year's proposal and the ঈসায়ী era (BR-4), one registration per student and year (BR-6), the serial
  rules (BR-7) and the 7-year audit retention of the five entities until the database lists them
  (BR-13). A local reseed is needed to see the demo Befaq. Not done: the blank form, consent
  letter, markaz nomination and Ilhaq application (matrix "later"), the board's results, a global
  Befaq record, the stored photo on the form.

## Item 8: the boarding bazar ledger with memo photos (done, draft PR)

- **Done:** Boarding → বাজার খরচ (the BOARDING module, no new module or role): the kitchen's daily
  bazar and expenses (the day: this month or the month before, never after today; five fixed
  categories; what was bought; the amount in paisa; cash, bKash, Nagad, bank or other with a
  reference; the buyer as a staff member or a typed name; the shop and a note), idempotent per
  request; up to four memo photos per entry through the image pipeline (a new stored-file kind
  `BAZAR_MEMO`: JPEG in a 1600 px box, 256 KB, metadata dropped), the phone's back camera opening
  straight away, each photo sent on its own with its own request id; corrections only as a void
  with a reason (OWNER/ADMIN inside the window, the accountant their own entry on the day), never
  an edit or a delete, every write audited; the day screen (total, categories, entries), the
  month (by category and by day, the kitchen count's planned meals as information, no cost per
  meal), a CSV and the printed ledger (A4 portrait, institute header, how each entry was paid, day
  totals, voided ones counted, signature lines with the head's title); demo entries in
  `nur-madrasa`. Not posted into the books (BZ-1).
  Docs: [boarding.md](../boarding.md) → The bazar ledger, [files.md](../files.md),
  [database.md](../database.md), [exit.md](../exit.md), [demo-accounts.md](../demo-accounts.md);
  plan [plans/bazar-ledger.md](../plans/bazar-ledger.md).
- **PR:** [#91](https://github.com/omerFixesBugs/jantrik-school/pull/91) (Tier B, draft): two
  new tenant tables, a new stored-file kind (its enum value and the two `stored_files` CHECKs
  re-made with one more kind, every other kind's rule unchanged), new routes and screens under
  BOARDING; no grant, policy, definer or request context on an existing table, no module, auth or
  posting of money.
- **Waits for the owner:** decisions BZ-1 to BZ-17 ([decisions-pending.md](../decisions-pending.md)),
  above all posting into the accounts (BZ-1: a Tier C follow-up, a read-only money-events
  interface; until then the accountant enters the month's total as a payment voucher), whether a
  hostel superintendent needs a role of their own (BZ-2), the five categories (BZ-4) and the
  accountant's same-day rule (BZ-9). A local reseed is needed to see the demo ledger. Not done:
  posting, a superintendent role, kitchen stock, removing a wrong photo (a void and a new entry
  instead).

## Item 9: the class routine with conflict checks (done, draft PR)

- **Done:** ক্লাস রুটিন (`/routine`, CORE: no new module, nothing checks the institute type) for
  OWNER, ADMIN, TEACHER and ACCOUNTANT: routine versions valid from a date (a mid-year change is a
  new version copied from the one before; a past one read only), a bell per version (periods and
  breaks, each optionally of one shift, typed in either digits, never overlapping: a deferrable
  constraint trigger), working days from the institute's weekend, the institute's own class rooms;
  a section's week edited as a whole (subject or kitab, any staff member as the teacher with a
  warning when not the subject's teacher, a room, a note; "every day at this period"), with the
  teacher, room and section clashes enforced by three unique keys in the database (the second
  writer refused under concurrency) and shown in the editor before saving, in Bangla; my routine
  (a teacher's week, today first on a phone), a section's, a teacher's and a room's week, the
  master routine; today's classes on a teacher's dashboard and on a guardian's child's card, the
  child's week read only; print on A4 landscape with the institute header (a section's with the
  class teacher's and the head's signature lines, the master routine a page per day) and CSV from
  every view; every write audited; demo routines in `shapla-school` and `nur-madrasa`.
  Docs: [database.md](../database.md), [exit.md](../exit.md),
  [demo-accounts.md](../demo-accounts.md); plan [plans/class-routine.md](../plans/class-routine.md).
- **PR:** [#92](https://github.com/omerFixesBugs/jantrik-school/pull/92) (Tier B, draft):
  four new tenant tables and an enum, new routes and screens in CORE; no grant, policy, column,
  definer or request context on an existing table, no module, money or auth. Review round 1: no
  must-fix; the four should-fix and the nits applied (today's classes only from the version in
  force, no skeleton or empty block on the dashboards, the setup deletes answer `IN_USE` with the
  routine's counts, more guardian and staff tests, the keys and the bell's trigger told apart by
  name and SQLSTATE, a used period's shift fixed; the cross-year limit recorded in RT-8).
- **Waits for the owner:** decisions RT-1 to RT-24 ([decisions-pending.md](../decisions-pending.md)),
  above all one bell per version with shifts that do not run at the same hours (RT-3), one cell
  per section and period (no split groups yet, RT-5), any staff member as the teacher with a
  warning (RT-6, RT-19), the routine's own room list (RT-7), the 7-year audit retention of the four
  entities until the database lists them (RT-12), and the principal's dashboard card proposed in
  the PR (RT-10). A local reseed is needed to see the demo routines. Not done: automatic
  generation, substitutions, split periods, per-day bells, the Hijri date on the print, renaming
  rooms and a version's note on screen (API only).

## Item 10a: staff leave (done, draft PR)

- **Done:** ছুটি (`/leave`, CORE: no new module, nothing checks the institute type) for every
  staff role: the institute's leave types with a yearly allowance in working days or none (the
  usual three one tap away: casual 10, sick 14, unpaid with no limit, to verify), retired and
  never deleted; applying on a phone (the working days and the allowance after them shown before
  sending: over the allowance warns, never blocks), an owner or admin entering a paper
  application for someone else, idempotent per request (a lost answer sends the same
  application again); owners and admins approve, refuse with a note or withdraw with a reason,
  never their own (the API and a database CHECK), no overlapping applications (the API under the
  person's lock, the trigger for approvals); cancelling a pending application, asking to cancel an
  approved one before it starts (accepted or declined with a note); every write audited. An
  approved leave's working days are LEAVE in the staff day and month, their totals, CSVs and
  print, never absent or late (a device's day gives way, a day entered by hand stands; read, not
  written). The register (each person × type, today and this month, a person's year), its CSV and
  A4 print (landscape for the institute, portrait for a person); the sidebar's count and a
  dashboard card (in the app only); demo types in every demo institute and two applications in
  `shapla-school`. Docs: [staff-leave.md](../staff-leave.md), [database.md](../database.md),
  [exit.md](../exit.md), [devices.md](../devices.md) → Staff attendance,
  [demo-accounts.md](../demo-accounts.md), [backlog.md](../backlog.md); plan
  [plans/staff-leave.md](../plans/staff-leave.md).
- **PR:** [#95](https://github.com/omerFixesBugs/jantrik-school/pull/95) (Tier B, draft): two new tenant tables and an enum with their CHECKs and
  triggers, new routes and screens in CORE, the staff attendance views reading approved leaves;
  no grant, policy, column, definer or request context on an existing table, no module, money or
  auth. Review round 1: no must-fix; the three should-fix and the nits applied (one's leave page
  lists every decision not yet seen, whatever its year or state, so the count clears; a leave day
  still to come shows but counts in the month's totals only once passed, never before `since`;
  no leave day under a day entered by hand in the panel or the CSVs; the waiting filter keeps the
  person filter; someone who has left still has their applications decided, SL-5; the demo leave
  starts on a working day; tests for two applications sent at once and a leave across 31
  December). "Back early" (no "end early" step) recorded as open for the owner in SL-10/SL-11.
- **Waits for the owner:** decisions SL-1 to SL-21 ([decisions-pending.md](../decisions-pending.md)),
  above all the usual allowances (SL-3: a start to verify, MPO rules differ), the calendar leave
  year (SL-2), that the allowance warns and never blocks (SL-8), that an approved leave wins over
  a device's day but not over a day entered by hand (SL-12), in-app notices only (SL-13) and the
  7-year audit retention until listed (SL-14), and "back early" (SL-10/SL-11: an "end early" step,
  or withdrawal only before the last day). A local reseed is needed to see the demo leave.
  Not done: half days, carry-forward, encashment, pay, substitutions, SMS.

## Item 10b: homework and the class diary, HW0 and HW1 (done, draft PR #96)

- **Done:** the module DIARY (ডায়েরি / Diary, free, the platform's switch) and the class diary:
  a section's entries per day, subject (or the general note) and kind (homework or class notes,
  the institute's words), plain text up to 2000 characters, a due day for homework; written by
  the section's teachers (any subject and the general note), a subject's teachers of the section
  (that subject) and OWNER/ADMIN, from today back through attendance's edit window (OWNER/ADMIN
  any day of the year, a late edit); edited and withdrawn (with a reason, never deleted), every
  write audited without the text. The teacher's phone screen: a section's day, a composer per
  subject with due-day chips and "also post to" the caller's other sections of the class, the
  status always shown, every keystroke kept on the phone and sent on Save, idempotent retries
  every 15 s and when back online, keep mine / keep theirs on a conflict. The section's week with
  an A4 print; the head's "which classes got nothing today" overview; the guardian's page (the
  child's current-year section only: general notes, the subjects the child takes; due soon on
  top) and a line on the dashboard's child card only when there is something today (loaded with
  `next/dynamic`). The database refuses a second live entry per key, a future day, any change to
  a withdrawn entry and to the fixed columns itself. DIARY on for the demo Aliya madrasa (no
  entries seeded). Docs: [diary.md](../diary.md), [database.md](../database.md) → The class diary,
  [platform.md](../platform.md), [exit.md](../exit.md), [demo-accounts.md](../demo-accounts.md);
  plans [plans/homework-diary.md](../plans/homework-diary.md) and
  [plans/homework-diary-hw1.md](../plans/homework-diary-hw1.md).
- **PR:** [#96](https://github.com/omerFixesBugs/jantrik-school/pull/96) (Tier C, draft: it
  redefines the SECURITY DEFINER `platform_set_module` to list DIARY), stacked last on the chain:
  merge order #78 → #80 → #81 → #82 → #84 → #88 → #96. Review round 1: no must-fix; the three
  should-fix and the nits applied, test-first (a day left while sending never retries nor writes
  over newer drafts, Save sends only its own kind, a change typed after Save stays a draft; a copy
  to a section that has the entry goes on from its version (HW-36); guardians see who changed an
  entry when not its author (HW-35); the setup deletes answer `IN_USE` with the diary's count
  (HW-37); "Send now" only for saved entries, the drafts' copy and dates, the section and subject
  labels in the texts, lengths in code points; tests for two edits of one version, one post sent
  twice, a subject teacher's edit and withdrawal, a guardian's two children in two sections).
- **Waits for the owner:** decisions HW-1 to HW-37 ([decisions-pending.md](../decisions-pending.md)
  → Build program item 10b), above all the departures: every section teacher posts, not only the
  class teacher (HW-3); a guardian sees the child's current section for the whole year, since no
  date of joining a section exists (HW-11, HW-23); `diary_reads` and `diary_settings` moved to HW3
  (HW-27); and the kinds' words for schools and madrasas (HW-21, verify). A local reseed is needed
  to see DIARY on the demo Aliya madrasa (or switch it on from the platform).
- **Next steps (not in this PR):** **HW2** photos on entries (a stored-file kind, the storage
  share, retention); **HW3** the evening SMS (it spends the institute's SMS money: the owner's
  choice) and the unread count, with `diary_reads` and `diary_settings`; **HW4** checking homework,
  only if the owner wants it. The class routine (item 9) is not used yet: it could suggest the day's
  subjects on the teacher's list and the overview (a follow-up).

## Follow-ups (from 12 Dec 2026)

- **Lesson evaluation under `pnpm dev`:** the sheet ignored every tap in development (React's StrictMode runs start, destroy, start; the controller stayed stopped); `start()` now resets it, with a test. Production was not affected.
- **Leave allowances per institute (checked, nothing to build):** each institute's leave types are its own (a tenant table); the owner or an admin changes a type's yearly allowance, adds or retires types on the leave area's "types" tab (`/leave/types`), covered by the staff leave API tests. The usual three (casual 10, sick 14, unpaid without limit) are confirmed as defaults.
- **Devices for sales:** [devices-supported.md](../devices-supported.md), a plain list (ZKTeco with ADMS / push 2.x, e.g. MB360; what is not supported; what to ask before promising a model).
- **Device log import (draft PR, Tier C):** a device without ADMS (no serial number), and **Devices → Import a log file**: ZKTeco `attlog.dat`, CSV or Excel, a preview in groups with samples (new, already stored, unknown ID, twice in the file, future, too old, unreadable), then the new punches stored in one batch by one definer function (`import_store_punches`, tenant from the signed context only; `jantrik_app` still has no INSERT on punches) and processed as received ones (past registers and staff days within the last 30 days, this academic year only for students, manual wins, no SMS); the batches listed. Decisions DI-1 to DI-10, for the owner to confirm.
- **Dashboard size budget:** first-load JavaScript 311.3 → 287.7 KB (gzip; limit 313 → 303 KB), with each role's own parts and what may be empty loaded on their own (next/dynamic), the first screens unchanged.

## Second program (from 13 Dec 2026): self-serve, flexible assessment, workload

One line per item. Order: self-serve step 1 (the demo server), the flexible assessment plan (waits
for the owner), then the workload items.

- **Self-serve SaaS plan:** approved with decisions SS-1 to SS-16
  ([plans/self-serve-saas.md](../plans/self-serve-saas.md)); steps 2–7 wait.
- **Workload 3, testimonials for a batch:** a section's testimonials in one go, with the results
  pasted from the board's spreadsheet and one print for all
  ([documents.md](../documents.md#testimonials-sprint-1-p9b)).
- **Workload item 4, Excel lists for government forms:** board registration (SSC/HSC), stipend and
  BANBEIS counts from existing fields, each file marked a draft to verify against a real sample
  ([students.md](../students.md)).
- **Workload 1, scan an ID card at the fee counter:** a USB scanner or the phone camera reads the
  card's QR and the student's ledger opens; cancelled and unknown cards say so
  ([fees.md](../fees.md#scanning-an-id-card-workload-item-1-13-dec-2026)).
- **Flexible assessment plan (approved 13 Dec 2026 with the defaults):**
  [plans/flexible-assessment.md](../plans/flexible-assessment.md): schemes of components and
  terms, the phone grid, publish with the breakdown, the madrasa feeds, and the student ID's gaps
  (`{CLASS}`, imported IDs, retired codes); decisions FA-1 to FA-10, SID-1, SID-2.
- **Workload item 5, notice and SMS templates:** a holiday, an exam's start, the month's fees and a
  guardians' meeting fill a new notice or SMS, still editable; the SMS keeps the preview, cost and
  cap ([notices.md](../notices.md)).
- **Workload item 7, a teacher's day:** today's classes on the dashboard lead to the register and
  today's diary, with the class now or next marked
  ([plans/class-routine.md](../plans/class-routine.md) → RT-10).
- **Workload item 10b, marks from Excel:** a blank sheet per section, read back on the device and
  checked with the rules of typing before it fills the draft ([exams.md](../exams.md)); the
  comment bank (10a) waits for the plan in #105.
- **Self-serve step 1, the demo server (draft PR, Tier C):** `JANTRIK_DEMO` (a `*_demo` database,
  nothing sent), the "Demo" strip, `/demo` one-tap sign-ins, the demo inbox for the seed's phones,
  locks on passwords, roles and the gateway, the nightly 3:00 reset script
  ([deploy-demo.md](../deploy-demo.md)). One review round: no security must-fix; fixed the reset's
  recovery after a failure, the shared accounts' code and password limits, the guardian code read
  (no clock), the override as a link with a heartbeat, the guard's registration test. Not run on a
  server yet (the first `reset.sh` is the owner's check). **Follow-up before the demo runs in
  2027:** the demo seed builds the 2026 year (34 dates) and must follow the current year.
- **Workload plans (items 2, 8, 9, 10a):** they add tables (item 2 also money), so they wait for
  the owner ([plans/workload-items.md](../plans/workload-items.md)); item 6 already exists (PY-19).
- **Workload item 2 DR-A, TC and testimonial requests:** a guardian asks from the child's card, the
  office approves or refuses with a reason, and issuing the paper closes the request; no fee yet
  (DR-B, Tier C) ([documents.md](../documents.md#requests-from-guardians-workload-item-2-dr-a)).
- **Workload item 2 DR-B, the request fee (Tier C, draft for the owner):** a fee per kind under an
  "Other" head, charged once at approval as a one-off due, cancelled on refusal, paid before the
  paper unless the issuer gives a reason ([fees.md](../fees.md#one-off-charges)).
- **Flexible assessment FA1a, the scheme functions:** components, terms, absent rules, the six
  presets and the pure calculation (the final mark cut once from the exact weighted sum; two
  review rounds), plus golden files pinning today's GPA, division and marks results
  (`packages/shared/src/__golden__/`).
- **Flexible assessment FA1b, schemes stored:** the scheme and assignment tables (RLS, exit
  classification), the API with versions, retiring and audit ([exams.md](../exams.md)); no result
  uses a scheme yet.
- **Flexible assessment FA1c, the setup screen:** Exams → Setup → Assessment: copy a preset, edit
  terms and parts with the reasons a save waits, retire or delete, and each class's or subject's
  scheme per year (bn and en, checked at 390 px).
- **Flexible assessment FA2a, assessments and marks stored:** the `assessments` and
  `assessment_marks` tables (RLS, marks never deleted), the grid, columns and whole-column saves
  (version, submission id, audit) for the subject's teachers, and the scheme guards that keep what
  assessments use; two review rounds.
- **Flexible assessment FA3 detail plan:** which exam feeds a term (a term key on the exam's
  class), the result so far for an earlier term, the new blockers, the snapshot's breakdown and the
  locks that keep published results unchanged (`docs/plans/fa3-publish-with-scheme.md`).
- **Flexible assessment FA3b detail plan:** teacher overrides (the numbers only, approved by
  OWNER/ADMIN, a publish blocker while proposed or out of date) and the recalculation preview
  (`docs/plans/fa3b-overrides-preview.md`).
- **Flexible assessment FA2b, class tests on a phone:** Exams › Class tests (the teacher's
  subjects, a subject's columns and marks table, a column's marks a student a line), with drafts on
  the phone, autosave, retries and conflict handling like mark sheets; `GET /assessment/mine`.
- **Flexible assessment FA3a, publishing with a scheme:** an exam is a scheme's term; its
  subjects with a scheme are graded by the final mark (the terms so far, an earlier term's exam as
  published), with new publish blockers, the breakdown in the snapshot, the counted columns locked
  and a test that published results never change ([exams.md](../exams.md)).
- **Flexible assessment FA3c, how the marks were made:** the report card (folded for guardians)
  and a CSV show each scheme subject's terms, parts, lines and shares, from the snapshot only
  ([exams.md](../exams.md)).
- **Flexible assessment FA3b-1, teacher overrides:** a subject teacher's copy of the scheme for
  their section (the numbers only), approved by OWNER/ADMIN, graded per section at publish, with
  the proposed and out-of-date blockers and the locks; the API and its tests
  ([exams.md](../exams.md)).
- **The db package build's memory (Tier C, type-only):** `$transaction` callbacks cast their
  client once (`asTransactionClient`) instead of tsc comparing it with `TransactionClient` model
  by model: 4.4 million types, over CI's 4 GB heap, down to 61 thousand (1 GB, 6 s).
- **Flexible assessment FA3b-1 screens:** the teacher's "This section's scheme" card on the class
  tests page (change the numbers, withdraw) and the office's list in setup → assessment (approve,
  reject with a reason, withdraw), with what differs from the scheme ([exams.md](../exams.md)).
- **Flexible assessment FA3b-2, the recalculation preview (API):** an exam class's results as
  they are and as if an override were approved or a scheme had new numbers, the students whose
  mark, grade or pass changes; nothing written ([exams.md](../exams.md)).
- **Flexible assessment SID, the student ID format:** a `{CLASS}` token with a counter per year
  and class, imported codes kept and moving the counter, a changed code retired for good with a
  reason ([admission.md](../admission.md)).
- **Workload item 8, substitute teachers:** the office's day of periods whose teacher is on leave,
  free teachers ranked by load and subject (one tap assigns), and the substitute's and the absent
  teacher's day and week showing it; a teacher back or a routine edit leaves it to remove
  ([routine.md](../routine.md#substitutes-workload-item-8)).
- **Workload item 10a, the report card comment bank:** ten comments per language at first use,
  edited by the office in exam setup, one tap on the remarks page adds one to the remark
  ([exams.md](../exams.md)).
- **Workload item 9, the invigilation roster:** sittings from the papers' times and the seat plan,
  generated evenly without teachers on leave or busy elsewhere and avoiding their own subject,
  hand edits kept on regeneration, swaps, an A4 roster and per-teacher slips, and the teacher's
  "Exam duty" card ([exams.md](../exams.md)).
- **FA4 plan, the madrasa feeds:** the lesson evaluation feed (a points table in the scheme, each
  day one instance, the term's window ending with its exam, earlier terms as published); Hifz waits
  for a decision, since the register has no test marks ([fa4-feeds.md](../plans/fa4-feeds.md)).
- **FA4a, the lesson evaluation feed:** a `LESSON_EVAL` part counts the term's lesson marks by the
  scheme's points table (each evaluation one instance, averaged; the window ends on the exam's last
  day), earlier terms as published, read through `LessonEvalService`; Hifz still blocks (FA-9)
  ([exams.md](../exams.md)).
- **FA4b, the feed screens:** the scheme editor's points table (the institute's mark words), the
  absent rules a feed allows, no new Hifz part, and a feed line on the section's assessment page
  ([exams.md](../exams.md)).
- **Diary item 11, DI-1, photos on entries:** up to 3 re-encoded photos per entry, added and
  removed by its writers under the text's rules, copied on the server to the "also post to"
  sections' entries, half the file total at most, shown to the guardian of a child who sees the
  entry ([diary.md](../diary.md) → Photos). The retention job is DI-1b.
- **Diary item 11, DI-2, checking homework:** a check sheet per homework (the students who see it
  that day, by roll), marked done, partly, not done or excused with a note, saved whole by its
  writers inside the check window with the register's versions, retries and conflict prompt; the
  day shows "করেছে ২৩/২৫", the guardian sees the mark and the month's not-done line
  ([diary.md](../diary.md) → Checking homework).
- **FA4-H, the Hifz feed (owner's default, to verify with a Qawmi teacher):** a `HIFZ` part counts
  the term's sabaq, sabqi and amukhta by quality (good 3, fair 2, weak 1, repeat 0; voided never),
  read through `HifzService`, while the Hifz module is on ([exams.md](../exams.md)).
- **Diary item 11, DI-3a, the evening SMS setting:** off by default; OWNER/ADMIN switch it on and
  pick a time outside quiet hours on `/diary/overview`, after a cost preview (phones × working days × 1 or
  2 segments at the platform's rate) that says whether it fits the daily cap less a 10 % reserve;
  nothing is sent until DI-3b ([diary.md](../diary.md) → The evening SMS).
- **Diary item 11, DI-3b, the evening run:** at the time set, once a day, one SMS per guardian
  phone listing the homework subjects its active children see (siblings in any section together,
  at most 2 parts), all or nothing within the cap less 10 %; EXPIRED when over 3 hours late; the
  OWNER/ADMIN dashboard warns for 3 days when it did not fit ([diary.md](../diary.md) → The
  evening SMS).
- **Diary item 11, DI-3c, the unread count:** a guardian's child card shows "নতুন ৩টি" for the
  entries of the last 7 days they have not opened (`diary_reads`, only for oneself), cleared when
  they open the child's diary; a post or a withdrawal shows at once ([diary.md](../diary.md) →
  Unread entries).
- **Diary item 11, DI-3d, one entry as an SMS:** the owner or an admin sends a live entry from the
  day screen through the broadcast composer, prefilled with its section and text, with the
  composer's preview, cost and confirmation; teachers never send SMS ([diary.md](../diary.md) →
  One entry as an SMS).
