# Phase 1 workload: the office's day, the teacher's home, marks progress, attention, promotion undo (plan)

**Status:** approved by the owner on 15 Dec 2026 with every default (TW-1, TW-2, TH-1, SA-1,
PU-1). Items go in the owner's order, a → e, one PR each, each from main after the previous one
merges. Built: a, b, c, d, and e as a Tier C draft for the owner (see "As built" under each).
Open decisions are listed at the end (each has a default that applies if the owner approves
without changing it).

Sizes: **S** about a day (one small PR), **M** two to three days (one or two PRs), **L** four days
or more (two or three PRs, a review round each).

| Item                          | Kind                                | Tier                            | Size | New tables                      |
| ----------------------------- | ----------------------------------- | ------------------------------- | ---- | ------------------------------- |
| a. Office "Today's work"      | read-only aggregation               | B                               | M    | none                            |
| b. Teacher home page          | read-only aggregation               | B (teacher broadcast option: C) | M    | none                            |
| c. Marks progress, fail list  | read-only aggregation               | B                               | M    | none                            |
| d. Students needing attention | read-only aggregation + one setting | B                               | M    | none (one column)               |
| e. Undo a whole promotion run | writes and deletes enrolments       | C                               | L    | none (enum values, two columns) |

What already exists is reused: every count below comes from an endpoint that is already gated by
its module, unless marked **new**. No item adds a `/dashboard` aggregator in the API (rule 4:
modules talk through their own services); the web card asks each module. All new strings are
translation keys (bn, en), counts and dates use the shared formatters, and new screens use the v3
kit. The dashboard keeps its size budget (`apps/web/perf/budget.json`, `/dashboard` 303 KB, DL-2):
every new card is lazy loaded and shows nothing until its code is in.

## a. Office "Today's work" task list

A card at the top of the admin overview on `/dashboard` (OWNER, ADMIN; ACCOUNTANT sees only the
money rows). One row per kind of pending work, each with its count and one action link. A row
with nothing pending is hidden; when every row is hidden the card says "Nothing waiting today".

