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
