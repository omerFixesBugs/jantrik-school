# Aliya madrasa support (plan, then build)

**Status: plan written and built in the same run (day run 30 Nov 2026), at the owner's request.**
The owner's brief: "Aliya madrasa support: institutes under the Bangladesh Madrasah Education
Board (BMEB), with Ibtedayi, Dakhil and Alim. Results are GPA like NCTB, with subjects such as
Quran Majid & Tajweed, Hadith, Arabic 1st and 2nd paper, Fiqh and Aqaid & Fiqh, and the general
subjects (Bangla, English, Mathematics, ICT, science or humanities groups). Every board rule must
be marked 'verify against a real Dakhil/Alim marksheet'."

This plan is the PR's first commit; the build follows in the same PR (a draft for the owner's
review; CLAUDE.md asks for approval before database work, but this PR changes no schema, and the
brief asks for plan and build together: AL-1). Decisions taken alone are **AL-1 to AL-18** at the
end; each is also in [decisions-pending.md](../decisions-pending.md) → "Aliya madrasa (day run
30 Nov 2026)", as "decided alone (day run 30 Nov 2026), for the owner to confirm".

**Every board rule in this plan is a default to verify against a real Dakhil/Alim marksheet**:
the subject lists of every class, the full and pass marks, which papers combine, the groups, the
4th subject and the grade bands. They are template data (each institute edits its own copy), and
nothing in the code knows the word "Aliya".

**Goal:** a platform admin can create an Aliya madrasa. It gets its classes (Ibtedayi 1–5,
Dakhil 6–10, Alim 1st and 2nd year) with Arabic names, its subjects (the Islamic subjects with
Arabic names, the general subjects as NCTB), Science and Humanities groups in Dakhil 9–10 and
Alim, Arabic 1st and 2nd paper graded together, the 4th subject, and GPA results exactly as an
NCTB school's.

**Architecture:** one more entry in `INSTITUTE_TYPES` (`packages/db/src/reference-data/templates.ts`),
reusing the NCTB grading scheme `BD_GPA_5` and the NCTB helpers for exam parts and two-paper
subjects. No migration, no new code path, no new label key, no UI change: everything an Aliya
madrasa needs is already data the engine reads.

---

## What exists today (checked on `main` at `79063f3b`, 30 Nov 2026)

- **Types are data.** `INSTITUTE_TYPES` has `COACHING`, `NCTB_SCHOOL_BN`, `NCTB_SCHOOL_EN` and
  (madrasa pack 1a) `QAWMI`. A type has a default locale, attendance mode, theme, `showHijri`
  (madrasa pack 1c), a grading scheme key, labels, study groups and class levels; a class level has
  `name_ar` and its subjects; a subject has `name_ar`, a study group, `optional` (the elective
  pool), a pass rule, parts (`components`) and combined pass marks (`passGroups`).
- **The NCTB machinery** (step 10, [exams.md](../exams.md)):
  - `BD_GPA_5`: A+ 80–100 (5), A 70–79 (4), A- 60–69 (3.5), B 50–59 (3), C 40–49 (2), D 33–39
    (1), F 0–32 (0); GPA capped at 5.00, the 4th subject adds its points above 2.00, a failed
    compulsory subject makes the GPA 0, two decimals cut (not rounded).
  - **1st and 2nd paper are one subject with two papers** (`twoPapers`): parts `P1`, `P2` (or
    `P1_CQ`, `P1_MCQ`, `P2_CQ`, `P2_MCQ`) and pass rule `COMBINED`, so the same kind is summed
    across papers and checked against one combined mark (Bangla and English in classes 9–10: 66 of
    200 written). The subject gets one grade and one grade point.
  - **Groups:** a subject with a study group is taken only by students of that group.
  - **The 4th subject:** subjects marked `optional` form the class's elective pool; per student and
    year (`student_subject_choices`) the office records which pool subjects they take and which one
    is the 4th. NCTB's Science group has Biology and Higher Maths in the pool.
  - Default parts (`nctbMarks`): none below class 6; 6–8 CQ 70 + MCQ 30 (English written 100); 9–10
    as 6–8, plus Bangla (two papers, CQ + MCQ) and English (two papers, written), ICT (MCQ 25 +
    practical 25) and the science subjects (CQ 50 + MCQ 25 + practical 25). Pass marks 33 %.
