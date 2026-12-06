# A staging server on AWS Lightsail (a plan for the owner and the CTO)

**Status: plan only (6 Dec 2026), nothing built or set up.** The owner asked for a step-by-step
plan for a staging server on AWS Lightsail (4 GB RAM, Mumbai or Singapore, on the owner's existing
AWS account), with the API on the app's own origin (auth plan C), off-site backups, a restore
drill, basic monitoring and the monthly cost. The owner and the CTO do the setup.

This plan does not repeat [deploy.md](../deploy.md) (the production runbook). It says what is
different on Lightsail and on staging, and in which order to do things. Read deploy.md alongside
it: its sections are cited as "deploy.md § n".

Prices were read from AWS's own pages on 6 Dec 2026 (sources at the end). Prices are in US dollars
before tax. Check them again in the console before you create anything.

## What staging is, and its three rules

Staging runs the **same images, compose file, Caddy and production checks as production**
(`NODE_ENV=production`), so a release that works there works in production. It differs in three
ways only:

1. **No real data, ever.** It holds only the demo institutes (Step 9). Never copy a production
   backup to staging.
2. **Nothing real leaves it.** No SMS gateway (`SMS_PROVIDER=none`). Online payments use the
   SSLCommerz sandbox only (live mode does not exist yet: payments.md).
3. **It sits behind a gate.** The demo staff password is public (it is in the repository), so
   anyone could sign in as a demo owner. A shared password in Caddy, typed once per browser (then
   a cookie), covers the whole site, apart from the paths outside services must reach (Step 7).

## Decisions to make before starting

| #    | Decision                                     | Recommended                                                                                                                                       | Alternative                                                                         |
| ---- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| SG-1 | Region                                       | **Singapore** (`ap-southeast-1`): same price as Mumbai, twice the data transfer, and Bangladesh's international links mostly go through Singapore | Mumbai (`ap-south-1`) if the latency test in Step 2 shows it clearly faster         |
| SG-2 | Plan C (the API under `app.<domain>/api`)    | **Build it first** in a Tier C PR (Step 0), then deploy staging from it. Staging is where plan C gets proven                                      | Start staging on today's `api.` host, and switch later (a second DNS and env round) |
| SG-3 | SSLCommerz's return and notification address | **Under the app's origin** (`https://app.<domain>/api`). One origin, no `api.` host at all                                                        | Keep an `api.` host only for SSLCommerz and the health check                        |
| SG-4 | The gate                                     | **Caddy basic auth** (one shared user name and password for testers), typed once per browser at `/__gate/`, then a gate cookie (Step 7; PCB-19)   | An address allow-list in the Lightsail firewall (breaks on mobile data)             |
| SG-5 | Off-site backups                             | **An S3 bucket in the other region, with a key that can only add files**, encrypted with `age` before upload                                      | A Lightsail bucket ($1 a month; its key can also delete)                            |
| SG-6 | Names                                        | `app.staging.<domain>`, `platform.staging.<domain>`, `device.staging.<domain>`                                                                    | A separate domain for staging                                                       |

**What staging cannot test until the SMS gateway exists** (deploy.md → What needs the owner):
guardian sign-in (OTP only), a staff member's first sign-in or password reset, the public admission
form's phone code, and every SMS. Demo staff sign in with the demo password (Step 10). The gateway
is the go-live blocker anyway. When it is built, staging should send only to a list of testers'
numbers: a later decision.

## Step 0. Plan C in the code (a Tier C PR, before the server)

Plan C puts the API on the web app's own origin, under `/api`, on `app.` and on `platform.`: no
`api.` host, no CORS, no preflight. The approved plan is
[plan-c-same-origin.md](plan-c-same-origin.md) (owner, 7 Dec 2026), built in one Tier C PR: the
web calls `/api`, the cookies are on `/api/auth` and `/api/platform`, the platform's rule checks
its own host, `API_PUBLIC_URL` is `https://<app>/api`, CORS is gone, and the Caddyfile has two
sites. What changes on a server: [deploy.md](../deploy.md) § 2, § 5, § 10 and § 11 (the upgrade
note). No new `.env` line; `API_DOMAIN` goes.

Steps 1–8 below do not depend on this PR, so the server can be prepared while it is reviewed.

## Step 1. Size: the 4 GB bundle

**Lightsail "Medium", Linux/Unix, with public IPv4: $24.00 a month.** It has 2 vCPUs, 4 GB RAM,
an 80 GB SSD and 4 TB of outbound transfer a month. Mumbai bundles include half the transfer
(2 TB). Inbound transfer is free.

Where the 4 GB goes (estimates; measure with `docker stats` after the first start):

