# The class diary (build program item 10b, HW0 and HW1)

Module `DIARY` (ডায়েরি / Diary; switched on and priced per institute by the platform). Plans:
[plans/homework-diary.md](plans/homework-diary.md) (the sprint) and
[plans/homework-diary-hw1.md](plans/homework-diary-hw1.md) (what this build did). API:
[`apps/api/src/diary`](../apps/api/src/diary). Web:
[`apps/web/src/app/(app)/diary`](<../apps/web/src/app/(app)/diary>),
[`apps/web/src/components/diary`](../apps/web/src/components/diary) and
[`apps/web/src/lib/diary`](../apps/web/src/lib/diary). Rules:
[`packages/shared/src/diary.ts`](../packages/shared/src/diary.ts). Table and RLS:
[database.md](database.md) → "The class diary". Decisions HW-1 to HW-37 in
[decisions-pending.md](decisions-pending.md) → "Build program item 10b", decided alone (8 Dec 2026),
for the owner to confirm.

A teacher writes, from a phone, what a section did in class and what it has to do at home; the
guardians of that section's children read it; the head sees which classes got nothing today. No
photos (HW2), no evening SMS or read count (HW3) and no checking of homework (HW4) yet.

## Terms and model

- **An entry** (`diary_entries`) is one section's, one day's, one kind's text for one subject, or
  for the **general note** (no subject: what the class teacher says to the whole section). One
  live entry per section, subject-or-general, day and kind.
- **Two kinds:** HOMEWORK and CLASSWORK, in the institute's words: label keys `diary_homework`
  (বাড়ির কাজ / Homework) and `diary_classwork` (ক্লাসের পড়া / Class notes), renamed on setup →
  labels while DIARY is on.
- **The text** is plain text as typed: trimmed, 1–2000 characters, never only spaces; shown with
  `dir="auto"` and its line breaks; markup and links are shown as text, never rendered.
- **A due day** is for homework only: from the day after the entry's day to 30 days after
  (`DUE_NOT_ALLOWED`, `DUE_OUT_OF_RANGE`). The screen offers the next working day (no weekly off
  day, no holiday), tomorrow when that differs, or a date.
- **Withdrawn, never deleted:** a withdrawal needs a reason (3–300 characters), takes the entry off
  every guardian's page, keeps it on the staff's week struck through with the reason, and frees
  the day for a new entry. A withdrawn entry never changes again (the database refuses it).
- **Edited:** a change of the text or the due day after the first save sets `edited_at`; the
  guardian sees "সম্পাদিত".

## Who writes and reads (HW-3, HW-25)

- **Writes:** a section's teachers (`section_teachers`) every subject of the section and its
  general note; a subject's teachers of that section (`section_subject_teachers`) that subject
  only; OWNER and ADMIN anything. Anyone else 403 `NOT_ASSIGNED`. Subject teachers are set on the
  exams' setup (`/exams/setup?tab=teachers`, module EXAMS); without EXAMS only the section
  teachers and OWNER/ADMIN write.
- **Reads a section's day and week:** the same people, and every subject teacher of the section
  (they see the other subjects too). ACCOUNTANT, and STAFF without TEACHER: 403 (the role guard).
- **When:** never a day still to come (`FUTURE_DATE`, the institute's today), never outside the
  section's academic year (`OUTSIDE_YEAR`), current-year sections only (`SECTION_NOT_CURRENT`).
  Teachers write today and attendance's edit window before it (setup → attendance,
  `edit_window_days`, default 0: today only); earlier days are read only for them
  (`EDIT_WINDOW_CLOSED`, 403 on a save). OWNER/ADMIN any day of the year up to today, recorded as a
  late edit. A deactivated section is read only (`SECTION_INACTIVE`), a deactivated subject takes
  no new text (`SUBJECT_INACTIVE`); the API still takes a withdrawal on both.
