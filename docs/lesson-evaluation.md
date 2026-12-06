# Daily lesson evaluation (build program item 2)

Module `LESSON_EVAL`. Plan: [plans/daily-lesson-evaluation.md](plans/daily-lesson-evaluation.md).
API: [`apps/api/src/lesson-eval`](../apps/api/src/lesson-eval). Web:
[`apps/web/src/app/(app)/lesson-eval`](<../apps/web/src/app/(app)/lesson-eval>),
[`apps/web/src/components/lesson-eval`](../apps/web/src/components/lesson-eval) and
[`apps/web/src/lib/lesson-eval`](../apps/web/src/lib/lesson-eval). Rules:
[`packages/shared/src/lesson-eval.ts`](../packages/shared/src/lesson-eval.ts). Tables and RLS:
[database.md](database.md) → "Daily lesson evaluation". Decisions DL-1 to DL-18 in
[decisions-pending.md](decisions-pending.md), decided alone (6 Dec 2026), for the owner to confirm.

The owner's words: "Daily lesson evaluation: month grid per class/subject/book,
good/average/weak/absent (renamable), no future dates, monthly printout with signature lines,
guardian view."

## Terms and model

- **A mark** per student, subject (a kitab in a Qawmi madrasa), book (or none) and day: GOOD,
  AVERAGE, WEAK or ABSENT (enum `lesson_mark`). ABSENT is the lesson's mark only: it is not linked
  to attendance either way.
- **The words are the institute's** (DL-3): label keys `lesson_mark_good`, `…_average`, `…_weak`,
  `…_absent` (ভালো, মোটামুটি, দুর্বল, অনুপস্থিত; Good, Average, Weak, Absent), their short forms
  `…_short` for the grid and the print (ভা, মো, দু, অ; G, Av, W, Ab; at most 4 letters), and `book`
  (বই / Book). Renamed on setup → labels, which lists them only while the module is on. **Each mark
  keeps a word and a short form of its own** (compared with the words in force, spaces, case and
  Unicode form ignored; 422 `LABELS_NOT_DISTINCT` from the API, the screen says it first). The words
  carry into the sheet, the print and the guardian's pages. Fallbacks: the institute's own row, the
  type's template label (every type has them, upserted on deploy), the code's default in shared
  (`LESSON_MARK_LABELS`), the screen's word. **Never colour alone:** a cell shows the short form,
  a chip its word.
- **Books** (`subject_books`, DL-2): a subject's books, managed on setup → books (OWNER/ADMIN,
  while the module is on): a Bangla name (1–80, unique within the subject), optional English and
  Arabic names (the Arabic-name rule of the classes), an order, active or not. **Never deleted**,
  deactivated. **A subject with active books is marked per book** (a save without one: 422
  `BOOK_REQUIRED`); otherwise the whole subject is marked (no book). **Marks given before a subject
  had books** stay under "no book": that sheet still opens and prints, read only (`readOnly:
'BOOK_REQUIRED'`), and the pickers offer it as "বই ছাড়া (আগের)" while the section has such marks
  (`unbookedMarks`). The pickers offer active subjects and books; a link to a deactivated one opens
  its sheet read only (named "(বন্ধ)" in the picker), never another book.
