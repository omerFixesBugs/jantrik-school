# Exams and results

Module `EXAMS` (every route has `@RequireModule('EXAMS')`). API:
[`apps/api/src/exams`](../apps/api/src/exams). Pure rules:
[`packages/shared/src/exams.ts`](../packages/shared/src/exams.ts) and
[`exams-results.ts`](../packages/shared/src/exams-results.ts). Web:
[`apps/web/src/app/(app)/exams`](<../apps/web/src/app/(app)/exams>),
[`apps/web/src/components/exams`](../apps/web/src/components/exams) and
[`apps/web/src/lib/exams`](../apps/web/src/lib/exams). Tables and RLS: [database.md](database.md).
Choices that are still to be checked against a real marksheet:
[decisions-pending.md](decisions-pending.md) (#31–#38).

## Rules are data

Nothing Bangladesh-specific is an `if` in code. It lives in rows the institute can change:

- **Grading scheme** (`grading_schemes`, `grade_bands`; bands may have display names): the
  bands, the default result mode of new graded exams, the percentage rounding
  (`rounding_mode`: NONE, ROUND_HALF_UP, CEIL), and the GPA rules: `gpa_max` (5.00),
  `optional_bonus_above` (2.00; NULL means the 4th subject adds nothing), `gpa_decimals` (2),
  `gpa_rounding` (TRUNCATE by default, or ROUND_HALF_UP) and `compulsory_fail_zero` (true). The
  band whose grade point is 0 is the fail band. Bands are read-only in this release.
- **Subject parts** (`subject_components`): key (`CQ`, `MCQ`, `PRACTICAL`, `P1_CQ`…), kind (`CQ`,
  `MCQ`, `PRACTICAL`, `WRITTEN`, `ORAL`, `OTHER`), full marks and pass marks.
- **Pass rule** per subject (`subjects.pass_rule`):
  - `PER_COMPONENT`: every part reaches its own pass mark.
  - `COMBINED`: parts of the same kind are added across papers and checked against that kind's
    combined pass mark (`subject_pass_groups`): P1_CQ + P2_CQ against the CQ mark, P1_MCQ +
    P2_MCQ against the MCQ mark. A kind without a group is not checked. The API refuses a kind
    with no group, and a combined pass mark above that kind's summed full marks.
  - Under either rule, being absent in any part fails the subject.
- **Templates:** the NCTB 6–10 template carries default parts, pass rules and combined marks;
  new institutes get them at provisioning, existing ones with **Fill in NCTB defaults** (fills only
  subjects that have no parts). The defaults table is in decisions-pending #38. The Aliya
  template ([aliya.md](aliya.md)) reuses them for Dakhil 6–10 with NCTB's scheme `BD_GPA_5`, its
  Islamic subjects CQ 70 + MCQ 30, and Arabic 1st and 2nd paper passed together like English (66
  of 200); Ibtedayi and Alim have no default parts (to verify against a real Dakhil/Alim marksheet).
- **A subject without parts** (NCTB classes 1–5, coaching, Ibtedayi and Alim have no defaults) has
  full marks 0 and is never graded: it is incomplete. An exam opens without parts (the office sets
  them afterwards), but its sheets cannot be saved or submitted and results cannot be published
  until they are set (422 `SUBJECT_WITHOUT_MARKS`, below; decisions-pending → "Exams: a subject
  without marks parts").

## Exams

An exam belongs to one academic year: kind (half-yearly, annual, pre-test, test, class test,
model test, other), a date range inside the year, a result mode (`GPA` or `MARKS`) and its merit
order. It covers some classes (`exam_classes`), each with its subjects (`exam_subjects`), which
copy the subject's parts, pass rule and elective flag when chosen. The copy is the exam's own:
changing the subject later never changes an exam that has marks.

- **States:** `SETUP` → `OPEN` (the roster is taken, marks can be entered) → `ARCHIVED` (nothing
  changes; published results stay). An archived exam can be reopened. Only a `SETUP` exam can be
  deleted.
- **Parts are fixed once marks exist** (409 `MARKS_EXIST`); a DB trigger also refuses lowering a
  part's full marks under a saved mark.
- **Roster** (`exam_candidates`): opening the exam takes every enrolled student of the covered
  classes, with their section, group and roll. **Sync** (preview, then apply) adds newcomers,
  withdraws leavers (their marks are kept but left out of results) and follows section changes.
  Exams never use `currentSection`, so last year's annual can be published in January.
- **4th subject:** subjects with `is_optional` form the class's elective pool. Per student and year
  (`student_subject_choices`) the admin records which pool subjects they take and which one is the
  4th (at most one `OPTIONAL`). A pool subject without a choice is not taken. The publish check
  warns about students with no choice.

## Who enters marks

- **Subject teachers** (`section_subject_teachers`): per section and subject, up to five people
  with an active TEACHER, ADMIN or OWNER membership. A teacher enters marks only for their own
  subject and section (403 `NOT_ASSIGNED`); being the class teacher is not enough. The setup
  screen can give every subject of a section to its class teacher in one step.
- **OWNER/ADMIN** can open and correct any sheet.
- **Printing:** every teacher of a section (`section_teachers`) can print its tabulation and report
  cards; only its class teacher (or OWNER/ADMIN) writes remarks. Subject-only teachers get neither.
  The web shows the results screens to OWNER/ADMIN in this release.

## Mark sheets

One sheet per exam subject and section (`exam_mark_sheets`), created on the first save.

- **Marks are integer hundredths** (`exam_marks.score_h`, like paisa); at most two decimals.
  `parseMarks()` accepts Bangla or ASCII digits; `a`, `ab` or `অ` means absent; empty means not
  entered. Absent counts 0 and fails the subject; all parts absent shows the subject as absent.
- **States:** `DRAFT` → `SUBMITTED` → `LOCKED`.
  - The teacher can fix and resubmit until the sheet is locked; editing a submitted sheet puts it
    back to draft. A sheet with blanks cannot be submitted (422 `INCOMPLETE` with the count). A
    sheet whose subject has no parts cannot be saved or submitted at all (422
    `SUBJECT_WITHOUT_MARKS`), even with no students yet, so it is never locked empty; the screen
    says so and keeps Submit off.
  - OWNER/ADMIN return a sheet with a note (back to draft), lock it, lock all submitted sheets of
    a class, or unlock it with a reason.
  - After lock only OWNER/ADMIN change marks, through **corrections** with a reason.
  - A published class freezes its sheets: unlock refuses while results are published.
- **Saves are whole sheets and idempotent**, like an attendance register: `submissionId` (a retry
  of the last one is answered from the saved state, `replayed: true`, no audit row), `baseVersion`
  (stale → 409 `VERSION_CONFLICT` with the current sheet) and the roster (changed → 409
  `ROSTER_CHANGED`). A submit is a new request with its own `submissionId`.
- **Audit:** every save, submit, return, lock, unlock and correction writes one audit row with
  only the changed cells (old → new); corrections also store the reason and the published
  version. `GET /exams/sheets/:id/history` shows them.
- **Marks are never deleted** (no DELETE grant); only `score_h`, `absent` and who/when can change.

### Phone-first entry and drafts

The sheet screen ([mark-entry.tsx](../apps/web/src/components/exams/mark-entry.tsx)) lists the
students with one large field per part; on a narrow screen one part at a time (a segmented
control), on a wide one every part. Enter moves down the column, then to the next part. A live
preview shows each student's total and grade. Drafts follow the attendance register
([attendance.md](attendance.md)):

- every change is written to the phone at once (`localStorage`
  `jantrik.marks:<user>:<tenant>:<examSubjectId>:<sectionId>`, ids, roll and names only) with a new
  `submissionId`, and saved to the server 3 s after typing stops, on blur and when the tab is
  hidden;
- a failed save retries with backoff; the pill shows "kept on this phone" or the retry countdown;
- a conflict offers keep mine or keep theirs. It is resolved silently only when the server holds
  exactly what one of this phone's unanswered saves carried (the draft remembers the last five);
  marks saved meanwhile by someone else, or by the same teacher on another device, are never
  overwritten unasked;
- a draft left on the phone is used only while the sheet can be entered (not when locked or
  archived). If the sheet moved on since, it is dropped when it holds nothing new, resumed when the
  server holds one of its own unanswered saves, and otherwise shown as a conflict;
- marks typed while a save is on its way are kept whatever its answer; when the roster changed the
  sheet is reloaded, so a student who moved in keeps the marks already entered for them;
- "Send now" retries at once;
- Submit is never disabled by a save in flight: a submit tapped during a save is sent right after
  it, kept across a retry and on the phone (leaving the page before the save answers still
  submits next time); each submit has its own `submissionId`;
- the connection screen counts marks drafts next to attendance drafts.

### Marks from Excel (workload item 10, 13 Dec 2026)

**এক্সেল থেকে নম্বর** on an editable sheet (the teacher's, or the office's while it is open):

1. **Download the blank sheet:** this section's roll, name and a column per part with its full
   marks ("সৃজনশীল (70)"), with what is typed so far.
2. Fill it in Excel (`অ`, `a` or `ab` for absent), then **choose the filled file**. It is read on
   the device (`read-excel-file`, loaded only then); nothing is sent.
3. **The preview** checks every cell with the rules of typing (`parseMarks`: not a number, over
   the full marks, more than two decimals) and says what it found:
   - the students matched (by roll, else by name);
   - the cells that change, and how many replace marks already typed;
   - the parts with no column, the rows that match nobody, and a student named twice.
4. **Fill** is refused while a cell is wrong: fix the file and choose it again. Fill puts the marks
   in the draft at once (`MarkSheetController.setValues`): one autosave, then submit as usual.
   No API change.

The panel is not in the sheet's first load. It loads when the sheet is idle, or when a pointer or
focus reaches the button (`lib/on-demand.ts`). If it cannot load, a note with "Try again" shows,
and the sheet keeps working. The office's actions on the sheet (return, lock, correct, history)
load the same way, only for OWNER/ADMIN, together with the sheet view they read.

## Results

- **Subject result** (`subjectResult`): any absent part → F; under `PER_COMPONENT` any part under
  its pass mark → F; under `COMBINED` any kind's sum under its combined mark → F; otherwise the band
  of the total percentage. Pass checks compare the raw marks (22.5 of 70 against 23 fails). A
  subject without parts (full marks 0) is `INCOMPLETE`, like a blank part: no letter, no point, not
  passed, so the student has no GPA, pass or division and no place (before 30 Nov 2026 every band
  matched 0 of 0 and it showed A+; `gradeForMarks` now refuses full marks 0).
- **GPA mode** (`studentResult`): with `compulsory_fail_zero`, any compulsory F gives GPA 0 (F).
  Otherwise GPA = (Σ compulsory points + max(0, 4th-subject point − `optional_bonus_above`)) ÷
  number of compulsory subjects, capped at `gpa_max`, then cut to `gpa_decimals` with
  `gpa_rounding`, all in integers. A failed 4th subject adds nothing and never fails the student.
  The letter comes from the shown GPA. The GPA without the 4th subject and the total including it
  are kept too.
- **Percentages** (the total and each result) are cut to two decimals, never rounded up: 399.98
  of 500 shows 79.99% (decision MP-32).
- **MARKS mode** (coaching model tests): total, full marks and percentage; no GPA or letter. A
  subject passes when every part with a pass mark is passed.
- **DIVISION mode** (Befaq-style, madrasa pack 1a; [madrasa.md](madrasa.md)): every subject is
  graded by the scheme's bands as in GPA mode, but there is no GPA and no 4th subject (every
  subject counts the same). The student's division is the band of the **percentage of the total**;
  any failed or absent subject gives the fail band (the band with grade point 0, Rasib) whatever
  the average, and an incomplete student has none. A band may carry display names (`name_bn`,
  `name_en`, `name_ar` on `grade_bands`): screens, the CSV, report cards and the SMS show the
  name in the language (মুমতায / Mumtaz), else the letter. Merit: passed first, then total marks,
  then roll (GPA keys are ignored). The QAWMI template's bands and the fail rule are defaults to
  verify against a real Befaq marksheet (decisions MP-5 to MP-10).
- **The mode a new exam gets:** the exam form gives half-yearly, annual, test and other exams the
  default scheme's `default_result_mode` (GPA or DIVISION; editable under Exams → Setup →
  Grading), and class and model tests MARKS. The exam stores its own mode.
