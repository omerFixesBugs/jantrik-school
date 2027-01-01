# Self-serve SaaS: demo server, sign-up, trial, subscription (a plan for the owner)

**Status:** approved by the owner on 13 Dec 2026, and updated for the owner's brief of 28 Dec
2026 (below). Part 1, the demo server, is built. **The owner gave the go-ahead for steps 2–7 on 28
Dec 2026**, and answered every open decision. They are built in plan order. Every PR of steps 2–7
is Tier C (auth, the platform, money, exits, new `.env` lines): built as a draft, reviewed, and
merged by the owner. The next step may be built on top of one that waits, but only one at a time
is brought to "ready", in order. No real SMS, bKash or SSLCommerz: sandbox or fakes only. The
legal drafts (Terms, custody agreement) are updated for public sign-up in the step that builds
sign-up.

**Prices (the owner, 28 Dec 2026):** not decided yet, and **no price is written in code**. Every
list price starts at 0. A platform admin sets and edits the module prices and the monthly minimum
on `/platform/settings`.

**Today:** Jantrik creates every institute itself ([platform.md](../platform.md), part 2). There is
no public sign-up ([auth.md](../auth.md), Terms 3.1). A trial never ends by itself (decision 6). A
platform admin issues invoices and records payments by hand (part 3), and nothing is suspended
automatically. Phase 2 item 1 added the setup checklist, a trial banner, `/plan` with "Request a
trial" for a module, and the locked-module page (platform.md → Self-serve).

**After this plan:** Jantrik's website → "Start free trial" → the institute's type and modules → a
15-day trial → the setup wizard → choose the plan and see the price → pay Jantrik monthly by bKash
(later online) → keep going. If nobody pays, the institute becomes read-only, the owner can
export, and later the data can be deleted.

## The owner's brief of 28 Dec 2026

"An institute signs up from the website, picks its type and modules, gets a 15-day trial, then
pays monthly." The owner asked for the plan only: nothing is built until the owner says so.

**What the institute does:**

1. On Jantrik's website, presses "Start free trial". The button opens `/start` on the app host
   (part 2, SS-20).
2. Types a mobile number, then the code sent to it.
3. Types a name and the institute's name, and picks the institute type (school, Bangla or English
   version; Aliya or Qawmi madrasa; coaching centre) and a link name.
4. Picks its modules (SS-17). CORE is always on, and the type ticks a starting set. Each module
   shows a line on what it does and its price per student a month. An optional student count
   shows what a month would cost after the trial.
5. Accepts the Terms. The institute is created at once: in trial for 15 days (SS-7), with the
   picked modules on. The owner lands in the setup wizard.
6. **During the trial:**
   - the dashboard counts the days down;
   - `/plan` switches modules on and off for free (SS-18);
   - reminders come 7, 3 and 1 days before the end, and on the last day.
7. Before the end, `/billing` shows the picked modules (or a package) and the monthly total.
   "Subscribe" confirms them.
8. **Pays monthly (SS-19):** an invoice on the 1st of each month (the first one: SS-13).
   - At launch: by bKash, typing in the TrxID, and a platform admin checks it (4d).
   - Later: by card or mobile banking through SSLCommerz, once Jantrik's merchant account exists
     (4e).
9. **Read-only:** if the owner has not subscribed by the end of the trial, or an invoice is still
   unpaid 15 days after its due date, the institute becomes read-only. Its owners can still export,
   and paying lifts it at once (part 3, 4c).

**What changes from the 13 Dec plan:**

- **The trial** lasts 15 days instead of 30 (SS-7).
- **Modules are picked at sign-up** (SS-17, SS-18). Only the picked ones are on during the trial,
  instead of every module, and the choice carries over to `/billing`.
- **Monthly only** for self-serve institutes (SS-19). Yearly stays for plans a platform admin
  sets.
