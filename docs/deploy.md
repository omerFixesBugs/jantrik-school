# Deploying Jantrik (production runbook)

A step-by-step guide for putting Jantrik on one Linux server with Docker. It does not depend on a
hosting provider: any server you can reach over SSH works (a VPS from any provider, or your own
machine). Decisions behind it: [decisions-pending.md](decisions-pending.md) → "Deployment
readiness". Things only the owner can do are listed at the end.

## What runs

Everything is in [`deploy/docker-compose.prod.yml`](../deploy/docker-compose.prod.yml), built from
the repo's [`Dockerfile`](../Dockerfile):

| Service    | What it is                                                                                  | Reached from                            |
| ---------- | ------------------------------------------------------------------------------------------- | --------------------------------------- |
| `postgres` | PostgreSQL 16. On its first start it creates the roles and the database                     | the other services only                 |
| `redis`    | Redis with persistence (AOF), no eviction, and the receiver's own user                      | the other services only                 |
| `migrate`  | One shot: the migrations, then the institute types and templates                            | runs and exits before the apps start    |
| `api`      | The API (`node dist/main.js`)                                                               | Caddy; `127.0.0.1:4000` on the server   |
| `worker`   | The queue jobs (SMS, imports, fees, exams, devices): the API without HTTP                   | nothing (no port)                       |
| `receiver` | The device receiver (`node dist/ingest-main.js`), its own login; behind Caddy for `/hik/*`  | the internet, port **4080**, plain HTTP |
| `web`      | The Next.js app                                                                             | Caddy; `127.0.0.1:3000` on the server   |
| `caddy`    | HTTPS for the web app, the platform area (API under `/api`), and the device host's `/hik/*` | the internet, ports **80** and **443**  |
| `backup`   | `pg_dump` to a folder on the server; only when you run it (cron)                            | nothing                                 |

Start order (Docker enforces it): `postgres` and `redis` healthy → `migrate` finished without an
error → `api`, `worker`, `receiver`. Only `migrate` gets the owner role's password; the API and
the worker log in as `jantrik_app`, `jantrik_platform_app` and `jantrik_login_app` (the password
login only), the receiver as `jantrik_ingest_app` and gets none of the API's secrets.

## 1. A server

- **To start:** 2 vCPU, 4 GB RAM, 60–80 GB SSD, Ubuntu 24.04 LTS, a fixed public IPv4 address.
  Add 2 GB of swap: building the images (Next.js) needs memory for a few minutes.
- **Grow when** CPU stays above about 70 % at busy hours (morning attendance), memory is short, or
  the database outgrows the disk: first 4 vCPU / 8 GB; then move Postgres to its own server or a
  managed Postgres 16 (see "A managed Postgres" below), then run more workers.
- Pick a region close to Bangladesh (e.g. Singapore or Mumbai) for low latency.

## 2. DNS

Create these records at your domain's DNS provider, all pointing at the server's IPv4 address
(A records). A low TTL (300 s) at first makes mistakes cheap.

**No AAAA (IPv6) records yet**, even if the server has IPv6. The compose network has no IPv6:
Docker would hand every IPv6 visitor to the API as one address (the network's gateway), so they
would all share one per-address rate limit. The device port is published on IPv4 only, so
`device.` must never get an AAAA record. Enabling IPv6 end to end is a later step (below).

| Name                     | For                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| `app.<your-domain>`      | the institute app (staff, guardians)                                                       |
| `platform.<your-domain>` | Jantrik's own admins (`/platform`), on their own subdomain                                 |
| `device.<your-domain>`   | what attendance devices dial: HTTP on 4080, and HTTPS on 443 for Hikvision terminals (§ 9) |

No `api.` record: the API has no host of its own. Each web app reaches it on its own origin,
under `/api` (`https://app.<your-domain>/api`, `https://platform.<your-domain>/api/platform/...`),
and Caddy sends it on (§ 10).

## 3. Firewall

Open only SSH, 80, 443 and 4080:

```bash
sudo ufw default deny incoming
sudo ufw allow OpenSSH            # better: only from your own address
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp            # HTTP/3
sudo ufw allow 4080/tcp           # attendance devices (plain HTTP)
sudo ufw enable
```

Online payments (SSLCommerz, [payments.md](payments.md)) need nothing more: SSLCommerz posts its
payment notifications (IPN) to `https://<APP_DOMAIN>/api/public/payments/sslcommerz/<slug>/ipn` and
sends the payer's browser back to `https://<APP_DOMAIN>/api/public/payments/sslcommerz/<slug>/return/...`,
both on 443. Each institute's owner pastes its IPN address (shown on Setup → Online payments) into
the store's SSLCommerz panel as well. If a firewall in front of the server limits 443 by address,
allow SSLCommerz's documented addresses (sandbox `103.26.139.87`; live `103.26.139.81` and
`103.132.153.81`; they have changed between versions of SSLCommerz's documentation, so the API
does not refuse others, it only gives them a smaller rate budget), and let the server reach
`sandbox.sslcommerz.com` on 443. The worker asks SSLCommerz about every payment on its own
(reconciliation, P7b: at +5 min, +30 min, +2 h and +25 h, and a sweep every 10 minutes), so it
needs that outbound access and `PAYMENT_CREDENTIALS_KEY` as the API does.

Docker publishes container ports past `ufw`. That is why the compose file publishes only 80, 443
and 4080 to the world, binds the API and the web app to `127.0.0.1`, and publishes Postgres and
Redis nowhere. Keep it that way when you edit it. If your provider has a firewall of its own, open
the same ports there.

## 4. Docker and the code

1. Install Docker Engine and its compose plugin by following
   <https://docs.docker.com/engine/install/ubuntu/>, then let your user run it
   (`sudo usermod -aG docker $USER`, log out and in).
2. Get the code at the version you deploy:

   ```bash
   sudo mkdir -p /srv/jantrik && sudo chown $USER /srv/jantrik
   git clone https://github.com/<owner>/jantrik-school.git /srv/jantrik
   cd /srv/jantrik
   git checkout <tag or commit>
   ```

All commands below run from `/srv/jantrik`. `deploy/compose.sh` is `docker compose` with the
production compose file and settings file filled in.

## 5. The settings file

```bash
cp deploy/.env.prod.example deploy/.env.prod
chmod 600 deploy/.env.prod
```

Fill in every value of `deploy/.env.prod` (git-ignored, never commit it):

- **Domains:** `APP_DOMAIN`, `PLATFORM_DOMAIN`, `DEVICE_HOST`, `ACME_EMAIL` (Let's Encrypt's
  expiry warnings). No domain for the API (§ 2). `DEVICE_HOST` is best a name of its own
  (`device.<your-domain>`): Caddy serves it on 443 for Hikvision terminals and Let's Encrypt
  certifies names, so with the server's IP instead, terminals have HTTP on 4080 only. Never the
  same as `APP_DOMAIN` or `PLATFORM_DOMAIN`, and no port or path: Caddy would refuse two sites with
  one name, or bind that port, and the app would go down too. `compose.sh` refuses such a value.
- **The device network** (optional): `DEVICE_PROXY_NET`, the first three numbers of the small
  network between Caddy and the receiver (default `172.29.80`, i.e. `172.29.80.0/29`). Set it
  only if that range clashes with a network on the server (§ 9).
