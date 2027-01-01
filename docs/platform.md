# Platform area (Jantrik's own admins)

The platform area (`/platform` on the web, `/platform/*` on the API) is for Jantrik's own staff:
they onboard institutes, manage plans and invoices, watch usage and answer the institutes'
support tickets. Platform admins are **not** institute users. They have their own table, login,
session, guard and audit log, and the platform API returns nothing about an institute's students,
guardians or attendance beyond counts, and what the institute itself wrote in a support ticket,
with the screenshots it attached there (see "Database" below for what enforces that, and what is
enforced only by code).

## Identity and login

- **`platform_admins`:** name, phone (E.164), optional email, argon2id password hash, the TOTP
  secret (AES-256-GCM encrypted), `is_active`, `last_login_at`. Never a `users` row.
- **Two factors, every time.**
  1. `POST /platform/auth/login {identifier, password}`.
     - The identifier is a phone (any BD format) or an email.
     - A wrong password, an unknown account and a disabled admin all get the same 401.
     - Rate-limited per IP and per account.
     - Returns a 5-minute challenge. On the first login it also returns a new TOTP secret and its
       `otpauth://` URI; the web shows a QR code and the key for typing in by hand.
  2. `POST /platform/auth/verify {challengeId, code}`: a 6-digit code from an authenticator app
     (RFC 6238: SHA-1, 30-second steps, ±1 step), or a backup code.
     - On the first login, the first valid code saves the secret and creates **10 one-time backup
       codes**. They are shown once and stored only as HMAC-SHA256 hashes.
     - **Each time step and each backup code is accepted once**
       (`platform_admins.totp_last_step`, `platform_admin_backup_codes.used_at`), checked
       atomically in `platform_complete_login`.
     - **Limits:** at most 5 tries per challenge (then sign in again), 10 per admin per
       15 minutes and 30 per day. Each failed code, and each wrong password on a real account,
       is audited (`LOGIN_FAILED` with the reason).
     - **Only the current step:** `platform_complete_login` itself refuses a step that is not
       now (±1), so nobody can claim an arbitrary step or lock an admin out with a huge one.
     - **Bound to the login's credentials:** if the password or the authenticator changes while
       a login is between its two steps (`password`, `reset-2fa`), that login is void.
  - **Enrolment window:** the authenticator can be set up only until `totp_enrol_by`. `create`
    and `reset-2fa` open the window for 24 hours; the development seed for 30 days. After that,
    a password alone gets nothing (403 `ENROLMENT_CLOSED`), so a leaked password cannot enrol a
    stranger's phone later. Hand the initial password over in person or by phone and sign in
    soon.
  - There is **no SMS** for platform login.
- **Keys:**
  - `PLATFORM_TOTP_KEY` (at least 32 characters) encrypts the TOTP secrets and keys the
    backup-code HMAC. It is required in production. In development and tests a key derived from
    `OTP_PEPPER` is used when it is unset.
  - Changing the key invalidates every enrolment; each admin then needs `reset-2fa`.

## Session

- **Token and cookie:**
  - An opaque 32-byte token. Only its SHA-256 is stored (`platform_sessions`).
  - It travels in the cookie `jantrik_ps`: httpOnly, Secure, SameSite=Strict,
    `Path=/api/platform`, host-only (no `Domain`): the platform's web app reaches the API on its
    own origin, `https://platform.<domain>/api` (plan C), so the cookie lives on the platform's
    host alone and is never sent with the institute app's requests.
  - The browser never holds a token.
