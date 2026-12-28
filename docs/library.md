# The library (phase 2 item 4)

Module `LIBRARY` (its own key since the owner's decision of 20 Dec 2026, which replaced P2-4.1's
CORE: [plans/phase2.md](plans/phase2.md) → Module keys; switched on by the platform, priced in its plan).
Plan and decisions P2-4.1 to P2-4.11: [plans/phase2.md](plans/phase2.md) → "Item 4. Library". API:
[`apps/api/src/library`](../apps/api/src/library). Web:
[`apps/web/src/app/(app)/library`](<../apps/web/src/app/(app)/library>),
[`apps/web/src/components/library`](../apps/web/src/components/library) and
[`apps/web/src/lib/library.ts`](../apps/web/src/lib/library.ts). Rules, views and request
schemas: [`packages/shared/src/library.ts`](../packages/shared/src/library.ts) and
`library-schema.ts`; the barcode encoder: [`code128.ts`](../packages/shared/src/code128.ts).
Tables and RLS: [database.md](database.md) → "The library".

The owner's words (phase 2, item 4): "Library (Tier B): books with barcode, members, issue/return,
overdue list. No fines money yet."

## Terms and model

- **A title** (`library_titles`): the book as catalogued: the title (Bangla or English), authors,
  publisher, edition, year, ISBN (optional; ISBN-10 or ISBN-13 with its check digit, kept as ASCII
  digits, an ISBN-10's `X` kept), category, language (bn, en, ar, other), shelf, note.
- **A copy** (`library_copies`): one physical book of a title, with its own **accession number**,
  which is its barcode. Copies are never deleted: WITHDRAWN is the way out.
- **Accession numbers** are ASCII (upper case, digits, `-`, `.`, `/`, at most 30), unique per
  institute. Numbered by the counter, `<prefix>-<6 digits>` (`L-000123`; just the digits with no
  prefix), or typed in for books that already carry labels. A number typed in for a new copy is
  at most 18 characters (`LIBRARY_LIMITS.typedAccessionNo`; 422 `ACCESSION_TOO_LONG` with the
  numbers and the limit, and the forms say so before saving): longer, its Code 128 bars are too
  thin to print or scan on the 62 mm label. Auto numbers are shorter; looking a copy up still
  takes up to 30. The counter (`library_settings.last_accession_no`) moves under the settings
  row's lock and skips numbers already typed in; typed numbers already used are refused (409
  `ACCESSION_TAKEN` with the list). A new prefix numbers new copies only. A batch of new copies
  is one audit row on its title (`library_title`, `copiesAdded` and the numbers).
- **Copy states:** AVAILABLE (on the shelf), ON_LOAN (only through a loan), LOST, DAMAGED,
  WITHDRAWN. A copy out changes by hand only to LOST, which closes its loan as LOST; anything else
  while out is 409 `COPY_ON_LOAN` (take it back first). Withdrawing, and bringing a withdrawn copy
  back, is OWNER/ADMIN's. Every change is audited (`library_copy`), a return marked damaged and a
  copy lost while out included; a stale screen is 409 `STALE`. A damaged or lost copy's note is
  shown only to OWNER/ADMIN and the keepers, as who has a copy is.
- **Members:** every ACTIVE student enrolled in the current academic year, and every staff member
  with an ACTIVE staff role and a staff profile (P2-4.6). A loan names exactly one of them
  (composite keys and a CHECK). Someone who left keeps their history; they cannot borrow or renew
  (422 `MEMBER_NOT_ACTIVE`, override or not): a book they still have is returned or marked lost.
- **A loan** (`library_loans`): a copy (with its title), a member, the issue date and time, who
  issued it, the due date, renewals, and its closing (when, the day, who, RETURNED or LOST, a
  note). One open loan per copy (a partial unique index, and the copy's row lock). Loans are
  history: the app may only change the due date, the renewals and the closing columns; nothing is
  deleted.
- **Categories** (`library_categories`): a per-institute list like the lead sources, seeded with
  ten on OWNER/ADMIN's first read (the settings page) or first change (পাঠ্যবই, গল্প ও উপন্যাস,
  কবিতা, বিজ্ঞান, ইতিহাস, জীবনী, ধর্ম, অভিধান ও রেফারেন্স, শিশু-কিশোর, অন্যান্য); added, renamed,
  ordered, turned off; never deleted. Other staff, the keepers too, only read it: their reads
  write nothing (an empty list until then).

## Who may do what

