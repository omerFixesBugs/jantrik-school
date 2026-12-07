# Build program item 5: the full Hifz register

Branch `feature/hifz-register`. **Tier B:** four new tenant tables with the full checklist, new
routes and screens in module HIFZ, new print pages. No grant, policy, definer function or request
context on an existing table changes; no new module, money or auth. Decisions HR-1 to HR-n in
[decisions-pending.md](../decisions-pending.md) → "Build program item 5: the Hifz register",
decided alone (7 Dec 2026), for the owner to confirm.

## The owner's words

"Full Hifz register (Tier B unless it touches Tier C areas)." The scope is the matrix's Program-5
rows of [research/competitor-matrix.md](../research/competitor-matrix.md) → "2. Hifz register":
lokma counted, daily tilawat and remarks, the weekly shabina (Saturday to Friday), the monthly
report with a print, blank Hifz forms and class/week printouts with the ustad's signature line,
and the guardian view switchable by the madrasa. Not here: Hifz tests with merit lists (later).

Layouts no paper form in hand can decide are marked **(verify against a real madrasa's
register)** here, in the decisions and in the PR body.

## The grants check (why lokma has its own table)

`hifz_lessons` grants `jantrik_app` table-level `SELECT, INSERT` but **`UPDATE` by column**
(`20261129110100_hifz`). A `lokma` column there could be inserted but never changed without a new
column grant, a grant change on an existing table (Tier C). So lokma lives in a new table,
`hifz_lesson_prompts`, one row per lesson, written in the same request as the lesson and under the
lesson's version, lock and audit (HR-2). Nothing else touches an existing table.

## What is reused

- The lesson save (docs/hifz.md): `submissionId` replays, `baseVersion` conflicts (409
  `VERSION_CONFLICT` with the current row), `ON CONFLICT DO NOTHING` inserts, `FOR NO KEY UPDATE`
  locks, the halaqa rules (`NOT_ASSIGNED`, `NOT_A_HALAQA`, `SECTION_NOT_CURRENT`,
  `NOT_IN_HALAQA`), the date rules (`FUTURE_DATE`, the attendance settings' edit window,
  OWNER/ADMIN late edits audited `lateEdit`). Tilawat and shabina saves follow the same shape.
- The phone drafts (`lib/hifz/drafts.ts`, `day-controller.ts`): tilawat joins the day's draft as
  one more entry per student, sent by the same Save, kept and resent the same way.
- `AttendanceStatsService.percentByStudent` (exported for other modules) for days present.
- The print frame of the lesson-evaluation print and the documents' institute header (logo,
  names, address, phone; `GET /institute/profile/logo` is open to every role).

## Terms (HR-1)

| Term             | বাংলা           | Meaning                                                                                            |
| ---------------- | --------------- | -------------------------------------------------------------------------------------------------- |
| Mistake          | ভুল             | a wrong word, letter or harakat that was corrected                                                 |
| Stumble          | আটকা            | the student stopped or faltered and went on **by himself**, without being given the word           |
| Lokma (prompt)   | লোকমা           | the ustad (or the listener) **gave the word** so the student could go on: each prompt counts once  |
| Tilawat          | তিলাওয়াত       | the student's own daily recitation (what he recited, from–to), beside the lessons heard            |
| Shabina (weekly) | সাপ্তাহিক শবিনা | the week's recitation from memory in one sitting: paras set, paras recited, its lokma and mistakes |
| Remark           | মন্তব্য         | the ustad's word on the student for the day (with the tilawat) or the week (with the shabina)      |

**Old lessons:** before this item a stumble's wording was "where the student stopped and needed a
prompt", so an old আটকা count may include prompts. Old lessons have **no lokma row: "not recorded"**
(shown "—", লেখা হয়নি), never 0, and their stumbles stay as they were. No backfill.

## Tables (migration `20261207300000_hifz_register`)

All forced RLS with the wrapped `tenant_isolation` policy, composite keys `ON DELETE RESTRICT ON
UPDATE RESTRICT`, an index leading with `tenant_id`, `UNIQUE (tenant_id, id)`, **no DELETE**.