- **Provisioning** (`provisionTenant`, `packages/db/src/tenancy/provision.ts`) copies labels, the
  default scheme and bands, groups, classes (with `name_ar`), subjects (with `name_ar`, group,
  pool flag, pass rule), parts and combined pass marks. `show_hijri` and the theme are read from
  the type at run time (no copy needed). Exams → Setup → "Fill in NCTB defaults" fills subjects
  without parts from their own source template (any type).
- **Screens** already handle all of it: the report card shows each subject's Arabic name, its
  papers, grade and point, the 4th subject marked, the GPA with and without the 4th; labels come
  through `useLabel()`; the platform's institute form lists every active type from the database.
- **No type checks:** `packages/db/test/institute-type-scan.test.ts` already lists `ALIYA` among
  the planned keys, so the word may not appear in the API, the web app, the shared package or the
  db package outside its seed and reference data. This PR adds no allowance.

## Scope: which classes this phase builds (AL-2, AL-3)

| Stage (not stored, AL-11) | Classes (code)                                   | Subjects | Groups              | Default exam parts                |
| ------------------------- | ------------------------------------------------ | -------- | ------------------- | --------------------------------- |
| Ibtedayi                  | প্রথম–পঞ্চম শ্রেণি (`CLASS_1`–`CLASS_5`)         | yes      | —                   | none (as NCTB 1–5)                |
| Dakhil                    | ষষ্ঠ–অষ্টম শ্রেণি (`CLASS_6`–`CLASS_8`)          | yes      | —                   | yes (NCTB 6–8 defaults + Arabic)  |
| Dakhil                    | নবম, দশম শ্রেণি (`CLASS_9`, `CLASS_10`)          | yes      | Science, Humanities | yes (NCTB 9–10 defaults + Arabic) |
| Alim                      | আলিম ১ম বর্ষ, আলিম ২য় বর্ষ (`ALIM_1`, `ALIM_2`) | yes      | Science, Humanities | none (no HSC template to reuse)   |

**Why all twelve classes:** an Aliya madrasa runs most or all of them, and a class missing from
the template is a class the office must type in by hand with every subject. Classes and subject
lists are cheap data the institute edits.

