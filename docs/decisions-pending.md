# Decisions pending review (step 7, overnight run)

Each entry: what needed deciding, the default taken (safe and reversible), and how to change it.

**Review (2026-10-20):** each entry is marked _Approved_ (kept as is), _Resolved_ (fixed after the
first review) or _Changed_ (done differently, as described).

1. **_Approved._ CI did not run on pushed feature branches (only `main` and PRs).**
   - Default: Added `feature/**` to the `push` trigger in `.github/workflows/ci.yml`.
   - To change: Remove the line, or open a PR instead.
   - **Changed by the owner (29 Nov 2026):** CI runs on pull requests and on pushes to `main`
     only, one run per branch (a newer push cancels the older; `main` is never cancelled), and a
     PR that changes only Markdown under `docs/` skips Playwright and the backup check. The aim
     is cheap CI once the repository is private; `main` stays fully tested.
2. **_Noted (environment only, no code)._ Disk: C: had ~3 GB free at the start (Docker's data lives there).**
   - Default: Kept going; nothing deleted outside this repo. If Docker stops, the phase is marked blocked here.
   - To change: Free space on C:.
3. **_Approved._ Staff Bangla name: RLS lets the app update only the user's own row, so a new staff member's `name_bn` could not be stored.**
   - Default: `app_find_or_create_user` gets an optional `p_name_bn`, written only when the person is new. An existing person's names are never changed (they may belong to other institutes).
   - To change: Drop the parameter; staff then set their own Bangla name.
4. **_Approved._ Granting OWNER.**
   - Default: Only an OWNER can grant or remove OWNER; ADMINs manage the other roles. Nobody can change their own roles or deactivate themselves.
   - To change: Relax in `StaffService`.
5. **_Approved, and checked after review._ Guardians added at admission/import.**
   - Default: Each gets a login (user + GUARDIAN membership), as the demo seed does, so they can log in with OTP. No SMS is sent.
   - Checked: no API response returns a person's global `users.name` / `name_bn` / `email` to anyone else; guardians, students and staff are shown by their institute's own rows (`guardians`, `students`, `staff_profiles`). The staff-name fallback to `users` was removed, "updated by" no longer reads the user relation, and a login created for a known guardian takes the guardian's stored names (never the phone number). Only the self endpoints (`/auth/me`, login, refresh) show a person their own name. Tests: `apps/api/test/no-global-names.e2e-spec.ts` (raw JSON/CSV of every endpoint with person data, as admin, assigned teacher and the person) and a code scan, `apps/api/src/common/global-names.spec.ts`.
   - To change: Skip membership creation in `GuardianLinker`.
6. **Guardian phone match.** _Changed after review:_ a phone is never linked silently.
   - **Admission form and "add guardian":** when guardians of this institute have the typed phone, the form lists them (their names in this institute and their children with class, from `GET /guardians?phone=`, admins only) and the admin picks one or adds a new guardian. Without a choice the API answers 409 `GUARDIAN_CHOICE_REQUIRED`; a picked guardian must have that phone (422 `GUARDIAN_MISMATCH`) and keeps their stored names. A new guardian on a used phone shares that phone's login.
   - **Import:** with a guardian name, the row links only when the phone **and** the name match (case, spaces and dots ignored); otherwise a new guardian is added (note `GUARDIAN_NEW_SAME_PHONE`). Without a name (coaching lists): exactly one guardian on the phone is linked with a warning note `GUARDIAN_LINKED_BY_PHONE_ONLY`; several give the error `GUARDIAN_NAME_NEEDED`; an unknown phone creates a guardian named "<student>-এর অভিভাবক" / "Guardian of <student>" (note `GUARDIAN_NAME_GENERATED`, rename later). Guardians added by earlier rows of the same file count, so siblings share one. Notes show in the preview, the rows list and a "Notes" column of the report. The run decides again on the database as it is then and refuses the row (`GUARDIAN_CHANGED`) when that differs from what the preview showed. A generated name is only the institute's label: the person's own login name stays neutral ("Guardian").
   - **Known limit:** guardians on one phone share one login (the OTP goes to that phone), so whoever holds it sees all their children; the form says so next to "Add as a new guardian". Separate logins per guardian would need a different sign-in than phone OTP.
7. **_Approved._ Deactivating a student frees their roll (set to NULL) so the number can be given to someone else; the old roll is in the audit log.**
   - Default: As described.
   - To change: Keep the roll and require a new number for newcomers.
8. **_Approved._ Inactive class levels/sections/subjects/shifts/groups.**
   - Default: Hidden from pickers for new admissions, transfers and imports; existing records and attendance keep working.
9. **_Approved._ Import: a row matching an existing student (student_code, then birth registration no.).**
   - Default: Skipped and reported as "already exists"; the existing record is not updated.
   - To change: An "update existing" option later.
10. **_Approved._ Import: formula cells in .xlsx.**
    - Default: The value Excel saved is used; formulas are never evaluated.
    - To change: Reject formula cells instead.
11. **_Approved._ Student code year.**
    - Default: `{YEAR}` = the calendar year the enrolment's academic year starts in.
12. **_Approved._ Default student code prefix before an admin sets one.**
    - Default: Uppercase initials of the tenant slug's words (`shapla-school` → `SS`), falling back to `STU`.
    - To change: Set it in student settings.
13. **_Approved._ Constraint violations that slip past a service's checks (races).**
    - Default: a global filter maps Prisma P2002 → 409 `DUPLICATE` and P2003 → 409 `REFERENCE_CONFLICT` (both were 500s before, in every module). No constraint names are returned.
    - To change: scope `PrismaErrorFilter` to the new controllers only.
14. **_Approved._ Port 3000 is taken on this machine by another project (`hishab-nikash`'s Next dev server).**
    - Default: left it running; local dev checks ran on 3100/4100 and e2e on 3200/4200 with an uncommitted copy of the Playwright config (`apps/web/playwright.alt.config.ts`, listed in `.git/info/exclude`). CI uses the normal config.
15. **Adding staff by phone.** _Resolved after review:_ staff are invited, not linked. The institute only ever sees the name it typed (`staff_profiles`); the response is identical whether the phone exists or not; the person sees "<institute> added you as <role>: accept / decline" after their next login and gets access only on accept (no SMS). Invitations expire after 14 days; admins can cancel a pending one and re-invite. Additions are rate-limited per institute. See `auth.md` (Staff invitations).
16. **Roles cache race.** _Changed after review:_ the roles cache is versioned per member (`tenant:{tid}:user:{uid}:roles:v{n}`). Every role or status change bumps the version after commit, and readers take the version before loading, so a request that loaded the old roles just before the change can only re-cache them under a version nobody reads. A demoted or deactivated person loses the role on their next request, also when they are still an active guardian (before, any demotion, pure staff included, could last up to the 5-minute TTL). Tests: `apps/api/test/roles-cache.e2e-spec.ts`.
17. **_Approved._ Deactivated staff keep their section assignments** (restored on reactivation); they do not count when choosing a section's class teacher.
18. **CI: the end-to-end step failed on GitHub.** _Resolved after review:_ the logs (`gh run view --log-failed`) showed a test race (`layout.spec.ts` typed into the OTP tab while the password panel was still mounted) and a job hitting the 10-minute limit while waiting out OTP cooldowns. Fixed in the tests; e2e now runs as its own CI job (20-minute limit) next to the checks job.
19. **Teachers and student data.** _Resolved after review:_ teachers list every student with the basics; date of birth, birth registration no., addresses, parents' names and guardians (incl. phones) only for OWNER/ADMIN and the teachers of the student's current-year section (`StudentAccess`), in the list, the profile and today's attendance report (absentees' guardian phones). Search by guardian phone is admin-only. Exports (attendance register CSV) carry no such fields; import reports are admin-only.
    - _Step 9 (approved by the owner):_ the ACCOUNTANT may search fee students by a **whole** guardian phone (never part of one) and sees phones masked (`018•••••101`) at the counter, in reports and on transfers; no full phones on ledgers or receipts. OWNER/ADMIN see them in full.
20. **_Approved._ A revoked (DISABLED) GUARDIAN membership is not reactivated** when that person is added as a guardian again; an admin has to restore access deliberately.
21. **_Approved._ Imports go into the current academic year only.**
    - To change: add a year picker to the upload step.
22. **Possible duplicates in an import.** _Changed after review:_ rows with a student ID or birth registration number that is already here are still skipped as "already exists". Other rows are flagged **possible duplicate** when the name (Bangla or English; case, spaces and dots ignored), the class and a guardian phone match an active student of this year, or an earlier row of the same file. They are skipped by default; per row the admin can choose **Import anyway** (`PUT /student-imports/:id/rows/:row/duplicate`, audited, kept in `student_imports.duplicate_overrides`; a new column mapping clears the choices). The preview, the counts, a "Possible duplicates" filter and the report show who the row looks like (the matched student's ID and name stay in the import's results as history). Only rows without errors count as earlier rows; an imported-anyway duplicate takes a seat in its section like any other row.
23. **Import data retention.** _Changed after review:_ raw rows (phones, birth registration numbers) are cleared when an import finishes or fails, after 7 days unfinished, or after a day stuck in a run, by a daily BullMQ job (`expire-imports`, 00:20 Asia/Dhaka, so at most a day after those limits) as well as lazily on upload and listing. Like the held-SMS job it never queries across institutes: uploads record the institute in a Redis sorted set (`imports:raw-tenants`; before the rows are stored, so a Redis outage fails the upload rather than leaving rows unswept, and again after commit), and the job visits only those, one institute per RLS transaction (`TenantJobRunner`), forgetting an institute once none of its imports hold raw rows (and only if it did not upload again meanwhile). The per-row results (row number, status, name, the offending value) are kept as history.
    - To change: also drop names and values from results after N days.

24. **_Approved (step 9)._ Fees: who changes where money goes.** Only the OWNER adds or (de)activates the institute's bKash/Nagad numbers (the bKash merchant credentials too, when the gateway is built); ADMIN sees them.
25. **_Approved (step 9)._ Receipt numbers restart every calendar year** (by the day the payment is recorded, Asia/Dhaka): `2026-000123`.
26. **_Approved (step 9)._ Late fines can be waived** (part or all) by OWNER/ADMIN with a reason; audited and shown on the ledger.
27. **_Approved (step 9)._ Receipt SMS is on by default** (each institute can switch it off).
28. **_Approved (step 9)._ Siblings are confirmed, not automatic:** a shared guardian phone is only a suggestion; the sibling discount applies after an OWNER/ADMIN confirms the family (stored, audited, removable).
29. **Fees: decided in step 9 (open to change).**
    - One receipt per student (no family receipts yet).
    - In a confirmed family the student in the highest class pays full; ties go to the earlier admission.
    - Concessions never stack: a due gets the larger of the manual concession and the sibling discount.
    - Fee SMS texts are fixed Bangla (`receiptSmsText`, `reminderSmsText`); editable templates later.
    - Teachers without ACCOUNTANT get no fee route; a teacher may also hold ACCOUNTANT.
    - The daily closing counts a payment on the day it was recorded and a void on the day it is made, so a closed day never changes.
    - The sender's number of a bKash/Nagad transfer is masked for the accountant (the TrxID and amount suffice to check it).
30. **_Approved (step 9)._ The bKash gateway (tokenized checkout) is a later step:** plan in [backlog.md](backlog.md).

## Deployment readiness (day run 2026-11-13)

Runbook: [deploy.md](deploy.md). Decided without the owner (unattended day run, PR "Deployment
readiness without a provider"); each is reversible.

How the "Deployment requirements (step 11)" below are now covered:

- **1. Platform subdomain:** `deploy/Caddyfile` serves the web app's `/platform` pages only on
  `platform.<domain>` and redirects them away from `app.<domain>`; the platform cookie keeps its
  flags. The `Origin` allowlist in `PlatformAuthGuard` is **not** built (an auth change for the
  owner); meanwhile Caddy refuses `/platform/*` API calls from any other browser origin (D9).
  _Later:_ built in sprint 1's P0, then reworked by plan C (7 Dec 2026): the guard accepts only
  the platform's own host with its own `Origin` or `Sec-Fetch-Site: same-origin`, and Caddy
  serves the platform's API on `platform.` only (D9).
- **2. Redis:** the production compose runs `--appendonly yes --appendfsync everysec
--maxmemory-policy noeviction` with a `--maxmemory` (D10), so noeviction applies, plus a password.
- **3. Roles and deploy order:** `deploy/postgres/create-roles.sh` creates every role before the
  first migration (D7); the compose starts the apps only after the one-shot `migrate` service
  succeeded, and the runbook's upgrade is migrations first, then restart. The optional
  `REVOKE TEMPORARY` hardening is applied in production (D7).
- **4. The device receiver:** its own service (`node dist/ingest-main.js`) with its own variables
  only (it now refuses to start with any of the API's logins or secrets, D4), port 4080 published
  as plain HTTP (IPv4), `INGEST_TRUST_PROXY=false` fixed in the compose file (D18; `true`
  refused), `INGEST_PUBLIC_HOST` from `DEVICE_HOST`; `INGEST_IN_PROCESS=true` is refused in
  production.

D1. **SMS without a gateway.** Every provider refused production, so the API could not start
there at all. New `SMS_PROVIDER=none`: every send fails, is retried and recorded as FAILED;
nothing is sent, kept or printed. **Until a gateway exists no institute user can sign in**
(revised after review): guardians and staff alike need an OTP, as no production path sets a
staff member's password (invitations and first logins go through an OTP; only the demo seed and
the tests set passwords). Only platform admins can sign in. A go-live blocker for the owner; no
password path was built.

- To change: build the gateway provider and set it; `none` can stay for staging servers.

D2. **A separate queue worker.** The BullMQ processors ran only inside the API. `node
dist/worker-main.js` boots the same modules without HTTP; AppModule starts the workers itself
(BullModule `manualRegistration`) unless `QUEUE_WORKERS=false`. Default on, so the API, the tests
and `pnpm dev` behave as before; the production compose runs the API with `false` next to a
`worker` service. The worker refuses `QUEUE_WORKERS=false`. It gets the API's environment (it
runs the API's modules, so the same validation).

- To change: run jobs in the API again (drop the worker service, `QUEUE_WORKERS=true`), or give
  the worker a smaller module and environment later.

D3. **Templates in production.** Institute types, templates and grading schemes came only from
`pnpm db:seed`, which refuses production. `packages/db/dist/cli/seed-templates.js` runs the same
idempotent `seedTemplates` as the owner after every `prisma migrate deploy` (the `migrate`
service). Without it no institute could be registered.

- To change: load them in a migration instead.

D4. **Production environment checks** (deploy.md → Environment checks): with
`NODE_ENV=production` the API, the worker and the receiver refuse development SMS providers,
`TRUST_PROXY`/`INGEST_TRUST_PROXY` `true` or a `/0` range, `INGEST_IN_PROCESS=true`, non-https or
local CORS origins, example or reused secrets, runtime logins as `jantrik_owner` or `postgres`,
`REDIS_URL`/`TRUST_PROXY` left unset, an example or short password inside `REDIS_URL`, and
`DATABASE_MIGRATION_URL`, `POSTGRES_PASSWORD` or any `DB_*_PASSWORD` in their environment (added
after review); the receiver also refuses any of the API's logins or secrets. The API tests and Playwright's API run with `NODE_ENV=test` (and the
web app has no env validation), so nothing was relaxed for them and there is no override flag.

- To change: `apps/api/src/config/production-env.ts` (each rule is a few lines with a test).

D5. **`TRUST_PROXY` must be set in production** (the compose sets `1` for Caddy). Its default
`false` behind a proxy would make every visitor one address for the per-IP rate limits.

- To change: remove it from `API_PRODUCTION_REQUIRED` in `production-env.ts`.

D6. **Example secrets** are recognised by markers (`change-me`, `CHANGE_ME`, `dev-only`,
`test-only`, `ci-only`, `dev_password`, `ci_password`, `placeholder`, `example`), and the three
secrets must differ. The same list in `production-env.ts`, `deploy/compose.sh` and
`create-roles.sh`.

- To change: `isPlaceholderSecret` in `production-env.ts` and the two scripts together.

D7. **The production roles script** is separate from `docker/postgres/init/01-roles.sh`
(unchanged for development and CI) and creates the production database only. Passwords: at
least 24 URL-safe characters, distinct, no example values; existing roles keep their passwords,
but every role's attributes and memberships are checked on each run. The production database
also gets `REVOKE TEMPORARY ON DATABASE ... FROM PUBLIC` (requirement 3's optional hardening;
nothing in the app makes temporary tables) and `timezone UTC`. A non-superuser admin (a managed
Postgres) gets SET-only membership of `jantrik_owner` to create and set up the database.

- To change: `deploy/postgres/create-roles.sh` and `database-setup.sql`.

D8. **Backups and restores run as the superuser.** `jantrik_owner` cannot dump forced-RLS
tables, and only a superuser restores every owner and grant. Restores go into a missing or empty
database only, or replace one with `--drop-existing=<name>` when nothing is connected to it;
extensions are created as the owner first so it keeps owning them. Retention 14 days; the
off-site upload is a documented placeholder (`BACKUP_UPLOAD_CMD`). The restore check runs in CI
on every pull request, on a fresh cluster set up by `create-roles.sh`, with demo data.

- To change: `deploy/backup/*.sh`; the job "Production roles, backup and restore" in `ci.yml`.

D9. **Caddy is the reverse proxy** in the production compose (automatic Let's Encrypt). On
`api.<domain>` it answers 403 to a browser request to `/platform/*` from any origin other than
the platform's: a stopgap for the `PlatformAuthGuard` `Origin` check (owner).

- To change: drop the `@platformFromElsewhere` rule once the guard checks the origin; another
  proxy needs the same routing (deploy.md → HTTPS).
- _Replaced by plan C (7 Dec 2026):_ there is no `api.` site any more. The app's site answers 404
  for `/api/platform*`, and the platform's site passes only `/api/platform/*` to the API
  (docs/plans/plan-c-same-origin.md → C8; deploy.md § 10).

D10. **Redis has a password** (`REDIS_PASSWORD`), though only the compose network reaches it,
and a memory ceiling, `REDIS_MAXMEMORY` (default `512mb`): without one `noeviction` never applies
and Redis grows until the kernel kills it. At the ceiling writes fail loudly.

- To change: drop `--requirepass` and the password in `REDIS_URL`; size `REDIS_MAXMEMORY` to the
  server (about an eighth of its memory to start, leaving room for the AOF rewrite).

D11. **Next.js standalone output only in the image** (`NEXT_OUTPUT=standalone`, set by the
Dockerfile): `next start`, which CI's Playwright run uses, refuses standalone output.

D12. **Images are built on the server** (`deploy/compose.sh build`); CI does not build them (it
would add several minutes to every run). They were built and run locally.

- To change: build them in CI and push to a registry; the compose then pulls `IMAGE_TAG`.

D13. **No health route on the receiver.** Its Docker health check asks for an unknown path and
expects 404 (no database, no log line), so the internet-facing receiver gets no new route. The
worker has no health check (no HTTP); Docker restarts it if it exits.

D14. **The `migrate` image carries the dev tools** (about 950 MB): the Prisma CLI is a
devDependency of `@jantrik/db`, so its deploy includes all of them.

- To change: move `prisma` to `dependencies` (a lockfile change) and deploy with `--prod`.

Added after the review of the PR (2026-11-14):

D15. **`deploy/compose.sh` checks the settings file first** and refuses, for every command, a line
that is not plain `KEY=value`, a value still holding `CHANGE_ME` or `example.com`, a `*_PASSWORD`
under 24 characters, with characters a URL cannot carry, with an example marker or equal to
another, a secret with an example marker, and a key also set in the shell (compose prefers the
shell). So the superuser's password is checked before Postgres's first start sets it.
`create-roles.sh` checks `POSTGRES_PASSWORD` (when given) and the roles' again. Second review
round: the parsing follows compose's (`export`, quotes, inline comments).

- To change: the loop at the top of `deploy/compose.sh`.

D16. **The Postgres health check is a query** over TCP, without a password (127.0.0.1 is trusted
inside the image): the roles exist and `database-setup.sql` ran (schema owner, no USAGE or
TEMPORARY for PUBLIC, the UTC setting). A first start that failed half-way stays unhealthy and the
apps never start against it. The runbook's recovery is a new volume (or rerunning the script and
setting the superuser's password by hand).

D17. **Backups belong to the deploy user and live outside the checkout:** the `backup` service
runs as `BACKUP_UID:BACKUP_GID` (default 1000:1000) and writes to `BACKUP_HOST_DIR` (default
`/srv/jantrik-backups`), so the deploy user's cron jobs can copy the private (600) files away and
a `git clean` cannot delete them.

- To change: the `backup` service's `user` and volume; or run the cron jobs as root.

D18. **`INGEST_TRUST_PROXY` is fixed to `false`** in the compose file and gone from the
settings file: nothing proxies port 4080, and a hop count with direct devices trusts the
client-written `X-Forwarded-For` as much as `true` does.

- To change: only behind a proxy you run in front of port 4080, in
  `deploy/docker-compose.override.yml`.

D19. **IPv4 only for now:** no AAAA records (never for `device.`). The compose network has no
IPv6, so Docker would show every IPv6 visitor to the API as one address (one rate-limit bucket);
port 4080 is published on IPv4 only.

- To change: an IPv6 compose network (checked end to end), then AAAA records for `app.`,
  `platform.` and `api.`.

Recorded for the owner, not built:

- **A Redis user for the receiver** limited to its own keys (Redis ACL). _Built in sprint 1, P0_
  (`jantrik_ingest`, deploy.md → Redis users).
- **A start-up check that fails when the app's database login is a superuser or BYPASSRLS** (and
  the same for the platform and receiver logins). _Built in sprint 1, P0_ (database.md →
  Database roles).
- **CI coverage** of the compose Postgres's first start (initdb), the non-superuser branch of
  `create-roles.sh`, `deploy/compose.sh`'s settings check and the image builds (each checked by
  hand for this PR). The CI restore job makes fresh random passwords each run.

## Exams and results (step 10)

Rules: [exams.md](exams.md). Owner decisions of 2026-10-23: browser print / Save as PDF; an
elective pool with a choice per student for the 4th subject; 1st/2nd papers as one subject with
paper parts and a PER_COMPONENT or COMBINED pass rule (COMBINED by default for BAN and ENG in
classes 9–10); a teacher may fix and resubmit until the sheet is locked; GPA rounding TRUNCATE by
default (#38).

31. **Results are a snapshot taken at publish** (`exam_results`). Guardians, report cards and SMS read it, so merit places never shift silently. A correction or remark after publishing shows "changed since publish" (computed, not stored) until the admin republishes, which bumps the version. Before publishing the tabulation is live and marked "preview".
    - To change: read live results everywhere (places would move under guardians' eyes).
32. **Merit order is per exam**, prefilled from the last exam with the same result mode. Default: passed first, then GPA (GPA exams) or total marks, then total marks, then the lower roll. Students tied on every key share the place (1, 2, 2, 4). Failed students are ranked after the passed ones (or left unranked). Total marks include the 4th subject.
    - To change: the exam's `merit_order` and `failed_ranking`.
33. **No implicit 4th subject.** A pool subject without a recorded choice is not taken; the choices screen has "set for the whole section" and the publish check warns. The NCTB 9–10 template also puts **BIO** in the Science pool next to HMATH (new institutes; the demo picks it up on reseed).
    - To change: treat a missing choice as "takes every pool subject as compulsory".
34. **Absent is per part.** The row's Ab sets every part; absent counts 0 and fails the subject; all parts absent shows "absent". Blank means not entered, and a sheet with blanks cannot be submitted. There is no "exempt" marker yet ([backlog.md](backlog.md)).
35. **Class teachers enter marks only for subjects they are assigned to.** Every teacher of a section may print its tabulation and report cards; only the class teacher (or the office) writes remarks. The web shows the results screens to OWNER/ADMIN in this release (teachers reach them by link).
    - To change: `section_subject_teachers` per subject, or a teacher results view ([backlog.md](backlog.md)).
36. **Result SMS is manual and skipped over the cap, not held**, so a skipped student can be sent another day (a held message's dedupe key could never be resent). A failed result SMS counts as sent for that version; resending needs a republish.
37. **Decision #19 for exams:** mark sheets carry id, roll, name and student ID only; subject-only teachers get no tabulation or report cards; the CSV carries no phones or parents; report cards show parents' names only to those who may see them (and to the guardian of their own child); staff names come from the institute's staff rows.
38. **To verify with a real board/school marksheet** (all data, editable per institute):
    - **GPA rounding: TRUNCATE** (4.958 shows 4.95; never more than was earned). The alternative is ROUND_HALF_UP (4.96). Below 5 never shows as 5.00 either way (grade points are multiples of 0.5, so a GPA under 5 is at most 4.9…; tested).
    - **Percentage to grade:** compared exactly (79.5 % is A under NONE). The scheme's `rounding_mode` can round half up or ceil to whole percent instead.
    - **Pass marks** are prefilled as round-half-up(33 % × full): 70 → 23, 30 → 10, 25 → 8, 50 → 17, 100 → 33, and compared with the raw marks (22.5 of 70 against 23 fails).
    - **Combined pass marks (COMBINED rule):** Bangla 9–10 CQ 46 of 140 and MCQ 20 of 60; English 9–10 WRITTEN 66 of 200. Each part's own pass mark is not used under COMBINED.
    - **Absence under COMBINED:** absent in any part (one paper's MCQ, say) fails the subject, even if the combined sum would pass.
    - **Component defaults** (the NCTB template):

      | Classes | Subjects                      | Parts (pass mark)                        |
      | ------- | ----------------------------- | ---------------------------------------- |
      | 9–10    | BAN (COMBINED: CQ 46, MCQ 20) | P1_CQ 70, P1_MCQ 30, P2_CQ 70, P2_MCQ 30 |
      | 9–10    | ENG (COMBINED: WRITTEN 66)    | P1 100, P2 100 (both WRITTEN)            |
      | 9–10    | ICT                           | MCQ 25 (8), PRACTICAL 25 (8)             |
      | 9–10    | PHY, CHEM, BIO, HMATH         | CQ 50 (17), MCQ 25 (8), PRACTICAL 25 (8) |
      | 9–10    | the rest                      | CQ 70 (23), MCQ 30 (10)                  |
      | 6–8     | ENG                           | WRITTEN 100 (33)                         |
      | 6–8     | the rest                      | CQ 70 (23), MCQ 30 (10)                  |

    - To change: Exams → Setup → Grading (rules and rounding) and Subject marks (parts, pass rule, combined marks); the template in `packages/db/src/reference-data/templates.ts` for new institutes.

## Performance (step 12, day run of 2026-11-13)

Decided while the owner was away (each one in PR #9, which is not merged):

- **P1. Where the measurements ran.** Prisma refuses `migrate reset` from an AI agent without the
  owner's consent, so `jantrik_e2e` was not reset. The measurements use a new scratch database,
  `jantrik_perf` (created, `migrate deploy`, seeded with the e2e day 2026-10-21), and Redis DB 3;
  the three tasks' tests used new scratch databases `jantrik_t1_test`, `jantrik_t2_test`,
  `jantrik_t3_test` (Redis DBs 11-13). The owner's `jantrik` and `jantrik_test` were not touched.
  - To change: drop them when done (`DROP DATABASE jantrik_perf;` and the three `_test` ones, as
    the `postgres` user).
- **P2. The Bangla faces carry only their Bangla subset** (owner decision of 2026-11-14: drop the
  Latin faces of Noto Sans Bengali and Anek Bangla). Next/font/google emitted every Google subset,
  so Latin text on Bangla pages was drawn by Noto's and Anek's Latin faces (26 + 19 KB), not by
  Plus Jakarta Sans as design.md says. The two faces are now Google's own Bengali subset files in
  `apps/web/src/fonts` (next/font/local, with their OFL licences), and Latin letters, ASCII digits
  and punctuation on a Bangla page render in Jakarta (a visible change). Their unicode-range is
  Google's Bengali range plus the space and no-break space (both in the files), so Bangla word
  spacing and Noto's line metrics stay as they were.
  - Measured on the Bangla login page (cold): 4 font files, 210 KB → 3 files, 192 KB, because
    Jakarta's Latin face (27 KB) now loads instead. A page that never fetched Anek's Latin face
    comes out about even (Jakarta's 27 KB for Noto's 26 KB), so the saving is at the low end of
    the 18-45 KB estimated; the gain is mainly that Latin text renders as design.md describes.
  - To change: back to `next/font/google` for both faces (one commit in PR #9).
- **P3. The command palette loads on first use** (on the shortcut, or when a pointer, finger or
  focus reaches its button). On a slow network the very first Ctrl/⌘ K can take a moment.
  - To change: load it after the page is interactive instead (`requestIdleCallback`).
- **P4. `@jantrik/shared` is split so the browser never loads zod:** `*-schema.ts` hold the
  schemas, `*-values.ts` and the rules modules hold what the web uses; the package is marked
  `sideEffects: false`. The API imports from the barrel as before. A web test fails when a value
  the web imports reaches zod (the platform area may).
- **P5. Translations per route:** `apps/web/src/i18n/route-messages.ts` lists what each area
  sends; a test fails when a page's client code asks for a namespace its route does not send.
  `nav.students` duplicates `students.title` so the shell needs no `students` namespace.
- **P6. The size budget** is this build's first-load JavaScript + 5 % for the budget pages and
  the login, and the largest other route + 5 % for every other route; CI fails above it.
  - To change: `apps/web/perf/budget.json` (`node perf/check-budget.mjs --update` after a
    deliberate change).
- **P7. The "start the session refresh earlier" idea is not built:** the plan is in
  [plans/step-12-auth.md](plans/step-12-auth.md), with the CORS preflight cache and the
  same-origin API as related options. Of these the owner approved part B on 2026-11-14: the API
  lets browsers cache its CORS preflight answers for 2 h (`maxAge: 7200` in
  `apps/api/src/app.setup.ts`, with a test). Parts A and C are still open. No other auth, CORS or
  database change is in PR #9.

### The boot refresh (part A of the plan, 2026-11-14)

The owner approved part A with the early `/me/context`, on conditions (plan → Status). Decided
while building it (`perf/step-12-boot-refresh`):

- **B1. Where it runs:** only the `(app)` layout renders the script, so only a full load of an
  institute app page. Not `/select-institute`: it is signed in but has no institute yet, and it
  lives in the `(auth)` group.
  - To change: render `BootRefreshScript` in another layout.
- **B2. The switch:** `JANTRIK_BOOT_REFRESH` on the web server, read per request (`off`, `false`,
  `0` or `no` turn it off; anything else, or unset, is on). The production compose passes it to
  the web container; `deploy/compose.sh up -d web` applies a change with no rebuild.
  - To change: `bootRefreshEnabled` in `apps/web/src/lib/auth/boot-refresh.ts`.
- **B3. Who wins at the hand-over:** anything the script hears after sending its refresh beats
  that refresh's result, which is then neither used nor broadcast: a logout (it probably revoked
  the session), or another tab's login or institute switch (refreshes take the lock, so a
  session heard then is one of those). Anything `AuthClient`'s own channel heard before it took
  the result over beats the result, and a session that reaches `AuthClient` before its restore
  drops the hand-over. In the plan's words "the boot result is checked against a logout
  broadcast"; the other rules keep a tab that was still loading in step with the others (the
  review found an institute switch heard mid-refresh sent the switching tab back). A client
  React builds and then throws away can take the hand-over the same way; the kept client then
  refreshes the usual way (safe, only slower).
- **B7. HTTP failures are reported like AuthClient's own:** a 429 or 5xx from the boot refresh
  shows "unreachable" and retries with backoff (no second request at once, so a 429's wait or an
  overloaded API is respected). A network error, seconds old by the time `AuthClient` looks and
  no load on the API, or a failure of the script itself (an unreadable answer) makes
  `AuthClient` refresh at once.
- **B8. Not done: `keepalive` on the refresh.** A refresh aborted after the API rotated the token
  but before the cookie arrived (the tab closed mid-load) leaves the old token in the browser;
  presented again after 30 s it revokes the session. That was already true of `AuthClient`'s
  refresh; the boot refresh runs in the first second of a load, when people abandon more often.
  `fetch(…, { keepalive: true })` would let the browser finish it, but keepalive with a CORS
  preflight is not dependable on every browser the app targets, so it is in backlog.md →
  Performance for a check on real phones first.
- **B9. The hand-over global (`window.__jantrikBoot`) is a plain property.** Replacing it needs
  script in the page, which could already broadcast a session on the BroadcastChannel or call
  `/auth/refresh` itself; a frozen property would also stop the tests from running the script
  more than once.
- **B4. The early `/me/context` is used only for the exact session it was fetched with** (same
  access token) **and the page's institute;** otherwise the shell fetches it as before. A tab
  that was still loading during an institute switch therefore opens on the new institute, with
  its own context.
- **B5. No script element on client-side renders:** after a login the app layout renders in the
  browser, where React never runs a script it creates (and development reports one as an
  error), so `BootRefreshScript` renders it only in the server HTML and during hydration.
- **B6. It starts after the CSS:** an inline script waits for the stylesheets in `<head>`
  (24 KB), so the refresh starts once they arrive, still well before the JavaScript.

## Devices and staff attendance (step 11)

Rules: [devices.md](devices.md). Owner decisions of 2026-10-24, approved as recommended:

| #   | Question                             | Decision                                                                                                                                                                                                      |
| --- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Which module?                        | ATTENDANCE. A separate billable DEVICES module can be split out later ([backlog.md](backlog.md)).                                                                                                             |
| Q2  | When do punches become the register? | At the cutoff, in one go. Before it the today page and the take screen show arrivals live; the register stays "not taken".                                                                                    |
| Q3  | Should the cutoff ever hold back?    | Yes: no device seen in the last 15 minutes, or more than half the section without a punch. An admin then closes it from the device after a confirm, or the teacher takes it (#42 and #43 add two more cases). |
| Q4  | Coaching centres (PER_SESSION)?      | No automatic marking. Punches, the live feed, arrival times, entry and exit SMS and staff attendance work; registers stay manual.                                                                             |
| Q5  | Which name goes onto the device?     | The English name, printable ASCII, at most 24 characters; the student code when there is none (devices cannot draw Bangla).                                                                                   |
| Q6  | The receiver: own process and role?  | Yes: its own Nest app, port and database login (`jantrik_ingest_app`, four `ingest_*` functions only); inside `pnpm dev`, its own process in production.                                                      |

Additions (owner, the same day):

1. **Spoofing defence:** punches from a new address (`NEW_IP`), outside the institute's hours
   (`OUTSIDE_HOURS`) or over the per-minute cap (`BURST`, held until accepted) are flagged and
   reviewed in the live feed (looks right, accept, reject); everything else counts unless
   rejected, and a flagged punch sends no entry or exit SMS.
2. **Device IDs unique across students and staff, in the database:** one unique index on
   `(tenant_id, device_user_id)` for both.
3. **Raw punch retention:** `punch_retention_days` (default 730, 30–3650), a daily job, and a
   database floor that never lets the app delete a punch from the last 30 days.

Decided during the build (open to change):

39. **Manual wins.** The device never changes a record or a staff day a person set (MANUAL). A teacher's change makes only the records they changed MANUAL; the others stay DEVICE. A student enrolled after the device wrote the register gets a MANUAL record from the teacher's submit.
    - To change: let the device overwrite (not advised: the next punch would undo a teacher's correction).
40. **A punch after the cutoff** (today only, with auto-mark on) turns a still-DEVICE ABSENT into LATE. A pending absent SMS is cancelled; one already sent cannot be taken back (the entry SMS follows it). With auto-mark off, punches never change a register, not even one written by close from device (#44).
    - To change: `PunchProcessingService.applyDay` (when a punch or a review rebuilds a student's day: DAILY, auto-mark on, today) and `DeviceAttendanceService.recomputeStudentDay` (what it changes, e.g. leave registers alone after the cutoff).
41. **LATE is strictly after start + grace** (grace 10: 08:10:00 is PRESENT, 08:10:01 LATE). A section without a shift uses "school starts at" (08:00). The cutoff is per shift: start + 60 minutes.
    - To change: the attendance settings (grace 0–120, cutoff 15–300, "school starts at").
42. **A third reason to hold back, `NOT_ON_DEVICE`:** a section is not closed while an active student cannot punch (no ID, or no add for their ID confirmed on an active device). Otherwise a student without an ID would be marked absent, with an SMS, every day. Inactive students still enrolled never hold a section back (#45).
    - To change: `closeDecision` in `packages/shared/src/devices.ts`. Cost now: more held-back sections until everyone's ID is on a device.
43. **The device closes a register by itself only within an hour of the cutoff.** After that the today page shows `AUTO_CLOSE_ENDED` and it waits for a person, so no absent SMS arrives as a surprise at noon.
    - To change: `AUTO_CLOSE_WINDOW_MIN` in `devices.ts`.
44. **Close from device** is OWNER/ADMIN, after a confirm with the counts, the students not on a device (marked absent too) and the SMS rule. It skips the safety checks and the hour, never the cutoff; DAILY mode is required, auto-mark is not.
    - To change: `DeviceRegistersService.closeFromDevice`.
45. **The device counts only ACTIVE students** (only they are sent to the devices): a section's arrivals, the "more than half missing" check, `NOT_ON_DEVICE` and the today page's counts leave out inactive students still enrolled, and their punches give them no arrival. They are still written on a device register, ABSENT; the take screen suggests nothing for them (they start as by hand). Absent SMS go only to ACTIVE students on every path, a teacher's submit too (revised in the final fixes; it used to send them for everyone on a teacher's register). A section with no active student gets no device view and no register from the device.
    - To change: `DeviceArrivalsService.sectionDays` (who counts), `AbsentSmsService.queue` (who gets the SMS) and `AttendanceService.sheet` (the suggestion).
46. **Entry and exit SMS:** off by default; at most one per student per day and direction; working days only; only for punches received within 10 minutes; none for a punch flagged `NEW_IP`, `OUTSIDE_HOURS`, `STALE`, `CLOCK_FUTURE` or `BURST` (an accepted burst punch counts, but sends none); skipped, never held, once the day's SMS reach **90 % of the cap**; fixed Bangla text.
    - To change: `sendsSms` and `REALTIME_WINDOW_MS` in `devices.ts`, `MOVEMENT_SMS_CAP_SHARE` in `punch-processing.service.ts`. Editable texts: [backlog.md](backlog.md).
47. **In and out on a BOTH device** follow the state code it sends (0, 3, 4, 9 → IN; 1, 2, 5, 8 → OUT; anything else IN); the setup guide asks for the automatic state by time. A student's arrival is the first IN, the exit the first OUT after it.
    - To change: `punchDirection`; check on the real device ([devices.md](devices.md) → Verify).
48. **Staff days:** direction ignored; the first punch is the in, the last the out if it is at least 30 minutes later; late after office start + grace, early before office end − grace (counted from the start and to the end); each day keeps the office hours it was judged by. A manual entry keeps typed times as typed (no 30-minute rule); an out before the in is refused.
    - To change: `staffDay` in `staff-attendance.ts`; the hours and graces in the settings.
49. **Who counts as staff:** everyone with an active staff role except people whose only role is OWNER, with a per-person switch (active staff only). Untracked people show nothing, not absent. A day without a row is computed as absent on past working days since the person's staff profile was made.
    - To change: `staffAttendanceTracked`, `staffDayState`.
50. **Device IDs:** digits only, 3 to 9, no leading zero; one per person on every device. Defaults: a student's code digits; staff from 9001 in the order added, skipping every number a current student's code gives. Taken or clashing defaults are reported, never guessed. Punches are matched by the ID a person has now, so after a change, punches under the old ID count for nobody.
    - To change: `staff_device_id_start` in the settings; `defaultStudentDeviceId`, `nextStaffDeviceId`.
51. **Any student who exists, inactive too, may be given an ID** (one at a time or by CSV), so IDs can be prepared ahead. Lists, defaults and the export cover this year's active students and active staff.
    - To change: limit `DevicePeopleService.set` and the import lookup to active students.
52. **Nobody is removed from a device automatically** (it deletes their fingerprints). "IDs still on the devices" lists people no longer active and IDs taken from someone; "Remove from devices" is explicit, refuses active people, and also takes IDs nobody holds (e.g. enrolled on the device outside Jantrik).
    - To change: `DevicePeopleService.removeFromDevices`.
53. **An ID still on a device goes to nobody else** (`ID_STILL_ON_DEVICE`, also in defaults and the CSV) until every active device that had it confirms removing it; otherwise the old person's finger would punch as the new holder. Giving it back to the same person is fine.
    - To change: `DevicePeopleRoster.onDevice` (not advised).
54. **Serial numbers:** active in one institute only; a taken one answers "can't be added; contact Jantrik" without saying where; devices are switched off, never deleted; a device that has connected keeps its serial number.
    - To change: `DevicesService`.
55. **Unknown or refused serial numbers** get 403 and nothing in the database; one log line per serial per 10 minutes, and the latest 500 in the Redis list `ingest:refused` for support.
    - To change: `IngestService.recordRefusal`. A platform screen is in the backlog.
56. **Punch age:** a punch dated before the device's registration day is not stored; one more than 7 days old is stored as `STALE` and only shown. Staff days are rebuilt for punches up to 7 days old, student registers only today.
    - To change: `interpretPunch` (`staleDays`) and `STAFF_DAYS_BACK` in `punch-processing.service.ts`.
57. **A device's first address is trusted automatically only within 24 hours of its registration** (revised during the build; the plan trusted the first address ever). The first contact within 24 hours of `created_at`, while no address is trusted, trusts its address; any other first address waits for an admin (alert, setup guide). Every trusted address is listed (automatically, or by whom) with "revoke".
    - To change: the window in `ingest_find_device_at` (a migration). Cost now: a device installed more than a day after it was registered needs one admin click before commands and entry SMS flow.
58. **Commands and their results go only through a trusted address**, enforced in the database, so a sniffed serial number can neither read the names in a device's commands nor fake its answers. After an ISP changes the school's address, commands and entry SMS wait until an admin trusts the new one.
    - To change: `ingest_take_commands` and `ingest_command_results` (not advised).
59. **At most 50 untrusted addresses per device; a new one evicts the least recently seen one**, so the school's real new address can always be recorded. Known limit: a sustained flood of 50 or more new addresses per poll interval (30 s) keeps it out; the escape is to switch the device off and register its serial number again, then check the address list and revoke anything that isn't the institute's (the new row trusts its first caller within 24 hours, which during a flood could be the attacker). Protecting rows from eviction was rejected: an attacker could pin all 50.
    - To change: `ingest_find_device_at` (a migration).
60. **Receiver limits:** 1200 requests a minute per address (IPv6 by its /64); 300 per serial number and address, so others cannot use up the device's share; one budget of 1200 per serial number for all the addresses it does not trust, charged only to them (a trusted device is never starved) and checked before any database call (an address Redis remembers as trusted, for 7 days, skips that check; a revoke does not clear that mark, so a revoked address may skip it for up to 7 days, but is still charged after the database answers, refused once the untrusted budget is spent, and gets no commands); 30 refused serials per 10 minutes per address.
    - To change: the `INGEST_*` variables (`.env.example`).
61. **The per-minute cap:** 60 punches per device per minute (setting, 10–240). Over it punches are held (`BURST`) until an admin accepts them; beyond 5 times it they are dropped and counted (a flood alert). A punch sent again is a duplicate and does not count against the cap.
    - To change: the setting; the factor 5 in `ingest_store_punches` (a migration).
62. **Reviews look back 7 days:** the flagged feed and the new-address and held-punch alerts cover punches received in the last 7 days (older ones stay in the normal feed). The 5-second feed poll asks from 60 s before its newest row, so punches committed out of order are not missed.
    - To change: `REVIEW_WINDOW_MS` in `devices.constants.ts`.
63. **Batches:** punches are processed 100 per transaction (500 passed the 15 s job limit on the slowest kind), and the cutoff writes one section per transaction, so one failing section never stops the others.
    - To change: `PUNCH_BATCH` in `devices.processor.ts`.
64. **A lock wait over 5 s answers 409 `BUSY`** with `Retry-After: 2` (review, trust, manual staff day, close from device): nothing was changed, and the screen says "the system is busy right now, try again". Only a lock timeout (Postgres 55P03) does: a transaction past its own time limit stays a logged 500.
    - To change: `lockPunches` (`lock_timeout`) and `PrismaErrorFilter`.
65. **Retention details:** the 30-day database floor uses the database's date, so it can be a day behind the institute's. Commands: FAILED, CANCELLED and superseded DONE rows go 90 days after the latest of their `updated_at`, `sent_at` and `done_at`; each ID's latest DONE per device and waiting commands stay however old; an old FAILED add that was the latest goes too (the person's sync state then shows "not sent").
    - To change: `COMMAND_RETENTION_DAYS` in `device-retention.service.ts`.
66. **The take screen settles a conflict silently when nothing differs** (e.g. a draft started from the device's suggestion, then the device wrote the same register at the cutoff).
    - To change: `RegisterController` in `apps/web/src/lib/attendance/register-controller.ts`.
67. **The today report** says `CLOSED` whenever the day has a register (a teacher's too) and `BEFORE_CUTOFF` until the minute job writes it; it shows no device view on off days or for sections without students.
68. **Staff punches in the live feed say "staff"**, without their roles (the feed has none). Roles in the feed: [backlog.md](backlog.md).

## Deployment requirements (step 11)

Recorded during step 8; to be done when the production setup is built.

1. **Platform UI on its own subdomain** (e.g. `platform.<domain>`), separate from the institute app.
   - Why: today `/platform` shares an origin, and the CORS allowlist, with the institute app. The
     platform session cookie is httpOnly, so an XSS bug in the institute app could not steal it,
     but it could still use it from the victim's browser. A separate origin, plus an `Origin`
     allowlist check in `PlatformAuthGuard`, removes that path.
   - Also: the platform cookie keeps `Path=/platform`, `SameSite=Strict`, `Secure`.
   - _Done, then plan C (7 Dec 2026):_ the platform's API is on its own origin
     (`https://platform.<domain>/api`); its cookie is host-only there with `Path=/api/platform`,
     `SameSite=Strict`, `Secure`; the guard accepts only that host and origin.
2. **Redis: `maxmemory-policy noeviction` and persistence (AOF, `appendfsync everysec` or
   stricter).**
   - Why: Redis holds state that must not silently disappear. The roles-cache versions (an evicted
     or lost version could re-serve stale roles), revoked sessions, rate-limit counters, OTP
     codes, platform login challenges, the held-SMS and raw-import sets, and the BullMQ queues.
     Eviction or a restart without persistence weakens these.
   - Local `docker-compose.yml` already runs Redis with `--appendonly yes` and the default
     `noeviction`.
3. **Database roles:** create `jantrik_auth`, `jantrik_search`, `jantrik_platform` and
   `jantrik_platform_app` as in `docker/postgres/init/01-roles.sh`, with strong passwords, and set
   `DATABASE_PLATFORM_URL` and `PLATFORM_TOTP_KEY` for the API.
   - The roles must exist **before** the first `prisma migrate deploy`: migrations grant to them,
     and migration `20261021020000` fails without `jantrik_platform_app`.
   - Deploy order: migrations first, then restart the API. A platform function's signature can
     change between versions (e.g. `platform_list_institutes` in part 3), so an old API instance
     still running after the migration gets errors on that screen until it restarts.
   - Optional hardening: `REVOKE TEMPORARY ON DATABASE <db> FROM PUBLIC`. The definer functions
     already ignore temporary tables (`pg_temp` last), but the app's own raw SQL (e.g. the
     per-request tenant check) does not name its schema; a temporary table created through an SQL
     injection would live on that pooled connection. Not done locally: the DB tests create
     temporary tables on purpose.
4. **The device receiver** (step 11, [devices.md](devices.md)):
   - **Its own process** next to the API: `node apps/api/dist/ingest-main.js` (from `pnpm build`).
     Set `INGEST_IN_PROCESS=false` for the API (it is off by default when `NODE_ENV=production`,
     so the API alone never listens for devices).
   - **Only its own variables** (`apps/api/src/config/ingest-env.ts`): `NODE_ENV=production`,
     `DATABASE_INGEST_URL` (required), `REDIS_URL`, `QUEUE_PREFIX`, `INGEST_PORT`,
     `INGEST_TRUST_PROXY` and the limits below. **Never** give it `DATABASE_URL`,
     `DATABASE_PLATFORM_URL`, `JWT_ACCESS_SECRET`, `OTP_PEPPER` or `PLATFORM_TOTP_KEY`, and no
     `.env` holding them where it starts (it reads `../../.env` from its working directory). It is
     the one internet-facing parser without a login: code run in it must find no login that can
     choose an institute (`jantrik_app` can) and no key that signs sessions.
   - **Its port** (`INGEST_PORT`, 4080) must be reachable from schools over **plain HTTP**: open it
     in the firewall. Devices that support HTTPS can go through a TLS proxy in front of it
     (optional). Set `INGEST_PUBLIC_HOST` and `INGEST_PUBLIC_PORT` **for the API** to what
     devices dial (the setup guide shows them): a fixed IP address or a domain name. The API
     refuses to start in production without `INGEST_PUBLIC_HOST`, or with localhost or 0.0.0.0.
   - **Database:** create `jantrik_ingest` (NOLOGIN) and `jantrik_ingest_app` (LOGIN, a strong
     `DB_INGEST_PASSWORD`) as in `docker/postgres/init/01-roles.sh`, **before the first
     `prisma migrate deploy`** (the migrations grant to them), and give the receiver
     `DATABASE_INGEST_URL`. It refuses to start if that login can read a table.
   - **`INGEST_TRUST_PROXY`:** `false` when devices connect directly. Behind a proxy or load
     balancer: a hop count (`1`) or the proxy's address, **never `true`** unless the proxy
     overwrites `X-Forwarded-For`. With `true`, Express believes the left-most
     `X-Forwarded-For`, which any client writes: an attacker could claim a school's trusted address
     (and receive its commands, with names) or slip past every per-address limit.
   - **Redis:** the same Redis and `QUEUE_PREFIX` as the API (the `devices` queue, the limits,
     `ingest:refused`); item 2 applies.
   - **Deploy order** as in item 3: migrations first, then restart the API and the receiver.
   - **New variables** (`.env.example`): `DB_INGEST_PASSWORD` (the init script). The API:
     `INGEST_IN_PROCESS`, `INGEST_PUBLIC_HOST`, `INGEST_PUBLIC_PORT`. The receiver:
     `DATABASE_INGEST_URL`, `INGEST_PORT`, `INGEST_TRUST_PROXY`, and the limits
     `INGEST_PER_IP_PER_MIN`, `INGEST_PER_DEVICE_PER_MIN`, `INGEST_PER_DEVICE_ALL_PER_MIN`,
     `INGEST_REFUSED_PER_IP_PER_10MIN`, `INGEST_MAX_ATTLOG_BYTES`, `INGEST_MAX_DRAIN_BYTES`.

## Backlog fixes (day run 2026-11-13)

Taken without the owner during the unattended backlog run (branch `chore/backlog-fixes`, PR #7).
Each is a small default; how to change it is given.

69. **The receiver's start-up check gives each attempt 10 s** (`StartupCheckTimeout`, then retried like any other failure). The check answers in milliseconds on a working database; with the existing waits (about 3 minutes) a database that never answers fails the start within about 6 minutes.
    - To change: `checkTimeoutMs` in `apps/api/src/ingest/ingest-prisma.service.ts`.
70. **The fees setup's switch-off confirm for a bKash/Nagad number reads "নম্বর বন্ধ করুন" / "Turn off number"** (the menu item stays "বন্ধ করুন" / "Turn off"). English was not ambiguous ("Close" vs "Turn off") but follows the Bangla, so both say what is switched off.
    - To change: `numbers.deactivateConfirm` in `apps/web/messages/fees/setup.{bn,en}.json`.
71. **`wallClockToUtc` refuses a date or time that does not exist** (2026-02-30, 24:00:00) with its usual "Not a wall-clock time" error, rather than moving it to another day. Every caller already passes real times; the simulator CLI now refuses `--from 25:00` instead of using 01:00 the next day.
    - To change: the check in `packages/shared/src/dates.ts`.
72. **The entry and exit SMS cut a long name by grapheme cluster** (`Intl.Segmenter`, code points where it is missing) and drop a trailing hasant, zero-width joiner or space. Only names too long for two segments are cut.
    - To change: `nameLetters` / `cutName` in `packages/shared/src/devices.ts`.
73. **A devicecmd body from an address the device does not trust is cut at 64 KB by closing the connection** (as every drain past its limit is), not answered 413: nothing is answered to an untrusted address's command results anyway.
    - To change: `commandResults` in `apps/api/src/ingest/ingest.controller.ts`.
74. **The device hardening migration (`20261113000000_devices_hardening`)**: the reviewer CHECK goes one way only (`reviewed_by_id` needs a `review`; a review without a reviewer stays allowed, as today: requiring one would be a new rule); the serial number index is a plain index on all rows (the table is small; a partial `WHERE NOT is_active` index would also serve); each CHECK is added `NOT VALID` and then validated (a brief lock instead of a scan under an exclusive lock on `device_punches`). No app path writes a violating row, so only hand-made data in a local database could make the migration fail. Prisma does not wrap a migration in a transaction, so every statement in it can run again (`DROP … IF EXISTS` before each policy and CHECK, `CREATE INDEX IF NOT EXISTS`) and a failed deploy can be finished (tried on the scratch test database). No `lock_timeout`: `SET LOCAL` has no effect outside a transaction, and a session-wide `SET` would also bound the later migrations of the same deploy.
    - Recovery after a failed deploy ("check constraint … is violated by some row"; the error does not name the row). The migration login (`jantrik_owner`) cannot see or fix the rows: these tables force RLS and it does not bypass it. As the Postgres superuser (`POSTGRES_USER`, `postgres` locally) or another role with BYPASSRLS, on that database:
      1. Find the rows: `SELECT tenant_id, id FROM device_punches WHERE reviewed_by_id IS NOT NULL AND review IS NULL;` and `SELECT tenant_id, id FROM staff_attendance_days WHERE source = 'DEVICE' AND reason IS NOT NULL;`
      2. Fix them as that role, e.g. `UPDATE device_punches SET reviewed_by_id = NULL WHERE reviewed_by_id IS NOT NULL AND review IS NULL;` and `UPDATE staff_attendance_days SET reason = NULL WHERE source = 'DEVICE' AND reason IS NOT NULL;` (or make such a day MANUAL with its `updated_by_id`, if the reason is worth keeping).
      3. From the repository root: `pnpm --filter @jantrik/db exec prisma migrate resolve --rolled-back 20261113000000_devices_hardening`, then `pnpm db:deploy`.
    - To change: a later migration.
75. **The today page's line for a device register a person changed drops the time** ("ডিভাইস থেকে নেওয়া; {name} বদলেছেন"), rather than labelling it as the register's last change: the person's own time is not stored apart from the device's later changes.
    - To change: `reports.takenByDeviceEdited` in `apps/web/messages/{bn,en}.json`.
76. **Teachers' text for a register held back because students are not on a device ends "হাতে হাজিরা নিন।" / "Take it by hand."**, without "ask an admin to give IDs" (owners and admins keep the give-IDs advice and link).
    - To change: `reports.deviceNotOnDevice` (teachers) and `reports.deviceNotOnDeviceAdmin` in `apps/web/messages/{bn,en}.json`.
77. **The device people page keeps the staff list in the URL as `kind=staff`** (students need no parameter), next to `unmapped=1` and `section`.
    - To change: `peopleFilterFromUrl` / `peopleFilterUrl` in `apps/web/src/lib/devices/people.ts`.
78. **An institute that no longer exists leaves `devices:tenants` during the nightly retention job** (once a day, not every minute in the tick), found by its own `tenants` row being gone in its context, with a warning naming it. A failing or switched-off institute stays listed as before.
    - To change: `expireAll` in `apps/api/src/devices/devices.processor.ts`.
79. **Open for the owner: a time limit on the receiver's live database calls, and its pool size.** The receiver's pool (`INGEST_POOL` in `apps/api/src/ingest/ingest-prisma.service.ts`) now gives up getting a connection after 10 s, which covers both opening one and waiting for a free one while all 10 (node-postgres' default `max`) are busy: with more than 10 device calls in flight and a wait over 10 s, the waiting requests fail with 500 and the devices send them again (nothing is lost). TCP keep-alive probes an idle connection after 30 s (`keepAliveInitialDelayMillis`; without it the operating system waits about 2 hours). A device request's query still has no time limit: a database that answers the connection and then hangs a query keeps that request, and its pool connection, waiting. Not changed here: a `statement_timeout` or the driver's `query_timeout` would bound every `ingest_*` call, and the value must leave room for the largest upload (10 000 lines take about 2 s to store) under load. Defaults until decided: no query limit and a pool of 10, as before.
    - To decide: a value (e.g. 15–30 s) for `statement_timeout` on the `jantrik_ingest_app` role (`ALTER ROLE … SET statement_timeout`, a migration) or `query_timeout` in `INGEST_POOL`; and whether the receiver needs more than 10 connections (`max` in `INGEST_POOL`, within the database's `max_connections`) once many schools' devices call at once.
    - **_Decided by the owner (sprint 1, 2026-11-14): 5 s._** Built in P0: `statement_timeout: 5000` in `INGEST_POOL` (sent when a connection opens, enforced by the server) and `ALTER ROLE jantrik_ingest_app SET statement_timeout = '5s'` in both role scripts (not a migration: `jantrik_owner` cannot alter another role). The receiver refuses to start unless its login shows `5s`. An upload cut by the limit stores nothing and its resend stores each punch once (tested). The pool size stays 10.

## Sprint 1, P0: security follow-ups (2026-11-15)

Plan: [plans/sprint-1-p0-security.md](plans/sprint-1-p0-security.md), approved by the owner with A1–A4.

P0-1. **(A1) The login check refuses more than superuser and BYPASSRLS:** also a login that can become `pg_read_all_data`, `pg_write_all_data`, `pg_read_server_files`, `pg_write_server_files` or `pg_execute_server_program`, which pass every grant the platform and receiver isolation rely on.

- To change: `PRIVILEGED_PREDEFINED_ROLES` in `packages/db/src/login-privileges.ts`.

P0-2. **(A2) Fail closed means waiting for the database:** the API, the worker and the platform module now check their login at start-up and exit after about 3 minutes of retries when the database never answers (they used to start and fail per request; the platform module only warned). `pnpm dev` without Docker running exits after about 3 minutes with a message naming `DATABASE_URL`.

- To change: `STARTUP_RETRY_DELAYS_MS` in `apps/api/src/common/startup-check.ts`.

P0-3. **(A3) P0's branch starts from the plan branch** (`feature/sprint-1-admission`), so the sprint plan and P0's plan travel in P0's PR.

P0-4. **(A4) The Redis ACL test adds `+select`** for its throwaway user: the API tests use Redis database 1. The production rules have no `select` (the test asserts it); production URLs name no database.

P0-5. **The receiver's Redis rules are narrower than the plan's starting point:** explicit `eval`/`evalsha` instead of the whole scripting category, no connection category, `-function` (`FUNCTION LOAD`/`FLUSH` are in `@write`), no `SCAN`/`RANDOMKEY`/`DBSIZE` (key names hold phone numbers; found by the automated security review), `multi`/`exec`/`discard` by name for the rate limiter. The test runs every Redis call the receiver makes as that user, its queue add with the receiver's own options (`processPunchesJobOptions`: delayed, one job id per institute, the duplicate path), and the production receiver's boot test logs in as such a user; destructive commands are asked of `ACL DRYRUN`, never run, so a wrong rule cannot flush the Redis the tests share with development.

- To change: `deploy/redis/ingest-user.acl` (and its test, `apps/api/test/redis-acl.e2e-spec.ts`).

P0-6. **The production Redis check never runs a destructive command:** `check-ingest-acl.sh` proves the login with one write to the user's own key (expires in 5 s) and asks `ACL DRYRUN` (as the default user) about everything the user must not do.

P0-7. **The API test env allows `http://app.test` for CORS** (`apps/api/vitest.config.ts`), standing for the institute app's own origin: the env is validated once when `AppModule` is imported, so the "allowed by CORS, refused by the platform" test cannot set it per file.

P0-8. **Known flaky test, not caused by P0:** `appearance.e2e-spec.ts` → "the owner picks a preset and an accent" once got 403 on `/me/context` for a new owner in the full API suite and passed alone three times. Likely cause: `randomPhone()` draws from 10⁸ numbers and a full run makes thousands of users, so two can share a phone; that user then has two memberships and is not switched into an institute at login. To fix later: unique test phones per run.

P0-9. **The login check reads `session_user`** (the login), never `current_user`: a URL's `options=-c role=…` or a role default (`ALTER ROLE … SET role`) runs the session as another role, which any SQL can `RESET ROLE` away from. Found by the final review; tested with a superuser login that switches role when connecting.

Left by the final review for later (not built, each small):

- **Redis runs as root ~~and its image floats~~** (the image is pinned since the follow-ups of 2026-11-16, F-4 below; running as root is still open). `start-redis.sh` is started with `sh`, which skips the image's entrypoint (it drops to the `redis` user), as the earlier `sh -c` command did; `redis:7-alpine` is never pulled by the upgrade steps. The receiver can run Lua (`eval`), as it could before P0 with all of Redis. To do: end the script with `exec docker-entrypoint.sh redis-server …`, and pin a patched image or add `compose.sh pull redis` to the upgrade.
- **Done 2026-11-16 (F-3 below).** **`CORS_ORIGINS` is compared normalised by the start-up check but raw by the CORS middleware:** an upper-case or slash-ended `CORS_ORIGINS` entry passes start-up while the browser's preflight fails. The compose file derives both lists from `PLATFORM_DOMAIN`, so only a hand-written setting can hit it. To do: normalise `CORS_ORIGINS` in `env.ts` too.
- **The receiver's key scope `~<prefix>:devices:*` includes the worker's job schedulers** (the devices tick, expire-punches): code run in the receiver could delete them until the worker restarts and recreates them. Accepted for now (the scope the plan set); narrower read/write key selectors are possible at some cost across BullMQ upgrades.
- **Done 2026-11-16 (F-5 below).** **Refuse REPLICATION logins too** (`rolreplication`, and possibly `rolcreaterole`) in the login check; every production role is already created without them.
- **Local Playwright configs** that are not in git (`playwright.alt*.config.ts`, `dbg`, `shots`) set `CORS_ORIGINS` but not `PLATFORM_ORIGINS`: their platform specs now get 403 until they set it.

## Small follow-ups (day run 2026-11-16)

Branch `chore/small-followups`, one PR. Decided by the agent alone (the owner was away); each can
be changed in review.

F-1. **P1-I is built as the owner answered:** a password is also refused when it contains a
distinctive word of an institute's name. The name is split at spaces, punctuation, symbols and
zero-width spaces; generic words and words of digits only (`2026` in "Udvash 2026 Batch") are
dropped; every remaining word of 4 or more code points (the whole-name rule's counting) is
refused. The whole-name rule stays (digits included). Both sides are compared like the phone rule:
NFKC (full-width letters and digits), lower case, ASCII digits, khanda ta in its old encoding
(ত + ্ + ZWJ) read as ৎ, and without spaces, punctuation, symbols or invisible characters (soft
hyphen, zero-width space and joiners, word joiner…), so `ko.dom2026` or `k-o-d-o-m` count as
`kodom`. **Glued endings:** generic words glued to the end of a word are cut off only when they
are 6 or more code points together (`শাপলাউচ্চবিদ্যালয়` → `শাপলা`, `Kodomtolaschool` →
`kodomtola`), so a short generic ending leaves no fragment (`Australia` keeps its `alia`; `austr`
is not a word of the name). The error code stays `HAS_INSTITUTE_NAME` (its message now says "the
name or a word from it"), so the web and the API did not change shape.

F-2. **The generic words** (`GENERIC_NAME_WORDS` in `packages/shared/src/password.ts`), chosen
from the owner's examples "and similar": the kind of institute (school, college, madrasa, academy,
coaching, centre, institute, kindergarten, polytechnic, pathshala…), its level (high, secondary,
primary, junior, dakhil, alim, fazil, kamil…), who it is for (girls, boys, mohila…), its medium and
standing (english, bangla, version, international, model, ideal, public, government/govt, cadet,
residential, pilot, memorial, smriti, shaheed…), madrasa name words (darul, uloom, jamia, hafizia,
nurani, qawmi, islamia, quran, ebtedayee…), nursery and shishu, `and` written in Bangla, each in
Bangla and in English letters with common spellings (madrasah, madrassa, bidyalay, uchcha,
balika, madhyamik, prathomik, adarsha, sarkari, মাদরাসা, সরকারী, একাডেমী…). Not generic: place
names and people's names (`Dhaka`, `Motijheel`, `Cantonment`, `Salim`): they point at the
institute, so they are refused. Choices beyond the owner's words:

- **Generic words glued to the end of a word** are cut off too (6 or more code points together,
  F-1), and the whole glued word is still refused as well, so the rule never refuses less than
  splitting at spaces alone. Only endings: a generic word at the start of an ordinary word is not
  cut (`Highland` stays `highland`, so `highschool2026` is allowed).
- **Invisible characters and other ways of writing** are ignored on both sides, for whole names
  too (F-1). Unicode forms (য় as one code point or two) were already unified.
- **The slug is not checked** (the decision mentioned it as a "perhaps"; the owner's answer did not
  ask for it).

F-3. **`CORS_ORIGINS` is normalised in `env.ts`** like `PLATFORM_ORIGINS` (lower-case host, no
trailing slash or default port). An entry that is not exactly an origin (`*`, a bare host, or a
URL with a login, a path, a query or a fragment) is kept as written instead of stopping the start:
it matches no browser's Origin, production refuses it, and a developer's existing `.env` keeps
working. **Also fixed for `PLATFORM_ORIGINS`** (they share the helper, which used `URL.origin`):
`https://app.jantrik.com.bd@evil.example` used to become `https://evil.example` and pass the
production check (in both lists, since before this PR for `PLATFORM_ORIGINS`). Such an entry is
now no origin: production refuses it in either list, and `PLATFORM_ORIGINS` refuses it everywhere,
as it already refused entries that are not URLs.

F-4. **Redis is pinned to `redis:7.4.11-alpine`**, the version of the image this PC had (built
2026-09-17; the tag exists on Docker Hub), in the production compose, the development compose and
both CI jobs; a test checks the four agree and are exact. The exact tag, not a digest: Docker's
patched rebuilds of the same version can still be taken (`compose.sh pull redis`, deploy.md §
11). Your local Redis container keeps running `redis:7-alpine` until the next
`docker compose up -d`, which pulls 7.4.11 and restarts it on the same volume. Postgres
(`postgres:16-alpine`) and Caddy (`caddy:2-alpine`) still float: not asked, same fix if wanted.

F-5. **The login check refuses REPLICATION and CREATEROLE** for the runtime logins, and a login
that can become a role with either. CREATEROLE is refused too (the decision said "possibly"): no
runtime login has or needs it, the local init script creates none with it, and `create-roles.sh`
already refuses both for every role it makes, so no correct setup stops starting.

F-6. **Test users' phones are unique per database, across runs too** (the appearance flake,
P0-8). A per-run counter is not enough: the test database keeps every run's users, and Vitest
gives each test file its own module (no shared memory). So one counter per database lives in a
file in the OS temp folder (`jantrik-test-phones/`), taken 200 numbers at a time under a lock, and
never behind a clock that moves 1 number a second (a deleted file restarts ahead of older runs,
given about an hour and a half per 5 000 phones they used). New phones use operators no test used
before (API +88013, db package +88014, 50 000 000 to 98 999 999; the seeds' fixed numbers are lower
and the old random phones were 017/018), so they cannot meet old test users either. **The numbers
never wrap:** when the 49 million are used up (the clock alone gets there in about May 2028),
drawing stops with a message to recreate the test database and move the start date, instead of
repeating numbers older runs gave out. The lock is taken over only when stale (10 s), by moving it
aside first and checking its owner, and Windows' "being removed" answers (EPERM, EACCES) mean
"busy". `randomPhone` kept its name (about 40 files call it).

## The refresh race fix (2026-11-15)

Plan: [plans/fix-refresh-race.md](plans/fix-refresh-race.md), approved by the owner with conditions.

R-1. **Refreshes of one token are serialised by a Redis lock** (`rt:lock:<hash>`): a second refresh waits up to 10 s (`REFRESH_LOCK_WAIT_MS`), then 503 `REFRESH_BUSY`; the lock expires after 15 s should its holder die.

- To change: the constants in `apps/api/src/auth/session.service.ts`.

R-2. **The answer is stored before the rotation is committed**, and every Redis call on the refresh path has a 2 s limit (`REDIS_TIMEOUT_MS`): a Redis failure or silence is 503 `REFRESH_UNAVAILABLE` and leaves the token unrotated, never a sign-out or a revocation (the owner's condition 2). A stored answer whose rotation then failed is never served: an answer is read only for a token the database shows rotated.

R-3. **The stored answer names its session** (`{v: 2, sessionId, response}`, inside the encryption), and its replacement token must belong to that session too. One that cannot be opened with the presented token, names another session, or hands out another session's token is no answer, so the token counts as reused, as a missing answer always did. Answers stored by the previous release (no session named) are not read: there is no production yet.

R-4. **B8 is unchanged** (the owner's decision): a refresh lost when a tab closes during load, presented again more than 30 s later, is still revoked as reuse.

R-5. **The lock is fenced, not renewed.** A refresh checks, before storing its answer, that storing (≤ 2 s) and committing (the transaction: ≤ 3 s waiting for a connection, ≤ 3 s running; `COMMIT_TIMEOUT_MS`) can finish 0.5 s before its 15-second lock expires, i.e. within 6.5 s of asking for the lock; if not, 503 `REFRESH_BUSY` and nothing changed. A commit that finds the token already rotated (a lost lock) is 503 too, never 401. From the final review.

- To change: `COMMIT_TIMEOUT_MS`, `LOCK_MARGIN_MS` in `session.service.ts`.

R-6. **The global rate-limit guard answers 503 `SERVICE_UNAVAILABLE`** when Redis fails or does not answer within 2 s, on every route (it used to wait for ioredis to give up, about 10 s, then 500, or hang). A rate limit's own 429 is unchanged. From the final review (the owner's condition 2 is about the refresh; the guard runs before it).

- To change: `apps/api/src/common/guards.ts` → `RateLimitGuard`, `apps/api/src/redis/redis-deadline.ts`.

R-7. **Smaller changes from the final review:** the rotation time is taken before the answer is stored (the stored answer outlives the database's 30-second window); a session revoked while a refresh builds its answer rolls the rotation back (401, no new pair); a stale institute is cleared only if the session still has it (an institute switch made meanwhile stays); the revoked-session marker on the reuse path is bounded like the other Redis calls (503; the database revocation stands); the lock's release is sent without delaying the answer, and a lock request that timed out is released behind itself.

## Sprint 1, P1: staff set their own password (2026-11-15)

Plan: [plans/sprint-1-p1-staff-password.md](plans/sprint-1-p1-staff-password.md), approved by the owner with P1-A to P1-E and one addition to P1-D.

P1-A. **The routes need the current institute and a staff role there** (`OWNER`, `ADMIN`, `TEACHER`, `ACCOUNTANT`, `STAFF`), so each change is audited in that institute. Someone who is staff elsewhere switches institute first; a guardian gets 403 and no menu item.

P1-B. **The app login may update only some columns of `users`:** `locale`, `color_scheme`, `name_bn`, `password_hash`, `password_changed_at`, `updated_at`. No app code can change a login's phone, email or global name.

- To change: a migration granting the column (`GRANT UPDATE (<column>) ON users TO jantrik_app`), and `packages/db/test/users-rls.test.ts`.

P1-C. **Passwords are NFC-normalised** before hashing and verifying (the API and the platform-admin CLI), so a Bangla password typed on another keyboard still matches. Existing hashes are unaffected (the demo password is ASCII).

P1-D. **The rules:** 10 to 128 code points; not containing the person's phone number in any written form; not containing the whole name (4 characters or more) of an institute they are an active member of (the owner's addition); not on the common-password list (SecLists' 10,000 most common, MIT, plus jantrik/bangladesh/password variants), checked on the server only.

- To change: `PASSWORD_RULES` and `passwordProblems` in `packages/shared/src/password.ts`; the list in `apps/api/src/auth/common-passwords.txt`.

P1-E. **Password codes cost Jantrik, as login codes do** (`platform_sms_logs`), not the institute's SMS budget.

P1-F. **Each code purpose has its own 60-second cooldown; the 15-minute and daily caps are shared** (a change to the plan, which shared the cooldown too). With a shared cooldown, a staff member who has just signed in with a code would always wait up to a minute before the password code could be sent: the first thing most of them do. The SMS cost is still bounded by the shared caps (5 per 15 minutes, 10 a day, for both purposes together).

- To change: `cooldownKey` in `apps/api/src/auth/otp.service.ts` (one key for both purposes shares it again).

P1-G. **The rules are checked before the code** (a change to the plan's order, which verified the code first): a refused password, e.g. one on the common list that the form cannot check, does not use up the code, so the person does not need another SMS. Nothing secret is revealed by checking the rules first: the route needs a signed-in staff member, and the rules are public.

P1-H. **`GET /me/password` also returns the person's own phone** (an addition to the plan), so the form can check the phone rule as they type. It is their own number, returned only to them.

P1-I. **Built in the follow-ups PR (`chore/small-followups`, the owner's answer of 2026-11-16; see F-1): a distinctive word of an institute's name is refused too.** The rule refuses a password containing an institute's whole name (spaces and case ignored), as planned. The review found that the likely weak form, the name's distinctive word plus a year (`শাপলা২০২৬১২৩৪` for "শাপলা উচ্চ বিদ্যালয়", `kodomtola@2026` for "Kodom Tola School"), passes. Catching it means dropping generic words (school, coaching, centre, college, academy, madrasa, high, model, উচ্চ, বিদ্যালয়, কোচিং, সেন্টার, মাদ্রাসা, একাডেমি…) and refusing what remains (4 characters or more), perhaps the slug too. It widened the rule you set, so it waited for your answer.

- To change: `passwordProblems` in `packages/shared/src/password.ts` (the server and the form share it).

P1-J. **Built (day run 2026-11-16), for the owner's review with its PR: no ordinary request can read a password hash.** Plan: [plans/sprint-1-p1j-password-hash.md](plans/sprint-1-p1j-password-hash.md), written and built while the owner was away, as asked, then changed after the database-security review (P1-J7). `jantrik_app` lost SELECT on `users.password_hash` (granted column by column; UPDATE kept), its login lookup returns no password data, and the password login looks the hash up on its own database login (`jantrik_login_app`, `DATABASE_LOGIN_URL`) through one function only that login may run. Every Prisma client omits the hash. **Setup on your machine, in this order:** create the role once (docs/database.md → Database roles, the `CREATE ROLE jantrik_login_app …` line), add `DATABASE_LOGIN_URL` to `.env` (from `.env.example`), then `pnpm db:migrate`. Decisions taken alone, each the safest option (P1-J1 to P1-J7):

P1-J1. **The app's login lookup returned any user's hash, so it changed too.** `auth_find_user_for_login`, which `jantrik_app` may run, returned `password_hash` for any phone or email, whatever the institute: hiding the column alone would have closed nothing. It now returns id, name and locale only (the OTP login never needed more).

P1-J2. **`hasPassword` comes from `auth_my_password_is_set()`**, a definer function for `app.user_id` with no parameter. **It leaks one bit:** any SQL in a request can set `app.user_id` with `set_config`, so an injection can learn whether a given person has a password (yes or no; nothing about the password). Moving it to the login's own login would close that too; not done, to keep that login used by the password login only.

P1-J3. **Every Prisma client omits `passwordHash`** (a global `omit` in `createPrismaClient`), instead of a `select` at each call site. The package's `PrismaClient` type is that client's, so a read without `select` has no `passwordHash` and `new PrismaClient` from the package does not type-check (the test helper's one-connection client now comes from the factory, with a new `max` pool option). Not stopped by TypeScript, only by the database: an explicit `select: { passwordHash: true }`, and the generated class, which the package's `export *` still exports at runtime.

P1-J4. **A cost ceiling for stored hashes at login:** at most 64 MiB, 10 passes, 4 lanes (today's hashes: 19 MiB, 2, 1). Above it, or unreadable, the stored hash counts as no password (the dummy check runs, so the time is the same). Before, argon2 verified whatever parameters a stored hash named, so someone who wrote a huge-cost hash into their own row could make each of their login attempts arbitrarily expensive.

P1-J5. **(Dropped after the review.)** The first version accepted only argon2id v19 with a 32-byte digest, because the API recomputed the hash. With argon2's own verify back (P1-J7) any argon2 hash within the ceiling works again.

P1-J6. **Not changed: the platform admins' login** (`platform_find_admin_for_login` returns `platform_admins` hashes and TOTP secrets to `jantrik_platform_app`). It is a separate login with no tenant traffic; the same change can follow if you want it.

P1-J7. **Built after the review; you may drop these commits:** the first version kept the hash in the database and compared a digest there (`auth_my_password_matches`). The review showed that an injection could read any user's salt, set `app.user_id` to them and check 200,000 offline-computed guesses in one 6.4-second statement: close to reading the hash. Now a dedicated login, `jantrik_login_app`, is the only one that may run the hash lookup (`auth_find_user_for_password_login`); `jantrik_app` has neither the lookup nor any comparison function, and the API verifies with argon2 as before. It follows the platform and receiver logins: its own env URL (required, refused in production as the owner or superuser, never given to the receiver), its own small pool, the fail-closed privilege check and a mixed-up-URLs check at start-up, and the role in `01-roles.sh`, `create-roles.sh`, the production compose, CI, the restore check and the docs. **Upgrade:** the migration first checks that `jantrik_login_app` exists and refuses to run otherwise (Prisma does not run a migration in one transaction, so a failure half-way would leave the first statements applied); every statement can run again after `prisma migrate resolve --rolled-back`. On a server the role is created after the checkout and before `migrate` (docs/deploy.md → Upgrades). Between `migrate` and the restart, the old API fails whole-row reads of `users` (the refresh, `/auth/me`) and both logins; a failed refresh is retried and nobody is signed out.

P1-J8. **Built (day run 2026-11-17), for the owner's review with its PR: an SQL injection can no longer pose as another person or enter another institute.** Plan: [plans/sprint-1-p1j8-verified-context.md](plans/sprint-1-p1j8-verified-context.md), written and built while the owner was away, as asked ("the option that closes it most completely without weakening anything"). Before, the request's identity was `app.user_id` and `app.tenant_id`, which any SQL in the transaction could change with `set_config`: an injection could write a victim's `password_hash` or insert a session for them, read or write any institute's rows, and make itself OWNER of any institute (`packages/db/test/account-takeover.test.ts`: six of its seven attacks succeeded on integration/sprint-1). Now the API signs one setting, `app.context` (institute, person, the connection's backend pid and the transaction's start), with a key the database generates and only `jantrik_login_app` (and the owner) may read; `app_current_tenant_id()` / `app_current_user_id()` believe nothing else and raise 42501 on a value that does not verify for this very transaction. **No setup step for the owner beyond #16's:** no new role, no new `.env` line; `pnpm db:migrate`, then restart `pnpm dev`. P1-J2's one-bit leak is closed by the same change. Decisions taken alone, each the safest option found (P1-J8a to P1-J8g):

P1-J8a. **The verified context, not narrower write rules.** Moving only password and session writes behind definer functions (the other option recorded) would have left an injection free to enter any institute and make itself OWNER there through `memberships`. The signed context closes every path that goes through `set_config`, and with it an injection can only do what its own person could already do through RLS.

P1-J8b. **The key lives in the database, made by the migration** (`pg_strong_random`, 48 bytes; the HMAC pads stored next to it so the check needs only the built-in `sha256()`; pgcrypto stays out). The API and the worker read it through the password-login login (`auth_context_key()`, executable by `jantrik_login_app` only) at start-up and refuse to start without it; the seed and the tests read the table as the owner. No env var, so nothing to set up, copy or leak in `.env`; a restore keeps the key (it is in the dump, like every row). Rotation has no command yet (database.md → The request context); see P1-J8h.

P1-J8c. **A bad context raises 42501 instead of meaning "no context".** Unset or empty still means no context (nothing visible). A forged, tampered, copied or malformed value fails the statement loudly, so an attempt shows in the logs.

P1-J8d. **Bound to the backend pid and the transaction start**, so a value that leaks (a log, an error) is useless in any other transaction or connection. It costs one more round trip for a context with only a tenant or only a person (jobs, login steps); the request's tenant-and-person context needs no more than before.

P1-J8e. **Every policy rewritten to call the functions wrapped, `(SELECT app_current_tenant_id())`**, in the same migration (76 of 124 policies), so the check runs once per statement, not per row; the four definer functions that call them are recreated wrapped, and `schema-safety.test.ts` fails on a bare call. `tenant_modules.provisioning_only` read its own table in a subquery, which PostgreSQL now refuses as policy recursion; the same check moved into a STABLE plpgsql function (`app_tenant_has_modules`, the caller's RLS as before). Measured on the scratch database: about 38 µs per check; ten statements in one transaction 26.7–27.9 ms against 25.9–26.1 before.

P1-J8f. **`tenantClient` kept, but each model call now runs in its own `withTenant`** (a batch transaction cannot read the backend and start first). Only tests and the docs use it.

P1-J8g. **`app_verified_context()` is runnable by the roles whose queries meet a policy** (the app, the owner, and the owners of the definer functions), not by PUBLIC, like every definer function; it returns only the caller's own verified context.

P1-J8h. **Production refuses to start without the key; development and tests only log it, and a changed key is reloaded.** CI's Playwright starts the API before its global setup migrates and resets `jantrik_e2e`, so a start-up that required the key failed there, and the reset would have made a new key under the running API. Now: in production (migrations run before the apps) no key → no start, as before; elsewhere an error in the log and the key is loaded on the first institute transaction. Every signed transaction also reads a one-way fingerprint of the database's key (`app_context_key_id()`, runnable by `jantrik_app`; it reveals nothing that helps forge a signature) in the round trip it already makes, and reloads the key once when it changed (a reset, a restore from another server, a rotation); if it still differs, the transaction fails before its work runs. Without a key nothing can be signed, so every institute transaction fails: closed and loud either way.

P1-J8i. **From the review: no temporary objects for the runtime logins.** The signed context assumes an injection cannot leave anything behind on a pooled connection; the review planted a temporary view `tenants` and the victim's next request on that connection ran it in the victim's context (password hash changed, attacker OWNER of the victim's institute). Production revoked TEMPORARY already; development, the test databases, CI and Playwright did not. Now the P1-J8 migration revokes TEMPORARY on its database from PUBLIC (so does `docker/postgres/init`), the API refuses a `DATABASE_URL` login with TEMP in production and warns elsewhere, and the request path's SQL is schema-qualified. **For your existing local databases** the migration does it when you migrate each one; to do it at once, as the Postgres superuser: `REVOKE TEMPORARY ON DATABASE jantrik FROM PUBLIC; REVOKE TEMPORARY ON DATABASE jantrik_test FROM PUBLIC; REVOKE TEMPORARY ON DATABASE jantrik_e2e FROM PUBLIC;` (the merge runbook has the exact command). The definer functions already list `pg_temp` last (schema-safety checks it).

P1-J8j. **From the review: the upgrade stops the API and the worker before `migrate`, and the caches have a new generation.** Between `migrate` and the restart an old API reads no institute data; it would have cached empty roles and modules for 5 minutes under keys the new API reads (403s, skipped device jobs, an import left queued). The roles and modules cache keys and the fees "dues ensured today" marker carry a new generation, and docs/deploy.md stops api and worker first.

P1-J8k. **From the review: identities a job signs come from rows the app cannot forge.** `student_imports.created_by_id` (the import job signs as that person) is no longer updatable by `jantrik_app`, and a request can only create an import as its signed person (a trigger). Accepting an invitation checks it in the person's own context before signing the URL's institute. The other jobs take their person from job data in Redis, not from a row.

P1-J8l. **From the review: the HMAC pads are derived from the key by a trigger**, so they cannot drift and a rotation is one UPDATE (docs/database.md → The request context).

P1-J8m. **Recorded, not changed (from the review):** `jantrik_auth` (the owner of the auth functions) can read the key table. A dedicated NOLOGIN owner for the key would follow least privilege more closely but needs a new role, i.e. a setup step on every machine; not worth it now (`jantrik_auth` is NOLOGIN and runs only reviewed definer functions). What an injection can still leave on a pooled connection is listed in docs/database.md → The request context: session settings, session advisory locks, signals to other app backends, and stored role settings, all denial of service or wrong output, none another person's data; stored role settings are refused at start-up in production (P1-J8p). **Not preventable in PostgreSQL:** a login may change its own password (`ALTER ROLE jantrik_app PASSWORD …`); the services then fail to connect until the password is set back. Denial of service only.

P1-J8n. **Open for the owner (from the review): planner estimates on large institutes.** The policies compare `tenant_id` with a parameter the planner cannot see, so it estimates an average institute. Measured on a skewed scratch dataset (plan → Performance): one real plan change, the student list page of a 3,030-student institute, 0.8–1.2 ms before, 5.0–6.2 ms after (a full sort instead of reading the first 50 in order); the attendance, exam and search reads are the same or faster. Options: (a) accept it (default for now; the cost grows with the institute: perhaps 15 ms at 10,000 students); (b) **recommended:** pass the institute explicitly (`tenantId` in `where`) in the paged lists (students first, then enrolments and dues lists): shown to bring the old plan back (0.9–1.4 ms), RLS still applies, a small change per query, in its own PR; (c) not an option: reading the unsigned setting for estimates (any SQL could change it mid-statement).

P1-J8o. **From the review, round 2 (must-fix): a transaction left open on a pooled connection.** SQL the app sends outside a transaction may carry several statements, so an injection there could end with `BEGIN; DECLARE c CURSOR WITH HOLD FOR SELECT … FROM students` and leave the transaction open. The next request on that connection (another institute's) signed that transaction, and the cursor was filled with that institute's rows at its COMMIT; the attacker read them later with FETCH (reproduced). Fixed twice: the pool of every client `createPrismaClient` makes closes a connection released with a transaction open (`pg` is now a direct dependency of the db package, the same version Prisma's adapter already used), and `withContext` refuses to sign a transaction that is not fresh (a transaction id assigned, or a cursor declared in it before signing), which rolls it back. The three app queries that ran outside a transaction (the refresh-token lookup, the SMS rate, the health check) run in one. Not adopted: also refusing when the transaction started more than a margin before the signing statement (a busy event loop would refuse honest requests; the two checks are exact). The reviewer's probe is `packages/db/test/leftover-transaction.test.ts`.

P1-J8p. **From the review, round 2: stored role settings.** `jantrik_app` may run `ALTER ROLE jantrik_app [IN DATABASE …] SET statement_timeout = '1ms'` for itself (reproduced): every new connection of the API and the worker takes it, even after restarts. Every runtime login's start-up check now reads the settings stored for it (for every database or this one): production refuses settings the login should not have (the receiver's `statement_timeout=5s` is expected), development and tests warn. The same check now reads TEMP through roles the login can only SET ROLE to, and the platform, receiver and password-login logins run both checks too.

P1-J8q. **From the review, round 2: only the uploader may start an import or include a possible duplicate.** The worker runs the import as its uploader and audits it in their name, so another admin of the institute starting it (or changing which duplicates it imports) would act in the uploader's name. Recorded, not changed: an SQL injection in an admin's request can still change another admin's queued import content in the table (rows, mapping, results); that is P1-J10 (RLS does not separate people inside an institute).

P1-J9. **Follow-up for the owner (not built): email login lookups are case-insensitive but not indexed.** Both login lookups compare `lower(u.email) = lower(p_email)`; `users_email_key` is case-sensitive, so that comparison scans the table (an unknown email takes longer as the table grows) and two emails differing only in case can coexist. The fix: check for such duplicates first, then a unique index on `lower(email)` (and drop the old one). Not in this PR, because existing data could hold duplicates.

P1-J10. **Follow-up for the owner (not built, not set_config): RLS does not separate roles inside an institute.** With P1-J8 an injection is the person whose request it rides in, in their institute. But the policies isolate institutes, not roles: an injection in a teacher's or a guardian's request can still write any row of its own institute that `jantrik_app` may write, e.g. insert an OWNER membership for itself in `memberships`, change marks or fee rows. The API checks roles; the database does not. Options, each larger: (a) role-aware policies on the most sensitive tables first (`memberships`, marks, payments), reading the role from the signed context (the API would sign the person's roles too); (b) writes to `memberships` only through definer functions that check the caller's role; (c) leave it to the API and code review (today). Recommended: (a) for `memberships` first, since it is the path to taking an institute over.

P1-K. **Fixed from the review** (each with a test that failed first): a code is single use even when two requests race with it (login codes too); the phone rule ignores every punctuation mark and symbol between the digits; the other sessions are revoked in one statement; the common-password list is read at start-up; password login accepts up to 512 code points (a 128-character password typed decomposed); the wrong-code message asks to check the code before sending a new one. Kept as they are: the staff check after a correct password costs one extra query (it only confirms a password the caller already has); the login page's hint sits under the password tab, which guardians do not use.

## Sprint 1, P2: institute profile, files, photos (2026-11-16)

Plan: [plans/sprint-1-p2-files.md](plans/sprint-1-p2-files.md), written and built during the unattended day run of 2026-11-16 (the owner asked for it while away). The PR is the approval step. Each decision below is the safe default; all are reversible.

F1. **Who sees what.** A student's photo is part of the full record, as on the student's page today (the basic view for a teacher of another section already left it out): OWNER and ADMIN for every student, a TEACHER for the students of their current sections, a guardian for their own children only (`GET /me/children/:id/photo`). Anyone else gets 404, as for a student that does not exist. The logo: every member, guardians too. The head's signature and the seal: OWNER and ADMIN only (they could be misused on forged papers; P8/P9 widen this for printing). The profile fields: OWNER and ADMIN.

F2. **Lists keep initials.** The student list, the cards view and other lists do not load photos: fifty photos of up to 200 KB would not fit the 3 s budget on slow 4G. Photos show on the student's page and side peek, the guardian's child card and the report card. A small thumbnail kind for lists is a follow-up.

F3. **`photoId` replaces `photoUrl`** in every API type (student list, profile, guardian children, report cards, admit cards): the stored file's id or null. The web fetches the image with the bearer token from the entity route and caches it by that id.

F4. **EIIN is exactly 6 digits** (BANBEIS), optional. One CHECK to widen if an institute has another form.

F5. **The institute's phone** may be a mobile (stored as E.164) or a landline (5–15 digits, optional `+`).

F6. **An image uploaded before the first save** creates the profile with the registered name (`tenants.name`) in its script (Bangla or English), so the "one name" rule holds.

F7. **Formats.** JPEG, PNG and WebP only, by content. HEIC is refused (iPhones send JPEG to the browser's file picker; sharp's prebuilt build cannot decode HEVC). A transparent photo is flattened on white. Truncated files are refused; other decoder warnings are tolerated (some phone JPEGs have harmless ones).

F8. **60 uploads per person per 10 minutes** (`file-upload:<userId>`), on top of the general limits: each upload costs CPU.

F9. **A deactivated student's photo** can be viewed by OWNER/ADMIN but not changed (409 `DEACTIVATED`, like other student writes).

F10. **Replacing an image deletes the old file** in the same transaction; there is no image history. The audit row keeps the old and the new file id.

F11. **The per-institute total is counted, not recomputed**, under the institute's advisory lock; tests check it equals the sum of the files after puts, replaces, deletes and two uploads at once.

F12. **No institute header or logo on the report card yet.** The profile and images exist for P3 (the admission slip), P8 and P9 (documents); the report card gains only the student photo, as the sprint plan says.

Changed after the review (each code fix with a test that failed first; R3 is checked by Playwright
in CI; R9 and R10 are docs and tests only; details in the plan → "Changed after the review"):

- **R1. Uploads no longer run inside the request transaction** (must-fix). `TenantContextInterceptor`
  (a global interceptor) opened the 15 s transaction and took a pool connection before multer read
  the body: a 2–5 MB photo on slow 4G took longer than 15 s (a 500 every time), and ten slow
  uploads could hold all 10 connections (every other institute failing). The two upload routes
  are now `@OwnTransaction()`: the body is read, the upload limit applied and the image decoded
  with no connection; then `RequestTransaction.run` (the interceptor's own logic, moved into a
  service) opens the same tenant transaction for the short store. The image queue is bounded (8
  waiting; more get 503 `IMAGE_BUSY`), and the browser shrinks a chosen image to 1600 px on the
  long side (JPEG 0.85 for photos, PNG for the others) before sending, so a phone sends about
  300 KB. Test: while a slow body arrives, no session of the app login is idle in a transaction.
- **R2. The code scan also catches Prisma relation fields** (`photoFile`, `logoFile`,
  `signatureFile`, `sealFile`, `storedFiles`, `storedFileUsage`, `storedFilesCreated`, the
  `profile*` back-relations).
- **R3. The guardian's report card shows the photo** through `/me/children/:id/photo`
  (`ReportCardsPrint as="guardian"`); Playwright checks it in the exams spec.
- **R4. The web address's scheme is stored in lower case** (`HTTPS://x` → `https://x`), as the
  database CHECK is case-sensitive; it was a 500.
- **R5. The image queue hands a freed slot straight to the next waiter**, so it can never run
  three at once.
- **R6. A file reference is tied to its kind in the database.** `stored_files` has
  `UNIQUE (tenant_id, id, kind)`; `students.photo_file_kind` (always `STUDENT_PHOTO`) and
  `institute_profiles.logo_file_kind`, `head_signature_file_kind`, `seal_file_kind` (always
  `LOGO`, `SIGNATURE`, `SEAL`, by CHECK) are part of each foreign key, so a photo column can only
  hold a photo, a logo column a logo, and so on.
- **R7. Replacing an image near the cap is allowed** when the total would not grow: `put` takes the
  id it replaces (read under the file lock) and counts it.
- **R8. The first image and the first save cannot collide:** the row an image creates is inserted
  with `ON CONFLICT DO NOTHING`.
- **R9.** F1 above now says what the code does (a teacher sees photos of their own sections only).
- **R10.** The database tests name the rule that refuses each write; a PNG `eXIf` GPS case was
  added to the image tests.

- **For the owner (backlog): the CSV imports read their uploads inside the request transaction
  too** (student import up to 5 MB, device people up to 1 MB). Smaller and rarer than photos, so
  not changed here; they can move to `@OwnTransaction()` the same way.

Changed after the review, round 2 (each code fix with a test that failed first):

- **R11. Uploads in flight are bounded.** With R1 nothing limited how many upload bodies could be
  in memory. `UploadGuard` (before multer) allows 16 per process and 2 per person, refuses more at
  once with 503 `IMAGE_BUSY`, gives the slot back when the response closes (sent, failed or
  dropped by the client), and drops a body not received within 60 s.
- **R12. `RequestTransaction.run` refuses to nest** inside a request transaction (it would replace
  the outer one in the request context). The interceptor itself uses an unchecked entry (`around`): it is the outermost transaction, and a request made from inside a running job (as some tests do) inherits that job\'s request context.
- **R13. The upload's transaction re-checks the session and the route's roles** (OWNER/ADMIN),
  read in the transaction, besides the institute's status and the membership: an admin
  downgraded, or a session revoked, while the body arrives stores nothing (403 / 401).
- **R14. The target is checked before decoding:** a student photo for an unknown or deactivated
  student, or any upload in a suspended institute or by someone who lost the role, is refused
  before the image is decoded or the upload quota is used.
- **R15. sharp's own 10 s timeout** on the decode and each encode → 422 `IMAGE_TIMEOUT`.
- **R16. A replacement no bigger than the old file is never refused**, even when the total is over
  a lowered cap; `FileStore.put`'s contract says the caller deletes the replaced file in the same
  transaction.
- **R17. A profile save takes the file lock before reading the row**, so a first save racing a
  first image is audited as an UPDATE (one CREATE per institute).
- **R18. The browser asks for the EXIF orientation explicitly** (`imageOrientation:
'from-image'`); an engine without it sends the original, which the server turns upright.
- **Tests:** a deterministic database test of the ON CONFLICT path (an insert held uncommitted);
  the slow-body check sampled every 100 ms, for the logo route too; suspended institute and
  disabled member → 403 with nothing stored; the signature column's wrong kind; the exams spec
  removes the demo child's photo in an `afterEach`.
- **Migrations edited in place:** both migrations of this PR changed after it was first pushed
  (R6). Nothing outside this run's scratch databases applied them; any database that did needs
  a fresh one (or a reset) before applying the final versions.

Changed after the review, round 3 (each code fix with a test that failed first):

- **R19. No upload slot leaks when the client leaves early** (must-fix). If the socket closed while
  the global guards awaited Redis, the response's one 'close' event was already past when
  `UploadGuard` listened for it, so the slot was never given back. A client already gone (the
  test on-finished uses: the request or response destroyed, the answer sent, or the socket no
  longer writable) now gets no slot, and every slot is given back after 5 minutes at the latest
  (a backstop).
- **R20. The revoked-session check runs before the transaction**, with Redis's 2 s deadline (503
  `SERVICE_UNAVAILABLE`), so a slow Redis never holds a pooled connection; the roles are still
  read in the transaction.
- **R21. A browser that predates `imageOrientation`** (a TypeError) decodes without it when the
  photo needs no turning (no EXIF orientation, or 1; a small JPEG reader checks), and sends the
  original otherwise (the server turns it upright).
- **R22.** The timeout test uses sharp 0.35.5's real message (`timeout: N% complete`).

Also decided while building:

- The migrations were written by hand (no development database is used in this run) and checked with `prisma migrate diff` against a scratch database: empty.
- `sharp` 0.35.5 was already in the lockfile through Next.js; the API now depends on it directly (S8).
- Encoding effort is moderate (PNG palette effort 4, WebP effort 4): the worst case (pure noise) stays well under the request's 15 s; a test pins it under 8 s per image on this PC.

## Sprint 1, P3: online admission (2026-11-17)

Built during the unattended day run of 2026-11-17 from the P3 plan (`docs/plans/sprint-1-p3-admission.md`,
PR #15) with its recommended defaults P3-A to P3-V, on top of P1-J8 (#20). Staff side and the
December dues rule: P3a (this PR). Decisions taken alone, each the safest option found:

- **P3-a1. Field lengths follow the student's fields**, not the plan's numbers: names 120
  characters (plan 100), addresses 300 (plan 500), date of birth from 1920 (plan 1990), so an
  approved application always fits a student (`admit()` would refuse a longer value).
- **P3-a2. Blood group is hidden by default** (P3-Q did not list it): less personal data unless
  the institute asks for it.
- **P3-a3. "Live" for the three-per-phone cap** is "not withdrawn and not rejected"; the duplicate
  check counts every application not withdrawn (as the plan).
- **P3-a4. Staff entry is JSON; the photo is a separate upload** (`PUT /admission/applications/:id/photo`,
  P2's upload pipeline and `@OwnTransaction`), instead of one multipart request. The cycle's
  required fields apply to staff except the photo; staff may fill fields the cycle hides.
- **P3-a5. Staff may enter applications in any cycle status** (draft, open or closed): paper forms
  arrive after the deadline.
- **P3-a6. Three extra read routes for the pages:** `GET /admission/options` (years, classes,
  groups), `GET /admission/cycles/:id`, `GET /admission/cycle-classes/:id/sections` (where to
  approve into).
- **P3-a7. Bulk approval:** STUDENT_LIMIT, SECTION_FULL and INACTIVE stop the run and mark the
  rest; GUARDIAN_CHOICE_REQUIRED and DUPLICATE skip one; an unexpected error is recorded as a new
  problem `INVALID` (logged by its error name only, never the message: it can hold personal data).
  The job id is `admission-approve-<class id>` (BullMQ refuses `:`), removed when done so a re-run
  can start; "running" is the job's state.
- **P3-a8. Status changes** go between any statuses except out of `ADMITTED` (final), each with
  who, when and the reason, audited; no further state machine (P4 adds SELECTED/WAITLISTED).
- **P3-a9. The message namespace is `admissions.staff`**: `admission` is the student admission
  form's (its field labels are reused).
- **P3-a10 (money). The December rule is recorded, never derived** (changed after the review,
  M1): the first version treated any student created before the year's start with no earlier
  enrolment as a December admission, which back-dated an admission fee, with fines, for imported
  students and for students of an institute's first year. Now `admit()` records
  `students.admission_date_for_dues` only for a child admitted into a year that has not started
  and is not current yet; every other student keeps the creation day exactly as before, and the
  column starts empty for all existing students (no data check needed before deploying).
- **P3-a11. No trigram index on application names:** 2 000 applications list in well under
  300 ms with `ILIKE` (the API test measures it).
- **P3-a12 (review S2). Bulk approval approves SELECTED applications only** (the approved sprint
  plan's "bulk approve for SELECTED rows"); staff may mark an application SELECTED by hand in a
  cycle without an admission test (with one, the merit list selects). Approving one at a time keeps
  P3-H (submitted, shortlisted or selected).
- **P3-a13 (review S1). Bringing back a withdrawn or rejected application** runs the duplicate and
  per-phone checks under the row lock; a status change clears a bulk approval problem.
- **P3-a14 (review S3). One application per birth registration number per cycle, not withdrawn:**
  an advisory lock per number (after the phone's, the same order in the public function) and a
  partial unique index as the backstop.
- **P3-a15 (review N2, N7, N4).** Updates of cycles and their classes by column; a cycle edit takes
  the cycle's lock exclusively and new applications take it shared, so turning the admission test
  on cannot race the first application; a bulk problem is audited, and problems of applications
  later rejected or withdrawn are not listed.
- **P3-a16 (review N5, N3, recorded only).** A photo left on an application after a STORAGE_FULL
  approval stays there (the student's own photo can be uploaded on the student page); the tests do
  not force a bulk/single overlap or a second start while one runs (timing-dependent); one-row
  locking is what guarantees both.
- **P3-a17 (review N6).** The admission Playwright spec uses its own phone and birth registration
  number per run and deactivates the student it made in a `finally` (the suite shares one database
  and other specs count the demo school's students).
- **P3-a18 (money, review round 2 NIT 6). An institute that marks next year current in December:**
  an approved application still records the year's start (an application is always a new child, so
  its admission fee is charged from the year's start instead of never). The staff "new student" form
  and imports keep `!isCurrent`: they cannot tell a new child from an existing student typed in by
  an institute in its first year (current from the day it was made), which P3-a10 protects from a
  back-dated admission fee. **Owner:** a December admission typed on the staff form after an early
  switch owes no "from the year's start" admission fee, as before P3; staff can approve it through
  an application instead, or a later "new admission" switch on the form can decide it.
- **P3-a19 (money, review round 2 NIT 6). The recorded date counts only for a year that starts on
  or after it:** for an earlier year (the child also enrolled there, e.g. moved back by staff), or a
  year whose start was moved earlier, the dues count from the later of the creation day and that
  year's start, never from a date after the child joined (which would skip months: an under-charge).
- **P3-a20 (review round 2 NIT 5, NIT 2, NIT 7).** Any move out of `WITHDRAWN` runs the duplicate
  check (`REJECTED` counts as a duplicate and in the unique index); moving from `WITHDRAWN` or
  `REJECTED` to a live status also runs the per-phone cap. A staff entry takes the cycle's shared
  lock before reading the cycle. A bulk run approves an application only if it is still `SELECTED`
  under the row lock.

The public form, P3b (its own PR, stacked on P3a):

- **P3-b1. Turnstile keys (the owner's instruction):** development uses Cloudflare's official
  always-pass **test keys** (`.env.example`); the API and Playwright tests use a fake verifier
  (`TURNSTILE_PROVIDER=fake`, refused outside `NODE_ENV=test`) and never call Cloudflare;
  production refuses a missing or published test secret. A web build without a site key shows a
  plain "I am not a robot" box whose token only the fake verifier accepts, so such a build fails
  closed in production. The production compose requires `TURNSTILE_SITE_KEY` (a build argument).
- **P3-b2. `admission_public_form` also returns the institute's id and timezone**, which the API
  keeps (never sent to the browser): the code request then needs no fourth function.
- **P3-b3. `admission_submit` hashes the photo itself** (no `p_photo_sha256` parameter) and
  takes the name key from the API (`p_name_key`, made by the same `nameKey` as staff entries; review
  N8: PostgreSQL's `lower` and `\s` could differ from JavaScript's and miss a duplicate).
- **P3-b4. The two SMS jobs have their own queue, `admission-sms`** (the plan said `sms`): the
  API's SMS processor is unchanged and the admission module owns its jobs. A code's log row is
  kept across a send retry (no second row).
- **P3-b5. A value the tables refuse answers `INVALID`** inside `admission_submit` (an exception
  block around the inserts), never an error: the counter increment rolls back with it (no gap).
- **P3-b6. The public calls run in a transaction with no institute and no person**
  (`withContext({})`), following P1-J8's rule that no query runs outside a transaction.
- **P3-b7. `/apply` restores no session** (the auth provider is inactive there, as on `/platform`):
  the page never calls `/auth/refresh`.
- **P3-b8. The "received" SMS** is in the institute's default language and carries the status
  link only when `WEB_PUBLIC_URL` is set (required in production).
- **P3-b9. The per-phone daily code limit counts across institutes** (5 a day per phone in all),
  stricter than per institute: SMS pumping through many institutes' forms gets nothing extra.
  **Owner, by design (review round 2):** anyone who knows a family's phone can spend its five
  codes with five requests (each passes Turnstile and is one minute apart) and so shut that family
  out of every institute's form for up to 24 hours (not the status page: its codes have their own
  budget, P3-b16); the family still gets the five SMS, which shows something is wrong. The
  alternative (per institute) multiplies what SMS pumping can send by the number of institutes.
  Walk-in entry by staff (P3-J) is the fallback.
- **P3-b10. Not measured here:** the 3-second budget on a throttled phone for `/apply/[slug]`
  needs a running web app and API, and this run starts no servers (ports and memory). The page
  loads no Turnstile script until the phone step; the build's size budget applies.

After the security review of P3b (round 1):

- **P3-b11 (review M1). Refused code requests never spend the shared budgets:** the per-address
  and per-phone-cooldown limits are counted first; the phone's 5 a day and the institute's daily
  ceiling are checked and counted together, atomically, only for a code that is sent
  (`RateLimiter.consumeIfAllowed`, a Lua script). Before, one phone could shut an institute's form
  for the day.
- **P3-b12 (review S1; a change to P3-S for the owner). A duplicate tells its number only to the
  same phone:** an application found by another family's birth registration number answers
  "already applied, contact the institute" with no number; a phone at its cap is told so before any
  duplicate check (no oracle).
- **P3-b13 (review N5).** An injection as `jantrik_app` can call the public functions with any
  phone and `p_now` (documented in database.md); `p_now` stays a parameter (the tests move time).
- **P3-b14 (review S2). Turnstile:** with a real secret, the answer must name our action and the
  web app's host; Cloudflare's test secrets report neither and are refused in production anyway.
- **P3-b15 (review S3). The submit's upload is read only after a guard** checked the per-address
  limit and the phone token (signature, expiry); the route then checks its institute.
- **P3-b16 (review S4; for the owner). The status page's code works after the form closed**, but
  is sent only when the phone made that application (same answer otherwise); `purpose: 'status'`
  with the application number. The answer is the same in every budget state too, and a probe
  leaves no trace (review round 2 and its follow-up): status codes spend **budgets of their own**
  (per phone 5 a day across institutes; per institute a fixed fifth of the ceiling), never the
  form's five a day or its share, which a later ordinary request would read; the code is sent
  after the answer (not awaited), so the response time does not depend on a match either. A spent
  status budget sends nothing and still answers 202 with no `Retry-After`. **A status code proves
  the phone for the status only** (second follow-up): its own Redis slot, verified with
  `purpose: 'status'` into a status token (`typ: admission-status`) that only `POST …/status`
  accepts; that route refuses the form's token, and the submit and its upload guard refuse a
  status token. **`ADMISSION_OTP_PER_TENANT_PER_DAY` caps all codes together**: the status page a
  fixed fifth (60 of 300), the form the rest (240); fixed shares, because a shared counter would
  let an ordinary request see whether a status code was sent. **Owner:** the form now has 240
  codes a day per institute by default instead of 300 (raise the setting to 375 to keep 300 for
  the form); with a setting under 5 the status page sends no codes. The status page never says
  "try later" (the form's code request still answers 429 with `Retry-After`: it reveals nothing
  about an application).
- **P3-b17 (review S5, S6, N1, N2, N6).** The role's privileges are compared to an exact list; the
  public folder's code scan also refuses `withTenant`/`tenantClient` and any `withContext` that
  is not empty; the no-op `GRANT EXECUTE … app_verified_context() TO jantrik_admission` is gone
  (nothing needed it); the role loses `CREATE` on the schema after taking its functions over;
  public answers are `no-store`. `ADMISSION_OTP_PHONE_COOLDOWN_SEC` (60) is new (the Playwright
  suite sets 1).
- **P3-b19 (review round 2 NIT 2; for P4).** `admission_submit` takes the cycle's shared lock
  before it reads the cycle. Replacing an `admission_*` function later needs `CREATE` on `public`
  granted back to `jantrik_admission` around a `SET ROLE` (admission.md, "Changing these
  functions later").
- **P3-b18 (review N3, N4, N7, recorded).** A per-address limit runs before Turnstile and the
  database on `/otp` (60 an hour) and `/otp/verify` (60 a quarter hour). The decompression-bomb
  test is in; ten parallel uploads (at most two decoding) are covered by P2's `image.service.spec`;
  codes and tokens are never logged (only error names are). Per-address limits are generous on
  purpose: many guardians share one address behind mobile carriers' NAT (CGNAT); the per-phone and
  per-institute limits are the real bounds.

## Sprint 1, P5: promotion and new session (2026-11-17)

**Built (day run 2026-11-17), for the owner's review with its PRs; nothing merged.** Plan:
`docs/plans/sprint-1-p5-promotion.md` (PR #15, not approved yet). Built with the plan's
recommended defaults for P5-A to P5-Q and its split: **P5a** (this PR: leaving, runs, apply and
resume, numbering, the switch check, leave/return on the student page) and **P5b** (stacked on it:
fee and teacher copies, previous-year dues markers, the leavers report, the new-year wizard).
Rules as built: [promotion.md](promotion.md).

Where the plan and the code disagreed (the code wins; recorded here):

- **No P3 yet.** Built on `integration/sprint-1` (main + #16, #18, #17) without online admission:
  new admits for the new year come from staff admission only, and numbering treats every
  enrolment no run created as a new admit.
- **The student list has no default ACTIVE filter** (the plan assumed one). Leavers stay in the
  list, marked with their status; the status filter shows one kind at a time. Not changed (a
  product decision: hide leavers by default?).
- **Validation errors answer 400**, as everywhere in this API (zod), not 422: a leaving row
  without a date, two equal numbers in one numbering request.

Decided alone, each the safer option:

- **P5-a1. A failed student of the top class repeats** instead of graduating (the plan: the top
  class leaves as GRADUATED). Repeating keeps them; graduating someone by mistake removes them
  from attendance and dues at apply.
- **P5-a2. Leaving keeps the rolls** (one student's leave and the run's leavers alike): history,
  and a return finds them in place. The plan said this for apply only.
- **P5-a3. A new apply outcome, `SKIPPED_LEFT`:** a student who left another way after the run
  was made is not enrolled into the new year (the plan only knew `SKIPPED_DEACTIVATED`).
- **P5-a4. The roll strategy is optional when a run is made:** MERIT when a merit exam is found,
  NAME_BN otherwise. MERIT without a published exam answers `422 MERIT_NEEDS_EXAMS` with
  `reason: NO_EXAM` (`MODULE` without EXAMS); a given exam that is not published for that class
  and year answers `422 MERIT_EXAM_INVALID` (new code).
- **P5-a5. Permanent stops are not retried:** `SECTION_FULL`, `TARGET_INVALID` and
  `ACTOR_NOT_ADMIN` end the job at once (BullMQ `UnrecoverableError`; the run stays APPLYING
  with the code); other errors are retried 5 times with backoff, as planned.
- **P5-a6. Resume is refused while the job is still in the queue** (`409 RUN_APPLYING`); a
  finished or failed job of the same id is removed before the new one is queued (BullMQ would
  ignore a second job with the same id).
- **P5-a7. The apply-check `version` also covers the target sections' capacities and
  enrolments**, so a run being applied into the same sections makes another admin check again
  (`409 PREVIEW_CHANGED`) instead of applying on stale capacity figures.
- **P5-a8. PROMOTE may go into any other active class** (skipping a class too); REPEAT must stay
  in the run's class. Rows into a class or section deactivated since are refused at apply
  (`422 TARGET_INVALID`).
- **P5-a9. Numbering's PROMOTED strategy** is that of the run that promoted most of the class's
  students (normally the class below); REPEATER: the class's own run; NEW: Bangla name.
- **P5-a10. The study group is kept only while it is active.** Changing the merit exam takes the
  results of pending rows again but never changes a decision.
- **P5-a11. Audit names:** runs and their steps under `promotion_run` (create, rows, refresh,
  apply, resume, each apply section, APPLIED); numbering under `class_level` (`step:
number_rolls`); each leaver under `student` (old and new status).
- **P5-a12. Setup's "in use" counts do not include promotion rows:** deleting a year, class,
  section or group a row names answers `409 REFERENCE_CONFLICT` (the foreign key), as for other
  references the counts do not list.

### P5a after the review (round 1)

What changed is listed in the PR's review comment. Decided alone:

- **P5-a13. No removal of a run-created enrolment.** Correcting a placement (class, section,
  group) covers a promotion or repeat applied by mistake; leave and return cover someone who
  should have left. Removing the enrolment would leave its applied row (immutable history,
  `ENROLLED`) pointing at nothing.
- **P5-a14. Registers:** a student not ACTIVE without a leaving date (only possible for data set
  before P5) stays on registers as before; only a leaving date takes someone off, from that day.
- **P5-a15. A placement change is refused once that year has attendance, an exam roster or fee
  dues for the student.** The fee dues are counted from the students module (a read of the fees
  module's table, like the student limit's read of the subscription).
- **P5-a16. Numbering while runs into the class are not applied** needs an explicit `force` (the
  wizard asks).
- **P5-a17. The CI checks job may take 20 minutes** (it takes 8–10 now; at 10 it was cancelled).
- **P5-a18. Subject choices** are copied and removed through `SubjectChoicesModule` (exams), a
  module with no imports, so students and promotion can both use it without a cycle.

### P5a after the review (round 2)

Decided alone:

- **P5-a19. `left_on` is the last day on the register** (a leaver is marked that day and gone from
  the next). The run's default leaving date stays the old year's last day, so graduates are on its
  register; a leave today keeps the student on today's register.
- **P5-a20. Roll groups follow the current class:** a row's student now in its run's own class is a
  repeater, in any other class promoted (S15's "promoted" covers everyone who came up from another
  class); old roll and merit place only within the run that orders the group.
- **P5-a21. Capacity counts only students still here.** A student who returns is not checked
  against the section's capacity again (return checks the student limit only), so a return can
  take a section over its capacity; the apply-check and the next admission see it.
- **P5-a22. The device day** uses the same register filter as the daily register (`on-register.ts`)
  and is covered by the existing device-register tests; no separate leaver test there.
- **P5-a23. "In use" readers** (`AttendanceUsage`, `ExamUsage`, `FeeUsage`) live in their modules,
  each a module with no imports, so students reads them without a cycle.

### P5b: the wizard, copies and dues markers (stacked PR)

Built in `feature/sprint-1-p5b-promotion-wizard` (on top of P5a). Decided alone:

- **P5-b1. Teacher copy:** "class teachers" copies every section teacher of a section (the class
  teacher and the others), keeping the class-teacher flag unless the new section already has one.
  Staff counted: ACTIVE OWNER, ADMIN, TEACHER or ACCOUNTANT memberships.
- **P5-b2. Concession copy** also skips students who left (only ACTIVE students enrolled in the new
  year), and one already on that head in the new year, ended or not.
- **P5-b3. Term copy** matches existing terms by Bangla name (the table's unique key).
- **P5-b4. The leavers report** sums every open due of every year (not only earlier years), with
  fines up to today, and lists each student's latest enrolment.
- **P5-b5. Phones (P5-Q):** the decision grid stacks each row's controls instead of a sheet per row
  (one layout for every width; checked at 390 px in Playwright).
- **P5-b6. The wizard never switches the year by itself**, and its Playwright spec does not switch
  either (the specs after it live in the seeded current year).

After the review (round 1), decided alone:

- **P5-b7. Teacher copy uses the assignment paths' rule:** an ACTIVE OWNER, ADMIN or TEACHER
  membership and a staff profile (P5-b1 counted accountants and skipped the profile check).
- **P5-b8. Fee copies only go forward in time** (`422 YEAR_ORDER` when the target year does not
  start after the source year). Two concession copies at once never double a concession (the
  second skips what the first made); the audit row lists the copied student and head pairs, the
  term copy the copied term names.
- **P5-b9. A concession that ends after the new year's first day is copied with its end date**
  (and who ended it, and why); one ending on or before that day is not copied (it does not run in
  the new year).
- **P5-b10. The run page's "leaves" defaults the date to the old year's last day.**

After the review (round 2), decided alone:

- **P5-b11. A copied concession that ends in the new year keeps who ended it and why** (the
  original's `ended_by`/`ended_reason`): the end date was their decision; the copy's own audit
  row names the admin who copied it.
- **P5-b12. Terms and concessions copy only from the year just before the target** (`422
YEAR_ORDER`); amounts from any earlier year (they carry no dates). The wizard copies from the
  new year's previous year.
- **P5-b13. Concession copies into one year take turns** (an advisory lock per target year):
  only open concessions are unique, so two copies at once could each add an ended one. No test
  forces the race.
- **P5-b14. The teacher copy follows each assignment path's own rule** (instead of making the
  section-teacher route stricter): a section teacher needs an ACTIVE OWNER, ADMIN or TEACHER
  membership, legacy teachers without a staff profile included, as
  `PUT /attendance/sections/:id/teachers` allows and its tests rely on; a subject teacher also a
  staff profile, as the exams setup requires. P5-b7's single rule (profile for both) dropped
  legacy class teachers.
- **P5-b15. The run page lets a stopped run be fixed** (APPLYING with an error): rows edited,
  refreshed, the run deleted when nothing is applied; the API refuses while a retry is queued.

## Sprint 1, P4: admission test and merit list (2026-11-18)

Built on P3b (`feature/sprint-1-p3b-admission-public` at `faefd06e`, stacked: PR #24). The plan's
recommended defaults **P4-A to P4-N are adopted as written** (tie-break `OLDER_FIRST` default with
`YOUNGER_FIRST` and `NONE`; everyone tied on the last seat selected with a warning; rolls for
SUBMITTED and SHORTLISTED by application number, never renumbered; absent and below the pass marks
unranked; statuses change only at publish; republish allowed, ADMITTED never demoted; move-up a
staff action; the SMS without the score; hundredths up to 1 000 full marks; scores editable after
publish, audited; the fixed admit card; OWNER/ADMIN only; nothing but the test's details before
publish; staff print the cards). Decisions taken alone, and where the code differs from the plan:

- **P4-a1 (privacy). A published snapshot, separate from the draft.** The plan wrote the draft's
  places on the same columns the status page would read, so a rebuild (or a score edited after
  publish) would have shown before republishing, against its own test ("a correction built but not
  republished: still version 1's values"). Now a build writes the draft (`test_result`,
  `merit_position`, `waitlist_position`) and a publish copies the snapshot (`result_*`, and
  `results_full_marks` on the class). The lookup reads only the snapshot and the roll; the role
  cannot even read the draft or a live score.
- **P4-a2. The lookup replaced with P3-b19's recipe:** `GRANT CREATE ON SCHEMA public TO
jantrik_admission; SET ROLE jantrik_admission; CREATE OR REPLACE …; RESET ROLE; REVOKE CREATE`
  (same signature, grants kept). Classes were already readable as a whole by the role (P3b), so the
  plan's column grants on classes were not needed.
- **P4-a3. A build is stale when anything it read changed:** a hash of the settings, the
  tie-break and each ranked applicant's score, absence, date of birth and submission time
  (`merit_inputs_hash`), plus the `builtAt` the admin saw. The plan's `scores_changed_at` alone
  missed a withdrawal, a corrected date of birth or a changed seat count; it is kept for "changed
  since publish" (P4-J).
- **P4-a4. Who is in the list:** a roll and SUBMITTED, SHORTLISTED, SELECTED, WAITLISTED or
  ADMITTED, or REJECTED by an earlier publish (reason NOT_SELECTED, FAILED or ABSENT, so a
  correction can move them up). Withdrawn applicants and those rejected by staff for another
  reason are left out (and keep their old result version, so the status page shows no result).
- **P4-a5. Who gets a result SMS** is read from the SMS log: the status each application was last
  told is in the dedupe key (`admission-result:<class>:v<version>:<application>:<status>`), so a
  move-up within a version is a new SMS; an SMS still waiting is cancelled when its version is no
  longer published or the status moved on. Its own queue `admission-results` (two processors on
  one queue would drop each other's jobs).
- **P4-a6. An application with a test roll stays in its class** (409 `HAS_TEST_ROLL`): a roll
  belongs to its class's sequence.
- **P4-a7. Move-up:** everyone sharing the first waitlist position moves together (ties exist
  only with `NONE`; a tie is never split, as P4-B); the rest renumber from 1. No SMS of its own:
  the moved applicant appears in the result SMS preview (count 1 when nobody else changed), the
  plan's "optional single SMS".
- **P4-a8. The waitlist boundary under `NONE`:** everyone tied on the last waitlisted place is
  waitlisted, at a shared position (`waitlistTie` warning), as P4-B for the seats.
- **P4-a9. Rolls need only a test cycle** (no other setting); the first roll is 1 unless
  `startAt` is given; 422 `ROLLS_EXHAUSTED` above 999 999.
- **P4-a10. Scores:** typing `a`/`অ` marks absent (the exams' `parseMarks`); a score with absent
  ticked is 422 `SCORE_AND_ABSENT`; scores need the full marks (422 `TEST_NOT_CONFIGURED`).
- **P4-a11 (owner, SMS). The result SMS share the institute's daily cap** (2 × active students
  unless set in the attendance settings): an institute admitting its first students has a cap of
  0, so every result SMS is skipped until it sets a cap; the preview says "0 left today" and how
  many would be skipped. Not changed here (the cap is the owner's money rule).
- **P4-a12. Withdrawing** is P3's status route (`WITHDRAWN` with a reason); no new route.
- **P4-a13. Publish** sets `status_by`/`status_at` and clears an approval problem only on rows
  whose status or reason changes; one audit row with the version, counts, the ids by outcome and
  the flagged ones.
- **P4-a14. The trigger functions are not named `admission_*`** (`test_score_within_full_marks`,
  `full_marks_keep_test_scores`): P3b's safety test reserves that prefix for the definer functions.
- **P4-a15. Not done here:** the bn screenshots at 390 px and the admit card's print check run in
  CI's Playwright only (this run starts no servers); per-subject marks stay for later (S12).
- **P4-a16 (review M1). Publish locks before it reads:** every applicant of the class with a roll,
  in id order (as move-up), then the inputs are checked under the locks; its UPDATE also requires
  the status it read (409 `MERIT_STALE` otherwise, nothing published). A withdrawal that commits
  while it waits makes the publish stale; an approval is kept (ADMITTED, flagged if needed).
- **P4-a17 (review S1, N3). Told = SENT, or QUEUED of the published version.** A result SMS
  cancelled by a republish or failed told nobody and is owed again; the dedupe key carries the run
  (`…:<status>:<run id>`), so the resend is a new SMS; a run takes the SMS writers' lock and checks
  who is still owed before queueing, so two runs never send one SMS twice.
- **P4-a18 (review S2). A build is published once** (`results_built_at`, 409 `ALREADY_PUBLISHED`,
  the button off): republishing needs a new build.
- **P4-a19 (review N1, N2, N4, N5, N6).** Rolls go only to the rows locked and still eligible, and
  the audit lists what was written; a renumbered waitlist position is audited; the preview's
  segments and cost count only what the cap lets through; the merit view's counts and warnings
  leave withdrawn applicants out at once; a safety test pins that `jantrik_admission` has no
  `CREATE` on `public` after the migrations.
- **P4-a20 (review round 2). No lock blocks a foreign key:** the class row and the applicant rows
  P4 locks are taken `FOR NO KEY UPDATE`, so a new application (its foreign key's KEY SHARE on the
  class) never waits on a test operation; that removed a three-way lock cycle with P3's phone
  lock (a 500 from a deadlock). A deadlock (`40P01`) or serialization failure (`40001`) anywhere in
  the API now answers 409 `BUSY` with Retry-After (the lock timeout's answer).
- **P4-a21 (review round 2 N1). A published result is not put back by hand** to SUBMITTED or
  SHORTLISTED (409 `TEST_RESULT_PUBLISHED`): the next rebuild would undo a move-up the applicant
  may already have been told about. Withdraw, reject and approve stay allowed.
- **P4-a22 (review round 2 N2, recorded, not changed).** An SMS the worker has taken (passed its
  relevance check, provider call in flight) is still QUEUED; if a republish keeps the status and a
  new run starts in that window, the applicant can get the same result twice. Closing it needs a
  SENDING state in the shared SMS pipeline (all purposes), which is beyond P4: a rare duplicate
  of the same news.
- **P4-a23 (review round 2 N3, N4).** The rolls' audit lists `{applicationId, roll}` in roll order;
  a run's `skipped` means "not queued": over the cap, or no longer owed when the run reached them.
- **P4-a24. The migration `20261117300100_admission_test` was edited in place** after the first
  review (`results_built_at`). No database outside scratch and CI ever applied it; any that applied
  the earlier version must be recreated (Prisma would refuse the changed checksum).

## Sprint 1, P6: notices and broadcast (2026-11-17)

Built during the unattended day run of 2026-11-17 from the P6 plan (PR #15,
`docs/plans/sprint-1-p6-notices.md`) with its recommended defaults P6-A to P6-N and its split
(P6a notices, P6b broadcasts). Decisions taken alone, each the safest option:

- **P6-a1. Notices have no `SCHEDULED` status** (P6-A as recommended): visibility is computed
  from `status`, `publish_at` and `expires_at` when read; no job. Publishing again moves a
  scheduled notice's time; a live notice cannot be "published" again (409 `NOT_EDITABLE`).
- **P6-a2. A publish time more than a minute in the past is refused** (422
  `SCHEDULE_OUT_OF_RANGE`), not treated as "now": a past date is a mistake in the form.
- **P6-a3. Targets on a `STAFF` notice are refused** (422 `TARGET_INVALID`) rather than ignored,
  and a target section must be a current-year section of the target class (sections belong to a
  year; one of another year would match no child).
- **P6-a4. The expiry is a last day** in the form (the notice leaves the board at the end of that
  day, Asia/Dhaka); the API stores the instant. It must be after the publish time (422
  `EXPIRY_INVALID`); an unchanged past expiry does not block other edits.
- **P6-a5. Only ACTIVE, not deleted children count** for a guardian's targeted notices and for the
  read counts (a child who left no longer brings their class's notices).
- **P6-a6. Audit entries hold the body's length, not the body** (a notice can be 5 000
  characters; the title, audience, targets, pin and expiry are recorded).
- **P6-a7. The dashboard card shows for staff and guardians** below the role's own cards, from
  the same query as the board (no extra request when both are open).
- **P6-a8. The Playwright spec signs in staff only** (owner and teacher by password): the demo
  guardians' OTP budget (one code a minute, 5 per 15 minutes) is already shared by other specs.
  Guardian visibility is covered by the API tests.
- **Plan and code differences:** the plan's `/notices/new` and `/notices/[id]/edit` live under
  `/notices/manage/` (one layout sends the management texts only to OWNER/ADMIN pages); the
  manage page lists notices as rows rather than a table (it works at 390 px without scrolling
  sideways).

Changed after the review of #25 (round 1, nits only):

- **P6-a9. The unread count's cache has a per-person read version** bumped after a read commits,
  instead of deleting the entry (a count computed just before the read could otherwise be cached
  again, stale, for 2 minutes).
- **P6-a10. An edit keeps the targets the notice already had** without the current-year check; new
  targets are still checked. An edit locks the notice before reading what the audit records.
- **P6-a11. The board excerpt is cut at 200 characters as people see them** (grapheme clusters:
  a Bangla conjunct or a multi-code-point emoji is never split; round 2).
- **P6-a12. The per-person read version expires after an hour** (set with the increment), longer
  than any count cached under it (round 2).

P6b (SMS broadcasts), taken alone:

- **P6-b1. Editing a scheduled broadcast puts it back to DRAFT** (its job stops by itself): the
  admin previews and schedules again, so the cap, the count and quiet hours are all checked again.
- **P6-b2. A draft can be cancelled too** (status CANCELLED): broadcasts are never deleted, so this
  is how an admin tidies one away.
- **P6-b3. A job that runs early or inside quiet hours delays itself** (BullMQ `moveToDelayed`
  on the same job id) and moves `scheduled_at` and the `notices:due` score to the new time; the
  sweep remains the safety net.
- **P6-b4. Who is "without phone":** a student with no guardian phone of the chosen kind (no
  primary guardian phone for `PRIMARY_GUARDIANS`), or a staff member with no login phone.
- **P6-b5. The relevance check sends a queued broadcast SMS only while the broadcast is `SENT`**
  (P6-L is ready: a later "stop" only has to change the status).
- **P6-b6. The composer's prefix is the institute's registered name** (`MeContext.tenant.name`),
  not the profile's short name (P2): the name is always there, and the admin may edit it.
- **P6-b7. The Playwright spec composes and previews but does not send:** CI runs at any hour, and
  inside Dhaka's quiet hours a send is refused by design. Sending, the cap, quiet hours and the
  job are covered by the API tests with a fake clock.

Changed after the review of #26 (round 1; each must/should fix with a test seen failing first):

- **P6-b8. The preview's token is what the admin confirms (must-fix B1).** It hashes the text, the
  recipient kind, the targets, the notice, the recipient count, the segments and the cost; send
  and schedule must present it with the count, and anything changed since (another tab, another
  admin, a new rate) is 409 `PREVIEW_CHANGED` with the new segments and cost. Before, only the
  count was compared: a draft edited after its preview could go out at three times the cost.
- **P6-b9. A broadcast found more than 3 hours late expires instead of sending (B3)**, measured from
  its stored time (a quiet-hours wait moves that to 08:00): new status `EXPIRED` with
  `{lateMinutes}`, on the OWNER/ADMIN dashboard for 3 days; a new preview and send is needed.
  The sweep and heal-on-read still re-add such jobs; the job then expires them.
- **P6-b10. Lost SMS jobs of a sent broadcast are re-added (B4):** after a send, and whenever its
  job runs again, the jobs of its QUEUED SMS are re-added (job id = the SMS id, so existing jobs
  are untouched) before its due entry is dropped; a failure keeps the entry and retries. Not
  built: a general sweep for QUEUED SMS of other purposes whose job was lost (single SMS rely on
  the after-commit add, as before P6); a follow-up if wanted.
- **P6-b11. Broadcast SMS have a lower queue priority (B5):** BullMQ takes jobs without a priority
  (login codes, receipts, absent SMS) before prioritised ones, so a large broadcast never delays a
  login code.
- **P6-b12. Quiet hours hold each broadcast SMS too (B8):** an SMS still waiting at 21:00 is delayed
  (still QUEUED) until 08:00 by the SMS worker, never cancelled. Other purposes are unchanged.
- **P6-b13. The send job retries with backoff; the sweep replaces a failed job (B2); the due entry is
  dropped only if no new schedule changed it meanwhile (compare-and-delete on its score, B7).**
  B7's race is narrow and has no deterministic test.
- **P6-b14. One grouped query counts the SMS of a page of broadcasts, with an index on
  `sms_logs (tenant_id, related_id)` (B6).**
- **P6-b15. Segment counts never split a character (N3).** `smsLength` (shared by every SMS cost)
  now counts parts the way gateways split them: a GSM-7 extension character or an emoji at a part's
  end starts the next part. In that rare case the count (and the cost shown in fee reminders and
  exam results too) is one higher than before; otherwise unchanged.
- **Small ones:** a text of spaces only is 422 `SMS_EMPTY` (N1); the job re-reads who scheduled it
  under the row lock and runs again for a new scheduler (N2); dashboard snippets are cut at whole
  characters (N4).
- **The migration `20261117410100_sms_broadcasts` was edited in place** (the `EXPIRED` value, its
  CHECKs, the index). Only scratch and CI databases had applied it.

Changed after the review of #26, round 2 (each should-fix with a test seen failing first):

- **P6-b16. A scheduled broadcast is not sent when it became much dearer (SF1, money; for you to
  confirm).** The audience is resolved again at send time (S19), so the confirmed token cannot
  cover it: when the real cost exceeds the confirmed one by more than 10% and by more than one SMS,
  nothing is sent (`COST_CHANGED`, on the dashboard; a new preview and confirmation is needed).
  Within that margin it is sent and its real cost is stored and shown next to the previewed one.
  Alternative: always send (as before) and only show the difference.
- **P6-b17. The lateness limit counts from the time the admin chose (SF2).** A wait for quiet hours
  no longer overwrites it; a broadcast that would go out more than 3 hours late expires instead.
  With 3 hours and quiet hours of 11, every quiet-hours wait now expires (a job found at 23:20 for
  20:30 is not sent the next morning); the early-run wait is unchanged.
- **P6-b18. A broadcast that was never sent can be edited back into a draft (N-a)**, rather than a
  "copy to a new draft" action: simpler, and nothing was sent, so no money history is lost (the
  audit keeps the old status and reason).
- **P6-b19. Opening the broadcasts list re-adds the jobs of sent broadcasts' SMS still QUEUED 10
  minutes later, outside quiet hours (N-c).** Stopping a sent broadcast is a follow-up (P6-L).
- **P6-b20. Fee reminders and exam result SMS get the bulk priority too (N-d):** they still queue
  one by one with the same rules; only their place behind single SMS changes.
- **P6-b21. The send job's person cannot be chosen by the app login (found by the merge check
  with P1-J8, fixed at the rebase, 2026-11-27).** The job signs its context as
  `sms_broadcasts.scheduled_by_id` and checks that person's roles; `jantrik_app` could write that
  column, so an SQL injection in one person's request could have a broadcast sent as another admin
  of the institute. Now two triggers (migration `20261117410200`) hold, for a request (a signed
  person): a row it leaves `SCHEDULED` is scheduled by that person; it sets the scheduler only to
  itself or clears it; it changes a `SCHEDULED` broadcast's targets only if it scheduled it. So an
  injection can neither name someone else nor edit, retarget or bring back (UPDATE, or INSERT … ON
  CONFLICT) a broadcast another person scheduled (the review's round 1 found the first trigger
  covered only writes of the column itself). Every app path already works this way: scheduling and
  send now set the caller; editing goes back to `DRAFT` before the targets change; cancelling and
  the job's outcomes leave `SCHEDULED`. The approach of P1-J8k (`student_imports.created_by_id`):
  no new role, no `.env` line, no API change. Like P1-J8k, a context with no person (only the
  worker and server code sign one) is not checked.
  - **Review round 2 (must-fix, fixed with a two-connection test):** the targets check locks the
    broadcast `FOR SHARE` by its id, so a target change racing the scheduling transaction waits
    for it and is then refused, instead of changing the audience of a broadcast its scheduler
    already confirmed. An API test now has a second admin cancel, edit and send a broadcast the
    first admin scheduled.
  - **Recorded (review round 2):** the platform routes (`InstituteProvisioning.inTenant`) and the
    fallback of `TenantAccessService.inTenant` run as `jantrik_app` with an institute and no
    person, so an injection there would not be checked by these triggers (P1-J8k has the same
    gap; none of those paths builds SQL from request input). The job also reads the audience at
    send time (enrolments, guardian phones, the current year, memberships), which `jantrik_app`
    can write: an injection could redirect a scheduled text to other phones within the 10 %
    cost check (S19 resolves the audience at send time; P1-J10).
  - **Only with #20:** before P1-J8, an injection can still set `app.user_id` itself, so the
    triggers are a barrier only once #20 is merged. The merge order already puts #20 first; #26
    must not go to production before #20.
  - **Recorded, not changed (P1-J10):** `cancelled_by_id`, `created_by_id` and the Redis due set
    give no such power (nothing acts as those people; only the API writes Redis). Inside its own
    institute, `jantrik_app` can still insert `memberships`, `audit_logs` and `sms_logs`, so this
    protects whom the job acts as, not SMS sending as such. P1-J8k has the same editing gap: a
    colleague can still change the rows, mapping and status of an import that runs as its uploader
    (already recorded under P1-J8q).
- **Recorded only (N-e, N-f):** the edited migration `20261117410100_sms_broadcasts` needs fresh
  databases wherever its earlier version was applied (only scratch and CI here); its new index on
  `sms_logs` is created without `CONCURRENTLY`, fine before launch.

## Test year from the test clock (day run 2026-11-27)

Branch `test/test-year-from-clock`, one PR, test-only. Decided by the agent alone (the owner was
away); each can be changed in review.

TY-1. **The test year is the test clock's calendar year, taken when the institute is made.** The
API's `createTenant`/`school` and the db package's `createTenant` give the institute the
calendar year of today in Asia/Dhaka: the FakeClock's date when the test installed one
(`createHarness({ clock })`), otherwise `todayIn` (the db tests have no clock). A FakeClock test
that makes an institute with its clock moved gets that day's year (devices-retention makes its
institutes with the clock 800 days back). A test with a fixed clock of its own
(admission-functions' `p_now`) takes its years from that clock. The next, last and other years a
test creates are counted from the institute's year (a leap year at least two years on, +10, +14),
so they never meet it. To change: take the year once per harness instead.

TY-2. **Reports that never look back before the year's start get a year that began months ago.**
The attendance trend and absence streaks stop at the current year's start (product behaviour,
kept). With a calendar year their tests fail from 1 to about 30 January, so they use
`school(h, { yearAroundToday: true })`: the year begins on the 1st of the month three months back
and lasts a year, as `feesSchool`'s always has. To change: move those tests onto a FakeClock.

TY-3. **Dates that depend on neither the year nor today are left as written:** holidays, the
admission test's date, birth dates, the rows of the db RLS and constraint tests, format checks
such as `'31/12/2026'`, and years that are never created (2029/2030 in a refused range, 2050 in a
refused copy).

TY-4. **Not changed: the test phones run out in about May 2028 (F-6).** The counter of unique test
phones never goes behind a clock that started on 1 November 2026 at one number a second, so the
clock alone uses up the 49 million numbers around 21 May 2028. From then every test that makes a
user stops with F-6's message (recreate the test database and move the start date). It is the one
way left for the suites to fail as dates pass; changing it changes how test phones stay unique,
so it is left for the owner. Suggested: move `EPOCH_MS` forward with a fresh test database, or
count from the database's highest test phone instead of the clock.

TY-5. **The date simulation is not part of the repo.** The "as if it were that date" runs (a
Postgres under libfaketime, Node's `Date` moved by the same offset) used the coordinator's scratch
tools; the PR says how to run them. Committing them would add tooling to a test-only change.

## Sprint 1, P7a1: gateway accounts (day run 2026-11-27)

Online payments, part 1 ([payments.md](payments.md)): the gateway account table, the credentials
key, the SSLCommerz client and a fake SSLCommerz, the owner's account API and page, and the two
owner commands. No money moves yet. Built with the approved plan's recommended defaults for the
decisions it touches: **P7a-A** (two PRs; this is the first), **P7a-J** (the method mapping),
**P7a-K** (payer fields in the client's request; filled by P7a2), **P7a-L** (৳10 to ৳5 lakh
constants), **P7a-M** (on only after a passing test; the test is a query for a transaction that
never existed; saving switches it off), **P7a-P** (never deleted), **P7a-S** (the base URL override
outside production only). The rest are P7a2's. Taken alone during the run (owner away), each the
safer option:

- **P7a1-x1. `SSLCOMMERZ_BASE_URL` only names a fake on this machine:** outside production it must
  be `http://127.0.0.1:<port>`, `http://localhost:<port>` or `http://[::1]:<port>` (the plan only
  refused it in production). The API tests point it at `http://127.0.0.1:9`, where nothing listens,
  unless a test starts the fake, so no test can reach SSLCommerz by accident.
- **P7a1-x2. The ciphertext is left out of every Prisma read** unless a query names it
  (`CLIENT_OMIT`, as `users.password_hash`), on top of the plan's code scan: a service that does
  not name the column never holds it, even with a bare `findFirst()`.
- **P7a1-x3. Who saved the credentials may be empty when a command loaded them**
  (`payments:load-sandbox` audits with no person): the CHECK is "credentials, hint and time
  together; a person only with a time" instead of the plan's "both NULL or both set". Tests alike:
  a result and its time together, who asked only with a time.
- **P7a1-x4. Saving credentials clears all three `last_test_*` columns** (the plan named the result
  only), so the test CHECK holds and an old result never sits next to new credentials.
- **P7a1-x5. A failed test while the account is on switches it off** (recorded, audited with
  `enabled: false`). The database requires a passing last test while on; the alternative, keeping
  the old `OK` and hiding the failure, would show the owner a stale state.
- **P7a1-x6. The test job records nothing** if the person who asked is no longer the owner
  (checked before and after the call) or if the credentials were replaced while it ran (the row's
  `credentials_updated_at` must be the one it read): a result always belongs to what was tested.
- **P7a1-x7. A malformed save is a 400** (the API's validation pipe, which lists paths and never
  values), where the plan's table said 422. Store ID: 1 to 50 of `[A-Za-z0-9_-]` (trimmed);
  password: 1 to 100 printable ASCII characters without spaces (never trimmed).
- **P7a1-x8. The client never follows a redirect** (a 3xx is `HTTP_STATUS`: it could carry the
  password elsewhere) and reads at most 256 KB. A session `FAILED` is `AUTH_FAILED` when its reason
  mentions credentials, else `INVALID_REQUEST`; the free text is dropped. A validation answer for
  another `val_id` than the one asked is `BAD_RESPONSE`.
- **P7a1-x9. A JSON number where SSLCommerz documents a string counts as missing:** an amount sent
  as a number is "not a well-formed amount" (P7a2 will review it as `AMOUNT_MISMATCH`), a numeric
  `risk_level` is `HIGH`. Nothing is read through a float. The smoke run shows what the sandbox
  really sends.
- **P7a1-x10. The payer page check:** https on `sandbox.sslcommerz.com` or another
  `*.sslcommerz.com` host on port 443 (no login part); with the fake, exactly the fake's origin.
- **P7a1-x11. The smoke command skips with exit 0** when either sandbox variable is missing (it is
  not a failure), and refuses production with exit 1. It also asks once with a wrong password, to
  see SSLCommerz's answer for bad credentials (the test connection's mapping); nothing else.
- **P7a1-x12. `tsx` joins the API's dev dependencies** (the version the workspace already uses) to
  run the three scripts (`payments:sandbox-smoke`, `payments:load-sandbox`, `payments:fake`); no
  new package. The scripts are type-checked and linted with the API.
- **P7a1-x13. The database-backed credentials tests live in
  `apps/api/test/payments-credentials.e2e-spec.ts`**, not a `src` spec: the code scan forbids
  naming the column anywhere under `apps/api/src` but the service.
- **P7a1-x14. The account row is created on the first save;** reading the page creates nothing
  (no row: "not set up").
- **P7a1-x15. The fake for Playwright** listens on `127.0.0.1:4090` with store `jantrikfake01` /
  `jantrikfake01@ssl`; the suite's API gets `SSLCOMMERZ_BASE_URL` pointing at it and
  `API_PUBLIC_URL=http://localhost:4000`.
- **P7a1-x16. Screenshots:** the Playwright spec checks the page's layout and saves bn 1366 and
  390 px screenshots to its test output (CI artifacts). None were taken locally: this day run does
  not run a browser locally.
- **Recorded only:** the IPN address is shown from P7a1, but its route comes with P7a2 (pasting it
  into the SSLCommerz panel early is harmless). Key rotation is not built (`key_version` 1).

### P7a1 after the review (round 1)

No must-fix. Fixed: the test job locks the account row before it decides, and a result that is
not `OK` always sets the account off (an "enable" committed while a test ran could otherwise stay
on next to a stale passing test); the code scan also reads `apps/api/scripts` and fails on the
table's name in raw SQL. Recorded, not changed:

- **P7a1-x17. No database rule ties a passing test to the current credentials** (`last_test_at >=
credentials_updated_at`): with several servers, clock differences could refuse a valid "turn
  on". The service's guard (a test of replaced credentials records nothing) stays.
- **P7a1-x18. The payer page host check stays `*.sslcommerz.com`** in sandbox mode (P7a1-x10);
  narrow it to the hosts the owner's smoke run shows, if wanted.
- **P7a1-L1 (an older problem, every route):** a malformed JSON body gets a 400 whose message
  quotes part of the body back to its sender (Nest's body parser). Not logged, and the web app
  never sends malformed JSON, but a global filter with a fixed message would be cleaner; a
  follow-up of its own.

### P7a1 after the review (round 2)

No must-fix. Fixed, each with a failing test first:

- **P7a1-x19. The last failure is cleared by new credentials and by a passing test.** Saving
  credentials clears `last_failure_code` and `last_failure_at` in the same update that switches
  the account off; a test that passes clears them too. Before, a `CREDENTIALS_UNREADABLE` stayed on
  the page after the owner had saved the store again and its test had passed. No CHECK ties the
  two columns to any other (only to each other), so nothing else changes.
- **P7a1-x20. Each ciphertext names its credentials version, which a trigger alone sets**
  (migration `20261117500100_payment_credentials_version`, after P7a1's and before P7a2's).
  `jantrik_app` may write the ciphertext and the AAD had no version, so an SQL injection inside
  the institute (any role's request) could copy an older ciphertext of the same row back, e.g. a
  store a former owner once saved, and it still decrypted: once P7a2 moves money, payments would
  go to that store. Now `credentials_version` is 0 for a new account without credentials, 1 for
  one inserted with them, and one up whenever the ciphertext changes (unchanged by any other
  update); the app has no UPDATE on it and the trigger replaces an INSERT's value. The AAD is
  `payments:<provider>:<tenantId>:<accountId>:v<version>`. Saving locks the row, encrypts as its
  version + 1 and checks the version the update stored; reading uses the row's version. A
  ciphertext put back is `CREDENTIALS_UNREADABLE`, never the old store. Choices: the lock is
  `FOR NO KEY UPDATE` rather than `FOR UPDATE` (the lock the update takes anyway; it does not block
  a foreign key check on the row, as `FOR UPDATE` would); a
  ciphertext saved before this migration (development databases only) names no version, reads as
  unreadable and is saved again; no CHECK ties the version to the ciphertext, so the migration
  needs no backfill on those rows.

Tests added that pass as the code stood (`payments-account.e2e-spec.ts`): an account that is on and
then fails its test ends up off, audited `{ test, enabled: false }` (P7a1-x5); unreadable
credentials give `ERROR` and `CREDENTIALS_UNREADABLE` through the job without asking SSLCommerz;
"turn on" committed while SSLCommerz is asked is switched off by a failed result, and "turn on"
sent while the result is being recorded waits for the job's row lock and then finds no passing
test. Recorded, not changed:

- **(a) `enabled` and `last_test_*` are writable by an SQL injection inside the institute** (any
  role's request, as `jantrik_app`), within the CHECKs (on only with credentials and a last test of
  `OK`). The same gap as every other table the app writes: P1-J10, role-aware database rules later.
- **(b) The payer page host check accepts any `*.sslcommerz.com` host** (P7a1-x10, x18). Narrow it
  to the hosts the owner's sandbox smoke run shows, before any guardian is sent there (P7a2).
- **(c) Production checks the key only for its length** (at least 32 characters, no example marker,
  not equal to another secret): nothing measures its strength. Nor does it refuse
  `NODE_TLS_REJECT_UNAUTHORIZED=0`, which would switch off certificate checks for the calls to
  SSLCommerz. Both belong to the production environment checks (docs/deploy.md).
- **(d) With several workers, the test result recorded last wins:** two tests of the same
  credentials running at once each record theirs, and the later commit stays (each is a real
  answer from SSLCommerz, and each is audited).
- **(e) P7a2's `settle` must compare `tran_id`:** the validation answer's `tran_id` must be the
  payment's own before anything is settled (the client refuses an answer for another `val_id`,
  P7a1-x8, and returns the answer's `tran_id` for its caller to compare).

## Sprint 1, P7a2: checkout to receipt (day run 2026-11-27)

Online payments, part 2 ([payments.md](payments.md)): guardians pay chosen dues in full through
SSLCommerz's page (the fake in every test), the return and the IPN reach the database through one
definer function under the new NOLOGIN role `jantrik_payments`, every payment is confirmed with
SSLCommerz's validation API, and one decision table posts it or sends it to review. Stacked on
P7a1. Built with the approved plan's recommended defaults for every decision it touches: **P7a-B**
(the role and the definer function), **P7a-C** (documented addresses recorded and given a large
rate budget, never enforced), **P7a-D** (`verify_sign` not checked), **P7a-E** (paid on the
checkout day), **P7a-F** (one payment in progress per child for 60 minutes), **P7a-G** (voidable;
the intent back to review with `VOIDED`; one live payment per intent), **P7a-H** (another
`tran_id`'s `val_id` sends the named intent to review with no money on it), **P7a-I** (the
`bank_tran_id` as the TrxID with its own format), **P7a-J** (the method mapping), **P7a-K** (the
payer's fields), **P7a-L** (৳10 to ৳5 lakh), **P7a-N** (returns by POST or GET), **P7a-O** and
**P7a-R** (validated money posted whatever happened after the checkout), **P7a-Q** (no retry of a
failed session), **P7a-T** (P7b's statuses created now), **P7a-U** (the same receipt SMS),
**P7a-V** (no collector in the daily closing). S22 and S23 hold as approved: anything risky or
mismatched waits for review and is never posted automatically. Taken alone during the run (owner
away), each the safer option:

- **P7a2-x1. An amount (or any unknown key) in the checkout body is a 400**, the API's
  validation pipe (as P7a1-x7), where the plan's test said 422. Nothing from the body is used but
  the due ids, the amount the guardian was shown and the request id.
- **P7a2-x2. The money facts come only with their `val_id`, and once it is set none of them
  changes** (a CHECK and the guard trigger), stronger than the plan's "each written once": a fact
  missing from one validation can never be filled in from another.
- **P7a2-x3. A voided gateway payment cannot stay on its intent:** the gateway payment's deferred
  check also runs on the void (the plan had it on insert only), so a void that skipped the hook is
  refused by the database rather than leaving a `PAID` intent without a live payment.
- **P7a2-x4. The payer page CHECK allows plain http only on `127.0.0.1`/`localhost`** (the fake
  SSLCommerz of the tests and Playwright, refused in production by `SSLCOMMERZ_BASE_URL`'s rule);
  the API's host check is unchanged.
- **P7a2-x5. The fee module reads nothing of the payments tables:** the payments module registers
  `FeeOnlineHooks` at start (the counter's pending dues, the guardian's `online`, a gateway
  receipt's online part, the void). Without the module nobody can pay online and a gateway payment
  cannot be voided. FeesModule now also exports `FeeDuesService` and `FeeMobileService` (the
  guardian check).
- **P7a2-x6. What SSLCommerz is sent about the payer is ASCII:** the guardian's English name as the
  institute recorded it (else "Guardian"), the phone in local form, `noreply@jantrik.com.bd`, the
  institute's English address (else `N/A`), city and postcode `N/A`, country Bangladesh. A Bangla
  name is not sent (as "School fees" is sent in English, P7a1).
- **P7a2-x7. An IPN's status stays in its fields** (its `outcome` column is empty), an IPN
  without a well-formed `tran_id` is malformed (200 OK, nothing stored), and a RETURN row always
  names an intent (a CHECK).
- **P7a2-x8. The way back from the gateway is marked** (`?from=gateway` on the 303): the page then
  never sends the guardian to the gateway again, even when the return was over its limit and the
  payment still looks READY; it shows "confirming" and asks again.
- **P7a2-x9. `confirm` asks the query API** when there is nothing left to validate and the intent
  is still open (also after a made-up `val_id`), or when a signal without a `val_id` arrived after
  the last query (a late payment); once per job, up to three rounds for signals that arrive while
  it runs. The plan said "when there is none"; this also closes a failed return that carried a
  `val_id` of a failed attempt.
- **P7a2-x10. An unmatched IPN whose validated `tran_id` is one of ours** queues that intent's
  `confirm` instead of being marked `UNMATCHED` (the money is then posted or reviewed through its
  own intent).
- **P7a2-x11. A `tran_id` mismatch whose `tran_id` is no intent of this institute** also marks the
  VALIDATE event `UNMATCHED` (P7b's queue sees money with no intent), besides the named intent's
  `TRAN_ID_MISMATCH`.
- **P7a2-x12. A review also records the mismatches found** (an intent already in review, or a late
  success, gets e.g. `AMOUNT_MISMATCH` next to `LATE_SUCCESS`), so the person reviewing sees them.
- **P7a2-x13. A strange fact is stored as nothing, never fails the job:** a `store_amount` above the
  amount, a `currency_type` over 10 characters, a `bank_tran_id` over 100 characters or with spaces
  leave that column empty on the intent (and keep the reason it was not posted); the event keeps
  the reported value (at most 100 printable characters).
- **P7a2-x14. The init job fails an intent whose account was switched off meanwhile**
  (`ONLINE_PAYMENTS_OFF`, no call to the gateway, not recorded as the account's failure).
- **P7a2-x15. Online payments in the collections report** (by collector) are one "Online
  (SSLCommerz)" line, so the rows still add up to the total and no guardian appears as a
  collector; the CSV by method names every method (P7a-V carried over to the report).
- **P7a2-x16. Signal bodies are read by the module's own reader** (a flat form of at most 16 KB,
  read before the app's parsers); JSON, a larger body or a nested form is malformed.
- **P7a2-x17. The listed sources** are the five addresses SSLCommerz's docs have named (sandbox
  `103.26.139.87`, live `103.26.139.81`, `103.132.153.81`, the older sandbox `144.76.92.216`,
  `144.76.92.241`): a listed one only gets the larger budget.
- **P7a2-x18. The heal** also asks about a `CREATED` intent more than a minute old (nothing to
  validate: a query finds nothing and changes nothing), once a minute per payment.
- **P7a2-x19. `create-roles.sh` now checks `jantrik_admission` too** (it created the role but its
  checks did not list it), with `jantrik_payments`; `restore.sh` requires both.
- **P7a2-x20. Another guardian of the child cannot abandon a payment** (404; the plan said "the
  payer only"); they see it, without its gateway page.
- **P7a2-x21. The payer page must be `https://sandbox.sslcommerz.com` itself** (the review of
  P7a1, P7a1-x18): no other `*.sslcommerz.com` host is accepted now that guardians are sent there.
  If the owner's sandbox smoke run shows the payer page on another host, that host is added by
  name; until then such a session fails (`BAD_RESPONSE`) and nobody is sent anywhere.
- **P7a2-x22. `jantrik_payments` may run `app_verified_context()`:** every table's
  `tenant_isolation` policy applies to it, and an INSERT checks both permissive policies (a SELECT
  under `USING (true)` drops the other), so the role must be able to evaluate the verified context.
  It returns the caller's own: in the function's empty context, none. Granted by the function's
  owner (`SET ROLE jantrik_auth`), in the access migration; pinned in the role's privilege
  snapshot.
- **Recorded only:** a gateway payment's request id is its intent's id, so P7b's "apply again after
  a void" needs a request id of its own. Playwright was not run locally (CI runs it; the
  screenshots are its artifacts). Nothing called SSLCommerz: every test used the fake.

### P7a2 after the review (round 1)

No must-fix. P7a1's review round 2 was merged in first (each credentials ciphertext names its
trigger-owned version, P7a1-x20): nothing in P7a2 builds an AAD or writes the ciphertext itself
(every test saves credentials through the API, so through `PaymentCredentialsService`), so
nothing else changed. Fixed, each with a failing test first, taken alone during the run (owner
away), each the safer option:

- **P7a2-x23. No per-payment count before a signal is stored.** The first fix of the validation
  flood gave each payment a signal budget at the signal routes (10 an hour from anyone but
  SSLCommerz, whatever the address, and 10 of SSLCommerz's own). The automated security review
  of that fix (medium, denial of service): anyone with the `tran_id` (every guardian of the child;
  it is in the return URL) could spend the count the payer's own browser return depends on, so the
  honest payer's return was refused and "paid" waited for the IPN or a query. Replaced: a signal
  is refused only by the per-address limits (and the per-institute one for unlisted IPNs), as
  before; the payer's return is stored whatever others sent (a test sends 25 forged returns from
  25 addresses first). The bound lives where the gateway is asked (x24).
- **P7a2-x24. `confirm` bounds what signals make it ask SSLCommerz.** While the payment is open, at
  most **3** new `val_id`s are validated directly **per round** (those SSLCommerz's listed
  addresses brought first, then the oldest; each `val_id` once), and at most **10 an hour per
  payment** for the `val_id`s anyone but SSLCommerz brought, another **10** for those its listed
  addresses brought, so a flood never spends the real IPN's (Redis, counted in the job). The rest
  are left to the query by `tran_id`, which is never refused and is authoritative: it lists every
  attempt, so it answers for every signal stored before it was asked (such a `val_id` is
  validated only if the query lists it as a successful attempt). Once the payment is closed (paid,
  in review, failed, cancelled, expired), no `val_id` is validated directly: a new one makes the
  job query, and only a listed one is validated (a second payment: a `DUPLICATE` event). A query
  is recorded at the time it was asked, so a signal that arrives while SSLCommerz answers is not
  taken as answered for. The review's probe (40 returns with made-up `val_id`s, 46 validation
  calls) now makes at most 10 validations of made-up `val_id`s an hour per payment and at most one
  query per job; the payer's genuine return is recorded and posted (`payments-settle`).
- **P7a2-x25. An intent never lets go of a live payment** (`payment_intents_paid_check`, at
  commit): a live gateway payment that names an intent must be the one that intent holds as
  `PAID`; only the void (in the same transaction) lets it go. Before, an update could move `PAID`
  to `NEEDS_REVIEW` with `VOIDED` and no payment while the payment stayed `ACTIVE`. Edited in the
  P7a2 migration itself (the PR is a draft; only scratch and CI databases ran it).
- **P7a2-x26. A fail or cancel return closes a payment only when the query lists a failed or
  cancelled attempt** (and no successful or pending one); the signal's word when the query lists
  it, else the gateway's. Before, a forged return with only the `tran_id` (even by GET: an
  `<img>` link) closed a payment whose payer was still on the gateway's page whenever the query
  found nothing yet, and the real payment then waited for review as `LATE_SUCCESS` instead of
  getting its receipt. "Nothing found" now stays open for P7b's expiry (and the heal keeps asking).
  The fake SSLCommerz already lists the `CANCELLED` attempt of a session cancelled on its page, so
  the guardian's cancel still ends in "not paid" (an API test drives the fake's page through to a
  new checkout).
- **P7a2-x27. A `PENDING` answer settles nothing:** that `val_id` is validated again, from a later
  signal or once the query lists it as successful. Every successful attempt the query lists is
  validated until its money has been seen (an earlier `PENDING` or `INVALID` answer included).
  Before, a payment first answered `PENDING` was never validated again and never posted.
- **P7a2-x28. A gateway payment is its intent's money** (`fee_payments_gateway_check`, at commit):
  a live gateway payment has the intent's `amount_paisa`, its `bank_tran_id` as `trx_id` and its
  `priced_on` as `paid_on` (the app can change none of the three afterwards, on either row). The
  review committed a ৳0.01 gateway payment for a ৳1,000 intent. P7b's "apply again" after a void
  posts the same money (the same `bank_tran_id`, the voided payment no longer live), or changes
  this rule in its own migration.
- **P7a2-x29. Playwright, the cancelled payment** (CI: the test hung for 2.5 min, then 8.7 min on
  its retry, until the job's 20-minute limit): the accountant's password login was followed at
  once by a navigation, so the login could be cut off and `fees-search` never appeared, and
  `fill()` had no timeout of its own (the 90 s test plus the OTP cooldown the helper waits out).
  The retry then found the first attempt's payment still in progress (`child-online-continue`
  instead of `child-online-open`, with no timeout either). Now the login waits for the dashboard,
  every action and navigation in the P7a2 block fails within 30 s, and a payment an earlier
  attempt left at the gateway is continued. Reasoned from the CI log only (Playwright cannot run
  here: its ports are the developer's).

Tests added that pass as the code stood (`payments-settle.e2e-spec.ts`): the counter taking the
same due while `settle` posts, at once (one is posted, the other refused or in review, never
both); one `bank_tran_id` on two payments (the second a `DUPLICATE` review); two dues with only
the second changed (`DUES_CHANGED`); a due cancelled meanwhile (`DUES_CHANGED`); a perfect
validation for a payment already in review, through the IPN route (recorded, never posted). The
three-settles-at-once test now also counts the calls to `recordPayment` (one) and the receipt SMS
(one): with the student's and the intent's locks removed from `settle` it fails (checked by hand;
the payment count alone could not tell, as the unique index refuses the extras).

Recorded, review round 1 (not changed):

- **(a) An SQL injection inside the institute** (any role's request, as `jantrik_app`) can write
  the money facts on an open intent, insert `VALIDATE` events, and choose `priced_on`,
  `expires_at` and the payer on INSERT. This only ever blocks automatic posting (a review, a
  `DUES_CHANGED` from a wrong snapshot, a `val_id` written once), never makes `settle` post:
  `settle` posts only from the validation API's own answer, read under the intent's row lock, and
  the database ties the payment to the intent (x25, x28). The same gap as every table the app
  writes: P1-J10 (role-aware database rules later).
- **(b) Two institutes sharing one SSLCommerz store** see each other's money as `UNMATCHED` (the
  unmatched check validates the `val_id` with this institute's credentials: the same store says
  VALID, and no intent of this institute has that `tran_id`). P7b must never apply such money
  as-is: it may be another institute's.
- **(c) Queries are not counted per payment:** `confirm` asks the query API at most once per job
  (signals for one payment queue one job at a time), so a slow, steady flood from many addresses
  can still make about one query per signal it sends, bounded by the per-address limits. Each
  query lists only real attempts and posts nothing by itself.
- **(d) After a real failed attempt**, a forged fail or cancel return can still close a payment
  whose payer is trying again on the gateway's page (the query then lists `FAILED`); the later
  success waits for review as `LATE_SUCCESS`. No money risk; matching the return's `val_id` to the
  listed attempt would close that too, but whether SSLCommerz sends one on a failed return is not
  documented (the smoke run can show it).

### P7a2 after the review (round 2)

No must-fix: the final review (a fresh reviewer, the whole PR) found no path that posts twice,
posts without our own successful validation, or posts to the wrong institute, student or due.
Fixed, each with a failing test first, taken alone during the run (owner away), each the safer
option:

- **P7a2-x30. Another payment's `val_id` brought only by signals anyone can send leaves the
  payment open.** This narrows P7a-H for forgeable signals only. _Approved by the owner
  (28 Nov 2026)._ Every guardian of the child has the `tran_id`, and any real `val_id` of the store
  will do. A forged return (`GET …/return/<tranId>/success?val_id=…`, the review's probe P5) sent
  the payment in progress to `NEEDS_REVIEW` with `TRAN_ID_MISMATCH`. The payer's genuine payment
  was then never posted, and P7a cannot resolve reviews. Now, when every signal that brought that
  `val_id` is a return or an IPN from an address SSLCommerz does not list:
  - the validation is recorded as a `VALIDATE` event, marked `UNMATCHED` when no intent of the
    institute has that `tran_id` (P7b's queue; S23 keeps it from posting);
  - the payment stays as it is, and the payer's own validation still posts it.

  From SSLCommerz's listed address, from our own query, or from both in one round: P7a-H as
  before (review). Choices:
  - Unlisted IPNs count as forgeable too (the reviewer named returns): anyone can post one, and
    the attack would otherwise just move to the IPN route.
  - Another intent's money is not marked `UNMATCHED`, as before: it posts through its own intent,
    and P7b must not apply it here.

- **P7a2-x31. UNATTEMPTED and EXPIRED, as our query lists them, close a payment only past the
  session's lifetime.** SSLCommerz's query documents only VALID, VALIDATED, PENDING and FAILED,
  so a real cancel may be listed as UNATTEMPTED or EXPIRED. It then stayed in "confirming" with no
  way out, and a new checkout got 409 `PAYMENT_IN_PROGRESS`, for up to 60 minutes.
  - **The first fix** counted them as over at once. The automated security review of it (medium)
    pointed out that a forged return makes us ask while the payer is still on the gateway's page,
    where UNATTEMPTED is simply true. That was round 1's finding again (x26): the payer's real
    payment then waits for review as `LATE_SUCCESS`.
  - **Now:** with a fail or cancel return, or an IPN that said so, they close the payment only
    once the intent's `expires_at` has passed (an hour after the checkout, P7a-F). No shorter
    gateway session timeout is recorded, so this is the longer, conservative value. The closing
    word is the signal's: CANCELLED for a cancel, FAILED otherwise. FAILED and CANCELLED close
    as before (x26). Never a signal alone, and never a validation answer (it names no `tran_id`
    we could compare).
  - **Before that**, "confirming" offers its payer "give up this payment", then the sheet to
    start again, with a line that SSLCommerz shows no payment. This needs our own query, asked
    after the last return or IPN, to list nothing paid or pending (`noLiveAttempt` on the payment
    view). It is the payer's own abandon: anyone else gets 404 (x20).
  - A query's statuses are recorded in a fixed order, the live ones first, so the page's reading
    is never cut off at 40 characters.
- **P7a2-x32. One query per payment every 10 seconds** (`pay-query:<intent>`): at most 6 a
  minute, 360 an hour. Before (round 1's recorded note (c)), a slow flood from many addresses made
  about one per job, and a signal promoting a job delayed by its backoff skipped the wait.
  - A job that finds the slot taken is not refused. The same job is moved back to BullMQ's
    delayed set until the slot frees (at most 10 s), and that is not counted as an attempt.
  - A signal that promotes it meanwhile finds the slot still taken and asks nothing.
  - Cost: under a flood that has spent the other validation budget, a payer's return without the
    IPN waits up to 10 s for the next query. The IPN has a budget of its own.
- **P7a2-x33. CI: the guardian calendar's 7.9 minutes** (`reports.spec.ts`, 1.7 s on #36). The
  cause was the demo guardian's OTP budget, not the payments: 5 codes a phone per 15 minutes,
  where a request the 1-minute cooldown refuses still counts (`RateLimiter.consume`).
  - **The count** in run 46013055262: the window opened at 14:09:57 with the dashboard spec's
    sign-in. Then fees-mobile (14:13), then P7a2's two Playwright tests: the second asked 4 s
    after the first, was refused by the cooldown but counted, and asked again a minute later.
    That made five.
  - **The wait:** the calendar's sign-in at 14:17:06 was the sixth. The helper waited out the
    window (it ended at 14:24:57; the test finished at 14:25:00).
  - **Ruled out:** measured through the API with a payment open (a test now pins it), no guardian
    read asks SSLCommerz or waits for a job.
  - **Fix:** the P7a2 block signs in once, on one page shared by its two tests (serial), so the
    demo guardian uses four codes in the window, with one spare for a retry. At the end it gives
    up any payment a failed attempt left in progress, through the API with the page's own token
    (no further code).
  - **Also:** "heal on read" now queues its job after commit without the read waiting for it.

Fixed without a decision of their own (each with a failing test first):

- A `val_id` that SSLCommerz's listed address brought stays on that address's budget when the
  payer's return carries it too. Before, the return's entry overwrote it, so after a flood the
  real IPN's `val_id` waited for a query.
- A round stops validating `val_id`s directly once a validation posts the payment or sends it to
  review. The query's own list is still validated in full, so a second payment is a `DUPLICATE`
  event.

Tests added that pass as the code stood: a query listing a FAILED and a PENDING attempt together
(the pending one wins: nothing closes, and "start again" is not offered). The reviewer's other
two missing tests are the x30 tests (`TRAN_ID_MISMATCH` from an unlisted return) and the x31
tests (UNATTEMPTED and EXPIRED, during the session and after it).

Recorded, review round 2 (not changed):

- **(a) x30's order:** once a forged `val_id` has been validated, a later listed IPN carrying it
  is not validated again (its answer was final), so it does not send the payment to review. A
  genuine IPN never carries another `tran_id`'s `val_id`; the `UNMATCHED` event is in P7b's queue.
- **(b) "Start again" from "confirming"** may give up a payment whose money SSLCommerz had not
  listed yet. That money then waits for review as `LATE_SUCCESS`: never lost, never posted twice
  (S23). The page offers it only after our own query found nothing paid or pending.
- **(c) Past `expires_at`, a payment that no signal closes stays open** until P7b expires it.
  A new checkout is allowed by then anyway (P7a-F counts only unexpired payments).
- **(d) Playwright was not run here** (its ports are the developer's). The CI fix is reasoned
  from run 46013055262's timings and the OTP limits; CI shows it.

## Sprint 1, P7b: reconciliation and review queue (day run 2026-11-27)

Online payments, part 3 ([payments.md](payments.md)): SSLCommerz is asked about every online
payment by our `tran_id` at +5 min, +30 min, +2 h and +25 h (and once more at +7 days for one still
pending), healed after a Redis loss by a sweep, the nightly fee run and heal on read; the review
queue where an OWNER or ADMIN applies the money to chosen dues, records it as refunded outside the
app, or dismisses what holds no money; online money in the daily closing, a report and the
dashboard. Stacked on P7a2. S22 and S23 hold as approved: nothing in P7b posts money without a
person deciding, except a reconciliation that finds a payment passing every check, exactly as an
IPN would (through `confirm` and `settle`). Built with the plan's recommended default for every one
of **P7b-A to P7b-O**: A (a query answer only finds `val_id`s; the validation API decides), B (the
sweep, the nightly per-institute re-queue, heal on read), C (`payment_signal_reviews`), D (OWNER
and ADMIN decide; ACCOUNTANT reads and checks), E (money ends only applied or refunded outside; a
remainder recorded as refunded in the same action; dismiss only without money, after a fresh
check), F (the receipt dated the day SSLCommerz took the money), G (`CURRENCY_MISMATCH` refunded
only), H (money items never applied), I (refunds outside the app), J (posted payments asked only at
+25 h), K (`EXPIRED` at +25 h, one more query at +7 days), L (the online line in the
whole-institute closing only), M (the dashboard count and a tab badge, no SMS), N (no undo of
"refunded outside"), O (events kept for ever). Taken alone during the run (owner away), each the
safer option:

- **P7b-x1. Only a person's decision moves an intent out of review, in the database**
  (`payment_intents_resolution_guard`): the plan had the decision columns written only in that
  move; the trigger also refuses the move without a decision, so no job can ever post or close an
  item in review (S23).
- **P7b-x2. Back in review, the decision is cleared from the row by the same trigger** (a void of
  an applied payment, a success after a dismissal); P7a's `settle` and void hook are unchanged, and
  the audit log keeps the earlier decision.
- **P7b-x3. "Money" is a validated `val_id`:** money whose amount SSLCommerz did not report as a
  well-formed amount (P7a2-x13) can be refunded outside (its amount stays unknown, NULL) but never
  applied (422 `AMOUNT_UNKNOWN`) or dismissed. Apply is also refused when the `bank_tran_id` is not
  a usable TrxID (422 `TRX_ID_UNUSABLE`), or when that bank transaction is already a live payment
  (409 `TRX_ID_USED`, so a duplicate is never posted twice), or when it is more than the money (422
  `AMOUNT_EXCEEDS_MONEY`).
- **P7b-x4. A money item (UNMATCHED or DUPLICATE) is dismissed only as a repeat record** of money
  held elsewhere (an intent holds the same `val_id`, or another item records it and was not itself
  dismissed), else 422 `HAS_MONEY`; the plan's table offered "dismiss" for every money item, but
  each one is validated money and P7b-E says money is never dismissed. A deferred trigger checks the
  same at commit. With one SSLCommerz store shared by two institutes, each would see the other's
  money as UNMATCHED: here it can only be recorded as refunded outside (never applied, P7b-H).
- **P7b-x5. Every decision needs a note** (3 to 500 characters), apply included, and there is one
  note per decision: apply's `refundOutside` carries only the reference, and the note also says how
  the rest was given back (the plan had a second note for the refund).
- **P7b-x6. A live gateway payment and its `PAID` intent are matched in the database** (TrxID,
  amount, day), at commit and from both sides: `fee_payments_gateway_check` is redefined in P7b's
  migration (with the P7a2 review's match as the coordinator described it: settle's payments carry
  the intent's amount on its checkout day) and adds applied payments (the applied amount, on a day
  from the checkout day to the day recorded); `payment_intents_payment_match` checks the same when
  an intent changes. **Merge point:** P7a2's own fix to that function lands in its migration
  `20261117510100`; P7b's `20261117520000` redefines it afterwards, so the merge must keep the
  stricter union of both (P7b's applied branch included).
- **P7b-x7. Security review of P7b, finding 1 (write skew):** two dismissals of the two records of
  one payment at once could each see the other standing. The commit-time check now takes an
  advisory lock on `(institute, val_id)` before it reads, and the API takes the same lock before it
  inserts; a two-connection test shows one wins.
- **P7b-x8. Security review of P7b, finding 2 (the match from the intent's side):** the deferred
  `payment_intents_payment_match` (above), and the guard requires `PAID` → `NEEDS_REVIEW` to drop
  the payment and `NEEDS_REVIEW` → `PAID` to bring a new one (the CHECKs already implied both; the
  trigger says so first).
- **P7b-x9. Reconciliation's due times are counted from the intent's creation** (the plan said
  "after init"; the init job follows within seconds), so the sweep, the nightly run and the heal
  compute the same times from the row.
- **P7b-x10. Reconciliation validates only what the query lists** as VALID or VALIDATED whose
  `val_id` is not decided (a `VALIDATE` event saying VALID or VALIDATED; one that said PENDING is
  asked again), at most 5 per step; `val_id`s from signals stay `confirm`'s (with its own budget,
  P7a2's review), so nobody's made-up `val_id` costs a validation call here.
- **P7b-x11. Steps 1–3 close an open intent past its hour only when every attempt the query lists
  ended unpaid in a documented status** (FAILED, CANCELLED, EXPIRED, UNATTEMPTED; CANCELLED when
  each was cancelled); no attempt at all, a PENDING one or an undocumented status waits for +25 h.
  This matches the P7a2 review's rule for `confirm`.
- **P7b-x12. A close by reconciliation is audited with no person** (`{ status, by: 'RECONCILE',
step }`), as the nightly dues run is.
- **P7b-x13. "Check now" over its once-a-minute budget answers 429** (the plan said 202); the page
  says it was asked less than a minute ago. The answer arrives on `lastCheck`.
- **P7b-x14. The nightly re-queue runs for every institute the fee run visits, before its FEES
  check**: validated money is posted even with fees switched off (P7a-O).
- **P7b-x15. A count route for the fee tabs' badge**, `GET /fees/online-payments/review/count`
  (not in the plan), so every fee page does not load the whole queue.
- **P7b-x16. The report's charges cover all the money SSLCommerz validated for the day's
  payments** (`received`: amount, the store's share, charges), whatever happened since: SSLCommerz
  keeps its charge when a payment is later voided or refunded. The row also counts open and
  dismissed payments, so the columns add up to the started ones.
- **P7b-x17. The payment day when SSLCommerz sent no `tran_date`:** the day its validation was
  recorded; any day is kept between the checkout day and today (P7b-F).
- **P7b-x18. The closing's `online` is present for every whole-institute closing** (zeros on a
  quiet day); the page shows the card only when something happened.
- **P7b-x19. HTTP codes:** apply answers 201 with the receipt (as the counter); refunded outside
  and dismiss answer 200 with the item.
- **P7b-x20. Tests and the fake:** the fake SSLCommerz's payer page gains a **Risky** button
  (paid, reported with `risk_level` 1) for the browser test; the API test harness drops the payments
  queue's delayed jobs when a test file closes its app and removes the sweep's scheduler (tests call
  it); P7a2's heal-on-read test uses an intent 2 minutes old (it was 5, when reconciliation's first
  query now runs); a P7a2 database test's "applied again" now writes a decision; the closing test
  voids on the same day (a voided payment's void is never changed).
- **P7b-x21. P7a files edited** (small): `confirm.service.ts` (`validate` public for
  reconciliation), `checkout.service.ts` (the schedule once the session is made),
  `fee-online-hooks.ts` (the nightly re-queue and the dashboard count), `fee-dues.processor.ts`,
  `fee-collection.service.ts` (the online line), `fee-reports.service.ts` (`onlineToReview`), and the
  tests above. No P7a1 or P7a2 migration was edited; `PaymentCredentialsService` and
  `secrets.ts` were not touched.
- **P7b-x22. The nightly re-queue skips a step that already ran** (found in self-review, fixed
  test-first): an open payment whose latest due step already ran gets only its later steps, so
  one that stays open after +25 h (SSLCommerz listing a success its validation API does not
  confirm: never closed when in doubt) is not asked about every night; staff can still check it.
- **Recorded only:** Playwright was not run locally (CI runs it; the screenshots are its
  artifacts). Nothing called SSLCommerz: every test used the fake. The browser test used the
  seeded child `SHS-2026-0002` (as P7a2's does); since review round 1 it has its own (P7b-x33).

### P7b after the review (round 1)

P7a2's review round 1 was merged in first (`bd95464f`): its migration ties a live gateway payment
to its intent's money (P7a2-x28) and keeps an intent from letting go of a live payment (P7a2-x25);
`confirm` validates at most 3 new `val_id`s a round within hourly budgets, closes only when the
query lists a failed or cancelled attempt, and validates a `PENDING` one again. Fixed, each with a
failing test first, taken alone during the run (owner away), each the safer option:

- **P7b-x23. The merge: the stricter union.** P7b's migration redefines
  `fee_payments_gateway_check` after P7a2's: every P7a2 rule for a payment `settle` posts (the
  intent's amount, its `bank_tran_id` as the TrxID, paid on `priced_on`), and the applied branch
  only for an intent a person applied (`applied_paisa`, written only by that decision: the applied
  amount, a day from the checkout day to the day recorded, in taka, x28). P7a2's
  `payment_intents_paid_check` is not redefined and stands. Reconciliation follows `confirm`: at
  most 3 new `val_id`s a step (was 5; `confirm`'s bound per round), and its `QUERY` event is
  recorded at the time it was asked, so a signal that arrives while SSLCommerz answers is still
  `confirm`'s to take.
- **P7b-x24. A void after a partial apply keeps the refund** (finding 1, must-fix). ৳1 200 in
  review, ৳800 applied and ৳400 refunded outside, then the payment voided: the way back to review
  cleared the refund, so the whole ৳1 200 could be applied again (records of ৳1 600 for ৳1 200).
  Now only the applied part and the decision are cleared; `refunded_outside_paisa` and
  `refund_reference` stay ("refunded outside" is final, P7b-N), never shrink and never lose
  their reference (the guard trigger), and an intent in review may hold one below its validated
  amount (the CHECK). The money still to decide is the validated amount less what was refunded:
  apply refuses more (`AMOUNT_EXCEEDS_MONEY { moneyPaisa }`), a further remainder is added to the
  refund (a new reference replaces the old on the row; the audit keeps both), "refunded outside"
  records the whole amount (the audit names the rest). The staff view gains
  `refundedOutside { amountPaisa, reference }` (the card shows "Already refunded outside"; the
  dialogs offer only the rest) and the report counts the refund, the rest as to check.
- **P7b-x25. One payment is one item, refunded outside once** (finding 2). `settle` (and the
  unmatched check) record every validation, but give a `val_id` a review reason only the first
  time, under its advisory lock (`PaymentEventsService.record`), so an IPN's confirm racing "check
  now" or step 4 no longer makes two items of one second payment. A refund outside of a record
  whose money another record already refunded is 409 `ALREADY_REFUNDED` (it can be dismissed as a
  repeat), of money an intent holds 409 `HELD_BY_PAYMENT` (decided on that intent); the database
  checks both at commit (`payment_review_event_check`, under the same lock).
- **P7b-x26. A live gateway payment is never detached from its intent** (finding 3, P1-J10): the
  reviewer's probe (an applied intent moved back to review "voided" with its payment live, then
  refunded outside) is refused at commit by P7a2-x25 after the merge; no new rule was needed. The
  probe is a database test.
- **P7b-x27. A decision names the signed person** (hardening a, as P1-J8k and P6-b21): when a
  request's context signs a person, `resolved_by_id` on an intent leaving review and on a money
  item's decision must be that person (triggers); a context with no person is not checked.
- **P7b-x28. A refunded item's amount is its event's** (hardening b): `amount_paisa` is the
  event's `amount` read as the API reads it (at most 7 digits and 2 decimals), or NULL exactly
  when that was not well-formed (checked at commit).
- **P7b-x29. Applied only in taka, in the database too** (hardening c): the applied branch of the
  match requires `validated_currency = 'BDT'` (P7b-G), from both sides.
- **P7b-x30. An undocumented query status is UNKNOWN** (hardening d): an attempt in a status
  SSLCommerz does not document (the client's `OTHER`) makes the check `UNKNOWN`, not
  `NO_SUCCESS`: nothing closes on it before +25 h, a dismissal is refused (`CHECK_FIRST`), and at
  +25 h it expires with the +7 day query, as `PENDING` does. The page says "an attempt in a state
  SSLCommerz does not document".
- **P7b-x31. Money items in the online report** (hardening e): a second payment (`DUPLICATE`) on
  its payment's start day, money of no payment of ours (`UNMATCHED`) on the day it arrived; each
  payment's money once (by `val_id`; a dismissed repeat record or money an intent holds is not
  counted again); in received (amount, store share, charges), in "to check" while undecided, in
  refunded outside once refunded. So received = paid + to check + refunded outside.
- **P7b-x32. The nightly re-queue and the heal leave out, in the query, what has nothing to
  run** (hardening f): an open payment past +25 h whose +25 h step ran, a posted one whose +25 h
  query ran, an expired one whose +7 day query ran; the heal reads only payments whose latest due
  step has not run. Before, 500 payments that stay open (never closed when in doubt) filled the
  batch every night and crowded out newer ones.
- **P7b-x33. The browser test has its own child and guardian, and signs each person in once**
  (CI, run 46019544785: the spec failed after 12.9 s, its retry after 1.4 min, and P7a2's happy
  path after it took 8.1 min and failed). Replayed through the API on the e2e seed, every step
  works. The cause, as P7a2-x33 found: the demo phones' sign-in codes, 5 per 15 minutes, counted
  even when the 1-minute cooldown refuses one; both specs signed the same guardian in, so the
  later sign-ins waited out the window. Two more risks of this spec, fixed with it: a staff
  `passwordLogin` followed at once by a `goto` can be cut off (the race of P7a2-x29), and sharing
  Tahmid (`SHS-2026-0002`) took one of his three owed dues per attempt, where payments.spec needs
  two. Now:
  - its own child, Rakib (`SHS-2026-0104`, `DEMO.rakibGuardian`: no other spec signs in as his
    father), the money applied to a month ahead (his own dues stay), the items picked by their
    intent id, a payment left at the gateway continued;
  - one sign-in per person for the file, in `beforeAll`, on pages its two tests share (serial),
    each staff sign-in awaited on the dashboard; the counter's calls use the accountant page's
    own token. Across both payment specs no phone signs in more than 4 times (the owner 4, by
    password; the admin 2; the accountant 2; Rakib's father once);
  - `afterAll` gives up any payment left in progress with the guardian page's token;
  - every action, navigation and wait bounded at 30 s; an API test replays the flow. Playwright
    was not run locally (its ports are the developer's).
- **P7b-x34. P7a2's round 2, merged: reconciliation follows x26 and x30 to x32.**
  - The `val_id`s it validates come from its own query, so they are trusted (x30: only forgeable
    signals leave a payment open).
  - Steps 1–3 close an open payment past its hour only when every listed attempt ended unpaid
    and one is FAILED or CANCELLED (`FAILED`, else `CANCELLED`), as `confirm` closes (x26). A
    session listed only as UNATTEMPTED or EXPIRED is left to a fail or cancel signal (`confirm`
    closes it past `expires_at`, in the signal's word, x31) or to step 4's expiry. Before (P7b-x11)
    they closed it too, as `FAILED`, and P7a2's x31 test caught the race: an intent initialised an
    hour after its creation runs steps 1 and 2 at once, and they closed it before the payer's
    cancel return could.
  - Its `QUERY` event lists the statuses in P7a2's fixed order (the payment page reads the latest
    query, x31).
  - Its queries neither wait for nor take `confirm`'s 10 s slot (x32): its schedule bounds them
    (four steps, +7 days, "check now" once a minute per payment, the heal once a minute per
    institute), and a `confirm` is never held back by a scheduled query.

Recorded, review round 1 (not changed):

- **(a) Tests the reviewer named, passing as the code stands** (`payments-review.e2e-spec.ts`):
  apply and the counter on one due at once (one is recorded; the other finds the due paid, a 404
  `Due not found` from either side, as the counter answers today); a void and a second apply at
  once (never two live payments); a dismissal and a late payment at once (never dismissed with
  money); a refund of an item while its twin is dismissed (one refund, one repeat); `TRX_ID_USED`,
  `AMOUNT_UNKNOWN` (then refunded with no amount) and `TRX_ID_UNUSABLE`; another child's due
  (404, nothing recorded). The report with an apply that has a refund part, and with refunded
  items, is tested with x24 and x31.
- **(b) Steps 1–3 and `confirm` close on the same statuses** since P7a2's round 2 (P7b-x34):
  nothing is left of the difference this note recorded in round 1.
- **(c) The loser of apply against the counter gets 404** (`openDues` finds the due paid), not
  409 `DUES_CHANGED`; the page reloads the item either way. A clearer answer is a fee-module change
  for later.

### P7b after the review (round 2)

The security review's second round (fresh) found no must-fix. Fixed, each with a failing test
first (the reviewer's probes A to F as tests), taken alone during the run (owner away), each the
safer option:

- **P7b-x35. ৳0.00 validated is an unknown amount** (should-fix 1, probe F). SSLCommerz answering
  VALID with `amount` "0.00" left an intent in review that could never leave it: refunded outside
  answered 500 (the CHECK that a refund records the validated amount wanted 0, the one that a
  refund is at least 1 paisa refused it), dismiss `HAS_MONEY`, apply `AMOUNT_EXCEEDS_MONEY`. Now
  `settle` records a non-positive validated amount as NULL (and the store amount with it), as
  hardening b does for money items, and the database refuses 0
  (`payment_intents_validated_amount`). Such money follows P7b-x3: refunded outside with no amount,
  never applied (`AMOUNT_UNKNOWN`) or dismissed. It is still `AMOUNT_MISMATCH`.
- **P7b-x36. The nightly run lists posted payments of the last 72 hours** whose +25 h query has
  not run (was 26; should-fix 2, probe C). The run may come up to 24 hours after a Redis loss, so a
  payment whose +25 h step fell due in between is up to 49 hours old then, and a second payment
  whose IPN was also lost was never seen. 72 hours also covers a missed night; the
  `last_checked_at` filter keeps the list to payments never asked at +25 h.
- **P7b-x37. A listed success whose money is accounted for elsewhere is not this payment's**
  (should-fix 3, probe B). When SSLCommerz lists a payment under our `tran_id` and its validation
  names another, the intent goes to review (`TRAN_ID_MISMATCH`, no money) and the money becomes a
  money item; every later check found it again (`SUCCESS_FOUND`), so the dismissal stayed
  `CHECK_FIRST` while refund and apply said `NO_MONEY`. A check now leaves out of its outcome every
  listed success whose `val_id` a money item records (a `VALIDATE` event with a review reason) or
  another intent holds; the item stays in the queue until a person decides it. "Another intent
  holds it" was added to the reviewer's rule: that money is decided on that intent. Validations
  are unchanged and the `QUERY` event still lists every status. An open payment whose query lists
  only such a success is now expired at +25 h (or closed by steps 1–3 when a failed or cancelled
  attempt is listed too) instead of staying open: its money is recorded and decided elsewhere.
- **P7b-x38. Apply replays a request only while its payment stands** (note A, probe A): a retried
  `clientRequestId` after a void answered 201 with the voided receipt (`replayed`, status `VOID`)
  while nothing was applied. Now only a payment still `ACTIVE`, with the intent `PAID` with it, is
  replayed; otherwise 409 `PAYMENT_VOIDED` (before or after the money is applied again with a new
  request). The dialog says so, reloads and closes.
- **P7b-x39. Money refunded outside as an item is never an intent's too** (note E, probe E): the
  rule "refunded once per `val_id`" was checked only from the item's side. P7b's migration adds
  `payment_intents_refunded_item_check` (deferred, on an update of `val_id` or `status`, under the
  money's advisory lock): an intent holding a `val_id` that an item recorded as refunded outside is
  refused at commit; undecided or dismissed records do not block. `settle` (P7a2's code, changed
  here only for this) reads the same under that lock for an intent holding no money: such money
  sends the intent to review as `DUPLICATE` (and `LATE_SUCCESS` if it had closed) without being
  recorded on it, and is never posted; with x37 a check then finds nothing of its own and the
  intent can be dismissed. No new review reason (no enum migration): `DUPLICATE` reads "money for
  this payment arrived twice".
- **P7b-x40. The report counts each payment once, where it stands now** (note D, probe D):
  "refunded outside" counts payments refunded outside only; a payment applied with a refund part
  is paid, one voided back with its refund kept is in review. The amount refunded outside still
  includes both refunds. For payments the status columns add up to started again (P7b-x16);
  money items (x31) add to in review and refunded outside.
- **P7b-x41. Apply that loses to the counter answers 409 `DUE_COLLECTED { dueIds }`** (note 7):
  "this due was just collected; reload". The test showed the loser's answer was 409 `DUES_CHANGED
{ outstandingPaisa: 0 }`, not the 404 recorded in round 1's note (c): a paid due stays `OPEN`
  owing nothing, and the page then offered "confirm again". Now apply refuses any chosen due (or
  period ahead) that owes nothing on the payment day; the dialog says so and loads the dues again.
  The counter's own loser still answers `DUES_CHANGED` (a fee-module answer, unchanged).

Recorded, review round 2 (not changed):

- **(a) The check that first finds such a payment still says `SUCCESS_FOUND`** (x37): the
  outcome is taken when the query is answered, before its validations record the item; the next
  check ("check now", or the next step) says `NO_SUCCESS`.
- **(b) A money item reported at ৳0.00** shows ৳0 on its card and is refunded with no amount
  (hardening b, unchanged); only an intent's validated amount is NULL in the row (x35).
- **(c) Round 1's note (c) is superseded by x41.** The concurrent apply-and-counter test still
  accepts either side winning; the loser answers 409.
- **(d) Playwright was not run locally** (its ports are the developer's). The web changes are
  the two new error messages and the apply dialog's handling of them; web lint, typecheck and
  build pass. Nothing called SSLCommerz: every test used the fake.

## Sprint 1, P8: documents (2026-11-28)

P8a ([documents.md](documents.md), plan
[plans/sprint-1-p8-documents.md](plans/sprint-1-p8-documents.md)): the layout model and fields,
print geometry, the template tables, presets per institute type (ID cards, admit cards, the
marksheet's bands, the schools' TC and testimonial), the templates API, ID card print data with
the photo batch, and ID card printing on CR80 cards or A4 sheets. The designer is P8b. S3 and S31
stand as approved.

Each of P8-A to P8-P was **built at the plan's default on the owner's go-ahead (28 Nov 2026); the
owner may still change it**:

- **P8-A. The ID card QR waits for P9:** the stable code lives in P9's register; P8 prints the QR
  box empty (the print page says so), so P8 should reach institutes together with P9.
- **P8-B. Every save writes an immutable `document_template_versions` row**; the audit keeps
  version numbers only.
- **P8-C. Artwork is `document_template_assets`:** a kind-bound foreign key to a `DOCUMENT_ASSET`
  file, never deleted while its template exists, at most 8 per template (the upload is P8b's).
- **P8-D. Browser print and "Save as PDF"**, no server PDF.
- **P8-E. OWNER and ADMIN only**; the signature and seal routes stay OWNER/ADMIN (F1 unchanged).
- **P8-F. Presets are listed from the global table for the institute's type** and copied on
  "Add this"; no copy at provisioning, no backfill.
- **P8-G. The app's own four faces**, no uploaded fonts.
- **P8-H. Static text, whitelisted fields, named images or the template's own artwork, QR,
  rectangles, lines**; never HTML, CSS, URLs or scripts.
- **P8-I. Per text: wrap, or shrink to fit down to 6 pt**; still too long, outlined on screen and
  counted before printing.
- **P8-J. At most 100 students a print** (a bigger section in parts), photos 20 a request, scaled
  in the browser.
- **P8-K. A4 sheets:** landscape cards 2 × 5, portrait 3 × 3, butting, crop marks in the margins,
  the long-edge flip by default; short edge, "not mirrored", fronts only and backs only
  selectable.
- **P8-L. "Valid until" is the current academic year's end.**
- **P8-M. An ID card may show** name, code, class, section, roll, group, shift, photo, date of
  birth, blood group and the primary guardian's phone; never the birth registration number or the
  addresses (the TC and testimonial only). The father's and mother's names may be added by each
  institute (P8-x13, the owner's decision of 29 Nov 2026).
- **P8-N. One language per template.**
- **P8-O. Two PRs:** P8a (this), P8b (the designer and artwork).
- **P8-P. The TC and testimonial wordings stay drafts**, to be checked with the owner and one real
  school's papers before release; each institute edits its own copy. P9's fields (date and reason
  of leaving, the board result) are blank lines in them until then. **The owner (29 Nov 2026):
  they stay drafts until real samples arrive.**

Taken alone while building, each the narrower or safer option:

- **P8-x1. Versions keep the locale too** (the plan listed page, orientation, sheet and sides):
  the digits and dates of a reprint follow the version's language, not today's template.
- **P8-x2. An ID card's data never holds the gender or the religion either:** `DocumentDataService`
  sends each student only the fields the kind may print, so the print data matches P8-M exactly.
- **P8-x3. A section's print is its active students of the current year** (by roll, students
  without a roll last); chosen students print in the order given. A section of another year is 404.
- **P8-x4. Admit card and marksheet presets and templates are not listed without EXAMS**, besides
  the 422 `MODULE_DISABLED` on creating, saving, defaulting or restoring one.
- **P8-x5. The request bodies are single objects** (`createTemplateSchema` with three exclusive
  forms, `idCardPrintSchema` with a section or ids): the API's DTOs cannot carry a union.
- **P8-x6. A save's JSON body stays within the API's 100 KB limit** (unchanged): both sides
  together, though the CHECK allows 64 KB each. Real layouts are a few KB; the designer (P8b)
  should warn near the limit.
- **P8-x7. `FileStore.metaMany`** (one query for a print's photo hashes) and
  **`AuthClient.formData`** (the photo batch's multipart answer) were added; nothing else in P2's
  files or the auth client changed.
- **P8-x8. Making a template the default takes the kind's lock first** (a transaction advisory
  lock on the institute and the kind, before any row lock), so two at once take turns: the second
  waits and clears the first's new default. Changed after review round 1 of #41: locking the
  template's own row and then every row of the kind deadlocked two at once (one got 409 `BUSY`).
- **P8-x9. The institute's registered name stands in** for a profile not filled in yet, and the
  common words stand in for a label an institute has no row for.
- **P8-x10. The "New blank" template waits for the designer:** `POST /documents/templates {kind,
page, orientation, name}` exists, but the documents page offers only the presets until P8b.
  Likewise choosing single students: `print-data` takes `studentIds`, but the ID card page offers
  a class and section only (the plan's "or search students" is left for P8b).
- **P8-x11. The web's zod check follows shared modules in folders:** `browser-imports.test.ts` read
  only `packages/shared/src/*.ts`; it now reads `documents/` too, so the print page's helpers are
  checked to load no zod.
- **Not run locally:** Playwright (`e2e/documents.spec.ts` runs in CI: it resets the e2e database
  and uses ports 3000 and 4000). The API, database, shared and web unit tests, lint, typecheck and
  the web build ran locally against a scratch database.

### P8a after the review (round 1)

Review round 1 of #41 found no must-fix. Fixed on the same branch, each test first:

- **Making a default no longer deadlocks** (P8-x8 above).
- **An unchanged save writes nothing** (the same version, no version row, no audit); the versions
  list comes in pages (`?page&pageSize`, 50 by default, at most 100, newest first).
- **Text and names refuse what PostgreSQL cannot store or what only hides text:** C0 controls
  (line breaks and tabs kept in text), DEL, lone surrogates, and the bidi embeddings, overrides and
  isolates (U+202A–202E, U+2066–2069). A layout answers 422 `LAYOUT_INVALID` with the path and
  `invalid_characters`; a name 400. They were a 500.
- **Chosen students who are not active get no ID card** (422 `NOT_ACTIVE` with their ids), as a
  section's print already left them out. Other kinds are unchanged (a TC is for a leaver).
- **The renderer prints only the fields the template's kind may show** (`resolveText` takes the
  kind), besides the API leaving the others out of the data.
- **A section's parts come from the API's own count** (`total`, `parts` of the print data, offered
  on the print page), not from the section's enrolment count, which counts leavers too.
- **Shrink to fit searches the 0.5 pt grid** (binary search) instead of stepping down.
- **A save must name its back and sheet** (`null` for none): zod 4 already refused a body without
  them (400); a test now holds it.

After review round 2 (on the round 1 fixes):

- **Switching part on the print page starts over:** the body is keyed by template, section and
  part, and the image load is keyed by its print data, so Print waits for the new part's photos
  (it came on with part 1's "done" before). A Playwright check holds part 2's photos.
- **The photo throttle's 429 is waited out once** (Retry-After, at most 30 s), and photos decoded
  for one part are kept for the page (`ImageCache`), so going back to a part fetches nothing.
- **The C1 controls (U+0080–U+009F) are refused too**; Bangla with ZWNJ or ZWJ stays allowed.
- **Shrink to fit sets the size it found without measuring again.**

Decided by the owner (29 Nov 2026):

- **P8-x12. Per-person limits on documents:** one person may create 30 templates and save 120
  times in 10 minutes, and ask for photos 30 times a minute (a class of 100 is 5 requests); past
  that, 429 with `Retry-After`. These are on top of the API's 300 requests a minute per person.
  There is no cap on how many templates an institute keeps. **Confirmed by the owner.**
- **P8-x13. Parents' names on ID cards:** P8-M did not name the father's or mother's name, but the
  field table gives `student.father_name_*` and `student.mother_name_*` to every kind, so they
  reach ID card print data. **The owner: allowed on ID cards as optional fields; each institute
  chooses.** As built, this already holds: the fields are offered for ID cards and no preset prints
  them, so a card shows them only if the institute puts them on its own template.

## Madrasa pack, phase 1 (night run 2026-11-29)

Plan: [plans/sprint-2-madrasa-phase-1.md](plans/sprint-2-madrasa-phase-1.md), from the owner's brief
of 29 Nov 2026 (Qawmi classes and Befaq-style results, the Hifz tracker, Hijri dates). The sprint
plan's M-1 to M-28 stay open; where phase 1 needed an answer it took one of these. **Each is
decided alone (night run 29 Nov 2026), for the owner to confirm.** Every Befaq or board default
below is to **verify against a real Befaq marksheet**.

- **MP-1. Only the QAWMI type in phase 1** (M-4 had four). Aliya, Hafizia and Nurani wait; a Qawmi
  madrasa with a Hifz department turns HIFZ on (1b).
- **MP-2. No module key in 1a:** Qawmi classes and results sit in CORE and EXAMS; HIFZ comes with
  1b, where its routes are. No backfill function: `platform_set_module` upserts the row and a
  missing row means "off" (checked on main).
- **MP-3. Labels:** `subject` is new (Qawmi কিতাব / Kitab; the other types বিষয় / Subject) and
  Qawmi's class_level is জামাত / Jamaat. The `teacher` label (Ustad) waits: it would touch staff,
  attendance and exams screens. The student label stays শিক্ষার্থী (M-6's ছাত্র is male-only, and
  girls' madrasas exist).
- **MP-4. No marhala table in phase 1:** jamaats are ordered class levels; docs/madrasa.md lists
  their marhala (verify against a real Befaq marksheet).
- **MP-5. DIVISION results** (M-8, M-9): the band of the percentage of the total; each kitab passes
  on its own pass marks; any failed or absent kitab gives Rasib whatever the average (verify
  against a real Befaq marksheet).
- **MP-6. Band names are data** (`name_bn`, `name_en`, `name_ar` on bands); the band's letter is its
  English name (Mumtaz, Jayyid Jiddan, Jayyid, Maqbul, Rasib) and its key.
- **MP-7. The fail band stays "the band with grade point 0"** (no `fail_letter` column); division
  bands carry ordinal points 4 to 0, never shown.
- **MP-8. `grading_schemes.default_result_mode`** (GPA or DIVISION): the new-exam form gives it to
  the kinds usually graded; class and model tests stay MARKS; editable per exam.
- **MP-9. Merit under DIVISION:** passed first, then total marks, then the lower roll.
- **MP-10. The Qawmi template:** classes 1 to 5, Hifzul Quran, then Mizan, Nahbemir, Hidayatun
  Nahu, Kafiya, Sharhe Bekaya, Jalalain, Mishkat and Dawrah-e-Hadith with their kitabs; every kitab
  WRITTEN 100 with pass marks 33 (Quran and Hifz ORAL 100); bands Mumtaz 80–100, Jayyid Jiddan
  65–79, Jayyid 50–64, Maqbul 33–49, Rasib 0–32. All to verify against a real Befaq marksheet.
- **MP-11. Arabic names:** optional `name_ar` on classes and subjects, at most 120 characters, at
  least one Arabic letter, no control or bidi characters; display only, never searched.
- **MP-12. The demo madrasa `nur-madrasa`** with ATTENDANCE and EXAMS (no fee demo data), on phones
  of its own (0133…, 0183…).
- **MP-13. Three PRs in order a, b, c**, each after the previous one's review.
- **MP-14. HIFZ is free until the S3 billing change:** a module key with the platform switch, but
  no price column or invoice line in 1b (backlog.md, "Module keys … before the first paid
  invoice").
- **MP-15. A halaqa is a section** of a class with the new `tracks_hifz` flag; its teachers are the
  section's teachers.
- **MP-16. The owner's terms:** sabaq, sabqi, amukhta; one live lesson per student, day and kind.
- **MP-17. Positions:** para and page (1–30) on the 15-line mushaf, lines optional (verify with a
  Hafizia).
- **MP-18. Quality:** four fixed levels (ভালো, মোটামুটি, দুর্বল, আবার শোনাতে হবে); a scale per
  institute later.
- **MP-19. Lessons are voided with a reason** by OWNER/ADMIN, never deleted; a teacher edits within
  the attendance edit window.
- **MP-20. Para states** (IN_PROGRESS, MEMORIZED): a sabaq marked "completes the para" sets
  MEMORIZED in the same transaction; staff may set a state by hand.
- **MP-21. No Hifz SMS in phase 1**; guardians see the app.
- **MP-22. Who:** the halaqa's teachers write their halaqa; OWNER/ADMIN any, and void; guardians
  read their own children (404 otherwise).
- **MP-23. Hifz assessments and the completion certificate** wait.
- **MP-24. Hijri conversion:** Umm al-Qura month data kept in `packages/shared` (generated once
  from ICU and tested against it for every day), never ICU at run time (devices differ, and its
  Bangla era word is wrong); past the table, no Hijri date is shown.
- **MP-25. The Bangladesh base** is Umm al-Qura's date of the previous day (Bangladesh usually
  starts a month a day after Saudi Arabia; verify with the Islamic Foundation's announcements),
  then the institute's −1, 0 or +1.
- **MP-26. Where Hijri shows:** the dashboard, the attendance register's day, holidays and the
  guardian's dashboard; on by default for QAWMI (type data), off for the other types.
- **MP-27. Not in phase 1:** Hijri holidays, a platform month confirmation, Hijri fees.
- **MP-28. `calendar_settings`** is a new table (at most one row per institute), defaults in code
  until an admin saves.
- **MP-29. e2e safety:** the demo madrasa's people use phones no spec uses; no spec counts
  institutes or types (checked).
- **MP-30. Plan and build in one run**, as the owner's brief asks (CLAUDE.md wants approval first):
  each PR stays a draft for the owner.

### Madrasa pack 1a after the review (round 1)

Review round 1 of #47 found two must-fixes (an English "Subject" for institutes made before the
subject label key, and the Labels screen's raw `setup.labelKey_subject`), a weak type-key scan and
five small fixes; all are fixed on the same branch, each test first. Two choices were new, **each
decided alone (night run 29 Nov 2026), for the owner to confirm**:

- **MP-31. `TYPICAL_EXAMS` stays keyed by type for now.** The stricter institute-type scan (every
  key as a word in any case, comparisons and string tests on a type, the shared and database
  packages too) finds the dashboard timeline's usual exam months keyed `NCTB_SCHOOL_BN` /
  `NCTB_SCHOOL_EN` (`packages/shared/src/dashboard.ts`, on main before this pack). It is allowed by
  name in the scan, with the theme preset names (in theme code only) and the generic institute-name
  words of the password rule; moving it into template data is in backlog.md.
- **MP-32. Percentages are cut to two decimals, not rounded** (every result mode): 399.98 of 500
  shows 79.99%, never 80% beside a Jayyid Jiddan compared exactly, and no percentage shows more
  than was earned (as GPA's TRUNCATE, #38). A coaching model test's 66.666…% now shows 66.66
  instead of 66.67. Snapshots published before keep their stored value.

The rest followed the reviewer's wording: `/me/context` fills missing label keys from the
institute's type (no backfill for any future key); Arabic names need an Arabic letter (the same
letter ranges in the API and the database CHECK) and refuse every control, format (bidi marks,
zero-width characters, the byte order mark, the Arabic letter mark) and separator character; Bangla
and English band names refuse the bidi marks, separators and the byte order mark but keep Bangla's
joiners; merit ties with missing rolls share their place (a bug on main); the new-exam form waits
for the grading schemes; the DIVISION report card's footer spans its two last columns.

### Madrasa pack 1b: the Hifz tracker (night run 2026-11-29)

Built from the plan's PR 1b section (MP-14 to MP-23 above). Where the plan left a choice open,
each of these was **decided alone (night run 29 Nov 2026), for the owner to confirm**:

- **MP-33. A para can be set back to "not started".** `hifz_para_state` has NOT_STARTED as well as
  IN_PROGRESS and MEMORIZED (the plan had two): rows are never deleted (no DELETE grant), so a
  correction needs a state for "not started". A missing row still means not started.
- **MP-34. A para keeps its hand state apart from the one shown** (changed in review round 1,
  below): `hand_state` / `hand_memorized_on` hold what was set by hand, and the shown state is the
  further of that and what the live sabaq lessons give (a completing sabaq: MEMORIZED, named in
  `completed_by_lesson_id`; a covering one: IN_PROGRESS). So a fixed or voided sabaq takes back
  only what it gave, and a hand state is never lost. "Completes the para" means the sabaq's last
  para (`para_to`).
- **MP-35. A sabaq names both pages** (the API and a CHECK); sabqi and amukhta may be whole paras
  (no pages).
- **MP-36. Weak** is a hand mark or a last revision (sabqi or amukhta) heard WEAK or "hear again",
  computed, so hearing the para well clears it. The overview looks at the last 90 days of
  revisions; the student's page at all of them.
- **MP-37. Lessons may be written on weekly off days and holidays** (many Hifz madrasas hear every
  day); the pace still counts working days only. The edit window, weekly off days and holidays are
  the attendance settings' (their defaults when ATTENDANCE is off).
- **MP-38. Pace and projection:** 20 pages a para and 15 lines a page (verify with a Hafizia), the
  last 28 days from the first sabaq, the projection as a month in calendar days, none past 20
  years.
- **MP-39. A module that is off answers 403**, as the module guard does for every module (the plan
  said 422 `MODULE_DISABLED`, which only the documents presets use).
- **MP-40. HIFZ is shown as "free for now"** on the platform's institute page (`UNPRICED_MODULES`);
  no price column, invoice line kind or plan field until the S3 billing change (MP-14). The
  billing test pins that an institute with HIFZ on gets no HIFZ line.
- **MP-41. The ustad's day needs the server to open.** Drafts are kept on the phone, counted on the
  connection screen and sent when the day opens again or the connection is back; unlike the
  attendance register, the day does not open from its draft alone.
- **MP-42. The class dialog shows the Hifz switch only while HIFZ is on** (module data, not the
  institute type); the API accepts `tracksHifz` on any class at any time.
- **MP-43. Demo:** five Hifz students in the madrasa's halaqa (three new, guardians
  `01831000113`–`01831000115`) and 15 working days of lessons; Playwright signs in as the ustad
  (`01331000002`) and Anas's father (`01831000111`), phones no other spec uses.

### Madrasa pack 1b after the review (round 1)

Review round 1 of #53 found no must-fix, four should-fix bugs (a stale day on the ustad's phone,
a sabaq's IN_PROGRESS that a fix or void never took back, a computed "weak" made permanent by the
para dialog, a prefill that stayed in a finished para) and seven nits (a lock-order deadlock
through the foreign-key check, racing copies of one save, an unaudited new para row, a voided
retry shown heard, a page count, the para row's key without the student, a test that never
voided); all are fixed on the same branch, each test first. Choices that were new, **each decided
alone (night run 29 Nov 2026), for the owner to confirm**:

- **MP-44. The shown para state is the further of the hand state and the lessons** (MP-34 as
  changed): NOT_STARTED < IN_PROGRESS < MEMORIZED. A hand NOT_STARTED therefore gives way to a
  live sabaq covering the para; the way to undo a lesson's effect is to fix or void the lesson.
- **MP-45. After para 30 the sabaq prefill offers nothing** (the plain form, para 1 page 1), and a
  para counts as finished for the prefill from page 20 on or after a completing sabaq.
- **MP-46. A "today" day left open checks the server's today** on return to the tab and every 5
  minutes, and loads the new day once it has passed (it stops writing to the old one first).
- **MP-47. The phone remembers its last 5 unanswered submission ids per lesson** (also in the
  draft) to tell its own lost save from someone else's change, as the marks drafts do.

### Madrasa pack 1c: Hijri dates (night run 2026-11-29)

PR 1c builds MP-24 to MP-28 above ([calendar.md](calendar.md)). These came up while building it;
**each is decided alone (night run 29 Nov 2026), for the owner to confirm.**

- **MH-1. Month names as Bangladesh writes them.** bn in the Islamic Foundation's spelling
  (মুহাররম, সফর, রবিউল আউয়াল, রবিউস সানি, জমাদিউল আউয়াল, জমাদিউস সানি, রজব, শাবান, রমজান,
  শাওয়াল, জিলকদ, জিলহজ), era হিজরি; en as Bangladesh's newspapers write them (Muharram, Safar,
  Rabiul Awal, Rabius Sani, Jamadiul Awal, Jamadius Sani, Rajab, Shaban, Ramadan, Shawwal, Zilqad,
  Zilhaj), era AH, not the Saudi or ICU transliteration (Jumada al-Akhirah, Dhu al-Hijjah).
- **MH-2. The table covers 1440–1480 AH** (11 Sep 2018 to 21 Jun 2058). Earlier days show no Hijri
  date (with the Bangladesh base the first day shown is 12 Sep 2018); no screen in phase 1 shows a
  date before that. A test fails from 2048, ten years before the end.
- **MH-3. Owners and admins** read and change the setting (`GET/PUT /setup/calendar`, module CORE);
  everyone else reads it only through `/me/context`. Any institute may turn it on or off: the
  type's value is only the default.
- **MH-4. No "back to the type's default".** Once saved, the institute's choice stays, as the
  student code settings do. The adjustment is kept while the date is switched off.
- **MH-5. Where it shows**, as MP-26: a third pill on the dashboard (the principal's hero, the
  teacher's and the guardian's greeting), after the register's full date, and under each holiday's
  dates (the start's, or start – end for a range). Not on printed documents, receipts, report
  cards or SMS in phase 1.
- **MH-6. An unchanged save writes nothing** and is not audited (as the appearance settings).
- **MH-7. The plan's sample line** "… · ৮ জমাদিউস সানি ১৪৪৮ হিজরি" for 29 Nov 2026 was a slip: Umm
  al-Qura says 19 Jamadius Sani, so Bangladesh shows the 18th (the test pins it).
- **MH-8. No seed change:** the demo madrasa shows the Hijri date from its type's default; the seed
  writes no calendar row.
- **MH-9. One Hijri date per Gregorian day.** The Hijri day traditionally starts at Maghrib
  (sunset), so after sunset it is already the next Hijri date. The app maps each Gregorian day to one
  Hijri date, as newspaper mastheads do, and never changes it at sunset.

## Seeding after a merge: `pnpm db:prepare` (night run 29 Nov 2026)

Decided alone (night run 29 Nov 2026), for the owner to confirm:

- **The root `db:seed` and `db:reset` rebuild first, not `pnpm install`.** Both run
  `pnpm db:prepare` (turbo builds `@jantrik/shared`, cached when nothing changed, then
  `prisma generate`). There is no root `postinstall`: the Docker image runs `pnpm install` with
  only the package manifests copied, so a build there would fail, and a merge without a reinstall
  would still leave stale builds. To change: add a `postinstall` and make the Dockerfile install
  with `--ignore-scripts`.
- **`pnpm platform:admin` builds the db package first** (it runs `dist/`). Checked that a password
  piped to `--password-stdin` still reaches the CLI whole. Production is unchanged: it runs
  `node dist/cli/main.js` in the migrate image. To change: drop the `turbo run build` prefix.
- **`db:seed` does not apply migrations.** After a merge that adds migrations, `pnpm db:deploy`
  (or `pnpm db:reset`) is still needed before `pnpm db:seed`. To change: add `pnpm db:deploy` to
  the root `db:seed`.
- **The package scripts stay raw** (`pnpm --filter @jantrik/db db:seed`): the e2e setup calls it
  after `pnpm build`. CI's backup job calls the root `pnpm db:seed`, so it now runs the prepare
  step too (a few seconds).

## Madrasa pack, phase 2: donations and boarding (night run 2026-11-29)

The plan is [plans/sprint-2-madrasa-phase-2.md](plans/sprint-2-madrasa-phase-2.md) (PR 2a builds
donations; 2b, boarding, follows after the reviews). Money: Tier C, only the owner merges. **Each
decision below is decided alone (night run 29 Nov 2026), for the owner to confirm.** The plan's
table gives the reasons.

**Donations (2a):**

- **MD-1.** A module key `DONATIONS`, switched on by the platform (HIFZ's pattern); no backfill.
- **MD-2.** Free until the S3 billing change (`UNPRICED_MODULES`; no price column, no invoice line).
- **MD-3.** Fund kinds: ZAKAT, LILLAH, SADAQAH, GENERAL, CONSTRUCTION, HIDES, OTHER.
- **MD-4.** ZAKAT and LILLAH are always restricted (a CHECK); any other fund may be made
  restricted; a restriction is never lifted, by anyone (a trigger, also for the owner role).
- **MD-5.** The usual funds: যাকাত তহবিল (Z), লিল্লাহ তহবিল (L), সাধারণ দান (G), made by one
  button when missing; other funds (Qurbani hides, construction) are added by the institute.
- **MD-6.** A receipt prefix per fund (1–4 capital letters), unique per institute, never changed.
- **MD-7.** Receipt numbers per fund and calendar year (`Z-2026-000012`), gap-free.
- **MD-8.** Donors stand alone (name, optional phone, address, note), never deleted; anonymous
  donations have no donor.
- **MD-9.** Receipts show the donor's name, never the phone; accountants see donor phones masked
  and search only by a whole number.
- **MD-10.** No back-dating: entries are dated the day they are recorded.
- **MD-11.** No donor SMS in 2a.
- **MD-12.** A restricted fund's disbursement needs a beneficiary (a student or a typed name).
- **MD-13.** No fund ever goes below zero (disbursements, transfers out, voids of donations and of
  transfers in); a bounced donation already spent is covered first by a transfer into the fund.
- **MD-14.** Transfers may be voided; into a restricted fund only while it stays at or above zero.
- **MD-15.** Roles: OWNER/ADMIN set up, edit donors, void, disburse, transfer; ACCOUNTANT records
  donations, creates donors, prints, reads reports; TEACHER and GUARDIAN have no route.
- **MD-16.** The donations closing is its own report; the fees closing is unchanged.
- **MD-17.** A bKash/Nagad TrxID counts once among live donations; other references may repeat.
- **MD-18.** Deactivated funds take no new entry; their balance and statement stay visible.
- **MD-19.** No voucher numbers for disbursements in 2a.
- **MD-20.** Paying a poor student's fees from a fund stays manual (a concession plus a
  disbursement); in-kind gifts are recorded when sold.
- **MD-21.** The demo madrasa gets DONATIONS, an accountant (`01331000003`) and a month of entries.
- **MD-22.** One balance definition, the SQL function `donation_fund_balance`, for the triggers and
  every API figure.
- **MD-23.** Statements by date range; the opening balance is everything live before `from`.
- **MD-24.** The plan and the build in one run, as the owner's brief asks (CLAUDE.md wants approval
  first): the PR stays a draft and only the owner merges (Tier C).

**After money review round 1 of #54** (each decided alone, night run 29 Nov 2026, for the owner
to confirm):

- **MD-23 (changed). Statements count a void on the day it is made:** a voided entry stays on its own day and counts there, and its void is a reversal line on the day of the void (as the daily closing), so a day once closed never changes and never shows a fund below zero. The opening balance is everything dated before `from` less the voids made before it. Was: voids not counted at all, which could show an earlier day below zero.
- **MD-25. Accountants see a donor's name and masked phone only:** no address and no note (a home address, "do not publish my name"); OWNER/ADMIN see them.
- **MD-26. A bKash/Nagad TrxID the fees module counts refuses the donation:** checked through the fees module's `FeeTrxIds` under its own per-TrxID lock (a live fee payment, or a waiting or verified submission); donation TrxIDs take the fees form (6–20 letters and digits). **The reverse direction is not built:** the fees module does not yet refuse a TrxID a live donation uses (it would change existing fee money code: submissions, verification, recording). For the owner to decide; noted in backlog.md. (Built since, on the owner's decision of 30 Nov 2026: see "MD-26: fees refuse a donation's TrxID (day run 30 Nov 2026)" below.)
- **MD-27. The fund lock is a write:** every lock of a fund row (service and triggers) updates the row (`updated_at = updated_at`), so a transaction at REPEATABLE READ or SERIALIZABLE fails to serialize (409 `BUSY`, retry) instead of reading an old balance. Transactions are not refused for running at REPEATABLE READ. (Since MD-31 the app's transactions are READ COMMITTED whatever the database's default; the write stays as defence in depth.)
- **MD-28. Bounded reads:** a statement covers at most 366 days; the day's donations come in pages of at most 100 (50 by default).
- **MD-29. Idempotency compares everything:** a retry is answered from the saved entry only when every field and the person (collector or recorder) match; a new donor matches only the donor that request created (its audit row records it). Otherwise 422 `IDEMPOTENCY_MISMATCH`.
- **MD-30. The database also refuses:** an entry into or out of a closed fund, a donation receipt number not just issued by its counter in the same transaction, and a name made only of invisible characters or punctuation (every format character but Bangla's joiners). It does not check "today" (the e2e suite runs on a fixed day only the API knows): docs/donations.md lists the rules only the service keeps.

**After money review round 2 of #54** (each decided alone, night run 29 Nov 2026, for the owner
to confirm; MD-31 is a proposal, not done):

- **MD-31. Pin request transactions to READ COMMITTED (done, day run 30 Nov 2026: #67, see "MD-31: READ COMMITTED pinned" at the end):** pin request transactions to READ COMMITTED in withContext (`prisma.$transaction(fn, { isolationLevel: 'ReadCommitted' })`). This closes the lock-then-read class for fees and donations, but touches the request context, which is Tier C. (Was: not done; owner to decide.) The fees TrxID check (`FeeTrxIds`) refuses to run outside READ COMMITTED (409 `TRANSACTION_ISOLATION`), and every fund lock is a write (MD-27), both kept as defence in depth.
- **MD-30 (changed). What the database refuses, after round 2:** also blank-looking letters (the Hangul fillers U+115F, U+1160, U+3164, U+FFA0 and the blank Braille pattern U+2800) and every format character outside the BMP (tag characters and the others); a counter that does not start at receipt 1 or moves by anything but one; and the receipt check uses the counter's `issued_xact` (the top-level transaction), so a released savepoint is fine. The API now requires a letter or a decimal digit (`\p{L}`, `\p{Nd}`) in a name, as the database refuses a name like "½".
- **MD-28 (changed). Bounded reads, on screen too:** the statement's date fields never allow more than 366 days or a day after today (`statementBounds`); a refused period is shown under the fields, which stay; the day's donations list says "x–y of N" and pages.
- **MD-32. Ids in lower case:** the donation request schemas and route ids lower-case UUIDs (as the database returns them), so a retry with upper-case ids is a replay.

**Boarding (2b, planned, not built yet):**

- **MB-1.** Boarding is built although CLAUDE.md puts hostel outside the MVP, because the owner
  asked for it; kept light (seats, meal plans, monthly charges, meal absences).
- **MB-2.** A module key `BOARDING`, free until the S3 billing change.
- **MB-3.** One live seat per student; a room change ends one allotment and starts the next.
- **MB-4.** Overlap and capacity by triggers under the room's row lock (no new extension).
- **MB-5.** Meal plans as data (breakfast, lunch, dinner, sehri, iftar); one live membership.
- **MB-6.** Rooms: capacity, optional building and floor; no gender column in 2b.
- **MB-7.** Ending a seat cancels later untouched boarding dues through the fees service; an end
  over a due with a live payment is refused (409).
- **MB-8.** No proration: the full month when the seat is held on the due date.
- **MB-9.** Boarding amounts per class level, as every fee head.
- **MB-10.** Meal absences are for counts only; a mistaken one may be deleted.
- **MB-11.** Lillah boarding = a FREE_FULL concession plus a lillah disbursement; nothing automatic.
- **MB-12.** A fee head's audience never changes once created.
- **MB-13.** No superintendent role: OWNER/ADMIN manage boarding; ACCOUNTANT reads.
- **MB-14.** Audiences (BOARDERS, MEAL_PLAN) are MONTHLY heads only.
- **MB-15.** BOARDING off → no boarding dues are generated; generated ones stay.
- **MB-16.** The kitchen count = plan members with a seat that day, minus absences.

**Boarding (2b), decided alone while building (night run 29 Nov 2026), for the owner to confirm:**

- **MB-17 (changed in money review round 1 of #55).** "Held a seat on the due date" uses the
  **audience day**: the due's own due date, but never past the last day of the due's month (the
  7-day grace of a late-admitted child can move a due date into the next month; that month's seat
  must not charge the month before). Planner, fees cancellation and database guards agree.
  Originally: "uses **the due's own due date**: the head's day of the
  month, or the later date a student admitted inside that month gets (7 days to pay, as every fee).
  So the rule can be checked against the stored due, and the end's cancellation compares the same
  date. A child admitted on the 12th with a seat from the 18th (due day 15) is charged that month
  (due 19th), as their tuition is."
- **MB-18 (changed in money review rounds 1 and 2 of #55).** Round 2: giving a seat, a
  membership or a room change makes the student's dues at once (FEES on), so this year's months
  come back right away; a month of an earlier academic year, of a head closed meanwhile, or that
  an admin cancelled is **listed** to the office (`unchargedDues`), not made again (the generator
  plans the current year and active heads only). Round 1: **A month a seat's end cancelled comes back**
  when a seat holds it again: such a due is marked `cancelled_unheld` and fees' one-live-due key
  becomes a partial unique index over the others, so the month is made again on the next ledger
  open or run. An admin's cancel still keeps its period (never made again). The end screen lists
  what an end will cancel before it is confirmed. Originally: "**A due cancelled when a seat ended
  stays cancelled** (fees never generates a cancelled due again). A new seat covering that month leaves it uncharged; the answer lists it and the
  screen says so, so the office charges it by hand if it should. To keep this rare, an end never
  moves later or reopens (a database trigger)."
- **MB-19.** **The kitchen count needs no seat**: a member of a plan eats, seat or not (a day
  student on lunch only). The plan's MB-16 said "with a seat"; counting every member is the safer
  side for a kitchen.
- **MB-20.** **The paid-due guard is checked at commit** (a deferred trigger), not per statement, so
  a room change (end on the 14th, next seat from the 15th, one transaction) over a paid due passes.
- **MB-21.** **The audience is fixed by a trigger, not by column grants**: `fee_heads` keeps its
  table-level grants, so no existing grant changes; the trigger holds for the owner role too.
- **MB-22.** **A seat is created open, then ended** (no end at creation); ending it the day before
  it began removes it as a mistake (it was never held, so it charges nothing).
- **MB-23.** **The demo madrasa gets FEES** (it had none) so its boarders' dues exist; only the two
  boarding heads, so only boarders owe anything.

**Boarding (2b), money review round 1 of #55, decided alone (night run 29 Nov 2026), for the owner
to confirm:**

- **MB-24.** **Seats and memberships are given under READ COMMITTED only**: the database refuses
  them at any other isolation level with SQLSTATE 40001 (retry), as 2a's TrxId check; the API always
  runs READ COMMITTED (pinned whatever the database's default since MD-31; this stays as defence in
  depth). A new seat (membership) writes its room's (plan's) row, so a concurrent
  closing, capacity cut or seat fails instead of passing unseen.
- **MB-25.** **A meal plan closes only when nobody is on it from today on** (409
  `MEAL_PLAN_IN_USE`), as a room.
- **MB-26.** **An end is made once**: ending an ended seat or membership again on the same day
  changes nothing through the API (the database refuses a changed reason, person or time); an end
  may still move earlier.
- **MB-28 (money review round 2 of #55).** **An end never cancels a touched due**: money paid or a
  fine waived on it (what recalculation counts as touched) refuses the end (409
  `PAID_BOARDING_DUE` or `TOUCHED_BOARDING_DUE`), rather than cancelling it as admin-kept: a remade
  month would be a new due at today's amount with its fine from the old due date and no waiver,
  and refusing makes the office decide (void the payment, or cancel that due by hand). A wrong room
  is corrected by a room change from the seat's first day, which keeps every due.
- **MB-27.** **Paying ahead takes only live dues**: a period holding a cancelled due (and, since
  MB-18's change, perhaps also a new live one) is matched on its live due; a cancelled one cannot
  be paid (422 `INVALID_ADVANCE`, as a period the student does not have).

## Sprint 1, P9a: the issued documents register and public QR verification (night run 29 Nov 2026)

P9a ([documents.md](documents.md) → The register, Public verification; plan
[plans/sprint-1-p9-documents-register.md](plans/sprint-1-p9-documents-register.md), Tasks 1–9):
`issued_documents` and `document_serial_counters`, verification codes and serials, the validity
rule, the issue engine and the register API, ID cards with their QR, the NOLOGIN role
`jantrik_verify` and `document_verify(code_hash)`, `GET /public/verify/:code`, the public page
`/v` and `/v/<code>`, the register page and the student page's documents. TC, testimonial, admit
cards and marksheets are P9b. S25, S29, S31 and S32 stand as approved.

**P9-A to P9-V are built at the plan's defaults; none was approved by the owner.** The plan was
written while the owner was away and P9a was built on the night run's brief ("P9 documents …
review subagent (public endpoint)"). Each default stands until the owner changes it.

Decided alone (night run 29 Nov 2026), for the owner to confirm:

- **P9a-x1. The public call runs in a transaction with no institute and no person**
  (`withContext(prisma, {})`), as the admission form and the gateway signals do, not "outside any
  transaction" as the plan wrote: since P1-J8 the app's own queries outside `withContext` run in
  transactions too, and the no-tenant-access scan checks for exactly this form.
- **P9a-x2. The not-found budget is read with the limiter's existing `peek`**, so no new
  `RateLimiter.count`. Concurrent misses from one address may pass the 50 by a few before the
  429 (each is still within 30 a minute); no budget is shared between addresses.
- **P9a-x3. Issuing locks the students' rows first** (`FOR UPDATE`, in id order): two issues
  for one student take turns and the second reports the card as already issued (200), instead of
  the plan's 409 from the unique index (which still stands behind it: 409 `ALREADY_ISSUED`).
- **P9a-x4. One unique index for "one live ID card and one live TC per student"**
  (`(tenant_id, student_id, kind) WHERE kind IN ('ID_CARD', 'TC') AND revoked_at IS NULL`)
  instead of two (Prisma allows one compound unique per field list).
- **P9a-x5. The validity rule in SQL is its own function, `document_validity(kind, revoked,
status, deactivated)`** (invoker, STRICT, run by `jantrik_verify` only), so a test can check it
  against the shared `documentState` for every combination; `document_verify` calls it. The
  register filters by state with the same rule written as Prisma conditions (tested against the
  computed state).
- **P9a-x6. The verification code's text puts its two padding bits first:** 128 bits in 26
  Crockford characters, most significant first, so the first character is 0–7 (the plan's sample
  `7KQ2…` is such a code). A longer typed input (over 64 characters) is refused before it is read.
- **P9a-x7. `verify_code_hash` is SHA-256 of the code's 16 bytes**, not of its text, so any way of
  typing it gives the same hash.
- **P9a-x8. A section's ID card print prints a live card exactly as issued:** its snapshot with
  the layout of its own template version (older versions of the same template come with the print
  data), and an image only while it is the same file it was at issue (P9-J). A live card issued
  with another template, a version of another page or sheet, or before the code key changed is
  left out of that print, and the page says how many ("print them again from the register, or
  issue new cards").
- **P9a-x9. "Issue cards for the N without one" and "Issue new cards for everyone" are on the ID
  card print page** (which already holds the section's students), not on the choose page; `POST
/documents/id-cards/issue` returns what was issued, skipped and replaced, and the page reloads
  its print data (the plan: "returns the print payload").
- **P9a-x10. The register's "Print again" for an ID card opens the ID card print page for that
  student** (`?student=`), which prints its snapshot and QR and counts the print; `POST
/documents/issued/:id/print` (the exact reprint of any kind, with the duplicate flag) is built
  and tested for P9b's A4 papers.
- **P9a-x11. The register's side panel shows what was issued as facts** (names, class, dates,
  prints, revocation, the chain), not a rendered preview of the paper; the print page renders it.
- **P9a-x12. Messages live under `documents.register` and `documents.verify`** (the documents
  folder's files), not a top-level `verify` namespace; the public page's route sends only
  `documents.verify`.
- **P9a-x13. The Playwright specs use the coaching centre (alo-coaching)**, not school class 6 ক,
  so P8's print spec (class 6 ক) is never affected by live cards issued here.
- **P9a-x14. The public answer shows the student's name in both languages** (the page leads with
  the UI language's) and the class at issue in the UI language: both are S32 fields.
- **P9a-x15. `DOCUMENT_CODE_KEY` is also refused on the device receiver** (API-only secret), must
  differ from the other secrets, and the production compose passes it to the API and worker
  (`${DOCUMENT_CODE_KEY:?}`): the compose refuses to start without it.

Open for the owner:

- The role must be created on every existing Postgres before the migrations (P9-T): see
  [deploy.md](deploy.md) → Upgrades.
- `WEB_PUBLIC_URL` is now printed on every paper's QR: it must stay valid (a permanent redirect of
  `/v/*` if the domain ever moves, P9-D).

### P9a after the security review (round 1, night run 30 Nov 2026)

No must-fix. Fixed test-first; decided alone, for the owner to confirm:

- **P9a-x16. P9-Q changed: a spent not-found budget no longer locks verification.** The plan's
  rule (after 50 misses an address gets 429 for the rest of the hour, even for a valid code) let
  anyone sharing an address (a school's Wi-Fi, a carrier's NAT) stop every real check there for an
  hour with 50 typed guesses. Now a well-formed code is still looked up: found → 200; unknown or
  malformed → 429 while the budget is spent. The 30 a minute and 300 an hour per address stay, and
  guessing a 128-bit code stays hopeless either way.
- **P9a-x17. At most 8 lookups at once per API process**, then 503 `BUSY` with `Retry-After: 1`
  (each lookup holds a transaction on the shared pool of 10).
- **P9a-x18. An IPv4-mapped address counts as its IPv4 address** (`clientAddress`, as the device
  receiver does): before, every `::ffff:a.b.c.d` shared one /64 bucket.
- **P9a-x19. Production requires `WEB_PUBLIC_URL` to be the web app's https origin** (the rule of
  `API_PUBLIC_URL`), and `DocumentCodes` refuses another base in production.
- **P9a-x20. Hidden characters out of the public fields at issue:** C0/C1 controls, bidi
  embeddings, overrides, isolates and marks, U+2060–2064 and the BOM; ZWNJ and ZWJ stay (Bangla
  conjuncts); line breaks fold into a space. The card leads with the registered name and isolates
  typed text in `<bdi>`.
- **P9a-x21. `/public/verify` answers are all `no-store`** (set before the guards, so the API's
  own 429 too), and an undecodable path is the same counted 404.
- **P9a-x22. `/v` cannot be framed** (`X-Frame-Options: DENY`, `frame-ancestors 'none'`); no
  wider Content-Security-Policy yet (none of the app's pages has one).

## Sprint 1, P9b (part): transfer certificates and testimonials (night run 29 Nov 2026)

P9b's TC and testimonial part ([documents.md](documents.md) → Transfer certificates,
Testimonials; plan [plans/sprint-1-p9-documents-register.md](plans/sprint-1-p9-documents-register.md),
Tasks 10, 11, 12, 15 and 16): `FeeBalanceReader` and `ExamDocumentsReader`, the TC (leaving and the
TC in one transaction, the dues rule of S25), the testimonial (board details typed at issue), the
`tc.*` and `board.*` fields, the TC wizard, the testimonial form and printing them again. **Not
built: Tasks 13 and 14** (admit cards through the template, issued marksheets). No migration: the
register's tables are P9a's. The wordings stay drafts (P8-P, the owner on 29 Nov 2026).

Decided alone (night run 29 Nov 2026), for the owner to confirm:

- **P9b-x1. The TC locks the student's row `FOR NO KEY UPDATE`**, not `FOR UPDATE` as the plan
  wrote: a fee payment holding the fee locks inserts rows that point at the student (a key-share
  check), which `FOR UPDATE` would block while the TC waits for those fee locks, a deadlock. Two
  TCs, a TC and an ID card issue, or a TC and a leave still take turns on the row. A test runs a
  TC and a counter payment at once four times: with `FOR UPDATE` it deadlocks (409 `BUSY`).
- **P9b-x2. `FeeBalanceReader.owedToday` takes the counter's fee locks** (the tenant's shared, then
  the student's) and keeps them to the end of the TC's transaction, so no payment, void or waiver
  changes the balance between the check and the commit. It reads whether FEES is on in the
  request transaction (`tenant_modules`), not from the guard's cache.
- **P9b-x3. The exams reader is only what the TC needs:** `ExamDocumentsReader.publishedExamsOf`
  (a new file; P5's `ExamResultsReader` is unchanged). The marksheet readers come with Task 14.
- **P9b-x4. The last class and the last exam are typed text** (120 characters), the class
  prefilled with the last enrolment's in the template's language, the exam offered from the
  student's published exams of their last year; not an exam id.
- **P9b-x5. A leaving paper carries the student's last enrolment** (the latest year's), not only
  the current year's, so a leaver of an earlier year prints their class; it is also the register's
  "class at issue" (S32).
- **P9b-x6. The draft presets changed only where the plan's fields go:** the blank lines became
  `tc.left_on`, `tc.leave_reason`, `board.year`, `board.exam`, `board.board` and `board.result`;
  the TC's unconditional "has paid all dues" became `tc.dues_note`; its class became
  `tc.last_class`. Conduct, last exam, remarks, the board roll, registration number and session
  are recorded and are fields, but the drafts do not print them: that is for the wording review
  with real samples. A copy added before P9b keeps its blank lines.
- **P9b-x7. "All dues paid" is `সকল পাওনা পরিশোধিত।` / `All dues paid.`** (the plan's words with the
  sentence's full stop and a space), so the TC's sentence reads whole with or without it.
- **P9b-x8. `tc.leave_reason` prints the reason typed, else the leaving status in words**
  ("অন্য প্রতিষ্ঠানে বদলি"), so the line is never empty.
- **P9b-x9. Dues reasons:** with dues owed, a reason under 10 characters is 409 `TC_DUES_UNPAID`
  like a missing one; at a zero balance a reason is dropped. With FEES on, a body that claims no
  balance (`expectedBalancePaisa: null`) is `DUES_CHANGED`; without FEES the claim is ignored.
  Validation errors are 400 (the API's pipe), not 422 as the plan wrote.
- **P9b-x10. Any leaving status gets a TC** (graduated, transferred, dropped out, inactive); an old
  leaver without a recorded date prints no leaving date.
- **P9b-x11. Testimonials:** any student not deactivated, still studying or left; "the same exam"
  compares the exam's names without case or extra spaces; the GPA is 0.00–5.00 with at most two
  decimals; the session is `YYYY`, `YYYY-YY` or `YYYY-YYYY`; the roll (20) and registration number
  (30) are digits, letters, `/` and `-`.
- **P9b-x12. An issue answers with the paper** (`IssuedDocumentPrint`) and is its first print
  (`print_count` 1); "Print again" is the page `/documents/register/print?id=`, which counts a print
  each time it loads (as the ID card print data does).
- **P9b-x13. TCs and testimonials are corrected through their own forms** (`?reissue=<id>`,
  prefilled from the old snapshot, the reason picked there); the register's generic reissue stays
  for ID cards (422 `REISSUE_ELSEWHERE`). Another kind's document or template on these routes is
  422 `KIND_MISMATCH`.
- **P9b-x14. Audit:** a TC's issue row adds `duesOverridden` and `balancePaisa` (never the reason's
  text, never the code); a testimonial's adds the exam's name and year.
- **P9b-x15. The Playwright spec uses a seeded student, Rafi Ahmed (9 ক), and puts him back:**
  the seed admits its students at the year's start, so the suite's fixed day decides his dues; a
  student admitted during the run is admitted by the real clock, after that day, and owes nothing
  (the spec would depend on the real date). Afterwards he comes back (P5's return) and both papers
  are revoked, also before a retry. One browser sign-in (password) and one API token for the
  owner, as P9a's spec.

Open for the owner:

- The TC and testimonial wording (P8-P), including whether the conduct, the last exam, the board
  roll and registration number print.
- Tasks 13 and 14 (admit cards through the designer, issued marksheets) are the rest of P9b.
- **Not run locally:** Playwright (`e2e/documents-leaving.spec.ts` runs in CI) and the screenshots
  it takes (bn at 1366 and 390 px).

### P9b after the review (round 1, night run 30 Nov 2026)

Review round 1 of #57 found no must-fix in the money rules or the lock order. Fixed test first
(the failing tests in one commit before the fixes); decided alone, for the owner to confirm:

- **P9b-x16. An older TC design is refused while dues are owed or unknown:** a copy of the draft
  made before P9b prints "has paid all dues" as static text, so without a `tc.dues_note` field
  and with a balance other than zero (or no FEES) the TC is 422 `TEMPLATE_OUTDATED` ("add the TC
  design again"). **No data migration of the copies:** migrations cannot see tenant rows (forced
  RLS), and rewriting an institute's own template behind its back is riskier than asking it to
  add the design again (P8 has not reached institutes yet).
- **P9b-x17. A reissue for a leaver may correct the leaving** (the safer of the two options): P5's
  new `StudentAdminService.correctLeaving` changes the status (never ACTIVE), date and reason,
  audited with the old values; the student stays a leaver, so no dues are generated and the fees
  engine is untouched. A first TC for a leaver still answers `ALREADY_LEFT`.
- **P9b-x18. A TC's public class is the class it prints** (the typed last class, through
  `publicDocumentText`, in both languages), so the page matches the paper; the last enrolment is
  the latest year that had started by the leaving date (or today), the latest of all only when
  none had.
- **P9b-x19. A return revokes the live TC in the return's transaction** (CANCELLED, note
  "শিক্ষার্থী ফিরে এসেছে / The student came back"), through `StudentReturnHooks` (registered by the
  documents module at start, like `FeeOnlineHooks`), so P5's `returnStudent` imports nothing from
  documents. A second leaving gets a new TC.
- **P9b-x20. The wizard sends only the balance acknowledged on the dues step**; a refetched
  balance that differs shows the step again from any step. The check is not refetched on focus or
  reconnect, only after a `DUES_CHANGED`.
- **P9b-x21. Payments still being checked are information on the dues step** (online in progress,
  bKash/Nagad waiting), never a refusal: S25 lets a TC be issued with dues owed anyway.
- **P9b-x22. The same exam:** names without case, spaces or punctuation, with the Bangla
  abbreviations (এসএসসি, এইচএসসি, জেএসসি, জেডিসি, পিইসি) as their Latin letters, or the same
  registration number in the same year. "মাধ্যমিক স্কুল সার্টিফিকেট" and "SSC" match only by the
  registration number.
- **P9b-x23. Sessions are one year or two consecutive ones; exam years from 1950** (alumni).
- **P9b-x24. Every typed text of a TC or testimonial follows P8's text rule** (no C0/C1 control
  but line breaks and tabs, no lone surrogate, no bidi control), the leaving reason and the
  revocation note too.
- **P9b-x25. Printing again counts every visit:** the print page and the ID card print page keep
  nothing once closed (`gcTime: 0`).

## Institute exit X1: the full export (night run 2026-11-29)

X1 of [plans/institute-exit-export-delete.md](plans/institute-exit-export-delete.md)
([exit.md](exit.md)): the table classification and its test, `institute_exports` and the export
volume, the job and the encrypted ZIP, Setup → Data export and the download, the platform's
request on the owner's behalf. X1.5 (the large-institute measurement) is not done: no server on
this run. X2 (exit lifecycle and purge) and X3 (retention) are not built.

Each X decision **built at the plan's default on the owner's go-ahead (night run 29 Nov 2026),
for the owner to confirm**:

- **X-A. Where the exit lives:** a platform table `tenant_exits` and a `DELETED` status. X2's;
  nothing built here.
- **X-B. Access during the export window:** the OWNER only, read-only, export allowed. X2's; in X1
  only ACTIVE and TRIAL institutes can sign in, so an owner of a suspended institute cannot
  download until it is reactivated (or X2's read-only `ARCHIVED` exists).
- **X-C. Who may export and how often:** built: the OWNER (password re-entered) any time, once a
  day; a platform admin on the owner's written request.
- **X-D. Format:** built: one ZIP with a CSV per table (UTF-8 BOM, ids kept), friendly people
  CSVs, the files, a manifest with hashes and a README in bn and en.
- **X-E. Delivery and storage:** built: available 7 days, OWNER only, encrypted at rest with
  `EXPORT_FILES_KEY`, on a volume that is not backed up.
- **X-F. Who deletes and how:** X2's (a platform admin's command after `delete_after`, the slug
  typed twice, the owner login with a signed context). Nothing built here; the classification
  is what the purge will delete by.
- **X-G. Shared persons:** X2's. The export already treats `users`, `sessions` and
  `refresh_tokens` as the `PERSON` class.
- **X-H. What Jantrik keeps:** X2's. The `JANTRIK_ACCOUNTS` class (subscriptions, invoices, their
  lines, payments) is exported to the institute and marked as kept.
- **X-I. Backups:** X2's (the restore guard and runbook). The export volume itself is left out of
  the backups (X-E).
- **X-J, X-K. SMS and audit log retention:** X3's; nothing built.
- **X-L. The export window and deletion period:** X2's.
- **X-M. Cancelling an exit:** X2's.
- **X-N. Jobs during read-only:** X2's. The export job itself does not check the institute's
  status (it reads; it sends nothing).
- **X-O. Device data at exit:** exported like everything else (the device tables are `INSTITUTE`);
  unlinking devices is X2's.
- **X-P. Payment gateway accounts:** the account is exported without its credentials (the
  ciphertext is never exported); switching off and deleting are X2's.
- **X-Q. The certificate:** X2's.
- **X-R. One person's erasure:** a later plan; nothing built.

Decided alone while building (night run 29 Nov 2026), each the narrower or safer option, for
the owner to confirm:

- **X1-a. The platform admin only starts an export; the file goes to the institute's owners.**
  The plan says delivery is "OWNER only"; the platform module sees the state, size and download
  count, never the file, a link or its SHA-256 (column grants). **Its limit (review round 1):** a
  platform admin can invite an owner when none is active (step 8), on a phone they choose; that
  owner could set a password and download. So the platform module never holds the file, but a
  platform admin acting as an invited owner could. Every step of that is audited (the invitation
  in both logs, the password set, the download with its person, shown to the other owners).
- **X1-b. `users` is not exported as a table.** The plan's "the institute's view of them" is
  read as the institute's own rows about people (memberships, staff profiles, guardians,
  students): a person's global row (login name, email, other institutes) stays private
  (decision #5). The README says so.
- **X1-c. Besides the plan's list, `payment_intents.session_ref` and `checkout_url` are never
  exported:** they are the gateway's checkout session (a link that opens the payment page while it
  is live). The classification test makes every future secret-looking column be decided the same
  way (excluded, or reviewed with a reason); `credentials_hint` (four characters of the store ID,
  shown to the owner) and `merit_inputs_hash` (a fingerprint) are reviewed as the institute's.
- **X1-d. One snapshot.** The whole export is read in one read-only REPEATABLE READ transaction
  (at most 30 minutes, then FAILED `TIMEOUT`), so a payment and its allocations, or a mark sheet
  and its marks, are from the same moment; the cost is one worker connection held and vacuum held
  back for the export's duration (to measure in X1.5).
- **X1-e. The download link lives 2 minutes and works once;** the export stays downloadable for
  the plan's 7 days by asking for a new link. The link is a plain browser download (no bearer
  token), so a large file goes to disk, not into a phone's memory; it is bound to the export and
  the person, and the person must still be an active OWNER when it is used. A download is audited
  when the link is used, not when it is made.
- **X1-f. A wrong re-entered password answers 422 `PASSWORD_WRONG`** (a 401 would sign the person
  out) and counts against the login's own per-account limit, so it is no second door for guesses.
- **X1-g. A failed export does not use up the day** (the plan's "once a day" counts the ones that
  did not fail), with at most three tries a day; an export stuck QUEUED or RUNNING for 6 hours
  fails as `STALE`. The day is the institute's own date.
- **X1-h. Formula injection:** in every CSV a text that starts with `=`, `+`, `-`, `@`, a tab or a
  carriage return gets a leading `'`, except a plain number or phone number (`+8801…`, `-5`), which
  stays as it is; the README says so. The data stays otherwise exactly as stored.
- **X1-i. Local times are in the institute's own time zone,** in a `…_local` column (the plan said
  "an Asia/Dhaka column"; every institute is Asia/Dhaka today, and a later one in another country
  gets its own).
- **X1-j. No ZIP64:** an export over 4 GiB − 64 MiB stops with `EXPORT_TOO_LARGE` rather than
  writing a file no program opens. Images are capped at 1 GB per institute, so a school should be
  far below; X1.5 measures.
- **X1-k. `EXPORT_DIR`** is a second setting (set by the compose file, required in production),
  so a production API never writes exports inside its container; only `EXPORT_FILES_KEY` is a new
  line in the settings file.
- **X1-l. A platform request is allowed whatever the institute's status** (the data is there);
  the owner downloads when they can sign in (X-B above).
- **X1-m. `institute_exports` is `WORKING`** and is in the export itself (the history of exports,
  no file paths, no tokens).
- **X1-n. `people/students.csv` leaves deleted students out;** they are in `data/students.csv`.

### Institute exit X1 after the review (round 1)

Review round 1 of #58: 1 must-fix, 9 should-fix, 10 nits, all fixed test-first
([exit.md](exit.md)). Decided alone while fixing (night run 29 Nov 2026), for the owner to
confirm:

- **X1-r1-a. A download needs the password again** (should-fix 6), like the start: a session
  someone left open cannot take the institute's data, and each wrong try counts against the
  login's limit and is audited. The other owners are told by the export list ("last downloaded by
  … at …") and the audit log; no SMS or push is sent (none exists for this yet).
- **X1-r1-b. A failing disk fails the export, not the worker** (must-fix 1): `DISK_ERROR` for
  any refusal of the disk, `DISK_FULL` when the volume has less than **1 GiB** free before an
  export starts (a fixed minimum; X1.5 may change it). Both count as tries:
  ordinary failures (three a day).
- **X1-r1-c. Lost exports:** a RUNNING export fails as `STALE` after **35 minutes** (the 30-minute
  transaction plus 5), a QUEUED one after 6 hours; a QUEUED export with no live job gets its job
  again after 2 minutes (the owner's page) or at the daily sweep. `STALE`, `KEY_ROTATED` and
  `FILE_LOST` use no try (for the platform's requests too). The platform's request may now fail
  a lost export as STALE: `jantrik_platform` gained UPDATE of the state, failure and finish time,
  limited by a policy to QUEUED or RUNNING rows becoming `FAILED`/`STALE`.
- **X1-r1-d. One ready export per institute** (should-fix 10): a new one expires the older one
  at once and its file is deleted. A separate disk or a quota for the export volume is documented
  (deploy.md → Backups), not set up.
- **X1-r1-e. A changed `EXPORT_FILES_KEY`** (should-fix 8): a file's header and row carry the
  key's fingerprint (16 hex characters of a one-way hash of the root); a ready export of another
  key, a missing file or one whose first chunk does not open fails as `KEY_ROTATED` or
  `FILE_LOST` (the only READY → FAILED moves the trigger allows) and is never counted; the
  download answers 410 `EXPORT_UNREADABLE`. The file format gained the fingerprint (header 23
  bytes); no file of the earlier format exists outside tests.
- **X1-r1-f. HEAD on a link** looks without spending or counting it (nit 13); the page probes the
  link with it before opening it (nit 20), and shows a message when it cannot be used.
- **X1-r1-g. More than 65 535 entries** fail as `EXPORT_TOO_LARGE` (should-fix 2), like the size
  limit, until a ZIP64 writer is chosen (X1.5).
- **X1-r1-h. The secret-like pattern** also catches names ending in `key`, `nonce`, `salt`,
  `sign…`, `hmac`, `mac`, `jwt`, `bearer`, `cookie`, `auth`, `pin` and `access_code`;
  today's matches are reviewed with their reasons (should-fix 9).

### Institute exit X1 after the review (round 2)

Review round 2 of #58: no must-fix, 3 should-fix, 9 nits, all fixed test-first
([exit.md](exit.md)). Decided alone while fixing (night run 29 Nov 2026), for the owner to
confirm:

- **X1-r2-a. One migration.** `20261129160100_institute_exports_review` was folded into
  `20261129160000_institute_exports` (neither had been deployed), so the CHECK that a ready export
  has its key's fingerprint needs no backfill. A development database that applied either earlier
  version is recreated (a fresh database and `pnpm db:deploy`; never `migrate reset` without the
  owner).
- **X1-r2-b. The platform's only UPDATE is narrow:** the policy itself holds the stale
  conditions (QUEUED 6 hours, RUNNING 35 minutes) and allows only `FAILED`/`STALE` with
  `finished_at` within a minute of now.
- **X1-r2-c. Only "not there" is final:** ENOENT and ENOTDIR fail a ready export as `FILE_LOST`;
  any other error opening or reading the file answers 503 `EXPORT_FILE_BUSY`, the link stays
  unspent, and the owner retries.
- **X1-r2-d. The free-space floor holds while writing:** checked again about every 64 MiB; under
  1 GiB the export stops as `DISK_FULL`. No up-front estimate of the export's size (left for X1.5,
  when sizes are measured).
- **X1-r2-e. A deploy fails the export being written as STALE** (the worker's shutdown hook), and
  each claim writes its own part file; a run publishes only while its claim holds, so a slow run
  another worker took over never replaces a newer file.
- **X1-r2-f. One ready export per institute is a database rule** (a partial unique index), the
  older one expiring before the new one becomes READY; a download is recorded only for the
  signed-in person.
- **X1-r2-g. The open-exports set is a sorted set of lower-case ids** (`exports:open-institutes`,
  a new key: the set of round 1 under `exports:open-tenants` held a different type, so an older
  Redis copy of it is simply ignored), forgotten only if not tracked again meanwhile.
- **X1-r2-h. At most 65 534 ZIP entries** (65 535 is ZIP64's marker).

## The owner's decisions of 30 Nov 2026 (after the night run)

**The owner approved every default in the night run's decisions table (#45) as built:** the
madrasa pack (MP-1 to MP-47, MH-1 to MH-9), donations (MD-1 to MD-32), boarding (MB-1 to MB-28),
P9 (P9-A to P9-V, P9a-x1 to x22, P9b-x1 to x25), institute exit X1 (X-A to X-R, X1-a to X1-n,
X1-r1-a to h, X1-r2-a to h), seeding (`db:prepare`), CI (#52) and MP-31/MP-32. The Befaq numbers
stay marked "verify against a real Befaq marksheet". With these follow-ups:

- **MD-26 and MD-31:** each its own small Tier C PR; MD-31 (READ COMMITTED pinned in
  `withContext`) with two review rounds. **Both must be merged before any real money flows.**
  (Both built in the day run of 30 Nov 2026: sections "MD-26: fees refuse a donation's TrxID" and
  "MD-31: READ COMMITTED pinned" below.)
- **MB-1:** boarding stays, kept light; CLAUDE.md's hostel line is updated in a small Tier C PR.
- **`docs/database.md`:** its repeated first part is removed (this PR, Tier A).
- **#47's re-review nits N1, N2 and N4:** one Tier B PR.
- **Plans:** payroll (PY-1 to PY-30) and homework/diary (HW-1 to HW-26) approved; their "verify"
  items wait for real samples.
- **The export's secret-column check** (the review of 88d89979): a wider name pattern, the new
  matches marked reviewed, a test that every excluded column is missing from its CSV, and the rule
  in exit.md, as one small Tier C PR; `institute_exports.key_id` excluded; `verify_code_hash` stays
  excluded.
- **The public `/v/<code>` page** was checked against the owner's rule: it shows only the status,
  the registered institute name, the kind, the serial, the student's names, the class at issue and
  the issue date, never a phone number, photo, address or money amount, for every kind.

## Aliya madrasa (day run 30 Nov 2026)

Plan: [plans/aliya-madrasa.md](plans/aliya-madrasa.md), from the owner's brief of 30 Nov 2026
("Aliya madrasa support: Ibtedayi, Dakhil and Alim; results GPA like NCTB"); the type is described
in [aliya.md](aliya.md). **Each is decided alone (day run 30 Nov 2026), for the owner to confirm.**
Every board rule below (the subject lists, full and pass marks, which papers combine, the groups,
the 4th subject and the grade bands) is to **verify against a real Dakhil/Alim marksheet**.

- **AL-1. Plan and build in one PR**, as the brief asks (CLAUDE.md wants approval first for
  database work; this PR has no migration). The PR stays a draft.
- **AL-2. All twelve classes are templated:** Ibtedayi 1–5, Dakhil 6–10, Alim 1st and 2nd year,
  each with its subjects (a class missing from the template is one the office must type in by hand
  with every subject).
- **AL-3. Default exam parts only for Dakhil 6–10:** the NCTB school's parts for the same class,
  the Islamic subjects NCTB's default CQ 70 + MCQ 30. None for Ibtedayi (as NCTB's 1–5) or Alim
  (no HSC defaults to reuse): the office sets them, or a later change fills them in from a real
  marksheet (verify against a real Dakhil/Alim marksheet).
- **AL-4. Arabic 1st and 2nd paper are one subject with two papers**, written 100 each, passed
  together at 66 of 200 (pass rule COMBINED, as NCTB's English 9–10): one grade, one grade point.
  If the board grades the papers apart, the institute splits the subject (verify against a real
  Dakhil/Alim marksheet).
- **AL-5. Grading reuses NCTB's `BD_GPA_5`**, not a copy: the same bands, the 5.00 cap, the 4th
  subject above 2.00, a failed compulsory subject gives 0, two decimals cut (verify against a real
  Dakhil/Alim marksheet).
- **AL-6. Groups: Science and Humanities** (মানবিক; "সাধারণ / General" on older Dakhil marksheets)
  for Dakhil 9–10 and Alim. Mujabbid and Business Studies are not templated (verify against a real
  Dakhil/Alim marksheet).
- **AL-7. The 4th subject:** Biology and Higher Maths in the Science group's pool, as NCTB's; no
  pool for Humanities (verify against a real Dakhil/Alim marksheet).
- **AL-8. Labels:** the school ones (শ্রেণি, বিষয়, শাখা, বিভাগ …); no new label key.
- **AL-9. Theme MADRASA**, locale bn, daily attendance, and the Hijri date shown by default
  (`show_hijri`, type data, as QAWMI).
- **AL-10. Arabic names** on every class, on the Islamic subjects and on Arabic; none on the
  general subjects (as the Qawmi template).
- **AL-11. Plain class names** (প্রথম … দশম শ্রেণি, আলিম ১ম/২য় বর্ষ), codes `CLASS_1`–`CLASS_10`,
  `ALIM_1`, `ALIM_2`; the stage (Ibtedayi, Dakhil, Alim) is documented, not stored (as MP-4).
- **AL-12. No migration:** every template column already exists.
- **AL-13. No UI change:** labels, report cards and results already handle it. Exams → Setup's
  "Fill in NCTB defaults" fills from the institute's own type template; a neutral wording is a
  possible small follow-up, not done here.
- **AL-14. The dashboard's typical-exam marks stay off for Aliya:** `TYPICAL_EXAMS` is keyed by type
  (MP-31), and adding ALIYA there would need a new allowance in the type scan. They follow when that
  list moves into template data.
- **AL-15. The demo `aliya-madrasa`** (দারুল হুদা আলিয়া মাদ্রাসা, a made-up name), ATTENDANCE and
  EXAMS, phones `0134100000x` (staff) and `018410001xx` (guardians) that nothing else uses, a
  published half-yearly in GPA mode for দশম শ্রেণি ([demo-accounts.md](demo-accounts.md)).
- **AL-16. Out of scope:** board registration and exports, the JDC exam, Fazil and Kamil, the
  Mujabbid group, default parts for Ibtedayi and Alim.
- **AL-17. One Playwright spec** (`aliya.spec.ts`: the owner, bn at 390 px), signing in once.
- **AL-18. The "verify against a real Dakhil/Alim marksheet" markers:** one per board topic in the
  template's comments, checked by `packages/db/test/madrasa-aliya.test.ts`; the same words in the
  plan, aliya.md and these decisions.

## P8b: admit cards and marksheets (day run 30 Nov 2026)

The rest of P9b, Tasks 13 and 14 of [plans/sprint-1-p9-documents-register.md](plans/sprint-1-p9-documents-register.md)
([documents.md](documents.md) → Admit cards, Marksheets): admit cards print through the
institute's ADMIT_CARD template (or the preset), report cards through its MARKSHEET header, footer
and watermark, and OWNER/ADMIN issue a published class's marksheets through the register. P9-A to
P9-V and decision F1 stand as approved. No migration, no change to `document_verify`, its role,
grants or RLS. **Each item below is decided alone (day run 30 Nov 2026), for the owner to
confirm.**

- **P8b-x1. The exams module reads layouts through the documents' own `DocumentDataModule`**
  (`DocumentLayouts` and `DocumentDataService`, which import nothing from exams), so admit cards
  and report cards gain their layout in the exams module's own routes, as the plan says, without a
  cycle (the documents module imports the exams module's readers). The marksheet issue route,
  `POST /exams/:id/classes/:examClassId/marksheets`, is served by the documents module (it issues
  through the register) and still gated by EXAMS.
- **P8b-x2. Without its own ADMIT_CARD template an institute prints the preset in its language**
  (its type's, else every type's), so admit cards never stop printing for want of a design.
  Archiving the default template brings the preset back.
- **P8b-x3. The admit card preset changed to reproduce the old card:** it now prints the exam's
  name, the seat ("আসন: কক্ষ ১০১, আসন ৭"; blank without a seat plan), and the student's
  signature line beside the head's. Copies added before keep their layout (as P9b-x16: no
  migration of an institute's copy). The seat number is a count in the template's digits, as the
  old card showed it (a roll stays ASCII).
- **P8b-x4. New fields:** `exam.name_bn`, `exam.name_en`, `exam.starts_on`, `exam.ends_on` (admit
  cards and marksheets), `seat.room`, `seat.number`, `seat.place` (admit cards only), and
  `student.name` (every kind: the name in the template's language, else the other one; the admit
  card presets use it, because the old card showed whichever name a coaching centre's student
  had). The other presets are unchanged.
- **P8b-x5. The routine block** prints a table (date, time, subject) in the template's language,
  its type 6–9 pt so the rows fill the block; rows past the box are clipped. Its headings are fixed
  words (তারিখ, সময়, বিষয় / Date, Time, Subject), not the institute's labels.
- **P8b-x6. A marksheet layout is used only on A4 portrait** (the report card's page): report
  cards ignore a default MARKSHEET template of another page (today's header prints), and an issue
  with one is 422 `TEMPLATE_PAGE`.
- **P8b-x7. With a MARKSHEET layout the card's body leaves out what the bands carry:** the
  institute's name and "report card" title above the body, and the class teacher's, head's and
  guardian's signature lines below it (S29: the signatures are the layout's). The body is
  otherwise unchanged. A body too long for the space between the bands moves the footer to a
  second page rather than being cut.
- **P8b-x8. On a phone the bands are strips** scaled to the card's width above and below the
  responsive body, and the watermark prints only on paper (its place is the A4 page's). A student
  photo placed in a band is not drawn there (the body shows the photo); an issued marksheet's body
  shows the photo only while it is the file it was at issue (P9-J).
- **P8b-x9. F1 in the answers:** report cards for a teacher and the guardian's own child's card
  carry the logo's id but never the signature's or the seal's (null), whatever the layout places;
  admit cards (OWNER/ADMIN) and issued marksheets (OWNER/ADMIN) carry all three.
- **P8b-x10. An issue takes the exam and its class FOR SHARE, then the students FOR NO KEY
  UPDATE** (the TC's lock, P9b-x1), then issues; a publish waits for an issue and an issue for a
  publish, so a snapshot is always one published version (tested by holding the class as a publish
  would). Deactivated students are skipped; leavers are issued (their results are history).
- **P8b-x11. Issue scope:** a class or one section, at most 100 students (422 `TOO_MANY` with the
  count). Without `replace` the students with a live marksheet of this exam are reported
  (`alreadyIssued`, with their serials) and not printed again; with `replace` they are revoked as
  REPLACED and reissued with `reissue_of`. Marksheets are corrected this way, not by the
  register's Reissue (as TCs and testimonials have their own forms).
- **P8b-x12. The issue answers with the papers just issued** (one template version for all; the
  issue is their first print). Printing an already issued one again is the register's Print again,
  one at a time. A one-page print of a section's live marksheets is left for later
  ([documents.md](documents.md) → What comes next).
- **P8b-x13. "Changed since issue" also covers an unpublished class:** a marksheet is flagged when
  its class's published version moved past the snapshot's, or the class is not published now. It
  stays VALID (P9-I) everywhere, the public page included.
- **P8b-x14. The snapshot holds the card as the OWNER/ADMIN sees it** (parents' names included,
  decision #19), the class the exam was sat in (the register's "class at issue": "ষষ্ঠ শ্রেণি,
  ক"), the exam, and what the class's cards share (the exam, the class, the grading, when
  published). The public page shows only its seven fields for a marksheet, as for every kind
  (tested: no marks, GPA, phone or photo).
- **P8b-x15. The audit of an issued marksheet** adds the exam class and its published version to
  the register's usual row (`issued_document` CREATE).
- **P8b-x16. UI words:** the office's word for an issued marksheet is "নম্বরপত্র" (the register's
  kind), the preset's printed title stays "ফলাফলপত্র".
- **P8b-x17. The Playwright spec uses the coaching centre's annual exam** (alo-coaching, one
  sign-in, as P9a-x13), so the school's report cards in the exams spec keep today's header; it
  archives the designs it adds and revokes its marksheets afterwards and before a retry.

Open for the owner:

- **Aliya madrasas have no TC or testimonial preset yet** (the presets give them to the NCTB
  schools only): new rows once a real Dakhil/Alim TC and testimonial are seen ([aliya.md](aliya.md)
  → Not yet).
- **Not run locally:** Playwright (`e2e/documents-exams.spec.ts` runs in CI) and its screenshots (bn
  at 1366 and 390 px).

## Export: wider secret-name check (day run 30 Nov 2026)

The security review of 30 Nov 2026 found no leak in the export but one should-fix:
`SECRET_LIKE_COLUMN` (`packages/db/src/exit/tables.ts`), the classification test's check for
columns that must be excluded or reviewed, missed names such as `key_id`, `code_key_fp`,
`verify_code`, `recovery_code`, `one_time_code`, `fingerprint`, `digest`, `encrypted_payload`,
`passwd`, `verify_url`, `download_link`, `ticket` and `challenge`. A new column with such a name
on a classified table would have been exported with CI green ([exit.md](exit.md) → The table
classification).

**Decided by the owner on 30 Nov 2026:** this fix (widen the pattern, review
`device_punches.verify_type` and `fee_heads.one_time_from`, check every excluded column against
the ZIP's CSV headers, say plainly in exit.md that a new column is exported unless its name trips
the check or it is `bytea`); **`institute_exports.key_id` is excluded** (a fingerprint of `EXPORT_FILES_KEY`,
harmless, excluded for consistency with `issued_documents.code_key_fp`); **`issued_documents.verify_code_hash`
stays excluded**.

Decided alone (day run 30 Nov 2026), for the owner to confirm:

- **XS-a. `key_` anywhere at a word start, not only `key_id`:** `(^|_)key_` also catches
  `key_fp`, `key_material`, `key_data` or `api_key_id`. On today's schema it adds one match the
  review did not list: `payment_gateway_accounts.key_version`.
- **XS-b. `payment_gateway_accounts.key_version` is excluded**, not reviewed: it only says which
  version of Jantrik's key encrypted the credentials, which are themselves excluded, so it means
  nothing to the institute (harmless; the same reasoning as `key_id`).
- **XS-c. `verify…` and `verification…` are flagged, `verified…` is not:** `verified_at`,
  `is_verified` or `verified_by_id` is a state, not a code, and would only add `reviewed` lines.
  `device_punches.verify_type` is still flagged and reviewed.
- **XS-d. A few names beyond the review's list:** `passphrase`, QR content (`qr_code`, `qr_url`,
  `qr_…`), invitation, confirmation, activation and security codes, `onetime` without the
  underscore, `uri`, and plural `urls`/`links`. On today's schema none of these adds a match.
- **XS-e. The reasons for today's plain matches** (reviewed, as the approved fix said):
  `device_punches.verify_type` (the device's code for how the person was identified: finger,
  card, face) and `fee_heads.one_time_from` (the date from which a one-time fee is charged to new
  admissions).
- **XS-f. The e2e checks byte columns too:** besides every `excludedColumns()` column, every
  `file` byte column (`admission_application_photos.bytes`) must be missing from its table's CSV
  header, and the security-relevant exclusions are named in the spec so the list cannot shrink
  unnoticed.
- **XS-g. No check of a value's content.** The pattern sees names only; JSON and text columns
  (audit values, `payment_gateway_events.fields`, `device_commands.payload`) are not inspected.
  Looked at here: the gateway's fields are a whitelist and the device payloads carry names, so
  nothing secret today. A later look at JSON keys is left open.

## MD-26: fees refuse a donation's TrxID (day run 30 Nov 2026)

**Decided by the owner on 30 Nov 2026** ("The owner's decisions of 30 Nov 2026", above): MD-26's
reverse direction is built, as its own small Tier C PR, and merged (with MD-31's) before any real
money flows. Until now a donation was refused when the fees module counted its bKash/Nagad TrxID,
but the fees module never asked about donations, so one transfer could be recorded as a donation
first and as a fee afterwards.

Built: the donations module offers `DonationTrxIds.inUse` (a live donation of that method with that
TrxID; `apps/api/src/donations/donation-trx-ids.ts`), and the fees module asks it through
`FeeTrxIds.lockAgainstDonations` under its own per-TrxID lock, the lock a donation takes before it
asks `FeeTrxIds.inUse`. So a fee and a donation of one TrxID never both commit, in either order or
at once (tested in both orders with the lock held by the test). The rule of fees.md, donations.md
and payments.md; tests in `apps/api/test/fees-donation-trxid.e2e-spec.ts` and
`payments-review.e2e-spec.ts`. No migration.

Decided alone (day run 30 Nov 2026), for the owner to confirm:

- **MD26-a. Every fees path that takes a TrxID:** a guardian's submission, staff recording one for
  a student, verifying a submission, and every live bKash/Nagad payment `recordPayment` writes (a
  verified transfer; the gateway's, posted by settle or applied from review). The counter takes
  cash only: its payments have no TrxID (the CHECK `fee_payments_channel`), so there is nothing to
  check there.
- **MD26-b. The gateway shares the TrxID space, so it is checked too.** A gateway payment's
  `bank_tran_id` is its TrxID (P7a-I), the fees module's own unique index
  (`fee_payments_live_trx`) and its submission check already count gateway payments with manual
  ones, and a donation is already refused when a live bKash/Nagad gateway payment holds its TrxID.
  Without this side, the other order (donation first, gateway payment after) would let both stand.
  What happens: settle handles the refusal as it handles a duplicate `bank_tran_id` (the intent
  goes to review as `DUPLICATE` with the money recorded on it, no payment, no receipt), and
  applying it from review is 409 `TRX_ID_USED` until the donation is voided; refunded outside
  works as before. Compared exactly as stored: a `bank_tran_id` may have lower case or dots, a
  donation's TrxID never does, so only an upper-case one of 6–20 letters and digits can match.
  Only bKash and Nagad gateway payments are compared (donations have no Rocket or card TrxIDs).
- **MD26-c. The same answer as fees: 409 `TRX_ID_USED`, "This TrxID has already been used"**, not a
  new code. It is true whoever holds the TrxID, and it tells a guardian nothing about donations
  (the guardian's text stays "This TrxID has already been used. Check it against the SMS.").
  Three staff texts did say where it was held and would have misled once a donation can hold it:
  the verify dialog ("Money has already been taken with this TrxID"), the online review's
  `TRX_ID_USED` ("already recorded as a payment") and the `DUPLICATE` review reason ("Money for
  this payment arrived twice"). They now add "as a fee or as a donation" (bn and en), so the
  office looks in both places. Donations keep their own `TRX_USED`.
- **MD26-d. DONATIONS off: still checked.** The reader ignores the module: the donations and their
  money still exist, and the module may be switched on again.
- **MD26-e. Every fees TrxID check now refuses to run outside READ COMMITTED** (409
  `TRANSACTION_ISOLATION`, MD-27 and MD-31), not only the one donations call: the fees side reads
  donations after the lock, and no database rule spans the two modules' tables. The API's requests
  and its jobs (settle included) run READ COMMITTED; the only REPEATABLE READ transaction, the
  export's snapshot, takes no TrxID. `withContext` is unchanged (MD-31 is its own PR; built since,
  stacked on this one: "MD-31: READ COMMITTED pinned" below, which keeps these refusals as defence in
  depth).
- **MD26-f. `recordPayment` checks every live bKash/Nagad payment itself**, not only the paths
  before it: a verified transfer is checked twice in one transaction (the lock is taken again, the
  answer cannot change), and settle and apply, which took no TrxID lock before, now take it after
  the student's lock and the intent's row and before the receipt counter (fee-locks.ts, step 3).
  Settle takes the money's val_id lock before it; apply's commit-time check
  (`payment_intents_refunded_item_check`) takes its own val_id lock after it. The two meet only on
  one intent's own money, and then they already queue on that student's lock first. A donation
  takes no student, intent, val_id or fee counter lock. So no wait forms a cycle.
- **MD26-g. One "TrxID in use" query on the fees side:** `FeeMobileService.assertTrxFree` now asks
  `FeeTrxIds.inUse` (leaving out the submission being verified), the query the donations module
  asks, as the removed backlog item suggested once fee money code could change.
- **MD26-h. No database guard.** CLAUDE.md keeps modules to their own tables, and a cross-table
  trigger would read the other module's table. The services' checks under the shared lock keep
  the API right in every order; as before for the forward direction, a raw SQL writer as
  `jantrik_app` could still put one TrxID on a donation and on a fee (donations.md → What only the
  service checks).
- **MD26-i. A donation's void takes no TrxID lock.** Until the void commits, a fee of that TrxID
  is refused (the donation still reads live): the safe side. After it, the TrxID is free.
- **MD26-j. Nothing already recorded is changed.** A pair recorded before this PR (one TrxID on a
  live donation and on a waiting submission) blocks the submission's verification until one side
  is voided or rejected (tested); live fee payments stay as they are. No institute has real money
  in the app yet, so no data check is needed before deploying.

## MD-31: READ COMMITTED pinned (day run 30 Nov 2026)

**Decided by the owner on 30 Nov 2026** ("The owner's decisions of 30 Nov 2026", above): MD-31 is
built as its own Tier C PR (it touches the request context), gets two review rounds, and is merged
before any real money flows. PR #67, stacked on MD-26's PR (#65).

Built: every transaction the app opens runs READ COMMITTED whatever `default_transaction_isolation`
the server, the database, a role or the session has, so the lock-then-read money paths (fund
balances MD-27, the TrxID checks MD-26/MD26-e, boarding seats MB-24) no longer depend on the
database's default. The one exception is the export's read-only REPEATABLE READ snapshot (X1-d).
The rule and the tests: [database.md](database.md) → Querying → The isolation level;
`packages/db/src/tenancy/isolation.ts`; `packages/db/test/read-committed.test.ts`. No migration.

**Every transaction opener, and what it does now:**

- **`withContext`** (and `withTenant`, `tenantClient`): `TenantContextInterceptor` and
  `RequestTransaction.run` (every request, the upload routes), `TenantJobRunner` (every queue
  job), `TenantAccessService`, `InstituteProvisioningService`, the login steps (`AuthService`,
  `login-lookup`, `SessionService`), the public admission, payment-signal and verification routes
  (`withContext({})`), `provisionTenant`, the demo seed. **Now:** READ COMMITTED stated after
  `BEGIN` and read back before `fn`; `{ snapshot: true }` only from `TenantJobRunner.run`, for the
  export.
- **`withPlatformSession`:** `PlatformContextInterceptor`, `PlatformAuthService.me`. **Now:** READ
  COMMITTED stated and read back; no snapshot.
- **A bare `$transaction`:** the refresh-token lookup (`SessionService.findToken`), the SMS rate
  read, the health check, the platform CLI (four), `seedTemplates`, the platform seed. **Now:**
  READ COMMITTED stated (the client's `transactionOptions`).
- **Statements outside a transaction:** the receiver's `ingest_*` calls, the logins' lookups and
  key loads, the platform's login functions, `platformSmsLog.createMany`, the start-up checks.
  **Now:** READ COMMITTED as the connection's default (the start-up option).
- **A hand-written `BEGIN` or `START TRANSACTION`:** none (the `BEGIN` blocks in migrations are
  function bodies). **Now:** refused by the code scan.
- **Left as they are:** Prisma migrate's schema engine (migrations as the owner) and `pg_dump`
  (`deploy/backup`): not our client, not a request or job path, no lock-then-read.

Decided alone (day run 30 Nov 2026), for the owner to confirm:

- **MD31-a. Three layers, not only `withContext`.** (1) `withContext` and `withPlatformSession`
  give Prisma READ COMMITTED, which its pg adapter sends as
  `SET TRANSACTION ISOLATION LEVEL READ COMMITTED` right after `BEGIN`, before the context is
  signed; (2) `createPrismaClient` makes
  READ COMMITTED every bare `$transaction`'s level (`transactionOptions`); (3) every connection
  sends `-c default_transaction_isolation=read\ committed` as a start-up option, which wins over
  the server's, the database's and the role's setting. The third covers the statements no
  transaction wraps: the device receiver's `ingest_*` functions lock a device row and read after
  it (its pool comment already relied on READ COMMITTED), and costs nothing per statement.
- **MD31-b. The level is read back, not assumed:** the round trip that signs the context (or
  sets the empty one, or the platform session) also reads `transaction_isolation` and
  `transaction_read_only`; anything else refuses the transaction before `fn` runs. A Prisma or
  driver change that stopped sending the level would fail closed. No extra round trip.
- **MD31-c. Only the read-only snapshot may differ.** `TxOptions.isolationLevel` is gone;
  `{ snapshot: true }` means REPEATABLE READ and READ ONLY (`SET TRANSACTION READ ONLY` now comes
  before the context is signed; the job runner set it after). `withContext` refuses
  `isolationLevel` with any value (READ COMMITTED included), any option but `timeout`, `maxWait`
  and `snapshot`, and a `snapshot` that is not true or false, with a TypeError before a
  transaction opens. No real caller needs SERIALIZABLE or a writable REPEATABLE READ: the export
  was the only caller that chose a level.
- **MD31-d. The platform is pinned the same way** and takes no snapshot (`PlatformTxOptions`).
- **MD31-e. A code scan** (`read-committed.test.ts`) refuses `isolationLevel`,
  `SET TRANSACTION ISOLATION LEVEL`, `SET SESSION CHARACTERISTICS`,
  `default_transaction_isolation`, a `set_config` or `SET` of `transaction_isolation`, and a
  hand-written `BEGIN` or `START TRANSACTION` in `apps/api/src` and `packages/db/src` outside
  `isolation.ts` and `client.ts`.
  Reading the level stays allowed (the fees TrxID guard does).
- **MD31-f. What it does not cover, accepted:** a `SET` of the session's default (what an SQL
  injection could leave on a pooled connection) still changes it for later statements outside a
  transaction on that connection, and for Prisma's own implicit transactions there (a nested write
  outside `$transaction`, chunked queries: they state no level and follow the connection's
  default; no app path locks and then reads that way). Those are single statements, and the
  receiver's pool runs no SQL built from a request (fixed function calls with parameters); every
  transaction the app opens states its own level. A session `SET` made after start-up is not
  caught by the start-up check (MD31-k).
- **MD31-g. Cost:** one more round trip per transaction (`SET TRANSACTION` after `BEGIN`; the
  adapter sends them separately), two for the export's snapshot (`READ ONLY`). Measured on this
  PC (Windows, Docker Desktop Postgres 16) in an interleaved A/B with plain `pg` (BEGIN, one
  SELECT, COMMIT, with and without the SET; 10 rounds of 300 each): 0.63–0.80 ms more per
  transaction (2.21–2.65 ms without, 2.84–3.38 ms with), which is one round trip on this machine;
  on a Linux server with Postgres on the same host a round trip is far shorter. No pooler is in
  the deploy files; a pooler would have to pass the start-up `options` through (deploy.md → A
  managed Postgres).
- **MD31-h. The per-path guards stay, as defence in depth,** and the docs say so (fees.md,
  donations.md, boarding.md, database.md): fund locks are writes (MD-27), the fees TrxID check
  refuses another level (MD26-e), the seat and membership triggers refuse it (MB-24). Their tests
  can no longer reach REPEATABLE READ through `withContext`, so they open it directly with a test
  helper (`withTenantAt`, `packages/db/test/helpers.ts`), and the API's TrxID guard tests run
  inside the export's snapshot. The tests that set a session default of REPEATABLE READ now show
  that it no longer reaches the API's transactions.
- **MD31-i. A changed database default is tested with a role setting, not `ALTER DATABASE`:** a
  login made for the test file by the superuser (member of `jantrik_app`, `ALTER ROLE … SET
default_transaction_isolation = 'repeatable read'`, dropped after). The other test files share
  the database and run at the same time, and a database setting would change their connections
  too. Both settings rank below a connection's start-up option, so the test covers both.
- **MD31-j. No database-side default is set** (`ALTER DATABASE … SET default_transaction_isolation`
  in the migrations or `database-setup.sql`): the client already overrides any default and checks
  the level; a server setting would be one more place for the value to drift.

### MD-31 after the review (round 1)

Review round 1 of #67: no must-fix, 2 should-fix and 4 nits, all done test-first (the fifth nit,
a trailing backslash in a URL's own options, is a malformed setting: one line in database.md).
Decided alone while fixing (day run 30 Nov 2026), for the owner to confirm:

- **MD31-k. The connections' default is checked at start-up, in `readLoginPrivileges` /
  `loginStartupVerdict`** (S2), not only in the receiver's own check: the same query every
  service already runs reads `default_transaction_isolation`, so the API's four logins (app,
  platform, password login, receiver) and the worker all fail closed with one change. Refused in
  **every environment**, not only production (unlike TEMP and stored role settings): the start-up
  option makes it READ COMMITTED everywhere, so it only trips when the option was lost (a pooler),
  and then the money paths outside a transaction would be wrong. Checked once, on one connection,
  at start-up: every connection of a pool gets the same start-up options; a later session `SET`
  is MD31-f.
- **MD31-l. `pg-connection-string` (2.14.1, the version `pg` 8.23.1 uses) is a direct dependency
  of `@jantrik/db`** (N2): a connection string with an `options` parameter (empty or not) is
  parsed by it and handed to node-postgres as fields, so what node-postgres reads and what we
  merge cannot differ (an empty host, the socket in `?host=`). A string without one is passed as
  before. A string with options node-postgres cannot read throws at `createPrismaClient` (it would
  fail at connect anyway).
- **MD31-m. An empty `options=` counts as none** (N2): `PGOPTIONS` is kept before ours, as
  node-postgres itself falls back to it.
- **MD31-n. The isolation scan reads whole files** (S1): matches over newlines, `BEGIN` after a
  `;` too, reported by the line a match starts on. To let the start-up check read the default, it
  now refuses only setting the level or the default (`SET`, `ALTER … SET`, `set_config`, a `-c`
  option), not every mention of `default_transaction_isolation`; reading with `current_setting`
  is allowed.
- **MD31-o. The test file's temporary login expires within the hour** (N4, `VALID UNTIL`), so a
  crashed run leaves no working login on a shared cluster (the role itself stays until dropped).
  (Round 2: it no longer GRANTs CONNECT on the database, see MD31-u.)

### MD-31 after the review (round 2)

Review round 2 of #67: no must-fix, 1 should-fix and 5 nits (two more were skipped by the
coordinator), all done test-first. Decided alone while fixing (day run 30 Nov 2026), for the owner
to confirm:

- **MD31-p. The start-up check wants the start-up option itself** (should-fix 1):
  `readLoginPrivileges` also reads `pg_settings.source` of `default_transaction_isolation` in the
  same query, and `loginStartupVerdict` refuses anything but `read committed` from `client`. So a
  pooler that drops the option is caught even while the server's own default is READ COMMITTED
  (a later `ALTER DATABASE` or `ALTER ROLE … SET` would change new connections unseen). Any other
  source is refused: `default`, `configuration file`, `database`, `user`, `database user`.
- **MD31-q. Its own message** (nit 4): `loginStartupVerdict` lists the refusal apart
  (`connection`) and `connectionRefusal(setting, connection)` words it as "<SETTING>: the
  connections do not start at READ COMMITTED: … The login itself may be right; see
  docs/database.md → Querying → The isolation level." The four services answer with it first.
  It also stays in `problems`, so a service that read only those would still fail closed.
- **MD31-r. Every connection string is parsed by `pg-connection-string`** (nit 3), not tested
  with a regex: whether it carries options is node-postgres' own answer (an encoded name such as
  `op%74ions`, `+` for a space). A string it cannot read throws at `createPrismaClient`, for
  strings without options too; it would fail at the first connection anyway. SSL files named in
  the string are read once more there.
- **MD31-s. A string with options stays a string** (nit 2): only its `options` parameters (any
  spelling of the name) are taken out, by text, and go into the pool's config with READ COMMITTED
  after them. The stripped string is parsed again and must give no options and every other field
  exactly as before, else `createPrismaClient` throws. So `?max=50`, `keepAlive` or `binary` in a
  string stay connection parameters, as without options, and never become pool or client settings.
- **MD31-t. The scan keeps the snapshot to the export job** (nit 7): `snapshot: true` is refused
  in `apps/api/src` and `packages/db/src` except `apps/api/src/exports/institute-export.processor.ts`.
  The job runner forwards a variable (`snapshot: opts.snapshot === true`), which is allowed. The
  refusal text in `isolation.ts` no longer spells the option. Found while fixing: the scan's
  case-insensitive `ISOLATION LEVEL` matched the new refusal's pointer to "The isolation level"
  in the docs. It now matches the SQL forms only: SET TRANSACTION, or BEGIN [WORK | TRANSACTION],
  then ISOLATION LEVEL.
- **MD31-u. The test login no longer GRANTs CONNECT on the database:** PUBLIC has it on the test
  databases, and the GRANT raced the same GRANT in `login-privileges.test.ts`, run at the same time
  (XX000 "tuple concurrently updated", seen once in this round's red run).
- **MD31-v. Nit 5:** exit.md now says a boarding seat fails in the snapshot as a write in a
  read-only transaction (25006) before its READ COMMITTED guard; the fees TrxID check is the one
  that answers 409 `TRANSACTION_ISOLATION` there.

## Institute exit X2a (day run 30 Nov 2026)

X2.1 and X2.2 of [plans/institute-exit-export-delete.md](plans/institute-exit-export-delete.md)
([exit.md](exit.md) → The exit lifecycle, Read-only): `tenant_exits`, the `DELETED` status,
recording and cancelling an exit, the owners' notice, and read-only `ARCHIVED` from
`access_ends_on`. **Nothing here deletes institute data:** the purge (X2.3-X2.7) is X2b, the next
PR. The owner's rule for all of X2: a platform admin only, typed confirmation, a waiting period,
nothing removed before it ends.

**The owner approved the plan's defaults X-A to X-R on 30 Nov 2026.** Built here at those defaults:
X-A (a platform table `tenant_exits` and `DELETED`; `ARCHIVED` is read-only, export only), X-B (the
owners only, read-only, export allowed; staff and guardians signed out), X-L (export 30 days after
access ends, deletion only after that), X-M (cancel until the purge), X-N (no SMS, no jobs; queued
ones dropped at the start of read-only), X-O (devices unlinked at read-only), X-P (the gateway
switched off at read-only; its credentials go in the purge).

Decided alone while building (day run 30 Nov 2026), each the narrower or safer option, **for the
owner to confirm**:

- **X2a-a. `tenant_exits` names the institute `institute_id`, not `tenant_id`.** It is a platform
  table (Jantrik's, not a tenant table), and the schema tests take any table with a `tenant_id`
  column for a tenant table that needs RLS; `platform_audit_logs.target_tenant_id` is the
  precedent. Every other column is the plan's (`requested_by`, `deleted_by`, `certificate`, …).
- **X2a-b. How an institute becomes `ARCHIVED`:** at the first of (1) a daily sweep at 00:05 Dhaka
  over a Redis list of institutes with an exit not yet read-only (listed when it is recorded and
  whenever the platform looks at it; no cross-institute query, as the other sweeps), (2) any
  sign-in (code or password) or refresh of a session with an institute selected, by any of its
  members, for each of the person's institutes whose day has come, before the answer, and (3) the
  platform recording an exit whose access ends today. So the move is never later than anyone's
  next use; an institute nobody uses and the sweep missed waits for the next sweep, its jobs
  running until then (X2a-f refuses them from the move on). One more small transaction per sign-in
  and per refresh with an institute selected.
- **X2a-c. The move is a `jantrik_auth` definer function** (`auth_archive_due_exit`, run by
  `jantrik_app` in the institute's own signed context), not a new database role (a new NOLOGIN
  owner, like `jantrik_payments`, would need the owner to create it on every database first) and
  not a platform function (only the platform login may run those, and the sweep has no platform
  session). `jantrik_auth` gained exactly what it needs: tenants only INTO `ARCHIVED` and sessions
  only revoked as `INSTITUTE_ARCHIVED` (each held by a RESTRICTIVE policy), and the exit's
  read-only columns (column grants; `tenant_exits` has no RLS). "Today" is passed by the API (its clock, so tests use the test clock), as the receiver's
  `p_now`: an SQL injection inside an institute could at most start its own institute's recorded
  exit early, which a cancel undoes.
- **X2a-d. Who is signed out:** the sessions that have the institute selected, of everyone but its
  active owners (`INSTITUTE_ARCHIVED`); their access tokens stop at once (the revocation list) and
  their refresh tokens with the session. A person who also belongs to other institutes keeps their
  other sessions (a session with no institute or another one selected stays; it cannot select this
  one any more). Refused at sign-in: the institute is not selectable for them.
- **X2a-e. One read-only check, in the request transaction's institute check**
  (`assertTenantAccess`), which every institute request passes, the upload routes included: an
  `ARCHIVED` institute is open to its active owners only; GET, HEAD and OPTIONS pass; any other
  method is 403 `INSTITUTE_READ_ONLY` unless the route is `@AllowedWhenReadOnly()`: starting the
  export, its download link, and the person's own password code and set (an owner who signs in
  with a code needs a password to export). The download link accepts `ARCHIVED`. GETs that tidy up
  as they read still do (a lost export failed as STALE; an import's expired raw cells cleared, as
  they would be anyway). Not a read-only database transaction: that would need a new `withContext`
  option beside MD-31's pinned ones, and would break those GETs.
- **X2a-f. No jobs:** `TenantJobRunner.run` reads the institute's status first and refuses
  `ARCHIVED` and `DELETED` (`InstituteClosedError`, BullMQ's unrecoverable error, so never retried)
  unless `allowClosed` (the export's job, download and sweep, and the move itself): every worker
  goes through it. At the move, the institute's waiting, delayed and prioritised jobs in the eleven
  queues that act for one institute are removed (the export's queue is kept; a test fails on a new
  queue in neither list); a job a worker already took is refused. Payment steps and broadcasts
  listed in Redis stay listed: their re-queued jobs are refused; if the exit is cancelled, steps
  listed less than 8 days before run again, older ones are forgotten and the nightly fee run's
  re-queue (`requeueTenant`) picks the payment up (the purge removes them). The per-minute device tick skips a closed institute without
  logging; the daily sweeps log one line for it.
- **X2a-g. SMS not sent yet** (`QUEUED`, `HELD_OVER_LIMIT`) become `CANCELLED` at the move (an
  UPDATE, not a delete), so nothing waits to be sent and the export shows what never went out.
- **X2a-h. Devices and the gateway:** every active device is deactivated (`is_active` false: the
  receiver refuses its punches, its rows stay; already refused as `INSTITUTE_INACTIVE` too) and
  every switched-on gateway account switched off, each audited. **A cancel switches neither back
  on:** the institute does, as an ordinary admin action (a device's serial number may have been
  registered elsewhere meanwhile; a gateway is switched on only after a test).
- **X2a-i. In-flight online payments at the move (money, for the owner to confirm):** their
  confirm and reconcile jobs are refused like every other job. A payment a guardian completes at
  SSLCommerz after the move is kept as its stored signal (and exported) but not posted; the money
  is in the institute's own SSLCommerz account, and SSLCommerz's records are the institute's (X-P:
  outside Jantrik). If the exit is cancelled, the payment is posted by its listed steps if they
  are less than 8 days old, else by the nightly fee run's re-queue (`requeueTenant`).
- **X2a-j. Cancel** needs a reason (no typed link name: it restores rather than removes). After
  read-only the institute returns to its previous status and a suspension's details; staff sign in
  again.
- **X2a-k. Dates:** each at most a year after the one before (typing mistakes); `access_ends_on`
  may be today (read-only at once); `delete_after` defaults to the export window's last day.
- **X2a-l. Which institutes may get an exit:** TRIAL, ACTIVE or SUSPENDED (not one already
  read-only or deleted). A SUSPENDED one becomes `ARCHIVED` at `access_ends_on`, so its owners can
  then export (a suspension alone does not allow it, X1).
- **X2a-m. The typed link name is compared exactly** (spaces trimmed; no lower-casing).
- **X2a-n. Audit:** recording and cancelling in both logs (`INSTITUTE_EXIT_RECORDED`,
  `INSTITUTE_EXIT_CANCELLED`, and `tenant_exit` in the institute's, with the reason); the move in
  the institute's log only (no actor; the institute's entry with the revoked session ids and the
  counts, one per device and gateway account, each marked `exit: true`), since no admin acted; the
  platform page shows "read-only since …".
- **X2a-o. The owners' notice** is on the dashboard (owners, bn and en, before and during
  read-only, with the three dates and a link to the export), from `GET /me/exit-notice`, which
  reads only the open exit's dates (`auth_my_institute_exit`), never the reason or the admin; and
  every page of a read-only institute shows a short read-only strip.
- **X2a-p. `DELETED`** is in the shared status type, the platform's status filter and badge, with
  its words in bn and en, though nothing sets it before X2b.
- **X2a-q. No Playwright spec:** not cheap here (a platform login with an authenticator, then a
  change of day on the test clock across two servers); the API tests run the whole flow on the
  test clock. The API tests clear a phone's code cooldown in their Redis between two sign-ins of
  one phone (as `password-set.e2e-spec.ts` does).

### Institute exit X2a after the review (round 1)

Review round 1 of #69: 1 must-fix, 2 should-fix and 7 nits, fixed test-first (the tests for MF1
and nits 1 and 7 were red; the should-fix claims already held and are now tested). Decided alone
while fixing (day run 30 Nov 2026), for the owner to confirm:

- **X2a-r. A read-only or deleted institute's invitations cannot be answered** (MF1): accept and
  decline are user-scoped, so the institute check never ran and an invited person could become an
  owner or staff after access ended. `respondToInvitation` now refuses ARCHIVED and DELETED (409
  `INSTITUTE_READ_ONLY`) and the invitation stays INVITED; such invitations are not listed. An
  owner the platform invites during read-only can answer only after a cancel. No other
  user-scoped route writes into an institute.
- **X2a-s. For the owner: issued documents stop verifying at read-only** (SF2). `document_verify`
  answers only for TRIAL, ACTIVE and SUSPENDED institutes (P9-H, approved), so from
  `access_ends_on` a TC or certificate of the institute answers "not found" at `/v/<code>`. Not
  changed here. The alternative: keep them verifying through the export window (or until the
  purge), a change to `document_verify` and its approved rule.
  **Answered by the owner on 6 Dec 2026:** "Issued papers must keep verifying while an institute
  is read-only (a student's TC must not show as revoked because the school is leaving). After the
  institute is fully gone, the public page should say neutrally that the institute no longer uses
  Jantrik and to contact it, never 'revoked'." This changes P9-H; built as described in
  [Issued papers during and after an exit](#issued-papers-during-and-after-an-exit-6-dec-2026).
- **X2a-t. The queued jobs are dropped by a job of their own** (`drop-queued` on the exits queue,
  one per institute while it waits; nit 1), never in the sign-in or refresh that made the move;
  the revocation keys go in one Redis round trip. Until that job runs, the job runner refuses the
  institute's jobs anyway.
- **X2a-u. Known edges, documented rather than closed** (nits 4-6): a write that passed the check
  just before the move commits still lands; an SMS sent between its job's check and the move ends
  `CANCELLED` with no cost recorded; with a late sweep a staff member's live access token works
  until their next refresh (at most 15 minutes). And platform writes into a read-only institute
  (modules, limits, owner invitations, a requested export) stay allowed: they are the platform's
  own, audited actions.

### Institute exit X2a after the review (round 2)

Review round 2 of #69: no must-fix, 1 should-fix and nits 1-4, plus the failing move (asked for,
though the reviewer was unsure), fixed test-first (the tests for SF1, nit 1 and the failing move
were red; nit 4's passed, a test gap). Nits 5 and 6 were skipped, as asked. Decided alone while
fixing (day run 30 Nov 2026), for the owner to confirm:

- **X2a-v. The drop job is one per move and drops nothing once its move is cancelled** (SF1;
  replaces X2a-t's "one per institute"). It is named by when read-only started
  (`drop-<institute>-<archived_at in ms>`, data `{ tenantId, archivedAt }`) and, before removing
  anything, reads in the institute's context (`allowClosed`) whether that move stands: the
  institute `ARCHIVED` with its open exit's `archived_at` the job's, or `DELETED` since. So a drop
  held past a cancel (a busy or stopped worker) leaves a live institute's jobs alone, and a later
  move after a cancel is not de-duplicated by the first move's job. Named by the move's time, not
  the exit's id: `jantrik_app` reads the open exit only through `auth_my_institute_exit()`, which
  returns no id, and adding one meant changing a definer function in a migration that review
  databases have already applied. Left open: a cancel during the drop's own few seconds (after its
  check) can still lose jobs queued in that moment.
- **X2a-w. A switch of institute settles due exits too** (nit 1): `/auth/switch-tenant` moves the
  person's institutes whose access has ended before it answers, so a session with none selected
  cannot switch into one and get a fresh token. The pending list is read in the request's own
  transaction; the move commits in its own and the membership list after it sees it (READ
  COMMITTED). The move now runs in a request context of its own (nestjs-cls `override`): inside a
  person's request it would otherwise inherit their principal, and its audit entries would name
  them (and the institute they have selected).
- **X2a-x. A move that fails at a sign-in, refresh or switch closes only its own institute.**
  `settle` logs it (the error's name only), tries the person's other institutes and returns the
  failed ones; the answer leaves those out (not selectable: a sign-in selects among the rest, a
  refresh continues without it, a switch into it is 403), and the next sign-in, refresh, switch or
  sweep tries again. Before, one failing move failed the whole sign-in or refresh, for every
  institute of the person. **Left out rather than let in:** the review assumed the request check
  already refuses an institute that is due but not moved; it does not (`assertTenantAccess` reads
  only the status, X2a-u), so simply going on would have opened an institute whose access had
  ended to its staff. An owner of such an institute is left out too, until a move succeeds.
- **X2a-y. The platform card reads the exits again after recording or cancelling** (nit 2): an
  exit whose access ends today makes the institute read-only after the platform's answer was built
  (its list still says not read-only). The API's answer stays as it is (re-reading needs a second
  platform transaction after the move); the card invalidates its query. No web test (the platform
  cards have none).
- **Nit 3 (docs):** `jantrik_auth`'s session policies are described exactly: it may only revoke,
  only as `INSTITUTE_ARCHIVED`, the context institute's selected sessions and, through the
  permissive `session_owner`, the context person's own (the move has no person).

## Institute exit X3 (day run 30 Nov 2026)

X3 of [plans/institute-exit-export-delete.md](plans/institute-exit-export-delete.md)
([exit.md](exit.md) → Retention of the SMS and audit logs; [database.md](database.md) → Institute
exit X3): a daily job per institute that replaces old SMS texts and deletes old SMS rows and audit
entries. The owner's rule: **nothing is removed before its period ends.**

**The owner approved the plan's defaults X-A to X-R on 30 Nov 2026**, so X-J and X-K are built at
their defaults:

- **X-J:** an SMS's text is replaced by a marker 90 days after it; the row (number, purpose,
  status, segments, cost, day) is kept 13 months for billing and disputes, then deleted.
- **X-K:** an audit entry is kept 7 years for money and marks entities (fees, payments, results),
  2 years for everything else, then deleted. **The lawyer is to confirm these periods** (#30;
  docs/legal/README.md question 6; the privacy policy and the custody agreement's Annex C say
  "[to verify with the lawyer]").

Decided alone while building (day run 30 Nov 2026), each the narrower or safer option, **for the
owner to confirm**:

- **X3-a. Who deletes: `jantrik_auth` definer functions with the limits fixed inside**, not the
  owner login the plan suggested for the purge. `retention_sms_redact`, `retention_sms_delete` and
  `retention_audit_delete` work only for the signed institute and only on rows past their period
  (90 days, 13 months, 7 or 2 years, against the database's `now()`); no caller can pass a period.
  Restrictive policies hold `jantrik_auth` to the same limits in any function it owns. The owner
  login would have needed `DATABASE_MIGRATION_URL` in the worker (a deploy change, and a login
  that can do anything); a new NOLOGIN role would have needed the owner to create it on every
  database first (as X2a-c). **"Callable only by the worker's login":** the worker and the API
  share `jantrik_app`, so a request could call them too; with the limits fixed inside, the most an
  SQL injection could do is run its own institute's retention early, which removes only what is
  already due.
- **X3-b. `jantrik_app` may no longer change an SMS's text or times.** Its table-wide UPDATE on
  `sms_logs` became UPDATE of the sending columns (status, `send_after`, `sent_at`, `cost_paisa`,
  `error`, `updated_at`), all the API writes. Otherwise a backdated `created_at` would let it have
  a recent row deleted through the retention, and it could rewrite any text. Still no DELETE on
  either log, no UPDATE of the audit log. One test that backdated an SMS's day now does it as the
  schema owner.
- **X3-c. How the job finds the institutes: `retention_institutes()`** (jantrik_auth, ids only),
  callable only outside any context. **Corrected after review round 1 (SF2):** that is no barrier
  against a request, which may set its own context to the empty one first, so an SQL injection in
  any request could list every institute's id; accepted because it is ids only. Not a Redis list as the other daily sweeps use: Redis is not backed up, and an institute
  missing from a list would be skipped silently, its data kept past the promised period. The job
  then signs each institute in turn. This is the one new read across institutes `jantrik_app` gets
  (ids only; `auth_resolve_tenant` already turns any slug into its id).
- **X3-d. Which entities count as money and marks (7 years):** derived from every entity name the
  code and the database functions write, in one constant (`AUDIT_ENTITIES`,
  `packages/db/src/exit/retention.ts`). Beyond the brief's list, counted as money or marks **on
  purpose (the longer period when in doubt)**: boarding seats and meal plan memberships (they make
  the boarding and meal dues; rooms, meal plans and meal absences are 2 years), Jantrik's billing
  of the institute (`platform_invoice`, `tenant_subscription`, `tenant_module`, and `tenant`, which
  records suspensions and the billing start), fee reminder runs, the online payment gateway
  account and reviews, the exam itself, its subjects (full and pass marks), components, grading
  schemes, remarks and optional subject choices (each changes a result), the admission test's
  setup, scores and merit list, Hifz lessons and paras (each lesson is heard and graded), and
  issued documents (marksheets and transfer certificates carry results and dues). Two years:
  attendance, students, staff, classes, admission applications' own entries (their form), notices,
  broadcasts, devices, exports, the exit, settings. The owner can trim the 7-year list; every
  entity is listed with its class. (Since review rounds 1 and 2: promotions, a change to the
  published merit list and a staff decision on an application are 7 years, X3-n, X3-p, X3-o; so
  are the device ID entries, X3-w.)
- **X3-e. A new entity cannot silently get 2 years:** `AuditService.record` takes only a listed
  entity (TypeScript), a spec checks the direct writes and constants, a database test checks the
  database functions' own audit writes, and the database keeps any entity it does not list as
  two-year for 7 years (it lists the 2-year ones, not the 7-year ones).
- **X3-f. The platform's own logs are left alone** (`platform_audit_logs`, `platform_sms_logs`):
  Jantrik's records of its admins' actions and of sign-in code SMS (number, status, cost, never the
  code), not an institute's, and the plan keeps the platform audit log with the tombstone (X-H).
  **For the owner:** `platform_sms_logs` keeps the phone number of everyone who asked for a sign-in
  code, with no end date; 13 months like the institutes' SMS rows would be the natural limit (a
  small follow-up). The privacy policy lists both as "not deleted automatically [to decide]".
- **X3-g. Tests insert rows already old instead of moving the clock.** The limits are measured
  from the database's `now()` inside the functions (no clock parameter, so none can be passed), so
  the API's test clock (`JANTRIK_TEST_TODAY`) does not apply and the faketime database (memory
  note, test-year PR) is not in CI. A row is inserted with `created_at` set from `now()` and the
  function run in the same transaction, so `now()` is identical: each limit is tested to the
  millisecond (day 89, 90 and 91; 13 months and 1 ms less; 2 and 7 years and 1 ms less).
- **X3-h. Ages from `created_at`, never early on the institute's calendar or on UTC's**
  (**corrected after review round 2, MF1**; it said "on the UTC calendar"): 90 days are 90 × 24
  hours; 13 months and the years are calendar months and years; a row goes once
  `created_at <= retention_cut(now(), period)`, which is `now() - period` on the UTC calendar or
  on Asia/Dhaka's, whichever is earlier (X3-v). On UTC's alone a row went early on the
  institute's: an SMS made at 01:00 in Dhaka on 1 March (28 February in UTC) went on 29 March 13
  months later, 3 days early, and audit entries a day early at a leap year. At a month's end a
  row can go late, never early: up to a day and 6 hours after its period ends in Dhaka (a row of
  31 January goes on 1 March 13 months later; PostgreSQL ends its period on 28 February), up to 3
  days after it ends in UTC (round 1's nit 3 and round 2's nit 3: the two calendars' cut-offs
  differ by up to 3 days, not "at most a day"). Not `local_date` (the institute's day): the brief
  asks for the row's own timestamp.
- **X3-i. An SMS still waiting to be sent keeps its text** (QUEUED, HELD_OVER_LIMIT: the sender
  would send the marker); the job logs how many, every day, as a warning. Its row goes at 13
  months like any other (a job for a deleted row sends nothing).
- **X3-j. Deleting an SMS row also frees its dedupe key:** after 13 months a fee reminder for a due
  still unpaid, or a result SMS an admin sends again for an exam over a year old, can be sent
  again. Every key names a day, a due, a payment or an exam, so nothing repeats by itself.
- **X3-k. The job:** `expire-logs` on its own queue (`log-retention`), daily at 01:00 Asia/Dhaka,
  5 000 rows per transaction, each institute in its own signed context; read-only institutes too
  (`allowClosed`: the periods run on during the export window; the queue is kept at read-only).
  After each institute it counts with the app's own reads what is still past a limit: anything but
  an unsent SMS's text is an error and a failure in the day's line (deploy.md → Monitoring). A
  failing institute is logged by id and error name and stops none of the rest.
- **X3-l. An index for the two-year step,** `audit_logs (tenant_id, entity, created_at)`: without
  it each daily run would read every money entry between 2 and 7 years old (hundreds of thousands
  per institute after a few years) to find the few due. One more index entry per audit row.
- **X3-m. The marker** is `[text removed after 90 days]` (English; the export's CSVs show it, no
  screen shows an SMS's text); the row's `updated_at` records when.

### Institute exit X3 after the review (round 1)

Review round 1 of #70: 1 must-fix, 2 should-fix and 8 nits, fixed test-first (one commit of tests,
red for MF1, SF1 and nits 1, 2 and 8; the others pinned what already held). Decided alone while
fixing (day run 30 Nov 2026), for the owner to confirm:

- **X3-n. A change to the published merit list is a result, kept 7 years** (MF1). A move up from
  the waitlist (WAITLISTED to SELECTED) and the renumbered waitlist positions were audited as
  `admission_application` (2 years); they are now `admission_merit_move_up` (MONEY_MARKS), still
  one entry per application. The application's own entries stay `admission_application` (2
  years): its form holds the applicant's personal data, and S30 plans to clear rejected
  applicants after 12 months.
- **X3-o. An admin's decision on an application is kept 7 years** (**changed in review round 2,
  SF2**; it was 2 years): its own entity, `admission_decision` (MONEY_MARKS), for a status set by
  hand (applications.service: SHORTLISTED, SELECTED, REJECTED, WAITLISTED, WITHDRAWN) and for
  ADMITTED (approval.service). A rejection that freed a seat must stay as long as the move up it
  caused (`admission_merit_move_up`, X3-n), and in a cycle without a test that decision is the
  only admission result. The application's own entries (its form and edits, its photo, an
  approval's problem) stay `admission_application`, 2 years.
- **X3-p. Promotions are kept 7 years** (SF1): `promotion_run` records each student's PROMOTE or
  REPEAT and the exam it was decided by. Moved to MONEY_MARKS and out of
  `audit_two_year_entities()`. **The migration `20261130220000_log_retention` was edited in place**
  for this and for X3-s and X3-t (not merged or deployed anywhere; a database that applied the
  earlier text is recreated).
- **X3-q. Any request could list the institute ids, accepted** (SF2, correcting X3-c): SQL in a
  request may set its own context to the empty one and then call `retention_institutes()`. Ids
  only, and a slug already resolves to its id; a test pins it.
- **X3-r. The check after the steps allows an hour** (nit 1): it runs in a later transaction, so it
  reports only rows more than an hour past a limit; a row that crossed it meanwhile goes the next
  day.
- **X3-s. A partial index of the SMS texts not yet removed** (`sms_logs_text_kept`, nit 2), so the
  daily redaction and the check do not re-read every removed text between 90 days and 13 months
  (the reviewer measured about 200 ms a call at 1 500 SMS a day, growing with volume).
- **X3-t. Deleted institutes are skipped** (nit 8): `retention_institutes()` leaves out `DELETED`;
  the purge (X2b) owns a tombstone's rows, and a retention run in the middle of one would change
  the counts its certificate records.
- **X3-u. Month ends** (nit 3): a row goes once `created_at <= now() - period`, so at a month's
  end up to 3 days after its period (rows of 29 to 31 January go on 1 March 13 months later),
  never before. Corrected in X3-h and exit.md. (Round 2: that was on the UTC calendar only; on
  the institute's a row could still go early, X3-v.)
- **Tests only** (nits 4 to 7): `jantrik_app`'s exact UPDATE columns on `sms_logs`;
  `jantrik_auth`'s restrictive policies to the millisecond; `retention_institutes()` refused in a
  person-only context; it has its own entry in `schema-safety.test.ts`'s allowlist with the
  reason.
- **Noted:** the app reads a few audit entries (a mark sheet's history, a result SMS run's
  recipients, a donation's first entry); all are 7-year entities, so after 7 years a mark sheet's
  history shows only its newer changes. **Corrected in round 2 (SF1):** not all; the device ID
  entries were two-year (X3-w).

### Institute exit X3 after the review (round 2)

Review round 2 of #70: 1 must-fix, 2 should-fix and nits 1, 2, 3 and 5 (4 and 6 skipped, as
asked), fixed test-first (one commit of tests, all red, then one fix commit per item). #69's
round-2 tip is merged in. Decided alone while fixing (day run 30 Nov 2026), **for the owner to
confirm**:

- **X3-v. The cut-off is the earlier of the UTC and the Asia/Dhaka calendars'** (MF1;
  `retention_cut(now, period)`, one pure SQL function used by the three functions, the three
  restrictive policies and the job's check). On the UTC calendar alone a row went up to 3 days
  before its period ended on the institute's; on Dhaka's alone one could go 2 hours before it
  ended on UTC's (a row of 30 January 20:00 UTC, 13 months). The earlier cut-off is never early
  on either, and late by at most a day and 6 hours in Dhaka, 3 days in UTC, at month ends. **Not
  `tenants.timezone`:** every institute's is Asia/Dhaka (its default; no route or role changes
  it), and reading it would put a `tenants` read into every restrictive policy and make the
  cut-off depend on a row (an unknown zone name would stop every deletion). An institute in
  another zone needs `retention_cut` changed in a migration (X3-h).
- **X3-w. The device ID entries are kept 7 years, as a class of their own, `READ_BY_APP`** (SF1).
  Clearing an ID sends nothing to the devices, so who a device still holds under an ID nobody
  holds is read from the `device_person` and `device_people_batch` entries, and the
  `ID_STILL_ON_DEVICE` guard relies on it. At 2 years they went, the ID could be given to another
  person, and the first one's punches would count as theirs (attendance, entry SMS to their
  guardian). Not `MONEY_MARKS` (they are neither); the database keeps every class but `OTHER` 7
  years, so only `audit_two_year_entities()` changed. `audit-entities.spec.ts` now lists every
  file that reads the audit log with the entities it reads, and fails on a two-year one or on a
  new reader. **Left for later:** keeping the holder in a table of its own rather than in the
  audit log; after 7 years an ID cleared and still on a device is no longer guarded.
- **SF2 (X3-o changed):** a staff decision on an application is `admission_decision`, kept 7 years;
  the form's entries stay 2. Decisions audited before this change keep `admission_application`
  (not relabelled: no institute is live yet, so only development databases hold any).
- **Nit 1: a deleted institute is skipped by the functions too,** not only left out of the list:
  `retention_sms_redact`, `retention_sms_delete` and `retention_audit_delete` return 0 in a
  `DELETED` institute's context (the job's `allowClosed` skips the runner's check, and an
  institute could be deleted between the listing and its turn). In that moment the job's check
  would still count its old rows and log them as left behind: a false alarm, accepted (the purge
  is not built yet).
- **Nit 2 (docs):** X3-d no longer lists promotions under two years.
- **Nit 3:** folded into X3-h (MF1): the two calendars' cut-offs differ by up to 3 days, not "at
  most a day".
- **Nit 5 (legal docs):** the SMS log's row in the privacy policy (its 90 days and 13 months) and
  in the custody agreement's Annex C now carry "[to verify with the lawyer]", as README question 6
  asks the lawyer about them. Both audit rows also name admission decisions and the device ID
  changes (SF1, SF2).

## Exams: a subject without marks parts (day run 30 Nov 2026)

Found on main by the review of #66 (Aliya). A subject whose parts were never set has full marks 0,
and in NONE rounding every band's "at least min% of 0 marks" held, so `subjectResult` gave it A+
(5.0) and a pass; a scheme with ROUND_HALF_UP or CEIL threw instead (a 500 on the preview and the
publish check). NCTB classes 1–5, the coaching templates, and Aliya's Ibtedayi and Alim have no
default parts. What it did on main (`apps/api/test/exams-partless.e2e-spec.ts`, run on main first):
the sheet preview showed "0/0 · A+" for every student and the live tabulation 5.00 for the class;
a part-less sheet with students could not be saved at all (409 `ROSTER_CHANGED`, so the office
saw "not locked" sheets and no reason); and a part-less sheet submitted while its section was still
empty could be locked, so after students joined (roster sync) the class **published** A+ and 5.00
for everyone, to guardians, report cards and the result SMS. **Each item below was decided alone
(day run 30 Nov 2026).** The PR is Tier B; it changes exam behaviour nobody asked for, so it
waited for the owner, who approved the change on 6 Dec 2026.

- **EX-1. A subject with full marks 0 is INCOMPLETE** (`subjectResult`), like one with a blank
  part: no letter, no grade point, not passed. It counts like a missing subject: the student is
  incomplete, with no GPA, pass or division and no merit place, and the subject's stats leave them
  out. Chosen over "F" (a fail nobody earned either) and over leaving the subject out of the
  student's result (a GPA over fewer subjects than the class sits).
- **EX-2. `gradeForMarks` refuses full marks 0** (RangeError) in every rounding mode, so no other
  caller can grade "out of nothing" again.
- **EX-3. Publish is refused while a subject that someone on the roster sits has no parts:** 422
  `SUBJECT_WITHOUT_MARKS` with `subjects` (exam subject id and subject), checked before the
  "lock every sheet" check (409 `NOT_READY`), because setting the parts is what the office must do
  first. The publish check lists them as a blocker (`subjectsWithoutMarks`); the results screen
  names them and keeps Publish off, and a refused publish's toast names them in bn and en. A
  part-less subject nobody sits (an elective nobody chose, a group without students) does not
  block: it grades nobody.
- **EX-4. A part-less sheet cannot be saved or submitted** (422 `SUBJECT_WITHOUT_MARKS`), even with
  no students yet, so it is never submitted, and so never locked, empty. This blocks no normal
  work: there is nothing to enter, and on main a save with students already failed (as
  `ROSTER_CHANGED`). The sheet screen says the parts are not set, keeps Submit off, counts nobody
  as entered and previews "অসম্পূর্ণ / Incomplete". Lock is not checked on its own: it needs a
  submitted sheet, and a part-less sheet submitted before this change, if any, can still be locked
  (publish still refuses the class).
- **EX-5. Creating and opening an exam are unchanged:** offices set parts after creating the exam,
  and the parts of an open exam's subject can still change while it has no marks (as before).
- **EX-6. Published snapshots are not recomputed or rewritten.** A class published on main with a
  part-less subject keeps its stored A+ and 5.00 for guardians, report cards and the SMS until the
  office sets the parts, enters the marks and republishes (tested). Its results screen now shows
  the blocker. To find such classes (read-only, as `postgres` on the institute database):

  ```sql
  SELECT t.slug, e.name_en, cl.code, ec.published_version, count(DISTINCT r.student_id) AS students
  FROM exam_classes ec
  JOIN exams e ON e.id = ec.exam_id
  JOIN class_levels cl ON cl.id = ec.class_level_id
  JOIN tenants t ON t.id = ec.tenant_id
  JOIN exam_results r ON r.exam_class_id = ec.id
  WHERE ec.is_published
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.subjects) s WHERE (s->>'fullMarks')::int = 0)
  GROUP BY 1, 2, 3, 4;
  ```

- **EX-7. No migration, no change to roles, grants, RLS or auth.** Tier B.

Open for the owner:

- **Already published results** found by the query above: unpublish (with a reason) or leave them
  until the parts are set and the class is republished. Nothing was changed for them.
- **Default parts** for NCTB classes 1–5, coaching, Ibtedayi and Alim stay out of scope (AL-3,
  AL-16); with this fix a missing default blocks publishing instead of grading A+.
- **Not run locally:** Playwright and screenshots (no dev servers in the day run). No Playwright
  spec was added: the e2e seed has no exam with a part-less subject, and adding one changes the
  demo data; the API e2e test covers the refusals.

## Issued papers during and after an exit (6 Dec 2026)

The owner's request (6 Dec 2026), answering X2a-s and changing P9-H: "Issued papers must keep
verifying while an institute is read-only (a student's TC must not show as revoked because the
school is leaving). After the institute is fully gone, the public page should say neutrally that
the institute no longer uses Jantrik and to contact it, never 'revoked'." Built in
`20261206100000_verify_during_exit` ([documents.md](documents.md) → Public verification,
[exit.md](exit.md) → Read-only and Not built here, [database.md](database.md) → Documents). The
owner asked only for that behaviour; **every choice below was decided alone (6 Dec 2026), for the
owner to confirm**, the coordinator's design included:

- **VX-a. Read-only papers answer exactly as before.** `document_verify` treats `ARCHIVED` as
  TRIAL, ACTIVE and SUSPENDED: the same S32 fields and the same validity rule
  (`document_validity`), so a TC of a student who left stays VALID, a revoked paper stays REVOKED
  and a leaver's ID card stays not valid, through the whole export window.
- **VX-b. A deleted institute's papers answer only that it left and its registered name:**
  `{status: 'INSTITUTE_LEFT', institute: {name}}` (`tenants.name`, which the tombstone keeps), no
  kind, serial, student, class or date, since Jantrik can no longer check the paper. HTTP 200 and a
  found code, so it never spends the address's not-found budget (and is answered once it is spent).
  This holds from the moment the institute is `DELETED`, whether its register row is still there or
  only its kept hash.
- **VX-c. The hashes are kept in a platform table, `exit_document_codes`:** the code's SHA-256 (the
  primary key, CHECK 32 bytes) and the institute (FK to `tenants`, RESTRICT), nothing else (no
  kind, serial, student or date; so, against the usual convention, no `created_at`). Jantrik's
  record like `tenant_exits`: no `tenant_id`, no RLS, grants only. SELECT of the two columns for
  `jantrik_verify`; nothing for `jantrik_app`, the platform, the receiver, the logins or any other
  function owner (tested); only the owner login writes it. Classified `JANTRIK`: kept with the
  tombstone, never exported (the export already leaves `verify_code_hash` out).
- **VX-d. The lookup order:** a register row by the hash first (its institute TRIAL, ACTIVE,
  SUSPENDED or ARCHIVED: the normal answer; DELETED: the left answer); only with no row, a kept
  hash whose institute is DELETED, or ARCHIVED (a purge under way, rows partly deleted): the left
  answer; a kept hash of an institute in any other status: not found; anything else not found.
  Still NULL unless exactly 32 bytes.
- **VX-e. The database answers flat, the API nests.** `document_verify` returns
  `{instituteName, status: 'INSTITUTE_LEFT'}`, like its flat S32 answer; the API turns it into
  `{status, institute: {name}}`. `PublicVerification` (`@jantrik/shared`) is now the union of
  `PublicDocumentVerification` (the unchanged S32 answer, VALID or REVOKED) and
  `PublicInstituteLeftVerification`; `PublicDocumentStatus` is unchanged.
- **VX-f. The purge's copy step is built now, called from nowhere:** `keepExitDocumentCodes` in
  `packages/db/src/exit/document-codes.ts`, idempotent (`ON CONFLICT DO NOTHING`), to run as the
  purge will (the owner's login in the institute's signed context). **Beyond the
  design:** it refuses any other context (none, or another institute's) and an institute that is
  not `ARCHIVED` or `DELETED` (the purge's states, and the re-purge after a restore), so it can
  never keep a live institute's hashes. X2b must call it first, before `issued_documents` is
  deleted (exit.md → Not built here). Until X2b exists nothing sets `DELETED`, so only the
  read-only half is live.
- **VX-g. The function is replaced in place as its owner:** `CREATE` on `public` granted back to
  `jantrik_verify` for the replacement only and revoked after it, `SET ROLE jantrik_verify`,
  `CREATE OR REPLACE` (the owner, `search_path` and EXECUTE for `jantrik_app` only stay), as
  `admission_lookup` was in `20261117300200`.
- **VX-h. The page:** a neutral card built like the not-found one (border, a muted
  `Building2Icon`, heading, note), then the registered name as the found card shows it (label and
  the name in `<bdi>`); never green or red, never "revoked", "invalid" or "fake". English: "This
  institute no longer uses Jantrik" / "Jantrik can no longer check this paper. To confirm it,
  contact the institute directly." Bangla: "এই প্রতিষ্ঠান এখন আর জান্ত্রিক ব্যবহার করে না" /
  "জান্ত্রিক এই কাগজটি আর যাচাই করতে পারে না। নিশ্চিত হতে সরাসরি প্রতিষ্ঠানে যোগাযোগ করুন।"
  **Spelling:** the brief suggested "জন্ত্রিক"; the verification page's own messages (its footer)
  and most institute-facing messages spell it "জান্ত্রিক", so the new keys do too (the app uses
  both spellings: 15 against 7 in `messages/bn.json`; one spelling everywhere is a small
  follow-up). Every other state renders as before. **No web unit test:** the web app's Vitest covers
  plain TypeScript only (no component tests); the API e2e and the database tests cover the
  answers, and a Playwright spec with the API's answer mocked covers the card (added in review
  round 1, SF1 below; the e2e seed has no deleted institute).

**Open for the owner:**

- **Code hashes after deletion are a new item Jantrik keeps with the tombstone.** The privacy
  policy's and the custody agreement's lists of what stays after an institute is deleted (X-H)
  do not name them; they need the lawyer's look (`docs/legal` was not edited). A hash names no
  person; it identifies a paper to whoever holds that paper (or its QR), and the page then shows
  the institute's registered name.
- **How long the hashes are kept:** proposed as long as the tombstone (deleted with it at X-H's
  second purge after the legal period). The alternative: a fixed period of its own (a TC can be
  checked years after it was issued).
- **A paper revoked before the institute left answers "the institute left", not "not valid",**
  once the institute is `DELETED` (the owner's "never 'revoked'"): the page tells the reader to ask
  the institute. The alternative: leave revoked papers' hashes out of the copy, so they answer "not
  found" after the purge.
- **A cancelled exit after a partial purge:** X-M allows a cancel "until the purge". If a purge had
  started and the exit were cancelled, the papers already deleted would answer "not found" (a kept
  hash of a live institute counts for nothing). X2b should refuse a cancel once the purge starts.
- **Read-only papers answer "valid" with no end** (review round 1 of #73, SF3). During read-only
  nothing can be revoked and no student can be marked as left (every write is refused), and
  read-only lasts until the purge, which is never automatic (X-F; X2b is not built). So an ID card
  of a student expelled after the exit, or a paper issued by mistake, keeps answering "valid" for
  as long as the institute stays read-only. The owner's words ("keep verifying") are followed as
  the default. The alternative: the neutral answer (or a dated note, "the institute became
  read-only on …") for ID cards of a read-only institute, which only prove current enrolment.
- **The page footer under the left card** (SF3): "Verified by Jantrik School. The institute's name
  is the one registered with Jantrik." stays under every card, so under "Jantrik can no longer
  check this paper" it reads oddly. Not changed; for the owner to decide (e.g. no footer on the
  left card, or a footer of its own).

### Issued papers during and after an exit after the review (round 1)

Review round 1 of #73: no must-fix; SF1 to SF3 and the nits applied, tests first where it is code
(the delete guard's and the lock's tests were red). Decided alone while fixing (6 Dec 2026), for
the owner to confirm:

- **VX-i. The purge cannot skip the copy** (SF2). A `BEFORE DELETE` row trigger on
  `issued_documents` (`issued_documents_keep_code_first`, migration
  `20261206100100_issued_documents_keep_code_first`, a second migration in the band since the
  first was already pushed) refuses to delete a register row unless its hash is kept in
  `exit_document_codes` for the row's own institute (`restrict_violation`, the message naming
  `keepExitDocumentCodes` and docs/exit.md). Papers are revoked, never deleted, and `jantrik_app`
  has no DELETE, so only the purge (the owner login) and tests meet it; every fixture that deletes
  register rows keeps the hashes first. A plain invoker trigger function with a pinned
  `search_path`, EXECUTE revoked from PUBLIC like the repo's others. A `TRUNCATE` skips row
  triggers; the purge deletes per institute, so it is not guarded.
- **VX-j. The copy holds the institute's row** (nit): `keepExitDocumentCodes` reads the status
  `FOR SHARE`, so a cancel (which updates the `tenants` row) waits for the copy's commit instead of
  slipping between the check and the insert. **A cancelled exit may still leave kept hashes for a
  live institute** (a cancel after the copy committed): harmless, since `document_verify` answers
  from the register row first and ignores a kept hash of a TRIAL, ACTIVE or SUSPENDED institute.
  The cancel does not remove them (`platform_cancel_exit` unchanged); X2b may tidy them.
- **SF1. Playwright** (`apps/web/e2e/verify.spec.ts`): the left card in bn and en with the API's
  answer mocked (the e2e seed has no deleted institute; the mock allows the web app's origin as
  the API does): the heading and the registered name, no status or result card, no "not valid" or
  revoked wording, nothing green or red. Run by CI only.
- **Wording:** code comments, test names and the exit plan no longer credit the owner with what
  was decided alone; the owner decided only the behaviour in the quoted request. The P9 plan notes
  that P9-H was changed on 6 Dec 2026.

## Build program item 1: the Qawmi structure (6 Dec 2026)

The owner's request (build program item 1): "Qawmi structure: Hifz, Nazera, Nurani/Maktab and
Kitab as departments/jamats (real classes), the Hifz tracker attached to the Hifz jamat; Hijri
academic year (Shawwal to Shaban) as an option. A Qawmi teacher said "Hifz" shown in place of
"class" was wrong." The coordinator's brief added the shape: a generic department table, the
QAWMI template as four departments, the year calendar as GREGORIAN or HIJRI with QAWMI on HIJRI,
the fees module untouched, existing institutes not migrated. Plan:
[plans/qawmi-structure.md](plans/qawmi-structure.md); built in
`20261206200000_departments_and_year_calendar` ([madrasa.md](madrasa.md) → Departments,
[calendar.md](calendar.md) → The Hijri academic year, [database.md](database.md) → Departments and
the year calendar, [promotion.md](promotion.md) → Departments). **Every choice below was decided alone (6 Dec 2026), for the owner to
confirm**; the owner decided only what the quoted request says.

- **QS-1. Departments are generic and optional.** A tenant table `departments` (code, Bangla,
  English and Arabic names, order, active) and an optional `class_levels.department_id`: a class is
  in at most one department. Any institute may use them (no institute-type check). A department is
  deleted only while no class is in it (409 `IN_USE`; deactivate instead); a class may stay in a
  department deactivated since, and the class dialog offers only active ones besides its own.
- **QS-2. The word:** a new label key `department`. QAWMI বিভাগ / Department; the other types
  স্তর / Level, because their `study_group` label is already বিভাগ. Renameable on the labels
  screen like the others; no backfill (the screen's word is the last fallback).
- **QS-3. The template's departments and jamaats are defaults to verify** with a Qawmi madrasa
  (docs/madrasa.md says so): নূরানী / মক্তব (NURANI), নাযেরা (NAZERA), হিফযুল কুরআন (HIFZ), কিতাব
  (KITAB), with Arabic names; Nurani's jamaats নূরানী শিশু, নূরানী ১ম, নূরানী ২য় (Nurani Qaida,
  Ampara, Quran Sharif, Duas and Masail ORAL 100; Diniyat, Bangla, English, Maths WRITTEN 100);
  one Nazera jamaat (Nazera, Tajweed ORAL; Diniyat WRITTEN); classes 1–5 then Mizan to Dawrah in
  Kitab, as the brief listed.
- **QS-4. The Hifz jamaat is হিফয জামাত / Hifz Jamaat / جماعة التحفيظ** (the department keeps
  হিফযুল কুরআন), code HIFZ kept, so the demo's halaqa, its students and history, the tests and the
  Hifz tracker's `tracks_hifz` stay as they were. One jamaat each for Nazera and Hifz; an institute
  adds more (several Hifz jamaats, each with halaqas, work the same).
- **QS-5. The year calendar is its own table, `academic_year_settings`,** not a column of
  `calendar_settings`: that table's UPDATE is granted by column, and a new column there would need
  a grant change on an existing table (Tier C under the brief's rule). The type's default is
  `institute_types.academic_year_calendar`; the institute's row is written on its first change.
  Set on setup → calendar beside the Hijri date settings, and audited as `academic_year_settings`.
- **QS-6. The Hijri year and what is proposed:** year H runs from 1 Shawwal H to the last day of
  Shaban H+1 (Ramadan is the break), by the Bangladesh day and the institute's −1/0/+1. After a
  year, the proposal is the Hijri year whose 1 Shawwal is nearest the day after it ends (an end
  moved a few days for the moon still gives the next year; after a January–December year, the
  Hijri year starting nearest its end, so the demo madrasa's 2026 is followed by 1448–1449). With
  no year before it (setup's "add", the welcome wizard), the year in progress, in Ramadan the
  coming one. Outside the table (before 1440 or from 1480) the Gregorian proposal, or nothing.
  Only a proposal: the dialog says to change the dates when the moon is sighted otherwise.
- **QS-7. The proposed name** is stored like every year's name, in ASCII digits whatever the
  screen's language, with the era word in the institute's own language (its default locale):
  "1447–1448 হিজরি" for a Bangla institute (a Bangla screen shows "১৪৪৭–১৪৪৮ হিজরি", as the app
  shell converts year names), "1447–1448 AH" for an English one. One stored form per institute, so
  the unique name check catches the same year proposed twice. (Changed in review round 1: the
  first version used the screen's digits and language.)
- **QS-8. Who reads departments:** `GET /setup/departments` for OWNER, ADMIN, TEACHER, ACCOUNTANT
  and STAFF ("others read" in the brief, taken as the staff roles); guardians and students get 403.
  Writing is OWNER and ADMIN, as the classes. The students filter reads them from
  `/students/filters`.
- **QS-9. Fees are untouched** (the brief): monthly dues stay by Gregorian month, so a Hijri year
  from 21 March 2026 to 8 February 2027 bills March to February, the first and last month a part
  but charged whole (as any year starting mid-month already was); copying fee terms to the next
  year adds a Gregorian year, so after a Hijri year they land about 11 days late and the copy
  counts those outside the year. Hijri-month fees are later (Tier C). Documented in calendar.md.
- **QS-10. No migration of existing institutes** (the brief: no production institutes yet). Only
  institutes provisioned after this get departments; the owner's local database needs a reseed to
  show them in the demo madrasa (the PR says so). The demo madrasa's year stays January–December
  2026, the seed's: converting it would move every seeded fee, boarding and Hifz date.
- **QS-11. The students list's department filter** (`?dept=`, the brief's "if cheap"): shown only
  when the institute has departments, first in the row; it narrows the classes offered, and
  choosing a department clears a class of another one.
- **QS-12. The two new audit entities (`department`, `academic_year_settings`) are kept 7 years,**
  a new class `NOT_YET_LISTED` in `AUDIT_ENTITIES`: the database already keeps an entity it does
  not list for 7 years, and adding them to the two-year list means changing the definer function
  `audit_two_year_entities()` (Tier C under the brief's rule). To confirm, or to list them as
  two-year in a later migration.
- **QS-13. The QAWMI template's `study_group` word becomes গ্রুপ / Group** (was বিভাগ / Group):
  with বিভাগ now naming the departments, two setup tabs would have read "বিভাগ". QAWMI has no study
  groups. Not asked for.
- **QS-14. The platform's first year stays January–December** (the new-institute form, platform
  code, unchanged): a Hijri institute adds its Hijri year in setup, where the proposal applies.
- **QS-15. Setup:** the departments tab is shown to every institute, after the classes tab, under
  the institute's word (স্তর at a school), in the existing setup tabs' style (the setup area is not
  yet redone with the v3 kit, design backlog 4b). The class list gets department headings only
  once a class has a department; a department with no class gets no heading; classes without one
  come last, under "বিভাগ ছাড়া" (the institute's word).
- **QS-16. The Hifz audit:** every screen showing a halaqa shows the class's own name, so the
  complaint came from the template naming the class হিফযুল কুরআন (fixed by QS-4). Two texts used a
  fixed শ্রেণি or শাখা (the Hifz page's no-halaqa hint, which also said "Hifz class", and the class
  dialog's Hifz switch); both now take the institute's words. The nav's "হিফয" names the module
  and stays.
- **QS-17. Promotion stays within a department** (review round 1 of #75): for a class in a
  department, the new-year wizard's default next class is the next active class of the same
  department by sort order (`nextClassLevel`), so the Hifz jamaat's students are not moved on to
  class 1 nor the Nazera jamaat's into Hifz. At a department's last class (not the last of all)
  there is no next class: the rows default to REPEAT, staying in the class (a row needs a
  decision, and staying moves no one by mistake; Hifz students usually stay several years), the
  run page says why, and the office sets PROMOTE and picks each mover's class (a promoted row with
  no next class asks for one instead of pointing at its own class). The last class of all keeps
  today's rule (graduate). A class without a department behaves as before.
- **Also changed in review round 1:** the calendar page previews the year "next year" would
  propose (after the current year), and "add a year" follows the latest existing year, so the
  year in progress is not proposed again when it exists.

## Build program item 2: daily lesson evaluation (6 Dec 2026)

The owner's request (build program item 2): "Daily lesson evaluation: month grid per
class/subject/book, good/average/weak/absent (renamable), no future dates, monthly printout with
signature lines, guardian view." The coordinator's brief added the shape: a new unpriced module
`LESSON_EVAL`, optional books per subject, the marks' words as renamable labels, one live mark per
student, subject, book and day with idempotent saves, the teachers' edit window, the screens, the
demo and stopping at anything Tier C. Plan:
[plans/daily-lesson-evaluation.md](plans/daily-lesson-evaluation.md); built in
`20261206210000_module_key_lesson_eval` and `20261206210100_lesson_evaluation`
([lesson-evaluation.md](lesson-evaluation.md), [database.md](database.md) → Daily lesson
evaluation, [exit.md](exit.md)). **Every choice below was decided alone (6 Dec 2026), for the owner
to confirm**; the owner decided only what the quoted request says.

- **DL-1. The platform's switch for LESSON_EVAL is its own PR (#77, Tier C).** `platform_set_module`
  is a SECURITY DEFINER function listing the switchable modules; adding LESSON_EVAL to it, to
  `PLATFORM_MODULES` / `UNPRICED_MODULES` and to the platform's module words is a change to a
  definer function and to the platform panel, so item 2 (#76) stopped before it. Without #77 the
  module is on only where an institute is provisioned with it (the demo seed, the tests), and the
  platform screens never show a switch the database would refuse. #77 is
  `20261206210200_platform_module_lesson_eval` (the last definition of `platform_set_module`, 2b's
  body with LESSON_EVAL added), LESSON_EVAL in `PLATFORM_MODULES` and `UNPRICED_MODULES`, the
  platform's word (পাঠ মূল্যায়ন / Lesson evaluation) and tests; merging it is the owner's call.
  Unpriced: the billing SQL is unchanged (it prices CORE, ATTENDANCE, FEES and EXAMS only). A later
  PR that redefines `platform_set_module` carries every module of the latest definition and is
  stacked on any open PR that also redefines it ([database.md](database.md)).
- **DL-2. Books are a tenant table, `subject_books`,** under a subject: a Bangla name (1–80, unique
  within the subject), optional English and Arabic names (the classes' Arabic-name rule), an order,
  active or not; never deleted (no DELETE grant), deactivated. A subject with active books is
  marked per book (a save without one: `BOOK_REQUIRED`); without, the whole subject is. Marks given
  before a subject had books stay under "no book" and are not moved: that sheet opens and prints
  read only, offered in the pickers as "no book (earlier)" while the section has such marks
  (review round 1). The pickers offer active subjects and books; a link to an inactive one opens
  its sheet read only (review round 1: it no longer falls back to another book).
- **DL-3. The words are label keys:** `lesson_mark_good`, `…_average`, `…_weak`, `…_absent` (ভালো,
  মোটামুটি, দুর্বল, অনুপস্থিত; Good, Average, Weak, Absent), short forms `…_short` (ভা, মো, দু, অ;
  G, Av, W, Ab) of **at most 4 letters** (the grid's cells and the print), and `book` (বই / Book),
  the same for every institute type (a madrasa may rename বই to কিতাব). The labels screen lists them
  only while the module is on and refuses a longer short form; the API refuses it too. Review
  round 1: each mark keeps a word and a short form of its own (two marks with one word: 422
  `LABELS_NOT_DISTINCT`), so colour is never the only difference.
- **DL-4. Who marks:** the section's teachers (`section_teachers`, every subject of the section,
  as attendance) and the subject's teachers of that section (`section_subject_teachers`, their
  subject only); OWNER and ADMIN every section. ACCOUNTANT and STAFF do not.
- **DL-5. When:** never a day to come (the institute's today); teachers today and the **7 days
  before**, a constant (`LESSON_EVAL_EDIT_DAYS`; a setting is later); OWNER/ADMIN any day of the
  current year up to today, audited with `lateEdit`.
- **DL-6. A clear keeps the row** with no mark (its version goes on, so a stale phone still meets a
  conflict); clearing a day never marked saves nothing (`entry: null`); the same mark sent again
  changes only the submission id (no new version, no audit entry).
- **DL-7. The roster:** the section's students on its register in the month, by roll; a subject
  of a study group only that group's students, an optional subject only those who chose it.
- **DL-8. The current year only:** sections of the current year; a month outside the year is
  refused (422 `OUTSIDE_YEAR`). Past years' marks stay in the database and the export; no screen
  shows them yet.
- **DL-9. Off days are not shown on the grid:** every day of the month is a column and may be
  marked (a madrasa may teach on a holiday); the demo seeds working days only.
- **DL-10. Audit retention:** `lesson_evaluation` is `MONEY_MARKS` (marks, 7 years);
  `subject_book` is `NOT_YET_LISTED` (setup, 7 years until the database's two-year list names it,
  which is a change to `audit_two_year_entities()`, Tier C, as QS-12).
- **DL-11. The demo:** the Urdu kitab of মীযান gets two books, উর্দু কী পহেলী and উর্দু কী দোসরী
  (titles to verify with a Qawmi madrasa), a new teacher মাওলানা আব্দুল করিম (`01331000004`) as
  its subject teacher in মীযান ক, and four weeks of working-day marks for মীযানুস সরফ (by the class
  teacher) and the first Urdu book (by the Urdu teacher); today left to mark.
- **DL-12. The grid and the phone:** from 1024 px the month grid, below it the day view (a switch
  shows either). A grid cell opens one shared menu of the four marks and clear; in the day view the
  four marks are buttons and tapping the chosen one clears it. Totals in the grid are the month's
  or the year's (a switch).
- **DL-13. The print:** the month's and the year's totals both; the class teacher's signature line
  carries their name; the head's line the institute profile's head title, else "প্রতিষ্ঠান
  প্রধান"; saved marks only (not marks still on a phone); the Hijri months the month spans when the
  institute shows Hijri dates.
- **DL-14. Colours:** GOOD green (success), AVERAGE the accent, WEAK amber (warning), ABSENT grey
  (muted); every cell and chip also shows the word or short form, so colour is never alone.
- **DL-15. The guardian's view covers the current year:** the month (back to the year's start)
  per subject and book with any mark this year, each marked day, the month's and the year's totals,
  and the totals over every subject; the child's card shows this month's totals. A child with no
  section this year and no marks gets no line.
- **DL-16. A deactivated section is read only** (review round 1): the pickers list active sections
  only; a link opens its sheet read only and a save gets 422 `SECTION_INACTIVE`. Its marks stay
  (and the guardian's view and the export keep them).
- **DL-17. Marks kept on a phone for a student or day no longer on the sheet** (moved to another
  section or left before the month) are never sent and are listed with the sheet's problems until
  dropped (review round 1); the "can't reach the server" count includes them.
- **DL-18. Indexes, measured** (review round 1, on a copy with 1.8M marks: a big madrasa's year):
  the sheet reads through the two one-per-key indexes (~1 ms a month); the section index carries
  `book_id` for the "no book (earlier)" probe (0.7 ms for 60 section-subject pairs, 111 ms
  without); no `(tenant_id, subject_id)` index, since the subject's key check on deleting an unused
  subject reads the section index's tenant prefix (~25 ms for that year).

## Build program item 3: accounts (6 Dec 2026)

The owner's request (build program item 3): "Accounts (Tier C, money): chart of accounts,
receipt/payment/journal/contra vouchers, cash book, day book, ledger, trial balance,
income-expense statement for the committee, funds with transfers; fees and donations post into
it." The coordinator's brief gave the defaults (chart with codes and kinds, funds with a General
fund, the four voucher types with balanced lines, gap-free numbers, void never delete, a lock
date, opening balances, the reports, the roles, posting from fees and donations without touching
their write paths). Plan: [plans/accounts.md](plans/accounts.md); built in
`20261206220000_module_key_accounts`, `20261206220100_accounts` and
`20261206220200_platform_module_accounts`, and 3b in `20261206220300_accounts_posting`
([accounts.md](accounts.md), [database.md](database.md) → The books, [exit.md](exit.md)). Two stacked draft Tier C PRs: 3a (the books) and 3b (posting).
**Every choice below was decided alone (6 Dec 2026), for the owner to confirm**; the owner decided
only what the quoted request says.

### decided alone (6 Dec 2026), for the owner to confirm

- **AC-1. The default chart is code data,** the same for every institute type: 11 groups and 23
  accounts (cash 1001, bank 1101, mobile money 1201, staff advances 1301, payables 2001, opening
  balance 3001, fund transfers 3101, fee income 4001, late fines 4002, general donations 4101,
  zakat 4102, lillah 4103, event income 4201, other income 4301, salaries 5001, food 5101,
  utilities 5201, rent 5202, repairs 5203, stationery 5204, event expense 5301, help paid out
  5401, other expenses 5901) and the General fund, copied into the institute's own tables when it
  is provisioned, and for an institute made earlier when its books are started. The names are
  defaults to verify with a madrasa accountant.
- **AC-2. ACCOUNTS is a module, unpriced for now** (never on an invoice, "free for now", like
  HIFZ, DONATIONS, BOARDING and LESSON_EVAL), and **the platform's switch is built in 3a**
  (`platform_set_module` redefined with ACCOUNTS added to #77's list): a definer-function change,
  Tier C. It redefines the function after #77 (merged); any other open branch that redefines it
  must be stacked on this one.
- **AC-3. Self-balancing funds.** Every voucher balances in each fund on its own (not only in
  total), so each fund's books stand alone. A fund's money is its cash and bank lines of live
  vouchers. **No fund goes below zero on any day** (AC-28), enforced by the database at commit for
  each fund a write lowers (the fund rows locked in id order, so concurrent writers queue); the API
  says which fund, its lowest money and the day.
- **AC-4. Fund transfers and restrictions.** A transfer is a four-line journal through the fund
  transfers account (cash or bank of one fund to cash or bank of another). Nothing is transferred
  out of a restricted fund; a restriction is never lifted; the General fund is never restricted
  or closed; a fund closes only when its money is 0.
- **AC-5. Numbers per type and calendar year:** `RV`, `PV`, `CV`, `JV` + year + six digits
  (`RV-2026-000012`), gap-free through a counter row written in the voucher's transaction. A
  fiscal year (July–June) is later work.
- **AC-6. Limits:** ৳1 crore a line (as a fee payment or a donation); 50 lines by hand, 200 for
  the opening journal and postings; a report period at most 366 days.
- **AC-7. The lock date is the owner's alone** (the brief allowed OWNER/ADMIN; narrowed as the
  safer choice): from the books' start to yesterday, removable by the owner. On or before it
  nothing is entered or voided and the opening balances do not change.
- **AC-8. Voids:** OWNER and ADMIN, once, with a reason; a void voucher stays listed (marked) and
  counts in no total. A void that would take a fund, or a cash or bank account (AC-27), below
  zero on any day is refused, and so is a void of a voucher with a line on a closed fund or account (AC-28, AC-29).
  A voucher posted from fees or donations is never voided in the books (its source's
  void posts the reversal, 3b).
- **AC-9. Roles:** OWNER, ADMIN and ACCOUNTANT read everything and enter vouchers and fund
  transfers; OWNER and ADMIN start the books, keep the chart and funds, set the opening balances
  and void; TEACHER, STAFF and GUARDIAN have no route.
- **AC-10. The opening balances** are one live opening journal dated the books' start, typed as
  asset, liability or equity lines (never income, expense or the books' own accounts), each fund
  balanced by the API against the opening balance account. Setting them again voids the live one
  and writes the new one in one transaction (the funds' money checked on the result). Reports
  fold it into the opening balance.
- **AC-11. The books' start** is any day up to today and moves only while no voucher is live.
- **AC-12. The chart's rules:** an unused account or group is deleted; a used account is
  deactivated, never deleted; a default account is never deleted; the opening balance and fund
  transfers accounts are never deactivated; an account's kind and book never change; codes are
  ASCII (Bangla digits typed are converted).
- **AC-13. Cash and bank books:** an asset account may be a CASH or BANK book account; mobile
  money (bKash, Nagad) is a bank-book account. Receipts, payments and contras are defined by them.
- **AC-14. Audit retention:** `voucher`, `account`, `account_group`, `account_fund` and
  `accounts_settings` are `MONEY_MARKS` (7 years: books of account).
- **AC-15. Report choices:** live vouchers only; the income and expense statement leaves the
  opening journal out; the fund statement counts each voucher's net movement in a fund (in when
  above zero, out when below; a contra inside one fund shows nothing); balances show Dr/Cr, never
  a bare minus; signature lines (accountant, head/muhtamim, for the committee) on the trial
  balance, income and expense and fund statement papers.
- **AC-16. Texts:** a narration follows the donations' visible-name rule (1–500), a line's note the
  free-text rule (1–200), through the same database functions.
- **AC-17. The demo:** the madrasa's books start on the year's first day with opening balances and
  six vouchers (none a fee or a donation), [demo-accounts.md](demo-accounts.md) → Accounts.

#### 3b: posting from fees and donations

- **AC-18. A void posts a reversal, dated the void's day** (the brief asked to choose and say
  why): the posted voucher stays, and a new voucher with every line's side swapped (a receipt
  turns payment, a payment receipt, a journal stays a journal) undoes it on the day the source was
  voided. Why: a closed or locked day never changes, a report printed for the committee stays
  true for its period, and the books show both the money and its undoing, as an accountant would
  write it. The alternative (voiding the posted voucher) would change past days and could not
  work across the lock date. A posted voucher is never voided in the books (409 `POSTED`); a
  fund transfer's reversal may move money out of a restricted fund (it undoes a transfer into it):
  the database holds a reversal to the exact mirror of a live posted voucher, once (AC-31).
- **AC-19. No fees or donations write path changed.** The books read the money events through
  two read-only classes (`FeeMoneyEvents`, `DonationMoneyEvents`: rows written or voided since a
  cursor, in the books' transaction) and post them in transactions of their own. The after-commit
  trigger is an observer on the audit service: every fee payment, donation, disbursement and
  transfer write (and their voids) is already audited, so an observer on those entities queues a
  posting run after the commit without a line in the fees or donations services. The observer
  only queues, fire and forget: its after-commit callback starts the queueing and returns at once
  (review round 2: it had returned the queueing's promise, which the request waited for), so the
  payment's answer never waits for the module check or Redis; a failure there is logged and never
  reaches the payment. An online payment's gateway amounts come from the payments module
  (`FeeOnlineHooks.chargesOf`, read only; review round 2): the fees reader reads no payments
  table (rule 4).
- **AC-20. Once, by the source key; held, never lost.** Each money event (`fee-payment:<id>`,
  `donation-void:<id>`, …) gets one `accounts_postings` row: POSTED (with its voucher), SKIPPED
  or HELD. An event voided before it was posted never enters the books (both SKIPPED, VOIDED);
  one before the books' start is SKIPPED (BEFORE_START). A held event (LOCKED, FUND_BALANCE_LOW,
  BOOK_LOW, RESTRICTED, MAPPING, ERROR) is tried again nightly, on "Post now" and after a
  hand-made change to the books (AC-39; after the new events, AC-35) and never stops the others; POSTED and SKIPPED rows never change (a database trigger). The owner may move
  the lock date back to let a LOCKED one in.
- **AC-21. Event days:** a fee payment posts on its recorded day (`recordedOn`, the day the money
  came, as the fees' reports count it), a donation on its received day, a disbursement on its
  paid day, a transfer on its day, a void on the day it was voided (the institute's timezone).
- **AC-22. Default maps,** until the owner or an admin changes them in setup: cash and "other" →
  cash 1001; bKash, Nagad and Rocket → mobile money 1201; card, other online and bank → bank 1101;
  every fee head → fee income 4001 and late fines → 4002, both in the General fund; a donation
  fund's income by its kind (zakat 4102, lillah 4103, others 4101) and its payments → help paid
  out 5401; a fee paid online through the gateway → bank 1101 (the `GATEWAY` map, AC-34). A change
  applies from then on; a posted voucher never changes.
- **AC-23. Each donation fund has its own books fund, linked once.** At its first posting it links
  to an open books fund with the same name and restriction that no other donation fund uses (never
  the General fund), otherwise a new books fund of its name is made (audited). A restricted
  donation fund's money only goes to a restricted books fund; a books fund serves one donation
  fund; the link never changes (a database trigger). The owner or an admin may link one before
  its first posting. A name clash with a fund of another restriction holds the event (MAPPING).
  Review round 1: checked at every posting, not only the first: a donation fund restricted later
  restricts its books fund (a restriction only tightens; audited), and a link to the General fund
  holds the event (MAPPING); a map onto the General fund is refused; a books fund holds fees or a
  donation fund's money, never both.
- **AC-24. Payments from donation funds and transfers between them are cash** (the donations
  module records no method for them): they post through the cash method's account, so the cash
  book shows them. A madrasa that pays from the bank re-maps the cash method or enters a contra.
- **AC-25. When it runs:** after the commit (the queue `accounts-posting`, a 2-second delay, runs
  queued within 2 seconds of each other are one; only for an institute with ACCOUNTS on), after a
  person's hand-made change to the books (a run that also tries the held ones, AC-39), before
  every report and the overview (a short run of at most 100 new events and 3 seconds, before the
  report's transaction, AC-37; the rest is counted in the banner), on demand ("Post now", also
  before its request's transaction, AC-37) and nightly at 02:30 Asia/Dhaka for every live
  institute. One posting at a time per institute (an
  advisory lock per posting transaction; runs may overlap, the source key makes that harmless).
  The cursor stays 5 minutes behind the database's clock (longer than any 15-second
  transaction), and a run that stops early moves it up to the first event it left (AC-41); the
  nightly run and "Post now" also read a week behind it (AC-36). The banner
  above the overview and every report (and on paper) says how many events wait and which are
  held, and why; each report's answer carries it (so the print matches the report). The books'
  start freezes once the first posting exists (a posted voucher is live).
- **AC-26. Who:** OWNER, ADMIN and ACCOUNTANT see the banner and may post now; OWNER and ADMIN
  change the maps (`accounts_posting_map` audited, `MONEY_MARKS`). The posting queue is dropped
  at an institute's exit like the other per-institute queues.

#### 3a review round 1 (#78)

The numbers continue after 3b's AC-18..AC-26 (#80, stacked on #78).

- **AC-27. No cash or bank account below zero, unless a bank account is allowed an overdraft**
  (rewritten in review round 2 of #78; decided alone (6 Dec 2026), for the owner to confirm).
  Every account with a book (cash, bank, mobile money) is checked on every day from a write's
  date on, whatever the funds (409 `BOOK_BELOW_ZERO`, naming the account; the database's
  `ACCOUNT_BOOK_BELOW_ZERO`): a cashbox cannot hold less than nothing, and a bKash number at 0
  cannot pay 2 000. A per-account flag `allow_overdraft` (default off for every account, the bank
  included) lets a bank account go below zero: only on a bank account (`accounts_overdraft_bank`:
  never cash in hand, the mobile money account or an account with no book; the verification of
  round 2 found the check let a NULL book through, so an income or payable account could get the
  flag and keep it), set only by the owner or an admin in setup (audited), and taken back only
  while the account is at zero or more on every day (409 `ACCOUNT_OVERDRAWN`). The safe default:
  an entry error shows up instead of a negative book; an institute with a real overdraft turns it
  on for that account. The fund's money never goes below zero either way. (Mobile money is a bank
  book; only the chart's own mobile money account is told apart, by its system key: one the
  institute adds itself with a bank book counts as a bank account.)
- **AC-28. Every day, not only today.** No fund and no cash or bank account (AC-27) is below zero
  at the end of any day from the write's date on: a back-dated payment and the void of an older
  receipt are checked against the days between (409 with the lowest money and its day). The same
  functions (`account_fund_low`, `account_book_low`) in the database's commit check and in the
  API. The commit check runs them once per voucher (a void's check and its last line's), not once
  per line: each reads a fund's or an account's whole history (review round 2 of #78).
- **AC-29. Closing and voiding:** a fund closes only when its money is 0, and an asset, liability or
  equity account only when its balance is 0 (both in the database; review round 2: a payable
  holding 5 000 was closable, and its vouchers then could not be voided); income and expense
  accounts close with a balance (their vouchers wait for a reopen to be voided); a voucher with a line on a closed fund or
  account is not voided (409 `VOID_CLOSED`: open it first), so a void never brings money back
  into a closed fund; the line and void checks read the fund and account `FOR SHARE`, so a close
  and a line wait for each other. The opening journal is dated the books' start (the database).
  A voucher counter's last number must belong to a voucher at commit (`VOUCHER_COUNTER_GAP`).
- **AC-30. The database holds the shapes:** the opening journal only of asset, liability and equity
  accounts; a fund transfer only of cash, bank and the fund transfers account, in two funds or
  more, the money in total unchanged. A line added after `SET CONSTRAINTS ALL IMMEDIATE` is
  checked again at commit (a constraint trigger on the lines).
- **AC-31. A reversal (3b) is an exact mirror, once:** a voucher with `reverses_id` must reverse a
  live posted voucher that is not a reversal itself, of the same purpose, the type turned round
  (receipt and payment), every account-and-fund sum of the two zero; a voucher is reversed once at
  most (a unique key). Only such a reversal may move money out of a restricted fund (the mirror of
  a transfer into it). Moved into 3a from 3b's migration (#80's round 1).
- **AC-32. One lock order:** the request's advisory lock, the funds the write touches (id order),
  the accounts (id order), the voucher counter, the voucher's row (inserted, or updated by a
  void); a fund or account the write lowers is written, the others read `FOR SHARE`. The settings
  row is read `FOR SHARE` wherever a guard reads it (the insert and void guards read the start and
  the lock date; replacing the opening journal takes it at the void, before the counter): only
  share locks are taken on it, so its place in the order does not matter. The API takes the fund
  and account locks before the counter, the database's commit check the same, so a void, an
  opening replaced and a voucher never wait on each other in a circle. A second click on void
  waits at those locks for the first and is then told `ALREADY_VOID` (review round 2). 3b writes
  two vouchers in one transaction (a payment and its gateway charge): every lock of both before
  the first counter, then each one's counter and row in type order (AC-40).

#### 3b review round 1 (#80)

- **AC-33. A void after the books' start of money from before it is posted** (the reviewer's
  decision, recorded): the money really left after the start, so the void is posted on its own day
  as the reversal of the voucher today's maps would give the original (there is no posted voucher
  to mirror, so it names none), and for 30 days a note under the banner lists it ("voids of money
  from before the books' start"). The original stays out of the books (the opening balances hold
  it). One case is held instead (RESTRICTED, a reason of its own since review round 2; MAPPING
  before): a transfer into a restricted fund from before the start, voided after it, would take
  money out of a restricted fund, which only the mirror of a posted transfer may (AC-31). So would
  a transfer out of a donation fund that was restricted after the transfer was made (its books
  fund is restricted at the next posting, AC-23, before the transfer is posted). Neither ever
  posts, and nothing in the setup clears it (verification of round 2: the earlier banner text
  sent the owner to the fund's opening balance, which changes nothing): the event stays listed
  with its reason, and for the books to show it the amount is entered by hand as the committee
  decides (a hand-made transfer out of a restricted fund is refused too, so as a payment from it
  and a receipt into the other fund). **Open for the owner:** a way for the owner to dismiss a
  permanently held event, with a reason, audited (not built now: the reviewer's decision).
- **AC-34. Online (gateway) fee payments:** mapped by their channel (`GATEWAY`, bank 1101 by
  default), not by the instrument SSLCommerz reports (a bKash payment through the gateway is
  settled to the bank, not paid to the institute's bKash number). The gateway's charge (validated
  amount less store amount, as the online payments report counts it), when known, is a payment of
  its own on the same day: gateway charges 5205 (a new default account; other expenses 5901 for
  books started before 3b) against the gateway's money account, in the fund that got most of the
  money. So the bank shows what really arrives. A void reverses the charge too (a voided online
  payment may be applied again, which posts it again). The payment and its charge (or their
  reversals) are written together (AC-40); the validated and store amounts come from the payments
  module (`FeeOnlineHooks.chargesOf`, AC-19).
- **AC-35. New events first; held ones apart:** each run posts the events not tried yet, then, if
  it is one that retries them (AC-39), tries held ones again (least recently tried first, AC-39;
  200 on "Post now" and after a hand-made change, 1 000 nightly; none after a fee payment or a
  donation nor before a report, review round 2), which never count toward a run's completeness.
  So held events never starve new ones, and a job never queues itself again because some are
  still held. A held event dated before a
  start moved later is skipped (BEFORE_START).
- **AC-36. Late commits:** the nightly run and "Post now" read a week behind the cursor (the source
  keys make it cheap); the status counts such an event as waiting until then (read a page at a
  time, AC-41).
- **AC-37. The run before a report** happens before the report's transaction (a guard), as no one
  (its audit entries name no person, as a queued run's), and the report goes on after at most
  5 seconds whatever the posting does; a read-only institute posts nothing and logs nothing.
  Review round 2: "Post now" likewise (`PostNowGuard`: the whole run before the request's
  transaction, as no one, so it never counts as a hand-made change; the status then read in it).
- **AC-38. A cash or bank account below zero holds a posting** (BOOK_LOW, renamed from CASH_LOW in
  review round 2), as a fund's money does: every cash, bank and mobile money account, unless a bank
  account is allowed an overdraft (3a's AC-27).

#### 3b review round 2 (#80)

- **AC-39. Held events are tried again only nightly, on "Post now" and after a hand-made change to
  the books** (decided alone (6 Dec 2026), for the owner to confirm). Before, every queued run
  after a fee payment or a donation and every report tried up to 200 (or 20) held ones again: an
  event held for good (a closed mapped account, an ERROR) was retried, and an ERROR logged, at
  every payment of the day. Now a run after an ordinary payment's commit and the run before a
  report post the new events only; held ones are tried by the nightly run (1 000), by "Post now"
  (200) and by a run queued after a person's change to the books that may release them (200): a
  voucher or its void (the opening and fund transfers too), the settings (the lock date), a map,
  an account (an overdraft allowed) or a fund, its audit entry naming a person (a posting's own
  entries name no one, so a posting never queues one). An event held for an unknown failure
  (ERROR) is logged once, when it comes to be held, not at every try. Why: a held event waits for
  a person's change; trying it at every payment cost a run's time and filled the log, and trying
  it after the changes that can release it posts it as soon as it can be. Verification of round
  2 (the reviewer's finding and fix): held ones were tried oldest day first, and a try failing for
  the same reason changed nothing, so 200 old events held for good (the owner locked their month)
  took every turn and a payout released today by an overdraft waited for the nightly run, or
  forever past 1 000. Now every failed try stamps the row (`updated_at`) and the held ones are
  tried least recently tried first, so each gets its turn.
- **AC-40. An event's vouchers are written together, under one lock order** (the reviewer's
  finding: an online payment's receipt took its counter, then its charge's fund lock, while a
  hand-made receipt in the same fund held that fund and wanted the counter: a deadlock).
  `AccountsService.writeVouchers` takes every fund and account lock of all the vouchers (AC-32's
  order) before the first counter, then in type order (CONTRA, JOURNAL, PAYMENT, RECEIPT) each
  one's counter and at once its row (the database takes a number only from its counter's last
  step, so two of one type are each numbered in turn; verification of round 2: no caller writes
  two of one type today, and taking both counters first refused the first insert), and checks
  their money together (one day). A books fund restricted because its
  donation fund was restricted later (AC-23) is restricted under those locks too, not before them.
- **AC-41. A long wait is read a page at a time:** each source is read by (time, stream, row id),
  500 rows a query; a run takes the oldest events up to its limit (2 000 a job, 500 on "Post now",
  100 before a report) and moves the cursor up to the first event it left (never closer than
  5 minutes to now, never back), so the next run starts there; the status counts the waiting
  events up to 1 000 and then says more wait (`waitingMore`; the banner: "more than 1 000").

## Build program item 4: payroll (7 Dec 2026)

The owner's request (build program item 4): "Staff and teacher salary (Tier C, money), from the
approved payroll plan: monthly pay, advances, deductions with reasons, increments, loans, which
fund pays it; payouts recorded only." The sprint-level plan [plans/payroll.md](plans/payroll.md)
(PY-1 to PY-30) was approved with its recommended defaults and is not re-decided here; the build
plan is [plans/payroll-build.md](plans/payroll-build.md). Built in three stacked draft Tier C PRs:
4a (`20261207100000_module_key_payroll`, `20261207100100_payroll`,
`20261207100200_platform_module_payroll`, `20261207100250_payroll_review`: setup, employees,
structures, runs, payslips, the sheet, my payslips), 4b (`20261207100300_payroll_payouts`,
`20261207100310_payroll_review_lines`: payouts recorded only, advances and loans) and 4c
(`20261207100400_posting_map_kind_payroll`, `20261207100500_payroll_posting`: which fund pays it,
payroll posted into the books). Docs:
[payroll.md](payroll.md), [database.md](database.md) → Payroll, [exit.md](exit.md).
**Every choice below was decided alone (7 Dec 2026), for the owner to confirm.**

### 4a: decided alone (7 Dec 2026), for the owner to confirm

- **PB-1. PAYROLL is a module, unpriced for now** (never on an invoice, "free for now", like
  ACCOUNTS), and **the platform's switch is built in 4a**: `platform_set_module` redefined (as
  `jantrik_platform`) with PAYROLL added after 3b's list. A definer-function change (Tier C); any
  other open branch that redefines it must be stacked on this one.
- **PB-2. The usual components** ("create the usual components", safe to repeat): মূল বেতন / Basic
  (the system basic, always a fixed earning), বাড়ি ভাড়া / House rent 50 % of basic, চিকিৎসা ভাতা /
  Medical ৳500, যাতায়াত ভাতা / Conveyance ৳300, বকেয়া / Arrears (the run's, never in a structure);
  4b adds অগ্রিম কর্তন / Advance recovery. The amounts are placeholders: **verify** with a madrasa.
- **PB-3. A structure is never edited.** A version runs from the 1st of a month; a correction of a
  month is a newer version of the same month (the latest written wins for that month), so what a
  past payslip was computed from stays readable.
- **PB-4. Arrears are proposed, never added by themselves:** for each of the last 12 months a
  person was paid, what the structure now in force would have paid (earnings less structure
  deductions, the same days) less what was paid for it (its structure lines and arrears already
  paid); only a positive difference, only on a MONTHLY draft, added by the preparer with a tap,
  and worked out again whenever the draft is computed again. A month's arrears are paid once
  (PB-37).
- **PB-5. A supplementary run** pays the structure only to someone whose structure pay for that
  month no other run issued (never, or voided: PB-36); for anyone else it starts empty, for lines
  by hand. Any number of supplementary runs; one live MONTHLY run a month.
- **PB-6. The payslip's header is the institute's name, as the fee receipt prints it**, not a
  PAYSLIP document template (the template system's work would not be cheap): A4 portrait, one a
  page, black on white, the account masked to its last 4, signature lines; printed with the report
  cards' print rules.
- **PB-7. The preview token** is the SHA-256 of the canonical text of every payslip, line and total
  of the run as the approver saw it (`previewString`); approval with another token is refused (409
  `RUN_CHANGED`).
- **PB-8. Numbers at approval:** `PS-YYYY-NNNNNN`, the year of the approval day (not the pay
  month's: a December run approved in January is numbered in January's year), one series a year
  for the institute, in employee-code order; a payslip with nothing to pay (gross 0) is left out
  at approval (`NOTHING_TO_PAY`) and takes no number.
- **PB-10. Own pay** (PY-5): the service refuses (403 `OWN_PAY`) and a trigger refuses the same
  writes by the request's signed user, unless the user is an ACTIVE OWNER (their changes to their
  own pay flagged `OWN_PAYSLIP`). Admins approving is off by default; an admin never approves a run
  holding their own payslip. A payout account change is flagged when it is newer than the last
  approved monthly run (before the first one, since the person was put on payroll: PB-43). Only
  the owner lets admins approve (PB-38).
- **PB-11. A draft is computed again whole** (every computed line rewritten); lines by hand,
  accepted arrears months and exclusions stay; a line by hand whose amount no longer fits under the
  net-at-zero rule keeps its row and its amount moves to what fits (the amount wanted kept,
  PB-41). A run is for this month,
  next month or an earlier month. A cancelled run is kept with its reason.
- **PB-12. My payslips** for any staff role while PAYROLL is on: only the person's own ISSUED and
  VOID payslips; another's or a draft is 404 (never 403). In the sidebar's overview group. The
  demo madrasa has PAYROLL on with no payroll data (the Playwright spec makes its own).
- **PB-13. Account numbers in full on the employee screens** for OWNER, ADMIN and ACCOUNTANT
  (they prepare the bank advice in 4b); masked to the last 4 on payslips, in payslip snapshots and
  in audit rows; exported in full at exit (the institute's own records).
- **PB-14. Departures from the build plan:** no "copy another employee's structure" (the new
  structure form starts from the person's latest version); no separate advisory lock for a
  draft's writes (the run's row `FOR UPDATE` first in every write to a run or its payslips, the
  payslip triggers read it `FOR SHARE`, the counter last; approval takes one, PB-35); a gross-0 payslip at approval is `NOTHING_TO_PAY`, not
  `NO_STRUCTURE` (PB-8).

### 4a review round 1 (#81): decided alone (7 Dec 2026), for the owner to confirm

- **PB-35. Approval computes the draft again and refuses a stale one.** Approvals in an institute
  go one at a time (an advisory lock); each computes the draft from today's inputs and approves
  only if it is still what the approver saw (the preview token), else 409 `RUN_CHANGED` with
  nothing kept. The run screen then computes the run again itself and says so; the approver checks
  it and approves again. (Chosen over approving whatever the draft computes to: the approver
  always approves exactly what was on the screen.)
- **PB-36. A month's structure pay is paid once a person, whatever the run.** A draft (MONTHLY or
  SUPPLEMENTARY) gives no structure pay to someone whose month another run issued with a
  structure; a MONTHLY payslip with nothing else on it is left out as `PAID_ALREADY` (an engine
  reason, lifted when the other payslip is voided). Only a payslip with a structure counts: a
  supplementary payslip of lines by hand alone does not stop the month's pay. The database
  refuses a second issued one at commit (`PAYROLL_PAID_TWICE`).
- **PB-37. A month's arrears are paid once.** Once an arrears line for a month is issued to a
  person, that month is never proposed again, and a draft holding it drops it when computed again;
  a later correction of that month (a second back-dated increment) is a line by hand with its
  reason, or a void and a new run. The database refuses a second at commit
  (`PAYROLL_ARREARS_TWICE`).
- **PB-38. Only the owner lets admins approve** (or stops them): the API (403 `OWNER_ONLY`; an
  admin may still save the rounding and the note) and a trigger. The database also checks who
  approves: the person named, an active owner or, with the setting, an active admin.
- **PB-39. The preview token covers where the pay goes**: each payslip's payout method and masked
  account, each arrears line's month and the flags (sorted), with every payslip, line and total.
- **PB-40. Own pay in the database, exactly:** the trigger now also covers leaving oneself out or
  putting oneself back for a person's reason, and a leaver's draft payslip goes with its lines
  whoever computes the draft. Accepting one's own arrears and a supplementary run naming oneself
  are refused by the API only (403 `OWN_PAY`): the engine writes arrears lines and payslips itself
  each time anyone computes a draft, so a trigger cannot tell them apart.
- **PB-41. A capped line by hand moves in place:** the database grants an UPDATE of a line's
  amount alone, on a draft, cut below what was wanted only when nothing is left to pay (net 0).
  So a preparer computing a draft that holds the owner's deduction on their own payslip never
  fails.
- **PB-42. Too large is 422 `AMOUNT_TOO_LARGE`**: a payslip above ৳2 crore gross or a line above
  ৳1 crore (arrears included) is refused with the person's id, before the database's CHECK.
- **PB-43. Flags:** a payout account changed is flagged when newer than the last approved
  monthly run or, before the first one, than the person's record; "new structure" and the
  owner's own structure follow the structure the payslip was computed from.
- **PB-44. Issued only in an approved run:** the database refuses an issued payslip in a run left
  as a draft or cancelled.
- **PB-45. The payslip shows the shortfall:** a deduction the pay did not cover shows what was
  due and what was not deducted, and the payslip the month's total not deducted, on paper and in
  "my payslips".

### 4a review round 2 (#81): decided alone (7 Dec 2026), for the owner to confirm

- **PB-63. A month whose arrears were paid later is voided after them.** Voiding a payslip whose
  month's arrears a later payslip paid is refused (409 `ARREARS_PAID_LATER`, naming that payslip):
  paid again at the new structure, the month would pay its arrears twice. Void the arrears payslip
  first, then the month; a supplementary run then pays the month at the structure in force. The
  database refuses, at commit, a month's pay from a structure while that month's arrears stand
  issued on another payslip (`PAYROLL_ARREARS_PAID`). Chosen at the void rather than at computing
  or approving: the void is where the problem starts, and its message says what to do. Voiding the
  arrears payslip also gives back the other arrears months it paid (and, from 4b, its advance
  recoveries); a supplementary re-issue of its month carries neither: they come back in the next
  monthly run (arrears within its 12-month lookback), or by hand.
- **PB-64. The engine's reasons are its own.** A reason typed to leave a payslip out is never
  `NO_STRUCTURE`, `PAID_ALREADY` or `NOTHING_TO_PAY` (any letter case: 422 `RESERVED_REASON`), so
  computing again never lifts a person's choice and the database's own-pay rule never passes one.
  Not a separate column for the engine's reasons: the database cannot tell the engine's write from
  a person's (PB-40), so a column would add no rule it could hold.
- **PB-65. An employer's share or a shortfall above ৳2 crore** on one payslip is refused like a
  gross above it (422 `AMOUNT_TOO_LARGE`, PB-42): each is stored in a column holding at most ৳2.1
  crore.
- **PB-66. The Bangla salary sheet CSV** prints each payslip's status in Bangla (খসড়া, জারি,
  বাতিল); the English one keeps the code (`DRAFT`, `ISSUED`, `VOID`).

### 4a after review round 2 of #82 (#81's nits): decided alone (7 Dec 2026), for the owner to confirm

- **PB-76. A payslip's void waits for an approval in flight** (the institute's approval lock,
  taken first): an approval computing the next month could otherwise pay arrears for the month
  being voided, and paying that month again would then fail at commit (`PAYROLL_ARREARS_PAID`, a
  500).

### 4b: decided alone (7 Dec 2026), for the owner to confirm

- **PB-15. References.** A bKash or Nagad TrxID is 8 to 20 letters and digits (typed with spaces
  or hyphens, kept without them, upper case); a bank transfer's or a cheque's reference is 4 to 40
  letters, digits, `/` and `-`; cash has none. One TrxID is on one live payout of its method in an
  institute (a unique index, plus a check first for a clear 409 `TRXID_USED`; no advisory lock: two
  at once meet the index). A voided payout's TrxID may be used again. **Superseded by PB-77**
  (review round 2 of #82): the check now runs under the fees module's per-TrxID lock; the index
  still settles a race that slips past it.
- **PB-16. Pay many at once** is cash, bank or cheque only (a wallet's TrxID differs person by
  person); all or nothing; each payslip is paid what is left on it, with one reference and one day.
- **PB-17. Who voids:** the OWNER or an ADMIN voids a payout, a repayment or an advance, with a
  reason; the ACCOUNTANT records but does not void (as PY-29: the people who give advances undo
  them); an admin never voids their own (`OWN_PAY`). An advance's payout is voided only with the
  advance (`ADVANCE_PAYOUT`), so an advance is never left given with nothing paid out.
- **PB-18. The bank advice and the wallet lists** take the payslips whose method at approval was
  BANK (or BKASH, NAGAD), what is left to pay on each, and **the employee's current account
  numbers** in full; an account changed after the run was approved is marked "check before sending
  money" (it was never on the approval screen's flags); a bank payee with no account number is
  listed apart, out of the letter and its total.
- **PB-19. An ADVANCE is recovered whole** (its instalment is its amount) from its first month; a
  LOAN by a fixed instalment. Either is cut to what fits under the net like every deduction; the
  rest is recovered in later months.
- **PB-20. Advance numbers** `ADV-YYYY-NNNN` (PY-17), one series a year for the institute, the year
  of the day the advance is recorded (not the day given); opening balances are numbered too.
- **PB-21. An opening balance** (PY-20) records no payout and is the only write here with no
  request id (it is typed once at go-live; a duplicate is voided while nothing has been
  recovered). Its day given may be any past day; a new advance's is today or up to 31 days back.
- **PB-22. Repayments** are cash, bank, bKash or Nagad (no cheque: a cheque is recorded as BANK
  when it clears), never more than what is left.
- **PB-23. Recoveries** go on MONTHLY drafts only (a supplementary run pays what was missed, without
  recovering); oldest advance first; approval is refused when an advance changed since the draft
  was computed (repaid, voided, recovered on another payslip): from review round 1 of #81 approval
  computes the draft again and answers 409 `RUN_CHANGED` (PB-35), the check that each recovery
  still fits its advance (409 `RECOVERY_CHANGED`) staying as a last guard.
- **PB-24. The payout list** shows at most a year at once (422 `RANGE`), today by default.
- **PB-25. Staff see their own advances and loans** on My payslips (amount, instalment, recovered,
  left, status), not the payouts' references or accounts.

### 4b review round 1 (#82): decided alone (7 Dec 2026), for the owner to confirm

- **PB-46. Every advance has its request id** (opening balances too, replacing PB-21's "no
  request id"): unique in the institute (`client_request_id`, the database). A retry with the same
  id returns the advance given when every field matches (the person, kind, amount, instalment,
  first month, day given, opening and its recovered part, reason, and the payout's method and
  reference) and the same person records it; anything else is 422 `IDEMPOTENCY_MISMATCH`, as is an
  id already used by a payout. Advances written before the migration get a fresh id.
- **PB-47. Opening balances, who:** the OWNER or an ADMIN until the institute's first approved
  MONTHLY run (go-live), the OWNER alone after it (403 `OPENING_OWNER_ONLY`; the database too,
  `PAYROLL_OPENING_WHO`). An approved supplementary run does not end go-live. The give dialog
  turns the opening switch off for an admin after it and says why.
- **PB-48. A repayment's TrxID is one transfer:** a bKash or Nagad TrxID is on one live repayment
  of its method (a partial unique index, free again after a void), never on a live payout (and a
  payout's never on a live repayment), and never one the fees or the donations module counts:
  asked through their own services (`FeeTrxIds.inUse`, `DonationTrxIds.inUse`) under the fees
  module's per-TrxID lock (MD-26), never by reading their tables; all 409 `TRXID_USED`. **The
  gap, not built (a follow-up):** a fee payment or a donation can reuse a TrxID a staff repayment
  or a salary payout used, since fees and donations do not ask payroll about a TrxID (that needs a
  payroll interface they can call, as neither reads payroll's tables); and a salary payout's TrxID
  is checked against payouts and repayments only, not against fees and donations (a repayment's
  is).
- **PB-49. A wallet TrxID's form in the database too:** a CHECK on payouts and repayments (8 to 20
  upper-case letters and digits, as the API stores it).
- **PB-50. Nobody voids their own payout, repayment or advance** (PY-5): the API already refused;
  now the triggers too (`OWN_PAY`; the owner may, as everywhere in payroll).
- **PB-51. A recovery line only on a monthly payslip** (PB-23), in the database too
  (`PAYROLL_RECOVERY_MONTHLY`).
- **PB-52. An advance given in Jantrik is paid out in full with it:** at commit, a live advance
  that is not an opening balance has live payouts of exactly its amount (`PAYROLL_ADVANCE_UNPAID`),
  so its payout is voided only with it (the database now holds PB-17's `ADVANCE_PAYOUT`).
- **PB-53. Nothing due:** a payslip with a net of ৳0 shows "nothing due" (`NOTHING_DUE`), counts
  as paid in the run's totals and is never offered for payment.
- **PB-54. The bank advice's changed accounts:** on the printed letter, accounts changed after the
  approval are listed in a section of their own, each marked "check before sending money", with
  their own subtotal; they stay in the letter's total (the money is still owed: the mark asks to
  check the number, not to hold the pay). The CSV keeps one row a person and one total.
- **PB-55. A wallet payee with no wallet number** is named apart on the bKash or Nagad list, out
  of the list and its total (as the bank advice does for a bank payee with no account number).
- **PB-56. The payout list's totals are over the whole range** (sums in the database, by method
  and by who recorded); the list shows the newest 500 payouts and says how many fall in the range
  when there are more (choose fewer days to see them all).
- **PB-57. A double click replays:** a payout, a pay-many batch, an advance and a repayment take a
  lock on their request id (an advisory lock for the transaction) before looking for a first one,
  so a second click at once waits and gets the first answer. A retry matches every field and the
  person recording (MD-29), else 422 `IDEMPOTENCY_MISMATCH`.
- **PB-58. Pay many pays what the screen showed:** each payslip is sent with the amount the screen
  confirmed; if what is left on any changed meanwhile, the whole batch is refused (409
  `AMOUNT_CHANGED`, with the payslip and what is left now) and the screen reloads the payments.
- **PB-59. Never paid before the approval:** a payout's day paid is never before the day its run
  was approved (422 `PAID_BEFORE_APPROVAL`; the API only).
- **PB-60. No advance to a leaver:** nobody with a leaving date (past or still to come) is given an
  advance or a loan, opening balance included (409 `EMPLOYEE_LEFT`). The give dialog lists active
  people only and leaves out the person giving (unless the owner, who may give to themselves).
- **PB-61. A CSV's leading zeros:** the bank advice and the wallet lists say on screen that a
  spreadsheet may drop the leading zeros of account and wallet numbers, so open the CSV as text;
  the file itself stays plain (no `="…"`).
- **PB-62. Not built (S5):** the ACCOUNTANT does not record an advance's payout (an advance is
  given with its payout, by the OWNER or an ADMIN: PY-29, PB-17); and there is no import of a CSV
  of TrxIDs or "mark paid" from a file: payouts are recorded one by one or with pay many.

### 4b review round 2 (#82): decided alone (7 Dec 2026), for the owner to confirm

- **PB-77. One lock for a TrxID across payroll:** a payout's bKash or Nagad TrxID is read under
  the fees module's per-TrxID lock (`FeeTrxIds.lock`, held to the end of the transaction), as a
  repayment's already was, so a payout and a repayment of one TrxID at once queue and the second
  sees the first (409 `TRXID_USED`, with the row's id). A race that still slips past the check (a
  writer without the lock) is 409 `TRXID_USED` from the table's unique index, matched on the
  index's name: Prisma 7 with the pg adapter names the index, never its columns, so the earlier
  match on `reference` never matched and such a race answered 409 `DUPLICATE`.
- **PB-78. An opening balance is a person's, queued with approvals:** the database refuses one
  written without a person in the request (a job, the seed: `PAYROLL_OPENING_WHO`); the API and the
  guard take the approvals' lock in shared mode before reading whether a monthly run is approved,
  so an approval in flight commits first and an admin's opening balance after it is refused (403
  `OPENING_OWNER_ONLY`). Shared: opening balances never wait for each other, only for approvals.
- **PB-79. The CSVs flag a changed account:** the bank advice's and the bKash and Nagad lists' CSVs
  end with an `account_changed` column (`yes` or empty) and list those rows last, as on paper. An
  account changed and then changed back still counts (the record was edited after the approval).
- **PB-80. Pay many takes at most 300 payslips at once:** measured here, 1,000 at once took 6.3 s
  (and approving 1,000 people 9.5 s), too near half a request's 15 s; 300 is the size the approval
  is timed at (review round 2 of #81), and paying 300 at once is now timed under half the request's
  time. The dialog starts with at most 300 of the method and refuses more chosen by hand (the rest
  in a second batch). Not built: writing a batch's payouts in one statement (each is audited one
  by one).
- **PB-81. No repayment before its advance:** dated on or after the day the advance was given (422
  `REPAID_BEFORE_GIVEN`, with `givenOn`); the API's rule, like a payout's `PAID_BEFORE_APPROVAL`
  (PB-59).

Also fixed in this round, no choice made: My payslips says when the person's advances fail to
load, with a retry, rather than showing nothing.

### 4c: decided alone (7 Dec 2026), for the owner to confirm

- **PB-9. Posting per payslip, not per run** (the build plan's choice, built): each issued payslip
  is one journal on its approval day, so a payslip's void is the exact mirror of one posted
  voucher (3b's database rule). Employer lines are not posted (PY4).
- **PY-26 and PY-27 superseded by 4c** (the plan's own note): payroll's money is in the books'
  cash book; a restricted fund (a donation fund's books fund) pays salaries when it says so.
- **PB-26. Two migrations, not one:** the four `posting_map_kind` values go in
  `20261207100400_posting_map_kind_payroll` alone (a new enum value cannot be used in the
  transaction that adds it), the rest in `20261207100500_payroll_posting` (the plan named one,
  `20261207100400_payroll_posting`).
- **PB-27. "Pays salaries" is off by default** for every restricted fund and set by the OWNER or an
  ADMIN in accounts setup (audited); an unrestricted open fund always may pay. The service and a
  database trigger refuse a restricted fund without it, a closed fund and another institute's
  fund, for a person's fund and for a payslip's chosen fund.
- **PB-28. A payslip's fund:** the person's fund when computed; a fund chosen on the draft is kept
  when the draft is computed again (`fund_chosen`), "the person's own" sets it back; flagged
  `FUND_CHOSEN` for the approver; frozen once issued. Its payouts are in the payslip's fund.
- **PB-29. An advance keeps its fund** (`payroll_advances.fund_id`, the person's fund on the day it
  was given): its payout and repayments are in that fund even if the person's fund changes later
  (the plan said "the employee's paying fund"; kept on the advance so a later change does not move
  money between funds by itself).
- **PB-30. A fund that stops paying salaries later:** a payslip, salary payout or advance payout
  in it not yet posted waits (RESTRICTED); a repayment (money coming into the fund) is never held
  for it.
- **PB-31. The deductions account** may be an income account (4302 by default: fines and
  deductions the institute keeps) or a liability (deductions owed to someone else); the payable a
  liability; staff advances an asset without a book; each earning an expense account. An earning
  without its own map goes to salaries 5001.
- **PB-32. Books started before 4c** get no backfill of 2002 or 4302: the maps screen offers to
  create each (through the chart's own add, with the default's code, names and group) or a pick;
  a payslip waits (MAPPING) until then.
- **PB-33. The database checks the fund too** (`payroll_fund_check`, triggers on the employee and a
  chosen payslip fund), beyond the plan's API check, as every other money rule here.
- **PB-34. The posting banner and the maps' title** now say "fees, donations and payroll".

### 4c review round 1 (#84): decided alone (7 Dec 2026), for the owner to confirm

- **PB-67. A recovery of an advance from another fund is posted in the advance's fund** (the
  review's must-fix: every line was in the payslip's fund, so General's staff advances stayed
  owed while zakat's went below zero). There: Dr expense, Cr staff advances with what was
  recovered; in the payslip's fund: Dr expense with the rest of the gross, Cr payable (the net),
  staff advances (that fund's own recoveries) and deductions; each fund balances; the void is the
  exact mirror. **The expense split:** the part in another fund is taken from the earnings'
  expense accounts in the payslip's order (the basic's account first, the next only when the
  first is used up); two other funds in the order their recoveries appear. **No restriction
  holds the other fund's part** (its money left it when the advance was given, checked then), even
  if that fund has stopped paying salaries since.
- **PB-68. A fund holding a donation fund's money pays salaries only with "pays salaries" on**,
  as a restricted fund (default off), even when the donation fund is unrestricted (construction,
  general): a DONATION_FUND map pointing at it is the test. In the reader (`FUND_DONATION`), the
  database (`PAYROLL_FUND_DONATION`) and the posting (RESTRICTED when it is linked or turned off
  later). Accounts setup shows the switch for such a fund and marks it "a donation fund's".
- **PB-69. Opening advances: shown, not posted.** What was outstanding on the opening advances at
  the books' start (each live one's amount, less what was recovered before Jantrik and what
  Jantrik recorded before the start, as the posting skips it) is shown per fund on the opening
  balances screen (`GET /accounts/postings/opening-advances`, OWNER/ADMIN); the accountant enters
  it as staff advances. Said on the advances screen when one is entered and in the docs. **Proposed
  for the owner, not built:** an automatic posting of it (a journal on the books' start, or each
  opening advance's "given" as a journal when it is entered), which would need the opening
  balances to leave 1301 alone. **Its set is corrected by PB-82** (review round 2 of #84), and
  the route is now `GET /accounts/postings/opening-payroll`.
- **PB-70. Every fund is listed for payroll** (`/payroll/setup` `funds`, each with
  `canPaySalaries` and `isActive`), so a payslip's or a person's fund always shows by its own
  name, marked "closed" or "no longer pays salaries", never as General. The run screen offers
  every fund that may pay but the person's own (so General whenever their fund is another), and
  choosing the person's own fund sets the payslip back to "their own" (never flagged).
- **PB-71. A void of money from before the books' start** (built from today's maps) follows its own
  direction: a payout's or a payslip's void is never held for a fund's restriction (money or the
  expense coming back); a repayment's void (money going out for an advance) waits (RESTRICTED)
  while the fund does not pay salaries. (A payslip's case is the same rule, tested since review
  round 2 of #84 with a payslip back-dated before the books' start: PB-85.)
- **PB-72. An advance is refused while the person's fund cannot pay salaries** (409
  `ADVANCE_FUND_CANNOT_PAY`, with the fund and why), opening ones too, rather than the giver
  picking a fund: change the person's fund first. The database checks an advance's fund when it
  is given.
- **PB-73. Only payroll's money writes queue a posting run:** a run's approval, a payslip's void,
  a payout or its void, a repayment or its void. A draft's changes (computing, a fund chosen,
  excluding) and an advance's own entries (its money is its payout's entry) no longer do.
- **PB-74. Payroll's payable or deductions account is made and mapped in one request** (`POST
/accounts/postings/maps/payroll-account`): the open account of the default's code is picked if
  the books have one; a closed one is refused (409 `CODE_TAKEN`: reopen it, or pick another).
- **PB-75. Employer lines not posted** is said on the maps' payroll section and in the docs.

### 4c review round 2 (#84): decided alone (7 Dec 2026), for the owner to confirm

- **PB-82. Payroll's part of the opening balances follows the posting's own rule** (the review's
  should-fix: the figure was over the opening advances live today, so an opening advance given
  after the books' start was counted, one voided after the start was dropped, and an advance given
  in Jantrik before the start was missed, its later recoveries taking 1301 below zero). As
  Jantrik recorded it at the start (an entry counts when live then: not void, or voided on or
  after the start, a void that posts its reversal), never moved by what came after: **staff
  advances**, every advance given before the start (an opening one, or one given in Jantrik: its
  payout is before the start), less what was recovered before Jantrik and what Jantrik recorded
  before the start (a recovery on a payslip issued, a repayment paid, before it); **salaries
  payable**, each payslip issued before the start, its net less its payouts paid before it (a
  payout is never before its approval, so a later payslip has none). Each per fund, with
  payroll's mapped account (staff advances, salaries payable), on the opening balances screen and
  `GET /accounts/postings/opening-payroll` (OWNER/ADMIN; renamed from `opening-advances`). Still
  entered by hand (PB-69's proposal stands).
- **PB-83. Opening advances the opening balances cannot settle are listed for a voucher by
  hand:** one given on or after the start (a payment: Dr staff advances, Cr where it was paid
  from; what was recovered before Jantrik is credited to staff advances with those months'
  salaries, which the books also need by hand); one live at the start but voided after it
  (counted at the start; the books then hold its amount less what was recovered before Jantrik,
  as the voids of its recoveries post their reversals: set the opening balances again that much
  lower while the start is not locked, or a journal crediting staff advances). A voided one given
  after the start stays listed ("void its voucher too"). **Not built, for the owner:** posting an
  opening advance's void after the start as a reversal by itself (it would need the opening
  balance account, which only the opening journal uses).
- **PB-84. "Create 2002" at the same moment as another picks the account the other made:** the
  account is made under a savepoint; when the other request's row (another admin's "create", or
  the chart's own add of that code) fails the insert on the code's unique index, or the chart's
  check finds it, the savepoint is rolled back and that account is picked (409 `CODE_TAKEN` if it
  is closed). Before, the second answered 409 `DUPLICATE`. Not the posting lock first: the
  chart's own add never takes it.
- **PB-85. A payslip before the books' start, in the tests:** a run's approval and its payslips'
  issue are back-dated as the schema owner, with the guards that freeze an approved run and an
  issued payslip off inside that one transaction (its deferred checks run first: a table with
  pending ones is never altered). Test only; it lets the tests check PB-71's payslip direction and
  the salaries payable at the start.
- Also: the Bangla count on the opening balances is a plural's `#` (Bangla digits, as `waiting`).

## Plan C build (7 Dec 2026)

The owner approved [plan-c-same-origin.md](plans/plan-c-same-origin.md) on 7 Dec 2026 (every
decision PC-1 to PC-8 at its recommended answer; platform admins use current browsers; no
embedded admission form). Where the code forced a choice the plan does not make, the build took
the safest one. Each is **decided alone (7 Dec 2026), for the owner to confirm**:

- **PCB-1. An `Origin` must be the listed origin of the request's own host.** With two
  `PLATFORM_ORIGINS` entries, a request to one host carrying the other's `Origin` is refused
  (`platform-origin.ts`). The plan says "its `Origin` is in `PLATFORM_ORIGINS`".
- **PCB-2. The Fetch Metadata rule is an Express middleware** on `/auth` and `/platform`, mounted in
  `configureApp` before every guard, so a refused request costs no rate-limit count, no session
  lookup and no database call. Its answer: 403 `CROSS_SITE_REFUSED` (JSON).
- **PCB-3. `API_PUBLIC_URL` must end in exactly `/api`**, in every environment: an origin alone
  (`http://localhost:4000`, today's development value) is refused as "another path", and so is
  `/API`. A developer's `.env` with the old value stops the API with a message naming the new
  form (`http://localhost:3000/api`).
- **PCB-4. `TRUST_PROXY`'s default stays `false`** in the code; development sets `loopback` in
  `.env` (`.env.example`, Playwright). Without it the API does not trust the rewrite's
  `X-Forwarded-Host`, and the platform in development is refused (fail closed), not opened.
- **PCB-5. The rewrite is a `beforeFiles` rewrite**, checked before the app's own pages, as Caddy
  sends every `/api` path to the API. `JANTRIK_API_UPSTREAM` must be an http(s) origin (a blank
  value counts as unset); the production image refuses it.
- **PCB-6. The Caddyfile uses `handle /api/* { uri strip_prefix /api … }`** instead of the
  sketch's `handle_path /api/*`: the same behaviour, but all of the app site's blocks are then one
  `handle` group sorted by path (checked with `caddy adapt`), so the catch-all block can never
  take `/api` first.
- **PCB-7. The specs' own calls go through `/api` too** (`e2e/helpers.ts` → `API_URL`, the web's
  origin plus `/api`), not to port 4000: the same address the pages use, so `page.route`
  patterns and direct calls agree, and the proxy run's direct calls cross Caddy.
- **PCB-8. The proxy run is a second, fresh `pnpm e2e`** (`E2E_PROXY=1`): the seed again and an
  empty Redis, then `auth`, `session`, `boot-refresh`, `platform`, `verify`, `institute-export`,
  `same-origin` (added: the no-other-origin check behind Caddy too) and `proxy-probes`. Reusing the
  main run's database would have run into its one-time codes and enrolled authenticators. Its web
  app is the standalone build, as in the image (PCB-18).
- **PCB-9. `same-origin.spec.ts` and `proxy-probes.spec.ts` make their own platform admins** with
  `pnpm platform:admin`'s CLI on the e2e database: the seeded admin is enrolled by
  `platform.spec.ts` with a key only that spec knows.
- **PCB-10. The probe of `platform.`'s `/api/platform/auth/me` sends the platform's headers**
  (`Sec-Fetch-Site: same-origin`, `X-Jantrik-Client: platform`) to get the plan's 401; a bare
  request gets the API's own 403 `PLATFORM_ORIGIN_REFUSED`, which the probe also checks.
- **PCB-11. nosniff and attachments, as tests:** an e2e of the answers (`content-safety`) and a
  code scan (`file-answers.spec.ts`): every non-JSON type set in the code comes with
  `Content-Disposition: attachment`, except a named list (stored images and the applicant's photo,
  behind a token; the photo batch's multipart for `fetch`; the gateway's plain-text `OK`; the device
  receiver), and a route that answers a string or bytes itself must set a type (Express would
  send a bare string as HTML).
- **PCB-12. The export link refuses anything that is not a path of the API** (`apiAddress`: an
  absolute address or `//host` throws), so it can never leave the origin.
- **PCB-13. In production, `API_PUBLIC_URL` must be `WEB_PUBLIC_URL`'s origin plus `/api`**: Caddy
  serves the API on no other host, so a different origin would put SSLCommerz's return and IPN
  addresses where nothing answers.
- **PCB-14. A `CORS_ORIGINS` left in an `.env` is ignored, not refused**: it no longer does
  anything, and refusing it would stop a server over a harmless leftover line. The production
  compose file no longer sets it; `.env.example` no longer has it.
- **PCB-15. Staging's gate has four exceptions**: the health check and SSLCommerz's calls as
  before, plus the verification page's and the admission form's calls, which fetch with
  `credentials: 'omit'` and so leave out the gate's cookie (the plan's "Missed" item 10;
  staging-deploy.md Step 7).
- **PCB-16. Odd spellings of `/api/platform` on `app.` must get Caddy's own 404** (an empty body):
  `/api/PLATFORM`, `/API/platform`, `/api//platform`, `/api/./platform`, `%70latform`,
  `/api/%2Fplatform`, `/api/x/../platform`, `platform%2F…`. Caddy's path matcher lower-cases,
  decodes and cleans the path first (checked on a local Caddy). _Changed in review round 1:_ the
  probe first accepted 403 too, which would have let the API's backstop hide a Caddy regression.

Review round 1 (at 2f448f14), also **decided alone (7 Dec 2026), for the owner to confirm**:

- **PCB-17. HSTS is set twice in the Caddyfile's `(common)`: at once and deferred**
  (`header >Strict-Transport-Security`). The deferred one replaces the API's own (helmet's), so an
  API answer carries one header, not two (the review's must-fix 2; the proxy run showed
  `max-age=31536000, max-age=31536000; includeSubDomains`). The immediate one stays because a
  deferred header is not applied to answers Caddy writes from an error (a 502 with the API down,
  basic auth's 401). One value, Caddy's (`max-age=31536000`, no `includeSubDomains`), as before.
- **PCB-18. The proxy run serves the web app's standalone build** (`NEXT_OUTPUT=standalone`, as
  the Dockerfile builds it, static files copied, on 127.0.0.1:3000), not `next start` from the
  normal build: the standalone build has no `/api` rewrite, so a Caddyfile that lost its `/api`
  route cannot pass through Next forwarding `/api` itself. A probe checks the web server answers
  404 to `/api/health` while Caddy's `/api/health` is the API's. Chosen over rebuilding with a
  dead `JANTRIK_API_UPSTREAM`: the same cost (one web build, under a minute), and it is what
  production runs.
- **PCB-19. Staging's gate is a cookie gate** (staging-deploy.md Step 7, rewritten; SG-4 keeps
  Caddy and one shared password). Basic auth on every request breaks the signed-in app: its calls
  carry `Authorization: Bearer`, so the browser adds no saved Basic credentials and Caddy would
  answer 401. Instead the password is asked once at `/__gate/`, which sets `jantrik_gate` (a
  random hex value only Caddy knows; `HttpOnly`, `Secure`, host-only, 30 days); without it every
  request goes to `/__gate/`, the four exceptions apart. `SameSite=Lax`, not `Strict` as the review
  suggested: links opened from a chat or an email, and SSLCommerz sending the payer back, are
  navigations from another site, which carry no `Strict` cookie, so the gate would bounce them
  between `/__gate/` and the page; it keeps strangers out and is no CSRF defence (the app's own
  cookies stay `Strict`). The value is written into the gate's file (`root:root`, mode 600,
  outside the checkout: made with `sudo install`) rather than passed in `.env.prod`, which avoids
  compose's `$` handling of the password hash. Run on a local Caddy before it was written down:
  no cookie → `/__gate/`; a made-up `Bearer` → `/__gate/`; the password → the cookie; the cookie
  → through; a wrong value or a longer name → `/__gate/`.
- **PCB-20. Client addresses through Next's rewrite are documented, not fixed** (auth.md → Web
  client, README): the rewrite adds no `X-Forwarded-For`, so in development, Playwright and on a
  LAN phone every request comes from 127.0.0.1 (one rate-limit bucket), and a client-sent
  `X-Forwarded-For` is believed under `TRUST_PROXY=loopback`. Development only; no cheap, safe fix
  in Next (no option on the rewrite; `request.ip` is gone from its proxy). A local Caddy in front
  sending `/api` to the API itself would fix it if ever needed.
- **PCB-21. The build's cache key holds `JANTRIK_API_UPSTREAM` and `NEXT_OUTPUT`** (`turbo.json`),
  the second beyond the review's ask: a standalone build must not replay a normal `.next` either.
- **PCB-22. `platform.` answers every other `/api` path with an explicit `handle /api/*`
  404** after the platform's own. The proxy run's `GET /api/students → 400` that prompted it was
  the probe's own GET body (Node sends it without a length; Caddy read the rest as a second
  request on the kept-alive connection; reproduced locally), and the catch-all already answered
  404, but the block keeps any `/api` path off the web app even if the page list grows. The
  probes now require Caddy's own 404 (an empty body) for those paths.

Review round 2 (at 72f33b31), also **decided alone (7 Dec 2026), for the owner to confirm**:

- **PCB-23. The staging Caddyfile is built from `deploy/Caddyfile`, never edited by hand**
  (staging-deploy.md Step 7, 3.; the review's should-fix): the gate is a snippet in a file of its
  own (`/srv/jantrik-staging/gate.caddy`), and a documented `sed` adds
  `import /etc/caddy/gate.caddy` before `(common)` and `import gate` after each site's
  `import common`; both files are mounted. Step 11 checks after every checkout
  (`staging_caddyfile | sudo diff - /srv/jantrik-staging/Caddyfile`) and rebuilds on a
  difference; a count of the `import gate` lines catches a `deploy/Caddyfile` whose shape
  changed. No hook in the production Caddyfile, and no script in the repository. Run as written
  (the doc's own text, extracted) on a local Caddy.
- **PCB-24. The gate is a folder, `/__gate/`** (`handle /__gate/*`), not `/__gate`: a browser
  sends a saved Basic password again with later requests under the same folder, so under `/` it
  would ride on every request of the app's without an `Authorization` of its own. `/__gate`
  without the slash goes to `/__gate/` like any other gated path. The redirects still end: the
  password's answer sets the cookie and sends the tester to `/`, which the cookie passes.
- **PCB-25. The testers' password is 24 random characters** (`openssl rand -base64 18`), because
  nothing limits guesses at `/__gate/` (Caddy's basic auth has no rate limit; each guess costs
  one bcrypt check).

**Login CSRF on today's code (step 1 of the build, reported 7 Dec 2026):** confirmed. A form
posted from another site (`application/x-www-form-urlencoded`) to `/auth/login` or
`/auth/otp/verify` with valid credentials gets 200 and a `jantrik_rt` cookie: browsers store a
`SameSite=Strict` cookie set by a top-level navigation (RFC 6265bis § 5.7; Chromium's source), so
the victim's browser is then signed in as the attacker. A form to `/auth/otp/request` sends an SMS.
Multipart and `text/plain` bodies get 400; the platform's login is refused (its `Origin` rule).
Plan C's Fetch Metadata rule closes it for every browser that sends `Sec-Fetch-Site` (all current
ones). **Open for the owner:** a browser without Fetch Metadata still could; accepting only JSON
bodies on `/auth/*` (or requiring `X-Jantrik-Client: web` for a cookie answer) would close it for
every browser. Not built here: it changes today's auth beyond the approved plan.

## Build program item 5: the Hifz register (7 Dec 2026)

The owner's request (build program item 5): "Full Hifz register (Tier B unless it touches Tier C
areas)." The coordinator's brief named the scope: the Program-5 rows of the competitor matrix's
"2. Hifz register" (lokma counted, daily tilawat and remarks, the weekly shabina Saturday to
Friday, the monthly report with a print, blank Hifz forms and class/week printouts with the
ustad's signature line, the guardian view switchable by the madrasa). Plan:
[plans/hifz-register.md](plans/hifz-register.md); built in `20261207300000_hifz_register`
([hifz.md](hifz.md), [database.md](database.md) → The Hifz register, [exit.md](exit.md)).
**Every choice below was decided alone (7 Dec 2026), for the owner to confirm**; the owner decided
only what the quoted request says. Layouts marked **(verify against a real madrasa's register)**
were chosen without a madrasa's paper form.

- **HR-1. Lokma, stumbles and mistakes are three counts.** ভুল (mistake): a wrong word, letter or
  harakat that was corrected. আটকা (stumble): the student stopped or faltered and went on by
  himself. লোকমা (lokma, a prompt): the ustad or the listener gave him the word; each prompt counts
  once. Before this item a stumble was worded "where the student stopped and needed a prompt", so
  an old আটকা may include prompts: old lessons keep their stumbles as they were and show lokma as
  "not recorded" (—, লেখা হয়নি), never 0. No backfill.
- **HR-2. Lokma has its own table, `hifz_lesson_prompts`, one row per lesson.** `hifz_lessons`
  grants UPDATE by column; a `lokma` column there would need a new column grant on an existing
  table (Tier C). The row is written in the lesson's request, under the lesson's lock and version
  (a lokma change alone bumps the lesson's version and is audited as a `hifz_lesson` UPDATE).
- **HR-3. Lokma is optional in `PUT /hifz/lessons`:** left out, the lesson's lokma is unchanged (a
  phone with an old draft or an old page never clears a count); 0–99 records it. Once recorded it
  never goes back to "not recorded" (0 says none). The day screen sends it with every new lesson
  (0 until the ustad counts a prompt); a lesson heard before keeps "—" and is saved without it until
  the ustad sets a count.
- **HR-4. Tilawat is one record per student and day:** what was recited as a span (para and page
  from–to; pages optional, so whole paras) and the ustad's remark (≤ 300 characters); either may be
  empty, and a cleared record keeps its row (no DELETE, its version goes on). Who and when follow
  the lessons (the halaqa's teachers and OWNER/ADMIN; never a future day; the teachers' edit
  window). Entered as a fourth block on each student's card, saved by the same Save and kept on the
  phone like the lessons. **(verify against a real madrasa's register: some count tilawat in paras
  only)**
- **HR-5. The shabina week runs Saturday to Friday** on the institute's calendar (Asia/Dhaka,
  the server's today), stored by its Saturday (a CHECK). Paras set and paras recited are whole-para
  counts (0–30, recited ≤ set; set 0 = no shabina that week), lokma and mistakes 0–999, a remark;
  which paras goes in the remark. **(verify against a real madrasa's register: half paras, which
  paras, a fixed shabina night)**
- **HR-6. Who writes a week's shabina, and when:** the halaqa's teachers from the week's Saturday
  until the attendance settings' edit window after its Friday; OWNER/ADMIN any begun week of the
  current year (audited `lateEdit` past the teachers' window); never a week still to come (422
  `FUTURE_DATE`). No phone drafts on the weekly form (it is filled once a week, at the madrasa);
  a failed save keeps the form on screen and says so.
- **HR-7. The monthly figures:** days present = present + late days on the attendance register
  (each day's first register, as the report cards count; absent and leave shown too; "—" while
  ATTENDANCE is off); sabaq days = days with a live sabaq; mistakes, stumbles and lokma = sums over
  the month's live lessons of all three kinds (lokma over the lessons where it was recorded, saying
  how many were not); the last sabaq = the month's last live sabaq; the shabina = the weeks whose
  **Friday** falls in the month. Voided lessons never count.
- **HR-8. The monthly print is A4 portrait** with the institute header as the documents print it
  (logo, name, address, phone), the student, the halaqa and the month (with its Hijri months when
  the institute shows Hijri dates), the figures, a table of the days with any entry, the shabina
  weeks, the remarks, and signature lines for the ustad (the halaqa's class teacher by name, else
  its first teacher) and the head (the institute profile's head title, e.g. মুহতামিম, else
  প্রতিষ্ঠান প্রধান). **(verify against a real madrasa's register)**
- **HR-9. The printouts:** a daily sheet and a weekly sheet per halaqa, A4 landscape, students by
  roll, blank by default (the "blank Hifz form") or filled with what was saved (a switch), the
  ustad's signature line and the day printed. Daily: সবক, সবকি, আমুখতা (para, page, ভুল, লোকমা
  each), তিলাওয়াত, মন্তব্য. Weekly: three lines a student (সবক, সবকি, আমুখতা) by the seven days,
  then শবিনা and মন্তব্য. **(verify against a real madrasa's register)**
- **HR-10. The guardian view is a HIFZ setting, on by default** (`hifz_settings.guardian_view`; no
  row = on, no backfill), switched by OWNER/ADMIN on setup → হিফয. Off: every guardian Hifz route
  answers 403 `HIFZ_GUARDIAN_VIEW_OFF` whatever the child (so an id still reveals nothing), the
  child card's Hifz line goes and the child's Hifz pages say the madrasa does not show them. Staff
  screens are unaffected. `/me/context` is unchanged: the screens read the API's refusal.
- **HR-11. Audit retention:** lokma under `hifz_lesson`; `hifz_tilawat` and `hifz_shabina` are
  marks (`MONEY_MARKS`, 7 years like the lessons); `hifz_settings` is setup (`NOT_YET_LISTED`: the
  database keeps it 7 years until its two-year list names it, as QS-12 and DL-10).
- **HR-12. Guardians see the monthly report too** (on screen and its print) while the view is on;
  read only.

### Build program item 5 after the review (round 1)

Review round 1 of #87: no must-fix; both should-fix and the nits applied, tests first (new lib
tests for the lokma tile, the lost answer, the print date, the leaver and HR-14; the API's race
tests reach the concurrent first-insert path, checked once by instrumenting it). Decided alone
while fixing (7 Dec 2026), for the owner to confirm:

- **HR-13. A student's register follows the student, not the halaqa.** Lessons, tilawat and the
  shabina are unique per student and day (or week); the day screen already read them without the
  halaqa, and the week and the filled sheets now say so too: a student moved to another halaqa
  mid-week shows the week's earlier entries (saved by the old halaqa's ustad) on the new halaqa's
  week and sheets. Filtering by halaqa would hide entries that still block a second record on the
  same day. Recorded in [hifz.md](hifz.md) → The register.
- **HR-14. Lokma while old pages are still open.** A lesson saved by a page from before item 5
  carries no lokma (left out, HR-3). When a new page's save of the same lesson meets it as a 409
  and the only difference is that lokma (the saved one has none, the form counts one), the new page
  goes on from the saved lesson silently and sends its count on top, instead of showing a conflict
  between two identical lessons. A form with lokma left out (an old draft of an old lesson) never
  conflicts over a saved count: it cannot clear it anyway (HR-3). Any other difference is still a
  conflict. Tested in `apps/web/src/lib/hifz/day-controller.test.ts`.
- **HR-15. The day sheet drops a student who left before that day.** The week's roster is everyone
  on the register on any of its days (a leaver stays on the week he left in); the day sheet keeps
  only those still on the register that day (`leftOn` on or after it), so a student who left on
  Sunday is not on Thursday's blank form. The week carries each student's `leftOn` for this.
- **Other fixes (no new choice):** the month's lokma tile reads "—" when no lesson recorded it
  (HR-1), as the table does; the week's shabina form remembers saves whose answer was lost and goes
  on from one silently (as the day screen does) instead of calling it someone else's conflict; the
  printouts format only a valid date (a malformed `date` or `weekOf` falls back to today); the
  guardian's month page says Hifz is unavailable, not "could not load", when the guardian's
  institute does not run it; the English counts use plurals ("1 day"); the print kit's Hijri hook
  is `useHijriText` (no second `useHijri`).

## Build program item 6: donors and monthly chanda (7 Dec 2026)

The owner's words (build program item 6): "Donors and monthly chanda (money: Tier C, stacked on
accounts, two review rounds)." The build plan is [plans/donor-chanda.md](plans/donor-chanda.md);
the spec is [research/competitor-matrix.md](research/competitor-matrix.md) → "6. Donors and
monthly chanda". One draft Tier C PR stacked on the chain (#78 → #80 → #81 → #82 → #84), migration
`20261207400000_donor_chanda`. Docs: [donations.md](donations.md) → Monthly chanda and Paper
receipt books, [database.md](database.md) → Donations, [exit.md](exit.md). Not here: sponsors of
orphan or poor students, donor SMS (MD-11).

### decided alone (7 Dec 2026), for the owner to confirm

- **DC-1. Module DONATIONS, no new module and no new role.** No `platform_set_module` change. Who
  does what follows MD-15: OWNER/ADMIN add collectors, pledges and books, change and end pledges,
  issue and take back books and cancel leaves; an ACCOUNTANT collects chanda (records the
  donation), sees and prints the month's list, the receipts, the books and the donor-wise report;
  teachers and guardians have no route at all.
- **DC-2. Collecting chanda is recording a donation** (`POST /donations/receipts` with the pledge):
  the existing path writes it (receipt numbers, MD-29, TrxIDs, restricted funds, the closing, the
  audit and 3b's posting, unchanged), and the same transaction records which months it pays. Its
  date is the day it is recorded (MD-10). A pledge and its dues are never posted: only money
  received is.
- **DC-3. A collector is a staff member or a named person without an account** (the usual field
  collector who never signs in). Who a collector is never changes; a named person's name may be
  corrected; one who stops is made inactive (never deleted), after their books are back. The same
  staff member, or an active collector with the same name, added again is the same collector.
- **DC-4. A paper leaf's own date is information only**, today or within the last 365 days; the
  donation's date stays the day it is recorded (MD-10).
- **DC-5. Months are Asia/Dhaka calendar months, and the month a pledge is made counts**: the
  form proposes the current month as the first one.
- **DC-6. A first month at most 12 months before or after the current one, and one live pledge per
  donor and fund** (another while one is not ended: 409 `PLEDGE_EXISTS`, with a link to it). A
  donor giving to two funds has two pledges.
- **DC-7. An amount change, a pause and a resume are versions "from a month on"**, never from a
  past month (the current month at the earliest, never before the first month or after the last);
  months already passed keep their amount. A paused month asks nothing. A change that would leave
  a month paid beyond its new amount is refused (409 `PLEDGE_MONTH_PAID`): void that payment
  first, or change from a later month. Versions are never edited; the latest one for a month wins.
- **DC-8. An end names the last month**, never before a month something was paid for, and at most
  the month before the first (no months at all: a pledge made by mistake). "Open it again" removes
  the end (refused while another live pledge of the donor and fund exists).
- **DC-9. A payment is spread oldest month first**: the oldest month with something left (arrears,
  then the current month, then months ahead), a part payment leaving its last month part paid; or,
  when the donor names a month (`chandaFrom`), from that month on, earlier dues staying due. It
  reaches at most to the pledge's end or 12 months ahead; more is refused (422 `CHANDA_TOO_MUCH`,
  with the most it takes), never kept as a credit.
- **DC-10. Dues** = what the months up to the current one ask − what live donations paid towards
  them, never below 0; money paid ahead is shown apart. A reminder for the collector, never an
  invoice, never posted, never sent to anyone.
- **DC-11. A void frees its months by itself**: allocations of a void donation never count, so the
  months are due again and can be paid again.
- **DC-12. A paper receipt book** has a number (letters A–Z, digits and hyphens, up to 20,
  Bangla digits accepted), its printed leaf range (at most 1 000 leaves) and optionally one fund
  (then it records only that fund's donations); its range and fund never change. The same number
  again with the same range and fund is the same book; otherwise 409 `BOOK_NO_TAKEN`. **Our receipt
  number stays the official one**; the book and leaf are printed on our receipt as a reference, in
  ASCII. The layout of a book (leaves per book, numbering, one fund or any) is **(verify against
  a real madrasa's receipt book)**.
- **DC-13. A book is with one active collector at a time**: issued, returned once, issued again
  after its return. A leaf can be recorded only once the book has been issued (also after its
  return, for a late entry). Issuing to the same collector again, or taking back a returned book,
  changes nothing.
- **DC-14. A leaf is recorded once** (the book number is unique in the institute, so once in the
  institute): used by one donation, or cancelled by a manager with a reason (spoiled or lost). A
  leaf never changes; **a voided donation's leaf stays used** (the paper was written) and the
  reconciliation shows it as void, with its money apart.
- **DC-15. The month's list** shows each pledge that asks something that month or still has
  earlier dues: the month's amount, what is paid towards it, the earlier dues and what to collect
  (the month's remainder plus the earlier dues), by collector then donor; for one collector or one
  fund; on A4 with the institute's name, a blank "collected" column and signature lines, and as
  CSV.
- **DC-16. Receipts printed together are recorded receipts only** (never money that was not
  recorded): a selection by id (a void one prints as VOID, exactly as alone), or a day's live
  receipts, optionally of who recorded them or of a field collector (as recorded with each
  receipt: DC-25); at most 200 at once, in receipt order; A5 one per sheet, 80 mm one after
  another with a cut line.
- **DC-17. The donor-wise report** covers at most 12 months: per donor and fund, what live
  donations gave month by month (by the month received, chanda or not), and for a pledge what its
  months in the period up to the current month asked, what was paid towards them, and the dues.
- **DC-18. Accountants see donor phones masked, no address and no donor or pledge note** (MD-25),
  on screen, on paper and in the CSVs.
- **DC-19. Idempotency:** a pledge, an amount change or pause, an end, an issue and a return carry
  a request id (a retry gets the same answer; other details 422 `IDEMPOTENCY_MISMATCH`; DC-23);
  collectors and books are the same by their natural key under an advisory lock; issuing,
  returning and cancelling the same leaf with the same reason again change nothing; a chanda donation's retry compares its pledge,
  its month and its leaf too.
- **DC-20. Open question for the owner: a collector role.** Field collectors do not sign in; the
  office records what they bring (from the paper leaf). A role for a collector who records their
  own chanda on a phone (their donors only) is not built.

### Build program item 6 after the review (round 1)

Review round 1 of #88: one must-fix (an unbounded month on the month's list), four should-fix and
the nits, all applied, tests first (shared rules, the database's triggers as `jantrik_app`, the
API's e2e). Decided alone while fixing (7 Dec 2026), for the owner to confirm:

- **DC-21. The month's list asks for a month 24 back to 12 ahead of the current one** (422
  `CHANDA_MONTH_RANGE` with the bounds, and the schema takes years 2000 to 2099 only, 400; the
  web offers the same months). Its "earlier dues" never count a month after the current one (a
  future month's list shows what is due now, never months not due yet), and dues are summed per
  version (an amount times its months), never one line per month, so a far month costs no more
  than this one. The donor-wise report stays at most 12 months; the month a payment starts at
  (`chandaFrom`) takes years 2000 to 2099 too; a leaf's date and a day's receipts are single days.
- **DC-22. An ended pledge is opened again, or its end moved later, only while no past month would
  ask again**: its old last month is last month or later. One that ended earlier (৳500 a month
  from January, ended in March, opened in December would make April to November due) is refused
  (422 `PLEDGE_REOPEN_PAST`); the screen offers a new pledge from this month instead. The old
  pledge's history stays as it was; a pause and resume written into past months would break DC-7.
  Opening again, or ending later, also needs the fund open (422 `FUND_INACTIVE`).
- **DC-23. Ends, re-opens, issues and returns keep their request id's record**
  (`donation_chanda_requests`, insert-only: what the request left, the pledge's last month, the
  book's holder or none, checked by the database under the row's lock). A retry, however late, is
  answered and never applied again (an end retried after a re-open no longer ends the pledge; a
  return retried after the book went out again no longer returns it); the id reused with other
  details is 422 `IDEMPOTENCY_MISMATCH`. A pledge and an amount change, pause or resume already
  kept theirs on their own rows. A leaf's cancellation needs none: a leaf is recorded once and
  never changes, so the same cancellation again is answered and another is 409 `LEAF_USED`.
- **DC-24. The database itself refuses a chanda month more than 12 months after the donation's
  month, and a leaf dated after the donation's day or more than 365 days before it** (both against
  the donation's own day, so they never depend on the server's clock). "Not a past month" for a
  change (DC-7), a first month within a year (DC-6), the re-open rule (DC-22) and the month's list
  bounds (DC-21) need the institute's current month: the API enforces them alone (its clock is the
  one tests move).
- **DC-25. A chanda month and a leaf record who collected them, when they are recorded**: the
  pledge's collector, and the collector holding the book (or its last holder, for a late entry),
  set by the database whatever is sent. Receipts printed by a field collector are the donations
  written on a leaf recorded as theirs, and any other chanda recorded with them as the pledge's
  collector: a later change of the pledge's collector, or a book returned and issued again the same
  day, never moves a receipt, and a leaf recorded after its book came back is its last holder's.
- **DC-26. Replaced by DC-29 (review round 2), before merging.** Round 1 refused a new book whose
  leaves overlapped another book of its "series" (its number without the trailing number). That
  assumed a book layout nobody has verified (DC-12), and it was wrong for yearly books (R-2026 and
  R-2027 each from leaf 1), for books that each restart at leaf 1 (A-1 and A-2), and it left
  numbers of digits only unprotected.
- **DC-27. A fund is not closed while a pledge of it has not ended** (409 `FUND_HAS_PLEDGES`,
  saying how many): their dues would keep growing while every payment is refused. End them first.
  The check runs under the fund's lock; a pledge made, or opened again, takes the fund FOR SHARE.
- **DC-28. A staff member added again as a collector while inactive is made active again**
  (audited); a named person's name is not who they are, so an inactive name added again is a new
  collector (DC-3).

### Build program item 6 after the review (round 2)

Review round 2 of #88 (at 4480778e): no must-fix; two should-fix and the nits, all applied, tests
first (shared rules, the database's triggers as `jantrik_app`, the API's e2e). Decided alone while
fixing (7 Dec 2026), for the owner to confirm:

- **DC-29. Books may share leaf numbers; an overlap is a warning only.** The database keeps only
  what is certain: a book number once in the institute, a leaf once within its book. A book whose
  leaves overlap another's lists them (`overlaps`, in the answer to its creation and on its page:
  "these leaves overlap book X; if your books share one numbering, check this"); nothing is
  refused. Whether a madrasa's books share one numbering (series, years, a restart at leaf 1) is
  still to **verify against a real madrasa's receipt book**, with DC-12; a rule found then is added
  by a new migration without loosening one.
- **DC-30. The database refuses opening a pledge again, or moving its end later, in a closed fund**
  (`DONATION_FUND_INACTIVE`): the pledge's update takes the fund FOR SHARE when its last month
  moves later or is removed, as a pledge made does (DC-27). An end moved earlier needs no open
  fund. The API refused both already (422 `FUND_INACTIVE`, DC-22).
- **DC-31. A mistaken end is mended by a new pledge, never by undoing it.** An end set in error to
  a past month (June picked in December instead of December) cannot be moved later (DC-22: past
  months would ask again). The pledge's page offers a new pledge for the same donor, fund, amount
  and collector, starting the month after the old last month, or 12 months back if that is earlier
  (DC-6); the form shows it and the manager can change it. Undoing "an end recorded this month" was
  not chosen: it needs the end's date against the institute's month, and the database's clock is
  not the API's (DC-24); a new pledge also leaves both histories as they were.
- **DC-32. A request id is one request, whatever its kind.** A donation, a payment out, a transfer,
  a pledge, a change of a pledge, an end, an issue and a return each keep their id in their own
  table; under the request id's lock the API looks in all six, and an id kept by another kind is
  422 `IDEMPOTENCY_MISMATCH` (a pledge's first version keeps the pledge's own id). A return keeps
  its note too, and the same id with another note is 422.
- **DC-33. A closed fund's dues are not to collect.** A fund closes only once its pledges have
  ended (DC-27), but an ended pledge can still have dues, and no payment into a closed fund is
  taken (422 `FUND_INACTIVE`). Such pledges leave the month's list, its CSV and the "to collect"
  totals. The donors list and the donor-wise report still show their dues, marked "fund closed" and
  apart from the collectable dues (`closedDuesPaisa`). Ended pledges never count for
  `FUND_HAS_PLEDGES`, so a fund can always close once its pledges have ended; opening the fund
  again brings its dues back.

## Build program item 7: board registration (7 Dec 2026)

Befaq (and other Qawmi boards') registration: plan
[plans/board-registration.md](plans/board-registration.md). No Befaq form was in hand, so every
form layout is a default **(verify against a real Befaq form)**. Each decision below was **decided
alone (7 Dec 2026), for the owner to confirm**.

- **BR-1. Module EXAMS, OWNER and ADMIN only, no new module.** Registration is the entry to the
  board's central exam, so it sits under Exams (a third tab, বোর্ড নিবন্ধন) and its routes need
  EXAMS. A new module would redefine `platform_set_module` (Tier C, stacked on the open chain).
  Teachers, accountants and guardians get 403 (office work, as documents, P8-E). Any institute with
  EXAMS sees the tab: nothing checks the institute type, and a school with no board set up sees an
  empty page that says what to do.
- **BR-2. A board is the institute's own record**, typed once per madrasa: names in Bangla,
  English and Arabic, a short name, the address in Bangla, Arabic and English, the logo, and the
  madrasa's Ilhaq (affiliation) number with that board. No global Befaq record shared by every
  madrasa (it would be a platform table and a platform screen; later if wanted).
- **BR-3. Marhalas belong to a board**, each with names in three scripts, its order and the class
  whose students usually sit it (offered first when registering; any class may be chosen). No
  marhala list is built into the code; the demo madrasa's Befaq has six (তাকমীল, ফযীলত, সানাবিয়া
  উলইয়া, মুতাওয়াসসিতা, ইবতিদাইয়্যাহ, হিফযুল কুরআন), linked to দাওরায়ে হাদীস, মেশকাত, শরহে
  বেকায়া, হেদায়াতুন্নাহু, পঞ্চম শ্রেণি and হিফয জামাত. **(verify the names and the classes with a
  Qawmi madrasa)** This is the marhala table MP-4 left for board registration, kept per board
  rather than on the classes.
- **BR-4. An exam year is a Hijri year with its Gregorian year**, both required, one per board and
  Hijri year. Proposed: the Hijri year that ends the academic year in progress (on 7 Dec 2026,
  Jumada II 1448, that is 1448, as the 1447–1448 year ends in Shaban 1448) and the Gregorian year
  of its 1 Shaban (2027); both editable. Shown "১৪৪৮ হিজরি (২০২৭ ঈসায়ী)" / "1448 AH (2027)":
  ঈসায়ী as Qawmi boards write the Gregorian era. **(verify)**
- **BR-5. The markaz and the fees are per exam year and marhala**, on the marhala's list: the
  markaz's name (Bangla, Arabic) and code, a registration fee and an exam fee per candidate
  (integer paisa, either may be 0). **Information only:** never a student's due, never posted
  into the books, never collected through Fees; the screen says so. The list's total is its
  candidates × (registration + exam fee); the year shows the sum of its lists.
- **BR-6. One registration per student, board and exam year** (whichever marhala), refused by the
  database too: a second marhala for the same student in the same year would double the fees and
  the board's paperwork. A student may be registered with two different boards. **(verify: a Hafiz
  sitting the Hifz and a kitab marhala in one year)**
- **BR-7. Serials are gap-free, 1 to N per list, and frozen once the list is final.** New
  candidates are appended in the order chosen (the class's roll order); removing one closes the
  gap (the ones after move up by one); while the list is a draft it can be reordered (up and down,
  or numbered by class and roll). Finalizing (OWNER/ADMIN) freezes the serials and the membership:
  no add, remove or reorder; the form's fields and the registration numbers stay editable (the
  board issues the numbers after the forms are sent). Reopening a final list is allowed and
  audited, for a board that asks for a change; the screen warns that forms already printed carry
  the old serials. Safe default: printed forms match the list only while it is final, so the forms
  are meant to be printed from a final list (the print dialog says when the list is still a draft).
- **BR-8. The candidate row is the form's copy.** At registration it copies from the student record
  the names and the parents' names in Bangla and English and the birth date, and the three Arabic
  names from the student's latest earlier candidacy (any board) that has each, else blank. It is
  edited on the candidate only and never written back to the student: `students` and `guardians`
  are untouched (a new column there would need its grants checked; the form needs its own copy
  anyway, as the board knows it). A Bangla or English name never fills an Arabic field; a blank
  Arabic name prints as an empty line.
- **BR-9. The board's registration number** is entered after the board issues it: ASCII letters,
  digits, `-` and `/`, at most 30 (Bangla digits typed are converted, letters upper-cased), at most
  once per exam year of the board. The Ilhaq number and the markaz code follow the same shape.
- **BR-10. The registration form: one A4 portrait page per candidate.** The board's logo, names
  (Bangla and Arabic) and address; নিবন্ধন ফরম / استمارة التسجيل; the exam year; the serial and the
  registration number; the marhala (Bangla and Arabic); the markaz and its code; the madrasa's name,
  address and Ilhaq number; a table of the candidate's, father's and mother's names in Bangla,
  English and Arabic; the birth date; a box for an attested photo (the stored photo is not printed:
  boards ask for an attested print); signature lines for the candidate and the head of the
  institute (the profile's head title, e.g. মুহতামিম, with the seal). **(verify against a real
  Befaq form)**
- **BR-11. The candidate list: A4 landscape.** The institute's header, the board, the exam year,
  the marhala, the markaz and the Ilhaq number; a row per candidate: serial, name (Bangla), name
  (Arabic), father's name (Bangla), birth date, registration number, fee; the footer gives the
  number of candidates, the fee per candidate and the total; the head's signature line.
  **(verify against a real Befaq form)**
- **BR-12. What can be printed:** all the list's candidates, the ticked ones, or a serial range
  (from–to, inclusive); always in serial order.
- **BR-13. Audit:** every write, as `exam_board`, `exam_board_marhala`, `board_exam_year`,
  `board_registration_list` (markaz, fees, finalize, reopen, reorder) and `board_candidate`
  (register, edit, remove), kept 7 years until the database's two-year list names them
  (`NOT_YET_LISTED`, as QS-12, DL-10 and HR-11). Fees are information, not money, so not
  `MONEY_MARKS`.
- **BR-14. Deleting:** a board only while it has no exam year (its marhalas go with it), a marhala
  only while it has no list, an exam year only while it has no candidate (its empty lists go with
  it), a candidate only while its list is a draft. Otherwise deactivate (boards, marhalas) or
  reopen.
- **BR-15. Who can be registered:** the chosen class's (and optionally section's) active students
  of the current academic year. Those already registered with the board that year show where and
  cannot be ticked; the API refuses them (409 `ALREADY_REGISTERED`) and leavers (422 `NOT_ACTIVE`).
  A student who leaves after registering stays on the list until the office removes them (draft).
- **BR-16. The logo goes through the existing image pipeline** as a `LOGO` file (512 px, at most
  100 KB, re-encoded, no metadata), one per board, the replaced file deleted in the same
  transaction, counted in the institute's storage. The print shows it beside the board's name.
- **BR-17. Names:** Bangla and English names (the candidate's, the parents') at most 120
  characters of plain text; Arabic names follow the Arabic-name rule (an Arabic letter, no hidden
  or control characters, at most 120). The board's and the markaz's Arabic name and the Arabic
  address follow it too (the address at most 300).
- **BR-18. Tier B:** five new tenant tables with the full checklist; foreign keys to existing
  tables only (no grant, policy, column or function on them changes); EXAMS gating; no money, auth
  or new module.
- **BR-19. The demo and the tab's words:** the demo madrasa gets Befaq with its address and the
  six marhalas of BR-3, and no Ilhaq number, exam year or candidate (the office adds them; the
  Playwright spec does so on that board, and a seeded year would leave it nothing to set up). The
  screens and prints say "প্রতিষ্ঠান / Institute" where the madrasa is named (the form's line for
  the institute's name, the Ilhaq hint): any institute with EXAMS sees the tab (BR-1), and the code
  names no institute type.

### Build program item 7 after the review (round 1)

Review round 1 of #89: no must-fix; both should-fix and every nit applied, tests first (shared
unit tests, database tests for the new key and CHECK, API tests for each change, the races and the
other institute's 404s, web tests for the print link and the print markup). Decided alone while
fixing (7 Dec 2026), for the owner to confirm:

- **BR-20. Printing the ticked candidates:** the print link carries the ticked serials as a bit set
  (`sel`, six serials a URL-safe character, at most 1,667 characters for any selection of a full
  list) instead of the candidates' ids (about 39 characters each: some 420 ticked went past the
  server's 16 KB header limit, a 431). Everyone ticked prints as "all". By serial, as the office
  saw them: a draft renumbered between ticking and printing prints the serials' present holders
  (the draft warning already says a draft's serials may change). Not sessionStorage: the link
  would not survive another tab or a reload. A link that asked for some candidates but whose range
  or selection cannot be read shows the "bad link" message, never everything.
- **BR-21. The class at registration:** each candidate keeps a copy of the class (both names),
  section and roll from the enrolment at registration (`class_name_bn`, `class_name_en`,
  `section_name`, `roll`), written once, with no keys to the class tables (a later rename,
  promotion or deleted section leaves it as it was). The printed form shows this copy, never
  today's class; without one (none can be made now: registering needs a current enrolment) the
  line is left blank. The list screen's row and "number by class and roll" keep using the present
  class, which is what orders a draft list now.
- **BR-22. A board's Bangla name once per institute** under a database key
  (`UNIQUE (tenant_id, name_bn)`, as a marhala's within its board). Two creates or edits of one
  name at once: one wins, the other gets the same 409 `DUPLICATE` (`nameBn`) as the check before.
- **BR-23. A reorder names the order it was made from** (`expectedIds`): if the list changed since
  (reordered in another tab, a registration, a removal), 409 `LIST_CHANGED` instead of the older
  order winning. The members are compared as a set.
- **BR-24. A year's Hijri and Gregorian year change only while none of its lists is final**
  (409 `YEAR_FINAL`: reopen the list first), audited as before. The forms and the list that went to
  the board carry the year, so of the review's two options (refuse, or allow and audit) the safe
  one. The year's row is locked first, as finalizing locks it.
- **BR-25. Small print and screen rules:** serials are written without grouping (১০০০, not
  ১,০০০) on the forms, the list and the screens; number inputs (the print range, the exam year,
  sort orders) are pre-filled in the UI language's digits, as the exams and fees screens do, and
  read in either; the Arabic cells align right, and the column labels in the UI language are not
  marked as Arabic; Print waits for the board's and the institute's logos as well as the fonts;
  the list's table prints at the list's 9 pt. A class that a board marhala names counts those
  marhalas in its usage (`boardMarhalas`), so the class screen disables Delete with its usual
  hint and the API answers 409 `IN_USE` (its usual message) instead of a generic reference
  conflict.

## Build program item 8: the boarding bazar ledger (7 Dec 2026)

The owner's request (build program item 8): "Boarding bazar ledger with memo photo (Tier C if it
posts money into the books)." The coordinator's brief named the scope: the Program-8 row of the
competitor matrix's "8. Boarding" (daily bazar and expense entries with a photo of the memo).
Plan: [plans/bazar-ledger.md](plans/bazar-ledger.md); built in `20261207600000` and
`20261207600100_bazar_ledger` ([boarding.md](boarding.md) → The bazar ledger,
[database.md](database.md) → The bazar ledger, [files.md](files.md), [exit.md](exit.md)).
**Every choice below was decided alone (7 Dec 2026), for the owner to confirm**; the owner decided
only what the quoted request says.

- **BZ-1. The ledger does not post into the books.** It is the boarding kitchen's own ledger
  (Tier B, on main): the books (accounts, item 3) are still an unmerged Tier C draft, and posting
  would make this Tier C and stack it on that chain. Proposed as a later small Tier C follow-up: a
  read-only money-events interface in the boarding module, as fees and donations have for item
  3b (a bazar entry = a PAYMENT voucher from the kitchen's cash, bank or mobile-money account,
  dated the entry's day, by category to a kitchen expense account; a void = its reversal, dated
  the day the void was made). The tables carry what it needs without a change (a stable id, the
  day, the amount in paisa, the method, the category, the status and the void's time).
  Meanwhile an accountant who keeps the books enters the month's bazar total (the month page and
  print give it by category) as one payment voucher by hand.
- **BZ-2. Who:** OWNER and ADMIN enter, read, void and add memo photos (a hostel superintendent
  is an ADMIN, as boarding.md says); the ACCOUNTANT reads everything, enters, and voids or adds
  photos to **their own entries on the day they recorded them**; TEACHER and GUARDIAN have no
  route (403, MB-13). No new role. **Open question for the owner:** a hostel superintendent or
  kitchen role of its own (who may enter bazar but not touch seats or fees).
- **BZ-3. The dates an entry may have:** the institute's today back to the 1st of the previous
  month (on 7 December: 1 November to 7 December), in the institute's calendar (Asia/Dhaka, the
  server's today); never a day to come (422 `FUTURE_DATE`), never earlier (422 `TOO_OLD`). The
  database also refuses a date after the institute's real today (its own clock; it cannot know
  the test suite's fixed day, so the window itself is the API's).
- **BZ-4. Five fixed categories:** বাজার (groceries: rice, vegetables, fish, spices), জ্বালানি
  (gas, firewood, fuel), রান্নার লোকের মজুরি (the cook's or helpers' wage paid in cash from the
  kitchen), হাঁড়ি-পাতিল ও সরঞ্জাম (utensils and equipment), অন্যান্য (other). Not editable by the
  institute (a database enum; a sixth is a small migration). A salaried cook is paid through
  payroll, not here.
- **BZ-5. What was bought is one free text** (up to 500 characters, e.g. "চাল ৫০ কেজি, ডাল ১০
  কেজি, তেল ৫ লিটার"); the entry's amount is its total, which is what counts. No item lines,
  quantities, units or prices (no stock: MB-1 keeps boarding light); the memo photo carries the
  detail.
- **BZ-6. An amount is 1 paisa to ৳10 lakh** per entry (the taka parser's limit); a larger bulk
  purchase is entered as two entries.
- **BZ-7. How it was paid:** cash, bKash, Nagad, bank or other, with an optional reference for
  anything but cash (a TrxID or cheque number, `A-Z 0-9 -`, 3–30, never compared with fees or
  donations: this is money going out). **Shop credit (বাকি) is not in scope:** an entry is made when
  the money is paid; a shop's running credit is the matrix's "loans and shop credit" (later).
- **BZ-8. Who bought it:** a staff member of the institute (an active membership with a staff
  role; the form offers the person entering first, and chooses them by default when they are
  staff: typing a name is one tap away) or a typed name (a cook or helper without an account),
  exactly one. The buyer is information; the person who recorded the entry is kept separately.
- **BZ-9. Corrections: never edited, never deleted.** A wrong entry is voided with a reason (3–500
  characters) and entered again; no same-day edits. OWNER/ADMIN void any live entry dated inside
  the window (BZ-3), so a month outside it is final (409 `ENTRY_CLOSED`); the accountant voids
  their own on the day they recorded it. A voided entry stays listed, struck through with its
  reason, and counts in no total (its own day's total drops: the window keeps that to the current
  and previous month). Audited (`bazar_entry`: create, void, photo added).
- **BZ-10. Memo photos:** a new stored-file kind `BAZAR_MEMO` through the existing pipeline (only
  JPEG/PNG/WebP by content, EXIF with GPS and every other metadata dropped, upright), stored as a
  JPEG inside a 1600 × 1600 box under 256 KB (a memo's handwriting stays readable; a memo a day
  is about 70–90 MB a year of the institute's 1 GB). Up to **four** per entry (a long memo in
  parts). Added by whoever may void the entry, while it is live (the same rule as BZ-9: a photo
  taken a little later is welcome). **Never removed or replaced:** a photo is the evidence of
  money spent; a wrong photo means voiding the entry and entering it again (the voided entry keeps
  its photos, and they are in the export). Seen by everyone who reads the ledger (OWNER, ADMIN,
  ACCOUNTANT). The `stored_files` kind list and its two CHECKs gain the kind (every other kind's
  rule unchanged); no grant, policy or function changes.
- **BZ-11. Idempotent writes:** a new entry carries a `clientRequestId` (a retry gets the same
  entry, `replayed: true`, only when every field and the person match, else 422
  `IDEMPOTENCY_MISMATCH`), under an advisory lock on the id as donations do; each photo upload
  carries its own `requestId` (a retried upload whose answer was lost stores nothing twice).
- **BZ-12. The ledger:** a day (its entries, total and categories), a month (the total, by
  category, by day, the entries), the month's CSV (UTF-8 with BOM, ASCII digits, formula-safe, in
  Bangla or English) and an A4 portrait print with the institute header (logo, name, address,
  phone), the entries by day (what, the shop, the category, the buyer, how it was paid with its
  reference, the amount) with each day's subtotal, totals by category, and signature lines
  (prepared by, the accountant, the head of the institute by the profile's title, e.g. মুহতামিম).
  Voided entries are left out of the print and counted in a note; the CSV lists them, marked.
- **BZ-13. The meals count beside the month's total, as information:** the kitchen count (members
  of a plan with the meal minus their absences, MB-16) summed over the month's days up to today,
  on the month screen only, labelled as planned meals ("খাবারের বেলা (রান্নাঘরের হিসাব,
  পরিকল্পিত)"). **No cost per meal anywhere** (the matrix's "later"): the count is meals planned,
  not meals served, so the money divided by it would mislead. (Amended 8 Dec 2026 after review
  round 1: the first version showed a cost per meal on the month screen and the print.)
- **BZ-14. Demo data:** `nur-madrasa` gets a few entries this month and last (groceries, gas, the
  cook's wage), one voided; no photos (no image in the seed).

Added after review round 1 (8 Dec 2026), **decided alone, for the owner to confirm**:

- **BZ-15. A save whose answer never came keeps the form locked.** After a lost connection the
  new-entry form keeps the request id and its fields locked (a note says the expense may already
  be written); saving again sends the same entry with the same id, so the API answers with the
  entry it made, never a second. Any answer (saved, or refused) ends the attempt and unlocks the
  form; the next save is a new request. Not the Hifz day controller's "a change gets a new id":
  that one carries a version that catches a lost save, an expense has none, so a new id after a
  lost answer could write the money twice. (The first version kept the id but let the fields be
  edited: a changed retry was refused as `IDEMPOTENCY_MISMATCH`, which dropped the id, and the
  next save then made a second live entry.) Leaving the page abandons the attempt; the day screen
  shows whether it was written.
- **BZ-16. The day an entry was recorded is kept on it (`recorded_on`):** the API's today when it
  was written, not the database's `created_at` read in the institute's timezone. The
  accountant's same-day rule (BZ-2, BZ-9, BZ-10) compares it with the API's today, so both sides
  use one clock (and a test day: the Playwright suite's fixed day covers an accountant's void). A
  CHECK keeps the day spent inside that day's window (the 1st of the month before, to the day
  recorded); the insert trigger refuses a day recorded after the database's today (its clock at
  the insert, `clock_timestamp()`, so a request begun before midnight is not refused after it).
  Never changed (not in the UPDATE grant; the void trigger compares every other column).
- **BZ-17. The print shows how each entry was paid** (the method, and the TrxID or reference under
  it) and no meals count (BZ-13: information on the month screen only).

## Build program item 9: the class routine (7 Dec 2026)

The class routine (timetable) with teacher and room conflict checks: plan
[plans/class-routine.md](plans/class-routine.md). Each decision below was **decided alone (7 Dec
2026), for the owner to confirm**.

- **RT-1. Core, no new module.** Every institute has a routine (schools, madrasas, coaching
  centres alike), so the routes are module CORE. A new module would redefine `platform_set_module`
  (Tier C, stacked on the open chain). Nothing checks the institute type: a Qawmi madrasa's
  routine is by kitab (its subject word) and ustad, the same screens.
- **RT-2. Versions from a date.** A routine version is the whole institute's timetable for an
  academic year from a date until the day before the next version's date (or the year's end). A
  mid-year change is a new version copied from the one before (bell and cells), so the old one
  stays as it was, for the record. The version in force and later ones can be corrected (audited);
  a past one (the next is already in force) is read only; only a version not yet in force can be
  deleted; the date is fixed once made (delete and make again while it is still to come). A new
  version copied from another year takes its bell only (the sections are that year's).
- **RT-3. One bell per version, periods tagged by shift, never overlapping.** Each period has a
  start and an end (whole minutes, Asia/Dhaka wall clock, within one day), CLASS or BREAK, an
  optional label and an optional shift (none: every section). A section sees its shift's periods
  and the untagged ones; a section with no shift sees all. The database refuses two periods of one
  version that overlap in time, so the same time is the same period across the whole institute
  and a teacher or a room in two shifts at once is caught by the same keys. **Limit:** two shifts
  running at the same hours with different bells cannot be set (most double-shift schools run one
  after the other, as the demo school); per-shift bells with a time-based check are later. One bell
  for every working day: a shorter day (a half-day Thursday) leaves its last periods empty; a
  different bell on some days is later.
- **RT-4. Working days come from the institute's weekend** (`attendance_settings.weekly_off_days`,
  Friday by default, so Saturday to Thursday), Saturday first, with no second setting that could
  drift from it. A day that later became an off day keeps its cells, shown marked; new cells there
  are refused (422 `OFF_DAY`). Holidays do not change the routine; "today" says when it is one.
- **RT-5. One cell per section, day and period**, holding a subject (or kitab) and/or a short
  note (খেলাধুলা, লাইব্রেরি, জোহরের নামাজ), one teacher at most and one room at most. A split period
  (two groups, or the 4th subject's choices, taught at once in one section by two teachers) cannot
  be entered yet: the database refuses a second cell in the slot, as the brief asks. Later, with
  per-group cells.
- **RT-6. Any active teacher may be chosen, with a warning.** The picker offers this subject's
  teachers of the section (`section_subject_teachers`) first, then every other person with an
  active TEACHER, ADMIN or OWNER membership, marked "not this subject's teacher here". Not
  refused: many madrasas have no subject teachers set, and the routine is often made before them.
  A teacher who later leaves keeps their cells, marked, until changed.
- **RT-7. A small `class_rooms` list, not the exam rooms.** `exam_rooms` is the seating plan
  (benches × seats) under EXAMS: reusing it would tie the routine to the EXAMS module and make a
  routine's room block an exam room's deletion; boarding rooms are beds. The room is optional on
  every cell. One room list shared by both is later.
- **RT-8. Conflicts in the database, explained in the editor.** Three unique keys on the cells:
  (period, day, section), (period, day, teacher), (period, day, room); a period belongs to one
  version, so each is per version, and NULL teachers and rooms never clash. Every routine write of
  a version also takes the version's row lock first, so the API's own check (the editor's rule,
  `routineConflicts`) is exact and answers 409 `ROUTINE_CONFLICT` with every clash and the other
  section; a writer that loses a race to the keys gets the same 409 (told apart by the key's
  name: a race on the section's own slot is 409 `ROUTINE_CHANGED`, its week saved meanwhile).
  Two admins editing two sections at once: one waits for the other, and a clash is refused.
  **Limit (not fixed):** the keys and the check are per version, and a version belongs to one
  academic year, so two years whose dates overlap (a session year beside a calendar year) could
  give one teacher or room two classes at the same hour on a day both years run. Rare (most
  institutes run one year at a time); a check across years waits for the owner.
- **RT-9. Who sees what.** OWNER and ADMIN edit everything. ACCOUNTANT reads every week, the
  master routine and the CSV, and writes nothing. A TEACHER reads their own week and the whole week
  of a section they teach (section teacher, subject teacher, or a cell of theirs in that version);
  another section is 403 `NOT_ASSIGNED`. A GUARDIAN reads their child's current section week, read
  only, with the subjects, times, rooms and teacher names (a routine on a school's notice board
  names its teachers; the Hifz report already shows the ustad's name to guardians); another child
  is 404. A child moved to another section sees that section's week only (the current year's
  enrolment); a child who has left (not ACTIVE) has an empty week, as no class notice reaches them
  either (the notices' rule), not a 404: the child is still on the guardian's list.
- **RT-10. Today on the dashboard for teachers only.** The staff dashboard that is not the
  principal's overview (teachers, accountants) gains a "আজকের ক্লাস" card in the existing card
  style when the person has classes today (one small request). The principal's dashboard is left as
  it is: a card there would change its layout, so it is proposed in the PR instead. **Review round
  1:** "today" means the version in force today: a version still to come or already over (shown
  when no date is given, so the routine screens have something to open) gives no card. The card,
  and the line on a guardian's child card, show nothing while they load and nothing without
  classes today (no heading, no skeleton), so the existing dashboards never show a block that then
  disappears; on a day off the child's line is not shown, and the child's week opens from the line
  on a school day (or by its address).
- **RT-11. Print and CSV.** A4 landscape with the institute header: a section's week (with the class
  teacher's and the head's signature lines), a teacher's week, a room's week, and the master
  routine one working day per page (sections by shift and class × periods). The CSV has one row per
  cell (day, period, times, class, section, subject, teacher, room, note) with ASCII digits.
  No Hijri date on the print in this item.
- **RT-12. Audit:** `class_room`, `routine_version`, `routine_bell` (a version's periods saved, old
  → new) and `routine_week` (a section's week saved, the changed cells old → new), all
  `NOT_YET_LISTED`: setup, so 2 years once the database's two-year list names them, 7 years
  until then (as QS-12).
- **RT-13. Limits:** at most 30 periods in a version (breaks included); labels 1–40 characters,
  notes 1–60, room names 1–60 (capacity 1–999), a version's note 1–100.
- **RT-14. A saved week is the section's whole week** (one Save), with a fingerprint of what was
  loaded: if another admin saved the section meanwhile, 409 `ROUTINE_CHANGED` and the editor
  reloads; a retry of a save that already went through is answered as saved. A cell that did not
  change is never re-checked (a section moved to another shift keeps its old cells until
  cleared).
- **RT-15. Not in this item:** automatic generation, substitutions for an absent teacher, two
  teachers in a cell, split periods, per-day or per-shift bells at the same hours, the Hijri date on
  the print, a principal's dashboard card.

Decided alone while building (8 Dec 2026), **for the owner to confirm**:

- **RT-16. A new version's date.** The year's first version may start on any day of the year
  (the routine is often entered after the session began); a later one starts today or later
  (422 `DATE_IN_PAST`), inside the year (422 `OUTSIDE_YEAR`), never on another version's date
  (409 `DUPLICATE`). The setup screen proposes the year's first day for the first version and
  today for a later one, copying the version in force (or nothing).
- **RT-17. A period's kind is not edited in place.** The bell's save replaces a period whose kind
  changed (CLASS ↔ BREAK) when it has no cells; with cells the save is refused (409
  `PERIOD_IN_USE`), as removing a used period is. A used period's shift is fixed the same way
  (its cells are of that shift's sections; review round 1). The screen disables all three for a
  used period.
- **RT-18. Only the changed cells are re-checked.** A new cell meets every rule (a class period of
  the section's shift, a working day); a changed cell only the rules of what changed (its
  subject, teacher, room); an unchanged cell is never re-checked (RT-14). So a cell on a day that
  later became an off day can still be changed or cleared, not added; the editor's "every day at
  this period" fills the working days only.
- **RT-19. The subject-teacher warning needs subject teachers.** The editor warns "not this
  subject's teacher here" only when the section has teachers set for the subject; with none set
  (common in madrasas) any teacher is taken without a warning.
- **RT-20. A teacher's sections.** A TEACHER may open the week of a section where they are a
  section teacher or a subject teacher, or where they have a cell in any version (not only the
  version shown), so an older version stays readable to whoever taught in it.
- **RT-21. The clash sentence.** "এই সময়ে {teacher} অন্য ক্লাস নিচ্ছেন: {section}" and "{room} এই
  সময়ে অন্য ক্লাসের: {section}" (the section as "ষষ্ঠ শ্রেণি, ক"), with the day and period before
  it in the list ("শনিবার, ১ম পিরিয়ড: …"); in English "{teacher} is teaching another class at this
  time: {section}" and "{room} is taken at this time: {section}".
- **RT-22. Names.** The nav item is ক্লাস রুটিন (Class routine); the views আমার রুটিন, শাখা, শিক্ষক,
  কক্ষ and মাস্টার রুটিন (the usual school word for the institute-wide routine). The CSV's class,
  section and subject headers use the institute's own labels (কিতাব in a Qawmi madrasa).
- **RT-23. The office screen's pickers** come with the versions answer (`GET /routine/versions`
  also returns the year's sections and the active teaching staff): one request instead of three.
- **RT-24. Not built in this item:** renaming and reordering a class room on screen (the API takes
  both; the screen adds, deactivates and deletes an unused one), editing a version's note on
  screen (the API takes it). **Review round 1:** the setup deletes count the routine: a section or
  a subject with routine cells, a shift in any version's bell, and a year with a routine version
  are 409 `IN_USE` with the count (`routine`, `routinePeriods`, `routineVersions`), and the
  screens disable Delete as for any other use. A version's cells and bell are kept for the record,
  so **a shift used in a past version's bell can never be deleted**, only deactivated (a past
  version is read only); a section or subject in a past version's cells likewise. When only the
  routine keeps it, the screen says so ("এটি ক্লাস রুটিনে আছে (পুরনো রুটিনেও), তাই মোছা যাবে
  না।").

## Build program item 10a: staff leave (8 Dec 2026)

The owner's request (build program item 10, 7 Dec 2026): "Homework/diary and staff leave." This is
the staff leave part (homework and the diary come after it as their own PR): the Program-10 row of
the competitor matrix's "7. Staff, salary and leave" (staff leave applications and approval) and
backlog.md → "Staff: … a leave register". Plan: [plans/staff-leave.md](plans/staff-leave.md);
built in `20261207800000_staff_leave`. **Every choice below was decided alone (8 Dec 2026), for
the owner to confirm**; the owner decided only what the quoted request says.

- **SL-1. Module CORE, no new module.** Every institute has staff and their leave, whether it
  keeps attendance or not; a new module would redefine `platform_set_module` (Tier C, stacked on
  the open chain). The staff attendance views that show leave stay under ATTENDANCE. The working
  days come from the attendance calendar (weekly off days and holidays), which every institute
  has (its type's defaults until an admin saves the settings).
- **SL-2. The leave year is the calendar year** (1 January to 31 December), not the academic
  year: an academic year can be Hijri (Shawwal to Shaban) and moves with the moon, years can be
  missing or overlap while the new one is set up, and staff leave rules in Bangladesh (the Labour
  Act, government and MPO service rules) count by the calendar year. A leave across 31 December
  counts each day in its own year. (A per-institute choice of the academic year is a later
  setting if the owner wants it.)
- **SL-3. The usual types:** নৈমিত্তিক ছুটি / Casual leave **10 days**, অসুস্থতাজনিত ছুটি / Sick
  leave **14 days**, both paid, and বিনা বেতনে ছুটি / Unpaid leave with **no limit** (verify:
  10 and 14 are the Bangladesh Labour Act 2006's casual and sick leave, ss. 115–116, which private
  schools and madrasas usually follow; government and MPO teachers have their own service rules,
  e.g. 20 days' casual leave, and Qawmi madrasas set their own). They are made by "add the usual
  types" (OWNER/ADMIN), offered only while the institute has no type at all (409 `TYPES_EXIST`
  after), as donations' "create the usual funds" is; the demo institutes get them from the seed.
  No backfill (a migration cannot write tenant rows), no type made behind anyone's back on a read.
- **SL-4. Types are never deleted, they are retired.** No DELETE grant: a retired type keeps its
  applications and its place in the register, takes no new application (422 `TYPE_RETIRED`) and
  can be brought back. OWNER/ADMIN rename it, change the allowance (0–366 days, or none), mark it
  paid or unpaid and order the list; each change is audited. A Bangla name is unique in the
  institute, retired types included (409 `NAME_TAKEN`).
- **SL-5. Who may have leave:** a person with an active staff role here and a staff profile,
  except someone whose only staff role is OWNER unless their attendance is switched on (the
  brief: "the owner too if they are tracked staff"; staff attendance's default rule). Everyone
  else may apply whether their attendance is kept or not (leave is not only attendance).
  OWNER/ADMIN may enter an application for any such person (a paper application), and who
  entered it is kept. Someone who has since left (no active staff role) gets no new application
  (422 `NOT_ELIGIBLE`), but what they applied for while staff is still decided as usual
  (approved, refused or withdrawn): the leave was asked for before they left, and the register
  keeps their year (review round 1, 8 Dec 2026).
- **SL-6. Dates:** whole days only (half days later); from on or before to; at most 366 days in
  one application; from no earlier than 90 days before today (sick leave is often applied for on
  return, and a paper application may be typed in late) and to no later than 365 days after
  today. Only **working days** count: the range's days that are neither a weekly off day nor a
  holiday on the attendance calendar **as it is now** (a holiday declared later gives the day
  back, in the register and in attendance alike). A range with no working day is refused (422
  `NO_WORKING_DAYS`).
- **SL-7. No overlaps:** a person's pending and approved applications never overlap (the API,
  409 `OVERLAP`), and two approved ones never do (the database: a trigger under the person's
  advisory lock, as the boarding seats do without btree_gist, MB-4). Changing dates is cancel and
  apply again.
- **SL-8. The allowance warns, never blocks:** taken = approved working days in the year; pending
  is shown apart; left = allowance − taken. The form, the decision dialog and the register say
  when an application or a person goes over ("৩ দিন বেশি"); nothing refuses it. A type without
  a limit shows only what was taken.
- **SL-9. Deciders:** OWNER and ADMIN, never on their own application: an admin's goes to the
  owner or another admin, the owner's to an admin or another owner (403 `OWN_APPLICATION`). The
  database refuses it too (CHECKs on the decider, the person withdrawing and the person answering
  a cancel request). An institute with a single owner and no admin cannot decide that owner's own
  application in the app (they enter the days as LEAVE by hand on the staff attendance day
  page, as before).
- **SL-10. Notes and reasons:** an application needs a reason (3–500 characters); a refusal a
  note (3–500); an approval's note is optional. An approved leave is withdrawn with a reason
  (3–500) at any time, also after it started (the screen says that the days already passed then
  show as their stored days, or absent). **Open for the owner (review round 1):** someone back
  early has no "end early". Today the only path is to withdraw the leave (every leave day already
  passed goes back to its stored day, or absent) and apply again for the days taken. The options:
  (a) an "end early" step for OWNER/ADMIN that sets a new last day (the days after it are no
  longer leave, the days before it stay); (b) allow withdrawal only before the leave's last day,
  so a leave that has ended stays as it is. Today's behaviour stays, as the safe default, until
  the owner decides.
- **SL-11. Cancelling:** the applicant, or whoever entered the application, cancels a pending
  one. An approved one is the decider's: before it starts the applicant **asks to cancel** it
  (reason optional), and a decider accepts (it becomes cancelled, the allowance comes back) or
  declines with a note (it stays approved; the applicant may ask again). Once it has started a
  cancel request can no longer be accepted (409 `LEAVE_STARTED`): a decider withdraws it instead.
  **Open for the owner (review round 1):** a cancel request still open when the leave starts can
  then only be declined (or the leave withdrawn); the same options as SL-10 ((a) "end early",
  (b) withdrawal only before the last day) would answer it too. Unchanged until the owner decides.
- **SL-12. Attendance reads the approved leaves; it does not write staff days.** An approved
  leave's working days show as LEAVE in the staff day view and the staff month (grid, totals,
  side panel, print, both CSVs). The order: a day set by hand (MANUAL) > an approved leave > a
  day from the device > a day without a row (computed). So an approved leave is never absent,
  late or early; an admin's manual entry still wins. A device day on a leave day (the person came
  in) is a **clash**: shown as leave, with "came in on leave" and the punches, and listed in the
  day CSV, so the admin withdraws the leave or enters the day by hand. Not written as MANUAL
  LEAVE days because: a leave approved in advance would need future days (the manual path
  refuses them, `FUTURE_DATE`), staff days have no DELETE (a withdrawn or cancelled leave could
  never be taken back), and each would need a made-up reason and updater. The device job is
  unchanged: it never writes ABSENT for a day without punches (those are computed in the views),
  and the views put the leave above its days. A day set by hand is no leave day anywhere (the
  grid, the side panel and both CSVs agree), and a leave day after today, or before the person
  was staff, shows as leave but is counted in the month's totals only once it has passed (the
  totals stop at today, as present and absent do) (review round 1).
- **SL-13. Told in the app only** (no SMS, no new cost): the sidebar's "ছুটি" carries a count
  (deciders: applications and cancel requests waiting for them, their own left out; applicants:
  decisions they have not opened yet, cleared when they open their leave page, which lists every
  application with a decision not yet seen, whatever its year or state), and the dashboard
  has a leave card (deciders: who is on leave today and what waits; staff: their coming leave and
  new decisions), shown only when there is something to say.
- **SL-14. Audit entities `staff_leave_type` and `staff_leave_application`** are
  `NOT_YET_LISTED` (kept 7 years until the database's two-year list names them): leave will count
  for pay. Moving them is the owner's (as QS-12).
- **SL-15. Who sees what:** a staff member sees only their own applications and balances (another
  person's application is 404); OWNER and ADMIN see everyone's, the register and the requests.
  An accountant sees only their own until payroll needs more.
- **SL-16. Paid or unpaid** is a flag on the type, information only for now; counting unpaid leave
  days for pay is a follow-up once payroll (#81 to #84) merges. Not here: half days,
  carry-forward, encashment, substitutions.
- **SL-17. Idempotent applying:** each application carries a `clientRequestId`; a retry with the
  same id and the same fields gets the same application (`replayed: true`), different fields 422
  `IDEMPOTENCY_MISMATCH`. A save whose answer never came keeps the form locked and the id (BZ-15's
  rule).
- **SL-18. The register:** a person's year: for each type the allowance, taken, pending and left
  (or over), and their applications; the institute's year: a row per person with taken per type
  and the total; who is on leave today and this month. CSV (UTF-8 with a BOM, ASCII digits,
  formula-safe, Bangla or English) and an A4 print (the institute: landscape; a person:
  portrait) with the institute's header. People listed: everyone who may have leave, and anyone
  with an application that year.
- **SL-19. The dashboard card is in the existing style** (the notices card's), below the role's
  own cards, one request; it is not a KPI tile and changes nothing else on the dashboard.
- **SL-20. Leave shows on anyone's attendance**, tracked or not: the month lists a person with a
  leave day even when their attendance is not kept.
- **SL-21. Demo data:** the demo institutes get the usual types and a few applications (one
  approved this month, one waiting) for their teachers.

## Build program item 10b: homework and the class diary (8 Dec 2026)

The owner's request (build program item 10): "Homework/diary and staff leave" (staff leave is its
own PR). Plan: [plans/homework-diary.md](plans/homework-diary.md) (29 Nov 2026, its HW-1 to HW-26)
and the detailed plan for this PR, [plans/homework-diary-hw1.md](plans/homework-diary-hw1.md): HW0
(the module key) and HW1 (entries, the teacher's phone screen, drafts, the guardian view), one PR,
Tier C (it redefines `platform_set_module`), stacked last on the chain #78 → #80 → #81 → #82 →
#84 → #88. Built in `20261207900000_module_key_diary`, `20261207900100_diary_entries` and
`20261207900200_platform_module_diary` ([diary.md](diary.md), [database.md](database.md) → The
class diary, [exit.md](exit.md)). **Every choice below was decided alone (8 Dec 2026), for the
owner to confirm**; the owner decided only what the quoted request says. Where the plan's
recommendation was kept, it says so; departures say why.

- **HW-1. Module `DIARY`,** shown as ডায়েরি / Diary, free until the S3 billing change
  (`UNPRICED_MODULES`; never on an invoice, a billing test pins it). The plan's recommendation.
- **HW-2. Its own tables,** not notices'. The plan's recommendation.
- **HW-3. Who may post: the section's teachers, not only its class teacher (a departure).** Any
  `section_teachers` row of the section writes every subject and general notes; a subject's
  teachers of that section (`section_subject_teachers`) write that subject; OWNER/ADMIN any; anyone
  else 403 `NOT_ASSIGNED`. The plan said "its class teacher" for any subject and general notes.
  Changed so one rule holds across the teacher screens (lesson evaluation DL-4, attendance and
  Hifz all treat the section's teachers alike), and because many institutes set no subject
  teachers (the plan's own risk), where a class-teacher-only rule would leave the other section
  teachers unable to post at all. A subject teacher writes no general note.
- **HW-4. Kinds HOMEWORK and CLASSWORK; one live entry per section, subject (or general), day and
  kind;** a re-post edits it. The plan's recommendation.
- **HW-5. Days:** today, or back within the attendance settings' edit window for teachers;
  OWNER/ADMIN any earlier day of the section's year, audited as `lateEdit`; never ahead; never
  outside the section's academic year; current-year sections only; weekly off days and holidays
  allowed. The plan's recommendation (the year bound added, as lesson evaluation's).
- **HW-6. "Also post to":** the caller's other current-year sections of the same class where they
  write that subject (or general notes), ticked in the composer; each becomes its own entry with
  its own request, draft and conflict. The plan's recommendation.
- **HW-7. Text:** plain text, 1–2000 characters after trimming, not only spaces; links and markup
  shown as text; line breaks kept; any script and digits as typed (`dir="auto"`). The plan's
  recommendation.
- **HW-8, HW-9, HW-10, HW-17 (photos, retention, storage, photos offline): HW2, not this PR.**
- **HW-11. What a guardian sees: the child's current-year section's live entries, the whole year
  (a departure).** Compulsory subjects and general notes always; an optional subject only when the
  child chose it; a study group's subject only for that group (added, as lesson evaluation's
  roster); ACTIVE, not deleted children only. One pure function (`diaryVisibleTo`), applied in SQL.
  The plan said "dated from the child's enrolment in it", but **no such date exists**: an
  enrolment has one row per student and year and a move overwrites its section, with no history
  table. So a child moved into a section sees that section's entries from the year's start (never
  the old section's). Homework of a class is not private, so the wider window was chosen over
  adding a section-history table here; a history table could narrow it later.
- **HW-12. Guardians only,** no student logins. The plan's recommendation.
- **HW-13, HW-14, HW-15 (the evening SMS, SMS for one entry, push): HW3, not this PR.** The SMS
  spends the institute's money: the owner's choice.
- **HW-16 (submissions and checking): HW4,** only if the owner wants it.
- **HW-18. The head's overview: yes,** OWNER/ADMIN, `/diary/overview`: per current-year section,
  the subjects with a subject teacher and whether each got homework or class notes that day, the
  general note, subjects posted without a subject teacher, sections with nothing, and sections with
  no subject teacher at all (then only their section teachers can post). The plan's
  recommendation; which subjects a section has on a weekday will come from the class routine
  (item 9) in a follow-up.
- **HW-19. Printing:** a section's week (`/diary/week`, the browser's print on A4 portrait, the
  institute's name, the section and the week; withdrawn entries left out of the print). The plan's
  recommendation, kept simple (no signature lines: it is a notice, not a register).
- **HW-20. The teacher's name** shown to guardians as the institute typed it (`staff_profiles`):
  the entry's author, with an "edited" mark and time when it was changed after the first save. The
  plan's recommendation.
- **HW-21. The kinds' words are labels** `diary_homework` (বাড়ির কাজ / Homework) and
  `diary_classwork` (ক্লাসের পড়া / Class notes), the same default for every institute type,
  renamed on setup → labels (listed while DIARY is on). A madrasa's own word (e.g. "আজকের সবক") is
  **not** set in its template: it could not be verified **(verify the usual words in schools and
  madrasas)**.
- **HW-22. Hifz halaqas: no special case.** The plan's recommendation.
- **HW-23. A child who changes section** sees the new section's entries (from the year's start,
  HW-11), never the old section's.
- **HW-24. Due day:** optional, HOMEWORK only, from the day after the entry's day to 30 days after
  (a CHECK too); "next working day" offered from the weekly off days and holidays. The plan's
  recommendation.
- **HW-25. Who reads a section's diary among staff:** its section teachers and every subject
  teacher of the section (each sees every subject), OWNER/ADMIN; not accountants or other staff.
  The plan's recommendation.
- **HW-26. Split:** HW0 and HW1 in this PR; HW2 and HW3 next, in parallel; HW4 after the owner's
  yes. The plan's recommendation.

Added while building HW1, **decided alone (8 Dec 2026), for the owner to confirm**:

- **HW-27. `diary_reads` and `diary_settings` move to HW3 (a departure from the plan's HW1
  table list).** Nothing in HW1 reads them: the read state feeds the unread count and the settings
  hold the evening SMS, both HW3. HW1 has one table, `diary_entries`.
- **HW-28. Edit and withdraw:** the same people who may write the pair, within the same day rules
  (teachers inside the edit window, OWNER/ADMIN any day, audited as `lateEdit`); a withdrawal needs
  a reason (3–300 characters), takes the entry off every guardian's page at once, is final (the
  database refuses any later change) and frees the key, so a new entry can be posted for that
  day. A deactivated section or subject refuses new text but still allows a withdrawal.
- **HW-29. Drafts as the Hifz day:** every keystroke kept on the phone, sent on Save (not on every
  keystroke: a half-typed sentence never reaches guardians), retried every 15 s and when back
  online (the newer screens' interval, not attendance's 2–60 s backoff).
- **HW-30. The guardian's page:** seven days ending on a day (today by default), today first, a
  week back or forward; "due soon" on top: homework due in the next 7 days, whenever it was set.
- **HW-31. The child card's line:** only when the child has entries dated today ("আজকের ডায়েরি:
  বাড়ির কাজ ৩টি, ক্লাসের পড়া ২টি", a count of entries); nothing while loading, on an error or when
  empty (no skeleton, no space: the item 9 review found a layout jump from exactly that); its own
  small request (`/me/children/:id/diary/today`) after the card renders, the card's code loaded
  with `next/dynamic`.
- **HW-32. Audit:** entity `diary_entry` (create, edit, withdrawal), never the body (its length
  only), the withdrawal's reason kept; retention `NOT_YET_LISTED` (7 years until the database's
  two-year list names it, as the other new entities).
- **HW-33. The database's own rules:** an entry is created live at version 1 and never dated after
  the institute's today (its clock and timezone); a withdrawn entry never changes again; the
  section, class, subject, day, kind and author never change (triggers, also for raw SQL and the
  owner); one live entry per key (two partial unique indexes).
- **HW-34. No demo entries in this PR** (a teacher's posts would need a deterministic week per demo
  section; left for a later seed change). The one seed change: DIARY is on for the demo Aliya
  madrasa (`aliya-madrasa`), so the Playwright spec can post as its class teacher and read as a
  guardian there; it posts its own entries. A local database gets it only from a fresh seed (the
  seed skips an institute that exists); until then the platform's switch turns DIARY on (decided
  alone, 8 Dec 2026, for the owner to confirm).

Added in review round 1 of #96, **decided alone (8 Dec 2026), for the owner to confirm**:

- **HW-35. "Changed by" for guardians:** an entry shows its author ("লিখেছেন …") and, when
  another writer of the pair (HW-28: a subject teacher, the section teacher or an admin) changed
  the text last, "বদলেছেন …" with that person's name instead of a bare "edited"; an edit by the
  author shows "edited" only. Staff views say the same. The guardian gets names only, never ids.
  So the words are never shown as the author's when someone else wrote them.
- **HW-36. "Also post to" goes on from the other section's entry:** the day carries, for each
  other section, its live entries of that day that the caller writes (with their versions), and a
  copy to a section that already has one is sent from that version (an edit there, not a 409); a
  copy still meets a 409 when someone changes that entry in between. Save sends only the kind of
  the composer pressed: the other kind's text stays on the phone until its own Save (HW-29).
- **HW-37. Setup deletes and the diary:** a section or a subject with diary entries (withdrawn
  ones too, as they stay on record) is not deleted: 409 `IN_USE` with `usage.diary`, the lists
  carry the count (Delete disabled), and the screen says the diary keeps it and to deactivate it,
  as item 9 did for the routine.

## Device log import (12 Dec 2026)

Follow-up 3 of 12 Dec 2026: "Device logs import: upload a CSV/Excel attendance file exported
from any device (fallback for devices without ADMS), with a preview and duplicate check." Built
as a draft PR, Tier C (a new database write path). How it works:
[devices.md](devices.md) → Importing a log file. All **decided alone (12 Dec 2026), for the owner
to confirm**:

- **DI-1. The write path:** one `SECURITY DEFINER` function, `import_store_punches`, owned by the
  existing `jantrik_ingest` (pinned `search_path`, EXECUTE for `jantrik_app` only). It takes the
  institute and the user only from the signed request context, stores only for an active device
  of that institute, checks every row again, uses the received punches' dedupe key, and writes the
  batch row itself. `jantrik_app` gets no INSERT on `device_punches` (nor on the batch table), so
  no new role and no new `.env` line were needed.
- **DI-2. A device without ADMS:** added as "No ADMS (file import only)", with no serial number
  (`serial_no` NULL). Before this, a device needed a serial number, and a device that never
  connects then showed as offline forever (an alert), with commands that never went and people
  never "sent". Such a device gets no commands (409 `NO_ADMS`), no alerts, and does not count in
  the sync states. Its brand stays ZKTeco (the only one); devices from other makers can use it
  as long as their software exports a table. A device that has not connected may switch between
  the two; one that has connected keeps its serial number. Switching to file import cancels the
  device's commands still waiting (PENDING or SENT): it could never fetch them.
- **DI-3. The window:** the last 30 days, today included (the day in the institute's zone, by the
  clock), to now + 5 minutes (as received punches). Older rows are skipped ("mark those days by
  hand"). 30 days is the shortest punch retention, so the next night's retention job never deletes
  an imported punch (it was 31 days before review round 1). The function also refuses a "now" more
  than a minute ahead of the database clock (`IMPORT_BAD_NOW`); not one behind it, because the
  API's tests run on a fixed clock, as the other definer functions take their time from the API.
- **DI-4. Unknown IDs are skipped, not stored:** the preview names them and says to give the
  people their IDs and upload the file again (the dedupe keeps the rest from doubling). Storing
  them (as received punches do) would leave punches nobody can see the reason for.
- **DI-5. An imported punch is processed as a received one, except:** no entry or exit SMS and no
  absent SMS for a past day (it did not happen now); never `STALE` (the window is the limit); only
  the `OUTSIDE_HOURS` flag (no `NEW_IP`, `BURST`, clock flags); its time is taken as written (no
  clock correction; the dedupe key is the device's own time, so the same punch sent later is
  never stored twice); and the "nothing before the device was added" rule of the receiver does
  not apply (the admin chose the file).
- **DI-6. Past days:** staff days are rebuilt within the window (the last 30 days); a student's
  record on a past day's DEVICE register is recomputed; a section with no register that day (DAILY mode, auto-mark
  on, a working day) gets its DEVICE register from the punches, unless more than half of its
  active students have no arrival (the file probably does not cover the section: a person takes
  it). Anything set by hand (MANUAL records and staff days) wins, as for received punches. A
  student's past day before the current academic year's first day is skipped (registers and
  enrolments are this year's; the preview says so); staff days before it still apply.
- **DI-7. Limits:** 8 MB, 200,000 lines read (blank lines not counted), 30,000 punches stored by one import (the function
  refuses more); `.xls` is refused ("save as .xlsx"); a table's first sheet only. The line limit
  is kept while reading (more is refused, never cut off); an `.xlsx` sheet may not go past row
  200,001 or hold more than 200,001 × 16 cells (its rows × its widest row), measured before it is
  read.
- **DI-8. The batch record** (`device_log_imports`: who, when, file name and hash, device,
  counts, first and last day) is institute data in the exit export, kept for the institute's life
  (no retention job; the punches' own retention still applies). Its audit entity
  `device_log_import` is `NOT_YET_LISTED` (7 years) until the owner moves it to the two-year list
  (a migration of `audit_two_year_entities()`).
- **DI-9. The preview is not kept:** confirm sends the file again and the server reads and checks
  it again (nothing half-stored, no upload store to clean). A confirm with nothing new still
  records a batch with 0 stored (the screen disables the button when nothing is new). A device
  punch that arrives between the preview and the confirm is counted as already there: the
  function counts under the device's lock, which the receiver takes too. `IMPORT_CHANGED` (409,
  "check again") is only a defensive guard for a count that does not add up. The preview warns
  when the same file (its SHA-256) was already imported for another device: it would store every
  punch again under this one.
- **DI-10. Dates:** day-first slash dates (`11/12/2026` is 11 December, as Bangladesh writes them)
  unless the file shows month-first (a second part over 12 and never a first); times in the
  institute's zone (Asia/Dhaka), as the device's own clock.

## Dashboard size budget: lazy loading (12 Dec 2026)

The owner's words (12 Dec 2026): "Dashboard size budget: move heavy parts out (lazy load) rather
than raising the budget." /dashboard's first-load JavaScript was 311.3 of its 313 KB (gzip).
Decided alone (12 Dec 2026), for the owner to confirm:

- **DL-1. What stays in the first load:** what each role sees first without waiting for data: the
  hero (date, greeting, quick actions), the greeting of the other roles and the KPI tiles with
  their figures. The overview's line of the day, the tiles' mini charts and the panels under them
  (one chunk, `overview-parts.ts`), and a guardian's child cards are asked for with the role's
  first data requests; until they are in, each shows what it showed while its data loaded (the
  same skeleton, an empty box of the chart's size, the institute subtitle). Banners and cards that
  may be empty (invitations, exit and billing notices, broadcasts, notices, held SMS, fees to
  check, device alerts, getting started) show nothing until their code is in; the exams and Hifz
  tiles at the end show their loading tile. First load 311.3 → 287.7 KB.
- **DL-2. The limit kept low:** /dashboard's limit in `perf/budget.json` 313 → 303 KB (the new size
  plus the usual 5 %, as `--update` computes it), so the gain is kept.
- **DL-3. Route messages not trimmed:** every namespace the dashboard sends is asked for by a
  component it can show (checked by following its imports); the layout sends them before the
  browser knows the role (the session lives in the browser), and they travel in the HTML, not in
  the JavaScript this budget counts. Narrowing them further means splitting flat namespaces that
  the attendance and exams screens share (`reports`, `attendance`, `exams.common`): a change of
  its own, if the HTML size calls for it.