| What                                                                      | Who                                |
| ------------------------------------------------------------------------- | ---------------------------------- |
| Search the catalogue, open a title (who has a copy, and its note, hidden) | every staff role                   |
| Issue, return, renew; members; the overdue list and its CSV; labels       | OWNER, ADMIN and the keepers       |
| Add copies; mark a copy lost or damaged, or back on the shelf             | OWNER, ADMIN and the keepers       |
| Add and edit titles; withdraw a copy or bring it back                     | OWNER, ADMIN                       |
| Lend past the limit or to a member with a late book; renew a late loan    | OWNER, ADMIN (`override`, audited) |
| The rules, the keepers, the categories                                    | OWNER, ADMIN                       |

**Keepers** (`library_keepers`) are named by OWNER/ADMIN from the active staff with a staff
profile (422 `KEEPER_NOT_STAFF`). Removing one sets `removed_at` (and who); adding them again
clears it. `GET /library/access` tells the screens what the person may do; the API checks every
route itself (403 `LIBRARY_KEEPERS_ONLY`, `LIBRARY_ADMIN_ONLY`, `OVERRIDE_ADMIN_ONLY`).

## The rules (P2-4.7, P2-4.8)

The settings row is made on its first write; until then the defaults apply.

| Setting                         | Default | Range           |
| ------------------------------- | ------- | --------------- |
| Loan days, students / staff     | 14 / 30 | 1–365           |
| Books at once, students / staff | 2 / 5   | 1–50            |
| Renewals per loan               | 2       | 0–10            |
| Accession prefix                | `L`     | 0–8 of A–Z, 0–9 |

- **Issue:** the copy must be AVAILABLE (409 `COPY_NOT_AVAILABLE` with its state). The issue date
  is today, or up to 60 days back for a paper register (422 `ISSUE_DATE`); never ahead, and never
  before the day the copy came back from its last loan (422 `ISSUE_DATE` with `returnedOn`, so two
  loans of a copy never overlap; the day itself is fine). The due
  date is the issue date plus the member's loan days, or later (at most a year after the issue;
  422 `DUE_DATE`). A member with a late book (409 `MEMBER_OVERDUE`) or at the limit (409
  `LOAN_LIMIT`) borrows only with an OWNER/ADMIN's override, which the audit row records
  (`overrides`). The member's advisory lock keeps two desks from passing the limit together.
- **Return:** by the scanned number (409 `NOT_ON_LOAN` when it is not out) or from the member's
  page (409 `LOAN_CLOSED`). "Damaged" leaves the copy DAMAGED with the note; otherwise it is back
  on the shelf. A late return says how late; there is no fine.
- **Renew:** the due date plus the loan days, up to the renewals allowed (409 `RENEWAL_LIMIT`). A
  late loan is returned, not renewed (409 `LOAN_OVERDUE`), unless an OWNER/ADMIN overrides: then
  the new due date counts from today. Only for a member who still belongs (422
  `MEMBER_NOT_ACTIVE`, no override; the member's page shows no renew button for them).
- **Locks:** a copy's row first, then its loan's, then the member's advisory lock, always in that
  order.

## Screens

One sidebar item, **লাইব্রেরি / Library** (group academic, module LIBRARY, every staff role). While
the module is off the sidebar has no item, and every library page (the desk's issue and return
included) shows the locked-module page to a staff role (phase 2 item 1).

- `/library`: for the desk, quick actions (issue, return, catalogue, members, overdue, labels,
  settings), counts (titles, copies, on the shelf, on loan, late, due today, damaged, lost), the
  latest issues and returns, and the most borrowed titles in a date range (30 days by default, at
  most 366); for other staff, the way to the catalogue.
- `/library/catalogue`: search by title, author, publisher, ISBN or a copy's number (a scanned
  label finds its book), a category filter, pages of 50. `…/new` (OWNER/ADMIN): a title with N
  copies numbered by the counter, or the numbers typed or scanned in. `…/[id]`: details, copies
  with their states (and, for the desk, who has each and until when), add copies, change a
  copy's state, labels, edit (OWNER/ADMIN).
- `/library/labels?titleId=` or `?recent=1`: Code 128 labels (the institute's name, the title
  shortened to 34 characters, the bars, the number in text) on A4 sheets of 3 × 8 (70 × 37 mm,
  `@page library-labels`, no margin); the newest N copies; places already used on the first sheet
  skipped.
