# FA3b: teacher overrides and the recalculation preview (detail plan)

The rest of FA3 in [flexible-assessment.md](flexible-assessment.md) §2 (FA-5) and
[fa3-publish-with-scheme.md](fa3-publish-with-scheme.md) (approved 13 Dec 2026 with the defaults).
Where those plans left a choice open, this page takes the plainest default and says so. Two PRs,
each with two review rounds.

## Teacher overrides (FA3b-1)

- **What an override is:** a teacher's copy of the scheme their subject uses that year, for one
  section. It is stored as a scheme (`assessment_schemes`, so versions, the snapshot and the uses
  lock work as today) and linked by a new table `assessment_scheme_overrides`: year, class, section,
  subject, the scheme it copies (`base_scheme_id`), the copy (`scheme_id`, unique), status
  (`PROPOSED`, `APPROVED`, `REJECTED`), who proposed and decided, when, a note, a version. One per
  section and subject a year. Full RLS checklist and the exit classification. Copies never show in
  the office's scheme lists or assignment pickers.
- **What the teacher may change (default chosen here): the numbers only.** Term weights; a part's
  weight, full marks, number of instances, how it is aggregated and best N. Not the terms, parts,
  kinds or absent rules: those decide what is entered, and stay the office's. So the class-test
  columns stay on the institute's scheme and count under either; approving or withdrawing an
  override never moves or orphans a column.
- **Who:** the subject's teachers of that section (`section_subject_teachers`) propose and edit;
  OWNER or ADMIN approve or reject (a note required to reject), and may propose themselves. An edit
  of an approved override sends it back to `PROPOSED`. Withdrawing deletes it and its copy, unless
  a published result used it (409 `IN_USE`). Every step is audited, the content old → new.
- **When it applies:** at publish, a section's approved override for the subject wins over the
  subject's scheme, which wins over the class's. Until approved, the default applies.
- **Out of date:** if the office changes the subject's scheme (another assignment), or edits it so
  the copy's terms and parts no longer match, the override no longer fits. Default chosen here: a
  publish blocker, not a silent fallback; the teacher re-copies, or the office withdraws it.
- **New blockers,** each with its count: `OVERRIDE_PROPOSED` (an override waiting, for a section
  sitting the subject) and `OVERRIDE_OUT_OF_DATE`.
- **Snapshot and locks:** as FA3a. The student's subject carries the copy's id and version, the
  class's `grading_snapshot.assessment` keeps the copy's content, and `assessment_scheme_uses`
  records it, and the scheme its columns are under, so they lock as before. Lock order unchanged:
  an override change holds the class level FOR NO KEY UPDATE, as an assignment change does, so it
  waits for a publish and the reverse.
- **The office's scheme screens come first (FA1c):** FA1's setup screens (the schemes, one from a
  preset, its editor, the assignments) were not built with FA1b; today schemes exist through the
  API only. FA1c builds them, and the override screens reuse its editor for the numbers.
- **Screens:** the teacher, on the class tests page of their section and subject: "This section's
  scheme", the numbers editable, then "Propose". The office: Exams › Assessment schemes ›
  Overrides, each with the section, subject, teacher, status and the numbers that differ from the
  scheme, then Approve or Reject.

## The recalculation preview (FA3b-2)

- **What it shows:** for one exam class with a term, not yet published, each student whose final
  mark, grade or pass changes: before → after. Nothing is stored and nothing is locked.
- **Which changes (default chosen here):** approving an override (`{ overrideId }`), and the office
  editing a scheme in use (`{ schemeId, content }`). Not assignment changes (they move a whole class
  and stay as today).
- **The endpoint:** `POST /exams/:id/classes/:examClassId/scheme-preview` in the exams module
  (it grades; the assessment module stays below it). Results-preview permission, as the publish
  check. 409 `PUBLISHED` if published.
- **The screens:** the override's Approve button and the scheme editor's Save show the preview
  first, for the class's open exam with a term (the latest), then "Apply". No such exam: no
  preview, a line says so.

## Tests

- FA3b-1: an approved override grades its section only; the others keep the default; proposed
  and out-of-date overrides block publish; a teacher of another section is refused; the "never
  change" test extended to an override edited after publish; golden files unchanged.
- FA3b-2: the preview's before equals the publish check's live numbers, its after equals what
  publishing would store once applied; nothing is written.
