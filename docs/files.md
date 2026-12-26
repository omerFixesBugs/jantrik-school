# Files: photos, logos, signatures and seals

How Jantrik stores images (sprint 1 P2, decision S7). The plan with its decisions F1–F12 is
[plans/sprint-1-p2-files.md](plans/sprint-1-p2-files.md).

## Where files live

- **In Postgres**, table `stored_files` (`bytes bytea`), a tenant table under forced RLS like every
  other. The existing backups (`pg_dump`) cover the files; nothing else to back up.
- **Only `PostgresFileStore`** (`apps/api/src/files/postgres-file-store.ts`) touches
  `stored_files` and `stored_file_usage`. Everything else uses the `FileStore` interface
  (`file-store.ts`: `lock`, `put`, `get`, `meta`, `metaMany`, `delete`, `usage`).
  `file-store-access.spec.ts` fails the build if other code names those tables.
- **The full data export** ([exit.md](exit.md)) reads every file of the institute through
  `FileStore.exportPage` (50 at a time, in id order) and writes it under `files/` in the ZIP.
- **Moving to a bucket (R2/S3) later** is a new `FileStore` implementation plus a one-off job that
  copies each row's bytes to the bucket. Callers and routes do not change; `stored_files` keeps
  the metadata and loses the bytes.

## What is stored

Never the uploaded file. `ImageService` (`apps/api/src/files/image.service.ts`, `sharp`):

1. checks the magic bytes: JPEG, PNG or WebP only (no SVG, GIF, HEIC, PDF), whatever the browser
   said the type or name was;
2. reads only the header and refuses more than 50 megapixels (`UPLOAD_MAX_PIXELS`) before
   decoding anything, so a decompression bomb costs nothing;
3. decodes once (the first frame of an animation), turns it upright (EXIF orientation), shrinks it
   into the kind's box, and re-encodes it until it fits the kind's cap;
4. never copies metadata: EXIF (with GPS), ICC, XMP and comments are gone.