- **The first invoice** (SS-13, the owner's choice of 28 Dec). With a 15-day trial, the 13 Dec
  rule ("the rest of the trial's last month is free") could almost double the trial. So the rest
  of that month is billed by days, then the 1st of each month.
- **Sign-up starts from Jantrik's website** (SS-20). That needs a website and the domain.

## Build order, tiers and what must come first

| Step | Part                                                                        | State on 28 Dec 2026                                                                                                                                                                                                                                                                                                                                         | Tier                                                                          | Needs first                                         | Size         |
| ---- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------------------------------------- | ------------ |
| 1    | Demo server (part 1)                                                        | Built ([deploy-demo.md](../deploy-demo.md)); the server is the owner's                                                                                                                                                                                                                                                                                       | C (merged)                                                                    | nothing                                             | done         |
| –    | Setup checklist, trial banner, `/plan`, locked-module page (phase 2 item 1) | Built                                                                                                                                                                                                                                                                                                                                                        | B (merged)                                                                    | nothing                                             | done         |
| 2    | Module keys and prices (part 4a, backlog S3)                                | 2a merged (#208, 28 Dec 2026); 2b merged (#209, 28 Dec 2026); 2c merged (#211, 28 Dec 2026)                                                                                                                                                                                                                                                                  | C: money (the billing SQL), a migration run as `jantrik_platform` (like #176) | nothing                                             | M, 5–6 days  |
| 3    | System actor (shared, below)                                                | Merged (#212, 28 Dec 2026)                                                                                                                                                                                                                                                                                                                                   | C: definer functions, the platform                                            | nothing                                             | S, 2–3 days  |
| 4    | Trial lifecycle, 15 days, switching modules in the trial (part 3)           | 4a merged (#213, 29 Dec 2026); 4b #214                                                                                                                                                                                                                                                                                                                       | C: exits (`tenant_exits.kind`), a new daily job, a definer function           | 3                                                   | M, 6–7 days  |
| 5    | Plan page, automatic monthly invoices, bKash (4b–4d)                        | 5a (`/billing`, subscribing, the first invoice by days, the monthly job): built, Tier C draft stacked on #214; 5a-2 (the average daily student count): built, Tier C draft stacked on 5a; 5b (paying by bKash, checked by hand; the lift); 5c (the `UNPAID` grace, the invoice SMS) last                                                                     | C: money                                                                      | 2, 3, 4                                             | M, 8–10 days |
| 6    | Self-serve sign-up with the module picker (part 2)                          | 6a (the server side: the code, the token, the request and its steps, the nightly job): built, Tier C draft stacked on 5a-5 (#222); 6b (`/start`, the form's choices, the legal drafts): built, Tier C draft stacked on 6a; 6c (the platform's pages: the sign-up card, the requests page, approve, reject, another trial): built, Tier C draft stacked on 6b | C: auth (a new code purpose, the sign-up token, the session), the platform    | 4 and 5 merged; **the SMS gateway**; **the domain** | L, 9–11 days |
| 7    | Paying Jantrik by SSLCommerz (4e)                                           | Not built                                                                                                                                                                                                                                                                                                                                                    | C: money, new `.env` lines                                                    | 5; **Jantrik's own SSLCommerz merchant account**    | L, 6–8 days  |
| –    | "Start free trial" on Jantrik's website (SS-20)                             | Not built                                                                                                                                                                                                                                                                                                                                                    | none here if the website lives elsewhere; B if this repo gets a page          | the website and the domain                          | XS–S         |

**Tiers:** every PR of steps 2–7 is Tier C. Each is built as a draft and reviewed, then "ready:
#N" goes to the owner, who merges it. Nothing in them is Tier B except a website page, if this
repo builds one. Changes to this plan are Tier A (docs).

Sign-up opens only after step 5. Otherwise the first sign-ups reach the end of their trial with
nothing to subscribe to. bKash payments checked by hand are enough at launch; SSLCommerz can follow.
In total that is about 45–55 build days, plus the reviews.

## What the build needs from the owner

**Before the build starts:**

1. **The go-ahead,** and answers to the open decisions SS-13, SS-17, SS-18 and SS-20. **Given on
   28 Dec 2026:** go ahead, and all four defaults.

**Before sign-up opens** (step 6 cannot go live without these):

2. **The SMS gateway contract,** already the go-live blocker. It sends sign-up codes, trial
   reminders and invoice SMS.
3. **The domain and the production server.** `/start` lives on the app host, and the Turnstile
   keys are issued per domain.
4. **Production Turnstile keys** for that domain.
5. **The prices:**
   - each module's price per student a month;
   - the monthly minimum;
   - packages with their student bands, if wanted (SS-11).

   The build ships with every price at 0 and nothing on sale. Sign-up should not open before the
   prices are set, or the first trials end with nothing to pay.

6. **Jantrik's bKash number** for receipts, and the person on the team who checks bKash claims
   against the statement each working day (4d).
7. **The legal text:**
   - Terms 3.1, "No public sign-up";
   - the wording on fees, the trial and read-only;
   - the custody agreement's "No public sign-up" row ([legal/README.md](../legal/README.md) item 3);
   - the approved Terms, in Bangla and English, shown on `/terms`; until then sign-up stays
     CLOSED.

   They are drafted in the sign-up PR; the owner (or a lawyer) approves them.

8. **Jantrik's website:** where it lives, and who puts the "Start free trial" button on it (SS-20).

**Later, for step 7 only:**

9. **Jantrik's own SSLCommerz merchant account** (trade licence, bank account; weeks of lead time).
   It is not needed at launch: bKash checked by hand is enough.

## Shared: a system actor for platform actions

Every `platform_*` function except the four login functions needs a platform admin's live session
(`app_current_platform_admin_id()`). Sign-up, the trial job and the monthly invoice job act for no
admin.

- **New:** a few narrow definer functions, owned by `jantrik_platform` and run only by the platform
  module (`jantrik_platform_app`). They need no session. Each does one fixed thing and records
  `actor = SYSTEM` with its cause in the platform audit log:
  - `platform_system_register_institute`: the self-serve plan from the settings, and nothing else;
  - `platform_system_lapse` and `platform_system_lift`;
  - `platform_system_generate_invoices`: the same SQL as the admin's button;
  - `platform_system_record_online_payment`.
- `schema-safety.test.ts` gets this list as its only exceptions, next to the login functions.
- **Why it is safe:** none of them takes a price, a status or a module list from the caller. Each
  reads them from the platform settings or the invoice.

### Shared as built: the system actor (3)

**Tier C draft (the owner merges).** Definer functions owned by `jantrik_platform` and the
platform audit log. The mechanism and its first function, `platform_system_generate_invoices`,
whose rules are already fixed (4c: "the existing generation"). No route, no job and no queue:
step 5 adds the monthly job.

- **Database:** two migrations. `platform_actor` + `SYSTEM` alone; then the CHECK on a SYSTEM
  row, the billing SQL moved into an internal helper, `platform_generate_invoices` calling it as
  ADMIN, and the new `platform_system_generate_invoices()` calling it as SYSTEM.
- **API:** `PlatformSystemService` in `src/platform` runs a system function in its own
  transaction on the platform login, with no platform session set.
- **Web:** the platform audit list shows a SYSTEM row as "System" with its cause.

**Decisions** (the owner's go-ahead of 28 Dec 2026; pre-approved defaults):

- **SS-3.1 The actor.** Default: `platform_actor` gains `SYSTEM`, in a migration of its own (a new
  enum value cannot be used in the transaction that adds it); the Prisma enum too. A SYSTEM row
  has `admin_id` NULL, `ip` NULL and its cause in `details.cause`, a fixed key (`MONTHLY_INVOICES`
  for the invoices). A CHECK (`platform_audit_logs_system_actor`) holds exactly that: a SYSTEM row
  has no admin, no ip and a cause. A later system function that needs another shape changes the
  CHECK in its own migration.
- **SS-3.2 One billing SQL for both callers.** Default: `platform_generate_invoices`' body moves
  into `generate_invoices(p_month, p_issued_on, p_ip, p_admin, p_actor, p_cause)`. Its name does
  not start with `platform_`: it needs no session, so schema-safety's rule must not apply to it.
  - It runs as the invoker (no `SECURITY DEFINER`), pins `search_path`, and only
    `jantrik_platform` may run it, so it runs only inside the two definer functions. It is owned
    as `package_snapshot` and `module_needs()` are: by the migration's role, which already owns
    those invoker helpers (EXECUTE for `jantrik_platform` only). Owned by `jantrik_platform`, it
    would break schema-safety's "only `jantrik_platform_app` may run functions owned by
    `jantrik_platform`", which must hold for every definer.
  - It refuses an actor that does not fit (`PLATFORM_BAD_ACTOR`, before anything is written):
    ADMIN needs an admin and no cause; SYSTEM needs no admin, no ip and a cause.
  - It runs only under READ COMMITTED (review round 2 of #212). It locks each institute and then
    reads it, which sees what another transaction committed meanwhile only at that level. At any
    other level it refuses with `PLATFORM_READ_COMMITTED`, before anything is read. The API's
    transactions are READ COMMITTED and check it themselves (MD-31). `platformDbError` does not
    map that key, so it reaches the admin as a logged 500, never a 4xx: it is a server fault,
    which a retry cannot fix.
  - `platform_generate_invoices(p_month, p_issued_on, p_ip)` keeps its signature and its session
    check, and calls the helper as ADMIN.
  - The billing stays word for word: the checks of the month and the date, the locks, the skips,
    idempotency, PER_STUDENT, FLAT and PACKAGE. Only these change: the actor, the audit lines, the
    isolation check, and one skip that holds for SYSTEM alone (`voided`, SS-3.3). An admin's run
    bills as before (the migration's header says how to diff it against `20261228135700`'s).
  - The audit: both platform rows (`INVOICE_ISSUE`, `INVOICES_GENERATE`) take the actor, the admin
    (NULL for SYSTEM), the ip, and `cause` in `details` for SYSTEM. A SYSTEM run's
    `INVOICES_GENERATE` row also names the institutes it skipped as `voided`
    (`details.voidedTenants`, SS-3.3); an admin's row is as before. The institute's own
    `audit_logs` row says `'via', 'platform'` with `platformAdminId` for ADMIN, as before, and
    `'via', 'system'` with no admin id for SYSTEM.
- **SS-3.3 `platform_system_generate_invoices()`.** Default: no parameters. It invoices this month
  in Asia/Dhaka, issued today (the issue date left out, as the admin's button does: today in each
  institute's timezone), as SYSTEM with cause `MONTHLY_INVOICES`, and returns
  `{created, skipped}` like the button. A definer function owned by `jantrik_platform`, EXECUTE for
  `jantrik_platform_app` only (granted before `OWNER TO`), `search_path` pinned.
  - Why it is safe: it takes no price, status, module list or even a month from the caller. The
    most a caller can do is issue this month's invoices before the 1st's job would. It never
    bills what an admin voided until an admin bills that institute again.
  - It is idempotent like the button: a second run creates nothing, and neither does the button
    after it (or it after the button).
  - **A voided invoice (reviews 1 to 3 of #212).** An admin who voids an invoice (a waiver, a
    wrong price) decides when that institute is billed again.
    - A VOID invoice holds the system run off that institute, for the periods it covered, **until
      an admin bills the institute again**. Once a live invoice issued by an admin (the button)
      after the void's `voided_at` exists, that void no longer counts.
    - An invoice the system run issued never lifts a hold. Say an admin issues next month's
      invoice early with the button this month, then voids it. A system run later this month (a
      catch-up run, or for an institute that became due mid-month) then issues this month's
      invoice, a live invoice created after the void, but next month's run still skips the
      institute. The database reads who issued an invoice from its `INVOICE_ISSUE` audit row,
      which is written with the invoice (the platform audit log is append-only). That row has the
      invoice's `created_at` and names the institute, so the audit log's
      `(target_tenant_id, created_at)` index finds it: no column, no new index.
    - Only that row counts: its `created_at` must equal the invoice's (both are the transaction's
      `now()`, also in the older migrations), so an ADMIN row an admin's session writes later
      through `platform_audit`, naming a system-issued invoice, lifts nothing (review round 3,
      defence in depth: such a session could press the button anyway).
    - So voiding, then pressing the button once (for any month), puts the institute back on the
      system run. Without that, a voided year is never billed again by the system, and a retry, a
      catch-up run or a later caller never undoes a waiver.
    - The hold applies when a void overlaps the new invoice's range, as for "already invoiced".
      Yearly invoices are not tied to a fixed month: the run issues 12 months whenever no live
      invoice overlaps. So matching only the void's first month would bill a voided year again
      from the next month.
    - Such an institute is skipped as `voided`, counted in `skipped` like the others. Their ids
      are recorded in the details of the run's `INVOICES_GENERATE` audit row
      (`details.voidedTenants`, in the run's order). No page shows them yet: step 5 does (SS-3.7).
    - Round 2 changed the rule. Round 1's rule had no end: a year voided in March, then the
      institute moved to MONTHLY with the button run for March, was still skipped by every
      system run until December, and the audit named nobody.
    - Only SYSTEM has this branch: the admin's path is unchanged.
    - The owner confirmed this rule on 28 Dec 2026: the automatic run skips a month an admin
      voided; only an admin's button run bills it again.
- **SS-3.4 schema-safety.** Default: a `SYSTEM_PLATFORM` list (today
  `platform_system_generate_invoices` only) is the only exception beside `PRE_SESSION_PLATFORM`
  to "needs a session". A test checks that the `platform_system_*` definer functions are exactly
  the list, and that each is a definer owned by `jantrik_platform`, pinned, run by
  `jantrik_platform_app` only, never asks for a session, and (for this one) takes no parameters.
  The helper is pinned there too: an invoker, run by `jantrik_platform` only. So are its only two
  callers (review rounds 1 and 2 of #212). A caller is found by its body's text, or for a
  SQL-standard body (`BEGIN ATOMIC`, `RETURN`, whose text Postgres does not keep) by its
  dependency on the helper.
- **SS-3.5 The API.** Default: `PlatformSystemService` (`src/platform/platform-system.ts`) runs a
  system function in its own transaction on `PlatformPrismaService.client` with no platform
  session (60 s, as the button's request). `generateInvoices()` returns `{created, skipped}` and
  logs only the counts, never an institute's name or id. No route and no job: step 5 adds the
  monthly job (4c), which calls it. `platform-isolation.spec.ts` still passes: the service is in
  `src/platform` and opens no institute context.
- **SS-3.6 The web.** Default: the platform audit list shows a SYSTEM row as "System" (bn:
  সিস্টেম) with a gear icon, as it shows CLI rows, and its cause as a label: `MONTHLY_INVOICES` is
  "Monthly invoices" (bn: মাসিক বিল); an unknown cause shows its key. The shared
  `PlatformActor` (`ADMIN`, `CLI`, `SYSTEM`) and `PLATFORM_SYSTEM_CAUSES` type the audit entry
  and the API's row (`platform-auth.service.ts`); a db test pins the actors against the enum.
- **SS-3.7 The other four system functions come later, each with the step that defines its
  rules.** Default: `platform_system_lapse` with step 4 (it needs `tenant_exits.kind`, step 4's
  exit change; built in 4a, SS-4a.4); `platform_system_lift` with step 5 (lifting needs a
  payment, part 4; 4a adds no lift, SS-4a.7); `platform_system_register_institute` with step 6
  (sign-up, using step 4's trial settings); `platform_system_record_online_payment` with step 7
  (SSLCommerz). Each adds its function to `SYSTEM_PLATFORM`, its cause to
  `PLATFORM_SYSTEM_CAUSES`, and the cause's label to the audit list.
  - **Step 5's work (the review of #212).** `platform_system_generate_invoices()` bills every due
    institute. Step 5's monthly job runs it on the 1st, and a retry after a failure is safe: a
    second run creates nothing and never bills what an admin voided until an admin bills that
    institute again (SS-3.3). 4c's "subscribing invoices the current month at once" bills one
    institute, so it needs its own per-institute system function, built with step 5.
  - **Also step 5's work (review round 3 of #212):** show admins the institutes a void holds off
    the system run. Today their ids are only recorded in the run's audit details
    (`details.voidedTenants`), and no page shows them. For example, list them on the billing
    page, or name them in the run's audit entry.
- **SS-3.8 Deploy.** Default: `migrate` does not need the API stopped. The previous release calls
  `platform_generate_invoices` with the same arguments and gets the same invoices and audit rows,
  reads the audit log through `platform_list_audit` (the actor as text), and no SYSTEM row exists
  until something calls the system function, which nothing does before step 5's job. No
  deploy.md paragraph.

## Part 1. The demo server

**Built (13 Dec 2026, merged): [deploy-demo.md](../deploy-demo.md).**

**Who it is for:** Jantrik's team and prospects, at `demo.<domain>`. It holds only the four seeded
institutes: Shapla (NCTB school), Alo (coaching), Nurul Uloom (Qawmi) and Darul Huda (Aliya). Staff
sign in with passwords, and nothing real leaves the server.

- **The server:** a separate machine from production, built like the staging plan
  ([staging-deploy.md](staging-deploy.md): same images, compose and Caddy, `NODE_ENV=production`),
  running production's **released** version. No device receiver; no off-site backups (nothing to
  keep).
- **`JANTRIK_DEMO=1`** (a new env line, also a web build argument). With it:
  - The API refuses to start unless the database name ends in `_demo` and `SMS_PROVIDER` is `none`
    or `demo-inbox`. It also refuses any live gateway mode: today every account is sandbox-only,
    and 4e adds live mode.
  - **A "Demo" strip on every page** (bn and en): "Demo: changes are erased every night at 3:00;
    nothing is sent or charged". The pages carry `noindex`.
  - **A "Try Jantrik" page** lists the four institutes and their roles (owner, teacher,
    accountant, guardian) with a "Sign in as" button. The button fills in the public demo phone
    and password; there is no new login path.
  - **Demo locks** keep the shared institutes usable for the rest of the day: setting a password,
    changing a seeded account's role or membership, and the gateway credentials all answer 403
    `DEMO_LOCKED`.
  - Sign-up is off here. Prospects try the ready institutes; sign-up lives on production.
- **Guardians** sign in with a code only. The default is a **demo inbox**
  (`SMS_PROVIDER=demo-inbox`): every SMS, codes included, is kept for 15 minutes and shown at
  `/demo/inbox` for the seeded phones only. Nothing is sent. The inbox also shows off the absent
  and fee SMS. It works only with `JANTRIK_DEMO=1` and a `_demo` database.
- **The nightly reset** at 03:00 Dhaka (a host cron, `deploy/demo/reset.sh`):
  1. Build `jantrik_demo_next`: migrations, institute types, the demo seed. The seed's dates follow
     today, so a fresh seed every night keeps "today's attendance" current. A frozen copy would go
     stale.
  2. Stop the API, worker and web (seconds). Rename the databases. Flush the demo Redis (sessions,
     codes, queues, limits). Start again and drop the old database.
  3. If the health check fails, rename the old database back and let the monitor alert.
  - The seed refuses `NODE_ENV=production` and keeps that refusal. It runs from the build image, as
    in staging Step 9, behind a new guard: `JANTRIK_DEMO=1` and a target database named `*_demo`.
- **Reuses:** the staging plan, the demo seed ([demo-accounts.md](../demo-accounts.md)), the SMS
  provider interface (the e2e outbox provider is the model for the inbox), sandbox-only payments,
  the existing rate and upload limits.
- **New:** the flag and its start-up checks, the strip, the try page, the locks, the inbox provider
  and page, the reset script and its guard, and the demo Caddy site. **Size M**, in 2 PRs: the app,
  then the deploy files. Then half a day of server setup by the owner.

## Part 2. Self-serve sign-up

**The flow** is `/start` on the app host: Bangla first, light, the v3 kit. The Turnstile script
loads only at the phone step, as on the admission form, to stay inside the performance budget.

1. Phone and Turnstile → a code. This is a new purpose, `signup`, with its own Redis key, MAC input
   and SMS text, so it can never be used as a login code.
2. The code → a **sign-up token**: 30 minutes, `typ: signup-phone`, never an access token (the
   admission phone token's pattern).
3. The form asks for:
   - the person's name;
   - the institute's name (bn and en);
   - the institute type (from `institute_types`, the launch types);
   - a link name, suggested from the name (reserved and taken names are refused, as today);
   - **the modules (SS-17):**
     - CORE is always on, and the type's starting set is ticked: Attendance, Fees, Exams, Notices
       and Documents for every type, plus Hifz, Donations and Boarding for a Qawmi madrasa.
       Admission and Online payments start unticked (the owner's decision of 28 Dec 2026);
     - each module has a line on what it does and its price per student a month (the list prices
       of 4a; packages too, when any are on sale);
   - roughly how many students (optional): for sales, and for the estimate "about ৳… a month after
     the trial";
   - "I accept the Terms" (the version is stored).
4. Submit (Turnstile again, a honeypot field, the form ticket's 15 s – 2 h window) runs these steps
   in order:
   1. Write a `signup_requests` row first: phone hash, IP, chosen values, state.
   2. Find or create the user (the existing definer function).
   3. `InstituteProvisioning.create` (`src/tenancy`). It gets two new options: the owner's
      membership starts **ACTIVE** (the phone is proven, so there is no invitation step), and
      **the picked modules are on**. Today's `modules` input carries them; the module keys are
      checked against the list, and CORE is added. The `onboarding_progress` row is written as
      today.
   4. `platform_system_register_institute`: the trial plan from the settings (part 3). It reads
      the modules from the institute, never from the caller.
   5. Sign the owner in (the normal session after a code) and open `/setup/welcome` (the existing
      wizard).
   - **If a step fails part-way**, the row records how far it got. A nightly job finishes the
     remaining steps, so no institute is left without a trial end, which would mean free forever.
     The platform list shows "self-serve, no plan" until then.

- **The approval switch:** a platform setting `signup_mode` with three values, `OPEN`, `APPROVAL`
  and `CLOSED`, on `/platform/settings` (audited).
  - In `APPROVAL` mode, nothing is created. The proven request waits, and its link name is held for
    7 days.
  - A new platform page, "Sign-up requests", approves a request (steps 2–4, then an SMS: "your
    institute is ready, sign in") or rejects it with a reason.
- **Abuse limits:**
  - Turnstile on every code and every submit, with new actions `signup-otp` and `signup-submit`.
    It fails closed.
  - Codes: auth's per-phone limits (1 a minute; 5 per 15 minutes and 10 a day across purposes). A
    per-address limit of 10 an hour runs before Turnstile. Admission's script spends a budget only
    for a code that is actually sent.
  - **One self-serve trial per phone** (SS-6). A phone that already owns an institute is told to
    sign in instead; a platform admin can grant another trial.
  - At most 3 sign-ups per address a day, and a global daily cap (default 30). Past either one, the
    request goes to the approval queue instead of failing.
  - A small SMS ceiling during the trial (part 3), so a fake institute cannot spend Jantrik's SMS.
  - The platform list gets "self-serve" and "signed up today" filters.
  - `signup_requests` is a platform table (grants only, no RLS). It is classified `JANTRIK` in
    [exit.md](../exit.md)'s table classification. Rejected and abandoned requests are deleted after
    90 days.
- **Reuses:**
  - auth's code storage, single use and per-phone limits;
  - admission's Turnstile verifier, honeypot, form ticket, per-address limiter and spend-on-send
    script;
  - find-or-create user, `InstituteProvisioning`, the link-name rules;
  - the part 5 setup wizard and the platform institute list.
- **New:**
  - the `/start` pages, with the module picker shared with `/billing` (4b), and
    `POST /public/signup/{otp,otp/verify,submit}`;
  - `signup_requests`, the two provisioning options, the sign-up settings and the requests page;
  - docs: auth.md's "No self-signup" rule changes, and the guide and legal text change with it.
- **Size L**, in 2–3 PRs. It cannot go live before the SMS gateway and the domain exist.

### Part 2 as built: sign-up, the server side (6a)

**Tier C draft (the owner merges), stacked on 5a-5 (#222). Built 31 Dec 2026; after 5a-5 merged
in, a sign-up's institute is self-serve from its insert (SS-6a.7), and the security review's two
findings are fixed (SS-6a.8, SS-6a.10). Review round 1 (1 Jan 2027): SS-6a.17 to SS-6a.30; round 2: SS-6a.31 to SS-6a.36; round 3: SS-6a.37 to SS-6a.39.** The first PR of step 6: the server side of sign-up. The `/start` pages are 6b; the platform's sign-up settings and
requests pages (approve, reject, grant another trial) and the "self-serve, no plan" list are 6c.
Sign-up stays **closed** until an admin opens it, so nothing changes for anyone when this merges.
No price in code, no new role, no Docker or deploy change, no real SMS and no real Turnstile (the
memory SMS provider and the fake verifier in every test).

- **Database:** two migrations. `20270101120000_signup_requests`: the enums, the two settings, the
  table `signup_requests` (a platform table: `jantrik_platform` only, no RLS, classified
  `JANTRIK`) with a CHECK per state, and the one-live-request-per-phone unique index.
  `20270101120100_signup_functions`: `signup_request_view` (invoker), seven `platform_system_*`
  definers (the mode, the open, the three steps, the failure, the sweep),
  `platform_set_signup_settings` (an admin's), and the tenants insert policy
  `app_insert_platform_origin` made again with its helper `signup_planned_slug()` (SS-6a.7). No
  role gets UPDATE on `tenants.origin`. Details: [database.md](../database.md) → "Sign-up
  requests".
- **API:** `src/signup` (the routes, the token and ticket, the steps, the nightly job on the new
  queue `platform-signups`), the `signup` code purpose in `OtpService`, two provisioning options,
  `AuthService.loginAfterSignup`, the session delivery shared with the login
  (`auth/auth-delivery.ts`). Routes: [auth.md](../auth.md) → "Self-serve sign-up".
- **Shared:** the form's schema (`signup-schema.ts`), its values and the code's SMS text
  (`signup.ts`).

**Decisions** (Part 2 above is the owner's approved design, 28 Dec 2026; anything it does not say
is a default, owner to confirm):

- **SS-6a.1 The sign-up code** (Part 2). Its own purpose: Redis `otp:signup:<phone>`, MAC input
  `signup:<phone>:<code>`, its own SMS text in the form's language (bn by default), its own
  cooldown. It goes to any Bangladeshi mobile, known or not, and the answer is the same. Its
  budgets (1 a minute; 5 per 15 minutes and 10 a day shared with the login and password codes)
  are spent only by a code that is sent, all or none. Default: `platform_sms_logs` records it
  with the purpose `OTP`, as the other codes.
- **SS-6a.2 The sign-up token** (Part 2). HS256, key HKDF(`JWT_ACCESS_SECRET`,
  `jantrik/signup-phone/v1`), `typ: signup-phone`, audience `jantrik-signup`, a `jti`, 30
  minutes, in the `X-Signup-Token` header. Never an access, refresh or admission token, and none
  of those is one (tested both ways).
- **SS-6a.3 Abuse limits** (Part 2; the numbers not in it are defaults). Per address: 10 code
  requests an hour, counted before the mode and Turnstile (Part 2); 30 code checks per 15 minutes
  and 10 submits an hour (defaults). Turnstile actions `signup-otp` and `signup-submit`, failing
  closed; the honeypot `website`; the form ticket's 15 s – 2 h window, its own HKDF key, bound to
  the proven phone. JSON only and refused from other sites, as `/auth`.
- **SS-6a.4 The switch** (Part 2). `signup_mode` is **`CLOSED` by default: the owner's decision
  (31 Dec 2026)** ("Sign-up switch CLOSED by default: confirmed"). Nothing can be signed up before
  an admin opens it, which needs 6c's page or a database change by the owner. It is checked at
  the code and at the submit. `signup_daily_cap` 30 (Part 2),
  0 to 1 000 (default). `platform_set_signup_settings` (an admin's session) audits
  `SETTINGS_SIGNUP`; no route calls it yet (6c).
- **SS-6a.5 The form.** The person's name (1–100); **both institute names required** (2–120;
  default: Part 2 says "bn and en"; `tenants.name` is the Bangla one and the profile gets both);
  the type key (an active `institute_types` row); the link name (the existing rules, reserved
  names refused); the modules (lockable keys, each once; CORE is never sent and always added);
  the students (optional, 1–100 000); the Terms version, which must be the current one
  (`SIGNUP_TERMS_VERSION`, `2026-12-31`; default: the legal text comes with 6b and moves this
  date). A strict object: any other field is refused (a trial length, a status, a price).
- **SS-6a.6 The request** (Part 2). Written first. It keeps the phone's HMAC (key
  HKDF(`OTP_PEPPER`, `jantrik/signup-phone-hash/v1`)), the phone only while the request is live
  (cleared when completed, rejected or abandoned), the address (default: kept on a completed
  request too, for the per-address count and abuse review, until the person is forgotten 90 days
  on, SS-6a.25), the form's values, the state and how far it got, the attempts and the last
  error's code (never a message).
- **SS-6a.7 The steps** (Part 2's order). 1. the request; 2. the person
  (`app_find_or_create_user`; an existing person's names are never changed; default: a name with
  Bangla letters is also their Bangla name); 3. the institute (`InstituteProvisioning.create`
  with the request's planned id, the owner's membership ACTIVE with no invitation, the picked
  modules and CORE, the profile's two names, the setup wizard, the institute's own audit entry
  `via: signup`; default: the academic year is the calendar year, as the admin's create); 4. the
  registration; 5. the sign-in and `next: /setup/welcome`. Each step is recorded on the request
  by a system function, and each is safe to run again.
  **The institute is `SELF_SERVE` from its insert** (changed when 5a-5 merged in, 31 Dec 2026;
  default, owner to confirm). 5a-5 records a self-serve
  institute's student levels at each commit and handles a transaction that flips an origin, but
  not a student statement running beside another transaction's flip (SS-5a2.10: "no path flips
  an origin today"). So nothing flips one: step 3 inserts the institute self-serve, and the
  registration never writes `tenants`. The app's role still inserts only `PLATFORM` institutes,
  but for one: the restrictive policy `app_insert_platform_origin` now also passes a `SELF_SERVE`
  row that is the transaction's own institute (its signed context) with the link name a request
  in `USER_READY` planned for that id. `signup_planned_slug()` says which: a `jantrik_platform`
  definer run by `jantrik_app` (no parameter, the context's institute only, nothing of the
  request but that name; the policy is its only user). Only the sign-up's step knows the id (a
  random uuid in the request). `jantrik_platform`'s `UPDATE (origin)` grant, which 4a foresaw
  for this step, is not needed: no role may update the column (4a's pins restored). Until the
  registration the institute is self-serve with no plan row: Part 2's "self-serve, no plan".
- **SS-6a.8 The registration** (Part 2: "reads the modules from the institute, never from the
  caller"). `platform_system_register_institute(request)` takes the request's id alone. It
  re-reads the institute and its plan row under locks and refuses an institute this request did
  not make or one not `SELF_SERVE`. The trial ends on the day the institute was made + `trial_days`
  (its own time zone; review round 1, SS-6a.23: not the registration's day, which the nightly job
  may make days later; default: the sign-up day is day 0, so the owner has the full 15 days after
  it), the SMS
  ceiling is the trial's; a SYSTEM `INSTITUTE_CREATE` row with cause `SELF_SERVE_SIGNUP`. **A plan
  row written before it** (defaults, owner to confirm; the security review of 6a): a row with a
  plan name, a trial end or an owner's choice (`subscribed_at`) is kept (an admin set one after a
  stopped sign-up: billed or ending from it; the owner's `/billing` waits, SS-6a.10), the
  request is completed with no trial, an empty SMS ceiling becomes the trial's, and the audit row
  says `planBefore`. A row of limits alone (`platform_set_limits`: no plan, no trial end) is no
  plan (finding 1: keeping it made a trial that never ends): the institute gets its trial in that
  row, the admin's student limit and SMS ceiling kept, an empty ceiling the trial's (finding 2).
  Anything else not in `TRIAL` is refused. Default: it writes no billing setting-history row (the trial has no price;
  `schema-safety.test.ts` lists it as the exception, and the first price comes with the owner's
  choice on `/billing`, which writes its starting row).
- **SS-6a.9 Signed in once** (default). The token's `jti` is claimed before the steps run and
  kept when they finish (Redis, for the token's life): one try at a time per token, and one
  sign-in (SS-6a.22). Steps that fail free it, so the same token may send the form again. A
  request queued for approval signs nobody in.
- **SS-6a.10 A failure part-way** (Part 2: "the row records how far it got"). The submit answers
  `503 SIGNUP_UNFINISHED`; the same token resumes it, with the request's stored values (default:
  not the new form's). A link name taken or a type gone meanwhile, before the institute is made,
  abandons the request (`409 SLUG_TAKEN`, `422 UNKNOWN_INSTITUTE_TYPE`) and the person may send
  the form again. A failed sign-in after the registration leaves a whole institute; the owner
  signs in with a login code. Default, owner to confirm (the security review of 6a, findings 2
  and 3): until its trial is registered, a stopped sign-up's institute (self-serve, no plan row)
  sends no SMS at all, and its owner's choice on `/billing` is refused (`409 BILLING_CLOSED`:
  `billing_apply_subscription` waits while the institute's sign-up is not `COMPLETED`; the page
  still shows the trial's offer meanwhile). The API's `platformSmsCap` fails closed on a missing
  ceiling, not only on a missing row: a self-serve institute without one (no row, or a row whose
  ceiling is empty, as an admin's plan or limits may leave it) gets 0; only a platform-made
  institute may have none, so an admin who wants a self-serve institute uncapped sets a high
  ceiling. Zero, not the trial's ceiling: that would need the institutes' role to read the trial
  settings, which 4a pins it never does, and the registration (which writes the trial's ceiling
  into the row) follows within minutes or that night.
- **SS-6a.11 The nightly job** (Part 2; the times are defaults). 02:30 Asia/Dhaka on the queue
  `platform-signups`: requests untouched for 15 minutes (a submit may still be running before
  that), 200 a night, the least recently tried first (SS-6a.28), each finished as the submit
  would. It also deletes, expires and forgets (SS-6a.15, SS-6a.25). It logs counts only (a run
  counts only the requests it registered itself, SS-6a.29) and fails the job (BullMQ retries) when
  any request failed.
- **SS-6a.12 The caps** (Part 2). An address's 4th sign-up of the day (Dhaka's day; 3 fixed in
  the function, default) and any past `signup_daily_cap` go to the approval queue
  (`PENDING_APPROVAL` with the reason `ADDRESS_CAP` or `DAILY_CAP`; `APPROVAL_MODE` in that
  mode). Only the requests that went straight through count (default).
- **SS-6a.13 One self-serve trial per phone** (Part 2, SS-6). A phone that owns an institute (an
  ACTIVE owner, or a pending owner invitation, of an institute not deleted; default) is told to
  sign in instead at the code check and at the submit (`409 SIGNUP_SIGN_IN_INSTEAD`). In the
  database, one live request per phone's HMAC; a completed one stays live, so the phone never
  gets a second self-serve trial until a platform admin releases it (`trial_released_at`, 6c).
- **SS-6a.14 Link names** (Part 2: "reserved and taken names are refused, as today"). An
  institute's, an unfinished request's, and one waiting for approval under 7 days (Part 2's
  hold) are refused alike as `SLUG_TAKEN` (default: one answer, so a held name says nothing about
  a request). Default: an admin's create does not see held names (6c may show them).
- **SS-6a.15 Waiting and deletion** (Part 2: rejected and abandoned deleted after 90 days). Rejected
  and abandoned requests are deleted 90 days after their last change. Default: a request waiting
  for approval and untouched 90 days is abandoned (`NOT_DECIDED`), so it is deleted 90 days
  later; a completed request is kept (no phone), as the record of the phone's trial, and its
  person is forgotten 90 days after it completed (SS-6a.25).
- **SS-6a.16 For later.** A `GET` for the form's choices (the types, each module's list price)
  is 6b's, with the pages. The audit page's labels for `SELF_SERVE_SIGNUP` and `SETTINGS_SIGNUP`,
  the settings and requests pages, approving (then an SMS) and rejecting, and the "self-serve, no
  plan" list are 6c's; until then the audit page shows the two as their keys.

**Review round 1 (1 Jan 2027).** Two reviewers (auth and API; the database), no must-fix. Each
choice below is a default, owner to confirm (1 Jan 2027).

- **SS-6a.17 Admission codes under a trial's SMS ceiling** (A1). A self-serve institute's public
  admission codes count against its plan's SMS ceiling (`platformSmsCap`'s rule: the plan's
  `sms_daily_cap`, or 0 without one), as its own SMS do; before, they were outside every cap but
  `ADMISSION_OTP_PER_TENANT_PER_DAY` (300), so a trial with a ceiling of 30 could send 300 a day.
  Round 1 counted the codes in Redis against the ceiling less the day's other SMS; round 2 found
  the two sides could still pass it together, so SS-6a.31 replaces that count: the shares stay
  (`admissionOtpCeilings`: the status page a fifth, the form the rest, so the status page keeps a
  cap of its own), and every SMS of the day counts. Past it the form's code is `429` with
  `Retry-After`, as the per-institute ceiling answers; a status code is silently not sent. A
  platform-made institute is unchanged, whatever ceiling an admin set.
- **SS-6a.18 Names** (A2). Every sign-up name, the platform's institute name and its owner's two
  names (`displayNameSchema`, `names.ts`): no control character (NUL, a newline, a bell, a tab),
  no direction override or isolate, no invisible character (`nameHasHiddenText`: every format
  character and, since round 2, every default-ignorable code point but ZWNJ and ZWJ, which Bangla
  needs; the Hangul and braille blanks; and, since round 2, no run of more than 4 combining marks,
  SS-6a.32); trimmed, runs of spaces made one; at least one letter (`\p{L}`). A refused name is
  `422 SIGNUP_INVALID`, never a `500` (a NUL used to reach the database). The function and the
  table refuse exactly what the schema refuses (`signup_name_hidden`, each name alone; checked
  for every code point, SS-6a.32; no letter rule there: a letter class in the database follows
  its locale).
- **SS-6a.19 Signed in only if the sign-up made the person** (A3). Step 2 records
  `user_created`: true when no account had the phone before it. Only then does the submit sign
  in (`201 CREATED`, as before). A person who had an account (a teacher elsewhere, a guardian…)
  gets the institute made and `201 { outcome: 'CREATED_SIGN_IN', next: '/login', tenant: { slug }
}`, with no session, no cookie and no token: their account may have a password, which a sign-up
  code must not pass over. 6b's page says the institute is made and sends them to the sign-in
  page (a login code, or their password), where the new institute is theirs. A retry after a
  person was made but not recorded finds them and counts them as found (the safe side: a login
  code then).
- **SS-6a.20 A retry after step 3 resumes** (A4). From step 3 the phone owns the institute its
  sign-up made, so the owner check (at the code check and at the submit) sent a retry away with
  `SIGNUP_SIGN_IN_INSTEAD` while the institute had no trial. `platform_system_signup_resumable(phone
hash)` names the institute of the phone's unfinished request; the check passes over that one
  institute (any other still sends the phone to sign in), and the retry finishes it.
- **SS-6a.21 Closed means no token** (A, nit). `/public/signup/otp/verify` answers `403
SIGNUP_CLOSED` in `CLOSED` too, before the code is checked (the code is not spent).
- **SS-6a.22 One try at a time per token** (A-M8). The token's `jti` is claimed before the steps
  (SS-6a.9), so submits at once with one token run them once: one `201`, one session; the others
  `401 SIGNUP_TOKEN_INVALID`.
- **SS-6a.23 The trial from the day the institute was made** (B-S1), SS-6a.8.
- **SS-6a.24 A failed try never abandons a request whose institute is being made** (B-S3). Two
  ways were offered: check the caller's claim in SQL, or hold the request while the institute is
  inserted. Chosen: the hold. `signup_planned_slug()` (the insert policy's helper) is `VOLATILE`
  and reads the request `FOR KEY SHARE`, so the insert's transaction holds it until it commits;
  `platform_system_signup_failed`'s `FOR UPDATE` waits, then its check sees the institute and only
  counts the try. It closes the race for every caller and every code, with no new trust in the
  caller; a check of the claim alone would still depend on timing.
- **SS-6a.25 The person forgotten 90 days on** (B-S4). The nightly sweep clears a COMPLETED
  request's three names, its address and the user's id 90 days after `completed_at`, and sets
  `forgotten_at` (CHECKs: only a COMPLETED request, and then none of them left). What stays, and
  what 6c's requests page sees of an old sign-up: the state, the institute's id, the link name,
  the type, the modules, the student count, the Terms version, the dates, `user_created` and the
  phone's hash (one trial per phone holds; the phone itself was cleared at completion). 6c shows
  the institute's own name from the institute.
- **SS-6a.26 A sign-up code's phone masked in the platform SMS log**. A sign-up code goes to
  anyone who asks; its `platform_sms_logs` row keeps `+8801dXXXXXddd` (the operator digit and the
  last three), which `platform_sms_logs_phone_bd_format` allows for an `OTP` row only. A login
  code's row and every other row keep the whole phone. Nothing reads the column; the cost needs
  the segments only.
- **SS-6a.27 The insert policy wants a TRIAL** (B-N1): a `SELF_SERVE` institute the app inserts is
  `TRIAL` and not suspended, as the registration needs; reserved link names are refused in the
  function too (B-N2, the same list as `RESERVED_SLUGS`, each tested); a partial index finds an
  institute's unfinished requests (B-N3, `/billing`'s check).
- **SS-6a.28 The sweep's order** (B-N6): least recently tried first (`updated_at`), so a request
  that keeps failing does not hold the others back past the 200.
- **SS-6a.29 The nightly's counts** (A, nit): a run counts only the requests it registered
  itself; runs at once no longer each report the same ones.
- **SS-6a.30 Kept as they are** (stated defaults). The phone's hash is keyed by `OTP_PEPPER`
  (HKDF): rotating the pepper resets one trial per phone for every earlier sign-up (B-N7; a
  rotation is rare and on purpose). A `DISABLED` owner membership is no owner: that phone may
  start a new trial (A, nit). For 6c (B-N5): a request waiting for approval holds its link name
  for 7 days only; after that another sign-up may take it, so an approval must check the name
  again (the open's `SLUG_TAKEN`) before it makes the institute. **Done in 6c** (SS-6c.4).

**Review round 2 (1 Jan 2027).** The same two reviewers: no must-fix, three should-fixes and
nits. Each choice below is a default, owner to confirm (1 Jan 2027).

- **SS-6a.31 Every SMS of the day under the ceiling** (A, should-fix 1). On any day a self-serve
  institute's SMS of every kind (its own, the form's codes, the status page's codes) never pass its
  plan's ceiling, in any order and at once: before, its own `queue()` counted only rows already
  written and a code's row was written later by its job, so 6 status codes, 24 own SMS and 5 form
  codes sent 35 under a ceiling of 30 (and 34 or 54 in other orders). A code is now sent only if
  both hold: its side's count is under its share (`admissionOtpCeilings`, in Redis as before), and
  the day's SMS that count (queued or sent, the codes included) + 1 ≤ the ceiling. Of the two ways
  offered, the code's `sms_logs` row is written as it is issued (`platform_system_admission_code`,
  QUEUED, the code masked) and its job sends it and marks that row; `queue()` adding the Redis
  counters was not chosen: Redis and the database cannot be read in one step, a count of codes
  issued includes the ones already logged, and four other services count the day's SMS
  themselves. The definer takes the lock `queue()`, `queueAll()`, `releaseHeld()` and
  `recordOutsideCap()` already take (`pg_advisory_xact_lock` on `'sms:' || id`), then reads the
  ceiling and the count, then inserts: own SMS and codes at once wait for each other, so no
  overshoot under a race. It runs in one transaction with the code's Redis budgets, spent after it
  (a limit of 0 when the database found no room): a code they refuse leaves no row, and a full
  day spends no budget. A code whose job is lost stays QUEUED and counts that day (the safe side).
  The form's `429` may now reflect status codes sent (the day is full of them): a small oracle,
  accepted. `jantrik_platform` may insert only a queued admission code's row (those columns and
  the policy `platform_admission_code`); it reads no phone or body. Platform-made institutes are
  unchanged. `platform_system_sms_ceiling` (round 1) is gone. Round 3: a day full before any form
  code answers the form `Retry-After: 86400` exactly (the share's whole window); this is inside
  the same accepted oracle, so no change.
- **SS-6a.32 Names: default-ignorables and stacks of marks** (A2 nits). `nameHasHiddenText` also
  refuses every default-ignorable code point but ZWNJ and ZWJ (U+034F, the variation selectors
  U+FE00–FE0F and U+E0100–E01EF, U+17B4/17B5, the Mongolian selectors…, which passed) and a run of
  more than 4 combining marks (a letter with 119 passed). Real Bangla passes: conjuncts, a vowel
  sign with candrabindu and a nukta (3 marks), the joiners. The database refuses exactly the same
  (`signup_name_hidden`, used by the CHECK and the open function on each name alone, so a run
  across two names is none): PostgreSQL's regexes have no Unicode properties, so its two classes
  are generated from Unicode 17.0 (Node 24's) and `signup-names.test.ts` checks every code point,
  alone and five times over, against the API's function. The 30 astral format characters the
  round-1 class missed are in it. A Node with a newer Unicode fails that test until a migration
  makes the class again (stated, so it is a reminder and not a surprise).
- **SS-6a.33 A sign-up's institute made now, in Asia/Dhaka** (B, should-fix 3). `jantrik_app` may
  insert `tenants.created_at` and `timezone`, and the trial counts from the day the institute was
  made in its zone: a `created_at` a year ahead gave a trial ending 2028-01-16, another zone moves
  the day by one. The insert policy now wants `created_at <= statement_timestamp() + 1 minute`
  (the slack: Prisma fills `created_at` from the API's clock as it sends the insert, a few
  milliseconds after the statement's start) and `timezone = 'Asia/Dhaka'`, the only zone at launch
  (an institute elsewhere is a later decision, with its own migration). The registration counts
  from `least(created_at, now())`, so no value of `created_at` gives a trial a day longer.
- **SS-6a.34 Small fixes** (B nits). Step 2 on a forgotten request (its user cleared) is refused
  like any finished one (`IS NOT DISTINCT FROM`). `signup_planned_slug()` can be called directly by
  any `jantrik_app` transaction in the planned institute's context: it holds that one request (its
  steps wait) and learns the link name it would insert; only the sign-up's own step has that
  context, so no change (documented beside the function and in `database.md`).
- **SS-6a.35 For 6b: the words of `CREATED_SIGN_IN`** (A3). A person made by an earlier try that
  stopped before step 2 was recorded is counted as found (SS-6a.19) and told to sign in too, so
  6b's page must not say "you already had an account"; it says what is true for both, e.g. "Your
  institute is ready. Sign in with a login code." No code change.
- **SS-6a.36 For the owner: a sign-up's session gains later memberships** (A3, no change). A phone
  with no account gets a 30-day session from its sign-up, and that session gains any membership
  the phone receives later (an invitation to another institute), as a login code's session does
  today.

**Review round 3 (1 Jan 2027).** One reviewer, on round 2's diff: no must-fix, two should-fixes
and nits. Each choice below is a default, owner to confirm (1 Jan 2027).

- **A self-serve institute's code rows, tested masked** (should-fix 1, no code change). Nothing
  checked them: with the code in place of the mask (MMask) every test passed. Now the form's and
  the status page's rows hold `••••••`, no `sms_logs` row holds either code, and the SMS sent hold
  the real ones (`admission-trial-ceiling.e2e-spec.ts`).
- **SS-6a.37 The Unicode check on any Node** (should-fix 2). `.nvmrc` and the images say Node 24,
  which may move to a newer Unicode, and `engines` allows 22, so an exact check could fail
  unrelated PRs. On any Node, `signup-names.test.ts` checks that every code point the database
  refuses, the API refuses too (else a name the API accepts fails at the table, a 500): it holds
  on a newer Unicode and fails on an older one. Exact parity is checked only when Node's Unicode
  is the one the classes were made from, named in `signup_name_hidden`'s comment (17.0);
  otherwise that test is skipped and says which version it found and that a migration should make
  the classes again. Node is not pinned; CI and Docker are unchanged.
- **SS-6a.38 Made now, never on a later Dhaka day** (nit). An insert at 23:59:30 Dhaka with a
  `created_at` of 00:00:20, inside the minute's slack, passed the policy, and a registration run
  after midnight then counted the trial from the next day. The policy now asks
  `signup_made_now(created_at, statement_timestamp())`: within the minute, and on no later day in
  Asia/Dhaka than the statement's. An insert sent across midnight by an API whose clock is ahead
  may be refused: that step answers 503 and the retry resumes.
- **SS-6a.39 A code's job never sends twice** (nit, from before round 2). A job run again (a
  stalled one) on a row already SENT sent the code again. It now sends only while its row is
  QUEUED, as `prepare()` does for the other SMS. Platform-made institutes get the same check
  once the first run has written their row.
- **Open for the owner (no change): the public can fill a trial's day with codes.** About 6
  phones can take a trial's whole day (24 form codes and 6 status codes of 30), and then the
  institute's own SMS (attendance among them) find no room that day. The admission codes' own
  budget allowed this before (P3-D).

**Tests:** `signup-requests.test.ts`, `schema-safety.test.ts`, `trial-lapse.test.ts`,
`exit-classification.test.ts` (db); `otp.service.spec.ts`, `signup-tokens.spec.ts`,
`platform-system.spec.ts`, `exit-queues.spec.ts` (API unit); `signup.e2e-spec.ts` (the whole
flow in each mode, the caps, one trial per phone, the form's refusals, the honeypot, ticket and
Turnstile, the per-address limit, the purposes and the tokens kept apart, a failure after each
step and the nightly job finishing it, the 90-day deletion; review round 1: a person who had an
account is not signed in, a retry after step 3, the names, Turnstile's actions, four submits at
once, the masked log row, overlapping nightly runs; round 2: a teacher's retry after step 4 is
still not signed in, M14); `admission-trial-ceiling.e2e-spec.ts` (SS-6a.17; round 2, SS-6a.31:
the three orders and own SMS and codes at once each stop at 30, the status page's fifth, M5;
round 3: the masked rows, MMask, a job run again sends nothing); `signup.test.ts`, `names.test.ts`
(shared); `signup-names.test.ts` (db, every code point; round 3: one direction on any Node). Review round 1's database tests: the open's lock with two
connections (the same phone, an address's 4th, the daily cap, one link name), a failed try during
the institute's insert, the trial's day, `user_created`, the resumable institute, the names and
the reserved link names, the forgetting, the sweep's order, the SMS ceiling, the index and the
masked log row. Round 2's: the admission code's row and its room, the insert made now in
Asia/Dhaka and the trial never from a later day, step 2 on a forgotten request, the resumable
request among another phone's newer one (M9), the names. Round 3's: `signup_made_now` at Dhaka's
midnight, and the policy's call of it.

### Part 2 as built: the /start pages (6b)

**Tier C draft (the owner merges), stacked on 6a (#224). Built 1 Jan 2027.** The second PR of
step 6: the public pages on the app host, `/start`, in Bangla first with English, light first, in
the v3 kit. They use 6a's three routes as built, and one new read-only route for the form's
choices. Sign-up stays **closed** until an admin opens it (6c's page), so nothing changes for
anyone when this merges. No price in code, no new role, no migration, no `.env` line.

- **The steps:** the phone with Turnstile (`signup-otp`) → the code (`one-time-code`, numeric) →
  the form (loaded only when that step is reached: the person's name, the institute's two names,
  the type, the link name, the modules, the students, the Terms) → the submit with Turnstile
  (`signup-submit`), the honeypot `website` and 6a's form ticket. Each step's heading takes the
  focus.
- **API:** `GET /public/signup/options` (SS-6b.1).
- **Web:** `src/app/(public)/start`, `lib/signup.ts` (the steps and the outcomes, on the first
  load) and `lib/signup-form.ts` (the form's half, loaded with its step: the values, the starting
  set, the link name, the checks, the estimate; both pure and tested), the module picker shared
  with `/billing` (`components/billing/module-picker.tsx`), admission's Turnstile box made shared
  (`components/turnstile.tsx`, with its loading and failed states).
- **Shared:** the link-name rules without zod (`slug.ts`: the format, the length,
  `RESERVED_SLUGS`, the suggestion), `SignupOptions`, the Terms' new version.

**Decisions** (Part 2 is the owner's approved design; SS-17 and SS-20 are the owner's of 28 Dec
2026; everything else here is a default, owner to confirm, 1 Jan 2027):

- **SS-6b.1 The form's choices** (6a's SS-6a.16 left this `GET` to 6b). `GET
/public/signup/options`, no login: `open` (OPEN and APPROVAL alike: the page never says which,
  nor any cap), the active institute types with each one's starting set, the list's module prices,
  minimum, billing models and the packages on sale (the offer `/billing` reads,
  `platform_system_billing_offer`, without its version), and the Terms' version. 60 a minute per
  address, a count apart from the code's; `Cache-Control: public, max-age=60` on an answer only
  (the handler's own refusals are `no-store`, review round 1; those made before it, none, which no
  cache stores: docs/auth.md); no institute, phone or cap in it. Default.
- **SS-6b.2 Where the starting sets live** (SS-17's sets, the owner's). Nowhere in the code had
  them, so they are kept once, with the institute types' reference data
  (`INSTITUTE_TYPES[].signupModules`, `packages/db`), and the options route reads them there. SS-17
  calls them "a platform setting": a page for an admin to change them is not built (6c or later).
  Default.
- **SS-6b.3 The type sets the ticks.** Picking a type ticks its starting set (CORE is always on,
  shown ticked and fixed); what the person ticks or unticks themselves stays so with any type
  (SS-6b.14). `/start?type=<key>` (SS-20) picks the type when it is an active one. Default.
- **SS-6b.4 Prices at ৳0** (the brief's default). While nothing is priced (every list price and the
  minimum at 0, no package on sale: the offer's `onSale` false), no price line and no estimate. Once
  something is priced, each module shows its price per student a month (৳0: "free"), the packages on
  sale show with their bands, and the estimate "about ৳… a month after the trial" appears for a
  student count above 0: build your own at the list's prices through `billingMonthly`, the
  function `/billing` uses, only when the models allow modules and the total is above ৳0.
- **SS-6b.5 The link name** is suggested from the English name with the existing rules (moved
  without change to the zod-free `slug.ts`) until the person edits it. No live availability check
  (an oracle); a taken name is refused at the submit, shown on the field, every value kept.
  Default.
- **SS-6b.6 The token** lives in the page's memory only (never storage, a URL or a log). An expired
  one (`401`, or past its 30 minutes by the page's clock) sends the person back to the phone step
  with every value kept; a new code gives a new token, and the same form is sent. A `503
SIGNUP_UNFINISHED` keeps the token: "saved, try again", and the retry resumes (6a's stored
  values). Default.
- **SS-6b.7 The outcomes' words** (Part 2; SS-6a.35). `CREATED`: the session adopted as a login's
  (`AuthClient.acceptLogin`), then `/setup/welcome`. `CREATED_SIGN_IN`: "Your institute is ready.
  Sign in with a login code." and Sign in. Waiting for approval, whatever the reason: the request is
  received and an SMS will follow. `SIGN_IN_INSTEAD`: this number has already had its free trial;
  Sign in. Closed: one line, nothing asked. Default.
- **SS-6b.8 No session restore on `/start` and `/terms`** (as `/apply`): no `/auth/refresh` call
  there; a `CREATED` answer's session is the only one the page takes. Default.
- **SS-6b.9 No trial length on the page.** The options carry no `trial_days`, so the page says
  "free trial" without a number. Default.
- **SS-6b.10 The Terms link** opens `/terms`, a small public page with the version, which says the
  text is being finalised. The owner's item 7 (the legal text) puts the approved text there before
  sign-up opens; until then sign-up stays CLOSED. Default.
- **SS-6b.11 Playwright opens sign-up in its own database only.** No platform route sets
  `signup_mode` before 6c, so the e2e global setup sets it `OPEN` on `jantrik_e2e` after the seed;
  the closed page is tested with the options answer mocked. Default.
- **SS-6b.12 The legal drafts** (the owner's item 7): Terms 3.1, the fees, trial and read-only
  wording (section 9), and the custody agreement's "No public sign-up" row, each marked **draft,
  owner to approve**; `SIGNUP_TERMS_VERSION` moves to `2027-01-01`.
- **SS-6b.13 The phone step on the first paint.** The phone and code steps need none of the
  options, so the server's HTML shows the number field and the options load meanwhile; only the
  form waits for them (a failure there offers another try). When sign-up is closed, the phone step
  shows until the options arrive (about when the page becomes interactive), then the closed line
  replaces it; a number sent meanwhile is refused by the code route (`SIGNUP_CLOSED`), which shows
  the same line. Waiting for the options first cost about 0.4 s to interactive. Knowing the
  options on the server instead (review round 1, B11) is not built: the web server has no way to
  the API in production. Caddy sends `/api` to the API, the image holds no API address (plan C,
  PC-1) and the web service's only setting is `JANTRIK_BOOT_REFRESH`, so it would take a new
  setting on the web service (`http://api:4000` in `deploy/docker-compose.prod.yml`: a deploy
  change, not this step's to make) and the web's first server-side call to the API. Those calls
  would all come from one address, the web server's, under the options' 60 a minute (Next's cache
  of a minute would keep them to one). The owner decides (SS-6b.21). Default.
- **SS-6b.14 Another type keeps the hand ticks** (review round 1, B15): a type picked ticks its
  starting set, plus the modules the person ticked by hand, less those they unticked by hand; a
  module ticked again by hand is on with any type. Default.
- **SS-6b.15 The options kept 5 seconds in the API** (A5): the same answer for everyone, so the API
  reads the database for it at most every 5 seconds (`ShortMemo` by the clock; the callers of a
  moment share one read; a failed read is not kept). A changed mode or price is in the API's
  answer within 5 s, and in a browser that kept the last one within its minute. No settings row:
  closed, nothing priced, still `200` (A4: fails closed). Default.
- **SS-6b.16 The Terms changed under the form** (A6): a submit refused on `termsVersion` unticks
  the box and asks the API for the options again (past the browser's minute). Submit waits for
  them; if that fails, the form says so with Try again (review round 2), so the next submit names
  the new version, never the old. The person reads the Terms and ticks again. The token and every
  other value stay; nothing reloads. What the refusal catches: a form whose options differ from
  the API's (options from before a change). What it does not catch: `/terms` differing from the
  API. `/terms` shows the web build's `SIGNUP_TERMS_VERSION` and the form sends the API's (from the
  options), so during a deploy (the API new, the web still old) a person can read the old text
  and send the new version. Both are the one constant in `@jantrik/shared`, and a deploy ships
  the two together (one checkout, one `IMAGE_TAG`, started together: docs/deploy.md), so that
  window is the deploy's. Default.
- **SS-6b.17 Leaving asks first** (B16): once anything is typed or picked in the form, leaving the
  page (a reload, closing it, another address) asks first, with the browser's own question, until
  the sign-up ends (made, sent for approval, or any end). The values outlive an expiry, so it
  stays on at the phone step after one. Default.
- **SS-6b.18 The robot check's states** (B10): while Cloudflare's script loads, "Loading the
  check…"; when it fails, or is not there after 20 seconds, "The check could not load" with Try
  again. A script that loads without Cloudflare's API, or a box that cannot be drawn, fails at
  once. A slow script is kept: its box still shows if it arrives, and Try again waits for it; only
  a script that failed is loaded afresh, so never two scripts or two boxes (review round 2,
  `lib/turnstile-check.ts`). "Tick 'I am not a robot'" shows only when there is a box to tick. No
  token, nothing sent. The admission form and its status page show the same. Default.
- **SS-6b.19 No `name` on the phone and code inputs** (B12), nor on `/login`'s phone: a form sent
  before the page's script runs reloads the page with nothing in its address. Autofill keeps
  `autocomplete="tel"` and `one-time-code`. Default.
- **SS-6b.20 The product's name on `/start`** (B7) is the wordmark's: "যন্ত্রিক স্কুল" / "Jantrik
  School" (docs/design.md → Brand). 27 older Bangla texts elsewhere (storage, billing notices, the
  exit, SMS caps, plan limits) name the company "জান্ত্রিক"; whether the app keeps the two names
  (the product and the company) or one is **an open question for the owner**. Those texts are
  unchanged here.
- **SS-6b.21 The options on the server** (B11): not built (SS-6b.13). It needs a way from the web
  server to the API in production: a deploy change and PC-1 revisited. **An open question for
  the owner.**

**Size and speed.** `/start` is 233.8 KB of first-load JavaScript (235.0 KB before review round 1,
which moved the form's half, `lib/signup-form.ts` with `billingMonthly` and the link-name rules,
into the form's chunk), under `/login`'s 246 KB, and has its own budget entry at that figure; the
form (names, type, link name, module picker, packages, Terms), its Turnstile and the module
texts' code load only when the form's step is reached (ahead of it while the code step is idle),
and Turnstile's script only when the number field is reached. Interactive, interleaved with
`/login` on the same build and API (390 px, 4× CPU, slow 4G, a cold cache each run, 5 runs each,
1 Jan 2027): `/start` 3.09–3.25 s at first, 3.09–3.28 s after review round 1; `/login` 3.08–3.16 s,
then 3.11–3.24 s. Like every page on this PC (docs/design.md → Performance budget), both are just
over the 3 s target; `/start` adds nothing measurable to the login page's figure. Measured without
a Turnstile site key (the e2e build), so Cloudflare's script is not in these figures.

**Tests:** `packages/shared/src/slug.test.ts` (the rules' parity with the schema, bad names fixed
in the test, the reserved names, the suggestion); `packages/db/test/signup-requests.test.ts` (the
function's reserved names equal `RESERVED_SLUGS`, both ways);
`apps/api/src/common/short-memo.spec.ts` (one read a moment, again after its time, a failure not
kept); `apps/api/test/signup-options.e2e-spec.ts` (open and closed without the mode's name, the
exact keys, the active types in order with their starting sets, the prices and packages on sale,
60 a minute with the 61st `no-store`, its limit and the code's apart both ways, the 5 seconds,
cross-site refused); `apps/api/src/signup/signup-options.spec.ts` (no settings row, and `OPEN`
without one: closed, nothing priced, with the reader faked, so no test deletes the shared row);
`apps/web/src/lib/turnstile-check.test.ts` (the script put in once; one without the API, or that
failed, forgotten and loaded afresh; a box that cannot be drawn; a slow script: failed at
20 seconds, then its box when it lands, Try again waiting on the same load, one box);
`apps/web/src/lib/signup.test.ts` (the steps, a resume and an
expired token, each answer and failure); `apps/web/src/lib/signup-form.test.ts` (the starting set
per type and the hand ticks across types, the link name, the local checks, the body, the estimate
through `billingMonthly` with cases a plain sum gets wrong); `components/billing/module-picker.test.ts`
(the picker and the bands, with each page's words); `lib/auth/auth-client.test.ts`
(`acceptLogin`); `apps/web/e2e/start.spec.ts` (in Bangla at 390 px: `?type=`, the starting set, no
price line at ৳0, the token in memory only, `SLUG_TAKEN` keeping every value, then `CREATED` to
the setup wizard and `/billing`'s shared picker; closed, without the subtitle; mocked: a wrong
number and a wrong code tied to their fields and focused, the robot check first, the price lines
and the estimate at a priced list, the form's one summary and its checks, the page's clock
expiring the token, a saved sign-up, an expired token, the Terms changed (Submit held while they
load, a failed load with Try again), waiting for approval, and leaving asked about only while the
form is typed in, never over the closed line; a form sent before the script runs on
`/start` and `/login` leaves no number in the address; in English at 1366 px: `CREATED_SIGN_IN`
for a teacher's phone, its words and Sign in; contrast and layout on each).

**For 6c** (from 6b's review), **done in 6c**: the open switch refuses while `/terms` is still the
placeholder (SS-6c.2); the approval page (SS-6c.3 to SS-6c.7). SS-6b.20 and SS-6b.21 are still the
owner's open questions; 6c's flash experiment (SS-6c.11) leaves SS-6b.13 as it is.

### Part 2 as built: the platform side (6c)

**Tier C draft (the owner merges), stacked on 6b (#225). Built 1 Jan 2027.** The third PR of
step 6: the platform's pages for sign-up. An admin opens or closes sign-up, sees the requests, approves or
rejects one that waits, and grants another trial. No price in code, no new role, no `.env` line,
no Docker or deploy change; no real SMS (the memory provider in tests, the outbox in Playwright).

- **Database:** two migrations. `20270101130000_signup_decision_sms_purpose` (the platform SMS
  purpose `SIGNUP_DECISION`, alone: an enum value is used only after its commit).
  `20270101130100_signup_decisions`: on `signup_requests`, who decided and when (`decided_at`,
  `decided_by`), the reject reason, and who granted another trial and why; the admin's definers
  `platform_list_signup_requests`, `platform_approve_signup`, `platform_reject_signup`,
  `platform_release_signup_trial`, `platform_signup_slug_held`; the system function
  `platform_system_signup_released` (the owner check's pass-over); `platform_get_settings`,
  `platform_list_institutes` and `signup_request_view` made again in place (the sign-up settings,
  two list filters, the decision).
- **API:** `PUT /platform/settings/signup`; `GET /platform/signup-requests`, `POST
/platform/signup-requests/:id/{approve,reject,release}`; the admin's create checks held names.
- **Web:** the sign-up card on `/platform/settings`, the new page "Sign-up requests", two filters on
  the institute list, "Grant another trial" on a self-serve institute's page, the audit's labels.

**Decisions** (Part 2 is the owner's approved design; each below says what it is):

- **SS-6c.1 The sign-up card** on `/platform/settings`: the mode (Open, Needs approval, Closed) and
  the daily cap (0–1 000), saved together through 6a's `platform_set_signup_settings` (audited
  `SETTINGS_SIGNUP`). The settings' answer carries both and whether the Terms are published.
  _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.2 The Terms gate.** `SIGNUP_TERMS_PUBLISHED` (`@jantrik/shared`, beside
  `SIGNUP_TERMS_VERSION`) starts `false`; the owner sets it `true` in the PR that puts the approved
  Terms on `/terms`. While it is `false`, any mode but `CLOSED` is refused (`409
TERMS_NOT_PUBLISHED`, "Publish the approved Terms first"); `CLOSED` and the cap are always
  allowed. The gate is the API's (the database does not know the Terms). Tests: the API's e2e turn
  the gate's provider both ways; the API's tests (`apps/api/vitest.config.ts`, so CI's
  `pnpm test` too) and Playwright's API server set `JANTRIK_TEST_TERMS_PUBLISHED=true`, honoured
  only with `NODE_ENV=test` (like `JANTRIK_TEST_TODAY`; refused otherwise, no `.env` line), and a
  test of the closed side turns the gate off itself. The global setup still opens sign-up on
  `jantrik_e2e` directly, as before. The gate closes the public sign-up too (SS-6c.12).
  _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.3 The requests page** lists by state (waiting, the default; rejected; abandoned;
  unfinished; completed), newest first, 25 a page: the dates, the institute's names (a completed
  request's from the institute itself, so a forgotten one shows no person), the type, the link
  name, the modules, the students, the Terms version (an older one marked), why it waits, and the
  phone masked (`01d•••••ddd`: the database masks it, so the API never reads a whole phone for
  the list). Not the person's name: the brief's list does not ask for it, and an approval needs no
  call (the SMS reaches them).
  _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.4 Approve** runs what a submit runs, from the request row only: under the open's lock,
  the request must wait; its link name (or the new one the admin picked, audited as from → to) is
  checked as the open checks it (SS-6a.14, SS-6a.30: a hold lasts 7 days, so a name taken since
  answers `409 SLUG_TAKEN` and nothing changes; the page also marks a waiting request whose name
  is taken now); its type must still be active. The request becomes `RECEIVED` with its
  institute's id, `decided_at` and `decided_by`, audited `SIGNUP_APPROVED`. Before the commit, one
  trial per phone again: a phone that owns an institute now (made for it meanwhile) is refused
  (`409 SIGNUP_PHONE_OWNS_INSTITUTE`, nothing changes; reject it instead). After the commit, 6a's
  steps (`SignupSteps`: the person, the institute with its modules and CORE, the owner ACTIVE, the
  trial) run at once; a step that fails leaves the request where it stopped and the nightly job
  finishes it. Two admins at once: the row's lock and its state, so one institute (the other
  `409 SIGNUP_NOT_WAITING`). An older Terms version is still valid for an approval (shown). The
  phone's released requests are read in the approval's own transaction (no second connection
  while it holds the open's lock). _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.5 The approval's SMS** is sent by whichever run registers an approved request (the
  approval's, the nightly job's, or the person's own retry): one SMS, in the request's language,
  Bangla by default, no price, never "you already had an account": "Your institute is ready. Sign
  in at …/login with a login code." A platform SMS, purpose `SIGNUP_DECISION`, one attempt (as the
  reminders). Its row in the platform SMS log keeps the phone masked, as a sign-up code's
  (SS-6a.26), and only masked (the CHECK refuses a whole phone on a `SIGNUP_DECISION` row); so
  does the reject's. A row kept masked keeps the gateway's error with each run of 6 or more
  digits masked, in the row and the worker's log line (review round 1). A failed SMS, and an
  approval whose steps stop part-way, are logged by their code only (`failureCode`, the error's
  name), never the error's message, which may carry a phone, a name or a link name (the security
  review of 1 Jan 2027). _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.6 Reject** a waiting request: a reason of 3 to 500 characters (free text, as the bKash
  claims' reject), kept on the request until its 90-day deletion (SS-6a.15, unchanged) and in the
  audit (`SIGNUP_REJECTED`); the phone is cleared and the link name free. An SMS without the reason:
  "Your sign-up request was not approved. For help, contact Jantrik." (its contact: SS-6c.13).
  _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.7 Grant another trial** to a completed request's phone: a reason (3–500), audited
  `SIGNUP_TRIAL_RELEASED`, shown on the request; from the request, and from a self-serve
  institute's page when a sign-up made it. Only a completed one (a waiting one is approved or
  rejected; an unfinished one is being finished). The owner check ("sign in instead") passes over
  the institutes of the phone's released requests, so a phone that still owns its first institute
  may start a second; any other institute it owns still sends it to sign in. The reason is
  forgotten with the person (SS-6c.15). _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.8 The institute list:** "self-serve" was there (4a); "signed up today" (a self-serve
  institute made today, Dhaka's day) and "self-serve, no plan" (not a deleted institute's
  tombstone; no plan row, or one with no plan, no trial end and no owner's choice: what the
  nightly job must finish) are new. _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.9 Held names in the admin's create** (SS-6a.14): a link name held by a live sign-up
  request (unfinished, or waiting under 7 days) is refused (`409 SLUG_HELD`, "held by a sign-up
  request; reject it or pick another name"). Checked without the open's lock: a sign-up that takes
  the name in the moment between ends as 6a's `SLUG_TAKEN` does.
  _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.10 The audit page** names `SELF_SERVE_SIGNUP` (the cause), `SETTINGS_SIGNUP`,
  `SIGNUP_APPROVED`, `SIGNUP_REJECTED` and `SIGNUP_TRIAL_RELEASED` in bn and en.
  _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.11 The closed-mode flash** (SS-6b.13): a neutral placeholder until the options arrive,
  with a preload hint, tried and measured; kept only if `/start` is no slower when open. **Tried
  and not kept.** The variant: the phone step, the subtitle and the step line waited for the
  options (a skeleton meanwhile), and the layout asked for `GET /api/public/signup/options` with
  the HTML (`<link rel="preload" as="fetch" crossorigin>`, the page's fetch then sent with
  `same-origin` credentials so the preload is used: one options request per load, as before).
  Interleaved against the current `/start`, both builds served at once against one API (390 px,
  4× CPU, slow 4G, a cold cache each run, 6 runs each, 1 Jan 2027): the number field on screen at
  1.25 s (1.24–1.29) now against 3.44 s (3.38–3.61) with the placeholder, interactive at 3.11 s
  (2.98–3.29) against 3.45 s (3.39–3.62). The ranges do not overlap: waiting for the options
  costs about 0.34 s to interactive and 2.2 s to the field, for a flash only a closed sign-up
  shows. SS-6b.13 stays as built (the phone step on the first paint, the closed line when the
  options say so). _Measured; keeping SS-6b.13 is a default, owner to confirm (1 Jan 2027)._

Added in review round 1 (1 Jan 2027):

- **SS-6c.12 The public sign-up follows the Terms gate.** Until `SIGNUP_TERMS_PUBLISHED`, the
  public sign-up is closed whatever the settings row says: the options answer `open: false`, and
  the code, its check and the submit `403 SIGNUP_CLOSED`. One reader, `SignupService.mode()`,
  serves every public step; an admin's approve, reject and another trial on requests already made
  never read the mode, so they go on. Locally too: `/start` is closed until the owner's PR
  publishes the Terms (the tests take them as published, SS-6c.2).
  _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.13 The reject SMS's contact.** `SIGNUP_HELP_CONTACT` (`@jantrik/shared`), a mobile
  number, empty until the owner sets it in the PR that publishes the Terms; empty, the SMS says
  "contact Jantrik" with no number. With a number, the English SMS is one segment and the Bangla
  two (UCS-2), as today. **The owner's decision (1 Jan 2027):** "keep 'contact Jantrik' until
  the support number setting is filled in with the Terms PR."
- **SS-6c.14 A failed decision SMS** is not shown on the requests page: it is a `FAILED` row in
  the platform SMS log (masked phone, the error's digits masked), which cannot be matched to its
  request (the phone masked, and a rejected request's phone cleared), and no platform page shows
  that log. The guide says so; an approved owner can still sign in with a login code.
  _Default, owner to confirm (1 Jan 2027)._
- **SS-6c.15 A release's reason is forgotten with the person.** The 90 days' forgetting
  (SS-6a.25, the sweep) clears `trial_release_reason` with the names, keeping when and who; a
  release after the forgetting keeps its reason in the audit only (the audit keeps it either
  way, as a rejection's). _Default, owner to confirm (1 Jan 2027)._

**Review round 1** (1 Jan 2027; the DB review found no must-fix, the API and pages review one):
the public sign-up closed until the Terms are published (SS-6c.12, the must-fix); a decision
SMS row masked only, and a masked row's error with its digits masked (SS-6c.5); tests for
approve's open lock, the approval's pass-over of released requests, and "only the run that
registers sends the SMS"; CHECKs so that only a queued request is decided and a queued one goes
on only by an approval; `NO_PLAN` without a deleted institute; the forgotten reason
(SS-6c.15); the approval's released read in its own transaction; words in the pages (the
approval's toast, the owns-institute refusal, the masked phone's hint in Bangla, the card's
refusals); the reject SMS's contact (SS-6c.13). 6b's options test no longer depends on other
files' packages (fixed on 6b's branch and merged in).

**Size.** First-load JavaScript (gzip, `perf/check-budget.mjs`, 1 Jan 2027, after review round
1): "Sign-up requests" 277.0 KB and `/platform/settings` 276.6 KB, under the default 326 KB; the
decision dialog loads only when opened (`first-load.test.ts`). The institute page is at 325.9 of
its 326 KB (324.3 at 5b): its sign-up card is small, and loading it on demand made the page 0.1 KB
bigger (tried and reverted), so it loads with the page. Round 1 first put the card's refusals in
the platform area's shared error words, which took that page to 326.0; they now live in the
settings page's card, and the page is back at 325.9. No budget raised; **the next change to that
page must make room first.** `/start` is unchanged (233.4–234.0 KB; 6b's 233.8).

**Tests:** `packages/db/test/signup-decisions.test.ts` (each function's owner, pinning and grant;
every admin function, the two made again in place and a page no row matches refused without a
session; READ COMMITTED; approve and the steps after it, the list filters `TODAY` and `NO_PLAN`;
its refusals; the name checked again and the admin's pick, audited; a type gone; two approvals at
once, one institute; approve's open lock against a concurrent open of the same name; the 7-day
hold in approve and the list; reject; another trial, then the same phone again, and no released
request before it; the list, masked, a forgotten person never shown, at most 100 a page; held
names; the settings; the CHECKs, only a queued request decided; a release's reason forgotten; a
deleted institute never "no plan"; a decision's SMS row masked only), `schema-safety.test.ts`,
`signup-requests.test.ts` (the sweep's fixture; approve's reserved names are the API's);
`packages/shared/src/signup-admin.test.ts` (the schemas, and the two SMS in both languages, no
price, the reject's contact once set); `apps/api/test/platform-signup.e2e-spec.ts` (the card both
ways under the Terms gate, the public sign-up closed while the Terms are not, the list for a
platform admin only, approve with the steps, the SMS once and a code login, the SMS only from the
run that registers, a name taken meanwhile, the logs carrying no phone, a gateway error's digits
masked, a phone that owns an institute, approve after a release of the same phone, reject,
another trial and a second sign-up, the two list filters, the admin's create and a held name),
`src/signup/signup-options.spec.ts` (the options closed while the Terms are not published),
`src/sms/sms.service.spec.ts` (`maskedError`), `config/dev-lan.spec.ts`
(`JANTRIK_TEST_TERMS_PUBLISHED` only under `NODE_ENV=test`), `platform-isolation.spec.ts` (the
platform functions called from `src/platform` only: `PlatformSignups`);
`apps/web/src/lib/platform/signup-requests.test.ts` (a row's name, phone and actions, the inputs,
the refusals in words), `components/platform/signup-decision-dialog.test.ts` (no second click
while a decision is on its way; the reason's box described),
`components/platform/audit-list.test.ts` (the new actions and the cause), `first-load.test.ts`,
`i18n/route-messages.test.ts` (the platform area sends `platformSignups`);
`apps/web/e2e/platform-signup.spec.ts` (an admin of its own sets Needs approval; two people sign up
at `/start` and wait; one approved, its SMS read from the outbox, its owner signed in with a login
code; the other rejected, its SMS without the reason; another trial from the institute's page;
"Signed up today"; the audit's labels; sign-up open again at the end).

## Part 3. The free trial

- **Length:** a platform setting, `trial_days` (default 15, the owner's brief of 28 Dec 2026; any
  value from 7 to 60). It is set at sign-up as today's `trial_ends_on`, which a platform admin can
  still move to extend one trial.
- **The picked modules are on** (SS-17).
- **Switching modules during the trial (SS-18):** the owner switches any module on or off on
  `/plan`, free, until the trial ends.
  - **How:** a narrow definer function, `trial_set_modules(modules)` (as built:
    `trial_set_module(module, enabled)`, one module per call, SS-4b.6). It takes OWNER from the
    signed context and works only while the institute is a self-serve TRIAL. It is audited on both
    sides. `jantrik_app` still has no UPDATE on `tenant_modules`.
  - It replaces "Request a trial" (phase 2 item 1) for self-serve trials. Institutes the platform
    created keep the request.
- **SMS:** the existing ceiling `sms_daily_cap` is set at sign-up from a trial setting (default 30
  a day; held SMS work as today, and the dashboard says why). Login codes are Jantrik's own and do
  not count. At ৳0.30 a segment, a full 15-day trial costs Jantrik at most about ৳150–300.
- **Reminders:** a new daily job at 09:00 Dhaka, built like the exit sweep. It runs at 7, 3 and 1
  days before the end, and on the last day:
  - a dashboard card for owners: "12 days left · Choose your plan", linking to `/billing`;
  - an SMS to the owners: a platform SMS logged in `platform_sms_logs` with a new purpose.
- **The end without a subscription:** from the day after `trial_ends_on`, the institute is
  **read-only, exactly as today's exit** ([exit.md](../exit.md) → Read-only):
  - its owners can read and export; staff and guardians are signed out;
  - SMS are cancelled, devices unlinked, online payments off.
  - **How:** an automatic exit. `tenant_exits` gains a `kind` column (`ADMIN`, `TRIAL_LAPSED`,
    `UNPAID`), and `requested_by` may be empty for the system. `platform_system_lapse` records the
    exit when the trial ends. The existing 00:05 sweep then makes the move, so there is no new
    archive code.
  - **Dates:** export until +30 days; deletable from that day (SS-10).
- **Coming back:** subscribing and paying (part 4) lifts read-only at once.
  `platform_system_lift` runs the existing cancel, which restores the previous status, and then
  activates. Devices and online payments stay off until the owner switches them on (today's X-M
  rule).
- **After the export window:** the platform list shows "lapsed, past delete date". Deleting the
  data is X2b's purge, a platform admin's command, and **never automatic** (X-F stands). Lapsed
  trials pile up until X2b is built; that is fine for some months.
- This replaces decision 6 ("a trial past its end stays in trial") for self-serve institutes
  (SS-15 covers the platform-created ones).
- **Reuses:**
  - `trial_ends_on`, `sms_daily_cap` and the held SMS;
  - the whole exit read-only path: the sweep, `auth_archive_due_exit`, the owner's strip and
    notice, the export (X1), the cancel;
  - activation, `platform_sms_logs`, the dashboard notices.
- **New:** the trial settings, the exit `kind` and system exits, the reminder job and texts, the
  trial card, `trial_set_module(module, enabled)` (one module per call) and its switches on
  `/plan`, and the platform filters. **Size M**, in 1–2 PRs.

### Part 3 as built: the trial lapse (4a)

**Tier C draft (the owner merges).** Step 4 is built in two PRs. **4a** (this one): the self-serve
marker, the trial settings, the exit `kind` with system exits, `platform_system_lapse`, the daily
trial job that lapses trials, and the platform list's filters. **4b** (next): the reminders (the
dashboard card, the SMS 7, 3 and 1 days before the end and on the last day),
`trial_set_module(module, enabled)` (one module per call) and its switches on `/plan`. Every rule
here holds **only for self-serve institutes** (SS-15). Sign-up is step 6, so in 4a no institute is
self-serve yet: nothing changes for any existing institute, and the tests make their own.

- **Database:** two migrations. The columns, enums, CHECKs and grants; then the functions
  (`platform_system_lapse`, the trial settings, and the readers of exits and institutes).
- **API:** the daily trial job in `src/platform` (a BullMQ scheduler, 09:00 Dhaka), the settings
  route, the list's filters. The move to read-only is the exit's existing path.
- **Web:** the settings fields, the marker and filters, "the system" on exits, the cancel
  dialog's note, the owner's strip and notice for a lapsed trial. bn and en.

**Decisions** (the owner asleep on 28–29 Dec 2026: the safest default each, as asked):

- **SS-4a.1 The self-serve marker.** Default: `tenants.origin`, an enum `tenant_origin` with
  `PLATFORM` (the default: every existing row and every institute the platform creates) and
  `SELF_SERVE`. On `tenants`, not on the plan row: part 2 shows "self-serve, no plan" for a
  sign-up that stopped part-way, which has no `tenant_subscriptions` row.
  - Default, owner to confirm: **no login role can set `SELF_SERVE` in 4a.** `jantrik_app` had
    UPDATE on `tenants` revoked already (part 2 of the platform), and a restrictive policy
    (`app_insert_platform_origin`) lets it insert only `PLATFORM` institutes. (A column grant
    without `origin` was tried first: the app's database client names every column that has a
    default, so it would refuse every new institute.) `jantrik_platform` gets no UPDATE on it.
    Step 6's `platform_system_register_institute` sets it (`PLATFORM` → `SELF_SERVE`, once), with
    the grant it needs, in its own migration.
  - The platform's list and institute page show "Self-serve" (bn: নিজে সাইন আপ) beside the
    status.
- **SS-4a.2 The trial settings.** Default: `platform_settings.trial_days` (15; any value from 7 to
  60, SS-7) and `trial_sms_daily_cap` (30, SS-8). Both set on `/platform/settings` in one form
  (`PUT /platform/settings/trial`, `platform_set_trial_settings`), audited as `SETTINGS_TRIAL`
  with both values before and after, as 2b's settings are. **Nothing reads them until step 6's
  sign-up** (it copies them into the new institute's `trial_ends_on` and `sms_daily_cap`), so
  changing them changes no institute.
  - Default, owner to confirm: **`trial_sms_daily_cap` from 0 to 100 a day.** 0 means no SMS
    during a trial; 100 a day for a 60-day trial is at most 6 000 SMS (about ৳1 800 at ৳0.30 a
    segment) per fake institute. A real school that needs more during its trial gets it from a
    platform admin (the institute's limits, as today).
- **SS-4a.3 The exit kind.** Default: `tenant_exits.kind`, an enum `exit_kind`: `ADMIN` (the
  default, every existing row), `TRIAL_LAPSED` (4a) and `UNPAID` (step 5's, added now so step 5
  adds no enum value). `requested_by` may be NULL.
  - A CHECK (`tenant_exits_requester`) holds `(kind = 'ADMIN') = (requested_by IS NOT NULL)`: an
    admin's exit names its admin, and a system exit never names one. Stricter than "NULL only
    for a non-ADMIN kind", in the safe direction: a system exit cannot be passed off as an
    admin's.
  - What reads exits keeps working with no requester and says "the system" (bn: সিস্টেম) where it
    names one: the platform's exit card and history (`platform_institute_exits` joins the
    requester with a LEFT JOIN and returns the kind), the cancel, the owners' notice and strip
    (`auth_my_institute_exit` returns the kind; the dates and "read-only" as before). Exports
    never carry `tenant_exits` (it is `JANTRIK`), and the move to read-only reads no requester.
  - The owners' notice and the read-only strip of a `TRIAL_LAPSED` exit say the free trial has
    ended (instead of "Jantrik will close this institute's access"), with the same export window
    and deletion date. `GET /me/context` gains `readOnlyKind` (the open exit's kind while
    read-only, else null) for the strip; `GET /me/exit-notice` gains `kind`.
- **SS-4a.4 `platform_system_lapse()`.** Default: no parameters; a definer owned by
  `jantrik_platform`, EXECUTE for `jantrik_platform_app` only, `search_path` pinned, in
  `SYSTEM_PLATFORM`; READ COMMITTED only (`PLATFORM_READ_COMMITTED`, as the billing helper).
  - **Lapses** a self-serve institute in `TRIAL` whose `trial_ends_on` is before today and that
    has no open exit. **Skips** a platform-created institute, any other status, a NULL
    `trial_ends_on` (no plan row, or none set), a trial that ends today or later, an open exit.
  - **Today** is the institute's own day (its time zone, Asia/Dhaka for every institute today),
    as the exit dates and the list's "trial ended" filter count it.
  - **Records** a `TRIAL_LAPSED` exit that takes nothing from the caller: `requested_by` NULL;
    the reason "The free trial ended on <date>." (the platform's card shows it; the owners never
    see a reason); `access_ends_on` the run's day, which is the day after `trial_ends_on`, or
    later after a missed run (never in the past); `export_until` 30 days after (SS-10);
    `delete_after` the same day, the first the exit's CHECK allows, as `platform_record_exit`
    defaults it. It meets that function's rules: TRIAL only, one open exit (the partial unique
    index), the 30-day window.
  - **Audit:** for each institute a platform row `INSTITUTE_EXIT_RECORDED`, `actor = SYSTEM`,
    cause `TRIAL_LAPSED`, naming the institute (`target_tenant_id`) and its exit, with the kind and
    the dates; and the institute's own `tenant_exit` CREATE row, `via: system`, as an admin's exit
    writes one. Default: no row for a run that lapses nothing (it runs daily); the run's counts
    are in the job's log line.
  - **Locks:** a quick look first, with no lock: only a self-serve TRIAL institute past its end
    with no open exit is a candidate, so no other institute is ever locked. Each candidate's
    institute row is locked (`FOR NO KEY UPDATE`, as `platform_record_exit` and a plan save take
    it), then read again in a separate statement, so a plan save or exit committed meanwhile
    counts (step 3's lesson).
  - **Returns** `{lapsed: [{tenantId, accessEndsOn}], pending: [...]}`. Idempotent: the exit it
    records is open, so a second run the same day (or any day) lapses nothing new. `pending` is
    every open `TRIAL_LAPSED` exit not yet read-only, those lapsed now among them (review of #213,
    SF1), read as the move decides (`auth_archive_due_exit`, `archiveIfDue`): not cancelled or
    purged, `archived_at` not set, the institute in TRIAL, ACTIVE or SUSPENDED, its access ended
    by its own today. A plain read with no lock; the move locks and checks again. One function
    rather than a second read: the set is read in the transaction that just wrote the lapses, so
    nothing can fall between two transactions, and no second definer needs its grants, owner,
    pinned path and `SYSTEM_PLATFORM` entry.
  - **The move to read-only** is an admin exit's, unchanged: after the function's commit, the job
    lists each institute in `pending` for the 00:05 sweep (`InstituteExitService.track`) and,
    since its access has ended, makes the move at once (`archiveIfDue`: the status, sessions,
    devices, kiosks, gateway, SMS, the dropped queues), as the platform route does for an exit
    ending today. No new archive code. The listing and the move are tried apart, so either
    failing still tries the other. A listing or move that fails fails the job once every
    institute has been tried, so BullMQ's retry makes it a minute later (review of #213, round
    2); one that never runs because the worker stopped after the commit (a lapse is recorded
    once: its exit is open) is made when BullMQ runs the stalled job again. Failing those, the
    next run makes it, and before that the sweep (once listed) or the next sign-in, refresh or
    switch of any member, as for an admin's exit.
- **SS-4a.5 The daily trial job.** Default: queue `platform-trials` (`KEPT_QUEUES`: its one job
  names no institute), scheduler `trial-daily`, `0 9 * * *` Asia/Dhaka, upserted by id (one for
  all instances), built like the exit sweep, in `src/platform`. It runs `platform_system_lapse()`
  through `PlatformSystemService` (its own transaction on the platform login, no session), then
  the move for each institute in its `pending` (SS-4a.4). A failed run is tried twice more, a
  minute and then two minutes later (`attempts: 3`, exponential backoff; review of #213). A run
  fails when the lapse's transaction fails or when any listing or move failed (after every
  institute was tried). The run is idempotent: a retry lapses nothing new and makes the moves
  still pending. So 4b's reminders, which join this job, must be sent at most once a day.
  The job's own log lines carry counts only (lapsed, re-driven, read-only, failures); the shared
  move logs the institute's id, as it does for an admin's exit. 4b adds the reminders to the same
  job.
  - Default, owner to confirm: **at 09:00 a trial is usable until 09:00 on the day after its last
    day** (up to 9 hours more), since nothing makes the exit before the job runs. The brief's
    time is kept (4b's reminders go out at 09:00 with it); an earlier run (say 00:10) would close
    the gap.
- **SS-4a.6 Extending a lapsed trial (an admin's cancel).** Default, owner to confirm: the
  existing cancel restores `TRIAL`; if `trial_ends_on` is still past, the next job lapses the
  institute again: the safe direction (never free forever). So the admin moves `trial_ends_on`
  first (the plan), then cancels the exit. The platform's cancel dialog says so for a
  `TRIAL_LAPSED` exit.
- **SS-4a.7 Lifting.** Default: `platform_system_lift` needs a payment (part 4, step 5), so it is
  not built here (SS-3.7). Until then only an admin's cancel ends a lapse.
- **SS-4a.8 The platform list.** Default: one filter, "Self-serve", with four choices: all
  self-serve institutes; self-serve in trial; lapsed (an open `TRIAL_LAPSED` exit); lapsed, past
  the delete date (that exit's `delete_after` before today). `platform_list_institutes` takes it
  as a last parameter with a default, so the previous release's call still resolves. Each row
  carries the marker and its open exit's kind and delete date ("Trial lapsed" beside the status).
  Step 6 adds "self-serve, no plan" and "signed up today".
- **SS-4a.9 Deploy.** Default: `migrate` does not need the API stopped. The previous release
  creates `PLATFORM` institutes (which the policy allows), reads exits through
  `platform_institute_exits` and `auth_my_institute_exit` (same signatures and columns, plus the
  kind), lists institutes through the same call (the new parameter has a default), and its
  database client never reads the new columns. No exit without a requester exists until the new
  release's job runs. The two functions dropped and made again (the list, the owners' exit
  reader) are made again in the same migration, right after the drop. No deploy.md paragraph.

### Part 3 as built: reminders and switching modules (4b)

**Tier C draft (the owner merges), stacked on 4a (#213). Built 29 Dec 2026** (as below; the
differences from the first plan are marked "As built"). The reminders (the owners' dashboard
card, and the SMS 7, 3 and 1 days before the end and on the last day) and `trial_set_module` with
its switches on `/plan`. Every rule holds **only for self-serve institutes** (SS-15). Until step 6
none exists, so nothing changes for any institute, and the tests make their own. Platform-created
institutes keep today's trial banner and "Request a trial". Not here: sign-up (step 6, which sets
the trial's `sms_daily_cap`), `/billing`, subscribing, paying and lifting (step 5).

- **Database:** two migrations. `platform_sms_purpose` + `TRIAL_REMINDER`, alone (a new enum value
  cannot be used in the transaction that adds it); then the claim table
  `platform_trial_reminders`, `platform_system_trial_reminders()`,
  `trial_set_module(module, enabled)` with its platform audit helper
  `trial_module_platform_audit`, and the grants and policies they need.
- **API:** the reminders in the daily trial job; `PUT /plan/modules` (OWNER); `GET /plan/trial`
  gains `selfServe`.
- **Web:** the dashboard card (the trial banner, for owners only, "Choose your plan"); the switches
  on `/plan`, with a confirm before one is switched off; the platform audit's new cause. bn and en.

**Decisions** (the owner asleep on 28–29 Dec 2026: the safest default each, as asked):

- **SS-4b.1 Which days.** Default: days left is `trial_ends_on` minus the institute's own today
  (its time zone, as the lapse counts it). A reminder goes when it is 7, 3, 1 or 0 (the last day),
  to a self-serve institute in TRIAL with no open exit (an admin's exit means it is leaving: no
  "choose your plan"). A missed run sends nothing for its day; the next due day still sends.
  - Default, confirmed by the owner (owner, 29 Dec 2026): **no catch-up SMS** (a run on day 6
    after a missed day 7 sends nothing).
- **SS-4b.2 The SMS.** Default: a platform SMS, Jantrik's own like login codes: `SmsService` (the
  `sms` queue), logged in `platform_sms_logs` with the new purpose `TRIAL_REMINDER`.
  - **To** every ACTIVE OWNER, at the phone their staff profile holds (the number the platform's
    institute page shows; the platform role reads no `users` row). An owner without one gets none.
  - **Not the institute's:** not in its `sms_logs`, and **not counted against its
    `sms_daily_cap`**. Jantrik pays, as for login codes. The platform's usage page counts it with
    the login codes ("Login codes and trial reminders").
  - **The text:** `trialReminderSmsText` in `packages/shared`, in bn or en by the institute's
    `default_locale` (bn otherwise). It is the institute's language because the platform role
    reads no person's. bn: "জান্ত্রিক: ফ্রি ট্রায়াল আর ৩ দিন বাকি। প্ল্যান বেছে নিন: <link>", and on
    the last day "জান্ত্রিক: ফ্রি ট্রায়ালের আজই শেষ দিন। …". en: "Jantrik: 3 days left in your free
    trial. Choose your plan: <link>". The count is in Bangla digits in bn (`formatCount`, as every
    SMS's counts); the link stays ASCII.
  - **Short:** the institute's name goes in only if it adds no segment. The link is
    `WEB_PUBLIC_URL` + `/plan` when that line is set (the existing line; no new one), else none.
    Without a link both languages fit one segment. With a link, en still fits one; bn is two (a
    Bangla SMS holds 70 characters, and the link alone is about 30).
- **SS-4b.3 At most once a day, across retries and instances.** Default: a claim row per
  institute, `trial_ends_on` and days left (`platform_trial_reminders`), made before any SMS.
  `platform_system_trial_reminders()` inserts each due institute's row with
  `ON CONFLICT DO NOTHING` and returns only the rows it inserted, each with its owners' phones. The
  job sends only those, after the claims' commit.
  - **Why this shape:** it is the smallest that claims before sending. A second run, a retry or a
    stalled job's re-run (SS-4a.5) finds the rows and sends nothing. A second instance's insert
    waits for the first's uncommitted row, then does nothing: READ COMMITTED, checked
    (`PLATFORM_READ_COMMITTED` otherwise). Columns on `platform_sms_logs` would not do: the SMS
    worker writes its rows after the send, one per phone, so they cannot claim the day first.
  - **A moved `trial_ends_on`** (an admin extends the trial) is a new key, so the new date's
    reminders go, the same day too if one is due.
  - Default, confirmed by the owner (owner, 29 Dec 2026): **a claimed send that then fails is not
    retried that day**: missing one SMS is safer than sending two. The claim stays when an SMS
    cannot be queued (a failure the job counts; its retry claims nothing new). A reminder is sent in one attempt: a
    gateway error logs it FAILED in `platform_sms_logs`. Login codes keep their three attempts.
  - **The table:** Jantrik's own, with `institute_id` like `tenant_exits` (no `tenant_id`, no
    RLS). Only `jantrik_platform` has rights: SELECT and INSERT. Nothing updates or deletes a row.
    No foreign key: its check would lock each institute's row (`FOR KEY SHARE`) while the claims
    are made. The function inserts only institutes it has just read, and an institute's row is
    never deleted (the purge keeps a tombstone). Exit class `JANTRIK`: kept, never exported.
  - **The function:** no parameters and no session; a definer owned by `jantrik_platform`, EXECUTE
    for `jantrik_platform_app` only (granted before `OWNER TO`), `search_path` pinned; in
    `SYSTEM_PLATFORM`. It locks no institute, only its own new rows. So it cannot deadlock with the
    lapse, the billing run or a plan save. A plan saved meanwhile can at worst remind of the old
    date once. No audit row: it runs daily, the rows are the record, and the job's log line has
    the counts.
- **SS-4b.4 In the job.** Default: `PlatformTrialsService.run` sends the reminders after the lapse
  and the moves: `PlatformSystemService.trialReminders()` (its own transaction, as the lapse's),
  then one `SmsService.send` per owner.
  - **Failures:** a failed claim counts one failure (nothing was claimed, so the retry claims and
    sends). Each SMS that cannot be queued counts one. Any failure fails the job after the run, so
    BullMQ retries it (`TRIAL_DAILY_JOB_OPTS`); the claims make the retry safe.
  - **Nothing stops the rest:** one institute's failure stops none of the others. A failed lapse
    no longer stops the reminders either: it is counted, and the job still fails for its retry.
  - **The log line** carries counts only: lapsed, re-driven, read-only, institutes reminded, SMS
    queued, failures.
- **SS-4b.5 The dashboard card.** Default: the existing trial banner, so there is never a second
  one. For a self-serve trial it shows **to owners only**; admins of a platform-made institute
  keep seeing it, as today. It reads "Free trial: N days left" with "Choose your plan", every day
  of the trial, the count through `formatCount`. `GET /plan/trial` gains `selfServe`
  (`tenants.origin`, which the app's role reads).
  - Default: `/billing` does not exist yet, so "Choose your plan" opens `/plan` until step 5 builds
    `/billing`.
  - As built: after the last day (before the 09:00 lapse, or while a failed run is retried) a
    self-serve banner says the institute becomes read-only today, its data stays and it can still
    be exported; a platform-made one keeps "contact Jantrik".
- **SS-4b.6 `trial_set_module(module, enabled)`.** Default: a definer, EXECUTE for `jantrik_app`
  only (REVOKE and GRANT before `OWNER TO`), `search_path` pinned. It is scoped by
  `(SELECT app_current_tenant_id())` and `(SELECT app_current_user_id())`, and takes no tenant or
  uuid parameter: only the module (`text`) and its new state (`boolean`).
  - As built (review of #214, round 1): **one module per call.** The first build took the full list
    of modules to be on and switched every other off, and the page built that list from a context
    up to 5 minutes old. So two owners, or an owner and a platform admin's `platform_set_module`,
    undid each other's switch, and the audit named the wrong person. Each call now switches only its
    own module, so every switch stands (tested).
  - Default, confirmed by the owner (owner, 29 Dec 2026): **owned by `jantrik_auth`**. It runs for
    `jantrik_app` in the institute's signed context. `jantrik_platform`'s functions are for the platform login only
    (schema-safety), and a role of its own would need the roles scripts (Docker, deploy), which
    this step may not touch. `jantrik_auth` already makes the one other change an institute's own
    request makes to its standing (the move to read-only). It gets only what this function needs,
    held by a restrictive policy as the archive is (below). Step 5's `billing_subscribe` can share
    it, or both can move to a role of their own.
  - **It refuses:**
    - no person in the context, or a person who is not an ACTIVE OWNER (`TRIAL_NOT_OWNER`);
    - CORE (always on), a key not in `module_key`, or a NULL module or state
      (`TRIAL_BAD_MODULE`);
    - an institute that is not self-serve, not in TRIAL, has no trial end, is past it by its own
      today, or has an open exit (SS-4b.12) (`TRIAL_CLOSED`);
    - a transaction that is not READ COMMITTED (`TRIAL_READ_COMMITTED`).
  - **What it sets:** that one module, on or off; CORE never changes. A call that matches the row
    writes nothing (`changed: false`). A real switch sets the row's `updated_at`, so it stays the
    switch's time (`module_trial_requests` relies on it, P2-1.7).
  - **Lock, then read:** the institute's row `FOR NO KEY UPDATE` first, as `platform_set_module`,
    `platform_record_exit`, a plan save and the lapse take it; then its status, trial end and open
    exit in a separate statement, so a lapse, exit, plan save or switch committed meanwhile counts
    (step 3's lesson); then that module's row `FOR UPDATE`.
  - **What `jantrik_auth` gets:**
    - on `tenant_modules`, SELECT `(tenant_id, module_key, enabled)` and UPDATE
      `(enabled, enabled_at, updated_at)`, under a restrictive UPDATE policy
      (`auth_trial_modules_only`): never CORE, and only while the row's institute is a self-serve
      TRIAL with no open exit whose trial has not ended;
    - SELECT `(tenant_id, trial_ends_on)` on `tenant_subscriptions`;
    - INSERT on `audit_logs` (its columns).

    `tenant_isolation` applies to every role, so it reaches the signed institute's rows only.
    `jantrik_app` still has no UPDATE on `tenant_modules` (tested). As built (review of #214, round
    1): **nothing on `platform_audit_logs`.** The first build granted INSERT there without
    `admin_id` and `ip`, and said it could never write an admin's row. That was wrong: the table
    has no RLS, so any `jantrik_auth` function could write a row with actor ADMIN or CLI (and no
    admin) for any institute. Now the helper below writes the platform's row.

  - **Audited on both sides**, one row per real switch, as `platform_set_module` does:
    - the institute's `audit_logs`: `tenant_module`, UPDATE, the owner as actor, `{module, enabled}`
      before and after, `via: 'trial'`;
    - the platform's, through `trial_module_platform_audit(module, enabled)`: `INSTITUTE_MODULE_ON`
      or `_OFF`, the institute as the target.

    **`trial_module_platform_audit` is the one `jantrik_platform` function `jantrik_auth` may run**
    (EXECUTE for `jantrik_auth` only: no login, not PUBLIC). Why: the platform's log is written by
    its own role, and the row is the helper's, not its caller's. It fixes actor SYSTEM, cause
    `TRIAL_MODULES` and the action from the state. It reads the institute and the person from the
    signed context (`app_verified_context` checks the signature; a forged or stale context raises).
    It refuses a context without either, an institute that is not self-serve, and a module that
    was not switched to that state in the same transaction (its row's `updated_at` is `now()`;
    review of #214, round 2): it trusts no caller that a switch happened. So no `jantrik_auth`
    function can write an admin's or the CLI's row, name another institute, or audit a switch
    that never happened. Its
    name does not start with `platform_`, as `generate_invoices`' does not: it needs no platform
    session, and it stays under the checks of the context-scoped definers. `schema-safety.test.ts`
    names it as the one exception to "only `jantrik_platform_app` runs `jantrik_platform`'s
    functions", and pins `trial_set_module` as its only caller: any other function whose body
    names it, or any object that depends on it (a policy, a column DEFAULT, a CHECK, a trigger's
    WHEN), fails the test, as for the billing helper (review of #214, round 2).

    Default, confirmed by the owner (owner, 29 Dec 2026): **the platform row's actor is
    `SYSTEM`**, with cause `TRIAL_MODULES` and the owner's user id in `details.userId`. No admin took it, and the existing
    CHECK (no admin, no ip, a cause) fits as it is, with no new enum value. The platform's audit
    list shows it as "System" with the cause "Owner's trial switch".

  - **Returns** `{module, enabled, changed}`: the module, its state now, and whether this call
    switched it. `changed` tells the API whether to drop the modules cache.
- **SS-4b.7 Dependencies.** Default: as the platform's switch does. A module on without the module
  it needs (Online payments without Fees, the CRM without Admission) is allowed. It is not billed
  and does nothing until that module is on (SS-2b.10), and `/plan` shows the existing warning.
  Switching Fees off leaves Online payments on, with the warning, as on the platform.
- **SS-4b.8 The route.** Default: `PUT /plan/modules {module, enabled}`, OWNER, with CORE's gate
  as `/plan` has. The body is one module and its new state (`trialModuleSchema`: a lockable module
  key, so never CORE, and a boolean; 400 otherwise). It answers `{module, enabled, changed}`.
  - After a commit that switched it (`changed`), it drops the institute's enabled-modules cache
    (`invalidateModulesAfterCommit`, as the platform's switch does), so a switched-off module's
    routes and pages are refused at once.
  - **Errors:** 403 for staff (the role guard) and for `TRIAL_NOT_OWNER`; 409
    `TRIAL_MODULES_CLOSED` once the trial has ended or while an exit is open. A read-only
    institute gets the read-only refusal (403 `INSTITUTE_READ_ONLY`) before the function runs.
  - As built: the first build's body was the full list of modules to be on; one module per call
    replaced it (SS-4b.6), and the old body is refused (400). A platform-made institute's owner
    gets 409 `TRIAL_MODULES_CLOSED` too (the function's `TRIAL_CLOSED`).
- **SS-4b.9 The switches on `/plan`.** Default: for a self-serve trial not yet ended, the owner sees
  a switch for each module instead of "Request a trial".
  - CORE is shown on and locked. Switching a module on saves at once.
  - Switching a module off asks first, for every module, and says its data stays. Telling cheaply
    whether a module has data is not possible, and the answer would be the same.
  - An admin sees each module's state and "Only the owner can switch modules".
  - Once the trial has ended (or the institute is read-only), the switches are gone, and a
    self-serve institute shows no request button.
  - Platform-created institutes keep `ModuleTrialAction` unchanged.
  - As built: while switching, an off module reads "Off" (not "Not in your plan") and the list
    keeps the modules' order, so a switched module does not jump. Each switch saves only its own
    module, on its own, and the page then reads the context again, so it shows the server's state
    (another owner's or the platform's switches too); the toast names the one module. Each
    switch's accessible name is the module's name alone: `role="switch"` and its checked state
    give the rest (review of #214, round 1). The switches are their own file, loaded only for a
    self-serve trial, so `/plan` weighs the same for every other institute.
- **SS-4b.10 After the trial.** Default: the function refuses once `trial_ends_on` is past (from
  the day after the last day, before the 09:00 lapse too) and in any status but TRIAL, read-only
  included. For a read-only institute the route's read-only refusal comes first. It refuses while
  an exit is open too (SS-4b.12).
- **SS-4b.11 Deploy.** Default: `migrate` does not need the API stopped. The previous release never
  reads a `TRIAL_REMINDER` row (the platform's usage sums every platform SMS regardless of the
  purpose, and nothing else reads that table). It calls none of the new functions, its job sends no
  reminders, and `GET /plan/trial`'s new field is additive. No deploy.md paragraph.
  - A rolling deploy: an SMS worker of the previous release that takes a new reminder job
    (`{to, text, purpose}`) sends it once and logs it as `OTP`, since its purpose was fixed. That
    only matters if a deploy overlaps the 09:00 trial job, and only the label is wrong: the usage
    page sums every purpose.
- **SS-4b.12 An open exit** (review of #214, round 1). Default, confirmed by the owner (owner, 29 Dec
  2026): **no switching while the institute has an open exit**. An admin's exit in its notice period leaves the status
  TRIAL, and the reminders and the lapse already skip such an institute. "Open" is as they test
  it: a `tenant_exits` row not cancelled. `trial_set_module` refuses it (`TRIAL_CLOSED`, so 409
  `TRIAL_MODULES_CLOSED`), and so does the restrictive policy `auth_trial_modules_only`, through
  the `tenant_exits` columns `jantrik_auth` already reads for the owners' notice (no new grant).
  Cancelled, the exit no longer counts. `/plan` still shows the switches (the page does not read
  the exit); a switch then gets the 409, whose message says the trial has ended or the
  institute's access is closing.

## Part 4. The subscription

### 4a. Module keys and prices (the backlog S3 item)

- **New module keys** for ADMISSION, NOTICES, DOCUMENTS and ONLINE_PAYMENTS, as
  [backlog.md](../backlog.md) requires before the first paid invoice. Their `@RequireModule` routes
  and pages move under them. Existing institutes get their rows from a migration run as
  `jantrik_platform`, as the phase 2 keys did (`20261222064700_module_keys_on_for_existing`).
- **Prices for every module.** Only CORE, ATTENDANCE, FEES and EXAMS have price columns today.
  Eleven modules are `UNPRICED_MODULES` (with ADMISSION_CRM, LIBRARY, TRANSPORT and ASSETS since
  20 Dec 2026) and four more are new, so 15 need a price.
  - Default (SS-12): move to rows instead of 15 more columns:
    - `platform_module_prices`: the list price per active student per month, set on
      `/platform/settings` (audited);
    - `tenant_module_prices`: the institute's own price, copied from the list when it subscribes,
      so a later list change does not touch existing customers. A platform admin can still set a
      custom price.
  - The invoice line becomes `MODULE` with its key, and the billing SQL changes once. A future
    module then needs no billing migration.
  - The existing columns are copied into rows and dropped one release later. `UNPRICED_MODULES`
    goes away (a price of 0 means free).
- **A monthly minimum** (SS-11) adds a `MINIMUM` line when the modules come to less. This keeps a
  20-student coaching centre's invoice from being a few taka.
- **Packages as well (SS-11, approved: both models work).** A package is a named bundle of modules
  (e.g. Basic, Standard, Premium) with a flat monthly price per student-count band (e.g. up to 200
  active students, 201–500, 501 and more). Rows again:
  - `platform_packages` (name, its modules, on sale or not) and `platform_package_bands` (the
    band's upper student count and its monthly price);
  - at subscribe, the chosen package and its bands are copied to the institute
    (`tenant_package_prices`), like module prices, so a later list change does not touch existing
    customers;
  - each invoice picks the band from the active students on the day it is issued: one `PACKAGE`
    line, plus a `MODULE` line for any module switched on outside the package (at its per-student
    rate).
  - Which models an owner may choose on `/billing` (per module, packages, or both) is a platform
    setting. The existing `FLAT` plan stays for custom deals set by a platform admin.
  - The owner sets the real prices, bands and bundles later; the build ships with all prices at 0
    and nothing on sale. No price is written in code (the owner, 28 Dec 2026).
- **Built in three PRs, in this order:** 2a, the new module keys; 2b, module prices as rows and the
  monthly minimum, set by a platform admin; 2c, packages.

### 4a as built: the module keys (2a)

**Tier C draft (the owner merges).** The phase 2 keys' pattern (#176, phase2.md → Module keys,
P2-MK). Four values in `module_key`: `ADMISSION`, `NOTICES`, `DOCUMENTS`, `ONLINE_PAYMENTS`.

- **Database:** one migration adds the four values and nothing else; a second redefines
  `platform_set_module` from #176's definition with the four added to its list; a third, run as
  `jantrik_platform`, switches the four on for every institute (a copy of
  `20261222064700_module_keys_on_for_existing`). A fourth and a fifth make the public apply form
  and its submit see the `ADMISSION` switch (SS-2a.4). No table; the RLS checklist does not
  apply.
- **API:** the routes move from `@RequireModule('CORE')` (and `'FEES'`) to their keys.
  `@RequireModule` takes several keys, all needed. `ACCESS_CACHE_GENERATION` goes to 4, as in
  #176: the backfill cannot bump the modules cache, and a list cached before it would lock the four.
- **Web:** nav items, page gates, `/plan` and the locked-module page; the platform's module lists.
  A nav item may need modules besides its own (`needs`: the CRM's follow-ups need ADMISSION), and
  a page may need more than its item (`PageGate needs`: the fees area's online pages need
  ONLINE_PAYMENTS); a missing one hides the item and shows the locked-module page. Exams'
  marksheets needed DOCUMENTS at first; they need EXAMS only since the owner's decision of 28 Dec
  2026 (below).

**Decisions** (the owner's go-ahead of 28 Dec 2026; pre-approved defaults):

- **SS-2a.1 What moves.** Default:
  - `ADMISSION`: cycles, applications, admission tests, merit and offers, result SMS (the three
    controllers of `admission.module.ts`) and the public apply form. The leads stay
    `ADMISSION_CRM`. Pages: `/admission/*` but the leads; the dashboard's "applications to
    review" row.
  - `NOTICES`: `/notices/*` and `/broadcasts/*`. Pages: notices, SMS broadcasts; the dashboard's
    notices card and broadcast alerts; the sidebar's unread badge. The board is the first page a
    guardian has that a module can lock: a guardian is told "not available", as on every other
    page they cannot open; the locked-module page (the plan, asking for a trial) is for staff.
  - `DOCUMENTS`: `/documents/*` (templates, print data, TC and testimonials, the register, ID
    cards, requests) and the guardian's `/me/children/:id/document-requests`. Pages:
    `/documents/*`, the guardian's `/children/:id/documents`; a student's documents card; the
    guardian child card's documents line.
  - `ONLINE_PAYMENTS`: starting a checkout and the guardian's payment pages
    (`/me/children/:id/fees/online-payments*`), the gateway account
    (`/fees/online-payments/account*`), the review list (`/fees/online-payments*`) and the online
    report (`/fees/reports/online-payments*`). Pages: the fees "Online" tab, its setup tab and
    report tab; the guardian's "Pay online" and payment page.
- **SS-2a.2 Existing institutes notice nothing.** Default: the backfill switches all four on for
  every institute not DELETED (only a missing row is written; audited as #176's).
- **SS-2a.3 New institutes on `/platform/institutes/new`.** Default: admission, notices and
  documents are ticked, as they were part of CORE until now. Online payments comes with Fees:
  ticking Fees ticks it too (after the review: ticked alone, the untouched form warned that it
  needs Fees). Self-serve sign-up (step 6) has its own starting sets (SS-17): Notices and
  Documents ticked for every type, Admission and Online payments unticked.
- **SS-2a.4 Public routes.** Default:
  - With `ADMISSION` off, the apply form answers as a closed admission does: no cycle on the form,
    and a code or a submission gets `ADMISSION_CLOSED`. `admission_public_form` leaves the cycles
    out, and `admission_submit` answers `CLOSED` on its own, so a phone token issued before the
    switch cannot submit (the security review of the first draft); the API also refuses a class
    the form does not list. Both are definer functions owned by `jantrik_admission`, which gets
    SELECT on three columns of `tenant_modules`, as `jantrik_ingest` has
    (`20261029000000_devices`). No request opens an institute's transaction (P3-C stands).
  - **The status page keeps working** with `ADMISSION` off (`admission_lookup` unchanged): an
    applicant still sees the status, test details and result of an application already made, as
    when no cycle is open.
  - Document verification (`/v/<code>`) keeps working with `DOCUMENTS` off: an issued
    certificate stays verifiable.
  - Gateway signals (IPN, return, cancel) and the reconciliation keep working with
    `ONLINE_PAYMENTS` off: money already paid posts. A payment sent to review waits for the module.
- **SS-2a.5 `ONLINE_PAYMENTS` needs `FEES`.** Default: its routes require both. The platform form
  and institute page say so next to the switch; on without FEES is allowed, does nothing and is
  not billed (SS-2b.10).
- **SS-2a.6 Other modules that read these hide that part.** Default, each one touched:
  - the CRM (`ADMISSION_CRM`) needs `ADMISSION` too: its forms read admission's classes and
    cycles, and converting makes an application. Its routes and pages require both;
  - the website's "copy from a notice" (`POST /website/posts/from-notice/:id` needs NOTICES; the
    picker is hidden without it);
  - the diary's "send as SMS" link (hidden without NOTICES);
  - exams' marksheets: built first as needing DOCUMENTS too; **as built after the owner's decision
    of 28 Dec 2026 (MK-1 to MK-5 below), they need EXAMS only.** The issue route and
    `GET /exams/marksheets/designs` are EXAMS; with no design saved, an issue saves the standard
    one and makes it the default; the page and the results' links show with EXAMS alone, the
    Documents and register links only with DOCUMENTS on;
  - the fees summary's count of online payments to check is 0 without ONLINE_PAYMENTS (the
    dashboard card and the fees tab badge); a guardian sees no "Pay online" and no payment in
    progress;
  - the dashboard's notices card, broadcast alerts and admissions row; the guardian child card's
    documents line; a student's documents card.
  - Unchanged: the print photos route (`POST /documents/photos`) stays CORE, as exams' printed
    papers use it; the recycle bin (none of the four's items are binned); the exit's read-only
    allow-list (export, password, support only); the help pages (their links open the
    locked-module page); the website's "Apply online" box (the form says closed); jobs already
    queued (admission SMS, gateway confirmations) finish.
  - **A scheduled broadcast does not send while NOTICES is off** (after the review: its owner
    could no longer cancel it). When it comes due it waits, looking again every 15 minutes. If
    NOTICES is on again within 3 hours of its time, it is sent; otherwise the existing lateness
    rule expires it (EXPIRED, nothing sent). SMS a broadcast already queued finish.
- **SS-2a.7 No prices yet.** Default: the four join `UNPRICED_MODULES`; 2b replaces that list with
  price rows.
- **SS-2a.8 Demo seed.** Default: all four on for every demo institute.
- **SS-2a.9 Names.** Default: Admission, Documents as in the sidebar; "Notices and SMS broadcasts"
  and "Online payments" have names of their own (one module has two sidebar items; the other has
  none), the same on `/plan`, the locked page and the platform.

**The owner's decisions on 2a (28 Dec 2026),** after #208 was merged:

1. **The CRM needs ADMISSION:** kept as built (SS-2a.6).
2. **Marksheets need EXAMS only, not DOCUMENTS.** DOCUMENTS covers certificates, testimonials,
   TCs and ID cards. A small follow-up builds it (Tier B: no migration, no auth, no money), with
   these defaults:
   - **MK-1 The issue route needs EXAMS only.** Default:
     `POST /exams/:id/classes/:examClassId/marksheets` is `@RequireModule('EXAMS')`, still
     OWNER and ADMIN.
   - **MK-2 The designs, read under exams.** Default: `GET /exams/marksheets/designs` (EXAMS,
     OWNER and ADMIN, read only), on the same controller. It returns the live MARKSHEET
     templates on A4 portrait, in the order the page showed them (the default first), through
     `TemplatesService.list`. As built: two segments, because `GET /exams/:id`, which the exams
     module registers first, took `/exams/marksheet-designs` for an exam's id (400).
   - **MK-3 The standard design when there is none.** Default: `templateId` is optional. Left
     out, the issue uses the default MARKSHEET design if it fits, else the first that fits. With
     none, it first saves the standard preset (`marksheet-header-<the institute's language>`) as
     the institute's design, through the templates' own create (version 1, the audit and the
     throttle as usual), makes it the default, then issues with it. A per-institute advisory
     lock, taken before looking, keeps two issues at once from saving two designs. A given
     `templateId` works as before.
   - **MK-4 Web.** Default:
     - the marksheet page needs EXAMS only and reads the designs from MK-2; with designs, the
       picker shows as before;
     - with none, a hint replaces the "no design" alert: the marksheets print with the standard
       header and footer, and the design can be changed under Documents (the link only with
       DOCUMENTS on); Issue sends no `templateId`;
     - the results page shows the marksheet links with EXAMS alone.
   - **MK-5 What stays DOCUMENTS.** Default: editing designs (`/documents/templates`) and the
     register (its list, revoke and reissue). The public verification (`/v/<code>`) keeps
     working. With DOCUMENTS off, "replace" on the issue page is how a marksheet is issued again.
3. **The sign-up starting sets (SS-17):** every type ticks Attendance, Fees, Exams, Notices and
   Documents; a Qawmi madrasa also Hifz, Donations and Boarding. Admission and Online payments
   stay unticked. This is the plan only: sign-up (step 6) is not built.

### 4a as built: prices and the minimum (2b)

**Tier C draft (the owner merges), on top of #208 (2a, merged).** Money (the billing SQL), definer
functions and a migration run as `jantrik_platform`. Packages are 2c. **No price is written in
code** (the owner, 28 Dec 2026): every list price and the minimum start at 0, a platform admin
sets them, the demo seed sets none, and the tests bring their own.

- **Database:** four migrations. The new `invoice_line_kind` values alone; the tables and columns
  with their RLS, grants and the list's rows of 0; the platform functions redefined as
  `jantrik_platform` (pinned `search_path`, REVOKE/GRANT before `OWNER TO`, the old overloads
  dropped); the copy of the old prices, run as `jantrik_platform`.
- **API:** the plan (`PUT /platform/institutes/:id/plan`) and a new institute
  (`POST /platform/institutes`) take `modulePrices` (every module, CORE included) and
  `minimumPaisa` instead of the four price fields. `GET /platform/settings` adds the list and
  the minimum; `PUT /platform/settings/module-prices` and `PUT /platform/settings/monthly-minimum`
  set them.
- **Web:** `/platform/settings` gets the price table and the minimum; the plan form a price for
  every module, the minimum and "Use the list prices"; invoices name a MODULE line by its module
  and a MINIMUM line "Monthly minimum", in bn and en.

**Decisions** (the owner's go-ahead of 28 Dec 2026; pre-approved defaults):

- **SS-2b.1 List prices.** Default: `platform_module_prices`, one row per `module_key` (CORE
  included): paisa per active student per month (0 to ৳10,00,000, as the plan's prices), who
  changed it and when. A global platform table, as `platform_settings`: no `tenant_id`, no RLS,
  rights for `jantrik_platform` only (SELECT, INSERT, UPDATE). The migration writes a row of 0 for
  every key; a missing row counts as 0. Set on `/platform/settings`, any subset at once, audited
  as `SETTINGS_MODULE_PRICES` with the old and new price of each one changed (nothing changed:
  nothing written).
- **SS-2b.2 The list minimum.** Default: `platform_settings.monthly_minimum_paisa`, 0, same range,
  set on the same page, audited as `SETTINGS_MONTHLY_MINIMUM` (from, to). The settings row's
  "last changed" covers the SMS rate and the minimum; each price row has its own.
- **SS-2b.3 The institute's own prices.** Default: `tenant_module_prices`
  (`tenant_id, module_key, unit_paisa`), one row per module, and
  `tenant_subscriptions.minimum_paisa` (0). A tenant table: the full RLS checklist; the institute may SELECT its own, as `tenant_subscriptions`; only the
  platform functions write (SELECT, INSERT, UPDATE for `jantrik_platform`); no DELETE for anyone.
  `platform_set_plan` and `platform_register_institute` take a price for every module and the
  minimum (a missing or unknown key is refused), write every row, and audit the plan with the
  prices and the minimum in place of the four columns. The API's plan (both endpoints) requires
  `modulePrices` and `minimumPaisa`, for a FLAT plan too, and refuses any other field: a platform
  tab still on the previous build sends `corePaisa`… and gets 400, never a plan of ৳0 prices
  (review round 1). The plan form sends every price, the minimum and the flat price whichever
  pricing is chosen, so switching a plan to flat and back keeps the per-student prices. "Use the
  list prices" fills the form from the list; the admin then saves. A later list change never
  touches an institute. Step 5's `billing_subscribe` copies the list itself; not built here.
- **SS-2b.4 Existing prices move to rows.** Default: a migration run as `jantrik_platform` copies
  `core_paisa`, `attendance_paisa`, `fees_paisa` and `exams_paisa` into `tenant_module_prices`
  for every subscription (only a missing row is written, as #176's backfill). Not audited: no
  amount changes, and the old columns keep theirs to compare. The old columns stay, unread and
  unwritten, and are dropped one release later (backlog.md).
- **SS-2b.5 Invoice lines.** Default: `invoice_line_kind` + `MODULE` and `MINIMUM`, and
  `platform_invoice_lines.module_key` (nullable), set exactly when the kind is MODULE (a CHECK).
  The old kinds stay for old invoices.
- **SS-2b.6 The billing SQL.** Default: `platform_generate_invoices` from its latest definition
  (`20261023020000`); only the per-student lines and the minimum change:
  - one MODULE line per enabled module (CORE always) whose institute price is above 0 (0 means
    free: no line), in the order of `module_key` (CORE first, then `PLATFORM_MODULES`' order; a
    test pins that the two agree), so a new module needs no billing migration;
  - if the month's module total is below the institute's minimum, a MINIMUM line adds the
    difference. With no active students that is the whole minimum: an institute that should pay
    nothing has its minimum at 0;
  - yearly: 12 × (the modules and the minimum line), then the existing discount;
  - FLAT plans are unchanged (no minimum);
  - the lines' `sort_order`: a MODULE line its key's place (0 to 18 today), MINIMUM 900 and
    DISCOUNT 901 (it was 9, which more than ten modules would pass); everything else (skips,
    idempotency, audit) word for word;
  - the institute's lock and its plan's read are two statements (the review of 2c). A plan save
    holds the institute without updating its row, so a read in the locking statement kept the
    snapshot from before the wait. A run that waited for a save billed the old plan's pricing,
    minimum, cycle and discount with the new module prices, which it reads afterwards. Before 2b
    the prices sat on the same row, so the old plan was at least billed whole. Now the run bills
    the saved plan whole (a db test holds a save open while the run waits).
- **SS-2b.7 `UNPRICED_MODULES` goes.** Default: the platform pages show a price field for every
  module; the "not priced yet" hints go. HIFZ and the other formerly free modules are billed once
  an institute's price is above 0.
- **SS-2b.8 Invoice line names.** Default: a MODULE line shows the module's name, a MINIMUM line
  "Monthly minimum", in bn and en, on the platform's invoice dialog. The owner's billing notice
  shows only what is overdue (no lines), so it is unchanged.
- **SS-2b.9 Deploy.** Default: as 2a, the API and worker stop before `migrate` (the previous
  release cannot read the new enum values, and the old plan functions are dropped), and start
  only once every migration has run: the generator reads only the new rows, which the last one
  fills (deploy.md → Upgrades, review round 1).
- **SS-2b.10 A module whose required module is off is not billed.** The owner's decision of 28 Dec
  2026, verbatim: "a module whose required module is off is NOT billed (e.g. Online payments
  without Fees costs nothing). Show a warning on the plan/billing screens: "<module> is on but
  needs <required module>; it is not billed and does not work until <required module> is on."" As
  built:
  - `platform_generate_invoices` writes no MODULE line for a module that is on while the module
    it needs (`MODULE_NEEDS`: ONLINE_PAYMENTS needs FEES, ADMISSION_CRM needs ADMISSION) is off,
    so it does not count towards the monthly minimum either. The pairs are one IMMUTABLE function,
    `module_needs()`, in the unmerged 2b migration; a db test pins it against `MODULE_NEEDS`.
  - The warning, in the owner's words in bn and en with the module labels, shows only while such
    a module is on and the one it needs is off: on the platform's institute page (next to the
    plan's prices, and the module list's hint), on the plan form (the plan dialog and the new
    institute form) and on the institute's `/plan` page.

### 4a as built: packages (2c)

**Tier C draft (the owner merges), stacked on #209 (2b).** Money (the billing SQL), definer
functions owned by `jantrik_platform`, new tables with their grants and RLS. A platform admin makes
packages and can put an institute on one; the owner's own choice on `/billing` and
`billing_subscribe` are steps 4b and 5, not here. **No price is written in code** (the owner, 28 Dec
2026): the list starts empty, nothing is on sale, the demo seed adds none, and the tests bring their
own.

- **Database:** three migrations. The new enum values alone (`plan_pricing` + `PACKAGE`,
  `invoice_line_kind` + `PACKAGE`); the tables and columns with their RLS, grants and CHECKs; the
  platform functions (new ones, the plan's two redefined with new signatures, the old overloads
  dropped, and `platform_generate_invoices` from 2b's definition).
- **API:** `GET`, `POST /platform/packages`, `PUT /platform/packages/:id`,
  `POST /platform/packages/:id/move` (platform session only); the plan's `PACKAGE` pricing;
  `PUT /platform/settings/billing-models`; the institute's `GET /plan/package` (OWNER, ADMIN).
- **Web:** a "Packages" page in the platform shell; the plan form's Package choice with "Use the
  list package"; the settings' billing models; the invoice dialog's PACKAGE line; the institute
  page's plan card; `/plan`'s package. In bn and en.

**Decisions** (the owner's go-ahead of 28 Dec 2026; pre-approved defaults):

- **SS-2c.1 The list of packages.** Default: `platform_packages` (names in bn and en, 1 to 60
  characters; its modules; on sale, false at first; a sort order; who changed it last and when)
  and `platform_package_bands` (the package; `up_to_students`, the band's highest active-student
  count from 1 to 10,00,000, NULL for the open top band "and more"; `price_paisa`, a month, ৳0 to
  ৳10,00,000). Global platform tables, as `platform_module_prices`: they are Jantrik's price list
  and belong to no institute, so no `tenant_id` and no RLS; only `jantrik_platform` has rights
  (packages SELECT, INSERT, UPDATE; bands SELECT, INSERT, DELETE, as a package's bands are replaced
  whole when it is edited: the list, not billing history, and the audit keeps the old ones).
  - The modules are a `module_key[]` column, not a join table: a package's modules are read,
    copied to an institute and audited whole, never one by one, so one value keeps the copy one
    assignment and the audit's old and new values plain lists; the enum keeps every key valid. A
    CHECK refuses CORE (always included); the functions refuse duplicates and keep the list in
    `module_key`'s order. A new `module_key` needs no package change: no package lists it until a
    platform admin adds it.
  - A package is never deleted: "off sale" hides it from new choices, and an institute on it
    keeps its copy.
- **SS-2c.2 Valid bands.** Default: checked by the package functions (and the request schema
  first): 1 to 20 bands; the upper counts whole and strictly rising; exactly one open band, the
  last; every price whole paisa from ৳0 to ৳10,00,000. Names trimmed, 1 to 60 characters; modules
  known keys, never CORE, no duplicates (none is allowed: CORE only). Anything else is
  `PLATFORM_BAD_PACKAGE` (422 `BAD_PACKAGE`). The form needs every band's price typed: a blank
  field is an error, never ৳0, so a forgotten price makes no free band (0 typed is ৳0; the review
  of 2c).
- **SS-2c.3 Editing.** Default: a "Packages" page in the platform shell (`/platform/packages`, after
  Billing): the settings page already holds three cards, and packages are a list with their own
  dialogs. Create, edit (names, modules, bands, on sale) and the order (up and down). Definer
  functions owned by `jantrik_platform`: `platform_list_packages`, `platform_create_package`
  (audited `PACKAGE_CREATE`, the new values), `platform_update_package` (`PACKAGE_UPDATE`, the old
  and new values; nothing changed, nothing written) and `platform_move_package` (one place up or
  down; `PACKAGE_ORDER`, its old and new place; a move leaves `updatedAt` alone). An edit carries
  the `updatedAt` its form loaded: a package changed meanwhile is 409 `STALE`, never overwritten.
- **SS-2c.4 An institute on a package.** Default:
  - `plan_pricing` + `PACKAGE`, beside `PER_STUDENT` and `FLAT`. The plan (both endpoints) takes
    `packageId` and `packageListUpdatedAt` with any pricing; `PACKAGE` needs `packageId`. The
    platform's plan form sends them on `PACKAGE` only, and `packageId: null` with another
    pricing, which keeps the institute's copy as it is (below), ready for a switch back.
  - The copy: the names and modules on `tenant_subscriptions` (`package_id`, `package_name_bn`,
    `package_name_en`, `package_modules`), the bands in `tenant_package_bands`. The plan's one
    row already holds the institute's pricing, the institute already reads it under RLS, and the
    plan's audit (its before and after) then carries the package with no more code; a one-row
    table would add a second RLS table for four columns. `tenant_package_bands` is a tenant table
    (the full RLS checklist): the institute SELECTs its own; only the platform functions write
    (`jantrik_platform` SELECT, INSERT, DELETE: a new copy replaces the old one whole); no DELETE
    for the app.
  - The copy is made in SQL from the list, never from the request: a package other than the
    institute's current one must be on sale and is copied as the form showed it
    (`packageListUpdatedAt` is the list package's `updatedAt`; changed meanwhile: 409 `STALE`).
    The current package is kept as copied unless `packageListUpdatedAt` is sent ("Use the list
    package", also when it is off sale): a later list change never touches an institute.
    `packageId` null keeps the copy as it is (none stays none). `PACKAGE` pricing needs a package.
  - The institute's module prices and minimum stay stored and are sent with every plan, so
    switching back to per student keeps them; the package copy stays the same way.
  - A new institute's package is checked before the institute is made
    (`platform_check_package`, register's checks), and its row is held `FOR SHARE` in the
    request's platform transaction until the plan is registered (the review of 2c): an edit or
    move of it waits, so register cannot refuse it after provisioning has committed. No lock
    order can deadlock: the check and register take only that share lock and the new
    institute's row; a plan save takes its institute, then a package `FOR SHARE` (shares never
    wait for each other); an edit or move takes only package rows and waits for no institute.
- **SS-2c.5 Modules and the package.** Default: setting a package switches no module on or off
  (step 5 will). The institute page's plan card and the plan form say "<module>: included in the
  package but off" for each package module that is off. A module inside the package that is on
  while its required module is off is paid for by the package's price, so SS-2b.10's warning
  says only "<module> needs <required module>; it does not work until <required module> is on."
  for it (in bn and en; the review of 2c); a module billed on its own keeps the owner's words. On
  the institute page, the plan form and `/plan`.
- **SS-2c.6 The billing SQL.** Default: `platform_generate_invoices` from 2b's definition; only the
  `PACKAGE` pricing is added:
  - the band from the active students counted when the invoice is made (as the MODULE lines'):
    the first band whose upper count reaches them, else the open band;
  - one `PACKAGE` line (sort 0: CORE, always included, is never a line next to it) with the
    package's names, the band (`band_from_students`: 0, or the band below's upper count + 1;
    `band_to_students`: its upper count, NULL for the open band), the active students and the
    band's price; the amount is the price × the months;
  - one MODULE line for each module that is on, not in the package and priced above 0, at the
    institute's price per active student, in 2b's order; none for a module whose required module
    is off (SS-2b.10; a required module inside the package counts as on only if it is on in
    `tenant_modules`);
  - no monthly minimum (as FLAT); yearly: 12 × the lines, then the existing discount;
  - PER_STUDENT and FLAT word for word; an institute on PACKAGE without a band (not possible
    through the functions) is skipped as `noPackage`.
  - the institute's lock and its plan's read are two statements, as 2b's (SS-2b.6), the package's
    names and modules among what is read. A run that waits for a save of package A → B bills B
    whole: its name, its modules and its band (a db test holds the save open while the run
    waits).
  - **A band of ৳0 writes its PACKAGE line of ৳0:** it names the package the institute is on and
    explains the MODULE lines beside it. A total of ৳0 still issues nothing (`free`, as before).
- **SS-2c.7 Which models an owner may choose later.** Default: `platform_settings.billing_models`
  (`MODULES`, `PACKAGES` or `BOTH`; `BOTH`, as SS-11 approved both), set on `/platform/settings`
  and audited (`SETTINGS_BILLING_MODELS`, from and to). Nothing reads it until step 4b's
  `/billing`; it never limits what a platform admin sets on a plan. `jantrik_app` cannot read it.
- **SS-2c.8 Where it shows.** Default, in bn and en: the platform's invoice dialog (a PACKAGE line
  names the package and its band: "Up to 200 active students", "201–500", "501 and more"); the
  institute page's plan card (the package, its modules, its bands and prices, and the modules
  billed outside it); the institute's `/plan` page (the package's name and modules, read only, no
  price: billing is step 5).
- **SS-2c.9 Deploy.** Default: written in deploy.md → Upgrades: `migrate` does not need the API
  stopped for 2c on its own (nothing of the previous release reads the new values, and no
  institute is on a package until the new release sets one); only a plan saved from the previous
  release between `migrate` and the restart fails (its function is dropped). Deployed with 2b, 2b's
  rule (stop first) covers it.

### Part 4 as built: subscribing and the monthly invoices (5a)

**Tier C draft (the owner merges), stacked on 4b (#214). Built 29 Dec 2026.** Step 5 is four
PRs: **5a** (this one): `/billing`, subscribing, the first invoice by days (SS-13), the monthly job
on the 1st, and the institutes a void holds off the system run (SS-3.7); **5a-2** (next, stacked
on 5a): the student count, the average daily active count from a daily system job (SS-5a.14, the
owner, 30 Dec 2026); **5b**: paying by
bKash, checked by hand (4d): Jantrik's bKash number as a platform setting (never in code), the
owner's claim, "Payments to check", approve or reject, and `platform_system_lift` once the invoice
is paid; **5c** (last): the `UNPAID` grace (SS-16, a pending claim adding 3 days) and the invoice
SMS on the issue day, the due day and 7 days after it. Every rule holds **only for self-serve
institutes** (`tenants.origin = SELF_SERVE`, SS-15); platform-made ones keep the platform's plan
and today's billing. No institute is self-serve before step 6, so the tests make their own. No
payment UI here (5b), no price in code.

- **Database:** two migrations. The CHECKs that held a billing start and an invoice to the 1st
  of a month, widened; then the functions: `set_plan` (the plan SQL, moved), `billing_offer`,
  `billing_version`, `billing_subscribe` with its helper, `generate_invoices` with the first
  invoice, `platform_system_first_invoices`, `platform_system_billing_offer`, the void-held list.
- **API:** `src/billing`: `GET /billing`, `PUT /billing/subscription`; the read-only exemption;
  the first invoices in the 09:00 trial job; the monthly job (`platform-billing` queue);
  `GET /platform/invoices/void-held`; `GET /me/context` gains `selfServe` (the menu).
- **Web:** `/billing` (bn and en), its menu entry, the "Choose your plan" links, the platform
  billing page's void-held list, the first invoice's part month on invoices.

**Decisions** (the owner's go-ahead of 29 Dec 2026: the safest default each, as asked):

- **SS-5a.1 The choice.** Default: a package on sale, or "build your own" (CORE always on, plus
  the modules ticked). Monthly only (SS-19). The call carries `packageId` (null: build your own),
  `modules` (every module to be on besides CORE), and the two versions of SS-5a.4.
  - With a package, its modules are always on; another module ticked beside it is billed per
    student (SS-2c.6). Which models an owner may choose is the platform setting `billing_models`
    (SS-2c.7, read here for the first time): a package needs `PACKAGES` or `BOTH`; build your own,
    and a module beside a package, need `MODULES` or `BOTH`.
  - Refused as a bad choice (400 `BILLING_BAD_CHOICE`): an unknown key, CORE, a duplicate, a
    package not in the list or off sale (but the institute's own current one, and within the
    month the one this month's invoice paid for: SS-5a.14, round 2's S1), a model the setting
    does not allow.
- **SS-5a.2 What subscribing sets.** Default: the plan, through the platform's own plan SQL:
  `platform_set_plan`'s body moves into an invoker helper `set_plan(…, p_admin, p_actor, p_cause,
p_user)`, as step 3 moved the billing SQL (SS-3.2). `platform_set_plan` calls it as ADMIN and
  saves a plan exactly as before (its tests unchanged); the subscription calls it as SYSTEM. There
  is no second copy of the price logic.
  - **Prices (SS-12):** the first subscription (from a trial, or from a lapsed trial) copies the
    list: every module's list price (a missing row is 0), the list minimum, and for a package its
    names, modules and bands, as "Use the list prices" and "Use the list package" do.
  - Default, owner to confirm: **an ACTIVE subscriber's later change keeps its own prices** (as
    copied, or as a platform admin set them): its module prices and minimum stay, its current
    package stays as copied, and only a package it newly chooses is copied from the list. A later
    list change never touches a customer (SS-12), and an owner can never undo a price a platform
    admin set for it.
  - **The rest of the plan:** `pricing` PER_STUDENT or PACKAGE, cycle MONTHLY, no yearly discount,
    `due_days` 10 (issue + 10 days to pay), the plan's name (the package's English name, or
    "Build your own"), `trial_ends_on` unchanged, `billing_starts_on` as in SS-5a.3.
  - **Modules:** CORE on; every other module on exactly as chosen. A module on without the one it
    needs is allowed, not billed, and warned about (SS-2b.10).
  - **Audit, both sides**, as the platform's own actions write them, with actor SYSTEM, cause
    `BILLING_SUBSCRIBE` and the owner's user id: the plan (`INSTITUTE_PLAN`, before and after), each
    module switched (`INSTITUTE_MODULE_ON`/`_OFF`), and TRIAL → ACTIVE (`INSTITUTE_ACTIVATE`).
    The institute's own rows name the owner as the actor, `via: 'system'` with the cause.
- **SS-5a.3 When, and billing's start.** Default:
  - **In a self-serve TRIAL** (no open exit): TRIAL → ACTIVE at once, so the lapse and the
    reminders stop. `billing_starts_on` = `trial_ends_on` + 1: the trial's remaining days stay free.
    A trial already past its end but not lapsed yet (before the 09:00 run) starts billing today
    (the later of the two), its first invoice issued at once.
  - **From a lapsed trial** (an open `TRIAL_LAPSED` exit; read-only, or not moved yet):
    `billing_starts_on` = today (the institute's own), and the first invoice is issued at once
    (SS-5a.6). **The status stays as the exit left it:** `ARCHIVED` (read-only, its exit's
    `previous_status` TRIAL), or TRIAL until the move, which still makes it read-only. Read-only
    stays until that invoice is paid, which 5b lifts. Default, owner to confirm: **a lapsed trial
    may choose again only until its first invoice is issued** (then 409 `BILLING_CLOSED` while
    the exit is open, the state `waiting`): nobody subscribes repeatedly without paying, and the
    choice is changed after the lift. The invoice is issued with the choice itself, in its own
    transaction (the review of #215, round 1, SF7). Before one is issued (the choice came to ৳0),
    or once a platform admin voided it, the owner may choose again, and that choice issues it
    (SF4, SS-5a.7).
  - **A lapsed trial is billed only for its owner's own choice** (the review of #215, round 1,
    SF5; the owner, 29 Dec 2026: confirmed as built). `tenant_subscriptions.subscribed_at` records when the owner
    last chose (only `billing_apply_subscription` writes it); the first invoices treat an open
    `TRIAL_LAPSED` exit as a subscription only when that choice came after the lapse. A billing
    start a platform admin set on a lapsed trial issues nothing (`trial` or `suspended`).
  - **An ACTIVE self-serve subscriber** (SS-14): adding a module takes effect at once and is
    charged by days on the next invoice (SS-5a.14, the owner, 29 Dec 2026); removing one takes
    effect at once, with no refund or credit (the owner, 29 Dec 2026), its data kept; switching
    between a package and build your own the same. `billing_starts_on` stays.
    Default, owner to confirm: **refused while the plan is FLAT or YEARLY** (a platform admin's
    custom deal: only a platform admin changes it).
  - **Refused** (409 `BILLING_CLOSED`): a platform-made institute, SUSPENDED, DELETED, any open
    exit but `TRIAL_LAPSED` (an admin's in its notice period, `UNPAID`: 5c), nothing on sale
    (SS-5a.5); since 6a, a sign-up's institute until its trial is registered (SS-6a.10). A person
    who is not an ACTIVE OWNER: 403 `BILLING_NOT_OWNER`.
- **SS-5a.4 Lost updates.** Default: the call carries two versions the page showed, and either
  changed refuses it with 409 `BILLING_CHANGED` (the page reloads):
  - `version`, `billing_version()`: an md5 of the institute's status, its plan row's `xmin` and
    `updated_at` and the modules on. So a second owner's subscription (it rewrites the plan row), a trial
    switch on `/plan`, a platform admin's plan save or module switch, or the lapse, all change it.
  - `offerVersion`, `billing_offer()`'s: an md5 of the offer (the list prices and minimum, the
    packages on sale with their bands, the billing models). An owner never subscribes at a price
    the page did not show. A package copied meanwhile out of date is `PLATFORM_STALE`, the same 409.
- **SS-5a.5 Nothing on sale.** Default: the offer is on sale when the models allow packages and
  one is on sale, or allow modules and a module's list price or the list minimum is above 0.
  Otherwise `/billing` says plans are not on sale yet and subscribing is refused
  (`BILLING_CLOSED`).
  - Default, owner to confirm: **never issue a ৳0 invoice to a self-serve institute.** The
    existing generation already skips a total of ৳0 (`free`), and the invoices' CHECK holds a total
    above 0. A subscriber whose month comes to ৳0 (no active students and no minimum) gets no
    invoice that month. A lapsed trial whose first invoice would be ৳0 gets none (`free`) and
    stays read-only (nothing lifts it), and may choose again; `/billing` keeps its Subscribe off
    at ৳0 and says why. (The database does not refuse it: the month's total depends on the active
    students counted when the invoice is issued; from 5a-2, their average daily count over the
    month before it, and since 5a-4 again the students active then, SS-5a2.4.) Since SS-5a.14 a self-serve ACTIVE institute's
    month at ৳0 is still billed, at ৳0, in the billing ledger (no invoice), for its catch-up.
- **SS-5a.6 The first invoice, by days (SS-13).** Default:
  - **Covers** `billing_starts_on` to the end of that month: the invoice's `period_start` is the
    billing start, `period_end` the month's last day, cycle MONTHLY, one month on each line. Each
    line (MODULE, PACKAGE, FLAT) is × days ÷ days in the month, and so is the MINIMUM line (the
    month's minimum less the month's modules, as the monthly run works it out, then by days).
  - **The students:** the active students counted when it is issued, as the monthly run counts
    them. From 5a-2, a self-serve institute's average daily count over the month before its
    billing start; since 5a-4 again the students active when it is issued (SS-5a2.4).
  - Default, owner to confirm: **each line rounded to the nearest paisa, half up; the total is the
    sum of the lines.** Worked example: the trial ends on 19 Jan 2027, so billing starts on 20 Jan:
    12 of 31 days. 7 active students; CORE ৳10, ATTENDANCE ৳5, minimum ৳200. The full month's
    modules are 7 × ৳15 = ৳105, below the minimum by ৳95. CORE 7 × 1000 × 12 ÷ 31 = 2709.68 →
    2710 paisa; ATTENDANCE 7 × 500 × 12 ÷ 31 = 1354.84 → 1355; MINIMUM 9500 × 12 ÷ 31 =
    3677.42 → 3677 paisa. Total ৳77.42 (the minimum by days alone would be ৳77.419…).
  - **A start on the 1st** has no part month: its first invoice is the whole month, issued by
    whichever of the monthly run and the sweep below comes first (the other finds it, `exists`).
    The monthly run counts a mid-month start as `notStarted` for that month
    (`billing_starts_on > v_period`), so the two never bill the same days; the overlap check holds
    anyway. A lapsed trial (read-only, which the monthly run skips) gets its first invoice from
    the sweep alone.
  - **The CHECKs:** `tenant_subscriptions_billing_start_month` (a billing start on the 1st) is
    dropped; `platform_invoices_period` now allows a period that starts mid-month if it ends on its
    month's last day. `set_plan` refuses a mid-month start for a platform-made institute
    (`PLATFORM_BAD_BILLING_START`, 422 `BAD_BILLING_START`), so nothing changes for them; the
    platform's plan form still offers only the 1st (and keeps a self-serve subscriber's own start
    as it is, shown as its date). The platform's invoice list
    files a first invoice under its month.
- **SS-5a.7 Who issues it: `platform_system_first_invoices()`.** Default: no parameters, no
  session; a definer owned by `jantrik_platform`, EXECUTE for `jantrik_platform_app` only, pinned,
  in `SYSTEM_PLATFORM`; actor SYSTEM, cause `FIRST_INVOICE`. It runs `generate_invoices` with a new
  last argument, `p_first` (the old six-argument helper is dropped; its two callers are made again
  with `false`), so there is one billing path and one lock order:
  - It issues every due first invoice: a self-serve subscriber with a plan whose
    `billing_starts_on` is not after its own today, ACTIVE (a start on the 1st too: SS-5a.6,
    whichever of it and the monthly run comes first), or a lapsed trial whose owner chose after
    the lapse (an open `TRIAL_LAPSED` exit, TRIAL or ARCHIVED; SS-5a.3). Skipped:
    `platformMade`, `noPlan`, `notStarted`, `trial`, `suspended`, `old`
    (below), `exists`, `voided`, `free` (and, as the monthly run, `tooLarge` and `noPackage`).
  - **A yearly plan starting after the 1st** (the owner, 29 Dec 2026; it replaces round 1's
    default, which left the part month unbilled): its first invoice bills the part month by days
    at the monthly rate, the same rule as the first invoice (SS-13, 28 Dec), with no yearly
    discount (the owner, 29 Dec 2026); its year then starts on the next 1st (the month's run). A
    yearly plan starting on a 1st gets its year at once, as the month's run bills it (whichever
    comes first; the other finds it).
  - Default, owner to confirm: **it reaches back one month at most** (a billing start in the
    institute's current or previous month), so a run missed at a month's end is caught the next day
    and nothing older is ever billed by itself.
  - **Idempotent:** a live invoice overlapping the part month is `exists` (checked before the lock
    too, so a subscriber already billed is never locked again), and the live-invoice unique index
    `(tenant_id, period_start)` refuses a second.
  - **Voided** (the owner, 29 Dec 2026: confirmed as built): SS-3.3's clause word for word: a
    void over the part month holds the daily sweep off it until an admin bills the institute
    again. **A lapsed trial's first choice after the void issues it again** (the review of #215,
    round 1, SF4; the owner's words: "if an admin voids a lapsed trial's first invoice and the
    owner then chooses a plan again, a new first invoice is issued"). Voiding a lapsed trial's
    first invoice reopens its choice (`BILLING_CLOSED` looks at live invoices only), and the
    invoice issued with that choice is not held by the void: the choice came after it and asks
    for the invoice. Otherwise the institute would stay read-only with nothing to pay: the button
    skips a lapsed trial (read-only, `trial` or `suspended`). (The other option, listing
    first-invoice holds on the void-held list, would leave the owner waiting on an admin.) An
    ACTIVE subscriber's change is no first choice and issues nothing.
  - **An ACTIVE subscriber's voided first part month** (the review of #215, round 2, S3): the
    admin's button bills it again (SS-3.3: voided months are billed again only by the button),
    by its own days from the billing start, at the ledger row's baseline (its setting and count),
    once. The month's run no longer counts that month `notStarted` once its first part month is
    in the ledger: a live invoice is `exists`, a system run holds it (`voided`).
  - **Locks** as `generate_invoices` (each candidate's institute row, in the run's order, then a
    re-read), under READ COMMITTED only. Its run row (`INVOICES_GENERATE`, cause `FIRST_INVOICE`)
    is written only when it issued something: it runs daily.
  - **When:** in the 09:00 trial job, after the lapse, the moves and the reminders; a failure counts
    and the job retries. And a subscription whose billing has started (a lapsed trial, or a trial
    past its end) issues its own first invoice in its own transaction (the review of #215, round
    1, SF7): `billing_apply_subscription` runs the same SQL for that institute alone
    (`generate_invoices` with `p_tenant`), SYSTEM with cause `FIRST_INVOICE`, so the answer
    (`firstInvoiceIssued`) and the page after it show the invoice. The 09:00 run stays the safety
    net and finds it (`exists`).
- **SS-5a.8 The monthly job (4c).** Default: queue `platform-billing` (`KEPT_QUEUES`: its one job
  names no institute), scheduler `monthly-invoices`, `0 6 1 * *` Asia/Dhaka, in `src/platform` as
  the trial job. It runs `platform_system_generate_invoices()` through `PlatformSystemService`; a
  failure fails the job, retried as `TRIAL_DAILY_JOB_OPTS` (it is idempotent). Its log line has
  counts only. The admin's button keeps working; both stay idempotent with each other.
  - Default, owner to confirm: **the system's runs bill self-serve institutes only.** A
    platform-made institute is skipped as `platformMade` (SYSTEM only), and a platform admin bills
    it with the button as today (SS-15). Step 3 built the run for every due institute; started on
    the 1st as it was, it would have billed every existing customer automatically from the first
    month after this merge. The step 3 tests of the system run now make their institutes
    self-serve.
- **SS-5a.9 The institutes a void holds off (SS-3.7).** Default: the platform's billing page lists
  the institutes named in the latest monthly system run's `details.voidedTenants`, by name, each a
  link to its page, with the run's date (`platform_void_held()`, `GET /platform/invoices/void-held`).
  bn and en.
- **SS-5a.10 Functions and grants.** Default, owner to confirm, as 4b's audit helper:
  - `billing_subscribe(p_package_id, p_modules, p_version, p_offer_version)`: a definer owned by
    `jantrik_auth`, EXECUTE for `jantrik_app` only, pinned, READ COMMITTED only. It takes the
    institute and the person from the signed context only, checks an ACTIVE OWNER, and calls the
    helper. `jantrik_auth` gets no new right but EXECUTE on the helper.
  - `billing_apply_subscription(…)` (the same arguments): a definer owned by `jantrik_platform`,
    EXECUTE for `jantrik_auth` only; the money writes (the plan through `set_plan`, the modules, the
    status, the billing start) and both audits. **It re-checks everything itself** from the signed
    context (READ COMMITTED, the ACTIVE OWNER, self-serve, the state, both versions), so it needs
    no proof that its caller checked. schema-safety: the second exact exception to "only
    `jantrik_platform_app` runs `jantrik_platform`'s functions", and `billing_subscribe` pinned as
    its only caller. The package id is passed as text (checked uuid-shaped inside), so neither
    takes an id parameter.
  - `set_plan(…)`, `billing_offer()` and `billing_version()`: invokers owned by the migration's
    role, as `generate_invoices`. `set_plan` and `billing_offer` for `jantrik_platform` only
    (`set_plan`'s two callers pinned); `billing_version` for `jantrik_platform` and `jantrik_app`
    (it reads what the app may read of its own institute).
  - `platform_system_billing_offer()`: the offer for `GET /billing`, read on the platform login
    (`PlatformSystemService`): no parameters, no session, no write; in `SYSTEM_PLATFORM`.
  - `jantrik_app` still has no UPDATE on `tenant_modules`, `tenants` or `tenant_subscriptions`
    (tested). No new role, no Docker or deploy change.
- **SS-5a.11 The API.** Default: `src/billing`, `@RequireModule('CORE')`, OWNER only.
  - `GET /billing`: whether self-serve, the state (trial, lapsed, waiting for payment, active,
    custom, closed), the trial end and billing start, the active students, the modules on, the
    institute's own plan and prices, the offer (read on the platform login), both versions, the next
    invoice's date, and the last 12 invoices.
  - `PUT /billing/subscription {packageId, modules, version, offerVersion}` (zod in shared): 403
    for staff and `BILLING_NOT_OWNER`; 409 `BILLING_CHANGED`, `BILLING_CLOSED`; 400 for a bad
    choice. After a commit that switched a module, the modules cache drops
    (`invalidateModulesAfterCommit`). A first invoice due at once is issued by the database in the
    same transaction (SS-5a.7), not after the commit.
  - `nextInvoiceOn`: the billing start when it is ahead; today on the billing start's own day
    until its first invoice (live or VOID) is there; else the next 1st.
  - **Read-only:** the request transaction's check lets a read-only owner through on a route marked
    `@AllowedWhenTrialLapsed()`, and only while the open exit is `TRIAL_LAPSED`
    (`auth_my_institute_exit`, read only in that case). Only `PUT /billing/subscription` has it.
    Every other write, and this one under an `UNPAID` or an admin's exit, still get 403
    `INSTITUTE_READ_ONLY`; staff of a read-only institute are refused as before (signed out, 403).
  - The trial reminder SMS's link is `/billing` now.
- **SS-5a.12 The web.** Default: `/billing`, OWNER of a self-serve institute only (its menu entry
  too: `GET /me/context` gains `selfServe`). The packages on sale with their band prices, "build
  your own" with each module's switch and price per student (CORE on and locked), the live total
  ("N active students × ৳… = ৳… a month", the minimum line when it applies; a shared function that
  bills as the monthly run does), pre-filled with the modules on now; "Subscribe" or "Save changes"
  with a confirm that says when billing starts and the first invoice's own amount by days when it
  is issued at once (`billingFirstInvoice`, shared, held equal to the SQL by a db test); then the
  plan, the next invoice's date and the invoices. One sentence under the choice once billing has
  started (SS-5a.14): "A change that adds to your plan is charged by days on the next invoice."
  ("প্ল্যানে কিছু যোগ করলে তার দাম দিনের হিসাবে পরের বিলে ধরা হবে।"), and the removal notices
  (SS-5a.14) under the choice and in the confirm. The confirm gives no estimate of the catch-up
  ("about ৳X on the next invoice"): not built, as it would price the paid setting on the page.
  No payment UI (5b). The banner's and
  `/plan`'s "Choose your plan" open `/billing`. The form loads only on `/billing`, lazily.
- **SS-5a.13 Deploy.** Default: `migrate` does not need the API stopped. The previous release
  calls `platform_set_plan` and `platform_generate_invoices` with the same arguments (made again
  in the same migration, after the helper's new signature), saves and bills as before, and never
  calls the new functions or the system run. The widened CHECKs only allow more. The new columns
  (`subscribed_at`, the `CATCH_UP` line's three) are NULL by default and the new tables
  (`tenant_billing_settings`, `tenant_billing_periods`) start empty; the previous release never
  reads them. The setting history starts at the migration: a self-serve institute's first row is
  written by its next change, and until then no catch-up is priced (no day before a `starts`
  row). No deploy.md paragraph.
- **SS-5a.14 Charging by days** (the owner, 29 Dec 2026; it replaces round 1's "billed since the
  last run", MF1, which billed the dearest setting since the last run for the whole month). The
  owner's words: "Each setting is billed for the days it was in effect; a higher setting held
  between invoices adds a pro-rated line on the next invoice. No 'dearest setting for the whole
  month'." It closes the dodge (a module or a dear package off before each run and on again after
  it) and never charges an honest owner twice or for days they did not have it. As built:
  - **The setting history** (`tenant_billing_settings`): a self-serve institute's priced setting
    (pricing, the modules on with their prices, the package with its bands, the minimum, the flat
    price) each time it changes, with the moment, under the institute's lock:
    `billing_record_setting`, called by every definer that changes a plan, a module or the status
    (an owner's choice, an admin's plan form, module switch or activation). Append-only. A
    `starts` row (the first, a first subscription's, an admin's activation) begins billing: a day
    is priced only from the latest one before its end, so no trial day is charged. An admin's
    change of plan or prices counts as a change like an owner's (default, owner to confirm). Each
    row says who made the change (`actor`: OWNER for the owner's choice on `/billing`, ADMIN for
    the platform's forms, SYSTEM kept for a system change; round 2's S1, below). An owner's choice
    that bills nothing differently records nothing; a platform admin's (or the system's) change is
    recorded even when it leaves the setting equal (the review of #215, round 3, SF1): a price of
    a module that is off is in no setting, yet it is what switching that module back on costs, so
    the month's promise and restore end with any admin change (below). An equal row changes no
    catch-up: every day it covers is priced as before (tested).
  - **The billing ledger** (`tenant_billing_periods`; the security review of #215, scans 3 to 5):
    one row per MONTHLY period of a self-serve institute settled (a month, or a first part month
    by days), with an invoice or at ৳0, keyed by the institute and the period's last day. It
    keeps the period's baseline (the paid setting and the active students counted), the invoice
    that billed it (or why ৳0, as information), and the invoice that billed its catch-up
    (`caught_up_by`). The rules, in a few lines:
    - **A row's baseline is set once, at first settlement; later writes only attach.** The one
      later change: a voided month billed again by the admin's button (a first part month too,
      by its days: round 2's S3; a yearly plan's first part month too, as one month, and after an
      admin moved the billing start within that month, by the row's days: round 3's N-a, tested)
      takes the new invoice, at the same baseline (the row's stored setting, count and days), its
      catch-up mark untouched. If it comes to ৳0 then (its own
      setting at ৳0, invoiced before only for an earlier month's catch-up, which the void left
      billed until 5a-4; since 5a-4's review 1 the next invoice takes that catch-up again,
      SS-5a4.2), it becomes a ৳0 row: final, its own catch-up still billed (round 2's N3; tested).
      One exception, the owner-confirmed SF4 (SS-5a.7): a lapsed trial whose first invoice was
      voided, choosing again, is billed at its new choice and its row settled anew; only while the
      row's catch-up was never billed, so nothing was priced against the old baseline (a lapsed
      trial gets no other invoice).
    - **A ৳0 month is final**, whatever the reason (the setting prices to ৳0, or no student was
      active): neither the monthly run, the button nor the daily sweep bills it again. No ৳0
      invoice is issued (SS-5a.5); the month is billed in the ledger for its catch-up. **The
      owner's decision (owner, 30 Dec 2026)**: "a ৳0 month is final" (round 2's S2). The
      alternative, dropped: let the admin's button bill a `NO_STUDENTS` month once students are
      back; reopening a settled month reopened the catch-up holes the ledger closes (a month
      billed twice, or its catch-up priced against a baseline that changed).
    - **`exists`, for any invoice:** a live invoice over its days, or a ledger row over them with
      a live invoice or at ৳0; for a year, any ledger row over them (a year never covers a month
      the ledger holds, voided ones too). **The owner's decision (owner, 30 Dec 2026)**: "a yearly
      invoice never covers a month already on monthly billing" (round 2's S2). The alternative,
      dropped: a year may cover a month the ledger holds as voided (re-billing it inside the
      year), at the cost of a month billed in two ways, by the ledger's baseline and by the
      year's discount. A yearly plan's voided first part month is billed again by the button as
      that month (round 3's N-a, above), never inside a year.
    - **A yearly plan's year** has no ledger row and no catch-up inside it (an owner cannot change
      a yearly plan on `/billing`, SS-5a.3; an admin's changes during a year are the admin's to
      bill). A year's invoice carries the pending catch-up of the ended monthly periods, as any
      next invoice.
  - **The catch-up:** once a period is over, the next invoice written (whatever its cycle, the
    button's too) carries it, for every ledger row ended, not caught up, and billed (its invoice
    live, or at ৳0); a month voided and never billed again gets none (SS-3.3). For each day of
    the period (Asia/Dhaka), the dearest setting in force at any moment of that day against the
    paid setting, both priced alike; the days a dearer one was in force, grouped by setting, make
    one `CATCH_UP` line each (the month's difference × days ÷ the month's days, rounded half up;
    the invoice's dialog names the days and the setting). Not discounted. A ৳0 month with a
    catch-up above ৳0 is a real invoice. Both settings are priced at the period's own count only,
    fixed when the period was settled (the review of #215, round 2, MF1; it replaces "the larger
    of the period's count and the writing run's", which could make a setting look dearer than it
    was while it was held, or bill students the month never counted). So changing the count
    before the run changes no catch-up; the count dodge left is the month's own (below). Since
    5a-2 each line is priced at the average daily count of its own days (SS-5a2.5).
  - **Once:** writing the invoice sets `caught_up_by` on every period it priced, lines or not, in
    the same transaction, and nothing clears it: a rerun, the button, a void or a reissue never
    bills a period's catch-up twice. Nothing marks a period caught up without pricing it. A
    skipped run (`voided`, `suspended`, `free`, `exists`…) leaves it waiting. Defaults, owner to
    confirm: a catch-up only once the period is over; **a voided invoice's catch-up lines are not
    billed again** (the void does not reset the mark; **changed in 5a-4's review 1**, SS-5a4.2,
    default, owner to confirm (31 Dec): the next invoice takes them again, once, "Part 4 as built:
    today's count (5a-4)"); **a month whose own invoice was voided and
    never billed again gets no catch-up**; **a voided month billed again by the button is billed
    at its first settlement's setting and count**, so an admin cannot correct a month's prices by
    a void and the button.
  - **Removals (the owner, 29 Dec 2026): no refund or credit.** A removal takes effect at once.
    `/billing` says so, in Bangla and English, for a change that switches off a module, or leaves
    a package, that this month's invoice paid for (the ledger's row over today): "No refund for
    this month. Switching it back on within this month costs nothing extra." ("এই মাসের টাকা
    ফেরত হবে না। এই মাসের মধ্যে আবার চালু করলে বাড়তি কিছু লাগবে না।"). For a module added after
    this month's invoice (the owner, 29 Dec 2026): "You pay by days only for the days it is on"
    ("যত দিন চালু থাকে, শুধু তত দিনের টাকা দিনের হিসাবে দেবেন।"). No notice in a trial, before
    billing starts. Switching a paid module off and on again within its paid month (the same day
    too) adds no catch-up line (tested).
    - **The package notice** adapts the owner's sentence to a package left (shown with its name,
      as the module notice is): "{name}: No refund for this month. Switching back to it within
      this month costs nothing extra." ("{name}: এই মাসের টাকা ফেরত হবে না। এই মাসের মধ্যে আবার
      এতে ফিরলে বাড়তি কিছু লাগবে না।"). The module notices are shown as "{modules}: …" the same
      way. **The owner's decision (owner, 30 Dec 2026)**: "the package notice reuses the module
      wording".
    - **The promise shows only where it is true (owner, 30 Dec 2026; the review of #215, round 3,
      SF2).** The owner's words: "the 'costs nothing extra' promise shows only where it is true
      (e.g. not for a module that was in the paid package after a move to a dearer package without
      it); otherwise only 'No refund for this month.'" The database charges by days what a day's
      setting adds to what the month paid for, so a paid module switched on again costs nothing
      extra only beside what billed it. As built (`removalNotices`): a paid module switched off
      gets the promise only while the choice keeps the paid package (a module in it, or billed
      beside it), or still builds its own (a module billed on its own), and `backFree` holds
      (below); otherwise "{names}: No refund for this month." only. So a module in the paid
      package, gone with a move to a dearer package without it, gets no promise, and nor does a
      module billed beside the paid package when the choice moves to another package (a stricter
      reading than round 2's "on its own: promise"). The database compares the month's totals: a
      module switched on again beside the new package is billed by days when the new package with
      it costs more than what the month paid for (always so after a move to a dearer package;
      tested in the database, as is the paid package kept costing nothing), and comes back free
      when it costs no more (after a move to a cheaper package, checked by a probe in review). The
      page is stricter than the database on purpose: it promises only where the way back is free
      whatever the prices and the student count (from 5a-2 on, a catch-up is priced at the average
      count of its own days, not known in advance), so it does not promise the second case.
    - **Going back to the paid package** (the review of #215, round 2, S1), so that notice holds:
      an ACTIVE subscriber that chooses again, within the same paid month, the package in this
      month's paid setting (the ledger's row over today, its invoice live or at ৳0) gets the
      institute's copy restored from that paid setting (its names, modules and bands), not
      copied from the list again; allowed even when the package is off sale now, or the models
      no longer allow packages, as keeping the current package is (SS-5a.1). `/billing` offers it
      again as it was paid ("Your package"). A raised list price adds no catch-up line, and the
      months after are billed at the restored copy (tested).
      **Only while every change since the month was settled is the owner's own** (the
      coordinator's addendum to S1): if the history holds a row by a platform admin (or the
      system) since the ledger row was written, the package goes the list's way instead (on sale,
      at the list's bands), so a restore never undoes an admin's change (a package re-copied at
      new bands, a price, a module switched: anything, as every admin change is recorded, even
      one that leaves the setting equal, round 3's SF1; tested). An admin's change before the
      settlement is in the paid setting itself and does not stop it. `GET /billing` asks the same
      (`paid.backFree`): it then offers no paid copy, and the removal notices make no promise,
      for a package or a module (an admin's raised price would make switching back cost extra):
      "{names}: No refund for this month." ("{names}: এই মাসের টাকা ফেরত হবে না।"), the first
      sentence of the owner's notice. **The owner's decision (owner, 30 Dec 2026)**: "no 'costs
      nothing extra' promise after an admin change that month". So an admin's change withdraws a
      promise already shown that month; from then on the page shows the plain notice, and
      returning to a package off sale is refused (round 3's SF3).
    - **One source** (round 3's N-c): what this month paid for and `backFree` are one invoker,
      `billing_paid()`, read under the caller's RLS: `GET /billing` runs it on the app login, the
      restore inside `billing_apply_subscription` on `jantrik_platform` (tested: both agree, with
      and without an admin's change, in the SF1 and SF2 cases).
    - **A page of another paid period is stale** (round 3's N-b): the institute's version
      (`billing_version()`) holds this month's ledger row (its last day and `backFree`), or
      without one the institute's own month, so a choice made from a page loaded before the month
      turned, or before the month was settled, is refused (`BILLING_CHANGED`) and the page
      reloads (tested).
  - **Who writes them:** the history, `billing_record_setting` alone; the ledger,
    `generate_invoices` alone, under the institute's lock (pinned in `schema-safety.test.ts`).
    Every function that writes what the setting is read from (the plan row, the institute's
    prices and bands, the modules) records it, or is a listed exception with its reason
    (`platform_register_institute`, `platform_set_limits`, `set_plan`, `trial_set_module`;
    round 2's S4, pinned): a new writer fails the test until it records or is listed.
    Both are tenant tables (forced RLS): the institute reads its own; `jantrik_platform` inserts,
    and updates only the ledger's billing columns; nobody deletes. Exit class
    `JANTRIK_ACCOUNTS`, kept with the invoices.
  - **The student count: decided (owner, 30 Dec 2026), built in 5a-2 (below: "Part 4 as built:
    the student count, a daily average (5a-2)"); this item is closed.** The
    owner's words: "bill PER_STUDENT on the average daily active student count over the billed
    period, rounded up. A daily system job records each institute's active count once a day
    (idempotent, SYSTEM actor, its own table with RLS as usual); a missing day uses the previous
    day's count. Catch-up lines use the same average for their days." Tests: a one-day drop
    before the run barely changes the bill; a mid-month swap of leaving and joining students is
    not double-charged; a missed day. Why (as 5a stands, until 5a-2): the monthly invoice counts
    the students active when its run writes it, and the run is automatic at a known time (06:00
    Dhaka on the 1st). So deactivating every student at 05:59 and reactivating them at 06:01
    bills a per-student month for no student: ৳0, final, without a minimum, or at the minimum
    with one (and lowers any month's count the same way). A first part month's count is taken
    when its invoice is written, at a moment the owner can pick: their own choice issues it.
    Since a month's catch-up is priced at that month's own count (MF1, round 2), the same dodge
    lowers the month's catch-up too; a count changed before a later run changes nothing already
    settled. So the base month's own count is the one dodge left, which the daily average
    closes. Students have no status-change times (`status` alone, `left_on`, and `updated_at`
    moved by any edit), and the institute's audit log is written by the application, not a
    billing record: hence the daily count of its own.
- **Open for 5b** (the review of #215, round 1, SF3; not built in 5a; **both built in 5b:**
  SS-5b.12 and SS-5b.13, the owner's decisions of 30 Dec 2026, "Part 4 as built: paying by bKash,
  checked by hand (5b)"):
  - **A lapsed trial that pays after the 1st: that month is never billed.** The monthly run skips
    it while it is ARCHIVED (`suspended`), the first-invoice sweep then finds its first invoice
    (`exists`), and later `old`. Example: it subscribes on 31 Jan (a one-day invoice) and is
    lifted on 5 Feb: February is free. A possible fix in 5b: the lift moves `billing_starts_on`
    to the lift day when that day falls in a later month, so the sweep bills the rest of it by
    days.
  - **The deletion is not held.** Subscribing does not postpone the `TRIAL_LAPSED` exit's deletion
    date (`delete_after`). A possible fix in 5b: an open first invoice holds the deletion.

### Part 4 as built: the student count, a daily average (5a-2)

**Tier C draft (the owner merges), stacked on 5a (#215). Built 30 Dec 2026.** It closes the one
count dodge 5a left (SS-5a.14, "The student count"): a per-student month billed on the students
active at the moment its invoice is written. Self-serve institutes only; platform-made ones keep
today's count at the run. No price in code, no new role, no new queue, no Docker or deploy change.

- **Database:** three migrations. `20261230115900_invoice_line_students`: the invoice line kind
  `CATCH_UP_STUDENTS` (a new enum value needs its own migration). `20261230120000_billing_student_days`:
  the table `tenant_student_days`, the daily system function, the count helpers, the cover test
  and the one write of a day, `platform_invoices.students_rule` (which rule set an invoice's
  count), and `generate_invoices`, `billing_catch_up` and `platform_get_invoice` made again
  (`CREATE OR REPLACE`, signatures kept). `20261230120100_billing_student_days_trigger`: the
  triggers on students (SS-5a2.10). Since 5a-5 a fourth,
  `20270101110000_billing_student_days_at_commit`: the count taken at each change's commit
  (SS-5a2.10, "Fixed in 5a-5").
- **API:** the daily job (a second scheduler on the `platform-billing` queue), and `GET /billing`'s
  count from the same SQL.
- **Web:** "average active students" on `/billing`; on the platform's invoice lines "average
  active students" or "active students when billed", by the rule that set the count; the
  count true-up's line ("Students above the billed count"), and the job's audit entry; bn and en.

**The owner's decision (owner, 30 Dec 2026)**, word for word: "Student count (the open gaming
issue): bill PER_STUDENT on the average daily active student count over the billed period, rounded
up. A daily system job records each institute's active count once a day (idempotent, SYSTEM
actor, its own table with RLS as usual); a missing day uses the previous day's count. Catch-up
lines use the same average for their days. Tests: a one-day drop before the run barely changes
the bill; a mid-month swap of leaving and joining students is not double-charged; a missed day."
It replaces 5a's open item "must be decided before step 6" (the count at the run).

**Automated security scans (30 Dec 2026).** Four scans of the branch changed it while it was
built; each change was a default, confirmed by the owner on 30 Dec 2026: SS-5a2.4's larger of
the average and the live count (first scan), SS-5a2.9's count true-up (second scan), and
SS-5a2.10's trigger with SS-5a2.2's one daily sample and SS-5a2.7's hidden times (the fourth,
after the first and third had moved the sample to every hour at :30, then to a random moment of
each hour: any sample can be planned around).

**The open defaults, 31 Dec 2026** (here and in 5b below). The owner: "All other open defaults
(platform-made institutes' bKash references, the TXABC1234567 case, the remaining 5a-2 and 5b
defaults): confirmed as built, as long as no honest owner pays for something they did not have
and nothing is charged twice." Each default that meets that condition is marked "confirmed (the
owner, 31 Dec 2026)" with its check in a line; one that does not stays open and says why.

**Decisions** (anything not in the owner's words is a default, marked):

- **SS-5a2.1 The table.** `tenant_student_days`: one row per observation of an institute's active
  students (≥ 0, CHECK) on a day (an Asia/Dhaka date), and its `kind`: `CHANGE` (the trigger,
  SS-5a2.10) or `SAMPLE` (the daily job, SS-5a2.2). **Inserted only, never updated or deleted**
  (the review of #217, round 1, S1; confirmed, the owner, 31 Dec 2026: it changes how a day's
  records are kept, not what the day counts, its largest record): a day was one row that each change
  updated, so two student writes in one institute waited for each other until the first
  committed, and an import's row and a recycle-bin restore, each also locking a section,
  deadlocked. Now each write adds its own row and never waits on another's. **A day's count is the
  largest of its rows.** No unique (institute, day), but one `SAMPLE` a day (a partial unique
  index); an index on (institute, day, count) makes a day's count, and the write's "is the day
  already this high?", one index step (checked with `EXPLAIN`, tested). Rows: one per change
  that raises its day (since 5a-5 one per transaction, at its commit: 1,000 admissions in a day,
  each its own request, are 1,000 rows; an import in one transaction is one), and one sample per
  institute a day; a change that switches students off adds none once its day already shows the
  count before it (as the day's first record it adds that count, which is what defeats the
  dodge).
  A tenant table (forced RLS, `tenant_isolation`). `jantrik_platform` reads and inserts only (no
  `UPDATE` or `DELETE` grant, no update policy); `jantrik_app` reads past days' counts only, by
  column (SS-5a2.7). The ids are random (version 4, a CHECK), never time-ordered: the export
  orders by them, and a version 7 id would tell when a count was taken. Exit class
  `JANTRIK_ACCOUNTS`, with the ledger: it is what a month was billed on; the export leaves out
  `kind` and `created_at`.
- **SS-5a2.2 The daily job** (the owner: once a day, idempotent, SYSTEM).
  `platform_system_record_student_days()` adds each covered institute's `SAMPLE` for today
  (Asia/Dhaka): its `students` ACTIVE and not deleted, through `billing_active_students()`, the
  one count every bill uses, and `billing_add_student_day()`, the one write of the table, shared
  with the trigger (SS-5a2.10). One sample a day: a rerun that day adds none (`ON CONFLICT DO
NOTHING` on the partial unique index). A day's count is its largest row, never lowered, as a
  day's setting is its dearest at any moment (SS-5a.14). Since 5a-5 every count kept is a level
  the institute had once committed (SS-5a2.10; before it, two changes at once could record a
  little more than the day's true peak: "Fixed in 5a-5" below). With the trigger, the job
  records the level of a day with no change; a missed run leaves the day to the day before's
  count. Defaults, confirmed (the owner, 31 Dec 2026: when and for which institutes a count is
  taken; each records a count the institute had, once a day):
  - **23:00 Asia/Dhaka** (`0 23 * * *`), so a month's last day is recorded before the next
    morning's 06:00 run, and the two never overlap; retried as the other jobs. (The first scan
    moved it to every hour at :30, the third to a random moment of each hour; the fourth brought
    it back to once a day with the trigger (security scan, 30 Dec; confirmed, 31 Dec).)
  - **A second scheduler on the `platform-billing` queue** (`student-days`), not a new queue: the
    queue is kept at read-only (`KEPT_QUEUES`) and its jobs name no institute.
  - **Which institutes** (`billing_student_days_covered()`, the job's and the trigger's one test):
    self-serve ones in every state the billing reads: TRIAL (a first invoice's window is the
    trial), ACTIVE, SUSPENDED, and read-only under a `TRIAL_LAPSED` or `UNPAID` exit. Not a
    `DELETED` one, nor one whose leaving has started: an open admin's exit (from the day it is
    recorded), or any exit the purge has begun. The job and the trigger write only their own
    table and take no lock but the foreign key's on the institute's row (`KEY SHARE`, which no
    exit step and not the month's run waits on), so they can neither block nor undo a deletion.
  - **Its audit row** (`STUDENT_DAYS_RECORD`, actor SYSTEM, cause `STUDENT_DAYS`, the day and the
    counts) only when it wrote a row, as the daily first invoices. The trigger writes none.
- **SS-5a2.3 The average** (`billing_average_students(institute, from, to)`). Each day of the
  window, as dates (`from + i`, never timestamps: #215's N1), counts its own row, or **a missing
  day the latest earlier row's count** (the owner). Then `ceil(sum ÷ days)`, **rounded up** (the
  owner). Defaults, confirmed (the owner, 31 Dec 2026: no day before the institute existed is
  counted, and with no record the count is one it has now, which an in-advance invoice bills
  anyway, SS-5a2.4): **days before the institute's first row are not counted**
  (the window starts at its first recorded day: an institute created inside it); with **no row on
  or before the window's end, the students active now** (every institute until the job first runs
  after the deploy).
- **SS-5a2.4 In-advance invoices: today's count** (the owner, 31 Dec 2026: "SS-5a2.4: change it.
  The advance invoice bills today's count. The end-of-month upward correction stays and closes the
  dodge."; built in 5a-4, "Part 4 as built: today's count (5a-4)" below). The owner said "over
  the billed period", but an invoice is issued in advance, before its period's days have
  happened. **Every in-advance invoice of a self-serve institute (the monthly run, the first
  invoice, a yearly invoice, the button's reissue of a month never settled) bills the students
  active now**, when it is written: `billing_advance_students(institute, start)` returns
  `billing_active_students` and the rule `INVOICE_DAY` (kept with the invoice, `students_rule`,
  SS-5a2.7). The count is the ledger row's baseline, set once as in 5a; a voided month billed
  again keeps its first settlement's (and its rule). **A period billed after it ended bills its
  own average** (SS-5a4.1, the reviews of #221, rounds 1 and 2; default, owner to confirm (31
  Dec)): its days are known, so it bills them as its true-up would (`PERIOD_AVERAGE`), and
  nothing is added later; a year with months over bills no more than their lowest own average,
  and a year billed again after a void keeps its first count. **The true-up stays and closes the dodges**
  (SS-5a2.9): an ended month whose own average rose above the count it billed adds the difference
  at its paid setting to the next invoice, never a credit; a yearly month is topped up (SS-5a3.1).
  So a count lowered for the run is billed a month later, not lost:
  - students switched off before the run and back after it: the run bills the low count; the
    month's own days keep the full count (the trigger records a day's count before a drop,
    SS-5a2.10), so the next invoice adds the difference at the month's average (tested);
  - every student switched off for the run: with no minimum, a ৳0 `NO_STUDENTS` month, final (5a:
    never billed again), and its true-up on the next invoice at its own average (with a minimum,
    the run bills the minimum, and the true-up the month at its average less the minimum, both
    priced by the same setting, so the month costs what its average costs). SS-5a2.9 always took a ৳0
    month in (the catch-up's ledger rows are those billed by a live invoice or at ৳0); nothing
    new was needed, and it is now tested as the dodge's defence;
  - a trial that records few students, subscribes and then imports: its first part month bills
    the low count, and the next invoice adds the rest by the part month's days (tested);
  - a yearly plan bought at a low count: each month above it is topped up at the yearly rate
    (5a-3); a year at ৳0 is a ৳0 month as SS-5a3.6 decided (tested).

  **What this charges an honest owner** (the review of #217, round 1, S3): a school whose
  students fall pays its count now. 300 active students to the 10th of a 30-day month, 200 from
  the 11th: the next month's invoice bills 200, and the month of the fall, billed in advance at
  the 300 of its 1st, is never credited (no refund or credit, unchanged); its own average (234) is
  below its 300, so it gets no true-up (tested, a 31-day month: 200, no line). A school that grows
  pays its count now, plus the true-up of the month it grew in (tested). **Replaced** (the
  owner's of 30 Dec 2026, from the first security scan): the larger of the average over the month
  before the invoice's first day and the students active now. It billed that school's next month
  at 234 for its 200 students, a fall a month late, and was not marked on 31 Dec 2026 for not
  meeting the owner's condition ("no honest owner pays for something they did not have").

- **SS-5a2.5 Catch-up lines** (the owner: "Catch-up lines use the same average for their days").
  For each day of an ended period, its dearest setting at any moment of the day is weighed against
  the paid setting at that day's count; a line is a run of days with the same dearer setting, as
  in 5a. Each line is priced at **the average of its own days, rounded up**, both settings at it:
  (its month − the paid month) × days ÷ the month's days, half up; a line at ৳0 or less is left
  out. It replaces 5a's "the period's own count" (MF1), and is still fixed by history: no change
  before a run can lower it. Default, confirmed (the owner, 31 Dec 2026: such days are only those
  before an institute's first record, which no self-serve institute has inside a billed period,
  none being self-serve before step 6 and each recorded from its trial's first day; the line
  charges a dearer setting the institute had, once): **days with no row on or before them count
  the period's own count** (the ledger's baseline), not the students active now, so the 05:59
  dodge cannot lower a catch-up either before the job's first rows. Such a day is in the line's
  average as one of its days at that count (the review of #217, round 1, N3: the code had left
  those days out; tested with the deploy month, rows from the 15th only).
- **SS-5a2.6 Self-serve only.** Default, confirmed (the owner, 31 Dec 2026: a platform-made
  institute is billed exactly as before 5a-2): a platform-made institute's invoices
  keep the students active at the run (as before 5a-2), and neither the job nor the trigger
  records a row for it.
- **SS-5a2.7 The pages, and what the institute sees.** Defaults, confirmed (the owner, 31 Dec
  2026: what the pages show; nothing is charged by them): `/billing`
  shows the count the next invoice would bill, and says so: since 5a-4 the students active now
  (`billing_active_students`, the count `billing_advance_students` bills; before, the larger of
  the average over its window and the students active now), and that a month whose own average
  comes out higher adds the difference to the next invoice. The platform's invoice dialog names each count by the rule that set it, kept with the
  invoice (`platform_invoices.students_rule`, the review of #217, round 1, N5): a per-student or
  package line "average active students" (`DAILY_AVERAGE`: only an invoice billed between 5a-2 and
  5a-4, none in production) or "active students when billed" (`INVOICE_DAY`: every self-serve
  invoice since 5a-4 whose period was not over; counted at the run, which an admin may
  date back, and a month billed again keeps its first count) or "average active students, billed
  after the period ended" (`PERIOD_AVERAGE`, SS-5a4.1, since 5a-4's review 1); a catch-up line "average active
  students" (its own days'), or just "students" on an invoice with no rule (a month first billed
  before 5a-2 and billed again after it); a true-up line's count is always its days' average. A
  platform-made institute's invoice, and every invoice before 5a-2, has no rule: "students".
  The platform's usage counts ("Active students") stay the students active now: they are no
  estimate of an invoice. bn and en, Bangla digits. **The institute sees no sample times** (the
  fourth scan (security scan, 30 Dec); confirmed, 31 Dec), enforced in the database:
  `jantrik_app` reads `tenant_student_days` by column (`id`, `tenant_id`, `day`,
  `active_students`; never `created_at`, nor `kind`, which would tell a change from the sample;
  `id` because the export orders by it, and it is random), and a restrictive policy hides today's
  rows (Asia/Dhaka) from it. So `/billing`'s estimate and the export carry past days' counts only;
  the billing (as `jantrik_platform`) reads every day.
- **SS-5a2.8 Deploy.** `migrate` needs no API stop: `generate_invoices`, `billing_catch_up` and
  `platform_get_invoice` keep their signatures and grants, and with no row yet every count is the
  live one, as before. The trigger starts with the migration; the previous release runs beside
  it unchanged (it never runs the new job, and the trigger only writes the new table). No
  deploy.md paragraph.
- **SS-5a2.9 The count true-up** (the second scan; owner, 30 Dec 2026: "End-of-month correction
  upward only, no credit"). The count an in-advance invoice bills is fixed when it is issued, so students added after
  it would never be billed for that month. Each ended MONTHLY period not caught up yet gets, in
  the same catch-up step as the settings and marked once by the same `caught_up_by`: A_M, the
  average over the period's own days (as SS-5a2.5: days before any row count the baseline), B,
  its baseline count, and P, its paid setting. When P's month at A_M is dearer than at B, one line
  (`CATCH_UP_STUDENTS`): the difference, by the period's days (a first part month by its days),
  half up. Never a credit when A_M is below B (the owner: no refund or credit). A ৳0 period gets
  it too, `NO_STUDENTS` included, and stays final (nothing bills the month itself again; the
  true-up is a line on the next invoice). A month voided and never reissued gets none. It does not
  overlap a setting catch-up: that one is the setting's difference at its days' average, this one
  the count's difference at the paid setting.
- **SS-5a2.10 The trigger on students** (the fourth scan; owner, 30 Dec 2026: "Recording at every change
  plus 23:00 Dhaka"; at the change's commit since 5a-5, the owner, 31 Dec 2026: "Two student
  changes at the same instant: yes, fix it in its own small PR."). Any sample can be planned
  around: a fixed time, or a random one an owner can see has run. So each change of an
  institute's active students records the count when its transaction commits. Statement-level
  `AFTER` triggers on `students`, one each for `INSERT`, `UPDATE` and `DELETE` (transition tables
  allow one event and no column list), add each statement's change to the transaction's tally:
  for each self-serve institute it touched, the rows that entered "ACTIVE and not deleted" less
  those that left it. At the commit, under the institute's lock, a `CHANGE` row records the
  larger of the count just before and just after the commit, when that raises the day: after is
  the count the commit makes, before is after − the transaction's change. So every count recorded
  is a level the institute had once committed, and the day keeps the level it started at (its
  first commit records it) and every level it reached. An `UPDATE` that moves no row in or out of
  it (a name, a status between two inactive ones) adds nothing and counts nothing; a transaction
  that does counts each institute's students once, at its commit, however many statements it ran
  (an import in one transaction is one count and one row). So students switched off and on within
  a day leave the day at its full count, whatever the time (in one transaction or two), and a
  graduation (500 → 400) records 500 that day and 400 the next day from the daily job. A
  rollback, or a savepoint rolled back, records nothing.
  - **The tally** (`billing_student_tallies`, 5a-5): the transaction (`pg_current_xact_id()`), the
    institute and its net change; one row per pair. No row is ever committed: the commit removes
    its own, and a rollback removes them with it. No login has a grant (`jantrik_platform`'s two
    definers alone read and write it), so no SQL in a transaction can forge its change. A setting
    (`set_config`) could be set by any SQL, as the request context could before P1-J8; a
    transaction that cleared its own would hide its additions from the count (an owner billed
    less, never more). Default, owner to confirm: the table, not a setting. No RLS (Jantrik's
    working rows, `institute_id`, as `platform_invoice_reminders`), no foreign key (its check would
    lock the institute's row at every student statement). Exit class `JANTRIK`, never exported.
  - **The functions:** `billing_students_changed()` (the statement triggers: the change into the
    tally, for an institute whose `origin` is `SELF_SERVE`; no count, no row of the days) and
    `billing_student_days_commit()` on `billing_student_tallies_commit`, a constraint trigger
    `AFTER INSERT` on the tally, `FOR EACH ROW`, `DEFERRABLE INITIALLY DEFERRED`: it fires at the
    commit, once a transaction (its first event takes the whole tally; the others find nothing).
    It takes the advisory lock of every institute in the tally, in one order (the keys'), counts
    each covered institute's students in a new statement (every commit before the lock, and its
    own changes), and writes through `billing_add_student_day`. Both are definers owned by
    `jantrik_platform` (the role that writes the days, as the job's function), search_path pinned,
    EXECUTE revoked from PUBLIC and granted to no login. They take each institute from the
    students' rows, which RLS (or a trusted definer) checked as they were written, and never read
    the context. They share the count (`billing_active_students`), the cover test and the write
    with the job. `SET CONSTRAINTS … IMMEDIATE`, which any login may run, fires it early: each
    statement then records as it ends, and the commit records the rest; nothing is lost (tested).
    It can also record more than the institute had: a change undone later in the transaction
    (10 on, `IMMEDIATE`, 10 off) leaves a row of 310 for a level that stayed 300 (the review of
    #222, round 1, N1, probe D5). No app code runs it.
  - **An origin changed in the transaction** (the review of #222, round 1, S1; probe D3): the
    statements check the origin as each runs, so changes made while the institute was
    platform-made are in no tally, and an institute made self-serve after such a change had a
    "before" it never had (300 committed, 100 on while platform-made, the flip, 50 off: 400
    recorded, for committed levels of 300 and then 350). `billing_tenants_origin_changed()`, a
    third definer of the same kind, on `tenants_student_days_origin` (`AFTER UPDATE OF origin`
    on `tenants`, `FOR EACH ROW`, `WHEN` the origin changes), marks the institute in the
    transaction's tally (`origin_changed`; a row of net 0 if it had none), and its commit records
    only the level it makes: its levels before were a platform-made institute's (or, made
    platform-made and self-serve again, counted only in part), and a level its commit makes is
    one it has. Made platform-made, it is not covered at the commit: nothing is recorded. The
    trigger takes no lock but its own row of the tally, and the statements' path is unchanged (so
    is the cost below).
    No path changes an origin today; step 6's sign-up is the first. Tested both ways (the flip
    after a write and first; the reverse; away and back), and the mark ignored fails them. A flip
    with no change of students marks the institute too: its commit records the level now (one
    `CHANGE` row, no tally row left), a real level, and the start of its self-serve billing (the
    review of #222, round 2, N-d; probe P3; tested). Only a real change of the origin marks: an
    `UPDATE` of `tenants` that sets the origin it already has, or another column, adds no tally
    row, so a later change of students keeps the level before (round 2, N-b; probe P4; tested,
    and the mark on every update of `tenants` fails it).
  - **A flip to self-serve and a student change at once** (the review of #222, round 2, N-c;
    probe P5b; not handled): a student statement that ran while another transaction's flip to
    self-serve was not yet committed saw a platform-made institute and added nothing to the
    tally. If the flip commits first, that change is recorded at neither commit (from 300, 100
    on: 300 recorded, 400 active); the days show the level before it until the next change or
    the 23:00 sample. It can only under-count (an owner billed less, never more), and no path
    flips an origin today. Left as is (default, owner to confirm).
  - **The day and the level** (5a-5; defaults, owner to confirm, each recording only a level the
    institute had): the day is the commit's Asia/Dhaka date (`clock_timestamp()` under the lock),
    the day the level is reached, not the day its transaction began. A commit whose trigger runs
    just before midnight but whose commit lands just after is dated the day before, by
    milliseconds (the review of #222, round 1, N5; not tested: midnight cannot be, without a fake
    clock). A transaction that changes a self-serve institute's students commits under READ
    COMMITTED only (`BILLING_READ_COMMITTED` otherwise; every app transaction is, MD-31): an older
    snapshot could miss a commit made before the lock and record a level that never was. It is
    checked before any lock (the review of #222, round 1, N3), so such a commit fails at once and
    never waits behind another (tested).
  - **The `DELETE` trigger** (the review of #217, round 1, N6): students are not deleted in use
    (deactivated, or soft-deleted with `deleted_at`), but `jantrik_app` may delete them, and "no
    code path does" is no rule the database keeps. A delete of rows that were ACTIVE and not
    deleted records the count before it (after + those rows); one of inactive or soft-deleted rows
    writes nothing. The exit's purge (X2b) deletes students when the institute is no longer
    covered (its leaving has started), so no day is written or re-created while it removes rows;
    the days are kept with the ledger after it, so no `tenants` delete meets them. **For X2b (not
    built; the review of #222, round 1, S2):** a purge that deletes a still-covered institute's
    students and then its days, in that order, leaves a `CHANGE` row written at its commit, and a
    later `DELETE FROM tenants` then fails on the `RESTRICT` foreign key (probe A2). The purge
    must make the institute uncovered in or before the transaction that deletes its students (its
    exit marked deleted, or its status `DELETED`), and delete the days after that; or delete the
    students, the days and the institute's row in one transaction. Those orders write no row
    (tested: A1, A3, A4).
  - **Who writes students:** the institute (`jantrik_app`) and the owner role (seed, tests), each
    in the institute's context. No platform or system path does: `jantrik_platform` and the
    platform login have no write on `students` (tested), so the trigger meets no writer without a
    context, and would not need one. Only the owner role writes more than one institute's
    students in one transaction (the seed writes one institute at a time; tests); the commit locks
    them in one order (tested, two transactions in opposite orders).
  - **Cost** (the review of #217, round 1, N1; measured again for 5a-5): the app writes one student
    per statement, each request its own transaction, so the test times 1,000 one-row inserts in an
    institute of 3,000 students. In 5a-2, inside one transaction: 1.17–1.26 ms a write self-serve,
    0.36–0.42 ms platform-made. Since 5a-5, with a real commit after each insert (a developer PC,
    31 Dec 2026; seven runs, each interleaving 5a-2's trigger and 5a-5's in four rounds of 250,
    three of them with no trigger as well; `synchronous_commit` off, so the disk's flush does not
    drown the difference): **self-serve 1.86–2.25 ms a write, against 1.67–2.02 ms with 5a-2's
    trigger** (about 0.2 ms more: the tally's row, the deferred event and the lock);
    **platform-made 0.31–0.42 ms, against 0.82–0.97 ms** (a statement checks the origin only; the
    cover test runs at the commit, for a self-serve institute); 0.22–0.29 ms with no trigger. 250
    one-row inserts in one transaction: self-serve 0.26–0.43 ms a write, against 0.77–1.03 ms (one
    count at the commit, not one a statement), platform-made 0.23–0.28 against 0.22–0.36. Most of
    a self-serve write's cost is still the count of the institute's students
    (`students_tenant_id_status_idx`), which grows with the institute; the day's look-up is one
    index step. A one-row status change adds one count at its commit; a one-row change of another
    column adds none (tested through the transaction's scan counts).
  - **Locks:** none on the days (S1): a write inserts its own row, and the day's count is a
    maximum read at billing, so no student write waits on another's day, and the review's cycle
    (an import's row, then a restore locking the same section) does not deadlock (tested, with two
    connections, and two single inserts at once). Since 5a-5, one lock per institute, an advisory
    transaction lock (`hashtextextended('student-days:' || institute, 0)`), taken at the commit
    only: two transactions that changed one institute's students commit one after the other (the
    second waits for the first's commit), never while their statements run. It is the last lock
    its transaction takes, and a commit is visible before its locks are released, so no other
    commit of the institute's students comes between the "before" and the "after". What its
    holder still needs: the other institutes' locks (in the one order), the day row's insert (no
    unique index a `CHANGE` row meets but its random id), and that row's foreign key, `KEY SHARE`
    on the institute's `tenants` row, which only `FOR UPDATE` (or a key update or delete) blocks.
    No transaction that writes students takes one: `platform_set_institute_status` takes `FOR NO
KEY UPDATE` since 20261022010000, the billing and the exits take `FOR NO KEY UPDATE` or
    `FOR SHARE`, and the platform writes no students. So a transaction waiting for the lock holds
    nothing its holder needs (tested: two institutes in opposite orders, and the review's two
    cases). Two edges, on no app path: a transaction that also wrote a table whose deferred check
    takes locks at its commit (payments, boarding and meal-plan dues, payroll) could fire that
    check after this one, and no service that writes students writes those tables in its
    transaction; and `SET CONSTRAINTS … IMMEDIATE` holds the institute's lock from then to the
    transaction's end, so more writes after it, against another writer committing, can end in
    40P01, which the API answers as 409 `BUSY` (the review of #222, round 1, N2; probe C2). Either
    could end only in a deadlock error, never a hang. A transaction that changed an institute's
    origin waits for the lock holding the institute's row `FOR NO KEY UPDATE` (its update), which
    a holder's `KEY SHARE` does not conflict with.

**Open for the owner** (none built):

- **A fall is billed a month late and never credited** (SS-5a2.4, the review of #217, round 1,
  S3): 300 students to the 10th, 200 from the 11th of a 30-day month bills the next month at 234
  for 200 students. Owner, 30 Dec 2026: as built, upward only, no credit. **Closed by 5a-4** (the
  owner, 31 Dec 2026: "The advance invoice bills today's count"): that next month bills 200.
- **Students added after an invoice** are billed for that month by the next invoice's count
  true-up (SS-5a2.9), monthly plans only. A yearly plan has no ledger rows, so no such true-up:
  since 5a-3 each ended month of a self-serve year is topped up instead when its own average is
  above the year's count (SS-5a3.1, "Part 4 as built: a yearly plan's monthly top-up (5a-3)").
- **A yearly plan was set by one month's average; since 5a-3 each month is topped up upward, never
  credited; since 5a-4 the year bills the students active when it is issued** (the review of
  #217, round 1, S2). Two cases:
  - An honest owner: a yearly plan from 1 January; a graduation takes 500 students to 400 on 20
    December. December's average is 465 (the 20th counts 500), so the year billed 465 × 12: 780
    student-months above the 400 they will have, never credited. Since 5a-4 it bills 400 × 12.
  - A dodge: an owner keeps all but 10 students inactive through December and reactivates them at
    06:01 on 1 January, after the run. The year bills at 10. **Since 5a-4 the dodge is easier**:
    the whole of December is no longer needed, a drop for the run alone (a few minutes around
    06:00 on 1 January) sets the year's count, and every student off gives a ৳0 year (open for
    the owner, "Part 4 as built: today's count (5a-4)", SS-5a4.3).

  Yearly plans are set by platform admins only (SS-19), so an admin sees the count before choosing
  yearly. Owner, 30 Dec 2026: "Yearly plans: change it to a monthly top-up. When a month's daily
  average is above the count the yearly invoice billed, the extra students for that month are
  added to the next invoice at the yearly per-month rate (with the yearly discount). No credit
  when the count falls." Tests the owner asked for: the December-drop dodge is closed; an honest
  shrinking school pays the yearly count and nothing more; no month is topped up twice. Built in
  5a-3 (SS-5a3.1 to SS-5a3.9): the dodge's year still bills 10, and each month after it is topped
  up to its own average at the yearly rate; the honest school's year billed 465 and nothing more
  (400 a month is below it: no line, no credit); since 5a-4 it bills 400 and nothing more.

**Fixed in 5a-5 (the owner, 31 Dec 2026):**

- **Two changes at the same moment could record a count that never existed** (the review of
  #217, round 1, M1). Each statement on `students` counted the students "after" it as its own
  transaction saw them, without another transaction's uncommitted rows. One transaction switching
  100 students off while another added 100, both from N, recorded N and N + 100, though the
  committed levels were N, N − 100 and N again; two adding 100 each recorded N + 100 twice while
  the level became N + 200. It was left open on 31 Dec 2026: it did not meet the owner's
  condition of that day (the day could count students the institute never had at once, so an
  honest owner could pay a little for them). The owner, 31 Dec 2026: "Two student changes at the
  same instant: yes, fix it in its own small PR." Built in 5a-5
  (`20270101110000_billing_student_days_at_commit`, SS-5a2.10): the count is taken at each
  change's commit, under the institute's lock, so every row is a level the institute had once
  committed, and the day still keeps the level it started at and every level it reached. Tested
  with real commits on two or three connections: the off-and-on pair in both commit orders, two
  adds (N + 100, then N + 200), a rollback and a savepoint, two institutes in opposite orders
  (no deadlock). It meets the condition: no row is above a level the institute had, and no
  change is counted twice. Its three defaults wait for the owner (SS-5a2.10: the tally a table
  no login can write, the commit's day, READ COMMITTED only). Review round 1 (#222): an
  institute whose origin changes in the transaction records only the level its commit makes
  (S1); READ COMMITTED is checked before any lock (N3); the purge's safe orders are noted for X2b
  (S2). Review round 2: only a real change of the origin marks (N-b, tested); a flip with no
  student change, and a flip and a student change at once, are noted (N-d, N-c).

**Tests:** `student-days.test.ts` (the owner's three: a one-day drop, a mid-month swap through the
trigger in both orders, a missed day; rounding up; an institute created inside the window; no
rows; a first invoice after a trial; a yearly start; a catch-up line at its own days' average, two
lines with different averages, and the deploy month's days before the first row; February in a
leap year; a platform-made institute unchanged; the 05:59 dodge; the larger of the average and
the live count, and the rule each invoice keeps; the count true-up, once, none when the average
fell, a `NO_STUDENTS` month's; the job: one sample a day, its locks, the Dhaka day at 18:00 UTC,
the institutes it skips, no direct write, update or delete by a login, the app login's past days
without times or kinds; the trigger: switched off and on within a day, a graduation, another
column, the scan counts, a delete, no login runs it, an institute whose leaving has started and a
purge's delete, no platform or system writer, two writes at once (the review's deadlock, two
single inserts), 1,000 one-row inserts and the days' index; since 5a-5, with real commits on two
or three connections, the off-and-on pair in both commit orders, two adds, a rollback and a
savepoint, two institutes in opposite orders, one transaction off and on again, an import in one
transaction, `SET CONSTRAINTS`, READ COMMITTED only; since #222's review round 1, an origin
changed in the transaction both ways, a savepoint released, a commit trigger fired in a savepoint
rolled back, a commit failing on a later deferred foreign key, no lock for a platform-made write,
a REPEATABLE READ commit refused before any lock, and the purge's safe orders; since round 2, the
same origin set again or another column changed, no mark, a flip with no student change, and the
helpers' `forgetTally` refusing a real change), the schema checks
(the writers, callers, grants, the column grant, the restrictive policy, the indexes and CHECKs,
the trigger definers, the three triggers, the commit trigger and the origin's trigger enabled, the
tally's grants, key and columns), the exit class of the tally, the job's schedule, the API's count
and the dialog's wording.

### Part 4 as built: paying by bKash, checked by hand (5b)

**Tier C draft (the owner merges), stacked on 5a-2 (#217). Built 31 Dec 2026.** An owner of a
self-serve institute pays an invoice by bKash Send Money to Jantrik's number and types the TrxID;
a platform admin checks it against the bKash statement by hand and approves or rejects it. An
approved claim is a payment recorded by the same SQL as the platform's payment form. Paying a
lapsed trial's first invoice lifts its read-only at once. No bKash API, no network call, no price
and no bKash number in code, no new role, no new queue, no Docker or deploy change. Every rule here
is for self-serve institutes only (`tenants.origin = SELF_SERVE`); platform-made ones keep the
payment form alone.

- **Database:** one migration, `20261231120000_billing_bkash_claims`: the setting
  `platform_settings.bkash_number`, the table `platform_payment_claims`, the payment helper, the
  claim definers, the lift, `platform_record_payment` and `generate_invoices` made again
  (`CREATE OR REPLACE`, signatures kept), and the exit CHECK a system cancel needs.
- **API:** `POST /billing/claims` and the claims in `GET /billing`; the platform's
  `/platform/payment-claims` list, approve and reject; `PUT /platform/settings/bkash-number`; the
  lift's safety run in the daily trial job.
- **Web:** on `/billing`, how to pay and the claim form under each open invoice, and its claims;
  the platform's "Payments to check" page (its own route, `/platform/payment-claims`); the bKash
  number on `/platform/settings`; the audit labels; bn and en.

**The owner's decisions (owner, 29 Dec 2026):** Step 5 GO. Jantrik's bKash number goes in the
platform settings; nothing hard-coded. Payment claims are checked by hand by a platform admin. No
real bKash. No prices in code. (SS-16's "a bKash claim waiting adds 3 days" is step 5c's, not
this step's.)

**Decisions** (anything not in the owner's words is a default, marked):

- **SS-5b.1 Jantrik's bKash number** (owner, 29 Dec 2026: a platform setting). The column
  `platform_settings.bkash_number`: a Bangladesh mobile number in the fees' form
  (`+8801[3-9]` and 8 digits, a DB CHECK), NULL until a platform admin sets it on
  `/platform/settings`. Set or cleared by `platform_set_bkash_number`, audited
  `SETTINGS_BKASH_NUMBER` (from and to). The app login reads this column (the owner's page, the
  claim's check). **While it is NULL** the owner's page shows no claim form, only "Paying by bKash
  is not open yet. Please contact Jantrik.", and a claim is refused (409 `CLAIM_NOT_OPEN`).
  Clearing it again closes claims; claims already waiting stay and may still be approved or
  rejected (confirmed, the owner, 31 Dec 2026: an owner who already paid can still have it
  recorded; nothing is charged).
- **SS-5b.2 The claim.** A tenant table, `platform_payment_claims`: the institute, its invoice
  (a composite foreign key: never another institute's), the TrxID, the sender's number, the amount
  sent (paisa), the status (`PENDING`, `APPROVED`, `REJECTED`), the reason of a rejection, who
  claimed (a person) and when, which platform admin decided and when, and the payment an approval
  recorded (a composite foreign key too). CHECKs tie the status to its fields: `PENDING` has no
  decision; `APPROVED` has its admin, time and payment, no reason; `REJECTED` has its admin, time
  and a reason of 3 to 500 characters, no payment. **The TrxID** is stored trimmed and
  upper-cased, 8 to 12 letters and digits (bKash's are 10 today; confirmed, the owner, 31 Dec 2026: a check of the TrxID's form, which
  charges nothing). **The
  sender's number:** the same mobile form. **The amount:** at least ৳0.01 and at most what is due
  on the invoice when the claim is made (confirmed, the owner, 31 Dec 2026: an invoice is never
  recorded as paid beyond what it bills; an owner who sent more claims what is due and settles the
  rest with Jantrik by hand, never recorded as a charge).
- **SS-5b.3 Who may claim.** An ACTIVE OWNER (the `/billing` permission; checked in the database
  too, as the person in the signed context), for an invoice of their own institute that is open
  (`ISSUED`: not `PAID`, not `VOID`), while Jantrik's number is set. A read-only lapsed trial may
  claim: `@AllowedWhenTrialLapsed()` now marks this endpoint too (with `PUT
/billing/subscription`, and no other). **A platform-made institute is refused with 409
  `CLAIM_CLOSED`** (confirmed, the owner, 31 Dec 2026: an answer's code, nothing charged; its owner knows how it came to Jantrik, so a 404
  hides nothing). Another institute's invoice is a 404: row-level security hides it, and the
  foreign key refuses it in the database.
- **SS-5b.4 A TrxID once.** A partial unique index on the TrxID over waiting and approved claims,
  across all institutes: the answer is the same whoever holds it (409 `CLAIM_TRX_TAKEN`, "This
  TrxID has already been claimed"); a rejected claim frees its TrxID, so its owner may claim again
  with it. **One waiting claim per invoice:** a partial unique index on (institute, invoice) over
  `PENDING` (409 `CLAIM_WAITING`).
- **SS-5b.5 A daily limit.** At most 10 claims per institute in 24 hours (a fixed window of
  24 hours in Redis, the existing limiter: every claim that passes the API's checks counts,
  refused by the database or not, so the limit also slows guessing whether a TrxID is taken); the
  11th is 429 with `Retry-After` (confirmed, the owner, 31 Dec 2026: it limits attempts, nothing is
  charged).
- **SS-5b.6 Who writes a claim.** `jantrik_app` reads its own institute's claims and inserts them
  (the owner's columns only; a restrictive policy requires `PENDING` and the context's person as
  the claimant); it never updates or deletes one. `jantrik_platform` reads every claim and
  updates only the decision's columns, inside the two definers. Nobody deletes a claim. A trigger
  before insert (an invoker, under the app's row-level security) normalises the TrxID and
  refuses, before the row is written: no bKash number (`CLAIM_NOT_OPEN`), not self-serve
  (`CLAIM_CLOSED`), the claimant not an ACTIVE OWNER (`CLAIM_NOT_OWNER`), an invoice not open
  (`CLAIM_INVOICE_CLOSED`), an amount above what is due (`CLAIM_BAD_AMOUNT`). It reads the
  invoice without locking it (the review of #218, round 1, N5): a claim may be written `PENDING`
  on an invoice a payment made `PAID` meanwhile; harmless, since the platform's list shows the
  invoice paid and offers only Reject. **A known gap** (N6): a TrxID the payment form already
  recorded is not refused at the claim, since the app login reads only its own institute's
  payments and no right is added for it; the approval refuses it (`BKASH_REFERENCE_USED`,
  SS-5b.9), whatever institute or invoice holds it, and the admin rejects the claim. **The
  exit:**
  `JANTRIK_ACCOUNTS`, as `platform_payments` (exported, kept as Jantrik's record), with the
  deciding admin's id exported as `platform_payments.recorded_by_id` is.
- **SS-5b.7 "Payments to check".** A platform page of its own, `/platform/payment-claims` (the
  institute page is at 324.3 of its 326 KB). Waiting claims first, oldest first; then the decided
  ones, newest decision first. Each row: the institute, the invoice (its reference, period, amount
  due and paid so far), the amount claimed, the TrxID, the sender's number, when and who claimed;
  a decided one its decision, admin, time and reason. A filter by status (waiting by default).
- **SS-5b.8 Approving.** The admins who record payments today: any active platform admin with a
  session (the platform has no finer permissions, and none is added). The admin confirms the amount
  (prefilled with the claim's, editable). `platform_approve_payment_claim(claim, amount, ip)`, one
  transaction: it locks the institute, the invoice and the claim, in that order, then reads them
  (lock, then read); it refuses a claim that is not `PENDING` (409 `CLAIM_DECIDED`) and an invoice
  that is not open (409 `INVOICE_CLOSED`), and the payment form's own refusals (an amount below
  ৳0.01 or above what is due); it records the payment through `billing_record_payment`, the same SQL
  as `POST /platform/invoices/:id/payments` now (bKash, the TrxID as the reference, the admin as
  recorder), **paid on the day the owner claimed** (in the institute's time zone; confirmed, the owner, 31 Dec 2026: the day the owner paid, nothing
  charged); marks the claim `APPROVED` with the payment, the admin and the time; and writes
  `PAYMENT_CLAIM_APPROVE` to the platform's log and the institute's own (with the payment's own
  `PAYMENT_RECORD`). Two approvals at once: one payment, the other 409 (tested in part too, where
  only the claim's own lock stops the second). **The approve dialog** asks the admin to find the
  TrxID on Jantrik's bKash statement and match the sender's number, the amount and the invoice's
  reference, and to reject when one differs (the review of #218, round 1, N11): the defence against
  someone claiming another person's TrxID first.
- **SS-5b.9 A bKash reference once, for self-serve institutes** (confirmed, the owner, 31 Dec
  2026: it refuses only a TrxID already recorded, so one transfer is never counted twice, and an
  honest owner's transfer is recorded once; as
  rebuilt after the review of #218, round 1, M1, and the security reviews of b32a06a1 and of its
  follow-up). A platform-made institute's reference is stored as typed, trimmed, as before this
  step. For a **self-serve** institute's bKash payment:
  - **The TrxID alone**: the reference, trimmed and upper-cased, must itself be 8 to 12 capitals
    and digits (the claim's own CHECK), with nothing around or inside it, or the payment is
    refused (422 `BKASH_REFERENCE_SHAPE`, "Enter the bKash TrxID alone: 8 to 12 letters and
    digits"). It is checked before anything is dropped: stripping first let `Tx ABC1234567` pass
    as `TXABC1234567` and miss an earlier `ABC1234567`. Words around a TrxID
    (`TRX ABC1234567 PAID`, `ID: ABC1234567`), a space or dash inside (`ABC 1234567`), a
    placeholder (`-`, `N/A`) or none are refused: every bKash transfer has a TrxID. It is stored
    so (`abc1234567` is stored `ABC1234567`), so the stored reference is its own key.
  - **By the payment form** it is refused (409 `BKASH_REFERENCE_USED`) when a bKash payment with
    the same key is on another institute's invoice or on the same invoice. Another invoice of the
    same institute may hold it: one Send Money may cover two of its invoices.
  - **By an approved claim** it is refused when any bKash payment holds the key, whatever its
    institute or invoice, the claim's own institute's other invoices included: the claim's guard
    cannot see payments, so without this a TrxID the form recorded on invoice 1 and claimed on
    invoice 2 would be recorded twice. Only the form splits a Send Money.
  - **What a stored reference holds:** the key, when its letters and digits, upper-cased, are the
    key (a payment recorded before this step may hold spaces or dashes: `abc-123 4567`), or when
    the key is a whole word in it, joined to no other letter or digit (`TrxID: ABC1234567`,
    `Trx abc1234567`, typed on a platform-made institute or before this step; confirmed, the owner,
    31 Dec 2026, by the same check; the review of #218, round 2, N1); `ABC12345677` does not hold `ABC1234567`. The form
    and the approval read a stored reference alike.
  - **The lock:** a transaction advisory lock on the key, taken last (after the institute, the
    invoice and the claim), so two payments with one key at once are one and a refusal; not a
    unique index, because payments recorded before this step may already hold a reference twice
    and an index would fail the deploy. The claims' own `trx_once` still holds a TrxID once over
    all waiting and approved claims.
  - **What is left:** a prefix typed with no separator (`TXABC1234567`, 12 characters) has the
    TrxID's shape: typed now, it passes as another key; stored earlier, it does not hold
    `ABC1234567` (neither its letters and digits nor a whole word are the key). The approve dialog
    asks the admin to match the TrxID on Jantrik's bKash statement (SS-5b.8), and the form is used
    by platform admins only. **Confirmed as built** (the owner, 31 Dec 2026): a typing case, not
    data left over, so nothing is cleaned. Typed so, one bKash transfer can count twice in the
    institute's favour: that costs the platform, never the owner, and the admin's check against
    the statement catches it.
  - **Platform-made institutes** keep the form exactly as before this step (every rule of 5b is
    for self-serve institutes only, the owner, 29 Dec 2026): any reference or none, repeated
    freely. A self-serve payment is refused when a platform-made institute's bKash payment holds
    the key, but not the other way round. Checking platform-made institutes' bKash references too
    (across institutes, or with the self-serve ones) is not built: **confirmed as built** (the
    owner, 31 Dec 2026), by the same reasoning: a reference recorded twice there can only count one
    transfer twice in the institute's favour, which costs the platform, never the owner, and the
    admin's check against the statement catches it.
- **SS-5b.10 Rejecting.** `platform_reject_payment_claim(claim, reason, ip)`: a reason of 3 to
  500 characters, shown to the owner; audited `PAYMENT_CLAIM_REJECT` on both sides. The row stays;
  its TrxID is free again; the owner may claim again, with the same TrxID or another. READ
  COMMITTED only, as the approval, the payment and the lift (the review of #218, round 1, N10).
- **SS-5b.11 The lift.** When an invoice becomes `PAID`, by either path, in the same transaction
  (`billing_lift`, called by `billing_record_payment`): a self-serve institute with an open
  `TRIAL_LAPSED` exit, whose owner chose after the lapse, and with a paid invoice issued after the
  lapse, gets its exit cancelled and its access back: from read-only, the status it had before the
  exit, but ACTIVE for a `TRIAL` (never back to `TRIAL`, which would lapse again: confirmed, the owner, 31 Dec
  2026: the owner who paid gets access back, nothing charged); a `TRIAL` the API had not moved yet, ACTIVE; any other status kept, so an admin's
  suspension stays (the review of #218, round 1, N10, corrected the wording). As SYSTEM (no admin;
  the exit's `cancelled_by` stays empty and its reason is "The first invoice was paid."), audited
  `INSTITUTE_EXIT_CANCELLED` with the cause `INVOICE_PAID` on both sides. Idempotent: a second call
  finds no open exit. The exit CHECK now lets a system cancel name no admin, for a system exit only
  (an admin's exit is still cancelled by an admin). **`platform_system_lift()`** runs the same lift
  for every institute it fits, with no session, after the daily trial job's lapse: a safety net for
  a payment recorded while the previous release ran (the deploy). Step 5c extends `billing_lift`
  with the `UNPAID` exit.
- **SS-5b.12 A lapse paid after the 1st** ("Open for 5b", SF3, first item; owner, 30 Dec 2026: "a
  trial paying after the 1st is billed by days from the day it unlocks"). The lift moves
  `billing_starts_on` to its own day when that day falls in a later month than the paid first
  invoice's period, so the daily sweep bills the rest of that month by days. Subscribed 31 January,
  lifted 5 February: the sweep bills 5 to 28 February. Lifted in the same month as the invoice:
  nothing moves (the 1st's run bills the next month). Lifted two months later: the months between
  were read-only and are not billed; the lift's month is billed from its day. The move writes no
  setting history (`billing_record_setting`): nothing priced changed, and the month's "costs nothing
  extra" promise stays.
- **SS-5b.13 The deletion held** ("Open for 5b", SF3, second item; owner, 30 Dec 2026: "a
  trial's data is not deleted while its first invoice is open"). Issuing a lapsed trial's first
  invoice moves its exit's `delete_after` to no earlier than the invoice's due date + 30 days, as
  SYSTEM with the invoice's cause (`INSTITUTE_EXIT_DELETE_HELD`, both sides). A void does not move
  it back. The lift cancels the exit anyway. The purge (X2b) is not built yet: `delete_after` is
  the date from which a platform admin may delete by hand.
  - **Open for the purge (X2b, not built):** the purge must also skip an institute whose first
    invoice is still open (`ISSUED`), whatever `delete_after` says, since the owner's rule is
    "while open", not "until due + 30". The hold above stays as built.
- **SS-5b.14 A ৳0 choice does not lift** (confirmed, the owner, 31 Dec 2026: no money moves; a ৳0
  choice bills nothing and opens nothing). A lapsed trial whose choice
  comes to ৳0 gets no invoice (SS-5a.5), so nothing is paid and it stays read-only; its owner may
  choose again. So no choice opens an institute without a payment. **The admin's way out** (the
  review of #218, round 1, S4; tested): on the institute's page, "Cancel the exit", then
  "Activate". Cancelling alone does not work: the exit returns the institute to `TRIAL` with its
  trial end past, and the next daily run (9:00) lapses it again; "Activate" makes it ACTIVE, which
  the lapse leaves alone. (Moving the trial end on the plan first, then cancelling, gives a new
  trial instead.) **While no prices are set** (every module ৳0 and the minimum 0, as today),
  every lapsed trial's choice comes to ৳0, so no lapsed trial can pay its way out until a platform
  admin sets prices: until then each one needs the admin's way out. Whether a ৳0 choice should
  lift instead was the owner's to decide: kept as built (31 Dec 2026).
- **SS-5b.15 The owner's page** (`/billing`, bn and en, Bangla digits in bn). Under each open
  invoice: Jantrik's bKash number, the reference to write (the invoice's reference: `J` and the last
  8 characters of its id, upper-cased, as the platform's list shows it; the last, since a uuid v7's
  first 8 are its time: the review of #218, round 1, N7; confirmed, the owner, 31 Dec 2026: how the
  reference is written, nothing charged), the amount due,
  the steps ("Send Money ৳… to …, with the reference …, then enter the TrxID below"), and the form
  (TrxID, the sender's number, the amount sent, prefilled with what is due). The invoice's claims:
  waiting ("We check bKash payments by hand, usually within one working day"), approved, rejected
  with the admin's reason. Errors in plain words: a TrxID already claimed, a claim already waiting,
  not open yet, the daily limit. Mobile first (390 px), light theme, the form loaded on demand
  (`next/dynamic`), within the size budget.

**Tests:** `payment-claims.test.ts` (the setting: its CHECK, its audit, the app's read; the claim's
CHECKs, both partial uniques across two institutes, the trigger's refusals, row-level security both
ways and another institute's invoice, no update or delete by the app login; the approve definer:
paid in full, in part, refused on a void, a paid invoice, a decided claim, a bad amount, two at once
(one payment; in full and in part), a reference used by either path, the form's split over one
institute's invoices, the approval refusing any holder, a self-serve reference that is not a TrxID,
a stored reference holding a TrxID by its letters and digits (on either path) or as a whole word (on
either path), a platform-made institute's form as before, two institutes' payments with one
reference at once; every decision under READ COMMITTED only; reject's reason; the lift: self-serve
only, `TRIAL_LAPSED` only, idempotent, inside the payment's transaction, SYSTEM's audit, the system
run; the billing start moved (31 Jan → 5 Feb, the same month, two months on); the deletion held and
not moved back by a void; a ৳0 choice and the admin's way out), `schema-safety.test.ts` (the table,
grants and policies, the CHECKs that carry rules by their definitions, the definers, their owners
and pinned search_path, the helpers' only callers, who writes and cancels an exit and who cancels
one naming no admin, in any spelling (a probe), `jantrik_platform`'s exact rights on `tenant_exits`,
the exit's class), the API's `billing-claims.e2e-spec.ts` (the owner's claim: happy, a read-only
institute, platform-made refused, no bKash number, a duplicate, a waiting claim, the daily limit,
another institute's invoice; the platform's list, approve and reject, an institute person and no
session refused; the lift end to end), and the web's unit tests (the claim form's checks, the claim
states, the platform list's actions).

### Part 4 as built: a yearly plan's monthly top-up (5a-3)

**Tier C draft (the owner merges), after 5b (#218, merged 30 Dec 2026). Built 30 Dec 2026.** A
yearly invoice is priced in advance at one count (SS-5a2.4: the month before the year, or the
students active then if more; since 5a-4 the students active when it is issued), so students who come back after it were never billed inside the
year (the December dodge: 10 students billed, 500 back at 06:01 on 1 January). Each ended month
of a self-serve institute's year is now checked once against the count its yearly invoice billed.
Self-serve institutes only (`tenants.origin = SELF_SERVE`); yearly plans are set by a platform
admin (SS-19). No price in code, no new role, no new queue, no Docker or deploy change.

- **Database:** two migrations. `20261231125900_invoice_line_year_top_up`: the invoice line kind
  `YEAR_TOP_UP` (a new enum value needs its own migration). `20261231130000_billing_yearly_topup`:
  the table `tenant_billing_year_months`, `platform_invoices.top_up` and its own live-period
  unique, `platform_invoice_lines.year_students`, the price and top-up helpers, the top-up
  invoice, and `generate_invoices` and `platform_get_invoice` made again (`CREATE OR REPLACE`,
  signatures kept); `platform_list_invoices` dropped and made again with `top_up` (same
  arguments, owner and grants).
- **API:** `GET /billing`'s invoices carry their top-up lines; the platform's invoice and its list
  carry `topUp`, and each top-up line its yearly count; the button's result may hold `toppedUp`.
- **Web:** the top-up line on the platform's invoice dialog and under each invoice on `/billing`
  ("Students above the yearly count, March 2027: 520 instead of 465"), a "Top-up" label on the
  platform's invoice list, and the button's `toppedUp` count, bn and en.

**The owner's decision (owner, 30 Dec 2026)**, word for word: "Yearly plans: change it to a
monthly top-up. When a month's daily average is above the count the yearly invoice billed, the
extra students for that month are added to the next invoice at the yearly per-month rate (with
the yearly discount). No credit when the count falls. Tests: the December-drop dodge is closed;
an honest shrinking school pays the yearly count and nothing more; no month is topped up twice."

**Decisions** (the owner's words of 30 Dec 2026 marked so; every default the owner's since 31 Dec
2026, "All SS-5a3 defaults confirmed as the owner's decisions", marked "the owner, 31 Dec 2026"):

- **SS-5a3.1 A month's top-up** (owner, 30 Dec 2026). For each whole calendar month M of a
  self-serve institute's year, once M has ended (Asia/Dhaka): A_M, M's own daily average as
  SS-5a2.5 computes it (rounded up; a day before any recorded day counts the year's count), B, the
  count the yearly invoice billed, and P, the setting it billed. When P's yearly price of one
  month at A_M is above it at B, one line for M (`YEAR_TOP_UP`): the difference. Never a credit
  when A_M is at or below B. A month the institute spent wholly read-only gets no top-up (the
  owner, 31 Dec 2026; SS-5c.7).
- **SS-5a3.2 The price** (the owner, 31 Dec 2026). One month at the yearly rate is priced
  exactly as the yearly invoice prices its months: the setting's month for the count
  (`billing_setting_month`), less the yearly discount on it, rounded half up
  (`billing_yearly_discount`, now the yearly invoice's own discount SQL too, and the discount
  percent the yearly invoice used). The line is the price at A_M less the price at B. A FLAT plan
  never gets one (its month does not depend on the count). When the setting cannot price either
  count (a package with no band for it: not possible through the plan's functions), the month is
  left undecided, with no line, and decided once it can be priced (the owner, 31 Dec 2026; the
  review of #219, round 1: fail closed).
- **SS-5a3.3 Which invoice carries it** (owner, 30 Dec 2026: "its own small invoice on the 1st
  when no other invoice goes out; the last month on the next year's invoice; no ৳0 invoice"). The
  1st's run puts every ended month's top-up on the invoice it issues to that institute that day
  (for the year's last month, the next yearly or monthly invoice). When it issues none (mid-year,
  the year's invoice covers the month: `exists`), it issues a top-up invoice holding the top-up
  lines alone, issued, due (the plan's days to pay), reminded and paid like any invoice (5b's bKash
  claim too). A ৳0 top-up never makes an invoice. The daily sweep (09:00) and the admin's button
  follow the same rule, idempotently (the owner, 31 Dec 2026: so a missed or failed 1st's run is
  caught the same day). When the 06:00 run is missed and the sweep comes first on the 1st after a
  year's last month, the sweep finds the year billed and puts that month's top-up on an invoice of
  its own; the next year's invoice, issued later, does not carry it. The money is the same, on two
  invoices instead of one. A year at ৳0 (SS-5a3.6) issues no invoice, so the top-ups it finds go on
  a top-up invoice too. A suspended or plan-less institute's undecided months wait until it is
  billed again: then decided once, never doubled, never lost. A converted (platform-made)
  institute's billing never gathers top-ups (self-serve only, SS-5a3.8), so its undecided months
  wait until it is self-serve again, and are never billed while it is platform-made (the owner,
  31 Dec 2026; the review of #219, round 2).
- **SS-5a3.4 Once per month** (owner, 30 Dec 2026: "each month checked once"). Each month of a
  year has a row in `tenant_billing_year_months` (one per institute and month, unique), and is
  marked when its top-up is decided (`decided_at`, its average, and `topped_up_by`, the invoice
  holding its line, or none at ৳0), under the institute's lock, read after it (READ COMMITTED
  only, as 5a). So the run, the sweep and the button, in any order or at once, decide each month
  once (a year billed again over it after a void decides it anew: SS-5a3.5).
- **SS-5a3.5 Voids** (the owner, 31 Dec 2026; the review of #219, round 1). A top-up line on a
  voided invoice (a top-up invoice, or the next year's) is not billed again: the void waives it,
  and the month stays decided, as a voided invoice's catch-up lines are not billed again (SS-5a.7,
  5a's "once"). A voided yearly invoice's months get no top-up while it is void. A year (or a
  month) is never billed over a month whose top-up line is on a live invoice: the run, the sweep
  and the button skip it (`toppedUp`, shown in the button's result) until the admin voids that
  invoice. A year billed again over a voided year's months gives them its own count and setting
  and decides them anew (their marks cleared), so each ended month is decided once against the
  new year; none of them has a live line then. A top-up on a paid or partly paid invoice blocks
  billing its months again for good, as a void refuses such an invoice (the owner, 31 Dec 2026;
  the review of #219, round 2: the block, not a double bill). The admin's way out is to bill from
  the month after the topped-up ones (the button for that month); those months then stay at the
  voided year's old count plus their top-ups. The button's result says so: void that invoice
  first; if it has a payment, invoice from the month after.
- **SS-5a3.6 A ৳0 year** (the owner, 31 Dec 2026; as SS-5a.14's ৳0 month; the review of #219,
  round 1). A self-serve ACTIVE institute's year that comes to ৳0 (`NO_STUDENTS` or
  `SETTING_FREE`) is a ৳0 month: it issues no invoice, and only its first month is recorded in
  `tenant_billing_year_months` (final, no invoice, the reason, the count it was priced at). That
  month still gets its top-up (so the December dodge stays closed for it), and the year is tried
  again from the next 1st, at that day's price and count: by the 1st's run and the button (their
  month), and by the daily sweep (a yearly plan from a 1st: its first year from the 1st after its
  ৳0 months). So a free setting (prices are not decided yet) does not hold billing for a year
  once the admin sets a price. A year is at ৳0 by its own lines less its discount, whatever
  top-ups or catch-up it gathers (the review of #219, round 2, M-1): its top-ups go on a top-up
  invoice (SS-5a3.3), decided before its ৳0 month is recorded; a catch-up waits for the next
  invoice written (the owner, 31 Dec 2026). Before, a year whose own lines were ৳0 but whose
  last month had a top-up was billed as a year for the top-up alone, twelve months at ৳0, and a
  price set on the 3rd billed nothing for a year. If neither the run nor the sweep runs during the
  whole month after a ৳0 month, that month is never billed: the next 1st bills a year from then,
  and the button for the missed month says `exists` (a first year behaves the same today).
- **SS-5a3.7 The top-up invoice** (the owner, 31 Dec 2026). `platform_invoices.top_up`: its
  period runs from the first topped-up month's 1st to the last one's last day, cycle MONTHLY, no
  student rule. It never makes a period `exists`, holds or lifts a void (SS-3.3), and has its own
  live unique (an institute, `top_up`, the first day), so it can share its first day with the
  year's invoice. Counted in a run's `created`. The platform's invoice list labels it "Top-up"
  (the review of #219, round 1).
- **SS-5a3.8 Self-serve only** (the owner, 31 Dec 2026, as SS-5a2.6). A platform-made
  institute's yearly invoice gets no rows and no top-up; a monthly plan keeps SS-5a2.9's true-up; a
  yearly plan starting after the 1st bills its part month by days at the monthly rate (SS-5a.7),
  a ledger month with SS-5a2.9's true-up, and its year's months from the next 1st get this one.
- **SS-5a3.9 Deploy** (the owner, 31 Dec 2026). `migrate` needs no API stop: the functions
  keep their signatures, the new columns have defaults, the new table starts empty. A yearly
  invoice issued before the migration has no rows, so no top-up: no institute is self-serve
  before step 6. `platform_list_invoices` changes its result type (a new last column, `top_up`:
  dropped and made again, same arguments, owner and grants); harmless, as the API reads its
  columns by name (the review of #219, round 2). No deploy.md paragraph.

**Tests:** `yearly-top-up.test.ts` (the owner's three: the December-drop dodge closed, each ended
month topped up from 10 to 500 at the yearly per-month rate on an invoice of its own; an honest
school shrinking from 500 to 400 on the 20th pays its year at 465 and nothing more, no line, no
credit (since 5a-4 its year bills the 400 active at the run); no month topped up twice, the run twice, the run then the sweep and the button, the sweep
first, the button first, and two runs at once on two connections, the second waiting for the
first and finding the month decided; and, when the second path issues an invoice of another
period, the plan turned monthly with every month pending (this month's run, next month's run and
the button) and the sweep before the year-end run: each month's line once. The price: one month
at 1 student of ৳10.05 with 10% off is 904, the discount rounded half up, and at 2 students
1809, one twelfth of the yearly invoice's own 21708; a month its setting cannot price waits
undecided. ৳0: no invoice; a year at ৳0 is a ৳0 month (`SETTING_FREE`: the price set meanwhile
bills a year from the next 1st, by the run, the sweep or the button; `NO_STUDENTS`: its top-up
on the next year's invoice); a year whose own lines are ৳0 though its ended months have top-ups
(free, or no students) is a ৳0 month, its top-ups on their own invoice once, a year from the next
1st; a voided year's month taken by a ৳0 year decided anew; no recorded day counts the year's
count. Which invoice: its own
mid-year; the last month on the next year's invoice after its discount, or on the monthly
invoice when the plan turned monthly, or on its own after a missed 06:00 run. Voids: a voided
year's months wait (the system holds, the sweep finds none, the button's new year leaves them); a
year billed again gets them; a year voided after its months were topped up is refused
(`toppedUp`) until their top-up invoice is voided, then billed at its new count and decided
anew (a month at or below the old count but above the new one topped up once); a voided top-up
line is not billed again; `toppedUp` refuses a month too (the year voided, the plan turned
monthly); a top-up on a paid invoice: its void refused, its months refused for good, the month
after them billed. Unchanged: a platform-made yearly plan, a monthly plan's true-up, a
yearly plan from the 15th. A leap February's 29 days. The top-up invoice's helper checks its
actor and issue date). Mutants (the reviews of #219, rounds 1 and 2): with the once-per-month
mark ignored, the discount dropped from a month's price, `toppedUp` for a year only, a ৳0
month's old mark kept, or a year's ৳0 decided from its whole total again, tests fail. `schema-safety.test.ts` (the
table's writers, updaters, privileges, RLS, uniques and checks; the five functions invokers,
pinned, run by no login, and their callers; `billing_setting_month`'s and
`billing_student_days`' callers). `billing.e2e-spec.ts` (a top-up invoice and its line on `GET
/billing`, the platform's invoice and its list). Web: `year-top-up.test.ts` (the label in bn and
en, Bangla digits), `invoice-lines.test.ts` (the dialog's line and detail) and
`billing-kit.test.ts` (the list's "Top-up" label).

### Part 4 as built: the unpaid grace and the invoice SMS (5c)

**Tier C draft (the owner merges), stacked on 5a-3 (#219). Built 30 Dec 2026; the review's rounds
1 and 2 fixed 30 Dec (see "Changed by the review of #220" below); the owner's decisions of 31 Dec
2026 built 31 Dec.** The last PR of step 5. A self-serve institute whose invoice is still unpaid 15 days after its due date becomes
read-only by an `UNPAID` system exit, and paying lifts it at once; the owners get an SMS on an
invoice's issue day, its due day and 7 days after it. Every rule here is for self-serve
institutes only (`tenants.origin = SELF_SERVE`, SS-15): platform-made ones keep today's rules (no
automatic read-only, no invoice SMS). No price in code, no new role, no new queue, no Docker or
deploy change, no real SMS (the fake provider in every test).

- **Database:** two migrations. `20261231135900_invoice_reminder_sms_purpose`: the SMS purpose
  `INVOICE_REMINDER`, alone (a new enum value cannot be used in the transaction that adds it).
  `20261231140000_billing_unpaid_grace`: an invoice's grace (`billing_invoice_grace`: its
  effective issue and due days and its lapse day, counted there only; `billing_unpaid_lapse_day`
  reads it), the lapse
  (`billing_unpaid_lapse(at)`, `platform_system_unpaid_lapse()`), `billing_lift` and
  `platform_system_lift` made again with the `UNPAID` exit, `generate_invoices` made again with
  the `unpaid` skip, the claims table `platform_invoice_reminders` with
  `billing_invoice_reminders(at)` and `platform_system_invoice_reminders()`, and the platform
  list's `UNPAID` filter; `billing_year_top_ups` made again (a month spent wholly read-only gets
  no top-up, SS-5c.7) and `billing_apply_subscription` made again (a choice that began before the
  trial lapse committed is refused, SS-5c.6), each `CREATE OR REPLACE` with its signature, owner
  and grants kept.
- **API:** the lapse, its moves and the invoice SMS in the 09:00 trial job (`platform-trials.ts`:
  the trial lapse and its moves, then the unpaid lapse and its moves, the lift's safety run, the
  trial reminders, the first invoices, and last the invoice SMS, so an invoice issued that morning
  gets its issue-day SMS the same day; its log line adds `unpaid` and `invoice reminders`); the
  read-only exemption `@AllowedWhenBillingLocked(kinds)` (renamed from
  `@AllowedWhenTrialLapsed()`); `GET /billing`'s `unpaid` state with `readOnlyFrom`, and under
  each open invoice past its due day the institute's `readOnlyFrom` and `readOnlyDelayed` (read
  with `billing_invoice_grace` under RLS, in the `active` and `custom` states only).
- **Web:** on `/billing`, the read-only date under an unpaid invoice and the `UNPAID` notice; the
  owners' strip and notice; the platform's exit card, list filter and badge, the audit's causes
  and the SMS usage label. bn and en, Bangla digits.

**The owner's decisions** (the owner's words): SS-16 "Grace after the due date: 15 days with
reminders, then read-only (a bKash claim waiting adds 3 days)." SS-9 "read-only after a lapse is
automatic, by the system actor (`TRIAL_LAPSED`, `UNPAID` exits); never deleted automatically;
paying lifts it at once." SS-10 "the export window after a lapse: 30 days after a trial, 60 for a
paying customer; deletion stays manual." 4c "Owners are told by the existing billing notice, plus
an SMS on the issue day, the due day and 7 days after it." 4c "unpaid 15 days after the due date
(issue + 10 days to pay) → an `UNPAID` system exit → read-only from the next day … Paying lifts it
at once." 4d "a pending claim delays an `UNPAID` lapse by 3 days. It does not lift an existing
one." The standing decisions of 5a and 5b hold (no refund or credit, a ৳0 month is final, SS-5b.12,
SS-5b.13).

**The owner's decisions of 31 Dec 2026** (on the review's open points), word for word: "1. A void
lifts read-only at the next 09:00 run: confirmed. 2. After a void, the admin bills the voided and
read-only months with the button; when all was paid, billing restarts by days from the lift day:
confirmed. 3. Yearly plans: change it. A month spent wholly read-only gets no extra-student
top-up. 4. Back-dated invoices: grace and SMS count from the day the invoice was created:
confirmed. 5. SS-5c.6: yes, fix the plan chosen at the 09:00 lapse instant, inside #220, with a
test." Each is marked "the owner, 31 Dec 2026" below.

**Decisions** (anything not in the owner's words is a default; the owner's decisions of 31 Dec
2026 marked so). **The owner's second decision of 31 Dec 2026**, word for word: "#220's other
defaults: confirmed as built, under the same condition (no honest owner pays for what they did
not have; nothing is charged twice)." Each default below meets it, checked as for any money rule,
and is marked "confirmed (the owner, 31 Dec 2026 …)" with its check in a line; none failed
(checked again after 5a-4's review 1: a read-only month the button bills after it ended now bills
its own average, SS-5a4.1, the students it had, and a voided month or year keeps its first count,
so none fails now either). And
"Suspension stays not read-only; the admin voids by hand if ever needed. No suspension history."
(SS-5c.7).

- **SS-5c.1 The lapse** (the owner's SS-16; the rest default, confirmed (the owner, 31 Dec 2026:
  read-only, never a charge, and only after the owner's own grace from the effective due day)). A self-serve institute in ACTIVE
  with no open exit, with an invoice not `PAID` and not `VOID` (any kind: a month, a first part
  month, a year, a 5a-3 top-up invoice, a partly paid one) whose **lapse day** has come by its own
  today (Asia/Dhaka): its due day + 15. The 09:00 run that day records an `UNPAID` exit. Default:
  ACTIVE only (a SUSPENDED one is an admin's to handle; once activated, the next run lapses it if
  the invoice is still unpaid). **The due day is the invoice's effective due day** (the review of
  #220, round 1, S2; the owner, 31 Dec 2026: "Back-dated invoices: grace and SMS count from the
  day the invoice was created"): the later of its due date and the day it was
  written (its `created_at`, the institute's day) + its days to pay (due date − issue date); its
  effective issue day is the later of its issue date and the day written. So the grace counts
  from when the invoice reached the owner: the button allows an issue date up to 400 days back,
  and such an invoice, due 30 days ago, would otherwise lapse the next morning with no SMS at
  all (SS-16 says "15 days with reminders"). An invoice written on its issue date (every run,
  the sweep, an owner's first invoice) keeps its own dates. `billing_invoice_grace` counts it, in
  one place; the lapse, the lift, the SMS and `/billing` read it (no second formula in
  TypeScript). The exit's reason and audit give that due day. **Everything the owner sees gives
  that due day** (the review of #220, round 2, N-b; the owner, 31 Dec 2026, as S2): the SMS, the
  invoice's due day on `/billing` and the dashboard's billing notice (`/me/billing-notice`: past
  due after that day, the oldest such day). The platform's invoice list and invoice show the
  printed due date, and beside it "Owner's due date" when the two differ
  (`platform_invoice_grace_due`, read-only, an admin's session needed; a default, as the owner's
  decision of 31 Dec 2026 covers the grace and the SMS, not the platform's display; the review of
  #220, round 3; confirmed (the owner, 31 Dec 2026: an admin's display; nothing is charged by
  it)). Its "Overdue" badge and filter stay on the printed date. A platform-made institute's invoices keep their printed days
  everywhere (5c is for self-serve institutes only, SS-15: the admin back-dates its invoices on
  purpose, and 3a's notice counts from the printed date).
- **SS-5c.2 A waiting claim** (the owner's "adds 3 days"; the rest default, confirmed (the owner,
  31 Dec 2026: it moves only when read-only starts, never what is due)). A `PENDING` bKash
  claim on that invoice made before its lapse day (the claim's own day, the institute's time zone,
  before the due day + 15) moves the lapse day to the due day + 18. A claim made on or after the
  due day + 15 adds nothing, so it cannot lift an existing exit either (the owner's "It does not
  lift an existing one"). Rejected, it no longer delays: the next run lapses the institute if
  the due date + 15 has passed. Approved in full, the invoice is paid; in part, the invoice stays
  open and the claim no longer waits, so the next run lapses it if its day has passed.
- **SS-5c.3 Not twice, not over another exit** (default, confirmed (the owner, 31 Dec 2026: one
  exit at a time; nothing is charged)). None while the institute has any open exit (an
  admin's, a `TRIAL_LAPSED`, an earlier `UNPAID`): one open exit per institute, as the partial
  unique index holds. A lapsed trial's first invoice stays under `TRIAL_LAPSED`. Idempotent: the
  exit it records is open, so a second run (or two at once on two connections: the institute's
  lock, then a read) records nothing more.
- **SS-5c.4 The dates** (the plan's "read-only from the next day"; SS-10's 60 days; the rest
  default, confirmed (the owner, 31 Dec 2026: access and the export window only; nothing is
  charged, and nothing is deleted by itself)). Access ends
  on the day after the run's day (the lapse day, or later after a missed run: never in the past),
  so read-only starts at the 00:05 sweep of the next day; the export window is 60 days after it;
  `delete_after` is that last export day, never shortened, never acted on by itself (SS-9). The
  machinery allows a future access date (an admin's exit has one): the run lists the institute for
  the sweep at once, and the next morning's run moves it if the sweep did not (as `pending`).
- **SS-5c.5 The audit** (default, confirmed (the owner, 31 Dec 2026: records only)), both sides, as `TRIAL_LAPSED`'s: the platform's `INSTITUTE_EXIT_RECORDED`,
  actor `SYSTEM`, cause `INVOICE_UNPAID`, with the kind, the invoice, its due date and the dates;
  the institute's own `tenant_exit` CREATE, `via: system`. The exit's reason names the invoice's
  reference and due date.
- **SS-5c.6 The lift** (the owner's "paying lifts it at once"; the rest default, confirmed (the
  owner, 31 Dec 2026: it only gives access back; a part payment keeps the rest due, once)). An open
  `UNPAID` exit lifts once **no `ISSUED` invoice of the institute is past its lapse day** (with a
  waiting claim's 3 days), whatever closed the last one: the exact negation of the lapse's rule,
  with no time compared (the review of #220, round 1, M1). `billing_lift`, in the payment's own
  transaction (the payment form and a claim's approval, once its invoice is PAID), cancels it as
  SYSTEM; the status goes back as for `TRIAL_LAPSED` (the status it had; ACTIVE). The daily run's
  `platform_system_lift` is the safety net for a lift a payment missed. A partial payment does
  not lift (the invoice stays `ISSUED`). Before, the lift also needed "a payment recorded since
  the exit" (`platform_payments.created_at >= tenant_exits.created_at`): two transaction start
  times. A payment whose transaction started just before the 09:00 lapse's but took the
  institute's lock after it saw the invoice still open, paid it, and then found no payment since
  the exit: the exit stayed open with nothing left to pay, the safety net used the same test,
  and billing skipped the institute, for good (reproduced on two connections; now a test on two
  connections, both orders). The audit's reason and cause say what closed an invoice past its
  lapse day last: "The unpaid invoices were paid." (`INVOICE_PAID`, with that invoice) or "The
  unpaid invoice was voided." (`INVOICE_VOIDED`, with it).
  **A void now lifts at the next 09:00 run** (the owner, 31 Dec 2026: "A void lifts read-only at
  the next 09:00 run: confirmed"; the review of #220, round 1). This replaces "a void alone never
  lifts" (an admin had to void the invoice, then cancel the exit by hand). A void is an admin's
  act, so it is no way around paying; before, a voided invoice left the institute read-only with
  nothing to pay until an admin remembered the exit: the same harm as M1. It lifts at the next
  09:00 run's safety net, not in the void's own transaction: `platform_void_invoice` locks only
  the invoice, and taking the institute's lock after it would reverse the payment's order
  (institute, then invoice) and risk a deadlock. An admin who wants it lifted at once still
  cancels the exit by hand. The other way, not built (the review of #220, round 2, N-e):
  `platform_void_invoice` could take the institute's lock first, as `billing_record_payment`
  does, and lift in the void's own transaction with no deadlock risk; it is a merged function,
  so it is not changed here. Until the next run, an admin cancels the exit by hand for a lift at
  once.
  **A void keeps the billing start** (the review of #220, round 2, M-A; the owner, 31 Dec 2026:
  "After a void, the admin bills the voided and read-only months with the button; when all was
  paid, billing restarts by days from the lift day: confirmed"). The admin voids an overdue invoice to bill that month again with the right count
  (SS-3.3). Had the lift moved the billing start to its day (SS-5c.7), the button would skip
  that month as `notStarted` for good, though the institute used it (reproduced: October paid,
  November lapsed on the 26th and voided on 30 December, the next run lifted and moved the start
  to 30 December). So an `UNPAID` lift keeps the billing start while a month of a `VOID` invoice
  (not a top-up invoice: it bills no month of its own), on or after the billing start, has no
  live invoice (not a top-up invoice), ৳0 ledger month or ৳0 yearly month over it, whatever
  else was paid and in whatever order (one paid and one voided; the older voided). The lift
  is then an admin's cancel by hand: the void holds the system's run off its month (SS-3.3),
  and the admin bills the voided month again with the button, and any month since. **The months
  spent read-only are billed too, when the admin bills them** (the owner's call): the start was
  not moved past them. The alternative, not built: bill the voided month only, and from the lift's
  day after it, which needs a second kind of billing start (the months between skipped, not the
  months before) through `generate_invoices` and its tests. When every overdue invoice was paid,
  the start moves as before (SS-5c.7).
  **The choice at the trial lapse's instant** (the owner, 31 Dec 2026: "fix the plan chosen at
  the 09:00 lapse instant, inside #220, with a test"; from #215/#218, the review of #220, round 2,
  S-A). The `TRIAL_LAPSED` branch compares times: an owner's choice counts as made after the lapse
  only when `tenant_subscriptions.subscribed_at` is at or after the exit's `created_at`, each a
  transaction's start time. An owner's choice (`PUT /billing/subscription`) whose transaction
  started just before the 09:00 trial lapse's but took the institute's lock after it saved the
  plan with a `subscribed_at` before the exit; its `generate_invoices` call then skipped the
  institute as `trial`, so no invoice was issued and the choice silently did nothing (nothing was
  stranded: a second choice succeeded). Now `billing_apply_subscription`, after its lock and its
  read, refuses with `BILLING_CHANGED` when the institute's open `TRIAL_LAPSED` exit was written
  later than the choice's transaction began (`created_at > now()`, at the millisecond both columns
  keep, so an exit written in the choice's own transaction is not later). Nothing is saved; the
  API answers 409 ("The plan or the prices changed: reload the page"), `/billing` shows "Your
  billing changed meanwhile. The page now shows it; choose again." (bn too; general, since in this
  case neither the plan nor the prices changed: the review of #220, round 3), re-reads the page,
  and the owner, now `lapsed`, chooses again: that choice counts and issues the first invoice
  (`billing-subscribe.test.ts`, on two connections). The other order, the lapse's transaction
  first: the choice begun while it is open waits on the institute's lock, is not refused (its
  start is after the exit's), and counts (a test, the review of #220, round 3). Only this one check and its comment are new
  in the function: its owner, grants, `search_path` and READ COMMITTED guard are kept.
- **SS-5c.7 Billing while `UNPAID`** (by SS-5b.12's rule, the owner's "billed by days from the day
  it unlocks"). The month's run, the daily sweep and the admin's button skip an institute with an
  open `UNPAID` exit (a new reason, `unpaid`, in the button's result). The lift moves the billing
  start to the lift's day when that day is in a later month than the last period billed (a live
  invoice that is not a top-up invoice, a ৳0 ledger month, a ৳0 yearly month), so the sweep bills
  the rest of that month by days; the months between were read-only and are never billed. Lifted
  within a month already billed, nothing moves. **Not moved while a voided month waits to be
  billed again** (SS-5c.6, the review of #220, round 2, M-A; the owner, 31 Dec 2026): the
  admin's button bills it, and any month since, the months spent read-only included (the owner's
  call); the sweep bills nothing then, since the start is in the past. When every overdue invoice
  was paid, billing restarts by days from the lift day (the owner, 31 Dec 2026). A yearly plan's year already billed: nothing
  moves and nothing billed changes; its months' top-ups are decided once, by the next invoice.
  **A yearly month spent wholly read-only gets no top-up** (the owner, 31 Dec 2026: "Yearly plans:
  change it. A month spent wholly read-only gets no extra-student top-up"; the review of #220,
  round 1, S3). A yearly plan's months spent read-only were already paid in its year (no refund,
  no credit, as every month). A month of the year the institute spent read-only on every one of
  its days (the institute's time zone) gets no `YEAR_TOP_UP` line: a day is read-only under an
  exit of any kind (`UNPAID`, `TRIAL_LAPSED`, an admin's) whose access ended on or before it and
  that was not cancelled, or was cancelled on a later day; the lift's own day is not read-only;
  two exits back to back cover the month together. The month is still checked and marked, so no
  later invoice adds it. A month read-only on only some of its days is topped up as before, at
  the frozen count. A suspension is not read-only here (a `SUSPENDED` institute is blocked
  outright, not read-only, and is an admin's to handle; the review of #220, round 3; the owner,
  31 Dec 2026: "Suspension stays not read-only; the admin voids by hand if ever needed. No
  suspension history."): a yearly institute suspended for a whole month, with 15 students against the year's 10, is topped up for that month when it is billed again, though it had no access; an admin who suspends an honest institute voids that top-up by hand. The alternative, not built (the owner: no suspension history): treat a wholly suspended month like a wholly read-only one; that needs a record of past suspensions by day, and only the current status is stored. The answer for an ended month cannot
  change: its exits' days are in the past. It is decided in `billing_year_top_ups`, the one place
  both the run and the top-up invoice read (`unpaid-grace.test.ts`: an `UNPAID` month lifted on
  the 1st of the next, also at 00:30 there (still the month's last day in UTC: the institute's
  day counts, the review of #220, round 3, S1), an admin's exit, two back to back: none; lifted on its last day, or
  read-only from its 2nd: topped up).
- **SS-5c.8 The read-only exemption** (default, confirmed (the owner, 31 Dec 2026: it lets a
  read-only owner pay; nothing is charged by it)). `@AllowedWhenTrialLapsed()` becomes
  `@AllowedWhenBillingLocked(kinds)`: claiming (`POST /billing/claims`) under `TRIAL_LAPSED` or
  `UNPAID`; choosing the plan (`PUT /billing/subscription`) under `TRIAL_LAPSED` only (an `UNPAID`
  owner pays first and changes the plan after the lift; the database refuses it anyway,
  `BILLING_CLOSED`). Fail closed: any other exit refuses every write but the export's.
- **SS-5c.9 The invoice SMS** (the owner's three days; the rest default, confirmed (the owner, 31
  Dec 2026: reminders only, Jantrik's own SMS, never on the institute's cap or bill)). A new purpose
  `INVOICE_REMINDER`; a claim table `platform_invoice_reminders` (one row per invoice and kind,
  unique), `platform_system_invoice_reminders()` in the 09:00 job, the `sms` queue, one attempt,
  logged in `platform_sms_logs`, to every ACTIVE owner's phone as the trial reminders; claimed
  last in the job, after the first invoices. Three kinds:
  `ISSUE` (from the issue day until the day before the due day), `DUE` (from the due day until
  the 6th day after it), `OVERDUE` (from the 7th day after the due day until the day before the
  lapse day), each day the invoice's effective one (SS-5c.1; the owner, 31 Dec 2026): each at most once per invoice, a
  missed day caught up the next morning but never on or after the next kind's day. **Not sent
  after a lift** (default, confirmed as above; the review of #220, round 1, N2): no SMS goes while
  the institute is under any exit, and a missed one is never caught up past its window, so an
  invoice whose due day (or 7th day after it) fell while `UNPAID` never gets that SMS after the
  lift; the next one in its window goes. Only a self-serve ACTIVE institute with no open exit, an invoice
  not `PAID` or `VOID` at the run, and no `PENDING` claim on it. Not counted on the institute's
  SMS cap (Jantrik's own, as the trial reminders).
- **SS-5c.10 The text.** `invoiceSmsText` in `packages/shared/src/billing.ts`, bn or en by the
  institute's language: what is left to pay, the due day (the effective one, SS-5c.1), the
  reference to pay with, and in the last one the day read-only starts: **the institute's day**,
  the day after the earliest lapse day of its open invoices (the review of #220, round 1, N1: an
  older invoice may lapse first, so the invoice's own day could be later than the real one). The amount comes from the invoice (no price in code), in
  Bangla digits in bn; the reference stays ASCII. As short as it can be: en in one segment ("Tk",
  not "৳", which would make it Unicode); bn in two. Defaults, confirmed (the owner, 31 Dec 2026:
  the words of a reminder; the amount is the invoice's own): the dates are day
  and month only ("10 Jan", "১০ জানু": the SMS goes within weeks of them, and the year would push
  the bn overdue text to three segments); no link (the owner knows `/billing` from the trial
  reminders, and a link would make bn three segments); the institute's name only if it adds no
  segment, as the trial reminders. en: "Jantrik: your invoice of Tk 1,250 is due on 10 Jan. Pay
  with reference J1A2B3C4D." / "… is due today, 10 Jan. …" / "… was due on 10 Jan. Pay with
  reference J1A2B3C4D, or the institute is read-only from 26 Jan."; bn: "জান্ত্রিক: আপনার
  ৳১,২৫০ বিলের শেষ তারিখ ১০ জানু। রেফারেন্স J1A2B3C4D দিয়ে পরিশোধ করুন।" / "… শেষ তারিখ আজ, …" /
  "… শেষ তারিখ ছিল ১০ জানু। রেফারেন্স J1A2B3C4D দিয়ে পরিশোধ করুন, নইলে ২৬ জানু থেকে শুধু দেখা
  যাবে।"
- **SS-5c.11 The pages.** `/billing`: under an open invoice past its due day, the day read-only
  starts, the institute's (the earliest lapse day of its open invoices + 1, N1; the API decides
  which invoices are past their due day, from the database's grace), with a waiting claim the
  later day and why (when every invoice lapsing that day waits on one); the `unpaid` state with
  its notice (read-only from or since the day). The words say that paying **every overdue
  invoice** opens it again (N1: more than one may be past its day), in the notice, the strip and
  the dashboard. The owners' strip and dashboard notice say an
  invoice is unpaid and link to `/billing`. The platform: the exit card says "Recorded by the
  system" with the kind (already), the cancel dialog's note for `UNPAID`, the list's "Read-only,
  invoice unpaid" filter and "Unpaid" badge, the audit causes ("Invoice unpaid"; "First invoice
  paid" becomes "Invoice paid"), the button's skip "Read-only for an unpaid invoice", and the SMS
  usage label ("Login codes, trial and invoice reminders": the usage already sums every
  purpose). Not changed (default, confirmed (the owner, 31 Dec 2026: what the pages say; nothing
  is charged by them)): the dashboard's overdue-invoice notice (the
  existing billing notice) still says "Please contact Jantrik to pay" for every institute; the
  SMS and `/billing` carry the self-serve owner's way to pay.
- **SS-5c.12 Deploy** (default, confirmed (the owner, 31 Dec 2026: how it is released; nothing
  is charged by it)). `migrate` needs no API stop: every changed function keeps its signature;
  the previous release's job runs neither new function, and its read-only check refuses an
  `UNPAID` institute's claims (its exemption knows `TRIAL_LAPSED` only) until the new release
  runs. No institute is self-serve before step 6.

**Changed by the review of #220** (30 Dec 2026; the migration edited in place, not merged).
**Round 1:** M1, the lift with no time compared, so **a void now lifts** at the next run (SS-5c.6,
confirmed by the owner, 31 Dec 2026); S1, a part payment's test runs the safety net after it, and one paid in part
beside one paid in full lifts nothing; S2, the effective issue and due days
(`billing_invoice_grace`, SS-5c.1, SS-5c.9); S3, the yearly plan's read-only months (SS-5c.7,
docs only); N1, the institute's read-only day in the SMS and on `/billing`, and "paying every
overdue invoice" (SS-5c.10, SS-5c.11); N2, no SMS after a lift for a day that fell while
`UNPAID` (SS-5c.9, docs only). The new audit cause `INVOICE_VOIDED` ("Invoice voided", "বিল
বাতিল"). The `TRIAL_LAPSED` lift's time comparison is written down for the owner (SS-5c.6), not
changed then (fixed after the owner's decision of 31 Dec 2026, below). **Round 2:** M-A, a void keeps the billing start while a voided month waits to be billed
again (SS-5c.6, SS-5c.7; confirmed by the owner, 31 Dec 2026), widened from "a voided month after the last
period billed" to any voided month on or after the billing start with nothing live over it, so
the older of two invoices voided is billable too; S-A, the `TRIAL_LAPSED` note corrected (the
first choice does nothing, nothing is stranded; fixed after the owner's decision of 31 Dec 2026); N-a, a claim on a
back-dated invoice waits by its effective due day (a test); N-b, the owner's due day on
`/billing` and the billing notice, and the platform shows both days (SS-5c.1; the owner's due day
confirmed by the owner, 31 Dec 2026, with S2; the platform's display a default, confirmed by
the owner on 31 Dec 2026 with #220's other defaults); N-c, due today is not past due (a test); N-d, a comment; N-e, the void's other way
(SS-5c.6, docs only).

**Changed by the owner's decisions of 31 Dec 2026** (the migration edited in place, not merged):
a yearly month spent wholly read-only gets no top-up (`billing_year_top_ups` made again,
SS-5c.7); a choice whose transaction began before the 09:00 trial lapse committed is refused
with `BILLING_CHANGED` (`billing_apply_subscription` made again, SS-5c.6); the void's lift at the
next run, the void's billing start and the button, and the effective due day for the grace and
the SMS, confirmed as built (SS-5c.1, SS-5c.6, SS-5c.7).

### Part 4 as built: today's count (5a-4)

**Tier C draft (the owner merges), after 5c (#220, merged 31 Dec 2026). Built 31 Dec 2026.** The
owner's decision of 31 Dec 2026, word for word: "SS-5a2.4: change it. The advance invoice bills
today's count. The end-of-month upward correction stays and closes the dodge. Do it in a small PR
after #220, with tests (a shrinking school pays today's count; the drop-and-return dodge is still
caught next month)." The rule as now built is SS-5a2.4 above. Self-serve institutes only;
platform-made ones were always billed on the students active at the run. No price in code, no
new role, no new queue, no Docker or deploy change.

- **Database:** two migrations. `20270101095900_invoice_students_rule_period_average` adds the
  value `PERIOD_AVERAGE` to `invoice_students_rule` (on its own: a new enum value cannot be used
  in the transaction that adds it). `20270101100000_billing_advance_today_count`:
  `billing_advance_students(institute, start)` made again in place (its signature, OUT columns,
  owner, grants and settings kept): the students active now (`billing_active_students`) and the
  rule `INVOICE_DAY`; `start` is kept for the signature and unused. `generate_invoices` made
  again in place for the review's two fixes below (SS-5a4.1, SS-5a4.2) and its comment at that
  call; nothing else in it changes. Its header gives the `diff` of each against the body it
  replaces. The true-up (`billing_catch_up`, SS-5a2.9) and the yearly top-up
  (`billing_year_top_ups`, SS-5a3.1) are unchanged. `billing_average_students` is called by
  `generate_invoices` again, for a period billed after it ended.
- **SS-5a4.1 A period billed after it ended bills its own average** (the reviews of #221, round 1
  S1 and round 2 SF1; default, owner to confirm (31 Dec)). Today's count is right for a period still to come, not
  for one whose days are known: a month the button bills in March for January (a read-only month
  after a void, SS-5c.7, or a run that came late) would bill March's count and leave the true-up
  to add January's average above it, or never credit it below. So a self-serve period whose last
  day is before the institute's today when it is billed bills `billing_average_students` over
  its own days (a first part month, its days from the billing start), the true-up's measure, so
  the true-up adds nothing; the rule `PERIOD_AVERAGE`, "average active students, billed after the
  period ended". The minimum applies as to any month; an average of 0 is a ৳0 `NO_STUDENTS`
  month. A voided month billed again keeps its first count and rule (the ledger's baseline,
  unchanged): a void and the button never reprice a month. A period not over keeps today's count.
  **A year with one or more months over when it is billed** (late: the button, or the sweep's
  first invoice) bills the lower of today's count and the lowest own average among its ended
  months, `PERIOD_AVERAGE` when that average is the lower (else `INVOICE_DAY`); the next invoice
  (the run, the sweep or the button) tops each ended month up to its own average at the yearly
  rate (SS-5a3.1; each month decided once, SS-5a3.4), so each is paid at its own average, once,
  and none above it (tested: a year from November, 100 every day of it and 150 since, billed on
  31 December bills 100, not 150, which made November ৳500 too dear at ৳10 a student). A whole
  year over is the lowest of its twelve; a year with every month to come keeps today's count.
  The month's rule and the year's are exclusive (a month never takes the year's). **A year
  billed again after a void** (from the same 1st) keeps its first count and rule, as a voided
  month does, read from its months (`tenant_billing_year_months.active_students`, set from the
  year's invoice and never changed while it is live, and the voided invoice's `students_rule`);
  its setting and discount are those in force now and its months are decided anew (SS-5a3.5,
  unchanged), and the top-ups already made against the voided year are void with it or block
  the year (`toppedUp`), so each month is still paid at its own average, once (tested: a year
  billed at 100 on its 1st, 150 since, voided and billed again bills 100, not 150, which made
  its first two months ৳1,000 too dear). A year from a later month of it is a new year, at the
  count above.
- **SS-5a4.2 A void gives back the catch-up its invoice carried** (the review of #221, round 1,
  S2; default, owner to confirm (31 Dec)). Before, the ledger's `caught_up_by` was set once and
  never cleared (5a's "once", SS-5a.7): a void of the invoice that carried a month's true-up or
  setting catch-up waived it for good, and with today's count that made the drop-and-return dodge
  free after an admin's void. Now the next invoice takes again every ended month whose catch-up
  was on a `VOID` invoice, once, and points `caught_up_by` at itself; one carried by an `ISSUED`
  or `PAID` invoice is never taken again. Under the run's lock: after the institute, the run
  locks the `ISSUED` invoices that carry its months' catch-ups (with the months' own invoices, as
  before), the same lock `platform_void_invoice` takes, so a void and a run at once never both
  see the carrier live (the run waits for the void and takes the catch-up, or the void waits and
  the next run takes it). The only readers of `caught_up_by` are in `generate_invoices`. A yearly
  top-up on a voided invoice is still waived (SS-5a3.5, the owner's of 31 Dec 2026): the two now
  differ, for the owner to see.
- **The ৳0 month and the true-up: already in, nothing to bring in.** SS-5a2.9's catch-up takes
  every ended ledger month not caught up whose invoice is live or that was billed at ৳0
  (`invoice_id` NULL), so a `NO_STUDENTS` month gets its true-up on the next invoice as the
  owner's "the correction closes the dodge" needs; the month itself stays final. Now tested as
  the dodge's defence, with a mutant (a ৳0 month left out of the catch-up fails the tests).
- **`students_rule`: kept, with two values for new invoices** (nothing is dropped). A self-serve
  invoice from now on is `INVOICE_DAY` ("active students when billed") when its period was not
  over, `PERIOD_AVERAGE` (SS-5a4.1) when it was; `DAILY_AVERAGE` ("average active students")
  stays on an invoice billed between 5a-2 and 5a-4 (none in production: no institute is
  self-serve before step 6) and on the reissue of such a month, which keeps its first count.
- **API:** `GET /billing`'s `activeStudents` is `billing_active_students` for every institute,
  the count the next invoice bills; `estimateStartsOn` (the window's first day) is removed. The
  app login keeps EXECUTE on `billing_advance_students`, for the previous release's `GET /billing`
  during a deploy. The previous release reads no `students_rule` it does not know: none is
  `PERIOD_AVERAGE` until the new `generate_invoices` writes one, and no institute is self-serve.
- **Web:** no screen changes; the words. `/billing` (bn and en) no longer speaks of a window:
  "Billed every month for your active students." and "Worked out from your {count} active
  students now. If a month's own average a day comes out higher, the next invoice adds the
  difference." The platform's package bands hint: the band is picked by the students the invoice
  counts, for a self-serve institute those active when it is issued. The invoice dialog names
  `PERIOD_AVERAGE`.
- **What the dodge costs now** (for the owner; nothing built): a count lowered for the run is
  billed with the next invoice, at the month's own average, so the dodge moves a month's payment
  back by a month, with two exceptions: a void of the invoice that carried the true-up (closed
  by SS-5a4.2: the next invoice takes it again), and an institute that leaves after a ৳0 month
  (SS-5a4.4 below, open).
- **Open, owner to decide** (the reviews of #221, round 1 S3 and round 2 SF2; documented only,
  nothing built):
  - **SS-5a4.3 A yearly plan's year, set at its run.** Since 5a-4 a short drop around 06:00 on
    the 1st sets the year's count (before, it took the whole month before); every student off for
    it gives a ৳0 year, a ৳0 month (SS-5a3.6), and the year is tried again each 1st; each month
    is topped up a month late at the yearly rate. Repeated, such an institute pays month by month
    with the yearly discount and never commits to a year. Yearly plans are set by a platform
    admin (SS-19), who sees the count. Options: keep as built; keep the window (the larger of the
    month before's average and today's count) for yearly invoices only; price the true-up of a
    ৳0 month of a yearly-plan institute at the monthly rate.
  - **SS-5a4.4 Leaving after a ৳0 month.** An institute that drops every student for the run and
    leaves (its exit requested) after that month is never billed for it: its true-up needs a
    later invoice, and none comes. Options: accept (an exit is seen by an admin); a final
    invoice for the outstanding true-ups when the exit is requested (exits code, Tier C, its own
    PR).
  - **SS-5a4.5 A void ignores a pending bKash claim** (older code, 5b: `platform_void_invoice`,
    `20261023000000_platform_billing`). An admin can void an invoice that has a `PENDING` claim:
    the void succeeds, the claim's approval is then refused (`PLATFORM_INVOICE_CLOSED`), and the
    claim stays `PENDING`. The voided month is billed again (and since SS-5a4.2 its catch-up too),
    so an owner who already paid by bKash is billed twice, with no record of the first transfer.
    Proposed, in its own small PR: refuse the void while a claim on the invoice is `PENDING` (the
    admin rejects or approves the claim first). The other option: reject the claim in the void's
    own transaction.
  - **SS-5a4.6 The months a voided year leaves before a later new year** (the review of #221,
    round 3; older, 5a-3; nothing built). A year from 1 Sep billed and voided, then a new year
    from 1 Nov: September and October stay on the `VOID` invoice, and nothing can bill them on a
    yearly plan (the button for either finds the year that overlaps November's, `exists`). Only a
    switch to a monthly plan could. It under-bills; no owner pays more. Options: accept (the
    admin bills the voided year again from its own 1st before starting a later one); or let the
    button bill such months, each at its own average.
- **Next** (the owner, 31 Dec 2026): "Two student changes at the same instant: yes, fix it in its
  own small PR" (5a-2's "Open for the owner"); not in this PR: built in 5a-5, stacked on it
  (5a-2's "Fixed in 5a-5").

**Tests:** `student-days.test.ts`: a shrinking school (300 to the 10th, 200 from the 11th) pays
200 the next month with no true-up; the drop-and-return dodge (100 off the day before the run,
back the day after: billed 200, the next invoice adds the month's average above it; every
student off: a ৳0 `NO_STUDENTS` month and its true-up; the run, the sweep and the button on both
months, once); the owner's one-day drop (every student off for the run: ৳0, then its average);
a growing school (its count now, plus the true-up of the month it grew in); a trial that
subscribes with 5 and imports 45 (its part month at 5, the rest by its days on the next invoice);
a first invoice after a trial at the students active at the choice; a yearly plan at the students
active at its run, and a month above it topped up; the button's reissue of a voided month at its
first count and rule (an older `DAILY_AVERAGE` too); the owner's missed day and mid-month swap
through the true-up; the in-advance count whatever the days. Review 1: a month already over at
its own average (150 active now, 100 its average: billed 100, `PERIOD_AVERAGE`, no true-up;
voided and billed again with 200 then: still 100; this month at 150, `INVOICE_DAY`); an average
of 0 (৳0 `NO_STUDENTS`); with a minimum (the minimum); a void of the invoice carrying a
catch-up (the next invoice carries it once; voided twice, carried by the third; the run, the
sweep and the button after it add nothing; a paid or issued carrier never taken again); on two
connections, a void and the next run at once, and a month billed again and the button at once
(each billed once). `yearly-top-up.test.ts`: every student off for a year's run (a ৳0 year as
5a-3 decided, its top-up on the next 1st's year); the honest shrinking school's year at the 400
active at its run; a whole year already over at the lowest of its months' averages, each month
topped up to its own, once. `billing-subscribe.test.ts` and `platform-billing.test.ts`: a voided
invoice's catch-up carried by the next one. The tests that pinned the window moved to the count
now. `schema-safety.test.ts`: `billing_average_students`'s one caller, `generate_invoices`.
`billing.e2e-spec.ts`: `GET /billing` counts the students active now. The invoice dialog's
`PERIOD_AVERAGE` words. Review 2 (`yearly-top-up.test.ts`): a year still running billed late, by
the button and by the sweep (the lower count, `PERIOD_AVERAGE`; its ended month no line; every
path again adds nothing); a year billed on time, voided and billed again with more students (its
first count and rule; its ended months topped up to their own, once); a year with every month
to come (today's count, whatever this month's recorded days); today's count below every ended
month's average (today's count; each month topped up to its own, once); three 5a-3 tests that
pinned a voided year's new count now pin its first (every student gone: its first 30, not ৳0; a
৳0 price still a ৳0 month over its first month; its months topped up again, once). In
`student-days.test.ts` the month's test gains a lower later day, and the two-connection test the
lock order (a payment holding the institute, then its invoice, while the run waits: no 40P01).
Mutants (each fails tests): the window's average billed again; a ৳0 month left out of the
true-up; an ended month billed at today's count (the month's branch off: since review 2 the
branches are exclusive); a catch-up carried by an `ISSUED` invoice taken again; the carrier not
locked; a running year's ended-month floor removed; a voided year billed at today's count; the
greater of the two counts; the invoices locked before the institute (a deadlock).

### 4b. The owner's plan page (`/billing`, OWNER only, in the institute app)

- **What the owner sees:** the packages on sale with their band prices, and "build your own": each
  module with its switch and its price per student. CORE is always on.
- **The live total:** "212 active students × ৳… = ৳… a month", and the minimum if it applies.
  Monthly only (SS-19).
- **Pre-filled** with the modules on at the end of the trial, which start as those picked at
  sign-up.
- **Subscribe:** a new narrow definer function, `billing_subscribe(modules, cycle)`. Its rules:
  - It checks OWNER from the signed context and copies the list prices.
  - It sets the modules and `billing_starts_on`. During a trial it moves TRIAL → ACTIVE; from
    read-only, see 4c. It audits both sides.
  - It is the only way an institute changes its own modules. `jantrik_app` still has no UPDATE on
    `tenant_modules` or `tenants`.
- **Months (SS-13):** calendar months, as today.
  - **The owner's choice (28 Dec 2026):** the day after the trial ends, a first invoice for the rest of that
    month, by days (each line × days left ÷ days in the month). From then on, the usual invoice on
    the 1st. This is the only proration in billing.
  - **The 13 Dec rule, not used:** it invoiced first the month after the trial ends; the rest of the trial's last
    month was free. It needed no proration code, but it could add up to about 30 free days to a 15-day
    trial.
- **Later changes (SS-14):**
  - Adding a module takes effect at once and is charged by days on the next invoice (SS-5a.14,
    the owner, 29 Dec 2026).
  - Removing one takes effect at once, with no refund or credit (the owner, 29 Dec 2026). The
    module's data stays.

### 4c. Invoices and reminders

- **Automatic invoices:** a monthly job on the 1st at 06:00 Dhaka runs the existing generation
  through `platform_system_generate_invoices`. The admin's button still works, and both are
  idempotent.
- **Owners are told** by the existing billing notice, plus an SMS on the issue day, the due day and
  7 days after it.
- **From read-only:** subscribing invoices the current month at once. Read-only lifts only when
  that invoice is paid, so nobody can subscribe repeatedly without paying.
- **Grace (SS-16):** unpaid 15 days after the due date (issue + 10 days to pay) → an `UNPAID`
  system exit → read-only from the next day, with an export window of 60 days (SS-10). Paying lifts
  it at once. This replaces part 3's "no automatic suspension" for self-serve institutes.

### 4d. Paying by bKash, checked by hand (at launch)

- **The owner's side:** `/billing` shows Jantrik's bKash number and the invoice's reference. The
  owner pays, then types the bKash TrxID and the sender's number.
- **The claim:** this creates a claim row (`platform_payment_claims`), which appears on a new
  platform list, "Payments to check".
- **The admin's check:** a platform admin compares the claim with the bKash statement. If it
  matches, they record the payment through the existing `POST /platform/invoices/:id/payments`
  (bKash, with the TrxID as the reference). If not, they reject it with a reason, and the owner sees
  why.
- **While a claim waits:** a pending claim delays an `UNPAID` lapse by 3 days. It does not lift an
  existing one.

### 4e. Paying by SSLCommerz (Jantrik's own merchant account)

- **Separate from institutes' accounts.** The credentials are env lines:
  `JANTRIK_SSLCOMMERZ_STORE_ID`, `_STORE_PASSWORD` and `_MODE`. They are never in
  `payment_gateway_accounts`, which belongs to institutes and stays sandbox-only. This is the
  first **live** SSLCommerz in Jantrik.
- **The flow:**
  1. The owner presses "Pay" on an invoice, which creates a row in `platform_payment_sessions`
     (transaction id, invoice, amount).
  2. The owner pays on SSLCommerz's hosted page.
  3. SSLCommerz sends the return and the IPN to `/api/public/billing/sslcommerz/ipn`.
  4. The payment is checked with SSLCommerz's validation API (amount, currency, transaction id,
     risk).
  5. If every check passes, `platform_system_record_online_payment` records a `platform_payments`
     row (method `SSLCOMMERZ`, its `val_id` as the reference). The invoice becomes PAID, and any
     lapse lifts.
- **The S23 rule applies:** a risky or mismatched payment goes to a platform review list and is
  never posted. A daily reconciliation asks SSLCommerz about every unsettled session, as in P7b.

**Part 4 reuses:**

- the platform billing (plans, invoices, payments, void, overdue) and the owner's billing notice;
- the P7a SSLCommerz client (start a session, validate, look up a transaction);
- the signal handling, the reconciliation and the review patterns;
- fees' bKash-number pattern;
- the exit's read-only and cancel;
- the fake SSLCommerz and the test clock (`JANTRIK_TEST_TODAY`) for the tests.

**Part 4 is new:**

- the price tables and their migration, and the new module keys;
- `/billing` and `billing_subscribe`;
- the monthly job;
- the claims table and its list;
- Jantrik's SSLCommerz sessions, IPN and review list, with live mode;
- the env lines;
- docs: platform.md, payments.md, and the legal fee wording.

**Sizes:** 4a M; 4b+4c+4d M together; 4e L.

## Decisions (settled 13 Dec 2026, updated 31 Dec 2026)

"Owner" marks the owner's own answer; "default" marks a default the owner accepted. "Open" marks a
default that waits for the owner's answer: the four of 28 Dec 2026 were accepted the same day;
SS-5a2.4, SS-5a2.9, SS-5a2.10 and SS-5a2.11 (the yearly top-up, 5a-3) are the owner's since 30
Dec 2026, and so are SS-5a3.1, SS-5a3.3 (but the sweep and the button) and SS-5a3.4; 5a-3's other
defaults are the owner's since 31 Dec 2026 ("All SS-5a3 defaults confirmed as the owner's
decisions"). 5a-2's and 5b's other defaults were confirmed as built on 31 Dec 2026 where they
meet the owner's condition ("as long as no honest owner pays for something they did not have and
nothing is charged twice"), each marked in its part. The two that did not meet it are the
owner's since 31 Dec 2026 too: SS-5a2.4 changed to today's count (built in 5a-4), and two
student changes at the same moment fixed in their own PR, 5a-5 ("Part 4 as built: the student
count, a daily average (5a-2)", "Fixed in 5a-5"; its three defaults wait for the owner, SS-5a5).
5c's decisions of 31 Dec 2026 are below, and its other defaults were confirmed as built the same
day, each checked against the same condition and marked in its part ("Part 4 as built: the
unpaid grace and the invoice SMS (5c)"). 5a-4's review 1 adds two defaults that wait for the
owner (SS-5a4.1, SS-5a4.2) and two points open for the owner's choice (SS-5a4.3, SS-5a4.4); its
review 2 a third (SS-5a4.5) and its review 3 a fourth (SS-5a4.6), "Part 4 as built: today's count
(5a-4)".

| #          | Decision                         | Settled                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | By                                 |
| ---------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| SS-1       | Demo server                      | Its own 4 GB server, running the released version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | default                            |
| SS-2       | Demo access                      | Open, with no password: nightly reset and the demo locks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | default                            |
| SS-3       | Guardians on the demo            | The demo inbox, for the seeded phones only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | default                            |
| SS-4       | The platform area on the demo    | Off (the team uses staging for it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | default                            |
| SS-5       | Sign-up at launch                | `OPEN` with caps (3 per address a day, 30 a day in total, the rest to approval)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | default                            |
| SS-6       | Trials per phone                 | One, ever (a platform admin can grant another)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | default                            |
| SS-7       | Trial length                     | 15 days (a setting from 7 to 60)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | owner, 28 Dec                      |
| SS-8       | SMS during the trial             | 30 a day (the existing ceiling)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | default                            |
| SS-9       | Read-only after a lapse          | Automatic, by the system actor (`TRIAL_LAPSED`, `UNPAID` exits); never deleted automatically; paying lifts it at once                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | owner                              |
| SS-10      | The export window after a lapse  | 30 days after a trial, 60 for a paying customer; deletion stays manual (X-F)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | default                            |
| SS-11      | The pricing model                | Both: per-student-per-module rates with a monthly minimum, and packages (bundles of modules) priced by student-count band; real prices set later                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | owner                              |
| SS-12      | Where prices are stored          | Rows (list prices copied to the institute when it subscribes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | owner                              |
| SS-13      | The first invoice                | The rest of the month the trial ends in, by days, then the 1st of each month                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | owner, 28 Dec                      |
| SS-14      | Changing modules                 | Add now, charged by days on the next invoice (SS-5a.14); remove now, with no refund or credit, and a notice on `/billing`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | owner, 29 Dec                      |
| SS-15      | Institutes the platform created  | Keep today's rules (decision 6; no automatic read-only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | default                            |
| SS-16      | Grace after the due date         | 15 days with reminders, then read-only (a bKash claim waiting adds 3 days)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | owner                              |
| SS-17      | Modules at sign-up               | Picked by the person signing up. CORE always on; the type ticks a starting set, a platform setting (default: Attendance, Fees, Exams, Notices and Documents for every type, plus Hifz, Donations and Boarding for a Qawmi madrasa; Admission and Online payments unticked)                                                                                                                                                                                                                                                                                                                                                                                                                         | owner, 28 Dec                      |
| SS-18      | Modules during the trial         | Only the picked ones are on; the owner switches any module on or off on `/plan`, free, until the trial ends                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | owner, 28 Dec                      |
| SS-19      | Billing cycle for self-serve     | Monthly only; yearly stays for plans a platform admin sets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | owner, 28 Dec                      |
| SS-20      | Where sign-up starts             | A "Start free trial" button on Jantrik's website opens `/start` on the app host; the link can carry the type (`/start?type=…`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | owner, 28 Dec                      |
| SS-5a.14   | Charging by days                 | Each setting billed for the days it was in effect; a dearer setting between invoices adds a line by days on the next invoice; no "dearest setting for the whole month"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | owner, 29 Dec                      |
| SS-5a.14   | The removal notice               | "No refund for this month. Switching it back on within this month costs nothing extra." For a module added after this month's invoice: "You pay by days only for the days it is on". None in a trial                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | owner, 29 Dec                      |
| SS-5a.3    | A lapsed trial's billing         | Billed only for its owner's own choice after the lapse (SF5), as built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | owner, 29 Dec                      |
| SS-5a.7    | Voids and the first invoice      | A void holds the daily sweep; an owner's new choice issues it again (SF4), as built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | owner, 29 Dec                      |
| SS-5a.7    | A yearly plan after the 1st      | The part month by days at the monthly rate, no yearly discount; the year from the next 1st                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | owner, 29 Dec                      |
| SS-5a.14   | A ৳0 month                       | Final: neither the monthly run, the button nor the daily sweep bills it again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | owner, 30 Dec                      |
| SS-5a.14   | A year and the ledger            | A yearly invoice never covers a month already on monthly billing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | owner, 30 Dec                      |
| SS-5a.14   | An admin's change                | No "costs nothing extra" promise after an admin change that month                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | owner, 30 Dec                      |
| SS-5a.14   | The package notice               | Reuses the module wording                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | owner, 30 Dec                      |
| SS-5a.14   | Where the promise shows          | Only where it is true (not for a module that was in the paid package after a move to a dearer package without it); otherwise only "No refund for this month."                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | owner, 30 Dec                      |
| SS-5a.14   | The student count                | PER_STUDENT billed by the daily active student count, from a daily system job's records: catch-up and true-up lines at the average of their own days, rounded up (built in 5a-2); since 5a-4 an in-advance invoice at the students active now (SS-5a2.4) and a period billed after it ended at its own average (SS-5a4.1, open)                                                                                                                                                                                                                                                                                                                                                                    | owner, 30 Dec                      |
| SS-5a2.4   | The in-advance count             | Every in-advance invoice bills the students active now (today's count); the true-up (SS-5a2.9) closes the dodge; built in 5a-4. Replaces the larger of the month before's average and the students active now (security scan, 30 Dec)                                                                                                                                                                                                                                                                                                                                                                                                                                                              | owner, 31 Dec                      |
| SS-5a2.9   | The count true-up                | An ended month whose own average rose above its billed count adds the difference at its paid setting to the next invoice; never a credit (security scan, 30 Dec)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | owner, 30 Dec                      |
| SS-5a2.10  | Recording the count              | Triggers on students add a row at each change that raises the day (the larger count, before or after), insert-only; one daily sample at 23:00; the institute sees no sample times (security scan, 30 Dec). Since 5a-5 the count is taken at the change's commit, under the institute's lock: a level it had once committed                                                                                                                                                                                                                                                                                                                                                                         | owner, 30 Dec; 5a-5: owner, 31 Dec |
| SS-5a2.11  | A yearly plan's count            | A month whose daily average is above the count the yearly invoice billed adds its extra students to the next invoice at the yearly per-month rate (with the yearly discount); no credit when the count falls; built in 5a-3 (SS-5a3.1 to SS-5a3.9)                                                                                                                                                                                                                                                                                                                                                                                                                                                 | owner, 30 Dec                      |
| SS-5a3.3   | Where a top-up goes              | On the invoice the 1st's run issues to the institute (the year's last month: the next year's, or the monthly one); else on a small invoice of its own; a ৳0 top-up makes none; each month checked once (SS-5a3.4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | owner, 30 Dec                      |
| SS-5b.1    | Jantrik's bKash number           | A platform setting, NULL until an admin sets it; while NULL, no claim (owner, 29 Dec: in the settings)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | owner, 29 Dec                      |
| SS-5b.8    | Checking a bKash claim           | By hand, by a platform admin: approve (a payment by the form's SQL) or reject with a reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | owner, 29 Dec                      |
| SS-5b.2    | The TrxID and the amount         | 8 to 12 letters and digits; at most what is due when claimed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | owner, 31 Dec                      |
| SS-5b.5    | Claims a day                     | 10 per institute in 24 hours; the 11th is refused                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | owner, 31 Dec                      |
| SS-5b.9    | A bKash reference once           | Self-serve only: the TrxID alone (8 to 12 capitals and digits, stored upper-cased) required; refused in another institute or on the same invoice by the form, anywhere by an approval; a stored reference holds it by its letters and digits or as a whole word; under a lock, not a unique index; platform-made as before, as built                                                                                                                                                                                                                                                                                                                                                               | owner, 31 Dec                      |
| SS-5b.11   | The lift                         | Paying a lapsed trial's first invoice cancels the exit (SYSTEM) and restores its status (ACTIVE for a TRIAL), at once                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | owner, 31 Dec                      |
| SS-5b.12   | A lapse paid after the 1st       | The lift moves the billing start to its day when that is a later month                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | owner, 30 Dec                      |
| SS-5b.13   | The deletion held                | A lapsed trial's first invoice moves delete_after to its due date + 30 days at least; the purge (X2b, not built) must also skip it while that invoice is open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | owner, 30 Dec                      |
| SS-5b.14   | A ৳0 choice                      | Does not lift: no payment, no access; the admin cancels the exit, then activates (with no prices set, every choice is ৳0)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | owner, 31 Dec                      |
| SS-5a3.2–9 | The yearly top-up's defaults     | As built in 5a-3 (the price, the button and the sweep, voids, a ৳0 year, the top-up invoice, self-serve only, deploy)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | owner, 31 Dec                      |
| SS-5c.1    | A back-dated invoice's grace     | The grace and the SMS count from the day the invoice was written (its effective issue and due days); everything the owner sees gives that due day                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | owner, 31 Dec                      |
| SS-5c.6    | A void and the read-only         | A void lifts the `UNPAID` read-only at the next 09:00 run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | owner, 31 Dec                      |
| SS-5c.6    | A choice at the trial lapse      | A plan chosen in a transaction that began before the 09:00 trial lapse committed is refused (`BILLING_CHANGED`); the owner chooses again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | owner, 31 Dec                      |
| SS-5c.7    | Billing after a void             | The admin bills the voided and read-only months with the button; when all was paid, billing restarts by days from the lift day                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | owner, 31 Dec                      |
| SS-5c.7    | A yearly month read-only         | A month spent wholly read-only gets no extra-student top-up                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | owner, 31 Dec                      |
| SS-5c.7    | A suspension                     | Not read-only; the admin voids by hand if ever needed; no suspension history                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | owner, 31 Dec                      |
| SS-5c      | 5c's other defaults              | Confirmed as built where no honest owner pays for what they did not have and nothing is charged twice: all of them (SS-5c.1 to .6, .8 to .12, the platform's owner's due date)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | owner, 31 Dec                      |
| SS-5a2     | Two student changes at once      | Fixed in its own small PR, after 5a-4: built in 5a-5 (the count at the commit, SS-5a2.10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | owner, 31 Dec                      |
| SS-5a5     | The count at commit's defaults   | Default, owner to confirm: the tally a table no login can read or write (not a setting, which any SQL could clear); the day of a count is its commit's (Asia/Dhaka); a change of a self-serve institute's students commits under READ COMMITTED only                                                                                                                                                                                                                                                                                                                                                                                                                                               | default                            |
| SS-5a4.1   | A period billed after it ended   | A month: its own average (`PERIOD_AVERAGE`), the true-up's measure. A year with months over: the lower of today's count and their lowest own average, each topped up to its own. A month or a year billed again after a void keeps its first count                                                                                                                                                                                                                                                                                                                                                                                                                                                 | default, owner to confirm (31 Dec) |
| SS-5a4.2   | A voided catch-up                | The next invoice takes again a month's catch-up whose invoice was voided, once, under the run's lock; never one on an issued or paid invoice (a yearly top-up stays waived, SS-5a3.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | default, owner to confirm (31 Dec) |
| SS-5a4.3   | A yearly year set at its run     | Open: keep as built; the window for yearly invoices only; or a ৳0 yearly month's true-up at the monthly rate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | open                               |
| SS-5a4.4   | Leaving after a ৳0 month         | Open: accept; or a final invoice for the outstanding true-ups when the exit is requested (exits code, Tier C, its own PR)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | open                               |
| SS-5a4.5   | A void and a pending bKash claim | Open: refuse the void while a claim on the invoice is pending (the admin decides the claim first), in its own small PR; or reject the claim in the void's transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | open                               |
| SS-5a4.6   | A voided year, a later year      | Open: accept (the admin bills the voided year again from its own 1st first); or the button bills the months a voided year left before a later new year, each at its own average                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | open                               |
| SS-6a.4    | The sign-up switch's default     | `CLOSED` until a platform admin opens it (6c's page); then SS-5's `OPEN` with caps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | owner, 31 Dec                      |
| SS-6a      | 6a's other defaults              | Default, owner to confirm: each marked in "Part 2 as built: sign-up, the server side (6a)" (SS-6a.1 to SS-6a.16), among them the institute self-serve from its insert (SS-6a.7), a plan row written before the registration (SS-6a.8), and before it no SMS and no choice on `/billing`, a self-serve institute with an empty ceiling sending none (SS-6a.10)                                                                                                                                                                                                                                                                                                                                      | default                            |
| SS-6a r1   | 6a's review round 1              | Default, owner to confirm (1 Jan 2027): admission codes under a self-serve institute's SMS ceiling, names without hidden characters, no sign-in for a person who had an account, a retry after step 3 resumes, the person forgotten 90 days after completion, a sign-up code's phone masked in the log, and the rest in SS-6a.17 to SS-6a.30                                                                                                                                                                                                                                                                                                                                                       | default                            |
| SS-6a r2   | 6a's review round 2              | Default, owner to confirm (1 Jan 2027): every SMS of a self-serve institute's day under its ceiling (its own and both kinds of admission code), names without default-ignorables or stacks of marks, a sign-up's institute made now in Asia/Dhaka, and the rest in SS-6a.31 to SS-6a.36                                                                                                                                                                                                                                                                                                                                                                                                            | default                            |
| SS-6a r3   | 6a's review round 3              | Default, owner to confirm (1 Jan 2027): the Unicode parity exact only on the classes' Unicode (one direction on any Node), made now never on a later Dhaka day, a code's job sends only a QUEUED row; SS-6a.37 to SS-6a.39                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | default                            |
| SS-6b      | 6b's defaults                    | Default, owner to confirm (1 Jan 2027): SS-6b.1 to SS-6b.21 (the form's choices, the starting sets, ৳0 hidden, the token in memory only, the outcomes' words, the first paint, hand ticks kept, the Terms changed in place); the legal drafts (SS-6b.12) for the owner; open: one name or two (SS-6b.20), the options on the server (SS-6b.21)                                                                                                                                                                                                                                                                                                                                                     | default                            |
| SS-6c      | 6c's defaults                    | Each a default, owner to confirm (1 Jan 2027): SS-6c.1 to SS-6c.10 (the sign-up card, the Terms gate, the requests page and its masked phone, approve with a name re-check and one trial per phone again, the approval and reject SMS without the reason, another trial from a completed request, two list filters, held names in the admin's create, the audit's labels); the closed-mode flash tried and not kept (SS-6c.11); from review round 1, the public sign-up closed until the Terms are published (SS-6c.12), a failed decision SMS not shown on the page (SS-6c.14), a release's reason forgotten with the person (SS-6c.15); owner decided 1 Jan: the reject SMS's contact (SS-6c.13) | default                            |