1. **`hifz_lesson_prompts`** (lokma): `lesson_id`, `lokma` smallint 0–99. `UNIQUE (tenant_id,
lesson_id)`; key `(tenant_id, lesson_id)` → `hifz_lessons (tenant_id, id)`. Grants `SELECT,
INSERT, UPDATE (lokma, updated_at)`. A missing row: not recorded.
2. **`hifz_tilawat_records`**: one per student and day. `student_id`, `section_id`,
   `record_date`, the span `para_from`, `page_from`, `para_to`, `page_to` (all NULL: no tilawat;
   pages optional: whole paras), `remark` (1–300), `recorded_by_id` → users, `version`,
   `last_submission_id`. `UNIQUE (tenant_id, student_id, record_date)`; index `(tenant_id,
section_id, record_date)`. Keys → students, sections. CHECKs: the span all NULL or both paras
   1–30, pages 1–30 or NULL, in order (the lessons' rule); remark length; version ≥ 1. A cleared
   record keeps its row with everything NULL (its version goes on). Grants `SELECT, INSERT, UPDATE
(para_from, page_from, para_to, page_to, remark, recorded_by_id, version, last_submission_id,
updated_at)`.
3. **`hifz_shabina_weeks`**: one per student and week. `student_id`, `section_id`, `week_start`
   (a Saturday: CHECK `extract(isodow from week_start) = 6`), `paras_set` 0–30, `paras_recited`
   0–`paras_set`, `lokma` 0–999, `mistakes` 0–999, `remark` (1–300), `recorded_by_id`, `version`,
   `last_submission_id`. `UNIQUE (tenant_id, student_id, week_start)`; index `(tenant_id,
section_id, week_start)`. `paras_set` 0 is "no shabina this week". Grants `SELECT, INSERT,
UPDATE (paras_set, paras_recited, lokma, mistakes, remark, recorded_by_id, version,
last_submission_id, updated_at)`.
4. **`hifz_settings`**: at most one row per institute (`UNIQUE (tenant_id)`), `guardian_view`
   boolean default true, `updated_by_id` → users (`ON DELETE SET NULL`). No row: the defaults (no
   backfill). Grants `SELECT, INSERT, UPDATE (guardian_view, updated_by_id, updated_at)`. A table
   of its own, not a column on an existing settings table (whose UPDATE may be granted by column).

Exit: all four `INSTITUTE` (`src/exit/tables.ts`). Audit (`src/exit/retention.ts`): lokma under
`hifz_lesson`; `hifz_tilawat` and `hifz_shabina` `MONEY_MARKS` (marks, 7 years like the lessons);
`hifz_settings` `NOT_YET_LISTED` (setup; 7 years until the database's two-year list names it).

## Rules in shared (`packages/shared/src/hifz-register.ts`, unit tested)

- `hifzWeekStart(date)`: the Saturday on or before a calendar date; `hifzWeekDates(start)`: the
  seven days Saturday to Friday. Dates are the institute's calendar dates (Asia/Dhaka, from the
  server's `todayIn`), never the device's.
- `hifzTilawatProblems(span)`, `hifzShabinaProblems(input)`: what the API and the CHECKs refuse.
- `hifzShabinaAccess({ weekStart, today, editWindowDays, isAdmin })`: never a week still to come;
  teachers from its Saturday until the edit window after its Friday; OWNER/ADMIN any begun week
  (late edits audited).
- `hifzMonthSummary({ month, lessons, tilawat, shabina, attendance })`: the monthly figures (HR-7):
  days present (present + late, from the attendance register; null while ATTENDANCE is off), sabaq
  days, days with any lesson, tilawat days, lessons by kind, mistakes, stumbles and lokma by kind
  and in total (lokma over the lessons where it was recorded, with the count not recorded), sabaq
  pages, the qualities, the last sabaq (day and span), and the shabina weeks **whose Friday falls
  in the month** (held weeks, paras set and recited, lokma, mistakes). Voided lessons never count.
- `hifzMonthDays(...)`: the month's days with any lesson, tilawat or remark, for the report's table.

## Routes (module HIFZ on every one)

| Route                                       | Who                                          | Does                                                                    |
| ------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------- |
| `PUT /hifz/lessons` (+ `lokma`)             | the halaqa's teachers, OWNER/ADMIN           | `lokma` 0–99, optional: left out = unchanged (HR-3)                     |
| `GET /hifz/halaqas/:sectionId/day` (+)      | the same                                     | each lesson's `lokma` (null: not recorded), each student's tilawat      |
| `PUT /hifz/tilawat`                         | the same                                     | one student's tilawat and remark of a day, idempotent, the lesson rules |
| `GET /hifz/halaqas/:sectionId/week?weekOf=` | the same                                     | Saturday–Friday: students, their lessons and tilawat, shabina, header   |
| `PUT /hifz/shabina`                         | the same                                     | one student's week, idempotent, `hifzShabinaAccess`                     |
| `GET /hifz/students/:id/month?month=`       | the student's halaqa teachers, OWNER/ADMIN   | the monthly report with the print header                                |
| `GET /hifz/settings`, `PUT /hifz/settings`  | OWNER/ADMIN                                  | the guardian view switch (audited)                                      |
| `GET /me/children/:id/hifz` (changed)       | GUARDIAN of that child, while the view is on | 403 `HIFZ_GUARDIAN_VIEW_OFF` when off (whatever the id); else as before |
| `GET /me/children/:id/hifz/month?month=`    | the same                                     | the monthly report, read only                                           |

The week and the month may be any begun or coming week/month of the current year to read (a blank
sheet for next week); writing follows the rules above. Another institute's ids are 404 (RLS).

## Screens (v3 kit; existing screens only gain fields in their own style)

- **The day (`/hifz?section=…`, the ustad's phone):** each lesson block gains a **লোকমা** stepper
  beside ভুল and আটকা (the same 44 px stepper); a fourth block per student, **তিলাওয়াত ও মন্তব্য**
  (para and page from–to, optional pages, a remark), saved by the student's Save and kept on the
  phone like the lessons. The header gains links: the week (শবিনা) and the printouts.
- **The week (`/hifz/week?section=…&weekOf=…`, new):** Saturday to Friday, a week back or forward
  (never past this week), a card per student by roll: the week's sabaq days and the shabina form
  (paras set, paras recited, lokma, mistakes as steppers, a remark), Save per student; conflicts as
  the day (keep mine / keep theirs). No phone drafts here (a weekly form, saved on the spot;
  a failed save keeps the form and says so).
- **The monthly report (`/hifz/students/[id]/month?month=…`, new; the guardian's
  `/children/[id]/hifz/month`):** the figures as tiles, the daily table, the shabina weeks, the
  remarks; a month back or forward (back to the year's start); **Print**: A4 portrait, the
  institute header (logo, name, address, phone), the student, halaqa and month (with the Hijri
  months when the institute shows Hijri dates), signature lines for the ustad (the halaqa's class
  teacher, by name) and the head (the profile's head title, e.g. মুহতামিম, else প্রতিষ্ঠান
  প্রধান). Linked from the student's report.
- **Printouts (`/hifz/print/day?section&date`, `/hifz/print/week?section&weekOf`, new):** A4
  landscape, the institute header, the halaqa, the date or week (with the Hijri date), the
  students by roll; blank by default ("blank form") or filled with what was saved (a switch); the
  ustad's signature line and the day printed. Day sheet: per student সবক, সবকি, আমুখতা (para,
  page, ভুল, লোকমা each), তিলাওয়াত, মন্তব্য. Week sheet: per student three lines (সবক, সবকি,
  আমুখতা) by the seven days, then শবিনা (set / recited / লোকমা) and মন্তব্য. **(verify against a
  real madrasa's register)**
- **Setup → হিফয (`/setup/hifz`, new tab while HIFZ is on, OWNER/ADMIN):** "Show Hifz to
  guardians" (on by default). Off: the child card's line goes, the child's Hifz pages say the
  madrasa does not show them.

## Tests

- **shared:** the week (every weekday to its Saturday, across a month and a year end, the Dhaka
  date of a late-evening UTC instant), the shabina access, the tilawat and shabina problems, the
  monthly figures on a hand-computed month (lessons of all kinds, a voided one, lessons with and
  without lokma, attendance, shabina weeks ending in and out of the month), the schemas.
- **db (`hifz-register-rls.test.ts`):** two institutes, no context, every grant (no DELETE, UPDATE
  only on the listed columns), one row per lesson / student-day / student-week / institute, the
  composite keys across institutes, the CHECKs (lokma range, span, Saturday, recited ≤ set,
  remark); `schema-safety` lists the tables; exit classification.
- **API e2e (`hifz-register.e2e-spec.ts`):** lokma saved, changed (version, audit), left out (kept),
  old lessons read null; tilawat save, replay, conflict, clear, the date and halaqa rules; the week
  and shabina (Saturday only, access, conflict, replay); the month report's figures; the settings
  (OWNER/ADMIN only, audited); the guardian on and off (403 for every guardian route, staff
  unaffected); the ustad of another halaqa 403, another institute's ids 404.
- **web unit:** tilawat drafts and the controller's tilawat entry (kept, sent, conflict, retry),
  the lokma form fields, the week form.
- **Playwright (`hifz-register.spec.ts`, CI only):** the ustad on a 360 px phone enters a day with
  lokma and tilawat, a shabina week, prints the monthly report; a guardian sees the month; the
  owner switches the guardian view off and the guardian cannot; the switch is put back after.

## Demo seed (`nur-madrasa`, cheap)

Lokma on the last five working days' lessons (older ones left "not recorded"), a tilawat record on
most days (a remark on some), and the shabina of the two whole weeks before this one for the
students with paras memorised. Deterministic, today left empty.

## Not in this item

Hifz tests with merit lists; a Hifz SMS (MP-21); offline drafts for the weekly shabina form; a
per-madrasa choice of the shabina day (the week is fixed Saturday to Friday).