At most two images are processed at once per API process; at most 8 more wait (more get 503
`IMAGE_BUSY`), and a freed slot goes straight to the next one. sharp's own timer stops a decode
after 10 s (422 `IMAGE_TIMEOUT`); it cannot stop an encode of pixels already decoded. A support
screenshot (the largest box) also has a total deadline of 8 s (`SCREENSHOT_DEADLINE_MS`, review
round 3 of #169): no encode starts once it is spent, nor one that the same format's last try says
would end past it (then 422 `IMAGE_TIMEOUT`, nothing stored); its JPEG steps are 85, 65 and 45, and
a smaller try whose bytes would still be 1.25 times the cap is skipped. A 2400 × 2400 noise JPEG
took 15–18 s before and now gets 422 in 6–7.5 s; a photo of a screen still fits (about 4 s), a
phone screenshot stays a PNG (0.2 s).

**Uploads in flight** (`UploadGuard`, before multer reads a byte): at most 16 per API process and
2 per person; more get 503 `IMAGE_BUSY` at once. A support ticket's multipart request
(`ScreenshotsUploadGuard`, up to 3 screenshots) weighs 3 of the process's 16 and 1 of the
person's 2; its JSON form takes none. The slot is given back when the response closes,
however it ends (or after 5 minutes at the latest); a client already gone when the guard runs gets
no slot. A body not received within 60 s is dropped.

**No database connection while an upload arrives.** The upload routes are `@OwnTransaction()`
([auth.md](auth.md) → Request pipeline): multer reads the body and `ImageService` decodes it
before any transaction is opened; then one short request transaction stores the file and changes
the row. That transaction re-checks what the guards checked when the request arrived (the
session, the institute's status, the membership and the route's roles), and a short one before
decoding refuses an unknown or deactivated student, a suspended institute or a lost role without
decoding anything. The browser also shrinks a chosen image to 1600 px on the long side before sending
(`apps/web/src/lib/image-shrink.ts`: JPEG 0.85 for photos, PNG otherwise; the original when the
browser cannot decode it or the copy is not smaller), so a phone photo is about 300 KB.

| Kind                 | Stored as                                      | Cap    | Box         | Used by                                |
| -------------------- | ---------------------------------------------- | ------ | ----------- | -------------------------------------- |
| `STUDENT_PHOTO`      | JPEG (transparency on white)                   | 200 KB | 600 × 800   | the student's page, report cards       |
| `APPLICANT_PHOTO`    | JPEG                                           | 200 KB | 600 × 800   | P3 (online admission)                  |
| `LOGO`, `SEAL`       | PNG, or WebP when a PNG won't fit              | 100 KB | 512 × 512   | the institute profile                  |
| `SIGNATURE`          | PNG                                            | 100 KB | 600 × 240   | the institute profile (the head)       |
| `DOCUMENT_ASSET`     | JPEG, PNG or WebP                              | 256 KB | —           | P8: a template's artwork (upload: P8b) |
| `BAZAR_MEMO`         | JPEG (transparency on white)                   | 256 KB | 1600 × 1600 | a bazar entry's memo photo (item 8)    |
| `DIARY_IMAGE`        | JPEG (transparency on white)                   | 250 KB | 1600 × 1600 | a diary entry's photo (item 11, DI-1)  |
| `QUESTION_IMAGE`     | PNG, or JPEG when a PNG won't fit              | 250 KB | 1600 × 1600 | a question's diagram (phase 2 item 2a) |
| `SUPPORT_SCREENSHOT` | PNG, or JPEG when a PNG won't fit              | 1 MB   | 2400 × 2400 | a support ticket's screenshot (7b)     |
| `WEBSITE_IMAGE`      | WebP, or JPEG when a WebP won't fit (on white) | 250 KB | 1600 × 1600 | a website gallery picture (item 8c)    |

The caps are in `packages/shared/src/files.ts` (`FILE_LIMITS`) and again in the database
(`stored_files_size`, `stored_files_mime`), so a bug in the code cannot store more.

## The per-institute total

- `stored_file_usage` (one row per institute, created by the first upload): `bytes_used`,
  `file_count`.
- Every `put` and `delete` takes the institute's advisory lock
  (`hashtextextended('stored-files:' || tenant)`) and changes the total in the same transaction,
  so the total always equals the sum of the rows, even with uploads at the same moment.
- Over `FILE_STORAGE_PER_TENANT_MB` (default 1024): 413 `STORAGE_FULL` with `bytesUsed` and
  `capBytes`. A per-institute limit set by the platform can come later.
- Code that replaces or clears an image calls `lock()` **before** reading which file a row points
  at, so two changes of one image cannot both delete or keep the same old file. A replacement
  passes the old id to `put(file, { replaces })`, which counts it: a replacement that does not
  grow the total is allowed near the cap, and one no bigger than the old file even over a
  lowered cap. The caller deletes the old file in the same transaction.
- **Each reference is tied to its kind:** `UNIQUE (tenant_id, id, kind)` on `stored_files`, and a
  fixed kind column in each foreign key (`students.photo_file_kind` is always `STUDENT_PHOTO`,
  `institute_profiles.logo_file_kind` `LOGO`, and so on), so a logo can never be used as a photo.

## Routes

Entity routes only; there is no `/files/:id`.

| Route                                      | Who                                                      |
| ------------------------------------------ | -------------------------------------------------------- |
| `GET /students/:id/photo`                  | OWNER, ADMIN; a TEACHER of the student's current section |
| `PUT`, `DELETE /students/:id/photo`        | OWNER, ADMIN (not for a deactivated student: 409)        |
| `GET /me/children/:id/photo`               | the guardian, for their own children only (else 404)     |
| `GET`, `PUT /institute/profile`            | OWNER, ADMIN                                             |
| `PUT`, `DELETE /institute/profile/:slot`   | OWNER, ADMIN (`logo`, `signature`, `seal`)               |
| `GET /institute/profile/logo`              | every member, guardians too                              |
| `GET /institute/profile/signature`, `seal` | OWNER, ADMIN                                             |
| `POST /documents/photos`                   | OWNER, ADMIN: up to 20 students' photos in one answer    |

- A student's photo is part of the full record, as on the student's page: a teacher of another
  section, and the student list for them, get no photo (404 / `photoId: null`).
- Uploads are `multipart/form-data` with one field, `file`, at most 5 MB (`UPLOAD_MAX_BYTES`;
  bigger: 413), at most 60 per person per 10 minutes (429).
- Errors: 400 `FILE_REQUIRED`, 422 `IMAGE_INVALID`, 422 `IMAGE_TOO_BIG`, 422 `IMAGE_CANNOT_SHRINK`,
  422 `IMAGE_TIMEOUT`, 413 `STORAGE_FULL`, 409 `DEACTIVATED`, 503 `IMAGE_BUSY`, 403 when the
  role was lost while the upload arrived.
- Answers carry a strong `ETag` (the SHA-256 of the stored bytes) and
  `Cache-Control: private, no-cache`; a matching `If-None-Match` gets 304 without the bytes being
  read.
- Replacing an image deletes the old file in the same transaction; the audit row keeps both ids
  (`student` → `photoFileId`, `institute_profile` → `{image, fileId}`).

## The web

- Images need the bearer token, so `<img src>` cannot load them: `useAuthedImage(path, fileId)`
  (`apps/web/src/lib/authed-image.ts`) fetches with `AuthClient.download` and returns an object
  URL, shared by every component and cached per path and file id (a replaced image has a new id).
- `StudentAvatar` / `StudentPhoto` (`components/student-photo.tsx`) show a student's photo, from
  the staff route or, with `as="guardian"`, the guardian's own (the guardian's report card). Lists
  keep initials (decision F2): fifty photos would not fit the 3 s budget on slow 4G.
