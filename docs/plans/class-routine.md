# Build program item 9: the class routine (timetable) with conflict checks

Branch `feature/class-routine`. **Tier B:** four new tenant tables with the full checklist (one
enum, one constraint trigger on a new table), new routes and screens in module CORE, new print
pages. No grant, policy, definer function, column or request context of an existing table changes;
no new module, money or auth. Decisions RT-1 to RT-n in
[decisions-pending.md](../decisions-pending.md) → "Build program item 9: the class routine",
decided alone (7 Dec 2026), for the owner to confirm.

## The owner's words

"Class routine/timetable with conflict checks." The scope is the matrix's Program-9 rows of
[research/competitor-matrix.md](../research/competitor-matrix.md) → "9. Teaching: routine,
homework": a class routine and a teacher's weekly routine, and teacher and room conflict checks
(which no competitor showed). Not here: automatic timetable generation, substitutions for absent
teachers (both later).

## What exists and is reused

- **Shifts** (`shifts`: name, start and end; `sections.shift_id` optional). The demo school has two
  (প্রভাতী 07:00–12:00, দিবা 12:30–17:00); the madrasas have none.
- **The weekend:** `attendance_settings.weekly_off_days` (ISO weekdays, Friday by default), read
  through `AttendanceSettingsService.load()` (the type's defaults until saved), and its holidays
  (`nonWorkingDays`) for "today".
- **Subject teachers** (`section_subject_teachers`: section × subject × person) and section
  teachers (`section_teachers`): read for the teacher picker and for a teacher's access.
- **Staff names** (`staffNames`, `staffRef`), the active staff with TEACHER, ADMIN or OWNER
  (`MARKS_ROLES`, as subject teachers).
- **Rooms:** `exam_rooms` is the exam seating plan (benches × seats, module EXAMS) and boarding
  rooms are beds: neither is a classroom list, so the routine gets its own small `class_rooms`
  (RT-7).
- **Printing:** the documents' institute header (logo, names, address, phone;
  `GET /institute/profile/logo` for every role), the A4 landscape print frame of the Hifz sheets,
  the CSV rules (`toCsv`: BOM, ASCII digits, formula-safe cells), `downloadFile`.
- **Labels:** class and section words from `useLabel()`, subject as কিতাব in a Qawmi madrasa: a
  madrasa's kitab routine is the same routine (no institute-type check).

## The model (RT-2, RT-3)

- **A routine version** is the whole institute's timetable for an academic year **from a date**
  (`valid_from`) until the day before the next version's date (or the year's end). The version in
  force on a day is the latest that started on or before it. A mid-year change is a new version
  copied from the one before (its bell and every cell), so the old one stays as it was, for the
  record. The version in force and later ones can be corrected; a past one (the next is already in
  force) is read only; only a version not yet in force can be deleted. The date is fixed once made.
- **The bell (periods) belongs to a version:** each period has start and end times (Asia/Dhaka
  wall-clock, whole minutes, start before end, within one day), a kind (CLASS or BREAK), an
  optional label (টিফিন, জোহরের নামাজ) and an optional shift (the shift whose sections use it;
  none: every section). A section sees the periods of its shift and those of none; a section with
  no shift sees them all. **Periods of one version never overlap in time** (a database trigger),
  so "the same time" is "the same period" across the whole institute, and the three unique keys
  below catch a teacher or a room in two shifts at once too. Limit: two shifts that run at the
  same hours with different bells cannot be represented (later, RT-3).
- **A cell** (`routine_entries`) is one section, one working day, one class period: a subject
  (or kitab) and/or a note (খেলাধুলা, লাইব্রেরি), optionally one teacher and one room.
- **Working days** are the week minus the institute's weekly off days, Saturday first (RT-4). A
  day that later became an off day keeps its cells, shown marked.

## Tables (migration `20261207700000_class_routine`)

All forced RLS with the wrapped `tenant_isolation` policy, `UNIQUE (tenant_id, id)`, composite
keys `ON DELETE RESTRICT ON UPDATE RESTRICT`, indexes leading with `tenant_id`, text with the
length and hidden-character CHECKs of the shared rules.

