# Build program item 2: daily lesson evaluation

Branch `feature/lesson-evaluation`. Tier B: two new tenant tables with the full checklist, a new
module key (an enum value), new label keys, API, screens, demo seed. Decisions DL-1 to DL-n in
[decisions-pending.md](../decisions-pending.md), decided alone (6 Dec 2026), for the owner to
confirm.

## The owner's words

"Daily lesson evaluation: month grid per class/subject/book, good/average/weak/absent (renamable),
no future dates, monthly printout with signature lines, guardian view."

How the market does it ([research/competitor-matrix.md](../research/competitor-matrix.md) §3,
Sabaq): the teacher picks class, subject, book and month; a grid shows students down and dates
across; tapping a day's cell sets one of four marks; future dates can't be entered; monthly and
yearly totals per student; the madrasa renames the four marks and the names carry into the sheet,
the print and the guardian page; the print has the institute's name, the grid, a legend and
signature boxes for the class teacher and the head; guardians see only their own children by
month, year and subject; entry works offline. Daily SMS/WhatsApp results are not in this item.

## What is reused

- Hifz (docs/hifz.md): idempotent saves (`submissionId`, `baseVersion`, 409 `VERSION_CONFLICT`
  with the current row, `ON CONFLICT DO NOTHING`, never a 500), drafts on the phone with resend
  (`lib/hifz/drafts.ts`, `day-controller.ts`), the guardian page and the child card's line.
- Attendance: "never a future date" (the institute's today, `todayAt(timezone, clock)`), the
  teacher's edit window, OWNER/ADMIN late edits audited as `lateEdit`.
- Teaching assignments: `section_teachers` and `section_subject_teachers`. Subjects are kitabs in a
  Qawmi madrasa (label `subject` = কিতাব).
- Labels: `LABEL_KEYS`, `tenant_labels`, the template labels, the labels screen, `useLabel()`.
- Print: the default A4 landscape `@page` and `.print-area` (globals.css), as the staff month.

## Design

### 1. The module `LESSON_EVAL`

`module_key` + `LESSON_EVAL` in a migration of its own (a new enum value cannot be used in the
transaction that adds it), `ModuleKey` in shared, provisioning copies it like every key (a row per
key, off unless chosen). Every route `@RequireModule('LESSON_EVAL')`, every page gated on it.
Unpriced: the billing SQL prices only CORE, ATTENDANCE, FEES and EXAMS.

**Not in this PR (Tier C):** the platform's switch. `platform_set_module` is a SECURITY DEFINER
function owned by `jantrik_platform` that lists the switchable modules; adding LESSON_EVAL to it
(and to `PLATFORM_MODULES` / `UNPRICED_MODULES`, which drive the platform screens) is a change to a
definer function and to the platform super-admin, Tier C under CLAUDE.md, so the brief says to stop
there. Until that follow-up, the module is on only where an institute is provisioned with it (the
demo seed); the platform screens do not offer it, so they never show a switch the database would
refuse. The follow-up is one migration (the function as in
`20261129140300_platform_module_boarding` with `'LESSON_EVAL'` added to its list), the two shared
lists, the platform's module word, and the platform tests (`platform-institutes`,
`platform-billing`).

### 2. Books (`subject_books`, tenant)

A book under a subject (a kitab's books): `subject_id`, `name_bn` (1–80), `name_en` (optional,
1–80), `name_ar` (optional, the Arabic-name CHECK of `departments`), `sort_order` (0–9999),
`is_active`. `UNIQUE (tenant_id, id)`, `UNIQUE (tenant_id, subject_id, id)` (the entries' key),
`UNIQUE (tenant_id, subject_id, name_bn)`; index `(tenant_id, subject_id)`. Composite key to
`subjects (tenant_id, id)`, RESTRICT. Forced RLS, wrapped policy; grants `SELECT, INSERT, UPDATE`
only: deactivated, never deleted. Audited as `subject_book`.

When a subject has active books, its sheet is per book (a book is required); otherwise per subject
(no book). An inactive book's sheet still opens, read only.

### 3. Marks and their words

Enum `lesson_mark`: GOOD, AVERAGE, WEAK, ABSENT. Their words are label keys `lesson_mark_good`,
`lesson_mark_average`, `lesson_mark_weak`, `lesson_mark_absent` (ভালো, মোটামুটি, দুর্বল,
অনুপস্থিত; Good, Average, Weak, Absent) and the grid's short forms `…_short` (ভা, মো, দু, অ;
G, Av, W, Ab; at most 4 characters), plus `book` (বই / Book). Template labels for every institute
type (upserted on deploy, copied for new institutes), a code fallback in shared for the labels
screen and the screens' own words last, so no backfill. The labels screen lists the lesson keys
only while the module is on. ABSENT is the lesson mark only, never linked to attendance. Never
colour alone: a cell always shows the short word.

### 4. Entries (`lesson_evaluations`, tenant)

One row per student, subject, book (or none) and date: `student_id`, `section_id`,
`class_level_id`, `subject_id`, `book_id` (nullable), `eval_date`, `mark` (nullable: cleared),
`version`, `last_submission_id`, `updated_by_id` (who saved it last), timestamps.

