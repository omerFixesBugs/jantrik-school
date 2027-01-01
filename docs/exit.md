# An institute leaves: the full export (X1), the exit lifecycle (X2a) and log retention (X3)

How an institute gets one complete copy of everything it keeps in Jantrik, how its exit is
recorded and makes it read-only, and how long its SMS log and audit log are kept (plan:
[plans/institute-exit-export-delete.md](plans/institute-exit-export-delete.md), decisions X-A to
X-R, approved by the owner on 30 Nov 2026). **Built: X1, the export; X2a, the exit lifecycle and
read-only access** ([The exit lifecycle](#the-exit-lifecycle-x21), [Read-only](#read-only-x22));
**X3, retention of the SMS and audit logs** ([Retention](#retention-of-the-sms-and-audit-logs-x3)).
Not built yet: X2b (the permanent delete: the purge, shared persons, Redis and files, the
certificate, the restore guard). **Nothing in X1 or X2a deletes an institute's data; X3 deletes
only SMS and audit rows past their period, in every institute.** Code:
[`apps/api/src/exports`](../apps/api/src/exports), [`apps/api/src/exits`](../apps/api/src/exits),
[`apps/api/src/retention`](../apps/api/src/retention), the classification in
[`packages/db/src/exit/tables.ts`](../packages/db/src/exit/tables.ts) and the audit entities' in
[`packages/db/src/exit/retention.ts`](../packages/db/src/exit/retention.ts).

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

| Path                      | What                                                                                                                                                                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`               | In Bangla and English: what each file is, its columns and row count, what is not included and why, the institute and the time                                                                                                                                                               |
| `manifest.json`           | Format version, the export, the institute, the time, and per file its path, table, class, rows, columns, size and SHA-256; the excluded columns with their reasons                                                                                                                          |
| `data/<table>.csv`        | One CSV per exported table, ids kept so rows can be joined                                                                                                                                                                                                                                  |
| `people/students.csv`     | Students with their current class, section, roll and guardians (not the deleted ones)                                                                                                                                                                                                       |
| `people/staff.csv`        | Staff as the institute recorded them (staff profiles), with their roles                                                                                                                                                                                                                     |
| `people/guardians.csv`    | Guardians with their children                                                                                                                                                                                                                                                               |
| `files/<kind>/<id>.<ext>` | Student photos, logo, signature, seal, document artwork, bazar memo photos, support screenshots, website pictures (`student-photo`, `logo`, `bazar-memo`, `support-screenshot`, `website-image`, …: the stored files) and admission applicants' photos (`admission-photo/<application id>`) |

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
| `JANTRIK_ACCOUNTS` | `tenant_subscriptions`, `tenant_billing_settings`, `tenant_billing_periods`, `tenant_student_days`, `platform_invoices`, `platform_invoice_lines`, `platform_payments`, `platform_payment_claims`            | yes (the institute's invoices)                                                    | kept for the legal period (X-H)              |
| `PERSON`           | `users`, `sessions`, `refresh_tokens` (global; a person may belong to other institutes)                                                                                                                      | no: the institute's view of them is its memberships, staff profiles and guardians | only when nothing links them elsewhere (X-G) |
| `JANTRIK`          | `tenants` (the row), `exit_document_codes`, templates, `platform_*` admin tables, `platform_settings`, `signup_requests`, `app_context_key`, `_prisma_migrations`                                            | no                                                                                | kept (`tenants` becomes a tombstone)         |

**Never exported** (by column): `payment_gateway_accounts.credentials_ciphertext` and
`key_version` (the SSLCommerz credentials under Jantrik's key, and which version of that key),
`payment_intents.session_ref` and `checkout_url` (the gateway's checkout session),
`stored_files.bytes` / `admission_application_photos.bytes` as cells (they are the files under
`files/`), `issued_documents.verify_code_hash` and `code_key_fp` (the public QR check's lookup
hash and Jantrik's code key fingerprint), `institute_exports.key_id` (the fingerprint of
Jantrik's export-file key, `EXPORT_FILES_KEY`), `donation_receipt_counters.issued_xact` (an
internal transaction id), `website_publications.snapshot` (each published copy of the website,
up to 4 MB; its content is already in the draft tables, P2-8c.34), and
`attendance_devices.hik_key_hash` and `hik_digest_ha1` (a Hikvision terminal's key, as its
SHA-256, and its digest password, as its HA1: credentials, phase 2 item 10a; the user name and the
dropped-event counts are exported), and `tenant_student_days.kind` and `created_at` (whether a
change or the daily sample took a day's student count, and when, self-serve 5a-2: the institute's
login cannot read them, and sees past days only, not today's rows). The export keeps every row
of a day, in no order; a day's count is the largest of its rows. Never exported by class:
password hashes, sessions and refresh tokens (`PERSON`), the platform's secrets and the context
key (`JANTRIK`).

**`signup_requests`** (self-serve 6a) is `JANTRIK` as a whole: Jantrik's record of a sign-up,
never exported, kept by its own 90-day deletion (SS-6a.15). 6c's columns on it (`decided_at`,
`decided_by`, `reject_reason`, `trial_released_by`, `trial_release_reason`: who decided a
request, why one was rejected, who granted another trial and why) are in the same class, not
exported, and change nothing here.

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

**Classified with build program item 1** (6 Dec 2026, departments and the year calendar):
`INSTITUTE`: `departments` and `academic_year_settings`; `JANTRIK`: `template_departments`
(template data). `class_levels.department_id` is the institute's own data (nothing to add).

**Classified with build program item 2** (6 Dec 2026, daily lesson evaluation): `INSTITUTE`:
`subject_books` and `lesson_evaluations`.

**Classified with build program item 3** (6 Dec 2026, the books): `INSTITUTE`:
`accounts_settings`, `account_groups`, `accounts`, `account_funds`, `vouchers` (without
`created_xact`) and `voucher_lines`; `WORKING`: `voucher_counters` (without `issued_xact`). The
default chart's `system_key` and 3b's `source_key` are reviewed identifiers, not secrets. Item 3b
(posting from fees and donations): `INSTITUTE`: `accounts_postings` (which money event became
which voucher) and `accounts_posting_maps` (where each method's, fee head's and donation fund's
money goes).

**Classified with build program item 4a** (7 Dec 2026, payroll): `INSTITUTE`: `payroll_settings`,
`payroll_components` (`system_key` a reviewed identifier), `payroll_employees` (payout account
numbers are the institute's own records: exported in full, as the staff profiles' phones),
`payroll_structures` (without `created_xact`), `payroll_structure_lines`, `payroll_runs`,
`payroll_payslips` and `payroll_payslip_lines`; `WORKING`: `payroll_number_counters` (without
`issued_xact`). **With 4b** (payouts and advances): `INSTITUTE`: `payroll_payouts` (the account
paid to is kept masked to its last 4), `payroll_advances` and `payroll_advance_repayments`.
**With 4c** (which fund pays it): no new table; the new columns (`account_funds.pays_salaries`,
`payroll_employees.paying_fund_id`, `payroll_payslips.fund_id` and `fund_chosen`,
`payroll_advances.fund_id`, `accounts_posting_maps.payroll_component_id`) are exported with their
tables.

**Classified with build program item 5** (7 Dec 2026, the Hifz register): `INSTITUTE`:
`hifz_lesson_prompts` (each lesson's lokma), `hifz_tilawat_records`, `hifz_shabina_weeks` and
`hifz_settings`.

**Classified with build program item 6** (7 Dec 2026, donors and monthly chanda): `INSTITUTE`:
`donation_collectors`, `donor_pledges`, `donor_pledge_terms`, `donor_pledge_allocations` (which
months a donation paid), `donation_receipt_books`, `donation_book_issues` and
`donation_book_leaves` (each paper leaf used or cancelled, with its reason, and who held the
book); `WORKING`: `donation_chanda_requests` (what a request id did: an end, an issue or a return,
so a retry is answered and never applied again; DC-23). No new column on an existing table.

**Classified with build program item 7** (7 Dec 2026, board registration): `INSTITUTE`:
`exam_boards` (with the madrasa's Ilhaq number; the logo is a stored file), `exam_board_marhalas`,
`board_exam_years`, `board_registration_lists` (the markaz and the board's fees, information only)
and `board_candidates` (the form's copy of the names, the serial, the board's registration
number).

**Classified with build program item 8** (7 Dec 2026, the bazar ledger): `INSTITUTE`:
`bazar_entries` (the kitchen's expenses, voids kept) and `bazar_entry_photos` (each binds a memo
photo, a stored file of kind `BAZAR_MEMO`, which the export writes under `files/bazar-memo/`).

**Classified with build program item 9** (8 Dec 2026, the class routine): `INSTITUTE`:
`class_rooms`, `routine_versions`, `routine_periods` (the bell) and `routine_entries` (the cells).

**Classified with build program item 10a** (8 Dec 2026, staff leave): `INSTITUTE`:
`staff_leave_types` (the institute's types and allowances) and `staff_leave_applications` (every
application with its decision, cancel request and end, refused and cancelled ones too).

**Classified with build program item 10b** (8 Dec 2026, the class diary): `INSTITUTE`:
`diary_entries` (withdrawn entries with their reasons too).

**Classified with phase 2 item 7b** (19 Dec 2026, support tickets): `INSTITUTE`:
`support_tickets` (every ticket, closed ones too) and `support_ticket_messages` (both sides of the
thread), `platform_admin_id` excluded: which Jantrik staff member wrote a reply is Jantrik's, not
the institute's (the message still says it came from Jantrik).

**Classified with the owner's decision of 20 Dec 2026** (7b, screenshots): `INSTITUTE`:
`support_ticket_screenshots` (which screenshot is on which message, its place on the ticket). The
images are stored files of kind `SUPPORT_SCREENSHOT`, which the export writes under
`files/support-screenshot/`. Nothing deletes a ticket today; if tickets are ever removed, their
screenshots and the stored files go with them.

**Classified with phase 2 item 7a** (19 Dec 2026, the recycle bin): `INSTITUTE`:
`recycle_bin_items` (the owners' deleted work is still theirs for its 30 days). Each snapshot holds
rows of `INSTITUTE` tables only, which exclude no column and hold no file column, so an item's
snapshot carries nothing the export would leave out (`recycle-bin-rls.test.ts`). A `STUDENT` item
(the owner's decision of 20 Dec 2026, a deactivated student) holds no rows at all, only what the
deactivation changed (status, its time, roll numbers); the student's own rows stay in their tables
and classes.

**Classified with phase 2 item 8c** (26 and 27 Dec 2026, the website builder, phases 1, 2a and 2b):
`INSTITUTE`:
`website_settings` (the template, colours, menu and contact overrides; `map_url` and `social_links`
were reviewed and kept: the institute's own public links, not secrets), `website_pages` (each
page's texts and blocks), `website_posts` (the website's notices) and `website_gallery_items` (the
albums and captions). The pictures are stored files of kind `WEBSITE_IMAGE`, which the export
writes under `files/website-image/`. A page's picture block names a gallery item, so every picture
on the site's pages is in that folder; the logo stays under `files/logo/`. Nothing of the site is
public yet; a site going offline with the institute (P2-8c.10) comes with the public part (phase 3).
Phase 2a added `website_people` (the people page: names, designations and an optional gallery
picture; the table has no phone or e-mail column) and `website_own_pages` (the institute's own
pages). Phase 2b added `website_publications`, the publish history: each publish and each "take
offline", who and when, the size and the hash (`snapshot_hash` reviewed: a SHA-256 of the
published copy, not a secret). The published copy itself (`snapshot`, up to 4 MB, hundreds of
them) is left out (P2-8c.34): its content is the website's own text and settings, already
exported from the draft tables, and a batch of them would break the export. Whether the export
should also carry past published versions is the owner's decision.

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
  institute, the institute ACTIVE, TRIAL or read-only (ARCHIVED), and the export READY and unexpired; anything else is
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

## The exit lifecycle (X2.1)

Rule for all of X2 (the owner's): **a platform admin only, the institute's link name typed to
confirm, a waiting period, nothing removed before it ends.** One exception since self-serve step
4a: the system records a lapsed self-serve trial's exit (below, "Kinds"); nothing is removed
before its waiting period ends either.

- **`tenant_exits`** (one row per exit; decision X-A): the institute (`institute_id`), its
  `kind` (below), when and by which platform admin it was recorded (`requested_at`,
  `requested_by`: none for a system exit), the reason, the three
  dates, when read-only started and the status it came from (`archived_at`, `previous_status`,
  `previous_suspended_from`, `previous_suspended_at`: the `suspended_from` pattern), the cancel
  (`cancelled_at`, `cancelled_by`, `cancel_reason`), and the purge's columns for X2b
  (`deleted_at`, `deleted_by`, `certificate`). A platform table, Jantrik's record (no
  `tenant_id`, no RLS, grants only; classified `JANTRIK`, kept with the tombstone):
  [database.md](database.md) → Institute exit X2a.
- **The dates** (X-L), by the institute's own day (the API's clock, so tests use the test clock):
  - `access_ends_on`: today or later. From that day the institute is read-only (below).
  - `export_until`: at least 30 days after access ends (30 when not given).
  - `delete_after`: on or after `export_until` (its day when not given). The purge (X2b) may run
    only after it, and never by itself (X-F). A lapsed trial whose owner chose a plan keeps its
    data while that first invoice is due: issuing it moves `delete_after` to at least the
    invoice's due date + 30 days (self-serve step 5b, SS-5b.13; `INSTITUTE_EXIT_DELETE_HELD` in
    the platform's log, a `tenant_exit` UPDATE in the institute's; a void of the invoice does not
    move it back). The owner, 30 Dec 2026: "a trial's data is not deleted while its first invoice
    is open". The purge is not built yet (X2b); it must also skip an institute whose first invoice
    is still open (`ISSUED`), whatever `delete_after` says (below, "Not built here").
  - Each at most a year after the one before (typing mistakes).
- **Recording** (Platform → the institute → Leaving Jantrik; `POST /platform/institutes/:id/exits
{confirmSlug, reason, accessEndsOn, exportUntil?, deleteAfter?}`, `platform_record_exit`): the
  link name typed exactly (422 `SLUG_MISMATCH`), a reason of 3 to 500 characters, an institute that
  is TRIAL, ACTIVE or SUSPENDED (409 `BAD_STATUS`), the dates above (422 `EXIT_ACCESS_DATE`,
  `EXIT_EXPORT_DATE`, `EXIT_DELETE_DATE`), and **at most one open exit per institute** (409
  `EXIT_OPEN`; a partial unique index on exits not cancelled). Audited in the platform's log
  (`INSTITUTE_EXIT_RECORDED`) and the institute's (`tenant_exit`, CREATE). Nothing is blocked
  until access ends; an exit whose access ends today makes the institute read-only at once.
- **Cancelling** (`POST /platform/institutes/:id/exits/cancel {reason}`, `platform_cancel_exit`;
  X-M): until the purge. An institute already read-only returns to the status it had (and a
  suspension to its `suspended_from` and time); one not read-only yet keeps its status. Staff sign
  in again; devices and online payments stay off until the institute switches them on (an
  ordinary admin action). Audited in both logs (`INSTITUTE_EXIT_CANCELLED`). 409 `NO_OPEN_EXIT`
  without one, `EXIT_PURGED` after the purge. A `TRIAL_LAPSED` exit is also cancelled by the
  system when its first invoice is paid (the lift, self-serve step 5b): no `cancelled_by` (the
  CHECK `tenant_exits_cancelled` allows that for a system exit only), the reason "The first
  invoice was paid.", and the institute's access back: from read-only, the status it had before
  the exit, but ACTIVE for a TRIAL (a TRIAL would lapse again); a TRIAL not yet read-only,
  ACTIVE; any other status kept (an admin's suspension stays). An `UNPAID` exit likewise (self-serve
  step 5c, SS-5c.6), once no `ISSUED` invoice is past its lapse day, whatever closed it (no time
  compared: the review of #220, round 1, M1): a payment lifts it in its own transaction ("The
  unpaid invoices were paid.", cause `INVOICE_PAID`); a void at the next 09:00 run's safety net
  ("The unpaid invoice was voided.", cause `INVOICE_VOIDED`; the owner, 31 Dec 2026: before, a
  void never lifted). A part payment does not lift it (its invoice stays open); an admin who wants
  it lifted at once after a void still cancels it by hand, as below. A void's lift, like a cancel
  by hand, keeps the billing start while a voided month has no live invoice over it, so the
  admin's button bills that month again, the months spent read-only included (the review of
  #220, round 2, M-A; the owner, 31 Dec 2026); once every overdue invoice is paid, the lift moves
  it to its own day, and billing restarts by days from it (SS-5c.7).
- **The platform's view** (`GET /platform/institutes/:id/exits`, `platform_institute_exits`): the
  last 10 exits with their kind, dates, state, who and why (`requestedBy` null: the system).
- **Kinds** (`tenant_exits.kind`, self-serve step 4a, SS-4a.3): `ADMIN`, an admin's exit as
  above; `TRIAL_LAPSED`, recorded by the system for a self-serve trial that ended
  (`platform_system_lapse`, the daily trial job at 09:00 Asia/Dhaka: [platform.md](platform.md) →
  "Self-serve trials: the lapse"); `UNPAID`, recorded by the system for a self-serve institute
  whose invoice is still unpaid 15 days after its due date, 18 with a bKash claim waiting that
  was made in time (`platform_system_unpaid_lapse`, the same 09:00 job, self-serve step 5c:
  [platform.md](platform.md) → "The unpaid grace"). A CHECK holds `requested_by` to the kind: an
  admin for `ADMIN`, none for the others. A lapsed trial's access ends on the day it is recorded
  (export 30 days after, delete after the same day), so the job moves the institute to read-only
  at once, by the same path as an admin's exit (below). An `UNPAID` exit's access ends the day
  after (export 60 days after it, SS-10; delete after the same day; never deleted by itself), so
  the job lists it for the 00:05 sweep, which moves it the next day; the next run moves it if the
  sweep did not. A move that fails fails the job, and its retry a minute later moves
  it; each later run also moves any `TRIAL_LAPSED` or `UNPAID` exit whose access has ended and
  that is still not read-only (a move that failed or never ran after the lapse committed). It is
  audited as `actor = SYSTEM`, cause `TRIAL_LAPSED` or `INVOICE_UNPAID`, in the platform's log and
  in the institute's (no actor, `via: system`). The platform shows "Recorded by the system" and
  the kind. Cancelling one is as for any exit; while the trial's end date is still past (or an
  invoice is still open past its lapse day), the next run records a new one, so the admin moves
  `trial_ends_on` first (or records the payment, or voids the invoice; the cancel dialog says so;
  SS-4a.6, SS-5c.6).
- **The owners' notice:** `GET /me/exit-notice` (OWNER) reads the institute's open exit through
  `auth_my_institute_exit()` (its dates, its kind and whether read-only started; never the
  reason or who recorded it). The dashboard shows it to owners in Bangla and English: before
  access ends "Jantrik will close this institute's access on …" with the export window and the
  deletion date; from then on "read-only since …"; a lapsed trial "The free trial has ended: …
  read-only from …"; an unpaid invoice's "An invoice was not paid in time: … read-only from …",
  with a link to `/billing` to pay it (self-serve step 5c). `GET /me/context` has `readOnly` and
  `readOnlyKind` (the open exit's kind while read-only), and every page of a read-only institute
  shows a strip with a link to the data export (a lapsed trial's says the free trial ended, and
  links to `/billing`, where its owners choose their plan: self-serve step 5a; an unpaid
  invoice's says so, and links to `/billing` to pay it: step 5c).

## Read-only (X2.2)

From `access_ends_on` the institute is `ARCHIVED`: read-only for its owners, closed to everyone
else, and nothing runs for it (decisions X-B, X-N, X-O, X-P). **Nothing is deleted.**

- **When:** at the first of
  - the daily sweep, 00:05 in Dhaka (`institute-exits` queue, job `archive-due`): it visits the
    institutes listed in the Redis sorted set `exits:open-institutes` (listed when an exit is
    recorded, and again whenever the platform looks at one not read-only yet), one transaction
    each, and forgets those read-only, cancelled or gone;
  - a sign-in (code or password), a refresh of a session with an institute selected, or a switch
    of institute (`/auth/switch-tenant`), by any of its members: `auth_my_pending_exits()` lists
    the person's institutes with an exit not read-only yet, and those whose day has come move
    first, before the answer (so a staff member's sign-in or switch on the day is refused, and the
    move is never later than anyone's next use). A move that fails there closes only its own
    institute: it is left out of that answer (not selectable), the person's other institutes
    answer as usual, and the next sign-in, refresh, switch or sweep tries again;
  - the platform recording an exit whose access ends today (after its commit).
- **The move** (`InstituteExitService.archiveIfDue`, in the institute's own signed context, one
  transaction; idempotent): `auth_archive_due_exit(today)` sets `ARCHIVED`, keeps the status it
  had on the exit, and revokes (`INSTITUTE_ARCHIVED`) the sessions that have this institute
  selected of everyone but its active owners; then every active device is deactivated (X-O: the
  receiver refuses their punches; the rows stay), every unrevoked kiosk login (a tablet paired to a
  card kiosk, phase 2 item 9c) is revoked naming no one, so a kiosk switched on again later takes
  none back, every switched-on payment gateway account is
  switched off (X-P: the credentials stay until the purge), and the SMS not sent yet (`QUEUED`,
  `HELD_OVER_LIMIT`) become `CANCELLED`. Audited in the institute's log, no actor, each entry with
  `exit: true`: each device, each kiosk login, each account, and the institute (`status`, the
  revoked sessions and the counts, `kioskLoginsRevoked` among them). After the commit the revoked sessions' access tokens go on the revocation list (they
  stop at once; their refresh fails anyway) and the institute's queued jobs are dropped.
- **Staff and guardians:** signed out of it (above) and refused: the institute is not selectable
  for them (`selectable: false`, switch-tenant 403, a password login with no other institute 401),
  and every request with a token for it is 403. A person who belongs to other institutes keeps
  their other sessions.
- **The owners:** sign in as before (code or password) and get the institute read-only. Every
  GET (and HEAD) passes; every other method answers **403 `INSTITUTE_READ_ONLY`**, checked in one
  place, the request transaction's institute check (`assertTenantAccess`), which every institute
  request passes, uploads included. Allowed writes (`@AllowedWhenReadOnly()`): starting the
  export and its download link (`/institute/exports`), the person's own password code and set
  (`/me/password`; an owner who signs in with a code needs a password to export), and asking
  Jantrik: opening a support ticket and replying in one (`POST /support/tickets` and
  `POST /support/tickets/:id/messages`, phase 2 item 7b, P2-7b.7; closing one is refused). And
  the billing writes, only while the open exit is one the route names
  (`@AllowedWhenBillingLocked(kinds)`, self-serve step 5c, SS-5c.8; it was
  `@AllowedWhenTrialLapsed()`; the check reads the kind through `auth_my_institute_exit()`, only
  then): choosing the plan, `PUT /billing/subscription`, under `TRIAL_LAPSED` only (self-serve
  step 5a, SS-5a.11), and claiming a bKash payment, `POST /billing/claims` (step 5b, SS-5b.3),
  under `TRIAL_LAPSED` or `UNPAID`. Read-only stays until the invoice is paid: the payment (a
  platform admin's approval of the claim, or the payment form) lifts it in its own transaction
  (`billing_lift`: the exit cancelled by the system, cause `INVOICE_PAID`; the institute back to
  the status it had, ACTIVE for a TRIAL; [platform.md](platform.md) → "Paying by bKash" and "The
  unpaid grace"), and the daily trial job's `platform_system_lift()` catches any lift the
  payment's own missed. Fail closed: under an admin's exit, or any kind a route does not name,
  these routes are refused as every other write. Reading
  a ticket still marks Jantrik's replies seen (one column of the institute's own ticket). The download
  link accepts an `ARCHIVED` institute. GETs that tidy up as they read (a lost export failed as
  STALE, an import's expired raw rows cleared) still do.
- **No SMS and no jobs** (X-N): `TenantJobRunner` refuses a job of an `ARCHIVED` or `DELETED`
  institute before its work runs (`InstituteClosedError`, unrecoverable: BullMQ does not retry it)
  unless the job says `allowClosed` (the export's job, download and sweep, the move itself, and
  the log retention of X3).
  Every worker goes through it, so the SMS, imports, fees (dues, reminders), exams, devices
  (punches, cutoffs, retention), notices, payments (confirm, reconcile), promotions and admission
  queues all skip the institute, and so do the books' posting (build program item 3b) and the
  diary's evening SMS (DI-3b, which also takes the institute off its evening list); the
  per-minute device tick skips it without a log line. At the move the institute's waiting and
  delayed jobs in those thirteen queues (`DROPPED_QUEUES` in
  `apps/api/src/exits/exit-queues.ts`; `exit-queues.spec.ts` fails on a queue in neither list)
  are removed; one a worker already took is refused. Payment steps and broadcasts listed in Redis
  stay listed: their re-queued jobs are refused; if the exit is cancelled, steps listed less than
  8 days before run again, and an older payment is picked up by the nightly fee run's re-queue
  (`requeueTenant`) (the purge removes them, X2b). The export queue is kept: the owners export
  during read-only. So is the log retention's (`KEPT_QUEUES`): its one daily job names no
  institute, and the periods run on during the export window. The drop is a job of its own on
  the exits queue (`drop-queued`), never part of the sign-in, refresh or switch that made the
  move; the revocations go in one Redis round trip. It is one per move (named by when read-only
  started), and drops nothing unless the move still stands when it runs (the institute `ARCHIVED`
  from that move, or `DELETED` since): a drop job held past a cancel (a busy or stopped worker)
  leaves the live institute's jobs alone, and a later move gets a drop job of its own.
- **The recycle bin** (phase 2 item 7a, [recycle-bin.md](recycle-bin.md)): the owners list and
  preview it; a restore is a write, so 403 `INSTITUTE_READ_ONLY`. The nightly purge skips a
  read-only institute (nothing is deleted in read-only): its items, past their 30 days or not, stay
  in the bin and in its export until the exit's purge.
- **Invitations:** a read-only or deleted institute's pending invitations cannot be accepted or
  declined (409 `INSTITUTE_READ_ONLY`; those routes are user-scoped, so `respondToInvitation`
  checks the institute's status itself) and are not listed, so nobody becomes an owner or staff
  member after access ended. The other user-scoped routes write only the person's own account or
  sessions.
- **Issued papers keep verifying** (the owner's request of 6 Dec 2026, X2a-s answered, P9-H
  changed): `/v/<code>` answers a read-only institute's papers exactly as before, with the usual
  validity rule, so a TC of a student who left stays valid while the school leaves. Once the
  institute is gone (`DELETED`) it answers only that the institute no longer uses Jantrik, with
  its registered name, never "revoked"; after the purge from the hashes it keeps
  (`exit_document_codes`, below and [documents.md](documents.md) → Public verification).
  Tests: `packages/db/test/document-verify.test.ts`, `apps/api/test/documents-verify.e2e-spec.ts`.
- **Edges, known and accepted:**
  - A write that passed the check just before the move commits still lands (it was allowed when
    it started); jobs from then on are refused.
  - An SMS sent between its job's check and the move ends as `CANCELLED`, its cost not recorded
    (the move cancels what it finds unsent).
  - If the sweep is late, a staff member's live access token keeps working until their next
    refresh (at most 15 minutes), which moves the institute and signs them out.
  - A cancel during the drop job's own few seconds (after its check): jobs queued for the
    institute in that moment can still be removed.
  - **The platform still writes into a read-only institute, by design:** modules, limits, the
    owner invitations (sent, re-sent, cancelled) and a requested export are the platform's own
    actions (each audited), not the institute's. An owner invited then can answer only after the
    exit is cancelled (above).
- **Tests:** `packages/db/test/exits.test.ts` (the table, grants, functions, dates, one open exit,
  cancel, CHECKs, the notice), `exits-read-only.test.ts` (the move, sessions, no row deleted, the
  restrictive policies), `apps/api/test/institute-exit.e2e-spec.ts` (X2.1),
  `institute-exit-read-only.e2e-spec.ts` (X2.2, on the test clock: the sweep, sign-in, refresh
  and switch, the owner's reads and refused writes, the export, devices, gateway, SMS, dropped
  jobs (not another institute's, nor after a cancel), every worker, a cancel, a failing move, no
  row deleted).

## Retention of the SMS and audit logs (X3)

The two logs that otherwise grow without end get an end date (decisions X-J and X-K, approved by
the owner on 30 Nov 2026; **the audit periods are still to be confirmed by the lawyer**, #30). The
owner's rule: **nothing is removed before its period ends.**

| Log                                                        | What happens                                                                                                  | When (from the row's own `created_at`) |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| SMS text (`sms_logs.body`)                                 | Replaced by `[text removed after 90 days]`; the row (number, purpose, status, segments, cost, day, key) stays | 90 days                                |
| SMS row                                                    | Deleted (billing and disputes need it until then; Jantrik's invoices keep their totals)                       | 13 months                              |
| Audit entry, money and marks entities                      | Deleted                                                                                                       | 7 years                                |
| Audit entry, every other entity                            | Deleted                                                                                                       | 2 years                                |
| Platform logs (`platform_audit_logs`, `platform_sms_logs`) | Not touched: Jantrik's own records, not the institute's (X3-f)                                                | —                                      |

- **Ages** are the row's `created_at` against the database's own `now()`. A row goes once
  `created_at <= retention_cut(now(), period)`: `now() - period` (90 days, 13 months, 2 and 7
  years; calendar months and years) on the UTC calendar and on the institute's, Asia/Dhaka,
  whichever is earlier. So **a period never ends early, on the institute's calendar or on UTC's**
  (review round 2: on UTC's alone, an SMS made at 01:00 in Dhaka on 1 March, still 28 February in
  UTC, went on 29 March 13 months later, 3 days before its period ended in Dhaka). At a month's
  end a row can go late, never early: up to a day and 6 hours after its period ends in Dhaka (a
  row of 31 January goes on 1 March 13 months later; PostgreSQL ends its period on 28 February),
  and up to 3 days after it ends in UTC. Otherwise the cut-off is exact to the millisecond. Not
  the API's clock: the limits must not move with a caller's. Every institute's timezone is
  Asia/Dhaka today (nothing changes `tenants.timezone`); another zone would need `retention_cut`
  changed.
- **An SMS still waiting to be sent** (`QUEUED`, `HELD_OVER_LIMIT`) keeps its text (it would be sent
  as the marker); the job logs how many. Its row goes at 13 months like any other.
- **Money and marks** (7 years) are, by entity: fees (setup, dues, concessions, payments,
  submissions, reminders), online payments and the gateway, donations and funds, boarding seats and
  meal plan memberships (they make the dues), the bazar ledger's entries, Jantrik's billing of the institute (invoices, plan,
  modules, status), marks and what turns them into results (mark sheets, remarks, full and pass
  marks, components, grading, the exam itself, optional subjects), publishing results and telling
  guardians, promotions (each student's PROMOTE or REPEAT and the exam it was decided by), a staff
  decision on an admission application (its status set by hand, or admitted:
  `admission_decision`; a rejection can free a seat), the admission test's scores and merit list
  and every change to the published list (a move up from the waitlist, positions renumbered:
  `admission_merit_move_up`), Hifz lessons and paras, daily lesson marks, and
  issued documents (marksheets, transfer certificates). **Read back by the app** (7 years too,
  `READ_BY_APP`): the device ID entries (`device_person`, `device_people_batch`), which say who a
  device still holds under an ID nobody holds (review round 2). Everything else is 2 years, an
  admission application's own entries included (its form, its photo, an approval's problem: X3-o).
  [`AUDIT_ENTITIES`](../packages/db/src/exit/retention.ts) lists every entity with its class.
- **A new audited entity must be classified:** `AuditService.record` takes only an `AuditEntity`
  (TypeScript), `audit-entities.spec.ts` checks the direct writes and constants, and
  `log-retention.test.ts` the database functions' own audit writes. The database keeps an entity it
  does not list as two-year for 7 years, so a missing one is kept longer, never shorter. Changing
  the two-year list is a migration (`audit_two_year_entities()`), compared with the constant by
  `log-retention.test.ts`.
- **Not yet listed** (`NOT_YET_LISTED`, 7 years): an entity added without that migration, which
  the database keeps 7 years like any entity it does not list. Build program item 1 added two:
  `department` and `academic_year_settings` (setup, so 2 years once listed). Adding them to the
  two-year list is a change to the database function, left to the owner (QS-12).
  Build program item 2 added `subject_book` (a subject's books, setup) the same way (DL-10); its
  `lesson_evaluation` (the daily lesson marks) is `MONEY_MARKS`, 7 years like every mark.
  Build program item 3 (the books) added `voucher`, `account`, `account_group`, `account_fund`
  and `accounts_settings`, all `MONEY_MARKS` (7 years: books of account, AC-14), and in 3b
  `accounts_posting_map` (where the fees' and donations' money goes), `MONEY_MARKS` too.
  Build program item 4a (payroll) added `payroll_settings`, `payroll_component`,
  `payroll_employee` (account numbers masked to their last 4 in the rows), `payroll_structure`,
  `payroll_run`, `payroll_payslip` and `payroll_payslip_line`, all `MONEY_MARKS` (7 years: pay
  records), and in 4b `payroll_payout`, `payroll_advance` and `payroll_advance_repayment`,
  `MONEY_MARKS` too.
  Build program item 5 added `hifz_settings` (the guardian view, setup) as not yet listed
  (HR-11); its `hifz_tilawat` and `hifz_shabina` (the daily tilawat and remark, the weekly
  shabina) are `MONEY_MARKS`, and a lesson's lokma is audited with its lesson (`hifz_lesson`).
  Build program item 6 (monthly chanda) added `donation_collector`, `donor_pledge`,
  `donation_receipt_book` and `donation_book_leaf`, all `MONEY_MARKS` (a chanda donation's
  months and leaf are in the donation's own audit row).
  Build program item 7 added five as not yet listed (BR-13): `exam_board`, `exam_board_marhala`,
  `board_exam_year`, `board_registration_list` and `board_candidate` (board registration: setup
  and the board's paperwork; the board's fees are information, not money, so not `MONEY_MARKS`).
  Build program item 8 added `bazar_entry` (an entry, its void and its memo photos) as
  `MONEY_MARKS`: it is money spent, kept 7 years like the fee and donation logs.
  Build program item 9 added four as `NOT_YET_LISTED`, like item 7 (RT-12): `class_room`,
  `routine_version`, `routine_bell` (a version's periods) and `routine_week` (a section's week):
  the class routine, setup.
  Build program item 10a added two as `NOT_YET_LISTED` (SL-14): `staff_leave_type` and
  `staff_leave_application` (staff leave: leave may count for pay, so 7 years until the owner
  lists them).
  Build program item 10b added `diary_entry` (a class diary entry, its edits and its withdrawal;
  never its text) as not yet listed (HW-32).
  The device log import (12 Dec 2026) added `device_log_import` (a stored log file: who, which
  device, the counts) as not yet listed (DI-8); its table `device_log_imports` is institute data.
  Phase 2 item 9c added `kiosk_credential` (a tablet paired as a kiosk login, or a login revoked)
  and `kiosk_pairing` (a pairing code made: who, which kiosk, never the code) as not yet listed.
  **Two addresses are personal data:** a login's CREATE entry holds `pairedFrom`, the IP the
  tablet paired from, kept with the audit log (7 years until listed, 2 years once listed); and
  `kiosk_credentials.last_ip`, the tablet's last address, is institute data and **exported** (only
  `token_hash` is not), deleted with the institute.
  Phase 2 item 7a added `recycle_bin_item` (an item restored or purged: its kind, the deleted
  row's id, the label, never a question's text, only its length) as not yet listed (P2-7a.7).
- **The job:** `expire-logs` on the queue `log-retention`, daily at 01:00 Asia/Dhaka
  (`LogRetentionService.sweep`). It lists the institutes through `retention_institutes()` (outside
  any context) and visits each, **read-only ones too** (`allowClosed`: the periods run on during
  the export window), **never a deleted one** (its tombstone: the purge owns its rows, and a run in
  the middle of one would change the counts its certificate records; the list leaves it out, and
  the three functions themselves do nothing in a deleted institute's context, whoever calls them).
  For each, in the institute's own signed context, it calls the database functions in this order,
  each call its own transaction of at most 5 000 rows, again while a call removes a whole batch:
  SMS rows, SMS texts, audit entries. A crash loses nothing: the next run takes up where it
  stopped, and a second run finds nothing to do.
- **Nothing is skipped silently.** After the steps the job counts, with the app's own reads, what
  is still more than an hour past a limit in the institute (the count runs in a later transaction
  than the steps; a row that crossed its limit in between goes the next day): unsent SMS texts kept
  are a warning
  (`Log retention for <id>: <n> SMS older than 90 days not sent yet, their text kept`), anything
  else an error (`Log retention for <id> left <n> rows past their limit`). A failing institute is
  logged by its id and the error's name (never the message: it can hold row values) and stops none
  of the rest. Each run ends with one line, `Log retention: <n> institutes, <n> SMS texts removed,
<n> SMS deleted, <n> audit entries deleted, <n> failures` (deploy.md → Monitoring).
- **The recycle bin's purge** (phase 2 item 7a, P2-7a.5; [recycle-bin.md](recycle-bin.md)): a step
  of this job, run for each listed institute before its logs, and failing or skipped on its own. In
  the institute's own signed context **without** `allowClosed`, so a read-only institute is skipped
  (counted, not logged per institute). Items past `purge_after` and the run's cutoff
  (`recycleBinPurgeCutoff`: never one on the last day the list shows, however late the run), oldest
  first, at most 200 a transaction under their row locks, again while a call takes a whole batch;
  the items not restored give their held files back to the file store first, in one delete (the
  institute's total kept in step; no query per file); one audit entry per item (`recycle_bin_item`
  DELETE, no actor, `purged: true`). A `STUDENT` item (a deactivated student, 20 Dec 2026) holds no
  rows and no files: its purge deletes the item only, never the student, who stays deactivated
  with all their history (`recycle-bin-people.e2e-spec.ts`). The restrictive policy
  `recycle_bin_purge_only` lets no item go earlier, whoever deletes. After it the step counts items still more than an hour past their day:
  an error (`Recycle bin for <id> left <n> items past their 30 days`); a failure is logged by id and
  error name (`Recycle bin purge failed for <id>: <name>`). Its own run line (X3's line above is
  unchanged; deploy.md → Monitoring):
  `Recycle bin purge: <n> institutes, <n> items purged, <n> files deleted, <n> read-only skipped, <n> failures`.
- **Who may delete** (decision X3-a): the limits are fixed inside four `jantrik_auth` definer
  functions that `jantrik_app` runs (`retention_sms_redact`, `retention_sms_delete`,
  `retention_audit_delete`, each for the signed institute only, and `retention_institutes`), so no
  caller can pass a shorter period; restrictive policies hold `jantrik_auth` to the same limits in
  every function it owns. `jantrik_app` still has no DELETE on either log and no UPDATE of the
  audit log, and may now update only the sending columns of an SMS (status, `send_after`,
  `sent_at`, `cost_paisa`, `error`, `updated_at`): never its text or the time it was made, so no
  request can backdate an existing row into an early delete (an INSERT may still give a new row
  any time: only that row is affected). The worker needs no new login or secret:
  [database.md](database.md) → Institute exit X3.
- **Cost:** each step reads only what it removes: `audit_logs (tenant_id, entity, created_at)` for
  the two-year entities, and the partial index `sms_logs_text_kept` (the texts not yet removed),
  so the removed texts between 90 days and 13 months are not read again every day.
- **The app reads a few audit entries back:** a mark sheet's history, a result SMS run's
  recipients (exams and admission), a donation's first entry, and who a device still holds under
  an ID nobody holds (`device_person`, `device_people_batch`: clearing an ID sends nothing to the
  devices, so the `ID_STILL_ON_DEVICE` guard reads them). Each is kept 7 years
  (`audit-entities.spec.ts` lists every file that reads the audit log and fails on a two-year
  entity read), so after 7 years a mark sheet's history shows only its newer changes, and an ID
  cleared over 7 years ago and still on a device is no longer guarded.
- **What the export shows:** an SMS older than 90 days has the marker as its `body`; rows and
  entries past their period are no longer there.
- **Tests:** `packages/db/test/log-retention.test.ts` (each limit to the millisecond: SMS text at
  89, 90 and 91 days, rows at 13 months, audit entries at 2 and 7 years; `retention_cut` with
  fixed times: the month-end and leap-year cases, and four years of times made, never early on
  either calendar; another institute's rows untouched; a second run; batches; the privileges of
  `jantrik_app` (its update columns exactly) and `jantrik_auth` (the restrictive policies to the
  millisecond); the listing, deleted institutes left out; the classification),
  `apps/api/test/log-retention.e2e-spec.ts` (the job: every institute but deleted ones, read-only
  too, batches, the logs, a failing institute, rows left behind, the check's hour),
  `admission-result-sms.e2e-spec.ts` (a move up's entries),
  `apps/api/src/audit/audit-entities.spec.ts`, `apps/api/src/retention/log-retention.service.spec.ts`
  (the check's cut-offs). The tests insert rows already old (their `created_at` set from the
  database's `now()`, on whichever calendar gives the earlier time) rather than moving the clock
  (X3-g).

## Not built here

- X2b: the purge (`DELETED`, the tombstone), shared persons, Redis keys and export files, the
  certificate, the restore guard. The purge will delete by `EXIT_TABLES` class.
  - **A lapsed trial's open first invoice** (self-serve step 5b, SS-5b.13): the purge must also
    skip an institute whose first invoice is still open (`ISSUED`), whatever `delete_after` says,
    since the owner's rule (30 Dec 2026) is "a trial's data is not deleted while its first invoice
    is open": "while open", not "until due + 30". The hold of `delete_after` stays as built.
  - **The recycle bin** (phase 2 item 7a): `recycle_bin_items` is `INSTITUTE` and goes with the
    rest; its restrictive DELETE policy lets a `DELETED` institute's items go at once, before
    their 30 days. A held file (a question's picture) is an ordinary `stored_files` row of the
    institute and goes with the files.
  - **Its required first step, before `issued_documents` is deleted:** `keepExitDocumentCodes`
    ([`packages/db/src/exit/document-codes.ts`](../packages/db/src/exit/document-codes.ts), built
    and tested, called from nowhere yet), run as the purge runs: the owner's login in the
    institute's signed context. It copies each issued paper's code hash and the institute into
    `exit_document_codes` (`ON CONFLICT DO NOTHING`, so a resumed purge or the re-purge after a
    restore runs it again safely) and refuses another context and an institute that is not
    `ARCHIVED` or `DELETED`; it reads the institute's status `FOR SHARE`, so a cancel waits for it.
    **It cannot be skipped silently:** the database refuses to delete a register row whose hash is
    not kept for its own institute (trigger `issued_documents_keep_code_first`, `BEFORE DELETE`,
    restrict_violation naming `keepExitDocumentCodes`; papers are revoked, never deleted, and
    `jantrik_app` has no DELETE, so only the purge meets it). Without the step the public page
    would answer "not found" for every paper of the institute after the purge.
  - **What stays after the purge** (X-H) now also includes those code hashes: `exit_document_codes`
    is `JANTRIK` (kept with the tombstone, never exported); only the SHA-256 of each code and the
    institute, no kind, serial, student or date. The restore guard's "a tombstoned institute still
    has rows" check must not count it (nor `tenants`, `tenant_exits` or, from self-serve step 4b,
    `platform_trial_reminders`): it is kept by design. How
    long the hashes are kept (as long as the tombstone, proposed) and the privacy policy's and
    custody agreement's lists of what stays are open for the owner and the lawyer
    (decisions-pending.md → Issued papers during and after an exit).
- X1.5: the large-institute measurement (above).