**Why parts only for Dakhil 6–10:** exam parts (full and pass marks, papers) are where a wrong
default reaches a report card. For Dakhil the NCTB defaults of the same class are a reasonable
start (Dakhil is SSC's equivalent and shares its general books and its grading); the NCTB template
has no parts below class 6 and the repository has no HSC parts at all, so Ibtedayi and Alim get
none rather than a guess. The office sets them (Exams → Setup → subject parts), or a later PR fills
them in from a real marksheet. The demo and the tests are in Dakhil 10, where everything the brief
names meets: groups, the 4th subject and Arabic 1st + 2nd paper.

## The `ALIYA` type (template data)

- **Key** `ALIYA`, আলিয়া মাদ্রাসা / Aliya Madrasa; locale bn; attendance DAILY; theme `MADRASA`;
  **`showHijri: true`** (AL-9: an Aliya madrasa keeps Islamic dates as a Qawmi one does; each
  institute can switch it off under Setup → Calendar); scheme `BD_GPA_5` (AL-5).
- **Labels** (AL-8): the school labels, শ্রেণি / Class, বিষয় / Subject, শাখা, শিক্ষাবর্ষ, শিফট,
  বিভাগ / Group, শিক্ষার্থী, রোল. Aliya madrasas use school words (classes, subjects, groups), not
  jamaat and kitab. No new label key, so nothing to sweep.
- **Study groups** (AL-6): বিজ্ঞান / Science (`SCIENCE`), মানবিক / Humanities (`HUMANITIES`; older
  Dakhil marksheets call it সাধারণ / General). Mujabbid (Tajweed and Qiraat) and Business Studies
  are not templated: verify against a real Dakhil/Alim marksheet; an institute adds a group by hand.

### Classes and subjects (all to verify against a real Dakhil/Alim marksheet)

Classes have Arabic names: الصف الأول … الصف العاشر, العالم - السنة الأولى, العالم - السنة الثانية.
The Islamic subjects and Arabic have Arabic names; the general subjects (Bangla, English, …) have
none, as in the Qawmi template (AL-10).

| Subject (code)                                                                                                                    | Arabic                 | Classes                   | Parts (Dakhil)                                                  |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------- | --------------------------------------------------------------- |
| কুরআন মাজিদ ও তাজবীদ / Quran Majid and Tajweed (`QURAN_TAJWEED`)                                                                  | القرآن المجيد والتجويد | 1–12                      | CQ 70 + MCQ 30                                                  |
| হাদিস শরিফ / Hadith Sharif (`HADITH`)                                                                                             | الحديث الشريف          | 6–12                      | CQ 70 + MCQ 30                                                  |
| আকাইদ ও ফিকহ / Aqaid and Fiqh (`AQAID_FIQH`)                                                                                      | العقائد والفقه         | 3–10                      | CQ 70 + MCQ 30                                                  |
| ফিকহ ও উসূলুল ফিকহ / Fiqh and Usul al-Fiqh (`FIQH`)                                                                               | الفقه وأصول الفقه      | Alim                      | —                                                               |
| আরবি / Arabic (`ARB`), 1st and 2nd paper                                                                                          | اللغة العربية          | 1–12 (two papers in 6–10) | 1st paper 100 + 2nd paper 100, written, pass 66 of 200 together |
| বাংলা, ইংরেজি, গণিত (`BAN`, `ENG`, `MATH`)                                                                                        | —                      | 1–10 (BAN, ENG to 12)     | as NCTB (9–10: Bangla and English two papers)                   |
| বাংলাদেশ ও বিশ্বপরিচয়, বিজ্ঞান (`BGS`, `SCI`)                                                                                    | —                      | 3–8                       | as NCTB                                                         |
| তথ্য ও যোগাযোগ প্রযুক্তি (`ICT`)                                                                                                  | —                      | 6–12                      | as NCTB (9–10: MCQ 25 + practical 25)                           |
| Science group: পদার্থ, রসায়ন; জীববিজ্ঞান and উচ্চতর গণিত in the pool (`PHY`, `CHEM`, `BIO`, `HMATH`)                             | —                      | 9–12                      | as NCTB (CQ 50 + MCQ 25 + practical 25)                         |
| Humanities, Dakhil: ইসলামের ইতিহাস (`ISLAMIC_HISTORY`, التاريخ الإسلامي), বাংলাদেশ ও বিশ্বপরিচয় (`BGS_HUM`), বিজ্ঞান (`SCI_HUM`) |                        | 9–10                      | CQ 70 + MCQ 30                                                  |
| Humanities, Alim: ইসলামের ইতিহাস, বালাগাত ও মানতিক (`BALAGHA_MANTIQ`, البلاغة والمنطق), অর্থনীতি (`ECON`)                         |                        | Alim                      | —                                                               |

Per class:

- **Ibtedayi 1–2:** Quran Majid and Tajweed, Arabic, Bangla, English, Mathematics.
- **Ibtedayi 3–5:** the same plus Aqaid and Fiqh, Bangladesh and Global Studies, Science.
- **Dakhil 6–8:** Quran Majid and Tajweed, Hadith Sharif, Aqaid and Fiqh, Arabic (two papers),
  Bangla, English, Mathematics, Science, Bangladesh and Global Studies, ICT.
- **Dakhil 9–10:** compulsory Quran Majid and Tajweed, Hadith Sharif, Arabic (two papers), Aqaid
  and Fiqh, Bangla (two papers), English (two papers), Mathematics, ICT; Science group Physics,
  Chemistry, and Biology / Higher Maths (the pool: one compulsory, the other the 4th subject);
  Humanities group Islamic History, Bangladesh and Global Studies, Science.
- **Alim 1st and 2nd year:** compulsory Quran Majid and Tajweed, Hadith Sharif, Fiqh and Usul
  al-Fiqh, Arabic, Bangla, English, ICT; Science group Physics, Chemistry, and Biology / Higher
  Maths in the pool; Humanities group Islamic History, Balagha and Mantiq, Economics. No parts.

## Grading (AL-4, AL-5, AL-7)

- **The scheme is NCTB's `BD_GPA_5`**, not a copy: BMEB publishes Dakhil and Alim results on the
  same uniform GPA scale (A+ … F, 5.00, the 4th subject above 2.00). A copy would be one more set
  of numbers to keep in step. Verify the bands, the 4th-subject threshold and the two-decimal cut
  against a real Dakhil/Alim marksheet.
- **Arabic 1st and 2nd paper are combined** exactly as NCTB's Bangla and English: one subject
  `ARB` with papers `P1` and `P2` (written 100 each, no pass mark of their own) and the combined
  pass mark 66 of 200 (`COMBINED`). The subject gets one grade and one grade point, so a weak 1st
  paper is carried by a strong 2nd (25 + 45 = 70 passes; 25 alone would fail). If a real
  marksheet grades each paper on its own, the institute splits `ARB` into two subjects, or sets
  pass marks per paper with pass rule PER_COMPONENT: both are data.
- **The 4th subject:** Biology and Higher Maths form the Science group's pool, as NCTB's. The
  Humanities group has no pool in the template (as NCTB's). Verify against a real Dakhil/Alim
  marksheet which subjects may be the 4th.
- **What the NCTB machinery cannot express** (none needed by the template; recorded for later):
  - a subject that counts in the total marks but not in the GPA (graded but not counted);
  - a GPA averaged over two years (Alim's board result covers both years' syllabus; here each
    year's exams are their own);
  - a different 4th-subject threshold per group (only per scheme; a class can have its own scheme,
    so per class is possible);
  - board subject codes (101, 102 …) as their own column (the subject `code` is free text; board
    exports are out of scope).
    Everything else on the brief's list (papers combined or separate, oral or practical parts, groups,
    pools, bands) is data.

## Database

**No migration** (AL-12). Every column the template needs exists: `institute_types.show_hijri`
and `default_theme`, `template_class_levels.name_ar`, `template_subjects` (`name_ar`, group,
`is_optional`, `pass_rule`), `template_subject_components`, `template_subject_pass_groups`,
`template_study_groups`, the scheme tables. `seedTemplates` upserts the new type like the others
(it runs at every seed and in the test setups).

## Provisioning

Unchanged: `provisionTenant` already copies every field the template sets. A test provisions an
Aliya madrasa and checks the copy (labels, scheme, groups, classes with Arabic names, subjects with
group, pool flag, pass rule, papers and the combined pass mark).

## UI

**None needed** (AL-13). Labels are the school ones through `useLabel()`; the report card,
tabulation, marks entry and guardian views are mode-driven (GPA) and already show Arabic names,
papers and the 4th subject; the platform form lists the type from the database. One wording note
for the owner: Exams → Setup's "Fill in NCTB defaults" fills from the institute's own type template,
so for a madrasa it fills the madrasa's defaults; a neutral wording ("Fill in the template's
defaults") is a possible small follow-up, not done here. The dashboard's typical-exam marks stay
off for Aliya (AL-14).

## Tests (written first where they test new behaviour)

`packages/db/test/madrasa-aliya.test.ts`:

1. **The template's shape** (from `INSTITUTE_TYPES`, no database): the type's theme, locale, Hijri
   default, scheme and labels; the twelve class codes in order with Arabic names; the subject lists
   per stage; Arabic as two papers with `COMBINED` and 66 of 200; the Science pool; the groups;
   Dakhil 6–10 with parts on every subject and Ibtedayi and Alim with none.
2. **The verify markers:** in `templates.ts`, a "verify against a real Dakhil/Alim marksheet"
   marker in the same comment as each board topic: the subject lists, the full and pass marks,
   which papers combine, the groups, the 4th subject and the grade bands (at least six markers).
3. **Provisioning:** an Aliya institute (as the app role) gets the labels, `BD_GPA_5` with its
   seven bands, both groups, the twelve classes with Arabic names, and Dakhil 10's subjects with
   groups, pool flags, parts and combined pass marks as the template says.
4. **GPA results for a Dakhil class:** Dakhil 10's provisioned subjects, parts and pass groups,
   fed to `computeClassResults` with marks for six students: a capped 5.00 with the 4th subject,
   a 4th-subject bonus (4.18), Arabic passing only because both papers are added (25 + 45), a
   Humanities student who never takes the Science pool, a failed compulsory subject (GPA 0), and a
   failed 4th subject that adds nothing and fails nobody; merit places.
5. **The type scan** (`institute-type-scan.test.ts`) stays green with its allowances unchanged.

The existing tests that read the type list use `toMatchObject` (calendar, appearance), so a new
type changes none of them.

## Demo tenant (AL-15)

`aliya-madrasa`, দারুল হুদা আলিয়া মাদ্রাসা (a made-up name), type ALIYA, modules ATTENDANCE and
EXAMS, on phones nothing else uses: owner `01341000001` (অধ্যক্ষ), teacher `01341000002` (class
teacher of দশম শ্রেণি ক), guardians `01841000101`–`01841000111`. Sections ষষ্ঠ শ্রেণি ক (3
students), দশম শ্রেণি ক (6: four Science, two Humanities) and আলিম ১ম বর্ষ ক (2). The Science
students' 4th-subject choices are recorded. A **published half-yearly exam** (June 2026) for দশম
শ্রেণি in GPA mode shows: roll 1 a 5.00 (capped, with the 4th subject), roll 2 4.18 (the bonus),
roll 3 Arabic passed only by the two papers together, roll 4 a Humanities 3.50, roll 5 a failed
Hadith (GPA 0.00, F), roll 6 a failed 4th subject that changes nothing (4.00). Like the other demo
tenants it is skipped when its slug exists, so a second seed run skips it. Run only on the scratch
database, twice.

## Docs

- **`docs/aliya.md`** (new; linked from `docs/madrasa.md` and back): the type, classes and subjects,
  grading, groups and the 4th subject, what the engine cannot express, every board rule marked to
  verify.
- `docs/exams.md`: one line under Templates (the Aliya template's Dakhil parts).
- `docs/demo-accounts.md`: the Aliya madrasa's accounts and data.
- `docs/decisions-pending.md`: section "Aliya madrasa (day run 30 Nov 2026)".

## Playwright (AL-17)

`apps/web/e2e/aliya.spec.ts`: the Aliya owner signs in once (password), bn at 390 px: the class
list shows আলিম ১ম বর্ষ with its Arabic name; the published half-yearly's report card for roll 1
shows আরবি with اللغة العربية and both papers, the 4th subject marked, GPA ৫.০০; layout check. CI
runs it; it is never run locally.

## Out of scope

- Board registration, candidate lists and exports (BMEB), board subject codes.
- The JDC (Junior Dakhil Certificate) exam, and Ibtedayi's old board exam.
- Fazil and Kamil (university level; the sprint plan's M-5).
- The Mujabbid and Business Studies groups; default parts for Ibtedayi and Alim.
- A marhala/stage table (as MP-4): Ibtedayi, Dakhil and Alim are documented, not stored.

## Risks

- **A wrong default on a report card** (a subject, a pass mark, papers combined when the board
  grades them apart). Mitigation: every one is data the institute edits; each is marked to verify;
  the owner checks one real Dakhil and one Alim marksheet before an Aliya madrasa goes live.
- **A new type shifts an e2e expectation.** Checked: no spec counts types or institutes, the
  platform spec picks NCTB by value, and the demo uses phones no spec uses.

## Tasks

- [ ] T1. This plan (first commit).
- [ ] T2. Failing tests: `madrasa-aliya.test.ts` (shape, markers, provisioning, Dakhil GPA).
- [ ] T3. The `ALIYA` template; the tests pass; the type scan unchanged.
- [ ] T4. The demo tenant; seed twice on the scratch DB.
- [ ] T5. Docs; Playwright spec; gates per package; PR (draft), CI green.

## Decisions taken alone (day run 30 Nov 2026), for the owner to confirm

Each is the narrower or safer choice; each is also in decisions-pending.md. Every board rule is to
verify against a real Dakhil/Alim marksheet.

| #     | Decision                                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AL-1  | Plan and build in one PR, as the brief asks (CLAUDE.md wants approval first for database work; this PR has no migration). The PR stays a draft.                                                         |
| AL-2  | All twelve classes are templated: Ibtedayi 1–5, Dakhil 6–10, Alim 1st and 2nd year, each with its subjects.                                                                                             |
| AL-3  | Default exam parts only for Dakhil 6–10 (the NCTB defaults of the same class; the Islamic subjects CQ 70 + MCQ 30); none for Ibtedayi (as NCTB 1–5) and Alim (no HSC defaults to reuse).                |
| AL-4  | Arabic 1st and 2nd paper are one subject with two papers, written 100 each, combined pass mark 66 of 200 (as NCTB's English 9–10); one grade and one point.                                             |
| AL-5  | Grading reuses `BD_GPA_5` (same bands, 5.00 cap, 4th subject above 2.00, a failed compulsory subject gives 0, two decimals cut); no Aliya copy of the scheme.                                           |
| AL-6  | Groups: Science and Humanities (মানবিক; "General" on older marksheets) for Dakhil 9–10 and Alim. Mujabbid and Business Studies are not templated.                                                       |
| AL-7  | The 4th subject: Biology and Higher Maths in the Science group's pool (as NCTB); no pool for Humanities.                                                                                                |
| AL-8  | Labels: the school ones (শ্রেণি, বিষয়, শাখা …); no new label key.                                                                                                                                      |
| AL-9  | Theme `MADRASA`, locale bn, daily attendance, the Hijri date shown by default (type data, as QAWMI).                                                                                                    |
| AL-10 | Arabic names on every class, on the Islamic subjects and on Arabic; none on the general subjects.                                                                                                       |
| AL-11 | Plain class names (প্রথম … দশম শ্রেণি, আলিম ১ম/২য় বর্ষ), codes `CLASS_1`–`CLASS_10`, `ALIM_1`, `ALIM_2`; the stage is documented, not stored (as MP-4).                                                |
| AL-12 | No migration: every template column exists.                                                                                                                                                             |
| AL-13 | No UI change; the "Fill in NCTB defaults" wording is left as a possible follow-up.                                                                                                                      |
| AL-14 | The dashboard's typical-exam marks stay off for Aliya: `TYPICAL_EXAMS` is keyed by type (MP-31), and adding ALIYA would need a new scan allowance. They follow when that list moves into template data. |
| AL-15 | Demo `aliya-madrasa` (দারুল হুদা আলিয়া মাদ্রাসা), ATTENDANCE and EXAMS, phones 0134100000x and 018410001xx, a published half-yearly in GPA mode for দশম শ্রেণি.                                        |
| AL-16 | Out of scope: board registration and exports, JDC, Fazil and Kamil, the Mujabbid group, parts for Ibtedayi and Alim.                                                                                    |
| AL-17 | One Playwright spec (`aliya.spec.ts`, the owner, bn at 390 px), signing in once.                                                                                                                        |
| AL-18 | The "verify against a real Dakhil/Alim marksheet" markers: one per board topic in the template's comments, counted by a test; the same words in the docs and decisions.                                 |