- **Merit** (`meritPositions`): the exam's `merit_order` keys (`GPA`, `GPA_WITHOUT_OPTIONAL`,
  `TOTAL_MARKS`, `PERCENT`, `FEWER_FAILED_SUBJECTS`, `SUBJECT:<id>`, `ROLL`); GPA keys are ignored in
  MARKS mode. Default: passed first, then GPA (or total), then total, then the lower roll. Students
  tied on every key share the place (1, 2, 2, 4). Failed students are ranked after the passed ones
  or left unranked (`failed_ranking`). Places are given in the class and in the section.
- **Attendance on the report card:** the present % over the exam's window (`attendance_from/to`,
  prefilled from the day after the previous GPA exam, or the year start, to this exam's end), by
  the attendance module's rule; left out when ATTENDANCE is off.

### Publish

- **The publish check** (`GET …/publish-check`) lists blockers (sheets not locked, students with
  missing marks, `subjectsWithoutMarks`: subjects someone sits that have no parts) and warnings
  (roster drift, missing 4th-subject choices). The results screen names the part-less subjects
  and keeps Publish off.
- **Publish** (`POST …/publish` with `baseVersion`) refuses a class with a part-less subject that
  someone sits first (422 `SUBJECT_WITHOUT_MARKS`, with `subjects`), then needs every non-empty
  sheet locked and every student complete (409 `NOT_READY`). A subject nobody sits does not block. It
  computes the class in one pass and stores a **snapshot** (`exam_results`, one row per student,
  with the grading used in `exam_classes.grading_snapshot`), bumping `published_version`. Five
  concurrent publishes give one version (the exam class is locked FOR UPDATE; a stale `baseVersion`
  gets 409 `PUBLISH_CHANGED`). 600 students publish well inside the 15 s transaction.
- **Guardians, report cards and SMS read the snapshot**, so places never move silently (nor did the
  part-less fix of 30 Nov 2026 change a snapshot published before it: such a class shows the
  blocker until its parts are set, marks entered and it is republished). A
  correction or remark after publishing shows the class as "changed since publish" (computed:
  a sheet's `updatedAt` or a remark's time after `published_at`); republishing shows it.
- **Unpublish** needs a reason; guardians stop seeing the results.
- Before publishing, the tabulation is computed live and marked "preview".

### Lock order

Every marks write takes, in this order: the `exams` row FOR SHARE (setup changes and archive take
it FOR UPDATE), then the `exam_classes` row FOR SHARE (publish and unpublish take it FOR UPDATE),
then the sheet FOR UPDATE. Remarks take the exam (and require it OPEN) and the exam class FOR
SHARE. OMR confirms and re-scores take the exam FOR SHARE, then all the part's key rows in set
order (a confirm FOR SHARE, a re-score FOR UPDATE), then this order; an OMR key change takes the
exam, then (a fill from the paper) the paper's row FOR SHARE, a per-part advisory lock, all the
part's key rows FOR UPDATE in set order, then the sheets with that key's marks FOR SHARE (docs
below → OMR sheets). Several sheets are always taken in their ids' order: the office's lock of a
class's sheets (FOR UPDATE), an OMR key change (FOR SHARE) and a re-score (one section's save
after another, FOR UPDATE; a section whose sheet the save makes comes last). See `lockForMarks`
in [mark-sheet.service.ts](../apps/api/src/exams/marks/mark-sheet.service.ts).

### Published results for documents (sprint 1 P9b)

`ExamDocumentsReader` (`apps/api/src/exams/exam-documents-reader.ts`, exported by `ExamsModule`).
The documents module reads exams only through it:

- `publishedExamsOf(studentId, academicYearId)` lists the exams of a year in which the student has
  a result of a class published now, at that class's current published version, in date order (the
  TC wizard's "last exam").
- `lockPublishedClass(examId, examClassId)` takes the exam FOR SHARE, then the exam class FOR
  SHARE, to the end of the request's transaction (the lock order below: publish and unpublish wait
  for an issue of marksheets, and the issue waits for a publish), and refuses a class that is not
  published (422 `NOT_PUBLISHED`). `publishedCards(examClassId, sectionId?)` then reads the
  class's (or a section's) report cards at its current published version (sprint 1 P9b, issued
  marksheets: [documents.md](documents.md) → Marksheets).
- `publications(examClassIds)` gives each class's `isPublished` and `published_version` now: the
  register shows an issued marksheet as "changed since issue" when its class was republished or
  unpublished since (P9-O).

## Marks progress and the results summary (workload item c)

- **Progress tab** (OWNER, ADMIN): every sheet of the exam with its stage (not started, draft with
  x of y entered, submitted, locked), grouped by teacher or class, filtered by stage, with a CSV.
  It reads `GET /exams/:id/sheets`; no endpoint of its own.
- **Summary tab:** `GET /exams/:id/results-summary?examClassId=&sectionId=` (OWNER, ADMIN,
  TEACHER). Per class: counts per section and in total (candidates, absent from every subject,
  incomplete, passed, failed, pass rate of those who passed or failed), per subject the same plus
  the grade spread (grade modes only), and the fail list (each failing student's failed subjects,
  or "failed on total"; students absent from every subject are counted, not listed: the
  tabulation shows them). It runs the tabulation's own computation, so it matches the tabulation;
  before publish it is marked provisional, and "changed" when a published class has newer marks.
  A teacher must send `sectionId` of a section they are class teacher of (403 otherwise) and sees
  only it; OWNER/ADMIN may omit it.

## Printouts (browser print / Save as PDF)

- **Tabulation sheet** (`/exams/[id]/tabulation?class=&section=`): one row per student, every
  subject's marks and grade, total, %, GPA, place; A4 landscape with the header repeated. CSV with
  a BOM, ASCII digits and formula-safe cells; no phones or parents.
- **Report cards** (`/exams/[id]/report-cards?section=|student=`): Bangla first, A4 portrait, one per
  page (the named page `exam-a4` in `globals.css`). With the institute's default MARKSHEET
  template (sprint 1 P9b, S29) its header, footer and watermark frame the card on an exact A4 page
  (`doc-a4-p`), for the office, teachers and guardians alike; the head's signature and the seal
  print only for OWNER/ADMIN (F1). OWNER/ADMIN issue a published class's (or section's)
  marksheets, with a serial and a QR, from the results tab, with module EXAMS alone (the owner's
  decision of 28 Dec 2026): with no design saved, the first issue saves the standard one
  ([documents.md](documents.md) → Marksheets). Institute, exam, student, ID, class, section,
  roll, group, photo; parents' names only where decision #19 allows (and to the guardian of their
  own child); each subject's parts, total, class highest, letter and point; total, GPA with and
  without the 4th subject, places, attendance, remarks, the grading key and signature lines. On a
  phone the parts go under the subject name.
- **Admit cards** (`/exams/[id]/admit-cards?section=`): two per A4 sheet through the institute's
  ADMIT_CARD template, else the preset that reproduces the old card (sprint 1 P9b): student, room and
  seat, the student's own routine; never registered ([documents.md](documents.md) → Admit cards).
- **Seat plan** (`/exams/[id]/seats`): rooms (`exam_rooms`, rows × columns, at most 500 seats) are
  institute-wide; seating alternates classes column by column over the chosen rooms (409
  `CAPACITY_SHORT` with the shortfall); printed per room.
- **Blank marks sheet** (`/exams/[id]/sheet/blank?subject=&section=`, linked from the
  sheet screen): the section's roster from the sheet endpoint (roll, name, ID), one empty column
  per part with its full marks, an empty total (when there is more than one part), the absent
  key and signature lines (examiner, checked by, date), on A4 portrait, for writing marks by hand
  before typing them in. Anyone who can open the sheet can print it; it reads nothing new and
  writes nothing. A subject with no parts yet shows the same notice as marks entry.

## Board registration (build program item 7)

Registering candidates for a board's central exam (Befaq and other Qawmi boards, or any board) is
the third tab, **বোর্ড নিবন্ধন** (`/exams/boards`, OWNER and ADMIN, gated by EXAMS): the boards with
the institute's Ilhaq number, their marhalas, exam years (Hijri with Gregorian), each list's markaz
and the board's fees (information only, never dues), the candidates with the form's own copy of
their names in Bangla, English and Arabic, and the printed forms (A4 portrait, one per candidate)
and candidate list with the fee total (A4 landscape). Plan and tables:
[plans/board-registration.md](plans/board-registration.md); decisions BR-1…BR-25 in
[decisions-pending.md](decisions-pending.md). Every layout is a default **(verify against a real
Befaq form)**.

