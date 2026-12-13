# FA3: publishing with an assessment scheme (detail plan)

The details of FA3 in [flexible-assessment.md](flexible-assessment.md) §2 and §4 (approved 13 Dec
2026, with the defaults; the owner's condition: today's NCTB/GPA results come out exactly as before,
and published results never change). Where that plan left a choice open, this page takes the
plainest default and says so. FA3 is split into three PRs, each with two review rounds.

## Which exam feeds a term

- **A term key on the exam's class:** `exam_classes.assessment_term_key` (nullable; office sets it
  in the exam's class setup, e.g. the half-yearly exam is the scheme's `half` term, the annual exam
  its `annual` term). Null: the class's subjects are graded exactly as today, whatever schemes
  exist (the golden files stay untouched).
- **A subject is graded by its scheme** when the exam class has a term key and the subject has a
  scheme in use that year (its own, else the class's). Other subjects of the class: as today.
- **The terms counted:** the scheme's terms up to and including the bound term, in the scheme's
  order, their weights scaled to add up to 100. Half-yearly 40 + annual 60: the half-yearly's
  result is the half term alone (at 100%); the annual's is both, 40 and 60. Default chosen here:
  "the result so far" (the plan's FA-2 did not say what an earlier term's publish shows).
- **An earlier term's exam mark** comes from that term's exam (the same year and class, bound to
  that term key), from its **published** result (the subject's obtained marks in the snapshot), so
  a later edit of its sheets never moves this result. Not published yet: a blocker.

## What publishing does

- **Final mark:** `schemeSubjectResult` (FA1a) over the counted terms, out of the subject's full
  marks; the exam component of the bound term is this exam's own subject total (today's
  `subjectResult` over its parts). The final mark is then graded as today: bands, GPA, 4th
  subject, compulsory fail, division or marks mode.
- **Pass (FA-6):** the subject fails if this exam's parts fail by their own pass rule (as today),
  or if the final mark is below the band's pass percentage.
- **New blockers,** each with its count, like today's: a part entered by hand with no column yet
  in a section (`NO_ASSESSMENTS`); a make-up absence still without its mark
  (`MAKE_UP_PENDING`); an earlier term's exam not published (`TERM_NOT_PUBLISHED`); a subject's
  scheme without the bound term (`TERM_NOT_IN_SCHEME`); later, an override still proposed (FA3b).
- **The snapshot:** each subject's JSON in `exam_results.subjects` gains `scheme` (terms, then
  components: name, columns counted and taken, aggregate, its line and its share), and the class's
  `grading_snapshot` gains the schemes used (id, version, content). Classes published before have
  no `scheme` and show as today.

## Published results never change

- **The snapshot is the result:** reports, cards, SMS and guardians read the snapshot only (as
  today). A test publishes, then changes every input (column marks, a column's full marks, the
  scheme, the assignment, an earlier exam's sheets) and checks the stored results are byte-for-byte
  the same.
- **Locks:** a column counted by a published result refuses saves, edits and deletion (409
  `PUBLISHED`) until the class is unpublished (today's unpublish, with its reason). A scheme used
  by a published result is never deleted (a small table `assessment_scheme_uses`: scheme, exam
  class, with RESTRICT foreign keys), only retired; editing it changes later publishes only.

## The three PRs

| PR   | What                                                                                                                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FA3a | The term key (migration, setup field), publish with a scheme (blockers, snapshot, uses table), the column locks, the "never change" test, the golden files unchanged                     |
| FA3b | The recalculation preview ("before → after" for the students who change, then Apply) and teacher overrides per section (`PROPOSED` until OWNER/ADMIN approves; FA-5)                     |
| FA3c | The report card's "How the marks were made" table under each subject, the guardian's folded breakdown, the breakdown CSV; result SMS, tabulation, merit and published versions unchanged |