| Service             | About                        | Note                                           |
| ------------------- | ---------------------------- | ---------------------------------------------- |
| `postgres`          | 300–600 MB                   | the demo data is small                         |
| `redis`             | up to 512 MB                 | `REDIS_MAXMEMORY=512mb`; it never evicts       |
| `api`, `worker`     | 200–350 MB each              | the same image                                 |
| `receiver`          | about 100 MB                 |                                                |
| `web`               | 150–250 MB                   | the Next.js standalone server                  |
| `caddy`             | about 30 MB                  |                                                |
| Ubuntu, Docker      | about 400 MB                 |                                                |
| **Building images** | **1.5–2.5 GB for a few min** | the Next.js build: hence 2 GB of swap (Step 4) |

- **The CPU is burstable.** Lightsail instances run at a baseline and burst above it on saved
  credit. Building the images on the server (5–10 minutes) uses that credit, and staging's normal
  use is light. The Lightsail metrics page shows the remaining burst capacity: watch it after a
  build (Step 14).
- **Grow when** memory is short or the burst capacity keeps running out. The 8 GB bundle is $44.00
  a month (2 vCPUs, 160 GB). The change is made by restoring a snapshot onto the larger bundle.
- **The 2 GB bundle ($12) is too small** for the build plus the services.

## Step 2. The AWS account, the people and the region

**Who has what** (the people's roles; the database's roles are in Step 6):

| Who              | Has                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| The owner        | The AWS root user (MFA on, not used day to day), billing, the budget alert (below), the copy of the settings file and keys |
| The CTO          | An IAM user (or IAM Identity Center user) with MFA and Lightsail and S3 access; their own SSH key on the server            |
| Each other admin | Their own SSH key, added and removed one by one (never a shared key)                                                       |
| Platform admins  | Made with the CLI (deploy.md § 8); each enrols their authenticator                                                         |
| Testers          | The gate's shared password (Step 7) and the demo accounts ([demo-accounts.md](../demo-accounts.md))                        |

1. **Root user:** turn on MFA if it is not on yet, and don't use root for daily work.
2. **An IAM user for the CTO:** a policy that allows `lightsail:*`, plus rights to set up the
   backup bucket and its two users (Step 12). Turn on MFA.
3. **A budget alert:** Billing → Budgets → a monthly cost budget of **$40**, with emails at 80 %
   and 100 % to the owner and the CTO. One budget costs nothing.
4. **The region (SG-1).** From a Dhaka broadband line and a mobile connection, compare the two:

   ```bash
   for r in ap-southeast-1 ap-south-1; do
     echo "$r: $(curl -so /dev/null -w '%{time_connect}' https://lightsail.$r.amazonaws.com)"
   done
   ```

   Pick Singapore unless Mumbai is clearly faster. Neither choice settles where real data will
   live. That is a legal question ([legal/README.md](../legal/README.md), questions 2 and 6). Staging
   holds only demo data.

## Step 3. Create the instance

In the Lightsail console, in the chosen region:

1. **Create instance** → Linux/Unix → **OS only → Ubuntu 24.04 LTS**.
2. **SSH key:** upload the CTO's public key (not the region's default key).
3. **Network type:** dual-stack is fine, but no AAAA record will point at it (deploy.md § 2).
   Choose the **Medium (4 GB) bundle with public IPv4**, not the IPv6-only one: phones in
   Bangladesh mostly reach servers over IPv4.
4. **Name:** `jantrik-staging`. Create it.
5. **Networking → Attach a static IP** (`jantrik-staging-ip`). The DNS records point at this
   address. It is included while it is attached to the instance. Release it if you delete the
   instance.
6. **Snapshots → Automatic snapshots: on**, at **21:00 UTC** (03:00 in Dhaka, after the nightly
   backup and its upload). Lightsail keeps the last seven. These are a quick way back from a broken
   server. **They are not the off-site backup:** they stay in the same region and the same
   account.