- `/library/issue` and `/library/return`: a USB scanner types the label into the focused field
  and presses Enter, which submits; typed numbers in Bangla digits or lower case work too
  (`normalizeAccessionNo`). The field is emptied and focused at once and stays submittable while
  the number before is on its way, so a fast second scan is neither lost nor glued to the first
  (return: each scan goes with the damaged switch and note as they were; issue: the latest scan's
  copy is shown). Issue finds the member by name or student number; a member's page links here
  with the member chosen (`?student=` or `?staff=`). Return takes the book back at once.
- `/library/overdue`: late books, the latest first, with days late, class and section (or role),
  the guardian's phone (tap to call); by member kind, class and section; CSV (UTF-8 with a BOM,
  ASCII digits, phones as `01XXX-XXXXXX`, formula-safe through `toCsv`; class, section and roll
  headed with the institute's own words, else its type's, as the routine's CSV) and a printed
  list on A4. On every screen class, section and roll are the institute's words
  (`label('class_level' | 'section' | 'roll')`), never fixed ones.
- `/library/members`: find by name, student number, or class, section and roll.
  `…/student/[id]` and `…/staff/[id]`: books out (return, renew), what they borrowed before (the
  newest 200), limits, the guardian's phone.
- `/library/settings` (OWNER/ADMIN): the rules and prefix (with the next number), the keepers, the
  categories.

## API

All under `@RequireModule('LIBRARY')` (403 "Module not enabled" while it is off) and every staff
role; the services narrow (above).

`GET /library/access`, `GET /library/summary`, `GET /library/most-borrowed?from&to`,
`GET|POST /library/titles`, `GET|PATCH /library/titles/:id`, `POST /library/titles/:id/copies`,
`GET /library/copies/lookup?accessionNo=`, `POST /library/copies/:id/state`,
`GET /library/labels?titleId=|recent=1`, `GET /library/classes`, `GET /library/members`,
`GET /library/members/students/:id`, `GET /library/members/staff/:userId`,
`POST /library/loans`, `POST /library/loans/return`, `POST /library/loans/:id/return`,
`POST /library/loans/:id/renew`, `GET /library/overdue`, `GET /library/overdue.csv?locale=`,
`GET|PUT /library/settings`, `GET|POST /library/keepers`, `GET /library/keepers/candidates`,
`POST /library/keepers/:userId/remove`, `GET|POST /library/categories`,
`PUT /library/categories/order`, `PATCH /library/categories/:id`.

## Demo data

Shapla (`packages/db/src/seed/demo-library.ts`): the ten categories, fifteen titles with two
copies each (`L-000001` … `L-000030`, the counter at 30), Nasrin as keeper, a book out to Tasnim
(class 6 ক roll 1) and one in her history, one out to Nasrin, and one late (class 6 ক roll 2,
issued 20 days before the seed day).

## Tests

- `packages/shared/src/library.test.ts`, `code128.test.ts`: numbers, ISBNs, dates, states, the
  encoder against known patterns and checksums.
- `packages/db/test/library-rls.test.ts`: isolation, composite keys, grants (no DELETE; loan
  history columns), the open-loan index, every CHECK.
- `apps/api/test/library.e2e-spec.ts`: who may do what, categories (no writes for other staff),
  numbering, limits and dates, return, renew, lost, the audit rows, the overdue list and CSV (the
  institute's words), members, the home page, institutes apart; members who left (no renew), an
  issue date before the copy's last return, typed numbers over 18, a copy's note hidden from
  other staff; the races: two desks issuing one copy, two copies at once to a member one below
  the limit, two batches of copies and one typed number twice at once, a deactivated keeper.
- `apps/web/src/lib/library.test.ts`: typed number lists (too long ones too), label sheets, the
  title form.
- `apps/web/e2e/library.spec.ts`: a title with two copies → labels → issue by number → a late
  issue on the overdue list → both returned by two quick scans, with the counts.

## Kept as they are

- **Last writer wins** on the settings and the categories: two OWNER/ADMINs saving at once do not
  see each other's change (each save is whole under its lock; there is no `STALE` check, unlike
  a title or a copy). Rare, and the audit log shows both.
- **Copying a paper register:** a keeper is stopped by a member's late book (409
  `MEMBER_OVERDUE`) when entering that member's other old loans, as on any issue; an OWNER/ADMIN
  enters them with the override (audited).

## Left for later

- **Fines** (money): Tier C, the owner's.
- **SMS reminders** to guardians of late books.
- **Guardian and student screens** (a child's books out).
- **CSV import** of a catalogue, and ISBN lookups.
- **Reservations** (a hold on a title that is out).
