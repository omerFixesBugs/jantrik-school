# An institute leaves: the full export (X1)

How an institute gets one complete copy of everything it keeps in Jantrik. This is the first part
of "an institute leaves" (plan: [plans/institute-exit-export-delete.md](plans/institute-exit-export-delete.md),
decisions X-A to X-R). **Built: X1, the export.** Not built yet: X2 (the exit lifecycle, read-only
access and the permanent delete) and X3 (retention limits for the SMS and audit logs). Code:
[`apps/api/src/exports`](../apps/api/src/exports), the classification in
[`packages/db/src/exit/tables.ts`](../packages/db/src/exit/tables.ts).

## Who and when (decision X-C)

- **The OWNER**, from Setup → Data export (`/setup/export`), at any time: data portability, not
  only at exit. The tab is shown to owners only; `/institute/exports` is `@Roles('OWNER')`
  (ADMIN, teachers, accountants and guardians get 403).
- **The password again** to start one (`POST /institute/exports {password}`), checked like a
  login (the password login's own database login, one argon2 check, a dummy one without a hash).
  Wrong guesses count against the login's per-account limit (5 in 15 minutes, then 429), so this
  is no second door for guessing. A wrong one answers 422 `PASSWORD_WRONG`, never 401 (the web
  client would sign the person out). An owner who signs in with a code only sets a password first
  (409 `PASSWORD_NOT_SET`; the page links to Account → Password).
- **Once a day per institute**: one export in progress at a time (409 `EXPORT_IN_PROGRESS`), and
  one that did not fail per institute and day (409 `EXPORT_DAILY_LIMIT`), both partial unique
  indexes, so two requests at once cannot both start one. The day is the institute's own date
  (its time zone). A failed export may be tried again the same day, three tries a day at most.
- **A platform admin on the owner's written request** (the custody agreement's "on request"
  copy): Platform → the institute → Data export, with the request's reference as the reason
  (`POST /platform/institutes/:id/exports {reason}`, the function
  `platform_request_institute_export`). It is audited in the platform's log and the institute's,
  shown to the owner ("started by Jantrik on your written request: …") and follows the same
  once-a-day rule. **The file still goes to the owner only:** the platform sees the export's
  state, size and download count, never the file, a link or its hash.

## How it is made (the job)

- `POST /institute/exports` inserts an `institute_exports` row (QUEUED) and, after commit, a job
  `run` on the queue `institute-exports` with ids only (`{tenantId, exportId}`). Nothing slow runs
  in the request.
- The worker claims the export (RUNNING), checks that the owner who asked is still an OWNER
  (else FAILED `ACTOR_NOT_OWNER`), and reads **every exported table in one read-only REPEATABLE
  READ transaction** of the institute's signed context (`TenantJobRunner.run(…, { snapshot: true
})`): RLS limits every statement to that institute, each statement also names it
  (`tenant_id = app_current_tenant_id()`), the whole export is one moment's state, and the
  database refuses any write in it. The transaction's limit is 30 minutes (FAILED `TIMEOUT`).
- Tables are read in primary-key order through a cursor, 1 000 rows at a time, and written
  straight into a streamed ZIP (fflate) and on through the encryptor to
  `<EXPORT_DIR>/<institute>/<export>.jxe.part`: never the whole file, nor a whole table, in
  memory. Images are read through the `FileStore` (`exportPage`, 50 at a time), the only code
  that touches `stored_files` (docs/files.md).
- When it is complete the file is renamed to `.jxe` and the export becomes READY with its size,
  SHA-256 (of the ZIP the owner gets), file and row counts, and `expires_at` 7 days later. A
  failure deletes the partial file and records a code (`ERROR`, `TIMEOUT`, `EXPORT_TOO_LARGE`,
  `ACTOR_NOT_OWNER`, `STALE`), never a message (messages can hold row values).
- One export at a time per worker process (the processor's concurrency). An export left QUEUED
  or RUNNING for 6 hours (a crash, a lost job) fails as `STALE` the next time the owner's page or
  the daily sweep looks, so a new one can start.

## Format (decision X-D)

One ZIP:

| Path                      | What                                                                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`               | In Bangla and English: what each file is, its columns and row count, what is not included and why, the institute and the time                                                |
| `manifest.json`           | Format version, the export, the institute, the time, and per file its path, table, class, rows, columns, size and SHA-256; the excluded columns with their reasons           |
| `data/<table>.csv`        | One CSV per exported table, ids kept so rows can be joined                                                                                                                   |
| `people/students.csv`     | Students with their current class, section, roll and guardians (not the deleted ones)                                                                                        |
| `people/staff.csv`        | Staff as the institute recorded them (staff profiles), with their roles                                                                                                      |
| `people/guardians.csv`    | Guardians with their children                                                                                                                                                |
| `files/<kind>/<id>.<ext>` | Student photos, logo, signature, seal, document artwork (`student-photo`, `logo`, …: the stored files) and admission applicants' photos (`admission-photo/<application id>`) |

