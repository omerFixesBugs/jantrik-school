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
  (its time zone). A failed export may be tried again the same day, three tries a day at most
  (for the platform too); a failure that was not the institute's doing (`STALE`, `KEY_ROTATED`,
  `FILE_LOST`) uses no try.
- **A platform admin on the owner's written request** (the custody agreement's "on request"
  copy): Platform → the institute → Data export, with the request's reference as the reason
  (`POST /platform/institutes/:id/exports {reason}`, the function
  `platform_request_institute_export`). It is audited in the platform's log and the institute's,
  shown to the owner ("started by Jantrik on your written request: …") and follows the same
  once-a-day rule. **The file goes to the institute's owners only:** the platform sees the
  export's state, size and download count, never the file, a link or its hash.
  - **The limit of that:** the platform can invite an owner when none is active (step 8). Such an
    owner signs in with a code to the phone the platform typed, sets a password with another code,
    and could then download. So "Jantrik never holds the file" holds against the platform module
    and its database login, not against a platform admin who invites an owner on a phone they
    control. Every step is audited (the invitation in both logs, the password set, the download
    with its person), and the other owners see who downloaded last.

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
- **This snapshot is the only transaction of the app that is not READ COMMITTED** (MD-31,
  [database.md](database.md) → Querying → The isolation level).
  `withContext(…, { snapshot: true })` makes it REPEATABLE READ and read-only
  (`SET TRANSACTION READ ONLY` before the context is signed) and reads both back before the job's
  code runs. No other level can be asked for: `withContext` takes no `isolationLevel`, so the
  snapshot can be neither writable nor SERIALIZABLE, every other request and job transaction is
  READ COMMITTED, and a code scan refuses `snapshot: true` outside the export job. The money paths
  that lock and then read cannot run in it anyway: the fees TrxID check refuses it (409
  `TRANSACTION_ISOLATION`), and a write such as a boarding seat fails first as a write in a
  read-only transaction (25006), before its own READ COMMITTED guard is reached. The export
  writes nothing in it; its own lock is taken only in the READ COMMITTED steps around it (the
  claim, and READY).
- Tables are read in primary-key order through a cursor, 1 000 rows at a time, and written
  straight into a streamed ZIP (fflate) and on through the encryptor to
  `<EXPORT_DIR>/<institute>/<export>.jxe.part`: never the whole file, nor a whole table, in
  memory. Images are read through the `FileStore` (`exportPage`, 50 at a time), the only code
  that touches `stored_files` (docs/files.md).
- The snapshot plans each cursor as a whole query (`SET LOCAL cursor_tuple_fraction = 1`): with
  the default (plan for the first 10 % of rows) `audit_logs` walked its global primary key over
  every institute's rows (1.1 s against 52 ms in review round 1). Tables whose primary key is not
  led by `tenant_id` and that have no `(tenant_id, key…)` index are sorted after an index scan on
  `tenant_id`: `audit_logs`, `memberships`, `platform_invoice_lines`, `platform_payments`,
  `student_guardians`, `tenant_labels`, `tenant_modules` (to look at in X1.5).
- Each claim of an export writes its own part file (`<export>.jxe.<claim's start>.part`, created
  exclusively). When it is complete, and only while this run's claim still holds (RUNNING, with
  this run's start: a run another worker took over, or one failed as STALE at a shutdown,
  publishes nothing), under the export's lock: an older ready export expires (audited
  `SUPERSEDED`; a partial unique index keeps **one ready export per institute**), the part file is
  renamed to `.jxe`, and the export becomes READY with its size, SHA-256 (of the ZIP the owner
  gets), file and row counts, the key's fingerprint and `expires_at` 7 days later; the older
  file is deleted. A failure deletes the partial file and records a code, never a message
  (messages can hold row values): `ERROR`, `TIMEOUT`, `EXPORT_TOO_LARGE` (over 4 GiB − 64 MiB or
  65 534 entries: no ZIP64, and 65 535 is ZIP64's marker), `DISK_FULL` (less than 1 GiB free on
  the volume when it starts, or at a check about every 64 MiB written: the volume shares the
  disk with the database by default, so an export stops before it fills it), `DISK_ERROR` (the
  disk refused: full, read-only, no permission, too many open files), `ACTOR_NOT_OWNER`,
  `STALE`. A failing disk fails the export, never the worker: the ZIP writer always listens to
  the file's errors.
