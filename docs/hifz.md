# Hifz tracker (madrasa pack 1b)

Module `HIFZ`. Plan: [plans/sprint-2-madrasa-phase-1.md](plans/sprint-2-madrasa-phase-1.md) →
"PR 1b". API: [`apps/api/src/hifz`](../apps/api/src/hifz). Web: [`apps/web/src/app/(app)/hifz`](<../apps/web/src/app/(app)/hifz>),
[`apps/web/src/components/hifz`](../apps/web/src/components/hifz) and
[`apps/web/src/lib/hifz`](../apps/web/src/lib/hifz). Rules: [`packages/shared/src/hifz.ts`](../packages/shared/src/hifz.ts).
Tables and RLS: [database.md](database.md) → "Madrasa pack 1b". The full register (lokma,
tilawat, shabina, the monthly report, the printouts, the guardian switch) came with build program
item 5: [The register](#the-register-build-program-item-5) below.

The owner's words: "Hifz tracker (sabaq, sabqi, amukhta, progress by para, teacher entry on
phone, guardian view)."

## Terms and model

- **Sabaq** (সবক): the new lesson heard today. **Sabqi** (সবকি): the recent lessons, usually the
  current para so far. **Amukhta** (আমুখতা): older memorised paras (elsewhere "manzil") (MP-16).
- **A halaqa is a section** of a class whose `tracks_hifz` is true (MP-15). In the QAWMI template it
  is the Hifz department's jamaat, হিফয জামাত (build program item 1, [madrasa.md](madrasa.md) →
  Departments: the department, হিফযুল কুরআন, is never shown in the class's place). Any institute can
  set it on any class in setup (the class dialog shows the switch while HIFZ is on), so a school
  with a Hifz wing works the same. No institute-type check anywhere. Its teachers are the section's
  teachers (`section_teachers`).
- **One live lesson per student, day and kind** (a partial unique index on ACTIVE lessons).
- **Positions** (MP-17): para (juz) 1–30 and page 1–30 on the 15-line mushaf (about 20 pages a
  para; **verify with a Hafizia**). A missing page is the start of the para (from) or its end (to),
  so amukhta can be whole paras. A **sabaq** names both pages and spans at most two paras; lines
  are optional. Mistakes and stumbles (আটকা) are 0–99, a note up to 300 characters.