- **One live row per student, subject, book-or-none and day** (two partial unique indexes). A clear
  keeps the row with no mark, so its version goes on and a stale phone still meets a conflict.
  Every save records who (`updated_by_id`) and when, and is audited (`lesson_evaluation`: CREATE,
  then UPDATE with the mark before and after, `lateEdit` when an OWNER/ADMIN changes a day past
  the teachers' window).

## Who may mark, and when (DL-4, DL-5)

- **Who:** the section's teachers (`section_teachers`, any subject of the section) and the
  subject's teachers of that section (`section_subject_teachers`, their subject only); OWNER and
  ADMIN any section and subject. Anyone else gets 403 `NOT_ASSIGNED`.
- **When:** never a day still to come (422 `FUTURE_DATE`; the institute's today, never the
  device's), never outside the section's academic year (422 `OUTSIDE_YEAR`), only the current
  year's sections (422 `SECTION_NOT_CURRENT`). Teachers: today and the 7 days before
  (`LESSON_EVAL_EDIT_DAYS`, a constant; 403 `EDIT_WINDOW_CLOSED` before). OWNER/ADMIN: any day of
  the year up to today.
- **Whom:** the section's students on its register in the month, by roll; a study group's subject
  only that group's students, an optional subject only those who chose it (DL-7). A student not in
  the section that day: 422 `NOT_IN_SECTION`.
- **Read only** (the sheet's `readOnly` says why, its `writable` is null; a save gets 422 with the
  same code): a deactivated section (`SECTION_INACTIVE`; the pickers list active sections only),
  subject (`SUBJECT_INACTIVE`) or book (`BOOK_INACTIVE`), and the "no book" sheet of a subject
  with active books (`BOOK_REQUIRED`).

## Saving: idempotent, with conflicts (as Hifz)

`PUT /lesson-eval/entries` takes `{ sectionId, subjectId, bookId, studentId, date, mark | null,
submissionId, baseVersion }`:

- A retry with the row's last `submissionId` is answered from the row (`replayed: true`).
- A stale `baseVersion`, or a first save meeting a row saved meanwhile, gets 409
  `VERSION_CONFLICT` with the current entry; a `baseVersion` for a day with no row gets it with
  `entry: null`. The insert is `ON CONFLICT DO NOTHING` and the row is locked `FOR NO KEY UPDATE`
  before a change, so two saves never make a 500. A first save meeting another transaction's
  insert of the same day waits for it, then answers from that row (409, or `replayed` when it was a
  copy of this very request); the e2e tests hold such an insert open to prove it.
- The same mark again changes only the submission id (no version, no audit).
- Clearing a day never marked saves nothing and answers `entry: null` (DL-6).

**On the phone** (`lib/lesson-eval/drafts.ts`, `sheet-controller.ts`): every change is kept in
`localStorage` at once (`jantrik.lessonEval:<user>:<tenant>:<section>:<subject>:<book or ->:<month>`,
ids, dates and marks only, removed after 7 days) and sent at once, one request per cell at a time
(a change made meanwhile goes after the answer, from its version). A lost connection, a 5xx or a
409 `BUSY` keeps it and sends it again every 15 s and when the phone is back online; a sheet opened
with marks kept from before sends them. A conflict with the same mark settles silently, as does
one that is this phone's own earlier save whose answer was lost; another asks **keep mine** (sent
again from their version) or **keep theirs**. A refused change shows its reason until dropped, and
so does a mark kept for a student or day no longer on the sheet (moved or left: never sent). A
confirmed answer removes from the phone only the very change it confirmed, and a sheet the screen
has left changes nothing more (an answer arriving later never writes its older mark over a newer
one, from this sheet opened again or another tab, and never sends again). The sheet screen links
any other sheet with marks waiting, the page warns before closing with unsent marks, and the
"can't reach the server" screen counts them.

## Routes (module LESSON_EVAL on every one)

| Route                                                     | Who                                    |
| --------------------------------------------------------- | -------------------------------------- |
| `GET /lesson-eval/sections`                               | TEACHER (theirs), OWNER/ADMIN (all)    |
| `GET /lesson-eval/sheet?sectionId&subjectId&bookId&month` | the section's/subject's teachers, O/A  |
| `PUT /lesson-eval/entries`                                | the same                               |
| `GET /lesson-eval/books?classLevelId=`                    | OWNER/ADMIN                            |
| `POST /lesson-eval/books`, `PATCH /lesson-eval/books/:id` | OWNER/ADMIN                            |
| `GET /me/children/:id/lesson-eval?month=`                 | GUARDIAN of that child (404 otherwise) |

The sheet carries the month's dates, today, the year, the days this person may mark (`writable`),
why it is read only (`readOnly`), the students (rolls shown as ASCII digits, as everywhere), the month's rows (cleared ones too), each student's year totals for that subject or
book, the class teacher's name and the institute's names and head title (for the print). The
guardian's report covers the current year (DL-15): the month's marks per subject and book with any
mark this year, their month and year totals, and the totals over every subject.

## Screens

- **`/lesson-eval`** (OWNER, ADMIN, TEACHER; nav "পাঠ মূল্যায়ন"): pick the section, the subject and
  (when it has books) the book; the month moves back to the year's start and never past this month.
  The choice is in the URL; a single choice is taken by itself. From 1024 px the **month grid**:
  students by roll down, the days across (weekday under each, today marked, days to come shaded
  and closed), each open cell a button that opens one shared menu of the four marks and clear
  (DL-12), totals per student for the month or the year (a switch). Below 1024 px the **day
  view**: today first, a card per student with the four marks as 44 px buttons (tapping the chosen
  one clears it), a day back or forward (across months, never past today), the Hijri date when the
  institute shows it. Either view on either width through the switch. A read-only sheet says why;
  an admin's sheet says late changes are logged.
- **`/lesson-eval/print?sectionId&subjectId[&bookId]&month`** (the sheet's print link): A4
  landscape (the default page), the institute's name, "দৈনিক পাঠ মূল্যায়ন", class, section,
  subject and book (with their Arabic names), the month and, when the institute shows Hijri dates,
  the Hijri months it spans (`formatHijriMonthSpan`), the grid with short marks, the month's and
  the year's totals, the legend in the institute's words, and signature lines for the class teacher
  (with their name) and the head (the institute profile's head title, else "প্রতিষ্ঠান প্রধান"),
  and the day printed. Saved marks only.
- **`/setup/books`**: a setup tab (the institute's `book` word) shown while the module is on: pick
  a class; each subject with its books; add, edit, deactivate or activate again.
- **`/children/[id]/lesson-eval`** (guardian): the month (back to the year's start) with the totals
  over every subject, a card per subject and book (its month totals, each marked day as a date and
  a short mark, the year's totals), and the year's totals; read only. **The child's card** on the
  dashboard has a line: this month's totals and the way to the page.

## Demo data

`nur-madrasa` has LESSON_EVAL on (since this item, after a reseed). The Urdu kitab of মীযান has two
books, উর্দু কী পহেলী and উর্দু কী দোসরী (titles to verify with a Qawmi madrasa, DL-11), taught in
মীযান ক by মাওলানা আব্দুল করিম (`01331000004`, a subject teacher, not a section teacher). Four weeks
of working-day marks (weekly off days and holidays skipped, the same on every seed) for মীযান ক:
মীযানুস সরফ (no books) by the class teacher (`01331000002`) and the first Urdu book by the Urdu
teacher; today is left to mark. See [demo-accounts.md](demo-accounts.md).

## Not in this item

The platform's module switch is its own Tier C PR stacked on this one (DL-1: until it is merged
the module is on only where an institute is provisioned with it, as the demo); daily SMS or
WhatsApp results; off days on the
grid; past years' sheets (the data stays, and is exported); a teacher-set edit window; a staff
dashboard tile.
