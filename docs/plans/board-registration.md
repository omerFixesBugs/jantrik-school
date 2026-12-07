# Build program item 7: Befaq board registration

Branch `feature/board-registration`. **Tier B:** five new tenant tables with the full checklist,
new routes and screens gated by the existing module EXAMS, new print pages. No grant, policy,
definer function or request context on an existing table changes; no new module, no money (the
board's fees are information only, below), no auth. Decisions BR-1 to BR-25 in
[decisions-pending.md](../decisions-pending.md) → "Build program item 7: board registration",
decided alone (7 Dec 2026), for the owner to confirm.

## The owner's words

"Befaq board registration (forms marked 'verify against a real Befaq form')." The scope is the
matrix's Program-7 rows of [research/competitor-matrix.md](../research/competitor-matrix.md) →
"4. Board exams (Befaq and other Qawmi boards)": board setup (name, address in Bangla and Arabic,
logo, the madrasa's Ilhaq number); the markaz and the fees per year and marhala (information, not
student dues); registering candidates from a class's student list with a serial number; Arabic
and English names of the student, father and mother, the birth date and the board's registration
number; printable registration forms (all, selected, a serial range) and the candidate list with
the fee total. Not here (matrix "later"): the blank form, the consent letter, the markaz
nomination, the Ilhaq application.

**Every form layout is marked (verify against a real Befaq form):** the registration form (BR-10)
and the candidate list (BR-11), here, in the decisions, in the PR body and as a small note on the
print settings dialog (never on the printed page). No Befaq form was in hand.

## Tier and gating (BR-1)

- **Module EXAMS, no new module.** Board registration is the entry to the board's central exam;
  an institute that runs exams in Jantrik is the one that registers candidates for a board's.
  EXAMS is already on the platform's switch (`platform_set_module`), so nothing there changes
  (a new module would redefine that function: Tier C, stacked on the open chain). Departments
  (item 1) are CORE setup; registration is exam work, so EXAMS fits better.
- **OWNER and ADMIN only**, every route (`@RequireModule('EXAMS')`, `@Roles('OWNER', 'ADMIN')`):
  office work like documents (P8-E). Teachers, accountants and guardians get 403.
- **No institute-type check.** Any institute with EXAMS sees the tab; the boards, marhalas and
  years are its own data. Nothing names Befaq or QAWMI in code (the demo seed names Befaq).
- **The grants check:** nothing is added to `students` or `guardians`. The board-form data (Arabic
  names, the board's registration number) lives on the candidate row, a copy made at registration
  from the student record, editable for the form, with the student link (BR-8).

## Tables (migration `20261207500000_board_registration`)

All five are tenant tables: forced RLS with the wrapped `tenant_isolation` policy, `UNIQUE
(tenant_id, id)`, composite keys `ON DELETE RESTRICT ON UPDATE RESTRICT` (a key that must go with
its parent says so below), indexes leading with `tenant_id`, UPDATE granted by column.

1. **`exam_boards`**: a board as this institute knows it (BR-2). `name_bn` (1–120), `name_en`
   (1–120 or NULL), `name_ar` (the `class_levels.name_ar` rule), `short_name` (1–30 or NULL),
   `address_bn`, `address_en` (1–300 or NULL), `address_ar` (1–300 with an Arabic letter, no
   hidden characters, or NULL), `ilhaq_no` (the madrasa's affiliation number with this board:
   `^[A-Z0-9/-]{1,30}$` or NULL, ASCII), `logo_file_id` with `logo_file_kind` (CHECK `LOGO`) →
   `stored_files (tenant_id, id, kind)` (the kind-bound key every file reference uses; `UNIQUE
(tenant_id, logo_file_id, logo_file_kind)`), `sort_order` (0–9999), `is_active`;
   `UNIQUE (tenant_id, name_bn)` (BR-22).
   Grants `SELECT, INSERT, DELETE` and `UPDATE (name_bn, name_en, name_ar, short_name,
address_bn, address_en, address_ar, ilhaq_no, logo_file_id, sort_order, is_active,
updated_at)`. DELETE only while it has no exam year (the API; the keys refuse it too).
2. **`exam_board_marhalas`**: a board's marhalas (stages) (BR-3). `board_id` →
   `exam_boards`, `name_bn` (1–120), `name_en` (1–120 or NULL), `name_ar` (the rule),
   `class_level_id` (NULL or → `class_levels`: the class whose students usually sit it, offered
   first when registering), `sort_order`, `is_active`. `UNIQUE (tenant_id, board_id, id)` (the
   lists' key), `UNIQUE (tenant_id, board_id, name_bn)`; index `(tenant_id, class_level_id)`.
   Grants `SELECT, INSERT, DELETE`, `UPDATE (name_bn, name_en, name_ar, class_level_id,
sort_order, is_active, updated_at)`.
3. **`board_exam_years`**: a board's exam year (BR-4). `board_id`, `hijri_year` (1400–1600),
   `gregorian_year` (2000–2100). `UNIQUE (tenant_id, board_id, hijri_year)`, `UNIQUE (tenant_id,
board_id, id)`. Grants `SELECT, INSERT, DELETE`, `UPDATE (hijri_year, gregorian_year,
updated_at)`.
4. **`board_registration_lists`**: one per exam year and marhala: the markaz, the fees and the
   list's state (BR-5, BR-7). `board_id`, `exam_year_id` → `board_exam_years (tenant_id,
board_id, id)`, `marhala_id` → `exam_board_marhalas (tenant_id, board_id, id)` (so the year and
   the marhala are of one board), `markaz_name_bn` (1–120 or NULL), `markaz_name_ar` (the rule or
   NULL), `markaz_code` (ASCII as the Ilhaq number, or NULL), `registration_fee_paisa` and
   `exam_fee_paisa` (integers 0–10,00,00,000 paisa, default 0), `finalized_at`, `finalized_by_id`
   → users (`ON DELETE SET NULL`; CHECK: no finalizer on a draft). `UNIQUE (tenant_id, exam_year_id,
marhala_id)`, `UNIQUE (tenant_id, exam_year_id, id)` (the candidates' key). Created on the
   first markaz/fee save or the first registration (under the year's lock, below), never
   backfilled.
   Grants `SELECT, INSERT, DELETE`, `UPDATE (markaz_name_bn, markaz_name_ar, markaz_code,
registration_fee_paisa, exam_fee_paisa, finalized_at, finalized_by_id, updated_at)`. DELETE
   only with its exam year (no candidates).
5. **`board_candidates`**: a registered candidate (BR-6, BR-7, BR-8, BR-9). `exam_year_id`,
   `list_id` → `board_registration_lists (tenant_id, exam_year_id, id)`, `student_id` →
   `students`, `serial_no` (1–9999), the form's copy: `name_bn`, `name_en`, `name_ar`,
   `father_name_bn`, `father_name_en`, `father_name_ar`, `mother_name_bn`, `mother_name_en`,
   `mother_name_ar` (Bangla and English 1–120 or NULL, no control characters; Arabic the rule),
   `date_of_birth` (date or NULL), `registration_no` (ASCII `^[A-Z0-9/-]{1,30}$` or NULL); the
   class at registration (BR-21): `class_name_bn`, `class_name_en`, `section_name`, `roll`, copied
   once from the enrolment then (CHECK `board_candidates_registered_from`: all NULL, or both class
   names 1–200 with an optional section 1–200 and a roll ≥ 1; not in the UPDATE grant).
   - **One registration per student, board and exam year:** `UNIQUE (tenant_id, exam_year_id,
student_id)`.
   - **One candidate per serial in a list**, checked at the end of each statement:
     `UNIQUE (tenant_id, list_id, serial_no) DEFERRABLE INITIALLY IMMEDIATE`, so a renumbering
     (one `UPDATE … FROM (VALUES …)`) never trips over its own intermediate rows, while two
     transactions can still never commit the same serial.
   - A registration number once per exam year: partial `UNIQUE (tenant_id, exam_year_id,
registration_no) WHERE registration_no IS NOT NULL`.
   - Index `(tenant_id, student_id, created_at)` (the earlier candidacies' Arabic names; the
     student's key).
   - Grants `SELECT, INSERT, DELETE`, `UPDATE (serial_no, name_bn, name_en, name_ar,
father_name_bn, father_name_en, father_name_ar, mother_name_bn, mother_name_en,
mother_name_ar, date_of_birth, registration_no, updated_at)`: its student, list and year
     never change. DELETE only while its list is a draft (the API).

Prisma back-relations only (no SQL) on `Tenant`, `StoredFile`, `ClassLevel`, `Student`, `User`.
Exit: all five `INSTITUTE` (`src/exit/tables.ts`). Audit entities (`src/exit/retention.ts`):
`exam_board`, `exam_board_marhala`, `board_exam_year`, `board_registration_list`,
`board_candidate`, all `NOT_YET_LISTED` (7 years until the database's two-year list names them,
as QS-12; BR-13).

## Rules in shared (`packages/shared/src/board-registration.ts`, unit tested)

- `boardFeeTotals(list, count)`: per candidate = registration + exam fee; the list's total =
  count × per candidate, in paisa; and `boardYearTotal(lists)` (BR-5).
- `candidateDefaults(student, earlier)`: the form's copy at registration: names and parents' names
  in Bangla and English and the birth date from the student; the three Arabic names from the
  student's latest earlier candidacy that has each (any board), else NULL; never a Bangla or
  English name in an Arabic field (BR-8, "name fallbacks").
- `candidateGaps(candidate)`: what a form still lacks (the Arabic names, the English names, the
  birth date), for the list's warnings.
- `printSelection(candidates, choice)`: all; the ticked serials (in serial order); a serial range
  `from`–`to` (inclusive, clamped to the list) (BR-12). `encodeSerialSet` / `decodeSerialSet`:
  the ticked serials as a bit set for the print link, six a character, at most 1,667 (BR-20);
  `formatBoardSerial`: a serial in the UI's digits without grouping (BR-25).
- `renumber(order)`: serials 1..N in the given order; `moveCandidate(order, id, ±1)`.
- `proposeBoardExamYear(today, adjust)`: the Hijri year that ends the academic year in progress
  (`hijriAcademicYearOf + 1`: 1448 on 7 Dec 2026) and the Gregorian year of its 1 Shaban (2027);
  `formatBoardExamYear(h, g, locale)`: "১৪৪৮ হিজরি (২০২৭ ঈসায়ী)" / "1448 AH (2027)" (BR-4).
- Request schemas in `board-registration-schema.ts` (zod; Bangla digits accepted in serials,
  years, registration and Ilhaq numbers).

## Routes (module EXAMS, OWNER/ADMIN on every one)

| Route                                                                            | Does                                                                                                                                             |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /exam-boards`                                                               | the boards with their marhalas and exam years (candidate counts)                                                                                 |
| `POST /exam-boards`, `PATCH /exam-boards/:id`                                    | a board; (de)activate                                                                                                                            |
| `DELETE /exam-boards/:id`                                                        | only with no exam year (409 `IN_USE`); its marhalas go with it                                                                                   |
| `GET`, `PUT`, `DELETE /exam-boards/:id/logo`                                     | the logo through the image pipeline (`@OwnTransaction`, kind LOGO)                                                                               |
| `POST /exam-boards/:id/marhalas`, `PATCH /exam-boards/marhalas/:id`, `DELETE …`  | a marhala; delete only with no list (409 `IN_USE`)                                                                                               |
| `POST /exam-boards/:id/years`, `PATCH`, `DELETE /exam-boards/years/:id`          | an exam year; delete only with no candidate (its empty lists go with it); its years change only while no list is final (409 `YEAR_FINAL`, BR-24) |
| `GET /exam-boards/years/:id`                                                     | the year: its board and each marhala's list (markaz, fees, count, total, state)                                                                  |
| `GET /exam-boards/years/:id/marhalas/:marhalaId`                                 | the list: markaz, fees, state, candidates by serial (each with its class at registration and now), the print header                              |
| `PUT /exam-boards/years/:id/marhalas/:marhalaId`                                 | the markaz and the fees (creates the list)                                                                                                       |
| `GET /exam-boards/years/:id/marhalas/:marhalaId/students?classLevelId&sectionId` | a class's active students this year, each with where they are registered this year                                                               |
| `POST …/candidates` `{studentIds}`                                               | register (appended in the order sent); 409 `LIST_FINAL`, 409 `ALREADY_REGISTERED`, 422 `NOT_ACTIVE`                                              |
| `PUT …/order` `{candidateIds, expectedIds}`                                      | the whole new order (draft only); 409 `LIST_CHANGED` unless `expectedIds` is the list's order now and `candidateIds` the same candidates (BR-23) |
| `POST …/finalize`, `POST …/reopen`                                               | the list's state (finalize: 422 `EMPTY_LIST` for none)                                                                                           |
| `PATCH /exam-boards/candidates/:id`                                              | the form's fields and the registration number (also on a final list); 409 `DUPLICATE`                                                            |
| `DELETE /exam-boards/candidates/:id`                                             | draft only (409 `LIST_FINAL`); the serials after it close up                                                                                     |

Every write is audited (old and new values; the order as the serials before and after). Another
institute's board, year, marhala, list, candidate or student is 404. Every list write (and a
candidate's edit) first locks its **exam year's row** (`SELECT … FOR NO KEY UPDATE`: the foreign
keys' KEY SHARE locks still pass), so two registrations, a reorder, a removal and the list's
creation take turns in one exam year; the list row is then read or created under that lock (no
`ON CONFLICT`), serials are computed after it (max + 1), and the deferrable unique key backs it.
One lock per year rather than per list also serializes "one registration per student and year"
across the year's marhalas with a clean 409. Deleting a year locks it `FOR UPDATE`. (Built this
way instead of the first draft's list-row lock with `ON CONFLICT DO NOTHING`: a list that does
not exist yet has no row to lock.)

## Screens (v3 kit; Exams → a third tab "বোর্ড নিবন্ধন" for OWNER/ADMIN)

- **`/exams/boards`**: the boards as cards (logo, names in three scripts, address, Ilhaq number),
  each with its marhalas (names, the usual class) and exam years (the year, candidates, a link);
  dialogs to add and edit a board (the logo in the edit dialog, once the board exists, with the
  existing image chooser), a marhala and a year (the proposed year filled in). Empty state: one sentence and the button.
- **`/exams/boards/years/[id]`**: the year's marhalas: markaz, fees, candidates, the list's total
  and state, and the year's total; each opens its list.
- **`/exams/boards/years/[id]/[marhalaId]`**: the list. The markaz and fees card ("information
  only: never a student's due, never in the books"); the candidates as rows (serial, names, the
  Arabic name, father, birth date, registration number, what the form lacks); register from a
  class (the class picker, its sections, the students with checkboxes, those registered greyed
  with where); edit a candidate (the form's fields, Arabic in its own right-to-left inputs);
  remove, move up and down, "number by class and roll" (draft); finalize / reopen; the
  registration numbers editable on a final list; print.
- **Print settings dialog**: forms or the list; all, the ticked candidates (everyone ticked
  prints as all) or a serial range; the note "(verify against a real Befaq form)" in the UI's
  words (not printed). The link carries the ticked serials as a short bit set (BR-20); a link
  whose range or selection cannot be read shows "bad link", never everything.
- **`/exams/boards/print`**: the forms (one A4 portrait page each) or the list (A4 landscape),
  the receipt's isolation and named pages like the Hifz prints; Print waits for the board's and
  the institute's logos and for the fonts (`document.fonts.ready`), and decodes the images, so
  Arabic is shaped by Noto Naskh Arabic, in its own `lang="ar" dir="rtl"` elements aligned right
  (`text-start` there). The form's class line is the class at registration (BR-21).

Bangla digits for serials, counts, dates, years and fees in bn; ASCII for the Ilhaq, markaz code
and registration numbers. Light theme first, good at 390 px (rows, not wide tables).

## Tests

- **DB** (`packages/db/test/board-registration-rls.test.ts`, as `jantrik_app`): two institutes,
  no context, every grant (UPDATE by column, the fixed columns refused), the composite keys
  across institutes and across boards (a year of one board with another board's marhala), the
  logo's kind-bound key, the CHECKs, one registration per student and year, the serial key under
  two concurrent transactions (one waits and fails), a renumbering in one statement, the
  registration number's partial key. `schema-safety.test.ts` lists the five tables;
  `exit-classification` passes.
- **Shared unit** (`board-registration.test.ts`): totals, defaults and name fallbacks, gaps, the
  print selection, renumbering and moves, the proposed year, the formats, the schemas.
- **API e2e** (`apps/api/test/board-registration.e2e-spec.ts`): every route; roles OWNER and
  ADMIN pass, TEACHER, ACCOUNTANT and GUARDIAN 403; EXAMS off 403; another institute 404; the
  serials (append, gap closed, reorder, final frozen, reopen), concurrent registrations get
  distinct gap-free serials, one registration per student and year (also concurrently), the
  defaults copied from the student and an earlier candidacy, audits, deletes refused in use, the
  logo upload.
- **Web unit**: the list's pure helpers (selection, the print URL, sorting by class and roll).
- **Playwright** (`apps/web/e2e/board-registration.spec.ts`, CI only): the demo madrasa's owner
  gives the seeded Befaq the Ilhaq number, adds a marhala and the 1448 exam year, sets a list's
  markaz and fees, registers হেদায়াতুন্নাহু's two students, gives Arabic names, prints the forms
  for a serial range (A4 portrait) and the list with the fee total (A4 landscape); bn at 390 px,
  then the list and its print at 1366 px. A retry first undoes the earlier attempt through the
  API.

## Demo data

The demo madrasa (`nur-madrasa`) gets Befaq (names in three scripts, an address) and its six
usual marhalas linked to the jamaats (`packages/db/src/seed/demo-boards.ts`). No Ilhaq number, exam
year, list or candidate: the office adds them, and the Playwright spec does exactly that on this
board (a seeded year would leave the spec nothing to set up). docs/demo-accounts.md says so.

## Not here

The blank form, consent letter, markaz nomination and Ilhaq application (matrix "later"); a
global Befaq record shared by every madrasa; the board's exam results; the student's photo on the
form (a box for an attested photo instead, BR-10); writing the Arabic names back to the student
record (it would need columns on `students`).
