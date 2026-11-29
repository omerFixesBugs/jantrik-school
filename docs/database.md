# Database guide

How the Jantrik School database keeps every institute's data separate, and what you must do when
you add a table. Code lives in [`packages/db`](../packages/db).

## Two kinds of tables

| Kind             | Examples                                                                                                                  | `tenant_id`    | Row-Level Security                                       | App role can                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------- | ------------------------------------- |
| **Global**       | `institute_types`, `template_*`, `grading_scheme_templates`, `grade_band_templates`, `document_template_presets`, `users` | no             | templates: no; `users`: yes (see below)                  | read templates; `users` via RLS       |
| **User-owned**   | `sessions`, `refresh_tokens`                                                                                              | no (`user_id`) | enabled **and forced** (`user_id` = the verified person) | own sessions only                     |
| **Tenant-owned** | `tenants`, `students`, `sections`, `grade_bands`, … (everything else)                                                     | `NOT NULL`     | enabled **and forced**                                   | read/write its own tenant's rows only |

**`platform_sms_logs`** is a global table for SMS sent before any tenant is known (login OTP),
kept for cost tracking. The app role may **only INSERT** into it: no SELECT, UPDATE or DELETE,
because it holds the phone numbers of every user. Write it with `createMany` (a plain INSERT);
`create()` uses `RETURNING`, which needs SELECT and is refused. The OTP text is never stored.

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
| `jantrik_auth`         | Owner of the auth `SECURITY DEFINER` functions                   | `NOLOGIN`, **not** BYPASSRLS: sees rows only through explicit `TO jantrik_auth` policies on users, memberships, tenants, sessions, refresh_tokens. `jantrik_owner` may `SET ROLE` to it but does **not inherit** it (otherwise those policies would let the owner see everything).                                                                                                                                                                                                 |
| `jantrik_search`       | Owner of `search_student_ids()`                                  | Same rules as `jantrik_auth`, with SELECT-only `TO jantrik_search` policies on students, guardians, student_guardians. See "Student search" below.                                                                                                                                                                                                                                                                                                                                 |
| `jantrik_platform`     | Owner of the `platform_*` functions (Jantrik's own admins)       | Same rules as `jantrik_auth`. Grants on the platform tables and explicit `TO jantrik_platform` policies for institute metadata only, never student/guardian/attendance rows. See [platform.md](platform.md).                                                                                                                                                                                                                                                                       |
| `jantrik_platform_app` | The API's platform module (`DATABASE_PLATFORM_URL`)              | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the `platform_*` functions (`jantrik_app` has none), and that is all it has: not a member of `jantrik_app`, no table grants, so it never reads an institute's rows.                                                                                                                                                                                                                               |
| `jantrik_ingest`       | Owner of the `ingest_*` functions (the ZKTeco device receiver)   | Same rules as `jantrik_auth`, with `TO jantrik_ingest` policies on the device tables and by column on tenants, modules and attendance settings. See "Devices (step 11)" below.                                                                                                                                                                                                                                                                                                     |
| `jantrik_ingest_app`   | The device receiver (`DATABASE_INGEST_URL`)                      | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the four `ingest_*` functions (`jantrik_app` has none), and that is all it has: a member of no role, no table, column or sequence grants. Its statements stop after 5 s (`statement_timeout`, decision #79): set on the role and sent by the receiver's pool.                                                                                                                                     |
| `jantrik_admission`    | Owner of the `admission_*` functions (the public admission form) | Same rules as `jantrik_auth`, with `TO jantrik_admission` policies and column grants on tenants, institute profiles, years, classes, groups and the admission tables only (pinned by `schema-safety.test.ts`). `jantrik_app` may run its three functions but is **not** a member. Sprint 1 P3b.                                                                                                                                                                                    |
| `jantrik_payments`     | Owner of `payment_signal_record` (the gateway's return and IPN)  | Same rules as `jantrik_auth`, with `TO jantrik_payments` policies and column grants on `tenants (id, slug)`, `payment_intents (tenant_id, id, student_id, tran_id)` (read) and RETURN/IPN rows of `payment_gateway_events` (insert) only, and may run `app_verified_context()` (an INSERT checks the `tenant_isolation` policy too; it answers "no institute") (pinned by `schema-safety.test.ts`). `jantrik_app` may run its one function but is **not** a member. Sprint 1 P7a2. |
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

The roles and databases (`jantrik`, `jantrik_test`) are created by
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

## Global tables of the platform

`platform_admins`, `platform_admin_backup_codes`, `platform_sessions` and `platform_audit_logs`
are global (no `tenant_id`, no RLS) and protected by grants:

- `jantrik_app` has none;
- `jantrik_platform` has what its functions need (the audit log is append-only);
- the owner role (migrations, the `pnpm platform:admin` CLI) owns them.

The API uses them only through the `platform_*` definer functions. A platform request's
transaction sets `app.platform_session` (the session token's hash);
`app_current_platform_admin_id()` turns it into the admin or raises. See
[platform.md](platform.md).

### What the platform may change in an institute (step 8, part 2)

- **`tenant_subscriptions`** (tenant table, at most one row per institute): Jantrik's plan
  (pricing in paisa, cycle, yearly discount, days to pay, trial end) and limits (student limit,
  SMS ceiling). `jantrik_app` may only SELECT its own row (admissions and the SMS cap read it);
  only the platform functions write it. Institutes created before part 2 have none: no plan, no
  limits.
- **`tenants` and `tenant_modules`:** `jantrik_app` has no UPDATE or DELETE (provisioning still
  INSERTs), so an institute cannot un-suspend itself or switch a module on. Provisioning writes a
  `tenant_modules` row for every module, and the restrictive policy `provisioning_only` lets
  `jantrik_app` insert module rows only while its institute has none, so no module can be added
  later either. `jantrik_platform`
  may UPDATE only `tenants (status, suspended_from, suspended_at, updated_at)`.
  `tenants.suspended_from` keeps the status a suspension returns to.
- **Billing** (part 3): `platform_invoices`, `platform_invoice_lines` and `platform_payments`
  are tenant tables. `jantrik_app` may only SELECT its own rows (the owner's overdue notice);
  `jantrik_platform` inserts, and updates invoices only (status, paid amount, void). No DELETE for
  anyone: billing is history. One live invoice per institute and period is a partial unique index
  (`WHERE status <> 'VOID'`), so a voided month can be invoiced again.
- **`platform_settings`** (part 4): one global row (`CHECK (id = 1)`), Jantrik's SMS rate.
  `jantrik_app` may SELECT only `sms_cost_per_segment_paisa` (it copies the rate onto each SMS when
  sent: `sms_logs.cost_paisa`, `platform_sms_logs.cost_paisa`); only `platform_set_sms_cost`
  changes it. Read it without a `WHERE id = 1`: the app has no right to the `id` column.
- **`onboarding_progress`** (part 5, tenant table, at most one row per institute): the new
  owner's setup wizard. Provisioning writes it for institutes the platform creates; `jantrik_app`
  may SELECT, INSERT and UPDATE its own row (no DELETE). `steps` is a jsonb object whose keys are
  the six step names and whose values are `'done'` or `'skipped'` (CHECK
  `onboarding_progress_steps`).
- **`jantrik_platform` reads institute tables by column** (counts, owner names and phones), never
  a student's, guardian's or SMS's content; see [platform.md](platform.md).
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

- **The value:** `v1:<tenant uuid or empty>:<user uuid or empty>:<backend pid>:<transaction start in
µs>:<HMAC-SHA256, hex>`, set with `set_config('app.context', $1, true)` by `withContext` only
  (next to last section). The pid and the start bind it to one transaction: a copied value is
  refused anywhere else.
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
  for every reason. `app_current_tenant_id()` / `app_current_user_id()` return its two fields.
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
    stored value is never used), `search_path` (only the owner may create objects in `public`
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
  belong to `jantrik_platform`, need a live platform session instead, and may take an institute
  id. The `ingest_*` functions (step 11) have no context either: they take a device's serial
  number, never a tenant or device id, and scope every query by the device it names.
  `test/schema-safety.test.ts` fails on any other definer function that takes a tenant/uuid
  argument or isn't scoped by context.
- **Every definer function** pins exactly `search_path = pg_catalog, public, pg_temp`, and PUBLIC
  may not run it (`schema-safety.test.ts` checks every one).
- **Platform functions** (owned by `jantrik_platform`): EXECUTE for `jantrik_platform_app` only,
  never `jantrik_app`. Don't copy the `GRANT … TO jantrik_app` of an auth function;
  `schema-safety.test.ts` checks this by owner, so a new function is covered too.
- **Ingest functions** (owned by `jantrik_ingest`): EXECUTE for `jantrik_ingest_app` only, the
  same way. Their helpers (`ingest_uuid7`, `ingest_find_device`, `ingest_find_device_at`) are owned
  by `jantrik_ingest` too, pinned, and nobody else may run them. `schema-safety.test.ts` checks by
  name and by owner.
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

### Devices (step 11)

Rules: [devices.md](devices.md). ZKTeco attendance devices. Five tenant tables (forced RLS,
composite keys, every foreign key `ON UPDATE RESTRICT`), migration `20261029000000_devices`:

- **`attendance_devices`:** serial number (`^[A-Z0-9]{6,32}$`), name, gate, direction
  (`IN` | `OUT` | `BOTH`), `is_active`, and columns only the receiver writes (last seen, last IP,
  firmware, ATTLOG stamp, clock offset and samples, the last flood). A serial number is active in
  one institute at most: a partial unique index on `serial_no WHERE is_active` across all
  institutes (inactive copies are allowed), and a plain index on `serial_no` for the receiver's
  refusals of unknown and inactive serials (migration `20261113000000_devices_hardening`).
  `jantrik_app` may add devices and UPDATE only name, gate, direction, `is_active` and
  `serial_no`; no DELETE (a device is deactivated, its punches stay).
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
  `jantrik_ingest_app` has schema USAGE and EXECUTE on the four functions, nothing else.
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
- Tests: `packages/db/test/devices-rls.test.ts`, `ingest-functions.test.ts`; the table list and
  the ingest checks in `schema-safety.test.ts`.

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
  already knows. `p_now` stays a parameter so tests can move time (decision P3-b13).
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
- **Applied rows never change:** two restrictive policies, `promotion_rows_update_pending` (FOR
  UPDATE USING `applied_at IS NULL` WITH CHECK `true`, so applying a pending row can still set
  `applied_at`) and `promotion_rows_delete_pending`. The student, run and snapshot columns have
  no UPDATE grant at all (the merit exam's figures may be taken again while pending).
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
  CHECKs: the key `^[a-z0-9-]{3,60}# Database guide

How the Jantrik School database keeps every institute's data separate, and what you must do when
you add a table. Code lives in [`packages/db`](../packages/db).

## Two kinds of tables

| Kind             | Examples                                                                                                                  | `tenant_id`    | Row-Level Security                                       | App role can                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------- | ------------------------------------- |
| **Global**       | `institute_types`, `template_*`, `grading_scheme_templates`, `grade_band_templates`, `document_template_presets`, `users` | no             | templates: no; `users`: yes (see below)                  | read templates; `users` via RLS       |
| **User-owned**   | `sessions`, `refresh_tokens`                                                                                              | no (`user_id`) | enabled **and forced** (`user_id` = the verified person) | own sessions only                     |
| **Tenant-owned** | `tenants`, `students`, `sections`, `grade_bands`, … (everything else)                                                     | `NOT NULL`     | enabled **and forced**                                   | read/write its own tenant's rows only |

**`platform_sms_logs`** is a global table for SMS sent before any tenant is known (login OTP),
kept for cost tracking. The app role may **only INSERT** into it: no SELECT, UPDATE or DELETE,
because it holds the phone numbers of every user. Write it with `createMany` (a plain INSERT);
`create()` uses `RETURNING`, which needs SELECT and is refused. The OTP text is never stored.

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
| `jantrik_auth`         | Owner of the auth `SECURITY DEFINER` functions                   | `NOLOGIN`, **not** BYPASSRLS: sees rows only through explicit `TO jantrik_auth` policies on users, memberships, tenants, sessions, refresh_tokens. `jantrik_owner` may `SET ROLE` to it but does **not inherit** it (otherwise those policies would let the owner see everything).                                                                                                                                                                                                 |
| `jantrik_search`       | Owner of `search_student_ids()`                                  | Same rules as `jantrik_auth`, with SELECT-only `TO jantrik_search` policies on students, guardians, student_guardians. See "Student search" below.                                                                                                                                                                                                                                                                                                                                 |
| `jantrik_platform`     | Owner of the `platform_*` functions (Jantrik's own admins)       | Same rules as `jantrik_auth`. Grants on the platform tables and explicit `TO jantrik_platform` policies for institute metadata only, never student/guardian/attendance rows. See [platform.md](platform.md).                                                                                                                                                                                                                                                                       |
| `jantrik_platform_app` | The API's platform module (`DATABASE_PLATFORM_URL`)              | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the `platform_*` functions (`jantrik_app` has none), and that is all it has: not a member of `jantrik_app`, no table grants, so it never reads an institute's rows.                                                                                                                                                                                                                               |
| `jantrik_ingest`       | Owner of the `ingest_*` functions (the ZKTeco device receiver)   | Same rules as `jantrik_auth`, with `TO jantrik_ingest` policies on the device tables and by column on tenants, modules and attendance settings. See "Devices (step 11)" below.                                                                                                                                                                                                                                                                                                     |
| `jantrik_ingest_app`   | The device receiver (`DATABASE_INGEST_URL`)                      | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the four `ingest_*` functions (`jantrik_app` has none), and that is all it has: a member of no role, no table, column or sequence grants. Its statements stop after 5 s (`statement_timeout`, decision #79): set on the role and sent by the receiver's pool.                                                                                                                                     |
| `jantrik_admission`    | Owner of the `admission_*` functions (the public admission form) | Same rules as `jantrik_auth`, with `TO jantrik_admission` policies and column grants on tenants, institute profiles, years, classes, groups and the admission tables only (pinned by `schema-safety.test.ts`). `jantrik_app` may run its three functions but is **not** a member. Sprint 1 P3b.                                                                                                                                                                                    |
| `jantrik_payments`     | Owner of `payment_signal_record` (the gateway's return and IPN)  | Same rules as `jantrik_auth`, with `TO jantrik_payments` policies and column grants on `tenants (id, slug)`, `payment_intents (tenant_id, id, student_id, tran_id)` (read) and RETURN/IPN rows of `payment_gateway_events` (insert) only, and may run `app_verified_context()` (an INSERT checks the `tenant_isolation` policy too; it answers "no institute") (pinned by `schema-safety.test.ts`). `jantrik_app` may run its one function but is **not** a member. Sprint 1 P7a2. |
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

The roles and databases (`jantrik`, `jantrik_test`) are created by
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

## Global tables of the platform

`platform_admins`, `platform_admin_backup_codes`, `platform_sessions` and `platform_audit_logs`
are global (no `tenant_id`, no RLS) and protected by grants:

- `jantrik_app` has none;
- `jantrik_platform` has what its functions need (the audit log is append-only);
- the owner role (migrations, the `pnpm platform:admin` CLI) owns them.

The API uses them only through the `platform_*` definer functions. A platform request's
transaction sets `app.platform_session` (the session token's hash);
`app_current_platform_admin_id()` turns it into the admin or raises. See
[platform.md](platform.md).

### What the platform may change in an institute (step 8, part 2)

- **`tenant_subscriptions`** (tenant table, at most one row per institute): Jantrik's plan
  (pricing in paisa, cycle, yearly discount, days to pay, trial end) and limits (student limit,
  SMS ceiling). `jantrik_app` may only SELECT its own row (admissions and the SMS cap read it);
  only the platform functions write it. Institutes created before part 2 have none: no plan, no
  limits.
- **`tenants` and `tenant_modules`:** `jantrik_app` has no UPDATE or DELETE (provisioning still
  INSERTs), so an institute cannot un-suspend itself or switch a module on. Provisioning writes a
  `tenant_modules` row for every module, and the restrictive policy `provisioning_only` lets
  `jantrik_app` insert module rows only while its institute has none, so no module can be added
  later either. `jantrik_platform`
  may UPDATE only `tenants (status, suspended_from, suspended_at, updated_at)`.
  `tenants.suspended_from` keeps the status a suspension returns to.
- **Billing** (part 3): `platform_invoices`, `platform_invoice_lines` and `platform_payments`
  are tenant tables. `jantrik_app` may only SELECT its own rows (the owner's overdue notice);
  `jantrik_platform` inserts, and updates invoices only (status, paid amount, void). No DELETE for
  anyone: billing is history. One live invoice per institute and period is a partial unique index
  (`WHERE status <> 'VOID'`), so a voided month can be invoiced again.
- **`platform_settings`** (part 4): one global row (`CHECK (id = 1)`), Jantrik's SMS rate.
  `jantrik_app` may SELECT only `sms_cost_per_segment_paisa` (it copies the rate onto each SMS when
  sent: `sms_logs.cost_paisa`, `platform_sms_logs.cost_paisa`); only `platform_set_sms_cost`
  changes it. Read it without a `WHERE id = 1`: the app has no right to the `id` column.
- **`onboarding_progress`** (part 5, tenant table, at most one row per institute): the new
  owner's setup wizard. Provisioning writes it for institutes the platform creates; `jantrik_app`
  may SELECT, INSERT and UPDATE its own row (no DELETE). `steps` is a jsonb object whose keys are
  the six step names and whose values are `'done'` or `'skipped'` (CHECK
  `onboarding_progress_steps`).
- **`jantrik_platform` reads institute tables by column** (counts, owner names and phones), never
  a student's, guardian's or SMS's content; see [platform.md](platform.md).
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

- **The value:** `v1:<tenant uuid or empty>:<user uuid or empty>:<backend pid>:<transaction start in
µs>:<HMAC-SHA256, hex>`, set with `set_config('app.context', $1, true)` by `withContext` only
  (next to last section). The pid and the start bind it to one transaction: a copied value is
  refused anywhere else.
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
  for every reason. `app_current_tenant_id()` / `app_current_user_id()` return its two fields.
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
    stored value is never used), `search_path` (only the owner may create objects in `public`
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
  belong to `jantrik_platform`, need a live platform session instead, and may take an institute
  id. The `ingest_*` functions (step 11) have no context either: they take a device's serial
  number, never a tenant or device id, and scope every query by the device it names.
  `test/schema-safety.test.ts` fails on any other definer function that takes a tenant/uuid
  argument or isn't scoped by context.
- **Every definer function** pins exactly `search_path = pg_catalog, public, pg_temp`, and PUBLIC
  may not run it (`schema-safety.test.ts` checks every one).
- **Platform functions** (owned by `jantrik_platform`): EXECUTE for `jantrik_platform_app` only,
  never `jantrik_app`. Don't copy the `GRANT … TO jantrik_app` of an auth function;
  `schema-safety.test.ts` checks this by owner, so a new function is covered too.
- **Ingest functions** (owned by `jantrik_ingest`): EXECUTE for `jantrik_ingest_app` only, the
  same way. Their helpers (`ingest_uuid7`, `ingest_find_device`, `ingest_find_device_at`) are owned
  by `jantrik_ingest` too, pinned, and nobody else may run them. `schema-safety.test.ts` checks by
  name and by owner.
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
  `template_class_levels` and `template_subjects`. CHECKs: NULL, or 1–120 characters with an
  Arabic letter and no C0/C1 controls, DEL or bidi formatting (U+202A–202E, U+2066–2069). Table
  grants cover the column; `jantrik_admission`'s column grants on `class_levels` do not (the
  schema-safety snapshot is unchanged).
- `20261129100100_exam_result_mode_division`: `exam_result_mode` + `DIVISION`, alone.
- `20261129100200_division_grading`: `name_bn`, `name_en`, `name_ar` (nullable, 1–40 characters,
  the same character rules; `name_ar` Arabic) on `grade_bands` and `grade_band_templates`;
  `default_result_mode` (nullable `exam_result_mode`, CHECK GPA or DIVISION) on `grading_schemes`
  and `grading_scheme_templates`. Existing rows stay NULL; no backfill.
- `provisionTenant()` copies the new columns. Tests: `packages/db/test/madrasa-qawmi.test.ts` (the
  QAWMI template, the CHECKs as the app role and the owner), `institute-type-scan.test.ts`.

### Devices (step 11)

Rules: [devices.md](devices.md). ZKTeco attendance devices. Five tenant tables (forced RLS,
composite keys, every foreign key `ON UPDATE RESTRICT`), migration `20261029000000_devices`:

- **`attendance_devices`:** serial number (`^[A-Z0-9]{6,32}$`), name, gate, direction
  (`IN` | `OUT` | `BOTH`), `is_active`, and columns only the receiver writes (last seen, last IP,
  firmware, ATTLOG stamp, clock offset and samples, the last flood). A serial number is active in
  one institute at most: a partial unique index on `serial_no WHERE is_active` across all
  institutes (inactive copies are allowed), and a plain index on `serial_no` for the receiver's
  refusals of unknown and inactive serials (migration `20261113000000_devices_hardening`).
  `jantrik_app` may add devices and UPDATE only name, gate, direction, `is_active` and
  `serial_no`; no DELETE (a device is deactivated, its punches stay).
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
  `jantrik_ingest_app` has schema USAGE and EXECUTE on the four functions, nothing else.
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
- Tests: `packages/db/test/devices-rls.test.ts`, `ingest-functions.test.ts`; the table list and
  the ingest checks in `schema-safety.test.ts`.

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
  already knows. `p_now` stays a parameter so tests can move time (decision P3-b13).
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
- **Applied rows never change:** two restrictive policies, `promotion_rows_update_pending` (FOR
  UPDATE USING `applied_at IS NULL` WITH CHECK `true`, so applying a pending row can still set
  `applied_at`) and `promotion_rows_delete_pending`. The student, run and snapshot columns have
  no UPDATE grant at all (the merit exam's figures may be taken again while pending).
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
    , names 1–80, the side and sheet rules.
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
- **`boarding_allotments`**: student, room, `seat_label` (CHECK `^[A-Z0-9-]{1,10}# Database guide

How the Jantrik School database keeps every institute's data separate, and what you must do when
you add a table. Code lives in [`packages/db`](../packages/db).

## Two kinds of tables

| Kind             | Examples                                                                                                                  | `tenant_id`    | Row-Level Security                                       | App role can                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------- | ------------------------------------- |
| **Global**       | `institute_types`, `template_*`, `grading_scheme_templates`, `grade_band_templates`, `document_template_presets`, `users` | no             | templates: no; `users`: yes (see below)                  | read templates; `users` via RLS       |
| **User-owned**   | `sessions`, `refresh_tokens`                                                                                              | no (`user_id`) | enabled **and forced** (`user_id` = the verified person) | own sessions only                     |
| **Tenant-owned** | `tenants`, `students`, `sections`, `grade_bands`, … (everything else)                                                     | `NOT NULL`     | enabled **and forced**                                   | read/write its own tenant's rows only |

**`platform_sms_logs`** is a global table for SMS sent before any tenant is known (login OTP),
kept for cost tracking. The app role may **only INSERT** into it: no SELECT, UPDATE or DELETE,
because it holds the phone numbers of every user. Write it with `createMany` (a plain INSERT);
`create()` uses `RETURNING`, which needs SELECT and is refused. The OTP text is never stored.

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
| `jantrik_auth`         | Owner of the auth `SECURITY DEFINER` functions                   | `NOLOGIN`, **not** BYPASSRLS: sees rows only through explicit `TO jantrik_auth` policies on users, memberships, tenants, sessions, refresh_tokens. `jantrik_owner` may `SET ROLE` to it but does **not inherit** it (otherwise those policies would let the owner see everything).                                                                                                                                                                                                 |
| `jantrik_search`       | Owner of `search_student_ids()`                                  | Same rules as `jantrik_auth`, with SELECT-only `TO jantrik_search` policies on students, guardians, student_guardians. See "Student search" below.                                                                                                                                                                                                                                                                                                                                 |
| `jantrik_platform`     | Owner of the `platform_*` functions (Jantrik's own admins)       | Same rules as `jantrik_auth`. Grants on the platform tables and explicit `TO jantrik_platform` policies for institute metadata only, never student/guardian/attendance rows. See [platform.md](platform.md).                                                                                                                                                                                                                                                                       |
| `jantrik_platform_app` | The API's platform module (`DATABASE_PLATFORM_URL`)              | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the `platform_*` functions (`jantrik_app` has none), and that is all it has: not a member of `jantrik_app`, no table grants, so it never reads an institute's rows.                                                                                                                                                                                                                               |
| `jantrik_ingest`       | Owner of the `ingest_*` functions (the ZKTeco device receiver)   | Same rules as `jantrik_auth`, with `TO jantrik_ingest` policies on the device tables and by column on tenants, modules and attendance settings. See "Devices (step 11)" below.                                                                                                                                                                                                                                                                                                     |
| `jantrik_ingest_app`   | The device receiver (`DATABASE_INGEST_URL`)                      | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the four `ingest_*` functions (`jantrik_app` has none), and that is all it has: a member of no role, no table, column or sequence grants. Its statements stop after 5 s (`statement_timeout`, decision #79): set on the role and sent by the receiver's pool.                                                                                                                                     |
| `jantrik_admission`    | Owner of the `admission_*` functions (the public admission form) | Same rules as `jantrik_auth`, with `TO jantrik_admission` policies and column grants on tenants, institute profiles, years, classes, groups and the admission tables only (pinned by `schema-safety.test.ts`). `jantrik_app` may run its three functions but is **not** a member. Sprint 1 P3b.                                                                                                                                                                                    |
| `jantrik_payments`     | Owner of `payment_signal_record` (the gateway's return and IPN)  | Same rules as `jantrik_auth`, with `TO jantrik_payments` policies and column grants on `tenants (id, slug)`, `payment_intents (tenant_id, id, student_id, tran_id)` (read) and RETURN/IPN rows of `payment_gateway_events` (insert) only, and may run `app_verified_context()` (an INSERT checks the `tenant_isolation` policy too; it answers "no institute") (pinned by `schema-safety.test.ts`). `jantrik_app` may run its one function but is **not** a member. Sprint 1 P7a2. |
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

The roles and databases (`jantrik`, `jantrik_test`) are created by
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

## Global tables of the platform

`platform_admins`, `platform_admin_backup_codes`, `platform_sessions` and `platform_audit_logs`
are global (no `tenant_id`, no RLS) and protected by grants:

- `jantrik_app` has none;
- `jantrik_platform` has what its functions need (the audit log is append-only);
- the owner role (migrations, the `pnpm platform:admin` CLI) owns them.

The API uses them only through the `platform_*` definer functions. A platform request's
transaction sets `app.platform_session` (the session token's hash);
`app_current_platform_admin_id()` turns it into the admin or raises. See
[platform.md](platform.md).

### What the platform may change in an institute (step 8, part 2)

- **`tenant_subscriptions`** (tenant table, at most one row per institute): Jantrik's plan
  (pricing in paisa, cycle, yearly discount, days to pay, trial end) and limits (student limit,
  SMS ceiling). `jantrik_app` may only SELECT its own row (admissions and the SMS cap read it);
  only the platform functions write it. Institutes created before part 2 have none: no plan, no
  limits.
- **`tenants` and `tenant_modules`:** `jantrik_app` has no UPDATE or DELETE (provisioning still
  INSERTs), so an institute cannot un-suspend itself or switch a module on. Provisioning writes a
  `tenant_modules` row for every module, and the restrictive policy `provisioning_only` lets
  `jantrik_app` insert module rows only while its institute has none, so no module can be added
  later either. `jantrik_platform`
  may UPDATE only `tenants (status, suspended_from, suspended_at, updated_at)`.
  `tenants.suspended_from` keeps the status a suspension returns to.
- **Billing** (part 3): `platform_invoices`, `platform_invoice_lines` and `platform_payments`
  are tenant tables. `jantrik_app` may only SELECT its own rows (the owner's overdue notice);
  `jantrik_platform` inserts, and updates invoices only (status, paid amount, void). No DELETE for
  anyone: billing is history. One live invoice per institute and period is a partial unique index
  (`WHERE status <> 'VOID'`), so a voided month can be invoiced again.
- **`platform_settings`** (part 4): one global row (`CHECK (id = 1)`), Jantrik's SMS rate.
  `jantrik_app` may SELECT only `sms_cost_per_segment_paisa` (it copies the rate onto each SMS when
  sent: `sms_logs.cost_paisa`, `platform_sms_logs.cost_paisa`); only `platform_set_sms_cost`
  changes it. Read it without a `WHERE id = 1`: the app has no right to the `id` column.
- **`onboarding_progress`** (part 5, tenant table, at most one row per institute): the new
  owner's setup wizard. Provisioning writes it for institutes the platform creates; `jantrik_app`
  may SELECT, INSERT and UPDATE its own row (no DELETE). `steps` is a jsonb object whose keys are
  the six step names and whose values are `'done'` or `'skipped'` (CHECK
  `onboarding_progress_steps`).
- **`jantrik_platform` reads institute tables by column** (counts, owner names and phones), never
  a student's, guardian's or SMS's content; see [platform.md](platform.md).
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

- **The value:** `v1:<tenant uuid or empty>:<user uuid or empty>:<backend pid>:<transaction start in
µs>:<HMAC-SHA256, hex>`, set with `set_config('app.context', $1, true)` by `withContext` only
  (next to last section). The pid and the start bind it to one transaction: a copied value is
  refused anywhere else.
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
  for every reason. `app_current_tenant_id()` / `app_current_user_id()` return its two fields.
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
    stored value is never used), `search_path` (only the owner may create objects in `public`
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
  belong to `jantrik_platform`, need a live platform session instead, and may take an institute
  id. The `ingest_*` functions (step 11) have no context either: they take a device's serial
  number, never a tenant or device id, and scope every query by the device it names.
  `test/schema-safety.test.ts` fails on any other definer function that takes a tenant/uuid
  argument or isn't scoped by context.
- **Every definer function** pins exactly `search_path = pg_catalog, public, pg_temp`, and PUBLIC
  may not run it (`schema-safety.test.ts` checks every one).
- **Platform functions** (owned by `jantrik_platform`): EXECUTE for `jantrik_platform_app` only,
  never `jantrik_app`. Don't copy the `GRANT … TO jantrik_app` of an auth function;
  `schema-safety.test.ts` checks this by owner, so a new function is covered too.
- **Ingest functions** (owned by `jantrik_ingest`): EXECUTE for `jantrik_ingest_app` only, the
  same way. Their helpers (`ingest_uuid7`, `ingest_find_device`, `ingest_find_device_at`) are owned
  by `jantrik_ingest` too, pinned, and nobody else may run them. `schema-safety.test.ts` checks by
  name and by owner.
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

### Devices (step 11)

Rules: [devices.md](devices.md). ZKTeco attendance devices. Five tenant tables (forced RLS,
composite keys, every foreign key `ON UPDATE RESTRICT`), migration `20261029000000_devices`:

- **`attendance_devices`:** serial number (`^[A-Z0-9]{6,32}$`), name, gate, direction
  (`IN` | `OUT` | `BOTH`), `is_active`, and columns only the receiver writes (last seen, last IP,
  firmware, ATTLOG stamp, clock offset and samples, the last flood). A serial number is active in
  one institute at most: a partial unique index on `serial_no WHERE is_active` across all
  institutes (inactive copies are allowed), and a plain index on `serial_no` for the receiver's
  refusals of unknown and inactive serials (migration `20261113000000_devices_hardening`).
  `jantrik_app` may add devices and UPDATE only name, gate, direction, `is_active` and
  `serial_no`; no DELETE (a device is deactivated, its punches stay).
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
  `jantrik_ingest_app` has schema USAGE and EXECUTE on the four functions, nothing else.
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
- Tests: `packages/db/test/devices-rls.test.ts`, `ingest-functions.test.ts`; the table list and
  the ingest checks in `schema-safety.test.ts`.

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
  already knows. `p_now` stays a parameter so tests can move time (decision P3-b13).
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
- **Applied rows never change:** two restrictive policies, `promotion_rows_update_pending` (FOR
  UPDATE USING `applied_at IS NULL` WITH CHECK `true`, so applying a pending row can still set
  `applied_at`) and `promotion_rows_delete_pending`. The student, run and snapshot columns have
  no UPDATE grant at all (the merit exam's figures may be taken again while pending).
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
  CHECKs: the key `^[a-z0-9-]{3,60}# Database guide

How the Jantrik School database keeps every institute's data separate, and what you must do when
you add a table. Code lives in [`packages/db`](../packages/db).

## Two kinds of tables

| Kind             | Examples                                                                                                                  | `tenant_id`    | Row-Level Security                                       | App role can                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------- | ------------------------------------- |
| **Global**       | `institute_types`, `template_*`, `grading_scheme_templates`, `grade_band_templates`, `document_template_presets`, `users` | no             | templates: no; `users`: yes (see below)                  | read templates; `users` via RLS       |
| **User-owned**   | `sessions`, `refresh_tokens`                                                                                              | no (`user_id`) | enabled **and forced** (`user_id` = the verified person) | own sessions only                     |
| **Tenant-owned** | `tenants`, `students`, `sections`, `grade_bands`, … (everything else)                                                     | `NOT NULL`     | enabled **and forced**                                   | read/write its own tenant's rows only |

**`platform_sms_logs`** is a global table for SMS sent before any tenant is known (login OTP),
kept for cost tracking. The app role may **only INSERT** into it: no SELECT, UPDATE or DELETE,
because it holds the phone numbers of every user. Write it with `createMany` (a plain INSERT);
`create()` uses `RETURNING`, which needs SELECT and is refused. The OTP text is never stored.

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
| `jantrik_auth`         | Owner of the auth `SECURITY DEFINER` functions                   | `NOLOGIN`, **not** BYPASSRLS: sees rows only through explicit `TO jantrik_auth` policies on users, memberships, tenants, sessions, refresh_tokens. `jantrik_owner` may `SET ROLE` to it but does **not inherit** it (otherwise those policies would let the owner see everything).                                                                                                                                                                                                 |
| `jantrik_search`       | Owner of `search_student_ids()`                                  | Same rules as `jantrik_auth`, with SELECT-only `TO jantrik_search` policies on students, guardians, student_guardians. See "Student search" below.                                                                                                                                                                                                                                                                                                                                 |
| `jantrik_platform`     | Owner of the `platform_*` functions (Jantrik's own admins)       | Same rules as `jantrik_auth`. Grants on the platform tables and explicit `TO jantrik_platform` policies for institute metadata only, never student/guardian/attendance rows. See [platform.md](platform.md).                                                                                                                                                                                                                                                                       |
| `jantrik_platform_app` | The API's platform module (`DATABASE_PLATFORM_URL`)              | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the `platform_*` functions (`jantrik_app` has none), and that is all it has: not a member of `jantrik_app`, no table grants, so it never reads an institute's rows.                                                                                                                                                                                                                               |
| `jantrik_ingest`       | Owner of the `ingest_*` functions (the ZKTeco device receiver)   | Same rules as `jantrik_auth`, with `TO jantrik_ingest` policies on the device tables and by column on tenants, modules and attendance settings. See "Devices (step 11)" below.                                                                                                                                                                                                                                                                                                     |
| `jantrik_ingest_app`   | The device receiver (`DATABASE_INGEST_URL`)                      | LOGIN, NOSUPERUSER, NOBYPASSRLS, owns nothing. The **only** role with EXECUTE on the four `ingest_*` functions (`jantrik_app` has none), and that is all it has: a member of no role, no table, column or sequence grants. Its statements stop after 5 s (`statement_timeout`, decision #79): set on the role and sent by the receiver's pool.                                                                                                                                     |
| `jantrik_admission`    | Owner of the `admission_*` functions (the public admission form) | Same rules as `jantrik_auth`, with `TO jantrik_admission` policies and column grants on tenants, institute profiles, years, classes, groups and the admission tables only (pinned by `schema-safety.test.ts`). `jantrik_app` may run its three functions but is **not** a member. Sprint 1 P3b.                                                                                                                                                                                    |
| `jantrik_payments`     | Owner of `payment_signal_record` (the gateway's return and IPN)  | Same rules as `jantrik_auth`, with `TO jantrik_payments` policies and column grants on `tenants (id, slug)`, `payment_intents (tenant_id, id, student_id, tran_id)` (read) and RETURN/IPN rows of `payment_gateway_events` (insert) only, and may run `app_verified_context()` (an INSERT checks the `tenant_isolation` policy too; it answers "no institute") (pinned by `schema-safety.test.ts`). `jantrik_app` may run its one function but is **not** a member. Sprint 1 P7a2. |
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

The roles and databases (`jantrik`, `jantrik_test`) are created by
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

## Global tables of the platform

`platform_admins`, `platform_admin_backup_codes`, `platform_sessions` and `platform_audit_logs`
are global (no `tenant_id`, no RLS) and protected by grants:

- `jantrik_app` has none;
- `jantrik_platform` has what its functions need (the audit log is append-only);
- the owner role (migrations, the `pnpm platform:admin` CLI) owns them.

The API uses them only through the `platform_*` definer functions. A platform request's
transaction sets `app.platform_session` (the session token's hash);
`app_current_platform_admin_id()` turns it into the admin or raises. See
[platform.md](platform.md).

### What the platform may change in an institute (step 8, part 2)

- **`tenant_subscriptions`** (tenant table, at most one row per institute): Jantrik's plan
  (pricing in paisa, cycle, yearly discount, days to pay, trial end) and limits (student limit,
  SMS ceiling). `jantrik_app` may only SELECT its own row (admissions and the SMS cap read it);
  only the platform functions write it. Institutes created before part 2 have none: no plan, no
  limits.
- **`tenants` and `tenant_modules`:** `jantrik_app` has no UPDATE or DELETE (provisioning still
  INSERTs), so an institute cannot un-suspend itself or switch a module on. Provisioning writes a
  `tenant_modules` row for every module, and the restrictive policy `provisioning_only` lets
  `jantrik_app` insert module rows only while its institute has none, so no module can be added
  later either. `jantrik_platform`
  may UPDATE only `tenants (status, suspended_from, suspended_at, updated_at)`.
  `tenants.suspended_from` keeps the status a suspension returns to.
- **Billing** (part 3): `platform_invoices`, `platform_invoice_lines` and `platform_payments`
  are tenant tables. `jantrik_app` may only SELECT its own rows (the owner's overdue notice);
  `jantrik_platform` inserts, and updates invoices only (status, paid amount, void). No DELETE for
  anyone: billing is history. One live invoice per institute and period is a partial unique index
  (`WHERE status <> 'VOID'`), so a voided month can be invoiced again.
- **`platform_settings`** (part 4): one global row (`CHECK (id = 1)`), Jantrik's SMS rate.
  `jantrik_app` may SELECT only `sms_cost_per_segment_paisa` (it copies the rate onto each SMS when
  sent: `sms_logs.cost_paisa`, `platform_sms_logs.cost_paisa`); only `platform_set_sms_cost`
  changes it. Read it without a `WHERE id = 1`: the app has no right to the `id` column.
- **`onboarding_progress`** (part 5, tenant table, at most one row per institute): the new
  owner's setup wizard. Provisioning writes it for institutes the platform creates; `jantrik_app`
  may SELECT, INSERT and UPDATE its own row (no DELETE). `steps` is a jsonb object whose keys are
  the six step names and whose values are `'done'` or `'skipped'` (CHECK
  `onboarding_progress_steps`).
- **`jantrik_platform` reads institute tables by column** (counts, owner names and phones), never
  a student's, guardian's or SMS's content; see [platform.md](platform.md).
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

- **The value:** `v1:<tenant uuid or empty>:<user uuid or empty>:<backend pid>:<transaction start in
µs>:<HMAC-SHA256, hex>`, set with `set_config('app.context', $1, true)` by `withContext` only
  (next to last section). The pid and the start bind it to one transaction: a copied value is
  refused anywhere else.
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
  for every reason. `app_current_tenant_id()` / `app_current_user_id()` return its two fields.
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
    stored value is never used), `search_path` (only the owner may create objects in `public`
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
  belong to `jantrik_platform`, need a live platform session instead, and may take an institute
  id. The `ingest_*` functions (step 11) have no context either: they take a device's serial
  number, never a tenant or device id, and scope every query by the device it names.
  `test/schema-safety.test.ts` fails on any other definer function that takes a tenant/uuid
  argument or isn't scoped by context.
- **Every definer function** pins exactly `search_path = pg_catalog, public, pg_temp`, and PUBLIC
  may not run it (`schema-safety.test.ts` checks every one).
- **Platform functions** (owned by `jantrik_platform`): EXECUTE for `jantrik_platform_app` only,
  never `jantrik_app`. Don't copy the `GRANT … TO jantrik_app` of an auth function;
  `schema-safety.test.ts` checks this by owner, so a new function is covered too.
- **Ingest functions** (owned by `jantrik_ingest`): EXECUTE for `jantrik_ingest_app` only, the
  same way. Their helpers (`ingest_uuid7`, `ingest_find_device`, `ingest_find_device_at`) are owned
  by `jantrik_ingest` too, pinned, and nobody else may run them. `schema-safety.test.ts` checks by
  name and by owner.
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
  `template_class_levels` and `template_subjects`. CHECKs: NULL, or 1–120 characters with an
  Arabic letter and no C0/C1 controls, DEL or bidi formatting (U+202A–202E, U+2066–2069). Table
  grants cover the column; `jantrik_admission`'s column grants on `class_levels` do not (the
  schema-safety snapshot is unchanged).
- `20261129100100_exam_result_mode_division`: `exam_result_mode` + `DIVISION`, alone.
- `20261129100200_division_grading`: `name_bn`, `name_en`, `name_ar` (nullable, 1–40 characters,
  the same character rules; `name_ar` Arabic) on `grade_bands` and `grade_band_templates`;
  `default_result_mode` (nullable `exam_result_mode`, CHECK GPA or DIVISION) on `grading_schemes`
  and `grading_scheme_templates`. Existing rows stay NULL; no backfill.
- `provisionTenant()` copies the new columns. Tests: `packages/db/test/madrasa-qawmi.test.ts` (the
  QAWMI template, the CHECKs as the app role and the owner), `institute-type-scan.test.ts`.

### Devices (step 11)

Rules: [devices.md](devices.md). ZKTeco attendance devices. Five tenant tables (forced RLS,
composite keys, every foreign key `ON UPDATE RESTRICT`), migration `20261029000000_devices`:

- **`attendance_devices`:** serial number (`^[A-Z0-9]{6,32}$`), name, gate, direction
  (`IN` | `OUT` | `BOTH`), `is_active`, and columns only the receiver writes (last seen, last IP,
  firmware, ATTLOG stamp, clock offset and samples, the last flood). A serial number is active in
  one institute at most: a partial unique index on `serial_no WHERE is_active` across all
  institutes (inactive copies are allowed), and a plain index on `serial_no` for the receiver's
  refusals of unknown and inactive serials (migration `20261113000000_devices_hardening`).
  `jantrik_app` may add devices and UPDATE only name, gate, direction, `is_active` and
  `serial_no`; no DELETE (a device is deactivated, its punches stay).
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
  `jantrik_ingest_app` has schema USAGE and EXECUTE on the four functions, nothing else.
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
- Tests: `packages/db/test/devices-rls.test.ts`, `ingest-functions.test.ts`; the table list and
  the ingest checks in `schema-safety.test.ts`.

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
  already knows. `p_now` stays a parameter so tests can move time (decision P3-b13).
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
- **Applied rows never change:** two restrictive policies, `promotion_rows_update_pending` (FOR
  UPDATE USING `applied_at IS NULL` WITH CHECK `true`, so applying a pending row can still set
  `applied_at`) and `promotion_rows_delete_pending`. The student, run and snapshot columns have
  no UPDATE grant at all (the merit exam's figures may be taken again while pending).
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
    , names 1–80, the side and sheet rules.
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
  ), `from_date`,
  `to_date` (CHECK `>= from_date - 1`: the day before removes a mistake), the end's reason, who and
  when (all set exactly when ended). Grants `SELECT, INSERT, UPDATE (to_date, end_reason,
ended_by_id, ended_at)`; no DELETE. Triggers: `boarding_allotments_insert_guard` (created open;
  under the student's advisory lock no overlapping seat of theirs, then under the room's row lock
  the room open, the label free from that day on, and the room's peak below its capacity);
  `boarding_allotments_end_only` (only the end columns change, compared as jsonb; the end only moves
  earlier, never reopens; for the owner role too).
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
- **The paid-due guard** (same migration): deferred constraint triggers on `boarding_allotments` and
  `meal_plan_members` refuse, at commit, an end that leaves an open BOARDERS (MEAL_PLAN, of that
  plan) due with money paid on it, due after the new end, without a seat (membership) on its due
  date. At commit, so a room change (end and next seat in one transaction) passes. They read
  `fee_dues` and `fee_heads` (invoker, RLS applies); the API's boarding module never writes fee
  tables (the fees service cancels the unpaid ones first).
- Tests: `packages/db/test/boarding-rls.test.ts` (two institutes, no DELETE, the column grants,
  overlap, double booking, capacity also back-dated, two allotments at once into one free seat and
  for one student in two rooms, the ends, the rooms' guard, meal plans, the audience CHECKs and its
  trigger, the paid-due guard and a room change over a paid due); `schema-safety.test.ts` lists the
  five tables; `platform-institutes.test.ts` (BOARDING switched on, the function's list).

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

## Other conventions

- UUIDv7 primary keys (`@default(uuid(7))`), snake_case names via `@map` / `@@map`, and
  `created_at` / `updated_at` (`timestamptz(3)`) on every table. `audit_logs` is append-only:
  it has `created_at` only, and the app role has only SELECT and INSERT on it.
- Money is integer paisa. Dates are UTC. `date` columns hold calendar dates; shift times are local
  wall-clock times.
- Phone numbers are E.164 Bangladeshi mobiles (`+8801XXXXXXXXX`), enforced by a CHECK constraint.
  Normalise input with `normalizeBdPhone` / `bdPhoneSchema` from `@jantrik/shared`.
- Students are soft-deleted (`deleted_at`). Queries must filter `deletedAt: null` themselves.
- **History tables have no DELETE grant:** `attendance_sessions`, `attendance_records`,
  `staff_attendance_days` and `sms_logs` (we bill from it) can be inserted and updated by the app,
  never deleted.
- **Register sources (step 11):** `attendance_sessions.source` and `attendance_records.source`
  (`attendance_source`: `MANUAL` | `DEVICE`, default `MANUAL`). Only a DEVICE register (written by
  the device job at the cutoff) may have no taker: `taken_by_id` and `updated_by_id` are nullable,
  and the CHECKs `attendance_sessions_taker` and `attendance_sessions_updater` refuse NULL on a
  MANUAL one. The API returns a NULL updater like a staff member without a profile (no name, and
  an empty id), with `updatedByDevice: true`. A person's change to a record makes that record
  MANUAL; a DEVICE register they edit stays DEVICE and gets them as its updater.
- **Don't backfill tenant rows in a migration.** Migrations run as `jantrik_owner`, and FORCE RLS
  hides every tenant row from it, so an `INSERT … SELECT FROM tenants` silently inserts nothing.
  Create per-tenant rows in `provisionTenant()`, and give existing tenants defaults in code
  (e.g. `AttendanceSettingsService.load()` falls back to the institute type's defaults until
  an admin saves the settings).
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

A **global** table needs no `tenant_id` and no RLS. It still needs an explicit `GRANT` (usually
`SELECT` only) and a reason it is not per-tenant.

## Commands

```bash
docker compose up -d --wait   # Postgres + Redis
pnpm db:migrate               # create/apply migrations (owner role)
pnpm db:seed                  # templates (owner) + demo tenants (app role); refuses NODE_ENV=production
pnpm --filter @jantrik/db test   # integration tests against jantrik_test (needs Docker)
```
