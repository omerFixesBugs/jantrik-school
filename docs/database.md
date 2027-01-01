# Database guide

How the Jantrik School database keeps every institute's data separate, and what you must do when
you add a table. Code lives in [`packages/db`](../packages/db).

## Two kinds of tables

| Kind             | Examples                                                                                                                  | `tenant_id`    | Row-Level Security                                       | App role can                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------- | ------------------------------------- |
| **Global**       | `institute_types`, `template_*`, `grading_scheme_templates`, `grade_band_templates`, `document_template_presets`, `users` | no             | templates: no; `users`: yes (see below)                  | read templates; `users` via RLS       |
| **User-owned**   | `sessions`, `refresh_tokens`                                                                                              | no (`user_id`) | enabled **and forced** (`user_id` = the verified person) | own sessions only                     |
| **Tenant-owned** | `tenants`, `students`, `sections`, `grade_bands`, … (everything else)                                                     | `NOT NULL`     | enabled **and forced**                                   | read/write its own tenant's rows only |

**`platform_sms_logs`** is a global table for Jantrik's own SMS, kept for cost tracking: login
codes (purpose `OTP`, sent before any tenant is known) and a self-serve trial's reminders to its
owners (`TRIAL_REMINDER`, self-serve step 4b). The app role may **only INSERT** into it: no
SELECT, UPDATE or DELETE, because it holds the phone numbers of every user. Write it with
`createMany` (a plain INSERT); `create()` uses `RETURNING`, which needs SELECT and is refused. No
SMS text is ever stored.

Templates are global and read-only at runtime. When an institute signs up, `provisionTenant()`
**copies** its institute type's template (labels, grading scheme + bands, study groups, class
levels, subjects) into tenant-owned tables. Each copy keeps a `source_template_id` for
traceability, but there is no live link: a tenant editing its copy never affects other tenants or
the template.

## Database roles

| Role                   | Used by                                                          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres`             | Docker admin only                                                | Superuser. Only the init script uses it.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `jantrik_owner`        | `prisma migrate`, template seed (`DATABASE_MIGRATION_URL`)       | Owns all tables. **Not** a superuser, so `FORCE ROW LEVEL SECURITY` applies to it too. Has `CREATEDB` for Prisma's shadow database.                                                                                                                                                                                                                                                                                                                                                |
| `jantrik_app`          | API runtime, demo seed (`DATABASE_URL`)                          | `NOSUPERUSER NOBYPASSRLS`, owns nothing. Gets only the grants written in migrations.                                                                                                                                                                                                                                                                                                                                                                                               |
| `jantrik_auth`         | Owner of the auth `SECURITY DEFINER` functions                   | `NOLOGIN`, **not** BYPASSRLS: sees rows only through explicit `TO jantrik_auth` policies on users, memberships, tenants, sessions, refresh_tokens. In an institute's signed context it also deletes or clears its SMS and audit rows past retention (X3) and switches a self-serve trial's modules (step 4b), nothing else (restrictive policies). `jantrik_owner` may `SET ROLE` to it but does **not inherit** it (otherwise those policies would let the owner see everything). |
| `jantrik_search`       | Owner of `search_student_ids()`                                  | Same rules as `jantrik_auth`, with SELECT-only `TO jantrik_search` policies on students, guardians, student_guardians. See "Student search" below.                                                                                                                                                                                                                                                                                                                                 |
| `jantrik_platform`     | Owner of the `platform_*` functions (Jantrik's own admins)       | Same rules as `jantrik_auth`. Grants on the platform tables and explicit `TO jantrik_platform` policies for institute metadata only (and support tickets, which the institute writes to Jantrik), never student/guardian/attendance rows. See [platform.md](platform.md). It also owns `trial_module_platform_audit`, the one function of its that `jantrik_auth` (no login) may run (self-serve step 4b).                                                                         |
| `jantrik_platform_app` | The API's platform module (`DATABASE_PLATFORM_URL`)              | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the `platform_*` functions (`jantrik_app` has none), and that is all it has: not a member of `jantrik_app`, no table grants, so it never reads an institute's rows.                                                                                                                                                                                                                               |
| `jantrik_ingest`       | Owner of the `ingest_*` functions (the device receiver)          | Same rules as `jantrik_auth`, with `TO jantrik_ingest` policies on the device tables and by column on tenants, modules and attendance settings. See "Devices (step 11)" below.                                                                                                                                                                                                                                                                                                     |
| `jantrik_ingest_app`   | The device receiver (`DATABASE_INGEST_URL`)                      | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the six `ingest_*` functions (`jantrik_app` has none), and that is all it has: a member of no role, no table, column or sequence grants. Its statements stop after 5 s (`statement_timeout`, decision #79): set on the role and sent by the receiver's pool.                                                                                                                                      |
| `jantrik_admission`    | Owner of the `admission_*` functions (the public admission form) | Same rules as `jantrik_auth`, with `TO jantrik_admission` policies and column grants on tenants, institute profiles, years, classes, groups, the admission tables and `tenant_modules (tenant_id, module_key, enabled)` (self-serve 2a) only (pinned by `schema-safety.test.ts`). `jantrik_app` may run its three functions but is **not** a member. Sprint 1 P3b.                                                                                                                 |
| `jantrik_payments`     | Owner of `payment_signal_record` (the gateway's return and IPN)  | Same rules as `jantrik_auth`, with `TO jantrik_payments` policies and column grants on `tenants (id, slug)`, `payment_intents (tenant_id, id, student_id, tran_id)` (read) and RETURN/IPN rows of `payment_gateway_events` (insert) only, and may run `app_verified_context()` (an INSERT checks the `tenant_isolation` policy too; it answers "no institute") (pinned by `schema-safety.test.ts`). `jantrik_app` may run its one function but is **not** a member. Sprint 1 P7a2. |
| `jantrik_verify`       | Owner of `document_verify` (the public document verification)    | Same rules as `jantrik_auth`, with `TO jantrik_verify` SELECT policies and column grants on `issued_documents` (the public columns, the kind, student, hash and revocation time), `tenants (id, name, status)`, `students (tenant_id, id, status, deleted_at)` and `exit_document_codes` only, and EXECUTE on `document_validity` (pinned by `schema-safety.test.ts`). `jantrik_app` may run its one function but is **not** a member. Sprint 1 P9a.                               |
| `jantrik_login_app`    | The password login (`DATABASE_LOGIN_URL`, P1-J)                  | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on `auth_find_user_for_password_login`, the one way to a password hash (`jantrik_app` has none), and on `auth_context_key()` (P1-J8, the request context key, read once at start-up), and that is all it has: a member of no role, no table, column or sequence grants. Used by `AuthService.loginWithPassword` and the key load only (`LoginPrismaService`).                                        |

**Every running service checks its login at start-up** (`readLoginPrivileges` in
[`packages/db/src/login-privileges.ts`](../packages/db/src/login-privileges.ts)): the API and the
worker (`jantrik_app`), the platform module (`jantrik_platform_app`), the password login
(`jantrik_login_app`) and the receiver (`jantrik_ingest_app`) refuse to start when their login is a
superuser, has BYPASSRLS, REPLICATION (a replication connection streams every row, whatever RLS
says) or CREATEROLE (no runtime login needs it), or can become (`pg_has_role(…, 'MEMBER')`) a role
that has any of these, or `pg_read_all_data`, `pg_write_all_data` or one of the server file and
program roles. The check fails closed: while the
database does not answer, it is asked again for about 3 minutes, then the service exits.

The roles and databases (`jantrik`, `jantrik_test`, `jantrik_api_test`, `jantrik_e2e`) are created by
[`docker/postgres/init/01-roles.sh`](../docker/postgres/init/01-roles.sh). That script only runs
on an empty volume, so after changing it run `docker compose down -v && docker compose up -d`.
In production, [`deploy/postgres/create-roles.sh`](../deploy/postgres/create-roles.sh) creates
the same roles and the production database only ([deploy.md](deploy.md)).

**Existing local volume created before these roles/databases existed?** Add them once instead of
wiping (each statement errors harmlessly if the object already exists):

```bash
docker compose exec postgres psql -U postgres \
  -c "CREATE ROLE jantrik_auth NOLOGIN NOSUPERUSER NOBYPASSRLS" \
  -c "GRANT jantrik_auth TO jantrik_owner WITH INHERIT FALSE, SET TRUE" \
  -c "CREATE ROLE jantrik_search NOLOGIN NOSUPERUSER NOBYPASSRLS" \
  -c "GRANT jantrik_search TO jantrik_owner WITH INHERIT FALSE, SET TRUE" \
  -c "CREATE ROLE jantrik_platform NOLOGIN NOSUPERUSER NOBYPASSRLS" \
  -c "GRANT jantrik_platform TO jantrik_owner WITH INHERIT FALSE, SET TRUE" \
  -c "CREATE ROLE jantrik_platform_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD 'platform_dev_password'" \
  -c "CREATE ROLE jantrik_ingest NOLOGIN NOSUPERUSER NOBYPASSRLS" \
  -c "GRANT jantrik_ingest TO jantrik_owner WITH INHERIT FALSE, SET TRUE" \
  -c "CREATE ROLE jantrik_ingest_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD 'ingest_dev_password'" \
  -c "ALTER ROLE jantrik_ingest_app SET statement_timeout = '5s'" \
  -c "CREATE ROLE jantrik_login_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD 'login_dev_password'" \
  -c "CREATE ROLE jantrik_admission NOLOGIN NOSUPERUSER NOBYPASSRLS" \
  -c "GRANT jantrik_admission TO jantrik_owner WITH INHERIT FALSE, SET TRUE" \
  -c "CREATE ROLE jantrik_payments NOLOGIN NOSUPERUSER NOBYPASSRLS" \
  -c "GRANT jantrik_payments TO jantrik_owner WITH INHERIT FALSE, SET TRUE" \
  -c "CREATE ROLE jantrik_verify NOLOGIN NOSUPERUSER NOBYPASSRLS" \
  -c "GRANT jantrik_verify TO jantrik_owner WITH INHERIT FALSE, SET TRUE" \
  -c "CREATE DATABASE jantrik_e2e OWNER jantrik_owner"
# A volume that already granted jantrik_app to jantrik_platform_app (early step 8): take it back.
docker compose exec postgres psql -U postgres -c "REVOKE jantrik_app FROM jantrik_platform_app"
docker compose exec postgres psql -U postgres -d jantrik_e2e \
  -c "ALTER SCHEMA public OWNER TO jantrik_owner" \
  -c "REVOKE ALL ON SCHEMA public FROM PUBLIC" \
  -c "GRANT USAGE ON SCHEMA public TO jantrik_app"
# Then apply the migrations (they grant the new roles what they need, e.g. schema USAGE):
pnpm db:deploy
```

**The API tests' own database** (`jantrik_api_test`, optional locally). CI sets
`DATABASE_URL_API_TEST` and `DATABASE_MIGRATION_URL_API_TEST`, because `pnpm test` runs the API
tests at the same time as the db package's, and on one database their transactions could wait on,
or deadlock with, each other's. Locally, with both unset, the API tests use `DATABASE_URL_TEST`
as before. To give them their own on an older volume, create it once, then set both variables
(`.env.example`); the API tests' global setup migrates it:

```bash
docker compose exec postgres psql -U postgres -c "CREATE DATABASE jantrik_api_test OWNER jantrik_owner"
docker compose exec postgres psql -U postgres -d jantrik_api_test \
  -c "ALTER SCHEMA public OWNER TO jantrik_owner" \
  -c "REVOKE ALL ON SCHEMA public FROM PUBLIC" \
  -c "GRANT USAGE ON SCHEMA public TO jantrik_app" \
  -c "REVOKE TEMPORARY ON DATABASE jantrik_api_test FROM PUBLIC"
```

## Global tables of the platform

`platform_admins`, `platform_admin_backup_codes`, `platform_sessions`, `platform_audit_logs`,
`tenant_exits` (an institute's exit, X2a: the institute is `institute_id`, not `tenant_id`, for the
same reason as `platform_audit_logs.target_tenant_id`) and `exit_document_codes` (a leaving
institute's verification hashes, kept after the purge; 6 Dec 2026, Documents below) are global (no
`tenant_id`, no RLS) and protected by grants:

- `jantrik_app` has none;
- `jantrik_platform` has what its functions need (the audit log is append-only);
- `jantrik_verify` reads `exit_document_codes` (its two columns) for `document_verify`, and nobody
  else has anything on it;
- the owner role (migrations, the `pnpm platform:admin` CLI, the purge of X2b) owns them.

The API uses them only through the `platform_*` definer functions. A platform request's
transaction sets `app.platform_session` (the session token's hash);
`app_current_platform_admin_id()` turns it into the admin or raises. See
[platform.md](platform.md).

### What the platform may change in an institute (step 8, part 2)

- **`tenant_subscriptions`** (tenant table, at most one row per institute): Jantrik's plan
  (pricing, the flat price and the monthly minimum in paisa, cycle, yearly discount, days to pay,
  trial end) and limits (student limit, SMS ceiling). `jantrik_app` may only SELECT its own row
  (admissions and the SMS cap read it); only the platform functions write it. Institutes created
  before part 2 have none: no plan, no limits. Its four per-module price columns (`core_paisa`,
  `attendance_paisa`, `fees_paisa`, `exams_paisa`) are unread since self-serve step 2b and are
  dropped in a later release.
- **`tenant_module_prices`** (self-serve step 2b, tenant table): the institute's price of each
  module (`unit_paisa` per active student a month, 0 to 100,000,000; one row per module, unique
  `(tenant_id, module_key)`). Forced RLS; `jantrik_app` may only SELECT its own rows;
  `jantrik_platform` SELECT, INSERT and UPDATE (the plan's functions); no DELETE for anyone.
- **The institute's package** (self-serve step 2c, SS-2c.4): its copy of a list package, made by
  the plan's functions only. The names and modules are on `tenant_subscriptions` (`package_id`,
  `package_name_bn`, `package_name_en`, `package_modules`: its one plan row, which it already
  reads under RLS and whose audit shows the whole row; CHECKs `tenant_subscriptions_package` and
  `tenant_subscriptions_package_pricing`, PACKAGE pricing needs a package). The bands are
  **`tenant_package_bands`** (tenant table: `up_to_students` 1 to 1,000,000 or NULL for the open
  band, `price_paisa` 0 to 100,000,000; unique `(tenant_id, up_to_students)` and one open band per
  institute). Forced RLS; `jantrik_app` may only SELECT its own rows; `jantrik_platform` SELECT,
  INSERT and DELETE (a new copy replaces the old one whole), never UPDATE; no DELETE for the app.
- **`tenants` and `tenant_modules`:** `jantrik_app` has no UPDATE or DELETE (provisioning still
  INSERTs), so an institute cannot un-suspend itself or switch a module on. Provisioning writes a
  `tenant_modules` row for every module, and the restrictive policy `provisioning_only` lets
  `jantrik_app` insert module rows only while its institute has none, so no module can be added
  later either. `jantrik_platform`
  may UPDATE only `tenants (status, suspended_from, suspended_at, updated_at)`.
  `tenants.suspended_from` keeps the status a suspension returns to.
  A `tenant_modules` row's `updated_at` changes only on a real switch, in `platform_set_module`.
  `module_trial_requests.module_off_since` relies on this (phase 2 item 1, P2-1.7), so any
  redefinition of that function must keep it.
- **Billing** (part 3): `platform_invoices`, `platform_invoice_lines` and `platform_payments`
  are tenant tables. A line's `module_key` is set exactly when its kind is `MODULE` (CHECK
  `platform_invoice_lines_module`, step 2b). `jantrik_app` may only SELECT its own rows (the owner's overdue notice);
  `jantrik_platform` inserts, and updates invoices only (status, paid amount, void). No DELETE for
  anyone: billing is history. One live invoice per institute and period is a partial unique index
  (`WHERE status <> 'VOID'`), so a voided month can be invoiced again. The owners' bKash claims
  (`platform_payment_claims`, self-serve step 5b) are a tenant table too: the app inserts its
  owner's claim, the platform decides it (→ "Paying by bKash, checked by hand").
- **`platform_settings`** (part 4): one global row (`CHECK (id = 1)`), Jantrik's SMS rate and,
  since step 2b, the monthly minimum of the list (`monthly_minimum_paisa`, which `jantrik_app`
  cannot read). `jantrik_app` may SELECT only `sms_cost_per_segment_paisa` (it copies the rate onto each SMS when
  sent: `sms_logs.cost_paisa`, `platform_sms_logs.cost_paisa`); only `platform_set_sms_cost`
  changes it. Read it without a `WHERE id = 1`: the app has no right to the `id` column. Since
  self-serve step 5b the app also reads `bkash_number`, Jantrik's bKash number (a mobile number,
  CHECK `platform_settings_bkash_number`; NULL until set; only `platform_set_bkash_number` changes
  it, audited `SETTINGS_BKASH_NUMBER`).
- **`platform_module_prices`** (step 2b): the list price of every module, one row per
  `module_key` (a platform table: no `tenant_id`, no RLS). Only `jantrik_platform` has rights
  (SELECT, INSERT, UPDATE); `PUBLIC` none. Read only by `platform_get_settings` and written only
  by `platform_set_module_prices`; no function reads it together with `tenant_module_prices`
  (tested), so a list change never reaches an institute. **A migration that adds a `module_key`
  inserts its row here too** (`unit_paisa` 0, as `20261228102206_module_prices` did for every key):
  `platform_set_module_prices` locks the rows it names and inserts a missing one unlocked, which
  is safe only because every key has its row. If the new module needs another, add the pair to
  `module_needs()` (a new migration redefines it) and to `MODULE_NEEDS`; a test pins the two.
- **`platform_packages`** and **`platform_package_bands`** (self-serve step 2c, SS-2c.1): the
  list's packages and their bands (platform tables: no `tenant_id`, no RLS; `PUBLIC` none). Only
  `jantrik_platform` has rights: SELECT, INSERT and UPDATE on packages (never DELETE: off sale
  hides one), SELECT, INSERT and DELETE on bands (replaced whole on an edit). A package's modules
  are a `module_key[]` (never CORE), so **a new `module_key` needs no package change**: no
  package includes it until an admin ticks it. Written only by the package functions; the plan's
  functions copy from them, and nothing else reads them with an institute's tables, so a list
  change never reaches an institute.
- **`onboarding_progress`** (part 5, tenant table, at most one row per institute): the new
  owner's setup wizard. Provisioning writes it for institutes the platform creates; `jantrik_app`
  may SELECT, INSERT and UPDATE its own row (no DELETE). `steps` is a jsonb object whose keys are
  the six step names and whose values are `'done'` or `'skipped'` (CHECK
  `onboarding_progress_steps`).
- **`jantrik_platform` reads institute tables by column** (counts, owner names and phones), never
  a student's, guardian's or SMS's content, but for what the institute wrote in a support ticket
  (phase 2 item 7b); see [platform.md](platform.md).
- Tests that suspend an institute or switch a module go through the platform API
  (`platformAdminCookie` in `apps/api/test/support/platform.ts`).

## Row-Level Security

Every tenant-owned table has the same policy (the `tenants` table uses `id` instead of `tenant_id`):

```sql
ALTER TABLE x ENABLE ROW LEVEL SECURITY;
ALTER TABLE x FORCE ROW LEVEL SECURITY;      -- applies to the table owner as well
CREATE POLICY tenant_isolation ON x
  USING      (tenant_id = (SELECT app_current_tenant_id()))   -- which rows you can see / update / delete
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));  -- which rows you can write
```

`app_current_tenant_id()` returns the institute of the **verified request context** (next
section):

- **No context set → NULL → no rows.** Forgetting to set the tenant shows nothing; it never shows
  everything. An empty setting (what a pooled connection reports after a `SET LOCAL`) is no
  context too.
- **Always call it wrapped, `(SELECT app_current_tenant_id())`** (and the same for
  `app_current_user_id()`), in policies, functions and raw SQL alike. It checks a signature, and
  PostgreSQL never inlines it: a bare call in a policy runs once for every row a scan looks at,
  the wrapped one once per statement (an InitPlan), and is still used as an index condition.
  `schema-safety.test.ts` fails on a bare call in any policy or function.
- **A policy must not query its own table** in a subquery (e.g. `EXISTS (SELECT … FROM x …)` in
  a policy on `x`): with the wrapped call in `x`'s own policy, PostgreSQL refuses it as
  "infinite recursion detected in policy" (42P17). Put such a check in a `STABLE` plpgsql function
  (invoker, so RLS still applies; plpgsql, so it is never inlined back), as
  `tenant_modules.provisioning_only` does with `app_tenant_has_modules()`.

### The request context (P1-J8)

Who a transaction runs for (institute, person) is one setting, `app.context`, **signed by the API
for that very transaction**. Before P1-J8 it was two plain settings, `app.tenant_id` and
`app.user_id`, which any SQL in the transaction could overwrite with `set_config`: an SQL
injection could become any person (write their password hash, insert a session for them) or
enter any institute. Those two settings mean nothing now.

- **The value:** `v2:<kind>:<tenant uuid or empty>:<user uuid or empty>:<kiosk login uuid or
empty>:<backend pid>:<transaction start in µs>:<HMAC-SHA256, hex>`, set with
  `set_config('app.context', $1, true)` by `withContext` only (next to last section). The pid and
  the start bind it to one transaction: a copied value is refused anywhere else.
- **The kind** (phase 2 item 9c, review of #185) says who the transaction is for, and names
  exactly its fields: `person` (a person, maybe an institute), `job` (an institute and no one:
  our own work) or `kiosk` (an institute and a kiosk login, no person: a paired tablet,
  [auth.md](auth.md) → Kiosk logins). `withContext` derives it (`contextKind`: a
  `kioskCredentialId` makes a kiosk context, which may name no person) and refuses a mixed one
  (TypeError). Before, a kiosk login's request was signed as the institute alone, as our jobs are,
  so every check that lets "no person" through as our own job let an internet-facing request
  through too. Those checks now ask for the job kind (below).
- **The accessors**, all called wrapped `(SELECT …)` (`schema-safety.test.ts`):
  `app_current_tenant_id()`, `app_current_user_id()`, `app_current_is_job()` (true for a job's
  context only, false for none) and `app_current_kiosk_credential_id()` (a kiosk context's login,
  NULL for any other).
- **"No person" passes as a job only.** The checks that skip a context without a person as our
  own job ask `app_current_is_job()`; a kiosk login's context (or none) fails closed with the
  check's own message: `app_student_import_creator`, `app_sms_broadcast_scheduler`,
  `app_sms_broadcast_target_scheduler`, `app_payment_signal_review_decider`,
  `payment_intents_resolution_guard`, `payroll_own_pay_check` (every payroll guard calls it),
  `payroll_runs_guard`, `payroll_settings_guard` (migration `20261223120000_kiosk_context_kind`).
  Checked and unchanged, as they already refuse it: `payroll_advances_guard` (an opening balance
  needs a person), `import_store_punches`, `retention_institutes`, `institute_exports_guard` (a
  download names its person, `institute_exports_downloads`). **A new check that lets our own
  jobs through without a person tests `(SELECT app_current_is_job())`, never only
  `app_current_user_id() IS NULL`.** Tests: next to each table, `kiosk-context.test.ts`.
- **What a check costs** (review round 2 of #185, `20261223210000_kiosk_context_reads`): each
  accessor call checks the signature again, about 55 µs, so a check that runs for every row asks
  as few questions as it can. Those above read the person first, as before 9c, and ask
  `app_current_is_job()` only when there is no person (a person's context is never a job's).
  Measured on the scratch database (medians of 7): 5,000 broadcast targets inserted by a person
  take 995 ms, as before 9c (1026 ms; 1266 ms in round 1); by a job 957 ms (680 ms before 9c; no
  job writes targets today). An accessor returning the whole context in one call was slower (a
  SQL function returning a record is not inlined, 1443 ms) and was dropped.
- **The key** (`app_context_key`, one row) is made by its migration from `pg_strong_random`; every
  database has its own, and the migration file holds no secret. Only the owner and `jantrik_auth`
  may read the table. `auth_context_key()` returns it to **`jantrik_login_app` only** (the
  password-login login no ordinary request uses): the API and the worker load it once at start-up
  through `LoginPrismaService` (in production they refuse to start without it; elsewhere they log
  an error and load it on the first institute transaction). The seed and the tests read the table
  as the owner. The device receiver never opens a context and never sees the key.
- **A changed key is noticed:** `app_context_key_id()` (runnable by `jantrik_app`) returns a
  one-way fingerprint of the key; `withContext` reads it in the round trip it already makes and
  loads the key again, once, when it differs (a database reset under a running API, as in
  Playwright's global setup, or a restore from another server). If it still differs, the
  transaction fails before its work runs.
- **The check:** `app_verified_context()` (definer, owner `jantrik_auth`, `PARALLEL RESTRICTED`)
  is the only reader of `app.context`. Unset or empty → no context. Otherwise the MAC must match
  (checked first, over the raw text, compared through sha256), and the pid and transaction start
  must be this transaction's; anything else raises **42501 "invalid request context"**, one message
  for every reason, as for a kind that does not name exactly its fields, or a `v1` value. The
  accessors return its fields.
  About 40 µs a check, once per statement and function call site.
- **What an injection can do now:** only what its own signed-in person could already do through
  RLS, in its own institute. Inside one's own institute RLS does not separate roles (P1-J10 in
  decisions-pending).
- **What an injection could leave on a pooled connection, and how each is handled.** The
  signed context binds a transaction; what outlives the injection's own request on its connection
  could otherwise run inside the next request's (someone else's) context:
  - **An open transaction** (SQL sent outside a transaction can carry several statements:
    `…; BEGIN; DECLARE c CURSOR WITH HOLD FOR …`). The next request's BEGIN would only warn, it
    would sign the attacker's transaction, and the cursor would be filled at its COMMIT with the
    victim's rows (reproduced by the review). **Handled twice:** the pool of every client
    `createPrismaClient` makes closes a connection released with a transaction open; and
    `withContext` refuses to sign a transaction that is not fresh (a transaction id already
    assigned, or a cursor declared in it before signing), which rolls it back, cursor and all.
    The app's own queries outside `withContext` run in transactions too.
    Tests: `leftover-transaction.test.ts`.
  - **Temporary objects** (a view named `tenants`: `pg_temp` is searched first for relations).
    **No runtime login may create them:** TEMPORARY is revoked from PUBLIC on every Jantrik
    database (the P1-J8 migration, `docker/postgres/init`, production's `database-setup.sql`;
    the owner keeps it). Every runtime login's start-up check reads TEMP, also through a role it can
    only SET ROLE to: production refuses, development warns. On a database the migrations have not
    reached yet, as the Postgres superuser: `REVOKE TEMPORARY ON DATABASE <name> FROM PUBLIC;`. The
    request path's own SQL is schema-qualified as well. `schema-safety.test.ts` checks that no
    runtime login has TEMP.
  - **Session settings** (`SET` without `LOCAL`): `app.context` (withContext sets its own
    value, transaction-local, for every transaction, an empty one when it has no context, so a
    stored value is never used), `default_transaction_isolation` (every transaction states READ
    COMMITTED itself, MD-31: only later statements outside a transaction follow a stored value;
    Querying → The isolation level), `search_path` (only the owner may create objects in `public`
    and nobody in `pg_temp`, so nothing can be shadowed), `statement_timeout`, `TimeZone`,
    `client_encoding`, `synchronous_commit`, `work_mem` and the like: later requests on that
    connection may fail, be slow or format dates in another zone. Denial of service and wrong
    output, no other person's data.
  - **Session advisory locks** (`pg_advisory_lock`): later requests that take a transaction lock
    on the same key (fees, SMS and devices lock keys derived from the institute) wait until their
    statement timeout. Denial of service.
  - **Other backends:** `pg_cancel_backend` / `pg_terminate_backend` on other `jantrik_app`
    connections (a role may signal its own backends). Denial of service.
  - **Stored role settings** (`ALTER ROLE jantrik_app [IN DATABASE …] SET …`, which a login may run
    for itself): every new connection takes them, even after restarts (a 1 ms statement timeout
    stops the API and the worker). Every runtime login's start-up check reads them: production
    refuses a login with settings it should not have (the receiver's `statement_timeout=5s` is
    expected), development warns. **Not preventable:** a login may also change its own password
    (PostgreSQL has no privilege to take that away); the services then fail to connect.
- **Identities a job signs come from rows the app cannot forge:** the import job signs as the
  import's creator, so `student_imports.created_by_id` is not updatable by `jantrik_app` and a
  request can only create an import as its signed person (trigger `student_imports_creator`).
  Accepting an invitation checks the invitation in the person's own context before signing the
  institute named in the URL.
- **Rotating the key** (no command yet), as the owner:
  `UPDATE app_context_key SET key = uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()), created_at = now() WHERE id = 1;`
  A trigger derives the HMAC pads from the key (they cannot drift from it). Running processes
  notice the new fingerprint on their next transaction and reload; only transactions already
  signed with the old key fail.
- **Row triggers check the context per row** where they call the context functions through a
  policy or a lookup (`exam_marks_score_within_full` once a row, `fee_payment_allocations_check`
  three times, `fee_dues_cancel_final` twice): about 40 µs a check, measured in the plan (P1-J8 →
  Performance).
- Tests: `account-takeover.test.ts` (the attacks), `request-context.test.ts` (the check, the
  privileges), `schema-safety.test.ts` (the wrapped calls, the pinned functions).

**Cross-tenant references.** Foreign-key checks ignore RLS. Without extra protection, tenant A
could store a reference to tenant B's student if it knew the UUID. So every tenant table has
`UNIQUE (tenant_id, id)`, and every reference to another tenant-owned table is a **composite
foreign key**: `(tenant_id, student_id) → students (tenant_id, id)`. This includes optional
references such as `sections.shift_id`. A row can only point at rows of its own tenant.

### Users, sessions and the auth functions

`app_current_user_id()` works like the tenant helper: the person of the verified request context.

- **`users`** (RLS enabled + forced):
  - **Visible:** yourself (`id = app_current_user_id()`), or anyone with a membership in the current tenant
    that is not `INVITED` or `DECLINED` (the `users_visible` view). An invited person stays hidden
    until they accept.
  - **Updatable:** your own row only. One person can belong to several tenants, so staff of
    tenant A must not edit them.
  - **Only some columns (sprint 1 P1-B):** `jantrik_app` may update `locale`, `color_scheme`,
    `name_bn`, `password_hash`, `password_changed_at` and `updated_at`, and nothing else. The
    login identifiers (`phone`, `email`) and the global `name` are out of the app's reach: no app
    code (or injection) can change the phone or email a person signs in with. The password hash
    is writable for "your own row" only, and since P1-J8 that row is the verified person's: an
    injection can no longer pose as someone else with `set_config` and write their
    `password_hash` or create a session for them (The request context, above). Tests that need
    another column set it through the owner role, as that user.
  - **`password_changed_at`:** when the person last set their password themselves (null: never,
    or only by the seed). Written only by `PasswordSettingsService`, with `password_hash`
    ([auth.md](auth.md) → Setting a password).
  - **`password_hash` is not readable by the app (P1-J).** `jantrik_app` has SELECT on every
    other column, granted column by column (a table-level SELECT would cover the hash again), and
    UPDATE on it (setting a password). Only the password login's own login (`jantrik_login_app`)
    may look a hash up, through `auth_find_user_for_password_login`.
    - **A new `users` column needs its own `GRANT SELECT (column) ON users TO jantrik_app`.**
      Without it the app cannot read the column, and whole-row reads (the refresh, `/me`) fail;
      `schema-safety.test.ts` fails first: it checks that `jantrik_app` may read every column but
      the hash.
    - `schema-safety.test.ts` also checks that no login but the owner may read the hash, pins by
      name every definer function a runtime login may run whose owner can read it, and refuses
      any function that returns the hash or a whole users row other than the password lookup.
    - Every Prisma client omits `passwordHash` (`createPrismaClient`, `CLIENT_OMIT` in
      `packages/db/src/client.ts`), so whole-row reads and updates never name the column. The
      package's `PrismaClient` type is that client's, so a read without `select` has no
      `passwordHash` and `new PrismaClient` from the package does not type-check. Two things are
      **not** stopped by TypeScript, only by the database: an explicit
      `select: { passwordHash: true }`, and the generated class, which the package's
      `export *` still exports at runtime.
    - A test that needs the hash reads it through the owner, in the user's context, with `select`
      or `omit: { passwordHash: false }`.
  - **No INSERT or DELETE for the app.** Create people with `findOrCreateUser(tx, phone, name)`,
    which needs a tenant context. It returns only the id, so a person from another tenant stays
    hidden until they get a membership here.
- **`sessions`, `refresh_tokens`:** visible to their own user only.
- **Lookups that must happen before any context exists** go through narrow `SECURITY DEFINER`
  functions:
  - Each is owned by `jantrik_auth`, pins `search_path = pg_catalog, public, pg_temp` (`pg_temp`
    last, so a temporary table cannot stand in for a real one), and is executable only by
    `jantrik_app`.
  - `auth_find_user_for_login(phone, email)`: the user's id, name and locale, no password data
    (P1-J)
  - `auth_find_user_for_password_login(phone, email)`: the same plus `password_hash`. **The one
    exception to "executable only by `jantrik_app`":** only `jantrik_login_app` may run it, and
    `jantrik_app` may not (P1-J, [auth.md](auth.md) → The API never reads a hash in a request)
  - `auth_my_password_is_set()`: whether the current (verified) person has a password
    (`GET /me/password`). Before P1-J8 an injection could ask it about anyone (P1-J2); no longer
  - `auth_list_my_memberships()`: uses the verified person, with no user parameter. It also returns
    `invited_at`, so the login flow can show pending invitations.
  - `auth_resolve_tenant(slug)`
  - `auth_find_refresh_token(hash)`
  - `app_find_or_create_user(phone, name, name_bn)`: `name_bn` is written only for a new person
  - `app_verified_context()` (P1-J8): the caller's own verified institute and person
  - `auth_context_key()` (P1-J8): the request context key, for `jantrik_login_app` only
- **Don't add more casually.** Each one is a deliberate hole in RLS.
- **Never accept a tenant (or user) id as a parameter.** Scope only by `app_current_tenant_id()`
  / `app_current_user_id()`, so a missing context returns nothing. The only exceptions are the
  three pre-context login lookups and the `platform_*` functions (`docs/platform.md`): those
  belong to `jantrik_platform`, need a live platform session instead (the system functions,
  `platform_system_*`, need none and take nothing from their caller), and may take an institute
  id. The `ingest_*` functions (step 11) have no context either: they take a device's serial
  number, never a tenant or device id, and scope every query by the device it names.
  `import_store_punches` (device log import) takes a device id, but only inside the signed
  context: it finds the device by that id within `app_current_tenant_id()` (the uuid-argument
  exception list names it). So do the card kiosk's `kiosk_store_punches` and `kiosk_seen`
  (phase 2 item 9a; `KIOSK_UUID_ARGS`; a kiosk login's id comes from the signed context, 9c).
  `test/schema-safety.test.ts` fails on any other definer function that takes a tenant/uuid
  argument or isn't scoped by context.
- **Every definer function** pins exactly `search_path = pg_catalog, public, pg_temp`, and PUBLIC
  may not run it (`schema-safety.test.ts` checks every one).
- **Platform functions** (owned by `jantrik_platform`): EXECUTE for `jantrik_platform_app` only,
  never `jantrik_app`. Don't copy the `GRANT … TO jantrik_app` of an auth function;
  `schema-safety.test.ts` checks this by owner, so a new function is covered too. A system
  function (`platform_system_*`, self-serve step 3) needs no session: it joins `SYSTEM_PLATFORM`
  in `schema-safety.test.ts` with its parameters ([platform.md](platform.md) → Database access).
  An invoker helper the platform functions share (`generate_invoices`, `package_snapshot`,
  `module_needs()`) is owned by the migration's role, pins `search_path`, and only
  `jantrik_platform` may run it; its name does not start with `platform_`. The one exception to
  "`jantrik_platform_app` only" is `trial_module_platform_audit` (self-serve step 4b): EXECUTE for
  `jantrik_auth` alone, so the trial switch (`trial_set_module`, its only caller, pinned) writes
  the platform's audit row without any right on `platform_audit_logs`. `schema-safety.test.ts`
  names it by its exact signature.
- **Ingest functions** (owned by `jantrik_ingest`): EXECUTE for `jantrik_ingest_app` only, the
  same way. Their helpers (`ingest_uuid7`, `ingest_find_device`, `ingest_find_device_at`) are owned
  by `jantrik_ingest` too, pinned, and nobody else may run them. `schema-safety.test.ts` checks by
  name and by owner. The exceptions are `import_store_punches` (the device log import's write
  path) and `kiosk_store_punches` and `kiosk_seen` (the card kiosk's, phase 2 item 9a): owned by
  `jantrik_ingest`, EXECUTE for `jantrik_app` only, not `jantrik_ingest_app`, scoped by the
  signed context (`APP_INGEST_ENTRY_POINTS` in the test).
- **No login role may CREATE in `public`** (`schema-safety.test.ts`). The definer bodies use
  unqualified `pg_catalog` operators (enum `=`, `text[] || text`, …), and a more specific operator
  created in `public` would win over them.
- **Privileges on a definer function:** REVOKE/GRANT _before_ `ALTER FUNCTION … OWNER TO`, or
  `SET ROLE <owner>` first. Only a function's owner can change its privileges. A REVOKE run by
  anyone else is a silent no-op, which left PUBLIC with EXECUTE until migration
  `fix_definer_function_privileges`. Tests check the _effective_ ACL with
  `acldefault()`, because a NULL `proacl` means "default", and the default grants PUBLIC.

### Student imports

- `student_imports` keeps an import as history (no DELETE grant). `rows` (the raw cells: phones,
  birth registration numbers) is set to NULL when the import ends, fails or passes retention
  (7 days unfinished, 1 day stuck); `results` (one entry per row) stays.
- `duplicate_overrides` (`integer[]`, at most 5000): the "possible duplicate" rows the admin chose
  to import anyway (decision #22). It is not part of `results`, because re-checking rewrites those.
- Retention runs daily per institute (`expire-imports` job, institutes taken from the Redis set
  `imports:raw-tenants`, no cross-tenant query) and lazily on upload and listing (decision #23).

### Memberships and staff invitations

- `membership_status`: `ACTIVE`, `DISABLED`, `INVITED`, `DECLINED`.
- Adding staff creates `INVITED` rows with `invited_at`. They give no access: roles, switching
  tenant and the roles cache only count `ACTIVE`. The person accepts (`ACTIVE`) or declines
  (`DECLINED`) after logging in. After 14 days (`INVITATION_DAYS`) an unanswered invitation is
  treated as expired; nothing is stored for that, it is computed from `invited_at`.
- **`staff_profiles`** (tenant table, one row per staff member): the name and phone the
  institute typed. `POST /staff`, the demo seed and the test helper `addMember` create one, and
  `TenantAccessService.setMemberRoles` refuses staff roles for someone without one. Staff lists,
  section teachers and "updated by" labels read **only** this (`staffNames`, `staffRef`), never
  `users`: staff added before profiles existed (no backfill) are shown unnamed ("—"). No DELETE
  grant.
- **Global names stay private (decision #5).** `users.name`, `name_bn` and `email` are read only
  by the self endpoints (`/auth/me`, login, refresh: the signed-in person's own account).
  Guardians are shown by their `guardians` row, students by `students`, staff by
  `staff_profiles`. `src/common/global-names.spec.ts` fails the build if other code reads them;
  `test/no-global-names.e2e-spec.ts` checks the raw responses.

### Appearance: themes and light/dark

How an institute looks, and each person's light/dark choice (docs/design.md → Themes):

- **`institute_types.default_theme`** (`theme_preset`: `SCHOOL`, `MADRASA`, `COACHING`,
  `ENGLISH_MEDIUM`, default `SCHOOL`): the look an institute of that type starts with. Set as data
  in `templates.ts`, so a new type picks its own (NCTB Bangla Version → School, NCTB English
  Version → English medium, Coaching → Coaching).
- **`appearance_settings`** (tenant table, at most one row per tenant): the owner's choice.
  - `preset` NULL means the type's default; `accent` (`char(7)`, `#rrggbb` lowercase by CHECK)
    NULL means the preset's own colour.
  - Created on the owner's first save (`PUT /settings/appearance`), like `student_settings`:
    no row means "all defaults", so there is no backfill.
  - Grants SELECT, INSERT, UPDATE (no DELETE: "reset" writes NULLs). Changes are audited
    (`audit_logs`, entity `appearance_settings`), which records who made them.
- **`users.color_scheme`** (`color_scheme`: `LIGHT`, `DARK`, `SYSTEM`, default `SYSTEM`): the
  person's own choice, kept on the account so their other devices follow. Written by
  `PATCH /me/preferences` (the user's own row, like `locale`); returned in the session's user.
  Nobody is put in dark by default.
- Migration `20261021070455_appearance_themes` is **empty** on purpose: it was created by mistake
  and is already applied to developer databases. Keep it; deleting it makes those databases report
  drift.
- `test/appearance-rls.test.ts` checks tenant isolation, the missing DELETE grant, the accent
  CHECK, the type defaults and the `SYSTEM` default.

### Student search (`search_student_ids`)

**The problem.** ILIKE's operator (`texticlike`) is not LEAKPROOF. Under RLS, Postgres evaluates
non-leakproof predicates only after the row-security qual, so it **cannot use an index for ILIKE
on an RLS table**. A trigram GIN index would be ignored: search degrades to scanning all of the
tenant's rows.

**The fix.** Search runs in `search_student_ids(term, phone, limit)`:

- It is SECURITY DEFINER, owned by `jantrik_search`, and executable only by `jantrik_app`.
- It filters by `(SELECT app_current_tenant_id())` **explicitly**, escapes LIKE wildcards, skips
  soft-deleted students, and returns **ids only**.
- The API then loads those students through normal RLS (`searchStudentIds(tx, …)` in
  `@jantrik/db`).

**Indexes.** The trigram indexes (`pg_trgm`) are on students.name_bn, students.name_en,
students.student_code and guardians.phone.

**Tests.** `test/search-indexes.test.ts` proves:

- the indexes are usable by the function's role
- they are unusable under tenant RLS
- results never cross tenants

### Fees (step 9)

Rules: [fees.md](fees.md). Fifteen tenant tables, all with forced RLS and composite keys:

- **Setup:** `fee_settings` (at most 1 per tenant), `fee_heads`, `fee_terms`, `fee_amounts`,
  `fee_concessions`, `fee_sibling_groups`, `fee_sibling_members`, `fee_mobile_accounts`.
  Amounts and unused terms may be deleted; heads, concessions, families, members, settings and
  numbers are kept (no DELETE). Concessions can only be ended and members only removed
  (column-level UPDATE); a number is never edited, only (de)activated.
- **Money:** `fee_dues`, `fee_fine_waivers`, `fee_receipt_counters`, `fee_payments`,
  `fee_payment_allocations`, `fee_mobile_submissions`, `fee_mobile_submission_dues`. No DELETE
  for any of them.
  - `fee_dues`: column-level UPDATE (who, head, year, period and due date never change); CHECKs
    keep the cached totals honest (never more principal paid than the due is worth; cleared only
    when fully paid). A trigger: dues are created OPEN, a cancelled due never changes, and a due
    with a live payment on it cannot be cancelled.
  - `fee_payments`: UPDATE only on the void columns, and a trigger allows only ACTIVE to VOID,
    once; payments are created ACTIVE. A TrxID is unique per tenant and method among live
    payments (partial unique index).
  - `fee_payment_allocations`: a deferred constraint trigger checks at commit that an allocation
    goes to a live payment and an open due, and that a payment's allocations never exceed it. It
    locks the payment (FOR UPDATE) and the due (FOR SHARE).
  - Payment, due, waiver, allocation and submission rows carry `student_id` in their composite
    keys, so money for one student can never land on another's due; a due's concession must be
    its own student's, head's and year's, and its term its year's.
- **Every fee foreign key is `ON UPDATE RESTRICT`:** with CASCADE, changing a parent's key (a
  term's year) would rewrite fee rows behind their column-level grants.
- The trigger functions are plain (SECURITY INVOKER) with a pinned `search_path`;
  `schema-safety.test.ts` checks only definer functions.
- A CHECK whose expression is NULL passes: every fee CHECK tests nullable columns with
  `IS [NOT] NULL` first (migration `20261027000100_fees_setup_null_safe_checks` fixed the first
  ones).
- A partial index predicate must be declared as Postgres stores it (`= ANY (ARRAY[...])` for an
  IN list), or `migrate dev` keeps finding drift.
- Tests: `packages/db/test/fees-*-rls.test.ts`.

### Exams (step 10)

Rules: [exams.md](exams.md). Fourteen tenant tables (forced RLS, composite keys, every foreign key
`ON UPDATE RESTRICT`) and two global template tables:

- **Grading rules as data:** `grading_schemes` and `grading_scheme_templates` gained `gpa_max`,
  `optional_bonus_above`, `gpa_decimals`, `gpa_rounding` (`TRUNCATE` | `ROUND_HALF_UP`) and
  `compulsory_fail_zero`, with DDL defaults (no backfill under forced RLS). The fail band is the
  band with grade point 0 (no flag column).
- **Subjects:** `subjects.pass_rule` (`PER_COMPONENT` | `COMBINED`); `subject_components` (key,
  kind, full and pass marks) and `subject_pass_groups` (one combined pass mark per kind), both
  cascading from the subject. Global `template_subject_components` and
  `template_subject_pass_groups` (GRANT SELECT) carry the NCTB defaults; `provisionTenant()` copies
  them with `template_subjects.pass_rule`.
- **Setup:** `section_subject_teachers` (section × subject × user; the section and the subject are
  joined by `(id, class_level_id)`, so the subject must belong to the section's class),
  `student_subject_choices` (per enrolment year; a partial unique index allows one `OPTIONAL`),
  `exam_rooms` (rows × cols ≤ 500). Choices and subject teachers RESTRICT a subject's or section's
  deletion (the setup screens count them as "in use").
- **Structure:** `exams`, `exam_classes`, `exam_subjects` (copied pass rule and elective flag),
  `exam_subject_components`, `exam_subject_pass_groups`, `exam_candidates` (the per-exam roster:
  section, group and roll snapshotted; status `ENROLLED` | `WITHDRAWN`; room and seat both set or
  both NULL, a partial unique index per room and seat; remarks with who and when). Candidates have
  no DELETE grant and column-level UPDATE.
- **Marks:** `exam_mark_sheets` (exam subject × section; version, last submission id, states with
  CHECKs that who/when are set) and `exam_marks` (integer hundredths `score_h`, `absent`; CHECK
  `absent → score_h IS NULL`).
  - **No DELETE on `exam_marks`**, and UPDATE only on `score_h`, `absent`, `updated_by_id`,
    `updated_at`: the marks history lives in the audit log.
  - A component is joined by `(id, exam_subject_id)` and a student by the candidate
    `(exam_id, student_id)`, so a mark can only belong to its own exam subject and roster.
  - Triggers (invoker, pinned `search_path`): `exam_marks_score_within_full` refuses a score above
    the part's full marks; `exam_components_full_covers_marks` refuses lowering a part's full marks
    under a saved mark. A part the caller cannot see (RLS) is skipped, so a cross-tenant write gets
    the RLS error, not the trigger's.
- **Results:** `exam_results`, the snapshot of one published version per exam class and student
  (totals in hundredths, GPA, letter, failed subjects, class and section places — NULL means
  unranked — attendance, remarks, the per-subject detail as jsonb). Rebuilt on every publish
  (S I U D; each publish is audited). `exam_classes` holds `published_version`, `published_at/by`,
  `grading_snapshot` and `subject_stats`.
- `sms_purpose` gained `EXAM_RESULT` in its own migration (a new enum value cannot be used in the
  transaction that adds it).
- Tests: `packages/db/test/exams-*-rls.test.ts`; the table list in `schema-safety.test.ts`.

### Madrasa pack 1a (docs/madrasa.md)

No new table, so no new RLS; three migrations change existing ones (band `202611291000xx`):

- `20261129100000_madrasa_arabic_names`: `name_ar` (nullable) on `class_levels`, `subjects`,
  `template_class_levels` and `template_subjects`. CHECKs: NULL, or 1–120 characters with at least
  one Arabic letter from named ranges (the letters of the Arabic blocks and presentation forms,
  the same ranges as `ARABIC_LETTER` behind the API's `nameArSchema` in
  `packages/shared/src/setup.ts`; digits, punctuation, tatweel and the Arabic letter mark are not
  letters), and no control (Cc), format (Cf: the bidi marks and controls, zero-width spaces and
  joiners, the soft hyphen, the byte order mark) or line or paragraph separator (Zl, Zp)
  character. PostgreSQL regexes have no Unicode classes, so the CHECK lists those characters'
  code points in the BMP; the API also refuses Cf outside it. Table grants cover the column;
  `jantrik_admission`'s column grants on `class_levels` do not (the schema-safety snapshot is
  unchanged).
- `20261129100100_exam_result_mode_division`: `exam_result_mode` + `DIVISION`, alone.
- `20261129100200_division_grading`: `name_bn`, `name_en`, `name_ar` (nullable, 1–40 characters)
  on `grade_bands` and `grade_band_templates`. `name_ar` follows the rule above (an Arabic letter;
  no Cc, Cf, Zl or Zp). `name_bn` and `name_en` refuse the controls (C0, DEL, C1), the bidi marks
  and controls (U+061C, U+200E, U+200F, U+202A–202E, U+2066–2069), the line and paragraph
  separators (U+2028, U+2029) and the byte order mark (U+FEFF), but keep the zero-width joiners
  Bangla needs (U+200C, U+200D). `default_result_mode` (nullable `exam_result_mode`, CHECK GPA or
  DIVISION) on `grading_schemes` and `grading_scheme_templates`. Existing rows stay NULL; no
  backfill.
- `provisionTenant()` copies the new columns. Tests: `packages/db/test/madrasa-qawmi.test.ts` (the
  QAWMI template, the CHECKs as the app role and the owner), `institute-type-scan.test.ts`.

### Madrasa pack 1b: the Hifz tracker (docs/hifz.md)

Three migrations (band `202611291100xx`):

- `20261129110000_module_key_hifz`: `module_key` + `HIFZ`, alone. No backfill: a missing row is
  "off", and `platform_set_module` upserts it.
- `20261129110100_hifz`: `class_levels.tracks_hifz` and `template_class_levels.tracks_hifz`
  (boolean, default false; the QAWMI template's HIFZ class is true; provisioning copies it; table
  grants cover the column, `jantrik_admission`'s column grants on `class_levels` do not). Enums
  `hifz_lesson_kind`, `hifz_quality`, `hifz_para_state` (NOT_STARTED, IN_PROGRESS, MEMORIZED),
  `hifz_lesson_status`. Two tenant tables, both forced RLS with the wrapped `tenant_isolation`
  policy, composite `ON UPDATE RESTRICT` keys and indexes leading with `tenant_id`, **no DELETE**:
  - **`hifz_lessons`:** student, section, `lesson_date`, kind, `para_from`/`page_from`,
    `para_to`/`page_to`, lines, quality, mistakes, stumbles, note, `completes_para`, `heard_by_id`,
    `version`, `last_submission_id`, `status` and the void fields. **One ACTIVE lesson per student,
    day and kind** (partial unique `hifz_lessons_one_active`). Grants SELECT, INSERT and UPDATE of
    the lesson's fields, version, submission, status and void fields only: its student, section,
    day and kind never change. CHECKs: paras 1–30, pages 1–30, the span in order (`(para,
coalesce(page, 0)) <= (para, coalesce(page, 99))`), lines 1–600, counts 0–99, a note of 1–300
    characters, a sabaq of at most two paras with both pages, `completes_para` only on a sabaq,
    version ≥ 1, and the void fields set exactly when VOID (a reason of 3–300 characters).
  - **`hifz_para_status`:** one row per student and para (unique): the shown `state` and
    `memorized_on` (set exactly when MEMORIZED), `weak` (the hand mark), the state set by hand
    (`hand_state`, NULL when never; `hand_memorized_on` exactly when it is MEMORIZED), and
    `completed_by_lesson_id` (the completing sabaq when the shown MEMORIZED comes from the
    lessons; only on a MEMORIZED row, never beside a hand MEMORIZED), `updated_by_id`. The sabaq's
    key is `(tenant_id, student_id, completed_by_lesson_id)` against `hifz_lessons (tenant_id,
student_id, id)`, so a para names only its own student's sabaq. Grants SELECT, INSERT and
    UPDATE of the state columns only. The API locks lessons `FOR NO KEY UPDATE` (the key check
    takes `FOR KEY SHARE`).
- `20261129110200_platform_module_hifz`: `platform_set_module` (CREATE OR REPLACE as
  `jantrik_platform`, same signature and grants) accepts HIFZ. The billing SQL is unchanged, so
  HIFZ is never invoiced (MP-14; backlog.md).
- Tests: `packages/db/test/hifz-rls.test.ts` (two institutes, every grant, no DELETE, the live
  lesson index, the composite keys, the CHECKs), the table list in `schema-safety.test.ts`, the
  HIFZ switch on an institute without a row (`platform-institutes.test.ts`) and an invoice without
  a HIFZ line (`platform-billing.test.ts`).

### Devices (step 11)

Rules: [devices.md](devices.md). ZKTeco attendance devices. Five tenant tables (forced RLS,
composite keys, every foreign key `ON UPDATE RESTRICT`), migration `20261029000000_devices`:

- **`attendance_devices`:** serial number (`^[A-Z0-9]{6,32}$`; NULL for a device without ADMS,
  whose log file is imported instead: the receiver, which finds devices by serial number, can
  never reach it; migration `20261212000000_device_log_imports`), name, gate, direction
  (`IN` | `OUT` | `BOTH`), `is_active`, and columns only the receiver writes (last seen, last IP,
  firmware, ATTLOG stamp, clock offset and samples, the last flood). A serial number is active in
  one institute at most: a partial unique index on `serial_no WHERE is_active` across all
  institutes (inactive copies are allowed), and a plain index on `serial_no` for the receiver's
  refusals of unknown and inactive serials (migration `20261113000000_devices_hardening`).
  `jantrik_app` may add devices and UPDATE only name, gate, direction, `is_active` and
  `serial_no`; no DELETE (a device is deactivated, its punches stay). `kind` (enum `device_kind`:
  `TERMINAL`, the default, or `KIOSK`, the card kiosk; migration
  `20261221073803_kiosk_punch_store`) is set at INSERT only (not in that UPDATE grant), and a
  kiosk has no serial number (CHECK `attendance_devices_kiosk_no_serial`).
- **`device_people`:** a person's device ID (`^[1-9][0-9]{2,8}$`), for a student
  (composite → students) or a staff member (composite → `staff_profiles (tenant_id, user_id)`, so
  only this institute's staff), exactly one of the two. **One unique index on
  `(tenant_id, device_user_id)` covers students and staff together**, so the database, not the UI,
  keeps an ID to one person; partial uniques keep one ID per student and per staff member. The
  app may insert, change and delete mappings.
- **`device_commands`:** commands queued for one device (`seq`, from one sequence for all
  institutes, is the id on the wire). `payload` is printable ASCII and tabs only (CHECK), so a name
  can never add a line, i.e. a second command. The app inserts, cancels (UPDATE on `status`
  only) and deletes (the retention job: FAILED, CANCELLED and superseded DONE rows after 90 days;
  each ID's latest DONE per device and waiting rows are kept, see
  [attendance.md](attendance.md) → Retention).
- **`device_punches`:** raw punches, **immutable**. `jantrik_app` has no INSERT (only the receiver
  stores punches) and may UPDATE only the processing and review columns (`processed_at`,
  `outcome`, `review`, `reviewed_by_id`, `reviewed_at`). Its DELETE is limited by the restrictive
  policy `retention_only` to punches whose `local_date` is more than 30 days before the
  database's `current_date`, so no bug can delete recent punches (the `expire-punches` job deletes
  by the institute's `punch_retention_days`, at least 30). `flags` is a subset of `PUNCH_FLAGS`
  (CHECK); the unique `(tenant_id, device_id, device_user_id, device_time)` is the dedupe.
  `review` and `reviewed_at` are set together, and `reviewed_by_id` only with a review (CHECKs).
- **`device_source_ips`:** the addresses a device calls from; the app may only trust one or
  revoke its trust (UPDATE on `trusted_at`, `trusted_by_id`). `trusted_by_id` NULL with
  `trusted_at` set means trusted automatically (the first address, below).
- **`attendance_settings`** gained the device and staff columns (auto mark, grace, cutoff, office
  hours, device hours, per-minute cap, staff ID start, punch retention), NOT NULL with DDL
  defaults and range CHECKs (no backfill).
- **The receiver's roles.** `jantrik_ingest` (owner of the `ingest_*` functions) has no tenant
  context and sees rows only through its own `TO jantrik_ingest` policies, by column:
  `tenants (id, status, timezone)`, `tenant_modules (tenant_id, module_key, enabled)`,
  `attendance_settings` (the device hours and the cap), all of `attendance_devices` and UPDATE on
  the receiver's columns, INSERT on punches and SELECT on the columns the dedupe and the
  per-minute cap need, the commands' delivery columns, the source addresses' counters, and DELETE
  on untrusted source addresses only (policy `ingest_delete`, to make room for new ones, and its
  RESTRICTIVE twin `ingest_delete_untrusted_only`, so no other policy, such as
  `tenant_isolation` inside a tenant context, can widen it).
  `jantrik_ingest_app` has schema USAGE and EXECUTE on the four functions (six with the
  Hikvision pair, below), nothing else.
- **The `ingest_*` family** (migrations `20261029000100_devices_ingest_functions`,
  `20261029000200_devices_ingest_trust` and `20261029000300_devices_ingest_trust_hardening`).
  Those policies see every institute, so each function takes the device's serial number (never a
  tenant or device id), resolves it again itself and scopes every query by that device's
  `(tenant_id, id)`. Times come from the caller (`p_now`, the receiver's clock), never `now()`.
  A serial is refused as `UNKNOWN` (no such device, or not `^[A-Z0-9]{6,32}$` once upper-cased),
  `INACTIVE` (only deactivated copies), `INSTITUTE_INACTIVE` (not ACTIVE or TRIAL) or
  `MODULE_OFF` (ATTENDANCE missing or off); a refused serial gets nothing and writes nothing. The
  resolution locks the device row it finds (`FOR NO KEY UPDATE` in the lookup itself, so the
  serial and `is_active` are checked again on the locked row, and the institute checks come
  after): until the call ends the device cannot be deactivated, nor its serial number given to
  another device, and one device's calls run one at a time. Helpers: `ingest_find_device` (that
  resolution), `ingest_find_device_at` (the same, plus the caller's address, below) and
  `ingest_uuid7`, which makes UUIDv7 ids like Prisma's `uuid(7)` from `p_now` (no table has an id
  default, and the live feed orders and pages by id).
- **Source addresses and trust.** Every resolve and upload records the address it came from,
  against the device it locked (`ingest_find_device_at`). A new address is trusted automatically
  only on the device's first contact (never seen before), within 24 hours of its registration
  (`created_at`; registering a serial number again makes a new row and a new window), while it
  has no trusted address; any other is recorded untrusted (`NEW_IP`, an alert) until an admin
  trusts it (the app's UPDATE on `trusted_at`). A device keeps at most 50 untrusted
  addresses: a new one evicts the least recently seen untrusted ones, so rotating
  addresses cannot keep the school's real new one from being recorded and trusted; trusted
  addresses are never deleted. Commands go only to an address the calling device itself trusts,
  and only such an address may answer them, so knowing a serial number is not enough to take or
  complete a device's commands. Punches from an untrusted address are still stored, with
  `NEW_IP`.
- **`ingest_resolve(sn, ip, now, firmware, user_count, push_version)`:** always one row:
  `accepted` and the refusal code, or the device (id, institute, zone, direction, ATTLOG stamp,
  clock offset and samples, `registered_on` = its creation date in the institute's zone), the
  institute's device hours and per-minute cap (05:00, 20:00, 60 without a settings row),
  `previous_seen_at` and `ip_trusted` (false without an address). It then records `last_seen_at`,
  `last_ip` and the address, and the firmware, user count and push version only when given.
- **`ingest_store_punches(sn, ip, now, rows, stamp, clock_samples, clock_offset)`:** stores one
  upload (`rows`: at most 10000, as the receiver computed them with the shared rules; the CHECKs
  validate them) and returns `tenant_id, inserted, duplicates, held, dropped`, or no row when
  refused. A punch already stored is a duplicate: counted, not stored
  again, not counted against the cap twice. Punches from an untrusted address get `NEW_IP` and
  `source_ip`; the address's `punch_count` counts the stored punches. Per-minute cap N: with c the
  device's punches already stored in that minute (the upload's earlier rows included), c ≥ 5N
  drops the row and N ≤ c < 5N stores it with `BURST` (held). Every row's fate is decided in one
  statement (one range scan of the device's punches, window functions for the upload's order),
  not per row: with per-row queries one 10 000-row upload took minutes in the receiver's tests,
  and a bad plan costs a scan per row. It then writes the stamp (when it is 1–32 letters or digits and not `0`), the
  clock samples and offset, `last_punch_at`, and `last_flood_at`/`last_flood_dropped` when
  something was dropped.
- **`ingest_take_commands(sn, ip, now, max)`:** nothing unless `ip` is an address the device
  trusts. Then the device's next commands in `seq` order, at most `least(max, 50)`: PENDING ones
  and SENT ones unanswered for 5 minutes with fewer than 5 attempts (`FOR UPDATE SKIP LOCKED`);
  they become SENT with one more attempt. A command sent 5 times and unanswered for 5 minutes
  becomes FAILED first.
- **`ingest_command_results(sn, ip, now, results)`:** 0 unless `ip` is an address the device
  trusts. The device's answers (at most 200 `{id: seq, return_code}`): only this device's SENT or
  PENDING commands change, code 0 is DONE, anything else FAILED, with the code and `done_at`.
  Returns how many changed, so another device's `seq` changes nothing.
- `sms_purpose` gained `ATTENDANCE_ENTRY` and `ATTENDANCE_EXIT` in their own migration
  (`20261029010100_attendance_sms_purposes`).
- **Device log import** (12 Dec 2026, [devices.md](devices.md) → Importing a log file; migrations
  `20261212000000_device_log_imports` and `20261212000100_device_log_import_function`):
  - **`device_log_imports`** (tenant table, forced RLS): one row per stored file: device
    (composite), who (`created_by_id`), when, file name (1–200 characters, no control
    characters) and SHA-256, the rows, stored, already there (`duplicates`) and skipped
    (`rows_total = stored + duplicates + skipped`), and the first and last day stored (both NULL
    when nothing was). `jantrik_app` may only SELECT it; `jantrik_ingest` may only INSERT.
  - **`device_punches.import_id`** (composite → `device_log_imports`): the batch that stored the
    punch; NULL for a received one. Not in the app's column UPDATE grant, so it never changes.
  - **`import_store_punches(device_id, file_name, file_sha256, now, rows, rows_total, skipped)`**
    → `import_id, stored, duplicates`: `SECURITY DEFINER`, owned by `jantrik_ingest`, pinned,
    EXECUTE for `jantrik_app` only. The institute and the user only from the signed context
    (`IMPORT_NO_CONTEXT` without both); the device an active one of that institute, locked
    (`IMPORT_DEVICE_NOT_FOUND`); "now" not more than a minute ahead of `now()` (`IMPORT_BAD_NOW`);
    at most 30 000 rows, each checked again (ID format, the window of the last 30 days with today
    and now + 5 minutes, direction, only `OUTSIDE_HOURS`, no repeat; `IMPORT_BAD_ROW`) and the
    counts adding up (`IMPORT_BAD_COUNTS`). It writes the batch row and the punches with
    `ON CONFLICT DO NOTHING` on the dedupe key, counting under the device's lock (which the
    receiver takes too); `IMPORT_CHANGED` (40001, undoing all) is only a defensive guard for a
    count that does not add up.
    So `jantrik_app` still has no INSERT on `device_punches`. Since 9a (below) it refuses a
    KIOSK device as not found; redefined as its owner (`SET ROLE jantrik_ingest`, then
    `CREATE OR REPLACE`), so its signature, owner, grants and `search_path` are unchanged.
- **Card-punch kiosk, 9a** (phase 2 item 9, Tier C, [devices.md](devices.md) → Kiosk punches;
  migration `20261221073803_kiosk_punch_store`). Both functions `SECURITY DEFINER`, owned by
  `jantrik_ingest`, pinned, EXECUTE for `jantrik_app` only; the institute and the person only
  from the signed context (42501 `KIOSK_NO_CONTEXT` without both); the device an active `KIOSK`
  device of that institute (P0002 `KIOSK_DEVICE_NOT_FOUND` for anything else, another
  institute's included); "now" (the API's clock) given, finite and not more than a minute ahead
  of `now()` (22023 `KIOSK_BAD_NOW`). The institute's status and its ATTENDANCE module are the
  request's checks, as for the import. No new grant or policy: they use the receiver's.
  - **`kiosk_store_punches(device_id, now, rows)`** → per row, in order, `u, t, stored, flags`.
    Locks the kiosk (`FOR NO KEY UPDATE`, as the receiver and the import lock a device). At most
    50 rows (22023 `KIOSK_TOO_MANY_ROWS`; not an array: 22023 `KIOSK_BAD_ROWS`), each an object
    `{u, t, d}` of three strings, checked before any cast; any row that is not, or without a
    device ID in the `device_people` format, a time written exactly `YYYY-MM-DD hh:mm:ss` (no
    zone, no fraction) that is a real date within now − 12 hours to now + 1 minute (in the
    institute's zone), or a direction of IN or OUT, refuses the call and writes nothing (22023
    `KIOSK_BAD_ROW`). That the ID is held in `device_people` will be the API's check (9b-2):
    `jantrik_ingest` has no grant on that table (`devices-rls.test.ts`). Stores verify type 4,
    state 0 or 1, `received_at` = now, `import_id` NULL (live), `OUTSIDE_HOURS` from the device
    hours (05:00–20:00 without a settings row) and the per-minute cap (`BURST`, dropped from 5 ×
    the cap) decided in one statement as `ingest_store_punches` does, `ON CONFLICT DO NOTHING` on
    the dedupe key; then the kiosk's `last_seen_at`, `last_punch_at` and, after a drop,
    `last_flood_at`/`last_flood_dropped`. `stored` is true for the rows this call stored;
    `flags` is the stored punch's (this call's or an earlier one's), NULL for a dropped row.
  - **`kiosk_seen(device_id, now)`**: the kiosk page's heartbeat; sets `last_seen_at` only.
- **Kiosk logins, 9c** (phase 2 item 9, Tier C, [devices.md](devices.md) → Kiosk login,
  [auth.md](auth.md) → Kiosk logins; migration `20261222213030_kiosk_credentials`).
  - **`kiosk_credentials`**: a tablet's login of a kiosk (`(tenant_id, device_id)` →
    `attendance_devices`): `token_hash` (the SHA-256 of its token, `^[0-9a-f]{64}$`, unique), a
    `name` (one plain line of 1 to 60, no control or direction marks), `created_by_id`,
    `last_used_at`, `last_ip` (inet), and `revoked_at` with `revoked_by_id` (a revoker only with a
    revocation, `kiosk_credentials_revoked`; a revocation may name no one). Forced RLS with the wrapped `tenant_isolation` policy, `UNIQUE
(tenant_id, id)`, every key `ON DELETE RESTRICT ON UPDATE RESTRICT`. Grants: `jantrik_app`
    `SELECT, INSERT` and `UPDATE (last_used_at, last_ip, revoked_at, revoked_by_id,
updated_at)` only, **no DELETE** (a revoked login keeps its row); `jantrik_ingest` (the kiosk
    functions' owner) `SELECT (id, tenant_id, device_id, revoked_at, last_used_at, created_at)`
    only, never the hash. `jantrik_app` reads
    `token_hash` (the login is found through RLS in the institute the cookie names, so no new
    definer function reads a hash before any context exists): a hash of 256 random bits opens
    nothing. Exit: `WORKING` with `token_hash` left out (`src/exit/tables.ts`); audit entity
    `kiosk_credential` and `kiosk_pairing` (a code made: who, which kiosk; never the code),
    NOT_YET_LISTED in the retention list.
  - **`kiosk_credentials_guard`** (review of #185, in the style of P1-J8k): a login is paired
    (INSERT) only in a person's context, by an active OWNER or ADMIN of the institute who is its
    `created_by_id`, active and unused (`KIOSK_LOGIN_MAKER`, `KIOSK_LOGIN_FRESH`); revoked once,
    never back nor changed (`KIOSK_LOGIN_STAYS_REVOKED`), by the signed person naming themself
    as an active OWNER or ADMIN (review round 2), a job naming no one, or the login itself naming
    no one (`KIOSK_LOGIN_REVOKER`); a use
    (`last_used_at`, `last_ip`) recorded by the login itself or a job (`KIOSK_LOGIN_USE`), and
    never on an ended login, revoked or expired (`KIOSK_LOGIN_ENDED`). So an injection anywhere
    in the institute plants no login and brings none back.
  - **`kiosk_credential_active(revoked_at, last_used_at, created_at)`** (the owner's answer of
    23 Dec 2026, migration `20261224090000_kiosk_login_idle`): the one rule for an active login,
    not revoked and last used (or, never used, paired) within 30 days of `now()`, to the instant.
    `KIOSK_LOGIN_IDLE_DAYS` in `@jantrik/shared` is the same number (`kiosk-login-idle.test.ts`
    ties them). Plain SQL, `STABLE`, inlined where it is called; EXECUTE for `jantrik_app` and
    `jantrik_ingest` only. Used by the two kiosk functions, the guard and the API. The state is
    computed, never written: no job marks a login expired.
  - **`kiosk_store_punches` and `kiosk_seen` read the login from the context**
    (`app_current_kiosk_credential_id()`), never an argument: 9a's arguments, 9c's draft
    overloads with `p_credential_id` dropped (as `jantrik_ingest`; EXECUTE for `jantrik_app`
    only, pinned). A person's request: as in 9b-2. A kiosk login's request: its login must be an
    active one (`kiosk_credential_active`: not revoked, used within 30 days) of that kiosk in the
    context's institute, read under the kiosk's lock
    (which switching the kiosk off and revoking a login take too): otherwise 42501
    `KIOSK_LOGIN_REFUSED`. A job's context, or none: 42501 `KIOSK_NO_CONTEXT`. The rest of 9a's
    bodies is unchanged.
- **Hikvision receiver, 10a** (phase 2 item 10, Tier C, [devices.md](devices.md) → Hikvision
  terminals; migrations `20261227103847_device_brand_hikvision`, the enum value in its own
  migration, and `20261227104000_hikvision_receiver`).
  - **`device_brand`** gained `HIKVISION`. **`attendance_devices`** gained `hik_key_hash` (the
    SHA-256 of the terminal's key, `^[0-9a-f]{64}$`, unique), `hik_user` (the digest user name,
    `^[a-z0-9]{4,32}$`), `hik_digest_ha1` (MD5(user:Jantrik:password), `^[0-9a-f]{32}$`) and
    `hik_dropped` (jsonb object, default `{}`: dropped events per code). CHECK
    `attendance_devices_hik`: a HIKVISION row has the three credentials, a `TERMINAL` kind and no
    serial number; any other row has none of them; `attendance_devices_hik_forms` and
    `attendance_devices_hik_dropped` the forms.
  - **Column grants.** `jantrik_app` lost its table-wide SELECT on `attendance_devices` for a
    column list without `hik_key_hash` and `hik_digest_ha1` (as `users.password_hash`), and the
    Prisma client omits both (`CLIENT_OMIT`; `AttendanceDeviceRow` is the row type without
    them). It may UPDATE the three credential columns (a new key) but never read two of them.
    `jantrik_ingest` may UPDATE `hik_dropped`. Exit: both hashes are left out
    (`src/exit/tables.ts`).
  - **`ingest_hik_resolve(key_hash, user, nonce, nc, cnonce, ha2, response, ip, now)`** and
    **`ingest_hik_store_events(…, ip, now, rows, dropped, clock_samples, clock_offset)`**:
    `SECURITY DEFINER`, owned by `jantrik_ingest`, pinned, EXECUTE for `jantrik_ingest_app` only
    (named `ingest_hik_*`, so the isolation spec and `schema-safety.test.ts` cover them). Both
    find the device by its key's hash and check the digest response themselves, with `md5()`
    against the stored HA1, so HA1 never leaves the database: `UNKNOWN` (no such key, a form
    that is not one, and a dummy `md5()` so both cost the same) and `DIGEST` (wrong user name or
    response) before the row lock; then, on the locked row, `INACTIVE`, `INSTITUTE_INACTIVE`,
    `MODULE_OFF`. The receiver checks the nonce (Redis) and that the digest's `uri` is the
    request's own path. The resolve returns what `ingest_resolve` returns (no stamp), and records
    `last_seen_at`, `last_ip` and the address with the same first-contact trust and 50-address cap
    (helper `ingest_hik_find_device_at`). The store takes at most 100 rows
    (`INGEST_TOO_MANY_ROWS`; not an array: `INGEST_BAD_ROWS`) and a dropped map of at most 16
    codes `^[A-Za-z0-9/_:-]{1,40}$`, each 1 to 100 000 (`INGEST_BAD_DROPPED`), stores the rows as
    `ingest_store_punches` does (dedupe, `NEW_IP`, the cap, the clock) and adds the dropped
    counts to `hik_dropped`, a new code only while it has fewer than 48, else under `OTHER`. A
    ZKTeco serial number can never reach a Hikvision row, nor a key a ZKTeco row.
- Tests: `packages/db/test/devices-rls.test.ts`, `ingest-functions.test.ts`,
  `device-log-import.test.ts`, `kiosk-punches.test.ts`, `kiosk-credentials-rls.test.ts`,
  `kiosk-context.test.ts`, `kiosk-login-idle.test.ts`, `hik-functions.test.ts`; the
  table list and the ingest checks in `schema-safety.test.ts`.

### Staff attendance (step 11)

`staff_attendance_days` (tenant table, forced RLS, migration `20261029020000_staff_attendance`):
one row per staff member per day (unique `(tenant_id, user_id, date)`), composite →
`staff_profiles (tenant_id, user_id)`, so only this institute's staff; every foreign key
`ON UPDATE RESTRICT`.

- Status `PRESENT` | `ABSENT` | `LEAVE`. Only a PRESENT day has times: always `in_at`, and
  `out_at` never before it. Late and early minutes 0–1440.
- `office_start` and `office_end` are copied onto each day: the hours it was judged by, so a later
  change to the institute's office hours never re-judges past days.
- `source`: the device job writes PRESENT days, and ABSENT when a review rejected every punch of
  a device day; never LEAVE. A MANUAL day (an admin's) needs a `reason` of 3–200 characters
  (trimmed) and `updated_by_id` (CHECK); a DEVICE day has no reason (CHECK). `version` is for
  optimistic concurrency.
- `jantrik_app`: SELECT, INSERT, UPDATE, **no DELETE** (history: a day is corrected, never
  removed).
- `staff_profiles.attendance_tracked`: NULL is the default rule (tracked unless the person's only
  staff role here is OWNER), decided in code.
- Tests: `packages/db/test/staff-attendance-rls.test.ts`; the table list in
  `schema-safety.test.ts`.

### Admission (sprint 1 P3)

Five tenant tables ([admission.md](admission.md)), each with forced RLS calling the signed context
wrapped and composite foreign keys `ON UPDATE/DELETE RESTRICT`:

- `admission_cycles` (S I U; no DELETE): one academic year each; CHECKs on the names, the window
  (`closes_at > opens_at`) and `fields` (only the known keys, each `HIDDEN`, `OPTIONAL` or
  `REQUIRED`, through `jsonb_path_exists`).
- `admission_cycle_classes` (S I U D): `(tenant_id, id, cycle_id)` unique, so an application's
  class always belongs to its cycle; a class and group once per cycle (a partial unique index for
  "no group"); DELETE is refused by the applications' foreign key once a class has any.
- `admission_applications` (S I, UPDATE by column; no DELETE): history. `application_no`,
  `source`, `cycle_id`, `submitted_at` and `tenant_id` are not updatable. CHECKs: the number
  format, a name and a guardian name, the 17-digit birth registration number, the E.164 phone, a
  reason for REJECTED and WITHDRAWN, `ADMITTED` exactly when `student_id` is set (which is unique
  and points at a student of the same institute), the known approval problems.
- `admission_application_photos` (S I D): a re-encoded JPEG ≤ 200 KB (204 800 bytes) until approval
  moves it into `stored_files`; primary key `(tenant_id, application_id)`.
- `admission_counters` (S I U): the last number per institute and year.
- **The public functions** (P3b, owned by the NOLOGIN `jantrik_admission`, run by `jantrik_app`):
  an SQL injection running as `jantrik_app` can call `admission_submit` and `admission_lookup`
  for any institute with any phone and any `p_now`, without the phone's code or Turnstile (those
  live in the API). What it can reach is what the form can: submit an application (the duplicate
  and per-phone rules still hold) or read the status of an application whose number and phone it
  already knows. `p_now` stays a parameter so tests can move time (decision P3-b13). Since
  self-serve step 2a, `admission_public_form` lists no cycle and `admission_submit` answers
  `CLOSED` while the institute's `ADMISSION` module is off (`admission_lookup` unchanged); see
  Module keys for admission, notices, documents and online payments.
- **The admission test** (P4): new columns on the three admission tables, UPDATE granted by
  column; CHECKs with `IS [NOT] NULL` first (a waitlist position needs a `WAITLISTED` draft; a
  published version needs its time and full marks; the published snapshot only with a version);
  one roll per class (a partial unique index); two invoker triggers with a pinned `search_path`:
  `test_score_within_full_marks` (a score needs its class's full marks and stays within them) and
  `full_marks_keep_test_scores` (full marks never drop below or away from a score). Not named
  `admission_*`: that prefix is the definer functions'. `admission_lookup` was replaced in
  `20261117300200` under `SET ROLE jantrik_admission` with `CREATE` on `public` granted back for
  that migration only; `jantrik_admission` gained `SELECT (test_roll, result_version,
result_merit_position, result_waitlist_position, result_score_h, result_absent)` and never the
  draft columns or a live score.

### Files and the institute profile (sprint 1 P2)

Images live in the database ([files.md](files.md), decision S7):

- **`stored_files`** (tenant table): one re-encoded image per row (`bytes bytea`), with `kind`
  (`stored_file_kind`), `mime`, `size_bytes`, `sha256`, `width`, `height`, `created_by_id`.
  - Grants SELECT, INSERT, DELETE: a file never changes (a replaced image is a new row and the old
    one is deleted), so there is no `updated_at` either.
  - CHECKs: the formats per kind (`stored_files_mime`), the size per kind and
    `size_bytes = octet_length(bytes)` (`stored_files_size`), the hash format and 1–4000 pixels a
    side. The caps equal `FILE_LIMITS` in `packages/shared/src/files.ts`.
  - **Only `PostgresFileStore` reads or writes it** (and `stored_file_usage`); the rest of the API
    goes through the `FileStore` interface. `apps/api/src/files/file-store-access.spec.ts` fails on
    any other code that names them. Test code may read them.
  - Selecting a file's row reads its bytes (up to 256 KB): select the columns you need
    (`meta()` does), never whole rows in a list.
- **`stored_file_usage`** (tenant table, at most one row per institute, created by the first
  upload): the running total for the cap. Grants SELECT, INSERT, UPDATE (no DELETE); CHECK both
  counters ≥ 0. Changed only under the institute's advisory lock, in the same transaction as the
  file.
- **`institute_profiles`** (tenant table, at most one row per institute, created on the first save
  or image): the institute's own names, EIIN, address, contact, head of institute, established
  year, and `logo_file_id`, `head_signature_file_id`, `seal_file_id`. `tenants.name` stays the name
  the platform registered. Grants SELECT, INSERT, UPDATE (no DELETE). CHECKs: one name at least,
  lengths, a 6-digit EIIN, a 5–15 digit phone (optional `+`), e-mail and website shapes, a year
  1800–2100, and the three images being different files.
- **`students.photo_file_id`** replaces the never-written `photo_url`.
- **Every reference to a file is a composite foreign key with the kind**
  (`(tenant_id, x, x_kind) → stored_files (tenant_id, id, kind)`, `ON DELETE RESTRICT ON UPDATE
RESTRICT`) and unique. The kind column is fixed by a CHECK (`students.photo_file_kind` =
  `STUDENT_PHOTO`; `institute_profiles.logo_file_kind`, `head_signature_file_kind`,
  `seal_file_kind` = `LOGO`, `SIGNATURE`, `SEAL`). So a row can only point at its own institute's
  file of the right kind, a file is used in one place, and a file still in use cannot be deleted.
- Isolation, grants, CHECKs and keys: `packages/db/test/files-rls.test.ts`.

### Promotion (sprint 1 P5)

Rules: [promotion.md](promotion.md). Two tenant tables (forced RLS, composite keys, every foreign
key `ON UPDATE RESTRICT`), and two columns on `students`:

- **`students.left_on`, `leave_reason`** (leaving is a status, not a deletion). CHECKs: no
  `left_on` while `status = 'ACTIVE'`; a reason needs a date; at most 500 characters. The
  app's table-level grants on `students` cover them.
- **`promotion_runs`** (S I, column-level U): one per `(from_year_id, to_year_id,
class_level_id)`. No DELETE (history; a draft is emptied, not deleted). The merit exam is
  checked against the from-year by `(tenant_id, merit_exam_id, from_year_id) → exams (tenant_id,
id, academic_year_id)` (a new unique index on `exams`). CHECKs: the years differ; MERIT needs
  an exam; `(status = 'APPLIED') = (applied_at IS NOT NULL)`; a run past DRAFT has who and when;
  `last_error` is a code (`^[A-Z_]{1,40}$`).
- **`promotion_run_students`** (S I D, column-level U): one per run and student, and one per
  to-year and student (a student is in at most one run into a year). A row carries its run's
  `to_year_id` (`(tenant_id, run_id, to_year_id) → promotion_runs (tenant_id, id, to_year_id)`)
  so its target section is checked by `(tenant_id, target_section_id, to_year_id,
target_class_level_id) → sections (tenant_id, id, academic_year_id, class_level_id)` (a new
  unique index on `sections`): a target can never be a section of another year or class.
  CHECKs for LEAVE (status not ACTIVE, a date, no target) and PROMOTE/REPEAT (a class, no leaving
  fields), outcome only with `applied_at`, an enrolment only with an enrolling outcome.
- **Applied rows never change, except while their run is undone:** two restrictive policies,
  `promotion_rows_update_pending` (FOR UPDATE USING `applied_at IS NULL` or the row's own run is
  `UNDOING`, WITH CHECK `true`, so applying a pending row can still set `applied_at`) and
  `promotion_rows_delete_pending` (an applied row is never deleted, not even while undoing). The
  student, run and snapshot columns have no UPDATE grant at all (the merit exam's figures may be
  taken again while pending). `UNDOING` lives only inside the undo's transaction (migration
  `20261215100100_promotion_undo`, workload item e).
- **`promotion_runs.undone_at`, `undone_by_id`** (column UPDATE grant): the last undo; both or
  neither (CHECK `promotion_runs_undone`); `undone_by_id → users` restricts, like `applied_by_id`.
- The policies call the context function wrapped, `(SELECT app_current_tenant_id())`, so it runs
  once per statement.
- A row's from- and to-enrolment are its own student's, the new one in its run's to-year:
  `(tenant_id, from_enrolment_id, student_id)` and `(tenant_id, to_enrolment_id, student_id,
to_year_id)` → `enrolments` (two unique indexes on enrolments, supersets of the key; migration
  `20261117200200_promotion_review`).
- A run may be deleted only while none of its rows is applied: DELETE grant plus the restrictive
  policy `promotion_runs_delete_unapplied` (the service deletes the pending rows first).
- Deleting a year, class, section or study group that a promotion row still names answers
  `409 REFERENCE_CONFLICT` (the foreign keys restrict); deleting the run first frees them.
- Tests: `packages/db/test/promotion-rls.test.ts`, `students-leaving.test.ts`.

### Notices (sprint 1 P6, docs/notices.md)

- **`notices`** (tenant table): title (1–150 after trimming), body (1–5 000), `audience`
  (`ALL`, `STAFF`, `GUARDIANS`), `status` (`DRAFT`, `PUBLISHED`, `WITHDRAWN`; "scheduled" is a
  published notice whose `publish_at` is ahead, so no job flips it), `publish_at`, `expires_at`,
  `pinned`, who created, published and withdrew it, `withdrawn_reason` (≤ 300), `edited_at`.
  Grants SELECT, INSERT and UPDATE by column (not `created_by_id`); **no DELETE**: a notice is
  withdrawn, never deleted. CHECKs: the lengths, published ⇒ `publish_at` and who, withdrawn ⇒
  when and who, expiry after publishing.
- **`notice_targets`** (tenant table): `(notice_id, class_level_id, section_id?)`, composite keys
  to the notice, the class and `sections (tenant_id, id, class_level_id)` (a section of that
  class). Targets narrow only the guardians part. Grants SELECT, INSERT, DELETE: the service
  replaces a notice's targets whole, so there is no UPDATE.
- **`notice_reads`** (tenant table): one row per notice and person (unique), **only for oneself**: a
  restrictive policy `notice_reads_own_insert` checks `user_id = (SELECT app_current_user_id())`
  on INSERT. SELECT stays institute-wide (the admin's read counts). Grants SELECT, INSERT: history,
  no UPDATE, no DELETE.
- Isolation, grants, the own-read policy and the CHECKs: `packages/db/test/notices-rls.test.ts`.
- **`sms_broadcasts`** (tenant table, P6b): the text (1–480 characters; 1–3 segments in code),
  `recipients`, `status` (`DRAFT`, `SCHEDULED`, `SENT`, `CANCELLED`, `FAILED_OVER_CAP`), the
  time, the confirmed count, segments, the estimated cost, the queued count and the institute's
  day, who created, scheduled and cancelled it, the cancel reason and the failure. Grants SELECT,
  INSERT and UPDATE on every column but the id, the institute, who created it and when; **no
  DELETE** (money history). CHECKs: scheduled ⇒ time and who; sent ⇒ when, count and day;
  cancelled ⇒ when and a reason (`BY_ADMIN`, `ACTOR_NOT_ADMIN`); failed ⇒ the failure; counts
  ≥ 0; 1–3 segments. **`scheduled_by_id` is the send job's person** (it signs its context as
  them), so two triggers (`sms_broadcasts_scheduler`, `sms_broadcast_targets_scheduler`, P6-b21)
  hold for a request: a row it leaves `SCHEDULED` is scheduled by its own signed person, it sets
  the scheduler only to itself or clears it, and it changes a `SCHEDULED` broadcast's targets only
  if it scheduled it. A context with no person (the worker) is not checked. The same rule as
  `student_imports.created_by_id` (P1-J8k).
- **`sms_broadcast_targets`** (tenant table): as `notice_targets`, for a broadcast's guardians.
- `sms_purpose` has `BROADCAST` (its own migration). Isolation, grants and CHECKs:
  `packages/db/test/broadcasts-rls.test.ts`.

### Online payments (sprint 1 P7a, docs/payments.md)

- **`payment_gateway_accounts`** (P7a1): an institute's SSLCommerz account, one per provider
  (UNIQUE `(tenant_id, provider)`, enum `payment_provider`: `SSLCOMMERZ`). Forced RLS. `jantrik_app`:
  SELECT, INSERT, and UPDATE on the changeable columns only (never the institute, the provider or
  the mode); no DELETE: an account is switched off, never removed.
  - CHECKs (null-safe): `mode = 'SANDBOX'`; on only with credentials and a last test of `OK`;
    the ciphertext's format (`v1.` + base64url, 43 to 2003 characters: a regular expression may
    repeat at most 255 times, so the length is its own test); the hint (1 to 4 of
    `[A-Za-z0-9_-]`); credentials with their hint and the time they were saved (a person only
    with a time: a command that loaded them names nobody); a test with its time and one of the five
    results; a job failure as a fixed code with its time; `key_version` 1 to 100;
    `credentials_version` not negative.
  - `credentials_ciphertext` is AES-256-GCM bound to the row and to `credentials_version` (the
    API encrypts it). Every client leaves it out of its reads unless a query names it
    (`CLIENT_OMIT` in `src/client.ts`, like `users.password_hash`), and only the API's
    `PaymentCredentialsService` names it (a code scan checks).
  - `credentials_version` (P7a1-x20, migration `20261117500100_payment_credentials_version`): the
    trigger `payment_gateway_accounts_credentials_version` (BEFORE INSERT OR UPDATE, function
    `app_payment_credentials_version()`) alone sets it: on INSERT 0 without a ciphertext and 1
    with one, whatever the INSERT names; on UPDATE one up when the ciphertext changes, else the old
    value. No UPDATE grant. The ciphertext's AAD names it, so an older ciphertext of the row put
    back (by an SQL injection inside the institute) never decrypts again.
- **`payment_intents`** (P7a2): one online payment attempt by a guardian for chosen dues of one
  child, paid in full (S22). Forced RLS; `jantrik_app` SELECT, INSERT and UPDATE by column: never
  the amount, our `tran_id`, the child, the payer, the account, `priced_on`, the request id or the
  expiry. No DELETE.
  - CHECKs (null-safe): ৳10 to ৳5 lakh; BDT; our `tran_id` format (`^JS[0-9A-HJKMNP-TV-Z]{26}$`,
    UNIQUE per institute); `PAID` exactly when it holds a payment, and only with the validated
    money; `NEEDS_REVIEW` with at least one reason and its time; `REDIRECTED` with the session;
    `closed_at` exactly when it left `CREATED`/`REDIRECTED`; `expires_at > created_at`; the
    payer page https (plain http only on `127.0.0.1`/`localhost`, the fake); the money facts
    only with the `val_id` they were validated under, in their formats.
  - Trigger `payment_intents_guard` (BEFORE UPDATE, invoker, pinned `search_path`): the state
    moves only along the table in [payments.md](payments.md) → States; once `val_id` is set none
    of the money facts changes (the money an intent stands for never changes); the payment is set
    only as it becomes `PAID` and cleared only by `PAID` → `NEEDS_REVIEW` with `VOIDED`.
    `payment_intents_insert_created`: created `CREATED`, empty.
  - Deferred constraint triggers (checked at commit, the rows read again then): a `PAID` intent
    holds a live `GATEWAY` payment that names it, and a live payment that names an intent is the
    one that intent holds as `PAID`, so only the void lets it go (`payment_intents_paid_check`,
    P7a2-x25); an intent's dues add up to its amount (`payment_intent_dues_sum`, also on the
    intent's own insert, so one with no dues is refused).
- **`payment_intent_dues`** (P7a2, S I): the dues an intent pays with what each owed on
  `priced_on` (the snapshot); composite keys `(tenant_id, intent_id, student_id)` and
  `(tenant_id, due_id, student_id)`, so only the child's own dues; UNIQUE per intent and due.
- **`payment_gateway_events`** (P7a2, S I for `jantrik_app`; no UPDATE or DELETE for anyone):
  everything the gateway told us or we asked it. `fields` is checked by the IMMUTABLE function
  `payment_event_fields_ok` (an object of the whitelisted keys, string values of at most 100
  characters, 4000 bytes in all; EXECUTE for `jantrik_app` and `jantrik_payments`, who insert);
  `tran_id`/`val_id` `^[A-Za-z0-9_.-]{1,50}$`; a review reason (`UNMATCHED`, `DUPLICATE`) only on a
  VALIDATE row; a RETURN always names an intent; `source_listed` only on RETURN/IPN.
- **`fee_payments`** (P7a2): `payment_intent_id` (composite key `(tenant_id, payment_intent_id,
student_id)`), set on a `GATEWAY` payment only (the channel CHECK: a gateway method, a TrxID,
  no sender, an intent; the counter's and a manual transfer's never name one); a gateway TrxID is
  `^[A-Za-z0-9._-]{6,80}$` (SSLCommerz's `bank_tran_id`, P7a-I), the manual rule unchanged; one
  live payment per intent (partial unique `fee_payments_live_intent`); a deferred constraint
  trigger checks at commit that a live gateway payment's intent is `PAID` with it and that the
  payment is that intent's money (its `amount_paisa`, its `bank_tran_id` as `trx_id`, `paid_on`
  its `priced_on`, P7a2-x28), and that a voided one's intent no longer holds it. Enum values `GATEWAY`, `ROCKET`, `CARD`,
  `OTHER_ONLINE` came in a migration of their own (a new value cannot be used in the transaction
  that adds it).
- **The signal function and its role** (P7a2, decision P7a-B): `payment_signal_record` is a
  definer function owned by the NOLOGIN `jantrik_payments`, run by `jantrik_app` only, before any
  context: it resolves the institute from the slug and the intent from our `tran_id` inside that
  institute, and inserts RETURN/IPN events ([payments.md](payments.md) → Signals). The role is
  created outside migrations (`01-roles.sh`, `create-roles.sh`, the commands above); the access
  migration stops with the exact command when it is missing; `CREATE` on `public` is granted only
  for the hand-over and revoked in the same migration. `schema-safety.test.ts` pins the role's
  grants, policies and memberships and the function's owner and runners. **What an SQL injection
  running as `jantrik_app` can do with it:** store a signal for any institute's slug (which the
  public route already allows) and learn whether a `tran_id` names an intent there and that
  intent's child id; nothing it stores is trusted (only SSLCommerz's validation API decides).
- **The review decisions** (P7b, migration `20261117520000_payment_reviews`):
  - `payment_intents` gains a person's decision: `resolved_by_id` (→ `users`), `resolved_at`,
    `resolution_note` (3 to 500), `applied_paisa`, `refunded_outside_paisa`, `refund_reference`
    (`^[A-Za-z0-9._/-]{1,100}$`), and the last check by `tran_id` (`last_checked_at`,
    `last_check_outcome`: an upper-case word or code, both or neither). `jantrik_app` may UPDATE
    these columns. CHECKs (null-safe; PostgreSQL tests them in the order of their names):
    who, when and why together, only on a decided intent (`PAID` by a decision exactly when it has
    an applied amount; `REFUNDED_OUTSIDE` and `DISMISSED` always decided); refunded outside: the
    whole validated money (`refunded_outside_paisa IS NOT DISTINCT FROM validated_amount_paisa`: an
    amount that was not well-formed stays unknown) and nothing applied; **dismissed: no validated
    money** (`val_id IS NULL`; money is never dismissed, P7b-E); applied ≥ 1 and applied +
    refunded outside = the validated amount; a refund outside only on a `PAID` (applied) or
    `REFUNDED_OUTSIDE` intent, or on one back in review below its validated amount (kept from a
    voided apply, P7b-x24); a refund reference only with a refund; a validated amount unknown
    (NULL) or at least 1 paisa (`payment_intents_validated_amount`: SSLCommerz's `0.00` is
    recorded as unknown, which can be refunded outside; P7b-x35).
  - Trigger `payment_intents_resolution_guard` (BEFORE UPDATE, invoker, pinned `search_path`,
    beside P7a2's `payment_intents_guard`, which runs first): only a person's decision moves an
    intent out of `NEEDS_REVIEW` (S23: no job ever does), and the decision is written exactly then;
    `NEEDS_REVIEW` → `PAID` brings a payment, `PAID` → `NEEDS_REVIEW` drops it; when an intent
    comes back to review (a void, a success after a dismissal) its decision is cleared from the row
    (the audit log keeps it) except `refunded_outside_paisa` and `refund_reference`, which stay
    ("refunded outside" is final, P7b-N) and, as it leaves review again, never shrink or lose the
    reference (P7b-x24). When the context signs a person, the decider (`resolved_by_id`) must be
    that person (P7b-x27, as P1-J8k); a context with no person is not checked.
  - **A live gateway payment matches its `PAID` intent**, at commit and from both sides
    (`fee_payments_gateway_check`, redefined here, and `payment_intents_payment_match`): the TrxID
    is the intent's `bank_tran_id`; posted by `settle`, the intent's amount on its checkout day
    (P7a2-x28's rule); applied from review, the applied amount on a day from the checkout day to
    the day recorded, in taka (`validated_currency = 'BDT'`, P7b-x29). The redefinition is the
    stricter union of P7a2's function and P7b's applied branch (P7b-x23); P7a2's
    `payment_intents_paid_check` (an intent never lets go of a live payment) stands and also
    refuses a live payment detached from its intent (P7b-x26).
  - **`payment_signal_reviews`** (P7b-C; S I for `jantrik_app`, no UPDATE or DELETE: history):
    the one final decision on a money item (UNIQUE `(tenant_id, event_id)`, composite key to
    `payment_gateway_events`): `REFUNDED_OUTSIDE` (with the event's amount when well-formed, an
    optional reference) or `DISMISSED`; a note (3 to 500); who and when (the signed person when
    the context has one: trigger `payment_signal_reviews_decider`, P7b-x27). Forced RLS,
    `tenant_isolation`, index `(tenant_id, resolved_at)`. A deferred constraint trigger
    (`payment_review_event_check`) checks at commit that the event is a `VALIDATE` with a review
    reason; that a refund records the event's validated amount (its `amount` read as the API
    reads it, else NULL; P7b-x28); that money is refunded once (not when another record of the
    `val_id` was refunded, nor when an intent holds it; P7b-x25); and that a dismissal is only of
    a repeat record (an intent holds the same `val_id`, or another review event records it and
    was not itself dismissed). It first takes an advisory lock on `(tenant, val_id)` (the API takes
    the same one before it inserts, and before it gives a new `VALIDATE` event a review reason), so
    two decisions on the records of one payment cannot both pass (the second waits and reads the
    first's commit).
  - **The same "refunded once" from the intent's side** (P7b-x39): the deferred constraint
    trigger `payment_intents_refunded_item_check` (on an update of `val_id` or `status`, when the
    intent holds a `val_id`) refuses at commit an intent holding money that a money item recorded
    as refunded outside, under the same advisory lock, so a refund of the item and an intent
    taking that money at once never both pass.
- Tests: `packages/db/test/payments-rls.test.ts`, `payments-secrets.test.ts`,
  `payments-intents.test.ts`, `payments-function.test.ts`, `payments-reviews.test.ts` (P7b),
  `schema-safety.test.ts`.

### Documents (sprint 1 P8, docs/documents.md)

Migration `20261128152619_document_templates`; enums `document_kind` (`ID_CARD`, `ADMIT_CARD`,
`TC`, `TESTIMONIAL`, `MARKSHEET`), `document_page` (`CR80`, `A5`, `A4`) and
`document_orientation`. A layout side is a JSON object validated by `layoutSchema`
(`@jantrik/shared`) on every save; the CHECKs bound what the database stores whatever the code
does: each side `jsonb_typeof = 'object'` and at most 64 KB as stored (`octet_length(front::text)`),
a sheet at most 2 KB and only on a page smaller than A4.

- **`document_template_presets`** (global, like `template_*`): Jantrik's ready layouts, keyed by
  `institute_type_key` (FK to `institute_types (key)`, RESTRICT; NULL = every type), the same for
  every institute and changed only by `seedTemplates()` as the owner (upsert by `key`, a key that
  left `DOCUMENT_PRESETS` deleted: no tenant row points at a preset). `jantrik_app`: SELECT only.
  CHECKs: the key `^[a-z0-9-]{3,60}$`, names 1–80, the side and sheet rules.
- **`document_templates`** (tenant table): an institute's template: kind, name (1–80 after
  trimming), `locale`, page, orientation, sheet, front, back, `schema_version` (1–100),
  `version` (≥ 1, bumped by every save), `is_default`, `source_preset_key` (no FK: presets may be
  re-keyed), `archived_at`, who created and last changed it (FK users, ON DELETE SET NULL).
  Grants SELECT, INSERT and UPDATE of the changeable columns only: **never `kind`,
  `source_preset_key`, the creator or the tenant; no DELETE** (archived, never deleted). One live
  default per kind: partial UNIQUE `(tenant_id, kind) WHERE is_default AND archived_at IS NULL`,
  and CHECK `NOT (is_default AND archived_at IS NOT NULL)`. Index `(tenant_id, kind,
archived_at)`.
- **`document_template_versions`** (tenant table, decision P8-B): every saved state, PK
  `(tenant_id, template_id, version)` (also the leading index), composite FK to its template,
  copies of the locale, page, orientation, sheet and sides with the same CHECKs, who saved it.
  **Insert-only** (SELECT, INSERT): a version never changes, so a P9 document points at exactly
  what it was printed with. Written in the same transaction as each create and save.
- **`document_template_assets`** (tenant table, decision P8-C): a template's own artwork. Composite
  FK to its template, and the kind-bound `(tenant_id, file_id, file_kind) → stored_files
(tenant_id, id, kind)` with `file_kind` fixed to `DOCUMENT_ASSET` (CHECK), UNIQUE, so artwork is
  only this institute's `DOCUMENT_ASSET` file, used in one place, and `FileStore.delete` cannot
  remove one still attached. **Insert-only** (no DELETE: an asset lives as long as its template, so
  every version naming it can be printed). At most 8 per template (the service; the upload route
  is P8b's).
- **`issued_documents`** (sprint 1 P9a, migration `20261129150000_issued_documents`, enum
  `document_revoke_reason`): the register ([documents.md](documents.md) → The register). Kind
  (never `ADMIT_CARD`), the student and the exact template version (composite keys to `students`
  and `document_template_versions (tenant_id, template_id, version)`), `serial_year` (= the issue
  date's year) and `serial_no` (UNIQUE per institute, kind and year), `verify_code_hash` (32 bytes,
  UNIQUE across institutes), `code_key_fp` (8 hex), a marksheet's `exam_id` (composite key; only
  and always on a marksheet), `data` (the snapshot: an object of at most 128 KB), the public fields
  (`student_name_bn/en`, at least one, ≤ 200; `class_label_bn/en` ≤ 120), `issued_on`, who issued
  it, `print_count` (≥ 1) and the last print, the revocation (time and reason together, a note of
  at most 500 only on a revoked row, who) and `reissue_of_id` (composite self key, UNIQUE, never
  itself). Partial unique indexes: one live ID card and one live TC per student
  (`issued_documents_one_live_per_student`), one live marksheet per student and exam. Grants:
  SELECT, INSERT, and UPDATE of `print_count`, `last_printed_at`, `last_printed_by_id`,
  `revoked_at`, `revoke_reason`, `revoke_note`, `revoked_by_id`, `updated_at` only; **no DELETE**.
  The restrictive policy `issued_documents_frozen_when_revoked` (FOR UPDATE USING `revoked_at IS
NULL` WITH CHECK `true`) lets the revocation be written and nothing after it.
- **`document_requests`** (workload item 2, DR-A, migration `20261213140000_document_requests`):
  a guardian's TC or testimonial request: kind, status (`REQUESTED`, `APPROVED`, `ISSUED`,
  `REJECTED`, `CANCELLED`), the details (a JSON object ≤ 4 KB), the reject reason (REJECTED only,
  1–300), who asked, who decided and when (null only while REQUESTED), the issued paper (ISSUED
  only). One open request per student and kind (partial unique `document_requests_one_open`). RLS
  forced; grants SELECT, INSERT and UPDATE of the decision's columns only; no DELETE. Exit:
  `institute`. Tests: `packages/db/test/document-requests-rls.test.ts`. DR-B
  (`20261213150000_document_request_fees`, Tier C) adds `fee_due_id` (the due charged at approval,
  unique; only once decided) and `fee_override_reason` (ISSUED only, 10–500), both in the UPDATE
  grant.
- **`document_request_fees`** (DR-B): each kind's fee: the `OTHER` head and the amount (1 paisa to
  ৳1,00,000), one row per kind. RLS forced; SELECT, INSERT, DELETE and UPDATE of the head, amount
  and who/when. Exit: `institute`; retention: money and marks. The same migration widens
  `fee_dues_period_key` to allow `DOC:<uuid>` ([fees.md](fees.md#one-off-charges)).
- **`document_serial_counters`** (P9a): the next serial per institute, kind (never `ADMIT_CARD`)
  and year (2000–2100), `next_value` ≥ 2; S I and UPDATE of `next_value`, `updated_at`; no DELETE.
  Reserved by `INSERT … ON CONFLICT DO UPDATE … RETURNING` in the issuing transaction.
- **Public verification** (P9a, migrations `20261129150100_document_verify_access` and
  `20261129150200_document_verify_function`): `document_verify(p_code_hash bytea) RETURNS jsonb`,
  STABLE SECURITY DEFINER, pinned `search_path`, owned by the NOLOGIN `jantrik_verify`, EXECUTE for
  `jantrik_app` only (not PUBLIC, not the platform, receiver or login logins). NULL unless the
  input is 32 bytes. Then (replaced by `20261206100000_verify_during_exit`, made for the owner's
  request of 6 Dec 2026; the answer's shape and the lookup are proposed, decisions-pending VX-b
  and VX-d): a row with that hash whose institute is TRIAL, ACTIVE, SUSPENDED or ARCHIVED
  (read-only) answers exactly `{instituteName, kind, serialYear, serialNo, studentNameBn, studentNameEn,
classLabelBn, classLabelEn, issuedOn, status}`; one whose institute is DELETED answers exactly
  `{instituteName, status: 'INSTITUTE_LEFT'}`; with no row, a hash kept in `exit_document_codes`
  whose institute is DELETED or ARCHIVED (a purge under way) answers that too; anything else is
  NULL. Before, ARCHIVED answered NULL. The validity rule is `document_validity(kind, revoked,
status, deactivated)` (IMMUTABLE STRICT, invoker, EXECUTE for `jantrik_verify` only), the same as
  `documentState` in `@jantrik/shared`. The role is created outside migrations (`01-roles.sh`,
  `create-roles.sh`, the commands above); the access migration stops with the exact command when
  it is missing; `CREATE` on `public` is granted only for the hand-over and revoked in the same
  migration (and granted back for the replacement only, then revoked, in
  `20261206100000_verify_during_exit`, as `admission_lookup`'s in `20261117300200`). **What an SQL
  injection running as `jantrik_app` can do with it:** look a hash up, as the public page does.
  Tests: `documents-register-rls.test.ts`, `document-verify.test.ts`, `schema-safety.test.ts` (the
  role's grants, policies and memberships, the function's owner and runners).
- **`exit_document_codes`** (`20261206100000_verify_during_exit`, made for the owner's request of
  6 Dec 2026; the table is proposed, decisions-pending VX-c): `code_hash` (bytea, the primary key, CHECK 32 bytes) and `institute_id` (FK to `tenants`,
  RESTRICT; indexed), nothing else: no kind, serial, student or date (so, against the usual
  convention, no `created_at`). The SHA-256 of each issued paper's code of an institute whose purge
  has started, copied by its first step (`keepExitDocumentCodes`,
  [`src/exit/document-codes.ts`](../packages/db/src/exit/document-codes.ts): the owner's login in
  the institute's signed context, `ON CONFLICT DO NOTHING`, only for an ARCHIVED or DELETED
  institute) before `issued_documents` is deleted, so `document_verify` can still answer that the
  institute left. A platform table (Jantrik's record like `tenant_exits`: no `tenant_id`, no RLS);
  grants: SELECT of its two columns for `jantrik_verify`, nothing for `jantrik_app` or any other
  role; only the owner writes it. Classified `JANTRIK`: kept with the tombstone, never exported.
  `keepExitDocumentCodes` reads the institute's status `FOR SHARE`, so a cancel waits for it.
- **The copy cannot be skipped** (`20261206100100_issued_documents_keep_code_first`, review round
  1 of #73): a `BEFORE DELETE` row trigger on `issued_documents`, `issued_documents_keep_code_first`
  (a plain trigger function: invoker, pinned `search_path`, schema-qualified, EXECUTE revoked from
  PUBLIC like the others; a trigger fires without it), refuses the delete (`restrict_violation`,
  `ISSUED_DOCUMENT_CODE_NOT_KEPT`, the message naming `keepExitDocumentCodes` and docs/exit.md)
  unless the row's hash is in `exit_document_codes` for the row's own institute.
  Papers are revoked, never deleted, and `jantrik_app` has no DELETE, so only the purge (the owner
  login) and tests meet it. A `TRUNCATE` skips row triggers (not the purge's way).
  Tests: `document-verify.test.ts` (the answers, the grants, every other role holds nothing),
  `exit-document-codes.test.ts` (the copy: only the signed institute, twice, refusals, the lock;
  the delete guard), `exit-classification.test.ts`, `schema-safety.test.ts` (`jantrik_verify`'s
  snapshot).
- Policies use the wrapped `(SELECT app_current_tenant_id())`. Isolation, the keys, the CHECKs and
  the grants: `packages/db/test/documents-rls.test.ts`; the presets per type and the seed:
  `document-presets.test.ts`; `schema-safety.test.ts` lists the three tenant tables and the
  presets as global and read-only.

### Hijri dates (madrasa pack 1c, docs/calendar.md)

The Hijri date is computed for display (`packages/shared/src/hijri.ts`); every stored date stays
Gregorian. One migration, `20261129120000_calendar_settings` (band `202611291200xx`):

- **`institute_types.show_hijri`** (`boolean NOT NULL DEFAULT false`): the type's default, set as
  data in `templates.ts` (QAWMI true). Global; the app's table-level SELECT covers the column and
  it cannot write it (`calendar-rls.test.ts`).
- **`calendar_settings`** (tenant table, at most one row: `UNIQUE (tenant_id)`, plus
  `UNIQUE (tenant_id, id)`): `show_hijri`, `hijri_adjust_days` (`smallint`, CHECK
  `calendar_settings_hijri_adjust_days`: −1..1), `updated_by_id` → users (`ON DELETE SET NULL`).
  - Written on an admin's first save (`PUT /setup/calendar`); no row means "the type's default and
    no adjustment", so there is no backfill.
  - Forced RLS, the wrapped `tenant_isolation` policy. Grants: `SELECT, INSERT` and
    `UPDATE (show_hijri, hijri_adjust_days, updated_by_id, updated_at)`; **no DELETE** (changes
    are audited as `calendar_settings`).
  - Tests: `packages/db/test/calendar-rls.test.ts` (two institutes, no context, one row, no DELETE,
    the column grants, the CHECK, the editor's foreign key, the types' defaults);
    `schema-safety.test.ts` lists the table.

### Donations (madrasa pack 2a, docs/donations.md)

Rules: [donations.md](donations.md). Module key `DONATIONS` (`20261129130000`, alone);
`platform_set_module` accepts it (`20261129130200`, which also lists HIFZ and refuses a name the
`module_key` type lacks). Six tenant tables (`20261129130100_donations`), all with forced RLS, the
wrapped `tenant_isolation` policy, composite `ON DELETE RESTRICT ON UPDATE RESTRICT` keys and **no
DELETE grant**:

- **`donation_funds`**: kind (`donation_fund_kind`), names, `receipt_prefix` (unique per tenant,
  `^[A-Z]{1,4}$`), `restricted`, `is_active`; a partial unique index on the active Bangla name.
  UPDATE only on the names, `restricted`, `is_active`, `sort_order`. CHECK
  `donation_funds_restricted_kinds` (zakat and lillah restricted); trigger `donation_funds_guard`
  (kind, prefix, tenant and creator fixed; `restricted` never true → false, for the owner role too).
- **`donors`**: name, phone (E.164 CHECK), address, note; UPDATE on those.
- **`donation_receipt_counters`**: per tenant, fund and year; UPDATE on `next_value` only.
- **`donations`**, **`fund_disbursements`**, **`fund_transfers`** (`donation_entry_status`
  ACTIVE/VOID): UPDATE only on the void columns. Unique receipt number per fund and year, unique
  `client_request_id` per table, a bKash/Nagad TrxID once among live donations (partial unique
  index, declared as Postgres stores it: `= ANY (ARRAY[...])`). CHECKs: amounts 1–1 000 000 000
  paisa, the receipt year is the year of `received_on`, the reference by method, one beneficiary
  at most, two different funds, the void fields set exactly when VOID, no hidden characters in
  names, purposes, reasons and notes.
- **Functions** (invoker, pinned `search_path`, no context call): `donation_fund_balance(uuid)`
  (SQL, STABLE; `jantrik_app` may run it: RLS applies, another institute's fund is 0) and
  `donation_fund_require_balance(uuid)` (locks the fund's row, raises below zero).
- **Triggers:** `donation_entries_insert_guard` (rows created live; no transfer out of a restricted
  fund; a restricted payment out names its beneficiary; the fund's row locked FOR UPDATE),
  `donation_entries_void_only` (ACTIVE → VOID once, every other column unchanged, compared as
  jsonb), and the balance triggers (after a payment out, a transfer, the void of a donation or of
  a transfer: the fund lowered must stay at or above zero).
- Tests: `packages/db/test/donations-rls.test.ts` (two institutes, grants, every trigger, two
  concurrent payments out of one fund), `donations-balance-property.test.ts` (the balance property
  over random operations); `schema-safety.test.ts` lists the six tables.

**Monthly chanda and paper receipt books** (build program item 6, `20261207400000_donor_chanda`;
rules: [donations.md](donations.md) → Monthly chanda and Paper receipt books). Eight tenant
tables with forced RLS, the wrapped `tenant_isolation` policy, composite `ON DELETE RESTRICT ON
UPDATE RESTRICT` keys, a leading `tenant_id` index and **no DELETE grant**; no existing table,
policy or grant changes. Months are `date` columns holding the 1st (CHECK `extract(day) = 1`).

- **`donation_collectors`**: a staff member (`user_id` → `staff_profiles`) or a typed `name`,
  exactly one (CHECK), `is_active`; one per staff member and one active per name (partial unique
  indexes). UPDATE (name, is_active, updated_at). Trigger
  `donation_collectors_guard`: who a collector is (staff or named, which user) never changes.
- **`donor_pledges`**: donor, fund, `collector_id` (nullable), `first_month`, `last_month`
  (nullable; CHECK at least the month before the first), note, `client_request_id`. UPDATE
  (collector_id, last_month, note, updated_at). Trigger `donor_pledges_guard` (a new pledge needs
  an open fund, its row FOR SHARE; donor, fund, first month and creator fixed; the last month
  never before a month live donations paid for; a last month moved later or removed only in an
  open fund, its row FOR SHARE, DC-30; a collector given to it active); deferred
  constraint trigger `donor_pledges_has_term` (version 1 at commit).
- **`donor_pledge_terms`**: pledge, `version` (1, 2, …), `from_month`, `amount_paisa` (NULL:
  paused), `client_request_id`. SELECT, INSERT only. Trigger `donor_pledge_terms_guard` (writes
  the pledge's row; versions without a gap; version 1 the first month with an amount; later ones
  within first … last; never updated) and `donor_pledge_terms_paid_check` (after insert: no month
  left paid beyond its amount).
- **`donor_pledge_allocations`**: donation, pledge, month, `amount_paisa`, `collector_id` (the
  pledge's collector then, set by the trigger whatever is sent: DC-25); unique per donation and
  month. SELECT, INSERT only. Trigger `donor_pledge_allocations_guard` (writes the pledge's row; a
  live donation of the pledge's donor and fund, recorded in this transaction; a month that asks
  something and is not paid beyond it, at most 12 months after the donation's month,
  `DONATION_CHANDA_AHEAD`, DC-24; never updated); deferred `donor_pledge_allocations_sum`
  (one pledge per donation, adding up to the donation's amount).
- **`donation_receipt_books`**: `book_no` (unique per tenant, CHECK `^[A-Z0-9][A-Z0-9-]{0,19}$`),
  `first_leaf`, `last_leaf` (at most 1 000 leaves), `fund_id` (nullable), note. UPDATE
  (updated_at) only, the row lock. Trigger `donation_receipt_books_guard`: range, fund and number
  fixed. Books may share leaf numbers (DC-29: the layout is unverified, DC-12); a leaf is unique
  within its book (`donation_book_leaves`).
- **`donation_book_issues`**: book, collector, `issued_on`, `issued_by_id`, `returned_on`,
  `returned_by_id`, `return_note`; one open issue per book (partial unique index). UPDATE
  (returned_on, returned_by_id, return_note, updated_at). Trigger `donation_book_issues_guard`
  (writes the book's row; created open; an active collector; not before the last return; returned
  once, then fixed).
- **`donation_book_leaves`**: book, `leaf_no`, `status` (`donation_leaf_status`: USED, CANCELLED),
  `donation_id` (USED, unique) or `reason` (CANCELLED), `paper_date`, `collector_id` (who held
  the book, or its last holder, set by the trigger: DC-25), `recorded_by_id`; unique per book and
  leaf. SELECT, INSERT only. Trigger `donation_book_leaves_guard` (writes the book's row; the leaf
  in range, the book issued at least once, of its fund, a live donation recorded in this
  transaction, the paper date not after the donation's day nor more than 365 days before it,
  `DONATION_LEAF_DATE`, DC-24; never updated).
- **`donation_chanda_requests`** (DC-23): a request id's record of an end or re-open
  (`PLEDGE_END`: the pledge and the last month it left), an issue (`BOOK_ISSUE`: the book and its
  holder) or a return (`BOOK_RETURN`: the book, and `note`, the note sent with it, compared on a
  retry: DC-32), unique per `client_request_id`; CHECK on each kind's columns. A request id is one
  request across the donations tables: the API looks in all six under its lock (DC-32). SELECT, INSERT only. Trigger `donation_chanda_requests_guard` (writes the
  pledge's or book's row; the record names the state the request left: `DONATION_REQUEST_STATE`;
  never updated).
- **What only the API checks** (it needs the institute's current month, which the database never
  assumes: the tests move the API's clock): a change never from a past month (DC-7), a first month
  within a year (DC-6), an end moved later or removed only while no past month asks again (DC-22),
  the month's list bounds (DC-21) and a fund never closed while a pledge of it has not ended
  (DC-27). The 365-day paper date and the 12-month advance are checked by both, against the
  donation's own day (DC-24).
- **Functions** (SQL, STABLE, invoker; `jantrik_app` may run them, RLS applies):
  `donor_pledge_month_amount(uuid, date)` (what a month asks: the latest version from that month
  on; 0 when paused or outside first … last) and `donor_pledge_month_paid(uuid, date)` (live
  donations only); `donation_collector_require_active(uuid)`.
- Tests: `packages/db/test/chanda-rls.test.ts` (two institutes, grants, fixed columns for the app
  and the owner role, every trigger; two payments of one pledge at once, a change against a payment,
  a leaf used twice at once, a void freeing its months, the recorded collectors, the series
  overlap, the request records); `schema-safety.test.ts` lists the eight tables.

### Boarding (madrasa pack 2b, docs/boarding.md)

Rules: [boarding.md](boarding.md). Module key `BOARDING` (`20261129140000`, alone);
`platform_set_module` accepts it (`20261129140300`: the last definition in the chain; 2a's body
with BOARDING added to the list that names HIFZ and DONATIONS, and the same refusal of a name the
`module_key` type lacks). Five tenant tables (`20261129140100_boarding`), all with forced RLS, the
wrapped `tenant_isolation` policy and composite `ON DELETE RESTRICT ON UPDATE RESTRICT` keys:

- **`boarding_rooms`**: name (unique among open rooms, partial index), building, floor, capacity
  (CHECK 1–100), note, `is_active`. Grants `SELECT, INSERT, UPDATE` (name, building, floor,
  capacity, note, is_active); no DELETE. Trigger `boarding_rooms_guard`: the institute and creator
  fixed; capacity never below the peak of seats held from today (the institute's timezone) on;
  closed only when empty from today on.
- **`boarding_allotments`**: student, room, `seat_label` (CHECK: an ASCII identifier of 1–10
  letters, digits or hyphens), `from_date`, `to_date` (CHECK: at least the day before `from_date`,
  which removes a mistake), the end's reason, who and when (all set exactly when ended). Grants
  `SELECT, INSERT, UPDATE (to_date, end_reason, ended_by_id, ended_at)`; no DELETE. Triggers:
  `boarding_allotments_insert_guard` (created open; under the student's advisory lock no
  overlapping seat of theirs, then under the room's lock the room open, the label free from that
  day on, and the room's peak below its capacity); `boarding_allotments_end_only` (only the end
  columns change, compared as jsonb; the end only moves earlier, never reopens; for the owner role
  too).
- **`meal_plans`**: names, `meals meal_kind[]` (CHECK 1–5), `is_active`. UPDATE on the names, the
  meals and `is_active`; no DELETE.
- **`meal_plan_members`**: student, plan, from, to, the end's fields. As allotments: created open,
  one membership per student at a time across plans (advisory lock), the end only earlier.
- **`meal_absences`**: student, day, meal, reason; unique per student, day and meal. `SELECT,
INSERT, DELETE` (no money effect: a mistaken absence is deleted, MB-10); no UPDATE.
- **`fee_heads`** (`20261129140200_fee_head_audience`): `audience fee_head_audience NOT NULL DEFAULT
'ALL'` (no backfill: every existing head is ALL, its dues unchanged) and `meal_plan_id` (composite
  key to `meal_plans`). CHECKs `fee_heads_audience_monthly` and `fee_heads_audience_meal_plan`
  (true for every existing row). Its table-level grants are unchanged; trigger
  `fee_heads_audience_fixed` keeps the audience and the plan as created (MB-12, the owner role too).
- **`fee_dues.cancelled_unheld`** (`20261129140400`, money review round 1 of #55): set by the boarding
  module's end only (`cancelUnheldAudienceDues`, CHECK: on a cancelled due only). The one-live-due
  key `fee_dues_live_period` (student, head, year, period) is a partial unique index `WHERE NOT
cancelled_unheld`, so a month a seat's end cancelled is made again when a seat holds it; an
  admin's cancel keeps the period. The column is false for every existing due, so the new index
  covers exactly the rows the old one did. `jantrik_app` may UPDATE it (with the cancel;
  `fee_dues_cancel_final` keeps it afterwards). Trigger `fee_dues_unheld_audience` (`20261129140600`,
  round 2, `BEFORE UPDATE OF cancelled_unheld`, so no other fee write runs it) refuses the flag on
  a due of an ALL head.
- **Under REPEATABLE READ** (`20261129140500`, round 1): a new seat writes its room's row and a new
  membership its plan's (so a concurrent closing, capacity cut or seat fails with a serialization
  error), and the per-student rules refuse to run below READ COMMITTED's guarantees (SQLSTATE
  40001 at any other level). The app's transactions are READ COMMITTED whatever the database's
  default (MD-31, Querying → The isolation level); these stay as defence in depth. The advisory keys name the institute. A meal plan closes only when
  nobody is on it from today on (`MEAL_PLAN_IN_USE`); an ended row is not ended again on the same
  day (`BOARDING_ALREADY_ENDED`).
- **The paid-due guard** (same migration): deferred constraint triggers on `boarding_allotments` and
  `meal_plan_members` refuse, at commit, an end that leaves an open BOARDERS (MEAL_PLAN, of that
  plan) due with money paid on it, due after the new end, without a seat (membership) on its due
  date (since round 1: the audience day, never past the due's month, and under the student's fee
  lock with the dues locked FOR SHARE). At commit, so a room change (end and next seat in one
  transaction) passes. They read
  `fee_dues` and `fee_heads` (invoker, RLS applies); the API's boarding module never writes fee
  tables (the fees service cancels the unpaid ones first).
- Tests: `packages/db/test/boarding-rls.test.ts` (two institutes, no DELETE, the column grants,
  overlap, double booking, capacity also back-dated, two allotments at once into one free seat and
  for one student in two rooms, the ends, the rooms' guard, meal plans, the audience CHECKs and its
  trigger, the paid-due guard and a room change over a paid due), `boarding-review.test.ts` (round
  1: the partial key, the audience day, every trigger under READ COMMITTED and REPEATABLE READ, a
  payment racing an end, a plan in use, an end made once); `schema-safety.test.ts` lists the
  five tables; `platform-institutes.test.ts` (BOARDING switched on, the function's list).

### Institute exit X1: the full export (docs/exit.md)

- **Every table is classified** in [`src/exit/tables.ts`](../packages/db/src/exit/tables.ts)
  (`EXIT_TABLES`: `INSTITUTE`, `WORKING`, `JANTRIK_ACCOUNTS`, `PERSON`, `JANTRIK`), with
  the columns the export leaves out (`exclude`), the secret-looking ones checked to be the
  institute's (`reviewed`) and the byte columns written as files (`file`).
  `test/exit-classification.test.ts` fails on a table that is not classified, a byte column that
  would reach a CSV and a secret-looking column that is neither excluded nor reviewed.
- **`institute_exports`** (migration `20261129160000_institute_exports`): a tenant table under
  forced RLS; `jantrik_app` SELECT, INSERT and UPDATE of the step columns only, no DELETE
  (history). One in progress per institute and one that did not fail per institute and day
  (partial unique indexes `institute_exports_one_in_progress`, `institute_exports_one_a_day`).
  CHECKs: exactly one requester (the owner, or a platform admin with the written request's
  reference, 3-500 characters), a READY export has its time, expiry, size, SHA-256 and counts, a
  failure is a code. The invoker trigger `institute_exports_guard` (pinned `search_path`):
  created QUEUED; QUEUED → RUNNING → READY → EXPIRED, or FAILED; a finished export's facts never
  change and its downloads only go up, only while READY and only for the signed-in person
  (`last_downloaded_by_id = app_current_user_id()`); READY → FAILED only as `KEY_ROTATED` or
  `FILE_LOST`. One READY export per institute (partial unique `institute_exports_one_ready`).
- **The platform's request** (`platform_request_institute_export(tenant, reason, ip)`, owned by
  `jantrik_platform`, EXECUTE for `jantrik_platform_app`; `platform_institute_exports(tenant)`
  lists metadata): `jantrik_platform` may read the metadata columns (never `sha256`) and insert
  a request that names a platform admin, never an owner's, and may fail a lost export as STALE
  and nothing else (policy `platform_fail_stale`: only a row QUEUED for 6 hours or RUNNING for 35
  minutes, only to `FAILED`/`STALE` with `finished_at` now). Audited in both logs. At most three
  tries a day, as for the owner.
- **One snapshot:** `TxOptions.snapshot` lets the export's job read every table in one
  REPEATABLE READ transaction (read-only, `TenantJobRunner.run(…, { snapshot: true })`), the only
  transaction of the app that is not READ COMMITTED (Querying → The isolation level, MD-31).
- Tests: `exit-classification.test.ts`, `exports-rls.test.ts`, the table list in
  `schema-safety.test.ts`.

### Institute exit X2a: the exit lifecycle and read-only (docs/exit.md)

Four migrations (band `202611302100xx`):

- `20261130210000_tenant_status_deleted`: `tenant_status` + `DELETED` (the purge's tombstone, X2b;
  nothing sets it yet), alone.
- `20261130210100_session_revoke_institute_archived`: `session_revoke_reason` +
  `INSTITUTE_ARCHIVED`, alone.
- `20261130210200_tenant_exits`: **`tenant_exits`**, a platform table (global, no RLS; classified
  `JANTRIK`, kept): `institute_id` → `tenants`, `requested_by` / `cancelled_by` / `deleted_by` →
  `platform_admins` (all RESTRICT), the reason, `access_ends_on`, `export_until`, `delete_after`,
  `archived_at` and the status it came from (`previous_status`, `previous_suspended_from`,
  `previous_suspended_at`), the cancel, and the purge's `deleted_at` and `certificate` (X2b).
  **One exit per institute that is not cancelled** (partial unique `tenant_exits_one_open`).
  CHECKs (null-safe): a reason of 3-500; `export_until >= access_ends_on + 30` (X-L);
  `delete_after >= export_until`; `archived_at` exactly with a previous status of TRIAL, ACTIVE or
  SUSPENDED (a suspension's details only after SUSPENDED); the cancel's three columns together; the
  purge only after read-only, never on a cancelled exit, a certificate only with it. Grants:
  `jantrik_app` none; `jantrik_platform` SELECT, INSERT and UPDATE of the cancel's columns
  (`platform_record_exit`, `platform_cancel_exit`, `platform_institute_exits`, platform.md);
  `jantrik_auth` SELECT of the dates and states (never the reason or who). `auth_my_institute_exit()`
  (jantrik_auth, run by `jantrik_app`, scoped by the context's institute): the open exit's dates, for
  the owners' notice.
- `20261130210300_exit_read_only`: the move to read-only. `auth_archive_due_exit(p_today)`
  (jantrik_auth, run by `jantrik_app`, scoped by the context's institute): when the institute's
  open exit's access has ended by `p_today` (the API's clock, as the receiver's `p_now`), from
  TRIAL, ACTIVE or SUSPENDED, once: `ARCHIVED` (no suspension left on the row), the previous status
  on the exit, and the sessions that have it selected of everyone but its active owners revoked as
  `INSTITUTE_ARCHIVED`; returns whether it moved and the revoked session ids.
  `auth_my_pending_exits()` (scoped by the verified person): their institutes with an exit not yet
  read-only, for the sign-in's check. **What jantrik_auth gained:** UPDATE of
  `tenants (status, suspended_from, suspended_at, updated_at)`, only from an open status INTO
  `ARCHIVED` (`auth_archive_only`), and UPDATE of `sessions (revoked_at, revoke_reason)`, only to
  revoke a live session as `INSTITUTE_ARCHIVED` (`auth_archive_only`); both RESTRICTIVE, so no
  permissive policy (`tenant_isolation`, `session_owner`) can widen what may change. Which sessions
  the permissive policies reach: the context institute's selected ones (`auth_archive`), and,
  since `session_owner` applies to every role, also the context person's own (the move runs with
  no person in its context, so in practice only the former). And SELECT and UPDATE of the exit's
  read-only columns, which no policy holds (`tenant_exits` has no RLS: the column grants, the
  function's body and the table's CHECK limit them). It cannot move an institute out of
  read-only, nor end a session except by revoking it as `INSTITUTE_ARCHIVED`.
- **Nothing is deleted.** The API's part of the move (devices deactivated, gateway accounts off,
  unsent SMS `CANCELLED`) is UPDATEs the app could already make.
- Tests: `exits.test.ts`, `exits-read-only.test.ts` (the policies as `jantrik_auth`, and the row
  count of every tenant table before and after the move), `exit-classification.test.ts`,
  `schema-safety.test.ts` (the pinned definer functions).

### Institute exit X3: retention of the SMS and audit logs (docs/exit.md)

One migration, `20261130220000_log_retention` (decisions X-J and X-K; the rules in
[exit.md](exit.md) → Retention). The limits are fixed in the database, so no caller can pass a
shorter period: SMS text 90 days, SMS row 13 months, audit entry 7 years (money and marks) or 2
years (`audit_two_year_entities()`), each from the row's `created_at` against `now()`: a row is
past its period once `created_at <= retention_cut(now(), period)`.

- **`retention_cut(p_now, p_period)`**: an immutable SQL function (not a definer, no table read)
  returning `p_now - p_period` on the UTC calendar or on Asia/Dhaka's, whichever is earlier, so a
  period never ends early on the institute's calendar or on UTC's (review round 2: UTC's alone
  removed an SMS made at 01:00 in Dhaka on 1 March 3 days early, 13 months later; and audit
  entries a day early at a leap year). At a month's end a row can go up to a day and 6 hours
  late in Dhaka, 3 days in UTC. The three functions, the three restrictive policies and the
  API's check after the run all call it; it is tested with fixed times. Asia/Dhaka is every
  institute's timezone today; another zone needs this function changed.

- **Four definer functions, owned by `jantrik_auth`, EXECUTE for `jantrik_app` only** (pinned
  `search_path`; not PUBLIC; the API and the worker share `jantrik_app`, there is no worker-only
  login):
  - `retention_sms_redact(p_max)`: at most `p_max` (1-10 000) SMS of the signed institute, 90 days
    old, not `QUEUED` or `HELD_OVER_LIMIT`, text not yet the marker: `body` becomes
    `[text removed after 90 days]`, `updated_at` now. Returns how many.
  - `retention_sms_delete(p_max)`: at most `p_max` SMS rows 13 months old, deleted.
  - `retention_audit_delete(p_max)`: at most `p_max` audit entries, first those 7 years old (every
    entity), then the two-year entities' 2 years old. Each step reads only what it deletes: the
    `(tenant_id, created_at)` index, and the new `(tenant_id, entity, created_at)` one, never the
    money entries it keeps.
  - Each raises 42501 without an institute context and 22023 for a `p_max` outside 1-10 000, and
    names the institute itself (`tenant_id = app_current_tenant_id()`) besides RLS. Each returns 0
    and removes nothing when that institute is `DELETED` (its tombstone: the purge owns its rows),
    whoever calls it (review round 2). Oldest first; a call is one batch, the API calls again while
    a call removes a whole batch.
  - `retention_institutes()`: every institute's id but the `DELETED` ones (the purge owns a
    tombstone's rows; `jantrik_auth` sees the `tenants` rows, `auth_lookup`), **only outside any
    context** (42501 inside an institute's or a person's);
    the daily job lists them first, then signs each in turn. The one function here not scoped to
    the context's institute. **Not a barrier against a request:** SQL in a request may set its
    own context to the empty one (`set_config('app.context', '', true)`) and then list every
    institute's id, so an SQL injection in any request could. Accepted (X3-c): ids only, and
    `auth_resolve_tenant` already turns any slug into its id (`log-retention.test.ts` pins it).
- **What `jantrik_auth` gained, each held by a RESTRICTIVE policy** (so neither these functions
  nor any other it owns can remove anything early; `tenant_isolation`, which applies to every role,
  keeps it to the signed institute): `sms_logs` SELECT of `(id, tenant_id, status, body,
created_at)`, UPDATE of `(body, updated_at)` only on rows 90 days old and not waiting to be sent,
  and only to the marker (`retention_redact_only`), DELETE only of rows 13 months old
  (`retention_delete_only`); `audit_logs` SELECT of `(id, tenant_id, entity, created_at)`, DELETE
  only of entries past their period (`retention_delete_only`).
- **`audit_two_year_entities()`**: an immutable SQL function (not a definer) returning the sorted
  list of entities kept 2 years; everything else is kept 7. It must equal `AUDIT_TWO_YEAR_ENTITIES`
  in [`src/exit/retention.ts`](../packages/db/src/exit/retention.ts) (tested); changing it is a new
  migration.
- **`jantrik_app` on `sms_logs`:** the table-wide UPDATE is replaced by UPDATE of `(status,
send_after, sent_at, cost_paisa, error, updated_at)`, what the API's sending and cancelling
  write. It can no longer change an SMS's text, number, key, purpose, segments or times: a
  backdated `created_at` would otherwise have the retention remove a recent row. Still no DELETE
  on either log, no UPDATE of `audit_logs`. A test that needs another column changed does it as
  the owner (`attendance-reports.e2e-spec.ts`).
- **Indexes:** `audit_logs (tenant_id, entity, created_at)` (the two-year step), and the partial
  `sms_logs_text_kept` on `(tenant_id, created_at) WHERE body <> '[text removed after 90 days]'`
  (the texts not yet removed: the redaction and the API's check read only these; the check names
  the marker as a literal so a cached plan can use it).
- **Not touched:** `platform_audit_logs`, `platform_sms_logs` (Jantrik's own, decision X3-f).
- Tests: `log-retention.test.ts` (every limit to the millisecond, inserting rows already old and
  calling the function in the same transaction, so `now()` is the same; `retention_cut` with fixed
  times, never early on either calendar; other institutes; a second run; batches; the privileges
  of both roles; the classification against the database's list and
  the database functions' own audit writes), `schema-safety.test.ts` (the pinned definer
  functions).

### Departments and the year calendar (build program item 1, docs/madrasa.md, docs/calendar.md)

One migration, `20261206200000_departments_and_year_calendar` (band `20261206200000`–`…299999`).
Two new tenant tables and one new global one; no policy, grant or function on an existing table
changes.

- **`departments`** (tenant): `code` (`UNIQUE (tenant_id, code)`), `name_bn`, `name_en`,
  `name_ar` (CHECK `departments_name_ar`: the rule of `class_levels.name_ar`, an Arabic letter and
  no Cc, Cf, Zl or Zp), `sort_order`, `source_template_id` → `template_departments`
  (`ON DELETE SET NULL`), `is_active`; `UNIQUE (tenant_id, id)`.
  - Forced RLS, the wrapped `tenant_isolation` policy; `SELECT, INSERT, UPDATE, DELETE` for the
    app (a department is deleted only while no class is in it: the API answers 409 `IN_USE` and
    the key below refuses it).
- **`class_levels.department_id`** (nullable): the composite key `(tenant_id, department_id)` →
  `departments (tenant_id, id)`, `ON DELETE RESTRICT`, so a class can never point at another
  institute's department; index `(tenant_id, department_id)`. The table's grants cover the column;
  `jantrik_admission`'s column grants on `class_levels` do not include it (unchanged).
- **`template_departments`** (global, per institute type; `GRANT SELECT` only, CHECK
  `template_departments_name_ar`): `UNIQUE (institute_type_id, code)` and
  `(institute_type_id, id)`. `template_class_levels.template_department_id` → it by the composite
  `(institute_type_id, template_department_id)` (`NO ACTION`, so a template class only names a
  department of its own type). Seeded by `templates.ts`; `provisionTenant()` copies the
  departments with new ids and sets each class's `department_id`.
- **`institute_types.academic_year_calendar`** (enum `academic_year_calendar`: GREGORIAN, HIJRI;
  `NOT NULL DEFAULT 'GREGORIAN'`): the type's default, as data (QAWMI HIJRI). The app's
  table-level SELECT covers it; it cannot write it.
- **`academic_year_settings`** (tenant, at most one row: `UNIQUE (tenant_id)`, plus
  `UNIQUE (tenant_id, id)`): `calendar`, `updated_by_id` → users (`ON DELETE SET NULL`). Written
  on an admin's first change of the year calendar; no row means the type's default (no backfill).
  Forced RLS, the wrapped policy; `SELECT, INSERT` and `UPDATE (calendar, updated_by_id,
updated_at)`; **no DELETE** (changes are audited as `academic_year_settings`). A table of its own
  rather than a column of `calendar_settings`, whose UPDATE is granted by column: a new column
  there would need a grant change on an existing table (decision QS-5).
- Exit: `departments` and `academic_year_settings` are INSTITUTE, `template_departments` JANTRIK
  (`src/exit/tables.ts`). Their audit entities (`department`, `academic_year_settings`) are kept
  7 years, the database's rule for an entity it does not list (QS-12, docs/exit.md).
- Tests: `packages/db/test/departments-rls.test.ts` (two institutes, no context, the cross-tenant
  key as the app, delete refused while in use, the code's uniqueness, the CHECKs, the templates
  read-only, QAWMI and school provisioning, `academic_year_settings`: one row, no DELETE, the
  column grants, the types' defaults); `schema-safety.test.ts` lists both tables;
  `madrasa-qawmi.test.ts` (the QAWMI classes in order).

### Daily lesson evaluation (build program item 2, docs/lesson-evaluation.md)

Two migrations (band `20261206210000`–`…219999`, #76), and a third for the platform's switch
(#77, Tier C). Two new tenant tables; no policy or grant on an existing table changes.

- `20261206210000_module_key_lesson_eval`: `module_key` + `LESSON_EVAL`, alone (a new enum value
  cannot be used in the transaction that adds it). No backfill: a missing `tenant_modules` row is
  "off". `platform_set_module` is not changed here (Tier C, DL-1). Never invoiced (the billing SQL
  prices only CORE, ATTENDANCE, FEES and EXAMS).
- `20261206210200_platform_module_lesson_eval` (#77, Tier C, DL-1): `platform_set_module`, the
  last definition in the chain, lists LESSON_EVAL after 2b's ATTENDANCE, FEES, EXAMS, HIFZ,
  DONATIONS and BOARDING (2b's body otherwise; CREATE OR REPLACE as `jantrik_platform` keeps its
  grants). An institute made before item 2 has no LESSON_EVAL row: the upsert creates it. Without
  this migration the module is on only where an institute is provisioned with it (the demo seed).
  **The rule for every later change:** a migration that redefines `platform_set_module` must carry
  every module of the latest definition (CREATE OR REPLACE replaces the whole list), and a PR that
  redefines it must be stacked on any open PR that also does, so the definitions apply in the order
  they were written and none drops another's module. `platform-institutes.test.ts` checks the
  function's list against `PLATFORM_MODULES`.
- `20261206210100_lesson_evaluation`: enum `lesson_mark` (GOOD, AVERAGE, WEAK, ABSENT) and:
  - **`subject_books`**: a subject's books. `subject_id` → `subjects (tenant_id, id)` (composite,
    `ON DELETE RESTRICT ON UPDATE RESTRICT`), `name_bn`, `name_en`, `name_ar`, `sort_order`,
    `is_active`. `UNIQUE (tenant_id, id)`, `UNIQUE (tenant_id, subject_id, id)` (the entries' key),
    `UNIQUE (tenant_id, subject_id, name_bn)`. CHECKs: `subject_books_name_bn` (1–80 characters
    after trimming), `subject_books_name_en` (NULL or 1–80), `subject_books_sort_order` (0–9999),
    `subject_books_name_ar` (the rule of `class_levels.name_ar`: an Arabic letter, no Cc, Cf, Zl or
    Zp). Grants `SELECT, INSERT` and `UPDATE (name_bn, name_en, name_ar, sort_order, is_active,
updated_at)`; **no DELETE** (deactivated instead; its subject never changes).
  - **`lesson_evaluations`**: one mark per student, subject, book (or none) and day: `student_id`,
    `section_id`, `class_level_id`, `subject_id`, `book_id` (nullable), `eval_date`, `mark`
    (nullable: cleared), `version`, `last_submission_id`, `updated_by_id` → users, timestamps.
    Composite keys, all RESTRICT: `(tenant_id, student_id)` → students;
    `(tenant_id, section_id, class_level_id)` → sections and `(tenant_id, subject_id,
class_level_id)` → subjects, so the subject is of the section's class; `(tenant_id, subject_id,
book_id)` → `subject_books (tenant_id, subject_id, id)`, so a book is of that subject (not
    checked when NULL). **One row per key:** partial unique `lesson_evaluations_one_per_subject`
    `(tenant_id, student_id, subject_id, eval_date) WHERE book_id IS NULL` and
    `lesson_evaluations_one_per_book` `(tenant_id, student_id, book_id, eval_date) WHERE book_id IS
NOT NULL`; a sheet (its students, the subject or book, the month) reads through them.
    Indexes `(tenant_id, section_id, subject_id, book_id, eval_date)` (the pickers' "no book
    (earlier)" probe, an index-only lookup; the section's key) and `(tenant_id, student_id,
eval_date)` (the guardian). No `(tenant_id, subject_id)` index: the subject's key check on a
    subject delete (only an unused one is deleted) reads the section index's tenant prefix,
    ~25 ms for a big madrasa's year of 1.8M marks (measured on a copy, as the migration notes).
    CHECK `lesson_evaluations_version`
    (≥ 1). Grants `SELECT, INSERT` and `UPDATE (mark, version, last_submission_id, updated_by_id,
updated_at)`: its student, section, subject, book and day never change; **no DELETE** (a clear
    keeps the row with `mark` NULL). The API locks a row `FOR NO KEY UPDATE` before a change.
  - Both forced RLS with the wrapped `tenant_isolation` policy (`(SELECT app_current_tenant_id())`).
- Label keys `book`, `lesson_mark_good`, `…_average`, `…_weak`, `…_absent` and their `…_short`
  forms: template labels for every institute type (`templates.ts`, upserted on deploy, copied by
  `provisionTenant()`), no backfill (the code's default is the fallback).
- Exit: both tables INSTITUTE (`src/exit/tables.ts`). Audit entities: `lesson_evaluation`
  (`MONEY_MARKS`, marks: 7 years) and `subject_book` (`NOT_YET_LISTED`: setup, 7 years until the
  database's two-year list names it, DL-10).
- Tests: `packages/db/test/lesson-eval-rls.test.ts` (two institutes, no context, every grant, no
  DELETE, one live row per key with and without a book, the composite keys across institutes and
  across subjects and classes, the CHECKs); `schema-safety.test.ts` lists both tables.

### The books (build program item 3a, docs/accounts.md)

Three migrations (band `20261206220000`–`…229999`), after #77 (merged; its
`20261206210200_platform_module_lesson_eval` runs first). Seven new tenant tables; no policy or
grant on an existing table changes. `20261206220100_accounts` was edited in place in review
rounds 1 and 2 of #78 (not on main yet): a database that applied an earlier version is made again
(a fresh database and `migrate deploy`), never patched.

- `20261206220000_module_key_accounts`: `module_key` + `ACCOUNTS`, alone. No backfill (a missing
  `tenant_modules` row is "off"); never invoiced (AC-2).
- `20261206220100_accounts`: enums `account_kind` (ASSET, LIABILITY, EQUITY, INCOME, EXPENSE),
  `account_book` (CASH, BANK), `voucher_type` (RECEIPT, PAYMENT, CONTRA, JOURNAL),
  `voucher_purpose` (ORDINARY, OPENING, FUND_TRANSFER), `voucher_side`, `voucher_status` and:
  - **`accounts_settings`** (one per institute): `books_start_date`, `lock_date` (NULL or from the
    start), `updated_by_id`. Grants `SELECT, INSERT`, `UPDATE (books_start_date, lock_date,
updated_by_id, updated_at)`. The start moves only while no voucher is live
    (`ACCOUNTS_START_FIXED`). (Phase 2 item 7c adds `financial_year_start_month` and its column
    grant: [below](#balance-sheet-and-cash-flow-phase-2-item-7c-docsaccountsmd).)
  - **`account_groups`**: names, kind, order, `system_key` (the default chart's). `UNIQUE
(tenant_id, id, kind)` for the accounts' key. DELETE granted (an unused one).
  - **`accounts`**: `code` (`^[0-9A-Z][0-9A-Z.-]{0,11}$`, unique), names, `kind`, `group_id` →
    `account_groups (tenant_id, group_id, kind)` (a group of its own kind), `book` (only for an
    ASSET), `system_key` (unique), `is_active`, `allow_overdraft` (default false; only on a BANK
    book other than the chart's mobile money account, never on an account with no book:
    `accounts_overdraft_bank`, its NULLs tested first; AC-27). DELETE granted, refused by `accounts_guard` for a
    system account (`ACCOUNT_SYSTEM`) and by the lines' key for a used one; kind, book and system
    key never change (`ACCOUNT_FIXED`); an asset, liability or equity account closes only at a
    balance of 0 (`ACCOUNT_NOT_EMPTY`; review round 2); an overdraft is taken back only while the
    account is at zero or more on every day (`ACCOUNT_OVERDRAWN`). `UPDATE` granted on `code`,
    the names, `group_id`, `is_active`, `allow_overdraft` and `updated_at` (phase 2 item 7c adds
    `cash_flow_class`: [below](#balance-sheet-and-cash-flow-phase-2-item-7c-docsaccountsmd)).
  - **`account_funds`**: names, `is_general` (one per institute, never closed or restricted),
    `restricted` (never lifted: `ACCOUNT_FUND_RESTRICTION_PERMANENT`), `is_active` (closes only
    when its money is 0: `ACCOUNT_FUND_NOT_EMPTY`), order. Partial uniques: one General fund, one
    open fund per Bangla name. No DELETE.
  - **`voucher_counters`**: `(tenant_id, type, year)`, `next_value`, `issued_xact xid8`
    (donations' pattern: `voucher_counters_step` lets it only start at 2 and go up by 1, and
    stamps the transaction; the deferred constraint trigger `voucher_counters_used` raises
    `VOUCHER_COUNTER_GAP` at commit unless a voucher holds the counter's last number).
  - **`vouchers`**: `type`, `purpose`, `year` (= the date's year), `number`, `voucher_date`,
    `narration` (`donation_name_ok`, 500), `client_request_id` (unique), `created_by_id`,
    `created_xact xid8`, `source_key` (3b's postings, `^[a-z][a-z-]{1,39}:<uuid>$`, unique),
    `reverses_id` (self, composite; only with a source key; unique per institute: a posted voucher
    is reversed once at most), `status`, `voided_*`. Unique `(tenant_id, type, year, number)`;
    partial unique: one live opening journal. Grants `SELECT, INSERT`,
    `UPDATE (status, voided_at, voided_by_id, void_reason, updated_at)`; no DELETE.
  - **`voucher_lines`**: `voucher_id`, `line_no` (1–200), `account_id`, `fund_id`, `side`,
    `amount_paisa` (1 to ৳1 crore), `note`. Composite keys to vouchers, accounts and funds, all
    RESTRICT. Grants `SELECT, INSERT` only.
  - All seven forced RLS with the wrapped `tenant_isolation` policy.
  - **Triggers** (invoker, `search_path` pinned): `vouchers_insert_guard` (created live; the books
    started, `VOUCHER_BEFORE_START`, `VOUCHER_LOCKED`; the opening journal dated the start,
    `VOUCHER_OPENING_DATE`; the number is the counter's, written in the same transaction,
    `VOUCHER_NUMBER_NOT_FROM_COUNTER`); `voucher_lines_insert_guard` (lines only in the voucher's
    own transaction; an open fund, then an open account, each read `FOR SHARE` so a close waits for
    the line's commit); `vouchers_void_only` (only a void, once, never of a posted voucher, never on
    a locked day, never with a line on a closed fund or account, `VOUCHER_VOID_CLOSED`, the funds
    and accounts read `FOR SHARE`); one function `vouchers_check()` behind three constraint
    triggers deferred to commit: `vouchers_check` (AFTER INSERT on vouchers),
    `vouchers_check_void` (AFTER UPDATE OF status) and `voucher_lines_check` (AFTER INSERT on
    voucher_lines, review round 1: a line added after `SET CONSTRAINTS ALL IMMEDIATE` ran the
    voucher's check is checked again). For a new voucher or line, the shape: at least two lines,
    numbered 1, 2, … without a gap (`VOUCHER_LINE_NUMBERS`; review round 2), **balanced in each
    fund**, the type's rule, the system accounts only in their own vouchers,
    the opening journal of assets, liabilities and equity only (`VOUCHER_OPENING_LINES`), a fund
    transfer of cash, bank and the fund transfers account only, in two funds or more, the money
    in total unchanged (`VOUCHER_TRANSFER_LINES`), a reversal the exact mirror of a live posted
    voucher that is no reversal itself (the same purpose, the type turned round, every
    account-and-fund sum of the two zero: `VOUCHER_REVERSAL`), nothing out of a restricted fund
    but by such a reversal. Then, from a void's check and from the check of the voucher's last
    line only (review round 2: each reads a whole history, so once per voucher; the last line's
    check runs when every line is in, and a line added later is the last again), **no fund below
    zero on any day** from the voucher's date for each fund the write lowers
    (`ACCOUNT_FUND_BALANCE_LOW` names the fund, the lowest money and the day), and **no cash or
    bank account below zero on any day** for each one it lowers that is not allowed an overdraft
    (`ACCOUNT_BOOK_BELOW_ZERO`; AC-27).
  - **One lock order** (AC-32): the request's advisory lock, the funds the write touches by id,
    then the accounts by id, then the counter, then the voucher's row (inserted, or updated by a
    void). The settings row is read `FOR SHARE` wherever a guard reads it (the insert and void
    guards; an opening journal replaced takes it at the void, before the counter): only share
    locks are taken on it, so its place does not matter. A fund or account the write lowers is
    written (`updated_at = updated_at`, so a REPEATABLE READ writer fails to serialize instead of
    reading an old balance); the others are read `FOR SHARE`. The API takes
    the fund and account locks before the counter, so the trigger's locks are already held; two
    vouchers written together (3b's posting: a payment and its gateway charge) take every lock of
    both before the first counter, then each one's counter and row in type order (AC-40).
  - `account_fund_money(uuid)`: a fund's money (cash and bank lines of live vouchers), the one
    definition the API and the trigger share; `account_fund_low(uuid, date)` and
    `account_book_low(uuid, date)`: the lowest running balance (and its day) of a fund's money or a
    cash or bank account from a date on, days before the date folded into it; `account_balance(uuid)`: an
    account's balance (debits less credits of live vouchers). All `SECURITY INVOKER`, granted to
    `jantrik_app` only.
- `20261206220200_platform_module_accounts`: `platform_set_module` lists ACCOUNTS after #77's
  list (LESSON_EVAL included), `CREATE OR REPLACE` as `jantrik_platform`.
- Provisioning copies the default chart and the General fund (`copyDefaultChart`); starting the
  books copies them for an institute made earlier.
- Exit: all seven INSTITUTE but `voucher_counters` (WORKING). Audit entities `voucher`, `account`,
  `account_group`, `account_fund`, `accounts_settings`: `MONEY_MARKS` (7 years).
- Tests: `packages/db/test/accounts-rls.test.ts`, `accounts-rules.test.ts`; `schema-safety.test.ts`
  lists the seven tables.

### Posting from fees and donations (build program item 3b, docs/accounts.md → Posting)

One migration, `20261206220300_accounts_posting`. Two new tenant tables; the books' own
`accounts_settings_guard` is replaced (`CREATE OR REPLACE`); no fees or donations table, policy or
grant changes. (Before review round 1 it also replaced `vouchers_check`; the reversal rule is 3a's
now, AC-31.) Edited in place in review round 2 of #80 (the held reasons): a database that applied
an earlier version must be recreated.

- Enums `posting_status` (POSTED, SKIPPED, HELD) and `posting_map_kind` (FEE_HEAD, FEE_FINES,
  METHOD, DONATION_FUND).
- **`accounts_postings`**: one row per money event, `source_key` unique per institute (CHECK
  `<source>:<uuid>`, e.g. `fee-payment:…`, `donation-transfer-void:…`), `event_day`,
  `amount_paisa` (> 0), `status`, `voucher_id` (unique; set exactly when POSTED), `reason` (NULL
  when POSTED; VOIDED or BEFORE_START when SKIPPED; LOCKED, FUND_BALANCE_LOW, BOOK_LOW (a cash or
  bank account below zero, 3a's AC-27), RESTRICTED (money out of a restricted fund), MAPPING or
  ERROR when HELD; a held row's `updated_at` is stamped at every failed try, and held ones are
  tried again least recently tried first, AC-39). Grants `SELECT, INSERT`,
  `UPDATE (status, voucher_id, reason, updated_at)`. Trigger
  `accounts_postings_guard`: a POSTED or SKIPPED row never changes (`POSTING_FINAL`); the source,
  day and amount never change (`POSTING_FIXED`); the voucher carries the row's own `source_key`
  (`POSTING_VOUCHER`).
- **`accounts_posting_maps`**: `kind`, `fee_head_id` / `donation_fund_id` / `method` (by kind;
  CHECK `accounts_posting_maps_shape`, the method one of the eight payment methods or `GATEWAY`, an
  online fee payment's), `account_id`,
  `fund_id`, `payout_account_id` (DONATION_FUND only). Partial unique indexes: one map per fee
  head, method and donation fund, one fines map, and a books fund linked to at most one donation
  fund. Grants `SELECT, INSERT`, `UPDATE (account_id, fund_id, payout_account_id, updated_at)`.
  Trigger `accounts_posting_maps_guard`: a map's source never changes, nor a donation fund's
  books fund (`POSTING_MAP_FIXED`).
- `accounts_settings.posting_cursor` (`timestamptz`, NULL until the first run; `UPDATE
(posting_cursor)` granted): events written before it have their rows; it stays at least 5 minutes
  behind the database's clock, and a run that stops early moves it up to the first event it left
  (the sources are read a page at a time by time, stream and row id; review round 2 of #80).
  `accounts_settings_guard` clears it when the books' start moves.
- The default chart (`accounts-chart.ts`, code data) gains 5205 payment gateway charges (an
  expense; 24 accounts). Books started before have none: the charge goes to other expenses.
- Vouchers keyed `fee-payment-charge:<payment id>` (an online payment's gateway charge) and
  `fee-payment-charge-void:<payment id>` have no posting row of their own: they are written and
  reversed in their payment's posting transaction, together with it (every fund and account lock
  of both before either's counter, then each one's counter and row in type order: the lock order
  of 3a's AC-32, as AC-40 extends it). The gateway's amounts are read through the payments module
  (`FeeOnlineHooks.chargesOf`), not from `payment_intents` by the fees reader.
- RLS forced on both (`tenant_isolation`); exit: both INSTITUTE (`source_key` a reviewed
  identifier); audit entity `accounts_posting_map`: `MONEY_MARKS`.
- Tests: `packages/db/test/accounts-posting-rls.test.ts`; `schema-safety.test.ts` lists both.

### Payroll (build program item 4a, docs/payroll.md)

Four migrations (band `20261207100000`–`…109999`), stacked on #80 (3b). Nine new tenant
tables; no policy or grant on an existing table changes.

- `20261207100000_module_key_payroll`: `module_key` + `PAYROLL`, alone. No backfill; never
  invoiced until self-serve step 2b (`UNPRICED_MODULES`).
- `20261207100100_payroll`: enums `payroll_component_kind` (EARNING, DEDUCTION, EMPLOYER),
  `payroll_calc` (FIXED, PERCENT_OF_BASIC), `payroll_payout_method` (CASH, BANK, BKASH, NAGAD,
  CHEQUE), `payroll_employee_status`, `payroll_run_kind` (MONTHLY, BONUS, SUPPLEMENTARY; BONUS is
  PY4's), `payroll_run_status` (DRAFT, APPROVED, CANCELLED), `payroll_payslip_status` (DRAFT,
  EXCLUDED, ISSUED, VOID), `payroll_line_source` (STRUCTURE, MANUAL, ARREARS, ADVANCE_RECOVERY)
  and:
  - **`payroll_settings`** (one per institute): `admins_approve`, `rounding` (TAKA, PAISA),
    `payslip_note`. Grants `SELECT, INSERT, UPDATE` (its columns).
  - **`payroll_components`**: names (Bangla unique), kind, calc, default amount or basis points,
    `system_key` (BASIC, ARREARS; 4b's ADVANCE_RECOVERY), `taxable`, `sort_order`, `is_active`.
    CHECKs: a calc's default only; BASIC a fixed earning, ARREARS an earning. No DELETE.
  - **`payroll_employees`** (one per staff profile on payroll): composite FK → `staff_profiles
(tenant_id, user_id)`, `employee_code` (`^[A-Z0-9][A-Z0-9-]{0,19}$`, unique), designation,
    `joined_on`, `left_on` (with `status` LEFT), `tin` (12 digits), the payout (`payout_method`
    and only its fields: bank, branch, account, 9-digit routing; a `+8801…` wallet),
    `account_changed_at`/`_by_id`. `UPDATE` on everything but the keys, the user and the creator.
    Trigger `payroll_employees_own_pay` (PY-5).
  - **`payroll_structures`** (a version from `effective_from`, the 1st of a month) and
    **`payroll_structure_lines`** (a component, an amount or basis points, exactly one):
    `SELECT, INSERT` only; lines only in the version's own transaction (`created_xact`,
    `PAYROLL_STRUCTURE_FROZEN`), the basic an amount (`PAYROLL_BASIC_AMOUNT`); own pay checked.
  - **`payroll_runs`**: kind, `period` (the 1st), title, status, computed, approved and cancelled
    stamps (CHECKed shapes). One live MONTHLY run a month: the partial unique
    `payroll_runs_one_monthly`. `payroll_runs_guard`: only a DRAFT changes, only to APPROVED or
    CANCELLED (`PAYROLL_RUN_FINAL`), approval by an OWNER or (with the setting) an ADMIN
    (`PAYROLL_APPROVER`) never holding their own payslip (`OWN_PAY`); deferred
    `payroll_runs_approved_check`: an approved run has no draft payslip left
    (`PAYROLL_RUN_NOT_ISSUED`).
  - **`payroll_payslips`** (one a run and employee): the totals (`net = gross - deductions`,
    none below 0), the shortfall, days paid of days in the month, the snapshots (code, names,
    designation, payout method, the account masked), `year`/`number` (only on ISSUED or VOID;
    unique a year), exclusion reason (only when EXCLUDED), issue and void stamps.
    `payroll_payslips_guard`: inserted or deleted only in a DRAFT run (the run read `FOR SHARE`);
    an ISSUED payslip takes a number below its counter's next value, moved in the same
    transaction (`PAYROLL_NUMBER_NOT_FROM_COUNTER`); an ISSUED or VOID one never changes
    (`PAYROLL_PAYSLIP_FROZEN`) except ISSUED → VOID, which touches only the void's columns.
  - **`payroll_payslip_lines`**: kind, source, component, labels, `amount_paisa` (what counts)
    and `wanted_paisa` (before the net-at-zero cut), basis points, `reason` (only and always on
    MANUAL, with its author), `arrears_period` (only on ARREARS, an earning); an
    ADVANCE_RECOVERY line is a deduction (4b adds its advance).
    Frozen with the payslip; own pay checked on a MANUAL insert and delete; from
    `20261207100250` only `amount_paisa` moves, in place, on a draft (the net-at-zero cut).
  - **`payroll_number_counters`** (series PAYSLIP, 4b's ADVANCE; a year): `next_value` (step
    trigger: starts at 2, +1, stamps `issued_xact`); deferred `payroll_number_counters_used`: the
    PAYSLIP numbers of the year are exactly 1 … next − 1, none skipped.
  - `payroll_own_pay_check(user)`: raises `OWN_PAY` when the request's user (P1-J8) is that user
    and not an ACTIVE OWNER of the institute. Invoker functions, pinned `search_path`, `REVOKE ALL
FROM PUBLIC`.
- `20261207100200_platform_module_payroll`: `platform_set_module` redefined (as
  `jantrik_platform`) with PAYROLL added to the list (ATTENDANCE, FEES, EXAMS, HIFZ, DONATIONS,
  BOARDING, LESSON_EVAL, ACCOUNTS, PAYROLL). Any other open branch that redefines it must be
  stacked on this one.
- `20261207100250_payroll_review` (review round 1 of #81; no table, column or backfill):
  `payroll_settings_guard` (only an ACTIVE OWNER changes `admins_approve`, `PAYROLL_OWNER_ONLY`);
  `payroll_runs_guard` again (the approver named is the person approving, an ACTIVE OWNER or,
  with the setting, an ACTIVE ADMIN: `PAYROLL_APPROVER`); `payroll_runs_approved_check` again (a
  CANCELLED run holds no ISSUED or VOID payslip, `PAYROLL_PAYSLIP_UNAPPROVED`); deferred
  `payroll_payslips_issued_check` (an ISSUED payslip's run is APPROVED; the employee row locked
  `FOR NO KEY UPDATE`, then one ISSUED payslip with a structure a person and month,
  `PAYROLL_PAID_TWICE`, and one ARREARS line on an ISSUED payslip a person and arrears month,
  `PAYROLL_ARREARS_TWICE`); `payroll_payslips_own_pay` (leaving out or putting back for a
  person's reason); `GRANT UPDATE (amount_paisa, updated_at)` on lines with
  `payroll_payslip_lines_amount` (nothing else moves, `PAYROLL_LINE_FIXED`; a draft only) and the
  deferred `payroll_payslip_lines_cut` (below what was wanted only at net 0, `PAYROLL_LINE_CUT`);
  `payroll_payslip_lines_guard` again (a draft payslip of a person not employed in its month goes
  with its manual lines, whoever computes). 4a's `payroll_number_counters_used` knows PAYSLIP
  numbers only (4b's `20261207100300` redefines it for ADVANCE).
- `20261207100260_payroll_review_arrears` (review round 2 of #81, PB-63; no table, column or
  backfill): `payroll_payslips_issued_check` again, with one rule more, `PAYROLL_ARREARS_PAID`: a
  month's pay from a structure is never issued while that month's arrears stand issued on another
  payslip of the person (a month voided and paid again would pay them twice).
- Exit: all nine INSTITUTE but the counter (WORKING); audit entities `payroll_settings`,
  `payroll_component`, `payroll_employee`, `payroll_structure`, `payroll_run`,
  `payroll_payslip`, `payroll_payslip_line`: `MONEY_MARKS`.
- Tests: `packages/db/test/payroll-rls.test.ts` and `payroll-guards-rls.test.ts` (as
  `jantrik_app`); `schema-safety.test.ts`,
  `provision.test.ts`, `platform-billing.test.ts` and `platform-institutes.test.ts` know PAYROLL.
- `20261207100300_payroll_payouts` (4b): enums `payroll_advance_kind` (ADVANCE, LOAN),
  `payroll_advance_status` (ACTIVE, SETTLED, VOID), `payroll_record_status` (ACTIVE, VOID).
  - **`payroll_advances`**: employee, kind, `amount_paisa`, `instalment_paisa` (an ADVANCE's is its
    amount), `first_period` (the 1st of the first month recovered), `given_on`, reason, `opening`
    and `opening_recovered_paisa` (below the amount), `year` + `number` (`ADV-YYYY-NNNN`, unique),
    status, `settled_at`, void fields. `payroll_advances_guard`: own pay; the number from the
    ADVANCE counter in the same transaction; only ACTIVE ↔ SETTLED and ACTIVE → VOID.
  - **`payroll_payouts`**: a payslip **or** an advance (exactly one), the employee, amount, method,
    `reference` (upper case; required unless CASH), `account_masked`, `paid_on`, who recorded it,
    `client_request_id` (unique) and `batch_id`, status and void fields. Unique
    `payroll_payouts_trxid` on (tenant, method, reference) for live BKASH and NAGAD payouts.
    `payroll_payouts_guard`: void only, once; the payslip ISSUED and the same person's; the advance
    ACTIVE and not an opening balance; own pay. Deferred `payroll_payouts_checked`: the payslip
    (`FOR NO KEY UPDATE`) is ISSUED and its live payouts are at most its net.
  - **`payroll_advance_repayments`**: advance, amount, method (CASH, BANK, BKASH, NAGAD; a reference
    for the wallets), `paid_on`, who, `client_request_id`, status and void fields; the same guard
    shape.
  - `payroll_payslip_lines.advance_id`: set exactly on ADVANCE_RECOVERY lines.
  - Deferred `payroll_advance_check(tenant, advance)` (from the advance, repayment and payout
    triggers, and on a payslip's status change): with the advance `FOR NO KEY UPDATE`, recovered =
    opening part + recovery lines on ISSUED payslips + live repayments; never above the amount
    (`PAYROLL_ADVANCE_OVER`), payouts never above it and none on an opening balance
    (`PAYROLL_OVERPAID`), SETTLED exactly when all is recovered (`PAYROLL_ADVANCE_STATUS`), VOID
    only with nothing recovered or paid (`PAYROLL_ADVANCE_RECOVERED`).
  - Redefined: `payroll_payslips_guard` (a payslip with a live payout is not voided:
    `PAYROLL_PAYSLIP_PAID`), `payroll_payslip_lines_guard` (`PAYROLL_RECOVERY_ADVANCE`),
    `payroll_number_counters_used` (counts ADVANCE numbers too).
  - Exit: the three tables INSTITUTE; audit entities `payroll_payout`, `payroll_advance`,
    `payroll_advance_repayment`: `MONEY_MARKS`. Tests: `packages/db/test/payroll-payouts-rls.test.ts`.
- `20261207100310_payroll_review_lines` (4b after review round 1 of #81): the lines guard once
  more, with both 4b's recovery rule and 4a's review exemption (a draft payslip of a person not
  employed in its month goes with its manual lines, whoever computes), since 4b's `100300`,
  applied after `100250`, had left the exemption out. No table, column or backfill.
- `20261207100320_payroll_payouts_review` (4b after review round 1 of #82, PB-46 to PB-52):
  `payroll_advances.client_request_id` (UUID, `UNIQUE (tenant_id, client_request_id)`; rows from
  before get a fresh one); the partial unique index `payroll_advance_repayments_trxid` (one live
  bKash or Nagad TrxID a method); CHECKs `payroll_payouts_wallet_trxid` and
  `payroll_advance_repayments_wallet_trxid` (`^[A-Z0-9]{8,20}$` for BKASH and NAGAD). Redefines
  `payroll_advance_check` (`PAYROLL_ADVANCE_UNPAID`: a live advance that is not an opening balance
  has live payouts of exactly its amount), `payroll_advances_guard` (`PAYROLL_OPENING_WHO`: an
  opening balance by an active OWNER, or an active ADMIN while no MONTHLY run is approved; own pay
  on a void), `payroll_payouts_guard` and `payroll_advance_repayments_guard` (own pay on a void)
  and the lines guard (`PAYROLL_RECOVERY_MONTHLY`). Tests:
  `packages/db/test/payroll-payouts-review.test.ts`.
- `20261207100330_payroll_payouts_review_2` (4b after review round 2 of #82, PB-78): redefines
  `payroll_advances_guard` only: an opening balance needs a person in the request
  (`PAYROLL_OPENING_WHO` when `app_current_user_id()` is null), and takes
  `pg_advisory_xact_lock_shared(hashtextextended('payroll-approve:' || tenant_id, 0))` (the lock
  approvals take exclusive) before it reads whether a MONTHLY run is approved. No table, column or
  backfill. Tests: `packages/db/test/payroll-payouts-review.test.ts`.
- `20261207100400_posting_map_kind_payroll` (4c): `posting_map_kind` + `PAYROLL_COMPONENT`,
  `PAYROLL_PAYABLE`, `PAYROLL_ADVANCES`, `PAYROLL_DEDUCTIONS`, alone (a new enum value cannot be
  used in the transaction that adds it).
- `20261207100500_payroll_posting` (4c, which fund pays it; docs/accounts.md → Posting from
  payroll):
  - `account_funds.pays_salaries` (boolean, default false; grant `UPDATE (pays_salaries)`): a
    restricted fund pays salaries only when it is on.
  - `payroll_employees.paying_fund_id` (NULL: the General fund; grant `UPDATE (paying_fund_id)`),
    `payroll_payslips.fund_id` and `fund_chosen` (grant `UPDATE (fund_id, fund_chosen)`; CHECK
    `payroll_payslips_fund_chosen`: chosen only with a fund) and `payroll_advances.fund_id` (the
    person's fund when given, kept): composite FKs → `account_funds (tenant_id, id)`, indexed. A
    payslip's fund is frozen with the payslip (the existing guard).
  - `payroll_fund_check(tenant, fund)` (invoker, pinned `search_path`, `REVOKE ALL FROM PUBLIC`):
    `PAYROLL_FUND_CLOSED`, `PAYROLL_FUND_RESTRICTED` (restricted without `pays_salaries`).
    Triggers `payroll_employees_fund` (insert, or a changed `paying_fund_id`) and
    `payroll_payslips_fund` (a chosen fund, when it is set or changed).
  - `accounts_posting_maps.payroll_component_id` (composite FK → `payroll_components`); the
    shape CHECK `accounts_posting_maps_shape` replaced (a component's map names only its component
    and account; each other payroll map only its account); partial uniques
    `accounts_posting_maps_payroll_component` (one a component) and
    `accounts_posting_maps_payroll_account` (one per other payroll kind); the guard
    `accounts_posting_maps_guard` replaced (the component never changes: `POSTING_MAP_FIXED`).
  - The default chart (data, `accounts-chart.ts`) gains 2002 salaries payable
    (`SALARIES_PAYABLE`) and 4302 salary deductions (`SALARY_DEDUCTIONS`): copied at provisioning
    and at a books start; no backfill of any institute's chart.
  - Exit: no new table; the new columns are exported with their tables. Tests:
    `packages/db/test/payroll-posting-rls.test.ts` (as `jantrik_app`).
- `20261207100510_payroll_posting_review` (4c, review round 1 of #84; no table changes):
  - `payroll_fund_check` replaced: a fund a DONATION_FUND posting map points at (holding a
    donation fund's money) pays salaries only with `pays_salaries` on, as a restricted one
    (`PAYROLL_FUND_DONATION`).
  - Trigger `payroll_advances_fund` (before insert; `payroll_advances_fund()`, invoker, pinned
    `search_path`, `REVOKE ALL FROM PUBLIC`): an advance's fund passes `payroll_fund_check` when it
    is given (its `fund_id` is never updated: no grant). Tests:
    `packages/db/test/payroll-posting-rls.test.ts`.

### The Hifz register (build program item 5, docs/hifz.md)

One migration, `20261207300000_hifz_register` (band `20261207300000`–`…309999`). Four new tenant
tables; no policy or grant on an existing table changes. Each is forced RLS with the wrapped
`tenant_isolation` policy, has `UNIQUE (tenant_id, id)`, composite keys `ON DELETE RESTRICT ON
UPDATE RESTRICT`, indexes leading with `tenant_id`, and **no DELETE**.

- **`hifz_lesson_prompts`** (lokma, লোকমা): one row per lesson (`UNIQUE (tenant_id, lesson_id)`;
  `(tenant_id, lesson_id)` → `hifz_lessons (tenant_id, id)`), `lokma` 0–99 (CHECK). **A table of
  its own because `hifz_lessons` grants UPDATE by column:** a new column there would need a grant
  change on an existing table (Tier C). A lesson without a row is "not recorded" (every lesson
  heard before item 5; no backfill). Grants `SELECT, INSERT` and `UPDATE (lokma, updated_at)`.
- **`hifz_tilawat_records`**: a student's tilawat and the ustad's remark of a day
  (`UNIQUE (tenant_id, student_id, record_date)`; index `(tenant_id, section_id, record_date)`;
  keys → students, sections; `recorded_by_id` → users). CHECKs: the span all NULL or both paras
  1–30 with pages 1–30 or NULL, in order (the lessons' rule); a remark of 1–300 characters;
  version ≥ 1. A cleared record keeps its row with everything NULL. Grants `SELECT, INSERT` and
  `UPDATE (para_from, page_from, para_to, page_to, remark, recorded_by_id, version,
last_submission_id, updated_at)`.
- **`hifz_shabina_weeks`**: a student's weekly shabina, stored by its Saturday
  (`UNIQUE (tenant_id, student_id, week_start)`; index `(tenant_id, section_id, week_start)`).
  CHECKs: `week_start` a Saturday (`extract(isodow FROM week_start) = 6`), `paras_set` 0–30
  (0: no shabina that week), `paras_recited` 0–`paras_set`, lokma and mistakes 0–999, a remark of
  1–300 characters, version ≥ 1. Grants `SELECT, INSERT` and `UPDATE (paras_set, paras_recited,
lokma, mistakes, remark, recorded_by_id, version, last_submission_id, updated_at)`.
- **`hifz_settings`**: at most one row per institute (`UNIQUE (tenant_id)`), `guardian_view`
  (default true), `updated_by_id` → users `ON DELETE SET NULL`. No row: the defaults (guardians
  see the Hifz pages). Grants `SELECT, INSERT` and `UPDATE (guardian_view, updated_by_id,
updated_at)`.
- The API writes a lesson's lokma under the lesson's own lock (`FOR NO KEY UPDATE`) and version;
  a tilawat, shabina or settings row is locked `FOR UPDATE` before a change.
- Exit: all four INSTITUTE (`src/exit/tables.ts`). Audit entities: `hifz_tilawat` and
  `hifz_shabina` (`MONEY_MARKS`, marks: 7 years), `hifz_settings` (`NOT_YET_LISTED`, HR-11); a
  lokma change is audited with its lesson (`hifz_lesson`).
- Tests: `packages/db/test/hifz-register-rls.test.ts` (two institutes, no context, every grant, no
  DELETE, one row per lesson, student-day, student-week and institute, the composite keys across
  institutes, the CHECKs); `schema-safety.test.ts` lists the four tables.

### Board registration (build program item 7, docs/plans/board-registration.md)

One migration, `20261207500000_board_registration` (band `20261207500000`–`…509999`). Five new
tenant tables; no policy, grant, column or function of an existing table changes (foreign keys
to `tenants`, `stored_files`, `class_levels`, `students` and `users` only). Each is forced RLS
with the wrapped `tenant_isolation` policy, has `UNIQUE (tenant_id, id)`, composite keys
`ON DELETE RESTRICT ON UPDATE RESTRICT`, indexes leading with `tenant_id`, and grants `SELECT,
INSERT, DELETE` with UPDATE by column. Text columns have the length and hidden-character CHECKs of
the shared rules; Arabic names (and the Arabic address) the Arabic-name rule of class levels; the
Ilhaq number, the markaz code and the registration number `^[A-Z0-9/-]{1,30}$`.

- **`exam_boards`**: the institute's own record of a board (BR-2): names in three scripts, a
  short name, the address in three scripts, `ilhaq_no`, the logo
  (`(tenant_id, logo_file_id, logo_file_kind)` → `stored_files (tenant_id, id, kind)` with
  `logo_file_kind` always `LOGO`, as the institute profile's logo; one board per file),
  `sort_order`, `is_active`; `UNIQUE (tenant_id, name_bn)` (BR-22).
- **`exam_board_marhalas`**: a board's marhalas (BR-3), `UNIQUE (tenant_id, board_id, name_bn)`,
  `class_level_id` → `class_levels` (the jamaat that usually sits it, optional), and
  `UNIQUE (tenant_id, board_id, id)` for the lists' key.
- **`board_exam_years`**: `hijri_year` 1400–1600 and `gregorian_year` 2000–2100,
  `UNIQUE (tenant_id, board_id, hijri_year)` and `UNIQUE (tenant_id, board_id, id)`.
- **`board_registration_lists`**: one per exam year and marhala
  (`UNIQUE (tenant_id, exam_year_id, marhala_id)`), both keys through `board_id` so they are of
  one board; the markaz,
  `registration_fee_paisa` and `exam_fee_paisa` (integers 0–`MAX_FEE_PAISA`; **information only**,
  never dues: nothing in Fees or the books reads them); `finalized_at` with `finalized_by_id` →
  users `ON DELETE SET NULL` (CHECK: no finalizer on a draft; a final list's finalizer may be
  deleted later). Created on the first write, never backfilled.
- **`board_candidates`**: a registered student (`(tenant_id, student_id)` → `students`), the
  list (`(tenant_id, exam_year_id, list_id)` → the list's `(tenant_id, exam_year_id, id)`, so the
  candidate's year is the list's), `serial_no` 1–9999, the form's own copy of the names and the
  birth date (BR-8; `students` and `guardians` are only read), `registration_no`, and the class,
  section and roll at registration (`class_name_bn`, `class_name_en`, `section_name`, `roll`,
  BR-21: copied once from the enrolment, no keys, all NULL or the class in both names).
  `UNIQUE (tenant_id, exam_year_id, student_id)` (one registration per student, board and year,
  BR-6), a partial unique on `(tenant_id, exam_year_id, registration_no)`, and
  `UNIQUE (tenant_id, list_id, serial_no) DEFERRABLE INITIALLY IMMEDIATE`: checked at the end of
  each statement, so a renumbering in one `UPDATE … FROM unnest(…)` passes through its own serials
  while two transactions still never commit one serial twice.
- The API locks the exam year's row (`FOR NO KEY UPDATE`) before any list or candidate write, so
  a year's registrations, reorders, removals and the lists' creation take turns; serials are
  computed after the lock (max + 1) and kept gap-free (BR-7). Deleting a year locks it
  `FOR UPDATE`.
- Exit: all five INSTITUTE (`src/exit/tables.ts`). Audit entities `exam_board`,
  `exam_board_marhala`, `board_exam_year`, `board_registration_list`, `board_candidate`, all
  `NOT_YET_LISTED` (BR-13).
- Tests: `packages/db/test/board-registration-rls.test.ts` (two institutes, no context, every
  grant, the CHECKs, the kind-bound logo key, the keys across institutes and boards, one
  registration per student and year, the serial key under two concurrent transactions and a
  renumbering in one statement); `schema-safety.test.ts` lists the five tables.

### The bazar ledger (build program item 8, docs/boarding.md)

Rules: [boarding.md](boarding.md) → The bazar ledger. Two migrations (band
`20261207600000`–`…609999`): `20261207600000_stored_file_kind_bazar_memo` adds `BAZAR_MEMO` to
`stored_file_kind` (alone: a new enum value cannot be used in the transaction that adds it), and
`20261207600100_bazar_ledger` adds two tenant tables and re-makes two CHECKs of `stored_files`. No
policy, grant, function or column of an existing table changes: the two `stored_files` CHECKs
(`stored_files_mime`, `stored_files_size`) are dropped and added again with one more kind (a JPEG
of at most 256 KB), every other kind's rule word for word, in one statement and `NOT VALID` (the
table's lock only briefly), then validated (a scan that lets reads and writes go on).

Both tables: forced RLS with the wrapped `tenant_isolation` policy, `UNIQUE (tenant_id, id)`,
composite keys `ON DELETE RESTRICT ON UPDATE RESTRICT`, indexes leading with `tenant_id`, no
DELETE grant.

- **`bazar_entries`**: `spent_on` (date), `category` (`bazar_category`: BAZAR, FUEL, STAFF,
  UTENSILS, OTHER), `items` (1–500 after trimming), `amount_paisa` (1–100 000 000), `method`
  (`bazar_payment_method`), `reference` (`^[A-Z0-9-]{3,30}$`, never for CASH), the buyer
  (`buyer_user_id` → users, or `buyer_name`: exactly one, `num_nonnulls`), `shop_name`, `note`,
  `recorded_by_id`, `recorded_on` (the API's today when written, BZ-16; CHECK
  `bazar_entries_recorded_on`: `spent_on` from the 1st of the month before it to it),
  `client_request_id` (unique per institute), and the void (`status`
  `bazar_entry_status`, `voided_at`, `voided_by_id`, `void_reason` 3–500: all or none, by
  CHECK). Every text has the hidden-character CHECK of the shared rules. Grants: `SELECT, INSERT`,
  and `UPDATE` of the void columns and `updated_at` only. Triggers (plain plpgsql, pinned
  `search_path`): `bazar_entries_insert_guard` (created live; `spent_on` and `recorded_on` never
  after the institute's today by the database's clock at the insert and the tenant's timezone,
  `BAZAR_ENTRY_FUTURE_DATE`, `BAZAR_ENTRY_RECORDED_FUTURE`)
  and `bazar_entries_void_only` (ACTIVE → VOID once, every other column unchanged, compared as
  jsonb, for every role: `BAZAR_ENTRY_VOID_ONLY`). The users key cannot tell a staff member from
  anyone else: the API checks the buyer's active staff membership (BZ-8).
- **`bazar_entry_photos`**: `entry_id`, the kind-bound file (`file_id`, `file_kind` always
  `BAZAR_MEMO` → `stored_files (tenant_id, id, kind)`), `position` 1–4 (unique per entry),
  `added_by_id`, `client_request_id` (unique per institute). Grants: `SELECT, INSERT` only, so a
  memo photo and its file are never changed or deleted. Trigger `bazar_entry_photos_insert_guard`
  locks the entry's row `FOR SHARE` and refuses a voided one (`BAZAR_PHOTO_ENTRY_VOID`): a void and a
  photo of one entry never cross (the API also locks the entry `FOR NO KEY UPDATE` first).
- Exit: both INSTITUTE (`src/exit/tables.ts`). Audit entity `bazar_entry`, `MONEY_MARKS` (kept 7
  years).
- Tests: `packages/db/test/bazar-rls.test.ts` (no context, two institutes, every grant, the
  CHECKs, the triggers, the photos' positions and kind-bound key, a photo racing a void both ways);
  `files-rls.test.ts` (the memo's mime and cap); `schema-safety.test.ts` lists the two tables.

### The class routine (build program item 9, docs/plans/class-routine.md)

One migration, `20261207700000_class_routine` (band `20261207700000`–`…709999`). Four new
tenant tables and the enum `routine_period_kind` (CLASS, BREAK); no policy, grant, column or
function of an existing table changes (foreign keys to `tenants`, `academic_years`, `shifts`,
`sections`, `subjects` and `users` only). Each is forced RLS with the wrapped
`tenant_isolation` policy, has `UNIQUE (tenant_id, id)`, composite keys `ON DELETE RESTRICT ON
UPDATE RESTRICT`, indexes leading with `tenant_id`, and grants `SELECT, INSERT, DELETE` with
UPDATE by column. Text columns have the length and hidden-character CHECKs of the shared rules.

- **`class_rooms`**: the routine's own room list (RT-7, not the exam seating rooms): `name`
  (1–60), `capacity` (NULL or 1–999), `sort_order`, `is_active`; `UNIQUE (tenant_id, name)`.
  UPDATE on `name, capacity, sort_order, is_active`. A room in use is deactivated (the cells' key
  refuses its deletion).
- **`routine_versions`**: an academic year's routine from `valid_from` until the day before the
  next version's date, or the year's end (RT-2); `note` (NULL or 1–100), `created_by_id` →
  users `ON DELETE SET NULL`. `UNIQUE (tenant_id, academic_year_id, valid_from)`. UPDATE on
  `note` only: the date never changes.
- **`routine_periods`** (the bell, RT-3): `kind`, `label` (NULL or 1–40), `shift_id` →
  `shifts` (none: every section), `start_time` and `end_time` (`time(0)`, the institute's wall
  clock; CHECKs: start before end, whole minutes). `UNIQUE (tenant_id, version_id, id)` is the
  cells' key. UPDATE on `label, shift_id, start_time, end_time`: a period's version and kind never
  change (a kind changed in the bell is a new period). The constraint trigger
  **`routine_periods_no_overlap`** (`DEFERRABLE INITIALLY IMMEDIATE`, invoker, pinned
  `search_path`) locks the version's row (`FOR NO KEY UPDATE`) and refuses a period that shares a
  minute with another of its version (SQLSTATE `23P01`, `ROUTINE_PERIOD_OVERLAP`); touching ends
  are allowed. The bell's save defers it to the end of its writes, so a whole bell moved by ten
  minutes is checked once.
- **`routine_entries`** (the cells, RT-5): `weekday` (ISO 1–7), `subject_id` (optional; through
  `(tenant_id, subject_id, class_level_id)`, so of the section's class), `teacher_id` → users
  (optional), `room_id` → `class_rooms` (optional), `note` (NULL or 1–60); CHECK: a subject or a
  note. The period through `(tenant_id, version_id, period_id)` (a cell's period is of its own
  version). **The three conflict keys (RT-8):** `routine_entries_section_slot`
  `(tenant_id, period_id, weekday, section_id)`, `routine_entries_teacher_slot`
  `(tenant_id, period_id, weekday, teacher_id)` and `routine_entries_room_slot`
  `(tenant_id, period_id, weekday, room_id)`; a period belongs to one version, so each is per
  version, and NULL teachers and rooms never clash. UPDATE on `subject_id, teacher_id, room_id,
note`: a cell's slot never changes.
- **`routine_substitutions`** (workload item 8, migration `20261213160000_routine_substitutions`,
  [routine.md](routine.md#substitutes-workload-item-8)): a substitute for one cell on one date. The
  cell's id is kept without a foreign key (routine edits delete cells), with its section
  (`(tenant_id, section_id)`) and the period's times. The absent teacher, the substitute and who
  assigned it point to users. One per cell and date (`(tenant_id, date, entry_id)`), and a
  substitute is in one place per period: `(tenant_id, date, substitute_id, start_time)` is the
  backstop, and the API checks overlapping times under a per-date lock, since a bell can move.
  CHECKs: not the absent teacher, end after start, a note of 1–200 plain characters (the
  routine's hidden-character rule). RLS is forced. Grants: SELECT, INSERT and DELETE (the office removes), and UPDATE
  of the substitute, the note and who/when only. Exit: `institute`. Tests:
  `packages/db/test/routine-substitutions-rls.test.ts`.
- The API takes the version's row lock (`FOR NO KEY UPDATE`) before any write of a version's
  bell or cells, so its own clash check (`routineConflicts`) is exact; a writer that still loses
  a race to a key gets the same 409 `ROUTINE_CONFLICT`.
- Exit: all four INSTITUTE (`src/exit/tables.ts`). Audit entities `class_room`,
  `routine_version`, `routine_bell` and `routine_week`, all `NOT_YET_LISTED` (RT-12).
- Tests: `packages/db/test/routine-rls.test.ts` (two institutes, no context, every grant, the
  CHECKs, the keys across institutes, versions and classes, RESTRICT deletes, the three conflict
  keys each also under two concurrent transactions, the bell's overlap trigger: touching allowed,
  a whole bell moved in one deferred save, two concurrent overlapping inserts);
  `schema-safety.test.ts` lists the four tables.

### Staff leave (build program item 10a, docs/staff-leave.md)

One migration, `20261207800000_staff_leave` (band `20261207800000`–`…809999`). Two new tenant
tables and the enum `staff_leave_status` (PENDING, APPROVED, REFUSED, CANCELLED, WITHDRAWN); no
policy, grant, column or function of an existing table changes (foreign keys to `tenants`,
`staff_profiles` and `users` only). Both are forced RLS with the wrapped `tenant_isolation`
policy, have `UNIQUE (tenant_id, id)`, composite keys `ON DELETE RESTRICT ON UPDATE RESTRICT`,
indexes leading with `tenant_id`, and **no DELETE grant**: a type is retired, an application
refused, cancelled or withdrawn, and both stay as the record (SL-4). Texts have the length and
hidden-character CHECKs of the shared rules.

- **`staff_leave_types`**: `name_bn` (1–40, `UNIQUE (tenant_id, name_bn)`), `name_en` (NULL or
  1–40), `yearly_days` (NULL: no limit, or 0–366 working days a calendar year, SL-2),
  `paid`, `sort_order` (0–999), `is_active`. UPDATE on every one of those.
- **`staff_leave_applications`**: the person through `(tenant_id, user_id)` → `staff_profiles`
  (this institute's staff), the type through `(tenant_id, leave_type_id)`, `from_date` ≤
  `to_date` (at most 366 days), `reason` (3–500), `applied_by_id` → users (the person, or an
  owner or admin for them), `client_request_id` (`UNIQUE (tenant_id, client_request_id)`,
  SL-17), `status`; the decision (`decided_by_id`, `decided_at`, `decision_note`), a cancel
  request (`cancel_requested_at`, `cancel_request_reason`, `cancel_declined_at`,
  `cancel_declined_by_id`, `cancel_decline_note`), the end (`closed_by_id`, `closed_at`,
  `close_reason`) and `decision_seen_at` (SL-13). CHECKs tie each status to its columns (a
  decision only once decided; an end only when cancelled or withdrawn; a refusal's and a
  withdrawal's text required) and **`staff_leave_applications_not_own`: nobody decides their
  own application**, answers its cancel request or ends it after a decision (SL-9); only a pending
  one is ended by its applicant. UPDATE only on the decision, request,
  end and seen columns and `updated_at`: what was applied for never changes.
- **Triggers** (invoker, pinned `search_path`): `staff_leave_applications_insert_guard` (created
  PENDING with no decision) and `staff_leave_applications_update_guard` (what was applied for
  never changes; the status moves only PENDING → APPROVED, REFUSED or CANCELLED and APPROVED →
  WITHDRAWN or CANCELLED; a decision and an end are written once; a final application changes
  no more but its `decision_seen_at`; **an approval takes the person's advisory lock
  `'staff-leave:' || tenant || ':' || user` and refuses another approved leave of theirs over
  the same days**, SL-7, without btree_gist). The API takes the same lock before applying and
  approving, and an application's row `FOR UPDATE` before any change.
- Staff attendance reads the approved leaves (`StaffLeaveCalendar` in the API); it writes no
  `staff_attendance_days` for them (SL-12).
- Exit: both INSTITUTE (`src/exit/tables.ts`). Audit entities `staff_leave_type` and
  `staff_leave_application`, both `NOT_YET_LISTED` (SL-14: 7 years until listed; leave may count
  for pay).
- Tests: `packages/db/test/staff-leave-rls.test.ts` (two institutes, no context, every grant,
  the composite keys across institutes, the CHECKs, the triggers, two concurrent overlapping
  approvals: one wins); `schema-safety.test.ts` lists both tables.

### The class diary (build program item 10b, docs/diary.md)

Rules: [diary.md](diary.md); the plan [plans/homework-diary-hw1.md](plans/homework-diary-hw1.md).
Three migrations (band `20261207900000`–`…909999`); the third is Tier C. One new tenant table; no
policy, grant, column or function of an existing table changes.

- `20261207900000_module_key_diary`: `module_key` + `DIARY`, alone (a new enum value cannot be used
  in the transaction that adds it). No backfill: a missing `tenant_modules` row is "off". Never
  invoiced until self-serve step 2b (`UNPRICED_MODULES`).
- `20261207900200_platform_module_diary` (Tier C): `platform_set_module` from its latest definition
  (payroll's, `20261207100200`) with DIARY added to the list, its body otherwise word for word
  (CREATE OR REPLACE as `jantrik_platform` keeps its owner and grants). The rule of the lesson
  evaluation's switch holds: every module of the latest definition is carried, and this PR is
  stacked on the open PRs that redefine it. `platform-institutes.test.ts` checks the list against
  `PLATFORM_MODULES`.
- `20261207900100_diary_entries`: enums `diary_entry_kind` (HOMEWORK, CLASSWORK) and
  `diary_entry_status` (LIVE, WITHDRAWN), and **`diary_entries`**: one entry of a section's diary.
  `section_id` and `class_level_id` → `sections (tenant_id, id, class_level_id)`; `subject_id`
  (NULL: the general note) → `subjects (tenant_id, id, class_level_id)`, so a subject is of the
  section's class (not checked when NULL); `created_by_id`, `updated_by_id`, `withdrawn_by_id` →
  users; all `ON DELETE RESTRICT ON UPDATE RESTRICT`. `entry_date`, `kind`, `body`, `due_on`,
  `status`, `withdrawn_at`, `withdrawn_reason`, `edited_at`, `version`, `last_submission_id`,
  timestamps. `UNIQUE (tenant_id, id)`.
  - **One live entry per section, subject, day and kind:** partial unique indexes
    `diary_entries_one_live_subject` `(tenant_id, section_id, subject_id, entry_date, kind) WHERE
status = 'LIVE' AND subject_id IS NOT NULL` and `diary_entries_one_live_general` `(tenant_id,
section_id, entry_date, kind) WHERE status = 'LIVE' AND subject_id IS NULL` (two indexes, as
    `lesson_evaluations`: Prisma's schema cannot state `NULLS NOT DISTINCT`). A withdrawn entry frees
    its key. Index `(tenant_id, section_id, entry_date)` for the day, the week, the guardian and the
    overview.
  - **CHECKs:** `diary_entries_body` (1–2000 characters with a non-space one),
    `diary_entries_due` (NULL, or HOMEWORK with `entry_date < due_on <= entry_date + 30`),
    `diary_entries_withdrawn` (WITHDRAWN exactly when the time, the person and a reason of 3–300
    characters after trimming are set), `diary_entries_version` (≥ 1).
  - **Triggers** (plain plpgsql, pinned `search_path`, EXECUTE revoked from PUBLIC):
    `diary_entries_insert_guard` (created LIVE at version 1, `DIARY_ENTRY_CREATED_LIVE`; never dated
    after the institute's today by the database's clock and the tenant's timezone,
    `DIARY_ENTRY_FUTURE_DATE`) and `diary_entries_update_guard` (a withdrawn entry never changes,
    `DIARY_ENTRY_WITHDRAWN`; its section, class, subject, day, kind, author and creation time never
    change, `DIARY_ENTRY_FIXED`; for every role, raw SQL too).
  - Forced RLS with the wrapped `tenant_isolation` policy. Grants `SELECT, INSERT` and `UPDATE
(body, due_on, status, withdrawn_at, withdrawn_by_id, withdrawn_reason, updated_by_id, edited_at,
version, last_submission_id, updated_at)`; **no DELETE** (withdrawn, never deleted). The API
    locks the key's live entry `FOR NO KEY UPDATE` (with a 5 s `lock_timeout`) before a change.
- Label keys `diary_homework` and `diary_classwork`: template labels for every institute type
  (upserted on deploy, copied by `provisionTenant()`), no backfill (the code's default is the
  fallback).
- Exit: INSTITUTE (`src/exit/tables.ts`). Audit entity `diary_entry`, `NOT_YET_LISTED` (7 years
  until the database's two-year list names it); the body is never in the audit, only its length.
- Tests: `packages/db/test/diary-rls.test.ts` (two institutes, no context, every grant, no DELETE,
  one live entry per key with and without a subject, the composite keys across institutes and
  classes, the CHECKs, the triggers); `platform-institutes.test.ts` and `platform-billing.test.ts`
  (the switch, no invoice line); `schema-safety.test.ts` lists the table.
- **Diary photos** (diary item 11, DI-1, [plans/diary-item-11.md](plans/diary-item-11.md)):
  `20261213190000_stored_file_kind_diary_image` adds `DIARY_IMAGE` to `stored_file_kind` alone
  (`ADD VALUE IF NOT EXISTS`); `20261213190100_diary_entry_images` adds **`diary_entry_images`**:
  `entry_id` → `diary_entries (tenant_id, id)`, the kind-bound file (`file_id`, `file_kind`
  always `DIARY_IMAGE` → `stored_files (tenant_id, id, kind)`), `position` 1–3 (unique per entry),
  `added_by_id` → users, `created_at`; `UNIQUE (tenant_id, file_id, file_kind)` (a file used once).
  CHECKs `diary_entry_images_file_kind`, `diary_entry_images_position`. Forced RLS, the wrapped
  `tenant_isolation` policy; grants `SELECT, INSERT, DELETE` (no UPDATE: a photo is replaced by a
  new row). The `stored_files_mime` and `stored_files_size` CHECKs gain `DIARY_IMAGE` (a JPEG of at
  most 256 000 bytes), every other kind's rule word for word, added `NOT VALID` and validated. Exit:
  INSTITUTE. Tests: `diary-images-rls.test.ts`, `files-rls.test.ts` (the caps),
  `schema-safety.test.ts` lists the table.
- **Homework checks** (diary item 11, DI-2, [plans/diary-item-11.md](plans/diary-item-11.md)):
  `20261213200000_diary_checks` adds the enum `diary_check_status` (DONE, PARTLY, NOT_DONE,
  EXCUSED), a unique index `(tenant_id, id, kind)` on `diary_entries` (an index only, no grant),
  **`diary_check_sheets`** (one per homework: `entry_id` + `entry_kind` →
  `diary_entries (tenant_id, id, kind)`, `entry_kind` CHECK `HOMEWORK`; `version` ≥ 1,
  `last_submission_id`, `checked_by_id` → users, `checked_at`; unique per entry) and
  **`diary_checks`** (`sheet_id` → the sheet, `student_id` → `students (tenant_id, id)`, `status`,
  `note` CHECK: none, or 1–200 characters, trimmed, without the hidden characters; unique per sheet
  and student). Forced RLS and the wrapped `tenant_isolation` policy on both. Grants: sheets
  `SELECT, INSERT` + `UPDATE (version, last_submission_id, checked_by_id, checked_at, updated_at)`
  (never deleted); checks `SELECT, INSERT, DELETE` (a student who left the roster) +
  `UPDATE (status, note, updated_at)`. Exit: INSTITUTE; the audit entity `diary_check` is
  NOT_YET_LISTED in the retention list. Tests: `diary-checks-rls.test.ts`,
  `schema-safety.test.ts` lists both tables.
- **Diary settings** (diary item 11, DI-3a, [plans/diary-item-11.md](plans/diary-item-11.md)):
  `20261213210000_diary_settings` adds **`diary_settings`**, at most one per institute
  (`tenant_id` unique): `evening_sms` (default false), `evening_time` (text, default `17:00`),
  `version`, `updated_by_id` → users. CHECKs `diary_settings_evening_time` (`HH:MM`, from 08:00 to
  20:00: an hour before quiet hours) and `diary_settings_version` (≥ 1). Forced RLS and the wrapped
  `tenant_isolation` policy; grants `SELECT, INSERT` + `UPDATE (evening_sms, evening_time, version,
updated_by_id, updated_at)`, no DELETE. Exit: INSTITUTE; the audit entity `diary_settings` is
  NOT_YET_LISTED in the retention list. Tests: `diary-settings-rls.test.ts`,
  `schema-safety.test.ts` lists it.
- **The evening SMS runs** (diary item 11, DI-3b): `20261213220000_sms_purpose_diary_digest` adds
  `DIARY_DIGEST` to `sms_purpose` alone (`ADD VALUE IF NOT EXISTS`);
  `20261213220100_diary_digest_runs` adds the enum `diary_digest_outcome` (SENT, NOTHING_TO_SEND,
  FAILED_OVER_CAP, EXPIRED) and **`diary_digest_runs`**: one per institute and day
  (`UNIQUE (tenant_id, run_date)`), `outcome`, `phones`, `queued`, and for FAILED_OVER_CAP alone
  `needed` and `cap_left`. CHECKs `diary_digest_runs_counts` (≥ 0, `queued ≤ phones`),
  `diary_digest_runs_over_cap` (the cap's numbers exactly for FAILED_OVER_CAP, `needed > cap_left
≥ 0`), `diary_digest_runs_queued` (nothing queued unless SENT). Forced RLS and the wrapped
  `tenant_isolation` policy; grants `SELECT, INSERT` only (a run is never changed or deleted).
  Exit: INSTITUTE. Tests: `diary-digest-runs-rls.test.ts`, `schema-safety.test.ts` lists it.
- **Diary reads** (diary item 11, DI-3c): `20261213230000_diary_reads` adds **`diary_reads`**, as
  `notice_reads`: `entry_id` → `diary_entries (tenant_id, id)`, `user_id` → users, `read_at`;
  `UNIQUE (tenant_id, entry_id, user_id)`, an index on `(tenant_id, user_id)`. Forced RLS, the
  wrapped `tenant_isolation` policy and the restrictive `diary_reads_own_insert` (a read only for
  oneself: `user_id = app_current_user_id()`); grants `SELECT, INSERT` (history). Exit: INSTITUTE.
  Tests: `diary-reads-rls.test.ts`, `schema-safety.test.ts` lists it.

### The invigilation roster (workload item 9, docs/exams.md → Invigilation)

One migration, `20261213170000_exam_invigilations`. One new tenant table and the enum
`invigilation_role` (CHIEF, ASSISTANT); no policy, grant, column or function of an existing table
changes. Forced RLS with the wrapped `tenant_isolation` policy, `UNIQUE (tenant_id, id)`, indexes
leading with `tenant_id`.

- **`exam_invigilations`**: `exam_id` (composite key to `exams`, `ON DELETE CASCADE`: an exam
  deleted while being set up takes its roster), `date`, `start_time` ("HH:MM" CHECK, as
  `exam_subjects.start_time`), `room_id` (composite key to `exam_rooms`, RESTRICT), `teacher_id`
  (global `users`, RESTRICT; the service checks an active membership), `role`, `by_hand`,
  `assigned_by_id` (SET NULL). `UNIQUE (tenant_id, exam_id, date, start_time, teacher_id)`: one
  room per teacher per sitting; the partial unique `exam_invigilations_one_chief` keeps one chief
  per room and sitting. A teacher's duties in two exams at the same time are refused by the API
  under a per-institute advisory lock. Grants: `SELECT, INSERT, DELETE`, and UPDATE on
  `teacher_id, role, by_hand, assigned_by_id, updated_at` only: a duty's exam, sitting and room
  never change. Export class `institute`; audit entity `exam_invigilation` is NOT_YET_LISTED
  (7 years until the two-year list is migrated). Tests: `exam-invigilations-rls.test.ts`.

### The report card comment bank (workload item 10a, docs/exams.md → The comment bank)

One migration, `20261213180000_exam_remark_snippets`. One new tenant table; no policy, grant,
column or function of an existing table changes. Forced RLS with the wrapped `tenant_isolation`
policy, `UNIQUE (tenant_id, id)`.

- **`exam_remark_snippets`**: `language` (CHECK `bn` or `en`), `text` (1–200 characters with the
  routine's hidden-character CHECK), `sort_order` (CHECK ≥ 0), `is_active`;
  `UNIQUE (tenant_id, language, text)`. Grants: `SELECT, INSERT`, and UPDATE on `text,
sort_order, is_active, updated_at` only: the language never changes and nothing is deleted
  (the defaults are added once, when the institute has no row). Export class `institute`; audit
  entity `exam_remark_snippet` is NOT_YET_LISTED. Tests: `exam-remark-snippets-rls.test.ts`.

### Self-serve UX (phase 2 item 1, docs/platform.md → Self-serve)

One migration, `20261218071954_self_serve`. Two new tenant tables and the enum
`module_trial_request_status` (OPEN, CLOSED); no policy, grant, column or function of an existing
table changes (the trial banner reads `tenants` and `tenant_subscriptions` with the SELECT grants
they have). Forced RLS with the wrapped `tenant_isolation` policy, `UNIQUE (tenant_id, id)`.

- **`setup_checklist_states`**: one row per institute (`UNIQUE (tenant_id)`), `hidden_at`. Grants:
  `SELECT, INSERT`, and UPDATE on `hidden_at, updated_at` only; no DELETE. Export class `working`;
  audit entity `setup_checklist` is NOT_YET_LISTED.
- **`module_trial_requests`**: `module_key` (the `module_key` enum, CHECK not CORE), `status`
  (default OPEN), `requested_by_id` (global `users`, RESTRICT), `module_off_since` (the module's
  `tenant_modules.updated_at` when asked, or the institute's `created_at` without a row). The
  partial unique `module_trial_requests_one_open` on `(tenant_id, module_key, module_off_since)`
  keeps one OPEN request per module and off-period. A request from before the module was switched
  on and off again does not block a new one, and the API no longer counts it. Grants: `SELECT, INSERT`
  only: the institute cannot change or withdraw a request (closing one is the platform's: phase 2
  item 7b gives `jantrik_platform` column SELECT, `UPDATE (status, updated_at)` and the policies
  `platform_read` and `platform_update`, whose check allows only CLOSED; see Support tickets).
  Export class `institute` (`module_key` reviewed); audit entity `module_trial_request` is
  NOT_YET_LISTED.
- Tests: `self-serve-rls.test.ts`.

### The question bank (phase 2 item 2a, docs/exams.md → The question bank)

Two migrations: `20261218111041_stored_file_kind_question_image` adds `QUESTION_IMAGE` to
`stored_file_kind` alone (`ADD VALUE IF NOT EXISTS`); `20261218111151_question_bank` adds the enums
`question_kind` (MCQ, CQ) and `question_difficulty` (EASY, MEDIUM, HARD) and two tenant tables. No
policy, grant, column or function of an existing table changes; the `stored_files_mime` and
`stored_files_size` CHECKs gain `QUESTION_IMAGE` (a PNG or a JPEG of at most 256 000 bytes), every
other kind's rule word for word, added `NOT VALID` and validated. Forced RLS with the wrapped
`tenant_isolation` policy and `UNIQUE (tenant_id, id)` on both.

- **`question_chapters`**: `subject_id` → `subjects (tenant_id, id)`, `name`, `sort_order`;
  `UNIQUE (tenant_id, subject_id, name)` and `UNIQUE (tenant_id, id, subject_id)` (what a
  question's chapter key points at). CHECKs `question_chapters_name` (1–100 characters, trimmed,
  something besides spaces, no control or direction-override character) and
  `question_chapters_sort_order` (≥ 0). Grants `SELECT, INSERT, DELETE` and `UPDATE (name,
sort_order, updated_at)`: a chapter's subject never changes.
- **`questions`**: `subject_id` → `subjects`; `chapter_id` (NULL: no chapter) with `(tenant_id,
chapter_id, subject_id)` → `question_chapters (tenant_id, id, subject_id)`, so the chapter is
  always one of the question's own subject and a chapter with questions cannot be deleted; `kind`,
  `language`, `stem`, `statements`, `options`, `answer`, `explanation`, `cq_template`, `parts`
  (jsonb), the kind-bound picture (`picture_file_id`, `picture_file_kind` always `QUESTION_IMAGE` →
  `stored_files (tenant_id, id, kind)`, unique: a file used once), `difficulty`, `tags` (text[],
  NOT NULL), `created_by_id`, `updated_by_id`, `archived_by_id` → users, `archived_at`, `version`;
  every key `ON DELETE RESTRICT ON UPDATE RESTRICT`. Index `(tenant_id, subject_id, chapter_id)`.
  - **CHECKs:** `questions_shape` (an MCQ: four string options, `answer` 0–3, no or 2–5 string
    statements, no template or parts; a CQ: no options, answer or statements, template FOUR_LEVELS or
    FREE, 1–10 parts of `{ text, marks }` with whole marks 1–20, FOUR_LEVELS exactly `[1, 2, 3, 4]`; wrapped in
    `COALESCE(…, false)` so a NULL inside fails), `questions_stem` and `questions_explanation`
    (1–4000 and 1–2000 characters, trimmed, line breaks and tabs allowed, no other control or
    direction override), `questions_language` (bn, en, ar), `questions_tags` (at most 10, none
    empty or NULL), `questions_archived` (the time and the person together),
    `questions_picture_file_kind`, `questions_version` (≥ 1).
  - **Grants:** `SELECT, INSERT, DELETE` and UPDATE of `chapter_id, language, stem, statements,
options, answer, explanation, cq_template, parts, picture_file_id, difficulty, tags,
updated_by_id, archived_at, archived_by_id, version, updated_at`: never the subject, kind or
    creator. DELETE is for an unused question; 2b's paper items refer to questions with
    RESTRICT, so a used one is archived instead.
- Exit: INSTITUTE (`src/exit/tables.ts`). Audit entities `question_chapter` and `question`,
  NOT_YET_LISTED in the retention list. Tests: `question-bank-rls.test.ts`, `files-rls.test.ts`
  (the caps), `schema-safety.test.ts` lists both tables.

### Question papers (phase 2 item 2b, docs/exams.md → Question papers)

Two migrations, `20261218153000_question_papers` (the enum `question_paper_status`, DRAFT and
LOCKED, and three tenant tables) and `20261218170000_question_paper_seed` (the paper's seed
columns, review of #162). No policy, grant, column or function of an existing table changes;
`exam_subjects` gains `UNIQUE (tenant_id, id, exam_id, subject_id)` and `questions` `UNIQUE
(tenant_id, id, subject_id, kind)` (their ids are unique already), which the new composite keys
point at. Forced RLS with the wrapped `tenant_isolation` policy and `UNIQUE (tenant_id, id)` on all
three; every index leads with `tenant_id`.

- **`question_papers`**: `(tenant_id, exam_subject_id, exam_id, subject_id)` → `exam_subjects`
  (RESTRICT: an exam subject with papers is not dropped from its exam), `title`, `language` (bn,
  en), `mcq_minutes`, `cq_minutes`, `instructions`, `cq_answer_count` ("any K", NULL: all),
  `covered_parts` (text[] of part keys), `set_count` (1–4), `status`, `locked_at`, `locked_by_id`,
  `created_by_id`, `updated_by_id`, `version`. `UNIQUE (tenant_id, id, subject_id)` for the items'
  key. CHECKs `question_papers_title` and `_instructions` (the bank's plain text), `_language`,
  `_minutes` (1–600), `_cq_answer_count` (1–100), `_covered_parts` (1–20 keys, none NULL or empty),
  `_set_count`, `_locked` (LOCKED exactly with a lock time and its person), `_version`.
  `set_seed` and `seed_mcqs` (the last lock's seed and its MCQ list digested, kept by an unlock so
  a re-lock of the same MCQs makes the same sets; CHECK `question_papers_seed`: both or neither,
  1–200 characters; not a secret, as the sets it makes are stored too). Grants
  `SELECT, INSERT, DELETE` and UPDATE of the details, `status`, `locked_at`, `locked_by_id`,
  `set_seed`, `seed_mcqs`, `updated_by_id`, `version`, `updated_at`: never the exam subject or the
  creator.
- **`question_paper_items`**: `(tenant_id, paper_id, subject_id)` → `question_papers` (CASCADE: a
  deleted draft takes its items), `(tenant_id, question_id, subject_id, section)` → `questions
(tenant_id, id, subject_id, kind)` (RESTRICT: a used question is archived, never deleted; the
  question is always of the paper's subject and of its section's kind), `sort_order` (0–199),
  `marks` (1–100), `content` (the question as locked, a JSON object; NULL while a draft). `UNIQUE
(tenant_id, paper_id, question_id)`. Grants `SELECT, INSERT, DELETE` and `UPDATE (marks, content,
updated_at)`.
- **`question_paper_sets`**: `(tenant_id, paper_id)` → `question_papers` (CASCADE), `set_code`
  (ক খ গ ঘ, unique per paper), `seed` (NULL exactly for ক), `item_order`, `option_orders`,
  `answers` (jsonb arrays of one length: item ids, four-place orders, places 0–3; CHECK
  `question_paper_sets_shape`, its option-order path in jsonpath's strict mode). Grants `SELECT,
INSERT, DELETE`: a lock makes them, an unlock removes them.
- Exit: INSTITUTE (`src/exit/tables.ts`). Audit entities `question_paper` and
  `question_paper_print`, NOT_YET_LISTED in the retention list. Tests:
  `question-papers-rls.test.ts`, `schema-safety.test.ts` lists the three tables.

### OMR sheets (exam tools part 3a, docs/exams.md → OMR sheets)

One migration, `20261223120352_omr_sheets`: the enums `omr_key_source` (TYPED, PAPER) and
`omr_scan_source` (TYPED, CSV, CAMERA) and two tenant tables. No policy, grant, column, index or
function of an existing table changes: the composite keys point at the uniques `exam_subjects
(tenant_id, id, exam_id)` and `exam_candidates (tenant_id, exam_id, student_id)` that were there.
Forced RLS with the wrapped `tenant_isolation` policy and `UNIQUE (tenant_id, id)` on both; every
index leads with `tenant_id`. Neither grants DELETE: a key goes with its exam subject (the
cascade runs as the table owner).

- **`omr_keys`**: `(tenant_id, exam_subject_id)` → `exam_subjects` (CASCADE: dropping the subject
  from the exam takes its keys; the API writes a DELETE audit row for each first), `part_key` (the MCQ part's key text, as the components are made
  again by the setup), `set_code` (A–D), `question_count`, `answers` (smallint[], one option 0–3 per
  question), `source`, `updated_by_id` → users. `UNIQUE (tenant_id, exam_subject_id, part_key,
set_code)`. CHECKs `omr_keys_set_code`, `_part_key` (1–40 characters, trimmed), `_answers` (one
  dimension, 1–100 of them, as many as `question_count`, none NULL, each 0–3). Grants `SELECT,
INSERT` and `UPDATE (question_count, answers, source, updated_by_id, updated_at)`: never the exam
  subject, the part or the set.
- **`omr_scans`**: `(tenant_id, exam_subject_id, exam_id)` → `exam_subjects` and `(tenant_id,
exam_id, student_id)` → `exam_candidates` (both RESTRICT: a subject or a candidate with answers is
  not dropped), `part_key`, `set_code`, `answers` (smallint[], each −2 marked twice, −1 blank or
  0–3), `source`, `entered_by_id`, `confirmed_at`, `confirmed_by_id` (both or neither: CHECK
  `omr_scans_confirmed_by`), `score_h` (the MCQ mark the confirm wrote, hundredths: exactly when
  confirmed, never below 0, CHECK `omr_scans_score`; a re-score after a key change rewrites only
  marks still equal to it, docs/exams.md → OMR sheets). Partial uniques: one confirmed
  (`omr_scans_confirmed`) and one pending (`omr_scans_pending`, for 3b's camera reads) per
  `(tenant_id, exam_subject_id, part_key, student_id)`. CHECKs `omr_scans_set_code`, `_part_key`,
  `_answers` (1–100, none NULL, each −2–3). Grants `SELECT, INSERT` and `UPDATE (set_code, answers,
source, entered_by_id, confirmed_at, confirmed_by_id, score_h, updated_at)`.
- Exit: INSTITUTE (`src/exit/tables.ts`, `part_key` reviewed: a part's name, not a secret). Audit
  entities `omr_key` and `omr_scan`, kept with the marks (MONEY_MARKS, 7 years; the owner, 24 Dec
  2026; nothing changes in the database, which keeps every entity off its two-year list 7 years).
  Tests:
  `omr-rls.test.ts`; `schema-safety.test.ts` lists the two tables.

### The admission CRM (phase 2 item 3, docs/admission.md → Leads)

One migration, `20261218190100_admission_leads`: the enums `admission_lead_stage` (NEW,
CONTACTED, VISITED, APPLIED, LOST) and `admission_lead_activity_kind` (CALL, VISIT, MESSAGE,
OTHER, CHANGE, CONVERTED) and three tenant tables. No policy, grant, column or function of an
existing table changes: the link to an application lives on the lead. Forced RLS with the wrapped
`tenant_isolation` policy and `UNIQUE (tenant_id, id)` on all three; every key `ON DELETE
RESTRICT ON UPDATE RESTRICT`.

- **`admission_lead_sources`**: `name_bn`, `name_en`, `sort_order`, `is_active`; `UNIQUE
(tenant_id, name_bn)`. CHECKs on the names (1–60 characters, plain text) and `sort_order ≥ 0`.
  Grants `SELECT, INSERT` and `UPDATE (name_bn, name_en, sort_order, is_active, updated_at)`: never
  deleted.
- **`admission_leads`**: `child_name`, `name_key` (the duplicate key), `guardian_name`, `phone`
  (`+8801…`), `(tenant_id, class_level_id)` → `class_levels`, `(tenant_id, cycle_id)` →
  `admission_cycles`, `(tenant_id, source_id)` → `admission_lead_sources`, `stage`, `lost_reason`,
  `next_follow_up_on` (date), `(tenant_id, counselor_user_id)` → `staff_profiles (tenant_id,
user_id)`, `note`, `(tenant_id, application_id)` → `admission_applications` (unique: one lead
  per application), `applied_at`, `last_contact_at`, `created_by_id` → users. Partial unique index
  `admission_leads_live_key (tenant_id, phone, name_key) WHERE stage NOT IN (APPLIED, LOST)`;
  indexes for the follow-ups (stage or counselor, then date), phone search and the report.
  CHECKs on the texts (child and guardian 1–120, note 1–2000 with line breaks, reason 1–500;
  `name_key` 1–120, which the API checks first: 422 `NAME_TOO_LONG`),
  `admission_leads_phone_bd_format`, `admission_leads_applied` (APPLIED exactly with an
  application and its time), `admission_leads_lost` (a reason exactly when LOST),
  `admission_leads_follow_up` (none once APPLIED or LOST). Grants `SELECT, INSERT` and UPDATE of
  the changing columns: never `id`, `tenant_id`, `created_by_id` or `created_at`; no DELETE.
- **`admission_lead_activities`**: `(tenant_id, lead_id)` → `admission_leads`, `kind`, `at`,
  `by_user_id` → users, `note`, `stage_before`, `stage_after`, `next_follow_up_on`, `created_at`.
  Append-only: grants `SELECT, INSERT`. CHECKs `admission_lead_activities_note` (1–1000),
  `_contact_note` (a contact has a note), `_converted` (CONVERTED exactly when it ends APPLIED,
  never from APPLIED), `_follow_up`.
- Stale writes: the API compares the lead's `updated_at` under the row lock (409 `STALE`); no
  version column. `class_levels` usage (the setup screens) counts `admission_leads`.
- Exit: INSTITUTE (`src/exit/tables.ts`; `name_key` reviewed). Audit entities `admission_lead`
  and `admission_lead_source`, NOT_YET_LISTED in the retention list. Tests:
  `admission-leads-rls.test.ts` (isolation, composite keys, grants, CHECKs, the live index),
  `schema-safety.test.ts` lists the three tables.

### The library (phase 2 item 4, docs/library.md)

One migration, `20261218231205_library`: the enums `library_copy_state` (AVAILABLE, ON_LOAN,
LOST, DAMAGED, WITHDRAWN) and `library_loan_end` (RETURNED, LOST) and six tenant tables. No
policy, grant, column or function of an existing table changes. Forced RLS with the wrapped
`tenant_isolation` policy and `UNIQUE (tenant_id, id)` on all six; every key `ON DELETE RESTRICT
ON UPDATE RESTRICT`; no DELETE grant anywhere (nothing in the library is deleted).

- **`library_settings`**: one row per institute (`UNIQUE (tenant_id)`): `student_loan_days`,
  `staff_loan_days` (1–365), `student_max_loans`, `staff_max_loans` (1–50), `max_renewals`
  (0–10), `accession_prefix` (`^[A-Z0-9]{0,8}$`), `last_accession_no` (≥ 0; the counter),
  `updated_by_id`. Grants `SELECT, INSERT` and UPDATE of those columns and `updated_at`.
- **`library_categories`**: `name_bn`, `name_en` (1–60, plain), `sort_order`, `is_active`;
  `UNIQUE (tenant_id, name_bn)`. Grants `SELECT, INSERT` and UPDATE (names, order, on, `updated_at`).
- **`library_keepers`**: `(tenant_id, user_id)` → `staff_profiles (tenant_id, user_id)`, unique;
  `added_by_id`, `added_at`, `removed_at` and `removed_by_id` (both or neither, CHECK). Grants
  `SELECT, INSERT` and UPDATE of the adding and removing columns: a removal is a column.
- **`library_titles`**: `title` (1–300), `authors` (≤ 300), `publisher` (≤ 200), `edition` (≤ 60),
  `published_year` (1000–2100), `isbn` (`^([0-9]{9}[0-9X]|97[89][0-9]{10})$`; the check digit is
  the API's), `(tenant_id, category_id)` → `library_categories`, `language` (bn, en, ar, other),
  `shelf` (≤ 60), `note` (≤ 1000, line breaks allowed), `created_by_id`. Grants `SELECT, INSERT`
  and UPDATE of the catalogued fields (never `created_by_id`).
- **`library_copies`**: `(tenant_id, title_id)` → `library_titles`, `accession_no`
  (`^[A-Z0-9][A-Z0-9./-]{0,29}$`, the app types at most 18 for a new copy,
  `UNIQUE (tenant_id, accession_no)`), `state`, `state_note`
  (≤ 500), `state_changed_at`, `created_by_id`; `UNIQUE (tenant_id, id, title_id)` for the loans'
  key. Grants `SELECT, INSERT` and `UPDATE (state, state_note, state_changed_at, updated_at)`: the
  number and the title never change.
- **`library_loans`**: `(tenant_id, copy_id, title_id)` → `library_copies (tenant_id, id,
title_id)` (the title is the copy's), `(tenant_id, student_id)` → `students` or `(tenant_id,
staff_user_id)` → `staff_profiles` (exactly one, `library_loans_one_member`), `issued_on`,
  `issued_at`, `issued_by_id`, `due_on` (≥ `issued_on`), `renewals` (0–50, with
  `last_renewed_at` exactly when > 0), and the closing columns `closed_at`, `closed_on` (≥
  `issued_on`), `closed_by_id`, `closed_as` (all or none) and `close_note` (≤ 500, only when
  closed). Partial unique index `library_loans_open_copy (tenant_id, copy_id) WHERE closed_at IS
NULL` (one open loan per copy) and `library_loans_open_due_idx (tenant_id, due_on) WHERE
closed_at IS NULL` (the overdue list). Grants `SELECT, INSERT` and UPDATE of `due_on`,
  `renewals`, `last_renewed_at`, the closing columns and `updated_at` only: who, which copy and
  when it went out are history.
- Stale writes: titles and copies compare `updated_at` under the row lock (409 `STALE`).
- Exit: INSTITUTE (`src/exit/tables.ts`; `library_titles.authors` reviewed: not a secret). Audit
  entities `library_title`, `library_copy`, `library_loan`, `library_settings`,
  `library_keeper`, `library_category`, NOT_YET_LISTED in the retention list. Tests:
  `library-rls.test.ts` (isolation, composite keys, grants, the open-loan index, every CHECK);
  `schema-safety.test.ts` lists the six tables.

### Transport (phase 2 item 5, docs/transport.md)

One migration, `20261219022946_transport`: the enums `transport_vehicle_kind` (BUS, MINIBUS,
MICROBUS, VAN, CNG, OTHER) and `transport_assignment_end` (MOVED, REMOVED) and four tenant tables.
No policy, grant, column or function of an existing table changes. Forced RLS with the wrapped
`tenant_isolation` policy and `UNIQUE (tenant_id, id)` on all four; every key `ON DELETE RESTRICT
ON UPDATE RESTRICT`; no DELETE grant anywhere (nothing in transport is deleted).

- **`transport_vehicles`**: `registration_no` (1–40, plain) and `registration_key` (its match
  key: no lower case, spaces, dots, hyphens or Bangla digits, CHECK; `UNIQUE (tenant_id,
registration_key)`), `kind`, `seats` (1–100), `driver_name` (1–100), `driver_phone` (E.164
  `^\+8801[3-9][0-9]{8}$`), `helper_name`, `helper_phone` (optional, the same CHECKs), `note`
  (≤ 500, line breaks allowed), `is_active`, `created_by_id`. Grants `SELECT, INSERT` and UPDATE
  of the details, `is_active` and `updated_at` (never the creator).
- **`transport_routes`**: `name` (1–100; partial unique index `transport_routes_active_name
(tenant_id, name) WHERE is_active`), `code` (1–20), `(tenant_id, vehicle_id)` →
  `transport_vehicles` (optional), `note`, `is_active`, `created_by_id`. Grants `SELECT, INSERT`
  and UPDATE of `name`, `code`, `vehicle_id`, `note`, `is_active`, `updated_at`.
- **`transport_stops`**: `(tenant_id, route_id)` → `transport_routes`, `name` (1–100),
  `landmark` (≤ 200), `pickup_time`, `drop_time` (`HH:MM`, CHECK), `sort_order` (≥ 0),
  `is_active`; `UNIQUE (tenant_id, id, route_id)` for the assignments' key. Grants `SELECT,
INSERT` and UPDATE of all but the route.
- **`transport_assignments`**: `(tenant_id, student_id)` → `students`, `(tenant_id, route_id)` →
  `transport_routes` and `(tenant_id, stop_id, route_id)` → `transport_stops (tenant_id, id,
route_id)` (the route is the stop's), `from_date`, `started_by_id`, `started_at`, and the closing
  columns `to_date` (≥ `from_date` − 1), `ended_at`, `ended_by_id`, `end_reason` (all or none,
  `transport_assignments_closed`). Partial unique index `transport_assignments_open_student
(tenant_id, student_id) WHERE ended_at IS NULL` (one open assignment per student) and
  `transport_assignments_open_route_idx (tenant_id, route_id) WHERE ended_at IS NULL` (rosters and
  capacity). Grants `SELECT, INSERT` and UPDATE of the closing columns and `updated_at` only: who,
  which stop and from when are history.
- Exit: INSTITUTE (`src/exit/tables.ts`; `transport_vehicles.registration_key` reviewed: the
  number written plainly, not a key). Audit entities `transport_vehicle`, `transport_route`,
  `transport_stop`, `transport_assignment`, NOT_YET_LISTED in the retention list. Tests:
  `transport-rls.test.ts` (isolation, composite keys, grants, the open-assignment index, active
  route names, vehicle numbers, every CHECK); `schema-safety.test.ts` lists the four tables.

### The asset register (phase 2 item 6, docs/assets.md)

One migration, `20261219063617_assets`: the enums `asset_condition` (GOOD, FAIR, POOR, BROKEN),
`asset_status` (IN_USE, IN_STORE, IN_REPAIR, LOST, DISPOSED) and `asset_log_kind` (NOTE, PROBLEM,
INSPECTION, SERVICE, REPAIR, CHANGE, RESOLVED) and five tenant tables. No policy, grant, column or
function of an existing table changes. Forced RLS with the wrapped `tenant_isolation` policy and
`UNIQUE (tenant_id, id)` on all five; every key `ON DELETE RESTRICT ON UPDATE RESTRICT`; no DELETE
grant anywhere (nothing in the register is deleted).

- **`asset_settings`**: one row per institute (`UNIQUE (tenant_id)`): `tag_prefix`
  (`^[A-Z0-9]{0,8}$`), `last_tag_no` (≥ 0; the counter), `updated_by_id`. Grants `SELECT, INSERT`
  and UPDATE of those columns and `updated_at`.
- **`asset_categories`**, **`asset_locations`**: `name_bn`, `name_en` (1–60, plain),
  `sort_order` (≥ 0), `is_active`; `UNIQUE (tenant_id, name_bn)`. Grants `SELECT, INSERT` and
  UPDATE (names, order, on, `updated_at`).
- **`assets`**: `tag_code` (`^[A-Z0-9][A-Z0-9.-]{0,17}$`: no `/`, it sits in the QR's path;
  `UNIQUE (tenant_id, tag_code)`), `name` (1–120, plain), `(tenant_id, category_id)` →
  `asset_categories`, `(tenant_id, location_id)` → `asset_locations`, `brand_model` (≤ 120),
  `serial_no` (printable ASCII, ≤ 60, no space at either end), `acquired_on` (≥ 1900-01-01),
  `(tenant_id, custodian_user_id)` → `staff_profiles (tenant_id, user_id)`, `note` (≤ 1000, line
  breaks allowed), `condition`, `status`, `next_service_on` (2000–2100), `created_by_id`. Indexes
  on the tenant with the name, category, location, custodian, status and next service. Grants
  `SELECT, INSERT` and UPDATE of the editable columns: never `tag_code` or `created_by_id`.
- **`asset_log_entries`**: `(tenant_id, asset_id)` → `assets`, `kind`, `happened_on`,
  `by_user_id`, `note` (≤ 1000; required but for CHANGE), `changes` (a JSON object exactly for
  CHANGE), `problem_id` (exactly for RESOLVED, not itself; `(tenant_id, asset_id, problem_id)` →
  `asset_log_entries (tenant_id, asset_id, id)`, so the problem is the same asset's), `closed_at`
  and `closed_by_id` (both or neither, PROBLEM only). Partial unique index
  `asset_log_entries_one_resolution (tenant_id, problem_id) WHERE problem_id IS NOT NULL` (a
  problem is closed once) and `asset_log_entries_open_problems_idx (tenant_id, created_at) WHERE
kind = 'PROBLEM' AND closed_at IS NULL` (the problems list). Grants `SELECT, INSERT` and
  `UPDATE (closed_at, closed_by_id, updated_at)` only: the log is history.
- Stale writes: assets, categories and locations compare `updated_at` under the row or list lock
  (409 `STALE`). The counter is the settings row's lock (`SELECT … FOR UPDATE`).
- Exit: INSTITUTE (`src/exit/tables.ts`). Audit entities `asset`, `asset_log_entry`,
  `asset_settings`, `asset_category`, `asset_location`, NOT_YET_LISTED in the retention list.
  Tests: `assets-rls.test.ts` (isolation, composite keys, grants, the one-resolution index, every
  CHECK); `schema-safety.test.ts` lists the five tables.

### Support tickets (phase 2 item 7b, docs/platform.md → Support tickets)

One migration, `20261219211115_support_tickets` (Tier C): the enums `support_ticket_category`
(QUESTION, PROBLEM, DATA_FIX, BILLING, IDEA, OTHER), `support_ticket_status` (OPEN, WAITING,
RESOLVED, CLOSED) and `support_message_author` (INSTITUTE, PLATFORM), two tenant tables, seven
`platform_*` functions, and grants and policies for `jantrik_platform` on the two tables and on
`module_trial_requests`. No other existing table gains a grant or policy
(`platform-institutes.test.ts` pins the list). Forced RLS with the wrapped `tenant_isolation`
policy and `UNIQUE (tenant_id, id)` on both; no DELETE grant anywhere.

- **`support_tickets`**: `number` (≥ 1, `UNIQUE (tenant_id, number)`: the institute's next under
  its advisory lock), `subject` (3–150, one line, trimmed, no control or direction character),
  `category`, `status` (default OPEN), `opened_by_id` (global `users`), `last_message_at`,
  `last_message_by`, `institute_seen_at`, `closed_at` (CHECK: set exactly when CLOSED). Indexes
  `(tenant_id, status, last_message_at)` and `(status, last_message_at, id)` (the platform's
  inbox). `jantrik_app`: `SELECT, INSERT` and `UPDATE (status, last_message_at, last_message_by,
institute_seen_at, closed_at, updated_at)`; restrictive `institute_opener` (INSERT: the opener
  is the signed-in person). `jantrik_platform`: column SELECT, `UPDATE (status, last_message_at,
last_message_by, closed_at, updated_at)`, `platform_read` and `platform_update`. Trigger
  `support_tickets_closed_final` (BEFORE UPDATE, every role; plain plpgsql, `search_path` pinned,
  EXECUTE revoked from PUBLIC): a CLOSED ticket may change only `institute_seen_at` and
  `updated_at` (`SUPPORT_TICKET_CLOSED`, check_violation).
- **`support_ticket_messages`** (append-only: `created_at` only, no UPDATE grant for anyone):
  `(tenant_id, ticket_id)` → `support_tickets`, `author`, `author_user_id` (INSTITUTE) or
  `platform_admin_id` (PLATFORM): CHECK `support_ticket_messages_author`, exactly the one the
  author names; `body` (1–5000, line breaks and tabs allowed, no other control character).
  `jantrik_app`: column SELECT of every column but `platform_admin_id` (which admin wrote is
  Jantrik's), INSERT, restrictive `institute_author` (INSTITUTE, no admin, the signed-in person). `jantrik_platform`: column SELECT and INSERT, `platform_read`,
  `platform_insert` and restrictive `platform_author` (PLATFORM, an admin, no user).
- **`module_trial_requests`** (phase 2 item 1): `jantrik_platform` gains column SELECT,
  `UPDATE (status, updated_at)`, `platform_read`, and `platform_update` (`WITH CHECK (status =
'CLOSED')`).
- **Functions** (owned by `jantrik_platform`, EXECUTE for `jantrik_platform_app` only, each
  calling `(SELECT app_current_platform_admin_id())` first, `search_path` pinned, keyset paging):
  `platform_list_support_tickets`, `platform_support_open_count`, `platform_get_support_ticket`,
  `platform_reply_support_ticket`, `platform_set_support_ticket_status`,
  `platform_list_trial_requests`, `platform_close_trial_request`. Each write audits in both logs
  in its transaction. The reply and the status change take the `updated_at` the admin's page
  showed and raise `PLATFORM_STALE` when it differs under the row lock (every status change and
  every reply); the reply checks its body as the CHECK does.
- Exit: both INSTITUTE (`src/exit/tables.ts`; `platform_admin_id` excluded: which Jantrik staff
  member wrote is Jantrik's). Audit entities `support_ticket`, `support_message` NOT_YET_LISTED.
  Tests: `support-rls.test.ts` (isolation, grants, append-only, the author policies, every CHECK,
  `jantrik_platform_app` reads no table, the functions); `schema-safety.test.ts` lists the two
  tables and checks the seven functions.

**Screenshots** (the owner's decision of 20 Dec 2026: up to 3 a ticket, images only, 5 MB each,
private; Tier C). Two migrations: `20261220225322_stored_file_kind_support_screenshot` adds
`SUPPORT_SCREENSHOT` to `stored_file_kind` alone (a new enum value cannot be used in the
transaction that adds it); `20261220230000_support_screenshots` does the rest.

- **`support_ticket_screenshots`** (tenant table, append-only: `SELECT, INSERT` for `jantrik_app`,
  no UPDATE or DELETE for anyone): `(tenant_id, ticket_id)` → `support_tickets`,
  `(tenant_id, ticket_id, message_id)` → `support_ticket_messages (tenant_id, ticket_id, id)` (a
  new unique key there: the message is one of that ticket's), the kind-bound file
  (`file_id`, `file_kind` always `SUPPORT_SCREENSHOT`, CHECK `support_ticket_screenshots_file_kind`
  → `stored_files (tenant_id, id, kind)`; `UNIQUE (tenant_id, file_id, file_kind)`: a file is
  attached once), `position` 1–3 (CHECK `support_ticket_screenshots_position`,
  `UNIQUE (tenant_id, ticket_id, position)`: the ticket's limit across its messages). Forced RLS,
  the wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`; restrictive `institute_attacher`
  (INSERT: only on an INSTITUTE message of that ticket written by the signed-in person, never
  Jantrik's or a colleague's). `jantrik_platform`: SELECT and `platform_read`.
- **`stored_files`** gains, for `jantrik_platform` only, `SELECT (id, tenant_id, kind, mime,
bytes)` and the policy `platform_support_screenshot` (FOR SELECT: `kind = 'SUPPORT_SCREENSHOT'`
  and a `support_ticket_screenshots` row attaches it). No other file of any institute, no hash,
  size or creator, and no write. Its kind CHECKs gain `SUPPORT_SCREENSHOT` (a PNG or a JPEG of at
  most 1 048 576 bytes), every other kind's rule word for word (NOT VALID, then validated).
- **Functions:** `platform_get_support_screenshot(ticket_id, file_id, ip)` returns
  `(mime, bytes)` only for a file attached to a message of that ticket (`PLATFORM_NOT_FOUND`
  otherwise, writing nothing) and writes `SUPPORT_SCREENSHOT_VIEW` to `platform_audit_logs`
  (the file, the ticket's id and number). It reads the ticket by its id first, then the file by
  that institute's `(tenant_id, …)` keys, so a view never scans all institutes' screenshots
  (review round 3); as every platform function: owned by
  `jantrik_platform`, `(SELECT app_current_platform_admin_id())` first, `search_path` pinned,
  REVOKE/GRANT (EXECUTE for `jantrik_platform_app` only) before OWNER TO.
  `platform_get_support_ticket` is redefined as its owner (grants kept) to give each message its
  `screenshots` (file ids in position order); nothing else of it changes.
- Exit: `support_ticket_screenshots` INSTITUTE; the images are exported with the institute's other
  stored files (`files/support-screenshot/`). Nothing deletes a ticket today; if tickets are ever
  removed, their screenshots and the stored files go with them. Tests:
  `support-screenshots-rls.test.ts` (isolation both ways, append-only grants, positions, the
  kind-bound key, the attacher policy, what `jantrik_platform` sees of `stored_files`, the
  function: the right ticket's file, another ticket's, another institute's, another kind, an
  unattached screenshot, unknown ids, the session, the audit entry); `files-rls.test.ts` (the
  kind's caps); `platform-institutes.test.ts` (the tables it may read: `stored_files` and
  `support_ticket_screenshots` added); `schema-safety.test.ts` (the table and the function).

### The recycle bin (phase 2 item 7a, docs/recycle-bin.md)

Two migrations. `20261219112744_recycle_bin`: the enum `recycle_bin_kind` (QUESTION,
QUESTION_PAPER, ROUTINE_VERSION) and one tenant table. No policy, grant, column or function of an
existing table changes (the three deletes it keeps are ordinary module code).
`20261220191100_recycle_bin_students` (the owner's decision of 20 Dec 2026): the enum value
`STUDENT` only (`ALTER TYPE … ADD VALUE`, alone in its migration). A STUDENT item's `entity_id` is
the deactivated student, its `snapshot.tables` is empty and `snapshot.undo` holds what the
deactivation changed (the status before, its `deleted_at`, the released rolls): the `students` row
is never copied and never deleted, so its purge removes the item only (`RECYCLE_BIN_TABLES.STUDENT`
is empty).

- **`recycle_bin_items`**: one deleted piece of work, kept 30 days. `kind`, `entity_id` (the
  deleted root row: it comes back under its own id), `label` (1–200, trimmed, one line, no control
  or direction-override characters), `summary` (a JSON object: the list's names and counts),
  `snapshot` (a JSON object whose `tables` is an array: each table's rows as `to_jsonb`, parents
  first, with the table's columns and their types at the delete), `held_file_ids` (uuid[], at most
  10, no NULL: a question's picture), `deleted_by_id`, `deleted_at` (default
  `transaction_timestamp()`), `purge_after` (default `now() + 30 days`; CHECK exactly
  `deleted_at + 30 days`), `restored_at` and `restored_by_id` (both or neither, CHECK; never before
  the delete). Forced RLS with the wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)` (also the
  list's index: keyset by UUIDv7 id, newest first); partial unique `recycle_bin_items_one_live
(tenant_id, kind, entity_id) WHERE restored_at IS NULL` (one live item per deleted row); indexes
  `(tenant_id, purge_after)` (the purge) and on both user keys. Keys `ON DELETE RESTRICT`.
- **Grants:** `SELECT, DELETE`; INSERT of every column **but** `deleted_at`, `purge_after`,
  `restored_at` and `restored_by_id`, so the app cannot write an item's times (they are the
  database's) nor insert one already restored; `UPDATE (restored_at, restored_by_id, updated_at)`
  only.
- **The restrictive policy `recycle_bin_purge_only`** (`AS RESTRICTIVE FOR DELETE`, every role):
  a row may go only once `purge_after <= now()`, or when its institute is `DELETED` (X2b's purge).
  So no request, job or bug removes an item before its 30 days: there is no "delete forever".
- **The trigger `recycle_bin_items_update_guard`** (BEFORE UPDATE; plain plpgsql, not a definer,
  `search_path` pinned, no EXECUTE for PUBLIC): an item's one update is its restore. A restored
  item never changes again (`RECYCLE_BIN_RESTORED`); an update of one not restored must restore
  it and change nothing but `restored_at`, `restored_by_id` and `updated_at`
  (`RECYCLE_BIN_RESTORE_ONLY`). So no request or bug clears a restore or rewrites who restored it
  and when. A trigger, not a restrictive UPDATE policy: a row lock (`SELECT … FOR UPDATE`, the
  purge's and the restore's) is checked against UPDATE policies too, and the purge must still lock
  a restored item. The table's owner (migrations; tests that age an item) is not bound (review
  round 1 of #168). The restore's own check (`ALREADY_RESTORED`, under the row lock) comes first,
  so a request never reaches the trigger's error.
- Exit: INSTITUTE (`src/exit/tables.ts`); every snapshot table is INSTITUTE with no excluded or file
  column (tested), so the export holds nothing a snapshot would not. Audit entity
  `recycle_bin_item`, NOT_YET_LISTED in the retention list. The tables each kind keeps are
  `RECYCLE_BIN_TABLES` (`src/recycle-bin/tables.ts`).
- Tests: `recycle-bin-rls.test.ts` (isolation, the database's times, the exact grants, the policy
  at 30 days ± 1 ms in one transaction and at 29 and 31 days as the app, a restored item kept to
  its day, the update guard (a restore the app can neither skip, clear nor rewrite; a restored
  item still lockable; the owner not bound; not a definer, its search_path pinned), the exact
  policies, a DELETED institute's items deletable at once and an ARCHIVED one's not, the
  one-live index, every CHECK; P2-7a.2: every key that cascades or sets NULL from a snapshot table comes
  from a table of that kind's list, parents first, all INSTITUTE without excluded columns);
  `schema-safety.test.ts` lists the table.

### Balance sheet and cash flow (phase 2 item 7c, docs/accounts.md)

One migration, `20261220010316_accounts_cash_flow_class`: the enum `cash_flow_class` (OPERATING,
INVESTING, FINANCING) and one nullable column on the existing **`accounts`** table,
`cash_flow_class` (NULL: the cash flow report's default rule for the account's kind and group).
CHECK `accounts_cash_flow_class`: NULL on a book account (cash, bank, mobile money) and on the
`OPENING_BALANCE` and `FUND_TRANSFERS` system accounts. `GRANT UPDATE (cash_flow_class) ON accounts
TO jantrik_app`. No policy, trigger, function or other grant changes; the reports only read.
Exit: unchanged (`accounts` is INSTITUTE). Tests: `accounts-rls.test.ts` (the CHECK for the app
and the owner role, an insert with a book refused, another institute's row untouched, the exact
UPDATE columns of `accounts`).

The owner's decisions of 20 Dec 2026 add one more migration,
`20261220154834_accounts_financial_year_start_month`: one column on the existing
**`accounts_settings`** table, `financial_year_start_month` (`SMALLINT NOT NULL DEFAULT 7`: the
financial year starts on the 1st of this month, July by default; the balance sheet splits the
surplus at it), CHECK `accounts_settings_financial_year_start_month` (1–12), and `GRANT UPDATE
(financial_year_start_month) ON accounts_settings TO jantrik_app`. The DEFAULT fills every existing
row. No policy, trigger, function or other grant changes; the settings guard is unchanged (it
checks only the start date). Exit: unchanged (`accounts_settings` is INSTITUTE). Tests:
`accounts-rls.test.ts` (July by default; 1 and 12 set by the app; 0, 13 and NULL refused, the
owner role too; another institute's row untouched; the exact UPDATE columns of
`accounts_settings`).

### Module keys for the CRM, library, transport and assets (docs/plans/phase2.md → Module keys)

The owner's decision of 20 Dec 2026: the admission CRM, the library, transport and the asset
register each get their own module key in place of CORE. Three migrations, Tier C; no table,
policy, grant, role or column changes.

- `20261220124920_module_keys_phase2`: `module_key` + `ADMISSION_CRM`, `LIBRARY`, `TRANSPORT`,
  `ASSETS`, alone (a new enum value cannot be used in the transaction that adds it). A missing
  `tenant_modules` row is "off". Never invoiced until self-serve step 2b (`UNPRICED_MODULES`,
  P2-MK.2).
- `20261220124930_platform_module_keys_phase2`: `platform_set_module` from its latest definition
  (DIARY's, `20261207900200`) with the four added to the list, its body otherwise word for word
  (CREATE OR REPLACE as `jantrik_platform` keeps its owner and grants). The rule of the lesson
  evaluation's switch holds: every module of the latest definition is carried; no open branch
  redefined it when this was written. `platform-institutes.test.ts` checks the list against
  `PLATFORM_MODULES` and switches each of the four on and off for an institute made before them,
  audited in both logs.
- `20261222064700_module_keys_on_for_existing` (the owner's answer of 22 Dec 2026, P2-MK.3): a
  data backfill, run once at deploy as `jantrik_platform` (`SET ROLE`, with the grants and
  policies `platform_set_module` writes with; nothing added). Every institute not `DELETED` gets
  an ON row (`enabled_at` now) for each of the four it has no row for; `ON CONFLICT DO NOTHING`
  keeps a row already there, on or off, so a second run does nothing. Each row inserted is audited
  as the platform's switch audits one: `platform_audit_logs` (`actor` CLI, no admin,
  `details.via` "migration") and the institute's `audit_logs` (no actor). A fresh database has no
  institute then (the seeds turn the four on). A migration cannot bump the API's Redis modules
  cache, so the same release reads a new cache generation (`ACCESS_CACHE_GENERATION` 3): no list
  cached before the deploy is used. The previous release cannot read the new rows (its client does
  not know the four values), so the API and worker stop before `migrate` (deploy.md → Upgrades).
  Tested by
  `module-keys-backfill.test.ts` (the file's SQL, in a rolled-back owner transaction).

### Module keys for admission, notices, documents and online payments (self-serve step 2a)

[plans/self-serve-saas.md](plans/self-serve-saas.md) → "4a as built" (SS-2a), Tier C: admission,
notices and broadcasts, and documents leave CORE, and online payments FEES, for keys of their own,
as #176 did for the four above. No table or column; one grant and one policy for
`jantrik_admission`.

- `20261228053621_module_keys_self_serve`: `module_key` + `ADMISSION`, `NOTICES`, `DOCUMENTS`,
  `ONLINE_PAYMENTS`, alone. Never invoiced until step 2b (`UNPRICED_MODULES`, SS-2a.7).
- `20261228053631_platform_module_keys_self_serve`: `platform_set_module` from its latest
  definition (`20261220124930`) with the four added to the list, its body otherwise word for word.
- `20261228053641_module_keys_self_serve_on_for_existing` (SS-2a.2): the backfill of
  `20261222064700` for the four, word for word otherwise (`SET ROLE jantrik_platform`, every
  institute not `DELETED`, `ON CONFLICT DO NOTHING`, audited in both logs as "via migration").
  `ONLINE_PAYMENTS` is switched on even where FEES is off: it does nothing without FEES
  (SS-2a.5). `ACCESS_CACHE_GENERATION` is 4; the API and worker stop before `migrate`, as for
  #176. Tested by `module-keys-backfill.test.ts`, which runs both backfills.
- `20261228053651_admission_public_form_module` (SS-2a.4): `jantrik_admission` gets
  `SELECT (tenant_id, module_key, enabled)` on `tenant_modules` and a permissive `admission_read`
  policy for itself (as `jantrik_ingest` has, `20261029000000_devices`; schema-safety pins the
  grant), and `admission_public_form` (CREATE OR REPLACE under `SET ROLE jantrik_admission`,
  `CREATE` on `public` granted back for the migration only) lists no cycle while `ADMISSION` is
  off: the form answers as a closed admission.
- `20261228053700_admission_submit_module` (SS-2a.4, the security review of the first draft):
  `admission_submit` from its definition in `20261117110100`, word for word but one check after
  the institute is found: no enabled `ADMISSION` row, `CLOSED`, nothing written. A phone token
  issued before the switch cannot submit. Same ownership dance; `search_path` and grants as they
  were. `admission_lookup` is unchanged: the status page keeps working.

### Module prices and the monthly minimum (self-serve step 2b)

[plans/self-serve-saas.md](plans/self-serve-saas.md) → "4a as built: prices and the minimum (2b)"
(SS-2b), Tier C. Every module gets a price per institute and a list price; no price is written in
code (every one starts at 0). Two new tables, two new columns, one new enum value pair; the plan
and billing functions are redefined.

- `20261228102014_invoice_line_kind_module`: `invoice_line_kind` + `MODULE` and `MINIMUM`, alone
  (a new enum value cannot be used in the transaction that adds it).
- `20261228102206_module_prices`: `platform_module_prices` (a row of 0 for every `module_key`,
  inserted here) and `tenant_module_prices` (the full RLS checklist: forced RLS,
  `tenant_isolation`, `jantrik_app` SELECT, `jantrik_platform` SELECT, INSERT and UPDATE through
  `platform_read`, `platform_insert` and `platform_update`), `tenant_subscriptions.minimum_paisa`,
  `platform_settings.monthly_minimum_paisa` and `platform_invoice_lines.module_key`, with CHECKs
  on every amount (0 to 100,000,000) and on the line's module (set exactly for `MODULE`). The new
  tenant table's exit class is `JANTRIK_ACCOUNTS` (`packages/db/src/exit/tables.ts`), as
  `tenant_subscriptions`.
- `20261228102300_platform_module_prices`: as `jantrik_platform`, the old `platform_set_plan` and
  `platform_register_institute` are dropped (only their owner may) and created again with a price
  for every module (jsonb; a missing or unknown key, a fraction or an amount out of range is
  `PLATFORM_BAD_PRICES`) and the minimum in place of the four prices; both write every
  `tenant_module_prices` row. New: `platform_set_module_prices(prices, ip)` (only what changes is
  written and audited, `SETTINGS_MODULE_PRICES`) and `platform_set_monthly_minimum(paisa, ip)`
  (`SETTINGS_MONTHLY_MINIMUM`); EXECUTE for `jantrik_platform_app` only, granted before
  `OWNER TO`, `search_path` pinned. `platform_get_settings`, `platform_get_institute`,
  `platform_get_invoice` and `platform_generate_invoices` are replaced from their latest
  definitions: the generator's per-student lines are one `MODULE` line per module that is on
  (CORE always) with a price above 0, in `module_key` order, and a `MINIMUM` line (sort 900) when
  they come to less than the institute's minimum; `DISCOUNT` moves to sort 901. A module on while
  the module it needs is off gets no line and does not count towards the minimum (the owner, 28
  Dec 2026, SS-2b.10): the pairs are `module_needs()`, an IMMUTABLE invoker function of this
  migration (no table read; EXECUTE for `jantrik_platform` only), which `platform-billing.test.ts`
  pins against `MODULE_NEEDS`. `platform_get_settings` gives a list price that no admin changed
  no `updatedAt` (null with `updatedBy`, not the migration's time). FLAT, the skips,
  the locks, idempotency and the audit are word for word. `platform-billing.test.ts` pins
  `['CORE', ...PLATFORM_MODULES]` against the enum's order.
- `20261228102400_module_prices_copy_existing` (SS-2b.4): as `jantrik_platform` (`SET ROLE`),
  every subscription's four old prices become its `CORE`, `ATTENDANCE`, `FEES` and `EXAMS` rows
  (`ON CONFLICT DO NOTHING`: a row already there is kept, a second run does nothing). Not
  audited: no amount changes, and the old columns keep theirs to compare. Tested by
  `module-prices-backfill.test.ts` (the file's SQL, in a rolled-back owner transaction). The
  previous release cannot read the new enum values and calls the dropped functions, so the API
  and worker stop before `migrate` (SS-2b.9, deploy.md → Upgrades).
- Tests: `tenant-module-prices-rls.test.ts`, `platform-module-prices.test.ts`,
  `platform-billing.test.ts`, `platform-institutes.test.ts`; `schema-safety.test.ts` lists the
  new tenant table.

### Packages (self-serve step 2c)

[plans/self-serve-saas.md](plans/self-serve-saas.md) → "4a as built: packages (2c)" (SS-2c),
Tier C. The list's packages, an institute's copy of one, and PACKAGE billing. No package is
written in code: the list starts empty and the demo seed adds none.

- `20261228135519_package_pricing_kind`: `invoice_line_kind` + `PACKAGE` and `plan_pricing` +
  `PACKAGE`, alone (a new enum value cannot be used in the transaction that adds it).
- `20261228135600_packages`: the enum `billing_models` (MODULES, PACKAGES, BOTH) and
  `platform_settings.billing_models` (default BOTH; `jantrik_app`'s column grant stays the SMS
  rate); `platform_packages` and `platform_package_bands` (global: grants only, the reason in
  the migration; CHECKs on the names, 1 to 60 characters trimmed, on CORE, the counts and the
  prices; a partial unique index keeps one open band per package); the copy on
  `tenant_subscriptions` and `tenant_package_bands` (the full RLS checklist: forced RLS, wrapped
  `tenant_isolation`, `jantrik_app` SELECT, `jantrik_platform` SELECT, INSERT and DELETE through
  `platform_read`, `platform_insert` and `platform_delete`); and a PACKAGE line's package names
  and band on `platform_invoice_lines` (`package_name_bn`, `package_name_en`,
  `band_from_students`, `band_to_students`: set exactly on a PACKAGE line, CHECK
  `platform_invoice_lines_package`). Exit classes: `tenant_package_bands` is `JANTRIK_ACCOUNTS`
  (as `tenant_subscriptions`); the two list tables are Jantrik's own.
- `20261228135700_platform_packages`: as `jantrik_platform`, `platform_set_plan` and
  `platform_register_institute` are dropped and created again with `p_package_id` and
  `p_package_seen_at` after the flat price: the package is copied from the list in SQL (a new one
  must be on sale and its `updated_at` as the form saw it, else `PLATFORM_STALE`; the current one
  is kept unless a time is sent; `PLATFORM_BAD_PACKAGE` otherwise), with `package_*` and the
  bands in the audit's before and after. The upsert's row carries the copy kept as well as a new
  one: a CHECK is tested on the row an `INSERT … ON CONFLICT` proposes. New:
  `platform_list_packages()`, `platform_create_package(...)`, `platform_update_package(...)`
  (a no-op when nothing changes; `PACKAGE_UPDATE` with before and after),
  `platform_move_package(id, direction, ip)` (one place; every row locked; `PACKAGE_ORDER`),
  `platform_set_billing_models(models, ip)` (`SETTINGS_BILLING_MODELS`) and
  `platform_check_package(id, seen_at)` (`POST /platform/institutes`' check before provisioning;
  holds the package `FOR SHARE` until the request's transaction ends, so an edit or move waits:
  the API sets a 5 s `lock_timeout` there, then 409 BUSY); EXECUTE for `jantrik_platform_app`
  only, granted before `OWNER TO`, `search_path` pinned. Invoker helpers
  `package_input_ok`, `package_modules_of` and `package_snapshot` (EXECUTE for `jantrik_platform`
  only) validate (1 to 20 bands, strictly rising, one open band and it is last, whole paisa in
  range), order the modules and give the audit's view. `platform_get_settings`,
  `platform_get_institute` (the subscription's `package`), `platform_get_invoice` (a line's
  `package`) and `platform_generate_invoices` are replaced from 2b's: only the PACKAGE branch is
  new (the band by the active students at issue, one PACKAGE line at sort 0, MODULE lines for
  the modules outside the package with SS-2b.10's rule, no minimum, the `noPackage` skip);
  PER_STUDENT, FLAT, the skips, the locks, idempotency and the audit are word for word.
- Tests: `platform-packages.test.ts`, `tenant-package-bands-rls.test.ts`,
  `platform-billing.test.ts` (band edges, the open band, modules outside, a required module off,
  no minimum, yearly, a ৳0 band, a list change), `platform-institutes.test.ts`;
  `schema-safety.test.ts` lists the new tenant table.

### The system actor (self-serve step 3)

[plans/self-serve-saas.md](plans/self-serve-saas.md) → "Shared as built: the system actor (3)"
(SS-3), Tier C. Platform actions no admin takes, audited as `actor = SYSTEM`; the first is the
monthly invoice run. No table.

- `20261228164317_platform_actor_system`: `platform_actor` + `SYSTEM`, alone (a new enum value
  cannot be used in the transaction that adds it).
- `20261228164400_platform_system_actor`: the CHECK `platform_audit_logs_system_actor` (a SYSTEM
  row has no admin, no ip, and a cause in `details.cause`: capitals, digits and underscores;
  NULL never passes). `generate_invoices(p_month, p_issued_on, p_ip, p_admin, p_actor, p_cause)`:
  `platform_generate_invoices`' body from `20261228135700`, word for word but the actor, the
  audit lines, a READ COMMITTED check and one skip for SYSTEM alone (the migration's header gives
  the `diff` to check it). The skip is `voided`: a VOID invoice over the months holds the
  institute until a live invoice issued by an admin (its own `INVOICE_ISSUE` audit row, with the
  invoice's `created_at`, says ADMIN; a later row through `platform_audit` does not count) is
  created after the void, found through the audit log's `(target_tenant_id, created_at)` index;
  the system run's `INVOICES_GENERATE` row names the held institutes (`details.voidedTenants`).
  An invoker helper (no `SECURITY DEFINER`), pinned, owned by the migration's role as
  `package_snapshot` is, EXECUTE for `jantrik_platform` only. It refuses an
  actor that does not fit (`PLATFORM_BAD_ACTOR`: ADMIN needs an admin and no cause, SYSTEM no
  admin, no ip and a cause) and a transaction that is not READ COMMITTED
  (`PLATFORM_READ_COMMITTED`, left unmapped by `platformDbError`: a logged 500).
  `platform_generate_invoices` is replaced in place by its owner (same signature, grants and
  session check) and calls it as ADMIN. New: `platform_system_generate_invoices()`, no parameters and no session (this month in
  Asia/Dhaka, issued today, as SYSTEM with cause `MONTHLY_INVOICES`), a definer owned by
  `jantrik_platform`, EXECUTE for `jantrik_platform_app` only, granted before `OWNER TO`,
  `search_path` pinned. The previous release keeps working through `migrate`: nothing it calls
  changes its arguments or results, and no SYSTEM row exists until step 5's job.
- Tests: `platform-billing.test.ts` (the system run bills as the button for every pricing, the two
  are idempotent with each other, a void holds the system run off until the button bills the
  institute again and an invoice of the system's never lifts it, the run's audit names the held
  institutes, the SYSTEM audit rows and the institute's `via`, who may run it, the helper's actor
  check and its READ COMMITTED check; every run of this month there is rolled back, so none bills
  this month for the shared database's institutes, and the audit list is read page by page),
  `platform-functions.test.ts` (the CHECK; `PLATFORM_ACTORS` against the enum),
  `schema-safety.test.ts` (`SYSTEM_PLATFORM`, the helper, and its only two callers, found by
  their body's text or, for a SQL-standard body, by their dependency on the helper).

### The trial lapse (self-serve step 4a)

[plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 3 as built: the trial lapse (4a)"
(SS-4a), Tier C; [platform.md](platform.md) → "Self-serve trials: the lapse". No new table.

- `20261228222051_trial_lapse_columns`:
  - `tenant_origin` (`PLATFORM`, `SELF_SERVE`) and `tenants.origin`, NOT NULL, `PLATFORM` by
    default. A restrictive policy, `app_insert_platform_origin` (INSERT, `jantrik_app`,
    `WITH CHECK (origin = 'PLATFORM')`), keeps the app's role from making a self-serve
    institute; no role has UPDATE on the column. (A column grant without `origin` does not work:
    the client names every column with a default in its INSERT.) Step 6's register function will
    set it.
  - `exit_kind` (`ADMIN`, `TRIAL_LAPSED`, `UNPAID`) and `tenant_exits.kind` (`ADMIN` by default);
    `requested_by` may be NULL, and the CHECK `tenant_exits_requester` holds
    `(kind = 'ADMIN') = (requested_by IS NOT NULL)`. `jantrik_auth` may read `kind` (the owners'
    notice).
  - `platform_settings.trial_days` (15; CHECK 7 to 60) and `trial_sms_daily_cap` (30; CHECK 0 to
    100).
- `20261228222100_platform_system_lapse`:
  - `platform_system_lapse()`, no parameters and no session: every self-serve TRIAL institute
    whose `trial_ends_on` is before its own today, with no open exit, gets a `TRIAL_LAPSED` exit
    (access today, export and delete 30 days after), a SYSTEM `INSTITUTE_EXIT_RECORDED` row with
    cause `TRIAL_LAPSED` and the institute's `tenant_exit` CREATE entry (`via: system`). A quick
    look, then each institute locked `FOR NO KEY UPDATE` and read again in a separate statement
    (READ COMMITTED only: `PLATFORM_READ_COMMITTED` otherwise). Returns the lapsed institutes
    (`lapsed`: `tenantId`, `accessEndsOn`) and, for the job's move to read-only, every open
    `TRIAL_LAPSED` exit not yet read-only, those among them (`pending`, the same fields; a plain
    read with no lock, as `auth_archive_due_exit` decides the move), so a move lost after an
    earlier run's commit is made by the next. A definer owned by `jantrik_platform`, EXECUTE for
    `jantrik_platform_app` only, `search_path` pinned; on `SYSTEM_PLATFORM` in
    `schema-safety.test.ts`.
  - `platform_set_trial_settings(days, sms_cap, ip)` (an admin's, `SETTINGS_TRIAL`;
    `PLATFORM_BAD_TRIAL_SETTINGS` out of range). `platform_get_settings` gains the two fields,
    `platform_get_institute` `origin`, `platform_institute_exits` `kind` (and a NULL requester as
    the system).
  - `platform_list_institutes` gains `p_self_serve text DEFAULT NULL` (`ALL`, `TRIAL`, `LAPSED`,
    `PAST_DELETE`) and returns `origin`, `exit_kind` and `exit_delete_after`: the old
    eight-argument function is dropped and the new one, with the default, answers the previous
    release's call. `auth_my_institute_exit()` returns `kind` too (dropped and made again: its
    result type changes; the API names the columns it reads).
  - The previous release keeps working through `migrate`: it inserts `PLATFORM` institutes, which
    the policy allows; no system exit exists until the new job runs.
- Tests: `trial-lapse.test.ts` (the marker's policy and grants; the settings, their ranges and
  audit; the kind CHECK; who lapses and who is skipped, a missed day, idempotency, the audit; the
  unmoved lapses returned for the move (not a read-only, cancelled or admin's exit); the lock and
  the read again against a plan save; no session, the platform login only, READ
  COMMITTED only; every eligible run rolled back), `exits.test.ts` (the owners' notice's `kind`),
  `schema-safety.test.ts` (`SYSTEM_PLATFORM`).

### Trial reminders and switching modules (self-serve step 4b)

[plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 3 as built: reminders and switching
modules (4b)" (SS-4b), Tier C; [platform.md](platform.md) → "Self-serve trials: reminders and
switching modules". One new table, three definer functions.

- `20261229011955_trial_reminder_sms_purpose`: `platform_sms_purpose` gains `TRIAL_REMINDER`,
  alone (a new enum value cannot be used in the transaction that adds it).
- `20261229012116_trial_reminders_and_modules`:
  - **`platform_trial_reminders`** (SS-4b.3): one claim row per institute, trial end and days
    left (`institute_id`, `trial_ends_on`, `days_left` 0 to 60, `created_at`; unique
    `platform_trial_reminders_once`). Jantrik's own record, like `tenant_exits`: `institute_id`,
    no `tenant_id`, no RLS, grants only (`jantrik_platform` SELECT and INSERT; nobody updates or
    deletes a row). No foreign key: its check would lock each institute's row while the claims
    are made; an institute's row is never deleted (the purge keeps a tombstone). Exit class
    `JANTRIK` (`src/exit/tables.ts`).
  - **`platform_system_trial_reminders()`** (SS-4b.1, SS-4b.3): no parameters and no session.
    Every self-serve TRIAL institute with no open exit whose `trial_ends_on` is 7, 3, 1 or 0
    days after its own today gets its claim, inserted with `ON CONFLICT DO NOTHING` in one fixed
    order (the institute's creation, then its id); only the claims inserted now are returned
    (`reminders`: `tenantId`, `name`, `locale`, `trialEndsOn`, `daysLeft`, and `phones`, its
    ACTIVE owners' staff-profile phones that are Bangladeshi mobiles). A second run, a retry or a
    second instance gets none (its insert waits for the first's uncommitted claim, then does
    nothing: READ COMMITTED only, `PLATFORM_READ_COMMITTED` otherwise). It locks no institute.
    A definer owned by `jantrik_platform`, EXECUTE for `jantrik_platform_app` only,
    `search_path` pinned; on `SYSTEM_PLATFORM` in `schema-safety.test.ts`. No audit row: the
    claims are the record.
  - **`trial_set_module(p_module text, p_enabled boolean)`** (SS-4b.6): the owner of a
    self-serve institute in its trial switches one module on or off, in the institute's signed
    context (no tenant or uuid parameter). One module per call, so two owners, or an owner and a
    platform admin's `platform_set_module`, never undo each other's switch of another module
    (review of #214, round 1: the first build's full list did). A call that matches the row
    writes nothing (`changed: false`). Refuses `TRIAL_READ_COMMITTED`, `TRIAL_NOT_OWNER` (no
    person, or not an ACTIVE OWNER), `TRIAL_BAD_MODULE` (NULL, CORE, or not a `module_key`),
    `TRIAL_CLOSED` (not self-serve, not TRIAL, no trial end, past it by its own today, or an
    open exit: a `tenant_exits` row not cancelled, as the lapse and the reminders test it) and
    `TRIAL_MODULE_MISSING` (a fault). Locks the institute's row `FOR NO KEY UPDATE`, then reads
    it in a separate statement, then that module's row `FOR UPDATE`. Audits a real switch on
    both sides: the institute's `audit_logs` (`tenant_module`, UPDATE, the owner as actor,
    `via: 'trial'`) and, through `trial_module_platform_audit`, `platform_audit_logs`. Returns
    `{module, enabled, changed}`. A definer owned by `jantrik_auth`, EXECUTE for `jantrik_app`
    only, `search_path` pinned; on the context-scoped list and
    `PASSWORD_READING_OWNER_FUNCTIONS` in `schema-safety.test.ts`.
  - **`trial_module_platform_audit(p_module module_key, p_enabled boolean)`** (SS-4b.6): the
    platform's audit row of that switch (`INSTITUTE_MODULE_ON`/`_OFF`, actor `SYSTEM`, cause
    `TRIAL_MODULES`, the institute as the target, `details.userId`). **The one `jantrik_platform`
    function `jantrik_auth` may run**: a definer owned by `jantrik_platform`, EXECUTE for
    `jantrik_auth` only (no login, not PUBLIC), `search_path` pinned. Why: `platform_audit_logs`
    has no RLS, so any grant on it to `jantrik_auth` would let every `jantrik_auth` function
    write any row (an admin's or the CLI's, for any institute). The helper fixes the row instead:
    the actor, the cause, the action from `p_enabled`, and the institute and the person from the
    signed context, `(SELECT app_current_tenant_id())` and `(SELECT app_current_user_id())`
    (`app_verified_context` checks the signature: a forged or stale context raises). It refuses
    `TRIAL_AUDIT_NO_CONTEXT` (no institute or no person), `TRIAL_BAD_MODULE` (NULL or CORE),
    `TRIAL_AUDIT_NOT_SELF_SERVE` and `TRIAL_AUDIT_NOT_SWITCHED`: it trusts no caller that a
    switch happened, so the institute's row of that module must be in that state with
    `updated_at = now()` (to the column's milliseconds), written in this transaction
    (`trial_set_module` calls it after its UPDATE; review of #214, round 2). Its name does not
    start with `platform_` (as `generate_invoices`): it needs no platform session, and it stays
    on the context-scoped definers' checks. `schema-safety.test.ts` names it as the one
    exception to "only `jantrik_platform_app` runs `jantrik_platform`'s functions" and pins
    `trial_set_module` as its only caller, as the billing helper's: a function whose body names
    it, or any object that depends on it (a SQL-standard body, a policy, a column DEFAULT, a
    CHECK, a trigger's WHEN, a view; review of #214, round 2).
  - **What `jantrik_auth` gained:** on `tenant_modules`, SELECT `(tenant_id, module_key,
enabled)` and UPDATE `(enabled, enabled_at, updated_at)` under the RESTRICTIVE UPDATE policy
    `auth_trial_modules_only` (never CORE, and only while the row's institute is a self-serve
    TRIAL with no open exit whose trial has not ended); SELECT `(tenant_id, trial_ends_on)` on
    `tenant_subscriptions`; INSERT on `audit_logs` (its columns); EXECUTE on
    `trial_module_platform_audit`. **No right on `platform_audit_logs`** (tested).
    `tenant_isolation` holds it to the signed institute's rows. `jantrik_app` still has no UPDATE
    on `tenant_modules`.
  - The previous release keeps working through `migrate`: it reads no `TRIAL_REMINDER` row and
    calls neither function (SS-4b.11).
- Tests: `trial-reminders.test.ts` (who is claimed and who skipped, the owners' phones, once a
  day, a moved trial end, two runs at once, no session, the platform login only, READ COMMITTED
  only; the switch: one module per call, two owners' and an owner's after a platform admin's
  switches all standing, owner only, no person refused, unknown keys, NULL and CORE, self-serve
  TRIAL only and its last day included, an open exit refused, real switches only, the audit on
  both sides, `jantrik_app` still without UPDATE, the policy as `jantrik_auth`; the helper:
  `jantrik_auth` without any right on `platform_audit_logs`, no context, a job's, an unsigned or
  stale one, a platform-made institute refused, the row it writes, who may run it),
  `schema-safety.test.ts`, `exit-classification.test.ts`.

### Subscribing and the first invoice (self-serve step 5a)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 4 as built:
subscribing and the monthly invoices (5a)" (SS-5a.1 to SS-5a.14); the API and the web:
[platform.md](platform.md) → "Self-serve billing". Two migrations; two new tenant tables
(`tenant_billing_settings`, `tenant_billing_periods`), one enum (`free_period_reason`), four new
columns and a line kind (below); no new role, and no Docker or deploy change.

- **`20261229120000_billing_part_month`** (SS-5a.6): a self-serve subscriber's billing may start
  on any day. `tenant_subscriptions_billing_start_month` (a start on the 1st) is dropped;
  `platform_invoices_period` allows a period that starts on the 1st, as before, or a part month
  that starts later and ends on its month's last day (a first invoice). `set_plan` refuses a
  start that is not the 1st for a platform-made institute (`PLATFORM_BAD_BILLING_START`, 422
  `BAD_BILLING_START`), so nothing changes for those. And the invoice line kind `CATCH_UP`
  (SS-5a.14; an enum value needs its own migration).
- **`20261229120100_billing_subscribe`** (its header gives the two `diff` commands that show
  what changed in the moved SQL):
  - **Charging by days** (SS-5a.14, the owner's decision of 29 Dec 2026): each setting is billed
    for the days it was in effect; a dearer one between invoices adds a `CATCH_UP` line by days
    on the next invoice.
    - **`tenant_billing_settings`** (id, `tenant_id`, `effective_at` timestamptz(6), `setting`
      jsonb, `starts`, `actor`, `created_at`; unique `(tenant_id, effective_at)`): a self-serve
      institute's priced setting (`billing_setting()`: pricing, the modules on with their prices,
      the package with its bands, the minimum, the flat price) each time it changes, written by
      `billing_record_setting(tenant, starts, actor)` under the institute's lock (an owner's
      choice only when it differs from the latest; a platform admin's or the system's change
      always, even when equal: the review of #215, round 3, SF1, so the month's promise and
      restore end with any admin change; an equal row changes no catch-up; `effective_at` after
      the latest), called by
      `billing_apply_subscription` (as OWNER), `platform_set_plan`, `platform_set_module` and
      `platform_set_institute_status` (as ADMIN; the callers and each one's actor pinned). A
      `starts` row (the first, a first subscription's, an admin's activation) begins billing: a
      day is priced only from the latest one before its end. Append-only. READ COMMITTED only
      (`BILLING_READ_COMMITTED`: it locks, then reads the latest row; N2). `actor`
      (`billing_setting_actor`: OWNER, ADMIN, SYSTEM; the review of #215, round 2, S1): who made
      the change; the paid package is restored only while every row since the month was settled
      is OWNER's.
    - **`tenant_billing_periods`**, the billing ledger (id, `tenant_id`, `period_start`,
      `period_end`, `setting`, `active_students`, `invoice_id`, `free_reason`, `caught_up_by`,
      `created_at`, `updated_at`; unique `(tenant_id, period_end)`: a period ends with its month,
      so one row per month; FKs `(tenant_id, invoice_id)` and `(tenant_id, caught_up_by)` to
      `platform_invoices`; CHECKs: the period within one month ending on its last day, the
      setting's shape, a count ≥ 0, an invoice or a reason never both nor neither, `NO_STUDENTS`
      with 0 students, a catch-up never on the row's own invoice). One row per MONTHLY period of a
      self-serve institute settled (a month or a first part month, with an invoice or at ৳0; a
      year has none): its baseline (the paid setting and the count), set once at first
      settlement; its invoice, or why ৳0 (`SETTING_FREE`, `NO_STUDENTS`: information, a ৳0 month
      is final either way); and the invoice that billed its catch-up, set once and never
      cleared. The one later change: a voided month billed again by the button takes the new
      invoice at the same baseline (a voided first part month too, by its row's days: the
      month's run no longer counts it `notStarted` once the ledger holds that month, the review of
      #215, round 2, S3; a yearly plan's as one month, and after an admin moved the billing start
      within that month: round 3, N-a; coming to ৳0 then, it becomes a ৳0 row, final, its own
      catch-up still billed: N3), and SF4's lapsed trial choosing again after a void is
      settled anew while its catch-up was never billed. Written by `generate_invoices` alone
      (pinned).
    - Both are tenant tables: forced RLS and `tenant_isolation`; `jantrik_app` SELECT;
      `jantrik_platform` SELECT and INSERT (`platform_read`, `platform_insert`), and on the ledger
      UPDATE of `invoice_id`, `free_reason` (N3), `caught_up_by`, `updated_at` and (SF4's
      exception) `period_start`, `setting`, `active_students` only (`platform_update`); no DELETE
      or TRUNCATE for anyone (pinned in `schema-safety.test.ts`). Exit class `JANTRIK_ACCOUNTS`
      ([exit.md](exit.md)).
    - **`platform_invoice_lines.catch_up_from`, `catch_up_to`** (date) and **`catch_up_setting`**
      (jsonb): set exactly on a `CATCH_UP` line (CHECK: the days within one month). Its
      `unit_paisa` is the dearer setting's month less the paid one's, `amount_paisa` that × days
      ÷ the month's days, half up; `active_students` the count both were priced at.
    - **The pricing:** `billing_setting(tenant)`, `billing_setting_lines(setting, students)` (the
      month's lines, which the run bills and a catch-up prices alike), `billing_setting_month`,
      and `billing_catch_up(tenant, paid setting, from, to, students)` (per Asia/Dhaka day, the
      dearest setting in force at any moment of it since the latest `starts` row, grouped into
      lines; ৳0 lines dropped). Invokers, pinned search_path, EXECUTE for `jantrik_platform`
      only, each caller pinned.
  - **`tenant_subscriptions.subscribed_at`** (timestamptz, NULL until the owner chooses; SF5):
    when the owner last chose on `/billing`, set by `billing_apply_subscription` only
    (`jantrik_platform` alone may update it). A lapsed trial is billed only for a choice after its
    lapse (below). It is left out of `set_plan`'s audit snapshots (bookkeeping, not the plan).
  - **`set_plan(…, p_admin, p_actor, p_cause, p_user, p_package_copy)`** (SS-5a.2):
    `platform_set_plan`'s body,
    moved into an invoker helper (as step 3 moved the billing SQL), EXECUTE for
    `jantrik_platform` only, owned by the migration's role. `platform_set_plan` keeps its
    signature, grants and session check and calls it as ADMIN; `billing_apply_subscription` calls
    it as SYSTEM with cause `BILLING_SUBSCRIBE` and the owner's id (the institute's own row names
    the owner as its actor, `via: 'system'`). `p_package_copy` (SYSTEM only, else
    `PLATFORM_BAD_PACKAGE`; the review of #215, round 2, S1): the package is restored from this
    paid copy (the ledger's setting: names, modules, bands), never read from the list, on sale or
    not; the platform's form passes none.
  - **`generate_invoices(…, p_first boolean, p_tenant uuid)`** (SS-5a.6 to SS-5a.8): two more
    arguments; the six-argument helper is dropped after its two callers are made again with
    `false, NULL`. With `p_first` (SYSTEM only, no month or date) it issues each due first
    invoice: a self-serve subscriber with a plan whose billing start is not after its own
    today, ACTIVE, or a lapsed trial whose owner chose after the lapse (an open `TRIAL_LAPSED`
    exit, TRIAL or ARCHIVED, and `subscribed_at` not before the exit; a plan a platform admin set
    on it is `trial` or `suspended`), from the billing start to that month's end, each line × days
    ÷ the month's days rounded half up (`amount` on each line), the total their sum. Skips as the
    monthly run (`noPlan`, `notStarted`, `trial`, `suspended`, `exists`, `voided`, `free`,
    `tooLarge`, `noPackage`) plus `old` (a start before the previous month: it reaches back one
    month at most). A yearly plan's part month is billed by days at the monthly rate, with no
    discount, its year from the next 1st (the owner, 29 Dec 2026); from a 1st, its year at once.
    Its run row (`INVOICES_GENERATE`, cause `FIRST_INVOICE`) is written
    only when it issued one. A SYSTEM run of either kind skips a platform-made institute
    (`platformMade`). `p_tenant` (first invoices only, else `PLATFORM_BAD_ACTOR`): that institute
    alone, for `billing_apply_subscription`; the void hold (`voided`) does not apply to it (the
    owner's choice came after any void), the daily sweep keeps it.
    - **What it bills** (SS-5a.14), in every run: the setting in force
      (`billing_setting_lines`), or for a voided month billed again the ledger row's stored
      setting and count; and the catch-up of every ledger period ended, not caught up and billed
      (its invoice live, or at ৳0), none over its own days, oldest first, priced at the period's
      own count only (fixed at its settlement; the run's count never enters it: the review of
      #215, round 2, MF1), whatever its cycle. After the invoice it writes the
      month's ledger row (or attaches the invoice to it) and sets `caught_up_by` on each period
      it priced, under the institute's lock and the periods' invoices' locks (`FOR UPDATE`, after
      the institute). At ৳0 (`free`) an ACTIVE self-serve month gets its row with the reason.
      `exists` also counts a ledger row with a live invoice or at ৳0 over the days, and for a
      year any ledger row over them. The audit row's `caughtUp` (the periods' first days) and
      `catchUpPaisa`.
  - **`platform_system_first_invoices()`** and **`platform_system_billing_offer()`**: no
    parameters, no session; definers owned by `jantrik_platform`, EXECUTE for
    `jantrik_platform_app` only, pinned, on `SYSTEM_PLATFORM` in `schema-safety.test.ts`.
  - **`billing_offer()`** (SS-5a.4, SS-5a.5): what an owner may choose: `billing_models`, the
    list minimum, every module's list price (a missing row 0), the packages on sale with their
    bands (none when the models are MODULES), `onSale` and `version` (an md5 of the rest). An
    invoker, `STABLE`, pinned, EXECUTE for `jantrik_platform` only.
  - **`billing_paid()`** (SS-5a.14; the review of #215, round 3, N-c): what this month paid for,
    the one source for GET /billing and the restore: the ledger's row over the signed
    institute's today, billed (its invoice live, or at ৳0), as `{periodEnd, setting, backFree}`
    (`backFree`: no ADMIN or SYSTEM history row from a millisecond before the row's
    `created_at`); NULL without one. An invoker read under the caller's RLS (never a definer
    with an institute parameter), `STABLE`, pinned, EXECUTE for `jantrik_app` (GET /billing) and
    `jantrik_platform` (inside `billing_apply_subscription` and `billing_version`, its callers
    pinned).
  - **`billing_version()`** (SS-5a.4): the signed institute's version, an md5 of its status, its
    plan row's `xmin` and `updated_at` (UTC, to the microsecond), the modules on, and the paid
    period (`billing_paid()`'s `periodEnd` and `backFree`, or without a row the institute's own
    month: the review of #215, round 3, N-b, so a page of another month is stale). An invoker,
    pinned, EXECUTE for `jantrik_app` (GET /billing reads it) and `jantrik_platform`.
  - **`billing_apply_subscription(p_package text, p_modules text[], p_version text,
p_offer_version text)`** (SS-5a.1 to SS-5a.5): the choice's writes, re-checked from the signed
    context alone: READ COMMITTED (`BILLING_READ_COMMITTED`), a person and an institute, the
    choice's shape (`BILLING_BAD_CHOICE`: NULLs, CORE, an unknown key, a duplicate, a package id
    that is not a uuid), an ACTIVE OWNER (`BILLING_NOT_OWNER`), then the institute's row locked
    `FOR NO KEY UPDATE` and its state (`BILLING_CLOSED`: not self-serve, another exit open, not
    TRIAL or ACTIVE (TRIAL or ARCHIVED while lapsed), a lapsed trial whose first invoice is
    issued, an ACTIVE FLAT or yearly plan, a sign-up not yet `COMPLETED` (6a), or nothing on
    sale), a `TRIAL_LAPSED` exit written
    after the choice's transaction began (`BILLING_CHANGED`; step 5c, the owner, 31 Dec 2026), both
    versions (`BILLING_CHANGED`), the models and the package (`BILLING_BAD_CHOICE`; the list package held
    `FOR SHARE` while it is copied). Then the plan through `set_plan` (a first subscription copies
    the list's prices; an ACTIVE subscriber keeps its own; MONTHLY, due in 10 days on a first;
    the package this month's invoice paid for, chosen again within the month, is restored from
    the ledger's paid setting, on sale or not, and passes the models check as keeping one's own
    does: the review of #215, round 2, S1; only while no history row since the ledger row was
    written, from a millisecond before its `created_at`, is by anyone but the owner: after a
    platform admin's change it goes the list's way),
    every module but CORE as chosen (each switch audited on both sides), the setting history's
    row (SS-5a.14), `subscribed_at`, and TRIAL → ACTIVE (not for
    a lapsed trial). A first subscription whose billing has started (a lapsed trial, a trial past
    its end) gets its first invoice in the same transaction, through `generate_invoices` for
    that institute alone (SYSTEM, cause `FIRST_INVOICE`; SF7). Returns
    `{status, billingStartsOn, modulesChanged, firstInvoiceIssued}`. A
    definer owned by `jantrik_platform`, **EXECUTE for `jantrik_auth` only**: with 4b's
    `trial_module_platform_audit`, the second exact exception to "only `jantrik_platform_app`
    runs `jantrik_platform`'s functions" (`AUTH_RUN_PLATFORM_FUNCTIONS`), its only caller pinned.
  - **`billing_subscribe(…)`** (the same arguments, SS-5a.10): a definer owned by `jantrik_auth`,
    EXECUTE for `jantrik_app` only, pinned, READ COMMITTED only; checks the ACTIVE OWNER and calls
    the helper. On the context-scoped list and `PASSWORD_READING_OWNER_FUNCTIONS` in
    `schema-safety.test.ts`. `jantrik_auth` gains no right but EXECUTE on the helper, and
    `jantrik_app` still has no UPDATE on `tenants`, `tenant_modules` or `tenant_subscriptions`
    (tested).
  - **`platform_void_held()`** (SS-5a.9): the institutes the latest monthly system run held off
    (`details.voidedTenants`), by name and link name, with the run's time and month; a session
    is required.
  - **`platform_list_invoices`**: its month filter finds a first invoice under its month.
  - **`platform_get_invoice`**: a `CATCH_UP` line carries `catchUp` (its days, the dearer
    setting's pricing and package names); **`platform_set_module`** and
    **`platform_set_institute_status`** are made again to record the setting history.
  - The previous release keeps working through `migrate` (SS-5a.13): `platform_set_plan` and
    `platform_generate_invoices` keep their signatures and save and bill as before; it calls no
    new function.
- Tests: `billing-subscribe.test.ts` (the offer and both versions; from a trial, a trial past its
  end, a lapsed trial and an ACTIVE subscriber; the refusals; a lost update; READ COMMITTED; who
  may run what; the first invoice by days with the worked example, rounding, a start on the 1st,
  the skips, a yearly plan, the shared estimate held equal to it; a lapsed trial's own choice,
  its void and re-choice; the void-held list; charging by days: the dodge, packages, modules that
  need another, the honest owner (up, down, off and on within a paid month, the same day, a
  swap), billed once, skipped and voided months, no day before billing starts, February and
  rounding, the history's writers, a ৳0 month and part month, fewer and more students, a
  catch-up on a yearly invoice), `platform-billing.test.ts` (step 3's system-run tests on
  self-serve institutes, `platformMade`, the helper's new arguments; the button's catch-up once
  through a void and a reissue; a ৳0 month final for the button and the sweep; a voided month
  billed again at its baseline, or never; a year never over a ledger month),
  `schema-safety.test.ts` (who may write the history and the ledger, and update which columns;
  the helpers' callers), `exit-classification.test.ts`.

### The student count, a daily average (self-serve step 5a-2)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 4 as built: the
student count, a daily average (5a-2)" (SS-5a2.1 to SS-5a2.10; the owner's decision of 30 Dec
2026, and four automated security scans' changes, each a default, confirmed as built by the
owner on 31 Dec 2026 where it meets the condition "no honest owner pays for something they did
not have and nothing is charged twice"; one stayed open, fixed in 5a-5 (below), and SS-5a2.4's
fall billed a month late, the owner's own of 30 Dec, does not meet it, as the plan says). A
self-serve institute's per-student lines bill the average daily count of its active students,
rounded up; platform-made institutes are billed as before. Three migrations; one new tenant table,
one invoice line kind, one invoice column and three triggers on `students`; no new role, and no
Docker or deploy change.

- **`20261230115900_invoice_line_students`**: the invoice line kind `CATCH_UP_STUDENTS` (an enum
  value needs its own migration).
- **`20261230120000_billing_student_days`** (its header gives the `diff` commands that show what
  changed in the moved SQL):
  - **`tenant_student_days`** (id, `tenant_id`, `day` an Asia/Dhaka date, `kind` `CHANGE` or
    `SAMPLE` (enum `student_day_kind`), `active_students` ≥ 0, `created_at`): one row per
    observation, **inserted only** (the review of #217, round 1, S1: no student write waits on
    another's row); a day's count is the largest of its rows. Indexes: (`tenant_id`, `day`,
    `active_students`), one index step per day's count; a partial unique (`tenant_id`, `day`)
    `WHERE kind = 'SAMPLE'` (`tenant_student_days_one_sample`: one sample a day). CHECKs: the count
    ≥ 0; the id random (version 4, `tenant_student_days_random_id`), so the export's order by id
    tells no time. Forced RLS, `tenant_isolation`. `jantrik_platform` reads every row and inserts
    (`platform_read`, `platform_insert`); nobody updates or deletes. `jantrik_app` reads by column
    only (`id`, `tenant_id`, `day`, `active_students`: never `kind` or `created_at`), and the
    restrictive policy `app_past_days` hides today's rows (Asia/Dhaka) from it. Exit class
    `JANTRIK_ACCOUNTS` (the export leaves out `kind` and `created_at`).
  - **`platform_invoices.students_rule`** (enum `invoice_students_rule`: `DAILY_AVERAGE`,
    `INVOICE_DAY`, and since 5a-4 `PERIOD_AVERAGE`, below; nullable; the review of #217, round 1,
    N5): which rule set a self-serve
    invoice's count; NULL for a platform-made institute's and every earlier invoice. The
    invoices' grants are unchanged (the app reads every column; the export carries it).
  - **The count's functions** (invokers, search_path pinned): `billing_active_students(tenant)`
    (ACTIVE and not deleted: the one count every bill uses), `billing_student_days(tenant, from,
to)` (each day's largest row, a missing day the latest earlier day's, NULL before the first),
    `billing_average_students(tenant, from, to)` (ceil of the average; the live count with no
    row), `billing_advance_students(tenant, start)` (an in-advance invoice's count, OUT
    `students`, and its `rule`: the larger of the average over `[start − 1 month, start − 1]` and
    the live count; `DAILY_AVERAGE` when a day is recorded and the average is not below the live
    count; since 5a-4 the live count and `INVOICE_DAY`, below). EXECUTE for `jantrik_platform`
    and `jantrik_app` (GET /billing's estimate, under its RLS).
  - **The days' writes** (EXECUTE for `jantrik_platform` only): `billing_student_days_covered(
tenant)` (self-serve, in trial, active, suspended, or read-only under a lapse or UNPAID exit;
    never deleted, closing by an admin, or purging) and `billing_add_student_day(tenant, day,
kind, students)`, the one write of the table (a `SAMPLE`: `ON CONFLICT … WHERE kind =
'SAMPLE' DO NOTHING`; a `CHANGE`: inserted only when no row of the day is as high).
    `billing_record_student_days(at)` adds each covered institute's sample of its live count;
    `platform_system_record_student_days()`, a system definer (`SYSTEM_PLATFORM`), runs it for
    today as SYSTEM, cause `STUDENT_DAYS`, with an audit row `STUDENT_DAYS_RECORD` when it wrote.
    READ COMMITTED only.
  - **`generate_invoices`** (made again, same signature): a self-serve institute's count and rule
    from `billing_advance_students`, the count kept as the ledger's baseline and the rule as the
    invoice's `students_rule` (a month billed again at its baseline keeps its first invoice's);
    the catch-up lines' kinds as each line says. **`billing_catch_up`**: each setting line at its
    own days' average (a day before the first row at the period's baseline), and the count
    true-up, one `CATCH_UP_STUDENTS` line when an ended month's own average bills more at its
    paid setting than its baseline (by days, never a credit). `platform_invoice_lines_catch_up`
    allows either catch-up kind. **`platform_get_invoice`**: `studentsRule` (the invoice's
    `students_rule`), and `catchUp` for both kinds.
- **`20261230120100_billing_student_days_trigger`**: `billing_students_changed()`, a trigger
  function and definer owned by `jantrik_platform` (search_path pinned, EXECUTE for no one; the
  triggers were made before its owner changed, as `CREATE TRIGGER` needs EXECUTE), on three
  statement-level triggers of `students`, each enabled: `students_student_days_insert` (`AFTER
INSERT`, `REFERENCING NEW TABLE`), `students_student_days_update` (`AFTER UPDATE`,
  `REFERENCING OLD TABLE … NEW TABLE`) and `students_student_days_delete` (`AFTER DELETE`,
  `REFERENCING OLD TABLE`; the review of #217, round 1, N6). For each covered institute whose
  rows entered or left "ACTIVE and not deleted", it adds a `CHANGE` row of today at the larger
  of the count before and after the statement, when that raises the day (after: the live count;
  before: after − entered + left). It takes the institute from the rows, never the context; a
  purging institute is not covered, so the purge's delete writes nothing. Since 5a-5 it adds
  each statement's change to the transaction's tally instead, and the commit records the count
  (below, "The student count recorded at commit").
- Tests: `student-days.test.ts`, `schema-safety.test.ts` (the writers and callers, the grants
  and the column grant, the restrictive policy, the indexes and CHECKs, `TRIGGER_DEFINERS`, the
  three triggers enabled), `platform-institutes.test.ts`,
  `exit-classification.test.ts`.

### Paying by bKash, checked by hand (self-serve step 5b)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 4 as built:
paying by bKash, checked by hand (5b)" (SS-5b.1 to SS-5b.15; the owner's decisions of 29 Dec
2026; the rest defaults, confirmed as built by the owner on 31 Dec 2026). One migration,
**`20261231120000_billing_bkash_claims`** (its header gives the `diff` command that shows what
changed in `generate_invoices`). No new role, no queue, no network call: there is no bKash API in
this step. Every rule is for self-serve institutes only (`tenants.origin = SELF_SERVE`).

- **`platform_settings.bkash_number`**: Jantrik's bKash number (`^\+8801[3-9][0-9]{8}$`, CHECK
  `platform_settings_bkash_number`), NULL until a platform admin sets it. The app login may read
  this column (the owner's page; the claim's trigger). `platform_set_bkash_number(number, ip)`, a
  session definer, sets it (trimmed) or clears it (NULL or blank), audited `SETTINGS_BKASH_NUMBER`
  with `from` and `to`, only on a change. `platform_get_settings` (made again by its owner) adds
  `bkashNumber`.
- **`platform_payment_claims`** (tenant table): an owner's claim of a bKash payment. Columns: the
  institute, the invoice (composite foreign key `(tenant_id, invoice_id)` → `platform_invoices`),
  `trx_id`, `sender_number`, `amount_paisa`, `status` (enum `payment_claim_status`: `PENDING`,
  `APPROVED`, `REJECTED`), `reject_reason`, `created_by` (a person), `created_at`, `decided_by` (a
  platform admin), `decided_at`, `payment_id` (composite foreign key `(tenant_id, payment_id)` →
  `platform_payments`, which gains the unique `(tenant_id, id)` for it). Every key `ON DELETE
RESTRICT`. CHECKs: `platform_payment_claims_trx_id` (`^[A-Z0-9]{8,12}$`), `_sender_number` (the
  mobile form), `_amount` (> 0), `_decision` (`PENDING` has no decision; `APPROVED` its admin,
  time and payment, no reason; `REJECTED` its admin, time and a reason of 3 to 500 characters, no
  payment). Partial uniques: `platform_payment_claims_trx_once` (`trx_id` over waiting and
  approved claims, across institutes: a rejected claim frees its TrxID) and
  `platform_payment_claims_one_waiting` (`(tenant_id, invoice_id)` over `PENDING`). Indexes
  `(tenant_id, invoice_id, created_at)` and `(status, created_at)`.
  - **Rights:** forced RLS with the wrapped `tenant_isolation`. `jantrik_app` SELECTs its own rows
    and INSERTs only `(id, tenant_id, invoice_id, trx_id, sender_number, amount_paisa,
created_by)`; the restrictive policy `app_claim_insert` (FOR INSERT TO `jantrik_app`) requires
    `status = 'PENDING'` and `created_by` the person in the signed context. `jantrik_platform`
    reads every row (`platform_read`) and UPDATEs only the decision's columns (`status`,
    `reject_reason`, `decided_by`, `decided_at`, `payment_id`; `platform_update`), inside its
    definers. No DELETE for anyone.
  - **`payment_claim_guard()`** (invoker, search_path pinned, EXECUTE for no one), trigger
    `platform_payment_claims_guard` BEFORE INSERT: trims and upper-cases the TrxID, trims the
    number, then refuses, in order: `CLAIM_NOT_OWNER` (not the context's person, or not an ACTIVE
    OWNER), `CLAIM_NOT_OPEN` (no bKash number), `CLAIM_CLOSED` (not self-serve), `CLAIM_NOT_FOUND`,
    `CLAIM_INVOICE_CLOSED` (not `ISSUED`), `CLAIM_BAD_AMOUNT` (above what is due now). It reads
    under the caller's RLS, so another institute's invoice is never found. It reads the invoice
    without locking it (the review of #218, round 1, N5): a claim may be written `PENDING` on an
    invoice a payment made `PAID` meanwhile, which the platform's list shows paid and offers only
    to reject. It does not look for a TrxID the payment form already recorded (N6: the app login
    reads its own institute's payments only, and no right is added for it); the approval refuses
    it (`PLATFORM_BKASH_REFERENCE_USED`), whatever institute or invoice holds it.
  - Exit class `JANTRIK_ACCOUNTS` (as `platform_payments`); its audit entity
    `platform_payment_claim` is kept 7 years (`MONEY_MARKS`).
- **`billing_record_payment(invoice, amount, method, reference, paid_on, ip, admin)`**: the
  payment form's SQL, now shared with the approval (invoker, pinned, EXECUTE for
  `jantrik_platform`; callers pinned in `schema-safety.test.ts`). Lock, then read: the institute
  FOR NO KEY UPDATE, then the invoice FOR UPDATE. The reference is stored as typed, trimmed (as
  before). **A bKash reference, for a self-serve institute only** (SS-5b.9; the review of #218,
  round 1, M1, and the security reviews of b32a06a1 and of its follow-up): trimmed and
  upper-cased, it must itself be 8 to 12 capitals and digits (the TrxID alone, checked before
  anything is dropped), or the payment is refused (`PLATFORM_BKASH_REFERENCE_SHAPE`), and it is
  stored so. It is refused (`PLATFORM_BKASH_REFERENCE_USED`) when a bKash payment holds the same
  key (a stored reference holds it when its letters and digits, upper-cased, are the key, as an
  older payment's may hold spaces or dashes, or when the key is a whole word in it, as in
  `TrxID: ABC1234567`; the review of #218, round 2, N1) on another institute's invoice or on this invoice; another invoice of the same institute may hold it (one
  Send Money over two invoices, by the form). Checked under a transaction advisory lock on the
  key, taken last (not a unique index: payments before this step may share one). A platform-made
  institute's payment is not checked, as before. When the invoice becomes `PAID` it runs
  `billing_lift`.
  `platform_record_payment` (made again by its owner, same signature) calls it with the session's
  admin.
- **The platform's definers** (session definers of `jantrik_platform`, audited both sides):
  `platform_list_payment_claims(status, offset, limit)` (waiting first, oldest first; then the
  decided, newest decision first; with the invoice, the claimant's staff profile and the deciding
  admin), `platform_approve_payment_claim(claim, amount, ip)` (locks the institute, the invoice
  and the claim in that order, then reads; `PLATFORM_CLAIM_DECIDED` once decided; then, under the
  payment's advisory lock on the TrxID, `PLATFORM_BKASH_REFERENCE_USED` when any bKash payment
  holds it, of any institute or invoice (only the form splits a Send Money); the payment by
  `billing_record_payment`: bKash, the TrxID as reference, paid on the claim's day in the
  institute's time zone; `PAYMENT_CLAIM_APPROVE`) and `platform_reject_payment_claim(claim,
reason, ip)` (a reason of 3 to 500 characters, else `PLATFORM_REASON_REQUIRED`;
  `PAYMENT_CLAIM_REJECT`). Both READ COMMITTED only (`PLATFORM_READ_COMMITTED`), as the payment
  and the lift.
- **The lift**, `billing_lift(institute)` (invoker, pinned, EXECUTE for `jantrik_platform`): a
  self-serve institute with an open `TRIAL_LAPSED` exit (not purged), whose owner chose after the
  lapse and with a `PAID` invoice issued since: the exit cancelled by the system (no admin, reason
  "The first invoice was paid."), the institute's access back (from read-only, the status it had
  before the exit, ACTIVE for a TRIAL; a TRIAL the API had not moved yet, ACTIVE; any other status
  kept, so an admin's suspension stays), and the billing start moved to the lift's day when that falls in a later
  month than the paid invoice's period (SS-5b.12); audited `INSTITUTE_EXIT_CANCELLED` with the
  cause `INVOICE_PAID` on both sides. Idempotent. **`platform_system_lift()`** (a system definer,
  `SYSTEM_PLATFORM`; no session) runs it for every institute it fits, for the daily trial job.
- **`tenant_exits`**: the CHECK `tenant_exits_cancelled` lets a system exit (not `ADMIN`) be
  cancelled with no admin; `jantrik_platform` may UPDATE `delete_after`, which
  **`generate_invoices`** (made again, same signature) moves to the first invoice's due date + 30
  days at least when it issues a lapsed trial's first invoice (`INSTITUTE_EXIT_DELETE_HELD`, both
  sides; a void does not move it back; SS-5b.13).
- Tests: `payment-claims.test.ts` (with two committed races: two approvals in part of one claim,
  two institutes' payments with one reference), `schema-safety.test.ts` (privileges, column
  grants, policies, indexes, constraint names and the definitions of the CHECKs that carry rules,
  the trigger, writers of the claims, the payments and the exits, who cancels an exit naming no
  admin, `jantrik_platform`'s exact rights on `tenant_exits`, callers, helper and definer owners,
  `platform_system_lift` in `SYSTEM_PLATFORM`), `exits.test.ts`, `platform-billing.test.ts`,
  `log-retention.test.ts`.

### A yearly plan's monthly top-up (self-serve step 5a-3)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 4 as built: a
yearly plan's monthly top-up (5a-3)" (SS-5a3.1 to SS-5a3.9; the owner's decisions of 30 Dec
2026). Each ended month of a self-serve institute's year is checked once against the count its
yearly invoice billed; a month whose own average is above it adds a line at the yearly per-month
rate, never a credit. Two migrations; one new tenant table, one invoice line kind, two plain
columns; no new role, and no Docker or deploy change.

- **`20261231125900_invoice_line_year_top_up`**: the invoice line kind `YEAR_TOP_UP` (an enum
  value needs its own migration).
- **`20261231130000_billing_yearly_topup`** (its header gives the `diff` command that shows what
  changed in `generate_invoices`):
  - **`tenant_billing_year_months`** (id, `tenant_id`, `month_start` a 1st, `invoice_id` the
    yearly invoice or NULL with `free_reason` for a ৳0 month, `setting`, `active_students` and
    `discount_percent` the year's baseline, `decided_at` and `average_students` once the month's
    top-up is decided, `topped_up_by` the invoice holding its line or NULL, timestamps): one row
    per institute and month (unique `(tenant_id, month_start)`), written with the yearly invoice
    (twelve rows; a voided year's months given to a year billed again over them, decided anew) or
    for a year at ৳0 (its first month alone: a ৳0 month; the year is tried again from the next
    1st). CHECKs: a 1st; the setting an object with its pricing; counts
    ≥ 0; the discount 0–100; billed by an invoice or at ৳0, never both or neither; `NO_STUDENTS`
    at 0 students; decided with its average, its line only once decided and never on its year's
    own invoice. Both invoice keys `(tenant_id, …)` → `platform_invoices (tenant_id, id)`. Forced
    RLS, `tenant_isolation`; `jantrik_app` reads its own (the export); `jantrik_platform` reads,
    inserts and updates the baseline and the decision's columns only (never the institute or the
    month: `platform_read`, `platform_insert`, `platform_update`); nobody deletes. Written by
    `generate_invoices` and `billing_top_up_invoice` alone. Exit class `JANTRIK_ACCOUNTS`.
  - **`platform_invoices.top_up`** (boolean, default false; never updated): a top-up invoice,
    its lines the months' top-ups alone; CHECK `platform_invoices_top_up` (cycle `MONTHLY`, no
    `students_rule`, from a 1st to a month's last day). The live unique
    `platform_invoices_tenant_period` is now `(tenant_id, top_up, period_start) WHERE status <>
'VOID'`, so a top-up invoice may share its first day with its year's invoice.
  - **`platform_invoice_lines.year_students`** (never updated): a `YEAR_TOP_UP` line's count its
    year billed (its `active_students` is the month's own average). CHECK
    `platform_invoice_lines_year_top_up` (set exactly on that kind; one month, a whole month);
    `platform_invoice_lines_catch_up` names the month and the year's setting for it too.
  - **The functions** (invokers owned by the migration's role, search_path pinned, EXECUTE for
    `jantrik_platform` only; their callers pinned in `schema-safety.test.ts`):
    `billing_yearly_discount(own, percent)` (round half up: the yearly invoice's own discount,
    moved out), `billing_year_month_price(setting, students, percent)` (one month of a year:
    `billing_setting_month` less its discount), `billing_year_top_ups(tenant)` (the ended months
    not decided yet of a live yearly invoice or a ৳0 month, each with its own average and its
    line, never below 0; a decided month stays decided, a void waiving its line; a month its
    setting cannot price at either count is left out, undecided; since step 5c, a month spent
    wholly read-only has a line of 0, the owner, 31 Dec 2026),
    `billing_year_start(tenant, start)` (the daily sweep's first year of a yearly plan from a
    1st: past its ৳0 months) and
    `billing_top_up_invoice(tenant, issued on, ip, admin, actor, cause)` (checks its actor and
    issue date as `generate_invoices` does; locks the institute, then its years' invoices; issues
    a `top_up` invoice of the lines above ৳0, none at ৳0, marks every month read decided; audited
    `INVOICE_ISSUE` both sides). READ COMMITTED only.
  - **`generate_invoices`** (made again, same signature): the top-ups gathered beside the
    catch-up (their years' invoices locked after the institute) and added to the invoice it
    issues; for an institute it skips as `exists` or `old`, `billing_top_up_invoice`; a top-up
    invoice never makes a period `exists`, nor holds or lifts a void; a year at ৳0 by its own
    lines less its discount (whatever top-ups or catch-up it gathers) records its first month as
    a ৳0 month, final, after its top-ups are decided (all at ৳0) or put on
    `billing_top_up_invoice`'s invoice; a period over a month topped up on an invoice not void
    skipped as `toppedUp` (its year voided: the admin voids that invoice first; one with a
    payment cannot be voided, so the admin bills from the month after); the year's twelve rows
    written after its invoice. **`platform_get_invoice`** (made again by its owner): `topUp`, and for a
    `YEAR_TOP_UP` line `catchUp` and `yearStudents`. **`platform_list_invoices`** (dropped and
    made again, a new column: same arguments, settings, owner and grants): `top_up`, its
    result type's new last column (the API reads it by name).
- Tests: `yearly-top-up.test.ts` (with one committed race: two runs at once on two
  connections), `schema-safety.test.ts` (the table's writers, updaters, privileges, RLS, uniques
  and CHECKs, the functions' owner, settings and runners, their callers),
  `exit-classification.test.ts`.

### The unpaid grace and the invoice SMS (self-serve step 5c)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 4 as built: the
unpaid grace and the invoice SMS (5c)" (SS-5c.1 to SS-5c.12); [platform.md](platform.md) → "The
unpaid grace and the invoice SMS". A self-serve institute's invoice still open 15 days after its
due date (18 with a claim waiting) makes it read-only by an `UNPAID` system exit; paying lifts it.
Two migrations; one new platform table and enum; no new role, no Docker or deploy change. Every
changed function keeps its signature (`CREATE OR REPLACE`).

- **`20261231135900_invoice_reminder_sms_purpose`**: `platform_sms_purpose` gains
  `INVOICE_REMINDER`, alone (a new enum value cannot be used in the transaction that adds it).
- **`20261231140000_billing_unpaid_grace`** (its header gives the `diff` commands that show what
  changed in the functions made again):
  - **`platform_invoice_reminders`** with the enum `invoice_reminder_kind` (`ISSUE`, `DUE`,
    `OVERDUE`): one claim row per invoice and kind (`institute_id`, `invoice_id`, `kind`,
    `created_at`; unique `platform_invoice_reminders_once (invoice_id, kind)`). Jantrik's own
    record, as `platform_trial_reminders`: no `tenant_id`, no RLS, no foreign key (its check
    would lock the invoice's row while the claims are made), grants only (`jantrik_platform`
    SELECT and INSERT; nobody updates or deletes). Written by `billing_invoice_reminders` alone.
    Exit class `JANTRIK` (`src/exit/tables.ts`).
  - **`billing_invoice_grace(invoice)`** (stable, an invoker owned by the migration's role,
    search_path pinned; EXECUTE for `jantrik_platform` and `jantrik_app`, which reads its own
    invoices' grace on `/billing` under RLS; the review of #220, round 1, S2): an invoice's grace,
    counted here only. `issue_on` the later of its issue date and the day it was written (its
    `created_at` in the institute's time zone); `due_on` the later of its due date and the day
    written + its days to pay (due date − issue date); `lapse_on` that due day + 15, or + 18 while
    a `PENDING` claim on it made before that day (the claim's day) waits; `delayed` whether such a
    claim moved it. An invoice written on its issue date keeps its own dates. One row always (not
    a set): for an invoice the caller cannot read, or none, a row of NULLs; every caller joins it
    to an invoice it read (round 2, N-d). Called by `billing_unpaid_lapse_day`,
    `billing_unpaid_lapse`, `billing_invoice_reminders` and `platform_invoice_grace_due` only
    (pinned); the app login reads it for `/billing` and `/me/billing-notice`, which give a
    self-serve institute's owner its `due_on` (round 2, N-b; a platform-made one's, the printed
    date).
  - **`platform_invoice_grace_due(invoices)`** (round 2, N-b, a default for the owner to confirm;
    stable, a definer owned by
    `jantrik_platform`, search_path pinned, EXECUTE for `jantrik_platform_app` only; an admin's
    session needed, as every platform read): of the invoices given, a self-serve institute's whose
    grace's `due_on` is not their printed due date, with that day, for the platform's invoice
    list and invoice ("Owner's due date").
  - **`billing_unpaid_lapse_day(invoice)`** (the same kind of function; EXECUTE for
    `jantrik_platform` only): its `lapse_on`. Called by `billing_unpaid_lapse`, `billing_lift`
    and `platform_system_lift` only (pinned).
  - **`billing_unpaid_lapse(at, tenant)`** (an invoker owned by the migration's role, EXECUTE for
    `jantrik_platform` only; called by `platform_system_unpaid_lapse()` only): READ COMMITTED
    only. A quick look with no lock finds each self-serve ACTIVE institute with no open exit and
    an open invoice whose lapse day has come by its own day of `at`; each is locked
    (`FOR NO KEY UPDATE`, as the payment, the lift and the billing lock it) and read again in a
    separate statement. The exit: kind `UNPAID`, no requester, access the day after the run's
    day, export 60 days after, `delete_after` the last export day; the reason names the invoice
    whose lapse day came first (its reference and its effective due day). Audited both sides
    (`INSTITUTE_EXIT_RECORDED`, SYSTEM, cause `INVOICE_UNPAID`; the institute's `tenant_exit`
    CREATE, `via: system`). Returns `lapsed` and `pending` (every open `UNPAID` exit not read-only
    whose access has ended), as `platform_system_lapse`.
  - **`platform_system_unpaid_lapse()`** and **`platform_system_invoice_reminders()`**: no
    parameters and no session; definers owned by `jantrik_platform`, EXECUTE for
    `jantrik_platform_app` only, READ COMMITTED checked; on `SYSTEM_PLATFORM` in
    `schema-safety.test.ts`. Each calls its helper with `now()` and every institute.
  - **`billing_invoice_reminders(at, tenant)`** (an invoker, EXECUTE for `jantrik_platform` only;
    called by `platform_system_invoice_reminders()` only): READ COMMITTED only. For each open
    invoice of a self-serve ACTIVE institute with no open exit and no `PENDING` claim on it, the
    kind whose days hold the institute's day of `at` (`ISSUE` from the issue day to the day before
    the due day, `DUE` to the 6th day after it, `OVERDUE` to the day before the lapse day; each
    day its grace's), claimed with `ON CONFLICT DO NOTHING` in one fixed order; only the claims
    inserted now are returned, with what is left to pay, the due day, the institute's read-only
    day (the day after the earliest lapse day of its open invoices), the name, the language and
    the ACTIVE owners' Bangladeshi mobiles. It locks nothing; no audit row (the claims are the
    record).
  - **`billing_lift`** (made again): an open `UNPAID` exit is cancelled as SYSTEM once no `ISSUED`
    invoice is past its lapse day, whatever closed it (no time compared: the review of #220,
    round 1, M1); the reason and cause by what closed one past its lapse day last ("The unpaid
    invoices were paid.", `INVOICE_PAID`; "The unpaid invoice was voided.", `INVOICE_VOIDED`); the
    status back as for `TRIAL_LAPSED`. The billing
    start moves to the lift's day when that day is in a later month than the last period billed
    (a live invoice that is not a top-up invoice, a ৳0 ledger month, a ৳0 yearly month), unless a
    month of a `VOID` invoice (not a top-up invoice), on or after the billing start, has no live
    invoice (not a top-up invoice), ৳0 ledger month or ৳0 yearly month over it: then it is kept, so
    the admin's button bills that month again (round 2, M-A; the owner, 31 Dec 2026). The
    `TRIAL_LAPSED` path is unchanged. **`platform_system_lift()`** (made again by its owner) finds
    `UNPAID` exits too (no `ISSUED` invoice past its lapse day: a void lifts here, at the next
    run).
  - **`generate_invoices`** (made again): an institute with an open `UNPAID` exit is skipped as
    `unpaid` (the run, the sweep and the button alike). **`platform_list_institutes`** (made
    again by its owner): the `UNPAID` filter, and `PAST_DELETE` over `UNPAID` exits too.
  - **`billing_year_top_ups`** (made again: same signature, owner, settings and grants; the owner,
    31 Dec 2026): a yearly month the institute spent read-only on every one of its days (its time
    zone) gets amount 0, so it is decided with no line and no later invoice adds it. A day is
    read-only under an exit of any kind whose `access_ends_on` is on or before it and that is not
    cancelled, or was cancelled on a later day (the lift's own day is not read-only). A month
    read-only on only some days is topped up as before. The run and the top-up invoice both read
    it, so the rule is in one place.
  - **`billing_apply_subscription`** (made again by its owner, `jantrik_platform`: same
    signature, settings and grants; the owner, 31 Dec 2026): after its lock and read, it refuses
    with `BILLING_CHANGED` when the institute's open `TRIAL_LAPSED` exit was written later than
    the choice's transaction began (`created_at > now()::timestamptz(3)`, the precision both
    columns keep). Before, such a choice saved a `subscribed_at` before the exit, so
    `generate_invoices` skipped it as `trial` and the choice did nothing; now the owner chooses
    again and that choice counts. Nothing else in it changed.
- Tests: `unpaid-grace.test.ts` (with committed races on two connections: two lapses at once; a
  payment and the lapse at once, both orders; a yearly month spent wholly read-only),
  `billing-subscribe.test.ts` (a choice and the trial lapse on two connections, both orders: begun
  before the lapse committed, refused; begun while the lapse's transaction was open, waits on the
  lock and counts), `schema-safety.test.ts` (the helpers' owner, settings, runners and callers, the
  claims table's writer, privileges, RLS and unique), `exit-classification.test.ts`.

### Today's count (self-serve step 5a-4)

Plan: [plans/self-serve-saas.md](plans/self-serve-saas.md) → SS-5a2.4 and "Part 4 as built:
today's count (5a-4)". The owner, 31 Dec 2026: "The advance invoice bills today's count. The
end-of-month upward correction stays and closes the dodge."

- Migrations `20270101095900_invoice_students_rule_period_average` (the enum value
  `PERIOD_AVERAGE` of `invoice_students_rule`, on its own: a new value cannot be used in the
  transaction that adds it) and `20270101100000_billing_advance_today_count`. Nothing is
  dropped.
  - **`billing_advance_students(tenant, start)`** (made again: same signature, OUT columns,
    owner, settings and grants): `students` is `billing_active_students(tenant)` (ACTIVE and not
    deleted, now) and `rule` is always `INVOICE_DAY`; `start` is no longer read. Every in-advance
    invoice of a self-serve institute (the 1st's run, a first invoice, a yearly invoice, the
    admin's button) bills it, through `generate_invoices`. A month billed again at its baseline
    keeps its first count and rule, as before.
  - **`generate_invoices`** (made again in place, same signature, owner, settings and grants; the
    header gives the `diff` against 5c's body; the reviews of #221, rounds 1 and 2): **a month
    whose last day is before the institute's today when it is billed** bills its own average
    (`billing_average_students` over its days, rule `PERIOD_AVERAGE`; SS-5a4.1), so its true-up
    adds nothing; **a year with months over** bills the lower of today's count and their lowest
    own average (`PERIOD_AVERAGE` when the average is lower), each ended month then topped up to
    its own (`billing_year_top_ups`, once); **a year billed again after a void** (from the same
    1st) keeps its first count and rule, read from `tenant_billing_year_months.active_students`
    and the voided invoice's `students_rule`. **A void gives back a catch-up**
    (SS-5a4.2): the next invoice gathers again an ended ledger month whose `caught_up_by` is a
    `VOID` invoice and points it at itself; after the institute's lock it locks the `ISSUED`
    invoices carrying its months' catch-ups (the lock `platform_void_invoice` takes), so a void
    and a run at once never both see the carrier live. A carrier `ISSUED` or `PAID` keeps them.
    Both defaults wait for the owner. The comment at the count's call is corrected.
  - The true-up is unchanged and already covers every ended month the ledger holds, a ৳0 one
    (`NO_STUDENTS` or `SETTING_FREE`, no invoice) too: `billing_catch_up` adds the month's own
    average above its baseline, by days, never a credit. A yearly month's top-up
    (`billing_year_top_ups`) is unchanged.
  - `billing_average_students`'s one caller is `generate_invoices` (the schema-safety test pins
    it); its grants stay, as does `jantrik_app`'s EXECUTE on `billing_advance_students` (the
    previous release's GET /billing calls it until it is replaced). `platform_invoices.students_rule`
    keeps every value: `DAILY_AVERAGE` stays on the invoices billed from 5a-2 to 5a-4; a new
    self-serve invoice is `INVOICE_DAY`, or `PERIOD_AVERAGE` when its period was over.
- `GET /billing`'s `activeStudents` reads `billing_active_students` under the institute's login
  (RLS), the same count the next invoice bills.
- Tests: `student-days.test.ts` (a shrinking school; the drop and return, one hundred students and
  all of them; a growing school; a trial's import after the choice; a yearly plan; a voided month
  billed again; the run, the sweep and the button in the same month; a month billed after it
  ended at its own average, with a minimum, at 0; a void of a catch-up's carrier, twice, and on
  two connections), `yearly-top-up.test.ts` (every student off for a year's run; a whole year
  over), `billing-subscribe.test.ts` and `platform-billing.test.ts` (a voided invoice's catch-up
  on the next), `schema-safety.test.ts` (callers).

### The student count recorded at commit (self-serve step 5a-5)

Plan: [plans/self-serve-saas.md](plans/self-serve-saas.md) → SS-5a2.10 and "Fixed in 5a-5" in
"Part 4 as built: the student count, a daily average (5a-2)". The owner, 31 Dec 2026: "Two student
changes at the same instant: yes, fix it in its own small PR." Every count the days record is a
level the institute had once committed; the day keeps the level it started at and every level it
reached. One migration, **`20270101110000_billing_student_days_at_commit`** (its header gives the
`diff` command for `billing_students_changed`); no new role, no queue, no Docker or deploy change.

- **`billing_student_tallies`** (`xact_id` bigint, `institute_id` uuid, `net` integer,
  `origin_changed` boolean default false; primary key (`xact_id`, `institute_id`)): a
  transaction's net change of a self-serve institute's active students (rows that entered "ACTIVE
  and not deleted" less those that left it), and whether it changed the institute's origin. No
  row is ever committed (the commit removes its own; a rollback, of the transaction or a
  savepoint, removes them with it). Grants: `jantrik_platform` `SELECT, INSERT, UPDATE, DELETE`, no
  login any; no RLS (Jantrik's working rows, `institute_id`, as `platform_invoice_reminders`), no
  foreign key (its check would lock the institute's row at each student statement). A table, not a
  setting, so no SQL in a transaction can forge its change (default, owner to confirm). Exit class
  `JANTRIK`, never exported.
- **`billing_students_changed()`** (made again in place by its owner, `jantrik_platform`: owner,
  empty grants, settings and the three statement triggers kept): the same rows in and out per
  institute, but no count and no row of the days: one `INSERT … ON CONFLICT DO UPDATE` of the
  tally, for an institute whose `origin` is `SELF_SERVE`.
- **`billing_tenants_origin_changed()`** on **`tenants_student_days_origin`** (the review of
  #222, round 1, S1), a row trigger `AFTER UPDATE OF origin ON tenants`, `WHEN` the origin
  changes: it marks the institute in the transaction's tally (`origin_changed`; a row of net 0 if
  none), so the commit records only the level it makes (changes made while the institute was
  platform-made are in no tally, so "the count less the change" could be a level it never had).
  It takes no lock but its own row of the tally. A definer of `jantrik_platform`, pinned,
  EXECUTE for no one, in `TRIGGER_DEFINERS`. A flip with no change of students records the level
  now (one `CHANGE` row, no tally row left): a real level, and the start of self-serve billing
  (round 2, N-d; probe P3). An `UPDATE` that sets the origin it already has, or another column,
  adds no tally row and no mark (round 2, N-b; probe P4). One edge, not handled (round 2, N-c;
  probe P5b): a student statement that ran before another transaction's flip to self-serve
  committed added nothing to the tally, so if the flip commits first that change is recorded at
  neither commit, until the next change or the 23:00 sample. It can only under-count, and no path
  flips an origin today (default, owner to confirm).
- **`billing_student_days_commit()`** on **`billing_student_tallies_commit`**, a constraint
  trigger `AFTER INSERT` on the tally, `FOR EACH ROW`, `DEFERRABLE INITIALLY DEFERRED` (it fires at
  the commit, or at a `SET CONSTRAINTS … IMMEDIATE`; nothing is lost either way, but changes
  undone after an early fire leave a row of a level never committed: 10 on, `IMMEDIATE`, 10 off
  records 310 for a level that stayed 300; no app code runs it): the transaction's first event
  takes its whole tally (`DELETE … RETURNING`); then READ COMMITTED only
  (`BILLING_READ_COMMITTED`; default, owner to confirm), checked before any lock so such a commit
  fails at once; the advisory lock of each institute in the keys' order (the key
  `hashtextextended('student-days:' || institute, 0)`); the day from `clock_timestamp()`
  (Asia/Dhaka) under the locks (default, owner to confirm); and for each covered institute
  (`billing_student_days_covered`) its count (`billing_active_students`, a new statement after
  the lock) and one `CHANGE` row (`billing_add_student_day`) at the larger of the count and the
  count less its change, or the count alone when the transaction changed its origin. A definer
  owned by `jantrik_platform`, search_path pinned, EXECUTE for no one, in `TRIGGER_DEFINERS`; it
  never reads the context.
- **Locks:** the institute's lock is its transaction's last, at its commit; its holder then needs
  only the other institutes' locks (one order), the day row's insert and that row's `KEY SHARE`
  on `tenants`, which no transaction that writes students blocks (none takes `FOR UPDATE` on
  `tenants`). Two transactions writing one institute commit one after the other; no deadlock
  (tested). `SET CONSTRAINTS … IMMEDIATE` followed by more writes, against another writer
  committing, can end in 40P01 (the API's 409 `BUSY`), never a hang. The plan's SS-5a2.10 gives
  the edges, the purge's safe orders for X2b, and the cost (about 0.2 ms more a self-serve
  write with its own commit; less for one transaction of many statements, and for platform-made
  institutes).
- Tests: `student-days.test.ts` (with real commits on two or three connections: the off-and-on
  pair in both commit orders, two adds, a rollback and a savepoint, two institutes in opposite
  orders; one transaction off and on again, an import in one transaction, `SET CONSTRAINTS`, READ
  COMMITTED only, refused before any lock; an origin changed in the transaction, both ways; the
  same origin set again or another column changed, no mark; a flip with no student change; a
  savepoint released; a commit trigger fired in a savepoint rolled back; a commit failing on a
  later deferred foreign key; no lock for a platform-made write; the purge's safe orders; the
  tests that read the days inside a transaction pass a commit point first, and the helpers' own
  flips are a test's history, `forgetTally`, which refuses a real change),
  `schema-safety.test.ts` (`TRIGGER_DEFINERS`, the writers and callers, the commit and origin
  triggers, the tally's grants, key and columns), `exit-classification.test.ts`.

### Sign-up requests (self-serve step 6a)

[plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 2 as built: sign-up, the server side
(6a)" (SS-6a), Tier C. A person signs up their own institute with a proven phone; the request is
written first and records how far its steps got, so a nightly job can finish a sign-up a submit
left part-way.

- `20270101120000_signup_requests`: the enums `signup_mode` (`OPEN`, `APPROVAL`, `CLOSED`) and
  `signup_state` (`RECEIVED`, `USER_READY`, `INSTITUTE_READY`, `COMPLETED`, `PENDING_APPROVAL`,
  `REJECTED`, `ABANDONED`); `platform_settings.signup_mode` (default `CLOSED`) and
  `signup_daily_cap` (default 30, CHECK 0–1 000); the table **`signup_requests`**: a platform
  table (no `tenant_id`, no RLS), `REVOKE ALL FROM PUBLIC`, `SELECT, INSERT, UPDATE, DELETE` for
  `jantrik_platform` only (no login role reads it). It keeps the phone's HMAC (`phone_hash`, 64
  hex digits), the phone itself only while the request is live (a CHECK: present in `RECEIVED`,
  `USER_READY`, `INSTITUTE_READY` and `PENDING_APPROVAL`, NULL otherwise), the address, the
  form's values (names, type, link name, modules with CORE, students, the Terms version), the
  state, the queue's reason (`APPROVAL_MODE`, `ADDRESS_CAP`, `DAILY_CAP`), the user and the
  planned institute id, the attempts and the last error code. CHECKs pin each state's columns. A
  partial unique index `signup_requests_one_live_per_phone` (`phone_hash` where the state is not
  `REJECTED` or `ABANDONED` and `trial_released_at` is NULL) keeps one live request, and so one
  self-serve trial, per phone. No role gets `UPDATE` on `tenants.origin` (4a's pins hold): the
  institute is `SELF_SERVE` from its insert (next migration). Review round 1 (1 Jan 2027,
  SS-6a.17 to SS-6a.30): `user_created` (whether step 2 made the person; known from it on);
  `forgotten_at`, with the names, the address and the user's id nullable (`signup_requests_forgotten`:
  only a COMPLETED request is forgotten, and then none of them is left; otherwise all are there);
  `signup_requests_names` also refuses a hidden character or a stack of marks in each name
  (review round 2, SS-6a.32: `signup_name_hidden(name)`, an IMMUTABLE SQL function, EXECUTE for
  `jantrik_platform` only, whose class is generated from Unicode 17.0 to refuse exactly what the
  API's `nameHasHiddenText` refuses: the controls, the separators, every format character and
  default-ignorable code point but ZWNJ and ZWJ, the Hangul and braille blanks, and more than 4
  combining marks in a row; `signup-names.test.ts` checks every code point: on any Node, all it
  refuses the API refuses too; exact parity only on the Unicode its comment names, otherwise that
  test is skipped and says a migration should make the class again, review round 3, SS-6a.37);
  the partial index `signup_requests_unfinished_institute_idx` (`institute_id` where
  not `COMPLETED`: `/billing`'s check); and `platform_sms_logs_phone_bd_format` made again to let
  an `OTP` row keep the phone masked (`+8801dXXXXXddd`, a sign-up code's).
- `20270101120100_signup_functions`: `signup_request_view(id)` (invoker, EXECUTE for
  `jantrik_platform` only: the request as the API sees it). Definers owned by `jantrik_platform`,
  `search_path` pinned, EXECUTE for `jantrik_platform_app` only (granted before `OWNER TO`), each
  refusing a transaction that is not READ COMMITTED (MD-31):
  - `platform_system_signup_mode()`;
  - `platform_system_signup_open(...)`: under one advisory lock, the mode (`CLOSED`), the phone's
    live request (`SIGN_IN_INSTEAD` for a completed one, `PENDING`, or `RESUME` with the stored
    values), the type (`UNKNOWN_INSTITUTE_TYPE`), the link name (`SLUG_TAKEN`: an institute's, an
    unfinished request's, or one waiting for approval under 7 days), then the queue (`APPROVAL`
    mode; 3 automatic sign-ups from the address today, Dhaka's day; the daily cap) or `CREATE`.
    Bad input (CORE or an unknown module among the picked, a malformed value, a reserved link
    name, a name `signup_name_hidden` refuses) is `PLATFORM_BAD_SIGNUP`;
  - the steps: `platform_system_signup_user(request, user, created)` (`RECEIVED` → `USER_READY`,
    recording `user_created` once; answers what is recorded; a forgotten request, whose user is
    cleared, is refused like any other finished one: `IS NOT DISTINCT FROM`, review round 2),
    `platform_system_signup_institute(request)` (→ `INSTITUTE_READY` once the institute with the
    planned id, the link name, `SELF_SERVE` and a later `created_at` exists),
    `platform_system_register_institute(request)`: the institute and its plan row locked, re-read
    and checked (made by this request, `SELF_SERVE`); the trial end (the day the institute was
    made, in its time zone, never after today: `least(created_at, now())`, review round 2,
    - `trial_days`) and the trial SMS ceiling into its `tenant_subscriptions` row (a new one, or a
      row of an admin's limits alone, whose student limit and SMS ceiling stay); a SYSTEM
      `INSTITUTE_CREATE` audit row with cause `SELF_SERVE_SIGNUP` and the modules read from
      `tenant_modules`, never from the caller; the request `COMPLETED`, its phone cleared. A row
      with a plan name, a trial end or an owner's choice already there is kept (no trial; an empty
      SMS ceiling becomes the trial's; the audit row says `planBefore`): the security review of 6a.
      It never writes `tenants`. Idempotent: a completed request answers `registered: false`. It
      writes a priced table without a setting-history row (the trial has no price; listed in
      `schema-safety`). Until it, the owner's choice waits: `billing_apply_subscription` (made again
      in 20270101120100, word for word 20261231140000's but this check) answers `BILLING_CLOSED`
      while the institute has a sign-up request that is not `COMPLETED`; it reads the request after
      the institute's lock without locking it, and the registration locks the request then the
      institute, so the two never wait in a cycle (finding 3);
  - `platform_system_signup_failed(request, code)`: attempts + 1 and the code; a link name lost
    or a type gone before the institute exists abandons the request (phone cleared). Its
    `FOR UPDATE` waits for an institute's insert in progress (the helper below holds the request
    `FOR KEY SHARE`), so it never abandons a request whose institute is being made;
  - `platform_system_signup_sweep()`: deletes `REJECTED` and `ABANDONED` requests untouched 90
    days, abandons `PENDING_APPROVAL` ones untouched 90 days (`NOT_DECIDED`), forgets the person
    of a request `COMPLETED` 90 days ago (names, address, user cleared; `forgotten_at`), and lists
    up to 200 unfinished ones untouched 15 minutes, the least recently tried first;
  - `platform_system_signup_resumable(phone_hash)`: the institute of the phone's unfinished
    request, or NULL (the API's owner check passes over it, so a retry resumes);
  - `platform_system_admission_code(institute, day, phone, body, segments)` (review round 2,
    SS-6a.31): a self-serve institute's public admission code, logged as it is issued. Under the
    institute's SMS lock (`pg_advisory_xact_lock(hashtextextended('sms:' || id, 0))`, the one
    `TenantSmsService` takes to queue), it reads the plan's ceiling (or 0) and the day's queued or
    sent SMS of every kind, and only while they are fewer inserts the code's `sms_logs` row
    (`ADMISSION_OTP`, `QUEUED`, the code masked), so the institute's own SMS count it at once and
    the two never pass the ceiling together. Answers `{ceiling: null}` for a platform-made
    institute (nothing written: its job logs its code, as before), else `{ceiling, smsLogId}`
    (null: no room). `jantrik_platform` gains `INSERT` on that row's columns of `sms_logs` only
    (`id, tenant_id, phone, purpose, status, segments, body, local_date, send_after`), and the
    policy `platform_admission_code` (`FOR INSERT TO jantrik_platform`: `ADMISSION_OTP` and
    `QUEUED` only); no `SELECT` on the phone or the body (no `RETURNING`);
  - `platform_set_signup_settings(mode, cap, ip)`: an admin's session; audited `SETTINGS_SIGNUP`
    with from and to;
  - **self-serve from its insert** (SS-6a.7): the restrictive tenants insert policy
    `app_insert_platform_origin` is made again (`DROP` and `CREATE`): `origin = 'PLATFORM'` as
    before, or `SELF_SERVE` for the row whose `id` is the context's institute
    (`app_current_tenant_id()`) and whose `slug` is `signup_planned_slug()`: the link name a
    request in `USER_READY` planned for that institute, or NULL; and the row a `TRIAL` that is
    not suspended, made now (`signup_made_now(created_at, statement_timestamp())`: at most a
    minute after the statement's start, since Prisma fills `created_at` from the API's clock as it
    sends the insert, and on no later Dhaka day than the statement's; a plain SQL function,
    EXECUTE for `jantrik_app` only, review round 3, SS-6a.38) and in `Asia/Dhaka`, the only zone
    at launch (review round 2, SS-6a.33: the trial counts from that day in that zone). That
    helper is a definer of `jantrik_platform` (the requests are its),
    `VOLATILE` (it reads the request `FOR KEY SHARE`, held until the insert's transaction ends),
    no parameter, pinned, EXECUTE for `jantrik_app` only (the policy runs as the inserting role);
    the policy is its only user. Any `jantrik_app` transaction in the planned institute's context
    may also call it directly: it learns the link name it would insert and holds that one request
    until it ends (that request's steps wait; nothing else). Only the sign-up's own step has that
    context (the id is the request's secret), so it is the step holding its own request (review
    round 2, B nit; no change). So
    nothing ever flips an origin, and 5a-5's commit-time count records a sign-up's student levels
    from its first commit (SS-5a2.10).
- `EXIT_TABLES`: `signup_requests` is `JANTRIK` (not exported, kept by Jantrik; its own 90 days).
- Tests: `signup-requests.test.ts` (grants, no RLS, who may run each function, READ COMMITTED,
  the settings and their setter, each outcome of the open, the row CHECKs, a whole sign-up
  committed step by step with the modules read from the institute, the register's refusals, the
  failure, the sweep; the self-serve insert's refusals, a plan or limits row before the
  registration, and students before and after it each recorded at their own commit; review round
  2: the admission code's row and its room, the insert made now in Asia/Dhaka, the trial never
  from a later day, step 2 on a forgotten request, the resumable request among others' newer
  ones, the names), `signup-names.test.ts` (every code point, the database against the API),
  `schema-safety.test.ts` (`SYSTEM_PLATFORM`; the table's writers and no writer of the origin
  column; the helper and the policy; the priced-table exception), `trial-lapse.test.ts` (no role
  updates the origin; the policy's exact check), `exit-classification.test.ts`.

### Sign-up decisions (self-serve step 6c)

[plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 2 as built: the platform side (6c)";
the routes: [auth.md](auth.md) → The platform's side (6c). Tier C.

- `20270101130000_signup_decision_sms_purpose`: the platform SMS purpose `SIGNUP_DECISION`, alone
  (an enum value is usable only after its commit).
- `20270101130100_signup_decisions`: on `signup_requests`, `decided_at`, `decided_by`,
  `reject_reason`, `trial_released_by` and `trial_release_reason`, pinned by six CHECKs
  (`signup_requests_decided`: both or neither; `_waiting_undecided`: a waiting request has no
  decision; `_decision_queued`: only a queued request (`queued_reason`) is ever decided;
  `_queued_decided`: a queued request goes on (`RECEIVED` to `COMPLETED`) only by an approval, so
  only `ABANDONED` or `REJECTED` otherwise; `_rejected`: `REJECTED` exactly when decided with a
  reason of 3–500, otherwise no reason; `_released`: a release is on a `COMPLETED` request, with
  who, and why (3–500) until the person is forgotten, never after). Each holds on every path: 6a's
  submit, approve, reject, the sweep's abandon and deletion, the 90 days' forgetting (review round
  1). `platform_sms_logs_phone_bd_format` made again so a `SIGNUP_DECISION` row keeps the phone
  masked and only masked (an `OTP` row either way, every other row whole); `signup_request_view`
  made again in place (+ `decidedAt`: the steps know an approved request and send its SMS). Definers owned by `jantrik_platform`, `search_path`
  pinned (`pg_catalog, public, pg_temp`), EXECUTE for `jantrik_platform_app` only (granted before
  `OWNER TO`); the admin's take the admin from the signed context
  (`app_current_platform_admin_id()`), audit in `platform_audit_logs`, and, where they lock,
  refuse a transaction that is not READ COMMITTED and lock before they read:
  - `platform_list_signup_requests(state, institute, offset, limit)`: one page, newest first, the
    total; the phone masked here (`+88017XXXXX678`), a forgotten request's person never shown
    (the institute's own names instead), and for a waiting one whether its link name is free now;
  - `platform_approve_signup(request, slug, ip)`: under 6a's open lock
    (`hashtextextended('signup_requests:open', 0)`), then the request `FOR UPDATE`: it must wait
    (`PLATFORM_SIGNUP_NOT_WAITING`), its type be active (`PLATFORM_SIGNUP_TYPE_GONE`), its link
    name or the admin's pick be valid (`PLATFORM_BAD_SLUG`) and neither an institute's nor another
    live request's (`PLATFORM_SLUG_TAKEN`); it becomes `RECEIVED` with its planned institute's id,
    `decided_at` and `decided_by`, audited `SIGNUP_APPROVED`. It keeps its `queued_reason`, so it
    counts toward no cap. 6a's step functions then make the institute from the row;
  - `platform_reject_signup(request, reason, ip)`: `REJECTED` with the reason
    (`PLATFORM_REASON_REQUIRED` otherwise), the phone cleared and returned once with the locale
    (for the SMS), audited `SIGNUP_REJECTED`;
  - `platform_release_signup_trial(request, reason, ip)`: a `COMPLETED` request not released yet
    (`PLATFORM_SIGNUP_NOT_RELEASABLE`), `trial_released_at`, by and why (the why in the audit only
    when the request's person is forgotten already), audited `SIGNUP_TRIAL_RELEASED` with the
    institute as its target;
  - `platform_signup_slug_held(slug)`: whether a live request holds the name (unfinished, or
    waiting under 7 days), for the admin's create;
  - `platform_system_signup_released(phone_hash)` (no session; `SYSTEM_PLATFORM` in
    `schema-safety`): the institutes of the phone's released requests, which the API's owner
    check passes over;
  - `platform_get_settings` (+ `signupMode`, `signupDailyCap`) and `platform_list_institutes`
    (+ the self-serve filters `TODAY`, Dhaka's day, and `NO_PLAN`: not a deleted institute's
    tombstone, with no plan row, or one with no plan, no trial end and no owner's choice) made
    again in place, signatures kept;
  - `platform_system_signup_sweep` made again in place by its owner: the 90 days' forgetting
    also clears `trial_release_reason` (free text), keeping when and who; otherwise 6a's, word for
    word (the migration's comment has the `diff`).
- `EXIT_TABLES`: unchanged (`signup_requests` is `JANTRIK`, its new columns too; exit.md).
- Tests: `signup-decisions.test.ts` (grants and pinning, the session, READ COMMITTED, approve and
  the steps after it, its refusals, the name re-check and the admin's pick, a type gone, two
  approvals at once, approve's open lock against a concurrent open of the same name, the 7-day
  hold in approve and the list, reject, release then the same phone again, no released request
  before a release, the list and its cap, held names, the settings, the CHECKs, the forgetting of
  a release's reason, a deleted institute never "no plan", the masked SMS row),
  `schema-safety.test.ts` (the system function; the table's writers), `signup-requests.test.ts`
  (the sweep's fixture sets a queued rejection's decision; the open's and approve's reserved
  names are the API's).

### RFID cards (phase 2 item 9b-1, docs/devices.md → Cards)

One migration, `20261221102723_person_cards`: the enums `kiosk_card_format` (DECIMAL, HEX) and
`card_end_reason` (LOST, REPLACED, RETURNED, MISTAKE, OTHER), one tenant table and three plain
columns on `attendance_settings`. No policy, grant or function of an existing table changes.

- **`person_cards`**: a card a student (`(tenant_id, student_id)` → `students`) or a staff member
  (`(tenant_id, staff_user_id)` → `staff_profiles (tenant_id, user_id)`, so only this
  institute's staff) holds, exactly one of the two (`person_cards_one_holder`); `card_no`, the
  number as `normalizeCardNo` leaves it (`^[1-9][0-9]{2,19}$`); `note` (one plain line, ≤ 200);
  `created_by_id`; and the ending columns `ended_at`, `ended_by_id`, `end_reason` (all or none,
  `person_cards_ended`). Forced RLS with the wrapped `tenant_isolation` policy, `UNIQUE
(tenant_id, id)`, every key `ON DELETE RESTRICT ON UPDATE RESTRICT`. The partial unique index
  `person_cards_active_no (tenant_id, card_no) WHERE ended_at IS NULL` keeps one active holder
  per number per institute (another institute may use the same number); indexes on the tenant
  with the student, the staff member and `created_at`. Grants `SELECT, INSERT` and `UPDATE
(ended_at, ended_by_id, end_reason, updated_at)` only; **no DELETE**: an ended card keeps its
  row, so who held a number on a day stays answerable.
- **`attendance_settings`** gained `kiosk_repeat_minutes` (SMALLINT, default 5, CHECK 1–60),
  `kiosk_out_from` (TIME, default 12:00) and `kiosk_card_format` (default DECIMAL): plain
  columns under the table's existing grants (the app's is on the whole table; the receiver's
  column SELECT does not name them).
- Exit: INSTITUTE (`src/exit/tables.ts`). Audit entities `person_card` and `person_cards_batch`,
  NOT_YET_LISTED in the retention list. Tests: `person-cards-rls.test.ts` (isolation, composite
  keys, grants, the active-number index, every CHECK, the settings' defaults and range);
  `schema-safety.test.ts` lists the table.

### The institute website (phase 2 item 8c, docs/website.md)

Three migrations. `20261224013105_stored_file_kind_website_image` adds `WEBSITE_IMAGE` to
`stored_file_kind`, alone (a new enum value cannot be used in the transaction that adds it).
`20261224013244_website_builder`: the enums `website_template` (CLASSIC, MODERN) and
`website_page_kind` (HOME, ABOUT, ADMISSION, NOTICES, GALLERY, CONTACT) and four tenant tables.
Forced RLS with the wrapped `tenant_isolation` policy and `UNIQUE (tenant_id, id)` on all four;
every key `ON DELETE RESTRICT ON UPDATE RESTRICT`. No role, definer function or policy for
anyone but `jantrik_app`: nothing here is readable without a login (the public part is phase 3,
Tier C). `20261224024735_website_checks` re-makes two CHECKs to match the schema
(`website_pages_blocks`, `website_settings_contact_email`, below).

- **`website_settings`**: one row per institute (`UNIQUE (tenant_id)`), written on the first
  save: `template`, `theme_preset` (NULL: the institute's app theme), `contact_address_bn/_en`
  (1–300, line breaks allowed), `contact_phone` (`^\+?[0-9]{5,15}$`), `contact_email` (≤ 254;
  one word around an @ with no JS-`\s` space, and no control, bidi or zero-width character:
  `20261224024735_website_checks`, so nothing the schema accepts fails it, U+0085 included),
  `map_url` (`^https?://[^[:space:]]+$`, ≤ 500), `social_links` (a JSON array of at most 5),
  `search_description_bn/_en` (1–300), `updated_by_id`. Grants `SELECT, INSERT` and UPDATE of
  those columns and `updated_at`; no DELETE.
- **`website_pages`**: `kind` (`UNIQUE (tenant_id, kind)`), `title_bn` (1–60) and `title_en`,
  `blocks` (a JSON array of at most 30, at most 100 000 bytes since
  `20261224024735_website_checks`; the schema allows 90 000 bytes of its JSON, under the 100 KB
  body limit, P8-x6; its shape is the shared
  `websiteBlockSchema`), `sort_order` (0–20), `in_menu`, `updated_by_id` (NULL until a person
  edits the page: a template change re-makes only such pages). `website_pages_home`: HOME is
  first and in the menu. Made from the template on the first read (no backfill). Grants `SELECT,
INSERT` and UPDATE of the title, blocks, order, menu, `updated_by_id` and `updated_at`; never
  `kind`; no DELETE.
- **`website_posts`**: the website's notices: `title_bn` (1–150), `title_en`, `body_bn` (1–5000,
  line breaks allowed), `body_en`, `posted_on` (2000–2100), `pinned`, `notice_id` (`(tenant_id,
notice_id)` → `notices`; `UNIQUE (tenant_id, notice_id)`: a notice is copied once),
  `created_by_id`, `updated_by_id`. Index `(tenant_id, pinned, posted_on DESC)`. Grants `SELECT,
INSERT, DELETE` and UPDATE of the texts, date, pin, `updated_by_id`, `updated_at`; never
  `notice_id` or `created_by_id`.
- **`website_gallery_items`**: `album_bn` (1–60), `album_en`, `(tenant_id, image_file_id,
image_file_kind)` → `stored_files (tenant_id, id, kind)` with `image_file_kind` always
  `WEBSITE_IMAGE` (a CHECK; `UNIQUE (tenant_id, image_file_id, image_file_kind)`), `caption_bn/_en`
  (1–200), `sort_order` (0–10 000), `created_by_id`, `updated_by_id`. Index `(tenant_id, album_bn,
sort_order)`. Grants `SELECT, INSERT, DELETE` and UPDATE of the album, caption, order,
  `updated_by_id`, `updated_at`; never the file.
- **`stored_files`**: `stored_files_mime` and `stored_files_size` re-made word for word from
  `20261220230000_support_screenshots` (`SUPPORT_SCREENSHOT` included) with `WEBSITE_IMAGE`
  added (WebP or JPEG, at most 256 000 bytes; `NOT VALID`, then `VALIDATE`). A website picture
  counts in the institute's storage; at most 300 a site (P2-8c.12), counted under the files lock.
- Stale writes: pages, settings, posts and pictures compare `updated_at` (409 `STALE`); page,
  settings and new-post writes take the site's advisory lock.
- Exit: INSTITUTE (`src/exit/tables.ts`; `map_url` and `social_links` reviewed: links, not
  secrets). Audit entities `website_settings`, `website_page`, `website_post`,
  `website_gallery_item`, NOT_YET_LISTED in the retention list. Tests: `website-rls.test.ts`
  (isolation, composite keys, uniques, grants, every CHECK), `files-rls.test.ts` (the kind's mime
  and size), `schema-safety.test.ts` lists the four tables.

Phase 2a (the people page and the institute's own pages, P2-8c.21 to P2-8c.27): two migrations.
`20261226214902_website_page_kind_people` adds `PEOPLE` to `website_page_kind`, alone (as
`WEBSITE_IMAGE`). `20261226214903_website_people_and_own_pages`: the enum `website_person_group`
(TEACHER, STAFF, COMMITTEE) and two tenant tables, forced RLS with the wrapped `tenant_isolation`
policy, `UNIQUE (tenant_id, id)`, every key composite and `ON DELETE RESTRICT ON UPDATE RESTRICT`,
indexes leading with `tenant_id`. No grant, policy or column grant of an existing table changes;
neither table is append-only.

- **`website_people`**: `group`, `name_bn` (1–100, one line, plain) and `name_en`,
  `designation_bn/_en` (1–100), `photo_item_id` (`(tenant_id, photo_item_id)` →
  `website_gallery_items`, nullable: the app clears it before deleting the picture),
  `staff_profile_id` (`(tenant_id, staff_profile_id)` → `staff_profiles`, nullable,
  `UNIQUE (tenant_id, staff_profile_id)`: a staff member is added once), `sort_order`
  (0–10 000), `created_by_id`, `updated_by_id`. Index `(tenant_id, group, sort_order)`. No phone
  or e-mail column (P2-8c.3). Grants `SELECT, INSERT, DELETE` and UPDATE of the group, names,
  designations, photo, order, `updated_by_id`, `updated_at`; never `staff_profile_id` or
  `created_by_id`.
- **`website_own_pages`**: `path` (1–40, `^[a-z0-9]+(-[a-z0-9]+)*$`, `UNIQUE (tenant_id, path)`),
  `title_bn` (1–60) and `title_en`, `blocks` (a JSON array of at most 30, at most 100 000 bytes,
  as `website_pages`), `sort_order` (1–100), `in_menu`, `created_by_id`, `updated_by_id`. Grants
  `SELECT, INSERT, DELETE` and UPDATE of the path, titles, blocks, order, menu, `updated_by_id`,
  `updated_at`.
- Stale writes compare `updated_at` (409 `STALE`); a new person, a new or changed own page and a
  menu save take the site's advisory lock. Exit: INSTITUTE (`src/exit/tables.ts`). Audit entities
  `website_person` and `website_own_page`, NOT_YET_LISTED in the retention list. Tests:
  `website-rls.test.ts` (isolation, composite keys to another institute's picture or staff
  profile, the uniques, grants, every CHECK, the PEOPLE kind), `schema-safety.test.ts` lists both
  tables.

Phase 2b (publishing, P2-8c.28 to P2-8c.34): one migration, `20261226235100_website_publications`:
the enum `website_publication_action` (PUBLISH, OFFLINE) and one tenant table, forced RLS with the
wrapped `tenant_isolation` policy, `UNIQUE (tenant_id, id)`, keys `ON DELETE RESTRICT ON UPDATE
RESTRICT`. **Append-only**: no grant, policy or column grant of an existing table changes, and
nothing here is readable without a login (phase 3's role and definer functions are Tier C).

- **`website_publications`**: `seq` (1, 2, 3, … per institute, ≥ 1; one unique index
  `(tenant_id, seq DESC)`, which is also the "latest row" read), `action`, `snapshot` (jsonb, the
  version 2 `WebsiteSnapshot` as `GET /website/preview` builds it), `snapshot_hash` (SHA-256 of
  its canonical JSON, `^[0-9a-f]{64}$`), `snapshot_bytes` (2 to 4 000 000), `created_by_id`,
  `created_at`. `website_publications_snapshot`: the three snapshot columns are present iff the
  action is PUBLISH (and the snapshot is a JSON object). Grants **`SELECT, INSERT` only**: a
  publication or a take-offline is never changed or deleted (P2-8c.2). The state is the latest row
  by `seq`. Writes take the site's advisory lock and compare the latest `seq` (409 `STALE`).
- Exit: INSTITUTE (`snapshot_hash` reviewed: a fingerprint, not a secret; `snapshot` excluded
  from the export, P2-8c.34: the website's own text, already exported from the draft tables). Audit entity
  `website_publication` (its number, action, size and hash; never the snapshot), NOT_YET_LISTED
  in the retention list. Tests: `website-rls.test.ts` (isolation, UPDATE and DELETE denied, every
  CHECK, one row per number), `schema-safety.test.ts` lists the table.

## Querying: `withContext`, `withTenant`, `tenantClient`

> **In the API, services never call these.** Every authenticated request already runs inside one
> RLS transaction (tenant + user) opened by `TenantContextInterceptor`. Inject `Db` and use
> `this.db.tx`. An ESLint rule forbids these imports outside `apps/api/src/tenancy` and
> `apps/api/src/auth`. See [docs/auth.md](auth.md).

`withContext(prisma, { tenantId?, userId? }, fn)` opens one transaction for that institute and/or
person; `withTenant(prisma, tenantId, fn)` is the tenant-only shorthand.

Both read the transaction's backend and start (one round trip), sign them with the request
context key and set `app.context` with `set_config(..., true)`, the parameter-safe form of
`SET LOCAL` (The request context, above). The value disappears when the transaction ends, so a
pooled connection never carries one tenant into the next request. **Never set a context any other
way:** a hand-made value is refused (42501). The process must have registered where the key comes
from first (`setRequestContextKeySource`): the API's `LoginPrismaService`, the seed and the test
helpers do; without it `withContext` throws.

```ts
import { createPrismaClient, tenantClient, withTenant } from '@jantrik/db';

const prisma = createPrismaClient(process.env.DATABASE_URL); // app role

// One unit of work, one transaction: several reads/writes, raw SQL.
await withTenant(prisma, tenantId, async (tx) => {
  const student = await tx.student.create({
    data: { tenantId, studentCode: 'S-1', nameEn: 'Rafi' },
  });
  await tx.enrolment.create({ data: { tenantId, studentId: student.id /* … */ } });
  await tx.$queryRaw`SELECT count(*) FROM students`; // scoped
});

// Convenience for single queries: each model call runs in its own scoped transaction.
const db = tenantClient(prisma, tenantId);
const students = await db.student.findMany();
```

|                                           | `withTenant(prisma, id, fn)`   | `tenantClient(prisma, id)`      |
| ----------------------------------------- | ------------------------------ | ------------------------------- |
| Transaction                               | one, around the whole callback | one per model operation         |
| Several writes that must succeed together | ✅                             | ❌ (each is separate)           |
| `$queryRaw` / `$executeRaw`               | ✅ scoped                      | ❌ **not scoped**: sees no rows |
| Typical use                               | services and commands          | simple reads                    |

You still pass `tenantId` in `data` when you create rows. RLS rejects the write if it doesn't
match the context.

Without either helper, queries run with no tenant and return nothing. That is intended.

### The isolation level: READ COMMITTED, pinned (MD-31)

Several money paths take a lock and then read: a fund's balance after its row lock (donations,
MD-27), "is this TrxID used" after the TrxID's advisory lock (fees and donations, MD-26, MD26-e),
a student's seat or meal plan after the room's or plan's row (boarding, MB-24). That is right only
at READ COMMITTED, where each statement sees what committed before it. At REPEATABLE READ or
SERIALIZABLE the snapshot is taken at the transaction's first statement, so the read after the
lock misses what committed during the wait. Postgres' default is READ COMMITTED, but
`default_transaction_isolation` set on the server, the database, a role or a session would have
silently changed every transaction. So the level is never left to it for any transaction the app
opens (`packages/db/src/tenancy/isolation.ts`):

- **Every context transaction states it.** `withContext` (so `withTenant`, `tenantClient`, the
  request transaction of `TenantContextInterceptor` and `RequestTransaction.run`,
  `TenantJobRunner`, the public admission, payment-signal and verification routes, and the login
  steps) and `withPlatformSession` give Prisma `isolationLevel: 'ReadCommitted'`. Prisma's pg
  adapter sends `BEGIN`, then `SET TRANSACTION ISOLATION LEVEL READ COMMITTED`, before the
  callback runs, so before the context is signed. Cost: one round trip per transaction.
- **And reads it back.** The round trip that signs the context (or sets the empty one, or the
  platform session) also reads `transaction_isolation` and `transaction_read_only`; any other
  level is refused before `fn` runs, so a Prisma or driver change that stopped sending the level
  fails closed.
- **Every bare `$transaction`** of a client `createPrismaClient` makes also states READ COMMITTED
  (the client's `transactionOptions`): the refresh-token lookup, the SMS rate read, the health
  check, the platform CLI, the seeds, and the platform's system run (`PlatformSystemService`,
  self-serve step 3), which locks and then reads, so it also reads `transaction_isolation` back
  and refuses any other level before its function runs, as `withPlatformSession` does.
- **Every connection starts at READ COMMITTED:** `createPrismaClient` sends
  `-c default_transaction_isolation=read\ committed` as the connection's start-up `options`,
  after the options the connection would have had: the connection string's own, else `PGOPTIONS`
  (an empty `options=` counts as none). Every string is parsed by node-postgres' own parser,
  `pg-connection-string`, so its options are found as node-postgres finds them (an encoded name
  such as `op%74ions`, a string the WHATWG URL parser refuses such as an empty host with the
  socket in `?host=`); a string it cannot read throws. Only the options move into the pool's
  config: the string stays the string without them (checked by parsing it again), so its other
  parameters stay connection parameters and never become pool or client settings. A
  start-up option wins over the server's, the database's and the role's setting, so statements
  outside any transaction run READ COMMITTED too: the device receiver's `ingest_*` calls (which
  lock a device row and read after it), the logins' lookups, the start-up checks, and the
  transactions Prisma opens itself (a nested write outside `$transaction`, chunked queries), which
  state no level and follow the connection's default. No app path locks and then reads that way.
  A trailing backslash in the string's own options would escape the space before ours: that is a
  malformed setting, not handled.
- **And every service checks it at start-up:** `readLoginPrivileges` also reads the connection's
  `default_transaction_isolation` and where it comes from (`pg_settings.source`), and
  `loginStartupVerdict` refuses anything but READ COMMITTED from the start-up option itself
  (source `client`), in every environment. So the API's four logins (app, platform, password
  login, receiver) and the worker fail closed if the start-up option is lost, e.g. to a connection
  pooler that drops `options` (PgBouncer refuses them unless told to ignore them, which drops
  them), also while the server's own default happens to be READ COMMITTED: a later
  `ALTER DATABASE` or `ALTER ROLE … SET default_transaction_isolation` would otherwise change new
  connections unseen. The refusal has its own message (`connectionRefusal`: "DATABASE_URL: the
  connections do not start at READ COMMITTED: …"), since the login itself may be right.
- **The one exception** is the institute export's snapshot (X1-d, [exit.md](exit.md)):
  `withContext(…, { snapshot: true })`, used only through the job runner's
  `TenantJobRunner.run(…, { snapshot: true })`, is REPEATABLE READ and read-only from its first
  statement (`SET TRANSACTION READ ONLY` before the context is signed), and both are read back. It
  sees one moment and writes nothing.
- **Nothing else can be asked for.** `TxOptions` has no `isolationLevel`; `withContext` refuses
  one (whatever its value), any option but `timeout`, `maxWait` and `snapshot`, and a `snapshot`
  that is not true or false, with a TypeError before a transaction opens. `withPlatformSession`
  takes no `snapshot`. A code scan (`read-committed.test.ts`, over each whole file, so SQL over
  several lines is found) refuses `isolationLevel`, the SQL forms of `… ISOLATION LEVEL`, setting
  the level or the session's or database's default (`SET`, `ALTER … SET`, `set_config`, a `-c`
  option) and a hand-written `BEGIN` (also after a `;`) or `START TRANSACTION` anywhere in
  `apps/api/src` and `packages/db/src` but `isolation.ts` and `client.ts`. Reading either
  (`current_setting`) is fine. It also refuses `snapshot: true` anywhere but the export job
  (`apps/api/src/exports/institute-export.processor.ts`).
- **What it does not cover:** a `SET` of the session's default (what an SQL injection could leave
  on a pooled connection, The request context above) still changes it for later statements outside
  a transaction on that connection, and for Prisma's own implicit transactions there: single
  statements, and the receiver, whose own pool runs no SQL built from a request (fixed function
  calls with parameters). Every transaction the app opens states its own level, so none of them
  follows it.
- **The per-path guards stay, as defence in depth:** fund locks are writes (MD-27), the fees
  TrxID check refuses any other level (409 `TRANSACTION_ISOLATION`, MD26-e), the boarding seat
  and membership triggers refuse it (40001, MB-24) and write the room's or plan's row. They now
  matter only for a transaction opened some other way (a hand-written one, another client, a
  future caller); their tests open one at REPEATABLE READ directly (`withTenantAt` in
  `packages/db/test/helpers.ts`), and the TrxID checks are tested inside the export's snapshot.
- Tests: `read-committed.test.ts` (a login whose stored default is REPEATABLE READ, a session left
  at REPEATABLE READ or SERIALIZABLE, the snapshot, the refusals, the read-back, the scan),
  `client-options.test.ts` (the start-up option, what node-postgres reads from a string),
  `login-privileges.test.ts` and the four services' specs (the start-up check), the TrxID checks
  in `donations.e2e-spec.ts` and `fees-donation-trxid.e2e-spec.ts`, the export job's levels in
  `institute-export-review.e2e-spec.ts`.

## Other conventions

- UUIDv7 primary keys (`@default(uuid(7))`), snake_case names via `@map` / `@@map`, and
  `created_at` / `updated_at` (`timestamptz(3)`) on every table. `audit_logs` is append-only:
  it has `created_at` only, and the app role has only SELECT and INSERT on it. Entries past their
  period (7 or 2 years) are deleted only by `retention_audit_delete` (Institute exit X3).
- Money is integer paisa. Dates are UTC. `date` columns hold calendar dates; shift times are local
  wall-clock times.
- Phone numbers are E.164 Bangladeshi mobiles (`+8801XXXXXXXXX`), enforced by a CHECK constraint.
  Normalise input with `normalizeBdPhone` / `bdPhoneSchema` from `@jantrik/shared`.
- Students are soft-deleted (`deleted_at`). Queries must filter `deletedAt: null` themselves.
- **History tables have no DELETE grant:** `attendance_sessions`, `attendance_records`,
  `staff_attendance_days` and `sms_logs` (we bill from it) can be inserted and updated by the app,
  never deleted. `sms_logs`: the app updates only the sending columns, and rows of 13 months (texts
  of 90 days) go only through the retention functions (Institute exit X3).
- **Register sources (step 11):** `attendance_sessions.source` and `attendance_records.source`
  (`attendance_source`: `MANUAL` | `DEVICE`, default `MANUAL`). Only a DEVICE register (written by
  the device job at the cutoff) may have no taker: `taken_by_id` and `updated_by_id` are nullable,
  and the CHECKs `attendance_sessions_taker` and `attendance_sessions_updater` refuse NULL on a
  MANUAL one. The API returns a NULL updater like a staff member without a profile (no name, and
  an empty id), with `updatedByDevice: true`. A person's change to a record makes that record
  MANUAL; a DEVICE register they edit stays DEVICE and gets them as its updater.
- **Don't backfill tenant rows in a migration** as `jantrik_owner`: FORCE RLS hides every tenant
  row from it, so an `INSERT … SELECT FROM tenants` silently inserts nothing. Create per-tenant
  rows in `provisionTenant()`, and give existing tenants defaults in code
  (e.g. `AttendanceSettingsService.load()` falls back to the institute type's defaults until
  an admin saves the settings). The one exception so far is a platform table that the platform
  role may already write for every institute: `SET ROLE jantrik_platform` with its existing
  policies and grants (nothing added), with a test that runs the migration's SQL and checks the
  rows (`20261222064700_module_keys_on_for_existing` and
  `20261228053641_module_keys_self_serve_on_for_existing`, `module-keys-backfill.test.ts`).
- **A new CHECK on an existing tenant table is checked against every row** (RLS does not apply
  to that scan), so it fails on rows that break it. When it failed here (part 5, on the test
  database), the statements before the error had stayed applied: the old constraint was dropped
  and the new one missing. Use `DROP CONSTRAINT IF EXISTS` when replacing a constraint, and fix the
  rows before marking the migration rolled back (`prisma migrate resolve --rolled-back`).
- **Attendance dates** are `date` columns holding the calendar day in the tenant's timezone
  (`tenants.timezone`). "Today" is always computed on the server (`todayIn(timezone)` in
  `@jantrik/shared`, also in `GET /me/context`), never taken from the device.
- **SMS dedupe:** `sms_logs` has a partial unique index on `(tenant_id, dedupe_key)`, so one key
  (e.g. `absent:<student_id>:<date>`) can produce at most one SMS per tenant, ever. Rows held back
  by the daily cap keep their key too.
- **A column change on a recycle bin table** (phase 2 item 7a, docs/recycle-bin.md): adding,
  renaming or dropping a column of any of the 7 snapshot tables (`RECYCLE_BIN_TABLES`:
  `questions`, `question_papers`, `question_paper_items`, `question_paper_sets`,
  `routine_versions`, `routine_periods`, `routine_entries`), or changing its type, makes the bin's
  items of that kind unrestorable (409 `RESTORE_SCHEMA_CHANGED`) until they are purged, for up to
  30 days. Plan such a change (when the bin holds few of them, and say so to the institutes), or
  add a snapshot upgrader for the kind in the same change.
- CHECK constraints, RLS, grants and functions live in hand-written SQL migrations. Partial unique
  indexes are declared in the Prisma schema (`partialIndexes` preview feature), so Prisma knows
  about them and won't try to drop them.
- Grades: `calculateGrade(percent, bands, roundingMode)` in `@jantrik/shared`. A percentage gets
  the band with the highest `min_percent` ≤ it, after the scheme's `rounding_mode`
  (`NONE` | `ROUND_HALF_UP` | `CEIL`) is applied.

## Checklist: adding a tenant-owned table

1. **Prisma model.** Add these to `packages/db/prisma/schema.prisma`:
   - `tenantId String @map("tenant_id") @db.Uuid` and a `tenant` relation.
   - `@@unique([tenantId, id])`, so other tables can reference it with a composite key.
   - For every reference to another tenant-owned table, a composite relation:
     `@relation(fields: [tenantId, xId], references: [tenantId, id])`. This applies to optional
     references too.
   - An index whose **first** column is `tenant_id`, matching your common lookups.
   - snake_case `@map`s, `createdAt`, and `updatedAt @default(now()) @updatedAt`.
2. **Generate the migration**: `pnpm db:migrate --create-only --name <name>`.
3. **Append the RLS SQL** to the same migration file, before applying it:
   ```sql
   ALTER TABLE my_table ENABLE ROW LEVEL SECURITY;
   ALTER TABLE my_table FORCE ROW LEVEL SECURITY;
   CREATE POLICY tenant_isolation ON my_table
     USING (tenant_id = (SELECT app_current_tenant_id()))
     WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
   GRANT SELECT, INSERT, UPDATE, DELETE ON my_table TO jantrik_app;
   ```
   There are no default privileges. Without the `GRANT`, the app gets "permission denied", which
   is deliberate. Add any CHECK constraints here as well.
4. **Apply it**: `pnpm db:migrate`.
5. **Check for drift**: `pnpm --filter @jantrik/db exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`
   must print an empty migration.
6. **If the table is copied from a template**, add the template table (global, `GRANT SELECT`
   only), seed it in `src/reference-data/templates.ts` and copy it in `provisionTenant()`.
7. **Run `pnpm test`.** `test/schema-safety.test.ts` fails if any table with a `tenant_id` column
   lacks enabled + forced RLS, the `tenant_isolation` policy, `NOT NULL`, or a leading index.
   Add isolation tests for any non-trivial access pattern.
8. **Classify it for the export and the purge** in `src/exit/tables.ts` (docs/exit.md → The
   table classification), with any column the export must leave out.
   `test/exit-classification.test.ts` fails until it is, for global tables too.

A **global** table needs no `tenant_id` and no RLS. It still needs an explicit `GRANT` (usually
`SELECT` only) and a reason it is not per-tenant.

## Commands

```bash
docker compose up -d --wait   # Postgres + Redis
pnpm db:migrate               # create/apply migrations (owner role)
pnpm db:seed                  # templates (owner) + demo tenants (app role); refuses NODE_ENV=production
pnpm --filter @jantrik/db test   # integration tests against jantrik_test (needs Docker)
```