- **Passwords** (Postgres superuser, the five roles, Redis's two users: `REDIS_PASSWORD` for the
  API and the worker, `REDIS_INGEST_PASSWORD` for the device receiver's own user):
  `openssl rand -hex 24` each, all different. Letters and digits only, because they go into
  connection URLs as they are. Postgres takes the
  superuser's and the roles' passwords on its **first start only** (below).
- **Stored images:** `FILE_STORAGE_PER_TENANT_MB` (optional, default 1024): each institute's
  total for photos, logos, signatures and seals, which live in the database
  ([files.md](files.md)). Over it, uploads get 413 `STORAGE_FULL`.
- **Redis memory:** `REDIS_MAXMEMORY` (default `512mb`, about an eighth of a 4 GB server). Redis
  refuses writes beyond it rather than evicting anything, so watch it (Monitoring) and raise it
  before it fills.
- **Backups:** `BACKUP_HOST_DIR` (default `/srv/jantrik-backups`, outside the git checkout) and
  the deploy user's ids `BACKUP_UID` / `BACKUP_GID` (`id -u`, `id -g`; Backups below).
- **Secrets** (`JWT_ACCESS_SECRET`, `OTP_PEPPER`, `PLATFORM_TOTP_KEY`,
  `PAYMENT_CREDENTIALS_KEY`, `EXPORT_FILES_KEY`): `openssl rand -base64 48 | tr -d '\n'` each,
  all different. `EXPORT_FILES_KEY` encrypts the institutes' full data exports on the export
  volume and signs their download links ([exit.md](exit.md)); losing it only makes the exports
  already made unreadable (owners start a new one).
- Keep a copy of the file in a password manager. Losing `PLATFORM_TOTP_KEY` means every platform
  admin enrols their authenticator again; losing `PAYMENT_CREDENTIALS_KEY` means every institute's
  owner enters their SSLCommerz store ID and password again ([payments.md](payments.md)); losing
  the role passwords means resetting them as the superuser (First start below).
- **The API's public address** needs no line: the compose file sets `API_PUBLIC_URL` to
  `https://<APP_DOMAIN>/api`, the base of the return and IPN addresses SSLCommerz is given. The
  API checks it is `WEB_PUBLIC_URL`'s origin followed by `/api`, so `WEB_PUBLIC_URL` must be
  `https://<APP_DOMAIN>`.

Nothing starts with the example values:

- `deploy/compose.sh` checks the settings file before running any command, so a bad value never
  reaches Postgres's first start. It refuses a line that is not plain `KEY=value` (no spaces
  around `=`; compose would read some of those differently), a `CHANGE_ME` or `example.com`
  value, a `*_PASSWORD` shorter than 24 characters, with characters other than letters, digits
  and `. _ ~ -`, with an example marker (the list below) or equal to another password, a secret
  with an example marker, a `DEVICE_HOST` equal to `APP_DOMAIN` or `PLATFORM_DOMAIN` or with a
  port or a path (§ 9), and any of the file's keys also set in your shell (compose would take the
  shell's value);
- `create-roles.sh` checks the superuser's and the roles' passwords again (step 7);
- the API, the worker and the receiver refuse example secrets, an example or short Redis password
  and development settings (next section).

## 6. Environment checks

With `NODE_ENV=production` (set in the images) the API, the worker and the device receiver check
their settings at start-up and stop with a list of every problem. Tests and Playwright run with
`NODE_ENV=test`, development with `development`; none of this applies there. Code:
[`production-env.ts`](../apps/api/src/config/production-env.ts) and `env.ts`, `ingest-env.ts`
next to it; every rule has a test in `production-env.spec.ts`.

The API and the worker refuse:

| Setting                                                                                                                                                                                                      | Why                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SMS_PROVIDER` `console`, `memory`, `outbox`                                                                                                                                                                 | they print or keep every code, OTPs included. Use `none` until a real gateway is built                                                                                                                   |
| `COOKIE_SECURE` not `true`                                                                                                                                                                                   | the refresh cookie would travel over plain HTTP                                                                                                                                                          |
| `DEV_LAN=true`                                                                                                                                                                                               | development only (a phone on the LAN: cookie without Secure, the platform on a LAN host)                                                                                                                 |
| `JANTRIK_TEST_TODAY` set                                                                                                                                                                                     | tests only (a fixed "today")                                                                                                                                                                             |
| `TRUST_PROXY` `true` or a `/0` range; `INGEST_TRUST_PROXY` other than `false` or exact addresses (as for the receiver, below)                                                                                | Express would believe any client's `X-Forwarded-For`: anyone could pose as any address, or a new one per request past every per-address limit. Use a hop count (`1` behind Caddy) or the proxy's address |
| `TRUST_PROXY`, `REDIS_URL` or `PLATFORM_ORIGINS` not set                                                                                                                                                     | their defaults (no proxy; Redis on localhost; the platform on `http://localhost:3000`) suit a laptop. Behind Caddy, `TRUST_PROXY=false` would rate-limit everyone as one address                         |
| `PLATFORM_ORIGINS` empty, or with an origin that is not https or is local                                                                                                                                    | `/platform/*` answers only the platform's own host and web origin (`PlatformAuthGuard`, deployment requirement 1)                                                                                        |
| `INGEST_IN_PROCESS=true`                                                                                                                                                                                     | the receiver is its own process, without the API's logins (deployment requirement 4)                                                                                                                     |
| a secret under 32 characters                                                                                                                                                                                 | too short to resist guessing                                                                                                                                                                             |
| a secret with an example marker (`change-me`, `CHANGE_ME`, `dev-only`, `test-only`, `ci-only`, `dev_password`, `ci_password`, `placeholder`, `example`; the same list as `compose.sh` and `create-roles.sh`) | copied from `.env.example`, `deploy/.env.prod.example`, CI or a test config, not generated                                                                                                               |
| two of `JWT_ACCESS_SECRET`, `OTP_PEPPER`, `PLATFORM_TOTP_KEY`, `PAYMENT_CREDENTIALS_KEY`, `EXPORT_FILES_KEY` equal                                                                                           | one leak would open two doors                                                                                                                                                                            |
| `DATABASE_URL`, `DATABASE_PLATFORM_URL`, `DATABASE_LOGIN_URL` or `DATABASE_INGEST_URL` logging in as `jantrik_owner` or `postgres`, or naming no login                                                       | the owner and the superuser are not subject to the database's protections the app relies on                                                                                                              |
| a password in `REDIS_URL` under 24 characters or with an example marker                                                                                                                                      | the published example would open Redis (its queues and sessions) to anything on the network. A URL without a password is allowed (Redis on a private network)                                            |
| `DATABASE_MIGRATION_URL`, `POSTGRES_PASSWORD` or any `DB_*_PASSWORD` in its environment                                                                                                                      | the owner's and the superuser's credentials and the roles' raw passwords belong to Postgres and the migrate step only                                                                                    |
| `PLATFORM_TOTP_KEY` missing                                                                                                                                                                                  | the platform admins' 2FA secrets need their own key                                                                                                                                                      |
| `PAYMENT_CREDENTIALS_KEY` missing                                                                                                                                                                            | the institutes' SSLCommerz credentials are encrypted with their own key ([payments.md](payments.md))                                                                                                     |
| `EXPORT_FILES_KEY` or `EXPORT_DIR` missing                                                                                                                                                                   | the institutes' full exports are encrypted with their own key and kept on the export volume ([exit.md](exit.md))                                                                                         |
| `API_PUBLIC_URL` that is not https, is local, is not an origin followed by `/api`, or is not `WEB_PUBLIC_URL`'s origin followed by `/api`                                                                    | SSLCommerz sends the payer's browser and its notifications there, and Caddy serves the API on the app's host only                                                                                        |
| `SSLCOMMERZ_SANDBOX_STORE_ID` or `SSLCOMMERZ_SANDBOX_STORE_PASSWORD` set                                                                                                                                     | the owner's own sandbox store is for the two development commands only                                                                                                                                   |
| `SSLCOMMERZ_BASE_URL` set                                                                                                                                                                                    | a fake SSLCommerz for development and tests; production always calls SSLCommerz itself                                                                                                                   |
| `INGEST_PUBLIC_HOST` missing, localhost or `0.0.0.0`                                                                                                                                                         | the device setup guide would show an address no device can dial                                                                                                                                          |

