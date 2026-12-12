# Homework and the class diary: detailed plan for HW0 and HW1 (build program item 10b)

**Status: built in one PR (8 Dec 2026), Tier C, stacked last on the open chain #78 → #80 → #81 →
#82 → #84 → #88.** The sprint-level plan is [homework-diary.md](homework-diary.md) (29 Nov 2026).
The owner said on 6 Dec 2026 that plans following the program list go ahead without waiting; every
choice below is recorded in [decisions-pending.md](../decisions-pending.md) → "Build program item
10b" as **decided alone (8 Dec 2026), for the owner to confirm**. HW2 (photos), HW3 (the evening
SMS, the unread count) and HW4 (checking homework) are not in this PR.

**Why Tier C:** the new module redefines the SECURITY DEFINER function `platform_set_module`
(CLAUDE.md → Merge policy: definer functions). Everything else (one new tenant table, its trigger
functions, routes and screens) would be Tier B.

## Facts re-checked on the base (`feature/donor-chanda` at `f359d4eb`, 8 Dec 2026)

The sprint plan's file:line references moved since 29 Nov; the ones this PR relies on:

- `section_teachers` `schema.prisma:1739`, `section_subject_teachers` `:1808`,
  `student_subject_choices` `:1834`; subjects carry `is_optional` and `study_group_id`
  (`:1230`). Sections have `(tenant_id, id, class_level_id)` unique (the composite keys below).
- **No date a child joined a section exists:** `enrolments` has one row per student and year
  (`:1476`) whose `section_id` is overwritten on a move, and no section history table. The plan's
  "dated from the child's enrolment in it" (HW-11, HW-23) cannot be built as written (below).
- The latest `platform_set_module` is `20261207100200_platform_module_payroll` (list ATTENDANCE …
  PAYROLL); `20261207400000_donor_chanda` and the later migrations on the base do not redefine it.
- `noticeVisibleTo` `packages/shared/src/notices.ts:72`; the notices' SQL form is
  `NoticesService.visibleWhere()`; guardians' children are their ACTIVE, not deleted children's
  current-year enrolments (`NoticesService.viewer()`).
- Attendance settings: `weekly_off_days` (default `[5]`, Friday) and `edit_window_days` (default 0)
  `schema.prisma:1670-1672`; `AttendanceSettingsService.load()` / `nonWorkingDays()` give today, the
  window, off days and holidays (Hifz uses them, `apps/api/src/hifz/hifz.service.ts`).
- Drafts: the newest phone screens are `lib/hifz/day-controller.ts` (a form per entry, explicit
  Save, retries every 15 s and on `online`, conflicts, the last 5 unanswered submission ids) and
  `lib/lesson-eval/sheet-controller.ts`; `RegisterController` is the original.
- The guardian dashboard's child card is `apps/web/src/app/(app)/dashboard/page.tsx:1272`; the
  `/dashboard` budget is 313 KB (`apps/web/perf/budget.json`); a dashboard piece loads with
  `next/dynamic` as `components/devices/dashboard-alerts.tsx` does.