CSV rules: UTF-8 with a BOM (Excel shows Bangla), CRLF, RFC 4180 quoting. Money columns
(`…_paisa`) get a `…_taka` column next to them; every time (`timestamptz`) is ISO in UTC plus a
`…_local` column in the institute's time zone; dates `YYYY-MM-DD`; booleans `true`/`false`;
arrays as JSON. Against spreadsheet formula injection a text that starts with `=`, `+`, `-`, `@`, a
tab or a carriage return and is not a plain number or phone number gets a leading `'` (the README
says so); numbers and phone numbers (`+8801…`) are written as they are. The institute's invoices
from Jantrik are in `data/platform_invoices.csv` and its neighbours.

## The table classification (X1.1)

Every table of the schema is in exactly one class (`EXIT_TABLES`); the export writes the first
three:

| Class              | Tables                                                                                                                                                    | Export                                                                            | Delete (X2)                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------- |
| `INSTITUTE`        | the institute's own data (setup, people, attendance, devices, exams, fees, payments, admission, promotion, notices, documents, files, SMS log, audit log) | yes                                                                               | yes                                          |
| `WORKING`          | counters, the onboarding row, student imports, the file total, `institute_exports`                                                                        | yes, as context                                                                   | yes                                          |
| `JANTRIK_ACCOUNTS` | `tenant_subscriptions`, `platform_invoices`, `platform_invoice_lines`, `platform_payments`                                                                | yes (the institute's invoices)                                                    | kept for the legal period (X-H)              |
| `PERSON`           | `users`, `sessions`, `refresh_tokens` (global; a person may belong to other institutes)                                                                   | no: the institute's view of them is its memberships, staff profiles and guardians | only when nothing links them elsewhere (X-G) |
| `JANTRIK`          | `tenants` (the row), templates, `platform_*` admin tables, `platform_settings`, `app_context_key`, `_prisma_migrations`                                   | no                                                                                | kept (`tenants` becomes a tombstone)         |

**Never exported** (by column): `payment_gateway_accounts.credentials_ciphertext` (the
SSLCommerz credentials under Jantrik's key), `payment_intents.session_ref` and `checkout_url`
(the gateway's checkout session), and `stored_files.bytes` / `admission_application_photos.bytes`
as cells (they are the files under `files/`). Never exported by class: password hashes, sessions
and refresh tokens (`PERSON`), the platform's secrets and the context key (`JANTRIK`).

`packages/db/test/exit-classification.test.ts` fails when:

- a table of the schema is not in `EXIT_TABLES` (**a new table fails here until it is
  classified**), or `EXIT_TABLES` names one that does not exist;
- a tenant table is in a global class or the other way round;
- an excluded or file column does not exist, or has no reason;
- an exported table has a `bytea` column that is neither a file nor excluded (it would reach a CSV);
- an exported table has a column whose name looks like a secret (`hash`, `cipher`, `secret`,
  `token`, `password`, `otp`, `credential`, `session_ref`, …) that is neither excluded nor listed
  under `reviewed` with why it is the institute's own data;
- an exported table has no primary key (the export reads in key order).

**Adding a table:** put it in `EXIT_TABLES` with its class (and `exclude` / `reviewed` / `file`
when it has such columns). The export picks it up with no other change; `institute-export.e2e-spec.ts`
checks every exported table's row count in the ZIP.

## Delivery and storage (decision X-E)

- **Encrypted at rest.** Each export has its own AES-256 key, derived by HKDF from
  `EXPORT_FILES_KEY` with the institute and the export as salt and info, so no file opens with
  another's key. The file (`JXE1`) is AES-256-GCM in 64 KiB chunks, each with its own tag; a
  chunk's nonce holds its number and a last-chunk flag and its additional data is the header. So
  every chunk is checked before a byte of it is sent, chunks cannot be moved, and a file cut short
  anywhere does not open. Folders 0700, files 0600, owned by the API's user.
- **The volume.** Production keeps the files on the named volume `exports`
  (`/var/lib/jantrik/exports`, mounted in the API and the worker; `EXPORT_DIR`), **not in the
  backups**: the backup service never mounts it (exports are copies of the database and expire).
  Development and tests use `jantrik-exports` in the system's temporary folder.
- **The download is a one-time link.** "Download" asks `POST /institute/exports/:id/link`
  (OWNER) for a link valid **2 minutes**: `/institute-exports/download/<token>`, the token signed
  with a key derived from `EXPORT_FILES_KEY` (HMAC-SHA256) over the institute, the export, the
  person, the expiry and 128 random bits. The browser opens it as a plain download (no bearer
  token), so a large file goes to disk, never into the page's memory. The link is **spent on
  first use** (its nonce in Redis), and when used the person must still be an active OWNER of the
  institute, the institute ACTIVE or TRIAL, and the export READY and unexpired; anything else is
  the same 404 `EXPORT_LINK_INVALID`. The file is decrypted chunk by chunk as it is sent
  (`Cache-Control: no-store`, `Content-Disposition: attachment`); a chunk that does not open cuts
  the download short rather than sending a corrupt file. The page shows the ZIP's SHA-256 to check
  the downloaded file.
- **Audited:** the request (`institute_export`, CREATE: the owner, or the platform with its
  admin and reason), READY and FAILED (UPDATE), every download (UPDATE, `downloaded: true` and the
  count), the expiry (UPDATE, `fileDeleted: true`). The platform's request also in
  `platform_audit_logs` (`INSTITUTE_EXPORT_REQUESTED`).
- **Expiry:** 7 days after it is ready the export shows EXPIRED and cannot be linked; the daily
  `expire-exports` job (00:40 Asia/Dhaka) marks it EXPIRED and deletes its file, and deletes any
  file of an export that is not live (a partial one a crash left). It visits only the institutes
  that have a folder on the volume, one per transaction.

## The table

`institute_exports` (tenant table, forced RLS, `tenant_isolation`): who asked (`requested_by_id`,
or `requested_by_platform_admin_id` with `request_reason`; exactly one, CHECK), `requested_on`
(the institute's date), the state and its times, the file's size, SHA-256 and counts, a failure
code, downloads. `jantrik_app`: SELECT, INSERT, UPDATE of the step columns only; **no DELETE**
(history). A trigger lets the state only move forward (QUEUED → RUNNING → READY → EXPIRED, or
FAILED; a RUNNING export may be taken again after a crash), keeps a finished export's facts
unchanged and counts downloads only up, and only of a READY one. `jantrik_platform` reads its
metadata columns (never `sha256`) and inserts platform requests only. Tests:
`packages/db/test/exports-rls.test.ts`.

## Environment

| Variable           | Where                   | What                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EXPORT_FILES_KEY` | `deploy/.env.prod`      | At least 32 characters, its own value (`openssl rand -base64 48 \| tr -d '\n'`). Required in production; refused when equal to another secret or an example; never given to the receiver. Development and tests derive one from `OTP_PEPPER`. Changing it makes the exports already made unreadable (owners start a new one). |
| `EXPORT_DIR`       | set by the compose file | The export volume (`/var/lib/jantrik/exports`). Required in production.                                                                                                                                                                                                                                                       |

## Size (X1.5, not measured yet)

The ZIP is streamed, so the limit is disk, not memory. Not yet measured on a seeded large
institute (X1.5 needs a server; the night run of 29 Nov 2026 had none). Until then: one snapshot
transaction of at most 30 minutes, and a ZIP of at most 4 GiB − 64 MiB (`EXPORT_TOO_LARGE`; the
writer makes no ZIP64). Images are at most 1 GB per institute (docs/files.md), so a school should
be far below both. Measure before the first large institute: rows per table, time, peak memory
of the worker, ZIP size, and how long the snapshot holds back vacuum.

## Not built here

- X2: `tenant_exits`, the `DELETED` status, read-only `ARCHIVED` (the owner signs in read-only to
  export; today only ACTIVE and TRIAL institutes can sign in, so an owner of a suspended
  institute cannot download until it is reactivated), the purge, shared persons, Redis and files,
  the certificate, the restore guard. The purge will delete by `EXIT_TABLES` class.
- X3: retention for the SMS and audit logs.
- X1.5: the large-institute measurement (above).