- API types carry `photoId` (the stored file's id or null), never a URL.
- **Printing many photos** (sprint 1 P8, [documents.md](documents.md)): the ID card print page
  does not use `useAuthedImage` (one request per image, a cache of 100 that would revoke URLs
  still on the page). It asks `POST /documents/photos` for 20 students at a time (one
  `multipart/form-data` part per student with a photo, `Cache-Control: private, no-store`),
  scales each photo to its printed size and keeps its own object URLs until the page closes.
- **Artwork** (`DOCUMENT_ASSET`) is tied to its template by `document_template_assets`, a
  kind-bound foreign key like the others ([database.md](database.md) → Documents), so it cannot
  be deleted while the template exists. The upload route arrives with the designer (P8b).
- **Memo photos** (`BAZAR_MEMO`, build program item 8, [boarding.md](boarding.md) → The bazar
  ledger): `bazar_entry_photos` binds each to its entry (kind-bound foreign key, at most four,
  positions 1–4). A memo is never changed or removed: the table has no UPDATE or DELETE grant, so
  the file can never be deleted either. `POST /boarding/bazar/entries/:id/photos?requestId=` is an
  `@OwnTransaction()` upload; its `requestId` makes a retry store nothing twice.
- **Diary photos** (`DIARY_IMAGE`, diary item 11, [diary.md](diary.md) → Photos):
  `diary_entry_images` binds each to its entry (kind-bound foreign key, at most three, positions
  1–3). Replacing or removing one deletes the row, then the file, in one transaction (DELETE is
  granted). Diary photos may use at most half of the institute's total (`FileStore.kindBytes`, 413
  `DIARY_STORAGE_FULL`); an "also post to" copy is a new file per entry. `?expect=` makes an add
  or a remove conditional on what the position holds (409 `POSITION_TAKEN`).
- **Question pictures** (`QUESTION_IMAGE`, phase 2 item 2a, [exams.md](exams.md) → The question
  bank): one per question, bound by a kind-bound foreign key on `questions` (`picture_file_id`,
  unique). Transparency goes on white; a diagram stays PNG, a photo of one becomes JPEG (85 down
  to 45). `PUT /question-bank/questions/:id/picture` is an `@OwnTransaction()` upload; replacing
  or removing the picture deletes the old file in the same transaction, and so does deleting the
  question.
- **Support screenshots** (`SUPPORT_SCREENSHOT`, the owner's decision of 20 Dec 2026,
  [platform.md](platform.md) → Support tickets): up to 3 a ticket, sent with a new ticket or a
  reply (multipart, the field `screenshots`, each at most 5 MB; the browser sends them as chosen,
  unshrunk, so the text in them stays readable). `support_ticket_screenshots` binds each to its
  message (kind-bound foreign key, positions 1–3 a ticket, append-only: no UPDATE or DELETE
  grant, so the file can never be deleted while the ticket exists). Served by
  `GET /support/tickets/:id/screenshots/:fileId` (OWNER, ADMIN) and, for Jantrik, only through
  `platform_get_support_screenshot` (each view audited). The one stored file kind the platform
  can read, and only when attached to a ticket.
- **Website pictures** (`WEBSITE_IMAGE`, item 8c, [website.md](website.md) → Gallery): the
  website gallery's pictures, at most 300 an institute (counted under the files lock), each bound
  by a kind-bound foreign key on `website_gallery_items` (unique). On white; WebP 80 down to 48,
  then JPEG 70 down to 45. Read only by OWNER/ADMIN through `GET /website/gallery/:id/image`
  (private, no-cache); nothing is public in phase 1. Deleting the picture deletes its file.

## Backups and size

About 100 MB per 2 000 photos. The custom-format `pg_dump` does not shrink JPEGs further, so the
backup grows by about that much; see [deploy.md](deploy.md) → Backups.
