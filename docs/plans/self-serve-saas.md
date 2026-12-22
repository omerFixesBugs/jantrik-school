# Self-serve SaaS: demo server, sign-up, trial, subscription (a plan for the owner)

**Status: approved by the owner (13 Dec 2026), nothing built yet.** Every part is Tier C (auth,
the platform, money, deploy files, new `.env` lines): the owner merges each PR after the CTO
review. The decisions at the end are settled. Step 1 (the demo server) is being built; steps 2–7
wait. The legal drafts (Terms, custody agreement) are updated for public sign-up in the step that
builds sign-up.

**Today:** Jantrik creates every institute itself ([platform.md](../platform.md), part 2). There is
no public sign-up ([auth.md](../auth.md), Terms 3.1). A trial never ends by itself (decision 6). A
platform admin issues invoices and records payments by hand (part 3), and nothing is suspended
automatically.

**After this plan:** try the demo → "Start free" → the setup wizard → a trial → choose modules and
see the price → pay Jantrik online or by bKash → keep going. If nobody pays, the institute becomes
read-only, the owner can export, and later the data can be deleted.

## Build order and what must come first

| Step | Part                                         | Needs first                                                                      | Size         |
| ---- | -------------------------------------------- | -------------------------------------------------------------------------------- | ------------ |
| 1    | Demo server (part 1)                         | nothing in code; a server (the staging plan's steps)                             | M, 5–7 days  |
| 2    | Module keys and prices (part 4a, backlog S3) | nothing                                                                          | M, 5–6 days  |
| 3    | System actor (shared, below)                 | nothing                                                                          | S, 2–3 days  |
| 4    | Trial lifecycle (part 3)                     | 3                                                                                | M, 5–6 days  |
| 5    | Plan page, automatic invoices, bKash (4b–4d) | 2, 3, 4                                                                          | M, 7–9 days  |
| 6    | Self-serve sign-up (part 2)                  | 4 and 5 live; **the SMS gateway** (already a go-live blocker)                    | L, 8–10 days |
| 7    | Paying Jantrik by SSLCommerz (4e)            | 5; **Jantrik's own SSLCommerz merchant account** (the owner, weeks of lead time) | L, 6–8 days  |

Sign-up opens only after step 5. Otherwise the first sign-ups reach the end of their trial with
nothing to subscribe to. bKash payments checked by hand are enough at launch; SSLCommerz can follow.
In total that is about 40–50 build days, plus the reviews.

**The owner's own tasks, not code:** start the SSLCommerz merchant application now (trade licence,
bank account); get a bKash number for Jantrik's receipts; sign the SMS gateway contract; set the
module prices; get production Turnstile keys; update the legal text (Terms 3.1 "No public
sign-up", fees, trial and suspension wording: [legal/README.md](../legal/README.md) item 3; the
custody agreement's "No public sign-up" row).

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

## Part 1. The demo server

**Built (draft PR, 13 Dec 2026): [deploy-demo.md](../deploy-demo.md).**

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
   - roughly how many students (optional, for sales);
   - "I accept the Terms" (the version is stored).
4. Submit (Turnstile again, a honeypot field, the form ticket's 15 s – 2 h window) runs these steps
   in order:
   1. Write a `signup_requests` row first: phone hash, IP, chosen values, state.
   2. Find or create the user (the existing definer function).
   3. `InstituteProvisioning.create` (`src/tenancy`). It gets two new options: the owner's
      membership starts **ACTIVE** (the phone is proven, so there is no invitation step) and
      **every module is on**. The `onboarding_progress` row is written as today.
   4. `platform_system_register_institute`: the trial plan from the settings (part 3).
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
  - the `/start` pages and `POST /public/signup/{otp,otp/verify,submit}`;
  - `signup_requests`, the two provisioning options, the sign-up settings and the requests page;
  - docs: auth.md's "No self-signup" rule changes, and the guide and legal text change with it.
- **Size L**, in 2–3 PRs. It cannot go live before the SMS gateway exists.

## Part 3. The free trial

- **Length:** a platform setting, `trial_days` (default 30; 15 also allowed, any value from 7 to 60).
  It is set at sign-up as today's `trial_ends_on`, which a platform admin can still move to extend
  one trial.
- **All modules on**, the unpriced ones included.
- **SMS:** the existing ceiling `sms_daily_cap` is set at sign-up from a trial setting (default 30
  a day; held SMS work as today, and the dashboard says why). Login codes are Jantrik's own and do
  not count. At ৳0.30 a segment, a full trial costs Jantrik at most about ৳300–550.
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
  trial card, and the platform filters. **Size M**, in 1–2 PRs.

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
    and nothing on sale.

### 4b. The owner's plan page (`/billing`, OWNER only, in the institute app)

- **What the owner sees:** the packages on sale with their band prices, and "build your own": each
  module with its switch and its price per student. CORE is always on.
- **The live total:** "212 active students × ৳… = ৳… a month", the minimum if it applies, and the
  yearly option with its discount (the existing cycle).
- **Subscribe:** a new narrow definer function, `billing_subscribe(modules, cycle)`. Its rules:
  - It checks OWNER from the signed context and copies the list prices.
  - It sets the modules and `billing_starts_on`. During a trial it moves TRIAL → ACTIVE; from
    read-only, see 4c. It audits both sides.
  - It is the only way an institute changes its own modules. `jantrik_app` still has no UPDATE on
    `tenant_modules` or `tenants`.
- **Months (SS-13):** calendar months, as today. The first month invoiced is the one after the
  trial ends, and the rest of the trial's last month is free. There is no proration code.
- **Later changes (SS-14):**
  - Adding a module takes effect at once and is billed from the next invoice.
  - Removing one takes effect at once, with no refund. The module's data stays.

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

## Decisions (settled 13 Dec 2026)

"Owner" marks the owner's own answer; the rest are the defaults the owner accepted.

| #     | Decision                        | Settled                                                                                                                                          | By      |
| ----- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| SS-1  | Demo server                     | Its own 4 GB server, running the released version                                                                                                | default |
| SS-2  | Demo access                     | Open, with no password: nightly reset and the demo locks                                                                                         | default |
| SS-3  | Guardians on the demo           | The demo inbox, for the seeded phones only                                                                                                       | default |
| SS-4  | The platform area on the demo   | Off (the team uses staging for it)                                                                                                               | default |
| SS-5  | Sign-up at launch               | `OPEN` with caps (3 per address a day, 30 a day in total, the rest to approval)                                                                  | default |
| SS-6  | Trials per phone                | One, ever (a platform admin can grant another)                                                                                                   | default |
| SS-7  | Trial length                    | 30 days (a setting; 15 allowed)                                                                                                                  | default |
| SS-8  | SMS during the trial            | 30 a day (the existing ceiling)                                                                                                                  | default |
| SS-9  | Read-only after a lapse         | Automatic, by the system actor (`TRIAL_LAPSED`, `UNPAID` exits); never deleted automatically; paying lifts it at once                            | owner   |
| SS-10 | The export window after a lapse | 30 days after a trial, 60 for a paying customer; deletion stays manual (X-F)                                                                     | default |
| SS-11 | The pricing model               | Both: per-student-per-module rates with a monthly minimum, and packages (bundles of modules) priced by student-count band; real prices set later | owner   |
| SS-12 | Where prices are stored         | Rows (list prices copied to the institute when it subscribes)                                                                                    | owner   |
| SS-13 | The first invoice               | The calendar month after the trial ends; no proration                                                                                            | default |
| SS-14 | Changing modules                | Add now (billed from the next invoice); remove now, with no refund                                                                               | default |
| SS-15 | Institutes the platform created | Keep today's rules (decision 6; no automatic read-only)                                                                                          | default |
| SS-16 | Grace after the due date        | 15 days with reminders, then read-only (a bKash claim waiting adds 3 days)                                                                       | owner   |