- **Guardians** read their own child's entries only: the child ACTIVE and not deleted, enrolled
  this year in the entry's section; general notes, and the subjects the child takes (compulsory;
  an optional subject only when chosen; a study group's subject only for that group). Another
  child, or another institute's: 404. A child moved to another section sees that section's diary
  from the year's start, never the old section's (no date of joining a section exists: HW-11 and
  HW-23 as changed).

## Routes (module DIARY on every one; off: 403)

| Route                                                  | Who                                               | Does                                                                        |
| ------------------------------------------------------ | ------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /diary/sections`                                  | TEACHER (theirs), OWNER/ADMIN (all)               | today; the current year's active sections, what the caller writes, posted   |
| `GET /diary/day?sectionId&date`                        | the section's readers                             | the day's entries, read only or not and why, next working day, also post to |
| `PUT /diary/entries`                                   | the pair's writers                                | one entry, idempotent per `submissionId`, `baseVersion` conflicts           |
| `POST /diary/entries/:id/withdraw`                     | the pair's writers                                | with a reason; a second one changes nothing                                 |
| `GET /diary/week?sectionId&from`                       | the section's readers                             | seven days (withdrawn entries marked), for the screen and the A4 print      |
| `GET /diary/overview?date`                             | OWNER/ADMIN                                       | per section: its subject teachers' subjects and what each got, general note |
| `GET /me/children/:id/diary?to`                        | GUARDIAN of that child (404 otherwise)            | seven days to `to` (default and at most today), homework due in the 7 next  |
| `GET /me/children/:id/diary/today`                     | GUARDIAN of that child (404 otherwise)            | today's counts of homework and class notes, for the dashboard line          |
| `POST /me/children/:id/diary/read`                     | GUARDIAN of that child (404 otherwise)            | `{ entryIds }` shown: those the child sees are marked read (204)            |
| `GET /me/diary/unread-count`                           | GUARDIAN                                          | unread entries of the last 7 days, by child and in all (cached 2 min)       |
| `PUT /diary/entries/:id/images/:position`              | the pair's writers, a live entry                  | a photo at 1–3 (multipart `file`), replacing the one there                  |
| `DELETE /diary/entries/:id/images/:position`           | the pair's writers                                | removes a photo and its file (a withdrawn entry's too)                      |
| `POST /diary/entries/:id/images/copy`                  | the writers of every entry named                  | `{ entryIds }`: the photos onto its copies in the class's other sections    |
| `GET /diary/entries/:id/images/:position`              | the section's readers                             | the photo (strong `ETag`, `Cache-Control: private, no-cache`)               |
| `GET /me/children/:id/diary/:entryId/images/:position` | GUARDIAN, while the child sees it (404 otherwise) | the photo, as the staff route                                               |
| `GET /diary/entries/:id/checks`                        | the section's readers                             | a homework's check sheet: its students that day, their marks, `canCheck`    |
| `PUT /diary/entries/:id/checks`                        | the pair's writers, inside the check window       | `{ submissionId, baseVersion, rows }`: the whole sheet                      |
| `GET /diary/settings`                                  | OWNER/ADMIN                                       | the evening SMS switch and time (no row: off, 17:00, `version` 0)           |
| `PUT /diary/settings`                                  | OWNER/ADMIN                                       | `{ eveningSms, eveningTime, baseVersion }`                                  |
| `GET /diary/settings/estimate`                         | OWNER/ADMIN                                       | this month's cost and whether it fits the cap (below)                       |
| `GET /diary/settings/alerts`                           | OWNER/ADMIN                                       | evening runs that sent nothing in the last 3 days (the dashboard warning)   |
| `GET /diary/entries/:id/sms`                           | OWNER/ADMIN, a live entry (withdrawn: 409)        | its section, subject, kind and text, to start a broadcast with (DI-3d)      |

**Saving** (as the lesson evaluation and Hifz): the key's live entry is locked `FOR NO KEY UPDATE`
(a lock wait over 5 s: 409 `BUSY`). A retry with the entry's last `submissionId` is answered from
the row (`replayed: true`), also after a withdrawal. A stale `baseVersion`, a `baseVersion` for a
key with no live entry, or a first save meeting an entry saved meanwhile: 409 `VERSION_CONFLICT`
with the current entry (or `entry: null`). The same text and due day again changes only the
submission id. **Audit** `diary_entry`: CREATE, UPDATE and the withdrawal (with its reason), with
the body's length and never the body; `lateEdit` when OWNER/ADMIN changes a past day. Lengths
(the text's 2000, the reason's 3–300) count code points in the schema, the CHECKs and the screens
(`diaryLength`): an emoji is one character. **Setup:** a section or a subject with diary entries
(withdrawn ones too) is 409 `IN_USE` with `usage.diary` on delete (HW-37).

**Photos** (diary item 11, DI-1, [plan](plans/diary-item-11.md)): at most 3 per entry, positions
1–3 (HW-8), `DIARY_IMAGE` files ([files.md](files.md)): re-encoded to a JPEG in a 1600 px box, at
most 250 KB, location and camera data dropped. Added, replaced and removed by the entry's writers
under the text's day rules (a new photo needs a live entry of an active section and subject: 409
`ENTRY_WITHDRAWN`, 422); the upload is an `@OwnTransaction()` route that checks the entry before
decoding anything. Replacing or removing a photo deletes its file in the same transaction; the
same photo again (its SHA-256) changes nothing (`replayed: true`). `?expect=empty` (an add) or
`?expect=<photo id>` (a remove or replace) refuses a position that changed meanwhile: 409
`POSITION_TAKEN` with the entry as it is now, so two writers never delete each other's photo
(the web always sends it, and on 409 tries the next free position). A withdrawn entry keeps its
photos (staff still see them; guardians see nothing of it). **Also post to:** the copies' photos
come from the server (`/images/copy`): each copy ends with the source's photos at the same
positions, each its own file, so removing one in a section never touches another; the source and
the copies must be the same day, subject (or general note), kind and text in other sections of
the class (422 `NOT_A_COPY`): an entry someone wrote differently there keeps its own photos. The
audit keeps each copied position's old and new file ids. **Storage:** diary photos may use at
most half of the institute's file total (HW-10, `DIARY_STORAGE_SHARE`): past it 413
`DIARY_STORAGE_FULL`. The views carry `images` (position, the file's id as the cache key, its
size). **Audit** `diary_entry` UPDATE with the position and the file ids.

**Checking homework** (diary item 11, DI-2, HW4, [plan](plans/diary-item-11.md)): the attendance
register's twin. A homework's **sheet** lists the students who see it on its day: on the section's
register that day (`onRegisterOn`), of the subject's study group when it has one, among its
choosers when it is an elective (the guardian's rule, `diaryVisibleTo`), by roll then student
code. Each is DONE, PARTLY, NOT_DONE or EXCUSED, with an optional note (at most 200 plain
characters, trimmed; the hidden characters routine text refuses are refused); everyone is DONE
until the first save. Only homework has a sheet (422 `NOT_HOMEWORK`). **Who:** the section's
readers see it; its writers save it (403 `NOT_ASSIGNED` otherwise), only while the entry is live
(409 `ENTRY_WITHDRAWN`) and **inside the check window** (`diaryCheckOpen`): teachers from the
homework's day to its due day plus the institute's edit window (without a due day, from its next
working day: homework given today is checked tomorrow even with the default window 0), OWNER/ADMIN
any time (403 `CHECK_CLOSED`; the view says `canCheck`; the screen turns read-only and says why).
A sheet never saved can be saved as it is ("all done"). Unsent marks are kept on the phone for 7
days; opening any check sweeps older ones (they hold notes about children). **Saving** sends the whole sheet: every student
once (409 `ROSTER_CHANGED` when the students differ, e.g. one left), on the version it read (409
`VERSION_CONFLICT` when someone saved meanwhile), each with the sheet as it is now; a retried
`submissionId` is answered from the sheet, not applied again. A student who left drops off the
sheet at its next save. **Audit** `diary_check` with the counts only (the notes are about
children). The staff views carry `checks` (the counts, null before the first save); the
guardian's entry carries its child's `check` (status and note), and the page `notDone`: this
month's NOT_DONE marks per subject.

## The evening SMS (diary item 11, DI-3)

**Off by default (HW-13).** OWNER/ADMIN switch it on and pick the time on `/diary/overview`.

- **The setting** (`diary_settings`, one row per institute, made by the first save): the switch
  and the time, 08:00 to 20:00, an hour before quiet hours so the SMS go out (otherwise 422
  `QUIET_HOURS`; a badly formed time: 400). Saved from the version read (`baseVersion`, 0 before
  the first save); a stale one is 409 `VERSION_CONFLICT` with the settings as they are now; the
  same values again change nothing.
  **Audit** `diary_settings`: CREATE and UPDATE with the values before and after.
- **The estimate** (`GET /diary/settings/estimate`): this month's working days (the attendance
  calendar's non-working days left out), the primary-guardian phones of active students (the
  broadcast audience "all primary guardians"; children without a phone counted apart), the SMS at
  1 and at 2 segments a day, and their cost at the platform's rate per segment. Every phone counts,
  as on a day when every section has homework. **It fits** when the phones are within the evening
  cap: the institute's daily SMS cap less a 10 % reserve (`eveningCapOf`, rounded down).
- **Switching on** shows the estimate again in a dialog and saves once confirmed; switching off
  and a new time wait for Save. The card saves from the version its draft started from, so a change
  saved meanwhile elsewhere is a conflict, never overwritten.
- **The run** (DI-3b, `DiaryDigestService`): the `diary` queue's `diary-evening` job every
  5 minutes on the clock (Dhaka time) visits the institutes in the Redis set
  `diary:evening-tenants`, each in its own transaction. The set gains an institute after commit
  when the setting is saved on, and again whenever the setting or the dashboard warning is read
  while on (should Redis lose the set); it loses one when the setting is saved off, or when the
  job finds the institute closed. A DIARY module that is off is skipped, not removed. Before the time set: nothing. From it, once a day (one
  `diary_digest_runs` row per institute and day, written with the SMS in one transaction under a
  per-institute lock, so a retried or doubled job sends nothing twice):
  - more than 3 hours late, or in quiet hours: **EXPIRED**, nothing sent;
  - not a working day, no live HOMEWORK today (class notes never count), or no phone to tell:
    **NOTHING_TO_SEND**;
  - otherwise one SMS per primary-guardian phone of the ACTIVE children of the current year who
    see some of today's homework (`diaryVisibleTo`: a general note, or a subject they take), with
    one line per child, siblings in any section together in class, section and roll order. Fixed
    Bangla, at most 2 parts (`diaryDigestText`): "আজকের বাড়ির কাজ — তাসনিম: বাংলা, গণিত। রাফি:
    ইংরেজি। বিস্তারিত অ্যাপে। <institute>"; when longer, the institute's name goes, then names
    keep their first words (20 code points), then subjects become "+২টি বিষয়", the child with
    the most first; at the last, "৩ জনের ৭টি বিষয়". A general note reads "সাধারণ". Purpose
    `DIARY_DIGEST`, dedupe key `diary:<phone>:<date>`, queued with `queueAll` behind other SMS,
    **all or nothing within the evening cap** (the cap less 10 %, less what was sent today):
    **SENT**, or **FAILED_OVER_CAP** with nothing sent. FAILED_OVER_CAP and EXPIRED show on the
    OWNER/ADMIN dashboard for 3 days. A queued evening SMS is dropped before sending (CANCELLED)
    once the switch is off, its day is over, or quiet hours have begun: never sent at night. No
    phone in the job's data or the logs (institute ids and outcomes only).

## Unread entries (diary item 11, DI-3c)

A guardian's **unread** entries are the live entries of the last 7 days (today included) that
one of their ACTIVE children sees (`diaryVisibleTo`) and that they have not opened: no row in
`diary_reads` for them. `GET /me/diary/unread-count` gives them by child and in all (an entry two
children see counts once). A child's diary page, while the child has unread entries, sends the
ids it has shown (`POST /me/children/:id/diary/read`); those in the window that the child sees
are marked read for the caller (idempotent), so an older week or a page from the cache never
clears what was not shown, and each parent has their own reads. The count is cached per person for
2 minutes under two versions, as the notices' count (P6-I): the institute's diary version
(`tenant:<id>:diary:ver`, bumped after commit by every post, edit and withdrawal) and the
person's read version (bumped after their reads commit), so a post or a read shows at once and a
count that raced one is cached under versions nobody asks for again. The count is asked after the
dashboard's first paint; no push notifications yet (HW-15).

## Screens

- **`/diary`** (nav ডায়েরি, group academic): a card per section the caller writes or reads, with
  what was posted today; OWNER/ADMIN also get the overview. Days with entries still on this phone
  are listed on top.
- **The day** (`/diary?section=&date=`): a day back and forward (never past today; the Hijri date
  where the institute shows it), the notices (read only, a late edit, entries not sent yet), a card
  per subject the caller writes (and the general note): the kind, the text with a character count,
  the due-day chips, **also post to** (the caller's other sections of the class where they write
  that subject; a section that already has the entry gets it as an edit from its version, HW-36),
  the status always shown (kept on this phone / sending / couldn't send, trying again / saved at
  10:42), Save (that kind only) and Withdraw. Other people's entries of the day and the withdrawn
  ones are listed below, read only, each with its author and who changed it last (HW-35).
- **Drafts on the phone** (`lib/diary/drafts.ts`, `lib/diary/day-controller.ts`, the Hifz pattern):
  every keystroke is kept in `localStorage` under
  `jantrik.diary:<user>:<tenant>:<section>:<subject|general>:<date>:<kind>` (the text, the due day,
  the base version and the submission id), removed when the server confirms that exact submission
  or after 7 days. Only a saved entry is sent by itself: one whose answer was lost is sent when its
  day opens, a failed send every 15 s, when the phone is back online and on "Send now"; a text
  never saved (or changed after Save) waits for its Save, and the notice says so. A day left while
  a send is on its way neither retries nor touches the drafts again (the day opened again may hold
  newer text). A conflict offers keep mine / keep theirs (settled silently when both say the same,
  or when the answer to the phone's own earlier save was lost). The page warns before closing with
  work not sent; the list shows each day with entries on the phone (section and date), and the
  "can't reach the server" screen counts diary drafts.
- **`/diary/week?section=&from=`**: the section's seven days by day and subject, withdrawn entries
  struck through with the reason; Print gives A4 portrait (`@page diary-a4-p`) with the institute,
  the section and the week, without the withdrawn ones.
- **`/diary/overview?date=`** (OWNER/ADMIN, HW-18): "which classes got nothing today": per active
  section of the year, the general note and each subject with a subject teacher (and any other
  subject posted that day) with what it got; a summary of the sections that got nothing; a section
  with no subject teacher says so (with the link to the exams' setup when EXAMS is on); a weekly
  off day or a holiday says so.
- **`/children/[id]/diary?to=`** (guardian): "due soon" on top, then the week to that day, today
  first; each entry with its subject (the Arabic name beside it when set), its kind, the text, the
  due day, its photos (each opens full size), the teacher's name and "edited", or who changed it
  when not the author (HW-35); a week back and forward.
- **Photos on the day screen:** once an entry is posted, its composer offers "take a photo" (the
  back camera) and "choose a photo" (shrunk in the browser first, `image-shrink.ts`), up to 3, each
  with a remove button; before that it says to post first. Every photo goes through the page's
  queue (`lib/diary/photo-queue.ts`): one chosen offline waits ("will upload when you're back
  online", a "photos waiting" pill on its card, the leave warning counts it), even when the card
  is closed or the kind or day changes, and goes when the connection or the tab comes back, or
  within 30 s, while the page stays open (HW-17). After each change, and after a save with
  photos, the photos are copied to the ticked "also post to" sections' entries that carry the
  same text. Prints leave photos out.
- **Checking homework** (`/diary/check/[id]`, from "বাড়ির কাজ দেখুন" under a live homework on the
  day screen, with "করেছে ২৩/২৫ · করেনি ২" once saved): the register's twin, phone first. A tap on
  a student cycles করেছে → করেনি → আংশিক → ছাড়; a note button opens a note under the row; a sticky
  bar with the counts, "সবাই করেছে" and Save. The marks are kept on the phone until the server has
  them (`lib/diary/check-draft.ts`, `jantrik.diaryCheck:<user>:<tenant>:<entry>`, 7 days) and
  come back when the screen opens again; no connection keeps them with "আবার পাঠান"; a sheet
  saved elsewhere meanwhile opens the register's conflict prompt (only the students marked
  differently, "keep mine" or "use theirs"); a changed roster updates the list and asks to save
  again. Read-only (with a line naming the possible reasons) when the caller may not save it.
- **The guardian's page** shows each checked homework's mark and note, and "এ মাসে না-করা বাড়ির
  কাজ" per subject on top when there is any.
- **The evening SMS card** (OWNER/ADMIN, at the end of the overview, `/diary/overview`): the switch, the
  time, the estimate (phones, working days, SMS and taka at 1 and 2 segments, the evening cap) with
  "fits" or "over the cap", and the confirmation dialog when switching on.
- **The dashboard warning** (OWNER/ADMIN, where DIARY is on; `next/dynamic`, nothing while
  loading or when none): "ডায়েরির সন্ধ্যার এসএমএস যায়নি" with, for each day, the SMS needed
  and the evening's cap left, or that the run came too late; and a link to the settings.
- **The child card's line** on the guardian dashboard ("আজকের ডায়েরি: বাড়ির কাজ ৩টি, ক্লাসের পড়া
  ২টি", "নতুন ৩টি" for the child's unread entries, DI-3c, and "ডায়েরি দেখুন"): **only when there
  is something today or something unread** ("আজ কিছু নেই" then stands for today's part); nothing
  while loading, on an error or when empty (no skeleton, no space). Opening the child's diary
  clears the unread ones. Its code loads with `next/dynamic`, only where DIARY is on, after the
  child card renders.

## One entry as an SMS (diary item 11, DI-3d, HW-14)

Under each live entry on the day screen, the owner and admins (never teachers: they never send
SMS) get "এসএমএস হিসেবে পাঠান". It opens the broadcast composer (`/broadcasts/new?diary=<id>`)
aimed at the entry's section, with the text "<institute>: <class> <section> — <subject>, <kind>:
<text>" (no subject for the general note), all of which they may change; the composer's own
preview, segment count, cost, cap check and confirmation apply, and the broadcast is an ordinary
one (CORE, its own history and audit). The page reads the entry through
`GET /diary/entries/:id/sms`, fresh on every visit (never a cached copy): a withdrawn entry is
refused (409), and an entry that cannot be read says so instead of opening a composer aimed at the
whole institute. A broadcast is at most 3 SMS (about 200 Bangla characters with the prefix), so a
long entry opens marked too long until the admin shortens it.

## Not built yet

- **DI-1b** the photo retention job (HW-9: photos deleted 60 days after their academic year ends,
  the text kept): in the backlog for January 2027 (docs/backlog.md).
- No Playwright spec for photos or checking yet (the API e2e covers the rules).
- **The class routine** (build program item 9, `/routine`) is not used: the diary was built
  without it (it reached this branch only with the chain's merge of `main` on 8 Dec 2026). A
  follow-up could take the day's subjects from it for the teacher's list and the overview's
  expected subjects.
