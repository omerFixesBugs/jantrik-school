# FA4: the madrasa feeds (detail plan)

Part of [flexible-assessment.md](flexible-assessment.md) §5 (approved with its defaults, FA-9 aside).
A scheme component of kind `LESSON_EVAL` (or `HIFZ`) takes its marks from another module's daily
record instead of typed columns or an exam. Today both raise the `FEED_NOT_READY` publish blocker.

## 1. What is built: the lesson evaluation feed

- **The points table, in the scheme.** A `LESSON_EVAL` component carries
  `points: { good, average, weak }` (whole numbers 0 to 10, the highest above 0; the editor starts
  at 3, 2, 1). Any other kind refuses `points`. Changing it is a scheme change, with a new version
  as today.
- **The rows counted.** The student's lesson evaluations of the subject (every kitab of it, and
  rows with no kitab) dated in the term's window, from any section of the class this year (a
  student who moved keeps theirs). A cleared row (no mark) is not counted.
- **Each evaluation is one instance** (a day's kitab). Its full marks are the highest point value;
  GOOD, AVERAGE or WEAK give their points. ABSENT is an absence under the component's absent rule.
- **Rules that differ from typed parts.**
  - One planned instance, aggregation `AVERAGE` only, and the absent rule `ZERO` or `EXCLUDED`
    (a daily lesson has no make-up; the default is `EXCLUDED`, as for other small assessments,
    FA-3). The component's full marks are not used: the days decide.
  - New scheme problems: `FEED_COMPONENT` (the rules above), `FEED_POINTS` and `FEED_NEEDS_EXAM`.
  - A teacher's override keeps the scheme's points table.
- **The term's window** is the day after the class's previous term exam ended (the year's first day
  for the first term) up to the last day of this term's exam.
  - A feed therefore needs an exam in its term (`FEED_NEEDS_EXAM`); there is no other end date.
  - Marks saved after the exam's last day count for the next term.
- **Earlier terms count as published.** An earlier term's feed is read from that exam's stored
  breakdown (its `aggregateH` out of `outOf`, used as one instance), exactly like its exam total.
  A later edit of an old lesson mark never changes a published card or the annual result's
  earlier terms.
- **Nothing counted.** With no lesson marks in the window, the student gets the
  existing "nothing counted" warning, as for an empty class-test column.
- **The `FEED_NOT_READY` blocker stays** when:
  - the institute's lesson evaluation module is off;
  - a stored scheme has a feed in a term with no exam;
  - the component is `HIFZ` (§3).
- **Read through the service (rule 4).** The assessment module calls a new read-only method:
  `LessonEvalService.marksFor({ studentIds, subjectIds, from, to })`, which returns
  `{ studentId, subjectId, date, mark }`. It never queries lesson tables directly.
  - Lesson marks are not locked at publish (they are a daily record). The published snapshot
    keeps the figure it computed.
- **No migration.** The points table lives in the scheme's content, which is already JSON.
  - No new routes.
  - The preview (FA3b-2) and overrides work unchanged, since they use the same calculation.

## 2. Screens

- **Scheme editor.** A `LESSON_EVAL` part shows the three point inputs instead of instances,
  aggregation and full marks, and offers only the two absent rules.
- **Assessment grid.** The part shows a line "From the daily lesson evaluation (N days so far)"
  instead of columns.
- **Report card.** No change: the part is one line, like any other.

## 3. Hifz (FA-9): decided 14 Dec 2026, FA4-H built

The owner chose the proposed default below, marked "verify with a Qawmi teacher" (14 Dec 2026).

The approved default, "the register's test marks, averaged", cannot be built: the Hifz register
has no test marks. It records each lesson's quality (GOOD, FAIR, WEAK, REPEAT), mistakes, আটকা
and lokma, plus the tilawat, the weekly shabina and the monthly report.

- **Proposed (FA4-H):** the term's lessons (sabaq, sabqi and amukhta; voided lessons never count),
  each mapped by a points table in the scheme (GOOD 3, FAIR 2, WEAK 1, REPEAT 0), averaged and
  scaled, with the same window and rules as §1. Mistakes, আটকা and lokma do not count.
- **Built (FA4-H):** `HifzService.lessonsFor` (read only), the Hifz module's switch instead of the
  blocker, the editor offers the part again ([exams.md](../exams.md)).

## 4. Tests and the owner's conditions

- **Pure tests.** Feed rows to instances (points, ABSENT under each rule, cleared rows); the window
  edges; the new scheme problems.
- **Golden tests.** The NCTB/GPA golden files (`exams-results.golden.test.ts`) and every FA1–FA3
  suite pass unchanged. FA4 does not touch the result calculation they cover, and a scheme without
  a feed takes the same path as before.
- **e2e:**
  - a lesson-eval part counts the window's days only;
  - publish stores the figure, and a later lesson edit leaves the card and the next term's earlier
    line unchanged;
  - the module off gives `FEED_NOT_READY`;
  - `HIFZ` still blocks.
- **Delivery.** Two PRs: FA4a (shared, API, docs) and FA4b (screens). Both are Tier B, with two
  review rounds for FA4a.