- **Quality** (MP-18): ভালো, মোটামুটি, দুর্বল, আবার শোনাতে হবে (GOOD, FAIR, WEAK, REPEAT).
- **Para states** (MP-20): a row per student and para, NOT_STARTED, IN_PROGRESS or MEMORIZED (a
  missing row is not started; rows are never deleted, so a correction sets NOT_STARTED).
  - **The shown state is the further of two** (`hifzParaState`, MP-34 as changed by review round 1
    of #53): the state **set by hand** (`hand_state`, with `hand_memorized_on`) and the state the
    **live sabaq lessons** give: the latest sabaq marked **"completes the para"** that ends in it
    (`para_to`) → MEMORIZED on its day (named on the row, `completed_by_lesson_id`); any live sabaq
    covering it → IN_PROGRESS; none → NOT_STARTED. Order: NOT_STARTED < IN_PROGRESS < MEMORIZED.
  - **By hand** (the halaqa's teachers, OWNER/ADMIN): any state, `weak`, and the day memorised (a
    student who joins with paras memorised, a para begun before joining). Memorised by hand keeps
    its own date and names no sabaq. A hand NOT_STARTED gives way to live lessons (to undo a
    lesson, void or fix it).
  - **Every change of a sabaq (saved, fixed, voided) settles the paras it covered, and the paras it
    covers now,** from those two: a sabaq typed for para 25 and fixed to para 7 leaves 25 not
    started; a para begun by hand that a sabaq memorised is begun again once that sabaq is voided;
    a para memorised by hand stays memorised.
  - **Weak:** marked by hand (`weakByHand`), or its last sabqi or amukhta was WEAK or REPEAT
    (computed, so hearing it well again clears it). The para dialog edits only the hand mark and
    says when a para is weak by its last revision only.

## Saving: idempotent, with conflicts (as attendance)

`PUT /hifz/lessons` writes one student's lesson of one kind on one day.

- `submissionId`: new on every change on the phone. A request whose `submissionId` is the lesson's
  last one is a retry: answered from the row (`replayed: true`), nothing changed, no audit. A retry
  whose lesson was voided since is answered from the voided row.
- `baseVersion`: the version the phone started from, **null for a lesson not heard yet**. A stale
  one, or a second "first" save of the same lesson (two phones), gets **409 `VERSION_CONFLICT`**
  with the current lesson (`lesson: null` when it was voided). Never a 500: the insert is
  `ON CONFLICT DO NOTHING` under the live-lesson index.
- **Lock order:** the lesson row first (`FOR NO KEY UPDATE`: a para row's foreign-key check takes
  `FOR KEY SHARE` on the sabaq it names, which `FOR UPDATE` would block, deadlocking a void with a
  save), then the student's para rows in para order; each para's sabaqs are read after its row is
  locked. Setting a para by hand takes only its para row. A request that runs out of lock time
  answers 409 `BUSY`, which the phone tries again.
- **A racing copy of one save** (the same `submissionId`, e.g. a retry sent while the first is on
  its way) is answered from the row (`replayed: true`), never as a conflict.
- **Who:** the halaqa's teachers; OWNER/ADMIN any halaqa (403 `NOT_ASSIGNED` otherwise). The
  section must be a current-year halaqa (422 `NOT_A_HALAQA`, `SECTION_NOT_CURRENT`); the student
  must be in it that day, in its year (422 `NOT_IN_HALAQA`).
- **When:** never a future day (422 `FUTURE_DATE`); teachers within the attendance settings' edit
  window (403 `EDIT_WINDOW_CLOSED`); OWNER/ADMIN any past day, audited as `lateEdit`. Weekly off
  days and holidays are allowed (many madrasas hear lessons every day).
- **Voids** (`POST /hifz/lessons/:id/void`, OWNER/ADMIN, a reason of 3–300 characters, MP-19): the
  lesson stays, out of every count; a second void changes nothing.
- **Audit:** every create, change and void (`hifz_lesson`), every para state change
  (`hifz_para_status`, with the lesson that caused it or `byHand`), a row created by either too.

## Routes (module HIFZ on every one)

| Route                                    | Who                                        | Does                                                                   |
| ---------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------- |
| `GET /hifz/halaqas`                      | TEACHER (own), OWNER/ADMIN (all)           | current-year halaqas, students and today's lessons heard by kind       |
| `GET /hifz/halaqas/:sectionId/day?date=` | the halaqa's teachers, OWNER/ADMIN         | students by roll, the day's lessons, each kind's last lesson (prefill) |
| `PUT /hifz/lessons`                      | the halaqa's teachers, OWNER/ADMIN         | one lesson, idempotent, with the version check                         |
| `POST /hifz/lessons/:id/void`            | OWNER/ADMIN                                | void with a reason; the para map is recomputed                         |
| `GET /hifz/students/:id`                 | the student's halaqa teachers, OWNER/ADMIN | the 30-para map, summary, last 30 days, pace, projection               |
| `PUT /hifz/students/:id/paras/:para`     | the student's halaqa teachers, OWNER/ADMIN | a para's state by hand                                                 |
| `GET /hifz/overview?date=`               | OWNER/ADMIN                                | per halaqa sabaq heard and missing; weak paras; amukhta overdue (30 d) |
| `GET /me/children/:id/hifz`              | GUARDIAN of that child (404 otherwise)     | the same report, read only (403 while the guardian view is off)        |

A module that is off answers 403 (the module guard), as every module does. The platform switches
HIFZ on or off ([platform.md](platform.md)). It was free until self-serve step 2b (MP-14); since
then it has a price in the institute's plan, ৳0 until a platform admin sets one.

## Pace and projection

- **Pace:** sabaq pages a working week over the last 28 days (today included), from the
  student's first sabaq if later: pages heard ÷ working days × working days a week. Weekly off days
  and holidays are not days without a lesson; voided lessons are ignored. Pages: lines ÷ 15 when
  given, else the pages (20 a para across a para end).
- **Projection:** the paras not memorised × 20 pages at that pace, in calendar days, shown as a
  month; nothing without a pace, once all 30 are memorised, or past 20 years.

## Screens

- **`/hifz`** (the ustad, phone first, 360 px): a teacher with one halaqa lands on its day; others
  pick one. A card per student by roll with three blocks (সবক, সবকি, আমুখতা): closed, a block
  says what was heard (with its quality) or where the last one ended ("আগের বার: ১২ পারা, পৃষ্ঠা
  ১৪"); open, para and page steppers (44 px buttons, Bangla digits typed), the quality chips,
  mistakes and stumbles, "this sabaq finishes the para", a note. A sabaq starts on the page after
  the last one, the same length; after the last pages of a para (page 20 on) or a sabaq that
  completed its para, on page 1 of the next para; after para 30 nothing is offered (the plain
  form). Sabqi and amukhta start where they were. **Save** per student sends each changed kind.
  Days before today are one tap back (teachers within the edit window).
- **Always the day as it is now:** the day is loaded again every time it opens (never shown from
  the cache), and a "today" view asks the server's today again when the phone comes back to the
  tab and every 5 minutes: once the day has passed it stops writing and loads the new day.
- **Drafts on the phone** (`lib/hifz/drafts.ts`): every change is written to `localStorage` at once
  (`jantrik.hifz:<user>:<tenant>:<section>:<date>`), with only the student's id, roll and name and
  the lesson; removed once the server confirms that exact `submissionId`, or after 7 days. A
  lost connection or a 5xx keeps the lesson ("couldn't send; it is sent again by itself") and sends
  it again when the phone is back online and every 15 s; a lesson pending when the page closed is
  sent when the day opens again; a busy server (409 `BUSY`) is tried again the same way. A
  conflict that says the same as the saved lesson is settled silently, and so is one with the
  phone's own earlier save whose answer was lost (the phone keeps the last 5 such submission ids,
  also in the draft): it goes on from that save. Otherwise "X changed this at 10:30: …" with keep
  mine (goes on from their version) or keep theirs. A retry answered from a lesson voided since
  shows it not heard. The banner counts lessons not sent; the connection screen counts them too
  (numbers only). The day itself needs the server to open (unlike the attendance register, which
  opens from its draft).
- **`/hifz/students/[id]`:** the 30-para map (memorised: filled with a tick; in progress: soft with
  a dot; not started: dashed; weak: a ring and a warning icon, never colour alone), the counts,
  pace and projection, the last 30 days. The halaqa's teachers and OWNER/ADMIN tap a para to set it;
  OWNER/ADMIN void a lesson from the list.
- **`/hifz/overview`** (OWNER/ADMIN) and a **dashboard tile** (today's sabaq heard / students).
- **Guardians:** a line on the child's card ("আজ সবক: ৭ পারা, পৃষ্ঠা ১২–১৩", the paras memorised)
  and `/children/[id]/hifz`, the map and the last 30 days, read only. No Hifz SMS (MP-21).

## The register (build program item 5)

Plan: [plans/hifz-register.md](plans/hifz-register.md); decisions HR-1 to HR-15 in
[decisions-pending.md](decisions-pending.md) → "Build program item 5" (decided alone, for the owner
to confirm). Rules: [`packages/shared/src/hifz-register.ts`](../packages/shared/src/hifz-register.ts).
Tables: [database.md](database.md) → "The Hifz register". Layouts marked **(verify against a real
madrasa's register)** were chosen without a madrasa's paper form.

- **Three counts a lesson** (HR-1): ভুল (a mistake, corrected), আটকা (a stumble: he stopped and
  went on by himself) and **লোকমা** (lokma: he was given the word; each prompt counts once). Lokma
  lives in its own table (`hifz_lesson_prompts`, HR-2), written with the lesson, under its lock,
  version and audit (`hifz_lesson`). In `PUT /hifz/lessons` it is optional: left out, the lesson's
  lokma is unchanged (HR-3). **A lesson heard before item 5 has none: "not recorded"** (—, লেখা
  হয়নি), never 0; its stumbles stay as they were (an old আটকা may include prompts). While phones
  still hold pages from before item 5 (HR-14), a new page and an old one saving the same lesson
  settle silently when the only difference is the lokma the old page left out: the new page goes
  on from the saved lesson and adds its count; an old form (lokma left out) never conflicts over
  a saved count.
- **Tilawat and remark** (HR-4): one record per student and day, what he recited (para and page
  from–to, pages optional) and the ustad's remark (≤ 300 characters), either may be empty; a
  cleared record keeps its row. `PUT /hifz/tilawat` follows the lesson save: `submissionId`
  replays, `baseVersion` conflicts (409 `VERSION_CONFLICT` with the current `tilawat`), the halaqa
  and date rules, audited `hifz_tilawat`. On the phone it is a fourth block per student, sent by
  the same Save and kept in the same drafts. **(verify against a real madrasa's register)**
- **The weekly shabina** (HR-5, HR-6): Saturday to Friday on the institute's calendar, stored by
  its Saturday: paras set and recited (whole paras, 0–30, recited ≤ set; set 0: none that week),
  lokma and mistakes (0–999), a remark. Teachers write from the Saturday until the edit window
  after its Friday; OWNER/ADMIN any begun week of the year (late edits audited); never a week still
  to come (422 `FUTURE_DATE`). `PUT /hifz/shabina` is idempotent with conflicts (`shabina` in the
  409), audited `hifz_shabina`. No phone drafts on the weekly form. **(verify against a real
  madrasa's register)**
- **The monthly report** (HR-7, HR-8, HR-12): days present (present + late on the attendance
  register; "—" while ATTENDANCE is off), sabaq days, sabaq pages, mistakes, stumbles and lokma
  (over the lessons where it was recorded, saying how many were not), the paras memorised, the last
  sabaq, by kind, the days with any entry, the shabina weeks **whose Friday falls in the month**,
  the remarks. Voided lessons never count. Printed on A4 portrait with the institute header
  (logo, name, address, phone), the Hijri months beside the Gregorian when the institute shows
  Hijri dates, and signature lines for the ustad (the halaqa's class teacher, by name) and the head
  (the profile's head title, else প্রতিষ্ঠান প্রধান). Guardians see it too, read only.
- **The printouts** (HR-9): a day's and a week's sheet per halaqa, A4 landscape, students by
  roll, blank by default (the blank Hifz form) or filled with what was saved, with the ustad's
  signature line. The week (screen and sheet) lists everyone on the register on any of its days;
  **the day sheet drops a student who left before that day** (HR-15: on it up to his leaving
  day). **(verify against a real madrasa's register)**
- **One register per student, whichever halaqa heard it** (HR-13): lessons, tilawat and shabina
  are unique per student and day (or week), not per halaqa, so the day screen, the week and the
  filled sheets show a student's entries whoever saved them. A student moved to another halaqa
  takes the week's earlier entries with him; the old halaqa no longer lists him.
- **The guardian view** (HR-10): a HIFZ setting (`hifz_settings.guardian_view`, no row = on),
  switched by OWNER/ADMIN on setup → হিফয. Off: every guardian Hifz route answers 403
  `HIFZ_GUARDIAN_VIEW_OFF` whatever the child (checked before the link, so an id reveals
  nothing); the child card's line goes and the child's Hifz pages say the madrasa does not show
  them. Staff screens are unaffected. Audited `hifz_settings`.

| Route                                       | Who                                          | Does                                                                     |
| ------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------ |
| `PUT /hifz/lessons` (+ `lokma`)             | the halaqa's teachers, OWNER/ADMIN           | `lokma` 0–99, optional: left out = unchanged                             |
| `GET /hifz/halaqas/:sectionId/day` (+)      | the same                                     | each lesson's `lokma` (null: not recorded), each student's tilawat       |
| `PUT /hifz/tilawat`                         | the same                                     | one student's tilawat and remark of a day                                |
| `GET /hifz/halaqas/:sectionId/week?weekOf=` | the same                                     | Saturday–Friday: students, lessons, tilawat, shabina, the print header   |
| `PUT /hifz/shabina`                         | the same                                     | one student's week                                                       |
| `GET /hifz/students/:id/month?month=`       | the student's halaqa teachers, OWNER/ADMIN   | the monthly report with the print header (422 `OUTSIDE_YEAR` outside it) |
| `GET /hifz/settings`, `PUT /hifz/settings`  | OWNER/ADMIN                                  | the guardian view switch                                                 |
| `GET /me/children/:id/hifz/month?month=`    | GUARDIAN of that child, while the view is on | the monthly report, read only                                            |

Screens: the day's lesson blocks gain a লোকমা stepper and a fourth block, **তিলাওয়াত ও মন্তব্য**;
the day links to **`/hifz/week`** (the week's sabaq days and the shabina form per student, a week
back or forward) and the printouts **`/hifz/print/day`** and **`/hifz/print/week`**; the student's
report links to **`/hifz/students/[id]/month`**, the guardian's to **`/children/[id]/hifz/month`**;
**setup → হিফয** (`/setup/hifz`) holds the switch. Playwright: `apps/web/e2e/hifz-register.spec.ts`.

## Demo data

The demo madrasa (`nur-madrasa`) runs HIFZ: its halaqa হিফয জামাত ক (in the Hifz department) has
five students (rolls 1–5; guardians `01831000111`–`01831000115`) with para states set by hand (one
at 12 paras, one at 29, one with a weak para) and 15 working days of sabaq, sabqi and amukhta heard
by its ustad (`01331000002`), deterministic; today is left to hear. Since build program item 5: a
lokma count on the last five working days' lessons (the older ones "not recorded"), a tilawat on
most days with a remark now and then, and a shabina in each of the two whole weeks before this one
(none for the student with nothing memorised yet). Playwright: `apps/web/e2e/hifz.spec.ts` and
`hifz-register.spec.ts`.