The device receiver refuses:

| Setting                                                                                                                                                                                              | Why                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| any of `DATABASE_URL`, `DATABASE_PLATFORM_URL`, `DATABASE_LOGIN_URL`, `DATABASE_MIGRATION_URL`, `JWT_ACCESS_SECRET`, `OTP_PEPPER`, `PLATFORM_TOTP_KEY`, `PAYMENT_CREDENTIALS_KEY` in its environment | it is open to the internet without a login: code run in it must find no login that can choose an institute and no key that signs sessions |
| `INGEST_TRUST_PROXY` other than `false` or a comma list of exact addresses: a hop count, a range, a preset (`loopback`, `uniquelocal`) or `true`                                                     | port 4080 is open beside Caddy: a direct caller could claim a school's trusted address and receive its commands (§ 9)                     |
| `DATABASE_INGEST_URL` as `jantrik_owner`, `postgres`, `jantrik_app`, `jantrik_platform_app` or `jantrik_login_app`                                                                                   | its own login only                                                                                                                        |
| `REDIS_URL` not set, or with an example or short password                                                                                                                                            | as for the API                                                                                                                            |
| `REDIS_URL` not logging in as `jantrik_ingest`                                                                                                                                                       | Redis's default user could queue jobs the worker trusts; `jantrik_ingest` reaches only the receiver's keys and queue (§ 10a)              |
| `DATABASE_MIGRATION_URL`, `POSTGRES_PASSWORD` or any `DB_*_PASSWORD` in its environment                                                                                                              | as for the API                                                                                                                            |

Beyond these, every service checks its database login at start-up, against the database itself:

- **No login may be a superuser, have BYPASSRLS, REPLICATION or CREATEROLE, or be able to become
  such a role** (nor `pg_read_all_data`, `pg_write_all_data` or the server file and program roles): the API and the
  worker (`DATABASE_URL`), the platform module (`DATABASE_PLATFORM_URL`), the password login
  (`DATABASE_LOGIN_URL`) and the receiver (`DATABASE_INGEST_URL`). Fail closed: while the database does not answer, the check is asked
  again for about 3 minutes, then the service exits ([database.md](database.md) → Database roles).
- The platform login can run the platform functions and the main login cannot.
- The password login's login can run the password lookup and the main login cannot (P1-J).
- The receiver's login cannot read a table, and its statements stop after 5 s
  (`statement_timeout`, [devices.md](devices.md)).

The database passwords are checked by `compose.sh` and the roles script (next step).

## 7. First start

```bash
deploy/compose.sh build                 # about 5–10 minutes the first time
deploy/compose.sh up -d postgres redis  # first start: the roles and the database
deploy/compose.sh logs postgres | grep create-roles
deploy/compose.sh run --rm migrate      # the migrations, then the institute types and templates
deploy/compose.sh up -d                 # api, worker, receiver, web, caddy
deploy/compose.sh ps                    # every service "healthy" (worker: "running"; migrate exited 0)
```

`deploy/compose.sh up -d --build` alone does the same in the same order; the steps above show
where something failed.

**The database roles** ([`deploy/postgres/create-roles.sh`](../deploy/postgres/create-roles.sh))
must exist before the first migration: the migrations grant to them. The compose Postgres runs
the script on its first start (an empty volume) with the passwords from the settings file. It:

- creates `jantrik_owner` (owns the schema, runs migrations; not a superuser, so forced row-level
  security applies to it), `jantrik_app` (the API), `jantrik_platform_app` (the API's platform
  module), `jantrik_ingest_app` (the receiver), `jantrik_login_app` (the password login only:
  the one role that may look up a password hash), and the function owners `jantrik_auth`,
  `jantrik_search`, `jantrik_platform`, `jantrik_ingest`, `jantrik_admission`,
  `jantrik_payments` and `jantrik_verify` (no login; the owner may `SET ROLE` to them but never
  inherits them), exactly
  as `docker/postgres/init/01-roles.sh` does for development ([database.md](database.md) →
  Database roles);
- creates the production database only (`POSTGRES_DB_NAME`, default `jantrik`), owned by
  `jantrik_owner`, with the schema set up as in development, temporary tables taken away from the
  runtime logins and the time zone UTC
  ([`database-setup.sql`](../deploy/postgres/database-setup.sql));
- refuses passwords shorter than 24 characters, with characters a URL cannot carry, example
  values or two equal ones; and checks every role's attributes and memberships, new or found.

The Postgres health check is a query: the roles exist and the production database has been set
up (schema owner, no USAGE or TEMPORARY for PUBLIC, UTC), so the apps never start against a
half-made database.

**When the first start fails** (`deploy/compose.sh logs postgres` shows a `create-roles:` error,
and `postgres` stays "unhealthy"): Postgres has already made its data directory, with the
superuser password of that first start, so it will not run the roles script again by itself.
Fix the settings file, then **start Postgres over from an empty volume** (nothing is stored yet):

```bash
deploy/compose.sh rm -sf postgres
docker volume rm jantrik-prod_postgres-data
deploy/compose.sh up -d postgres
```

Only if you must keep that cluster: recreate the container with the fixed settings
(`deploy/compose.sh up -d postgres`), run the script by hand
(`deploy/compose.sh exec -u postgres postgres sh /jantrik/postgres/create-roles.sh`), and, if
`POSTGRES_PASSWORD` changed, set it in Postgres too (`\password postgres`, below). Otherwise the
health check still passes (it connects without a password from inside the container) while the
nightly backup, which logs in with the new password, fails.

**Changing a password later:** the settings file alone does not change a role or the superuser.
Change it in Postgres too, typed at psql's hidden prompt (not on a command line, where it would
land in the shell history and the process list), then restart the services:

```bash
deploy/compose.sh exec -u postgres postgres psql
#   \password jantrik_app        (or jantrik_platform_app, jantrik_login_app, jantrik_ingest_app, jantrik_owner, postgres)
```

**Check it:**

```bash
curl https://app.<your-domain>/api/health  # {"status":"ok","db":"up",...}
```

Open `https://app.<your-domain>` (the login page) and `https://platform.<your-domain>` (the
platform login). Certificates appear within a minute of the first request; `deploy/compose.sh
logs caddy` shows why if not (usually DNS not pointing at the server yet, or port 80 closed).

## 8. The first platform admin

Platform admins are made with the CLI ([platform.md](platform.md) → Managing platform admins). In
production it runs in the `migrate` service, the only one with the owner role:

```bash
deploy/compose.sh run --rm migrate node dist/cli/main.js create \
  --phone 01712345678 --name "Rahim Uddin" --email rahim@example.com
# asks for the password (hidden, at least 12 characters)
deploy/compose.sh run --rm migrate node dist/cli/main.js list
```

Then, **within 24 hours** (the enrolment window), sign in at
`https://platform.<your-domain>/platform/login`, scan the QR code with an authenticator app and
store the 10 backup codes somewhere safe. `password`, `disable`, `enable` and `reset-2fa` work the
same way.

## 9. Attendance devices

- **ZKTeco devices**, and Hikvision terminals that cannot do HTTPS, dial `DEVICE_HOST` on port
  `INGEST_PUBLIC_PORT` (4080) over plain HTTP, straight to the receiver; the setup guide in the
  app shows the host and the port ([devices.md](devices.md) → Setting up a device).
