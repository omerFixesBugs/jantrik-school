# Diary item 11: photos, checking homework, the evening SMS (detail plan)

**Status:** approved in advance by the owner on 13 Dec 2026, provided it follows their list:
photos, homework-checked marks, the evening SMS off by default with a cost preview, and posting
to several sections. It details [homework-diary.md](homework-diary.md) HW2, HW4 and HW3 and keeps
that plan's decisions (HW-6, HW-8 to HW-17) unchanged. Each phase is its own PR (Tier B, one review
round): **DI-1 photos**, then **DI-2 checking**, then **DI-3 the evening SMS**.

**Posting to several sections** is already built: HW1's "also post to" (docs/diary.md → Screens)
makes one entry per section. Item 11 carries it through each phase:

- photos are copied to the other entries on the server, so a phone uploads once;
- each entry has its own check sheet;
- one guardian phone gets one evening SMS, however many sections its children are in.

## DI-1: Photos on entries (HW2)

**Migrations**

1. `stored_file_kind` gets `DIARY_IMAGE`. This migration does nothing else: a new enum value cannot be used in the transaction that adds it (the bazar memo's pattern).
2. `diary_entry_images`:
   - Columns: tenant, `entry_id` (composite key to `diary_entries`, RESTRICT), `position` (1–3, unique per entry: HW-8), and `file_id` + `file_kind` (a kind-bound key to `stored_files`, CHECK `DIARY_IMAGE`).
   - Forced RLS. Grants `SELECT, INSERT, DELETE`.
   - The `stored_files` mime/size CHECKs are re-made with `DIARY_IMAGE` (a JPEG of at most 256 KB, as `BAZAR_MEMO`). Every other kind's rule is copied word for word, added `NOT VALID` and then validated.

**Images:** `FILE_LIMITS.DIARY_IMAGE`; `ImageService` re-encodes the photo (magic bytes, the pixel limit, long side 1600 px, metadata dropped).

**Routes** (module DIARY):

| Route                                                  | Who / what                                                                                                                                                                   |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /diary/entries/:id/images/:position`              | Multipart, one file, the upload limits and guard of files.md, `@OwnTransaction()`. Only those who may edit the entry (HW1's rules), and only on a LIVE entry.                |
| `DELETE /diary/entries/:id/images/:position`           | Deletes the file in the same transaction.                                                                                                                                    |
| `POST /diary/entries/:id/images/copy` `{ entryIds }`   | Several sections: copies this entry's photos to the caller's other entries of the same day and subject. Each copy is its own file, and every target is checked like an edit. |
| `GET /diary/entries/:id/images/:position`              | The section's readers.                                                                                                                                                       |
| `GET /me/children/:id/diary/:entryId/images/:position` | The guardian, only while the entry is visible to them; otherwise 404.                                                                                                        |

Reads send a strong `ETag` and `Cache-Control: private, no-cache`, as photos do.

**Storage (HW-10):**

- Diary photos may use at most half of the institute's file total. Past it: 413 `DIARY_STORAGE_FULL`.
- The retention job (HW-9: photos deleted 60 days after their academic year ends; the text stays, marked "photo removed") is **DI-1b**, a separate PR, because it deletes data on a timer.

**Web:**

- The composer's photo button opens the camera or gallery. `image-shrink.ts` shrinks the photo in the browser.
- Photos upload after the entry is saved and only while online (HW-17: "will upload when you're back online" while the page stays open). After "also post to", one call copies them to the other entries.
- The entry shows thumbnails, with remove for its writers. The guardian opens them full screen.
- Prints leave photos out.

**Tests:**

- PDF and HEIC refused; GPS gone after the pipeline.
- A fourth photo refused; a withdrawn entry refuses a new photo.
- The storage share; the copy to another teacher's entry refused.
- A guardian of another section gets 404; RLS.

## DI-2: Checking homework (HW4, "homework-checked marks")

**Tables (new only; no column or grant on an existing table):**

- **`diary_check_sheets`:**
  - Columns: one per HOMEWORK entry, `version`, `last_submission_id`, `checked_by_id`, `checked_at`.
  - The kind is bound by a key on `(tenant_id, entry_id, entry_kind)`, with `entry_kind` CHECK `HOMEWORK`. This needs a new unique index `(tenant_id, id, kind)` on `diary_entries`: an index only, no grant.
- **`diary_checks`:**
  - Columns: sheet, `student_id` (composite key), `status` (enum `diary_check_status`: DONE, PARTLY, NOT_DONE, EXCUSED), `note` (≤ 200 plain characters).
  - Unique per sheet and student.
- Both tables: forced RLS. Grants `SELECT, INSERT, UPDATE` by column, and `DELETE` on `diary_checks` only (a student who left the section).

**Routes:**

- `GET /diary/entries/:id/checks` returns the section's roster on the entry's date (enrolled and active, by roll), with any saved status. Everyone is DONE by default.
- `PUT /diary/entries/:id/checks` `{ submissionId, baseVersion, rows }`:
  - idempotent (a retried request is answered, not re-applied);
  - 409 `VERSION_CONFLICT` or `ROSTER_CHANGED`, as the attendance register does;
  - writers: as for the entry;
  - audited (`diary_check`).

**The screen** is the attendance register's twin, phone first:

- a tap cycles the status, with a note per student;
- a draft is kept on the phone;
- the same conflict dialog;
- the entry card shows "checked ২৩/২৫".

**Guardians:**

- their child's status and note on the entry;
- the month's "not done: ২ বার" line per subject.

**Tests:**

- the roster changed since the draft;
- another section's teacher gets 403;
- a NOTE entry has no sheet;
- a guardian sees only their child's row;
- a retried submit; RLS.

## DI-3: The evening SMS and the unread count (HW3)

**Off by default (HW-13), with the cost shown before it can be switched on.**

**Migrations:**

- `sms_purpose` gets `DIARY_DIGEST` (alone).
- `diary_settings`: at most one per tenant; `evening_sms` (default false), `evening_time` (default 17:00, refused inside quiet hours).
- `diary_digest_runs`: one per tenant and date; outcome SENT, NOTHING_TO_SEND, FAILED_OVER_CAP or EXPIRED; counts.
- Forced RLS on both. Grants by column.

**Settings (OWNER/ADMIN), on the diary page:**

- The switch and the time.
- **The estimate:** guardian phones × working days this month × segments (1 or 2) × the platform's SMS rate, in phones, SMS and taka. It uses the broadcast composer's rate and segment rules.
- Switching on shows the estimate again and asks for confirmation.

**The run:**

- A repeatable job every 5 minutes visits the institutes in the Redis set `diary:evening-tenants`, each in its own tenant transaction. An institute is added after commit when the setting is saved on.
- At the time set, on a working day with at least one LIVE HOMEWORK entry:
  - one SMS per primary-guardian phone of an ACTIVE child who can see one;
  - siblings merged into one SMS;
  - children in different sections still get one SMS.
- The text is fixed Bangla, at most 2 segments, and shortens as HW3 says.
- Dedupe key `diary:<phone>:<date>`.
- `TenantSmsService.queueAll` at broadcast priority, **all or nothing within the cap minus a 10 % reserve**. If it doesn't fit, nothing is sent and the OWNER/ADMIN dashboard says so for 3 days.
- More than 3 hours late: EXPIRED, nothing sent.

**The unread count** (always on with the module): `GET /me/diary/unread-count`, cached per person under two versions, as the notices count does. The child card shows it.

**One entry as an SMS (HW-14):** OWNER/ADMIN open the broadcast composer from an entry (`/broadcasts/new?diary=<id>`), with its own preview, cost and confirmation. Teachers never send SMS.

**Tests:**

- the run once per day under a retried job;
- siblings across sections merged;
- the segments for long names;
- the reserve: fits / does not fit;
- quiet hours refused;
- a withdrawn entry sends nothing;
- an inactive child gets nothing;
- no phone in the job payload or logs;
- the count's cache under a publish and a read racing; RLS.

## Not in item 11

- Students' or guardians' uploads of their work (HW-16).
- Push notifications (HW-15: with the mobile app).
- Moving files to a bucket (S7) before wide use of photos (HW-10 says so; it is the next storage step).
