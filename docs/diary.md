# The class diary (build program item 10b, HW0 and HW1)

Module `DIARY` (ডায়েরি / Diary; free, switched on per institute by the platform). Plans:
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
| `PUT /diary/entries/:id/images/:position`              | the pair's writers, a live entry                  | a photo at 1–3 (multipart `file`), replacing the one there                  |
| `DELETE /diary/entries/:id/images/:position`           | the pair's writers                                | removes a photo and its file (a withdrawn entry's too)                      |
| `POST /diary/entries/:id/images/copy`                  | the writers of every entry named                  | `{ entryIds }`: the photos onto its copies in the class's other sections    |
| `GET /diary/entries/:id/images/:position`              | the section's readers                             | the photo (strong `ETag`, `Cache-Control: private, no-cache`)               |
| `GET /me/children/:id/diary/:entryId/images/:position` | GUARDIAN, while the child sees it (404 otherwise) | the photo, as the staff route                                               |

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
audit keeps each copied position's old and new file ids. **Storage:** diary photos may use at most half of the institute's file
total (HW-10, `DIARY_STORAGE_SHARE`): past it 413 `DIARY_STORAGE_FULL`. The views carry `images`
(position, the file's id as the cache key, its size). **Audit** `diary_entry` UPDATE with the
position and the file ids.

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
- **The child card's line** on the guardian dashboard ("আজকের ডায়েরি: বাড়ির কাজ ৩টি, ক্লাসের পড়া
  ২টি" and "ডায়েরি দেখুন"): **only when there is something today**; nothing while loading, on an
  error or when empty (no skeleton, no space). Its code loads with `next/dynamic`, only where
  DIARY is on, after the child card renders.

## Not built yet

- **DI-1b** the photo retention job (HW-9: photos deleted 60 days after their academic year ends,
  the text kept); **HW3** the evening SMS and the unread count (`diary_settings`); **HW4**
  checking homework ([plan](plans/diary-item-11.md)).
- No Playwright spec for photos yet (the API e2e covers the rules).
- **The class routine** (build program item 9, `/routine`) is not used: the diary was built
  without it (it reached this branch only with the chain's merge of `main` on 8 Dec 2026). A
  follow-up could take the day's subjects from it for the teacher's list and the overview's
  expected subjects.