7. **Networking → IPv4 firewall:** remove everything but these:

   | Port | Protocol | From                                                                  |
   | ---- | -------- | --------------------------------------------------------------------- |
   | 22   | TCP      | the CTO's and admins' addresses if they are fixed, otherwise anywhere |
   | 80   | TCP      | anywhere (Let's Encrypt, then redirected to HTTPS)                    |
   | 443  | TCP      | anywhere                                                              |
   | 443  | UDP      | anywhere (HTTP/3)                                                     |
   | 4080 | TCP      | **only while testing a device**, from that device's network's address |

   **IPv6 firewall:** the same, without 4080 (devices are IPv4 only, deploy.md § 2).

Lightsail's firewall comes first and `ufw` (Step 4) is the second layer. Keep both. Docker
publishes past `ufw`, so the compose file publishes only 80, 443 and 4080 (deploy.md § 3).

## Step 4. Prepare the server

As `ubuntu` (Lightsail's default user, uid 1000; it is the deploy user here):

```bash
sudo apt update && sudo apt full-upgrade -y        # security updates; unattended-upgrades is on by default
sudo reboot                                         # if a new kernel came
# 2 GB of swap for the image builds
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
# ufw, as deploy.md § 3 (allow OpenSSH, 80, 443 TCP and UDP; 4080 only while testing a device)
```

Then deploy.md § 4: Docker Engine and its compose plugin, `usermod -aG docker ubuntu`, and the
code in `/srv/jantrik` at the commit you deploy (the plan C branch, or `main` once it is merged).
The repository is public, so the clone needs no key. Leave the server's time zone at UTC: the app
shows Asia/Dhaka itself, and every cron time below is in UTC (Dhaka is UTC+6).

## Step 5. DNS

At the domain's current DNS provider (moving the domain's name servers to Lightsail's free DNS
is possible but not needed), add **A records only**, TTL 300, pointing at the static IP:

| Name                        | For                                                  |
| --------------------------- | ---------------------------------------------------- |
| `app.staging.<domain>`      | the institute app, and the API at `/api` (plan C)    |
| `platform.staging.<domain>` | Jantrik's own admins, and their API at `/api`        |
| `device.staging.<domain>`   | only if a real device will be tested (or use the IP) |

No `api.` record with SG-3 as recommended. Add one only if you take SG-3's alternative.

## Step 6. The settings file, the database roles and Redis users

`cp deploy/.env.prod.example deploy/.env.prod && chmod 600 deploy/.env.prod`, then fill it in as
deploy.md § 5 says, with these staging values. **Generate every secret and password on this
server. Never reuse one between staging and production, in either direction.**

| Line(s)                                                                                                                        | Staging value                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `APP_DOMAIN`, `PLATFORM_DOMAIN`                                                                                                | `app.staging.<domain>`, `platform.staging.<domain>`                                                                 |
| `DEVICE_HOST`                                                                                                                  | `device.staging.<domain>`, or the static IP                                                                         |
| `ACME_EMAIL`                                                                                                                   | a mailbox the CTO reads (Let's Encrypt's warnings)                                                                  |
| `POSTGRES_PASSWORD`, `DB_OWNER_PASSWORD`, `DB_APP_PASSWORD`, `DB_PLATFORM_PASSWORD`, `DB_INGEST_PASSWORD`, `DB_LOGIN_PASSWORD` | `openssl rand -hex 24` each, all different                                                                          |
| `POSTGRES_DB_NAME`                                                                                                             | `jantrik`                                                                                                           |
| `REDIS_PASSWORD`, `REDIS_INGEST_PASSWORD`                                                                                      | `openssl rand -hex 24` each, different                                                                              |
| `REDIS_MAXMEMORY`                                                                                                              | `512mb`                                                                                                             |
| `JWT_ACCESS_SECRET`, `OTP_PEPPER`, `PLATFORM_TOTP_KEY`, `PAYMENT_CREDENTIALS_KEY`, `DOCUMENT_CODE_KEY`, `EXPORT_FILES_KEY`     | `openssl rand -base64 48 \| tr -d '\n'` each, all different                                                         |
| `TURNSTILE_SECRET_KEY`, `TURNSTILE_SITE_KEY`                                                                                   | a **separate Cloudflare Turnstile widget** for the two staging names (free); the API refuses Cloudflare's test keys |
| `WEB_PUBLIC_URL`                                                                                                               | `https://app.staging.<domain>` (printed in staging papers' QR codes)                                                |
| `SMS_PROVIDER`                                                                                                                 | `none` (rule 2)                                                                                                     |
| `TRUST_PROXY`                                                                                                                  | `1` (Caddy)                                                                                                         |
| `QUEUE_PREFIX`, `FILE_STORAGE_PER_TENANT_MB`, `INGEST_*`, `API_HOST_PORT`, `WEB_HOST_PORT`                                     | the example's defaults                                                                                              |
| `JANTRIK_BOOT_REFRESH`                                                                                                         | `on`                                                                                                                |
| `IMAGE_TAG`                                                                                                                    | the commit's short hash (`git rev-parse --short HEAD`), so the previous images stay for a rollback                  |
| `BACKUP_HOST_DIR`, `BACKUP_UID`, `BACKUP_GID`, `BACKUP_KEEP_DAYS`                                                              | `/srv/jantrik-backups`, `1000`, `1000`, `14`                                                                        |

Keep a copy of the filled file in the password manager, in an entry of its own marked
**staging**.

**The database roles need nothing by hand.** Postgres's first start runs `create-roles.sh` with
the passwords above (deploy.md § 7). It makes these roles:

- `jantrik_owner`: the migrations; it owns the schema.
- `jantrik_app`: the API and the worker.
- `jantrik_platform_app`: the platform module.
- `jantrik_login_app`: the password lookup only.
- `jantrik_ingest_app`: the device receiver.
- The function owners, which cannot log in: `jantrik_auth`, `jantrik_search`, `jantrik_platform`,
  `jantrik_ingest`, `jantrik_admission`, `jantrik_payments` and `jantrik_verify`.

Redis gets two users: the default one for the API and the worker, and `jantrik_ingest` for the
receiver (deploy.md § 10a). The services check their own logins at start-up and refuse a
superuser or a login that bypasses RLS (deploy.md § 6).

## Step 7. The gate (SG-4)

The gate lives only on the staging server, in three files that are not in the repository: the
gate itself, the staging Caddyfile built from `deploy/Caddyfile`, and a compose override.
Production never has it.

**How it works.** A tester opens `/__gate/` once per browser and host (any other page sends them
there), types the shared user name and password, and gets a cookie, `jantrik_gate`, for 30 days.
Without that cookie every request goes to `/__gate/`, except the paths outside services must
reach.

**Why a cookie, not a password prompt on every request** (decided alone in the plan C build, 7 Dec
2026, for the owner to confirm: decisions-pending.md → PCB-19). The app's own API calls carry
`Authorization: Bearer …`, and a browser never adds its saved Basic credentials to a request that
already has an `Authorization` header: behind a Basic-auth gate every signed-in call would get
Caddy's 401, and the app would sign the user out. A cookie rides on every same-origin request,
whatever its `Authorization` header. Letting any `Bearer` through instead would be no gate at all:
anyone could reach `/api/auth/login` with the public demo password by sending a made-up token.

**The cookie:** a random value only Caddy knows; `HttpOnly` and `Secure`; host-only (no
`Domain`), so `app.staging.` and `platform.staging.` each have their own and a tester passes the
gate once on each; `SameSite=Lax`, not `Strict`. A link to staging opened from a chat or an email,
and SSLCommerz sending the payer back, are navigations from another site, which carry no `Strict`
cookie: the gate would send the tester to `/__gate/`, which sets the cookie and sends them back,
again without it, round and round. A `Lax` cookie rides on such top-level navigations and on
nothing else from other sites. The gate keeps strangers out; it is not a CSRF defence, and the
app's own session cookies stay `Strict`.

1. **The password, its hash and the cookie's value.** The password: `openssl rand -base64 18`
   (24 random characters), straight into the password manager, never a word or a phrase: nothing
   limits guesses at `/__gate/` (Caddy's basic auth has no rate limit; each guess costs one
   bcrypt check). Its hash: `docker run --rm -it caddy:2-alpine caddy hash-password` (it asks for
   the password at a prompt, so it never lands in the shell history). The cookie's value:
   `openssl rand -hex 32` (hex: it goes into a pattern below).
2. **The gate's file**, root's only, outside the checkout (so `git` never sees it and a
   `git clean` never deletes it):

   ```bash
   sudo install -d -o root -g root -m 700 /srv/jantrik-staging
   sudo install -o root -g root -m 600 /dev/null /srv/jantrik-staging/gate.caddy
   sudo install -o root -g root -m 600 /dev/null /srv/jantrik-staging/Caddyfile
   sudoedit /srv/jantrik-staging/gate.caddy    # this snippet, with the hash and the cookie's value
   ```

   ```caddy
   # The staging gate (docs/plans/staging-deploy.md, Step 7), imported by the staging Caddyfile.
   # Never in production.
   (gate) {
   	header X-Robots-Tag "noindex, nofollow"
   	# The gate's own folder: the testers' password, then the gate's cookie for 30 days. A folder of
   	# its own, so a browser sends the saved password only there, never with the app's requests.
   	# `route` keeps this order (in a plain `handle`, Caddy would run `redir` first).
   	handle /__gate/* {
   		route {
   			basic_auth {
   				tester <the hash>
   			}
   			header Set-Cookie "jantrik_gate=<the cookie's value>; Path=/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax"
   			redir * / 302
   		}
   	}
   	# Without the cookie, everything but the exceptions goes to the gate.
   	@shut {
   		not path /__gate/* /api/health /api/public/payments/* /api/public/verify/* /api/public/admission/*
   		not header_regexp Cookie `(^|;\s*)jantrik_gate=<the cookie's value>(;|$)`
   	}
   	redir @shut /__gate/ 302
   }
   ```

   The exceptions: the health check (Step 14's uptime monitor), SSLCommerz's sandbox
   notifications and returns (its servers have no cookie), and the API of the public
   verification and the public admission form, which call with no credentials
   (`credentials: 'omit'` leaves out every cookie, the gate's too). Both are public by design,
   with limits of their own; their pages (`/v/*`, `/apply/*`) still need the gate's cookie, as
   everything else does. The gate lives in a folder, `/__gate/`, because a browser keeps the
   password it was asked for and sends it again with every later request under the same folder:
   under `/`, that would be every request of the app's that has no `Authorization` of its own.

3. **The staging Caddyfile is built from `deploy/Caddyfile`, never edited by hand**: the same
   file, plus `import /etc/caddy/gate.caddy` before `(common)` and `import gate` after each
   site's `import common`. So it can never fall behind production's routing, as long as it is
   built again after every change (Step 11). Paste the function into the shell, then build and
   check:

   ```bash
   cd /srv/jantrik
   staging_caddyfile() {
     sed -e '/^(common) {$/i import /etc/caddy/gate.caddy' \
         -e 's/^\timport common$/&\n\timport gate/' deploy/Caddyfile
   }
   staging_caddyfile | sudo tee /srv/jantrik-staging/Caddyfile >/dev/null
   sudo grep -cx '[[:space:]]*import gate' /srv/jantrik-staging/Caddyfile   # 2: one per site
   docker run --rm \
     -v /srv/jantrik-staging/Caddyfile:/etc/caddy/Caddyfile:ro \
     -v /srv/jantrik-staging/gate.caddy:/etc/caddy/gate.caddy:ro \
     -e APP_DOMAIN=app.staging.<domain> -e PLATFORM_DOMAIN=platform.staging.<domain> \
     -e ACME_EMAIL=<email> caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile
   ```

   If the count is not 2, `deploy/Caddyfile` changed shape (a renamed `(common)`): fix the
   function, not the output.

4. **Mount both files** in place of the real Caddyfile with `deploy/docker-compose.override.yml`
   (git-ignored; `compose.sh` adds it when it exists). `!override` replaces caddy's whole volume
   list, so the other two lines are repeated from `docker-compose.prod.yml` (check them again
   after an upgrade):

   ```yaml
   services:
     caddy:
       volumes: !override
         - /srv/jantrik-staging/Caddyfile:/etc/caddy/Caddyfile:ro
         - /srv/jantrik-staging/gate.caddy:/etc/caddy/gate.caddy:ro
         - caddy-data:/data
         - caddy-config:/config
   ```

   After a change to either file: `deploy/compose.sh up -d --force-recreate caddy`.

5. Give testers the user name and password through the password manager, not by chat. To shut
   everyone out again (a tester leaves): a new cookie value in `gate.caddy` (both places) and a
   new password.

6. **Check it** (each line says what it must show):

   ```bash
   S=https://app.staging.<domain>
   curl -sI $S/dashboard | grep -iE '^(HTTP|location)'       # 302, location: /__gate/
   curl -sI -H 'Authorization: Bearer x' $S/api/me/context | grep -iE '^(HTTP|location)'
                                                             # 302 to /__gate/: a made-up token does not pass
   curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Authorization: Bearer x' \
     -H 'Content-Type: application/json' -d '{}' $S/api/auth/login   # 302: no way to the login
   curl -s $S/api/health                                     # {"status":"ok",...}: an exception
   curl -sI $S/__gate/ | head -1                             # 401
   curl -sI -u tester $S/__gate/ | grep -iE '^(HTTP|location|set-cookie)'
                                                             # 302 to /, and Set-Cookie: jantrik_gate=...;
                                                             # Path=/; Max-Age=2592000; Secure; HttpOnly;
                                                             # SameSite=Lax (no Domain)
   curl -sI -b "jantrik_gate=<the cookie's value>" $S/dashboard | head -1   # 200
   curl -s -b "jantrik_gate=<the cookie's value>" -H 'Authorization: Bearer x' $S/api/me/context
                                                             # the API's own 401 (JSON): past the gate
   staging_caddyfile | sudo diff - /srv/jantrik-staging/Caddyfile && echo in step
                                                             # in step: the same routing as production
   ```

   Then in a browser: pass the gate, sign in as a demo owner, reload (still signed in), open a
   student; then `https://platform.staging.<domain>`: the gate once more, then the platform's
   sign-in. A browser that refuses cookies for staging goes round between `/__gate/` and `/`:
   allow them. The same gate, built the same way, was run on a local Caddy in front of a
   stand-in upstream before it was written here (plan C build, 7 Dec 2026).

## Step 8. First start, HTTPS and the first platform admin

As deploy.md § 7, then § 8:

```bash
cd /srv/jantrik
deploy/compose.sh build                  # 5–10 minutes; watch memory (free -m) the first time
deploy/compose.sh up -d postgres redis
deploy/compose.sh logs postgres | grep create-roles
deploy/compose.sh run --rm migrate
deploy/compose.sh up -d
deploy/compose.sh ps                     # all healthy; migrate exited 0
curl -s https://app.staging.<domain>/api/health    # {"status":"ok","db":"up",...}
```

- **HTTPS:** Caddy gets Let's Encrypt certificates for both names on the first request, renews
  them by itself, and sends HSTS for a year (deploy.md § 10). If a certificate does not appear,
  `deploy/compose.sh logs caddy` usually shows DNS not yet pointing here or port 80 closed in the
  Lightsail firewall.
- **The first platform admin:** deploy.md § 8 (the CLI in the `migrate` service, then the
  authenticator within 24 hours at `https://platform.staging.<domain>/platform/login`).
- Check the redirect `https://app.staging.<domain>/platform` → `platform.`, and the receiver's
  Redis user (deploy.md § 10a).

## Step 9. Demo data

The production images do not carry the demo seed, and the seed refuses `NODE_ENV=production`
([demo-accounts.md](../demo-accounts.md)). Run it once from the image's build stage, which has the
whole workspace. It writes only the demo institutes. It skips the development platform admin,
because the database is not on localhost.

```bash
cd /srv/jantrik
docker build --target build-api -t jantrik-seed:"$(git rev-parse --short HEAD)" .   # reuses the build cache
install -m 600 /dev/null /tmp/seed.env
( . deploy/.env.prod
  echo "NODE_ENV=development"
  echo "DATABASE_MIGRATION_URL=postgresql://jantrik_owner:${DB_OWNER_PASSWORD}@postgres:5432/${POSTGRES_DB_NAME:-jantrik}"
  echo "DATABASE_URL=postgresql://jantrik_app:${DB_APP_PASSWORD}@postgres:5432/${POSTGRES_DB_NAME:-jantrik}"
) > /tmp/seed.env
docker run --rm --network jantrik-prod_default --env-file /tmp/seed.env \
  jantrik-seed:"$(git rev-parse --short HEAD)" pnpm --filter @jantrik/db db:seed
shred -u /tmp/seed.env
```

- The passwords go through a private file, not the command line, and the file is deleted at the
  end.
- **Check this step once on the first run.** The seed has only ever run on development machines.
  If it asks for another variable, add that line to the private file in the same way. The seed
  skips institutes that already exist, so running it again is safe.
- Never point it at anything but the staging database.

## Step 10. Who can sign in on staging

- **Demo staff and owners**: with the demo password, by password login (no SMS).
- **Guardians**: not until the SMS gateway exists (OTP only).
- **New staff, a forgotten password, the public admission form**: these need an SMS code, so not
  yet.
- **Platform admins**: password and authenticator (Step 8).
- **Online payments**: the demo institute's owner enters an SSLCommerz **sandbox** store under
  Setup → Online payments ([payments.md](../payments.md)). Payers use SSLCommerz's sandbox test
  cards and wallets.

## Step 11. Deploying a new version

As deploy.md § 11: a backup first, then checkout, build (with the new `IMAGE_TAG`), `migrate`,
`up -d`. Follow any special upgrade notes there (a new role or a new line). Staging gets every
release before production: that is how the upgrade notes get rehearsed.

**Then the gate's Caddyfile**, after every checkout: if `deploy/Caddyfile` changed, the staging
copy is out of step and staging would run the old routing. With `staging_caddyfile` from Step 7,
3.:

```bash
cd /srv/jantrik
staging_caddyfile | sudo diff - /srv/jantrik-staging/Caddyfile && echo in step
```

If it shows a difference: build it again, count and validate it (Step 7, 3.), then
`deploy/compose.sh up -d --force-recreate caddy`, and run Step 7's checks (6.).

## Step 12. Off-site backups (SG-5)

The nightly backup on the server is deploy.md § 12. Add its cron line to `ubuntu`'s crontab at
`15 20 * * *` (UTC; 02:15 in Dhaka), and create its log file.

On top of that, every night, an **encrypted** copy goes to an S3 bucket **in the other region**
(Mumbai if the server is in Singapore). The upload key can **only add files**, so someone who
takes over the server cannot delete or read the off-site copies.

1. **The encryption key, on the CTO's laptop** (never on the server):
   `age-keygen -o jantrik-staging-backup.key`. Keep the file in the password manager. The line
   `# public key: age1…` is the only part the server gets.
2. **The bucket** (S3 console, in the other region): `jantrik-staging-backups-<random>`. Leave
   Block Public Access on (the default) and default encryption on. Turn **versioning** on. Add a
   **lifecycle rule** that expires objects after 30 days and noncurrent versions after 7.
3. **Two IAM users, each with its own access key:**
   - `jantrik-staging-backup-writer`: this policy only. The key goes on the server, in
     `~/.aws/credentials` (mode 600) as the profile `jantrik-backup`.

     ```json
     {
       "Version": "2012-10-17",
       "Statement": [
         {
           "Effect": "Allow",
           "Action": ["s3:PutObject", "s3:AbortMultipartUpload"],
           "Resource": "arn:aws:s3:::jantrik-staging-backups-<random>/*"
         }
       ]
     }
     ```

   - `jantrik-staging-backup-reader`: `s3:GetObject` on the objects and `s3:ListBucket` on the
     bucket. **This key stays off the server** (the CTO's laptop), for the restore drill.

4. **On the server:** `sudo apt install age` and `sudo snap install aws-cli --classic`, then
   create `/srv/jantrik-offsite` (owned by `ubuntu`, mode 700) and this script as
   `/srv/jantrik-offsite.sh` (mode 700):

   ```sh
   #!/bin/sh
   # Encrypt the newest backup and copy it off the server, once.
   set -eu
   DIR=/srv/jantrik-backups
   OUT=/srv/jantrik-offsite
   BUCKET=s3://jantrik-staging-backups-<random>
   RECIPIENT=age1...             # the public key only
   f=$(ls -1t "$DIR"/jantrik-*.dump | head -n 1)
   name=$(basename "$f")
   [ -e "$OUT/$name.sent" ] && exit 0
   (cd "$DIR" && sha256sum -c --quiet "$name.sha256")
   age -r "$RECIPIENT" -o "$OUT/$name.age" "$f"
   (cd "$OUT" && sha256sum "$name.age" > "$name.age.sha256")
   aws --profile jantrik-backup s3 cp --only-show-errors "$OUT/$name.age" "$BUCKET/$name.age"
   aws --profile jantrik-backup s3 cp --only-show-errors "$OUT/$name.age.sha256" "$BUCKET/$name.age.sha256"
   aws --profile jantrik-backup s3 cp --only-show-errors "$DIR/$name.sha256" "$BUCKET/$name.sha256"
   rm -f "$OUT/$name.age" "$OUT/$name.age.sha256"
   touch "$OUT/$name.sent"
   find "$OUT" -name '*.sent' -mtime +60 -delete
   curl -fsS -m 10 --retry 3 https://hc-ping.com/<offsite-check-uuid> > /dev/null
   ```

5. **Cron:** `45 20 * * * /srv/jantrik-offsite.sh >> /var/log/jantrik-offsite.log 2>&1` (02:45
   in Dhaka, before the 03:00 snapshot). Create the log file once, owned by `ubuntu`.

- **Cost:** a staging dump is tens of MB, so 30 days of them cost a few cents a month (S3
  Standard). The upload counts against the instance's transfer allowance.
- **What is not in it:** the settings file and the age key (both in the password manager), and
  Redis, which is never restored from a copy (deploy.md § 12).
- **For production later:** the same set-up, with the retention the legal review decides. Also
  consider S3 Object Lock, so that not even the root user can delete a copy early.

## Step 13. The restore drill

Write each drill down (date, file, time taken, result) in the CTO's runbook notes.

- **Monthly, on the server:** deploy.md § 14 (`restore-check.sh`). It takes a fresh backup,
  restores it into a scratch database, compares tables, rows, owners, grants, policies and RLS,
  and drops the scratch database.
- **Monthly on staging (quarterly in production), from off-site.** This proves the copies away
  from the server can be read:
  1. On the CTO's laptop, with the reader key: `aws s3 ls` the bucket, then download the newest
     `<file>.dump.age`, `<file>.dump.age.sha256` and `<file>.dump.sha256`. Check the encrypted file
     (`sha256sum -c <file>.dump.age.sha256`), decrypt it
     (`age -d -i jantrik-staging-backup.key -o <file>.dump <file>.dump.age`), and check the result
     against the server's original checksum (`sha256sum -c <file>.dump.sha256`).
  2. Copy `<file>.dump` and `<file>.dump.sha256` to the server's `/srv/jantrik-backups/` **as
     `ubuntu`** (the backup service runs as that user and cannot read a root-owned copy).
  3. Restore it under another name (deploy.md § 13):
     `deploy/compose.sh run --rm --entrypoint sh backup /jantrik/backup/restore.sh /backups/<file>.dump jantrik_drill`.
  4. Compare a few counts with the live database (institutes, students, invoices), then drop it:
     `deploy/compose.sh exec postgres psql -U postgres -c 'DROP DATABASE jantrik_drill'`.
  5. Delete the decrypted file from the laptop (`shred -u`).
- **Once before production: "the server is gone".** Create a new instance from this plan (Steps 3–8
  with the saved settings file), restore the newest off-site backup as in deploy.md § 13 (on a
  new server), and time it. That time is the real recovery time. The data loss to expect is up to
  one day (the nightly backup). Then delete the drill instance. It is billed by the hour: cents.
- **Once: a Lightsail snapshot.** Create an instance from the newest automatic snapshot, check
  that it boots and `compose.sh ps` is healthy, then delete it.

## Step 14. Basic monitoring

All of this is free at staging's size.

- **Uptime:** an external monitor (for example UptimeRobot's or Better Stack's free plan) every
  5 minutes on `https://app.staging.<domain>/api/health`, expecting 200 and the text `"db":"up"`.
  The gate lets it through (Step 7). Its alerts go to the CTO's email.
- **Missed jobs (a "dead man's switch"):** a free healthchecks.io account with three checks. It
  emails when a ping does not come:
  - the nightly backup. Add `&& curl -fsS -m 10 https://hc-ping.com/<backup-uuid>` to its cron
    line;
  - the off-site upload (the script's last line);
  - the disk: a daily cron line that pings only while `/` is under 80 % full:
    `0 6 * * * [ "$(df --output=pcent / | tail -1 | tr -dc 0-9)" -lt 80 ] && curl -fsS -m 10 https://hc-ping.com/<disk-uuid>`.
- **Lightsail alarms** (the instance's Metrics tab → add an alarm, notifications by email): CPU
  above 80 % for 15 minutes, burst capacity below 20 %, and any failed status check. Check the
  price shown when creating them. The pricing page lists monitoring as included.
- **The budget alert** (Step 2).
- **By hand, weekly:** `deploy/compose.sh ps`, `docker system df`, Redis memory, and the worker's
  daily lines (`Export sweep:`, `Log retention:`), as in deploy.md § 15.

## Monthly cost

Prices on AWS's pages on 6 Dec 2026, before tax:

| Item                                                                | Singapore        | Mumbai           |
| ------------------------------------------------------------------- | ---------------- | ---------------- |
| Instance: Medium 4 GB, Linux, public IPv4 (2 vCPU, 80 GB SSD)       | $24.00           | $24.00           |
| Outbound transfer included                                          | 4 TB             | 2 TB             |
| Transfer beyond it (not expected on staging)                        | $0.12 per GB     | $0.13 per GB     |
| Static IP while attached                                            | included         | included         |
| Automatic snapshots (7 kept, $0.05 per GB-month)                    | about $1–4       | about $1–4       |
| Off-site S3 bucket in the other region (tens of MB of dumps)        | under $0.10      | under $0.10      |
| Uptime monitor, healthchecks.io, Turnstile, Let's Encrypt, a budget | $0 (free plans)  | $0 (free plans)  |
| **Total**                                                           | **about $25–29** | **about $25–29** |

- The snapshot line depends on how much of the disk is used and how much changes each day. The
  first snapshot is the largest.
- Add any tax AWS charges for the billing address, and the card's foreign-currency fee.
- The domain itself is not included. The staging names are subdomains of the existing one.
- Taking SG-5's alternative (a Lightsail bucket) adds $1 a month.
- Growing to the 8 GB bundle adds $20 a month.

## Checklist (in order)

- [ ] SG-1 to SG-6 decided; the plan C PR (Step 0) approved, built, reviewed, merged or ready to
      deploy from its branch.
- [ ] MFA on root and the CTO's IAM user; the $40 budget alert set.
- [ ] Region chosen with the latency test; the instance (Medium 4 GB, IPv4, Ubuntu 24.04), a
      static IP, automatic snapshots at 21:00 UTC, the Lightsail firewall as in Step 3.
- [ ] Updates, swap, `ufw`, Docker, the code in `/srv/jantrik`.
- [ ] A records for `app.staging.` and `platform.staging.` (and `device.staging.` if needed); no
      AAAA.
- [ ] `deploy/.env.prod` filled with newly generated values and a separate Turnstile widget;
      `chmod 600`; a copy in the password manager, marked staging.
- [ ] The gate (Step 7) in place, and its checks (Step 7, 6.) pass: `/api/health` answers
      without the cookie, everything else goes to `/__gate/`, a made-up token does not pass, and
      the staging Caddyfile is in step with `deploy/Caddyfile` (the `diff`).
- [ ] `compose.sh ps` healthy; HTTPS on both names; `/platform` redirects; the Redis ACL check
      passes.
- [ ] The first platform admin enrolled; demo data seeded; a demo owner signs in with the demo
      password.
- [ ] The nightly backup and the off-site upload ran; their checks are green; the off-site restore
      drill passed once.
- [ ] Uptime monitor, three dead man's switches and the Lightsail alarms send to someone who
      reads them.

## Sources (read on 6 Dec 2026)

- Lightsail pricing: <https://aws.amazon.com/lightsail/pricing/>
- Instance bundles: <https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-bundles.html>
- Data transfer (Mumbai's half allowance, overage per region):
  <https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-faq-data-transfer-allowance.html>
- Snapshots: <https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-faq-snapshots.html>
- Buckets (SG-5's alternative): <https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-faq-buckets.html>
- Regions: <https://docs.aws.amazon.com/lightsail/latest/userguide/understanding-regions-and-availability-zones-in-amazon-lightsail.html>
