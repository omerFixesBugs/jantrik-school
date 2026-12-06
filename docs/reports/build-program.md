# Build program: feature-complete against the market (from 6 Dec 2026)

The owner's brief of 6 Dec 2026: make Jantrik feature-complete against the market, starting with
Qawmi madrasas, building first and showing madrasas after. The spec is
[research/competitor-matrix.md](../research/competitor-matrix.md). Each item has its own plan in
`docs/plans` and its own PR(s); plans that follow the owner's list go ahead without waiting, with
decisions recorded with safe defaults. Tier A and B PRs are merged by Claude; Tier C PRs wait as
drafts for the owner.

One entry per item, added when the item is done.

## Step 0: the competitor matrix (done)

- **Done:** [research/competitor-matrix.md](../research/competitor-matrix.md): Sabaq, Bench
  Education, eShkul, Pipilika Soft and Shikkha read from their public pages; EdunoX could not be
  read (a parked domain and a refused listing).
- **PR:** the competitor matrix (docs, Tier A).
- **Waits for the owner:** nothing. Worth knowing: Sabaq covers every madrasa item of the program;
  no school product showed a madrasa feature.

## Item 1: the Qawmi structure (done, draft PR)

- **Done:** departments (বিভাগ in a Qawmi madrasa, স্তর elsewhere), a generic optional grouping of
  the classes with its setup tab, the class dialog's department and the class list grouped by
  department, and a students filter; the QAWMI template as four departments (নূরানী / মক্তব,
  নাযেরা, হিফযুল কুরআন, কিতাব) with real jamaats, the Hifz tracker on the Hifz jamaat
  (হিফয জামাত); the Hijri academic year as an option (QAWMI's default), proposing 1 Shawwal to the
  last day of Shaban in the year dialogs; the Hifz audit (the class's name was the problem: fixed
  in the data, and two texts now use the institute's words). Docs: [madrasa.md](../madrasa.md) →
  Departments, [calendar.md](../calendar.md) → The Hijri academic year,
  [database.md](../database.md), [exit.md](../exit.md), [hifz.md](../hifz.md); plan
  [plans/qawmi-structure.md](../plans/qawmi-structure.md).
- **PR:** [#75](https://github.com/omerFixesBugs/jantrik-school/pull/75) (Tier B, draft).
- **Waits for the owner:** decisions QS-1 to QS-16 ([decisions-pending.md](../decisions-pending.md)),
  above all the template names and subjects to verify with a Qawmi madrasa (QS-3, QS-4), the
  7-year audit retention of the two new entities until the database lists them (QS-12) and the
  new study-group word গ্রুপ (QS-13). A local reseed is needed to see the departments in the demo
  madrasa. Not done: Hijri-month fees (Tier C), a Hijri first year from the platform form.

## Item 2: daily lesson evaluation (done, draft PR)

- **Done:** the module LESSON_EVAL (unpriced); a subject's books (setup → books, never deleted);
  one mark a day per student, subject and book, GOOD, AVERAGE, WEAK or ABSENT in the institute's
  own words (renamable on the labels screen, with short forms); idempotent saves with conflicts,
  never a day to come, the teachers' 7-day window and OWNER/ADMIN late edits audited; the month
  grid at desk width and a day view on phones with marks kept on the phone and sent again; the
  A4 landscape print with the legend, the Hijri months and signature lines; the guardian's page and
  a line on the child's card; demo data in `nur-madrasa`. Docs:
  [lesson-evaluation.md](../lesson-evaluation.md), [database.md](../database.md),
  [exit.md](../exit.md), [demo-accounts.md](../demo-accounts.md); plan
  [plans/daily-lesson-evaluation.md](../plans/daily-lesson-evaluation.md).
- **PR:** [#76](https://github.com/omerFixesBugs/jantrik-school/pull/76) (Tier B, draft). Review
  round 1: the "no book (earlier)" sheet stays readable, rolls in ASCII digits, a left sheet's late
  answers change nothing on the phone, a deactivated section read only, distinct mark words, more
  tests (DL-16 to DL-18).
- **Waits for the owner:** the platform's switch for the module (DL-1, Tier C, draft PR
  [#77](https://github.com/omerFixesBugs/jantrik-school/pull/77) stacked on #76: until it is merged only a reseeded demo or a newly provisioned institute has it),
  decisions DL-1 to DL-18
  ([decisions-pending.md](../decisions-pending.md)), above all the demo book titles (DL-11) and the
  edit window (DL-5). A local reseed is needed to see it in the demo madrasa. Not done: daily SMS or
  WhatsApp results, off days on the grid, past years' sheets.