## Guardians

`GET /me/children/:id/results` (published only, newest first) and
`GET /me/children/:id/results/:examClassId` (the report card). Someone else's child, or results
that are not published, → 404. The dashboard's child card shows the latest result; the card page
prints on one A4 page.

## Result SMS

A manual action after publishing, never automatic.

- `POST …/sms/preview`: students, without a phone, already sent for this version, to send,
  segments, cost, today's cap left and how many would be skipped.
- `POST …/sms` with `expectedRecipients` (409 `PREVIEW_CHANGED` if the preview moved) → 202 with a
  run id; `GET /exams/result-sms/:runId` shows the counts.
- The job (queue `exams`, `send-result-sms`) queues one SMS per student to the primary guardian
  through `TenantSmsService.queue` in chunks of 25, with dedupe
  `exam-result:<examClassId>:v<version>:<studentId>`.
- **Over the daily cap a result SMS is skipped, not held** (`overCap: 'SKIP'`): a held message's
  dedupe key could never be sent again. Skipped students can be sent another day.
- The relevance check cancels a queued SMS if the class was unpublished or republished meanwhile.
- The text is fixed Bangla (`resultSmsText`): GPA and letter, or marks and %, or the division's
  Bangla name with the marks and % (without the "প্রাপ্ত নম্বর" label, so the longest name,
  জায়্যিদ জিদ্দান, stays within two SMS parts), and the class place.

## Assessment schemes (flexible assessment, FA1 of [the plan](plans/flexible-assessment.md))

A scheme makes a subject's final mark from small assessments (class tests, homework, classwork…)
and the term exams, by weights. **FA1 stores schemes and who uses them; no result uses one yet**
(publishing with a scheme is FA3). Until then, and for every class without a scheme, the result is
exactly today's.

- **The calculation** (`packages/shared/src/assessment.ts`, pure): 1–4 terms whose weights add up
  to 100; per term, components with full marks, instances planned, an aggregation (average, best N,
  sum, latest), a weight out of the term's total and an absent rule (0, left out, or left out until
  a make-up). Aggregates are cut once; the final mark is the exact weighted sum, cut once (FA-7), so
  p% everywhere is exactly p% of the subject's full marks. The report card's lines are spread so
  they add up to the final mark.
- **Golden results:** `packages/shared/src/__golden__/` holds today's results for five fixed classes
  (GPA, a GPA variant, a custom merit order, division, marks). Any change to result calculation
  shows there as a diff; never regenerate them to pass a test without the owner's decision.
