# Exam tools: question papers, OMR, routine generation (plan)

**Status:** decided by the owner on 17 Dec 2026: every default approved (ET-1 to ET-8 and the
build order, part 4 first). Built: part 4 (the routine generator, docs/exams.md → "The routine
generator", and ET-6's start from the last exam's date sheet); part 1's question bank (phase 2 item 2a, docs/exams.md → "The question bank") and
papers (2b, docs/exams.md → "Question papers"); part 2's sheets, keys and typed or CSV results
(3a, docs/exams.md → "OMR sheets"); part 2's camera (3b), parts 3 and 5 not yet. Builds on the exams module (docs/exams.md): exams,
exam subjects with their parts (CQ, MCQ, practical), marks sheets, the routine columns on exam
subjects (`exam_date`, `start_time`, used by admit cards), rooms, seat plans and invigilation.

Sizes: **S** about a day (one small PR), **M** two to three days (one or two PRs), **L** four days
or more (two or three PRs, a review round each).

| Part                         | What it gives                                          | Tier | Size | New tables |
| ---------------------------- | ------------------------------------------------------ | ---- | ---- | ---------- |
| 1. Question bank and papers  | MCQ/CQ questions by chapter; a paper built and printed | B    | L    | 5          |
| 2. OMR sheets                | printed answer sheets, phone scan into MCQ marks       | B    | L    | 2          |
| 3. Item analysis             | per question: how many got it, which option misled     | B    | S    | none       |
| 4. Exam routine generator    | the date sheet drafted from rules, conflicts shown     | B    | M    | none       |
| 5. Class timetable generator | the weekly routine drafted (optional, see ET-7)        | B    | L    | 1          |

Every new table follows the tenant-table checklist (docs/database.md: `tenant_id`, RLS forced, the
`tenant_isolation` policy, composite foreign keys, grants) and gets its class in the exit export's
`EXIT_TABLES` (`packages/db/src/exit/tables.ts`). Every screen uses the v3 kit; every string is a
translation key (bn, en); counts and marks use the shared formatters. No part touches money, auth or
roles, so all are Tier B; a part that needs a new `.env` line (none is planned) would become Tier C.

## 1. Question bank and question papers

Teachers keep their questions once and build each exam's paper from them, instead of typing the
paper again in Word every term.

- **Question bank:** per subject (of a class), grouped by **chapter** (the subject's chapters, a
  short list the teacher types or the template brings). Two kinds:
  - **MCQ:** the stem, four options (ক খ গ ঘ), the right one, optional explanation; NCTB's
    "multiple-completion" MCQ (i, ii, iii, then a choice of combinations) is a stem with a
    numbered statement list, same four options.
  - **CQ (creative question):** the stimulus (উদ্দীপক) and four parts with their levels and marks:
    knowledge 1, comprehension 2, application 3, higher ability 4 (NCTB). Coaching centres and
    madrasas use free parts: any number, own marks (ET-2).
  - Optional picture (a diagram) through the existing file store (`docs/files.md` rules: size and
    type checked, served signed); Bangla and English text, and Arabic for a madrasa kitab.
  - Tags: difficulty (easy, medium, hard), board exam year ("ঢা. বো. ২০২৩") as free text.
- **Paper builder:** for one exam subject: pick questions by chapter and kind (search, filters,
  "random 5 from chapters 1 to 4"), set the order, answer choice rules ("answer any 5 of 8"), time
  and full marks (checked against the exam subject's parts: MCQ 30 needs 30 one-mark MCQs).
  **Sets:** MCQ papers in sets ক, খ, গ, ঘ with the questions and options shuffled, each with its
  answer key.
- **Print:** A4, Bangla type scale from docs/design.md, the institute's header (the documents
  module's letterhead), MCQ in two columns, CQ one per block; answer key on its own page. A paper
  is printed by the office before the exam; it is never shown to students or guardians in the
  app.
- **Who:** a subject's teachers (section_subject_teachers) write questions and build papers for
  their subject; OWNER/ADMIN for all. A paper is **locked** by the head before printing (ET-4);
  after the exam's start date it becomes readable by the subject's teachers for marking.
- **Security:** papers before the exam are the most sensitive thing in the module: no guardian or
  student route ever reads them; the print is a server-rendered page for staff only; each print
  is audited (who printed which set, when).
- **API (new):** `GET/POST/PATCH/DELETE /question-bank/questions` (filters: subject, chapter,
  kind, tag), `GET/PUT /question-bank/chapters?subjectId=`, `GET/POST/PATCH
/exams/:id/subjects/:examSubjectId/papers`, `POST …/papers/:paperId/lock`, `GET
…/papers/:paperId/print?set=` (staff only), all under module EXAMS.
- **Tables:** `question_chapters` (subject, name, order), `questions` (subject, chapter, kind,
  stem, options jsonb, answer, parts jsonb, picture file, difficulty, tags, author, archived),
  `question_papers` (exam subject, title, time, rules, locked_at, locked_by), `question_paper_items`
  (paper, question, order, marks), `question_paper_sets` (paper, set code, shuffled order jsonb,
  answer key jsonb). A question used in a locked paper cannot be deleted, only archived (RESTRICT).
- **Tests:** isolation (another tenant's bank never shows; a teacher of another subject cannot
  read or write), the marks check against the exam subject's parts, set shuffling keeps every
  question once and the key right (pure, shared, unit tested), lock rules, print audit.
- **Tier B, size L** (bank + chapters; paper builder + sets; print).

## 2. OMR sheets: print, scan with a phone, marks in

MCQ marks today are typed one student at a time. An OMR sheet lets the institute scan them.

- **Sheet:** A4, printed from the app per exam and section: four corner markers, the student's
  roll and student code printed and also as bubbles (so a blank sheet can be used too), the set
  code (ক খ গ ঘ) as bubbles, up to 100 questions of four options (ET-3). One PDF per section with
  each student's sheet pre-filled (name, roll, code, a QR of the candidate id), plus blank sheets.
- **Scan:** on a phone, in the browser (no app install): the camera page finds the corner markers
  and takes the picture when the sheet is flat and sharp, straightens it, and reads each bubble's
  darkness. The reading runs **on the phone** (a small image-processing library loaded only on
  that page, so the dashboard's size budget is untouched); the server receives the answers, not
  the picture, unless the institute keeps pictures (ET-5). A scanner's images (JPEG/PDF) can be
  uploaded on a computer instead, read the same way.
- **Review:** each sheet shows what was read; bubbles that are unclear (two marked, too light)
  are highlighted for the teacher to settle; nothing is saved until confirmed. The confirmed
  answers are marked against the set's key and the **MCQ part** of the student's mark is written
  through the existing marks-sheet save (same idempotent `submissionId`, the same audit log,
  refused when the sheet is submitted or locked). A second scan of the same student replaces the
  first only after a confirm.
- **API (new):** `GET /exams/:id/omr/sheets.pdf?sectionId=` (print), `POST /exams/:id/omr/scans`
  (the answers read, per candidate, with the set code), `GET /exams/:id/omr/scans?examSubjectId=`
  (what was scanned, for review), `POST /exams/:id/omr/scans/:scanId/confirm` (writes the marks).
- **Tables:** `omr_scans` (exam subject, candidate, set code, answers jsonb, unclear jsonb,
  scanned_by, confirmed_at, picture file or null), `omr_keys` (exam subject, set code, key jsonb;
  from the paper builder or typed when the paper was made elsewhere).
- **Tests:** the pure parts in shared (answers against a key, multiple-marks rule, set mapping)
  unit tested; API e2e for confirm (writes the MCQ part only, refuses a locked sheet, audit row);
  the image reading tested on a fixed set of photographed sample sheets in CI (pass rate recorded,
  not a live camera).
- **Tier B, size L.**

The owner split this part in two (23 Dec 2026): **3a**, the sheets, the keys and the results typed
or imported (this build), and **3b**, reading sheets with a camera or a scanner (plan only).

### 3a. Sheets, keys and typed or CSV results (built: docs/exams.md → OMR sheets)

- **Keys (`omr_keys`):** one per exam subject, MCQ part and set (ET-3a.1, ET-3a.2): the question
  count (1–100) and one option per question. Typed on a compact grid (or as a line of letters), or
  copied in one press from the exam subject's locked question paper covering the part: each set's
  key in that set's order (ET-3a.9). An edit sends the `updatedAt` it started from (409 `STALE`).
- **Results (`omr_scans`):** typed for one student (an answers grid with the score live), or a CSV
  of a section (roll or student code, set, q1…qN; `A`–`D`, `ক`–`ঘ` or `1`–`4`; blank; `*` or two
  letters for more than one) → a preview with each row's problems in words, nothing saved
  (ET-3a.7). **Confirm** scores each against its set's key (ET-3a.3) and writes only the MCQ part
  of the student's mark through the marks sheet's save (its `submissionId`, its audit; 409 when the
  sheet is submitted or locked, ET-3a.6); the answers are kept, confirmed (ET-3a.4), with the
  mark they wrote. A confirm writes over only the marks it showed, an absent only when told
  (ET-3a.10); a key changed after a confirm is followed by a re-score (ET-3a.11).
- **Print:** A4, CSS print, one sheet per student of a section pre-filled (name, roll, student
  code, set bubbles, a QR of the candidate id; ET-3a.8) plus blank sheets; four corner markers for
  3b; up to 100 questions of ক খ গ ঘ in columns.
- **API** (EXAMS, OWNER/ADMIN/TEACHER; ET-3a.5): `GET /exams/:id/subjects/:examSubjectId/omr`,
  `PUT …/omr/keys`, `POST …/omr/keys/from-paper`, `POST …/omr/keys/rescore`, `GET
…/omr/results?sectionId=&part=`, `POST …/omr/results/preview`, `POST …/omr/results/confirm`, `GET
…/omr/print?sectionId=`.
- **Tables** (each: `tenant_id`, forced RLS with the wrapped `tenant_isolation` policy, composite
  keys, grants, CHECKs, an isolation test, `EXIT_TABLES` INSTITUTE, audit entities NOT_YET_LISTED):
  `omr_keys` (exam subject CASCADE, part key, set code, count, key `smallint[]`), `omr_scans`
  (exam subject and candidate RESTRICT, part key, set code, answers `smallint[]`, source, who,
  `confirmed_at`, the mark written `score_h`; no picture column, ET-5).
- **Tier B, size L** (one PR: the tables and API, the screens, the print).

**Decisions (pre-approved defaults, 23 Dec 2026):**

- **ET-3a.1. Codes.** Default: sets stored and sent as `A`–`D` (ক=A, খ=B, গ=C, ঘ=D) and shown as
  ক–ঘ; options 0–3 (ক–ঘ, as the bank's `answer`); a blank is −1 and more than one −2.
- **ET-3a.2. Which part.** Default: every part of kind MCQ of the exam subject has its own keys and
  results (a two-paper subject has `P1_MCQ` and `P2_MCQ`); matched by the part's key, so an exam
  setup edit that remakes the parts keeps them. A subject with no MCQ part says so and writes
  nothing.
- **ET-3a.3. Marks per question.** Default: the part's full marks shared equally by the key's
  questions (30 for 30: one each; 25 for 50: half each), the total rounded half up to hundredths;
  a right answer earns its share, a wrong, blank or doubly marked one 0. No negative marking: no
  exam scheme has one today.
- **ET-3a.4. When answers are kept.** Default: only at a confirm (the typed grid stays on the
  phone, the CSV preview is computed and not stored); a later confirm for the same student replaces
  the earlier answers. `confirmed_at` is null only for 3b's camera reads awaiting review: the
  table takes one confirmed and one pending row per candidate and part.
- **ET-3a.5. Who.** Default: keys by OWNER/ADMIN and the subject's teachers in an active section
  of the exam's class and year (a key serves every section; the question papers' rule); print by
  the marks sheet's rule (the section's subject teachers, OWNER/ADMIN); results (typed, CSV
  preview, confirm) by both rules at once, since they score against the keys (scores of guessed
  answers would give a key away; 403 `OMR_KEY_NOT_YOURS`). A teacher without key access types the
  marks on the marks sheet as before.
- **ET-3a.6. A submitted sheet.** Default: refused like a locked one (409 `SHEET_SUBMITTED`: the
  office returns it first), so a submitted sheet never changes behind the office's back.
- **ET-3a.7. CSV.** Default: a header row is required; confirm only when no row has a problem (as
  marks from Excel); at most 200 rows and 30 000 characters (about 140 students with 100
  questions), said on the screen.
- **ET-3a.8. Who the sheet is.** Default: name, roll and student code printed (ASCII), a QR of the
  candidate id, and bubbles for the roll (4 digits) and the student code's digits (its letters are
  the institute's prefix and class token, the same for everyone); a pre-filled sheet has them
  shaded.
- **ET-3a.9. The key from a paper.** Default: one press copies every set's key of the locked paper,
  audited like a print (who, which paper, its version). A key is shown to whoever may edit it, not
  audited per view (the same people print the paper with its keys).
- **ET-3a.10. What a confirm writes over** (review of #190, 24 Dec 2026). Each entry sends the MCQ
  mark the screen showed; under the sheet's lock a mark that moved on refuses the whole confirm
  (409 `MARKS_CHANGED`, with the marks now; nothing written). The preview and the typed screen say
  when a row writes over an absent or over a mark the OMR did not write (typed on the marks sheet,
  or changed there since). An absent is never written over unless that row says so
  (`overwriteAbsent`, ticked per row); otherwise the student stays absent, with no answers kept,
  and the answer says how many (`keptAbsent`).
- **ET-3a.11. A key changed after a confirm** (review of #190). A confirmed row keeps the mark it
  wrote (`score_h`). The overview says per set how many answers are confirmed and how many marks
  an earlier key worked out (a key save answers with it, and the screens show it); the results say
  each row's state (current, to re-score, changed on the sheet). `POST …/omr/keys/rescore` writes
  today's key's marks for that part and set through each section's marks sheet save (its locks,
  `submissionId` and audit with source OMR): a submitted or locked sheet is said and skipped, a
  mark changed on the sheet since (or absent) is left, a teacher covers their own sections. A key
  change is refused (409 `KEY_IN_USE`, the sections said) while a sheet holding marks of that set
  is submitted or locked: the office returns it first, so a re-score can follow. A set with
  confirmed answers keeps its question count (409 `KEY_COUNT_IN_USE`; round 2 of the review): a
  re-score cannot add or drop questions, so such marks are typed on the marks sheet. The counts
  and the re-score cover the students who sit the subject now; a replayed confirm says "already
  saved" without counts.

### 3b. Reading with a camera or a scanner (plan only, not built)

- **Where:** a phone page `/exams/[id]/omr/scan?subject=&section=`, its reader loaded only there
  (a dynamic import; the budget pages untouched). A computer may upload a scanner's JPEG or PNG
  instead and use the same reader.
- **Finding the sheet:** the camera at about 1280 px; each frame downscaled to about 400 px and
  thresholded; the four corner markers are the four dark squares near the corners whose sizes and
  spacing match the A4 layout. When they are found in a few frames in a row and the frame is sharp
  (variance of the Laplacian over a threshold), the full frame is taken.
- **Straightening and reading:** a homography from the four markers' centres to the sheet's own
  millimetres (pure JavaScript, no OpenCV); each bubble's darkness is the mean of its inner disc
  against the paper's white near it; marked, blank, too light (unclear) or more than one per
  question. The student from the QR (ET-3b.1), else from the roll and code bubbles within the
  section.
- **Review:** the picture with what was read drawn on it; unclear bubbles highlighted for the
  teacher to settle; saved as a pending `omr_scans` row (`source` CAMERA, `confirmed_at` null),
  then **the same confirm as 3a** (a pending read never replaces a confirmed one before its
  confirm). The picture is not kept (ET-5).
- **Tests:** the reader is pure (an image in, answers and doubts out) and runs in Node: a fixed set
  of photographed sample sheets (light, shadow, tilt, crumpled, pencil and pen) in the repo with
  their true answers; CI records the pass rate and fails under an agreed floor; no live camera.
- **Tier B, size L** (reader M; camera page and review M; samples S).
- **ET-3b.1. Reading the QR.** Answered by the owner (24 Dec 2026): a QR decoder package is
  allowed if it is well maintained and pinned to an exact version (chosen in 3b). As planned, it
  is loaded on the scan page only.
- **ET-3b.2. Thresholds.** Answered by the owner (24 Dec 2026): fixed bubble thresholds for now
  (one set, tuned on the samples; none per institute).

## 3. Item analysis

From the confirmed OMR answers (or MCQ marks typed per question, if the paper builder is used):

- per question: the share who answered right (difficulty), the discrimination index (the top 27 %
  of the class against the bottom 27 % by total), and how many chose each wrong option (a
  distractor nobody picks is a wasted option);
- per chapter: the average score, so a teacher sees which chapter the class did not learn;
- screens: a tab on the exam subject (teachers of the subject, OWNER/ADMIN), print and CSV.
- **API (new, read-only):** `GET /exams/:id/subjects/:examSubjectId/item-analysis`.
- **Tables:** none (computed from `omr_scans` and the paper's items). **Tier B, size S.**

## 4. Exam routine generator (the date sheet)

Today the office types each paper's date and start time on the exam's setup page (used by the
admit cards). The generator drafts them:

- **Inputs:** the exam's first and last day; the institute calendar (weekly off days, holidays:
  the attendance settings and calendar already have them); for each class its subjects; rules:
  papers per day per class (default 1), the shift's start time(s) (morning, day), gap days before
  chosen subjects ("one free day before Maths"), subjects that sit together across classes (a
  combined paper), and the room capacity and invigilators available per sitting (from rooms and
  invigilation).
- **Output:** a preview of every class's date sheet, then "apply" fills `exam_date` and
  `start_time` on the exam subjects (the existing columns), audited. Hand changes stay possible
  afterwards on the setup page.
- **Conflict checks** (shown in the preview and on the setup page even for hand-made routines):
  a class with two papers in one sitting; a paper on an off day or holiday; more candidates in a
  sitting than seats in the rooms; fewer invigilators than rooms in a sitting; a group's subject
  (Science/Business) on the same sitting as a subject those students also take; a student with an
  optional (4th) subject clashing with a compulsory one.
- **API (new):** `POST /exams/:id/routine/preview` (rules in, draft and conflicts out, nothing
  saved), `POST /exams/:id/routine/apply` (the previewed draft, with its version), `GET
/exams/:id/routine/conflicts`.
- **Tables:** none (the rules are not kept; ET-6). The generator is a pure function in shared
  (unit tested: off days skipped, gaps, combined papers, impossible windows report why).
- **Tier B, size M.**
- **As built:** the shared names carry an "Exam" prefix (`draftExamRoutine`,
  `examRoutineConflicts`, `ExamRoutine*`), since the class routine already exports
  `routineConflicts`. A paper nobody sits yet (a group no student is in, an elective nobody chose)
  is kept apart as if a student sat it with the papers open to them (per group when it is common
  to all; one such student per elective others already sit, so chosen options of a pool are never
  tied together), so the draft stays right when students join or choose; the conflict checks
  report such clashes with 0 students. `TOO_MANY_CANDIDATES` also covers a paper whose students need more
  rooms than there are teachers. When free days leave papers out, the draft also tries the papers
  with free days first. The preview names the papers with marks it would move (`withMarks`).
  Windows over 120 days are refused (422 `WINDOW_TOO_LONG`); the exam's own dates are not capped
  when they are set. Apply checks archived first, then the window, the version, completeness and
  marks. Preview is allowed on an archived exam (read only; the card is hidden there). The confirm
  before replacing dated papers is inline in the sheet, not a separate dialog. ET-6's "the next
  exam starts from the last exam's date sheet pattern": below.
- **ET-6 as built (queue of 20 Dec 2026, Tier B, size S, no table, no migration):** the routine
  sheet starts from the last exam's date sheet; the rules form stays one tap away.
  - **Source:** by default the institute's most recent other exam (archived ones count, any year)
    whose last dated paper is before this exam's first day; "most recent" is the latest last dated
    paper. The picker lists up to 20 exams with dated papers, newest first, the default first.
    Only exams that date at least one of this exam's papers are listed (a class 10 test exam is no
    pattern for classes 6 to 9). An exam whose dated papers span more than 120 days (a mistyped
    year) is not listed and is refused (422 `PATTERN_TOO_LONG`). None: the sheet is today's form.
  - **Matching and placing:** a paper matches the source's dated paper of the same class level,
    subject and group; the rest are `NOT_IN_PATTERN`. Each source day holding a matched paper gets
    an offset: its index among the source's counted days from the first such day (review of #181:
    not from the source's first paper day, so another class's earlier papers leave no empty days),
    where a counted day is an exam day by today's calendar (off days and holidays skipped) or a day
    a source paper sat on (a holiday added since never merges two days). A matched paper goes to
    the new window's exam day of that offset at the source paper's time (a source paper with no
    time takes the source's most used time, 10:00 when none); past the last exam day it is
    `WINDOW_FULL`, and a window with no exam day is `NO_EXAM_DAYS`, as the generator says. Pure:
    `examRoutineFromPattern` in shared.
  - **Preview and conflicts:** `examRoutineConflicts` runs on the draft plus the saved date of each
    `NOT_IN_PATTERN` paper (what apply leaves), so "no date yet" counts what stays undated.
  - **API** (OWNER/ADMIN, EXAMS): `GET /exams/:id/routine/pattern-sources` (`defaultId`, the list:
    name, year, first and last dated day, dated papers, this exam's papers it dates, its start
    times), `POST …/routine/pattern/preview` and `…/pattern/apply` (`{ sourceExamId[, version] }`).
    A missing, malformed or other institute's source: 404 `SOURCE_NOT_FOUND`; this exam: 422
    `SAME_EXAM`; a source with no dated papers: 422 `NO_PATTERN`. Apply reuses the generator's
    lock, version and write: archived 409, window 422, version 409 `PREVIEW_CHANGED` (the version
    also covers the source's dates and calendar), `WINDOW_FULL`/`NO_EXAM_DAYS` 422
    `ROUTINE_INCOMPLETE`, marks 409 `MARKS_EXIST`. `NOT_IN_PATTERN` papers keep their date and
    time. Audit rows say `source: 'routine-pattern'` and the `sourceExamId`.
  - **Web:** "শুরু করুন" (start from): the last exam's date sheet (named, "বদলান" opens the
    picker) or rules; the last exam is chosen when there is a default. The rules form starts from
    the chosen source's start times (the three most used, earliest first). The list loads when the
    sheet opens; a failed load offers a retry and the rules still work. Preview, conflicts, the
    inline confirm and apply are the generator's.
  - **Tests:** shared unit, API e2e (`exam-routine-pattern.e2e-spec.ts`), one Playwright step.

## 5. Class timetable generator (optional)

The class routine (docs/plans/class-routine.md) is made by hand and checked for clashes; that
plan left automatic generation out. A generator would take each class's weekly periods per
subject, each teacher's subjects and unavailable periods, and fill a draft routine version with
no teacher in two places, no more than N periods of one subject a day, and hard subjects early.
It is a search problem (constraint solving) that can take seconds for a large school, so it runs
as a queue job (rule 5) and shows the draft for editing. **Tier B, size L**, one new table
(`routine_generation_rules`). Default: not now (ET-7).

## Cost notes

- Question bank and papers: text in the database, small; pictures in the file store (a few KB to
  a few hundred KB each). No paid service.
- OMR: the reading runs on the phone, so no server compute and no paid OCR service. Kept pictures
  (ET-5) cost storage: about 300 KB a sheet, so a school of 1,000 students with 6 MCQ papers a term
  keeps about 2 GB a term until deleted. Printing is the institute's paper and toner.
- Routine generators: CPU on our server only for the class timetable job (seconds per run).
- Pricing (ET-8): these tools are part of what institutes compare between products; the owner
  decides whether they sit in EXAMS or form an add-on.

## Decisions for the owner (decided 17 Dec 2026)

Every default below was approved on 17 Dec 2026.

- **ET-1. Sharing questions between institutes.** Default: never; each institute's bank is its
  own (a shared NCTB bank would need licensing and moderation).
- **ET-2. CQ shape.** Default: the NCTB four-part template (1-2-3-4) plus free-form parts for
  coaching centres and madrasas, chosen per question (no institute-type check, rule 2).
- **ET-3. OMR sheet.** Default: A4, up to 100 questions of 4 options, roll and student code
  bubbles, set code ক–ঘ.
- **ET-4. Paper approval.** Default: a paper is locked by OWNER/ADMIN before printing; teachers
  build and propose.
- **ET-5. Keeping scan pictures.** Default: not kept (answers only); an institute may turn on
  keeping them for 30 days for disputes.
- **ET-6. Saving routine rules.** Default: not saved; the next exam starts from the last exam's
  date sheet pattern instead.
- **ET-7. Class timetable generator.** Default: not now; build parts 1 to 4 first.
- **ET-8. Module and price.** Default: parts 1 to 4 in the EXAMS module at no extra price; OMR
  could later become a paid add-on if scanning volume matters.
- **Build order (default):** 4 (routine generator, smallest and used every term), 1 (bank and
  papers), 2 and 3 (OMR and item analysis).