- One export at a time per worker process (the processor's concurrency). A lost export fails as
  `STALE`, so a new one can start: QUEUED for 6 hours, or RUNNING for 35 minutes (its
  transaction stops at 30: a worker restart lost it), the next time the owner's page, the daily
  sweep or a platform request looks. A worker that shuts down (a deploy) fails the export it is
  writing as `STALE` at once. A QUEUED export whose job was lost (Redis failed after the commit)
  gets its job again (one fixed id per export) when the owner's page looks after 2 minutes, or at
  the daily sweep: the institute's lower-case id is put in the Redis sorted set
  `exports:open-institutes` (scored by the time) before its export is stored; the sweep visits
  that set as well as the volume's folders, drops members that are not an institute id, and
  forgets an institute only if its score did not change meanwhile.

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
tab or a carriage return gets a leading `'` (the README says so), unless it is a phone number
(`^\+?\d[\d ]*$`, e.g. `+8801…`) or a plain number (`^-?\d+(\.\d+)?$`): arithmetic such as
`-1-1` is neutralised too. The institute's invoices
from Jantrik are in `data/platform_invoices.csv` and its neighbours.

## The table classification (X1.1)

Every table of the schema is in exactly one class (`EXIT_TABLES`); the export writes the first
three:

| Class              | Tables                                                                                                                                                                                                       | Export                                                                            | Delete (X2)                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------- |
| `INSTITUTE`        | the institute's own data (setup, people, attendance, devices, exams, fees, payments, admission, promotion, notices, documents and the issued register, files, Hifz, donations, boarding, SMS log, audit log) | yes                                                                               | yes                                          |
| `WORKING`          | counters, the onboarding row, student imports, the file total, `institute_exports` (without `key_id`)                                                                                                        | yes, as context                                                                   | yes                                          |
| `JANTRIK_ACCOUNTS` | `tenant_subscriptions`, `platform_invoices`, `platform_invoice_lines`, `platform_payments`                                                                                                                   | yes (the institute's invoices)                                                    | kept for the legal period (X-H)              |
| `PERSON`           | `users`, `sessions`, `refresh_tokens` (global; a person may belong to other institutes)                                                                                                                      | no: the institute's view of them is its memberships, staff profiles and guardians | only when nothing links them elsewhere (X-G) |
| `JANTRIK`          | `tenants` (the row), templates, `platform_*` admin tables, `platform_settings`, `app_context_key`, `_prisma_migrations`                                                                                      | no                                                                                | kept (`tenants` becomes a tombstone)         |

**Never exported** (by column): `payment_gateway_accounts.credentials_ciphertext` and
`key_version` (the SSLCommerz credentials under Jantrik's key, and which version of that key),
`payment_intents.session_ref` and `checkout_url` (the gateway's checkout session),
`stored_files.bytes` / `admission_application_photos.bytes` as cells (they are the files under
`files/`), `issued_documents.verify_code_hash` and `code_key_fp` (the public QR check's lookup
hash and Jantrik's code key fingerprint), `institute_exports.key_id` (the fingerprint of
Jantrik's export-file key, `EXPORT_FILES_KEY`), and `donation_receipt_counters.issued_xact` (an
internal transaction id). Never exported by class: password hashes, sessions and refresh tokens
(`PERSON`), the platform's secrets and the context key (`JANTRIK`).

**A new column is exported automatically.** The export writes every column of a classified
table except the excluded ones, so a column added later to an already classified table goes into
every export with no other change. Only two things stop that: its name trips the secret-name
check below (then the classification test fails until it is excluded or reviewed), or it is
`bytea` (then the test fails, and the export itself would fail). Any other column, a secret
under a plain name included, is exported with CI green. **So check every new column against the
classification** when you add it: if it is not the institute's own data, add it to the table's
`exclude` with the reason the README gives.

`packages/db/test/exit-classification.test.ts` fails when:

- a table of the schema is not in `EXIT_TABLES` (**a new table fails here until it is
  classified**), or `EXIT_TABLES` names one that does not exist;
- a tenant table is in a global class or the other way round;
- an excluded or file column does not exist, or has no reason;
- an exported table has a `bytea` column that is neither a file nor excluded (it would reach a CSV);
- an exported table has a column whose name looks like a secret (`SECRET_LIKE_COLUMN` in
  `tables.ts`: hashes, ciphers and `encrypt…`, digests, secrets, peppers, nonces, salts, IVs,
  signatures and MACs, `private`; keys, key ids and fingerprints (`…key`, `key_…`, `…_fp`,
  `fingerprint`); tokens, JWTs, bearers, cookies, `auth`, credentials, session refs, tickets,
  challenges, `magic`; passwords, `passwd`, passphrases, passcodes, PINs, OTPs, one-time,
  recovery, reset, login, backup, invitation, confirmation, activation and security codes,
  `verify…` / `verification…` (not `verified…`, a state), QR content; and names ending in `url`,
  `uri` or `link`) that is neither excluded nor listed under `reviewed` with why it is the
  institute's own data (today: `module_key`, `dedupe_key`, `period_key`, `name_key`, the
  components' and labels' `key`, `source_preset_key`, the head's signature file, the gateway
  account's hint, the merit list's fingerprint, the device punch's `verify_type`, the fee head's
  `one_time_from`). The check errs towards flagging: a plain column it catches costs one
  `reviewed` line;
- an exported table has no primary key (the export reads in key order).

**Adding a table:** put it in `EXIT_TABLES` with its class (and `exclude` / `reviewed` / `file`
when it has such columns). The export picks it up with no other change; `institute-export.e2e-spec.ts`
checks every exported table's row count in the ZIP, and that every excluded column and every
file's byte column is missing from its table's CSV header. **Adding a column** to a classified
table: decide it as above, the institute's own data (nothing to add, or a `reviewed` line when
its name trips the check) or `exclude`.

**Classified at chain-link time** (night run 29 Nov 2026, when X1 merged the madrasa pack and P9):
`INSTITUTE`: `hifz_lessons`, `hifz_para_status`, `calendar_settings`, `donation_funds`, `donors`,
`donations`, `fund_disbursements`, `fund_transfers`, `boarding_rooms`, `boarding_allotments`,
`meal_plans`, `meal_plan_members`, `meal_absences`, `issued_documents` (without `verify_code_hash`
and `code_key_fp`); `WORKING`: `donation_receipt_counters` (without `issued_xact`) and
`document_serial_counters`.

## Delivery and storage (decision X-E)

- **Encrypted at rest.** Each export has its own AES-256 key, derived by HKDF-SHA256 from
  `EXPORT_FILES_KEY` (a key derived from it) with the export's id as the salt and
  `jantrik/institute-export/v1/<institute id>` as the info, so no file opens with another's key.
  The file (`JXE1`) starts with a 23-byte header (the chunk size, the key's fingerprint, a random
  nonce prefix), then AES-256-GCM in 64 KiB chunks, each with its own tag; a chunk's nonce holds
  its number and a last-chunk flag and its additional data is the header. So every chunk is
  checked before a byte of it is sent, chunks cannot be moved, and a file cut short anywhere does
  not open. Folders 0700, files 0600, owned by the API's user.
- **A changed `EXPORT_FILES_KEY`.** The key's fingerprint (16 hex characters of a one-way hash)
  is in every file's header and on its row. A ready export of another key, a missing file or one
  whose first chunk does not open is never counted as downloaded: the export fails as
  `KEY_ROTATED` or `FILE_LOST` (the owner's page shows it at once and offers a new one, no try
  used) and the download answers 410 `EXPORT_UNREADABLE`.
- **The volume.** Production keeps the files on the named volume `exports`
  (`/var/lib/jantrik/exports`, mounted in the API and the worker; `EXPORT_DIR`), **not in the
  backups**: the backup service never mounts it (exports are copies of the database and expire).
  Development and tests use `jantrik-exports` in the system's temporary folder.
- **The download is a one-time link, after the password again.** "Download" asks for the
  password, then `POST /institute/exports/:id/link {password}` (OWNER; a wrong one is 422 and
  audited, as at the start) for a link valid **2 minutes**: `/institute-exports/download/<token>`, the token signed
  with a key derived from `EXPORT_FILES_KEY` (HMAC-SHA256) over the institute, the export, the
  person, the expiry and 128 random bits. The browser opens it as a plain download (no bearer
  token), so a large file goes to disk, never into the page's memory. The link is **spent on
  first use** (its nonce in Redis), and when used the person must still be an active OWNER of the
  institute, the institute ACTIVE or TRIAL, and the export READY and unexpired; anything else is
  the same 404 `EXPORT_LINK_INVALID`. The file is decrypted chunk by chunk as it is sent
  (`Cache-Control: no-store`, `Content-Disposition: attachment`); a chunk that does not open cuts
  the download short rather than sending a corrupt file. The page shows the ZIP's SHA-256 to check
  the downloaded file, and who downloaded it last, so the other owners see it (the database
  records a download only for the signed-in person). **In this order:** the person, the institute
  and the export are checked first (else 404, the file is not looked at); then the file is opened
  once and checked; only then is the link spent, the download counted and audited, and the file
  streamed from that same handle. A file that is not there (ENOENT, ENOTDIR) or cannot be served
  fails the export (410); any other trouble opening or reading it (too many open files, no
  permission, an I/O error, busy) answers 503 `EXPORT_FILE_BUSY` and changes nothing, the link
  not spent. A `HEAD` of the link does the same checks (signature, unspent, the owner, the
  export, the file's first chunk) without spending or counting it, and may answer 503 the same
  way: the page probes the link so before opening it, and a link that cannot be used shows a
  message on the page, never the API's bare error.
- **Audited:** the request (`institute_export`, CREATE: the owner, or the platform with its
  admin and reason), READY and FAILED (UPDATE), every download (UPDATE, `downloaded: true` and the
  count), the expiry (UPDATE, `fileDeleted: true`, written only after the file is deleted), a
  superseded export (UPDATE, `SUPERSEDED`, `fileDeletion: scheduled`), a wrong re-entered
  password (`institute_export_password`, the person, `{ result: WRONG, step: start | link }`,
  never the password; in a transaction of its own, as the request's rolls back). The platform's
  request also in `platform_audit_logs` (`INSTITUTE_EXPORT_REQUESTED`).
- **Expiry:** 7 days after it is ready the export shows EXPIRED and cannot be linked; the daily
  `expire-exports` job (00:40 Asia/Dhaka) deletes its file and only then marks it EXPIRED, deletes
  any file of an export that is not live (superseded, failed, a partial one a crash left), fails
  lost exports as `STALE` and queues lost jobs again. It visits the institutes that have a folder
  on the volume or an export in progress, one per transaction.
- **Monitoring:** the sweep logs one line a day, `Export sweep: <n> institutes, <n> files deleted,
<n> failures`, and a line for each failure (no names, no ids). Watch the worker's log for it
  (deploy.md → Monitoring): no line means the sweep did not run, failures mean files are left on
  the volume. A job's failure is logged as `Export <id> failed: <code>`.
- **Disk use:** at most one ready export per institute, 7 days at most; the export volume shares
  the server's disk unless deploy.md's separate disk or quota is set up.

## The table

`institute_exports` (tenant table, forced RLS, `tenant_isolation`): who asked (`requested_by_id`,
or `requested_by_platform_admin_id` with `request_reason`; exactly one, CHECK), `requested_on`
(the institute's date), the state and its times, the file's size, SHA-256 and counts, a failure
code, the key's fingerprint (`key_id`, not exported), downloads and who downloaded last. `jantrik_app`:
SELECT, INSERT, UPDATE of the step columns only; **no DELETE** (history). A trigger lets the state
only move forward (QUEUED → RUNNING → READY → EXPIRED, or FAILED; READY → FAILED only as
`KEY_ROTATED` or `FILE_LOST`; a RUNNING export may be taken again after a crash), keeps a
finished export's facts (its start and key included) unchanged, counts downloads only up, only of
a READY one and each with its time and person, the last download only moving forward.
`jantrik_platform` reads its metadata columns (never `sha256`), inserts platform requests only,
and may fail a lost export as `STALE` and nothing else (its only UPDATE, policy
`platform_fail_stale`: only a row QUEUED for 6 hours or RUNNING for 35 minutes, only to
`FAILED`/`STALE` with `finished_at` now). One ready export per institute (partial unique index
`institute_exports_one_ready`). One migration, `20261129160000_institute_exports` (review rounds
1 and 2 were folded into it before anything was deployed: a development database that applied
an earlier version of it, or `20261129160100_institute_exports_review`, is recreated). Tests:
`packages/db/test/exports-rls.test.ts`, `exports-review.test.ts`, `exports-review-2.test.ts`.

## Environment

| Variable           | Where                   | What                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EXPORT_FILES_KEY` | `deploy/.env.prod`      | At least 32 characters, its own value (`openssl rand -base64 48 \| tr -d '\n'`). Required in production; refused when equal to another secret or an example; never given to the receiver. Development and tests derive one from `OTP_PEPPER`. Changing it makes the exports already made unreadable (owners start a new one). |
| `EXPORT_DIR`       | set by the compose file | The export volume (`/var/lib/jantrik/exports`). Required in production.                                                                                                                                                                                                                                                       |

## Size (X1.5, not measured yet)

The ZIP is streamed, so the limit is disk, not memory. Not yet measured on a seeded large
institute (X1.5 needs a server; the night run of 29 Nov 2026 had none). Until then: one snapshot
transaction of at most 30 minutes, and a ZIP of at most 4 GiB − 64 MiB and 65 534 entries
(`EXPORT_TOO_LARGE`; the writer makes no ZIP64: an institute with more than about 65 000 photos
cannot be exported yet). Images are at most 1 GB per institute (docs/files.md), so a school should
be far below both. Measure before the first large institute: rows per table, time, peak memory
of the worker, ZIP size, and how long the snapshot holds back vacuum.

## Not built here

- X2: `tenant_exits`, the `DELETED` status, read-only `ARCHIVED` (the owner signs in read-only to
  export; today only ACTIVE and TRIAL institutes can sign in, so an owner of a suspended
  institute cannot download until it is reactivated), the purge, shared persons, Redis and files,
  the certificate, the restore guard. The purge will delete by `EXIT_TABLES` class.
- X3: retention for the SMS and audit logs.
- X1.5: the large-institute measurement (above).