- **Presets** (to verify against real samples): NCTB standard (the exam at 100: today's result),
  class tests 20 + exam 80 (one term, or half-yearly 40 + annual 60), continuous 30 + exam 70,
  Befaq, coaching weekly tests (best 8 of 10). An institute copies one and may edit its copy.
- **The API** (OWNER/ADMIN, module EXAMS; every write audited as `assessment_scheme` or
  `assessment_scheme_assignment`, kept 7 years with marks):
  - `GET/POST /assessment/schemes` (a preset by `presetKey`, or names and content; content the
    calculation cannot use is refused with its reason, e.g. `TERM_WEIGHTS`);
  - `PATCH /assessment/schemes/:id` names the `version` it edits (409 `STALE` otherwise); a save
    that changes something raises it, one that changes nothing keeps it. `retired: true` keeps the
    scheme where it is used and offers it to no new class. A class assigned at the same moment as
    the retiring keeps it (the two writes touch different rows): retiring stops new choices, it
    does not undo one being made;
  - `DELETE /assessment/schemes/:id` only when no class uses it (409 `IN_USE`); a second delete
    or an edit in between gets 409 `STALE`;
  - `GET /assessment/assignments?academicYearId=`, `PUT /assessment/assignments` (a class level's
    default with `subjectId: null`, or one of its subjects', which wins; `schemeId: null` removes).
    A scheme goes only to an active class level or subject; removing one works after it is
    deactivated. Names refuse control and bidi characters. Deleting an unused year, class level or subject takes its
    assignments with it (no audit row of their own; setup deletes only what nothing uses).
- **The screen** (Exams → Setup → Assessment, `components/exams/assessment-tab.tsx`): copy a
  preset (the editor opens on the copy), edit names, terms and parts (the save waits while
  `assessmentSchemeProblems` finds anything, listed in words), retire, restore or delete an unused
  one; then per year each active class's default and, folded under it, its subjects' own. An exam
  part shows no full marks or instances (its subject total counts once). Playwright:
  `e2e/assessment.spec.ts`.

### Entering the small assessments (FA2)

- **Tables:** `assessments` (one column: a section's subject, the scheme in use when it was made,
  the term's and part's keys, title, date, full marks 1–1000, a version and the last submission
  id) and `assessment_marks` (hundredths, absent, a make-up mark only for an absence). RLS as every
  tenant table; marks are never deleted (no DELETE grant; only score, absent and make-up change),
  and a column is deleted only while it has no mark rows.
- **Who:** OWNER and ADMIN anywhere; a teacher only for a subject they teach in that section
  (`section_subject_teachers`, 403 `NOT_ASSIGNED`).
- **The API** (module EXAMS):
  - `GET /assessment/mine`: the section's subjects the caller enters, this year, where a scheme is
    in use (a teacher their own, OWNER and ADMIN every active one), with the columns made so far.
  - `GET /assessment/grid?sectionId=&subjectId=`: the scheme in use (the subject's own this year,
    else the class's), the columns, the section's students who take the subject (group and
    elective choices, as an exam sheet), and the entered marks.
  - `POST /assessment/instances`: only for a part entered by hand (422 `NOT_ENTERED` for an exam,
    the lesson evaluation or Hifz), dated within the year (422 `OUTSIDE_YEAR`), with a scheme in
    use (409 `NO_SCHEME`).
  - `PATCH /assessment/instances/:id` (title, date, full marks; never below a mark given) and
    `DELETE` (409 `HAS_MARKS` once a mark was saved).
  - `PUT /assessment/instances/:id/marks`: the whole column, as an exam sheet: every student once
    (409 `ROSTER_CHANGED`), typed values (Bangla digits, `a`/`অ` absent, blank), `baseVersion`
    (409 `VERSION_CONFLICT` with the column as it is) and `submissionId` (a retry is answered with
    the saved state). A make-up mark only with an absence under the `MAKE_UP` rule
    (422 `NOT_MAKE_UP`). Audited as `assessment`, each changed mark old → new.
- **A scheme keeps what its assessments use:** an edit cannot drop or re-kind a part they use
  (409 `KEYS_IN_USE`); a class's or subject's assignment cannot move a subject off the scheme its
  columns were made under (409 `ASSESSMENTS_EXIST`; FA3 adds a recalculation preview); a scheme
  with columns is never deleted (409 `IN_USE`), only retired; a part keeps its `MAKE_UP` rule
  while make-up marks are stored. Setup counts columns as use of a section or subject.
- **Lock order** (as exam sheets): a scheme edit takes the scheme FOR NO KEY UPDATE, a delete FOR
  UPDATE; a new
  column takes its class FOR SHARE, then the scheme FOR SHARE, and checks the part in the spec read
  under them; an assignment change takes the class FOR NO KEY UPDATE; a marks save takes the column
  FOR UPDATE and the scheme FOR SHARE.
- **Leavers:** a student who left during the year stays on the grid with their marks (`leftOn`), as
  attendance keeps leavers for the days before they left. A column held after their last day takes
  no new mark for them (422 `LEFT_BEFORE`; one saved before the leaving was recorded stays and can
  be cleared), and a column's date never moves past the last day of a student with a mark there.
- **The screens** (FA2b, Exams › Class tests, `/exams/assessments`): the teacher's subjects (only
  where the scheme has a part entered by hand); a subject's parts entered by hand, each with its
  columns (new, edit, delete), and one table of every mark with each student's aggregate of each
  part so far (by the scheme's rule); a column's marks a student a line on a phone, as a mark
  sheet: kept on the phone at every keystroke (`jantrik.assessment:` drafts, counted on the "can't
  reach the server" screen), saved whole 3 s after typing stops, retried when offline (never sent
  before the grid has loaded), a conflict settled silently only when the server holds exactly what
  this phone sent and this user saved it last (`updatedById`), else the teacher chooses. Under
  `MAKE_UP` an absent student gets a make-up field; a student who left before the column's day is
  shown as left: a mark kept from before can only be cleared, or put back as saved after a
  change ("restore").

### Publishing with a scheme (FA3a, [detail plan](plans/fa3-publish-with-scheme.md))

- **The term:** the office sets which term of the class's schemes an exam is (exam setup, under
  the class; `PUT /exams/:id/classes/:examClassId/assessment-term` stores it in
  `exam_classes.assessment_term_key`). One exam per term in a year and class (409 `TERM_TAKEN`);
  not changed while published (409 `PUBLISHED`). No term: the class is graded exactly as before
  (the golden files and every earlier result are untouched).
- **The final mark:** each subject with a scheme that year (its own, else the class's) is graded
  by `schemeSubjectResult` over the scheme's terms up to and including the exam's, their weights
  scaled to their sum: the half-yearly's result is its term alone; the annual's counts both.
  Parts entered by hand count their columns (the student's section's, plus any other they have a
  mark in, a make-up still due there left out); this exam's own part is its subject total (the parts' sum, as today); an earlier
  term's exam part is that exam's **published** total (`scheme.exam` in its snapshot, else its
  obtained marks: never its own scheme mark). The final mark is graded as today; the exam's parts
  still fail the subject by their own pass rule (FA-6). Other subjects: as before.
- **The calculation lives in the assessment module** (`AssessmentResultsService`: compute, record
  and release the uses, the column check); the exams module passes its subjects, students and
  totals and reads an earlier exam from its own tables. Two passes of `computeClassResults`:
  the first gives the exam totals, the second grades with the scheme's finals.
- **Blockers** (`PublishCheck.blockers.scheme`, each with its count): `NO_ASSESSMENTS` (a part
  entered by hand with no column in a section that sits the subject: this term's, and an earlier
  term's without an exam; one with an exam was checked at that exam's publish), `MAKE_UP_PENDING`, `TERM_NOT_PUBLISHED` (an earlier term's
  exam), `FEED_NOT_READY` (a feed that cannot count yet: see FA4 below).
- **Warnings** (`PublishCheck.warnings.scheme`, shown, never blocking): `NOTHING_COUNTED`
  (students with a part where nothing counted, which adds 0: absent from every class test left
  out, or missing from an earlier exam), `NOT_ENTERED` (cells left blank, never counted),
  `TERM_NOT_IN_SCHEME` (that subject is graded from this exam alone, as before),
  `EXAM_NOT_COUNTED` (the term has no exam part: this exam's marks only pass or fail the subject).
  The preview grades with what is there.
- **The snapshot:** each subject graded by a scheme carries `scheme` (scheme id and version, this
  exam's own total, the earlier exams counted with their published versions, the terms and parts with their aggregates, lines and shares); the class's
  `grading_snapshot.assessment` keeps the schemes as they were. Reports, cards, SMS and guardians
  read the snapshot only, so a published result never changes (`exams-assessment.e2e-spec.ts`
  changes every input behind the API and compares the stored rows).
- **Locks:** publishing records `assessment_scheme_uses` (scheme, exam class, the terms and
  subjects counted; the scheme `RESTRICT`), and a column those count takes no marks, edits,
  removal or new sibling (409 `PUBLISHED`) until the class is unpublished; the scheme cannot be
  deleted (409 `IN_USE`). Lock order at publish: exam FOR SHARE → exam class FOR UPDATE → the
  class level FOR NO KEY UPDATE (a new column holds it FOR SHARE, an assignment change FOR NO KEY
  UPDATE) → the class's assessment columns FOR SHARE (a column's save holds it FOR UPDATE).

### Teacher overrides (FA3b-1, [detail plan](plans/fa3b-overrides-preview.md))

- **What:** a subject teacher's copy of their subject's scheme for one section and year, the
  numbers only (term weights; a part's weight, full marks, instances, aggregation, best N). The
  terms, parts, kinds and absent rules stay the scheme's (`overrideFits`; 409 `PARTS_CHANGED`), and
  the names too (`overrideContent`). The copy is a scheme of its own (`assessment_schemes`, linked
  by `assessment_scheme_overrides`, one per section and subject a year), never listed, opened,
  edited or assigned by the office's scheme routes; the scheme it copies is `IN_USE`.
- **Routes:** `GET /assessment/overrides/section?sectionId&subjectId` (the scheme and any
  override), `POST /assessment/overrides`, `PATCH /assessment/overrides/:id` (proposed again),
  `DELETE /assessment/overrides/:id?version` (with its copy; 409 `IN_USE` while a published result
  used it): the subject's teachers of that section, or OWNER/ADMIN. `GET
/assessment/overrides?academicYearId` and `POST /assessment/overrides/:id/decision` (`approve`,
  a `note` required to reject): OWNER/ADMIN. Versioned (409 `STALE`), audited
  (`assessment_scheme_override`).
- **At publish:** a section's override counts once `APPROVED` and while it fits the subject's
  scheme (the same scheme, the same terms and parts). Otherwise the subject's scheme grades the
  section, and the check blocks the publish: `OVERRIDE_PROPOSED`, `OVERRIDE_OUT_OF_DATE` (each per
  section, with its students). The student's `scheme` carries the copy's id and version, the
  class's `grading_snapshot.assessment` the copy's content, and the uses both the copy and the
  scheme its columns are under (the columns lock as before). An approval of an override that no
  longer fits is refused (409 `OUT_OF_DATE`).
- **Locks:** every override change holds the class level FOR NO KEY UPDATE (as an assignment
  change), then the override FOR UPDATE.
- **Screens** (`components/exams/override-card.tsx`): on the class tests page (`AssessmentGrid`),
  **This section's scheme**: the subject's scheme as it is, or the section's numbers with their
  status, "out of date", the office's reason for a rejection and what differs from the scheme
  (`schemeChanges`, `lib/assessment/override-diff.ts`), then **Change the numbers** (the office's
  scheme editor, numbers only: `ComponentFields numbersOnly`; an out-of-date copy starts again
  from the scheme as it is now; nothing to send until a number differs from the scheme and from
  what is already waiting or approved) and **Withdraw** (not while a published result used it).
  Once approved and fitting, the page's parts (times planned, the table's aggregates) follow the
  section's numbers. A refusal that means someone changed it meanwhile (`STALE`, `EXISTS`,
  `PARTS_CHANGED`, `OUT_OF_DATE`, `NOT_PROPOSED`, `IN_USE`) reloads what is there now. In setup → assessment, **Teachers' numbers for a section**:
  this year's, waiting first, each with the class, section, subject, teacher and date, the
  teacher's note and the numbers that differ, then **Approve** (only while it fits), **Reject**
  (a reason the teacher sees) or **Withdraw**.

### The recalculation preview (FA3b-2, [detail plan](plans/fa3b-overrides-preview.md))

- **Route:** `POST /exams/:id/classes/:examClassId/scheme-preview` (OWNER/ADMIN, as the publish
  check), one of two changes, checked as the real step checks it, so the preview never shows what
  Approve or Save would refuse:
  - `{ overrideId }`: an override of this class and year (422 `OTHER_CLASS`) waiting for approval
    (409 `NOT_PROPOSED`) and still fitting the subject's scheme (409 `OUT_OF_DATE`, as a decision).
  - `{ schemeId, content }`: one of the office's schemes (never an override's copy: 404) that this
    class uses this year (422 `NOT_USED`), with content a save accepts (409 `KEYS_IN_USE`).

  Only an exam class with a term (422 `NO_TERM`) and not published (409 `PUBLISHED`: published
  results never change).

- **What it answers** (`SchemePreview`): the students whose result changes, each with the whole
  result and every subject that changes, before → after (complete, marks in hundredths, full
  marks, pass, letter, GPA); how many stay the same; and what the change brings that is not there
  now: publish blockers (`NO_ASSESSMENTS` for a new part, `OVERRIDE_OUT_OF_DATE`, …) and warnings
  (`TERM_NOT_IN_SCHEME`, `NOTHING_COUNTED`, …), as the publish check names them.
- **How:** the publish check's computation twice, as it is and with the change
  (`SchemeComputeInput.whatIf`: the override counted as approved, or the scheme's content
  replaced wherever the class uses it). Nothing is written, locked or audited, and a `whatIf` with
  `lock` (publishing) throws; without `whatIf` the computation is unchanged. The two reads are READ
  COMMITTED: a student or subject in only one (a change landing between them) is left out.

### The lesson evaluation feed (FA4a, [detail plan](plans/fa4-feeds.md))

A part of kind `LESSON_EVAL` takes its marks from the daily lesson evaluation
([lesson-evaluation.md](lesson-evaluation.md)), never typed in columns.

- **The points table** is in the part (`points`, e.g. good 3, average 2, weak 1): whole numbers 0
  to 10, the highest above 0, exactly the feed's marks. A feed is one planned instance, `AVERAGE`,
  with the absent rule `ZERO` or `EXCLUDED` (`FEED_COMPONENT`), and its term has an exam
  (`FEED_NEEDS_EXAM`). Any other part refuses a table (`FEED_POINTS`). A teacher's override is
  graded with the subject's scheme's current table, whatever its copy holds.
- **What counts:** the student's evaluations of the subject (every kitab, and those without one),
  each one instance out of the highest points; ABSENT by the absent rule; cleared rows never. The
  term's window runs from the day after the latest earlier term's exam ended (the academic year's
  first day for the first term) to this exam's last day; a mark dated after it counts for the next
  term. The earlier exam's last day is the one stored at its publish (`termEndsOn` in the
  snapshot), so a later date edit moves no window; exams published before FA4 use their live date.
- **Earlier terms count as published:** the earlier exam's stored breakdown (its aggregate, as one
  instance), like its exam total; a later edit of an old lesson mark changes no published card and
  no later term's line. Lesson marks are not locked at publish: the snapshot keeps what it counted.
  A mark saved after a publish but dated inside that published window counts in no term (an admin's
  late entry); the stale flag does not cover lesson marks.
- **`FEED_NOT_PUBLISHED`** (a blocker): a student has a line in the earlier term's published result
  but not this feed part (that term was published without a scheme, or before the part was added).
  Publish that term again first. A student with no line there (joined later) counts nothing, as for
  the exam.
- **Read through the service:** `LessonEvalService.marksFor` and `HifzService.lessonsFor` (read
  only); the assessment module never reads lesson or Hifz tables.
- **The Hifz feed (FA4-H, owner's choice of the proposed default on 14 Dec 2026, to verify with a
  Qawmi teacher):** a `HIFZ` part counts every Hifz lesson of the student in the term's window
  (sabaq, sabqi and amukhta, in any halaqa; each lesson one instance), by the scheme's table
  (default GOOD 3, FAIR 2, WEAK 1, REPEAT 0), averaged and scaled like the lesson feed. Voided
  lessons never count; mistakes, আটকা and lokma do not count. The window, the exam it needs,
  earlier terms as published and the rules of §1 are the lesson feed's. A Hifz lesson has no
  subject, so a Hifz part belongs only in the scheme of the Hifz subject itself: in a class
  default scheme it would add the Hifz average to every subject (the editor's hint says so).
- **`FEED_NOT_READY`** stays for the feed's module off (lesson evaluation, or Hifz), a part without
  a valid table (a scheme saved before FA4) and a feed in a term without an exam.
- **Screens (FA4b):** the scheme editor shows a lesson evaluation part's points, one per mark in
  the institute's own words, instead of full marks, instances and aggregation, and offers only
  `ZERO` and `EXCLUDED`. A Hifz part ("হিফজ রেজিস্টার", FA4-H) shows its four marks' points and
  says the defaults are to be verified with a Qawmi teacher. A teacher's override shows the table
  as text. The section's assessment page names each feed part as counted from the daily lesson
  evaluation or the Hifz register, with no columns.
- Tests: `assessment.test.ts` (the checks, days to instances, a published aggregate counted again
  exactly) and `exams-assessment-feeds.e2e-spec.ts` (the windows, publish, a later edit changing
  nothing, the modules off, a Hifz part with the Hifz module off and a part saved without a table
  blocking, and FA4-H: a Hifz part's lessons by quality, voided ones never, both terms' windows and
  the half-yearly's figure read back as published).
  The golden NCTB results are unchanged.

### How the marks were made (FA3c)

- **The report card** shows each subject graded by a scheme: its terms with their share of the
  final mark, each part with its aggregate (`got/out of`), its line and whether it counted, and
  the term's contribution. Staff cards carry it on a page of their own after the card (the card
  keeps to one A4); guardians see it folded (`<details>`) under the subjects. It reads
  `ReportCardSubject.scheme`, built from the snapshot alone (names from
  `grading_snapshot.assessment`, the keys if a name is missing); `null` for a subject graded as
  before. Issued marksheets keep today's content (`scheme` null): a large scheme's breakdown would
  pass the documents' size cap.
- **The CSV** (`GET /exams/:id/classes/:examClassId/scheme-breakdown/csv?sectionId&locale`, the
  tabulation's guards): one row a student, subject, term and part, by section name then roll
  (roll, section, id, name, subject, term, part, got, full marks, line, share, subject total; got
  and full marks in two number cells, since `10/20` opens in a spreadsheet as a date). Published
  classes only (409 `NOT_PUBLISHED`); the print page shows the button when
  `Tabulation.schemeBreakdown` is true.

## The routine generator (exam tools part 4, [plan](plans/exam-tools.md))

The routine (date sheet) is each paper's `exam_date` and `start_time` (admit cards, seats and
invigilation use them). The office can still type them one by one in the subject dialog; the
generator drafts them all from a few rules, or from the last exam's date sheet (below). The pure
logic is `draftExamRoutine`, `examRoutineFromPattern` and `examRoutineConflicts` in
`packages/shared/src/exam-routine.ts`; the API is
`apps/api/src/exams/routine/` (OWNER/ADMIN, module EXAMS); the screen is the "পরীক্ষার রুটিন" card on
the exam's setup tab (not on an archived exam).

- **What it reads:** the exam's window; the weekly off days and holidays
  (`AttendanceSettingsService`); each class's papers in subject order; who sits which papers (in
  setup the enrolled students and their subject choices, once open the roster), grouped into sets
  of students who sit exactly the same papers; the active exam rooms' seats; the teacher pool (ACTIVE
  TEACHER memberships). An exam day is a day in the window that is not an off day or holiday; a
  sitting is an exam day at one start time.
- **Rules (never saved, ET-6):** one to three start times (default 10:00); papers a day per student
  (1–3, default 1); free days before chosen papers (1–3: none of that paper's students sits anything
  on those days; an off day counts as free); combined papers (papers of different classes that sit
  together, placed as one). At most 200 free-day rules and 100 combined papers of up to 20 papers;
  a longer list is refused with 400 (the form says so before sending). The exam's window may be at most 120 days from its first day to its last
  (`EXAM_ROUTINE_MAX_WINDOW_DAYS`); longer (a mistyped year) is refused before anything is read,
  422 `WINDOW_TOO_LONG` (`maxDays`).
- **Papers nobody sits yet** (a group with no students, an elective nobody chose, a class with no
  students): the draft and the conflict checks assume, for each group open to the paper (every
  group of the class when it is common to all), a student who sits it with the common papers, the
  group's compulsory papers and the electives open to them that nobody sits yet either; and one
  more such student for each elective others already sit, with that elective alone. So a draft
  made before the choices are typed stays clash-free after (a half-typed pool, Biology chosen and
  Higher Maths not yet, keeps the two apart), while an option nobody takes never ties the chosen
  options of its pool together: in a choose-one religion pool with no Christian students, Islam,
  Hinduism and Buddhism still share a sitting; only Christianity is kept apart from each (and
  flagged, with no students, beside them in a routine typed by hand).
- **What "fits" means:** sitting by sitting, in time order, each class in turn places every unplaced
  paper (in subject order) that fits: none of its students already has a paper in that sitting or
  reached the day's limit, none sat anything on its free days, and, when the institute has rooms,
  the sitting's students fit in the seats and the rooms needed (fewest rooms, largest first) are
  no more than the teachers (skipped when there are none). Group and elective papers sit side by
  side because no student sits both. When subject order leaves a paper out, there are free-day
  rules and a draft without them would place more papers, the draft tries the papers with free days
  first (a first paper needs no free day before it), then the longest free days first, and keeps
  the one that places most papers (subject order on a tie). Papers left over say why: `NO_EXAM_DAYS`, `TOO_MANY_CANDIDATES` (more students than
  seats, or rooms than teachers), `GAP_TOO_LONG` (dropping the free days would place more papers,
  this one among them), `WINDOW_FULL` (add days, a second start time or more papers a day). The
  same exam and rules always give the same draft.
- **Conflicts** (in the preview and on the card, also for a routine typed by hand): two papers in
  one sitting sat by the same students (`CLASS`, `GROUP` or `ELECTIVE`, with how many students; 0
  when nobody sits both yet but some would, as above, and the card says what would happen; an
  elective clash names which paper is the elective); a paper on a holiday or weekly off day; a
  paper outside the exam's window; more students than seats in a sitting; more rooms needed than
  teachers; and how many papers have no date yet.
- **Preview and apply:** `POST /exams/:id/routine/preview` (rules in; the draft, the papers that
  could not be placed, the conflicts, how many papers already dated it would move, `withMarks`:
  the papers it would move that already have marks, and a version of everything read and the
  rules; nothing saved). `POST /exams/:id/routine/apply` (`{ rules, version }`) locks the exam and
  drafts again: archived → 409 `ARCHIVED`; window too long → 422 `WINDOW_TOO_LONG`; anything read
  or the rules differ from the preview → 409 `PREVIEW_CHANGED`; a paper left over → 422
  `ROUTINE_INCOMPLETE`; a paper that would move already has marks → 409 `MARKS_EXIST`
  (`examSubjectIds`). Then it writes the papers whose date or time changes, one audit row each
  (`exam_subjects`, `source: 'routine-generator'`). A rule naming a paper of another exam is 422
  `UNKNOWN_PAPER`; a combined paper with two papers of one class is 422 `TOGETHER_SAME_CLASS`.
  `GET /exams/:id/routine/conflicts` checks the saved routine. The sheet lists the papers with
  marks and keeps "রুটিন বসান" off while any would move or any paper is left over, asks first when
  applying would move dated papers, and drops a preview when the rules change, when it closes and
  when apply is refused with `PREVIEW_CHANGED` or `MARKS_EXIST`.

### Starting from the last exam (ET-6, [plan](plans/exam-tools.md))

The rules are never kept; instead the sheet starts from another exam's date sheet. It opens on
"শুরু করুন": **গত পরীক্ষার রুটিন** (the last exam's, named, "বদলান" picks another) or **নিয়ম** (the
form above, whose start times begin as that exam's three most used). The last exam is chosen when
there is a default; with no exam to start from the sheet is the rules form alone.

- **Sources:** `GET /exams/:id/routine/pattern-sources` lists the institute's other exams (archived
  ones and other years too) that date at least one of this exam's papers (same class level,
  subject and group), newest first by their last dated paper, at most 20: name, year, first and
  last dated day, dated papers, this exam's papers it dates (`matched`), start times. `defaultId`
  is the latest whose last dated paper is before this exam's first day (null when none), listed
  first. An exam whose dated papers span more than 120 days (a mistyped year) is left out.
- **Placing** (`examRoutineFromPattern`, pure): the source's days holding a paper this exam
  matches get offsets, their index among the source's counted days from the first such day (so
  papers another class sat earlier leave no empty days at the start; a counted day is not off by
  today's calendar, or a source paper sat on it, so a holiday added since never merges two days).
  Each paper goes to this window's exam day of its source paper's offset, at that paper's time (a
  paper saved without a time takes the source's most used, 10:00 when none). So the order, the
  papers of a day, the free days, the times and combined papers carry over. A paper the source
  does not date is `NOT_IN_PATTERN`; past the last exam day `WINDOW_FULL`; a window with no exam
  day `NO_EXAM_DAYS`.
- **Preview and apply:** `POST /exams/:id/routine/pattern/preview` (`{ sourceExamId }`) answers
  like the generator's preview; its conflicts check the draft with the saved dates of the
  `NOT_IN_PATTERN` papers, which apply leaves as they are. `POST …/pattern/apply`
  (`{ sourceExamId, version }`) runs the generator's write (one service path): archived 409, window
  422, version 409 `PREVIEW_CHANGED` (the version covers this exam's inputs and the source's dated
  papers and days off, so a change to either refuses), `WINDOW_FULL`/`NO_EXAM_DAYS` 422
  `ROUTINE_INCOMPLETE`, marks 409 `MARKS_EXIST`; audit rows say `source: 'routine-pattern'` and the
  `sourceExamId`. The source: not a uuid, missing or another institute's 404 `SOURCE_NOT_FOUND`;
  this exam 422 `SAME_EXAM`; no dated paper 422 `NO_PATTERN`; over 120 days 422 `PATTERN_TOO_LONG`.
- **The sheet:** the list loads when it opens (a failed load offers a retry; the rules still work);
  the papers not in the pattern are listed apart with their current date and do not block apply,
  but a source that dates none of this exam's papers keeps apply off with that reason; out of days
  under a pattern advises more exam days or rules (a start time or papers a day cannot help); a
  preview drafted in one mode is never shown under the other; the preview, conflicts, inline
  confirm and apply are the generator's.

## Invigilation (workload item 9, [plan](plans/workload-items.md))

The roster says who sits in each exam room at each **sitting**: a date and start time of the
exam's papers. A sitting's rooms are those where candidates of the classes sitting a paper then
are seated (the seat plan), so the papers' times and the seats come first. The page is
`/exams/:id/invigilation` (OWNER/ADMIN), linked from the exam's seats card.

- **Generate (IV-1, IV-2):** each room gets 2 invigilators if it has more than 40 seats, else 1;
  the office can change any room's number (0–4) before generating. The first in a room is the
  chief, the rest assistants. Only staff with a TEACHER membership are drawn; owners and admins
  can be given a duty by hand. A teacher on approved leave that day, or already on duty at that
  sitting (in this exam or another), is left out. Among the rest, a teacher who teaches one of
  the papers sat in the room to that class (subject teachers) is taken only when nobody else is
  free; then the fewest duties so far, then the longest since their last one, so the duties even
  out. A room is left short when nobody is free.
- **Generate again (IV-3):** the screen asks first; duties set or changed by hand stay and count
  towards their room, all the others are replaced.
- **Editing:** add a teacher to a room, give a duty to someone else, make an assistant the chief,
  or remove a duty. Picking a teacher who is on duty in another room of this exam at that sitting
  swaps the two; one on duty in another exam then is refused.
  Every edit is checked like generation (`TEACHER_AWAY`, `TEACHER_BUSY`, `CHIEF_TAKEN`,
  `ROOM_FULL`, `NOT_A_SITTING`, `ROOM_NOT_IN_SITTING`, `NOT_STAFF`) and marks the duty as set by
  hand. Only an open exam's roster changes (409 `NOT_OPEN`).
- **Flags:** a duty whose teacher got approved leave afterwards shows "on leave"; one where the
  room sits the teacher's own subject shows "own subject" (set by hand, or nobody else was free).
  A hand-set duty whose sitting or room is gone (a paper moved, seats redone) is listed apart
  for removal and never printed.
- **Printing:** the roster on A4 portrait, one page per date; or one slip per teacher with their
  dates, times, rooms and roles.
- **My day:** `GET /exams/invigilation/mine` gives the caller's duties in open exams for the next
  14 days (only those still in a sitting and room) with the others in the room; the dashboard shows them in an "Exam duty" card.
- Writes take an advisory lock per institute and then the exam's row, so two writes never put
  one teacher in two rooms at once. Every write is audited (`exam_invigilation`).

## The comment bank (workload item 10a, [plan](plans/workload-items.md))

Comments a class teacher adds to a report card remark with one tap (`exam_candidates.remarks`
stays the place the remark lives; the bank only helps type it).

- **The bank** is the institute's (CB-2: no personal comments), one list per language (bn, en).
  It starts with ten comments per language, added the first time anyone opens it (the remarks
  page or the setup tab); from then on they are data. A read-only institute's bank stays empty.
- **Who:** OWNER/ADMIN add, edit, turn off and reorder comments on Exams → Setup → Comments
  (CB-1); TEACHER, OWNER and ADMIN read them (`GET /exams/remark-snippets`). A comment is never
  deleted, only turned off, so the defaults come only once. Up to 100 per language, 1–200 plain
  characters, no duplicate within a language (409 `DUPLICATE`); a reorder lists every comment of
  the language once (422 `ORDER_MISMATCH`).
- **Using it:** on the remarks page the comments that are on show under the remark being written,
  the UI language's first. A tap adds one after the text there (with a space), and the remark
  stays editable; one that would pass 300 characters is not added. The field keeps focus.
- Every write is audited (`exam_remark_snippet`) and takes the institute's bank lock.

## The question bank (phase 2 item 2a, exam tools part 1, [plan](plans/phase2.md))

A subject's MCQ and creative questions, grouped by chapter, typed once; 2b's paper builder will
pick from them ([exam-tools.md](plans/exam-tools.md) part 1). Shapes and rules:
`packages/shared/src/question-bank.ts` (views, labels, helpers) and `question-bank-schema.ts`
(request schemas); the API is `apps/api/src/exams/question-bank/` (module EXAMS, staff only,
P2-2.11); the screen is `/exams/questions` (the "প্রশ্নব্যাংক" tab). Decisions P2-2.1 to P2-2.11
are in the plan.

- **Who (P2-2.1, P2-2.2):** OWNER and ADMIN every subject; a teacher the subjects they teach this
  year (`section_subject_teachers` of any active section of the current year), and every question
  of those subjects, whoever wrote it. Another subject is 403 `NOT_ASSIGNED`, another institute's
  question 404 (RLS). `GET /question-bank/subjects` lists the caller's classes and subjects with
  their question counts (archived ones left out).
- **Chapters (P2-2.7):** typed per subject (`question_chapters`: name 1–100 characters, unique in
  the subject, up to 100). `GET /question-bank/chapters?subjectId=` lists them in order with
  counts, the questions in no chapter and the list's `version`; `PUT /question-bank/chapters`
  saves the whole ordered list under the subject's lock: a listed id keeps its chapter (renamed,
  moved), a new one has no id, one left out is removed. The PUT sends the `version` its list came
  with; if the chapters changed meanwhile it is 409 `STALE` with the current list, which the
  dialog shows and says why. A chapter still holding questions (archived ones too) is not
  removed: 409 `CHAPTER_IN_USE` with its name and count, and nothing is saved; an id not of the
  subject is 422 `UNKNOWN_CHAPTER`. Each created, renamed or removed chapter and the new order are
  audited (`question_chapter`).
- **Questions:** `GET/POST /question-bank/questions`, `GET/PATCH/DELETE …/questions/:id`,
  `POST …/:id/archive` and `…/unarchive`. An **MCQ** has its stem, exactly four options (ক খ গ ঘ,
  a b c d, أ ب ج د) and one right one (0–3); a multiple-completion MCQ adds two to five
  statements (i, ii, iii), printed before the options with "নিচের কোনটি সঠিক?" (P2-2.4). A **CQ**
  has its stimulus and its parts: NCTB's four of 1, 2, 3 and 4 marks (knowledge, comprehension,
  application, higher ability; `cqTemplate` `FOUR_LEVELS`, a shape and never an institute type),
  or one to ten free parts of 1–20 marks each, chosen per question
  with no institute-type check (ET-2, P2-2.5). Text is plain with line breaks (P2-2.3); each
  question is Bangla, English or Arabic, shown `dir="rtl"` for Arabic (P2-2.6). Difficulty easy,
  medium (default) or hard; up to ten free tags of up to 40 characters, the board exam year among
  them (P2-2.9), kept with ASCII digits (typed Bangla digits are converted) and shown with the
  screen's digits, so "২০২৩" and "2023" are one tag. The kind is fixed once saved (422 `KIND_FIXED`); an edit sends the `version` it
  started from, and an older one is refused, 409 `STALE` with the current question, so nobody
  overwrites another silently. The database CHECKs repeat the shape rules.
- **The list** filters by subject, chapter (or `none`), kind, difficulty, one tag, archived
  (`false` default, `true`, `all`) and text (`q`: the stem, statements, options, parts and
  explanation, case-insensitive, Bangla and ASCII digits alike; a control character is 400),
  newest first, 50 a page. The text search runs in the same query as the other filters and the
  teacher's subjects, with the count, `LIMIT` and `OFFSET`.
- **Setup:** a subject's usage counts its chapters and questions, so deleting a subject with a
  bank is 409 `IN_USE` like its other uses.
- **Picture (P2-2.3):** one optional diagram per question, `GET/PUT/DELETE
…/questions/:id/picture`, through the file store as the `QUESTION_IMAGE` kind (docs/files.md):
  PNG or JPEG, at most 1600 px and 250 KB after the server's checks (a diagram stays PNG on white,
  a photo becomes JPEG). Replaced and removed pictures are deleted with their file.
- **Delete or archive (P2-2.8):** an unused question may be deleted (kept 30 days in the recycle
  bin with its picture's file: [recycle-bin.md](recycle-bin.md)); a
  question on a paper (2b) is held by a RESTRICT key, so deleting it is 409 `REFERENCE_CONFLICT`
  and it can only be archived. Archived questions leave the counts and the default list and come
  back with unarchive. While a locked paper of an exam not yet over holds a question, its picture
  is neither replaced nor removed (409 `IN_LOCKED_PAPER`, P2-2.19).
- **Audit:** every write (`question`: created, updated with the changed fields, archived,
  unarchived, picture set or removed, deleted), keeping the stem's length, not its text.
- **The screen:** pick the class and subject (a teacher's own only), chapters with their counts
  as the chapter filter (chips on a phone, a column on a wide screen) and their editor, the list
  with its filters (a tag in a question filters by it), and the editor for MCQ and CQ with a live
  preview as the paper prints it (black on white, the question's own language, digits and
  direction, the type scale of docs/design.md). A new question's picture is sent after it is
  created; a 409 `STALE` offers their copy or keeping yours.

## Question papers (phase 2 item 2b, exam tools part 1, [plan](plans/phase2.md))

A paper is built from the question bank for one exam subject, checked against its parts, locked
by the head and printed in up to four MCQ sets. The rules and the shuffle are
`packages/shared/src/question-papers.ts` (request schemas: `question-papers-schema.ts`); the API is
`apps/api/src/exams/question-papers/` (module EXAMS); the screens are the "প্রশ্নপত্র" tab
(`/exams/papers`), the builder (`/exams/[id]/papers/[paperId]?subject=`) and the print
(`…/[paperId]/print?subject=&set=`). Decisions P2-2.13 to P2-2.21 are in the plan.

- **Who (P2-2.13):** OWNER and ADMIN every exam subject; a teacher the subjects they teach in an
  active section of the exam's own year (`section_subject_teachers`), before and after the exam
  starts alike. Another subject is 403 `NOT_ASSIGNED`, another institute's paper 404 (RLS). The
  routes' roles are OWNER, ADMIN and TEACHER: a guardian, a student or an accountant is refused
  (403) on every one, and no guardian or student screen reads these tables. `GET /exams/papers`
  lists the exams in setup or open with the caller's subjects and their papers.
- **A paper:** `POST /exams/:id/subjects/:examSubjectId/papers` makes a draft: title, the
  language its own words print in (bn or en; each question keeps its own), the parts it covers
  (P2-2.14, every MCQ, CQ and WRITTEN part by default; 422 `UNKNOWN_PART` for another; 422
  `NO_PAPER_PARTS` when the subject has none), the MCQ and CQ minutes, "answer any K" of the CQs
  (none: all), the set count (1–4, four by default) and the instructions. `PATCH …/:paperId` edits
  the details from its `version` (409 `STALE`); `DELETE` removes a draft (P2-2.21; kept 30 days in
  the recycle bin: [recycle-bin.md](recycle-bin.md)). An exam
  subject with papers cannot be dropped from its exam (409 `REFERENCE_CONFLICT`).
- **The list (`PUT …/:paperId/items`):** the whole list with the `version` it started from (409
  `STALE`), each question once with its marks (1–100; the builder starts from the question's: MCQ
  1, a CQ its parts' sum, which a CQ must keep), at most 200. Every question is of the paper's subject (422
  `WRONG_SUBJECT`); an archived one stays if the paper had it, but is not added (422
  `ARCHIVED_QUESTION`). The API keeps MCQs before CQs, each section in the order sent.
  `POST …/draw` returns `count` questions of a kind at random from the chapters asked for (none:
  all; `none`: those in no chapter), never archived ones nor those excluded (the builder's list);
  it saves nothing.
- **The check (P2-2.15, `paperCheck`):** MCQ marks equal the covered MCQ parts' full marks; the CQs
  a student answers add up to the covered CQ and WRITTEN parts' (with "any K" every CQ carries the
  same marks and K of them make it); each CQ carries its parts' sum (the lock's copy's, else the
  bank's), as the print shows them. The view carries the totals and what is missing (`EMPTY`,
  `MCQ_SHORT` by n, `CQ_UNEVEN`, `CQ_CHOICE_TOO_MANY`, `CQ_MARKS_NOT_PARTS` by the CQs that
  differ…); the builder computes it live as the list changes, and the lock and the print decide
  with it.
- **Parts under a locked paper:** the exam setup's `PUT /exams/:id/subjects/:examSubjectId`
  refuses to change the kind or full marks of a part a locked paper covers, or to drop it (409
  `PAPER_LOCKED`); its date, time and other parts still change. The lock holds the exam row FOR
  SHARE, the setup FOR UPDATE, so neither passes the other. A locked paper that no longer fits its
  parts anyway (one locked before this rule) has `can.print` false, the builder says to unlock, fix
  and lock again, and its print is 409 `PARTS_CHANGED` with the check.
- **Lock (P2-2.17):** `POST …/lock`, OWNER and ADMIN only (a teacher 403), from the `version` and
  `questionsVersion` (each question's id, version, marks and picture, fingerprinted; a picture
  change does not raise the question's version) the head reviewed: a question edited or given
  another picture meanwhile is 409 `STALE`. A paper that does not fit is 422 `PAPER_NOT_READY`
  with its check; another locked paper of the exam subject covering one of its parts is 409
  `PART_TAKEN` (one lock at a time per exam subject). Locking reads the paper's questions FOR
  SHARE (a picture is not replaced meanwhile: the bank takes the question's row FOR UPDATE before
  its check), copies each question into its item (`content`), so a later bank edit changes only
  new papers, and makes the sets. A locked paper's details, list and delete are 409
  `PAPER_LOCKED`, and its view (`GET …/:paperId`) shows no answer: the keys of sets খ–ঘ are read
  only through the audited print. Set ক's is not secret from the subject's teachers: it is the
  builder's order with the options as written, which they can rebuild from the bank.
- **Sets (P2-2.16, `paperSets`):** set ক keeps the builder's order; খ, গ and ঘ shuffle the MCQs and
  each one's four options from a seed stored with the set (a pure, seeded shuffle that reads only
  the seed and the MCQs' places: the same seed gives the same set); a multiple-completion MCQ's
  statements keep their order; CQs keep one order. Each set stores its MCQ order, option orders
  and key. The paper keeps its last seed (`set_seed`) and what its MCQs were (`seed_mcqs`, their
  question ids in order, digested); a lock reuses the seed when the MCQs are the same, else draws a
  new one, and audits it (`seed`, `seedReused`). The head may ask for new sets anyway
  (`newSets: true` on the lock, "Make new sets" in its dialog, off by default; audited as
  `newSets`), for example after a leak; the view's `keepsSets` says whether a lock now would make
  the last sets again.
- **Unlock (P2-2.18):** `POST …/unlock`, OWNER and ADMIN, with a reason (audited), only before the
  exam's first day in the institute's calendar (409 `EXAM_STARTED` from `starts_on` on; 409
  `NOT_LOCKED` for a draft). The sets and the copies go (the seed stays); the paper is a draft
  again. Locked again with the same MCQs it gets the same sets, so copies already printed keep
  their key; the dialog warns that changing the MCQs, or a bank edit that reorders an MCQ's
  options, makes them wrong.
- **Print (P2-2.20):** `GET …/print?set=` a locked paper only (409 `NOT_LOCKED`; 409
  `PARTS_CHANGED` when it no longer fits its parts; 404 `NO_SUCH_SET` for a set it has not), for
  OWNER, ADMIN and the subject's teachers, from the copies the lock made; it reads the paper FOR
  SHARE, so an unlock waits for it. A4 portrait: the institute's logo, name and address from its
  profile, the exam, class and subject in the paper's language; the MCQs of the set in two columns with "সেট: খ", each CQ in
  one block with its parts' marks at the line's end and "answer any K"; the set's answer key on its
  own page (it can be left off). Each opening is audited (`question_paper_print`: who, which set,
  the version) and the page fetches it once per opening. A question's picture is read through
  `GET …/items/:itemId/picture`.
- **Audit:** every write (`question_paper`: created, details changed, the list saved with counts
  and the questions added and removed, locked with its sets, unlocked with the reason, deleted)
  and every print; a question's text is never in the audit.
- **The screens:** the tab lists an exam's classes and the caller's subjects with their parts and
  papers, and "New paper" (the details dialog). The builder has the bank (kind, chapter,
  difficulty, text; a page of questions to add; "random N from chapters x to y") beside the paper
  (MCQs then CQs, each one's marks, up and down, remove, the totals and what is missing, save or
  undo); on a phone the two are steps. OWNER and ADMIN see Lock (after saving) and Unlock; a locked
  paper has Print. The print page picks the set, the creative part and the key.

## OMR sheets (exam tools part 3a, [plan](plans/exam-tools.md))

An exam subject's MCQ part is marked from OMR answer sheets: its answer keys per set, the students'
answers typed or imported from a CSV, scored and written into the MCQ part of the marks sheet, and
the sheets printed. Reading the sheets with a phone camera is part 3b (planned, not built). The
rules are `packages/shared/src/omr.ts` (codes, answers, scoring, the CSV; request schemas:
`omr-schema.ts`); the API is `apps/api/src/exams/omr/` (module EXAMS); the screens are
`/exams/[id]/omr?subject=` (keys, results, print; linked from each subject with an MCQ part in the
"প্রশ্নপত্র" tab) and the print `/exams/[id]/omr/print?subject=&section=&part=&count=&blank=`.
Decisions ET-3a.1 to ET-3a.11 are in the plan.

- **Who (ET-3a.5):** OWNER and ADMIN every exam subject. A teacher of the subject sees and edits
  its keys when they teach the subject in an active section of the exam's class and year (the
  question papers' rule, narrowed to the exam's class), and prints the sheets of their own sections
  (the marks sheet's rule). Results
  (the typed answers, the CSV preview, the confirm) need both at once: they score answers against
  the keys, and the scores of guessed answers (or a confirmed mark read back on the marks sheet)
  would give a key away, so a teacher whose sections of the subject are all inactive gets 403
  `OMR_KEY_NOT_YOURS` there and types the marks on the marks sheet as before. Another subject or
  section is 403 `NOT_ASSIGNED`, another institute 404 (RLS); a guardian, a student or an
  accountant is refused on every route (the roles are OWNER, ADMIN and TEACHER). The overview's
  `can` says which (`seeKeys`, `editKeys`, `results`, `print`); without `seeKeys` it carries no key
  and no paper.
- **Keys (`omr_keys`, ET-3a.1, ET-3a.2):** one per MCQ part (by its key text; a subject with none
  is 422 `NO_MCQ_PART` and nothing is written) and set A–D, shown ক–ঘ, each 1–100 options 0–3.
  `GET /exams/:id/subjects/:examSubjectId/omr` is the overview (parts with their keys, the locked
  papers that can fill one, the caller's sections with their students and sheet states).
  `PUT …/omr/keys` saves one set's key from the `updatedAt` it was read with (409 `STALE` with the
  current key; the same answers again change nothing); keys change while the exam is not archived
  (409 `ARCHIVED`). `POST …/omr/keys/from-paper` (ET-3a.9) copies every set of the part's locked
  paper (409 `NOT_LOCKED`, 422 `PAPER_NOT_FOR_PART`, 422 `PAPER_MANY_MCQ_PARTS` when it covers two
  MCQ parts, 422 `PAPER_NO_MCQ`, 422 `TOO_MANY_QUESTIONS` past 100) with every set's stamp (409
  `STALE`); it reads the paper FOR SHARE, so an unlock waits. Key writes take a per-part advisory
  lock (named by the exam subject's id as stored). Each write is audited (`omr_key`: the questions
  changed, or the paper and its version). A key deleted with its exam subject (the subject or its
  class dropped from the exam, or the exam deleted in setup) gets a `DELETE` row first, in the same
  transaction: its part, set, question count and source, not its answers (the owner, 24 Dec 2026).
- **A key changed after a confirm (ET-3a.11):** a confirmed row keeps the mark it wrote
  (`score_h`). The overview's parts say per set `used`: the confirmed answers and how many marks an
  earlier key worked out (`rescore`), so a key save's answer says it and the keys tab shows a
  banner; both count only students who sit the subject now (the re-score's roster), so a withdrawn
  student's answers never hold the banner. `POST …/omr/keys/rescore` (the part, the set, the key's `updatedAt` as shown, else 409
  `KEY_CHANGED`, and a `submissionId`) writes today's key's marks through each section's marks
  sheet save (`savePart`): only marks that are still what the confirm wrote; a mark changed on the
  sheet since, or absent, is left (`kept`); a submitted or locked sheet is said and skipped
  (`refused`); a teacher re-scores their own sections (`notYours`: the rest); a retry writes
  nothing again; each row is audited (`omr_scan`, `rescore: true`; the sheet's `exam_mark_sheet`
  with source OMR). A set with confirmed answers keeps its number of questions: a key change that
  adds or drops questions is 409 `KEY_COUNT_IN_USE` (the set, its count, the confirmed answers,
  a student who no longer sits the subject included, as the message says),
  since the answers were entered for that count and a re-score cannot add or drop questions (marks
  for a paper that really had another count are typed on the marks sheet). A key change of a set
  (typed or from the paper) is refused (409 `KEY_IN_USE`, the sections and their states) while a
  sheet holding marks of that set is submitted or locked: the office returns it first. Locks: a key
  change takes all the part's key rows FOR UPDATE in set order (a fill from the paper changes every
  set), then those sheets FOR SHARE in their ids' order whatever their state, so a submit in
  progress is waited for and seen; a confirm takes the same rows FOR SHARE in the same order before its sheet, and a
  re-score FOR UPDATE (a confirm cannot change answers between the re-score's read and its write;
  two re-scores queue). A submit after the key change can still close a sheet with the earlier
  key's marks: the re-score then says that sheet as refused.
- **Results (`omr_scans`, ET-3a.3, ET-3a.4, ET-3a.7):** `GET …/omr/results?sectionId=&part=` lists
  the section's students who sit the subject (the marks sheet's roster) with their MCQ mark, their
  confirmed answers and score, the sheet's state and the keys' stamps (no answers).
  `POST …/omr/results/preview` reads a CSV (a header with roll and/or student code, set, q1 … qN;
  comma, semicolon or tab; up to 200 rows and 30,000 characters, said, never cut): the file's
  problems stop it whole (`EMPTY`, `NO_ID_COLUMN`, `NO_SET_COLUMN`, `NO_QUESTIONS`,
  `QUESTION_GAP`, `TOO_MANY_QUESTIONS`, `TOO_MANY_ROWS`, `DUPLICATE_COLUMN`), each row is matched
  and scored or has its problems (`UNKNOWN_STUDENT`, `ROLL_CODE_MISMATCH`, `DUPLICATE_STUDENT`,
  `BAD_SET`, `NO_KEY_FOR_SET`, `BAD_ANSWER`, `MISSING_ANSWERS`, `TOO_MANY_ANSWERS`…), with the
  student's mark today, whether it replaces confirmed answers, and what it writes over
  (`overwrites`: `ABSENT`, or `TYPED`, a mark the OMR did not write; ET-3a.10). Nothing is saved.
  `POST …/omr/results/confirm` takes the answers (typed: one student; CSV: the previewed rows, only
  when every row is ready) with the keys' stamps the screen showed (409 `KEY_CHANGED` when one moved
  on; 422 `NO_KEY_FOR_SET`, 422 `WRONG_ANSWER_COUNT`) and a `submissionId`. Each entry sends the
  MCQ mark the screen showed (`mark`) and, to write over an absent, `overwriteAbsent` (ET-3a.10).
  A retry of the same `submissionId` (its answer lost) is `replayed` with no results and zero
  counts, which it no longer knows; the screens say "already saved". The screens make a new
  `submissionId` whenever the entry changes (answers, set, an absent tick), so an edited retry
  after a lost answer is written, never taken for the first. Scoring
  (`scoreOmr`): a right answer earns the part's full marks shared by the key's questions, a wrong,
  blank or doubly marked one 0 (no negative marking), the total rounded half up to hundredths.
- **Only the MCQ part, through the marks sheet (ET-3a.6):** the confirm writes the scores with
  `MarkSheetService.savePart`: the marks sheet's access check, locks (exam, class, sheet), roster
  (422 `UNKNOWN_STUDENT`), full marks and `submissionId` replay (a retry writes nothing again),
  and its audit row (`exam_mark_sheet`, `source: OMR`, only the MCQ cells that changed). The other
  parts and students are left as they are, and the sheet's state does not change: a submitted
  sheet is 409 `SHEET_SUBMITTED` (the office returns it first), a locked one 409 `SHEET_LOCKED`;
  marks change only while the exam is open (409 `NOT_OPEN`; the part's full marks are read under
  the exam's lock). Under the sheet's lock, after the replay check, each entry's `mark` must still
  be the cell's (else 409 `MARKS_CHANGED` with the marks now, nothing written); a student absent
  there whose entry lacks `overwriteAbsent` is kept absent: no mark, no answers kept, said as
  `keptAbsent`. The answers are kept confirmed with the mark they wrote (one per student and part;
  `confirmed_at` null is for 3b's pending camera reads), each change audited (`omr_scan`); the
  same answers again change nothing.
- **Print (ET-3a.8):** `GET …/omr/print?sectionId=` (only while the exam is open, else 409
  `NOT_OPEN`, as `can.print`) gives the letterhead, the
  section and its students with their candidate ids. The page prints A4 portrait sheets at their
  real size in millimetres (CSS print only, `components/exams/omr-print.css`, loaded by the print
  route alone; `@page` with no margin): four black corner markers, the institute, exam, class,
  section and subject, the name, roll and student code printed (ASCII) and their digits shaded in
  bubble columns, a QR of the candidate id, the set bubbles ক–ঘ, and up to 100 questions of four
  bubbles ক খ গ ঘ in up to four columns of 25; then the blank sheets asked for (up to 60). One
  page per sheet at 100 questions (checked with a PDF in the browser test).
- **The screens:** a part picker (when the subject has more than one MCQ part) and three views.
  Keys: each set's key with its source and who changed it last; the editor takes a line typed at
  once (ক খ গ ঘ, a–d or 1–4) or a pad (tap a question, then its answer; the next follows), and
  "Fill from the paper" when the part has a locked paper; per set, how many answers are confirmed
  and, after a key change, a banner with the re-score (its answer in words). Results: the section's
  students with their MCQ mark and, for confirmed answers, whether the mark is to re-score or was
  changed on the sheet; a student's answers by the same line or pad (blank "-", marked twice "*")
  with the score worked out as they are typed, what the save writes over (a typed mark said; an
  absent only once ticked), "Save" or "Save and next"; or a CSV with a template to download, the
  preview's problems and what each row writes over in words (a tick per absent row), and one
  confirm (a `MARKS_CHANGED` reads the file again). Print: the section, the number of questions
  (the key's) and the blank sheets.

## Students needing attention: falling marks

The exams half of workload item d ([plan](plans/phase1-workload.md); the attendance half is in
[attendance.md](attendance.md#reports)). `GET /exams/reports/falling`, OWNER and ADMIN, EXAMS
module:

- **Which exams:** per class, the two latest **published** exams of the current year (latest end
  date first, then start date, as `ExamResultsReader` orders them). A class with fewer than two is
  left out; `classes` names the pair compared for each class.
- **Who:** a student in both, still ACTIVE, whose percentage of total marks fell by 10 points or
  more (`FALLING_DROP_H`, a constant until the owner asks, SA-1), or who failed a subject they
  passed last time (matched by subject, so the two exams need not have the same papers; absent
  counts as failed, as on the tabulation). In GPA mode a failed optional (4th) subject fails
  nobody, so it is no new fail either. A student absent from every subject of either exam is not
  compared. The rule is `fallingMarks` in `packages/shared/src/attention.ts`.
- **From the published snapshots** (`exam_results` of each class's published version, the
  tabulation's rows), never live marks: a correction after publish shows only once it is published
  again. Read in a fixed handful of queries, whatever the number of classes.
- **Where they are now:** each student is shown with their current class, section and roll (as
  the attendance half), and only while ACTIVE and enrolled this year. A student who changed class
  mid-year and fell in both classes' pairs is listed once, with the bigger fall.
- **Order:** biggest drop first, then those with only a new fail; class, section and roll break
  ties. Each comes with the primary guardian's phone.
- **Screens:** the dashboard card "Students needing attention" (the first ten) and
  `/students/attention` (everyone, filters by class and reason, a CSV of what is shown) merge it
  with the attendance half by student (`attentionRows`).

## Tests

- Pure rules: `packages/shared/src/exams.test.ts`, `exams-results.test.ts` (GPA edge cases,
  COMBINED, rounding, merit ties), `exam-routine.test.ts` (the routine generator and the last
  exam's pattern).
- Tables: `packages/db/test/exams-*-rls.test.ts` (isolation, grants, triggers).
- API: `apps/api/test/exams-*.e2e-spec.ts` (roles, assignments, drafts, lock and corrections,
  publish, guardians, SMS, privacy; `exams-partless` for a subject without parts);
  `exam-routine.e2e-spec.ts` (the generator), `exam-routine-pattern.e2e-spec.ts` (the last exam's
  pattern: sources, preview, apply, `PREVIEW_CHANGED`, kept papers, roles).
- Browser: `apps/web/e2e/exams.spec.ts` (bn and en: a teacher at 360 px, the office at 1366 px, a
  guardian at 390 px, PDFs and CSV), plus the exam screens in `layout`, `themes` and `numerals`;
  `exam-routine.spec.ts` (the routine from the last exam's date sheet, then from rules, at 390
  px), `question-bank.spec.ts` (a teacher adds a chapter, an MCQ and an NCTB CQ at 390 px and finds
  them by filter).
- Question bank: `packages/shared/src/question-bank.test.ts` (schemas), `packages/db/test/
question-bank-rls.test.ts` (isolation, keys, grants, CHECKs), `apps/api/test/
question-bank.e2e-spec.ts` (teacher scoping, other institute, chapters, archive, delete,
  picture), `apps/web/src/lib/exams/question-draft.test.ts` (the editor's checks).
- Question papers: `packages/shared/src/question-papers.test.ts` (the check, the sets' shuffle:
  every MCQ once, the key right, statements in order; schemas), `packages/db/test/
question-papers-rls.test.ts` (isolation, composite keys, RESTRICT and CASCADE, grants, CHECKs),
  `apps/api/test/question-papers.e2e-spec.ts` (who, a guardian 403 on every route, the check,
  `STALE`, lock and its copies, the picture kept, `PART_TAKEN`, print and its audit, unlock before
  the exam only, draw, delete), `apps/web/src/lib/exams/paper-draft.test.ts` (the builder's list),
  `apps/web/e2e/question-papers.spec.ts` (a teacher builds a paper at 390 px, the head locks it
  and prints set খ with its key).
- OMR sheets: `packages/shared/src/omr.test.ts` (answers, lines, scoring and rounding, the CSV and
  its problems, schemas), `packages/db/test/omr-rls.test.ts` (isolation, composite keys, the
  confirmed and pending uniques, CASCADE and RESTRICT, grants, CHECKs), `apps/api/test/
exams-omr.e2e-spec.ts` (who, a teacher of inactive sections only: no key and no score, `STALE`,
  fill from the paper, typed and CSV results writing only the MCQ part, replay, `KEY_CHANGED`,
  `MARKS_CHANGED` and absents kept or written over when told, a key change counted, flagged,
  re-scored and refused while in use (`KEY_IN_USE`) or when it changes the question count
  (`KEY_COUNT_IN_USE`, typed and from a paper), counts and re-score leaving out a withdrawn
  student, submitted and locked sheets, an upper-case path id, the print only while open, a key
  deleted with its subject, class or exam audited), `apps/web/e2e/exam-omr.spec.ts` (a teacher
  types a key and one student's answers at 390 px, saves whose answers are lost: an edited one is
  written, the same one sent again says "already saved", the mark is on the marks sheet, the print
  is one A4 page per sheet at 100 questions, a key change is said and re-scored).