1. **`class_rooms`**: `name` (1–60), `capacity` (NULL or 1–999), `sort_order` (0–9999),
   `is_active`. `UNIQUE (tenant_id, name)`. Grants `SELECT, INSERT, DELETE, UPDATE (name, capacity,
sort_order, is_active, updated_at)`; a room in use is deactivated, not deleted (the key refuses).
2. **`routine_versions`**: `academic_year_id` → `academic_years`, `valid_from` (date), `note`
   (NULL or 1–100), `created_by_id` → users (`ON DELETE SET NULL`).
   `UNIQUE (tenant_id, academic_year_id, valid_from)`. Grants `SELECT, INSERT, DELETE,
UPDATE (note, updated_at)`.
3. **`routine_periods`**: `version_id` → `routine_versions`, `kind` (enum `routine_period_kind`:
   CLASS, BREAK), `label` (NULL or 1–40), `shift_id` → `shifts` (optional), `start_time`,
   `end_time` (`time(0)`). `UNIQUE (tenant_id, version_id, id)` (the cells' key); index
   `(tenant_id, version_id, start_time)`. CHECKs: start before end, whole minutes. Grants
   `SELECT, INSERT, DELETE, UPDATE (label, shift_id, start_time, end_time, updated_at)`: a period's
   version and kind never change. **Constraint trigger `routine_periods_no_overlap`**
   (`DEFERRABLE INITIALLY IMMEDIATE`, invoker, pinned `search_path`): locks the version's row
   (`FOR NO KEY UPDATE`, so two writers of one version take turns), then refuses a period that
   overlaps another of the version (SQLSTATE `23P01`, `ROUTINE_PERIOD_OVERLAP`). The bell's save
   defers it to the end of its writes (`SET CONSTRAINTS … DEFERRED`, then `IMMEDIATE`), so a bell
   moved by ten minutes is checked as a whole.
4. **`routine_entries`** (the cells): `version_id`, `period_id`, `section_id`, `class_level_id`,
   `weekday` (ISO 1–7), `subject_id` (optional), `teacher_id` → users (optional, `RESTRICT`),
   `room_id` → `class_rooms` (optional), `note` (NULL or 1–60).
   - Keys: `(tenant_id, version_id, period_id)` → the period of the same version;
     `(tenant_id, version_id)` → the version; `(tenant_id, section_id, class_level_id)` → sections
     and `(tenant_id, subject_id, class_level_id)` → subjects (the subject is of the section's
     class, as subject teachers); `(tenant_id, room_id)` → `class_rooms`.
   - **The three conflict keys (RT-8):** `routine_entries_section_slot` UNIQUE `(tenant_id,
period_id, weekday, section_id)` (one cell per section and slot); `routine_entries_teacher_slot`
     UNIQUE `(tenant_id, period_id, weekday, teacher_id)` (a teacher in one place at a time);
     `routine_entries_room_slot` UNIQUE `(tenant_id, period_id, weekday, room_id)` (a room for one
     section at a time). NULL teachers and rooms never clash. A period belongs to one version, so
     each key is per version.
   - CHECKs: weekday 1–7; a subject or a note (a cell says something); the note's length.
   - Indexes `(tenant_id, version_id, section_id)`, `(tenant_id, section_id)`,
     `(tenant_id, teacher_id)`, `(tenant_id, room_id)`, `(tenant_id, subject_id)`.
   - Grants `SELECT, INSERT, DELETE, UPDATE (subject_id, teacher_id, room_id, note, updated_at)`: a
     cell's slot (version, period, day, section) never changes; a moved cell is a delete and an
     insert.

Exit: all four `INSTITUTE` (`src/exit/tables.ts`). Audit entities (`src/exit/retention.ts`,
`NOT_YET_LISTED`: setup, 7 years until the database's two-year list names them, RT-12):
`class_room`, `routine_version`, `routine_bell` (a version's periods saved, old → new),
`routine_week` (a section's week saved: the changed cells, old → new).

## Rules in shared (`packages/shared/src/routine.ts`, unit tested)

- `ROUTINE_WEEK` (Saturday first, ISO numbers), `routineWorkingDays(weeklyOffDays)`.
- `clockMinutes("HH:MM")`, `bellProblems(periods)` (bad time, start not before end, overlaps
  named by their pair, too many: at most 30), `periodsOverlap`.
- `periodsForShift(periods, shiftId)` (a section's columns), `periodsForShifts` (a teacher's or a
  room's: the shifts they appear in), `classPeriodOrdinals` (১ম, ২য় … per view, breaks skipped),
  `formatPeriodOrdinal`, `formatPeriodTime` ("সকাল ৭:৩০–৮:১০", the day-period word once when both
  ends share it; "07:30–08:10" in English).
- `routineVersionStates(versions, yearEnd, today)` (each version's `validTo` and state:
  `CURRENT`, `UPCOMING`, `PAST`), `routineVersionOn(versions, date)`,
  `defaultRoutineVersion(versions, today)` (in force today, else the next to come).
- `routineConflicts(cells, busy)`: each cell whose teacher or room is taken at that slot by another
  section, with that section (the editor's live check, and the API's own check under the lock);
  `routineCellChanges(before, after)` (added, changed, removed by slot, for the save and the
  audit).
- Schemas (`routine-schema.ts`): versions, the bell, rooms, a section's week, the queries.

## Routes (module CORE; every write audited)

| Route                                                | Who                                                | Does                                                                                                                  |
| ---------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /routine/versions?yearId=`                      | OWNER, ADMIN, ACCOUNTANT                           | a year's versions (default the current year) with states, counts and the shifts                                       |
| `POST /routine/versions`                             | OWNER, ADMIN                                       | `{ academicYearId, validFrom, note?, copyFromId? }`: a version, copied (same year: bell and cells; another: the bell) |
| `PATCH /routine/versions/:id`, `DELETE …/:id`        | OWNER, ADMIN                                       | the note; delete only before it is in force (409 `VERSION_IN_FORCE`)                                                  |
| `GET /routine/versions/:id/bell`, `PUT …/bell`       | OWNER, ADMIN (GET also ACCOUNTANT)                 | the periods, saved as a whole: kept by id, new ones added, removed ones only while unused (409 `PERIOD_IN_USE`)       |
| `GET /routine/rooms`, `POST`, `PATCH /:id`, `DELETE` | OWNER, ADMIN (GET also ACCOUNTANT)                 | the class rooms; delete only unused (409 `IN_USE`)                                                                    |
| `GET /routine/versions/:id/editor?sectionId=`        | OWNER, ADMIN                                       | a section's week to edit: columns, cells, revision, subjects with their subject teachers, staff, rooms, who is busy   |
| `PUT /routine/versions/:id/sections/:sectionId`      | OWNER, ADMIN                                       | the section's whole week `{ revision, cells }`: 409 `ROUTINE_CONFLICT` (every clash), `ROUTINE_CHANGED`, `READ_ONLY`  |
| `GET /routine/sections/:id/week?versionId=\|date=`   | OWNER, ADMIN, ACCOUNTANT; TEACHER of that section  | a section's week with the print header                                                                                |
| `GET /routine/teachers/:userId/week?…`               | OWNER, ADMIN, ACCOUNTANT; a TEACHER for themselves | a teacher's week                                                                                                      |
| `GET /routine/my-week?date=`                         | any staff role                                     | the caller's own week, today, and the sections they may open                                                          |
| `GET /routine/rooms/:id/week?…`                      | OWNER, ADMIN, ACCOUNTANT                           | a room's week                                                                                                         |
| `GET /routine/master?versionId=\|date=`              | OWNER, ADMIN, ACCOUNTANT                           | every section's week (the master routine)                                                                             |
| `GET /routine/csv?kind=&id=&versionId=&locale=`      | as the matching week                               | one row per cell: day, period, times, class, section, subject, teacher, room, note                                    |
| `GET /me/children/:id/routine?date=`                 | GUARDIAN of that child                             | the child's current section's week, read only (404 for anyone else's child)                                           |

"A TEACHER of that section": a section teacher, a subject teacher of it, or a teacher with a cell
in it in that version (403 `NOT_ASSIGNED` otherwise). `?date=` picks the version in force that
day; the default is `defaultRoutineVersion` of the current year. Another institute's ids are 404
(RLS).

**The save** (`PUT …/sections/:sectionId`): locks the version's row (`FOR NO KEY UPDATE`: every
routine write of a version takes turns), checks the version is not past (409 `READ_ONLY`), the
section is of the version's year, the revision (a fingerprint of the section's cells; stale → 409
`ROUTINE_CHANGED` unless the cells sent are already what is saved: a retry is answered as saved),
each **new or changed** cell (a class period of the version that the section sees, a working day,
a subject of its class, an active staff member, an active room: 422 with the reason; unchanged
cells pass, so a section moved to another shift keeps its old cells until cleared), then
`routineConflicts` against the version's other sections (409 `ROUTINE_CONFLICT` with every clash
and the other section). Then removed cells are deleted, changed ones updated, new ones inserted.
A race lost to the database's keys (another writer without the lock) answers the same 409, named
by the constraint.

## Screens (v3 kit; new screens; the dashboard and the child card only gain a card and a link in their own style)

- **Nav:** ক্লাস রুটিন (`/routine`, CORE) for OWNER, ADMIN, TEACHER and ACCOUNTANT (RT-22).
- **`/routine`** (OWNER, ADMIN, ACCOUNTANT): the version bar (the version and its dates, its state
  pill, a picker), a view switch (আমার রুটিন for those who teach) শাখা | শিক্ষক | কক্ষ | মাস্টার রুটিন (SegmentedControl), the picker
  of the section, teacher or room, the week, and Print and CSV; for OWNER and ADMIN, Edit (the
  section) and Setup. A TEACHER (and anyone choosing আমার) sees **আমার রুটিন**: their week, today
  first on a phone, and links to the weeks of their sections.
- **The week:** from 768 px a table, a row per day (Saturday first, today marked "আজ") and a
  column per period (ordinal and times in the head, breaks as narrow labelled columns); each cell
  the subject (or note), the teacher, the room (and the section in a teacher's or room's week).
  On a phone the days as a segmented control (today chosen) over a list of that day's periods:
  time, subject, teacher, room, 44 px rows.
- **The master routine:** one working day at a time, a row per section (grouped by shift and
  class), a column per period.
- **The editor (`/routine/edit?version=&section=`, OWNER/ADMIN; desktop first, works on a
  phone):** the section's week; a cell opens a dialog: subject (the class's subjects; or a note),
  teacher (this subject's teachers of the section first, then every other active teacher, marked
  with a warning, RT-6), room, note; while choosing, the clash is said in Bangla ("এই সময়ে
  রফিকুল ইসলাম অন্য ক্লাস নিচ্ছেন: নবম শ্রেণি, ক"; "১০১ এই সময়ে অন্য ক্লাসের: ষষ্ঠ শ্রেণি, খ"; RT-21);
  "every day at this period" fills the row; Clear. Changed cells are marked; a clash marks the
  cell (ring, icon and the sentence) and is listed above the sticky save bar, which keeps Save off
  until it is solved. A 409 from the server (someone else's save meanwhile) shows its clashes the
  same way and reloads who is busy.
- **Setup (`/routine/setup?version=`, OWNER/ADMIN):** the year's versions (dates, state, note,
  counts; New version: date, note, copy from; delete an upcoming one); the bell of the chosen
  version (rows: kind, label, shift, start, end; times typed in Bangla or ASCII digits and read
  back in words; problems inline; saved as a whole); the class rooms (add with a capacity, deactivate,
  delete an unused one; renaming and reordering are API only for now, RT-24).
- **Print (`/routine/print?kind=section|teacher|room|master|my&id=&versionId=`):** A4 landscape: the
  institute header, the title ("ক্লাস রুটিন", a teacher's or a room's; "মাস্টার রুটিন" with the day), "কার্যকর:
  <from> থেকে <to>", the week table; the section's adds the class teacher's and the head's
  signature lines, the master prints one page per working day. **CSV** from every view.
- **Dashboard (RT-10):** the staff dashboard that is not the principal's overview (teachers,
  accountants) gains a "আজকের ক্লাস" card in the existing card style, only when the person has
  classes today in the version in force (one small request; nothing while it loads, nothing on a
  day without classes, an off day or a holiday, nothing from a version still to come or over).
  The principal's dashboard is not changed (a card there needs a layout change: proposed in the PR
  body).
  - **A teacher's day (workload item 7, 13 Dec 2026):** each class on the card leads to its
    section's register (`/attendance?section=…`, only for a section the teacher takes, from the
    cached `/attendance/my-sections`; "taken" once today's daily register is in) and, with DIARY
    on, to the diary for today (`/diary?section=…&date=…`). The class going on now, or else the
    next one, is marked (the device's minute, shown only when the device's day is the routine's
    today). No new request beyond the cached sections; no API change.
- **Guardian (`/children/[id]/routine`):** the child's section week, read only (the phone list),
  linked from the child's card in its existing style (a line with today's classes, shown only when
  the child has classes today). A child moved to another section sees that one; a child who has
  left (not ACTIVE) has an empty week (RT-9).

## Tests

- **shared (`routine.test.ts`):** the week's working days (Friday off, Friday and Saturday off,
  none), clock parsing (Bangla digits too), bell problems (touching periods allowed, overlaps
  named, start = end, midnight), period sets per shift, ordinals and time formats in both
  languages, version states and the version on a date (before the first, between, on the day, the
  last to the year's end), conflicts on hand-made cases (teacher, room, both, the same section
  excluded, empty teacher), cell changes, the schemas.
- **db (`routine-rls.test.ts`):** two institutes, no context, every grant (UPDATE only on the listed
  columns), the composite keys across institutes, a cell's period of another version refused, a
  subject of another class refused, the CHECKs; **the three conflict keys**, each also under two
  concurrent transactions (the second waits and is refused); the bell's no-overlap trigger (an
  overlap refused, a touching period allowed, a whole bell moved in one deferred save allowed, two
  concurrent overlapping inserts: the second refused); `schema-safety` lists the four tables; exit
  classification.
- **API e2e (`routine.e2e-spec.ts`):** versions (create, copy, states, delete only before in force,
  a past one read only), the bell (save, overlap 422, a used period refused, shifts), rooms, the
  editor and the save (revision, replay, every 422, the three 409 clashes with the other section
  named, two parallel saves for one teacher: one 409), the weeks (section, teacher, room, master,
  my week, by date), the CSV, roles (ACCOUNTANT reads and cannot write, a TEACHER only theirs,
  403 `NOT_ASSIGNED`), the guardian (own child's section only; another child 404), another
  institute's ids 404, the audit entries.
- **web unit:** the editor's state (apply, every day, clear, dirty count, conflicts against busy and
  within the draft), the week layout helpers (columns per shift, today's day on a phone), the print
  link, the CSV link.
- **Playwright (`routine.spec.ts`, CI only):** the admin (bn, 1366 px) makes a version, sets the
  bell, builds a section's week, picks a teacher already busy in another section and sees the
  clash explained in Bangla with Save off, then saves without it and prints the section routine;
  a teacher (bn, 390 px) opens আমার রুটিন and sees today's classes.

## Demo seed (cheap)

`shapla-school`: one version from the year's start, a bell for each shift (six classes and a
break), a few rooms and a week for its three sections with the demo teachers (no clashes).
`nur-madrasa`: one bell (no shifts) and a kitab week for one jamaat with its ustad. Deterministic.

## Not in this item

Automatic generation; substitutions for an absent teacher; two teachers in one cell; split
periods (two groups or the 4th subject at once in one section); a different bell on some days
(a short Thursday); per-shift bells at the same hours; Hijri dates on the print; a shared room
list with exam seating; a principal's dashboard card.
