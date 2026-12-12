# Homework and the class diary (a plan for the owner's review)

**Status: HW0 and HW1 built (8 Dec 2026, build program item 10b, one Tier C draft PR stacked on
#88); detailed plan [homework-diary-hw1.md](homework-diary-hw1.md), decisions in
[decisions-pending.md](../decisions-pending.md) → "Build program item 10b" (decided alone, for the
owner to confirm). Next: HW2 photos, HW3 the evening SMS and the unread count (it spends the
institute's SMS money: the owner's choice), HW4 checking homework (only if the owner wants it).**
Written as a plan only (night run 29 Nov 2026). The owner's task (night run,
priority 7): "If time remains, plans only: payroll, homework/diary." Written at the sprint level,
like [sprint-2-madrasa-pack.md](sprint-2-madrasa-pack.md). Each phase gets its own detailed plan
(exact columns, migrations, TDD tasks) at its start, approved before any code (as Sprint 1's S1).
Every phase touches the database; HW2 adds uploads and HW3 spends the institute's SMS money. Facts
that could not be checked from the repository are marked **(verify)**. Nothing here is decided:
every choice is a recommendation in "Decisions for the owner" (HW-1 to HW-26).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement each phase's detailed plan task by task.

**Goal:** a teacher, on their phone in the classroom, writes the day's homework or class notes for
a section and subject in under a minute, with a photo of the board or a worksheet and a due date,
even with no signal; guardians see it on their child's page the same day, and, if the institute
chooses, get one short SMS in the evening; the head sees which classes got nothing today.

**Architecture:** a new module `DIARY` (its own key, Nest module `apps/api/src/diary`, web areas
`/diary` and `/children/[id]/diary`, tenant tables with forced RLS). An entry belongs to a
section, a subject (or none, for a general note), a date and a kind (homework or class notes).
Who may write follows the existing teaching assignments (`section_subject_teachers`,
`section_teachers`); who may read follows the notices rule for guardians (a child's current-year
section). Teachers' drafts live on the phone and submit idempotently, exactly as attendance does.
Photos go through the existing image pipeline and `FileStore`. The evening SMS reuses the
broadcasts machinery (preview, cost, the daily cap, quiet hours, dedupe). No institute-type checks:
a madrasa's kitab classes use the same module through its labels.

**Tech stack:** unchanged. No new dependency.

**Spec:** the owner's night-run brief of 29 Nov 2026, restated below.

## Scope as asked

1. **Posting:** a teacher posts homework or the day's class notes per section and subject, with
   attachments ([files.md](../files.md)) and due dates.
2. **The guardian app view**, with SMS or notification options, using the existing notices and
   broadcasts ([notices.md](../notices.md)) and their SMS costs.
3. **Submissions and checking:** optional, a phase-2 decision.
4. **Offline drafts** for teachers on phones, the attendance pattern
   ([attendance.md](../attendance.md) → Drafts on the phone).
5. **The madrasa angle:** Hifz lessons already exist (draft PR #53).
6. **Digits and language rules.**
7. **The module key.**

## What exists today (the plan builds on this)

Verified in the code on 29 Nov 2026 (`main` at `491e580e`), and on the open draft PRs named.

- **Who teaches what:**
  - `section_subject_teachers` (`schema.prisma:1527-1551`): a teacher for a subject in a section,
    the subject tied to the section's class level by a composite key. Marks entry already limits
    teachers to these pairs (auth.md → Access inside a role, 403 `NOT_ASSIGNED`).
  - `section_teachers` (`schema.prisma:1458-1479`): a section's teachers, at most one class
    teacher (`is_class_teacher`).
  - Electives: `student_subject_choices` (`schema.prisma:1553-`) names who takes an optional
    subject in a year.
  - There is no timetable or class routine table: Jantrik does not know which subjects a section
    has on a given weekday.
- **Notices** (sprint 1 P6a, module CORE): OWNER/ADMIN write; audience ALL, STAFF or GUARDIANS;
  optional class or section targets; guardians see a notice when a target matches one of their
  children's **current-year** enrolments, ACTIVE children only (`noticeVisibleTo`,
  `packages/shared/src/notices.ts:72`, applied in SQL). Plain text, links never clickable (P6-J);
  never deleted, withdrawn with a reason; "edited" mark (P6-N); read rows only for oneself
  (`notice_reads`, `schema.prisma:3836-3852`, a restrictive policy); the unread count cached in
  Redis under two versions (the institute's and the person's, P6-I), asked after first paint.
  Teachers cannot write notices.
- **Broadcasts** (sprint 1 P6b): OWNER/ADMIN only; a preview with recipients, segments
  (`smsLength`, `packages/shared/src/sms.ts:22`: Bangla is UCS-2, 70 characters, 67 per part),
  cost (recipients × segments × the platform's rate) and the cap left; all or nothing against the
  daily cap; quiet hours 21:00–08:00 (`QUIET_HOURS`, `packages/shared/src/broadcasts.ts:11`); a
  token so the send matches what was confirmed; dedupe keys; lower BullMQ priority than single SMS;
  `TenantSmsService.queueAll` (`apps/api/src/sms/tenant-sms.service.ts:196`) stores every SMS or
  none under the institute's SMS lock.
- **SMS costs:** each SMS's cost is stored when sent: segments × the platform's rate,
  `platform_settings.sms_cost_per_segment_paisa`, ৳0.30 to start (`schema.prisma:2328-2338`,
  platform.md → Usage and cost). The daily cap is per institute (automatic 2 × active students, or
  a number, under the platform's ceiling); absent SMS, receipts, entry/exit SMS and broadcasts share
  it. Entry and exit SMS stop at 90 % of the cap so absent alerts and receipts keep room.
- **Files** (sprint 1 P2): images only (JPEG, PNG, WebP, checked by magic bytes; no PDF, GIF,
  HEIC or SVG), re-encoded by `sharp`, metadata (EXIF with GPS) dropped, per-kind size caps
  (`FILE_LIMITS`, `packages/shared/src/files.ts:29-55`) repeated as database CHECKs; stored in
  Postgres (`stored_files`, bytea) behind `FileStore`; a per-institute total, default 1024 MB
  (`FILE_STORAGE_PER_TENANT_MB`, `apps/api/src/config/env.ts:232`); entity routes only, kind-bound
  foreign keys; the web loads images with `useAuthedImage`. Kinds today: `STUDENT_PHOTO`,
  `APPLICANT_PHOTO`, `LOGO`, `SIGNATURE`, `SEAL`, `DOCUMENT_ASSET` (`schema.prisma:3264-3273`).
- **Offline drafts:** `RegisterController` (`apps/web/src/lib/attendance/register-controller.ts`):
  every tap saved to `localStorage` (`jantrik.att:<user>:<tenant>:<section>:<date>:<period>`, ids,
  rolls and names only), `submissionId` new on every change and `baseVersion` for conflicts (409
  `VERSION_CONFLICT`), retry with backoff, silent settling when nothing differs, "kept on this phone
  / sending / submitted" status. Draft PR #53 copied it for Hifz lessons (`lib/hifz/drafts.ts`).
- **Guardians:** the web app's guardian dashboard (`apps/web/src/app/(app)/dashboard/page.tsx:1172`)
  shows a card per child; child pages exist for fees and results (`/children/[id]/fees`,
  `/children/[id]/results`); `/me/children/:id/…` answers only for one's own children (404
  otherwise). There is no mobile app yet (`apps/` holds `api` and `web` only), no service worker
  and no push notifications.
- **Working days:** weekly off days (`attendance_settings.weekly_off_days`, default Friday,
  `schema.prisma:1389`) and `holidays`; the teacher edit window (`edit_window_days`,
  `schema.prisma:1391`).
- **Labels:** `LABEL_KEYS` on `main` are class_level, section, academic_year, shift, study_group,
  student, roll (`packages/shared/src/setup-values.ts:39-47`). Draft PR #47 adds `subject`, so a
  Qawmi madrasa reads "কিতাব" (Kitab), and `name_ar` on classes and subjects.
- **Hifz** (draft PR #53, module HIFZ, stacked on #47): a halaqa is a section of a class with
  `tracks_hifz`; per-student daily lessons (sabaq, sabqi, amukhta) by para and page; phone-first
  entry with drafts; a guardian view on the child's page; no Hifz SMS (MP-21).
- **Modules:** `module_key` is CORE, ATTENDANCE, FEES, EXAMS on `main` (`schema.prisma:47-54`);
  #53 adds HIFZ with the pattern this plan copies: its own enum migration, the `platform_set_module`
  upsert (no backfill) and `UNPRICED_MODULES` ("free until the S3 billing change",
  backlog.md → Module keys).
- **Nothing about homework yet:** no table, route or doc mentions homework or a diary, and neither
  backlog.md nor decisions-pending.md says anything about them (searched 29 Nov 2026).

## Phase order

Each phase is its own branch from `main` and its own PR, with tests and green CI.

| #   | Phase                                                      | Scope   | Size | Needs       | Tier and review                        |
| --- | ---------------------------------------------------------- | ------- | ---- | ----------- | -------------------------------------- |
| HW0 | The module key                                             | 7       | S    | (#53's key) | C (definer function); one review round |
| HW1 | Entries: the teacher's phone screen, drafts, guardian view | 1, 2, 4 | L    | HW0         | B; review (DB, access)                 |
| HW2 | Photos on entries                                          | 1       | M    | HW1         | B; review (uploads, storage)           |
| HW3 | The evening SMS and the unread count                       | 2       | M    | HW1         | B; review (SMS cost, cap)              |
| HW4 | Checking homework (phase 2, only if the owner wants it)    | 3       | M    | HW1         | B; review (DB)                         |

HW2 and HW3 do not depend on each other and can run in parallel worktrees. HW0 is small and Tier C
only because `platform_set_module` is a definer function; if #53 has merged, it is a one-line list
change plus the enum value.

## Global constraints

Sprint 1's global constraints apply unchanged (new tenant tables, migrations, definer functions,
dates, data-not-types, modules and roles, slow work, audit, strings and digits, screens, secrets,
gates, local data). Additions:

- **Access by assignment, checked in the request transaction:** a teacher writes only for the
  (section, subject) pairs in `section_subject_teachers`, plus any subject and general notes of a
  section where they are the class teacher (HW-3); OWNER/ADMIN any; 403 `NOT_ASSIGNED` otherwise.
  Guardians read through `/me/children/:id/diary` only, 404 for anyone else's child.
- **Plain text only:** entry text is stored and shown exactly as typed (any script, any digits),
  rendered as React text, links never clickable (as notices, P6-J). No markup, no Markdown.
- **Never deleted:** entries are withdrawn with a reason; read rows and check rows are history.
- **Phones and money:** no guardian phone in a draft, a job payload or a log line; SMS only through
  `TenantSmsService`, with dedupe keys and the cap; nothing sent in quiet hours.
- **Performance:** the teacher's screen and the guardian's child page meet the budget (≤ 3 s to
  interactive, 390 px, 4× CPU, slow 4G); the guardian's diary line and unread count load after
  first paint (as the notices count), never as a new request before it; lists hold no images
  (photos open with their entry, files.md decision F2).
- **Storage:** diary photos count against the institute's file total (HW-9, HW-10); every photo is
  re-encoded and stripped of metadata by the existing pipeline.
- **If the institute export (#58, X1) has merged,** every new table is classified in its
  inventory test.

## Review focus

The failure modes most likely to bite. Each one's test is listed in the phase that owns the code.

1. **A guardian sees the wrong class.** Another section's diary, last year's, a withdrawn entry, an
   optional subject the child does not take, or a sibling's through a shared phone mixed up.
   Expected: the visibility rule is one pure function (like `noticeVisibleTo`) applied in SQL,
   unit- and API-tested; 404 for any other child (HW1).
2. **A teacher's work is lost or doubled.** A post made in a classroom with no signal, a retry
   whose answer was lost, two teachers of one subject writing at once. Expected: the draft survives
   on the phone until the server confirms that exact `submissionId`; a retry is answered from the
   row; a stale version gets 409 with the other version and a keep mine / keep theirs choice (HW1).
3. **Writing where they do not teach.** Expected: 403 `NOT_ASSIGNED` for any pair outside the
   assignments, in every route that writes (HW1).
4. **Photos:** a file that is not an image, an image with GPS in its metadata, an image of another
   institute, storage filling up. Expected: the existing pipeline's refusals; a kind-bound foreign
   key; the diary's own share of the institute's storage (HW2).
5. **A surprise SMS bill.** Expected: the evening SMS is off by default, shows its monthly cost
   before it is switched on, sends at most one SMS per phone per day, never in quiet hours, and
   leaves room in the cap for absent alerts and receipts (HW3).
6. **Markup in text.** `<img src=x onerror=…>` in an entry is shown literally (HW1).

---

## HW0: The module key

- `module_key` gains `DIARY` (HW-1) in its own migration; `PLATFORM_MODULES` and
  `platform_set_module`'s list gain it, with the upsert (no backfill), as #53 did for HIFZ.
- Listed in `UNPRICED_MODULES` (free) until the S3 billing change adds `diary_paisa`, the `DIARY`
  invoice line kind and the billing SQL (backlog.md → Module keys). A billing test pins it off every
  invoice until then.
- `@RequireModule('DIARY')` on every route; every page under `/diary` and `/children/[id]/diary`
  belongs to it; the module off hides the guardian's diary line too.
- **Tests:** the platform switch (on, off, an institute made before the key), the guard, the
  billing test.

## HW1: Entries, the teacher's phone screen, drafts and the guardian view

**Goal:** posting and reading work end to end, on phones, without photos or SMS yet.

- **Entries** `diary_entries`: section (composite with its class level and year), subject (nullable
  for a general note; when set, composite with the section's class level, as
  `section_subject_teachers`), date, `kind` (`HOMEWORK` or `CLASSWORK`, HW-4), body (1–2000
  characters, HW-7), `due_on` (HOMEWORK only, optional, from the next day to 30 days later),
  author, status LIVE or WITHDRAWN (with a reason), `edited_at`, `version`, the last
  `submission_id`.
  - **One live entry per section, subject, date and kind** (a partial unique index, with
    `NULLS NOT DISTINCT` for the general note), so a re-post edits the same entry and the
    guardian's day stays tidy (HW-4).
  - **The date** is today, or a past day within the attendance edit window for teachers (any past
    day for OWNER/ADMIN, audited as `lateEdit`); never a future day (HW-5). Weekly off days and
    holidays are allowed (homework set on Thursday for Saturday).
  - **Edit** by the author, another teacher of the same pair, or OWNER/ADMIN, until withdrawn;
    an edited entry shows "edited" with the time (as notices, P6-N). **Withdraw** with a reason:
    off every guardian's page at once, kept for the record.
  - Every create, edit and withdrawal is audited (kind, section, subject, date, the body's length;
    never the body, as notices).
- **Saving: idempotent, with conflicts** (`PUT /diary/entries`, as `PUT /attendance/sessions`):
  `submissionId` new on every change, a retry answered from the row (`replayed: true`, no audit);
  `baseVersion` null for a new entry; a stale one, or a second "first" save by another phone, is
  409 `VERSION_CONFLICT` with the current entry; lock waits limited to 5 s (409 `BUSY`).
- **The teacher's screen** (`/diary`, phone first, 360 px):
  - Today's list: each (section, subject) the teacher is assigned, plus "general note" for their
    class-teacher sections, with what was already posted today.
  - The composer: kind chips (বাড়ির কাজ / ক্লাসের পড়া, labels HW-21), the text box with a
    character count, due-date chips ("পরের কর্মদিবস", computed from weekly off days and holidays by
    a pure `nextWorkingDay` in `packages/shared`, or pick a date), Save.
  - **Also post to:** the teacher's other sections of the same subject and class level, ticked in
    one step; each becomes its own entry (HW-6).
  - **Drafts on the phone** (`lib/diary/drafts.ts`, the attendance pattern): every keystroke kept
    in `localStorage` (`jantrik.diary:<user>:<tenant>:<section>:<subject|general>:<date>:<kind>`)
    with only ids and the text; removed when the server confirms that exact `submissionId`, or
    after 7 days. Network errors and 5xx retry with backoff, on `online` and when the tab is seen
    again; a pending draft is sent when the screen opens; a conflict that says the same as the
    server is settled silently; otherwise "X changed this at 10:30" with keep mine / keep theirs.
    The screen always says where the work is (kept on this phone / sending / couldn't send, trying
    again / posted at 10:42).
  - Past days within the edit window are one tap back.
- **The section's diary for staff** (`GET /diary/sections/:id?from&to`): the section's teachers
  and OWNER/ADMIN read every entry of the section (a co-teacher sees the others' subjects).
- **The head's overview** (`GET /diary/overview?date`, OWNER/ADMIN, HW-18): per section, the
  subjects with an assigned teacher and whether each got an entry today; print a section's week on
  A4 for the notice board or for guardians without a smartphone (HW-19).
- **The guardian's view** (`GET /me/children/:id/diary?from&to`, a week a page; web
  `/children/[id]/diary`; a line on the child's dashboard card: "আজ বাড়ির কাজ: ৩টি বিষয়"):
  - **What a guardian sees** (HW-11): LIVE entries of the child's **current-year** section, dated
    from the child's enrolment in it; compulsory subjects and general notes always; an optional
    subject only when the child chose it (`student_subject_choices`); ACTIVE children only. One
    pure function, `diaryVisibleTo()`, applied in SQL, as notices.
  - By day, today first; each entry with the subject (the institute's label), the kind, the text,
    the due date and the teacher's name as the institute typed it (`staff_profiles`).
  - "Due soon": HOMEWORK due in the next 7 days.
  - Opening a day marks its entries read for that person (`POST /diary/entries/read {ids}`,
    idempotent, only for oneself, as notices).
- **Who:** TEACHER (assigned pairs and class-teacher sections), OWNER and ADMIN write and read;
  ACCOUNTANT and STAFF without TEACHER get 403; GUARDIAN only through `/me/children` (HW-12).
- **Tests:** `diaryVisibleTo` units (current year, enrolment date, electives, inactive child,
  withdrawn entry, a child who changed section); access (another section's teacher → 403, another
  institute's section → 404, another child → 404); idempotent retries and conflicts; one live entry
  per key under concurrency; the edit window and future dates; markup shown as text;
  `nextWorkingDay` across a weekly off day and a holiday; RLS of every table; audit rows.
  Playwright: a teacher posts offline (the network cut in the test), comes back online, the
  guardian sees it.
- **Docs:** a new `docs/diary.md`; database.md → Diary; attendance.md (the shared draft pattern).

## HW2: Photos on entries

**Goal:** a teacher adds a photo of the board, a page or a worksheet; guardians open it.

- **A new file kind** `DIARY_IMAGE` (its own enum migration): JPEG, at most 1600 px on the long
  side and 250 KB (HW-8), in `FILE_LIMITS` and the database CHECKs; through `ImageService` (magic
  bytes, the pixel limit, re-encoding, metadata dropped) and `FileStore`, never `stored_files`
  directly.
- `diary_entry_images`: entry, file (kind-bound foreign key, `DIARY_IMAGE`), position 1–3 (unique
  per entry: at most 3 photos, HW-8). Removing a photo while editing deletes its file in the same
  transaction (the files.md pattern); a withdrawn entry keeps its photos until the retention rule
  (HW-9).
- **Routes:** `PUT /diary/entries/:id/images` (multipart, one file, the upload limits of files.md:
  5 MB in, `@OwnTransaction()`, the upload guard), `DELETE /diary/entries/:id/images/:position`,
  `GET /diary/entries/:id/images/:position` (the section's teachers, OWNER/ADMIN) and
  `GET /me/children/:id/diary/:entryId/images/:position` (the guardian, only when the entry is
  visible to them, else 404). Strong `ETag`, `Cache-Control: private, no-cache`, as photos.
- **On the phone:** the browser shrinks the photo before sending (`image-shrink.ts`); photos are
  uploaded only when online, after the entry is saved (the text draft works offline; a photo waits
  in the composer with "will upload when you're back online" while the page stays open, HW-17).
- **Storage** (HW-9, HW-10): a school with 20 sections and 6 subjects that adds one photo to a
  third of its entries stores about 40 × 250 KB = 10 MB a day, about 2 GB over 200 school days:
  twice the default per-institute total, all of it in the nightly `pg_dump`. So:
  - the diary may use at most half of the institute's file total (413 `DIARY_STORAGE_FULL` past
    it), so photos never block student photos or the logo;
  - photos are deleted 60 days after their academic year ends (the text stays, the entry says
    "photo removed"), by a daily job per institute listed in Redis (no cross-tenant SQL, as the
    import and punch retention jobs);
  - before many institutes use photos, files should move to a bucket (Sprint 1's S7: a new
    `FileStore` backend, no caller changes).
- **Tests:** a PDF or HEIC refused, an image's GPS gone after the pipeline, the fourth photo
  refused, the diary's storage share, a guardian of another section → 404, the retention job keeps
  the text and removes the files at exactly the limit (with the faketime database), RLS.

## HW3: The evening SMS and the unread count

**Goal:** guardians who rarely open the app still learn that there is homework, at a cost the
institute chose knowingly.

- **In the app** (always on with the module): the child card's diary line and an unread count per
  guardian (`GET /me/diary/unread-count`), cached in Redis per person under two versions (the
  institute's diary version, bumped after every publish, edit and withdrawal; the person's read
  version), exactly as the notices count (P6-I). Asked after first paint.
- **The evening SMS** (`diary_settings.evening_sms`, off by default, HW-13):
  - At the time the institute sets (default 17:00; refused inside quiet hours), one SMS per
    guardian phone per working day, only for days with at least one HOMEWORK entry the phone's
    children can see, to the primary guardian of each ACTIVE child. Siblings on one phone get one
    SMS (one line per child), as broadcasts merge phones.
  - Fixed Bangla text, at most 2 segments, e.g. "আজকের বাড়ির কাজ — তাসনিম: বাংলা, গণিত। রাফি:
    ইংরেজি। বিস্তারিত অ্যাপে। শাপলা উচ্চ বিদ্যালয়". When longer, the institute's name is dropped
    first, then names shortened, then "+২টি বিষয়" (as the entry SMS shortens). Subject names in
    Bangla (`name_bn`), never Arabic, so the length stays predictable.
  - Purpose `DIARY_DIGEST` (own enum migration); dedupe key `diary:<phone>:<date>`; queued with
    `TenantSmsService.queueAll` at the broadcasts' lower priority, all or nothing: the evening's
    SMS must fit in what is left of the cap **minus a 10 % reserve** for absent alerts and receipts;
    if they do not, nothing is sent and the OWNER/ADMIN dashboard says so for 3 days (as
    `FAILED_OVER_CAP`).
  - One run per institute and day, recorded in `diary_digest_runs` (date unique; SENT,
    NOTHING_TO_SEND, FAILED_OVER_CAP, or EXPIRED when the job runs more than 3 hours late), so a
    retried job sends nothing twice. A repeatable job every 5 minutes visits only the institutes
    listed in a Redis set (`diary:evening-tenants`, added after commit when the setting is saved
    on), each in its own tenant transaction.
  - **The cost, before switching it on:** the settings page shows the estimate: guardian phones ×
    working days in a month × segments × the platform's rate. A school of 500 students on about
    420 phones, 22 working days, 1 segment, ৳0.30: about 9,240 SMS and ৳2,770 a month; 2 segments
    double it. The cap: 420 SMS a day is under half of the automatic cap (2 × 500).
- **One entry as a broadcast** (HW-14): OWNER/ADMIN can open the broadcast composer from an entry
  ("send as SMS", `/broadcasts/new?diary=<id>`, targeted at its section, text prefilled), with the
  broadcast's own preview, cost and confirmation. Teachers never send SMS.
- **Push notifications** wait for the mobile app (Expo, later in Phase 1); the diary is ready for
  them (the same "new entries since" read state).
- **Tests:** the count's cache under a publish and a read racing; the evening run once per day
  under a retried job; siblings merged; the text's segments for long names; the cap reserve (fits,
  does not fit); quiet hours; a withdrawn entry before the run sends nothing for it; an inactive
  child gets nothing; no phone in the job payload or logs; RLS.

## HW4: Checking homework (phase 2, only if the owner wants it)

**Goal:** the teacher marks who did the homework, quickly, and guardians see it.

- `diary_checks`: entry (HOMEWORK only), student, status (`DONE`, `PARTLY`, `NOT_DONE`, `EXCUSED`),
  an optional note (≤ 200 characters), who checked, `version`. One row per entry and student.
- **The check screen** is the attendance register's twin: the roster by roll, every student DONE
  by default, a tap cycles the status; drafts on the phone and an idempotent submit
  (`PUT /diary/entries/:id/checks` with `submissionId` and `baseVersion`); the same conflict dialog.
- **Guardians** see the status and the note on the entry; a monthly line per subject ("not done:
  ২ বার").
- **Not in this plan** (HW-16): students or guardians uploading their work (photos of exercise
  books). It needs student logins, moderation and a bucket, and is a separate decision.
- **Tests:** the roster changed since the draft (409 `ROSTER_CHANGED`, as attendance); another
  section's teacher → 403; a guardian sees only their child's row; RLS.

---

## The madrasa angle

- **Kitab classes use the diary as it is.** With #47's `subject` label a Qawmi madrasa's screens
  say "কিতাব"; the kitab's Arabic name (`name_ar`) shows beside the Bangla one. CLASSWORK is the
  day's lesson of a kitab (e.g. "মিজান: পৃষ্ঠা ১২–১৪"); HOMEWORK is what to memorise or revise.
- **The kinds' words are labels, not code** (HW-21): `LABEL_KEYS` gains `diary_classwork` and
  `diary_homework` (defaults ক্লাসের পড়া / Class notes and বাড়ির কাজ / Homework); a madrasa
  template may set "আজকের সবক" **(verify the word madrasas use)**. No type check anywhere.
- **Hifz stays in Hifz.** A halaqa's lessons are per student (#53); the diary is per section. A
  halaqa's teacher can still post a general note; nothing is duplicated, and no code treats Hifz
  sections differently. The guardian's child page shows the Hifz line and the diary line side by
  side; the evening SMS carries no Hifz line (MP-21 kept Hifz SMS off) (HW-22).
- **Arabic text in entries** is kept as typed and shown with `dir="auto"` per paragraph, in Noto
  Naskh Arabic, loaded on demand (`apps/web/src/app/layout.tsx:68-73`), as the madrasa pack does
  for names. Arabic never goes into an SMS (subject names in Bangla only).
- **Days:** Friday off by default, from the attendance settings; if #50 (Hijri dates) has merged and
  the institute shows Hijri dates, the diary's day headings show the Hijri date beside the
  Gregorian one (display only).

## Digits and language

- All UI strings in bn and en through translation keys and their own route namespace (`diary`).
- Dates, due dates, weekdays and counts in Bangla digits in the bn UI (`formatDate`,
  `formatCount`), in the evening SMS and on the printed week; rolls and student codes in ASCII
  always (`formatIdentifier`).
- **Entry text is never converted:** a teacher's "পৃষ্ঠা 12" or "পৃষ্ঠা ১২" is stored and shown as
  typed. Bangla digits are accepted wherever a number is typed into a field (a date, a count), via
  `toAsciiDigits`.
- Subject and class names follow the UI locale (`name_bn` / `name_en`), the institute's labels
  through `useLabel()`, Arabic names beside them where set.
- CSV (the head's overview, if exported) as the other reports: UTF-8 with a BOM, ASCII digits,
  formula-safe cells.

## New tables at a glance

All tenant tables have forced RLS, `tenant_isolation`, composite keys, `ON UPDATE RESTRICT` foreign
keys, an index leading with `tenant_id`, explicit grants, an entry in `schema-safety.test.ts` and an
isolation test in `packages/db/test/diary-rls.test.ts` (the database.md checklist).

| Table                | Phase | Grants (jantrik_app) | Note                                                             |
| -------------------- | ----- | -------------------- | ---------------------------------------------------------------- |
| `diary_settings`     | HW1   | S I U                | ≤ 1 per tenant; the evening SMS switch and time (HW3)            |
| `diary_entries`      | HW1   | S I, U by column     | never deleted (withdrawn); one live per section/subject/day/kind |
| `diary_reads`        | HW1   | S I                  | only for oneself (restrictive policy, as `notice_reads`)         |
| `diary_entry_images` | HW2   | S I D                | ≤ 3 per entry; kind-bound FK to `stored_files`                   |
| `diary_digest_runs`  | HW3   | S I U                | one per tenant and day                                           |
| `diary_checks`       | HW4   | S I U                | one per entry and student                                        |

**Changed tables and enums:**

- `module_key` + `DIARY` (HW0, own migration); `PLATFORM_MODULES`, `platform_set_module`'s list,
  `UNPRICED_MODULES`. `diary_paisa` and `invoice_line_kind` + `DIARY` at the S3 billing change.
- `stored_file_kind` + `DIARY_IMAGE` (HW2, own migration); `FILE_LIMITS` and the size CHECK.
- `sms_purpose` + `DIARY_DIGEST` (HW3, own migration).
- `LABEL_KEYS` + `diary_classwork`, `diary_homework` (HW1; no backfill: a missing label falls back
  to the template's, then the screen's own word, as #47 does for `subject`).

**New database roles:** none. **New definer functions:** none beyond `platform_set_module`'s new
list.

## Environment variables

None (the diary's storage share is a constant next to `FILE_STORAGE_PER_TENANT_MB`; HW-10).

## Decisions for the owner

Nothing here is decided. The **blocks** column names the first phase that needs the answer.

| #     | Decision                                | Recommended default                                                                                                                                                       | Blocks |
| ----- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| HW-1  | Module key and name                     | `DIARY`, shown as "ডায়েরি" / "Diary" (homework and class notes), free until the S3 billing change; alternative key `HOMEWORK`                                            | HW0    |
| HW-2  | Separate from notices                   | Yes: its own tables (teachers write, subjects, due dates, photos); it copies the notices' visibility, read and unread-count patterns, not their tables                    | HW1    |
| HW-3  | Who may post                            | A section's subject teachers for their subject; its class teacher for any subject and for general notes; OWNER/ADMIN for any                                              | HW1    |
| HW-4  | Kinds and how many                      | HOMEWORK and CLASSWORK; one live entry per section, subject, date and kind (a re-post edits it)                                                                           | HW1    |
| HW-5  | Which dates                             | Today, or back within the attendance edit window (OWNER/ADMIN any past day, audited); never ahead; off days and holidays allowed                                          | HW1    |
| HW-6  | Posting to several sections             | "Also post to" the teacher's other sections of the same subject and class; each its own entry                                                                             | HW1    |
| HW-7  | Text                                    | Plain text, 1–2000 characters, links shown as text (as notices)                                                                                                           | HW1    |
| HW-8  | Attachments                             | Photos only (JPEG after re-encoding), at most 3 per entry, 1600 px and 250 KB each; no PDF (it cannot be re-encoded safely; a later decision with a bucket)               | HW2    |
| HW-9  | Photo retention                         | Deleted 60 days after their academic year ends; the text stays                                                                                                            | HW2    |
| HW-10 | Storage                                 | Diary photos may use at most half of the institute's file total; move files to a bucket (S7) before wide use                                                              | HW2    |
| HW-11 | What a guardian sees                    | The child's current-year section from their enrolment in it; compulsory subjects, general notes, and optional subjects the child chose; ACTIVE children only              | HW1    |
| HW-12 | Students' own logins                    | Not in this plan (the STUDENT role exists, no student logins are made today); guardians only                                                                              | HW1    |
| HW-13 | The evening SMS                         | Off by default; one SMS per guardian phone per working day with homework, 17:00 by default, all or nothing within the cap minus a 10 % reserve, cost estimate shown first | HW3    |
| HW-14 | SMS for one entry                       | Only OWNER/ADMIN, through the broadcast composer with its preview and cost; teachers never send SMS                                                                       | HW3    |
| HW-15 | Push notifications                      | With the mobile app later; until then the in-app unread count                                                                                                             | HW3    |
| HW-16 | Submissions and checking                | Phase 2 (HW4), only if you want it: the teacher's quick check list; no uploads by students or guardians                                                                   | HW4    |
| HW-17 | Photos offline                          | Text drafts work offline; photos upload only when online (kept in the open composer meanwhile); offline photo queues later                                                | HW2    |
| HW-18 | The head's overview                     | Yes, OWNER/ADMIN: sections and subjects without an entry today                                                                                                            | HW1    |
| HW-19 | Printing                                | A section's week on A4 (notice board, guardians without smartphones)                                                                                                      | HW1    |
| HW-20 | Teacher's name on entries               | Shown to guardians, as the institute typed it (`staff_profiles`)                                                                                                          | HW1    |
| HW-21 | The kinds' words                        | Labels `diary_homework` and `diary_classwork`, defaults বাড়ির কাজ and ক্লাসের পড়া; a madrasa may use "আজকের সবক" **(verify the usual words in schools and madrasas)**   | HW1    |
| HW-22 | Hifz halaqas                            | No special case: Hifz lessons stay in Hifz; the diary works for any section; no Hifz line in the evening SMS                                                              | HW1    |
| HW-23 | A child who changes section mid-year    | Sees only the new section's entries, from the move                                                                                                                        | HW1    |
| HW-24 | Due date limits                         | Optional; from the next day to 30 days later; "next working day" offered from the off days and holidays                                                                   | HW1    |
| HW-25 | Who reads a section's diary among staff | The section's teachers (every subject) and OWNER/ADMIN; not accountants or other staff                                                                                    | HW1    |
| HW-26 | Sprint split                            | HW0–HW1 first; HW2 and HW3 next, in parallel; HW4 after the owner's yes                                                                                                   | —      |

## How each phase runs

As Sprint 1's "How each phase runs": branch `feature/diary-hwN-<name>` from an up-to-date `main`, a
detailed plan approved first, TDD task by task, the full gates, the review subagent (database and
access for HW1, uploads for HW2, SMS cost and the cap for HW3), the PR as a draft with green CI, a
report. HW0 is Tier C (a definer function): the owner merges it; HW1–HW4 are Tier B under #51's
policy.

## Risks

- **Storage.** Photos are the largest thing schools would store, in Postgres and its backups.
  Mitigation: small images, at most 3 per entry, the diary's share of the total, retention, and the
  bucket move before wide use.
- **SMS cost.** A daily SMS per family is the most expensive recurring SMS an institute could
  switch on. Mitigation: off by default, the cost shown first, one per phone per day, the cap
  reserve.
- **Adoption.** Teachers stop posting if it takes longer than writing in the diary book.
  Mitigation: the one-minute phone flow, "also post to", drafts that never lose text, a quick
  look at one real teacher using it before HW2 **(verify with a school)**.
- **Guardians without smartphones.** Many see nothing in the app. Mitigation: the evening SMS and
  the printed week.
- **Teaching assignments not set up.** Many institutes have no subject teachers set; then only
  class teachers and admins can post. Mitigation: the diary screen tells an admin which sections
  have no assignments, linking to setup.
- **Scope.** Checking (HW4) grows into an assignments system; kept a separate decision.

## Size

**L in total:** HW0 S, HW1 L, HW2 M, HW3 M, HW4 M (only if chosen). HW0–HW1 alone (posting and
reading, offline drafts) is M–L and already useful.

## Sources

- In this repository: CLAUDE.md, docs/notices.md (visibility, reads, unread count, broadcasts,
  cost, the cap, quiet hours), docs/attendance.md (drafts, the edit window, working days),
  docs/files.md (the image pipeline, storage total, routes), docs/platform.md (the SMS rate),
  docs/auth.md (access inside a role), docs/database.md (the checklist), docs/backlog.md (module
  keys), docs/plans/sprint-1.md (global constraints, S7), docs/plans/sprint-2-madrasa-pack.md
  (format), `packages/db/prisma/schema.prisma`,
  `packages/shared/src/{notices,sms,broadcasts,files,setup-values}.ts`,
  `apps/api/src/sms/tenant-sms.service.ts`, `apps/api/src/config/env.ts`,
  `apps/web/src/lib/attendance/register-controller.ts`,
  `apps/web/src/app/(app)/dashboard/page.tsx`.
- Draft PRs read for patterns: #53 (Hifz: the key, drafts, the guardian view), #47 (the `subject`
  label, Arabic names), #50 (Hijri dates), #51 (the merge tiers), #58 (the export inventory).
- The words schools and madrasas use for the diary, and how teachers set homework today: general
  knowledge, marked **(verify)**.
