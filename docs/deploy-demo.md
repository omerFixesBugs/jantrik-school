# The public demo server

A separate server for Jantrik's team and prospects (self-serve plan, part 1:
[plans/self-serve-saas.md](plans/self-serve-saas.md), decisions SS-1 to SS-4). It runs the same
images as production with one flag, `JANTRIK_DEMO`, and holds only the four seeded institutes:

| Institute                                 | Kind          |
| ----------------------------------------- | ------------- |
| শাপলা উচ্চ বিদ্যালয় (Shapla High School) | School (NCTB) |
| আলো কোচিং সেন্টার (Alo Coaching Centre)   | Coaching      |
| নূরুল উলূম কওমি মাদ্রাসা                  | Qawmi madrasa |
| দারুল হুদা আলিয়া মাদ্রাসা                | Aliya madrasa |

Staff sign in with the public demo password ([demo-accounts.md](demo-accounts.md)). Every night
at 3:00 Dhaka the data goes back to a fresh seed. Nothing real leaves the server.

## What visitors see

- **A "Demo" strip on every page:** changes are erased at 3:00, nothing is sent or charged,
  with links to the try page and the inbox. Every page is `noindex`.
- **`/demo`, "Try Jantrik":** each institute with its people (owner, admin, teacher,
  accountant, guardian). One tap signs in through the ordinary sign-in:
  - staff with the demo password;
  - guardians with a code: the page asks for one and reads it from the demo inbox.
  - The sign-in page links to it too.
- **`/demo/inbox`, the demo inbox:** the last 15 minutes of messages to the seed's people (sign-in
  codes, absent alerts, fee reminders…), newest first, refreshed every 5 seconds.
  - It shows only the seed's phone range (`01X·Y·1000·NNN`, `isDemoSeedPhone`). A test checks
    that every phone in the seed is in that range.
  - A message to any other number, e.g. a real one a visitor typed, is neither sent nor shown:
    it is recorded as failed, as with no gateway.
- **Locked (403 `DEMO_LOCKED`, "switched off on the demo"),** so one visitor cannot spoil the day
  for the next:
  - setting a password (the code and the new password);
  - changing a staff member's roles, or deactivating one;
  - the payment gateway account: saving, testing, switching on or off. Online payments stay in
    SSLCommerz's sandbox, as everywhere today.
  - Everything else works and is shared by all visitors until 3:00.
- **No platform area** (decision SS-4): `/platform` and `/api/platform` answer 404. The team uses
  staging for it.
- **No attendance devices:** the receiver does not run.

## What enforces it

- **The API refuses to start** with `JANTRIK_DEMO=true` unless:
  - every database URL names a database ending in `_demo`;
  - `SMS_PROVIDER` is `demo-inbox` or `none`.
  - `SMS_PROVIDER=demo-inbox` is refused without the flag ([env.ts](../apps/api/src/config/env.ts)).
- **The seed** refuses, with `JANTRIK_DEMO`, any database not named `*_demo`. It never creates
  the development platform admin there.
- **The reset script** refuses a server whose compose override is not
  `deploy/demo/compose.demo.yml`, or whose `POSTGRES_DB_NAME` does not end in `_demo`.
- **The web build** has the strip and the pages only with `NEXT_PUBLIC_JANTRIK_DEMO=1` (the
  override's build argument). Elsewhere `/demo` and `/demo/inbox` are 404.
- **Shared accounts stay usable:** the override widens the per-phone code limits and the
  wrong-password limit (nothing is sent, and the password is public), so one visitor cannot use up
  a guardian's codes or lock a staff account for the others.

## Setting it up (the owner)

Follow the staging plan ([plans/staging-deploy.md](plans/staging-deploy.md)) Steps 1–6 and 8 on
a server of its own (decision SS-1), with these differences:

1. **No gate (Step 7) and no platform admin (Step 8's last part):** the demo is open (SS-2).
2. **DNS:** one name, e.g. `demo.<domain>`.
3. **`deploy/.env.prod`:**
   - `POSTGRES_DB_NAME=jantrik_demo`;
   - `APP_DOMAIN=demo.<domain>`;
   - `WEB_PUBLIC_URL=https://demo.<domain>`.
   - `PLATFORM_DOMAIN` and `DEVICE_HOST` are still required by the compose file: give them
     names that are not served, each its own, e.g. `platform.demo.<domain>` and
     `device.demo.<domain>` (`compose.sh` refuses a `DEVICE_HOST` equal to another domain).
   - Every secret is new: never reuse production's or staging's.
4. **The demo override, as a link** (an upgrade that changes it then needs nothing):
   `ln -s demo/compose.demo.yml deploy/docker-compose.override.yml`. Then
   `deploy/compose.sh up -d --build` as in deploy.md § 7.
5. **The first demo data:** run `deploy/demo/reset.sh` once by hand (it seeds a fresh database
   and swaps it in), then open `https://demo.<domain>/demo`.
6. **The nightly reset:** in the deploy user's crontab (the server's clock is UTC):
   `0 21 * * * DEMO_RESET_PING_URL=https://hc-ping.com/<uuid> /srv/jantrik/deploy/demo/reset.sh >> /srv/jantrik/demo-reset.log 2>&1`.
   The optional ping is a free healthchecks.io check (daily, a few hours' grace) that emails when a
   night is missed or fails: the log alone tells no one. Watch the log after the first night.
7. **Backups:** none needed (nothing to keep). Lightsail's snapshots can stay off.

## The reset ([deploy/demo/reset.sh](../deploy/demo/reset.sh))

1. A new database `jantrik_next_demo`, made by the same roles script as the first start
   (create-roles.sh with database-setup.sql).
2. The migrations and templates, by the `migrate` image.
3. The demo seed, run from the build stage's image (the production images do not carry it), as
   in staging Step 9. Its dates follow today within the seed's academic year, so "today's"
   attendance and dues are current. **Until 31 Dec 2026 only:** the seed's year is 2026, and from
   1 Jan 2027 every reset would build a year that has ended, with "today" held at 31 Dec. Making the
   demo seed follow the current year is a follow-up before the demo goes live (Not built here).
4. The API and the worker stop. The live database is renamed `jantrik_old_demo`, the new one takes
   its name, and no connection is allowed while the names change. From here, any failure puts the
   old database back under the live name and starts the API and the worker again.
5. Redis is emptied: sessions, codes, queues and limits. Visitors signed in before 3:00 sign in
   again.
6. The API and the worker start again.
   - If the API is not healthy within two minutes, the old database goes back.
   - The new one is kept as `jantrik_failed_demo` for a look (connections off: run
     `ALTER DATABASE jantrik_failed_demo WITH ALLOW_CONNECTIONS true` first), and the script exits
     with an error: the log shows it, and no ping is sent, so the heartbeat alerts.
   - Otherwise the old database is dropped.

The API is down for a few seconds to a minute; the web app stays up.

**Upgrades:** as deploy.md § 11 (`git pull`, then `deploy/compose.sh up -d --build`). The reset
builds its seed image from the same checkout, so keep the checkout at the version that runs. The
override is a link, so a changed `compose.demo.yml` comes with the pull.

## Not built here

- **The demo seed following the current year** (today it builds the 2026 academic year: needed
  before the demo runs in 2027; it touches the development and end-to-end seed too).
- Separate copies of the institutes per visitor (today everyone shares them until 3:00).
- More locks: making another year current or applying a promotion run is allowed and changes the
  demo for everyone until 3:00 (a product choice; easy to add with `@DemoLocked()`).
- Sign-up on the demo: self-serve sign-up (plan step 6) lives on production.