- `LABEL_KEYS` `packages/shared/src/setup-values.ts:39-65`, `LABEL_KEY_MODULES` `:72`.
- The class routine (item 9) was on `main` (#92), not on this base: the diary does not use it.
  (It came down the chain with `main` later on 8 Dec 2026, merged into this branch; still unused.)

## HW0: the module key

- `20261207900000_module_key_diary`: `ALTER TYPE module_key ADD VALUE 'DIARY'`, alone (a new enum
  value cannot be used in the transaction that adds it). No backfill.
- `20261207900200_platform_module_diary`: `platform_set_module` from its latest definition
  (payroll's) with `'DIARY'` added to the list; nothing else in its body changes; `SET ROLE
jantrik_platform` and `CREATE OR REPLACE` keep its owner and grants.
- `PLATFORM_MODULES` and `UNPRICED_MODULES` + `DIARY` (`packages/shared/src/platform.ts`);
  `ModuleKey` + `'DIARY'` (`api.ts`); the platform's word ডায়েরি / Diary (`platformInstitutes.modules`).
- `@RequireModule('DIARY')` on every diary route; every diary page is gated by its nav item
  (module DIARY); the guardian's child line and page show nothing while the module is off.
- **Tests:** `platform-institutes.test.ts` (switched on for an institute made before it, the audit
  lines, the function's list equals `PLATFORM_MODULES`), `platform-billing.test.ts` (no invoice
  line, the same total), the API e2e (the platform switches the routes on and off).

## HW1: the table

One migration, `20261207900100_diary_entries`. One new tenant table; no policy, grant, column or
function on an existing table changes.

**`diary_entries`**: one entry of a section's diary.

| Column                                                | Type                                     | Note                                                       |
| ----------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| `id`, `tenant_id`                                     | uuid                                     | UUIDv7; `UNIQUE (tenant_id, id)`                           |
| `section_id`, `class_level_id`                        | uuid                                     | → `sections (tenant_id, id, class_level_id)`               |
| `subject_id`                                          | uuid NULL                                | → `subjects (tenant_id, id, class_level_id)`; NULL general |
| `entry_date`                                          | date                                     | the day it is for (the institute's calendar)               |
| `kind`                                                | `diary_entry_kind` (HOMEWORK, CLASSWORK) |                                                            |
| `body`                                                | text                                     | plain text, 1–2000 characters, not only spaces             |
| `due_on`                                              | date NULL                                | HOMEWORK only, the day after `entry_date` to 30 days after |
| `status`                                              | `diary_entry_status` (LIVE, WITHDRAWN)   | default LIVE                                               |
| `withdrawn_at`, `withdrawn_by_id`, `withdrawn_reason` | timestamptz, uuid → users, text          | all set exactly when WITHDRAWN; reason 3–300 (trimmed)     |
| `created_by_id`, `updated_by_id`                      | uuid → users                             | the author; the last writer                                |
| `edited_at`                                           | timestamptz NULL                         | the last change of text or due day after the first save    |
| `version`, `last_submission_id`                       | int ≥ 1, uuid                            | the conflict check and idempotent retries                  |
| `created_at`, `updated_at`                            | timestamptz(3)                           |                                                            |

- **Keys**, all `ON DELETE RESTRICT ON UPDATE RESTRICT`: `(tenant_id)` → tenants;
  `(tenant_id, section_id, class_level_id)` → sections; `(tenant_id, subject_id, class_level_id)` →
  subjects (not checked when `subject_id` is NULL), so a subject is of the section's class;
  `created_by_id`, `updated_by_id`, `withdrawn_by_id` → users.
- **One live entry per section, subject, day and kind:** partial unique indexes
  `diary_entries_one_live_subject (tenant_id, section_id, subject_id, entry_date, kind) WHERE status
= 'LIVE' AND subject_id IS NOT NULL` and `diary_entries_one_live_general (tenant_id, section_id,
entry_date, kind) WHERE status = 'LIVE' AND subject_id IS NULL` (two indexes instead of `NULLS NOT
DISTINCT`, which the Prisma schema cannot state, as `lesson_evaluations` does). Index
  `(tenant_id, section_id, entry_date)` for the day, the week, the guardian and the overview.
- **CHECKs:** `diary_entries_body` (1–2000 characters and a non-space character),
  `diary_entries_due` (NULL, or HOMEWORK and `entry_date < due_on <= entry_date + 30`),
  `diary_entries_withdrawn` (WITHDRAWN ⇔ when, who and a reason of 3–300 characters after trimming),
  `diary_entries_version` (≥ 1).
- **Triggers** (invoker plpgsql, `search_path` pinned, EXECUTE revoked from PUBLIC):
  `diary_entries_insert_guard`: created LIVE at version 1 and never dated after the institute's
  today (its timezone, `clock_timestamp()`, as the bazar ledger); `diary_entries_update_guard`: a
  WITHDRAWN entry is final (nothing changes any more), and the section, class, subject, day, kind,
  author and creation time never change (also for the owner and raw SQL).
- **RLS** forced with the wrapped `tenant_isolation` policy. **Grants** `SELECT, INSERT` and
  `UPDATE (body, due_on, status, withdrawn_at, withdrawn_by_id, withdrawn_reason, updated_by_id,
edited_at, version, last_submission_id, updated_at)`; **no DELETE** (withdrawn, never deleted).
- **Exit:** INSTITUTE (`src/exit/tables.ts`). **Audit entity** `diary_entry`: `NOT_YET_LISTED`
  (7 years until the database's two-year list names it, as the other new setup-like entities).
- **Labels:** `diary_homework` (বাড়ির কাজ / Homework) and `diary_classwork` (ক্লাসের পড়া / Class
  notes), template labels for every institute type, listed on the labels screen while DIARY is on;
  no backfill (the code's default is the fallback).
- **Tests:** `packages/db/test/diary-rls.test.ts` (two institutes, no context, every grant, no
  DELETE, one live entry per key with and without a subject, a withdrawn one frees its key, the
  composite keys across institutes and classes, the CHECKs, the triggers); `schema-safety.test.ts`
  lists the table; `exit-classification.test.ts`.

## HW1: rules (`packages/shared/src/diary.ts`, unit-tested)

- `diaryDateAccess(date, {today, year, editWindowDays, isAdmin})`: never a future day
  (`FUTURE_DATE`), never outside the section's year (`OUTSIDE_YEAR`); teachers today and the edit
  window before; OWNER/ADMIN any earlier day of the year (`lateEdit`).
- `diaryDueRange(date)`: the day after to 30 days after; `nextWorkingDay(date, weeklyOffDays,
holidays)`: the first day after `date` that is neither a weekly off day nor a holiday (at most
  60 days ahead, else the day after).
- `diaryVisibleTo(entry, child)`: LIVE; the child ACTIVE, not deleted, enrolled this year in the
  entry's section; a general note, or a subject the child takes (compulsory; an optional one only
  when chosen; a study group's only for that group). Applied in SQL by `DiaryService`.
- Body: trimmed, 1–2000 characters (`DIARY_BODY_MAX`); a withdrawal reason 3–300.

## HW1: routes (module DIARY on every one)

| Route                              | Who                                            | Does                                                                                 |
| ---------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| `GET /diary/sections`              | TEACHER (theirs), OWNER/ADMIN (all)            | today; current-year active sections with what the caller may write and today's posts |
| `GET /diary/day?sectionId&date`    | the section's writers and readers, OWNER/ADMIN | the day's entries (every subject), date access, next working day, "also post to"     |
| `PUT /diary/entries`               | writers of the pair, OWNER/ADMIN               | one entry, idempotent per `submissionId`, `baseVersion` conflicts                    |
| `POST /diary/entries/:id/withdraw` | writers of the pair, OWNER/ADMIN               | with a reason; off every guardian's page; a second one changes nothing               |
| `GET /diary/week?sectionId&from`   | the section's teachers (any subject), O/A      | seven days of the section's entries (withdrawn ones marked), printable               |
| `GET /diary/overview?date`         | OWNER/ADMIN                                    | per section: assigned subjects and whether each got an entry that day                |
| `GET /me/children/:id/diary?to`    | GUARDIAN of that child (404 otherwise)         | seven days to `to` (default today), by day; homework due in the next 7 days          |
| `GET /me/children/:id/diary/today` | GUARDIAN of that child (404 otherwise)         | today's counts (subjects with homework, with class notes) for the dashboard line     |

- **Who writes** (HW-3 as changed): the section's teachers (`section_teachers`, any of them) any
  subject of the section and general notes; a subject's teachers of that section
  (`section_subject_teachers`) that subject; OWNER/ADMIN any. Anyone else 403 `NOT_ASSIGNED`.
  **Who reads a section** (HW-25): the same people plus every subject teacher of the section (they
  see the other subjects too). ACCOUNTANT and STAFF without TEACHER get 403 from the role guard.
- **Errors:** another institute's or an unknown section, subject or entry 404; a section not of
  the current year 422 `SECTION_NOT_CURRENT`; a deactivated section 422 `SECTION_INACTIVE`, subject
  422 `SUBJECT_INACTIVE` (writes only; a withdrawal still works); `FUTURE_DATE` / `OUTSIDE_YEAR`
  422, `EDIT_WINDOW_CLOSED` 403; due day on class notes 422 `DUE_NOT_ALLOWED`, outside the range
  422 `DUE_OUT_OF_RANGE`; a lock wait over 5 s 409 `BUSY` (the global filter).
- **Saving** (as `PUT /lesson-eval/entries`): the live entry of the key locked `FOR NO KEY
UPDATE`; a retry with its `submissionId` is answered from the row (`replayed: true`), also when
  the entry was withdrawn since (answered with the withdrawn entry); a stale `baseVersion`, or a
  `baseVersion` for a key with no live entry, or a second first post: 409 `VERSION_CONFLICT` with
  the current entry (or `entry: null`); the insert is `ON CONFLICT DO NOTHING`. The same text and
  due day again changes only the submission id (no version, no audit). A change after the first
  save sets `edited_at`.
- **Audit:** `diary_entry` CREATE (section, subject, day, kind, due, the body's length, `lateEdit`),
  UPDATE (due before and after, the body's length before and after, `lateEdit`), UPDATE with
  `status: WITHDRAWN` and the reason. Never the body.

## HW1: screens (v3 kit, phone first, bn and en)

- **`/diary`** (nav ডায়েরি, group academic, OWNER/ADMIN/TEACHER): today's list, a card per
  section with the subjects the caller writes there (+ সাধারণ নোট) and what was posted today; a
  card opens the day. OWNER/ADMIN also get the overview link. A pending draft on this phone is
  shown on its pair.
- **The day** (`/diary?section=&date=`): the date with a day back and forward (never past today),
  the entries of the day (every subject: a co-teacher sees the others'), and per writable pair the
  composer: kind chips (the institute's two words), the text box with a character count, due-day
  chips (পরের কর্মদিবস, কাল, or pick a date within the range; homework only), **also post to** (the
  caller's other sections of the class where they write that subject), Save. Status always shown:
  kept on this phone / sending / couldn't send, trying again / saved at 10:42; a conflict says who
  changed it and when, with keep mine / keep theirs. Withdraw opens a dialog asking the reason.
- **Drafts on the phone** (`lib/diary/drafts.ts`, `lib/diary/day-controller.ts`, the Hifz
  pattern): every keystroke kept in `localStorage` under
  `jantrik.diary:<user>:<tenant>:<section>:<subject|general>:<date>:<kind>` (ids, the text and the
  due day only), removed when the server confirms that exact `submissionId` or after 7 days; a
  pending draft is sent when its day opens; retried every 15 s and when the phone is back online;
  a conflict that says the same as the server, or the phone's own earlier save whose answer was
  lost, settles silently. The page warns before closing with unsent work; the "can't reach the
  server" screen counts diary drafts too.
- **`/diary/week?section=&from=`**: a section's seven days for staff, by day and subject,
  withdrawn ones struck through with the reason, a print button (A4 portrait, the institute's
  name, the section and the week; HW-19).
- **`/diary/overview?date=`** (OWNER/ADMIN, HW-18): per section the subjects with a subject
  teacher and whether each got homework or class notes that day, the general note, sections with
  nothing, sections without any subject teacher (a link to setup); a weekly off day or a holiday
  says so.
- **`/children/[id]/diary?to=`** (guardian): the week to that day, today first, each entry with
  the subject (Arabic name beside it when set), the kind in the institute's word, the text as
  typed (`dir="auto"`, links as text, line breaks kept), the due day, the teacher's name as the
  institute typed it and an "edited" mark; "due soon" (homework due in the next 7 days) on top; a
  week back and forward.
- **The child card** on the guardian dashboard: one line, "আজকের ডায়েরি: বাড়ির কাজ ৩টি, ক্লাসের পড়া ২টি",
  and the way to the page, **only when there is something today**: nothing while loading, on an
  error or when empty (no skeleton, no space taken), loaded with `next/dynamic` after the card
  renders.

## Tests

- **Shared:** `diary.test.ts` (date access, due range, `nextWorkingDay` across a weekly off day
  and a holiday, `diaryVisibleTo`: current year, inactive child, withdrawn entry, elective chosen
  and not, study group, general note, another section).
- **DB:** `diary-rls.test.ts`, the platform switch and billing tests (above).
- **API e2e** `apps/api/test/diary.e2e-spec.ts`: every route; module off → 403; a teacher not
  assigned → 403 `NOT_ASSIGNED`; a subject teacher writes only their subject and no general note;
  another institute's section and entry → 404; another child → 404; a guardian sees only their
  child's current section, not a withdrawn entry, not an elective the child did not choose, not an
  inactive child's; idempotent retry (also after a withdrawal); conflicts (stale version, two first
  posts at once); the edit window, future days, outside the year, due rules; edit sets "edited";
  withdraw rules; markup stored and returned as text; audit rows without the body; the platform
  switch.
- **Web unit:** `lib/diary/day-controller.test.ts` (kept on every keystroke, sent on Save,
  confirmed removal only for the exact submission, retry on network loss, a pending draft sent on
  open, conflict settled when the same, keep mine / keep theirs, a retry answered withdrawn,
  "also post to" copies), `drafts.test.ts`.
- **Playwright** (CI only) `apps/web/e2e/diary.spec.ts`: a teacher posts homework on a 390 px
  phone (the network cut while saving: kept on the phone, sent when back), the guardian sees it on
  the child's page and the dashboard line.

## Not in this PR (next steps)

- **HW2** photos on entries (a stored-file kind, the storage share, retention).
- **HW3** the evening SMS (spends the institute's SMS money: the owner's choice) and the unread
  count, with `diary_reads` and `diary_settings` (moved here from HW1: they have no reader before
  the count and the SMS).
- **HW4** checking homework (only if the owner wants it).
- The class routine (item 9, #92, now in this branch's base) could suggest the day's subjects on
  the teacher's list and the overview's expected subjects: a follow-up.
