# Hifz tracker (madrasa pack 1b)

Module `HIFZ`. Plan: [plans/sprint-2-madrasa-phase-1.md](plans/sprint-2-madrasa-phase-1.md) →
"PR 1b". API: [`apps/api/src/hifz`](../apps/api/src/hifz). Web: [`apps/web/src/app/(app)/hifz`](<../apps/web/src/app/(app)/hifz>),
[`apps/web/src/components/hifz`](../apps/web/src/components/hifz) and
[`apps/web/src/lib/hifz`](../apps/web/src/lib/hifz). Rules: [`packages/shared/src/hifz.ts`](../packages/shared/src/hifz.ts).
Tables and RLS: [database.md](database.md) → "Madrasa pack 1b".

The owner's words: "Hifz tracker (sabaq, sabqi, amukhta, progress by para, teacher entry on
phone, guardian view)."

## Terms and model

- **Sabaq** (সবক): the new lesson heard today. **Sabqi** (সবকি): the recent lessons, usually the
  current para so far. **Amukhta** (আমুখতা): older memorised paras (elsewhere "manzil") (MP-16).
- **A halaqa is a section** of a class whose `tracks_hifz` is true (MP-15). The QAWMI template's
  হিফযুল কুরআন class sets it; any institute can set it on any class in setup (the class dialog
  shows the switch while HIFZ is on), so a school with a Hifz wing works the same. No
  institute-type check anywhere. Its teachers are the section's teachers (`section_teachers`).
- **One live lesson per student, day and kind** (a partial unique index on ACTIVE lessons).
- **Positions** (MP-17): para (juz) 1–30 and page 1–30 on the 15-line mushaf (about 20 pages a
  para; **verify with a Hafizia**). A missing page is the start of the para (from) or its end (to),
  so amukhta can be whole paras. A **sabaq** names both pages and spans at most two paras; lines
  are optional. Mistakes and stumbles (আটকা) are 0–99, a note up to 300 characters.
- **Quality** (MP-18): ভালো, মোটামুটি, দুর্বল, আবার শোনাতে হবে (GOOD, FAIR, WEAK, REPEAT).
- **Para states** (MP-20): a row per student and para, NOT_STARTED, IN_PROGRESS or MEMORIZED (a
  missing row is not started; rows are never deleted, so a correction sets NOT_STARTED).
  - A sabaq marked **"completes the para"** makes its last para (`para_to`) MEMORIZED in the same
    transaction and names itself on the row (`completed_by_lesson_id`). A live sabaq makes the paras
    it covers IN_PROGRESS when they are not started.
  - **By hand** (the halaqa's teachers, OWNER/ADMIN): any state, `weak`, and the day memorised (a
    student who joins with paras memorised). A state set by hand names no lesson and is never
    changed by a void.
  - **A void or a changed sabaq recomputes** the paras it covered from the live sabaq lessons: a para
    memorised by that sabaq goes back to IN_PROGRESS (another live sabaq covers it) or NOT_STARTED,
    unless another live completing sabaq of it remains (then that one names it).
  - **Weak:** marked by hand, or its last sabqi or amukhta was WEAK or REPEAT (computed, so hearing
    it well again clears it).

## Saving: idempotent, with conflicts (as attendance)

`PUT /hifz/lessons` writes one student's lesson of one kind on one day.

- `submissionId`: new on every change on the phone. A request whose `submissionId` is the lesson's
  last one is a retry: answered from the row (`replayed: true`), nothing changed, no audit. A retry
  whose lesson was voided since is answered from the voided row.
- `baseVersion`: the version the phone started from, **null for a lesson not heard yet**. A stale
  one, or a second "first" save of the same lesson (two phones), gets **409 `VERSION_CONFLICT`**
  with the current lesson (`lesson: null` when it was voided). Never a 500: the insert is
  `ON CONFLICT DO NOTHING` under the live-lesson index.
- **Lock order:** the lesson row (`FOR UPDATE`) first, then the student's para rows in para order.
  Setting a para by hand takes only its para row.
- **Who:** the halaqa's teachers; OWNER/ADMIN any halaqa (403 `NOT_ASSIGNED` otherwise). The
  section must be a current-year halaqa (422 `NOT_A_HALAQA`, `SECTION_NOT_CURRENT`); the student
  must be in it that day, in its year (422 `NOT_IN_HALAQA`).
- **When:** never a future day (422 `FUTURE_DATE`); teachers within the attendance settings' edit
  window (403 `EDIT_WINDOW_CLOSED`); OWNER/ADMIN any past day, audited as `lateEdit`. Weekly off
  days and holidays are allowed (many madrasas hear lessons every day).
- **Voids** (`POST /hifz/lessons/:id/void`, OWNER/ADMIN, a reason of 3–300 characters, MP-19): the
  lesson stays, out of every count; a second void changes nothing.
- **Audit:** every create, change and void (`hifz_lesson`), every para state change
  (`hifz_para_status`, with the lesson that caused it or `byHand`).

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
| `GET /me/children/:id/hifz`              | GUARDIAN of that child (404 otherwise)     | the same report, read only                                             |

A module that is off answers 403 (the module guard), as every module does. The platform switches
HIFZ on or off ([platform.md](platform.md)); it is **free until the S3 billing change** (MP-14):
no price column, never on an invoice, and the platform screen says so.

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
  the last one, the same length; sabqi and amukhta start where they were. **Save** per student
  sends each changed kind. Days before today are one tap back (teachers within the edit window).
- **Drafts on the phone** (`lib/hifz/drafts.ts`): every change is written to `localStorage` at once
  (`jantrik.hifz:<user>:<tenant>:<section>:<date>`), with only the student's id, roll and name and
  the lesson; removed once the server confirms that exact `submissionId`, or after 7 days. A
  lost connection or a 5xx keeps the lesson ("couldn't send; it is sent again by itself") and sends
  it again when the phone is back online and every 15 s; a lesson pending when the page closed is
  sent when the day opens again. A conflict that says the same as the saved lesson is settled
  silently; otherwise "X changed this at 10:30: …" with keep mine (goes on from their version) or
  keep theirs. The banner counts lessons not sent; the connection screen counts them too
  (numbers only). The day itself needs the server to open (unlike the attendance register, which
  opens from its draft).
- **`/hifz/students/[id]`:** the 30-para map (memorised: filled with a tick; in progress: soft with
  a dot; not started: dashed; weak: a ring and a warning icon, never colour alone), the counts,
  pace and projection, the last 30 days. The halaqa's teachers and OWNER/ADMIN tap a para to set it;
  OWNER/ADMIN void a lesson from the list.
- **`/hifz/overview`** (OWNER/ADMIN) and a **dashboard tile** (today's sabaq heard / students).
- **Guardians:** a line on the child's card ("আজ সবক: ৭ পারা, পৃষ্ঠা ১২–১৩", the paras memorised)
  and `/children/[id]/hifz`, the map and the last 30 days, read only. No Hifz SMS (MP-21).

## Demo data

The demo madrasa (`nur-madrasa`) runs HIFZ: its halaqa হিফযুল কুরআন ক has five students (rolls
1–5; guardians `01831000111`–`01831000115`) with para states set by hand (one at 12 paras, one at
29, one with a weak para) and 15 working days of sabaq, sabqi and amukhta heard by its ustad
(`01331000002`), deterministic; today is left to hear. Playwright: `apps/web/e2e/hifz.spec.ts`.