- **Hikvision terminals with HTTPS** dial `https://<DEVICE_HOST>` on 443. Caddy, with a Let's
  Encrypt certificate for that name, sends `/hik/*` on to the receiver with its path as sent (the
  receiver checks the digest against it) and answers everything else itself with 404, so ZKTeco's
  paths never work there. So the device host needs its A record (§ 2) and ports 80 and 443 (§ 3)
  like the other two. Caddy gets its certificate at start; while the name's DNS is not ready,
  Caddy keeps retrying without affecting the other sites. No HSTS and no compression on that host:
  terminals are not browsers, and a browser would apply HSTS to port 4080 too. Caddy refuses
  bodies over 4 MB there; the receiver's own limit is 2 MB.
- **4080 is the only HTTP port for terminals.** Port 80 on the device host only answers Caddy's
  automatic redirect to HTTPS (308): a terminal set to HTTP on port 80 has already sent its key in
  clear by then, and is unlikely to follow the redirect. An explicit `http://` site answering 404
  there would break CI's proxy run (its sites carry port 8443, and Caddy would then serve the device
  host without TLS), so the redirect stays.
- **Which address is the client's.** On 4080 the receiver sees each caller's own address, and an
  `X-Forwarded-For` there is the caller's own words. Through Caddy the receiver sees Caddy, whose
  `X-Forwarded-For` (replacing any the terminal sent) holds the terminal's address. So the
  receiver believes `X-Forwarded-For` from **Caddy's own address only**: Caddy and the receiver
  share a small internal network, `device-proxy` (`172.29.80.0/29`), on which Caddy always has
  `172.29.80.2`, and the compose file sets `INGEST_TRUST_PROXY` to exactly that. Caddy dials the
  receiver by a name that exists on that network only (`device-receiver`), so never from its
  address on the default network, and Docker hands any other container on it an address from
  `.4` to `.6`, so nothing else can hold `.2`.
- **Why an exact address, never a hop count or a range:** with port 4080 open, a hop count (`1`)
  would believe a direct caller's own `X-Forwarded-For`, so anyone could claim a school's trusted
  address and receive its device commands; and with Docker's userland proxy, direct callers can
  arrive with a bridge gateway's address (`172.x.0.1`), so a range such as Docker's private ones
  would let them in too. In production the receiver refuses anything but `false` or exact
  addresses (§ 6), and [`device-proxy.spec.ts`](../apps/api/src/config/device-proxy.spec.ts)
  pins the compose file's value.
- **If `172.29.80.0/29` clashes** with a network on the server (see `ip -4 route` and
  `docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'`;
  `up` fails with "Pool overlaps" when a Docker network already has it), set `DEVICE_PROXY_NET`
  in the settings file to the first three numbers of a free range, e.g. `DEVICE_PROXY_NET=10.213.7`
  (the network becomes `10.213.7.0/29`, Caddy `10.213.7.2`, and `INGEST_TRUST_PROXY` follows),
  then `deploy/compose.sh up -d`. Keep clear of your provider's private networks too.
- **Another proxy in front of port 4080** (a provider's load balancer): add its exact address to
  `INGEST_TRUST_PROXY` after Caddy's, in `deploy/docker-compose.override.yml`
  (`172.29.80.2,<its address>`); never a hop count, never `true`.
- IPv4 only (DNS above).
- Its health check asks for an unknown path and expects `404`: that proves it serves HTTP without
  touching the database or writing a log line.
- **Check it** after a deploy: `curl -sI https://device.<your-domain>/` is Caddy's 404 with a
  valid certificate, and `curl -s https://device.<your-domain>/hik/x` is the receiver's
  `Not Found`. With a Hikvision terminal added (10a), one request sent through
  `https://device.<your-domain>` from a laptop (`pnpm device:sim hik-heartbeat --url …`) puts the
  laptop's public address in the device's address list, not `172.29.80.2`.

## 10. HTTPS and the platform subdomain

[`deploy/Caddyfile`](../deploy/Caddyfile):

The API has no site of its own (plan C): each web app reaches it on its own origin, under `/api`,
and Caddy strips `/api`, so the API sees the same paths as before.

- **Certificates** from Let's Encrypt, renewed by Caddy; HSTS on the app's and the platform's
  sites, `/api` answers included: one `Strict-Transport-Security` header, Caddy's
  (`max-age=31536000`), which replaces the API's own as the answer leaves (`header >…`), so a
  browser never sees two.
- **`app.`** serves the web app, and the API under `/api` (`/api/health`, `/api/auth/...`,
  `/api/public/...`). `/api/platform*` is 404 there: the platform's API never answers on the
  app's host (the API refuses it too: `PlatformAuthGuard` accepts only the platform's host). Any
  `/platform` page there is redirected to `platform.`.
- **`platform.`** serves only the web app's `/platform` pages and its assets (`/_next/*`), and the
  platform's API (`/api/platform/*`; only `/api` is removed, the API sees `/platform/...`). `/`
  goes to `/platform`; everything else is Caddy's own 404, every other `/api` path included
  (never passed to the web app; deployment requirement 1).
- **The device host** (`DEVICE_HOST`) serves only `/hik/*`, to the receiver, for Hikvision
  terminals over HTTPS; everything else there is Caddy's own 404, without HSTS (§ 9).
- Caddy replaces any `X-Forwarded-For` a client sends with the address it sees, so
  `TRUST_PROXY=1` gives the API each visitor's real address, and sets `X-Forwarded-Host` to the
  host the browser asked for: the platform's rule reads it.
- **No path and no request header is ever logged:** no access log, and Caddy's own lines (an
  upstream down, a timeout) drop the request's URI and all its headers (the global `log default`
  filter). Paths hold verification codes, export tokens and the terminals' keys; headers the
  admission status token (`X-Admission-Token`) and other paths (`Referer`, `Next-Url`). Keep it
  that way: a `log` in a site, or a filter that keeps either, would write them to disk.
- **The web app never has a page under `/api`**: Caddy sends that path to the API.