- **Only from the platform's own web app** (`PLATFORM_ORIGINS`, `https://platform.<domain>` in
  production), checked before everything else on every `/platform/*` route, the login included
  ([`platform-origin.ts`](../apps/api/src/platform/platform-origin.ts)):
  - the request's host (Caddy's `X-Forwarded-Host`) must be the host of a `PLATFORM_ORIGINS`
    entry, **and**
  - it carries that entry as its `Origin` (browsers send it on same-origin POSTs), or no `Origin`
    with `Sec-Fetch-Site: same-origin` (same-origin GETs).
  - Anything else gets 403 `PLATFORM_ORIGIN_REFUSED`: another host (the institute app's
    included), another `Origin`, `Origin: null`, and a request with neither header.
  - `Sec-Fetch-Site: cross-site` or `same-site` never gets this far (403 `CROSS_SITE_REFUSED`,
    [auth.md](auth.md) → Requests from other sites), and neither does a write that is not JSON
    (415 `JSON_REQUIRED`, same section): the web app sends every write as JSON, a body-less one
    (logout, an invitation's resend or cancel) too.
  - Caddy answers 404 for `/api/platform*` on the institute app's host, as a second layer
    ([deploy.md](deploy.md) → HTTPS).
- **The browsers it needs:** a request with neither `Origin` nor `Sec-Fetch-Site` is refused
  (fail closed), so platform admins use a current browser: Chrome or Edge 76+, Firefox 90+ or
  Safari 16.4+. Institute users are not affected.
- **Keep the browsers' default referrer policy on platform pages.** A page with
  `Referrer-Policy: no-referrer` makes the browser send `Origin: null` on its POSTs, which the rule
  refuses.
- **Development:** the platform runs at `http://localhost:3000/platform`, the app's own origin
  (`PLATFORM_ORIGINS` defaults to it), through Next's `/api` rewrite with `TRUST_PROXY=loopback`.
  With `DEV_LAN` (development only), a private-LAN host on port 3000 with its own `Origin`, or
  with neither header (plain http to a LAN address carries no Fetch Metadata), passes too.
- **Every request sends `X-Jantrik-Client: platform`** (otherwise 403). With SameSite=Strict this
  is the CSRF defence, the same as for the institute refresh cookie.
- **Short:** 30 minutes idle, 8 hours at most.
  - Every request checks the session in the database and renews the idle time, never past the
    8-hour end.
  - So the platform UI never polls: no request on a timer, or an open tab would never go idle
    (the nav's OPEN-ticket count is read on each page, on window focus and after a ticket write;
    `apps/web/src/lib/platform/support.ts`, and a `page.clock` check in `e2e/support.spec.ts`).
  - Logging out, `disable`, `password` and `reset-2fa` end sessions at once.
- **Separate in both directions:**
  - Institute bearer tokens are ignored on `/platform/*` (401).
  - The platform cookie is ignored on institute routes (401).
  - `@PlatformRoute()` makes the institute guards skip a route. `PlatformAuthGuard` checks the
    host and origin, the header and the session. `PlatformContextInterceptor` runs the handler in one transaction with
    `app.platform_session` (the token hash) set.

## Database access

- **Grants, not RLS.** The platform tables (`platform_admins`, `platform_admin_backup_codes`,
  `platform_sessions`, `platform_audit_logs`) hold nothing that belongs to an institute, so they
  have no RLS; grants protect them.
  - `jantrik_app` has **no** grants on them.
  - The owner role (migrations, the CLI) owns them.
- **The API reaches them only through `SECURITY DEFINER` functions** owned by the role
  `jantrik_platform` (NOLOGIN, NOBYPASSRLS; `jantrik_owner` may `SET ROLE` to it but does not
  inherit it).
- **Only the platform module may run those functions.** It connects with its own login role,
  `jantrik_platform_app` (`DATABASE_PLATFORM_URL`, `PlatformPrismaService`); `jantrik_app`, which
  the rest of the API uses, has no EXECUTE on any `platform_*` function. An SQL injection anywhere
  in the institute API therefore cannot reach platform logins, sessions or the audit log.
  - `jantrik_platform_app` is an ordinary runtime role (LOGIN, NOSUPERUSER, NOBYPASSRLS, owns
    nothing). It may run the `platform_*` functions and nothing else beyond what PUBLIC has
    (connect, temporary tables, ordinary non-definer functions): it is not a member of
    `jantrik_app`, has no table, column or sequence grants and can run no other definer function. So even SQL access
    as this role cannot read an institute's students, guardians or attendance; the functions
    return only metadata and counts.
  - Platform actions that change an institute (provisioning, part 2) run through the API's main
    role in their own transaction, in a small service in `src/tenancy/`.
  - `platform-isolation.spec.ts` keeps the code apart as well: it fails if a file in
    `src/platform` opens a tenant or user context, or if a file outside it uses the platform
    login or calls a platform function.
  - At startup the API refuses to run when the two URLs are mixed up (the platform login must be
    able to run `platform_me()`, the main login must not).
  - Tested: `jantrik_app` gets "permission denied" on every platform function; the platform role
    owns nothing, belongs to no role, and can read no table (platform or institute). `schema-safety.test.ts` checks, by owner,
    that only `jantrik_platform_app` may run any function owned by `jantrik_platform`.
  - **Before a session exists (login):**
    - `platform_find_admin_for_login(phone, email)`
    - `platform_complete_login(...)`: consumes the code, enrols, opens the session, audits
    - `platform_audit_login_failure(admin, reason, ip)`
    - `platform_session_admin(token_hash, idle_seconds)`: the guard's lookup and touch
  - **Acting for no admin (the system functions, self-serve step 3,
    [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Shared as built: the system actor
    (3)"):** sign-up, the trial job and the monthly invoice job act for no admin, so their
    functions need no session either. Each is named `platform_system_*`, does one fixed thing, takes
    no price, status or module list (or, so far, anything) from its caller, and writes its audit
    entries as `actor = SYSTEM` with no admin, no ip and its cause in `details.cause`. The API runs
    them through `PlatformSystemService` (`src/platform/platform-system.ts`), each in its own
    transaction on the platform login with no session set, READ COMMITTED and read back (any
    other level is refused before the function runs, MD-31); it logs counts only. Today there are
    sixteen:
    - `platform_system_generate_invoices()`: this month's invoices, as the admin's button (below,
      "Subscriptions and billing"). Two differences: a voided invoice holds an institute off it
      until an admin's button bills that institute again, and it bills self-serve institutes only
      (self-serve step 5a, SS-5a.8: a platform-made one is skipped as `platformMade`; an admin
      bills it with the button). Its cause is `MONTHLY_INVOICES`. The monthly job calls it (below,
      "Self-serve billing").
    - `platform_system_first_invoices()` (self-serve step 5a): every due first invoice of a
      self-serve subscriber, by days. Its cause is `FIRST_INVOICE`. The daily trial job and a
      subscription whose billing has started call it.
    - `platform_system_billing_offer()` (self-serve step 5a): the list an owner chooses from on
      `/billing`; it writes nothing and names no institute.
    - `platform_system_lapse()` (self-serve step 4a): every self-serve trial that has ended gets a
      `TRIAL_LAPSED` exit, read-only from today. Its cause is `TRIAL_LAPSED`. The daily trial job
      calls it (below, "Self-serve trials: the lapse").
    - `platform_system_record_student_days()` (self-serve step 5a-2): today's active students of
      each covered self-serve institute, one sample a day (`tenant_student_days`). Its cause is
      `STUDENT_DAYS`, its audit row `STUDENT_DAYS_RECORD` (only when it wrote). The daily
      student-days job calls it (below, "Self-serve billing").
    - `platform_system_lift()` (self-serve step 5b): every self-serve institute whose lapsed
      trial's first invoice is paid gets its exit cancelled and its access back (`billing_lift`,
      the payment's own lift run again; from self-serve step 5c also an `UNPAID` exit with
      no `ISSUED` invoice left past its grace). Its cause is `INVOICE_PAID` (`INVOICE_VOIDED` for
      an `UNPAID` exit a void closed). The daily trial job calls it
      after the lapse, as a safety net (below, "Paying by bKash").
    - `platform_system_trial_reminders()` (self-serve step 4b): claims the day's trial reminder
      SMS (below, "Self-serve trials: reminders"); it writes no audit row (the claims are the
      record).
    - `platform_system_unpaid_lapse()` (self-serve step 5c): every self-serve ACTIVE institute
      whose invoice is still open on its lapse day gets an `UNPAID` exit, read-only from the next
      day. Its cause is `INVOICE_UNPAID`. The daily trial job calls it after the trial lapse
      (below, "The unpaid grace").
    - `platform_system_invoice_reminders()` (self-serve step 5c): claims the day's invoice SMS
      (the issue, due-day and overdue SMS); no audit row. The daily trial job calls it last.
    - The sign-up's seven (self-serve step 6a, below, "Self-serve sign-up"):
      `platform_system_signup_mode()`, `platform_system_signup_open(...)` (the form's values,
      checked there: never a price, a status or CORE), `platform_system_signup_user`,
      `platform_system_signup_institute`, `platform_system_register_institute(request)` (the
      request's id alone: the trial from the settings, the modules read from the institute; its
      cause is `SELF_SERVE_SIGNUP`), `platform_system_signup_failed` and
      `platform_system_signup_sweep()` (the nightly job's). They write `signup_requests`, a
      platform table no login role reads.

    The others come with the steps that define their rules (SS-3.7):
    `platform_system_record_online_payment` (step 7). **Each new one joins `SYSTEM_PLATFORM` in
    `schema-safety.test.ts`**, with its parameters, and its cause joins `PLATFORM_SYSTEM_CAUSES`
    (`@jantrik/shared`) and the audit page's labels.

  - Every function pins `search_path = pg_catalog, public, pg_temp` and names its tables with
    `public.`: `pg_temp` searched last means a temporary table cannot stand in for a platform
    table (tested). The older definer functions (login, memberships, refresh token, find-or-create
    user, student search) were moved to the same `search_path`, and `schema-safety.test.ts` fails
    if any `SECURITY DEFINER` function lacks it.
  - **Everything else** needs `app_current_platform_admin_id()`. It resolves `app.platform_session`
    to a live, unrevoked session of an active admin, and raises otherwise. So even a wrong context
    gets nothing without a real session token. The functions are:
    - `platform_me()`
    - `platform_end_session()`
    - `platform_audit(...)`
    - `platform_list_audit(before, before_id, limit)`: newest first, keyset paging
    - Institutes (part 2): `platform_institute_options()`, `platform_list_institutes(...)`,
      `platform_get_institute(id)`, `platform_register_institute(...)`,
      `platform_set_institute_status(id, action, reason, ip)`, `platform_set_module(...)`,
      `platform_set_limits(...)`
    - Prices (self-serve step 2b, "Subscriptions and billing" below): `platform_set_plan(...)`
      (the plan, every module's price and the minimum), `platform_set_module_prices(prices, ip)`
      and `platform_set_monthly_minimum(paisa, ip)` (the list), `platform_get_settings()`,
      `platform_set_trial_settings(days, sms_cap, ip)` (a self-serve trial, step 4a)
    - Packages (self-serve step 2c, "Subscriptions and billing" below): `platform_list_packages()`,
      `platform_create_package(...)`, `platform_update_package(..., seen_updated_at, ip)`,
      `platform_move_package(id, direction, ip)`, `platform_set_billing_models(models, ip)`,
      `platform_check_package(id, seen_at)` (holds the package `FOR SHARE` until the request's
      transaction ends)
    - An institute's exit (X2a, [exit.md](exit.md)): `platform_record_exit(...)`,
      `platform_cancel_exit(id, reason, ip)`, `platform_institute_exits(id)`
    - Support (phase 2 item 7b, "Support tickets" below):
      `platform_list_support_tickets(status, category, tenant_id, after_at, after_id, limit)`,
      `platform_support_open_count()`, `platform_get_support_ticket(id)`,
      `platform_reply_support_ticket(id, body, status, seen_updated_at, ip)`,
      `platform_set_support_ticket_status(id, status, seen_updated_at, ip)`,
      `platform_list_trial_requests(status, after_at, after_id, limit)`,
      `platform_close_trial_request(id, note, ip)`,
      `platform_get_support_screenshot(ticket_id, file_id, ip)` (the owner's decision of 20 Dec
      2026: one screenshot of a ticket, audited)
- **What `jantrik_platform` may read** (column grants, so a function body cannot read more):
  - Institute metadata: `tenants`, `institute_types`, `tenant_modules`, `tenant_subscriptions`,
    `tenant_module_prices` (an institute's own module prices, self-serve step 2b),
    `tenant_package_bands` (its copy of its package's bands, step 2c).
  - Owner names and phones: `staff_profiles (name, name_bn, phone)` and
    `memberships (role, status, invited_at, ...)`.
  - For counts only: `students (status, deleted_at)`,
    `sms_logs (status, segments, local_date, created_at, cost_paisa)`,
    `platform_sms_logs (purpose, status, segments, cost_paisa, created_at)`,
    `student_imports (status, created_at)`, `attendance_sessions (updated_at)`,
    `audit_logs (created_at)`.
  - Its own: `platform_settings`, `platform_module_prices` (the list, step 2b),
    `platform_packages` and `platform_package_bands` (the list's packages, step 2c), the billing
    tables (`platform_invoices`, `_lines`, `_payments`).
  - Support (phase 2 item 7b, P2-7b.3): `support_tickets` and `support_ticket_messages` (what the
    institute wrote to Jantrik on purpose: a ticket's subject and messages), and
    `module_trial_requests` (the trial-request inbox).
  - A ticket's screenshots (the owner's decision of 20 Dec 2026): `support_ticket_screenshots`
    (which file is on which message), and of `stored_files` only `id, tenant_id, kind, mime,
bytes`, through one policy (`platform_support_screenshot`): a `SUPPORT_SCREENSHOT` file that a
    `support_ticket_screenshots` row attaches to a ticket. No other stored file of any institute
    (a photo, a logo, a memo, an unattached screenshot) is visible to it, and only
    `platform_get_support_screenshot` reads those bytes, for the ticket it names
    (`support-screenshots-rls.test.ts`).
  - **Never** a student's or guardian's name, phone or address, unless the institute wrote it in a
    ticket; never an SMS text, import rows or attendance records: there is no grant on those
    columns or tables (`platform-institutes.test.ts` pins the list of institute tables it may
    read).
- **What it may write:** `tenant_exits` (insert; the cancel's columns),
  `tenants (status, suspended_from, suspended_at, updated_at)`,
  `tenant_modules`, `tenant_subscriptions`, `tenant_module_prices` (insert and update, no
  delete), `platform_settings`, `platform_module_prices` (insert and update), the billing tables
  (an invoice's status, paid amount and void only), support (a PLATFORM message, and a ticket's
  `status, last_message_at, last_message_by, closed_at, updated_at`), a trial request's
  `status, updated_at` (only to CLOSED), and audit entries (`platform_audit_logs`; `audit_logs`
  without an actor).
- **`schema-safety.test.ts`:**
  - It checks that every `platform_*` function is owned by `jantrik_platform`, and that all but
    the four login functions (`PRE_SESSION_PLATFORM`) and the system functions
    (`SYSTEM_PLATFORM`) call `app_current_platform_admin_id()`.
  - The system functions are exactly `SYSTEM_PLATFORM`: every `platform_system_*` function is on
    it, and each is a definer owned by `jantrik_platform`, pinned, run by `jantrik_platform_app`
    only, never asks for a session, and takes exactly the parameters listed (none for any of them
    today). The billing helper they share with the button
    (`generate_invoices`) runs as its caller, and only `jantrik_platform` may run it. Only
    `platform_generate_invoices`, `platform_system_generate_invoices` and
    `platform_system_first_invoices` call it. Another function whose body calls
    `generate_invoices(` fails the test, and so does any object that
    depends on the helper: a function with a SQL-standard body (`BEGIN ATOMIC`, `RETURN`), a
    policy, a column DEFAULT, a CHECK, a trigger's WHEN or a view (reviews 1 and 2 of #212;
    review of #214, round 2).
  - The same pins for self-serve step 5a's helpers: `set_plan` (the plan SQL) is called only by
    `platform_set_plan` and `billing_apply_subscription`, `billing_offer` only by
    `platform_system_billing_offer` and `billing_apply_subscription`, and
    `billing_apply_subscription` only by `billing_subscribe`. `billing_apply_subscription` and
    4b's `trial_module_platform_audit` are the two `jantrik_platform` functions the auth role may
    run (`AUTH_RUN_PLATFORM_FUNCTIONS`).
  - These are the only definer functions allowed to take an id parameter.

## Institutes (part 2)

- **List** (`GET /platform/institutes`): search by name or link name (wildcards are literal),
  filters for type, status, plan and "trial ended", 25 a page. Name, type, status, plan, trial
  end, owner (name, phone, invitation state), active students, SMS this month. Self-serve step 4a
  adds the marker (`origin`: a "Self-serve" badge; "Trial lapsed" while its open exit is the
  system's) and one filter, `selfServe`: `ALL` (every self-serve institute), `TRIAL` (still in
  trial), `LAPSED` (its open exit is `TRIAL_LAPSED`) and `PAST_DELETE` (lapsed, and past that
  exit's delete date: the purge may run, by its command). The institute page shows the badge too.
- **Detail** (`GET /platform/institutes/:id`): metadata, modules, plan and limits, owners, and
  counts (active students and staff, SMS and segments this month, imports, last activity).
- **Create** (`POST /platform/institutes`), in two steps:
  1. As the API's main role, in the new institute's own context and one transaction
     (`InstituteProvisioning` in `src/tenancy`): `provisionTenant` (TRIAL, the type's template,
     the first academic year), the owner's INVITED OWNER membership and staff profile (the typed
     name; 14 days), and the institute's own audit entry naming the platform admin.
  2. In the platform request's transaction: `platform_register_institute` writes the plan, the
     limits and the platform audit entry. If this step fails, the institute exists without a plan
     and without a platform audit entry; its own audit entry still says who created it. (The route
     allows its platform transaction 60 s, more than provisioning's 30 s, so a slow provisioning
     cannot leave it expired.)
  - The response is built from what was typed, the same whether or not the owner's phone was
    known. A taken link name is 409 `SLUG_TAKEN`; reserved names (`platform`, `api`, `www`, ...)
    are refused.
  - No SMS is sent: the owner sees "<institute> added you as Owner" after signing in with an OTP,
    and accepts as with any staff invitation.
- **Owner invitation:** while the institute has no active owner, the platform can cancel a
  pending invitation (a wrong number), invite someone else, and send an expired or declined one
  again. One pending owner invitation at a time; the platform's owner changes of one institute
  run one after another (an advisory lock). Once an owner has accepted, the institute manages its
  staff itself: invite, resend and cancel are refused (409 `INSTITUTE_HAS_OWNER`).
- **Suspend / reactivate** (a reason is required): access ends or returns on the institute's next
  request (the tenant interceptor checks the status on every request). Reactivation returns to the
  status it had (TRIAL or ACTIVE). Data is kept.
- **An institute leaves** (institute exit X2a, [exit.md](exit.md) → The exit lifecycle): the
  institute page's "Leaving Jantrik" card records an exit on the owner's written notice or at the
  contract's end: the institute's link name typed exactly to confirm, a reason, the day access
  ends (today or later), the last day of the export window (at least 30 days after) and the day
  after which the data may be deleted (on or after it). One open exit per institute. The card
  shows the dates and "read-only since …" once access has ended, and cancels the exit (a reason;
  an institute already read-only returns to its previous status). From `access_ends_on` the
  institute is `ARCHIVED`: only its owners sign in, to read and export; staff and guardians are
  signed out; no SMS or jobs; devices unlinked; online payments off ([exit.md](exit.md) →
  Read-only). Suspend and reactivate do not apply to an `ARCHIVED` institute. Nothing is deleted:
  the purge is X2b's separate command.
- **Modules:** ATTENDANCE, FEES, EXAMS, HIFZ, DONATIONS, BOARDING, LESSON_EVAL, ACCOUNTS, PAYROLL,
  DIARY, ADMISSION_CRM, LIBRARY, TRANSPORT, ASSETS, ADMISSION, NOTICES, DOCUMENTS and
  ONLINE_PAYMENTS on or off (CORE always on). HIFZ (the Hifz
  tracker, madrasa pack 1b, [hifz.md](hifz.md)), DONATIONS (lillah,
  zakat and donation funds, 2a, [donations.md](donations.md)), BOARDING (boarding and food, 2b,
  [boarding.md](boarding.md)), LESSON_EVAL (daily lesson evaluation, build program item 2,
  [lesson-evaluation.md](lesson-evaluation.md)), ACCOUNTS (the books, item 3,
  [accounts.md](accounts.md)), PAYROLL (salaries, item 4, [payroll.md](payroll.md)), DIARY
  (the class diary, item 10b, [diary.md](diary.md)), and the four keys of the owner's decision of
  20 Dec 2026 ([plans/phase2.md](plans/phase2.md) → Module keys): ADMISSION_CRM (the admission
  CRM's leads, phase 2 item 3, [admission.md](admission.md) → Leads), LIBRARY (item 4,
  [library.md](library.md)), TRANSPORT (item 5, [transport.md](transport.md)) and ASSETS (the
  asset register, item 6, [assets.md](assets.md)), and the four of self-serve step 2a
  ([plans/self-serve-saas.md](plans/self-serve-saas.md) → SS-2a): ADMISSION
  ([admission.md](admission.md)), NOTICES (notices and SMS broadcasts, [notices.md](notices.md)),
  DOCUMENTS ([documents.md](documents.md)) and ONLINE_PAYMENTS ([payments.md](payments.md)). Every
  module has a price since self-serve step 2b (SS-2b.7; until then all but CORE, ATTENDANCE, FEES
  and EXAMS were free: decisions MP-14, MD-2, MB-2, DL-1, AC-2, PB-1, HW-1, P2-MK.2, SS-2a.7);
  each starts at ৳0, and "Subscriptions and billing" below says how it is billed.
  Two need another (`MODULE_NEEDS`, SS-2a.5, SS-2a.6): ONLINE_PAYMENTS needs FEES, and
  ADMISSION_CRM needs ADMISSION. Their routes and pages require both; the institute page says
  "Needs …" next to the switch, and warns while one is on without the other (allowed; it does
  nothing and is not billed until the other is on, SS-2b.10). The new-institute form starts with
  ATTENDANCE, ADMISSION, NOTICES and DOCUMENTS ticked (`PLATFORM_NEW_INSTITUTE_MODULES`, SS-2a.3); ticking FEES ticks
  ONLINE_PAYMENTS too (`tickNewInstituteModule`), as FEES included online payments before 2a. An institute made before them has no row for them;
  switching one on creates it (`platform_set_module` upserts). The modules cache is
  versioned like the roles cache and bumped after commit, so a request that raced the change
  cannot cache the old modules again. LESSON_EVAL became switchable in the Tier C follow-up to
  item 2 (`20261206210200_platform_module_lesson_eval`, DL-1); ACCOUNTS with item 3
  (`20261206220200_platform_module_accounts`, stacked on it, AC-2); PAYROLL with item 4
  (`20261207100200_platform_module_payroll`, stacked on 3b); DIARY with item 10b
  (`20261207900200_platform_module_diary`, stacked last on the chain); ADMISSION_CRM, LIBRARY,
  TRANSPORT and ASSETS together (`20261220124930_platform_module_keys_phase2`, Tier C); ADMISSION,
  NOTICES, DOCUMENTS and ONLINE_PAYMENTS together (`20261228053631_platform_module_keys_self_serve`,
  the latest definition, Tier C). Every institute that exists when they arrive, a DELETED one excepted, gets
  the four on (the owner's answer of 22 Dec 2026: `20261222064700_module_keys_on_for_existing`,
  audited as a CLI action, "via migration", in both logs; a row already there is kept); a new one
  has them off unless ticked when it is created; the demo institutes have them on. The same for
  self-serve step 2a's four (`20261228053641_module_keys_self_serve_on_for_existing`, SS-2a.2):
  an institute that existed notices nothing. An
  institute cannot change its own status or modules, even through a bug: `jantrik_app` has no
  UPDATE or DELETE on `tenants` and `tenant_modules`, provisioning writes a row for every module
  (off unless chosen), and a restrictive policy lets `jantrik_app` insert module rows only while
  its institute has none (the provisioning insert).
- **Limits** (`tenant_subscriptions`; the institute reads its own row):
  - **Student limit:** admissions and import rows are refused with 422 `STUDENT_LIMIT` once
    active students reach it, under a per-institute advisory lock.
  - **SMS ceiling:** the effective daily cap is the lower of the institute's own (or 2 × active
    students) and the ceiling. A self-serve institute without a ceiling (no row yet, or an empty
    one) sends none; only a platform-made institute may go without one (self-serve 6a; default,
    owner to confirm). The attendance settings page says so. "Send held SMS" may go past
    the institute's own cap, never past the ceiling: only what still fits is released (oldest
    first), the rest stay held, and the dashboard says why.
- Institutes created before part 2 have no `tenant_subscriptions` row: no plan, no limits.

## Subscriptions and billing (part 3)

- **Plan** (`PUT /platform/institutes/:id/plan`; `POST /platform/institutes` takes the same):
  name, pricing (per active student per month, or a flat monthly price), cycle (monthly or yearly
  with an optional discount), days to pay (default 10), trial end, and the first month invoiced.
  Audited on both sides. Changes apply to invoices issued afterwards. A platform-made
  institute's billing starts on the 1st of a month (422 `BAD_BILLING_START` otherwise, the
  database's check since self-serve step 5a); a self-serve subscriber's may start on any day (its
  first invoice by days) and the form keeps it as it is, shown as its date. The plan SQL is one
  invoker helper, `set_plan`, shared with the owner's subscription (SS-5a.2).
  - **Prices as rows** (self-serve step 2b, [plans/self-serve-saas.md](plans/self-serve-saas.md)
    → 4a as built): `modulePrices` has a price for every module, CORE first (`PRICED_MODULES`),
    whole paisa from ৳0 to ৳10,00,000. They are the institute's
    `tenant_module_prices` rows (one per module, written by the plan and never by the
    institute, SS-2b.3); the audit's before and after show them as `module_prices`.
    `minimumPaisa` is the monthly minimum (`tenant_subscriptions.minimum_paisa`, ৳0: none). Both
    are required, for a flat plan too (it bills neither, and keeps them for a switch back), and
    any other field is refused: a tab on the build before step 2b sends `corePaisa`… and gets 400.
  - **The list** (`/platform/settings`): a list price for every module
    (`PUT /platform/settings/module-prices {prices}`, only the ones that change, audited as
    `SETTINGS_MODULE_PRICES` with each module's old and new price; who changed each one and when
    is shown next to it) and the monthly minimum
    (`PUT /platform/settings/monthly-minimum {monthlyMinimumPaisa}`, audited as
    `SETTINGS_MONTHLY_MINIMUM`). Every one starts at ৳0: no price is written in code; the
    platform admin sets them. The plan form's "Use the list prices"
    copies the list and the minimum into the form; nothing else reads the list, so changing it
    never changes an institute's plan or invoice (SS-2b.1, SS-2b.2).
  - The four price columns of `tenant_subscriptions` from before step 2b (`core_paisa`,
    `attendance_paisa`, `fees_paisa`, `exams_paisa`) were copied into the institute's rows
    (`20261228102400_module_prices_copy_existing`) and are neither read nor written any more;
    they are dropped in a later release.
  - **Packages** (self-serve step 2c, [plans/self-serve-saas.md](plans/self-serve-saas.md) →
    "4a as built: packages (2c)"): `/platform/packages` lists Jantrik's packages (names in Bangla
    and English, the modules included, never CORE, and bands of active students with a monthly
    price each). `GET/POST /platform/packages`, `PUT /platform/packages/:id` (every field and the
    `updatedAt` the form showed: changed meanwhile, 409 STALE) and
    `POST /platform/packages/:id/move {direction: UP|DOWN}`, audited as `PACKAGE_CREATE`,
    `PACKAGE_UPDATE` (before and after) and `PACKAGE_ORDER`. Bands: 1 to 20, the upper counts
    strictly rising, exactly one open top band and it is last, whole paisa from ৳0 to ৳10,00,000
    (the database refuses anything else as 422 BAD_PACKAGE). A package is never deleted: off sale
    hides it from the plan form. The list starts empty: no package or price is written in code,
    and the demo seed adds none.
  - **A plan on a package** (`pricing: PACKAGE`, `packageId`, `packageListUpdatedAt`): the plan
    form's "Package" choice lists the packages on sale and the institute's own. On save the
    database copies the package from the list (never from the request): its names and modules
    onto `tenant_subscriptions`, its bands into `tenant_package_bands`. A package other than the
    institute's must be on sale and as the form showed it (`packageListUpdatedAt`, else 409
    STALE). The institute's own is kept as copied unless "Use the list package" sends the list's
    time, which copies it again (off sale or not). A list change never reaches an institute.
    `POST /platform/institutes` checks the package the same way (`platform_check_package`)
    before it makes the institute, so a refused package leaves no institute behind. The check
    holds the package's row (`FOR SHARE`) in the request's platform transaction, which stays open
    while the institute is provisioned (in its own transaction, which commits) until its plan is
    registered, 60 s at most. An edit or move of that package waits meanwhile (5 s at most, then
    409 BUSY: try again), so the plan cannot be refused for its package once the institute
    exists; other admins' plan saves on the package do not wait. Not covered: a request that fails after provisioning for another reason
    (the 60 s limit, a lost connection) still leaves the institute in trial without a plan, its
    owner invited, as before packages: set its plan on its page (the form again gets
    `SLUG_TAKEN`).
    Module prices and the minimum stay stored for a switch back; another pricing keeps the copy.
    Setting a package switches no module on or off: the institute page and the plan form warn
    while a module the package includes is off.
  - **Billing models** (`PUT /platform/settings/billing-models {billingModels}`: MODULES,
    PACKAGES or BOTH, BOTH to start; audited as `SETTINGS_BILLING_MODELS`): which ways an owner
    may choose on the self-serve billing page (`/billing`, self-serve step 5a, which reads it).
- **Activate** (`POST /platform/institutes/:id/activate`, a reason required): TRIAL → ACTIVE. The
  first month invoiced becomes the next month unless the plan already has one (an institute
  without a plan row gets none: set the plan, with its first month, afterwards). Institutes still in
  trial are never invoiced (decision 6: a trial past its end date stays in trial, with a warning).
- **Invoices for a month** (`POST /platform/invoices/generate {month, issuedOn?}`, at most next
  month): one call for all institutes, idempotent. An institute gets one when it is ACTIVE, has a
  plan, its billing has started, and no live invoice overlaps the new invoice's range (one month,
  or 12 on a yearly plan): those months are invoiced already. So a yearly invoice can start in any
  month not covered yet (a skipped month, e.g. no students yet, only moves the year), and changing
  the cycle or the first month never bills a month twice. Skipped otherwise, and counted by reason
  (trial, suspended or archived, no plan, not started, already invoiced, nothing to pay, amount too
  large, a package plan without bands, and for the system run only an institute a void holds).
  One mispriced institute does not stop the others. An institute that may be invoiced is locked
  and re-read while it is checked and invoiced, which is right only at READ COMMITTED: the run
  refuses any other level (`PLATFORM_READ_COMMITTED`, a logged 500; the API's transactions are
  READ COMMITTED).
  - **Amounts** (integer paisa): per student = active students now × the institute's price of
    each module that is on (CORE always), one MODULE line per module whose price is above ৳0, in
    the modules' order (CORE first); if those come to less than the institute's monthly minimum,
    a MINIMUM line adds the difference (with no active students too: SS-2b.6). A module on while
    the module it needs is off (`MODULE_NEEDS`: Online payments needs Fees, Admission enquiries
    needs Admission) does nothing and is not billed, and does not count towards the minimum (the
    owner, 28 Dec 2026, SS-2b.10; `module_needs()` in the database). The institute page, the plan
    form and the institute's `/plan` page warn: "<module> is on but needs <required module>; it is
    not billed and does not work until <required module> is on." Flat = the flat
    price, no minimum. Package (step 2c, SS-2c.6) = one PACKAGE line: the band the active students
    counted at issue fall in (up to and including its upper count; above the rest, the open band),
    with the package's name and the band; plus a MODULE line per module that is on, not in the
    package and priced above ৳0, skipping one whose required module is off (a required module in
    the package counts as on only if it is on). No minimum. A ৳0 band's line is written, and a
    total of 0 issues nothing (free). A module inside the package whose required module is off is
    paid for by the package: its warning says only "<module> needs <required module>; it does not
    work until <required module> is on." Yearly = 12 × that, minus the discount (a DISCOUNT line,
    last). A total of 0 issues nothing. Invoices issued before step 2b keep their CORE, ATTENDANCE, FEES and EXAMS
    lines; an institute that existed before it gets the same amounts on its next invoice, as
    MODULE lines (its prices were copied, SS-2b.4).
  - **Issue date:** today in the institute's timezone, or a date the admin picks (not in the
    future, at most about a year back) for invoices issued late. Due = issue date + days to pay.
  - **The system run** (self-serve step 3, SS-3.3): `platform_system_generate_invoices()` is the
    same billing with no admin: this month in Asia/Dhaka, issued today (no date given, as the
    button without one), audited as `actor = SYSTEM` with cause `MONTHLY_INVOICES`; the
    institute's own entry says `via: system` instead of the admin's id. Both share one SQL
    (`generate_invoices`, an invoker helper), so they bill alike and are idempotent with each
    other: whichever runs first issues the month, the other finds it invoiced. One difference
    (reviews 1 to 3 of #212): a VOID invoice holds the system run off its institute, for the
    periods it covered, until an admin bills that institute again.
    - The hold ends once a live invoice issued by an admin (the button, for any month) after the
      void's `voided_at` exists. An invoice the system run issued never ends it. Say an admin
      issues next month's invoice early with the button this month, then voids it, and a system
      run later this month (a catch-up run, or for an institute that became due mid-month)
      issues this month's invoice. Next month's run still skips the institute. Who issued an
      invoice is read from its own `INVOICE_ISSUE` audit row, the one written with it (with its
      `created_at`), so an ADMIN row written later through `platform_audit` does not count.
    - The hold applies when the void overlaps the new invoice's range (as for "already
      invoiced"), so a voided year holds every month of it, also after a move to monthly.
    - A held institute is skipped as `voided`, and the ids of those institutes are recorded in
      the details of the run's `INVOICES_GENERATE` audit entry (`details.voidedTenants`). The
      billing page lists the latest monthly run's by name, each a link to its page
      (`GET /platform/invoices/void-held`, `platform_void_held()`, self-serve step 5a, SS-5a.9).
    - So a retry, a catch-up run or a later caller cannot undo a waiver, and voiding then pressing
      the button once puts the institute back on the system run.

    The monthly job (the 1st at 06:00 Dhaka, self-serve step 5a) calls it; the button keeps
    working. Since 5a a system run bills self-serve institutes only (`platformMade`).

    Since 5a a self-serve institute is charged by days (SS-5a.14, the owner's decision of 29 Dec
    2026): every run (the button too) bills the setting in force, and a dearer setting held
    between invoices adds a `CATCH_UP` line by days on the next invoice (`catchUp` on the line:
    its days, the dearer setting's pricing and package). The database keeps each setting
    (`tenant_billing_settings`) and a ledger of each monthly period settled
    (`tenant_billing_periods`): its paid setting and count, set once; a ৳0 month is final; a
    voided month billed again by the button keeps them; a year never covers a ledger month and
    carries the ended months' catch-up. A platform-made institute has neither, so it is billed as
    before.

  - **A first invoice** (self-serve step 5a, SS-5a.6): a self-serve subscriber's billing may start
    on any day; its first invoice covers that day to the month's end (`period_start` the billing
    start, `period_end` the month's last day), each line × days ÷ the month's days, rounded half
    up, the total their sum. The platform's invoice list files it under its month. A yearly plan
    starting after the 1st gets its part month by days at the monthly rate, with no yearly
    discount (the owner, 29 Dec 2026), and the month's run bills its years from the next 1st.
    Voiding a lapsed trial's first invoice lets its owner choose again, and that choice issues
    it anew; the daily sweep alone never re-issues a voided one.
- **Payments** (`POST /platform/invoices/:id/payments`): cash, bKash or bank, with a reference
  (optional, but for a self-serve institute's bKash payment: below) and the date paid (not in the
  future). Never more than is left; the invoice is PAID once payments reach its total. Recorded by
  the signed-in admin, append-only. Since self-serve step 5b the SQL is `billing_record_payment`,
  shared with an approved bKash claim. For a self-serve institute only, a bKash payment's reference
  must be its TrxID alone (8 to 12 letters and digits, trimmed, any case, stored upper-cased; else
  422 `BKASH_REFERENCE_SHAPE`, "Enter the bKash TrxID alone: 8 to 12 letters and digits"), and is
  refused when another institute's bKash payment, or one on the same invoice, holds it (409
  `BKASH_REFERENCE_USED`); another invoice of the same institute may (one Send Money over two
  invoices). A stored reference holds a TrxID by its letters and digits (an older one may hold
  spaces or dashes) or as a whole word in it (`TrxID: ABC1234567`). A platform-made institute's form
  is as before (any reference or none). An invoice that becomes PAID lifts a lapsed trial (below,
  "Paying by bKash").
- **Void** (`POST /platform/invoices/:id/void`, a reason required): only an unpaid invoice with
  no payments. The period can then be invoiced again by the admin's button. The system run
  leaves the institute alone for the periods the void covered until an admin bills that
  institute again: one button run, for any month, after the void (`voided`, SS-3.3).
- **Overdue** = ISSUED and past its due date (computed). The institute list can filter on it and
  shows the amount; the detail and the billing page show it. No automatic suspension.
- **The owner's notice:** `GET /me/billing-notice` (institute API, OWNER only) reads the
  institute's own invoices under RLS; the dashboard shows "Jantrik's invoice of ৳… was due on …"
  until it is paid. Since self-serve step 5c a self-serve institute's due day is the one its grace
  counts from (a back-dated invoice's, the day it was written + its days to pay; below, "The
  unpaid grace"); a platform-made one's stays the printed date.
- **Tables** (tenant tables; the institute may read its own; only the platform functions write;
  no DELETE): `platform_invoices`, `platform_invoice_lines`, `platform_payments`.

## Usage and cost (part 4)

- **The SMS rate** is one platform setting (`platform_settings`, a single global row): what one SMS
  segment costs Jantrik, ৳0.30 to start, changed on `/platform/settings` (`PUT /platform/settings`,
  ৳0 to ৳100, audited as `SETTINGS_SMS_COST`). The API may read only the rate.
- **Costs are stored when an SMS is sent:** `sms_logs.cost_paisa` (an institute's SMS, set when it
  is marked SENT) and `platform_sms_logs.cost_paisa` (login codes and, from self-serve step 4b,
  trial reminders, and from step 5c the invoice SMS; SENT rows) = segments × the rate
  then. Changing the rate never changes past costs. Held, cancelled and failed SMS cost nothing.
  SMS sent before part 4 have no cost (nothing to backfill: no real institute has sent any yet).
- **`/platform/usage`** (`GET /platform/usage?month=YYYY-MM`): for a month, institutes' SMS and
  Jantrik's own (login codes, trial reminders and invoice SMS, every purpose summed; count,
  segments, cost),
  the total, and every institute by cost (SMS sent, segments,
  cost, imports that month). Institute and student counts, and last activity, are as of now (the
  page says so). Months are the institute's local date for its SMS and Dhaka time for login codes.
- **The institute page** shows the month's SMS cost next to the SMS count.
- `jantrik_platform` reads `cost_paisa`, never a phone number or an SMS text (column grants).

## New owner onboarding (part 5)

- **Which institutes:** only those the platform creates (decision 8). `InstituteProvisioning.create`
  writes the institute's `onboarding_progress` row in the same transaction as the institute and
  the owner invitation. Demo institutes and those made before part 5 have none, so they never see
  the wizard and their "Getting started" card has no "Continue setup".
  (The card itself now also hides once every step is done when the institute has no attendance
  module; before, it never did.)
- **The table** (tenant table: RLS, `jantrik_app` may SELECT, INSERT and UPDATE its own row, no
  DELETE): `steps` maps `year`, `classes`, `shifts`, `teachers`, `students`, `attendance` to
  `done` or `skipped` (a CHECK allows nothing else), and `completed_at`.
- **API** (OWNER and ADMIN, CORE module):
  - `GET /onboarding`: `wizard: false` without a row; otherwise the steps that apply (attendance
    only with that module on), their answers, the next open step and `completedAt`.
  - `PUT /onboarding/steps/:step {state}`: done or skipped; the latest answer wins. One SQL
    statement merges it, so two tabs saving different steps both keep their answer. 422
    `ONBOARDING_STEP_UNAVAILABLE` for attendance without that module, 409 `ONBOARDING_FINISHED`
    once finished, 404 without a wizard.
  - In the web, answering the last open step (done or skipped) finishes the wizard; its buttons say
    "Finish setup" and "Skip and finish". Any other answer moves on to the next open step.
  - `POST /onboarding/finish`: the steps not answered become skipped; audited
    (`onboarding_progress`, UPDATE); finishing twice changes nothing.
- **What a step creates** (the year's dates, sections, shifts, invitations, attendance settings)
  goes through the existing endpoints, with their own checks and audit entries. The wizard only
  records the answers.
- **Web:** `/setup/welcome?step=…`.
  - The owner lands there after accepting an OWNER invitation in the institute picker. Without an
    open wizard the page goes on to the dashboard.
  - The steps reuse the setup dialogs (`components/setup/year-dialog.tsx`, `section-dialog.tsx`,
    `shift-dialog.tsx`) and the add-staff dialog (`components/staff/staff-kit.tsx`).
  - Step 5 opens the import page with `?from=setup`, which keeps a "Back to setup" link through
    the import's own steps. Step 6 saves the attendance mode and the absent SMS switch when they
    changed (the other settings as they are).
  - "Continue later" goes to the dashboard. Its "Getting started" card (`useSetupChecklist` in
    `lib/setup-checklist.ts`) shows "Continue setup", which opens the next open step, until the
    wizard is finished.

## Self-serve: the setup checklist, trial banner and locked modules (phase 2 item 1)

Plan and decisions: [plans/phase2.md](plans/phase2.md), item 1 (P2-1.1 to P2-1.7). Tier B: no
platform code, no money, no SMS. Tables: [database.md](database.md) → Self-serve UX.

- **The setup checklist** (`GET /setup/checklist`, OWNER and ADMIN, CORE module;
  `apps/api/src/setup/checklist.ts`): worked out on every read, one existence query per step under
  RLS. Profile (a phone and an address), the current year, a section in it, an active subject,
  staff besides the owners (ADMIN, TEACHER, ACCOUNTANT or STAFF, active or invited), a student;
  with ATTENDANCE a register and the absent SMS switch; with FEES a fee head; with EXAMS an exam.
  The answer has the steps, `done` and `total`, `nextStep`, `hidden`, and the wizard's next step
  while the wizard is open. The steps and their order: `setupChecklistStepsFor` in
  `packages/shared/src/self-serve.ts`.
- **Hiding** (`PUT /setup/checklist {hidden}`, OWNER): one row per institute in
  `setup_checklist_states`; audited (`setup_checklist`) only when it changes. The card also goes
  once every step is done and the wizard is finished. `/plan` shows it again.
- **Web:** the dashboard's "Getting started" card (`components/dashboard/getting-started.tsx`,
  `useSetupChecklist` in `lib/setup-checklist.ts`): "x of n done", the next step's link
  (`CHECKLIST_HREF`), "Continue setup" while the wizard is open, and Hide for an owner.
- **The trial banner** (`GET /plan/trial`, OWNER and ADMIN): `selfServe` (`tenants.origin`,
  self-serve step 4b) and `trial`, null unless `tenants.status` is TRIAL and
  `tenant_subscriptions.trial_ends_on` is set; otherwise `endsOn` and `daysLeft` in the
  institute's time zone (0 is the last day; negative after it, since a platform-made trial past
  its end stays a trial, decision 6). It reads with the SELECT grants and RLS that exist. Web:
  `components/trial-banner.tsx` on the dashboard (a warning in the last 7 days) and on `/plan`; no
  price, no pay button. A self-serve institute's shows to its owners only and links "Choose your
  plan" to `/plan` ("Self-serve trials: reminders and switching modules" below).
- **Requesting a trial of a module** (`GET /plan/module-requests`, OWNER and ADMIN;
  `POST /plan/module-requests {module}`, OWNER): one OPEN row per module and off-period in
  `module_trial_requests`. 409 `MODULE_ALREADY_ON`; 409 `TRIAL_ALREADY_REQUESTED` (with
  `requestedAt`, except when two requests race: the one that loses gets none); 400 for CORE or an unknown key. Audited (`module_trial_request`, CREATE). It only
  records the request: the institute's modules do not change, and the institute cannot edit or
  withdraw it. A request counts only while its module is off and has not been switched since it
  was made (`module_off_since` equals the module row's `updated_at`; P2-1.7). After a trial on and
  off the owner may ask again, and a race between two requests also answers
  `TRIAL_ALREADY_REQUESTED`. Jantrik reads and closes requests in the platform's inbox
  (`/platform/trial-requests`, phase 2 item 7b: "Support tickets" below).
  `requestedAt`, except when two requests race: the one that loses gets none); 400 for CORE or
  an unknown key. Audited (`module_trial_request`,
  CREATE). It only records the request: the institute's modules do not change, and the
  institute cannot edit or withdraw it. A request counts only while its module is off and has not
  been switched since it was made (`module_off_since` equals the module row's `updated_at`;
  P2-1.7). After a trial on and off the owner may ask again, and a race between two requests also
  answers `TRIAL_ALREADY_REQUESTED`. The platform's inbox is not built (Tier C, queue item 7b).
  Until then Jantrik reads the table, and nothing sets a request CLOSED.
- **The locked-module page** (`components/plan/locked-module.tsx`): `PageGate`
  (`components/page-gate.tsx`) shows it in place of "Not available" when the page's module is off
  but the role could open the page (`lockedModule` in `lib/navigation.ts`): the module's name and
  what it does, "Not in your plan", the owner's request button (others: "ask the owner") and a
  link to `/plan`. A `ContextGate` shows it only when given `locked`; the sub-pages that use their
  own `ContextGate` still say "Not available". `ManagerPageGate` (`managerGate` in
  `lib/navigation.ts`) gates an OWNER/ADMIN page under an item more roles open (the admission
  CRM's new, report and sources pages, and `?lead=` on the walk-in form): the item's module and a
  manager; a manager without the module gets the locked-module page. The sidebar lists no locked
  module; one "Plan and modules" entry does. This page and `/plan` name a module as its sidebar
  item does, except the CRM: its item is the follow-ups, so they use the platform's name for the
  module, "Admission enquiries (CRM)" (`OWN_NAME` and `modules.name.*` in `lib/plan.ts`).
- **`/plan`** ("Plan and modules", OWNER and ADMIN, CORE): the trial, every module (on, or not in
  the plan with the request button), and the owner's "Show on the dashboard" switch for the
  checklist. A self-serve institute has switches in its trial instead, and no request button
  (below).

## Self-serve trials: the lapse (self-serve step 4a)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 3 as built: the
trial lapse (4a)" (SS-4a.1 to SS-4a.9). Tier C. Reminders and `trial_set_module` are 4b (the
next section); sign-up is step 6; subscribing, paying and lifting are step 5.

- **The marker** (`tenants.origin`: `PLATFORM`, the default, or `SELF_SERVE`; SS-4a.1): only a
  self-serve institute's trial lapses. No role may update the column, and the app's role inserts
  only `PLATFORM` institutes (a restrictive policy, `app_insert_platform_origin`) but for one: the
  institute a sign-up request planned, which its step 3 inserts `SELF_SERVE` (self-serve step 6a:
  the context's institute with the planned link name; nothing ever flips an origin). The list and the institute page show it
  ("Institutes" above).
- **The trial settings** (`PUT /platform/settings/trial {trialDays, trialSmsDailyCap}`, on
  `/platform/settings`; SS-4a.2): a self-serve trial's length, 7 to 60 days (15 to start), and its
  SMS a day, 0 to 100 (30 to start), saved together by `platform_set_trial_settings` and audited
  as `SETTINGS_TRIAL`. Table CHECKs hold the same ranges. The sign-up's registration reads them
  (self-serve step 6a).
- **The daily trial job** (`src/platform/platform-trials.ts`, queue `platform-trials`, 09:00
  Asia/Dhaka, three attempts a minute and then two apart; SS-4a.5): `PlatformTrialsService.run`
  calls `platform_system_lapse()` through `PlatformSystemService` (no session, READ COMMITTED),
  then sends every institute with an open `TRIAL_LAPSED` exit not yet read-only (the function's
  `pending`: those it lapsed now and any an earlier run left) the way an admin's exit goes
  ([exit.md](exit.md) → Read-only): listed for the 00:05 sweep and moved to read-only at once
  (`InstituteExitService.archiveIfDue`), each step tried on its own. A listing or move that
  fails fails the job once every institute has been tried, so BullMQ's retry makes it a minute
  later; a move that never runs because the worker stopped after the lapse committed is made
  when BullMQ runs the stalled job again. Failing those, the next run makes it, and before that
  the sweep (once listed) or the next sign-in, refresh or switch of a member, as for an admin's
  exit. Step 4b's reminders run in this job after the moves (next section). The job's own log
  line carries counts only (lapsed, re-driven, read-only, reminded, SMS queued, failures); the
  shared move logs the institute's id, as it does for an admin's exit.
- **`platform_system_lapse()`** (SS-4a.4): an institute lapses when it is self-serve, in TRIAL,
  its trial ended before today in its own time zone, and it has no open exit. A quick look finds
  them; each is then locked (`FOR NO KEY UPDATE`) and read again in a separate statement, so a
  plan save or exit that commits meanwhile is seen. Each gets a `TRIAL_LAPSED` exit with no
  admin: access ends on the run's day, which is the day after the trial's end, or later after a
  missed run (never in the past); export until 30 days after, delete after the same day, the
  reason "The free trial ended on <date>.". It writes a SYSTEM `INSTITUTE_EXIT_RECORDED` entry
  (cause `TRIAL_LAPSED`) and the institute's own entry. It returns the institutes it lapsed
  (`lapsed`) and every open `TRIAL_LAPSED` exit not yet read-only, those among them (`pending`,
  read as the move decides: not cancelled or purged, `archived_at` not set, the institute in
  TRIAL, ACTIVE or SUSPENDED, its access ended), each with its access day. A second run lapses
  nothing new. A platform-made institute past its trial end stays in trial, as before
  (decision 6).
- **On the platform:** the exit card says "Recorded by the system" with the kind ("Trial
  lapsed"); its history does too. Cancelling a lapsed trial's exit works as for any exit, but the
  next run lapses it again while `trial_ends_on` is past, so the cancel dialog says to move the
  trial end on the plan first (SS-4a.6). Paying the first invoice lifts it (step 5b: below,
  "Paying by bKash").
- **For the owner:** the read-only strip and the dashboard's notice say the free trial ended
  (`/me/context` gives `readOnlyKind`, `/me/exit-notice` the exit's `kind`). Everything else is
  read-only as for any exit: the owner reads and exports, staff and guardians are signed out.
  The one exception (self-serve step 5a): the owner chooses a plan on `/billing` (below).

## Self-serve trials: reminders and switching modules (self-serve step 4b)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 3 as built:
reminders and switching modules (4b)" (SS-4b.1 to SS-4b.12). Tier C. Tables and functions:
[database.md](database.md) → "Trial reminders and switching modules (self-serve step 4b)". Only
self-serve institutes (`tenants.origin = SELF_SERVE`): platform-created ones keep their banner
and "Request a trial".

- **The reminder SMS** (SS-4b.1 to SS-4b.4): the daily trial job, after the lapse and the moves,
  calls `platform_system_trial_reminders()` through `PlatformSystemService.trialReminders()`
  (its own transaction, no session). It claims the day's reminders (7, 3, 1 and 0 days before
  the trial's end by the institute's own today, a self-serve TRIAL with no open exit) and returns
  only those it claimed now. A second run, a retry or a stalled job's re-run the same day gets
  none; a moved trial end is a new claim. Then one platform SMS per ACTIVE owner's staff-profile
  phone (`SmsService.send(phone, text, 'TRIAL_REMINDER')`: one attempt, logged in
  `platform_sms_logs` with purpose `TRIAL_REMINDER`). Jantrik's own: not in the institute's
  `sms_logs` and not on its `sms_daily_cap`. No catch-up for a missed day (SS-4b.1, owner to
  confirm); a claimed SMS that fails is not sent again that day (SS-4b.3, owner to confirm).
- **The text** (`trialReminderSmsText` in `packages/shared/src/self-serve.ts`): bn or en by the
  institute's `default_locale`; the count in Bangla digits in bn; the institute's name only if it
  adds no segment; the link `WEB_PUBLIC_URL` + `/billing` (since self-serve step 5a) when that
  line is set. en fits one segment, bn with a link two.
- **Failures** (SS-4b.4): a failed lapse, a failed claim and each SMS that cannot be queued count
  one failure each; none stops the rest, and any fails the job after the run, so BullMQ retries
  it (the claims make the retry safe).
- **The owners' card** (SS-4b.5): the trial banner on the dashboard, for a self-serve institute
  shown to its owners only: "Free trial: N days left" with "Choose your plan" (to `/billing`
  since self-serve step 5a).
- **Switching modules** (`PUT /plan/modules {module, enabled}`, OWNER; SS-4b.6 to SS-4b.10,
  SS-4b.12): one module (a known key, never CORE) and its new state (400 otherwise); answers
  `{module, enabled, changed}`. One module per call, so two owners, or an owner and a platform
  admin's switch on the institute page, never undo each other's switch of another module.
  `trial_set_module` checks the person and the trial, writes only a real switch and audits it on
  both sides. The platform's row (actor System, cause "Owner's trial switch", `TRIAL_MODULES`)
  is written by `trial_module_platform_audit`, the one `jantrik_platform` function the auth role
  may run, from the signed context; the auth role has no right on `platform_audit_logs`. After a
  commit that switched it, the institute's modules cache is dropped, so a module switched off is
  refused at once. 403 for staff and `TRIAL_NOT_OWNER`; 409 `TRIAL_MODULES_CLOSED` for a
  platform-made institute, once the trial has ended, or while an exit is open (SS-4b.12, owner
  to confirm); 403 `INSTITUTE_READ_ONLY` first for a read-only one. A module on without the
  module it needs is allowed, with `/plan`'s warning (SS-4b.7).
- **On `/plan`** (SS-4b.9): while a self-serve trial runs (not read-only), the owner sees a switch
  per module (CORE shown on and locked; `components/plan/module-switch.tsx`, loaded only then).
  Switching one on saves at once; switching one off asks first and says its data stays. Each
  saves only its own module, and the page then reads the institute's modules again. A switch's
  accessible name is the module's name alone. An admin
  sees each module on or off and "Only the owner can switch modules". After the trial a
  self-serve institute shows the states and no request button.

## Self-serve billing: subscribing and the monthly invoices (self-serve step 5a)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 4 as built:
subscribing and the monthly invoices (5a)" (SS-5a.1 to SS-5a.14). Tier C. Functions:
[database.md](database.md) → "Subscribing and the first invoice (self-serve step 5a)". Only
self-serve institutes (`tenants.origin = SELF_SERVE`). No price in code. Paying is step 5b (the
next section).

- **`GET /billing`** (OWNER, CORE; `apps/api/src/billing`): whether self-serve, the state
  (`trial`, `lapsed`, `waiting` for its first invoice's payment, `active`, `custom` (a platform
  admin's FLAT or yearly plan) or `closed`), the trial end and billing start, the active students
  the next invoice would bill (self-serve step 5a-2: below), the modules on, the institute's own plan and prices, the offer (the list's module prices,
  minimum, packages on sale with their bands and `billing_models`, read on the platform login
  through `PlatformSystemService.billingOffer()`), the institute's version and the offer's, the
  next invoice's date and the last 12 invoices. The institute's own day is the database's.
- **`PUT /billing/subscription {packageId, modules, version, offerVersion}`** (OWNER): a package
  on sale or the institute's own (or `null`: build your own) and every module to be on besides
  CORE. `billing_subscribe` decides everything (the person, the state, both versions, the
  choice) and writes the plan through `set_plan`, the modules and the status, audited on both
  sides with cause `BILLING_SUBSCRIBE`. A trial becomes ACTIVE at once and is billed from the day
  after its trial; a lapsed trial (read-only) is billed from today, stays read-only until that
  first invoice is paid (5b) and cannot choose again meanwhile; an ACTIVE subscriber's change
  keeps its own prices and its billing start. Answers 403 for staff and `BILLING_NOT_OWNER`, 409
  `BILLING_CHANGED` (either version moved, or, since step 5c, the 09:00 trial lapse committed
  after the choice's transaction began: the page reloads and the owner, now lapsed, chooses
  again; the owner, 31 Dec 2026) and `BILLING_CLOSED`, 400 for a bad
  choice. A first invoice due at once (a lapsed trial, a trial past its end) is issued by the
  database in the same transaction, as the daily sweep issues it, and the answer says so
  (`firstInvoiceIssued`); a lapsed trial is billed only for its owner's own choice, never for a
  plan a platform admin set on it. After the commit the modules cache drops when a module was
  switched.
- **Charged by days** (SS-5a.14, the owner's decisions of 29 Dec 2026): each setting is billed
  for the days it was in effect; a dearer one held between invoices (a module switched on, a
  dearer package, a module kept beside a package) adds a pro-rated line on the next invoice, at
  the period's own student count (the one its invoice counted). Nothing is refunded or credited
  for a removal, and switching back on within a paid month costs nothing extra: the package this
  month's invoice paid for, chosen again within the month, is restored as it was paid (its
  bands, on sale or not), and `/billing` offers it so; but only while every change to the setting
  since the month was settled is the owner's own: after a platform admin's change it goes the
  list's way, and the notices promise nothing (only "No refund for this month."; the owner, 30 Dec
  2026; every admin change counts, even one that leaves the setting equal). The promise shows only
  where it is true (the owner, 30 Dec 2026): a paid module switched off gets it only while the
  choice keeps the paid package (or still builds its own); moved to another package, only "No
  refund for this month." `/billing` says
  "A change that adds to your plan is charged by days on the next invoice." `GET /billing`'s
  `paid` is this month's paid setting (the ledger row's, while its invoice is live or it was ৳0),
  with its package as it was paid (none after an admin's change) and `backFree` (no admin's
  change since), which the removal notices compare against: one source, `billing_paid()`, the
  restore's too. The page's version holds the paid period, so a page of another month is stale
  (`BILLING_CHANGED`).
- **Read-only:** the request transaction's check lets a read-only owner through on a route marked
  `@AllowedWhenTrialLapsed()`, and only while the open exit is `TRIAL_LAPSED`. Only
  `PUT /billing/subscription` and, since step 5b, `POST /billing/claims` have it
  ([exit.md](exit.md) → Read-only).
- **The jobs:** the daily trial job (09:00 Dhaka) issues the due first invoices last, after the
  lapse, the moves and the reminders; a failed run counts one failure. The monthly job
  (`src/platform/platform-invoices-job.ts`, queue `platform-billing`, kept at read-only;
  scheduler `monthly-invoices`, `0 6 1 * *` Asia/Dhaka, retried as the trial job) runs
  `platform_system_generate_invoices()`; it logs counts only. The student-days job (the same
  queue and processor, scheduler `student-days`, `0 23 * * *` Asia/Dhaka, retried the same way)
  runs `platform_system_record_student_days()` (5a-2, below); it logs counts only.
- **The student count, a daily average** (self-serve step 5a-2; [plans/self-serve-saas.md](plans/self-serve-saas.md)
  → "Part 4 as built: the student count, a daily average (5a-2)"; functions: [database.md](database.md)
  → "The student count, a daily average (self-serve step 5a-2)"). A self-serve institute's
  per-student lines bill its average daily active students, rounded up (the owner, 30 Dec 2026):
  each day's count is the largest of its rows in `tenant_student_days`, added by triggers on
  `students` at each change that raises the day (the larger count, before or after it; inserted
  only, so no student write waits on another's) and by the daily job's one sample at 23:00 (a day
  with no change); a missing day takes the day before's. An in-advance invoice bills the
  students active when it is issued (self-serve step 5a-4, the owner, 31 Dec 2026; before it, the
  larger of the average over the month before and the students active now); a setting catch-up
  line, the average of its own days; and an ended month whose own average bills more than its
  invoice counted adds the difference on the next invoice (`CATCH_UP_STUDENTS`, "Students above
  the billed count", never a credit; a ৳0 month too). `GET /billing`'s `activeStudents` is the
  count the next invoice would bill: the students active now (`billing_active_students`). Platform-made institutes are billed as before. The platform's invoice dialog names a
  self-serve invoice's per-student and package counts by the rule kept with the invoice
  (`studentsRule`): "active students when billed" (every invoice since 5a-4 whose period was not
  over), "average active students, billed after the period ended" (a month already over bills
  its own average, so nothing is added later; a year with months over, no more than their lowest
  own average; since 5a-4's reviews 1 and 2, a default the owner is to confirm; a month or a year
  billed again after a void keeps its first count and words), or "average active students" on an invoice billed from 5a-2 to 5a-4 when the average
  was more; a catch-up line's
  count is its days' average ("students" on an invoice with no rule). Its usage
  counts stay the students active now. The audit page labels the job "Student counts recorded", cause "Daily
  student count". Each scan-made rule was a default; the owner confirmed them as built on 31 Dec
  2026 where they meet the condition "no honest owner pays for something they did not have and
  nothing is charged twice". SS-5a2.4's fall billed a month late did not meet that condition;
  the owner changed it on 31 Dec 2026 (5a-4, above). Two changes at the same moment get their own
  fix next (the owner, 31 Dec 2026). Voiding an invoice that carried a month's catch-up or
  true-up gives it back: the next invoice carries it, once (since 5a-4's review 1, a default the
  owner is to confirm); a voided yearly top-up stays waived (SS-5a3.5).
- **A yearly plan's monthly top-up** (self-serve step 5a-3; [plans/self-serve-saas.md](plans/self-serve-saas.md)
  → "Part 4 as built: a yearly plan's monthly top-up (5a-3)"; tables and functions:
  [database.md](database.md) → "A yearly plan's monthly top-up (self-serve step 5a-3)"). The
  owner, 30 Dec 2026: each ended month of a self-serve institute's year whose own average daily
  count is above the count the yearly invoice billed adds the extra students for that month at
  the yearly per-month rate, after the yearly discount (`YEAR_TOP_UP`, "Students above the yearly
  count, March 2027: 520 instead of 465"); never a credit; each month checked once. It goes on the
  invoice the 1st's run issues that institute (the year's last month: the next year's invoice, or
  the monthly one), else on a top-up invoice of its own (issued, due, reminded and paid like any
  invoice, bKash claims too); a ৳0 top-up makes none. The daily sweep and the admin's button follow
  the same rule. A voided top-up is not billed again (the void waives it); a year voided after
  its months were topped up is not billed again until their top-up invoice is voided (the
  button's result counts it as `toppedUp`; a top-up invoice with a payment cannot be voided, so
  the admin bills from the month after its months). A year at ৳0 (by its own lines, whatever
  top-ups it finds: those go on a top-up invoice) records its first month alone and is tried
  again from the next 1st. The platform's invoice dialog titles a top-up invoice "Students
  above the yearly count, October – December 2026" and names each line's month and counts; its
  list labels it "Top-up"; `/billing` lists them under their invoice. Platform-made institutes
  are billed as before.
- **Web:** `/billing` (bn and en; the sidebar's "Billing" for a self-serve institute's owners;
  `GET /me/context` has `selfServe`): where the institute stands, the packages on sale with
  their band prices and "Build your own" with each module's price per student (CORE on and
  locked), the month's total as the invoice works it out (`billingMonthly` in
  `@jantrik/shared`), then "Subscribe" or "Save changes" with a confirm that says when billing
  starts, the first invoice's own amount by days when it is issued at once (`billingFirstInvoice`
  in `@jantrik/shared`, held equal to the SQL by a db test), and, beside the form and in the
  confirm, a notice for each module or package switched off: "No refund for this month.
  Switching it back on within this month costs nothing extra." when this month's invoice paid
  for it, "You pay by days only for the days it is on" when it was added after that invoice, none
  in a trial (`removalNotices`); then the plan, the next invoice's date (today on the billing start's day until its
  first invoice is there) and the invoices. The form
  loads only there. The trial banner's, `/plan`'s and the read-only strip's "Choose your plan"
  open it. The platform's audit page labels the causes "Owner chose the plan" and "First
  invoice".

