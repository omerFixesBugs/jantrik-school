# Flexible assessment and the student ID format (a plan for the owner)

**Status: plan only (13 Dec 2026), waiting for the owner's approval.** It changes how a result is
calculated, so the build gets two review rounds, and every change to `exam_results`, publishing or
grading is server logic (Tier B at least; anything touching an existing definer function or grant
is Tier C).

**Today** ([exams.md](../exams.md)), a result is one exam: a subject's parts (CQ, MCQ, practical…)
with full and pass marks, a pass rule (per part, or combined across papers), the grading scheme's
bands, GPA rules (truncation, 4th subject, compulsory-fail) or division or marks mode, and a
published snapshot (`exam_results`, one row per student, the subjects as JSON) that never changes
silently. Class tests are whole exams of their own (kind "class test", MARKS mode), and no exam
uses another's marks.

**After this plan:**

- A subject's final mark can be made from many small assessments (class tests, homework,
  classwork…), each aggregated its own way, and the term exams, combined by weights, across terms
  if the institute wants.
- Teachers enter the small ones on a phone grid.
- The report card and the guardian show how each final mark was made.
- Everything that works today keeps working: an institute with no assessment scheme sees no
  change.

## 1. The assessment scheme (rules as data)

**`assessment_schemes`** (an institute's own, named, bn and en) holds one or more **terms**, each
with a weight in the final mark, e.g. half-yearly 40 + annual 60, or annual only at 100. Each term
holds **components**:

| Field       | Values                                                                                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| kind        | `CLASS_TEST`, `HOMEWORK`, `CLASSWORK`, `CLASS_PERFORMANCE`, `PROJECT`, `ORAL`, `PRACTICAL`, `TERM_EXAM`, `FINAL_EXAM`, `LESSON_EVAL`, `HIFZ`. The names shown come from the scheme row (bn, en, ar), never from the kind                                                              |
| source      | `ENTRY`: marks typed per instance (below); `EXAM`: an exam's subject total (the term or final exam, chosen per term); `LESSON_EVAL`: the daily lesson evaluation's marks; `HIFZ`: the Hifz register's test marks. A madrasa's feeds are available to any institute with the module on |
| full marks  | of each instance (a class test out of 20); the aggregate is scaled                                                                                                                                                                                                                    |
| instances   | how many are planned (shown as "3 of 4 taken"); not a limit                                                                                                                                                                                                                           |
| aggregation | `AVERAGE`, `BEST_N` (best N of those taken; N is stored), `SUM` (capped at the full marks × instances), `LATEST`                                                                                                                                                                      |
| weight      | its share of the term, in marks out of the term's total (e.g. CT 20 + exam 80 = 100). The term total and the subject's full marks may differ: the result is scaled to the subject's full marks                                                                                        |

- **Absent rule** (an institute choice, per scheme; the default is FA-3):
  - `ZERO`: an absence counts 0.
  - `EXCLUDED`: the instance is left out of the average or best-N.
  - `MAKE_UP`: as excluded until a make-up mark is entered, which then counts. An absence still
    unresolved at publish is a blocker.
- **Pure functions** in `packages/shared/src/assessment.ts`: aggregate, scale, combine terms, in
  integer hundredths with the same cut-not-round rule as today (MP-32). They are tested with fixed
  tables (every aggregation, every absent rule, best-N with fewer taken than N, weights not adding
  to 100 refused, scaling to 75 or 50 full marks).
- **Presets**, copied into the institute's own rows so it can edit them:
  - **NCTB standard:** the final exam at 100, exactly today's result. It is what an institute
    without a scheme gets, so nothing changes.
  - **CT 20 + exam 80:** per term, class tests (average) 20 and the term exam 80. Annual only, or
    with terms half-yearly 40 + annual 60.
  - **Continuous 30 + exam 70:** class test 10, homework 5, classwork 5, class performance 5,
    project 5, and the exam 70.
  - **Befaq:** the annual exam at 100 in division mode (today's Qawmi result); optionally the
    lesson evaluation as a component. To verify against a real marksheet.
  - **Coaching weekly tests:** weekly tests, best N of M, at 100, marks mode.
  - Each preset's numbers are marked "verify against a real sample" in decisions-pending, as with
    the NCTB defaults.

## 2. Who uses which scheme

- **The institute's default** per class level, optionally per subject of that class
  (`assessment_scheme_assignments`: class level, subject or none, academic year, scheme). An
  assignment for a subject wins over the class's.
- **A teacher's override** for their own subject and section: a copy of the scheme they edit, which
  waits as `PROPOSED` until the head teacher (OWNER or ADMIN) approves it. Until then the default
  applies. Audited.
- **Locked after publish:**
  - Publishing stores the scheme used (its full content) in the result snapshot.
  - Editing a scheme then makes a new version for later publishes; the published results never
    change.
  - A scheme in use by a published result cannot be deleted, only retired.
- **Before publish, a change shows a recalculation preview:** each student's final mark and grade
  before and after (only the students who change), then "Apply".

## 3. Entering the small assessments (the phone grid)

- **`assessments`** (one instance): section, subject, component, term, date, a title ("CT 3"),
  full marks. **`assessment_marks`**: student, score in hundredths, absent, made-up. These are new
  tenant tables with the full RLS checklist and the exit classification. Marks are never deleted;
  every change is audited, old → new.
- **Who enters:** the subject's teachers of that section (`section_subject_teachers`, as for exam
  sheets); OWNER and ADMIN anywhere. Locked once a result using it is published (a correction
  needs a reason, as for exam sheets).
- **The grid:**
  - On a phone, one column (one instance) at a time with the students' rows: large fields, Enter
    goes down, `a`/`অ` means absent, Bangla digits are accepted.
  - On a wide screen, the term's instances side by side, with each student's live aggregate.
  - "New class test" adds a column (title, date, full marks prefilled from the component).
- **Saves** reuse the exam sheet's pattern: whole-column idempotent saves with `submissionId` and
  `baseVersion`, drafts kept on the phone, a save 3 s after typing stops, and conflicts that are
  never overwritten unasked. The connection screen counts these drafts too.
- **Auto-aggregation:** the grid and the subject page show each student's component aggregate and
  running term mark as marks come in.
- **Excel import** of a column (workload item 10) comes with the same preview and validation.

## 4. The result: publish, report card, guardian

- **An exam class with a scheme** (the term or final exam the scheme names): publishing computes
  each subject's final mark by the scheme, from the component aggregates and the exams' subject
  totals.
  - The final mark is then graded exactly as today: the scheme's percentage goes through the
    grading bands, GPA rules, 4th subject, compulsory-fail, division or marks mode.
  - **Pass rules keep working (FA-6):** an exam part's own pass rule (CQ, MCQ, combined) still
    fails the subject. The weighted final mark must also reach the band's pass percentage.
- **Publish blockers gain:** a component with no instance yet, an unresolved make-up, and an
  override still proposed. Each has its count, like the blockers today.
- **The snapshot:** each subject's JSON in `exam_results.subjects` gains its breakdown. For each
  component: its name, the instances counted, the aggregate, the weight and the weighted mark;
  then each term's mark and the final. The scheme itself goes into the class's
  `grading_snapshot`. A class published before this has no breakdown and shows as today.
- **The report card:** a "How the marks were made" table per subject, under the usual one (or a
  second page in the print layout): "Class tests (best 2 of 3): 17 of 20 → 8.5 of 10;
  Half-yearly: 62 of 100 → 24.8 of 40; …". The guardian's result screen has the same, folded
  under each subject.
- **Unchanged:** the result SMS, the tabulation's columns (the breakdown is a separate CSV), merit
  rules, GPA truncation and rounding, the grading scales, the published versions and "changed
  since publish".

## 5. The madrasa feeds

- **`LESSON_EVAL`:** the term's daily lesson evaluation marks for that student and the subject's
  kitab, mapped to points by a table in the scheme (e.g. good 3, average 2, weak 1; absent by the
  absent rule), averaged and scaled to the weight. The four marks' names are already the
  madrasa's own ([lesson-evaluation.md](../lesson-evaluation.md)).
- **`HIFZ`:** the Hifz register's test marks over the term, averaged
  ([hifz.md](../hifz.md)). Which figure counts is to verify with a Hifz madrasa (FA-9).
- Both are read through the modules' service interfaces, never their tables (architecture rule 4).

## 6. The student ID format

What exists ([students](../../apps/api/src/students/student-codes.service.ts)):

- a pattern per institute with `{PREFIX}`, `{YEAR}`, `{YY}` and `{NNNN}`;
- a counter per year;
- codes unique per institute, the left and soft-deleted students included, so they are never
  given again;
- an import that matches existing students by code (decision 9).

What is missing, and only that:

- **A `{CLASS}` token:** the class level's `code` at admission. With a counter **per year and
  class** (a scheme choice, SID-1), e.g. `SS-26-C6-014`.
- **Importing existing IDs:**
  - Imported and typed codes are kept as given (any form, up to 40 characters).
  - The counter moves past the highest imported number that fits the pattern, so the next new code
    never collides. Today it skips at most 200 taken codes and then gives up.
- **Never reused, even after an edit:** today OWNER or ADMIN can change a code
  (`PATCH /students/:id`), which frees the old one for a later student. Default (SID-2): the change
  needs a reason, and the old code goes into `retired_student_codes` (unique with the live codes),
  so no later student gets it.
- **Rolls stay separate** (per enrolment, as today). The ID never changes with promotion.

## Pieces, order and size

| PR  | What                                                                                                                                         | Size        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| FA1 | Schemes, terms, components, presets, assignments; the pure functions and their tests; the setup screens                                      | L, 5–7 days |
| FA2 | Assessments and their marks; the phone grid with drafts; auto-aggregation                                                                    | L, 5–7 days |
| FA3 | Publish with a scheme (blockers, the snapshot's breakdown), the recalculation preview, teacher overrides and approval, report card, guardian | L, 6–8 days |
| FA4 | The lesson-evaluation and Hifz feeds                                                                                                         | M, 3 days   |
| SID | The `{CLASS}` token, the per-class counter, imported IDs, retired codes                                                                      | S, 1–2 days |

Each PR gets two review rounds (FA1–FA4: result calculation). SID is Tier B, with one review.

## Decisions for the owner

| #     | Decision                         | Default                                                                                              | Alternative                                 |
| ----- | -------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| FA-1  | Where weights live               | Marks out of a term total (CT 20 + exam 80), scaled to the subject's full marks                      | Percentages that must add to 100            |
| FA-2  | Terms                            | A scheme has 1–4 terms with weights (half-yearly 40 + annual 60); annual only is one term at 100     | A fixed half-yearly + annual pair           |
| FA-3  | The absent rule                  | Per scheme, default `EXCLUDED` for class tests and homework, `ZERO` for exams (as today)             | One rule for the whole institute            |
| FA-4  | `BEST_N` with fewer taken than N | Averages those taken (a missing one is not a zero)                                                   | Counts the missing ones as 0                |
| FA-5  | Teacher overrides                | Allowed per subject and section; OWNER or ADMIN approves; the default applies until then             | No overrides (only the institute's schemes) |
| FA-6  | Pass with a scheme               | The exam parts' own pass rules still fail a subject, and the weighted final must reach the pass band | Only the weighted final decides             |
| FA-7  | Rounding                         | Every step in hundredths, cut not rounded (MP-32); the final mark cut to two decimals before grading | Round half up at the end only               |
| FA-8  | Where the breakdown prints       | Under each subject on the report card, and a separate CSV                                            | A second page only                          |
| FA-9  | The Hifz feed's figure           | Decided 14 Dec 2026 (FA4-H): each lesson's quality by points, averaged (verify with a Qawmi teacher) | Leave Hifz out until verified               |
| FA-10 | Preset numbers                   | As listed, each marked "verify against a real sample"                                                | The owner gives the numbers                 |
| SID-1 | `{CLASS}` and its counter        | A per-year-and-class counter only when the pattern has `{CLASS}`; otherwise per year, as today       | Always per year                             |
| SID-2 | Changing a student's ID          | OWNER or ADMIN (as today), now with a reason; the old code is retired and never given again          | IDs can never be changed after admission    |