| Row                         | Source (existing unless **new**)                                                                        | Action link                                                   | Module     |
| --------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------- |
| Attendance not taken        | `GET /attendance/reports/today`: sections whose `register` is null (today's `notTaken` attention item)  | `/attendance/today` on the first such section                 | ATTENDANCE |
| Dues overdue + reminder     | `GET /fees/summary`: `overdue {paisa, students}`                                                        | `/fees/reports/dues`; "Send reminder" opens `/fees/reminders` | FEES       |
| Results not published       | `GET /exams/summary`: classes of the current exam not published; "ready" when all its sheets are LOCKED | `/exams/[id]?tab=results`                                     | EXAMS      |
| Staff leave waiting         | `GET /staff-leave/summary`: `waiting`                                                                   | the staff leave list, filtered to PENDING                     | CORE       |
| Online admissions to review | **new** `GET /admission/applications/summary`: SUBMITTED applications with source ONLINE in OPEN cycles | `/admission/applications?status=SUBMITTED&source=ONLINE`      | CORE       |
| Birthdays today             | **new** `GET /students/birthdays?date=`: ACTIVE students whose `date_of_birth` falls on the Dhaka date  | the list in a sheet; each name opens the student              | CORE       |
| SMS running low             | `GET /attendance/sms/today`: `used` at 80 % of `cap` or more, or any `held`                             | the held-SMS banner's page                                    | ATTENDANCE |

- **Screens:** the card (`components/dashboard/today-work.tsx`), a birthdays sheet. Phone first:
  at 390 px a row is count + label + chevron.
- **API (new, read-only):** `GET /admission/applications/summary` (OWNER, ADMIN) and
  `GET /students/birthdays?date=YYYY-MM-DD` (OWNER, ADMIN, TEACHER for their own sections; 29 Feb
  birthdays show on 28 Feb in other years). Both scoped by tenant as every query is.
- **Shared:** a pure `todayWork(inputs)` in `packages/shared` that turns the summaries into rows
  (unit tested: hidden rows, ACCOUNTANT's rows, the SMS threshold).
- **Tables/migrations:** none. RLS checklist: not needed (no new table, no policy change).
- **Money:** the dues row only reads the existing `/fees/summary` and links to the existing
  reminder screens; nothing under `apps/api/src/fees` changes. If a new fees query turns out to
  be needed, that part moves to its own Tier C PR.
- **Not here:** a student leave request (none exists: LEAVE is only a register status), staff
  birthdays (staff have no date of birth; TW-2), a real SMS balance (TW-1).
- **Tests:** shared unit tests; API e2e for the two new endpoints (roles, tenant isolation, the
  29 Feb rule); one Playwright happy path (admin at 390 and 1366 px sees rows and follows a link).
- **Tier B, size M** (two PRs: the two endpoints + shared; then the card).
- **As built:** one PR (the owner's "one PR each"). The links: registers →
  `/attendance/today#section-<id>` (the page scrolls to it once its list is in); dues →
  `/fees/reports` (its default tab is the dues); leave → `/leave/requests` (pending by default);
  SMS → `/attendance/settings#settings-sms`; online admissions → the list with `status=SUBMITTED`
  and `source=ONLINE` (the list gained a source filter), and the cycle when all are in one; the
  count takes every cycle, so it matches that list and closing a cycle at its deadline (which stops
  the form, not the review) does not hide the work. The
  results row shows once the exam's last day is over or every sheet is locked ("ready"): while
  marks are still coming in, unpublished results are not yet work. On the overview the card starts
  after today's report, so its requests never queue ahead of the first screen's.

## b. Teacher home page

Today a TEACHER's `/dashboard` shows a greeting, quick actions, the unsent-drafts banner, the
routine today card, exam duty, exams, leave and notices. This item makes it the teacher's home:

- **My class (class teacher only):** the section where `section_teachers.is_class_teacher`, its
  student count and today's register state (taken / not taken), with "Take attendance".
- **My subjects:** every `section_subject_teachers` row of the current year (class, section,
  subject), each with "Enter marks" when the current exam has an open sheet for it
  (`GET /exams/my-sheets`), and "Diary".
- **Today's routine:** the existing `RoutineTodayCard` (`GET /routine/my-week`), moved to the top.
- **Buttons:** take attendance (`/attendance/today`), enter marks (`/exams/[id]/sheet`, the count
  of my pending sheets from `/exams/summary.myPendingSheets`), diary (`/diary`), message guardians
  (see TH-1).
- **API (new, read-only):** `GET /staff/me/teaching` (TEACHER, and any staff with teaching rows)
  returns `{ classTeacherOf: [...], subjects: [...] }` for the current year. Module CORE.
- **Tables/migrations:** none. RLS checklist: not needed.
- **Message guardians (TH-1):** broadcasts are OWNER/ADMIN only, and each SMS costs the
  institute. Default: the button opens the diary composer for the teacher's section (teachers
  already write there, and the evening SMS carries it). Letting a class teacher broadcast to
  their own section's guardians widens a permission and spends SMS credit, so it is a separate
  Tier C PR if the owner wants it.
- **Tests:** API e2e (only my rows, current year only, another tenant's rows never); Playwright
  happy path for a teacher at 390 px.
- **Tier B, size M** (the TH-1 broadcast option, if chosen: Tier C, size S).
- **As built:** one card, "আমার পাঠদান" (`components/dashboard/teacher-home.tsx`), lazy loaded
  on the dashboard of anyone with the TEACHER role who is not on the admin overview, under the
  routine card (now first). It shows nothing for staff who teach nothing. `GET /staff/me/teaching`
  takes any staff role (CORE) and only active sections and subjects of the current year. The
  register state comes from `/attendance/my-sections` (cached with the routine card), the open
  sheets from `/exams/my-sheets` (a sheet is open when DRAFT with students, the summary's
  `myPendingSheets` rule), asked only for subject teachers once their teaching is in. In
  PER_SESSION mode the register button opens period 1 and no "taken" pill shows (each period has
  its own register); on a day off a register not taken has no button (it is blocked for
  teachers). "Enter marks" opens the one open sheet, or the exams page's "My sheets" when there
  are several or none; "Message guardians" (TH-1) opens the diary of the teacher's (first)
  class. The class's student count is its ACTIVE students, as the students list counts them
  (the attendance picker counts who is on today's register).

## c. "Marks not yet entered", fail list and pass/fail summary

- **Marks progress** (`/exams/[id]/progress`, a tab on the exam page; OWNER, ADMIN): one row per
  sheet (class, section, subject, teacher, status: not started / draft with entered x of y /
  submitted / locked), grouped by teacher or by class, filters by status, CSV. It reuses
  `GET /exams/:id/sheets` (`ExamSheetsGrid` already has `status`, `entered`, `teachers`); the
  grouping is done in the browser. No new API.
- **Fail list** (a tab "Results summary"; OWNER, ADMIN, class teachers for their own section):
  students failing at least one subject, with the failed subjects and marks, by class and
  section; print and CSV. Pass/fail summary on the same tab: per class and section, candidates,
  absent, passed, failed, pass %, and per subject the pass % (and the grade spread in GPA mode).
- **API (new, read-only):** `GET /exams/:id/results-summary?classId=&sectionId=` built on the same
  result computation as the tabulation (`passed`, `failedSubjects`); no grading code changes.
  Before publish the tab is marked "provisional" (marks can still change).
- **Tables/migrations:** none. RLS checklist: not needed.
- **Tests:** API e2e on a seeded exam (a student failing one subject, an absent student, a
  section filter, a class teacher seeing only their section); Playwright: progress tab and the
  fail list at 1366 px, the summary at 390 px.
- **Tier B, size M.**
- **As built:** two tabs on the exam page, not separate routes: "অগ্রগতি" (Progress; OWNER, ADMIN)
  and "সারাংশ" (Summary; OWNER, ADMIN, and a teacher who is class teacher of a section in the exam,
  who sees only that section). A sheet counts as "not started" when it has no row yet or is a draft
  with nothing entered. The API takes `examClassId` (not `classId`, the exam's own class row) and
  `sectionId`; a non-admin must send their own section (403 otherwise). The counts are a pure shared
  function (`summarizeClassResults` in `packages/shared`): a student absent from every subject
  counts as absent, one with any mark missing as incomplete (in neither passed nor failed); the pass
  rate is passed ÷ (passed + failed); in GPA mode a failed optional (4th) subject is left out of a
  student's failed subjects; grades are counted in the grade modes, not in MARKS. The fail list's
  CSV and the progress CSV use the shared `toCsv`.

## d. Students needing attention (the head's dashboard)

The head is the OWNER (there is no principal role, `docs/PRODUCT.md`), and ADMIN sees it too. The
existing AttentionCard is per section; this adds a per-student list.

- **Low attendance:** a student's attendance over the last 30 school days below the institute's
  threshold (default 75 %). Uses `AttendanceStatsService.percentByStudent` in one aggregate
  query.
- **Falling marks:** in the two latest **published** exams of the current year, the student's
  percentage of total marks dropped by 10 points or more, or they newly failed a subject.
  Percentage of total marks works for every grading kind (GPA, MARKS, DIVISION), so nothing
  depends on the institute type.
- **Screens:** a card "Students needing attention" (top 10, reason chips, the guardian's phone as
  a call link) and `/students/attention` (all of them, filters by class and reason, CSV).
- **API (new, read-only), one per module so gating holds:** `GET /attendance/reports/low-attendance`
  (ATTENDANCE) and `GET /exams/reports/falling` (EXAMS); the web merges them.
- **Tables/migrations:** one column on the existing `attendance_settings`:
  `attention_attendance_percent smallint NOT NULL DEFAULT 75 CHECK (BETWEEN 1 AND 100)`, set on
  the attendance settings page. No new table, the table's RLS policy is unchanged; the exit export
  already covers `attendance_settings`. The 10-point drop stays a constant until asked (SA-1).
- **Tests:** shared unit tests for the falling rule (drop, new fail, one exam only, absent);
  API e2e (threshold respected, tenant isolation, module off gives 403); Playwright: the card at
  390 px.
- **Tier B, size M.**
- **As built:** a student needs at least 10 marked school days in the 30-day window to be judged
  (`ATTENTION_MIN_DAYS`), so a new admission is not listed after two absences; leave counts as
  absent only where the institute's attendance setting says so. The window is the institute's last
  30 days with any register of a current-year section. The threshold is an optional field of the
  existing `PUT /attendance/settings` (1–100, Bangla digits accepted on the settings page). The
  falling list reads the published results' snapshots directly (one query for all classes, not a
  call per exam) and shows each student where they are now: their current-year enrolment in an
  active section, ACTIVE students only. The card is on the dashboard for OWNER and ADMIN (in the
  overview's right column, after the section attention card), and the students list links to the
  full page.

## e. Undo a whole promotion run ("push back")

Decision P5-L said no undo: fix single students afterwards. This item replaces P5-L for one
narrow case, at the owner's request: undo a whole applied run while nothing has happened in the
new year for its students.

- **When allowed** (checked for every student of the run; any failure blocks the whole undo):
  - the new year is not the current year yet (the same rule as the single-student fix,
    `422 NOT_A_NEW_YEAR`; see PU-1);
  - the enrolment the run created is unchanged since (same class, section and group);
  - the new year has no attendance, no exam roster row and no fee dues for the student (the same
    "in use" test as `PATCH /students/:id/enrolments/:id`, `409 ENROLMENT_IN_USE`);
  - a leaver marked by the run has had no document issued since (`issued_documents`: a TC or a
    testimonial) and no other status change.
- **What it does:** deletes the enrolments the run created (their rolls and copied subject
  choices with them), restores leavers to ACTIVE (clearing `left_on` and `leave_reason`),
  marks each row REVERTED and the run UNDONE. Every step is audited. It runs as a queue job like
  apply (batches, resumable, the same `last_error` codes), after a preview that lists every
  blocker by student.
- **Screens:** on an APPLIED run, "Undo this run" (OWNER only) opens the preview (blocked students
  with the reason and a link to fix each); confirm by typing the year's name.
- **API:** `POST /promotions/:id/undo/preview` and `POST /promotions/:id/undo` (OWNER), `POST
/promotions/:id/resume` reused.
- **Tables/migrations:** enum values `UNDOING`, `UNDONE` on `PromotionRunStatus` and `REVERTED` on
  the row outcome; columns `undone_at timestamptz`, `undone_by uuid` on `promotion_runs`
  (`undone_by` points at the global users table, so the service checks an ACTIVE membership, as
  the RLS checklist in `docs/database.md` says). No new table; the existing RLS policies cover the
  new columns. The exit export lists `promotion_runs` already.
- **Why Tier C:** it deletes enrolments and changes students' status (data deletion), reverses a
  recorded decision, and its "in use" check reads fee dues. The owner merges it after the CTO
  review; a review subagent runs two rounds before that.
- **Tests:** API e2e: a clean undo; each blocker (attendance, roster, dues, a changed enrolment,
  an issued TC, the year switched) blocks it; resume after a stop; another tenant's run is 404;
  audit rows. Playwright: preview and undo at 1366 px.
- **Tier C, size L** (two PRs: the API with its tests; the screens).
- **As built:** one draft PR, the API with its tests committed first, the screens second (the
  owner merges it). Two changes from the text above, both listed for the owner as UN-1 and UN-2:
  an undone run goes back to **DRAFT** (rows pending again, `undone_at` kept) instead of a final
  `UNDONE` with `REVERTED` rows, because a run is unique per class and year pair, so a final
  state would block promoting that class again; and the undo is **one request transaction**, not
  a queue job (a run is one class; 600 students take well under 15 s), so there is nothing to
  resume. The only new enum value is `UNDOING`, set and left inside that transaction; the columns
  are `undone_at` and `undone_by_id`. The rows' restrictive update policy now lets applied rows
  change only while their own run is `UNDOING`. Two blockers were added: `LATER_RUN` (a run out of
  the new year starts from the enrolment) and the plan's student limit (`422 STUDENT_LIMIT`) for
  the leavers coming back. The full rules and the known limits are in
  [promotion.md](../promotion.md) → "Undoing a run".

## Decisions for the owner (defaults apply if not changed)

- **TW-1. SMS balance.** No SMS balance exists, only a daily cap. Default: the "SMS running low"
  row uses the daily cap (80 % used, or any held). A real provider balance needs the provider's
  balance API and probably a new `.env` key: Tier C, later.
- **TW-2. Staff birthdays.** Staff have no date of birth. Default: students only. Adding it is a
  column on `staff_profiles` plus the staff form (Tier B, size S), if wanted.
- **TH-1. Teachers messaging guardians.** Default: the button opens the diary for their section.
  Alternative: class teachers may broadcast to their own section (Tier C, size S).
- **SA-1. Attention thresholds.** Default: attendance below 75 % over 30 school days (a setting),
  marks down 10 points between the two latest published exams (a constant).
- **PU-1. Undo after the year switch.** Default: refused once the new year is current, even with
  no data, because other work (rolls printed, diary, notices) may already rely on it.
