# Authentication and request context

How people log in to the Jantrik API, how sessions work, and how every request gets its tenant.
Code lives in [`apps/api/src/auth`](../apps/api/src/auth) and
[`apps/api/src/tenancy`](../apps/api/src/tenancy). Database side: [database.md](database.md).

## Login methods

| Method                    | Endpoint                                              | For      | Notes                                 |
| ------------------------- | ----------------------------------------------------- | -------- | ------------------------------------- |
| Phone + OTP               | `POST /auth/otp/request` then `POST /auth/otp/verify` | everyone | 6 digits, 5-minute expiry, 5 attempts |
| Phone or email + password | `POST /auth/login`                                    | staff    | argon2id (19 MiB, t=2)                |

**Sign-up only makes an institute.** Only people who already exist (created by staff, the seed,
a platform admin's invitation or a sign-up) can log in. The one way in for a stranger is the
self-serve sign-up: the public page `/start` (self-serve step 6b) over the routes
[below](#self-serve-sign-up-no-login) (step 6a). A proven phone makes a new institute with that
person as its ACTIVE owner, and signs them in once, only when the sign-up made the person; a
person who had an account before signs in as they always do. It is `CLOSED` until a platform
admin opens it (`platform_settings.signup_mode`), it may wait for an admin's approval
([The platform's side](#the-platforms-side-6c)), and it never joins anyone to an existing
institute.

**Passwords are for staff** (sprint 1 P1):

- A password login needs an active membership with a staff role (`OWNER`, `ADMIN`, `TEACHER`,
  `ACCOUNTANT`, `STAFF`) in an open institute. Guardians and students sign in with a code only. A
  correct password without such a membership gets the same `401` as a wrong one, and counts as a
  failed attempt.
- Passwords are compared NFC-normalised (`normalizePassword` in `@jantrik/shared`): a Bangla
  password typed on another keyboard (e.g. য় as one code point or two) still matches. The
  platform-admin CLI hashes the NFC form too.
- Staff set their own password; see [Setting a password](#setting-a-password).

**No account enumeration:**

- `otp/request` always answers `202 {"expiresIn":300}`, and its rate limits are applied before
  the user lookup. An SMS is sent only if the phone belongs to a user.
- Every failure of `otp/verify` and `login` (unknown user, wrong code or password, expired or
  burned code, OTP-only account) returns the same `401 Invalid credentials`.
- Password checks always run one argon2 verification, against a dummy hash if needed (no
  account, no password, or a stored hash that is unreadable or above the cost ceiling), so timing
  doesn't leak either.

**OTP storage.** Codes are never stored in plain text. Redis holds
`HMAC-SHA256(OTP_PEPPER, phone:code)` with a 5-minute TTL, plus an attempt counter. The 5th wrong
attempt deletes the code. A successful verify deletes it too (single use): only the request
that deletes it gets through, so two requests racing with the same code cannot both succeed.

A code has a purpose. A login code is under `otp:<phone>`; a password code (below) is under
`otp:password:<phone>`, with `password:` in the MAC input and its own SMS text; a sign-up code
([Self-serve sign-up](#self-serve-sign-up-no-login)) is under `otp:signup:<phone>`, with `signup:`
in the MAC input and its own SMS text. None can be used for another.

**SMS** goes through `SmsService` → BullMQ queue `sms` → `SmsProvider`:

- `ConsoleSmsProvider` (development) prints the message, including the code, to the API log.
  This is the only place an OTP may appear, and it refuses to start in production.
- Tests use `MemorySmsProvider`.
- The real Bangladeshi gateway will be another `SmsProvider`.
- The public demo server only (`JANTRIK_DEMO`): `DemoInboxSmsProvider` (`SMS_PROVIDER=demo-inbox`)
  sends nothing and keeps messages to the seed's phones for 15 minutes for the demo's public inbox
  page, codes included ([deploy-demo.md](deploy-demo.md)). Refused without the flag.
- Every OTP send is recorded in `platform_sms_logs` (phone, segments, SENT/FAILED, never the
  text) for cost tracking. The app role can only insert there.

Tenant SMS (e.g. absent alerts) go through **`TenantSmsService.queue()`** instead, inside the
request transaction (or a job's, which may act for no person, e.g. device punches):

1. It takes a per-tenant advisory lock, so the dedupe check and the daily count can't race.
2. A `dedupeKey` that already exists → `DUPLICATE`, nothing queued.
3. Over the tenant's daily cap → an `sms_logs` row with status `HELD_OVER_LIMIT`, nothing queued.
4. Otherwise an `sms_logs` row (`QUEUED`, with segments) and, after commit, a delayed job
   `{ tenantId, smsLogId }`. No phone number or text goes into Redis.
5. The worker loads the row in that tenant's context (see `TenantJobRunner` below), asks the
   purpose's registered relevance check whether it is still wanted (an absence corrected in the
   meantime → `CANCELLED`), sends it outside any transaction, then marks it `SENT` or, after the
   last retry, `FAILED`.

`queue()` takes `overCap: 'HOLD' | 'SKIP'` (default `HOLD`, step 3's behaviour). With `SKIP` an
SMS over the daily cap writes no row and returns `OVER_CAP`: result SMS use it, because a held
message's dedupe key could never be sent again ([exams.md](exams.md)), and so do the device entry
and exit SMS (with 90 % of the cap, leaving the rest for absent alerts).

## Rate limits (Redis, all configurable via env)

Per-IP limits are deliberately generous because many users share one IP (carrier CGNAT, school
Wi-Fi). The per-phone and per-account limits are the real protection.

| Limit                                   | Default                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| OTP per phone                           | 1 per 60 s per purpose (login, password, sign-up); 5 per 15 min and **10 per day** for all together (SMS costs money)           |
| OTP requests per IP                     | 200 / hour                                                                                                                      |
| Login / OTP-verify per IP               | 300 / 15 min                                                                                                                    |
| Failed password attempts per account    | 5 / 15 min; a successful login resets it (counted before the check, cleared on success, so parallel guesses can't slip through) |
| Setting a password (`PUT /me/password`) | 5 / 15 min per person                                                                                                           |
| Authenticated requests                  | 300 / min **per user**                                                                                                          |
| Unauthenticated requests                | 600 / min per IP                                                                                                                |
| Device receiver, per address            | 1200 / min (an IPv6 address counts by its /64)                                                                                  |
| Document verification, per address      | 30 / min and 300 / hour (IPv6 by /64); 50 not-found answers / hour, then 429 for the rest of that hour (P9a)                    |
| Device receiver, refused serials        | 30 / 10 min per address, then 429 without a database call                                                                       |
| Device receiver, one serial number      | 300 / min from each address; 1200 / min from all the addresses it does not trust, together                                      |

Exceeding a limit returns `429` with `Retry-After`. The device receiver's limits and why they are
shaped this way: [devices.md](devices.md) → Limits.

## Tokens and sessions

**Access token:** JWT, HS256, 15 minutes, `Authorization: Bearer …`.

```jsonc
{
  "sub": "<userId>",
  "sid": "<sessionId>", // checked against the Redis revocation list on every request
  "tid": "<tenantId>", // only once a tenant is selected
  "roles": ["ADMIN"], // UI hint only; guards read current roles from Redis/DB
  "typ": "access",
  "iss": "jantrik-api",
  "aud": "jantrik",
  "iat": 0,
  "exp": 0,
}
```

**Session:** one row in `sessions` per login on one device. It stores the client type, user
agent, IP, `created_at`, `last_used_at`, a sliding 30-day expiry, and the active tenant. This is
the data a future "logged-in devices" screen will show.

**Refresh token:** opaque, 256 bits. Only its SHA-256 is stored, in `refresh_tokens`. Every use
rotates it:

| Presented token                                             | Result                                                                                         |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| current, unused                                             | new pair; old token marked rotated                                                             |
| rotated **≤ 30 s ago** and its replacement **not yet used** | the **same** new pair again (idempotent; covers mobile networks that retry timed-out requests) |
| any other rotated token                                     | **reuse detected**: the whole session is revoked; its refresh and access tokens stop working   |
| unknown, expired, or revoked session                        | `401`                                                                                          |

The retry window works by caching the issued response in Redis:

- for at most 30 s;
- under the old token's SHA-256 (`rt:grace:<hash>`);
- AES-256-GCM encrypted with a key derived from the _old_ token, so only someone holding that
  token can read it;
- naming its session, which is checked when it is read back.

**Refreshes of one token never overlap** (`docs/plans/fix-refresh-race.md`). A page that lost a
refresh's answer (navigated away mid-request) makes the next page present the old token again
while the first refresh may still be running. So each refresh takes a lock on its token in Redis
(`rt:lock:<hash>`) and, inside it, works in this order:

1. what the token is: fresh, a retry within 30 s (the same answer again), or reuse (revoke);
2. build the whole answer;
3. store it for retries;
4. only then commit the rotation.

A second refresh of the same token waits for the lock (up to 10 s, then **503 `REFRESH_BUSY`**)
and then finds the first one's stored answer: a retry, never reuse.

- **A failure before step 4** leaves the token unrotated, so the client's retry rotates it
  normally.
- **The lock lives 15 s, and a refresh never outlives it.** Before step 3 it checks that storing
  and committing can still finish inside its lock (Redis 2 s each call, the commit's transaction
  at most 3 s waiting and 3 s running). If not, it stops with 503 `REFRESH_BUSY` before changing
  anything. A commit that still finds the token rotated, which only a lost lock allows, is also
  503, never 401.
- **A session revoked while the answer is built** (a logout) rolls the commit back: 401, and no
  new pair.
- **An institute that can no longer be selected** is cleared only if the session still has it,
  so an institute switch made meanwhile stays.
- **Redis unavailable:** if Redis fails or does not answer within 2 s, the refresh answers
  **503 `REFRESH_UNAVAILABLE`** and changes nothing. So does a lock request that timed out: its
  release is queued behind it.
- **Every route, not just refresh:** the global rate-limit check answers **503
  `SERVICE_UNAVAILABLE`** when Redis fails or is silent past 2 s, instead of hanging or failing
  with a 500.

A 503 is never a sign-out: the web client shows "unreachable" and retries. Two tabs refreshing at
once get the same pair; the web client still serialises refreshes (Web Locks) to save requests.

**Where the refresh token lives:**

- **Web** (`client: "web"`): only in the cookie
  `jantrik_rt; HttpOnly; Secure; SameSite=Strict; Path=/api/auth`, host-only (never a `Domain`):
  the browser reaches the API on the web app's own origin, under `/api`
  ([Web client](#web-client-appsweb)), so the cookie lives on `app.<domain>` alone and goes only
  to `/api/auth/*`. The body never contains it. `POST /auth/refresh` reads the cookie only when
  the request also sends `X-Jantrik-Client: web`, as extra CSRF protection.
- **Mobile** (`client: "mobile"`): `refreshToken` in the body. Send it back in the body of
  `/auth/refresh`.

**Logout** (`POST /auth/logout`) revokes the session and puts its id on a Redis revocation list,
so the access token dies immediately rather than after up to 15 minutes.

Revoke reasons (`sessions.revoke_reason`): `LOGOUT`, `REUSE_DETECTED` (refresh token reuse),
`ADMIN`, `PASSWORD_CHANGED` (the person set a password: every other session of theirs), and
`INSTITUTE_ARCHIVED` (the institute the session had selected became read-only at its exit, and
the person is not one of its owners: [Read-only institutes](#read-only-institutes-an-exit)).

## Setting a password

Staff set (or change) their own password from the user menu (`/account/password`). The three
routes run in the current institute's request transaction, for staff roles there
(`@RequireModule('CORE')`, `@Roles(OWNER, ADMIN, TEACHER, ACCOUNTANT, STAFF)`), so each change is
audited in that institute. Someone who is staff elsewhere switches to that institute first.

| Route                    | Answer | What it does                                                             |
| ------------------------ | ------ | ------------------------------------------------------------------------ |
| `GET /me/password`       | 200    | `{ hasPassword, changedAt, phone }` (the phone: their own, for the form) |
| `POST /me/password/code` | 202    | a password code to their own phone; `{ expiresIn, phoneHint }`           |
| `PUT /me/password`       | 204    | `{ code, password }`: sets it                                            |

`PUT` checks, in this order:

1. 5 tries per person per 15 minutes (`pwd-set:<userId>`), else `429` with `Retry-After`;
2. the rules, else `422 PASSWORD_REJECTED` with `problems`:
   - `TOO_SHORT` / `TOO_LONG`: 10 to 128 Unicode code points after NFC;
   - `HAS_PHONE`: the person's 10-digit national number, in any form (`01…`, `+880…`, Bangla
     digits, split by spaces, punctuation or symbols);
   - `HAS_INSTITUTE_NAME`: the whole name of any institute they are an active member of (as a
     guardian too), or one of its distinctive words (P1-I). Both sides are compared in NFKC, lower
     case, with ASCII digits, khanda ta's old encoding read as ৎ, and without spaces, punctuation,
     symbols or invisible characters (soft hyphen, zero-width space and joiners…), so `ko.dom2026`
     contains `kodom`. Distinctive: the name split at spaces, punctuation, symbols and zero-width
     spaces; generic words (`GENERIC_NAME_WORDS` in `packages/shared/src/password.ts`: school,
     college, madrasa, academy, coaching, high, model, বিদ্যালয়, উচ্চ, স্কুল, মাদ্রাসা, কলেজ, কোচিং…
     and their spellings) and words of digits only dropped; generic words of 6 or more code points
     glued to a word's end also cut off (`শাপলাউচ্চবিদ্যালয়` → `শাপলা`). Names and words under 4
     characters (code points) are skipped. So for "শাপলা উচ্চ বিদ্যালয়", `শাপলা২০২৬১২৩৪` is refused
     and `বিদ্যালয়২০২৬১২` is not;
   - `TOO_COMMON`: on the list in `apps/api/src/auth/common-passwords.txt` (SecLists' 10,000 most
     common, MIT; plus jantrik, bangladesh and password with digits and years). Server only;
3. the code, else `422 PASSWORD_CODE_INVALID` (wrong, expired or used). Checking the rules first
   means a refused password does not use the code up.

On success, in one transaction: `users.password_hash` and `password_changed_at`, every other
session not yet revoked (expired ones too: a refresh that passed its check just before its session
expired may still commit, and only a revoked session makes it roll back) revoked with
`PASSWORD_CHANGED` in one `UPDATE … RETURNING`, and an audit row (`user_password`, `UPDATE`, no
values).
After commit, those sessions' ids go on the Redis revocation list, so their access tokens stop at
once (a Redis failure there is logged; their refresh fails anyway). The current session, and so
every tab of this browser, stays signed in. The password and the code never reach logs, answers,
audit rows or Redis (the code only as its HMAC).

Password codes cost Jantrik, as login codes do (`platform_sms_logs`), not the institute's SMS
budget. The common-password list is read at start-up: without it the API does not start.
Password login accepts up to 512 code points, as many as a settable password can have when typed
decomposed. `PasswordSettingsService` is the only code that writes `users.password_hash`
(`password-writes.spec.ts` checks it).

### The API never reads a hash in a request (P1-J)

Ordinary requests run as `jantrik_app`, which may write `users.password_hash` (setting a password)
but cannot read it: not with a query (the column is not granted), and not through a function
(`auth_find_user_for_login` returns who the person is, never password data). The password login
alone has its own database login:

- `POST /auth/login` with a password looks the person up through `LoginPrismaService`
  (`DATABASE_LOGIN_URL`, role `jantrik_login_app`) and the function
  `auth_find_user_for_password_login(phone, email)`, which returns the stored hash; the API
  verifies with argon2 as before.
- `jantrik_login_app` may run that function and `auth_context_key()` (the request context key,
  read once at start-up, next section) and nothing else (no table, no other function), and
  `jantrik_app` may run neither. Only `AuthService` holds that client
  (`login-isolation.spec.ts`). Its pool is small (4 connections). The queue worker builds the
  same modules, so it gets `DATABASE_LOGIN_URL` and runs the start-up checks too, but never
  looks a hash up; the receiver never gets it.
- At start-up the API refuses a `DATABASE_LOGIN_URL` that is a superuser, has BYPASSRLS or can
  become such a role (fail closed, like the other logins), one mixed up with `DATABASE_URL`, and
  one that reaches another database or server than `DATABASE_URL` (database, port and the
  server's start time compared).
- A stored hash above 64 MiB, 10 passes or 4 lanes, or one argon2 cannot read, counts as no
  password (the dummy check runs): a hash someone wrote into their own row cannot make each login
  attempt arbitrarily expensive.

**What an SQL injection in an ordinary request can and cannot do now:**

- It **cannot** read any password hash or salt: its own, a co-member's or a stranger's.
- It **cannot** run the password lookup, or anything as `jantrik_login_app`: that login's
  password is only in the API's (and the worker's) environment, never in the database.
- It **cannot** pose as anyone else or enter another institute (P1-J8, next section), so it can
  neither write another person's `password_hash`, create or extend a session for them, nor learn
  whether they have a password (`auth_my_password_is_set()` answers for the verified person).

### The request context is signed (P1-J8)

Before P1-J8 the request's identity was two settings, `app.tenant_id` and `app.user_id`, that any
SQL in the transaction could change with `set_config`: an injection could set them to another
person and write their `password_hash` (then sign in with a password it chose), insert a session
for them, or enter any institute. Now:

- `withContext` (and so `RequestTransaction.run`, the job runner and every other context) signs one
  setting, `app.context`: the institute, the person, the connection's backend and the
  transaction's start, with an HMAC key that lives in the database ([database.md](database.md) →
  The request context). `app_current_tenant_id()` / `app_current_user_id()` believe nothing else,
  and a value that does not verify for this very transaction raises 42501.
- **The key** reaches the API and the worker through the password-login login: `LoginPrismaService`
  registers itself as its source when it is built and loads it at start-up. **In production the
  API does not start without it**; in development and tests it logs an error and loads it on the
  first institute transaction (Playwright starts the API before its global setup migrates). Every
  signed transaction also compares the database's key fingerprint and reloads a changed key once. `jantrik_app` can neither read the key nor run `auth_context_key()`. The
  receiver never opens a context and has no key (`ingest-isolation.spec.ts`); `src/platform`
  never touches either (`platform-isolation.spec.ts`).
- **Nothing an injection leaves on a pooled connection runs in the next request's context:** a
  transaction left open is closed by the pool and refused by `withContext`; temporary objects
  cannot be created (TEMPORARY revoked; production refuses to start otherwise); session settings
  and stored role settings can only break or slow later requests (production refuses a login with
  stored role settings). The full list: [database.md](database.md) → The request context.
- **So an injection is the person whose request it rides in, in their institute:** it can do what
  that person could already do through RLS there, and nothing as anyone else. RLS does not
  separate roles inside an institute (a teacher's injection can still write rows RLS lets the
  institute write, e.g. memberships): P1-J10 in decisions-pending.
- **Cost:** one check of about 40 µs per statement and function call site (the policies call the
  functions wrapped, once per statement), and one more round trip for a context with only a
  tenant or only a person (jobs, the login steps); a request's tenant-and-person context needs no
  more round trips than before.
- Tests: `packages/db/test/account-takeover.test.ts` (the attacks; they succeeded before),
  `request-context.test.ts`, `login-prisma.service.spec.ts`.

The platform admins' login is separate and unchanged ([platform.md](platform.md)).

## Tenants

- `GET /auth/memberships` lists the user's tenants with their roles. `selectable` means the
  membership is active and the tenant is ACTIVE or TRIAL, or ARCHIVED (read-only) for its owners
  (next section).
- `POST /auth/switch-tenant {tenantId}` returns an access token with `tid`. It is allowed only
  for a selectable membership, and it also stores the choice on the session, so refreshes keep it.
- A user with exactly one selectable tenant is switched into it automatically at login,
  unless they have a pending invitation.

### Read-only institutes (an exit)

An institute whose exit's access has ended is `ARCHIVED` ([exit.md](exit.md) → Read-only;
decision X-B):

- **Its owners only, to read and export.** It is selectable for an active OWNER; for staff and
  guardians it is not (switch-tenant 403; a password login that has no other open institute 401,
  like any login without an active staff membership; a code login signs the person in with no
  institute).
- **Every request** with a token for it passes the request transaction's institute check
  (`assertTenantAccess`, below): an owner's GET/HEAD passes; any other method answers **403
  `INSTITUTE_READ_ONLY`** unless its route is `@AllowedWhenReadOnly()`: starting the export and its
  download link, and the person's own password code and set. Anyone else gets 403.
- **At the move to read-only** the sessions that have it selected of everyone but its active owners
  are revoked (`INSTITUTE_ARCHIVED`, through the definer function `auth_archive_due_exit`, the only
  way the app can end another person's session; its owner's policies let it only revoke, only as
  `INSTITUTE_ARCHIVED`, the context institute's selected sessions or, through the permissive
  `session_owner`, the context person's own, and the move has no person), and their ids go
  on the Redis revocation list, so their access tokens stop at once and their refresh tokens fail.
- **Never late:** a sign-in (code or password), a refresh of a session with an institute selected
  and a switch of institute first move any of the person's institutes whose day has come
  (`auth_my_pending_exits`), then answer. So a teacher signing in or switching on that day is
  refused, and one refreshing is signed out. A move that fails closes only its own institute (not
  selectable in that answer); the person's other institutes answer as usual, and the next sign-in,
  refresh, switch or sweep tries again.

### Staff invitations

- `POST /staff` creates an `INVITED` membership; no SMS is sent. The response is built from the
  typed input only, so it is the same whether the phone already belongs to someone or not.
  Additions are rate-limited per tenant (`STAFF_INVITES_PER_TENANT_PER_HOUR`, default 30).
- After OTP login, `GET /auth/memberships` shows the institute with `invitation: {roles,
expiresAt}` and `selectable: false`. `/select-institute` and the dashboard show
  "<institute> added you as <role>" with accept / decline.
- `POST /me/invitations/:tenantId/accept|decline` (user-scoped, own rows only): 404 when there is
  no pending invitation, 410 `INVITATION_EXPIRED` after 14 days. Audited. Accept sends
  `{roles}`, the roles the person was shown; the rows are locked and a mismatch (the institute
  changed the roles meanwhile) is 409 `INVITATION_CHANGED`, so nobody accepts roles they did not
  see.
- Admins can `POST /staff/:userId/cancel-invitation` (pending) and `POST /staff/:userId/reinvite`
  (declined or expired). Both are audited; owner invitations are managed by owners only.
- A cancelled invitation keeps the typed name and phone in `staff_profiles` and the audit log
  (no DELETE grant, as for other history). The typed name is a guarantee of the code, not of RLS:
  once someone is an active member, `users_visible` lets that institute read their global row,
  so only the self endpoints may read `users` names or email (see `database.md`, "Global names
  stay private").

## The request pipeline

```
nestjs-cls middleware     AsyncLocalStorage for the request
JwtAuthGuard              @Public() skips; verify JWT + session not revoked → principal
RateLimitGuard            per user (authenticated) or per IP
RolesGuard                @Roles(...)        → current roles from Redis (tenant:{tid}:user:{uid}:roles:v{n})
ModuleGuard               @RequireModule(…)  → enabled modules from Redis (tenant:{tid}:modules)
TenantContextInterceptor  withContext({ tenantId: tid, userId: sub }) around the handler, signed (P1-J8)
                          (RequestTransaction.run; @OwnTransaction routes call it themselves):
                            - READ COMMITTED, whatever the database's default (MD-31)
                            - re-checks tenant ACTIVE/TRIAL + active membership (immediate suspension);
                              ARCHIVED (an exit): owners only, writes 403 INSTITUTE_READ_ONLY
                              unless @AllowedWhenReadOnly
                            - handler runs inside the transaction (services use Db.tx)
                            - error → rollback;  success → commit → afterCommit callbacks
```

- **The transaction is READ COMMITTED** (MD-31, [database.md](database.md) → Querying → The
  isolation level): stated as its first statement, before the context is signed, and read back
  in the signing round trip, so a database, role or session default of REPEATABLE READ or
  SERIALIZABLE never reaches a request. The money paths that lock and then read (fund balances,
  the TrxID checks, boarding seats) depend on it, and keep their own guards as defence in depth.
  A service cannot choose another level: `Db.tx` is the request's transaction, and `withContext`
  takes no `isolationLevel`.
- **Role and module changes apply on the next request.** Change them through
  `TenantAccessService` (`setMemberRoles`, `setModuleEnabled`), or call
  `invalidateRolesAfterCommit` after writing memberships directly. The 5-minute TTL is only a
  safety net.
  - **Roles are cached per version.** Each member has a counter `tenant:{tid}:user:{uid}:roles:ver`
    (no expiry: a counter that expired could restart at a number whose stale entry is still
    cached), bumped _after commit_ by every role or status change (staff roles, activate /
    deactivate, invitations sent, answered, re-sent or cancelled, guardian links). `getRoles` reads
    the counter _before_ loading and caches under `…:roles:v{n}`. A request that loaded the old
    roles just before a change committed can only write them under the old version, which is
    never read again, so a demoted person (also one who is still an active guardian) loses the
    role on their next request. A failed bump is logged; the old roles then last at most the TTL.
  - Modules are changed only by the platform; their key is deleted after commit.
  - **Production Redis must use `maxmemory-policy noeviction`.** Evicting these counters, revoked
    sessions or rate-limit keys would silently weaken the checks above.
- **`@UserScoped()`** runs a route with the user context only. Used by `/auth/*`, so account
  routes such as logout work even when the selected tenant is suspended.
- **`@Public()`** routes get no request transaction.
- **`@OwnTransaction()`** routes (sprint 1 P2: the image uploads `PUT /students/:id/photo` and
  `PUT /institute/profile/:slot`) get no transaction from `TenantContextInterceptor`, which runs
  before a route's own interceptors. Otherwise the transaction, and one of the pool's 10
  connections, would be held while multer reads a slow upload and sharp decodes it: on slow 4G a
  5 MB photo outlives the 15 s transaction (a 500 every time), and ten of them would hold every
  connection and fail all other institutes' requests after the 5 s `maxWait`.
  - The guards above still run first (token, rate limits, roles, module).
  - The handler reads the body, applies the upload limit and decodes the image without the
    database, then calls `RequestTransaction.run(fn)`: the same transaction the interceptor opens
    (`withContext` with the same tenant and user, the tenant and membership re-check, `Db.tx`,
    rollback on error, afterCommit after commit), just later and short.
  - Everything that touches the database goes inside `run`. Nothing outside it may use `Db.tx`
    (it throws: no request transaction), and `run` refuses to start inside one.
  - The guards' checks can be a minute old by then (a slow body, the image queue), so the upload
    routes pass `roles` to `run`: it re-checks the session (not revoked; in Redis, before the
    transaction opens, with the 2 s deadline) and, in the transaction, that the person still holds
    one of the route's roles, besides the institute's status and the membership. A short `run` before decoding refuses a lost role or a wrong target early.
  - `UploadGuard` bounds the bodies in memory: 16 uploads in flight per process, 2 per person
    (503 `IMAGE_BUSY`), a body not received within 60 s dropped.
  - The CSV imports (student import, device people) still read their uploads inside the request
    transaction; they are small (≤ 1–5 MB) and in the backlog to move the same way.

### Writing a service

```ts
@Injectable()
export class StudentsService {
  constructor(
    private readonly db: Db,
    private readonly sms: SmsService,
  ) {}

  async admit(input: AdmitInput) {
    const student = await this.db.tx.student.create({ data: {/* … */} }); // RLS-scoped
    await this.sms.send(input.guardianPhone, '…'); // queued only after commit
    return student;
  }
}
```

**Rules:**

- Never set the tenant yourself, and never import `withContext` / `withTenant` / `tenantClient`.
  ESLint enforces this.
- Anything with an outside effect (queue jobs, SMS, cache invalidation) goes through
  `RequestContext.afterCommit(fn)`. `SmsService` already does this. Such callbacks are dropped if
  the request fails.
- Write `audit_logs` with **`AuditService.record({ entity, entityId, action, oldValues,
newValues })`**. It uses the request transaction (the audit row commits or rolls back with the
  change) and fills in the tenant and actor.

### Background jobs that touch tenant data

A queue worker has no request. Wrap its work in **`TenantJobRunner.run(tenantId, fn)`**
(`apps/api/src/tenancy`). It opens one RLS transaction for that tenant (with no user), so `Db.tx`
and `afterCommit` work exactly as in a request, READ COMMITTED as a request's (MD-31). The tenant
id must come from a job we enqueued ourselves, never from user input.

- `{ snapshot: true }` is the one other level: one read-only REPEATABLE READ transaction, for the
  full export only ([exit.md](exit.md)). Nothing that writes, or locks and then reads, may use it
  (the database refuses every write in it; the fees TrxID check refuses to run in it).
- **No job runs for a closed institute** (read-only `ARCHIVED` at its exit, or `DELETED`): `run`
  reads the institute's status first and throws `InstituteClosedError` (BullMQ's
  `UnrecoverableError`: never retried) before `fn`, unless `{ allowClosed: true }` (the export's
  job, download and sweep, and the move to read-only itself). A sweep that visits institutes one
  by one catches it per institute (`isInstituteClosed`).

- Inside a job, `RequestContext.requireTenantId()` returns the job's tenant. Without an actor
  (the nightly fee dues run), `AuditService.record` writes `actor_user_id = NULL`; outside any
  request or job it still refuses.
- With `{ actorUserId }` the job acts as that person (audit names them); re-check that they still
  hold the role (fee jobs: OWNER/ADMIN for "generate now", recalculation and reminders).

## Access inside a role

`@Roles` decides who may call a route; services narrow it to the rows that person may touch, in
the same request transaction:

- **Teachers, attendance:** only the sections in `section_teachers`.
- **Teachers, marks** (step 10): only the subject and section pairs in `section_subject_teachers`
  (403 `NOT_ASSIGNED`; being the class teacher is not enough). A section's teachers may print its
  tabulation and report cards; only its class teacher writes remarks. OWNER/ADMIN: any.
- **Guardians:** `/me/children/:id/…` (fees, results) answer only for the caller's own children,
  and results only once published; anything else is 404, never 403, so an id reveals nothing.
- **Devices and staff attendance** (step 11, module ATTENDANCE): `/attendance/devices/…`,
  `/attendance/device-people/…`, `POST /attendance/sections/:id/close-from-device` and
  `/staff-attendance/…` are OWNER/ADMIN only (teachers, accountants and guardians get 403).
  Teachers see device arrival times only through the take screen and the today report of their
  own sections. Every change there is audited.
- **The full data export** (institute exit X1, module CORE, [exit.md](exit.md)):
  `/institute/exports` is OWNER only (ADMIN, teachers, accountants and guardians get 403); a
  start needs the owner's password again (`AuthService.verifyOwnPassword`: the password login's
  lookup, the login's per-account limit, 422 `PASSWORD_WRONG`, never 401). The download
  (`GET /institute-exports/download/:token`, `@Public`) is a one-time link of 2 minutes signed
  with a key from `EXPORT_FILES_KEY` and bound to the export and the person; when it is used the
  person must still be an active OWNER of an open or read-only institute (checked in the institute's
  transaction, which the job runner signs for that person), else 404.
- **Documents** (sprint 1 P8, module CORE, [documents.md](documents.md)): every `/documents/…`
  route is OWNER/ADMIN (decision P8-E; teachers, accountants and guardians get 403). The print
  data and the photo batch hold only the fields the template's kind may show (an ID card never the
  birth registration number or the addresses); another institute's template or section is 404 and
  its students are simply absent.

## Tenant-switch safety: `X-Jantrik-Tenant`

A browser tab is bound to the institute it was loaded for. It sends that institute's id as
`X-Jantrik-Tenant` on every API request. `TenantHeaderGuard` answers **409
`TENANT_MISMATCH`** when the header differs from the access token's `tid`, for example when the
session was switched to another institute in another tab and this tab's token has since refreshed.

- **Requests without the header** (mobile apps) are not checked.
- **`@UserScoped` account routes** (`/auth/*`, `/me/preferences`) are not checked either, so
  logout always works.

## The public admission form (no login)

Guardians apply without an account (sprint 1 P3b, [admission.md](admission.md)). The routes under
`/public/admission/:slug` are `@Public()` and never open an institute's transaction: they call
three `SECURITY DEFINER` functions (owned by the NOLOGIN `jantrik_admission`) inside a transaction
with no institute and no person (`withContext({})`). A code-scan test keeps `Db`,
`TenantJobRunner` and `TenantSmsService` out of `apps/api/src/admission/public/`.

- **The phone is proved by a code** (Redis, HMAC with `OTP_PEPPER`, the purpose and the institute
  in the MAC input), then carried for 30 minutes in a phone token: HS256 with a key derived from
  `JWT_ACCESS_SECRET` by HKDF (`jantrik/admission-phone/v1`), `typ: admission-phone`, audience the
  institute's id. The access-token guard refuses it (another key and `typ`); the admission routes
  refuse an access token; another institute's token is refused. The status page's code has its
  own Redis slot and gives a status token (`typ: admission-status`): only the status route takes
  it, and the status route takes nothing else (so a status code never opens the form).
- **Turnstile** guards every code and every submit; a form ticket (its own HKDF key) dates the
  form for the 15 s / 2 h rule. Both fail closed.

## Self-serve sign-up (no login)

Self-serve step 6a ([plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 2 as built:
sign-up, the server side (6a)"), and the page on them, `/start` (step 6b: "Part 2 as built: the
/start pages (6b)"). Four `@Public()` routes under `/public/signup`, JSON only and refused from
other sites (the two rules of [Requests from other sites](#requests-from-other-sites)). The API
never reads or writes `signup_requests` itself: only through the platform's system functions
(`PlatformSystemService`) and, for a platform admin, the platform's own definers (6c, below).

- **`GET /public/signup/options`** (6b, SS-6b.1) → `200 {open, types, prices, termsVersion}`:
  what the form offers before anyone is known. `open` is false only when sign-up is `CLOSED`
  (never which of `OPEN` or `APPROVAL`, nor any cap); the active institute types with each one's
  starting modules; the list's module prices, minimum, billing models and the packages on sale
  (the offer `/billing` reads, without its version); the Terms' version the submit must name.
  Nothing private. 60 a minute per address (`429` with `Retry-After`), its own count (the code's
  10 an hour are apart). An answer carries `Cache-Control: public, max-age=60`; the handler's own
  refusals (its `429`, an error) `no-store`, as the three `POST`s. Refusals made before the
  handler carry no `Cache-Control`: the cross-site `403` (`refuseCrossSite`, `app.setup.ts`), the
  app-wide rate-limit guard's `429` and its `503` when Redis is down. No cache stores a `403`,
  `429` or `503` without an explicit header (none of them is heuristically cacheable, RFC 9111),
  so the app-wide middleware is left as it is. The API reads the database for it at most every
  5 seconds (`SIGNUP_OPTIONS_MEMO_MS`, the same answer for everyone); with no settings row it
  answers `open: false`, nothing priced.

- **`POST /public/signup/otp`** `{phone, turnstileToken, locale?}` → `202 {"expiresIn":300}`: 10
  an hour per address first (counted every time), then the mode (`403 SIGNUP_CLOSED`), Turnstile
  (action `signup-otp`, fails closed), then a sign-up code to any Bangladeshi mobile, known or
  not. The phone's budgets (this purpose's 1 a minute, and the 5 per 15 minutes and 10 a day it
  shares with the login and password codes) are spent only by a code that is sent: all or none
  (`429` with `Retry-After`). Its `platform_sms_logs` row keeps the phone masked
  (`+8801dXXXXXddd`): anyone may ask for one (review round 1).
- **`POST /public/signup/otp/verify`** `{phone, code}` → `200 {signupToken, expiresIn: 1800,
formTicket}`: 30 per 15 minutes per address; the mode (`403 SIGNUP_CLOSED`, the code not
  spent); a wrong code is `422 SIGNUP_CODE_INVALID` (5 wrong attempts burn it, as a login code).
  A phone that already owns an institute (an ACTIVE owner, or a pending owner invitation, of one
  not deleted) gets `409 SIGNUP_SIGN_IN_INSTEAD`; the institute of the phone's own unfinished
  sign-up does not count (`platform_system_signup_resumable`), so a retry after the institute
  was made goes on with it.
- **The sign-up token** is HS256 with a key derived from `JWT_ACCESS_SECRET` by HKDF
  (`jantrik/signup-phone/v1`), `typ: signup-phone`, audience `jantrik-signup`, a `jti`, 30
  minutes. It is sent back in `X-Signup-Token`. The access-token guard refuses it (another key,
  no issuer, another `typ`), and the submit refuses an access, refresh or admission token
  (`401 SIGNUP_TOKEN_INVALID`). The form ticket has its own HKDF key and is bound to the phone.
- **`POST /public/signup/submit`**: 10 an hour per address; the token; the mode; the honeypot
  (`website`) and the ticket's 15 s – 2 h window (`422 SIGNUP_REJECTED`); Turnstile (action
  `signup-submit`); the form (`422 SIGNUP_INVALID`: a strict object, so no field the form does
  not have, CORE never among the picked modules, no control, direction or invisible character in
  a name); the owner check again (its own unfinished sign-up aside). Then the database's
  answer: `202 {"outcome":"PENDING_APPROVAL"}` (no session), `409 SLUG_TAKEN`,
  `422 UNKNOWN_INSTITUTE_TYPE`, or the steps (find or create the person, the institute with its
  owner ACTIVE, its trial registered by the system) and `201 {"outcome":"CREATED", "next":
"/setup/welcome", …}` with the normal session of a code login (the refresh cookie on the web,
  the refresh token in the body on mobile), **only when the sign-up made the person**
  (`user_created`). A person who had an account before it (a teacher elsewhere, a guardian…) is
  never signed in by a sign-up code, which would pass over their own password: the institute is
  made and the answer is `201 {"outcome":"CREATED_SIGN_IN", "next": "/login", "tenant":
{"slug": …}}`, with no session, no cookie and no token; they sign in as they always do (6b's
  page says so: "Your institute is ready. Sign in with a login code."). That page must not say "you already had an account": a person made by an
  earlier try that stopped before it was recorded is told the same (the safe side, SS-6a.19), so
  it says only what is true for both, e.g. "Your institute is ready. Sign in with a login code."
  (review round 2, SS-6a.35). A sign-up's session is a code login's: it gains any membership the
  phone receives later, as a login code's session does today (SS-6a.36, no change, for the
  owner). A step that fails leaves the request saved (`503 SIGNUP_UNFINISHED`): the same
  token resumes it, and a nightly job finishes it otherwise. The token's `jti` is claimed in Redis
  before the steps (freed if they fail, kept for the token's life once they finish), so one token
  runs the steps once at a time and signs a person in **once**; after that the phone owns an
  institute and is told to sign in.

### The platform's side (6c)

Self-serve step 6c ([plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 2 as built: the
platform side (6c)", SS-6c.1 to SS-6c.15): a platform admin's routes, under the platform session
([Platform admins](#platform-admins-jantrik-staff)) and its transaction, each a `platform_*` definer
that takes the admin from the signed context and writes the platform's audit. No route takes the
modules, the students, the type or the trial from the admin: an approval makes the institute from
the request row only.

- **`PUT /platform/settings/signup`** `{signupMode, signupDailyCap}` (0–1 000), through 6a's
  `platform_set_signup_settings` (audited `SETTINGS_SIGNUP`, both values before and after). **The
  Terms gate** (SS-6c.2): while `SIGNUP_TERMS_PUBLISHED` (`@jantrik/shared`) is `false`, any mode
  but `CLOSED` is refused (`409 TERMS_NOT_PUBLISHED`); `CLOSED` and the cap always save.
  `GET /platform/settings` carries `signupMode`, `signupDailyCap` and `signupTermsPublished`. Only
  for tests, `JANTRIK_TEST_TERMS_PUBLISHED=true` opens the gate, and the API refuses it unless
  `NODE_ENV=test` (no `.env` line): the API's tests set it in `apps/api/vitest.config.ts`,
  Playwright in its API server's environment.
- **The public sign-up follows the same gate** (SS-6c.12, default, owner to confirm (1 Jan
  2027)): until the Terms are published, whatever mode the settings row holds, the options answer
  `open: false` and the code, its check and the submit answer `403 SIGNUP_CLOSED` (one reader,
  `SignupService.mode()`, for every public step). Locally too: `/start` is closed until the owner's
  PR publishes the Terms. An admin's approve, reject and another trial on requests already made
  never read the mode.
- **`GET /platform/signup-requests`** `?state=WAITING|UNFINISHED|COMPLETED|REJECTED|ABANDONED`
  (waiting by default), `institute`, `page`, `pageSize` (25): newest first, with the total. The
  phone comes masked from the database (`+88017XXXXX678`), so the API never reads a whole phone for
  the list; a forgotten request shows its institute's own names, never the person.
- **`POST /platform/signup-requests/:id/approve`** `{slug?}`: `platform_approve_signup`, under 6a's
  open lock; the request must wait (`409 SIGNUP_NOT_WAITING`), its link name (or the admin's pick,
  audited from → to) is checked as a sign-up's (`409 SLUG_TAKEN`, `422 BAD_SLUG`), its type must
  still be active (`409 SIGNUP_TYPE_GONE`). Then, before the commit, one trial per phone again: a
  phone that owns an institute now (its released requests' institutes aside) is refused
  (`409 SIGNUP_PHONE_OWNS_INSTITUTE`) and nothing changes. After the commit, 6a's steps run in the
  same request (`RequestContext.afterCommit`): the person, the institute, the owner ACTIVE, the
  trial. A step that fails leaves the request where it stopped, and the nightly job finishes it.
  The run that registers the approved request sends the approval SMS (purpose `SIGNUP_DECISION`,
  one attempt, the request's language, the link to `/login`, no price, never "you already had an
  account"). The person signs in with a login code, as any person does: an approval makes no
  session.
- **`POST /platform/signup-requests/:id/reject`** `{reason}` (3–500): `platform_reject_signup`;
  the request `REJECTED` with the reason, the phone cleared (returned once, for the SMS), the
  link name and the phone free. The SMS never carries the reason.
- **`POST /platform/signup-requests/:id/release`** `{reason}` (3–500):
  `platform_release_signup_trial`, a completed request only, once (else
  `409 SIGNUP_NOT_RELEASABLE`). The owner check ("sign in instead", and the approval's) then passes
  over that request's institute (`platform_system_signup_released`), so the phone may start one more
  trial; any other institute it owns still sends it to sign in.
- **The admin's create** (`POST /platform/institutes`) refuses a link name a live sign-up request
  holds (`platform_signup_slug_held`: unfinished, or waiting under 7 days): `409 SLUG_HELD`.
- **Logs:** a decision's SMS row in the platform SMS log keeps the phone masked, and only so (the
  database's CHECK); a row kept masked (a sign-up code's, a decision's) keeps the gateway's error
  with each run of 6 or more digits masked, in the row and the worker's log line
  (`maskedError`). A failed SMS or an approval that stopped part-way is logged by its code only,
  never the error's message. A failed decision SMS is not shown on the requests page (SS-6c.14).

## The gateway's return and IPN (no login)

SSLCommerz sends the payer's browser back, and posts its notification (IPN), to
`/public/payments/sslcommerz/:slug/...` (sprint 1 P7a2, [payments.md](payments.md) → Signals).
Both are `@Public()` and `@NoRateLimit()` (every IPN comes from one or two SSLCommerz addresses)
with limits of their own, and never open an institute's transaction: one `SECURITY DEFINER`
function (owned by the NOLOGIN `jantrik_payments`) stores the signal inside a transaction with no
institute and no person (`withContext({})`), and a job running as the institute asks SSLCommerz
whether it is true. A code-scan test keeps `Db`, `TenantJobRunner`, the fee services and the
credentials service out of `apps/api/src/payments/public/`. The bodies are read by the module's
own reader (a flat form of at most 16 KB) before the app's parsers, and nothing in them is
trusted or logged. The payer comes back with a 303 to the web app; the `SameSite=Lax` hint cookie
travels with that top-level navigation, and the page then refreshes its session as usual.

## The public document verification (no login)

Anyone with a document's QR (or its typed code) checks it at `/v/<code>` (sprint 1 P9a,
[documents.md](documents.md) → Public verification). `GET /public/verify/:code` is `@Public()`
and never opens an institute's transaction: one `SECURITY DEFINER` function, `document_verify`
(owned by the NOLOGIN `jantrik_verify`), finds one register row by the SHA-256 of the code inside a
transaction with no institute and no person (`withContext({})`). A code-scan test keeps `Db`,
`TenantJobRunner` and `AuditService` out of `apps/api/src/documents/public/`. The address limits
come before any database call, a malformed code never reaches the database, malformed and unknown
codes answer alike, and the answer holds the S32 fields only. The page restores no session (no
`/auth/refresh`) and fetches from the browser with no credentials.

## The device receiver (no login)

ZKTeco attendance devices cannot log in: the protocol sends only a serial number, over plain
HTTP. So they talk to a separate server, not the API ([devices.md](devices.md)):

- **Its own Nest application** ([`apps/api/src/ingest`](../apps/api/src/ingest)), port
  `INGEST_PORT` (4080). Its own process in production (`node apps/api/dist/ingest-main.js`);
  inside the API process in development (`INGEST_IN_PROCESS`, on by default outside production).
- **No JWT, guards, CORS, cookies or sessions**, and no tenant context. Only `GET` and `POST`
  under `/iclock` reach a route; everything else is 404. Bodies are read by the controller within
  fixed limits (no body parser), and nothing is ever logged from a body or a query string.
- **Its own database login** (`DATABASE_INGEST_URL`, role `jantrik_ingest_app`): no table grants,
  only the four `ingest_*` definer functions, which find the device and its institute from the
  serial number themselves. It never uses the API's `PrismaService` or `Db`
  (`ingest-isolation.spec.ts`), and refuses to start if its login can read `students` or
  `device_punches` or cannot run `ingest_resolve`.
- **The institute in a queued job** comes from the database's answer, never from the request.
- **Its own limits** (table above), keyed by address and by serial number, and server timeouts.
  `INGEST_TRUST_PROXY` works like `TRUST_PROXY` but must never be `true` behind a proxy that
  passes on a client's `X-Forwarded-For` ([decisions-pending.md](decisions-pending.md) →
  Deployment requirements).

## Kiosk logins (no person)

A tablet paired as a card kiosk (phase 2 item 9c, Tier C; [devices.md](devices.md) → Kiosk
login) has a credential of its own, the only one in the API that is not a person's:

- **The credential**: a row of `kiosk_credentials` (the kiosk device, a name, who paired it, last
  use, revocation; [database.md](database.md) → Devices → Kiosk logins) and a random 256-bit
  token the tablet keeps in the cookie `jantrik_kiosk=<institute id>.<token>` (HttpOnly, Secure,
  SameSite=Strict, host-only, `Path=/api/kiosk`, 400 days, renewed by the config and the
  heartbeat). Only the token's SHA-256 is stored. Made with a one-use pairing code (60 bits, 10
  minutes, kept in Redis as HMAC-SHA256(`OTP_PEPPER`, …), as the admission form's codes; no new
  `.env` line), signed as the OWNER or ADMIN who made the code, who is checked again when it is
  used (and the database's `kiosk_credentials_guard` lets nobody else pair one). Making a code is
  audited (`kiosk_pairing`: who, which kiosk, until when; never the code). Pairing again with an
  old cookie gives that login up, as itself (audited `PAIRED_AGAIN`). A Redis error after the
  login is made (the devices screen's "used" note) is logged and the tablet still gets its
  cookie: the code is spent by then.
- **Only `/kiosk/*`** (`KioskLoginController`): `@Public()` (no JWT, so a person's token is never
  read there) with its own guard, `KioskAuthGuard`: `X-Jantrik-Client: kiosk` (403
  `KIOSK_CLIENT_REQUIRED`), no `Authorization` header (401), the address's limit (300 a minute,
  an IPv6 address by its /64) before any lookup, a cookie of the right shape (401) and not on the
  Redis deny-list of revoked tokens (401). `/kiosk` follows the Fetch Metadata and JSON-only rules
  of `/auth` (below, "Requests from other sites"); with SameSite=Strict and the client header,
  that is its CSRF defence. The cookie's path keeps it away from every other route, and a
  person's routes would not read it anyway.
- **A request context of its own kind, the institute and the login and no person**:
  `KioskTransaction`
  ([`kiosk-transaction.service.ts`](../apps/api/src/tenancy/kiosk-transaction.service.ts)) finds
  the login by its token's hash through RLS, so only in the institute the cookie names (one fixed
  statement in that institute's job context, in a read-only transaction), then runs the request
  in one RLS transaction
  signed as that kiosk login (`withContext({ tenantId, kioskCredentialId })`, kind `kiosk`:
  [database.md](database.md) → The request context). The database tells it from our own jobs, so
  no check that lets a job through without a person lets it through (review of #185). In it the
  login is read again: active (not revoked, nor unused for 30 days), of an active KIOSK device,
  the institute open (ACTIVE or TRIAL) with ATTENDANCE on; otherwise 401 (the page asks to pair
  again) or 403. The request then
  runs with the login as the request context's
  **kiosk principal** (`RequestContext.kiosk`; `requirePrincipal()` still throws, so no person's
  service can run by mistake), and `kiosk_store_punches` and `kiosk_seen` read the login from the
  signed context and check it again. **After the handler** (review round 2 of #185), every
  request reads its login again, and writes `last_used_at` and `last_ip` (by the login itself) when
  due, at most every 5 minutes: a login revoked while its request ran makes the request fail (401)
  and roll back, so nothing of it is kept. The write locks the login's row last and the read locks
  nothing: every path locks the kiosk's row before the login's (taps, the heartbeat, revoking,
  switching the kiosk off), so none deadlocks with another.
- **Revoking** is immediate: the row's `revoked_at` (the database refuses the login from the next
  request on) and, after the commit, the token's hash on the deny-list for 24 hours (refused
  before any database work). Revoking takes the kiosk's row lock, as a batch of taps does, so no
  batch is stored after the revoke commits. Switching the kiosk off revokes all its logins.
  A revoked login is never active again, and a person revokes one only as an active OWNER or
  ADMIN (`kiosk_credentials_guard`). The admin's confirm says that taps still waiting on the
  tablet will not be sent and may need entering by hand.
- **Unused for 30 days, a login ends** (the owner's answer of 23 Dec 2026): when its last use
  (`last_used_at`, or `created_at` if never used) is more than `KIOSK_LOGIN_IDLE_DAYS` ago, it is
  refused exactly as a revoked one (401). One database rule decides it everywhere:
  `kiosk_credential_active(revoked_at, last_used_at, created_at)`, in the find, the request's
  read, the read and the use write after the handler, the kiosk's active-login count,
  `kiosk_store_punches` and `kiosk_seen`. `kiosk_credentials_guard` lets no one record a use of an
  ended login, so it cannot be brought back. A tablet in use writes its use every 5 minutes and
  never expires. No job writes the state; an expired login can still be revoked.
- **Pairing** (`POST /kiosk/pair`, no session; `KioskPairController`): the same client header,
  Fetch Metadata and JSON-only; wrong codes throttled per address (an IPv4 address or an IPv6
  /64, /56 and /48), never per code or institute, so nobody can lock a real pairing out.
- Tests: `kiosk-login.e2e-spec.ts` (the cookie, the guard, the routes, revocation, the limits,
  and `/kiosk` under Fetch Metadata and JSON-only; a revoke or a switch-off racing a tablet's
  request: no deadlock, no tap stored); in `@jantrik/db`, `kiosk-context.test.ts` (the kind, the
  guard) and the checks next to their tables.

## Requests from other sites

The web apps reach the API on their own origin (plan C), so no real browser call of ours is
ever cross-origin, and the API answers none:

- **No CORS.** The API sends no `Access-Control-*` header to anyone (`app.setup.ts`;
  `cors.e2e-spec.ts`). A script on another origin can neither read an answer nor send
  `Authorization`, `X-Jantrik-Client` or `X-Jantrik-Tenant` (the preflight fails, so the request
  is never sent). If a site of someone else's ever needs the API (an admission form embedded
  elsewhere), it gets a narrow CORS of its own, through a plan.
- **Fetch Metadata on `/auth/*`, `/platform/*`, `/kiosk/*` and `/public/signup/*`** ([`fetch-metadata.ts`](../apps/api/src/auth/fetch-metadata.ts); `/kiosk` since 9c, [Kiosk logins](#kiosk-logins-no-person)):
  a request the browser marks `Sec-Fetch-Site: cross-site` or `same-site` gets **403
  `CROSS_SITE_REFUSED`** before any guard, rate limit or database call. In the browsers that send
  it, that closes login CSRF (a login form posted from another site would otherwise plant the
  attacker's session: the browser keeps a `SameSite=Strict` cookie set by a top-level form POST),
  stops a code request posted from elsewhere from sending an SMS, and keeps a script on
  `platform.` from using an institute session (`same-site`). No header passes: the mobile app,
  servers, old browsers and plain http on a LAN send none; so do `same-origin` and `none` (an
  address typed or bookmarked). The next rule closes the forms for those too.
- **Only JSON on `/auth/*`, `/platform/*`, `/kiosk/*` and `/public/signup/*`** ([`json-only.ts`](../apps/api/src/auth/json-only.ts)):
  every request there with a method other than GET, HEAD or OPTIONS must say
  `Content-Type: application/json`, with a body or without one (a logout, a refresh by cookie);
  anything else gets **415 `JSON_REQUIRED`**. It runs right after the Fetch Metadata rule, before
  the cookie parser, the body parsers, the guards and the rate limits, so a refused request sets
  no cookie, sends no SMS and counts no code attempt or limit. A form can only send urlencoded,
  multipart or `text/plain` bodies, and a script on another site cannot send `application/json`
  without a preflight, which the API never answers (no CORS): this closes login CSRF and the
  sign-in code's SMS (`/auth/otp/request`) in every browser, Fetch Metadata or not. (Logout CSRF
  was never open: `/auth/logout` needs the Bearer token, `/platform/auth/logout` the
  `SameSite=Strict` cookie and the platform's origin rule.) The public admission form's code,
  `/public/admission/:slug/otp`, stays reachable by a form by design: Turnstile guards it, and
  nothing there sets a cookie (the phone token comes back in the answer's body and goes back in
  `X-Admission-Token`; [The public admission form](#the-public-admission-form-no-login)).
  Every caller sends JSON: the web app (`auth-client.ts`, the boot refresh, `platform-api.ts`, and
  the login page's own code request in `app/(public)/login/page.tsx`), the Playwright helpers, the
  perf tool (`perf/measure.mjs`) and the API tests' helpers. There is no mobile app in the repo
  yet; when one is built it sends JSON on every write to `/auth/*`, the body-less logout and
  refresh included. Tests: `json-only.spec.ts`, `json-only.e2e-spec.ts`; the web's
  `auth-client.test.ts`, `platform-api.test.ts`.
- **Answers are never pages.** On the app's origin an API answer a browser rendered would run as
  the app, so every answer carries `X-Content-Type-Options: nosniff` (helmet) and is JSON, a
  download (`Content-Disposition: attachment`: the CSVs, the XLSX template, the export ZIP), an
  image behind a token (JPEG, PNG or WebP), or plain text (the gateway's `OK`).
  `content-safety.e2e-spec.ts` checks the answers and `file-answers.spec.ts` scans the code: a new
  file route must be an attachment, or be added to that list with its reason.

### Only JSON: the decisions

The owner decided the rule itself (7 Dec 2026: "JSON-only sign-in routes"). The details below were
**decided alone (7 Dec 2026), for the owner to confirm**:

- **JO-1, where:** all of `/platform/*` as well as `/auth/*`, mounted with the same paths and the
  same matching as the Fetch Metadata rule (Express's mount: any letter case, a trailing slash).
  The platform is already closed to other sites by its origin rule; this is a second layer, and it
  costs nothing: every platform write takes JSON (no upload or import route there), and
  `platformApi` is its only caller. A route under either path that ever needs another body (an
  upload, a form from an email link) gets its exception through a plan; none does today.
- **JO-2, what counts as JSON:** `application/json` exactly, in any letter case, with well-formed
  parameters (RFC 9110: `; name=value`, the value a token or a quoted string), so
  `application/json; charset=utf-8` passes. Refused: the `+json` types
  (`application/json-patch+json`, `application/vnd.api+json`), `text/json`, a list of types and
  a parameter that does not parse. The body parser reads only up to the first `;` and would take
  `application/json; x=, text/plain` for JSON, while browsers have read such values differently;
  only one well-formed media type leaves no such gap. The check is a regular expression that runs
  in linear time on any value (tested).
- **JO-3, which requests:** every method but GET, HEAD and OPTIONS, with a body or without one.
  Reads under `/auth` and `/platform` are not affected.
- **JO-4, the order:** after Fetch Metadata (a form a current browser marks as another site's
  still gets 403 `CROSS_SITE_REFUSED`) and so before the platform's origin rule (a platform write
  that is not JSON gets 415 before `PLATFORM_ORIGIN_REFUSED` could; both refuse).
- **JO-5, the answer:** 415 `{ statusCode, code: 'JSON_REQUIRED', message }`, the message in
  English only. The web shows no text of its own for it: its calls are always JSON, so a person
  never meets it; if one ever did, the screen shows the generic error (`errors.generic`).
- **JO-6, the mobile app:** none in the repo yet. Its future client sends
  `Content-Type: application/json` on every write to `/auth/*`, the body-less ones included.

## Web client (apps/web)

Code: [`apps/web/src/lib/auth/auth-client.ts`](../apps/web/src/lib/auth/auth-client.ts).

- **The API is at `/api` on the page's own origin** ([`api-url.ts`](../apps/web/src/lib/api/api-url.ts)):
  a relative address, so one build serves `app.`, `platform.` and a phone on the LAN with no
  setting and no special rule. In production Caddy sends `/api/*` to the API and strips `/api`;
  in development, Playwright and the perf builds Next's rewrite does the same
  ([`rewrites.ts`](../apps/web/src/lib/api/rewrites.ts); `JANTRIK_API_UPSTREAM`, default the API
  on port 4000; never in the production image). The rewrite sends the API's own `Host` and the
  page's as `X-Forwarded-Host`, so development sets `TRUST_PROXY=loopback`; it gives up on a
  request after 30 s, and answers 500 while the API is still starting (a 5xx is "unreachable",
  never a sign-out). **The web app never has a page or route handler under `/api`**: Caddy sends
  that path to the API, so it could never be reached (`rewrites.test.ts` checks).
  - **Client addresses through the rewrite are not real (development only).** Next 16's rewrite
    adds no `X-Forwarded-For` (its proxy runs without `xfwd`), so every request through it
    (development, Playwright, a phone on the LAN with `DEV_LAN`) reaches the API from 127.0.0.1:
    one rate-limit bucket for all of them, and a LAN phone shares the PC's login and code limits.
    And the rewrite passes on an `X-Forwarded-For` the client sent itself, which
    `TRUST_PROXY=loopback` then believes. `loopback` is there for the page's host
    (`X-Forwarded-Host`), not for addresses. Production is not affected: Caddy replaces
    `X-Forwarded-For` with the address it sees, and `TRUST_PROXY=1` trusts that one hop. No cheap,
    safe fix in Next: the rewrite has no option to add the header, and its proxy (`proxy.ts`) no
    longer sees the client's address (`request.ip` went in Next 15). If development ever needs
    per-client limits, a local Caddy in front, sending `/api` to the API itself (as in CI's proxy
    run), gives the API real addresses.
- **Access token in memory only.** Never in localStorage, sessionStorage or a readable cookie. A
  reload restores the session through the refresh cookie (`POST /auth/refresh` with
  `X-Jantrik-Client: web`).
- **Refreshes are serialised across tabs** with the Web Locks API (`jantrik-refresh`):
  - The winner broadcasts the new session on the BroadcastChannel `jantrik-auth`.
  - A tab that waited for the lock reuses a token received meanwhile instead of presenting the
    (already rotated) cookie again.
  - The client refreshes about 60 s before expiry (with jitter), and when a hidden tab becomes
    visible.
- **The boot refresh** ([`boot-refresh.ts`](../apps/web/src/lib/auth/boot-refresh.ts)): on a
  full page load of an institute app page (the `(app)` layout only: never `/login`, `/platform`
  or `/select-institute`), an inline script in the HTML starts `POST /auth/refresh`, then
  `GET /me/context`, while the JavaScript downloads. `AuthClient` takes the result over on its
  first restore (`refresh()`), and `useMeContext` takes the early `/me/context` only when it was
  fetched with that very access token and for the page's institute. The script follows the rules
  above:
  - It runs only when the `jantrik_signed_in` hint is set and Web Locks and BroadcastChannel
    exist. Otherwise it does nothing and `AuthClient` restores as before.
  - It holds `jantrik-refresh`, reuses a session another tab broadcast while it waited, and
    broadcasts the session it got.
  - It keeps listening until the hand-over. Anything it hears after sending its refresh is newer
    than that refresh and wins: a logout (which probably revoked the session it got), or another
    tab's login or institute switch (refreshes take the lock, so a session heard then is one of
    those). Its own result is then neither used nor broadcast.
  - Only `AuthClient`'s first restore (`bootstrap()`) takes the result: timer, visibility and
    401-retry refreshes always go to the API. A session or sign-out that reaches `AuthClient`
    another way first (a broadcast, a login) drops the hand-over, and anything its own channel
    heard before the result arrived wins over it.
  - Its 401 is handled exactly like `AuthClient`'s own (sign out everywhere). Another status
    (429, 5xx) is reported like `AuthClient`'s own too: the "unreachable" screen and retries with
    backoff, not a second request at once. After a network error (seconds earlier, early in the
    load) or a failure of the script itself, `AuthClient` refreshes at once.
  - **Switch:** `JANTRIK_BOOT_REFRESH=off` (also `false`, `0`, `no`) on the web server leaves
    the script out from the next request on, with no rebuild. Off is the previous behaviour: no
    script, and `AuthClient` and `useMeContext` take their usual path.
- **On a 401** the client refreshes once and retries once. If that fails, it signs out.
- **The API can't be reached at startup** (network error or 5xx while restoring the session):
  nobody is signed out. `AuthProvider` reports `unreachable`, the app shows "সার্ভারের সাথে
  সংযোগ হচ্ছে না" with the number of unsent attendance drafts on the phone (a count only, no
  names), and retries with backoff (2–30 s), on the browser's `online` event and when the tab
  becomes visible. Only a real 401 from `/auth/refresh` means signed out.
- **Logout** (or a refresh that returns 401) broadcasts `logout`, and every tab clears its state
  and goes to `/login`.
- **Institute changes are never adopted silently.** When the session's institute stops matching the
  tab's page institute, the tab:
  1. refuses all further API calls (`TenantChangedError`)
  2. clears the React Query cache
  3. shows a blocking dialog ("Institute changed to X")
  4. reloads to `/dashboard`

  The change can arrive as a broadcast from another tab, a refreshed token, or a 409 from the API.

- **The sign-up page (`/start`, self-serve step 6b)** restores no session, as `/apply` (no
  `/auth/refresh` there, nor on its `/terms`). The sign-up token and the form's ticket live in
  the page's memory only: never in storage, the address or a log; a reload starts again at the
  phone. A `CREATED` answer is the normal sign-in answer (the API set the refresh cookie): the page
  adopts it as a login's (`AuthClient.acceptLogin`: the session, its broadcast, the hint cookie),
  then opens `/setup/welcome`. Any other answer signs nobody in. Its phone and code inputs, like
  `/login`'s phone, have no `name`: a form sent before the page's script runs never puts a number
  or a code in the address.
- **Page protection is UX only.** The real boundary is the API (token, guards, RLS).
  - `proxy.ts` redirects to `/login` when the readable, non-secret `jantrik_signed_in` hint
    cookie is missing.
  - `(app)/app-frame.tsx` (inside the `(app)` layout) bootstraps the session, sends users without
    an institute to `/select-institute`, and loads `GET /me/context` once (labels, modules, roles,
    academic year).
  - Sidebar items and page gates use the same `NAV_ITEMS` table (module + roles) as the API's
    guards.

## Configuration

| Variable               | Purpose                                                                                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_ACCESS_SECRET`    | at least 32 characters                                                                                                                                                                                          |
| `OTP_PEPPER`           | at least 32 characters                                                                                                                                                                                          |
| `PLATFORM_ORIGINS`     | the platform web app's origins: `/platform/*` answers only requests to one of these hosts from that origin; default `http://localhost:3000`, required in production                                             |
| `COOKIE_SECURE`        | Secure flag on the refresh cookie                                                                                                                                                                               |
| `TRUST_PROXY`          | Express `trust proxy`: `1` behind Caddy (production: client addresses and the page's host are right); `loopback` in development (Next's rewrite: the page's host only; addresses are 127.0.0.1, see Web client) |
| `JANTRIK_API_UPSTREAM` | the web's: where Next's `/api` rewrite sends (development, Playwright, perf builds); default `http://localhost:4000`; refused in the production image                                                           |
| `INGEST_*`             | the device receiver: port, public host and port for the setup guide, `INGEST_TRUST_PROXY`, limits ([devices.md](devices.md))                                                                                    |
| `SMS_PROVIDER`         | `console` in development, `memory` in API tests, `outbox` (Redis list `sms:outbox:<phone>`) for Playwright; all refused in production                                                                           |
| rate-limit variables   | see `.env.example`                                                                                                                                                                                              |

`PLATFORM_ORIGINS` is normalised as browsers send `Origin` (lower-case host, no trailing slash or
default port), so an entry written `https://Platform.example.com/` still matches. An entry with a
login, a path, a query or a fragment is no origin (`https://platform.example@evil.example` is not
`https://evil.example`) and is refused everywhere. There is no `CORS_ORIGINS` any more: one left
in an `.env` is ignored.

In production `SMS_PROVIDER=none` stands in until a gateway is built: every SMS fails and is
recorded as failed. What else production refuses: [deploy.md](deploy.md) → Environment checks.

Demo staff accounts from `pnpm db:seed` use the password `Jantrik@2026` (development only; the
seed refuses to run when `NODE_ENV=production`). Staff change it from the user menu. Demo
guardians log in with OTP, e.g. `01811000101`.

## Platform admins (Jantrik staff)

The `/platform` area has its own login: a password, then an authenticator app (TOTP, with
one-time backup codes), never SMS. Its own session is an httpOnly cookie `jantrik_ps`,
host-only on the platform's own host and sent only to `/api/platform/*`: 30 minutes idle, 8 hours
at most. It has its own guard and audit log.

- Institute tokens never work there, and the platform cookie never works on institute routes.
- Only the platform's own web app may call it (`PLATFORM_ORIGINS`, plan C): the request's host
  must be the platform's, and it must carry the platform's `Origin` (POSTs) or
  `Sec-Fetch-Site: same-origin` with no `Origin` (GETs). Anything else gets 403
  `PLATFORM_ORIGIN_REFUSED`, before anything else: another host (the institute app's included),
  `Origin: null`, and a request with neither header (an old browser: platform admins use a current
  Chrome, Edge, Firefox or Safari). Caddy also answers 404 for `/api/platform*` on the app's host,
  so an XSS on the institute app cannot use a platform session.
- Platform admins are not `users`.

See [platform.md](platform.md).

## Not built yet

- Password reset by an institute admin (staff set their own after a code; a forgotten password
  is replaced the same way)
- Real SMS gateway
- "Logged-in devices" endpoints (the data is stored)