## Paying by bKash, checked by hand (self-serve step 5b)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 4 as built:
paying by bKash, checked by hand (5b)" (SS-5b.1 to SS-5b.15; the owner's decisions of 29 Dec
2026; the rest defaults, confirmed as built by the owner on 31 Dec 2026, platform-made
institutes' references and the `TXABC1234567` typing case included). Tier C. Tables and functions:
[database.md](database.md) → "Paying by bKash, checked by hand (self-serve step 5b)". Only
self-serve institutes. No bKash API, no network call, no price or number in code: the owner sends
money with bKash's own app and tells Jantrik the TrxID; a platform admin checks it by hand.

- **Jantrik's bKash number** (`PUT /platform/settings/bkash-number {bkashNumber}`, on
  `/platform/settings`): a Bangladeshi mobile number (kept as `+8801…`), or `null` to clear it;
  audited `SETTINGS_BKASH_NUMBER`. While it is not set, `/billing` says "Paying by bKash is not
  open yet. Please contact Jantrik." and a claim is refused (409 `CLAIM_NOT_OPEN`). Clearing it
  closes new claims; waiting ones can still be decided.
- **The owner's claim** (`POST /billing/claims {invoiceId, trxId, senderNumber, amountPaisa}`,
  OWNER, CORE, `@AllowedWhenBillingLocked(['TRIAL_LAPSED', 'UNPAID'])`: a lapsed trial's
  read-only owner may claim, and one read-only for an unpaid invoice, step 5c): for an
  open invoice of the institute. The TrxID is 8 to 12 letters and digits (kept upper-cased), the
  number the money came from a Bangladeshi mobile, the amount at most what is left. Refusals: 403
  (staff), 404 (another institute's invoice: RLS hides it), 409 `CLAIM_CLOSED` (platform-made),
  `CLAIM_NOT_OPEN`, `CLAIM_INVOICE_CLOSED`, `CLAIM_WAITING` (one waiting claim per invoice),
  `CLAIM_TRX_TAKEN` (a TrxID waiting or approved anywhere: the same answer whoever holds it), 422
  `CLAIM_BAD_AMOUNT`, and 429 with `Retry-After` past 10 claims in 24 hours per institute (a fixed
  window in Redis, `billing-claim:<institute>`; each claim that passes the API's checks counts).
  The database checks it all again (its trigger) and the institute's own log records it
  (`platform_payment_claim`, CREATE). `GET /billing` adds `bkashNumber` (null for a platform-made
  institute), each invoice's `reference` (`J` and the last 8 characters of its id, upper-cased)
  and the claims of the invoices shown. A claim on an invoice paid meanwhile may still be written
  (the guard reads the invoice without locking it); the list shows it paid and offers only
  Reject. A TrxID the payment form recorded is refused at the approval, not at the claim.
- **"Payments to check"** (`/platform/payment-claims`, its own page and nav entry):
  `GET /platform/payment-claims?status=PENDING|APPROVED|REJECTED|ALL&page&pageSize` (waiting first,
  oldest first; then the decided, newest first), `POST /platform/payment-claims/:id/approve
{amountPaisa}` (the amount received, prefilled with the claim's: a bKash payment with the TrxID
  as its reference, paid on the day the owner claimed, recorded by the admin through the payment
  form's SQL; 409 `CLAIM_DECIDED` once decided, so two approvals at once make one payment; 409
  `BKASH_REFERENCE_USED` when any bKash payment holds the TrxID, even on another invoice of the
  same institute) and
  `POST /platform/payment-claims/:id/reject {reason}` (3 to 500 characters, shown to the owner;
  the TrxID is free again). Any admin with a session (the platform has no finer permissions).
  Audited `PAYMENT_CLAIM_APPROVE` / `PAYMENT_CLAIM_REJECT` on both sides. The approve dialog asks
  the admin to find the TrxID on Jantrik's bKash statement and match the sender's number, the
  amount and the invoice's reference, and to reject when one differs: someone may have claimed
  another person's TrxID first.
- **The lift:** when an invoice becomes PAID, by either path, a self-serve institute whose lapsed
  trial's owner chose after the lapse and whose invoice issued since is now paid gets its exit
  cancelled by the system (cause `INVOICE_PAID`, "The first invoice was paid.") and gets its
  access back at once, in the payment's own transaction (the status it had before the exit:
  ACTIVE for a TRIAL; an admin's suspension stays); when the payment comes in a later month than the
  invoice's period, its billing starts again on that day (the sweep bills the rest of that month
  by days). The daily trial job runs `platform_system_lift()` after the lapse and its moves, as a
  safety net; its log line counts the lifted. A ৳0 choice issues no invoice, so it never lifts
  (SS-5b.14): the way out is a platform admin's, on the institute's page, "Cancel the exit" and
  then "Activate" (cancelling alone puts the TRIAL back with its end past, and the next daily run
  lapses it again). While no prices are set, every lapsed trial's choice comes to ৳0, so none can
  pay its way out until prices are set.
  Issuing a lapsed trial's first invoice holds its deletion to the invoice's due date + 30 days at
  least (`INSTITUTE_EXIT_DELETE_HELD`).
- **Web:** `/billing` shows, under each open invoice, the steps ("Send Money ৳… to …", the
  reference, then the TrxID) and the claim form, loaded on demand (`next/dynamic`); a claim
  waiting ("We check bKash payments by hand, usually within one working day"), approved, or
  rejected with the admin's reason. The audit page labels the new actions and the cause "Invoice
  paid" (it said "First invoice paid" until step 5c, when it also lifts an `UNPAID` exit).

## The unpaid grace and the invoice SMS (self-serve step 5c)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 4 as built: the
unpaid grace and the invoice SMS (5c)" (SS-5c.1 to SS-5c.12; the owner's SS-16, SS-9, SS-10 and
4c/4d decisions and those of 31 Dec 2026, the rest defaults for the owner to confirm). Tier C. Tables and functions:
[database.md](database.md) → "The unpaid grace and the invoice SMS (self-serve step 5c)". Only
self-serve institutes: a platform-made one is never made read-only by the system and gets no
invoice SMS.