**Another proxy (nginx, a provider's load balancer):** the same two sites; send `/api/*` to the
API with `/api` removed (on `platform.` only `/api/platform/*`), answer 404 for `/api/platform*`
on `app.`; overwrite `X-Forwarded-For` (nginx: `proxy_set_header X-Forwarded-For $remote_addr;`)
and `X-Forwarded-Host` (`proxy_set_header X-Forwarded-Host $host;`), set `TRUST_PROXY` to the
number of proxies, and leave port 4080 out of it. For Hikvision terminals' HTTPS, a third site
for the device host that sends only `/hik/*` to the receiver's port, path unchanged, overwriting
`X-Forwarded-For`, with `INGEST_TRUST_PROXY` set to that proxy's exact address as the receiver
sees it (never a hop count: port 4080 stays open). Log no paths.

## 10a. Redis users

Redis has two users ([`deploy/redis/start-redis.sh`](../deploy/redis/start-redis.sh)):

- **The default user** (`REDIS_PASSWORD`): the API and the worker.
- **`jantrik_ingest`** (`REDIS_INGEST_PASSWORD`): the device receiver, which is open to the
  internet without a login. It reaches only its own keys (`ingest:*`, `rl:ingest-*`) and the
  `devices` queue, with no Pub/Sub, no dangerous, SCRIPT or FUNCTION commands, and no listing of
  the keyspace (`SCAN`, `RANDOMKEY`, `DBSIZE`: key names hold phone numbers)
  ([`deploy/redis/ingest-user.acl`](../deploy/redis/ingest-user.acl)). So code run in the
  receiver cannot queue a job on another queue the worker trusts (an SMS, an import), read OTP
  counters, or flush Redis.

After a deploy, check it:
`deploy/compose.sh exec -T redis sh /usr/local/etc/jantrik-redis/check-ingest-acl.sh`. It writes
one of the user's own keys (gone after 5 s) and asks Redis's ACL (`ACL DRYRUN`) about the rest, so
it never runs a destructive command. CI runs the same check on the production compose file.

## 11. Upgrades

**Upgrading to HTTPS for Hikvision terminals (phase 2 item 10b) needs no new line:**

1. `DEVICE_HOST` must be a name of its own, never `APP_DOMAIN` or `PLATFORM_DOMAIN`, with no port
   or path: Caddy would refuse to start and take the app down with it. `deploy/compose.sh` refuses
   such a value before any command (the running stack stays as it is): fix the settings file,
   then upgrade. An IP address still works for HTTP on 4080; HTTPS needs a name with its A record
   (§ 2).
2. Check that `172.29.80.0/29` is free on the server, or set `DEVICE_PROXY_NET` (§ 9).
3. If `deploy/docker-compose.override.yml` sets `INGEST_TRUST_PROXY` (a proxy of your own in front
   of port 4080), it replaces the compose file's value: make it
   `172.29.80.2,<that proxy's address>`, or remove it.
4. `deploy/compose.sh up -d` recreates `caddy` and `receiver` on the new network (a few seconds
   without devices; they send again). Then check it as in § 9.

**Upgrading to the API on the web's own origin (plan C) needs no new line**, and one less:

1. Remove `API_DOMAIN` from the settings file (the compose file no longer reads it) and make sure
   `WEB_PUBLIC_URL` is `https://<APP_DOMAIN>`: the API now checks that `API_PUBLIC_URL`
   (`https://<APP_DOMAIN>/api`) is on that origin.
2. Rebuild every image (`deploy/compose.sh build`): the web image no longer has an API address
   built in, and the Caddyfile changed (`deploy/compose.sh up -d` restarts Caddy with it).
3. Everyone signs in once more: the session cookies moved to `/api/auth` and `/api/platform`.
4. SSLCommerz's addresses moved to `https://<APP_DOMAIN>/api/public/payments/sslcommerz/...`: each
   institute's owner pastes the new IPN address (Setup → Online payments) into the store's panel.
   Payments started before the upgrade keep their old return address; the reconciliation still
   settles them.
5. The `api.` DNS record and its certificate are no longer used; remove the record once the new
   version runs.

**Upgrading to the institutes' full data export (institute exit X1) needs one new line** in the
settings file: `EXPORT_FILES_KEY` (`openssl rand -base64 48 | tr -d '\n'`, different from the
other secrets). The compose file refuses to start without it and creates the new volume
`exports` itself (the API image makes its mount point, owned by the app's user: rebuild the
images). No new role; its migration runs with `migrate` as usual.

**Upgrading to the issued documents register and QR verification (sprint 1 P9a) needs a new role
and a new secret first:**

1. Run `deploy/postgres/create-roles.sh` again after the checkout and before `migrate` (it creates
   `jantrik_verify`, the owner of the public verification's one function; the migration
   `20261129150100_document_verify_access` stops with a clear message until the role exists). By
   hand on an existing Postgres, as the superuser:
   `CREATE ROLE jantrik_verify NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT jantrik_verify TO
jantrik_owner WITH INHERIT FALSE, SET TRUE;`
2. Add `DOCUMENT_CODE_KEY` to the settings file (`openssl rand -base64 48 | tr -d '\n'`, different
   from the other secrets). The compose file and the API refuse to start without it. **Back it up
   with the settings file:** if it is lost or changed, verification keeps working (only the codes'
   hashes are stored) but documents issued before cannot be printed again (409
   `CODE_KEY_CHANGED`) and need a reissue (a new serial and QR).
3. `WEB_PUBLIC_URL` is now printed in every document's QR (`WEB_PUBLIC_URL/v/<code>`): **it must
   stay valid for as long as the papers do** (a TC is kept for decades). If the web address ever
   moves, keep the old domain answering with a permanent redirect of `/v/*` to the new one.

**Upgrading to guardians paying online (sprint 1 P7a2) needs a new role first:** run
`deploy/postgres/create-roles.sh` again after the checkout and before `migrate` (it creates
`jantrik_payments`, the owner of the gateway signals' one function; the migration stops with a
clear message until the role exists). By hand on an existing Postgres, as the superuser:
`CREATE ROLE jantrik_payments NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT jantrik_payments TO
jantrik_owner WITH INHERIT FALSE, SET TRUE;`. No new line in the settings file: it uses
`API_PUBLIC_URL` (P7a1) and `WEB_PUBLIC_URL` (P3b).

**Upgrading to online payments (sprint 1 P7a1) needs one new line** in the settings file:
`PAYMENT_CREDENTIALS_KEY` (`openssl rand -base64 48 | tr -d '\n'`, different from the other
secrets). The compose file refuses to start without it, and `API_PUBLIC_URL` comes from
`APP_DOMAIN` (`https://<APP_DOMAIN>/api`). No new role, nothing to run by hand.

**Upgrading to the public admission form (sprint 1 P3b) needs a new role first:** run
`deploy/postgres/create-roles.sh` again after the checkout and before `migrate` (it creates
`jantrik_admission`; the migration stops with a clear message until the role exists), and add
`TURNSTILE_SECRET_KEY`, `TURNSTILE_SITE_KEY` and `WEB_PUBLIC_URL` to the settings file (the API
refuses to start in production without them, and refuses Cloudflare's test secrets). The site key
is built into the web image: rebuild `web` after changing it.

Migrations first, then the apps (deployment requirement 3: an old API still running after a
migration can fail on a changed function until it restarts).

```bash
cd /srv/jantrik
deploy/compose.sh run --rm backup                 # a backup first
git fetch && git checkout <new tag or commit>
deploy/compose.sh build                           # set IMAGE_TAG to the new version first, to keep the old images
deploy/compose.sh run --rm migrate                # migrations + templates
deploy/compose.sh up -d                           # restarts api, worker, receiver, web with the new images
deploy/compose.sh ps
```

- **Rollback:** migrations only go forward. If a release must be undone after its migrations ran,
  restore the backup you took (below) and start the previous version's images.
- **Redis is pinned to one exact version** (`redis:7.4.11-alpine`, the same in this compose file,
  the development `docker-compose.yml` and CI; a test checks they agree). A newer Redis comes
  with a release that changes the three tags together, after reading Redis's release notes; at
  the upgrade, `up -d` pulls the new tag and restarts Redis on the same volume (AOF: no data is
  lost; queued jobs wait a few seconds). Between releases, a patched rebuild of the same tag is
  taken with `deploy/compose.sh pull redis && deploy/compose.sh up -d redis`.
- No API address is baked into the web image: it calls `/api` on its own origin.
- `JANTRIK_BOOT_REFRESH=off` in the settings file switches the boot refresh off (docs/auth.md →
  Web client) without a rebuild: `deploy/compose.sh up -d web`.
- **A server set up before sprint 1's P0** (the platform origin, the receiver's Redis user and
  5 s limit):
  1. add `REDIS_INGEST_PASSWORD` (`openssl rand -hex 24`, not the same as `REDIS_PASSWORD`) to
     the settings file (`PLATFORM_ORIGINS` needs nothing: the compose file sets it from
     `PLATFORM_DOMAIN`);
  2. optionally, as the Postgres superuser (the receiver's pool already sends the same limit):
     `ALTER ROLE jantrik_ingest_app SET statement_timeout = '5s';`
  3. upgrade as above (`up -d` restarts Redis with the new user), then run the Redis check
     (§ 10a).
- **A server set up before sprint 1's P1-J** (the password login's own database login,
  `jantrik_login_app`). Its migration refuses to run until the role exists, and the role script
  that creates it is the **new** one, so the order matters:

  ```bash
  cd /srv/jantrik
  deploy/compose.sh run --rm backup                 # a backup first
  git fetch && git checkout <new tag or commit>     # the new create-roles.sh and compose file
  nano deploy/.env.prod                             # add DB_LOGIN_PASSWORD (openssl rand -hex 24,
                                                    # unlike every other password)
  deploy/compose.sh up -d postgres                  # Postgres gets the new password; data stays
  deploy/compose.sh exec -u postgres postgres sh /jantrik/postgres/create-roles.sh
                                                    # creates only what is missing
  deploy/compose.sh build
  deploy/compose.sh run --rm migrate
  deploy/compose.sh up -d
  ```

  - `DATABASE_LOGIN_URL` needs nothing: the compose file builds it from `DB_LOGIN_PASSWORD`.
  - **If `migrate` stopped with "create the role jantrik_login_app first"**, nothing was changed:
    create the role as above, mark the migration rolled back, and run it again:
    `deploy/compose.sh run --rm migrate node_modules/.bin/prisma migrate resolve --rolled-back 20261116000000_users_password_hash_hidden`,
    then `deploy/compose.sh run --rm migrate`. (On a development machine:
    `pnpm --filter @jantrik/db exec prisma migrate resolve --rolled-back 20261116000000_users_password_hash_hidden`,
    then `pnpm db:deploy`.) Every statement of that migration can run again, so the same
    recovery works after a failure half-way.
  - **Between `migrate` and `up -d`** the old API still running fails every whole-row read of
    `users` (the session refresh, `/auth/me`) and both logins (its lookup asks for a column the
    function no longer returns), until it restarts. Nothing is lost: a refresh that fails is
    retried by the browser, and nobody is signed out. Run the last two commands together.

- **The upgrade to sprint 1's P1-J8** (the signed request context) needs no new setting and no
  new role (after P1-J's). Its migration makes the database's own context key and revokes
  TEMPORARY on the database from PUBLIC (production's setup did already). **Stop the API and the
  worker before `migrate`:**

  ```bash
  cd /srv/jantrik
  deploy/compose.sh run --rm backup                 # a backup first
  git fetch && git checkout <new tag or commit>
  deploy/compose.sh build
  deploy/compose.sh stop api worker                 # nothing old may run against the new schema
  deploy/compose.sh run --rm migrate
  deploy/compose.sh up -d
  ```

  - **Why stop them first:** an old API or worker running after `migrate` sets settings the
    database no longer believes, so it reads no institute data. It is not harmless: it would
    cache empty roles and modules (5 minutes of 403s; this release reads a new cache generation,
    so the new API ignores those), mark today's dues as generated without generating them (also a
    new key now), skip institutes in the device jobs, and leave a student import queued until the
    daily sweep. With both stopped, requests fail only while they are down (the web app retries).
  - In production the new API refuses to start until the migration has run ("Could not read the
    request context key through DATABASE_LOGIN_URL … Run the database migrations").
  - Every statement of the migration can run again: after a failure half-way,
    `prisma migrate resolve --rolled-back 20261117000000_verified_request_context`, then
    `migrate` again (the key it made the first time is kept).
  - **Rotating the key:** [database.md](database.md) → The request context.

**Upgrading to the phase 2 module keys** (the admission CRM, library, transport and assets each
under their own key; `20261222064700_module_keys_on_for_existing`) needs no new setting. Its
migration turns the four on for every existing institute. **Stop the API and the worker before
`migrate`:**

```bash
cd /srv/jantrik
deploy/compose.sh run --rm backup                 # a backup first
git fetch && git checkout <new tag or commit>
deploy/compose.sh build
deploy/compose.sh stop api worker                 # the old release cannot read the new rows
deploy/compose.sh run --rm migrate
deploy/compose.sh up -d
```

- **Why stop them first:** the previous release's database client does not know the four new
  module names and fails on any row that has one ("Value … not found in enum"). Left running
  after `migrate`, the old API answers 500 on module-guarded pages each time an institute's
  5-minute modules cache runs out, and the old worker's jobs fail, until `up -d` replaces them.
  With both stopped, requests fail only while they are down (the web app retries).
- The new API reads a new access-cache generation (3), so no modules list cached before the
  migration is used.

**Upgrading to the self-serve module keys** (admission, notices, documents and online payments
under their own keys, self-serve step 2a;
`20261228053641_module_keys_self_serve_on_for_existing`) is the same: no new setting, the four on
for every existing institute, and **the API and the worker stopped before `migrate`** (the steps
above). The new API reads access-cache generation 4.

**Upgrading to module prices and the monthly minimum** (self-serve step 2b, SS-2b.9; four
migrations `20261228102014` to `20261228102400`) needs no new setting and no price: every list
price and the minimum start at ৳0. **Stop the API and the worker before `migrate`, and start
them only once every migration has run** (the steps above):

- **Why stop them first:** the previous release calls `platform_set_plan` and
  `platform_register_institute` with the four old price arguments, and
  `20261228102300_platform_module_prices` drops those signatures (setting a plan or creating an
  institute would fail). Its database client does not know the new invoice line kinds `MODULE`
  and `MINIMUM` either, so it fails on any invoice issued after the migration.
- **Why not start the new one half-way:** `20261228102300` makes the generator read only the new
  price rows (`tenant_module_prices`), and `20261228102400_module_prices_copy_existing` copies the
  existing institutes' prices into them. An invoice run between the two would find no price for
  any existing institute and skip it as free. `migrate` runs both in one go; after a failure,
  start nothing until `migrate` has finished again.
- An existing institute's next invoice comes to the same amount, now as `MODULE` lines (its old
  CORE, ATTENDANCE, FEES and EXAMS prices were copied); a price of ৳0 no longer gets a line of
  ৳0.

**Upgrading to packages** (self-serve step 2c, SS-2c.9; three migrations `20261228135519` to
`20261228135700`) needs no new setting and no package: the list starts empty and nothing is on
sale. **`migrate` does not need the API and the worker stopped for 2c on its own:**

- **Why not:** nothing of the previous release reads the new columns or the new enum values
  (`PACKAGE` pricing, the `PACKAGE` line kind), and no institute is on a package, nor has a
  PACKAGE line, until the new release's plan form sets one. The previous release's invoice runs
  keep working (`platform_generate_invoices` keeps PER_STUDENT and FLAT word for word).
- **What fails in the window:** setting a plan or creating an institute from the previous
  release between `migrate` and the restart, because `20261228135700_platform_packages` drops
  `platform_set_plan` and `platform_register_institute` with their old arguments. Do neither
  until the new release is up.
- **Deployed together with 2b** (one release with both steps), 2b's rule above applies: stop the
  API and the worker before `migrate`, start them once every migration has run.

**Upgrading to the kiosk logins (phase 2 item 9c)** needs no new setting. Its migration makes the
signed request context name its kind (a person, a job or a kiosk login: `v2:…`) and refuses the
older `v1:…` one, so an API or worker of the previous release fails every transaction after
`migrate` until it is replaced. **Stop the API and the worker before `migrate`:**

```bash
cd /srv/jantrik
deploy/compose.sh run --rm backup                 # a backup first
git fetch && git checkout <new tag or commit>
deploy/compose.sh build
deploy/compose.sh stop api worker                 # the old release signs the old context
deploy/compose.sh run --rm migrate
deploy/compose.sh up -d
```

With both stopped, requests fail only while they are down (the web app retries). The restore
check (`deploy/backup/restore-check.sh`) signs the new kind too.

- **No way back without the backup:** once `migrate` has run, the previous release cannot run
  against the database (it refuses that release's `v1:…` contexts), so going back means
  restoring the backup taken first ([12. Backups](#12-backups)), not checking out the old tag.
- **The new API does not refuse to start before `migrate`:** it has no start-up check for this.
  Started first, it fails every institute transaction ("invalid request context") until the
  migration has run, so keep the order above.
- Every statement of its three migrations can run again: after a failure half-way,
  `prisma migrate resolve --rolled-back 20261223120000_kiosk_context_kind` (or
  `20261223210000_kiosk_context_reads` or `20261224090000_kiosk_login_idle`, whichever
  stopped), then `migrate` again.

## 12. Backups

`deploy/compose.sh run --rm backup` runs [`deploy/backup/backup.sh`](../deploy/backup/backup.sh):
a `pg_dump` (custom format) of the database to `BACKUP_HOST_DIR` (default
`/srv/jantrik-backups`) as `jantrik-<UTC time>.dump`, checked and with a `.sha256` file; then it
deletes backups older than `BACKUP_KEEP_DAYS` (default 14) and writes `LAST_SUCCESS`. The files
are private (mode 600) and belong to `BACKUP_UID:BACKUP_GID`, the deploy user, so its own cron
jobs can copy them away.

**Images are in the database** ([files.md](files.md)): every student photo, logo, signature and
seal is in the dump. Expect about 100 MB more per 2 000 photos (photos are at most 200 KB, usually
about half that; JPEGs do not compress further). Size the backup folder and the off-site copy for
it, and watch the dump's size (Monitoring). If it grows past what the backup window allows, the
files move to a bucket (decision S7) without changing the app.

Create the folder once, outside the git checkout (a `git clean` there would delete it), owned by
the deploy user, and put that user's ids in the settings file:

```bash
sudo mkdir -p /srv/jantrik-backups && sudo chown "$(id -u):$(id -g)" /srv/jantrik-backups
chmod 700 /srv/jantrik-backups
id -u; id -g          # BACKUP_UID and BACKUP_GID in deploy/.env.prod
```

Every night, from the deploy user's crontab (`crontab -e`):

```cron
15 2 * * * cd /srv/jantrik && deploy/compose.sh run --rm -T backup >> /var/log/jantrik-backup.log 2>&1
```

(Create the log file once: `sudo touch /var/log/jantrik-backup.log && sudo chown $USER
/var/log/jantrik-backup.log`.)

- **The superuser takes the backup.** `jantrik_owner` cannot: forced row-level security applies
  to it, and `pg_dump` stops rather than dump part of a table. Never use `--enable-row-security`
  (it would silently leave rows out).
- **Copy backups off the server.** A disk failure takes the backups with it. `BACKUP_UPLOAD_CMD`
  is a placeholder hook: run on a machine with your storage tool, `backup.sh` runs it with the
  file as `$1`, e.g. `rclone copy "$1" offsite:jantrik-backups/`. The `backup` container has no
  such tool, so on this setup copy from the host after the cron job instead (e.g. a second cron
  line `rclone copy /srv/jantrik-backups offsite:jantrik-backups`, as the same user). Pick the
  storage (the owner's decision).
- **The export volume's size.** An institute keeps one ready export at a time, for 7 days, and
  an export does not start, and stops, with less than 1 GiB free on the volume (`DISK_FULL`;
  checked again about every 64 MiB written). The named
  volume lives on the server's disk by default, so a large export takes the database's room: on
  a server with many institutes put `/var/lib/docker/volumes/jantrik-prod_exports` on a disk or
  partition of its own (or a filesystem with a quota), sized for the largest institutes' exports
  together (about their photos plus their data, [exit.md](exit.md) → Size). Watch it with
  `df -h` (Monitoring) and the worker's daily `Export sweep:` line.
- **The export volume** (`exports`, mounted at `/var/lib/jantrik/exports` in the API and the
  worker) is **not backed up, on purpose**: it holds the institutes' full exports, which are
  copies of the database, encrypted, and deleted after 7 days ([exit.md](exit.md)). The backup
  service never mounts it. Losing it loses only exports not yet downloaded (the owners start new
  ones).
- **Not in a backup:** the roles (they belong to the cluster: `create-roles.sh` makes them first
  on a new server), the settings file (keep it in the password manager), and Redis. Redis keeps
  the revoked-session markers, the roles-cache versions, rate-limit counters, OTP codes, platform
  login challenges, held SMS and the job queues; its AOF file on the `redis-data` volume survives
  restarts. **Losing Redis** (a deleted volume, a new server) lets a revoked access token work
  again until it expires (up to 15 minutes) and drops queued jobs, held SMS and pending codes;
  the roles cache simply starts empty. **Bringing back an older copy** of Redis's data (e.g. an
  old volume) is worse: its older roles-cache versions can serve someone's old roles until the
  entry is rebuilt. Do not restore Redis from a copy; start it empty. After a move to a new
  server, ask admins to sign out everywhere if a recent revocation mattered.

## 13. Restore

[`deploy/backup/restore.sh`](../deploy/backup/restore.sh) restores into a named database only, as
the superuser, and refuses: missing roles, a database that is not empty (unless
`--drop-existing=<name>` repeats its name and nothing is connected to it), `postgres` and the
templates, a file that fails its checksum, a file it cannot read. It warns when the file has no
`.sha256` next to it.

**On a new server** (the old one is gone): steps 1–5 with the same settings file, then

```bash
deploy/compose.sh up -d postgres redis            # the roles and an empty database
# copy the backup file and its .sha256 into BACKUP_HOST_DIR *as the deploy user* (the backup
# service runs as BACKUP_UID and cannot read a root-owned private copy), then:
deploy/compose.sh run --rm --entrypoint sh backup /jantrik/backup/restore.sh /backups/<file>.dump jantrik
deploy/compose.sh run --rm migrate                # brings the restored database up to this version
deploy/compose.sh up -d
```

**On the same server, replacing the live database:**

```bash
deploy/compose.sh stop api worker receiver
deploy/compose.sh run --rm --entrypoint sh backup /jantrik/backup/restore.sh \
  --drop-existing=jantrik /backups/<file>.dump jantrik
deploy/compose.sh run --rm migrate
deploy/compose.sh up -d
```

To look at old data without touching the live database, restore into a new name
(`... restore.sh /backups/<file>.dump jantrik_old`), then drop it when done.

Ownership survives a restore: tables stay owned by `jantrik_owner`, the definer functions by
`jantrik_auth`, `jantrik_search`, `jantrik_platform` and `jantrik_ingest`, and forced row-level
security, policies and grants come back as they were (the restore drill checks all of it).

## 14. Restore drill

Once a month, and after any change to the backup set-up:

```bash
deploy/compose.sh run --rm -T --entrypoint sh backup /jantrik/backup/restore-check.sh jantrik
```

[`restore-check.sh`](../deploy/backup/restore-check.sh) takes a fresh backup, restores it into a
scratch database it names itself (never `jantrik`, `jantrik_test` or `jantrik_e2e`), and compares
it with the live database: migrations, row counts per table, owners and grants of every table and
function, policies, constraints, triggers, extensions; forced row-level security on every table
with a `tenant_id`; and that `jantrik_app` and `jantrik_owner` see no student without a tenant
context. It drops the scratch database at the end, also on failure. It needs free disk space for
one more copy of the database. CI runs the same check on every pull request (job "Production
roles, backup and restore", on a fresh cluster set up by `create-roles.sh` with fresh random
passwords and demo data).

## 15. Monitoring

- **Health:** `https://app.<your-domain>/api/health` (200 with `"db":"up"`, 503 when the database is
  down) and `https://app.<your-domain>/login` (200). Point an external uptime checker at both,
  a TCP check at `device.<your-domain>:4080`, and an HTTPS check that
  `https://device.<your-domain>/hik/x` answers 404 (the receiver, behind Caddy).
  `deploy/compose.sh ps` shows Docker's own health checks; Docker restarts a service that exits.
- **The exports' sweep** logs `Export sweep: <n> institutes, <n> files deleted, <n> failures`
  once a day (00:40 Asia/Dhaka) in the worker's log: alert when it is missing for two days or
  reports failures (files left on the export volume), and on `Export … failed: DISK_FULL` or
  `DISK_ERROR` ([exit.md](exit.md) → Monitoring).
- **The log retention** logs `Log retention: <n> institutes, <n> SMS texts removed, <n> SMS
deleted, <n> audit entries deleted, <n> failures` once a day (01:00 Asia/Dhaka) in the worker's
  log: alert when it is missing for two days or reports failures (an institute whose old SMS or
  audit rows were not removed: the lines before it name the institute), ([exit.md](exit.md) →
  Retention).
- **The recycle bin's purge** (the same job) logs `Recycle bin purge: <n> institutes, <n> items
purged, <n> files deleted, <n> read-only skipped, <n> failures` right after it: alert when it
  is missing or reports failures (the lines before it name the institute: an item left past its
  30 days, or a purge that failed) ([recycle-bin.md](recycle-bin.md)).
- **The worker** has no HTTP: watch `deploy/compose.sh logs --tail 100 worker` for errors, and
  queue growth in Redis (`deploy/compose.sh exec redis redis-cli --scan --pattern 'jantrik:*:wait'`
  then `LLEN` of each).
- **Logs:** `deploy/compose.sh logs -f api` (or `worker`, `receiver`, `caddy`). Each service keeps
  at most 5 × 10 MB.
- **Disk:** `df -h /` and `docker system df`; old images pile up after upgrades
  (`docker image prune` removes unused ones). Database size:
  `deploy/compose.sh exec postgres psql -U postgres -c "SELECT pg_size_pretty(pg_database_size('jantrik'))"`.
- **Redis memory:** `deploy/compose.sh exec redis redis-cli info memory` (`used_memory_human`
  against `maxmemory_human`). It never evicts a key: at `REDIS_MAXMEMORY` writes fail with an
  OOM error (logins, jobs and rate limits stop working) instead of silently losing sessions or
  jobs. Raise it, and the server's memory, before it gets close.
- **Backups:** alert when `LAST_SUCCESS` in the backup folder is older than a day, e.g. in cron:
  `0 9 * * * find /srv/jantrik-backups/LAST_SUCCESS -mmin -1500 | grep -q . || <send an alert>`.
- **Certificates:** Caddy renews them; `deploy/compose.sh logs caddy | grep -i error` if a site
  shows a certificate warning.

## A managed Postgres

To use a provider's Postgres 16 instead of the `postgres` service:

1. Run the roles script against it from any machine with `psql` 15 or newer, as the provider's
   admin user (it needs CREATEROLE and CREATEDB; it gives itself SET-only membership of the owner
   role to create the database):

   Put the passwords in a private file rather than on the command line (where they would land in
   the shell history and the process list):

   ```bash
   install -m 600 /dev/null roles.env
   nano roles.env      # PGHOST=..., PGPORT=5432, PGUSER=<admin>, PGPASSWORD=..., PGSSLMODE=require,
                       # DB_OWNER_PASSWORD=..., DB_APP_PASSWORD=..., DB_PLATFORM_PASSWORD=..., DB_INGEST_PASSWORD=...,
                       # DB_LOGIN_PASSWORD=...
   (set -a && . ./roles.env && sh deploy/postgres/create-roles.sh)
   shred -u roles.env
   ```

2. Create `deploy/docker-compose.override.yml` on the server (git-ignored; `deploy/compose.sh`
   adds it). In it, give `migrate`, `api`, `worker` and `receiver` their `DATABASE_*_URL` with
   the provider's host and `?sslmode=require`, and replace each one's `depends_on` with a list
   without `postgres` (compose's `!override` tag). Then start the services by name, leaving out
   `postgres` and `backup`.
3. Backups: the provider's own (point-in-time recovery) are the main ones. `backup.sh` needs a
   login that bypasses row-level security; managed admins often cannot, so check before relying
   on it.
4. Connect directly, or through a pooler that passes the start-up `options` through: every
   connection sends `-c default_transaction_isolation=read\ committed` (MD-31,
   [database.md](database.md) → Querying → The isolation level). PgBouncer refuses it unless told
   to ignore it, and `ignore_startup_parameters = options` drops it. The API, the worker and the
   receiver read the connection's `default_transaction_isolation` and its source at start-up and
   refuse to start unless it is READ COMMITTED from that option ("DATABASE_URL: the connections do
   not start at READ COMMITTED"), even when the server's own default is READ COMMITTED:
   statements outside a transaction, such as the receiver's, run at it, and a later database or
   role setting would change it unseen.

## Checklist

- [ ] DNS for `app.`, `platform.`, `device.` points at the server (A records only; no `api.`).
- [ ] Firewall: only 22, 80, 443 (TCP and UDP) and 4080 open; Postgres and Redis not published.
- [ ] `deploy/.env.prod` filled with generated values, `chmod 600`, a copy in the password manager.
- [ ] `deploy/compose.sh ps`: everything healthy; `migrate` exited 0.
- [ ] `https://app.<domain>/api/health` is ok, `https://app.<domain>/api/platform/auth/me` is 404; the app and the platform log-in pages load over HTTPS.
- [ ] `https://app.<domain>/platform` redirects to `platform.`.
- [ ] The receiver's Redis user passes its check (§ 10a).
- [ ] The first platform admin enrolled their authenticator and stored the backup codes.
- [ ] A device (or `pnpm device:sim` from a laptop: [devices.md](devices.md)) reaches
      `device.<domain>:4080`.
- [ ] `https://device.<domain>/` is Caddy's 404 with a valid certificate, and
      `https://device.<domain>/hik/x` the receiver's `Not Found` (§ 9).
- [ ] `/srv/jantrik-backups` exists, owned by the deploy user; the backup cron job ran; a backup
      is copied off the server; the restore drill passed.
- [ ] An uptime check watches the API, the app, port 4080 and the device host's HTTPS; someone
      gets its alerts.

## What needs the owner

- **A provider and a server** (size above), the domain and its DNS.
- **Real secrets and passwords** (generated on the server, never in the repo).
- **An SMS gateway (a go-live blocker).** Until one is built, `SMS_PROVIDER=none` and every SMS
  fails. **No institute user can sign in**: guardians sign in with an OTP, and staff need one SMS
  code too, to sign in the first time and to set a password (sprint 1 P1). After that, a staff
  member's password works without SMS; a forgotten password needs a code again. Only platform
  admins can sign in without SMS. A gateway must exist before the first institute goes live.
- **Off-site backup storage** and **an uptime monitor** of your choice.
- **Done in sprint 1, P0:** the `Origin` check in `PlatformAuthGuard` (Caddy's rule stays as a
  second layer), the receiver's own Redis user, the start-up check that refuses a database login
  that is a superuser or bypasses RLS (since 2026-11-16 also REPLICATION and CREATEROLE), and the
  receiver's 5 s query limit.
- **Recorded, not built** (decisions-pending.md → Deployment readiness):
  - CI does not cover the compose Postgres's first start (initdb), the non-superuser branch of
    `create-roles.sh` or the image builds (all checked by hand for this release);
  - IPv6 end to end (an IPv6 compose network, then AAAA records for `app.` and `platform.`).
- **Later:** images built by CI and pushed to a registry (instead of building on the server), and
  a smaller `migrate` image (the Prisma CLI is a devDependency, so it carries the dev tools).
