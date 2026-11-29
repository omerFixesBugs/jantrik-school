# Sprint 2, madrasa pack phase 1: Qawmi classes and results, Hifz, Hijri dates (implementation plan)

**Status: detailed plan (night run 2026-11-29), written and built in the same run at the owner's
request.** The owner's brief of 29 Nov 2026 (priority 2) says: "Madrasa pack phase 1, from the plan
in docs/plans (#15). Detailed plan first, then build, split into PRs: a. Qawmi jamaat and
kitab-based classes, Befaq-style results (grades as data like the GPA rules; every default marked
'verify against a real Befaq marksheet'). b. Hifz tracker (sabaq, sabqi, amukhta, progress by
para, teacher entry on phone, guardian view). c. Hijri dates (display alongside Bangla/English
dates; adjustable by a day per institute, since local moon-sighting differs). RLS checklist for
every new table, review subagent per PR. Add a madrasa demo tenant to the seed (do not run it)."

It details the sprint-level plan [sprint-2-madrasa-pack.md](sprint-2-madrasa-pack.md) (#15): its
M0 (groundwork), M1 (types and division grading), M3 (Hifz) and M2 (Hijri). The owner's three
items are three PRs, built one after another, each reviewed before the next starts:

| PR  | Branch                                | Scope                                                          | Migrations band  |
| --- | ------------------------------------- | -------------------------------------------------------------- | ---------------- |
| 1a  | `feature/madrasa-1a-types-results`    | M0 (labels, Arabic names) + M1 (the Qawmi type, DIVISION mode) | `202611291000xx` |
| 1b  | `feature/madrasa-1b-hifz` (from main) | M3 (Hifz tracker) + the HIFZ module key                        | `202611291100xx` |
| 1c  | `feature/madrasa-1c-hijri`            | M2, as the owner narrowed it (display + a per-institute day)   | `202611291200xx` |

Decisions taken alone are **MP-1 to MP-30** at the end; each is also in
[decisions-pending.md](../decisions-pending.md) as "decided alone (night run 29 Nov 2026), for the
owner to confirm".

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this
> plan task by task (the night run forbids subagents; the coordinator runs the reviews). Steps use
> checkbox (`- [ ]`) syntax for tracking.

**CLAUDE.md, two notes.**

- CLAUDE.md lists only **coaching** and **NCTB school** as the launch types of the MVP. This pack
  adds a third, **QAWMI**, because the owner asked for it explicitly (the brief above). Nothing in
  it is a type check: the type is template data.
- CLAUDE.md asks for a plan and the owner's approval before any database change. The owner's brief
  asks for "detailed plan first, then build" in the same run, so this plan is the first commit of
  PR 1a and the build follows it. Every PR stays a draft for the owner's review; nothing merges.

**Goal:** a Qawmi madrasa can be created on the platform, gets its jamaats (classes) with their
kitabs (subjects) and Arabic names, enters marks as any school does and publishes Befaq-style
results (Mumtaz, Jayyid Jiddan, Jayyid, Maqbul, Rasib); its Hifz teachers record each student's
sabaq, sabqi and amukhta on a phone and guardians follow the para map; every madrasa sees the
Hijri date beside the Bangla and English ones, a day earlier or later if its own moon sighting
says so.

**Architecture:** the type is data (`templates.ts`), the division is data (a grading scheme with
named bands and a new result mode `DIVISION`), "Kitab" and "Jamaat" are labels, Arabic names are
optional columns, Hifz is a module (`HIFZ`) with two tenant tables under forced RLS, and the Hijri
date is a pure conversion in `packages/shared` over Umm al-Qura month data, shifted by the
institute's setting. No stored date ever becomes Hijri.

**Tech stack:** unchanged (NestJS, Prisma 7 / PostgreSQL 16, Next.js 16 with the v3 kit,
next-intl, zod 4, Vitest, Playwright). No new dependency.

---

## What exists today (re-verified on `main` at `491e580e`, 29 Nov 2026)

The sprint plan was written on 16 Nov at `7de4f5a`. Sprint 1 (P2 to P8a) has merged since; what it
cites was checked again:

- **Types are data.** `INSTITUTE_TYPES` in
  [`templates.ts`](../../packages/db/src/reference-data/templates.ts) has `COACHING`,
  `NCTB_SCHOOL_BN`, `NCTB_SCHOOL_EN` (lines 261–331) and one scheme, `BD_GPA_5` (76–100).
  `seedTemplates` upserts types, labels, groups, classes, subjects, parts and pass groups, then the
  document presets (P8, `document-presets.ts`; every type gets the eight every-type presets, so a
  Qawmi madrasa gets ID cards, admit cards and the marksheet bands with no new preset).
- **Provisioning** (`packages/db/src/tenancy/provision.ts`) copies labels, the default scheme and
  bands, groups, classes, subjects, parts and pass groups, and creates a `tenant_modules` row for
  **every** `ModuleKey` (the app role may insert module rows only then).
- **No type key in app code:** `grep` finds no `NCTB_SCHOOL`, `QAWMI` or `'COACHING'` in
  `apps/api/src` or `apps/web/src` (the theme preset `COACHING` is a different enum).
- **Labels:** `LABEL_KEYS` = class_level, section, academic_year, shift, study_group, student, roll
  (`packages/shared/src/setup-values.ts:39`). The web's `useLabel()(key, fallback)` falls back to
  the translated word when an institute has no row (`apps/web/src/lib/hooks.ts:94`), and
  `GET /setup/labels` falls back to the type's template label (`setup.service.ts:817`): **a new
  label key needs no backfill.**
- **Names:** `class_levels`, `subjects` and their templates have `name_bn`/`name_en` only.
- **Grading engine** (`packages/shared/src/exams.ts`): `subjectResult` gives each subject a band
  of its percentage (or the fail band, "grade point 0", `failBand`); `studentResult` has `GPA` and
  `MARKS` modes. `computeClassResults` (`exams-results.ts`) passes bands only in GPA mode, so MARKS
  results have no letters at all. `exam_result_mode` = GPA, MARKS.
- **Exam setup:** the exam form defaults the mode from `USUAL_RESULT_MODE[kind]`; the API requires
  `resultMode` on create (`createExamSchema`). Results, tabulation (and CSV), report cards, the
  marks preview, the guardian's results and the result SMS branch on `resultMode === 'GPA'`
  (`exam-results.service.ts` 343, 565; `mark-sheet.service.ts` 785; `exam.service.ts` 677 prefills
  the attendance window from the previous **GPA** exam; `result-sms.service.ts` 231;
  `print-pages.tsx`, `report-card.tsx`, `child-results-summary.tsx`, `exams/page.tsx`).
- **Bands** (`grade_bands`, `grade_band_templates`): min, max, letter, point; CHECK
  `grade_point >= 0`. GradeBandView = {minPercent, maxPercent, letter, gradePoint}.
- **Modules:** `module_key` = CORE, ATTENDANCE, FEES, EXAMS. `platform_set_module` **upserts** the
  row (`ON CONFLICT … DO UPDATE`, migration `20261022010000`), and the module guard reads only rows
  with `enabled = true` (`tenant-access.service.ts:53`). **A new key needs no backfill** (the
  sprint plan's `platform_backfill_module_rows()` is not needed): an institute without a row has
  the module off, and the platform switch creates the row. Billing has one price column per module
  and the S3 rule ([backlog.md](../backlog.md), "Module keys for the sprint 1 features"): new keys
  must be priced before the first paid invoice.
- **Calendar:** dates are Gregorian; the dashboard shows the Bangla calendar date
  (`formatBanglaCalendarDate`, `format.ts:140`, used in `dashboard/page.tsx` 154 and 453).
  Node 24's ICU knows `islamic-umalqura`, `islamic-civil` and `islamic`, which disagree by a day
  (the sprint plan's note), and its Bangla era word is wrong ("যুগ").
- **Attendance and marks** already have the patterns Hifz needs: whole-sheet idempotent saves
  (`submissionId`, `baseVersion`, 409 `VERSION_CONFLICT`), drafts on the phone, section teachers
  (`section_teachers`), guardians' `/me/children/:id/...` routes and `/children/[id]/...` pages.
- **e2e:** CI seeds `jantrik_e2e` with the demo and runs all of Playwright. No spec counts
  institutes, types or demo tenants: `platform.spec.ts` picks `NCTB_SCHOOL_BN` by value and checks
  lists with `toContainText`; the shared teacher `01911000999` is in Shapla and Alo only.
- **docs/database.md** holds two copies of itself on `main` (line 929 runs into a second
  "# Database guide"); 1a adds its section to the second (current) copy and leaves the clean-up to
  a docs PR (noted in the report).

## Global constraints (all three PRs)

- **Every Befaq or board default** (marhala and jamaat names, kitab lists, full and pass marks,
  division bands, the fail rule) carries the words **"verify against a real Befaq marksheet"** in
  this plan, in the reference data's comments and in the decisions.
- **No institute-type checks** in `apps/api/src` or `apps/web/src`: a code-scan test (1a) fails if
  any `institute_types.key` other than ones that are also theme preset names appears there.
- **Every new tenant table** (1b, 1c): `tenant_id`, `@@unique([tenantId, id])`, composite
  `ON UPDATE RESTRICT` foreign keys to tenant tables, an index leading with `tenant_id`, `ENABLE` +
  `FORCE ROW LEVEL SECURITY`, the wrapped `tenant_isolation` policy
  (`(SELECT app_current_tenant_id())`), explicit minimal grants, CHECKs, an entry in the
  schema-safety snapshots and an isolation test (database.md → "Checklist").
- **Arabic text** (`name_ar`) is display only: never an identifier, never searched, shown in Noto
  Naskh Arabic with `dir="rtl" lang="ar"` on its own element. The UI stays bn/en.
- **Digits:** division names and marks follow the existing rules; para and page numbers are counts
  (Bangla digits in bn); Hijri day and year are dates (Bangla digits in bn).
- **Strings** through next-intl keys in bn and en; screens use the v3 kit; light theme first and
  good on a 360–390 px phone (never forced dark).
- **Audit** every write to marks-like data (Hifz lessons, para status) and to settings.
- **Tests first** for business logic (division results, Hifz rules, the Hijri conversion).

## Review focus (per PR, for the review subagent)

1. **1a, wrong results.** A failed kitab must give Rasib whatever the average; an absent kitab
   fails; an incomplete student has no division and no place; GPA and MARKS exams are unchanged
   (their tests stay green untouched). Bands are read from the snapshot after publish.
2. **1a, type logic.** The code scan; the type is chosen only by the platform form's value.
3. **1a, e2e drift.** The new type and demo tenant change no existing spec's expectations.
4. **1b, Hifz entries doubled or lost** (the sprint plan's review focus 3): one live lesson per
   student, day and kind; a retry with the same `submissionId` is answered, not doubled; a stale
   `baseVersion` gets 409 with the current lesson; another halaqa's teacher gets 403; a guardian of
   another child 404.
5. **1b and 1c, RLS** of every new table, as `jantrik_app` in two institutes.
6. **1c, a wrong date.** The conversion matches ICU's Umm al-Qura for every day of the table; the
   adjustment is −1, 0 or +1 only; outside the table nothing is shown (never a guess).

---

## PR 1a: Qawmi jamaats and kitabs, Befaq-style results

### 1a. What it adds

- **The `QAWMI` institute type** (MP-1), default locale bn, attendance DAILY, theme `MADRASA`,
  scheme `QAWMI_DIVISION`, labels (MP-3): class_level **জামাত / Jamaat**, subject **কিতাব /
  Kitab**, the rest as schools (শাখা, শিক্ষাবর্ষ, শিফট, বিভাগ, শিক্ষার্থী, রোল). No study groups.
- **Its template** (MP-10), all "verify against a real Befaq marksheet":
  - Ibtidaiyyah classes 1–5 (প্রথম–পঞ্চম শ্রেণি): Quran (ORAL 100), Diniyat, Bangla, English,
    Mathematics (WRITTEN 100), Urdu from class 3.
  - The Hifz department **হিফযুল কুরআন / Hifzul Quran** (Hifz and Tajweed, ORAL 100), so 1b has a
    class to track.
  - The Darse Nizami jamaats, each named after its main kitab, with `name_ar`: মীযান, নাহবেমীর,
    হেদায়াতুন্নাহু, কাফিয়া, শরহে বেকায়া, জালালাইন, মেশকাত, দাওরায়ে হাদীস. Their kitabs as
    subjects with `name_ar` (e.g. মীযানুস সরফ ميزان الصرف, কুদূরী مختصر القدوري, সহীহ বুখারী
    صحيح البخاري), each WRITTEN 100 with pass marks 33.
  - The marhala (Ibtidaiyyah … Takmil) is not a table in phase 1 (MP-4): the jamaats are ordered
    class levels; [madrasa.md](../madrasa.md) lists which marhala each belongs to (verify).
- **The `QAWMI_DIVISION` scheme** (MP-5 to MP-7): bands with names as data, "verify against a real
  Befaq marksheet":

  | Letter (key)  | বাংলা            | العربية | Percent | Point (ordinal, not shown) |
  | ------------- | ---------------- | ------- | ------- | -------------------------- |
  | Mumtaz        | মুমতায           | ممتاز   | 80–100  | 4                          |
  | Jayyid Jiddan | জায়্যিদ জিদ্দান | جيد جدا | 65–79   | 3                          |
  | Jayyid        | জায়্যিদ         | جيد     | 50–64   | 2                          |
  | Maqbul        | মাকবুল           | مقبول   | 33–49   | 1                          |
  | Rasib         | রাসিব            | راسب    | 0–32    | 0 (the fail band)          |

  `rounding_mode` NONE, `gpa_max` 4, `optional_bonus_above` NULL, `default_result_mode` DIVISION.

- **Result mode `DIVISION`** (MP-5): each kitab passes or fails on its own pass marks (as today)
  and gets the band of its own percentage; the student's division is the band of the **percentage
  of the total**; any failed or absent kitab gives the fail band (Rasib) and "failed"; an
  incomplete student has none. No GPA, no 4th subject (every subject counts the same, as MARKS).
  Merit (MP-9): passed first, then total marks, then roll; GPA keys are ignored.
- **Band names** (MP-6): `grade_bands` and `grade_band_templates` gain `name_bn`, `name_en`,
  `name_ar` (nullable). A band shows its name in the UI language, else its letter; GPA bands keep
  no names (unchanged display). The tabulation, report card, marks preview, guardian results, CSV
  and SMS use one helper, `bandLabel(letter, bands, locale)`.
- **The scheme's default mode** (MP-8): `grading_schemes.default_result_mode` (nullable, GPA or
  DIVISION). A new exam of a kind usually graded (half-yearly, annual, pre-test, test, other) gets
  it; class and model tests stay MARKS; the admin can change it on the form.
- **Labels and Arabic names (M0, MP-3, MP-11):** `subject` joins `LABEL_KEYS` (template default
  বিষয় / Subject for the existing types, কিতাব / Kitab for Qawmi). `name_ar` (nullable, ≤ 120
  characters, must contain an Arabic letter) on `template_class_levels`, `template_subjects`,
  `class_levels` and `subjects`; the setup forms get an optional "Arabic name"; lists and the report
  card show it beside the Bangla name. The `teacher` label (Ustad) waits (MP-3).
- **The demo madrasa** (MP-12): `nur-madrasa`, "নূরুল উলূম কওমি মাদ্রাসা", type QAWMI, modules
  ATTENDANCE and EXAMS, two jamaats with sections (মীযান ক, হেদায়াতুন্নাহু ক), the Hifz class with
  one halaqa, an owner (মুহতামিম) and an ustad, about twelve students with guardians, and a
  published annual exam in DIVISION mode for মীযান (all five divisions present, one Rasib by a
  failed kitab).

### 1a. Database

Migrations (band `202611291000xx`; each created with `migrate dev --create-only` against the
scratch DB, renamed into the band, hand-written SQL appended):

1. **`20261129100000_madrasa_arabic_names`**

   ```sql
   ALTER TABLE template_class_levels ADD COLUMN name_ar TEXT;
   ALTER TABLE template_subjects     ADD COLUMN name_ar TEXT;
   ALTER TABLE class_levels          ADD COLUMN name_ar TEXT;
   ALTER TABLE subjects              ADD COLUMN name_ar TEXT;
   -- per table: NULL, or 1–120 characters with at least one Arabic letter and no control chars
   ALTER TABLE <t> ADD CONSTRAINT <t>_name_ar_check CHECK (
     name_ar IS NULL OR (char_length(name_ar) BETWEEN 1 AND 120
       AND name_ar ~ '[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]'
       AND name_ar !~ '[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩]'));
   ```

   Grants: unchanged (table-level grants cover new columns; `jantrik_admission`'s column grants on
   `class_levels` stay as they are, so the public admission form never sees `name_ar`; the
   schema-safety snapshot proves it).

2. **`20261129100100_exam_result_mode_division`**: `ALTER TYPE exam_result_mode ADD VALUE
'DIVISION';` alone (a new enum value cannot be used in the transaction that adds it).

3. **`20261129100200_division_grading`**

   ```sql
   ALTER TABLE grade_band_templates ADD COLUMN name_bn TEXT, ADD COLUMN name_en TEXT, ADD COLUMN name_ar TEXT;
   ALTER TABLE grade_bands          ADD COLUMN name_bn TEXT, ADD COLUMN name_en TEXT, ADD COLUMN name_ar TEXT;
   -- each name NULL or 1–40 characters; name_ar as above (Arabic letter)
   ALTER TABLE grading_scheme_templates ADD COLUMN default_result_mode exam_result_mode;
   ALTER TABLE grading_schemes          ADD COLUMN default_result_mode exam_result_mode;
   ALTER TABLE <both> ADD CONSTRAINT <t>_default_result_mode_check
     CHECK (default_result_mode IS NULL OR default_result_mode IN ('GPA', 'DIVISION'));
   ```

   No new table, so no new RLS; the four tenant tables keep their policies and grants. Existing
   rows: NULL everywhere (unchanged behaviour). No backfill.

Prisma: `nameAr String? @map("name_ar")` on the four models; `nameBn/nameEn/nameAr` on both band
models; `defaultResultMode ExamResultMode? @map("default_result_mode")` on both scheme models;
`DIVISION` in `ExamResultMode`.

### 1a. Shared (`packages/shared`)

- `exams.ts`: `EXAM_RESULT_MODES` + `DIVISION`; `DEFAULT_MERIT_ORDER.DIVISION =
['TOTAL_MARKS', 'ROLL']`; `studentResult` gains `{ mode: 'DIVISION'; subjects; bands;
roundingMode }`; `newExamResultMode(kind, schemeDefault)`; `bandLabel(letter, bands, locale)`;
  `GradeBandView` (exams-api) gains `nameBn`, `nameEn`, `nameAr`.
- `exams-results.ts`: `computeClassResults` passes bands to subjects in GPA **and** DIVISION mode,
  branches on the mode for the student result; `meritPositions` already ignores GPA keys outside
  GPA; `resultSmsText` gives "বিভাগ: মুমতায, প্রাপ্ত নম্বর ৪৫০/৫০০ (৯০%)" in DIVISION mode.
- `setup-values.ts`: `LABEL_KEYS` + `subject`. `setup.ts`: `nameAr` (optional, nullable, trimmed,
  ≤ 120, an Arabic letter, no control or bidi characters) on class level and subject create/update
  (not on study groups); `SetupClassLevel`/`SetupSubject` views carry `nameAr`.
- `exams-api.ts`: `GradingSchemeView` and its update schema carry `defaultResultMode`; the
  tabulation carries the bands it used.

### 1a. API (`apps/api`)

Routes keep their modules and guards; nothing new is public.

- **Setup** (CORE, OWNER/ADMIN): `POST/PATCH /setup/class-levels`, `/setup/subjects` accept
  `nameAr`; lists return it; audit rows include it. `GET/PUT /setup/labels` gain `subject`.
- **Exams** (EXAMS): `POST/PATCH /exams` accept `DIVISION`; the grading-scheme view and `PATCH`
  carry `defaultResultMode`; results (preview, publish, tabulation and CSV, report cards, marks
  preview, guardian results, result SMS) handle DIVISION: bands with names in every view that
  shows letters, the CSV's grade columns in DIVISION too (names in the CSV's language). The
  attendance-window prefill looks at the previous **graded** exam (GPA or DIVISION).
- **Provisioning** copies `name_ar`, band names and `default_result_mode`.

### 1a. Web (`apps/web`)

- Exams: the form's mode select offers **বিভাগ (ডিভিশন) / Division**; its default comes from the
  default scheme (`newExamResultMode`). Tabulation, report card, marks preview and the guardian's
  results show the division name (bn/en) and the Arabic name on the report card's grading key; no
  GPA columns in DIVISION. The grading screen shows band names and edits the default mode.
- Setup: classes and subjects get the optional Arabic name field (`dir="rtl" lang="ar"`, Noto
  Naskh Arabic) and show it beside the name; the labels screen lists "Subject".
- The subject label sweep (MP-3): the setup subjects screen, exam setup (subject marks, the exam's
  subjects), marks entry, tabulation, report cards and the guardian's result card say
  `label('subject', …)` instead of a fixed "বিষয়/Subject"; their keys move to `{subject}`
  parameters. A unit test lists those keys and fails if a listed key says বিষয়/Subject literally.

### 1a. Seed

`packages/db/src/seed/demo.ts` gets a third entry, `nur-madrasa`, with `seedMadrasaExams`
(`demo-madrasa.ts`) and its own phones (`01331000001` owner, `01331000002` ustad, guardians
`018310001xx`), none used by a spec. Like the others it is skipped when the slug exists, so the
seed reruns cleanly. It is run only on the scratch DB (`jantrik_s27m1a_test`), twice, never on
`jantrik`, `jantrik_test` or `jantrik_e2e` (CI seeds the latter itself).

### 1a. Tasks (TDD; commit and push after each)

- [ ] **T1. The plan** (this file), the PR as a draft.
- [ ] **T2. Shared: DIVISION results.** Failing tests first in `exams.test.ts` and
      `exams-results.test.ts`: a clean Mumtaz, each band edge (79.99 → Jayyid Jiddan, 80 →
      Mumtaz), a failed kitab with a Mumtaz average → Rasib and failed, an absent kitab → Rasib, an
      incomplete student → no division and no place, merit by total then roll with GPA keys
      ignored, subjects keep their own bands, mixed full marks (percent of the total), and GPA and
      MARKS outcomes unchanged. Then `bandLabel`, `newExamResultMode`, `resultSmsText`.
- [ ] **T3. Migrations and schema** (the three above), `db:generate`, drift check; DB tests for the
      CHECKs (`name_ar` with no Arabic letter refused, a bidi override refused, a 121-character name
      refused, `default_result_mode = 'MARKS'` refused) and the schema-safety snapshot unchanged.
- [ ] **T4. Templates and provisioning.** Failing test first in `provision.test.ts`: a QAWMI
      institute gets the Jamaat/Kitab labels, the MADRASA theme, the QAWMI_DIVISION scheme with five
      named bands and `default_result_mode` DIVISION, the jamaats and kitabs with Arabic names and
      WRITTEN 100/33 parts; an NCTB school's copy is unchanged apart from the new `subject` label.
      A template test checks every Qawmi default is commented "verify against a real Befaq
      marksheet" (the file's comment block) and that names are unique per class.
- [ ] **T5. The code-scan test** (`packages/db/test/institute-type-scan.test.ts`): no
      `INSTITUTE_TYPES` key (except ones that are also `ThemePreset` values) in `apps/api/src` or
      `apps/web/src`.
- [ ] **T6. API.** Failing e2e tests first (`apps/api/test/exams-division.e2e-spec.ts`): create a
      DIVISION exam, enter and lock marks, publish; the snapshot, tabulation (and CSV), report card,
      guardian result and SMS preview carry the division; a teacher still sees only their sheets.
      `setup` tests for `nameAr` (saved, returned, audited, refused when not Arabic) and the
      `subject` label.
- [ ] **T7. Web.** Exam form, results screens, setup fields, the label sweep, i18n bn/en; unit
      tests for `bandLabel` use and the swept keys.
- [ ] **T8. Seed** the demo madrasa; run it twice on the scratch DB; `docs/demo-accounts.md`.
- [ ] **T9. Playwright** `apps/web/e2e/madrasa.spec.ts` (signs in once per file, as the madrasa
      owner): bn at 390 px, the classes page says "জামাত" and shows an Arabic name, a kitab list,
      the published annual's tabulation and a report card with "মুমতায" and "রাসিব"; en at 1366 px
      shows "Mumtaz"; layout checks.
- [ ] **T10. Docs** (`docs/madrasa.md` new; `exams.md` DIVISION; `database.md`; decisions), the
      gates per package, push, CI green.

### 1a. Risks

- **A wrong band edge or fail rule on a report card** is visible to guardians. Mitigation: all
  values are data the institute can change (bands are read-only in the UI today, but the scheme is
  the institute's copy); every default is marked "verify against a real Befaq marksheet"; the owner
  checks one real marksheet before release.
- **The label sweep misses a screen** and a madrasa sees "বিষয়". Mitigation: the swept-keys test;
  the sweep covers the screens a Qawmi office uses for results (setup, exams, report cards).
- **A new demo tenant shifts an e2e expectation.** Mitigation: verified above; new phones only;
  the madrasa spec signs in once.

---

## PR 1b: the Hifz tracker

Branch `feature/madrasa-1b-hifz` from `main` after 1a merges (or stacked on 1a if the coordinator
says so). Migrations band `202611291100xx`.

### 1b. Model

- **A halaqa is a section** of a class level whose new flag `tracks_hifz` is true (the Qawmi
  template's Hifzul Quran class sets it; any institute can set it on any class, so a school with a
  Hifz wing works the same). Its teachers are the section's teachers (`section_teachers`). No
  halaqa table.
- **The owner's terms** (MP-16): **sabaq** (the new lesson heard today), **sabqi** (the recent
  lessons, usually the current para so far), **amukhta** (older memorised paras, elsewhere
  "manzil"). One live lesson per student, day and kind.
- **Positions** (MP-17): para 1–30 and page within the para, on the 15-line mushaf (about 20
  pages a para; pages 1–30 accepted, verify with a Hafizia); lines optional for sabaq.
- **Para progress** (MP-20): a row per student and para that is IN_PROGRESS or MEMORIZED (a
  missing row is not started). A sabaq marked "completes the para" sets MEMORIZED in the same
  transaction; the office or the halaqa's teacher can set a para's state by hand (a student who
  joins with paras already memorised). The last revision of a para is read from the lessons.

### 1b. Database

1. **`20261129110000_module_key_hifz`**: `ALTER TYPE module_key ADD VALUE 'HIFZ';` alone.
2. **`20261129110100_hifz`**:
   - `class_levels.tracks_hifz boolean NOT NULL DEFAULT false`;
     `template_class_levels.tracks_hifz` likewise.
   - Enums `hifz_lesson_kind` (SABAQ, SABQI, AMUKHTA), `hifz_quality` (GOOD, FAIR, WEAK, REPEAT;
     MP-18), `hifz_para_state` (IN_PROGRESS, MEMORIZED), `hifz_lesson_status` (ACTIVE, VOID).
   - **`hifz_lessons`** (tenant): id, tenant_id, student_id, section_id, lesson_date `date`, kind,
     para_from, page_from (nullable), para_to, page_to (nullable), lines (nullable), quality,
     mistakes, stumbles (আটকা), note (≤ 300), completes_para (false), heard_by_id (users),
     version (1), last_submission_id uuid, status (ACTIVE), voided_at, voided_by_id, void_reason,
     created_at, updated_at.
     - FKs `(tenant_id, student_id) → students`, `(tenant_id, section_id) → sections`, both
       `ON DELETE RESTRICT ON UPDATE RESTRICT`; `heard_by_id`, `voided_by_id` → users RESTRICT.
     - CHECKs: paras 1–30, pages 1–30, `(para_from, coalesce(page_from,0)) <= (para_to,
coalesce(page_to,99))`, lines 1–600, mistakes and stumbles 0–99, note length, sabaq spans at
       most two paras, `completes_para` only on SABAQ, void fields all set exactly when VOID.
     - Unique `(tenant_id, student_id, lesson_date, kind) WHERE status = 'ACTIVE'`; indexes
       `(tenant_id, section_id, lesson_date)`, `(tenant_id, student_id, lesson_date DESC)`.
     - Grants: `SELECT, INSERT` + `UPDATE (para_from, page_from, para_to, page_to, lines, quality,
mistakes, stumbles, note, completes_para, heard_by_id, version, last_submission_id, status,
voided_at, voided_by_id, void_reason, updated_at)`; **no DELETE**.
   - **`hifz_para_status`** (tenant): id, tenant_id, student_id, para (1–30), state,
     memorized_on (`date`, set exactly when MEMORIZED), weak (false), updated_by_id, timestamps.
     Unique `(tenant_id, student_id, para)`; FK to students; grants `SELECT, INSERT, UPDATE (state,
memorized_on, weak, updated_by_id, updated_at)`; no DELETE.
   - Both: `ENABLE` + `FORCE ROW LEVEL SECURITY`, policy `tenant_isolation` with
     `(SELECT app_current_tenant_id())` in USING and WITH CHECK, schema-safety entries, isolation
     tests (`packages/db/test/hifz-rls.test.ts`: two institutes, every grant, no DELETE, the
     unique live lesson, the CHECKs).
3. Platform: `PLATFORM_MODULES` + `HIFZ`; `platform_set_module`'s list + `HIFZ` (CREATE OR
   REPLACE, same signature). **No price column or invoice line yet** (MP-14): HIFZ joins the S3
   billing change in backlog.md (before the first paid invoice); until then it is free.

### 1b. API (module HIFZ on every route)

| Route                                    | Who                                        | Does                                                                                    |
| ---------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------- |
| `GET /hifz/halaqas`                      | TEACHER (own), OWNER/ADMIN (all)           | current-year sections of `tracks_hifz` classes, with today's counts                     |
| `GET /hifz/halaqas/:sectionId/day?date=` | the halaqa's teachers, OWNER/ADMIN         | students by roll, the day's lessons, each kind's last position (prefill), versions      |
| `PUT /hifz/lessons`                      | the halaqa's teachers, OWNER/ADMIN         | one student's lesson for a date and kind; `submissionId`, `baseVersion` (null for new)  |
| `POST /hifz/lessons/:id/void`            | OWNER/ADMIN                                | void with a reason (the para map is recomputed if it completed a para)                  |
| `GET /hifz/students/:id`                 | the student's halaqa teachers, OWNER/ADMIN | the 30-para map, last 30 days, pace (pages a week) and a projected completion           |
| `PUT /hifz/students/:id/paras/:para`     | the student's halaqa teachers, OWNER/ADMIN | set a para's state (initial state, corrections)                                         |
| `GET /hifz/overview?date=`               | OWNER/ADMIN                                | per halaqa: students, sabaq heard today, missing; weak paras; amukhta overdue (30 days) |
| `GET /me/children/:id/hifz`              | GUARDIAN of that child (else 404)          | the para map and the last 30 days, read only                                            |

Rules: dates not in the future; a teacher only within `attendance_settings.edit_window_days`
(admins any past date); the student must be enrolled in that section in the year of the date
(422 `NOT_IN_HALAQA`); a retry with the same `submissionId` is answered from the row (`replayed:
true`, no audit); a stale `baseVersion` → 409 `VERSION_CONFLICT` with the current lesson; every
write and void is audited (`hifz_lessons`, `hifz_para_status`). Lock order: the student's
`hifz_para_status` rows are taken after the lesson row, always in para order.

### 1b. Web

- **`/hifz`** (teacher, phone first, 360 px): today's halaqa, a card per student with yesterday's
  positions filled in, three blocks (সবক / সবকি / আমুখতা), para and page steppers (Bangla digits
  accepted), quality chips, mistakes and stumbles steppers, a "para complete" switch on sabaq, Save
  per student; drafts kept on the phone (`jantrik.hifz:<user>:<tenant>:<section>:<date>`) as
  attendance does; the connection screen counts them.
- **`/hifz/students/[id]`**: the 30-cell para map (memorised, in progress, weak, not started),
  the last 30 days, pace and projection.
- **`/hifz/overview`** (OWNER/ADMIN) and a dashboard tile when HIFZ is on.
- **Guardian:** `/children/[id]/hifz` and a line on the child's card ("আজ সবক: ৭ পারা, পৃষ্ঠা
  ১২–১৩").

### 1b. Seed

The demo madrasa (from 1a) gets HIFZ on, its Hifz halaqa's ustad, five Hifz students with para
states (one at 12 paras, one at 29) and two weeks of lessons. Run twice on the scratch DB only.

### 1b. Tasks

- [x] T1. Shared `hifz.ts`: positions, the para map from rows, pace and projection (tests first:
      weekly off days and holidays excluded from the pace; a voided lesson ignored).
- [x] T2. Migrations, schema, RLS tests, schema-safety entries.
- [x] T3. API service and controller, e2e tests first (retry, conflict, 403, 404, void, para
      complete, guardian, module off → 422 `MODULE_DISABLED`).
- [x] T4. Platform: the HIFZ switch (shared list, the function, the platform form's checkbox).
- [x] T5. Web pages, drafts, i18n; Playwright `hifz.spec.ts` (ustad at 360 px, guardian at 390 px;
      one sign-in each per file, phones of their own).
- [x] T6. Seed, docs (`docs/hifz.md`, database.md, platform.md), gates, CI.

Built on `feature/madrasa-1b-hifz`, stacked on 1a (#47). Choices the build made where this plan
left one open: MP-33 to MP-43 in [decisions-pending.md](../decisions-pending.md) (a stored
NOT_STARTED, the completing sabaq named on the para, 403 for a module that is off, …).

### 1b. Risks

- **Two devices, one student:** the version check and the drafts' conflict prompt (as marks).
- **Para map drift:** recomputed from rows on void; a test voids a completing sabaq.
- **Billing:** HIFZ is free until the S3 billing change; the platform screen says so.

---

## PR 1c: Hijri dates

Branch `feature/madrasa-1c-hijri`. Migrations band `202611291200xx`. The owner's line: the Hijri
date **displayed beside** the Bangla and English dates, **adjustable by a day per institute**
(−1, 0, +1). Hijri holidays, a platform month-confirmation duty and Hijri fees are not in this
phase (the sprint plan's M2 had them; they wait for the owner, MP-27).

### 1c. The conversion (MP-24, MP-25)

Weighed:

- **ICU at run time** (`Intl.DateTimeFormat` with `islamic-umalqura`): no data to keep, but each
  browser and phone ships its own ICU (Android WebViews and older iPhones may lack or differ in
  Islamic calendars), the three Islamic calendars disagree by a day, and the Bangla output is wrong
  ("যুগ"). The server and a phone could show different dates.
- **The arithmetic (tabular) calendar:** the same everywhere, but it drifts up to two days from the
  sighted calendar, which a ±1 adjustment cannot always fix.
- **The sprint plan's month-start table kept by platform admins:** the most exact, but it needs a
  monthly duty the owner did not ask for.
- **Chosen: Umm al-Qura month lengths as data in `packages/shared`** (`hijri.ts`), generated once
  from Node's ICU for 1440–1480 AH (2018–2058) and checked by a test against ICU for every day of
  that range. One pure function, `hijriDate(isoDate, adjustDays)`, the same on the server and on
  every device; our own month names (bn/en/ar) and era word (হিজরি / AH). **Bangladesh base:**
  Bangladesh's national moon-sighting committee usually starts a month one day after Saudi Arabia
  (Ramadan and both Eids in 2023–2025), so the shown date is Umm al-Qura's date of the previous
  day, then the institute's adjustment (verify with the Islamic Foundation's announcements). Past
  the table, nothing is shown.

### 1c. Database

**`20261129120000_calendar_settings`**:

- `institute_types.show_hijri boolean NOT NULL DEFAULT false` (template data; QAWMI true).
- **`calendar_settings`** (tenant; ≤ 1 per institute, written when an admin first saves, defaults
  in code until then, as `student_settings`): id, tenant_id (unique), show_hijri boolean,
  hijri_adjust_days smallint `CHECK (hijri_adjust_days BETWEEN -1 AND 1)`, updated_by_id,
  timestamps. RLS enabled + forced, `tenant_isolation`, grants `SELECT, INSERT, UPDATE (show_hijri,
hijri_adjust_days, updated_by_id, updated_at)`, no DELETE; schema-safety and an isolation test.

### 1c. API and web

- `GET /setup/calendar`, `PUT /setup/calendar` (CORE, OWNER/ADMIN; audited): `{ showHijri,
hijriAdjustDays }`, the default `showHijri` from the type until saved.
- `/me/context` carries `calendar: { showHijri, hijriAdjustDays }` for every member (guardians too),
  so every screen formats alike.
- Web: `useHijri()`; the dashboard's date line ("২৯ নভেম্বর ২০২৬ · ১৪ অগ্রহায়ণ ১৪৩৩ · ৮ জমাদিউস
  সানি ১৪৪৮ হিজরি"), the attendance register's day, the holidays list, the guardian's dashboard;
  `/setup/calendar` with the switch, the −1/0/+1 control and a live "today is …" preview.
- Tests: the conversion against ICU for every day; month edges; −1/+1 across a month end; outside
  the table → null; bn digits; RLS; roles; Playwright (`hijri.spec.ts`, the madrasa owner: switch
  the adjustment and see the dashboard move by a day; an NCTB school sees no Hijri date by default).

### 1c. Tasks

- [ ] T1. `scripts/gen-hijri-table.mjs` (dev only) and `hijri.ts` with its tests, first failing.
- [ ] T2. Migration, schema, RLS test, provisioning (the type default), schema-safety.
- [ ] T3. API (setup and context) with e2e tests first.
- [ ] T4. Web, i18n, Playwright; seed: the demo madrasa shows Hijri.
- [ ] T5. Docs (`docs/calendar.md`), gates, CI.

### 1c. Risks

- **One day off** on some months for some institutes: that is what the adjustment is for; the
  setting's help says "match your area's announcement".
- **Table end (2058):** a test fails ten years before the end, reminding us to extend it.

---

## New and changed tables at a glance

| Table                                   | PR  | Kind   | Change                          | Grants (jantrik_app)   |
| --------------------------------------- | --- | ------ | ------------------------------- | ---------------------- |
| `template_class_levels`                 | 1a  | global | `name_ar`                       | S (unchanged)          |
| `template_subjects`                     | 1a  | global | `name_ar`                       | S (unchanged)          |
| `class_levels`                          | 1a  | tenant | `name_ar`                       | unchanged (S I U D)    |
| `subjects`                              | 1a  | tenant | `name_ar`                       | unchanged              |
| `grade_band_templates`, `grade_bands`   | 1a  | both   | `name_bn`, `name_en`, `name_ar` | unchanged              |
| `grading_scheme_templates`, `…_schemes` | 1a  | both   | `default_result_mode`           | unchanged              |
| `exam_result_mode` (enum)               | 1a  | —      | + `DIVISION`                    | —                      |
| `module_key` (enum)                     | 1b  | —      | + `HIFZ`                        | —                      |
| `class_levels`, `template_class_levels` | 1b  | both   | `tracks_hifz`                   | unchanged              |
| `hifz_lessons`                          | 1b  | tenant | new                             | S I, U by column, no D |
| `hifz_para_status`                      | 1b  | tenant | new                             | S I, U by column, no D |
| `institute_types`                       | 1c  | global | `show_hijri`                    | S (unchanged)          |
| `calendar_settings`                     | 1c  | tenant | new (≤ 1 per institute)         | S I, U by column, no D |

## Decisions taken alone (night run 29 Nov 2026), for the owner to confirm

Each is the narrower or safer choice; each is also in decisions-pending.md.

| #     | Decision                                                                                                                                                                                                                                                    |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MP-1  | Only the **QAWMI** type in phase 1 (the sprint plan's M-4 had four). Aliya, Hafizia and Nurani wait; a Qawmi madrasa with a Hifz department turns HIFZ on (1b).                                                                                             |
| MP-2  | **No module key in 1a:** Qawmi classes and results sit in CORE and EXAMS; HIFZ comes with 1b, where its routes are. No backfill function (verified unneeded).                                                                                               |
| MP-3  | Labels: `subject` added (Qawmi: কিতাব / Kitab), class_level জামাত / Jamaat. `teacher` (Ustad) waits (it would touch staff, attendance and exams screens). The student label stays শিক্ষার্থী (the sprint plan's ছাত্র is male-only; girls' madrasas exist). |
| MP-4  | **No marhala table** in phase 1: jamaats are ordered class levels; docs/madrasa.md lists their marhala (verify against a real Befaq marksheet).                                                                                                             |
| MP-5  | **DIVISION** = the band of the percentage of the total; every kitab passes on its own pass marks; **any failed or absent kitab gives Rasib** whatever the average (verify against a real Befaq marksheet).                                                  |
| MP-6  | Band names are data (`name_bn`, `name_en`, `name_ar` on bands); the letter is the band's English name and its key.                                                                                                                                          |
| MP-7  | The fail band stays "the band with grade point 0" (no `fail_letter` column); division bands carry ordinal points 4–0, never shown.                                                                                                                          |
| MP-8  | `grading_schemes.default_result_mode` (GPA or DIVISION): graded kinds get it on the new-exam form; class and model tests stay MARKS; editable per exam.                                                                                                     |
| MP-9  | Merit under DIVISION: passed first, then total marks, then the lower roll (as MARKS).                                                                                                                                                                       |
| MP-10 | The Qawmi template: classes 1–5, Hifzul Quran, Mizan to Dawrah-e-Hadith with their kitabs; every kitab WRITTEN 100, pass 33 (Quran and Hifz ORAL 100) — all to verify against a real Befaq marksheet.                                                       |
| MP-11 | Arabic names: optional `name_ar` on classes and subjects, ≤ 120 characters, at least one Arabic letter, no control or bidi characters; display only.                                                                                                        |
| MP-12 | The demo madrasa `nur-madrasa` with ATTENDANCE and EXAMS (no FEES demo data); own phones in the 0133/0183 ranges.                                                                                                                                           |
| MP-13 | Three PRs in the order a, b, c, each after the previous one's review.                                                                                                                                                                                       |
| MP-14 | HIFZ is a module key with the platform switch, **free until the S3 billing change** (no price column or invoice line in 1b).                                                                                                                                |
| MP-15 | A halaqa is a section of a class with `tracks_hifz`; its teachers are the section's teachers.                                                                                                                                                               |
| MP-16 | The owner's terms: sabaq, sabqi, amukhta; one live lesson per student, day and kind.                                                                                                                                                                        |
| MP-17 | Positions: para + page (1–30) on the 15-line mushaf, lines optional (verify with a Hafizia).                                                                                                                                                                |
| MP-18 | Quality: four fixed levels (ভালো, মোটামুটি, দুর্বল, আবার শোনাতে হবে); a per-institute scale later.                                                                                                                                                          |
| MP-19 | Lessons are voided with a reason (OWNER/ADMIN), never deleted; a teacher edits within the attendance edit window.                                                                                                                                           |
| MP-20 | Para state rows (IN_PROGRESS, MEMORIZED); a sabaq marked "completes the para" sets MEMORIZED in the same transaction; staff may set states by hand.                                                                                                         |
| MP-21 | No Hifz SMS in phase 1; guardians see the app.                                                                                                                                                                                                              |
| MP-22 | Who: the halaqa's teachers write their halaqa; OWNER/ADMIN any and void; guardians read their own children (404 otherwise).                                                                                                                                 |
| MP-23 | Hifz assessments (para tests) and the completion certificate wait for a later phase.                                                                                                                                                                        |
| MP-24 | Hijri conversion: Umm al-Qura month data in `packages/shared` (generated from ICU, tested against it), never ICU at run time; nothing past the table.                                                                                                       |
| MP-25 | The Bangladesh base is Umm al-Qura's date of the previous day (verify), then the institute's −1/0/+1.                                                                                                                                                       |
| MP-26 | Hijri shows on the dashboard, the attendance register's day, holidays and the guardian dashboard; on by default for QAWMI (type data), off for the others.                                                                                                  |
| MP-27 | No Hijri holidays, no platform month confirmation, no Hijri fees in phase 1.                                                                                                                                                                                |
| MP-28 | `calendar_settings` is a new small table (≤ 1 per institute), defaults in code until saved.                                                                                                                                                                 |
| MP-29 | e2e safety: the demo madrasa's people use phones no spec uses; no spec counts institutes or types (checked).                                                                                                                                                |
| MP-30 | The plan and the build in one run (the owner's brief), against CLAUDE.md's "approval first": each PR stays a draft for the owner.                                                                                                                           |

## Self-review

- Spec coverage: (a) jamaats, kitabs, Befaq-style results as data, every default marked → 1a;
  (b) sabaq, sabqi, amukhta, para progress, phone entry, guardian view → 1b; (c) Hijri beside
  Bangla/English, per-institute day → 1c; RLS checklist for each new table (1b: two, 1c: one);
  a review per PR (the coordinator); the demo madrasa → 1a (extended in 1b and 1c).
- Not planned on purpose: Aliya/Hafizia/Nurani types, marhala table, board registration,
  donations, boarding, Hijri holidays (MP-1, MP-4, MP-27; the sprint plan's M4–M6).