- **The lapse** (`platform_system_unpaid_lapse()`, the daily trial job at 09:00 Asia/Dhaka, right
  after the trial lapse): a self-serve ACTIVE institute with no open exit and an invoice still open
  (not PAID, not VOID; any kind, a part payment's too) on its **lapse day**, its due day + 15 by
  its own today, gets an `UNPAID` exit as the system (cause `INVOICE_UNPAID`, the reason naming the
  invoice's reference and due day). A bKash claim waiting on that invoice, made before the lapse
  day, moves it to the due day + 18; one made later adds nothing, and once rejected (or approved
  in part) it no longer waits. The due day is the invoice's effective one
  (`billing_invoice_grace`, the review of #220, round 1, S2; the owner, 31 Dec 2026: "grace and
  SMS count from the day the invoice was created"): its due date, unless it was written
  after its issue date (the button allows one up to 400 days back): then the day written + its
  days to pay, so its grace and its SMS count from when it reached the owner. The owner sees that
  due day everywhere (`/billing`, the billing notice, the SMS); the platform's invoice list and
  invoice show the printed due date and, beside it, "Owner's due date" when the two differ
  (`platform_invoice_grace_due`; the review of #220, round 2, N-b; default, owner to confirm: the
  owner's decision of 31 Dec 2026 covers the grace and the SMS, not the platform's display). A
  platform-made institute's invoices keep their printed days everywhere.
  Access ends the day after the run (read-only from the 00:05 sweep
  of the next day), export 60 days after it, delete after the same day; never deleted by itself.
  The job lists it for the sweep at once, and the next run moves it if the sweep did not
  ([exit.md](exit.md) → Read-only). None while any exit is open (a lapsed trial's first invoice
  stays under its `TRIAL_LAPSED`), none for a SUSPENDED one (an admin's to handle).
- **The lift** (SS-5c.6): an open `UNPAID` exit lifts once no `ISSUED` invoice is past its lapse
  day, whatever closed it (no time compared: the review of #220, round 1, M1). `billing_lift`, in
  the payment's own transaction (the payment form, a claim's approval), cancels it as the system
  (cause `INVOICE_PAID`, "The unpaid invoices were paid."); the institute is ACTIVE again at once.
  A part payment does not lift. **A void lifts at the next 09:00 run** (`platform_system_lift()`;
  cause `INVOICE_VOIDED`, "The unpaid invoice was voided."; the owner, 31 Dec 2026: before, a
  void never lifted): the void locks only the invoice, so it does not lift in its own
  transaction. An admin who wants it lifted at once cancels the exit by hand on the exit card
  (the cancel dialog says that the next run lapses it again while an invoice is open past its
  grace). Not built (N-e): the void taking the institute's lock first, as the payment does, to
  lift at once; it is a merged function.
- **Billing while read-only** (SS-5c.7): the monthly run, the daily sweep and the admin's button
  skip an institute with an open `UNPAID` exit (`unpaid` in the button's result: "Read-only for an
  unpaid invoice"). The lift moves the billing start to the lift's day when that day is in a later
  month than the last period billed, so the sweep bills the rest of that month by days; the months
  between were read-only and are never billed (a monthly plan's; a yearly plan's months were paid
  in its year). **A yearly month spent wholly read-only gets no top-up** (the owner, 31 Dec 2026;
  `billing_year_top_ups`): a month read-only on every one of its days (an exit of any kind whose
  access ended by that day and that was not cancelled, or was cancelled on a later day; the lift's
  own day is not read-only) is checked and marked with no line, so no later invoice adds it; a
  month read-only on only some days is topped up as before. A suspension is not read-only here
  (default, owner to confirm): a yearly institute suspended for a whole month, with 15 students against the year's 10, is topped up for that month when it is billed again, though it had no access. The alternative, not built: treat a wholly suspended month like a wholly read-only one; that needs a record of past suspensions by day, and only the current status is stored.
  **Not moved while a voided month waits to be billed again** (a month of a `VOID`
  invoice, not a top-up invoice, on or after the billing start, with no live invoice or ৳0 month
  over it; the review of #220, round 2, M-A; the owner, 31 Dec 2026): the lift then keeps the
  start, as a cancel by hand does, and the admin's button bills the voided month and any month
  since, the months spent read-only included (the owner's call). When every overdue invoice was
  paid, billing restarts by days from the lift day.
- **The owner, read-only** (SS-5c.8): reads `/billing` and pays: `POST /billing/claims` is allowed
  under `UNPAID` (`@AllowedWhenBillingLocked`), `PUT /billing/subscription` is not (the owner pays
  first and changes the plan after the lift; the database refuses it anyway), and every other
  write answers 403 `INSTITUTE_READ_ONLY`.
- **The invoice SMS** (`platform_system_invoice_reminders()`, the same job, last, after the first
  invoices, so an invoice issued that morning gets its issue-day SMS the same day; SS-5c.9): for
  each open invoice of a self-serve ACTIVE institute with no open exit and no claim waiting on it,
  one SMS per kind and invoice, claimed in `platform_invoice_reminders` before it is queued:
  `ISSUE` from the issue day to the day before the due day, `DUE` from the due day to the 6th day
  after it, `OVERDUE` from the 7th day after it to the day before the lapse day (each day the
  invoice's effective one, above). A missed day is caught up the next morning, never on or after
  the next kind's first day; so none goes after a lift for a day that fell while `UNPAID`. One platform SMS per
  ACTIVE owner's staff-profile phone (`SmsService.send(phone, text, 'INVOICE_REMINDER')`, one
  attempt, logged in `platform_sms_logs`); Jantrik's own, not on the institute's cap. The text
  (`invoiceSmsText` in `packages/shared/src/billing.ts`, bn or en by the institute's language):
  what is left to pay (the invoice's own amount), the due day (day and month), the reference to
  pay with, and in the last one the day read-only starts (the institute's: the day after the
  earliest lapse day of its open invoices); no link. en fits one segment ("Tk"), bn
  two; the institute's name only if it adds no segment.
- **The job** (`PlatformTrialsService.run`): the trial lapse and its moves, the unpaid lapse and
  its moves, the lift's safety run, the trial reminders, the first invoices, the invoice SMS. Each
  failure counts one (a lapse, a listing or move, a claim, an SMS not queued) and stops nothing
  else; any fails the job after the run for BullMQ's retry. Its log line counts lapsed, unpaid,
  re-driven, read-only, lifted, reminded, invoice reminders, SMS queued, first invoices and
  failures, never an institute.
- **Pages:** `/billing` shows, under an open invoice past its due date, "If it is still unpaid,
  your institute becomes read-only on …" (with a claim waiting, the later day and why), and the
  `unpaid` state "An invoice was not paid in time: … read-only on/since …; paying it lifts this at
  once". The owners' strip and dashboard notice say so and link to `/billing`. On the platform:
  the list's "Read-only, invoice unpaid" filter (`selfServe=UNPAID`) and the "Unpaid" badge, the
  exit card's kind and cancel note, the audit cause "Invoice unpaid", and `/platform/usage`'s
  "Login codes, trial and invoice reminders".

## Self-serve sign-up (self-serve step 6a)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 2 as built:
sign-up, the server side (6a)" (SS-6a.1 to SS-6a.16). Tier C. The server side only: the `/start`
pages are 6b; the platform's sign-up settings and requests pages, and the "self-serve, no plan"
list, are 6c. The routes and the token: [auth.md](auth.md) → Self-serve sign-up.

- **The switch** (`platform_settings.signup_mode`: `OPEN`, `APPROVAL` or `CLOSED`, **`CLOSED`
  by default**; `signup_daily_cap`, 30 by default, 0 to 1 000): saved together by
  `platform_set_signup_settings` (an admin's session) and audited as `SETTINGS_SIGNUP` with
  `from` and `to`. The sign-up card on `/platform/settings` sets them (6c, below).
- **The request** (`signup_requests`, a platform table: `jantrik_platform` only, no RLS) is
  written first by `platform_system_signup_open`, which decides, under one lock: closed; one
  self-serve trial per phone (a phone with a completed request is told to sign in; the API also
  refuses a phone that owns an institute); the phone's own waiting or unfinished request (no
  second one); the type; the link name (an institute's, an unfinished request's, or one waiting
  for approval, held 7 days); then the queue: `APPROVAL` mode, the address's 4th sign-up of the
  day, or past the daily cap → `PENDING_APPROVAL` (nothing made, nobody signed in). Otherwise the
  steps run: the person (`app_find_or_create_user`), the institute
  (`InstituteProvisioning.create` with the planned id, `SELF_SERVE` from its insert, the owner
  ACTIVE, the profile's two names, the picked modules and CORE), the registration
  (`platform_system_register_institute`: the trial end and SMS ceiling from the trial settings
  into `tenant_subscriptions`, a SYSTEM `INSTITUTE_CREATE` row with cause `SELF_SERVE_SIGNUP`; a
  plan an admin set meanwhile is kept, limits alone are no plan). The request
  records each step, so a retry or the nightly job goes on from where it stopped. Until the
  registration the institute is self-serve with no plan row: it sends no SMS, and its owner's
  choice on `/billing` answers `409 BILLING_CLOSED`.
- **The nightly job** (`src/signup/signup-nightly.ts`, queue `platform-signups`, 02:30
  Asia/Dhaka): `platform_system_signup_sweep()` deletes rejected and abandoned requests 90 days
  after their last change, abandons a request waiting for approval 90 days, and lists the
  unfinished ones untouched for 15 minutes (200 a night, oldest first); each is finished as the
  submit would. A link name lost or a type gone meanwhile abandons the request. Counts only in
  the log. The queue is kept by the exits (`KEPT_QUEUES`).
- **Approving or rejecting** a waiting request, and granting a phone another trial
  (`trial_released_at`), are 6c's (below).

## Self-serve sign-up: the platform's pages (self-serve step 6c)

Plan and decisions: [plans/self-serve-saas.md](plans/self-serve-saas.md) → "Part 2 as built: the
platform side (6c)" (SS-6c.1 to SS-6c.15). Tier C. The routes: [auth.md](auth.md) → The
platform's side (6c). How an admin uses them: [the platform admin guide](guide/platform-admin.md).

- **The sign-up card** on `/platform/settings`: the mode and the daily cap, saved together. Any
  mode but Closed is refused while the approved Terms are not published (`SIGNUP_TERMS_PUBLISHED`
  in `@jantrik/shared`, `false` until the owner's PR that publishes them), and the public sign-up
  stays closed meanwhile whatever the setting (SS-6c.12).
- **"Sign-up requests"** (`/platform/signup-requests`, in the navigation): the website's
  sign-ups by state (waiting, the default; rejected; abandoned; unfinished; completed), newest
  first, 25 a page, the phone masked by the database (`platform_list_signup_requests`). A waiting
  one is approved (`platform_approve_signup`; its link name checked again, another one if the
  admin picks it) or rejected with a reason (`platform_reject_signup`); a completed one's phone may
  be granted another trial (`platform_release_signup_trial`), also from a self-serve institute's
  page (its "Sign-up" card). The decision dialog loads only when opened.
- **The columns** on `signup_requests`: `decided_at` and `decided_by` (an approval or a
  rejection), `reject_reason`, `trial_released_by` and `trial_release_reason` (with 6a's
  `trial_released_at`), pinned by CHECKs (a decision has both; only a queued request has one, and
  a queued request goes on only by an approval; a waiting request has none; a rejection has its
  reason; a release is on a completed request, with who, and why until the person is forgotten,
  SS-6c.15).
- **The institute list** gains "Signed up today" (Dhaka's day) and "Self-serve, no plan" (what the
  nightly job must still finish; never a deleted institute).
- **Held link names:** the admin's create refuses a name a live sign-up request holds
  (`409 SLUG_HELD`; `platform_signup_slug_held`).
- **SMS:** the approval and the rejection send one platform SMS each (purpose `SIGNUP_DECISION`,
  one attempt, the request's language), the log row's phone masked (and only so) and a gateway
  error's digits masked; the rejection's never carries the reason, and names Jantrik's contact
  once the owner sets `SIGNUP_HELP_CONTACT` (SS-6c.13). Whether it arrived is not shown on the
  page (SS-6c.14).

## Support tickets (phase 2 item 7b)

Plan and decisions: [plans/phase2.md](plans/phase2.md), item 7b (P2-7b.1 to P2-7b.8), and the
owner's decisions of 20 Dec 2026 (screenshots; the admin's id in the institute's log). Tables:
[database.md](database.md) → Support tickets. In-app only: no SMS, no email; no attachment but
the institute's screenshots (below).

- **The institute** (OWNER and ADMIN, CORE module; `apps/api/src/support`, under RLS as the
  signed-in person): `GET /support/tickets?status` (the latest activity first, at most 200, `cut`
  past it, a `newReply` mark), `POST /support/tickets {subject, category, body}`,
  `GET /support/tickets/:id` (the newest 300 messages and `messageCount`; marks Jantrik's replies
  seen), `POST /support/tickets/:id/messages {body}`,
  `POST /support/tickets/:id/close {updatedAt}`, `GET /support/unread` (the dashboard notice),
  `GET /support/tickets/:id/screenshots/:fileId` (one screenshot, below).
  Categories: QUESTION, PROBLEM, DATA_FIX, BILLING, IDEA, OTHER. Subject 3 to 150 characters on
  one line, a message 1 to 5000 (the CHECKs; a 400 otherwise).
- **Numbers and the limit:** a ticket's number is the institute's next (`max + 1`), and at most 10
  tickets a day are opened per institute (its own day, 429 `TICKET_LIMIT` with `limit`); both are
  worked out in one query inside the transaction, under the institute's advisory lock
  (`support-tickets:<institute>`), so two tickets opened at once get two numbers and an eleventh
  racing one is refused (race tests in `support.e2e-spec.ts`).
- **Status** (P2-7b.4): OPEN (Jantrik's turn), WAITING (Jantrik replied), RESOLVED, CLOSED. An
  institute reply makes it OPEN (also from RESOLVED); Jantrik's reply sets WAITING unless it chooses
  RESOLVED; either side may close; CLOSED is final (409 `TICKET_CLOSED` for a reply or a change,
  CLOSED again included). The database holds it too: `support_tickets_closed_final`, a trigger for
  every role, lets a CLOSED ticket change only its seen mark.
- **Stale pages** (409 `STALE`): a close (either side), a platform status change and every
  platform reply send the ticket's `updatedAt` as the page showed it (UTC, `Z`), compared under the
  ticket's row lock (the platform functions raise `PLATFORM_STALE`). A message since, the
  institute's, Jantrik's or a colleague's, is never closed or resolved unseen, nor taken off
  Jantrik's queue by a WAITING reply written before it: the page reads the ticket again and says
  so, keeping the reply's text. The institute's own reply needs no check (it adds to the thread
  and makes the ticket Jantrik's turn). `updatedAt` changes with a message, a status or a close,
  not with the seen mark.
- **"Jantrik support":** the institute never sees which admin wrote a reply: its view of a Jantrik
  message has no name and no id, `jantrik_app` cannot read
  `support_ticket_messages.platform_admin_id` (column grants), and the institute's audit entries of
  a reply or a status change carry no admin id (`via: "platform"`); the platform's audit log names
  the admin. The trial-request close is different: its institute entry names the admin
  (`platformAdminId`), as the institute entries of the other platform functions do (status,
  modules, limits, billing, exports, exits). The owner decided on 20 Dec 2026 to keep that: the
  institute's log (and its export) keeps the admin's id.
- **Seen:** a Jantrik reply counts as new while `last_message_by` is PLATFORM and
  `institute_seen_at` is before `last_message_at`; reading the ticket sets `institute_seen_at` to
  the `last_message_at` it read (never later, so a reply that lands meanwhile stays new). The
  mark is kept in read-only too (it writes one column of the institute's own ticket; the reads of
  read-only staff otherwise never write).
- **Read-only** (an institute leaving, [exit.md](exit.md)): its owners may still open a ticket and
  reply (`@AllowedWhenReadOnly()`), not close one.
- **Messages are append-only:** neither `jantrik_app` nor `jantrik_platform` may UPDATE or DELETE
  one; an institute message must name the signed-in person, a Jantrik one an admin and no user
  (restrictive policies and a CHECK).
- **Screenshots** (the owner's decision of 20 Dec 2026): opening a ticket and replying take JSON,
  or multipart/form-data with the same text fields and up to 3 images in `screenshots`; at most 3
  a ticket across all its institute messages.
  - **Images only, by their bytes:** PNG, JPEG or WebP by magic bytes (never the name or the
    type sent); SVG, GIF, HEIC, HTML or anything else is 422 `IMAGE_INVALID`. Each at most 5 MB,
    refused as it streams (422 `SCREENSHOT_TOO_LARGE` with `maxBytes`); a 4th, in one request or
    on the ticket, is 422 `SCREENSHOT_LIMIT` (`limit`, and `attached` on the ticket). Nothing is
    written then.
  - **Stored** as `SUPPORT_SCREENSHOT` files ([files.md](files.md): re-encoded as PNG, or JPEG
    when that will not fit, at most 2400 px and 1 MB, within 8 s each, else 422 `IMAGE_TIMEOUT`),
    on the institute's storage total (413 `STORAGE_FULL`), bound to the message by `support_ticket_screenshots` (append-only; positions
    1 to 3 a ticket, so the database holds the limit too).
  - **The limit under a lock:** the routes are `@OwnTransaction` (the images are decoded holding
    no database connection; a multipart request weighs 3 upload slots). A short transaction first
    refuses a ticket that is not the institute's (404), closed (409) or full (422); the reply's
    own transaction counts again under the ticket's row lock, so two replies at once never pass 3
    together (race test in `support-screenshots.e2e-spec.ts`). A new ticket checks the day's
    limit first the same way. The role is checked again in the writing transaction, with
    screenshots or without (a multipart body may take a minute to arrive).
  - **Private:** `GET /support/tickets/:id/screenshots/:fileId` (OWNER and ADMIN) serves one only
    when it is attached to that ticket (else 404), with its own type, `nosniff` and
    `Cache-Control: private, no-cache`; no public address exists. A read-only institute's owners
    read them and still attach (`@AllowedWhenReadOnly()`).
  - **Jantrik reads, never attaches:** `platform_get_support_ticket` lists each message's
    screenshot ids; `GET /platform/support/tickets/:id/screenshots/:fileId` reads one through
    `platform_get_support_screenshot` (the file must be attached to a message of that ticket:
    any other id, of that institute or another, is 404; it reads the ticket first, then the file
    by that institute's keys), `Cache-Control: private, no-store`, and
    each view is written to the platform's audit log (`SUPPORT_SCREENSHOT_VIEW`, with the ticket)
    before the bytes are sent. The platform page loads none by itself: each opens on a click.
    Jantrik's replies stay text (`/platform/*` takes JSON only: 415 `JSON_REQUIRED`).
  - **Deleting:** nothing deletes a ticket or a message today. If tickets are ever removed, their
    screenshots and the stored files go with them (no other path deletes one).
- **The platform** (`apps/api/src/platform/platform-support.ts`, one function each):
  `GET /platform/support/tickets?status&category&institute&after&afterId&limit` (the one waiting
  longest first: `last_message_at`, then id; keyset paging), `GET /platform/support/count` (OPEN
  tickets, the nav's count), `GET /platform/support/tickets/:id`,
  `POST /platform/support/tickets/:id/messages {body, status, updatedAt}` (status WAITING by
  default, or RESOLVED), `POST /platform/support/tickets/:id/status {status, updatedAt}`,
  `GET /platform/support/tickets/:id/screenshots/:fileId` (one screenshot, audited). A body
  the CHECK would refuse is a 400 (the function's own check is the CHECK's). These routes map
  errors with `supportDbError`: a value the database refused (a CHECK, a NUL, a time it cannot
  take) is a 400, logged at warn by its codes, and the closed-ticket trigger is 409
  `TICKET_CLOSED`; every other platform route keeps `platformDbError`, where such a failure is a
  logged 500.
- **The trial-request inbox** (P2-7b.8): `GET /platform/trial-requests?status&after&afterId&limit`
  (OPEN by default, the oldest first; who asked, the module on now, "switched since" the request)
  and `POST /platform/trial-requests/:id/close {note}` (3 to 500 characters of plain text; 409
  `TRIAL_REQUEST_CLOSED` when closed already). Closing switches nothing (the institute page's
  switch stays the way) and frees the module for a new request.
- **Audit:** institute side `support_ticket` (CREATE, the close or a platform status change as
  UPDATE) and `support_message` (CREATE), each with the ids of its `screenshots` when it has some;
  platform side `SUPPORT_REPLY`, `SUPPORT_STATUS`, `TRIAL_REQUEST_CLOSED` (with the note; its
  institute entry, `module_trial_request` UPDATE, also carries the note and `platformAdminId`, see
  "Jantrik support" above) and `SUPPORT_SCREENSHOT_VIEW` (a screenshot opened; the file's id, the
  ticket's id and number; platform side only, as a read).
- **Web:** institute `/support`, `/support/new`, `/support/[id]` (sidebar "Support", admin group)
  and the dashboard notice (`components/support/reply-notice.tsx`); platform `/platform/support`,
  `/platform/support/[id]` and `/platform/trial-requests`, with the OPEN count on the nav.

## What remains trusted

- The login functions run before a session exists, and the platform module checks the password
  and the authenticator code itself. So SQL access as `jantrik_platform_app` (a bug in the
  platform module, not the institute API) could open a platform session. The database still
  limits it to the current time step, an active admin, the credentials of the login, and an audit
  entry.
- The platform UI shares an origin with the institute app for now; its own subdomain is a
  deployment requirement (`docs/decisions-pending.md`, deployment section).

## Audit log

`platform_audit_logs` is append-only, also for `jantrik_platform`.

| Action                                                                                     | Written by                                         |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `LOGIN` (with the method: ENROL, TOTP, BACKUP), `LOGIN_FAILED` (with the reason), `LOGOUT` | the login functions                                |
| `ADMIN_CREATE`, `ADMIN_PASSWORD`, `ADMIN_DISABLE`, `ADMIN_ENABLE`, `ADMIN_RESET_2FA`       | the CLI (`actor = CLI`, with the OS user and host) |
| `INVOICE_ISSUE`, `INVOICES_GENERATE` (cause `MONTHLY_INVOICES`)                            | a system function (`actor = SYSTEM`)               |
| `INSTITUTE_EXIT_RECORDED` (cause `TRIAL_LAPSED`, self-serve step 4a)                       | a system function (`actor = SYSTEM`)               |
| `INSTITUTE_CREATE` (cause `SELF_SERVE_SIGNUP`, self-serve step 6a)                         | a system function (`actor = SYSTEM`)               |

A SYSTEM entry (self-serve step 3, SS-3.1) has no admin and no ip, and says why in
`details.cause` (a CHECK, `platform_audit_logs_system_actor`, holds every SYSTEM row to that). The
audit page shows it as "System" with the cause as a label ("Monthly invoices"), as it shows the
CLI's as the server command. A system run's `INVOICES_GENERATE` entry also lists, in
`details.voidedTenants`, the ids of the institutes it skipped because a void holds them (SS-3.3);
the page shows the entry as before. An admin's entries are as before.

A lapsed trial's `INSTITUTE_EXIT_RECORDED` (self-serve step 4a) names the institute, and its
details carry the exit's kind, reason and dates; a run that lapses nothing writes nothing. The
trial settings' change is `SETTINGS_TRIAL` (an admin's, `from` and `to`), the sign-up settings'
`SETTINGS_SIGNUP` (self-serve step 6a, the same). A sign-up's `INSTITUTE_CREATE` (SYSTEM, cause
`SELF_SERVE_SIGNUP`) names the institute and its request, and carries its modules (read from the
institute), trial days, trial end and SMS ceiling. An admin's decision on a sign-up (6c) is
`SIGNUP_APPROVED` (the link name, and the one before it when the admin picked another; the type,
modules, students, Terms version and why it waited), `SIGNUP_REJECTED` (the reason, the link name,
why it waited) or `SIGNUP_TRIAL_RELEASED` (the institute as its target, the reason and the link
name); the audit page names each in bn and en.

Platform actions on institutes (part 2 onwards): a change made by a platform function (status,
modules, limits, an exit: `INSTITUTE_EXIT_RECORDED`, `INSTITUTE_EXIT_CANCELLED`; support:
`SUPPORT_REPLY`, `SUPPORT_STATUS`, `TRIAL_REQUEST_CLOSED`) writes its audit entries, platform and
institute side, in the same transaction. A support screenshot opened (`SUPPORT_SCREENSHOT_VIEW`)
is a read, not a change: platform side only, written before the image is sent. The move to read-only at
`access_ends_on` is no admin's action: it is audited in the institute's log only (no actor, the
counts and revoked sessions), and the platform page shows when it happened.
Creating an institute runs in two steps (see "Database"): the institute, its owner invitation and
its own audit entry (which names the platform admin) commit first; the platform audit entry and
the plan follow in the platform request's transaction. If that second step fails, the institute
exists without a plan and without a platform audit entry, and its own audit entry still records
who created it. The web shows the log at `/platform/audit`.

## Managing platform admins: `pnpm platform:admin`

Platform admins are created from the server shell. There is no admin screen yet. The command:

- works in production (unlike the seed);
- connects with the owner role (`DATABASE_MIGRATION_URL`);
- needs explicit flags;
- never accepts a password as an argument and never prints a password or a 2FA secret;
- records every change in `platform_audit_logs`.

```bash
# Builds the db package first (turbo-cached), so it never runs a stale dist/.
pnpm platform:admin create --phone 01712345678 --name "Rahim Uddin" --email rahim@example.com
#   asks for the password (hidden), at least 12 characters; or pipe it:
printf '%s' "$PASSWORD" | pnpm platform:admin create --phone 01712345678 --name "Rahim Uddin" --password-stdin

pnpm platform:admin password  --phone 01712345678                       # new password, ends sessions
pnpm platform:admin disable   --phone 01712345678 --reason "left the team"  # ends sessions
pnpm platform:admin enable    --phone 01712345678 --reason "back from leave"
pnpm platform:admin reset-2fa --phone 01712345678 --reason "lost phone"     # re-enrol at next login
pnpm platform:admin list                                                # masked phones, 2FA state
```

- Without pnpm, run `node packages/db/dist/cli/main.js <command> …` with
  `DATABASE_MIGRATION_URL` set.
- A new admin signs in at `/platform/login` with the password. The first sign-in sets up the
  authenticator app (QR code) and shows the 10 backup codes once.
- **`reset-2fa` is the only way to replace a lost authenticator.** It removes the secret and the
  backup codes and ends all sessions.

## Development

- `pnpm db:seed` creates the development platform admin (see
  [demo-accounts.md](demo-accounts.md)) without an authenticator. The first sign-in enrols it.
- The seed refuses `NODE_ENV=production`.