- Keys: `(tenant_id, student_id)` → students; `(tenant_id, section_id, class_level_id)` →
  sections; `(tenant_id, subject_id, class_level_id)` → subjects (so the subject is of the
  section's class); `(tenant_id, subject_id, book_id)` → `subject_books (tenant_id, subject_id, id)`
  (a book of that subject; not checked when NULL); `updated_by_id` → users. All RESTRICT.
- One row per key: two partial unique indexes, `(tenant_id, student_id, subject_id, eval_date)
WHERE book_id IS NULL` and `(tenant_id, student_id, book_id, eval_date) WHERE book_id IS NOT
NULL`. Indexes `(tenant_id, section_id, subject_id, eval_date)` (the sheet) and
  `(tenant_id, student_id, eval_date)` (the guardian).
- A clear keeps the row with `mark` NULL (its version goes on, so a stale phone still conflicts).
- Grants: `SELECT, INSERT`, `UPDATE (mark, version, last_submission_id, updated_by_id,
updated_at)`; no DELETE. CHECK `version >= 1`.
- Exit: both tables INSTITUTE. Audit entity `lesson_evaluation` (CREATE, UPDATE; a clear is an
  UPDATE with `mark: null`), kept 7 years like every entity the retention does not list.

**Saving** (`PUT /lesson-eval/entries`): `{ sectionId, subjectId, bookId, studentId, date, mark |
null, submissionId, baseVersion }`, as Hifz: a retry with the row's last `submissionId` is answered
from the row (`replayed`); a stale `baseVersion` or a second first save gets 409
`VERSION_CONFLICT` with the current entry; the insert is `ON CONFLICT DO NOTHING`; the row is
locked `FOR NO KEY UPDATE` before a change.

**Rules:** the section is of the current year (422 `SECTION_NOT_CURRENT`); the subject is the
section's class's (404 otherwise) and active for writes (422 `SUBJECT_INACTIVE`); the book belongs
to the subject (404), is given exactly when the subject has active books (422 `BOOK_REQUIRED` /
`NO_BOOKS`), and is active for writes (422 `BOOK_INACTIVE`); the student is in the section that day
and takes the subject (422 `NOT_IN_SECTION`); never a future date (422 `FUTURE_DATE`), never
outside the year (422 `OUTSIDE_YEAR`). **Who:** the section's teachers (`section_teachers`) and
the subject's teachers of that section (`section_subject_teachers`); OWNER/ADMIN any (403
`NOT_ASSIGNED`). **When:** teachers today and the 7 days before (403 `EDIT_WINDOW_CLOSED`);
OWNER/ADMIN any day of the year up to today (audited `lateEdit`).

**Roster:** the section's students in its year, on the register on some day of the month, by roll;
a subject of a study group only that group's students, an elective only those who chose it.

### 5. Routes (module LESSON_EVAL on every one)

| Route                                         | Who                                    |
| --------------------------------------------- | -------------------------------------- |
| `GET /lesson-eval/sections`                   | TEACHER (own), OWNER/ADMIN (all)       |
| `GET /lesson-eval/sheet?sectionId&subjectId…` | the section's/subject's teachers, O/A  |
| `PUT /lesson-eval/entries`                    | the same                               |
| `GET /lesson-eval/books?classLevelId=`        | OWNER/ADMIN                            |
| `POST /lesson-eval/books`, `PATCH …/:id`      | OWNER/ADMIN                            |
| `GET /me/children/:id/lesson-eval?month=`     | GUARDIAN of that child (404 otherwise) |

The sheet carries the month's dates, today, the editable range, the students, the month's entries,
each student's year totals for that subject/book, the class teacher's name and the institute's
name and head title (for the print).

### 6. Screens (v3 kit, new screens only)

- **`/lesson-eval`** (OWNER, ADMIN, TEACHER): pick section → subject → book → month. Wide (≥ lg):
  the month grid (students by roll down, dates across, today marked, future dates disabled, totals
  per student); a cell opens a menu of the four marks and clear. Narrow: a day view (one date, a
  row per student with the four choices as 44 px buttons; tapping the chosen one clears it), a way
  to the month and to other days. Saves go at once; drafts on the phone
  (`jantrik.lessonEval:<user>:<tenant>:<section>:<subject>:<book>:<month>`) keep every unsent mark
  and resend on reconnect and every 15 s; conflicts as Hifz (same mark settled silently, else keep
  mine / keep theirs).
- **`/lesson-eval/print`**: A4 landscape, the institute's name, class and section, subject and
  book, the month (and the Hijri months when the institute shows Hijri dates), the grid with
  short marks, totals, the legend with the institute's words, signature lines for the class
  teacher and the head.
- **`/setup/books`**: a setup tab while the module is on: pick a class, its subjects with their
  books; add, edit, deactivate (the departments page's style).
- **`/children/[id]/lesson-eval`**: the child's month per subject (marks by date, totals) and the
  year summary, read only; a line on the child's card (this month's totals).

### 7. Demo seed

`nur-madrasa` gets LESSON_EVAL; books for one kitab of মীযান; four weeks of deterministic marks
for মীযান ক (today left to mark). The demo school too when HIFZ-like modules are on there (they
are not: unchanged).

### 8. Tests

- shared: totals, the date and edit-window rules, the Hijri month span, the label schema.
- db: schema-safety list, `lesson-eval-rls.test.ts` (two institutes, no context, every grant, no
  DELETE, one live row per key, the composite keys across institutes and across subjects/classes,
  the CHECKs), exit classification.
- API e2e `lesson-eval.e2e-spec.ts`: roles and assignment (a teacher of another section 403, a
  subject teacher only their subject), future date 422, edit window, conflicts and replays, a
  clear, books, a guardian reads only their own children, module gating.
- web unit: the drafts and the sheet controller.
- Playwright `lesson-eval.spec.ts` (CI only): a teacher marks a day; the print shows the legend and
  signature lines; the guardian sees it.

## Not in this item

The platform switch (Tier C, above); daily SMS/WhatsApp results; off days on the grid; past
years' sheets (the data stays, and is exported); a teacher-set edit window (a constant now).
