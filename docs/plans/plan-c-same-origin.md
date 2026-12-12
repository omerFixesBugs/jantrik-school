# Plan C: the API on the app's own origin (a plan for the owner's approval)

**Status: approved by the owner on 7 Dec 2026, with the recommended answer to each of PC-1 to
PC-8 (see "Decisions for the owner") and the open questions answered (see "Open questions").
Built as one Tier C draft PR, two review rounds, CI green including the proxy run.** Written 6 Dec
2026 at the owner's request ("write docs/plans/plan-c-same-origin.md and stop for my approval of
that plan"). It changes auth
(the cookie paths, CORS, the platform's origin rule), sessions (everyone signs in once), the deploy
files and CI, so it is **Tier C**: only the owner merges the build PR, after the CTO review.
Background: [step-12-auth.md](step-12-auth.md) → C, and [staging-deploy.md](staging-deploy.md) →
SG-2, SG-3, SG-4 and Step 0. Once approved, this plan replaces Step 0 as the specification of the
build.

## Goal

Serve the API under the web app's own origin: `https://app.<domain>/api/…` for the institute app,
`https://platform.<domain>/api/platform/…` for Jantrik's admins. Caddy removes the `/api` prefix,
so the API sees the same paths as today. The browser then makes no cross-origin call: no CORS, no
preflight, and no second host to look up and connect to.

What it buys:

- **Speed on phones.** Today the first call to each API address costs a preflight (`OPTIONS`).
  Chrome caches preflights per address, so a list of 30 student photos (`/students/<id>/photo`)
  costs 30 preflights the first time. The first API call also opens a second connection (DNS, TCP,
  TLS) to `api.<domain>`. Each is at least one round trip: 150 ms on the slow 4G profile, often
  more on Bangladeshi mobile data. Plan C removes both. Step 12's part A already took the refresh
  off the critical path, so the gain on the six budget pages is expected to be modest: it is
  measured, not promised (Rollout, step 5).
- **One host less.** No `api.` DNS record, certificate, Caddy site or `API_DOMAIN` line, and no CORS
  configuration to get right.
- **A tighter wall between the institute app and the platform.** Each session cookie lives on its
  own host, so the browser itself keeps them apart (Security).

## Today, checked against the code

### Where the web app builds an API address

| Place                                    | Code                                                                    | Today                                                                         | Under plan C                                                                                  |
| ---------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| The configured address                   | `src/lib/api/api-url.ts:6`                                              | `NEXT_PUBLIC_API_URL`, else `http://localhost:4000`, inlined at build         | the constant `/api` (C1)                                                                      |
| `API_URL`                                | `src/lib/auth/auth-client.ts:31-41`                                     | in development, a localhost URL follows the page's host (`new URL(...)`)      | `/api`; the LAN rule goes. `new URL('/api')` would throw at import in development             |
| AuthClient: refresh, login, logout, API  | `auth-client.ts:142`, `:206`, `:243`, `:279`                            | `${API_URL}${path}`, `credentials: 'include'`                                 | unchanged                                                                                     |
| The boot refresh script                  | `src/lib/auth/boot-refresh.ts:84-104`, `src/app/(app)/layout.tsx:16-20` | the configured address, plus the same LAN rule (`follow`)                     | `/api`; `follow` goes. In development `new URL('/api')` throws inside its `try`: silently off |
| The platform's calls                     | `src/lib/platform/platform-api.ts:15`                                   | `${API_URL}${path}`, `credentials: 'include'`                                 | unchanged                                                                                     |
| The login page's code request            | `src/app/(public)/login/page.tsx:197`                                   | `${API_URL}/auth/otp/request`                                                 | unchanged                                                                                     |
| The public admission form                | `src/components/admission/public-kit.tsx:113-118`                       | `credentials: 'omit'`                                                         | unchanged (see the staging gate, Rollout)                                                     |
| The public verification page             | `src/components/verify/verify-kit.tsx:33-37`                            | `credentials: 'omit'`, `no-referrer` (P9-U)                                   | unchanged (same note)                                                                         |
| The export download                      | `src/app/(app)/setup/export/page.tsx:119-131`                           | `new URL(link.path, API_URL)`, then a `HEAD` probe and a navigation           | **breaks**: throws with `/api`; with `https://app…/api` it drops `/api` (C1)                  |
| Stored images, print assets              | `src/lib/authed-image.ts:9-20`, `src/lib/documents/use-print-assets.ts` | through `AuthClient.download` / `formData`, shown as `blob:` URLs             | unchanged                                                                                     |
| Server components, route handlers        | none: no `route.ts`, no server-side `fetch` of the API                  | the server only puts the address into the boot script                         | unchanged                                                                                     |
| Next middleware (`proxy.ts`)             | `src/proxy.ts:18-33`                                                    | matches app pages only, never `/api`                                          | unchanged; must never match `/api`                                                            |
| `next.config.ts`                         | `:41-53`                                                                | headers for `/v` only; no rewrites                                            | gains the development rewrite (C2)                                                            |
| The boot watchdog                        | `src/app/boot-watchdog.ts`                                              | no API address                                                                | unchanged                                                                                     |
| Service worker, preconnect, SSE, sockets | none                                                                    |                                                                               |                                                                                               |
| Playwright helpers                       | `e2e/helpers.ts:72`                                                     | `E2E_API_URL`, else `http://localhost:4000`; also used in `page.route(...)`   | `http://localhost:3000/api` for the browser's calls and the route patterns                    |
| The perf tool                            | `perf/measure.mjs:11-19`, `:106-131`, `:245`                            | `--side NAME=WEB,API`, signs in on `API`                                      | `API` becomes `WEB/api`                                                                       |
| The web image                            | `Dockerfile:54-60`, `deploy/docker-compose.prod.yml:232`                | the build argument `NEXT_PUBLIC_API_URL` is required, `https://${API_DOMAIN}` | the argument and its check go                                                                 |

### The cookies

| Cookie                   | Set by                                                                                | Today                                                                                                                                         | Under plan C                                                               |
| ------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `jantrik_rt` (refresh)   | the API, `auth.controller.ts:128-151`                                                 | HttpOnly; Secure (`COOKIE_SECURE`, off only with `DEV_LAN`, `dev-lan.ts:46-51`); SameSite=Strict; `Path=/auth` (`:149`); no Domain: host-only | `Path=/api/auth`, host-only on `app.<domain>`                              |
| `jantrik_ps` (platform)  | the API, `platform.module.ts:66-69`, `:95-106`; the path is `platform.constants.ts:3` | the same attributes, `Path=/platform`, host-only on `api.<domain>`                                                                            | `Path=/api/platform`, host-only on `platform.<domain>`                     |
| `jantrik_signed_in`      | the web, `auth-client.ts:404-409`                                                     | readable hint, `Path=/`, SameSite=Lax, Secure on https                                                                                        | unchanged; now also sent to `/api/*` (the API ignores it)                  |
| `NEXT_LOCALE`            | the web, `login/page.tsx:43`, `lib/hooks.ts:51`                                       | `Path=/`, SameSite=Lax                                                                                                                        | unchanged; also sent to `/api/*`, ignored                                  |
| Staging's gate (not one) | Caddy basic auth ([staging-deploy.md](staging-deploy.md) → Step 7)                    | an `Authorization` header the browser repeats per origin                                                                                      | sent with every same-origin call except the two `credentials: 'omit'` ones |

### CORS, CSRF and the platform's rule

- **CORS:** `app.setup.ts:28-57`. The allowlist is `CORS_ORIGINS` (`env.ts:62-71`) plus, in
  development with `DEV_LAN`, private-LAN origins (`dev-lan.ts:37-40`); credentials allowed;
  preflights cached 2 h. Production requires a non-empty https list
  (`production-env.ts:263-269`) and every `PLATFORM_ORIGINS` entry in it (`:276-289`). The compose
  file sets both (`:32-34`).
- **The institute app's CSRF defence:** the refresh reads the cookie only with
  `X-Jantrik-Client: web` (`auth.controller.ts:96-99`), on top of SameSite=Strict. Every other route
  takes a Bearer token held in memory: no cookie, so no CSRF.
- **The platform's:** `PlatformAuthGuard` checks first that `Origin` is in `PLATFORM_ORIGINS`
  (`platform-auth.guard.ts:62-70`, `platform-origin.ts:22-26`; a missing `Origin` is refused), then
  `X-Jantrik-Client: platform` (`:71-77`). Caddy's `api.` site refuses `/platform/*` from any other
  `Origin` as a second layer (`Caddyfile:36-45`, decision D9).
- Nothing reads `Referer`, `Sec-Fetch-*`, `Host` or `X-Forwarded-Host` today.

### Addresses, proxies and limits

- **`API_PUBLIC_URL`** (SSLCommerz's return and IPN base) must be an origin with no path **in every
  environment**: `env.ts:226-231` keeps a path as written, `env.ts:343-355` refuses it outside
  production, `production-env.ts:291-299` in production. Used by `payments.config.ts:41-51`, fixed
  into each payment at checkout (`checkout.service.ts:471-482`), shown to the owner to paste into
  SSLCommerz's panel (`gateway-account.service.ts:98`). Compose: `https://${API_DOMAIN}` (`:46`).
- **`WEB_PUBLIC_URL`** is printed in every document's QR (`WEB_PUBLIC_URL/v/<code>`,
  `document-codes.ts:75`, `:90`), sent in the admission SMS (`admission-sms.processor.ts:115-116`)
  and is where the payer comes back to (`gateway-signals.service.ts:76`). All of them are web pages,
  not the API, so **no printed paper or SMS holds an API address**.
- **Client addresses:** `trust proxy` from `TRUST_PROXY` (`app.setup.ts:16`), `1` behind Caddy
  (compose `:36`); Caddy replaces any `X-Forwarded-For` a client sends (deploy.md § 10). The rate
  limits key on `req.ip`.
- **Paths the API mounts by hand:** the gateway's body reader on `/public/payments`
  (`app.setup.ts:22`) and the verification's path check on `/public/verify` (`:27`).
- **Health:** `GET /health`. Docker's checks call `127.0.0.1:4000/health` and the web's `/login`
  directly (`Dockerfile:79-80`, `:101-102`); Caddy waits for both (compose `:261-265`).
- **The receiver** is its own process on 4080, plain HTTP, not behind Caddy
  (compose `:192-223`, `INGEST_TRUST_PROXY=false`). SSLCommerz's IPN is the only inbound webhook.
- **Signed links:** the export's one-time download (`institute-export.service.ts:333`, served at
  `exports.module.ts:176-187`) is the only one. It is a path the web completes.
- **Caddy:** three sites, `app.`, `platform.` and `api.` (`Caddyfile:14-48`).

### Development and CI

- `pnpm dev`: the web on 3000 calls the API on 4000, across origins (`.env.example:62`, `:176`);
  `DEV_LAN` lets a phone on the Wi-Fi use the PC's address.
- The Playwright job: `NEXT_PUBLIC_API_URL=http://localhost:4000` (`ci.yml:48`); Playwright starts
  the built API on 4000 with `CORS_ORIGINS` and `API_PUBLIC_URL=http://localhost:4000`
  (`playwright.config.ts:112`, `:116`) and the web with `next start` (`:131-137`).
- The API tests set cookies by hand (`test/refresh.e2e-spec.ts:140-145`), so cookie paths appear
  only in assertions (`:138`; `test/platform-auth.e2e-spec.ts:72`). `test/cors.e2e-spec.ts`
  covers CORS; `vitest.config.ts:83-84` sets the two origin lists.

## Step 0 checked against the code

Right: the relative `/api` and `resolveApiUrl`; the cookie paths must change, because the browser
compares `Path` with the address it requested; the platform guard refuses same-origin GETs (they
carry no `Origin`); the Caddyfile; `X-Forwarded-For` stays with `TRUST_PROXY=1`; everyone signs in
once. To correct or add:

1. **"Any server-side fetch":** there is none. But `resolveApiUrl` runs at import, and
   `new URL('/api')` throws (`auth-client.ts:35`): every page would fail under `pnpm dev`. The boot
   script's copy of that rule (`boot-refresh.ts:97-104`) throws inside its `try`, so in development
   the boot refresh would silently stop.
2. **Missed: the export download** (`setup/export/page.tsx:119`). `new URL(link.path, API_URL)`
   throws with `/api`; with `https://app…/api` the leading slash of `link.path` drops `/api`, and
   the owner's download lands on the web app's 404.
3. The platform cookie's path is the constant in `platform.constants.ts:3` (used at
   `platform.module.ts:104`).
4. **"Probably a new setting":** not needed if development and Playwright also reach the API under
   `/api` (C2, PC-1). The paths are then constants, and no setting can be wrong in production.
5. **`API_PUBLIC_URL`** refuses a path in every environment (`env.ts:226-231`, `:343-355`), not
   only in `production-env.ts`.
6. **The Caddyfile needs more care than `handle_path /api/*` on both sites.** On the platform site
   that would expose every institute route, and `handle_path /api/platform/*` would strip
   `/api/platform` (the API would see `/auth/me`): it needs `uri strip_prefix /api` instead. On the
   app site a top-level `respond` for `/api/platform*` would never run: Caddy's directive order puts
   `handle_path` before `respond`. The sketch in C8 uses `handle` blocks.
7. **"`CORS_ORIGINS` stays set because the production checks require it":** those checks are ours
   (`production-env.ts:263-289`). No browser needs CORS any more; turning it off is a hardening
   (C4, PC-3).
8. **Missed: development and Playwright.** With a relative `/api`, something on the web's own
   origin must answer `/api` there too: a Next rewrite (C2). Next's rewrite replaces the `Host`
   header (it proxies with `changeOrigin` and sends `X-Forwarded-Host`: Next 16.4.6,
   `dist/server/lib/router-utils/proxy-request.js`), which the platform rule must allow for (C5).
9. **Missed: the platform rule's edge cases.** Plain http to a LAN address (`DEV_LAN`) carries no
   Fetch Metadata at all; a page with `Referrer-Policy: no-referrer` sends `Origin: null` on its
   POSTs; old browsers send neither header on a same-origin GET.
10. **Missed: staging's gate.** The verification page and the admission form fetch with
    `credentials: 'omit'` (`verify-kit.tsx:34`, `public-kit.tsx:117`), which also leaves out the
    gate's password: behind the gate both would get Caddy's 401. Step 7 needs two more exceptions.
11. **Missed: API answers become documents of the app's origin** (Security, row 6).
12. **Missed: payments already started** carry the old return and IPN addresses
    (`checkout.service.ts:477-481`). The reconciliation (P7b) settles them anyway.
13. **Missed: lines that go away:** `NEXT_PUBLIC_API_URL` (`Dockerfile:54-60`, compose `:232`,
    `ci.yml:48`, `.env.example:176`), `API_DOMAIN` (`.env.prod.example:11`, compose `:254`),
    `CORS_ORIGINS`; and the test tools (`e2e/helpers.ts:72`, `perf/measure.mjs`).

## The design, change by change

### C1. The browser calls `/api`

- `api-url.ts`: the constant `'/api'`; `NEXT_PUBLIC_API_URL` goes (PC-1). A relative address
  follows the page, so one build serves `app.` and `platform.`, and a phone on the LAN, with no
  special code.
- `auth-client.ts:24-41`: `resolveApiUrl` and its LAN rule go; `API_URL` is `/api`. The fetch calls
  stay as they are.
- `boot-refresh.ts:84-104` and `(app)/layout.tsx:16-20`: the `follow` option goes.
- `setup/export/page.tsx:119`: the link is `${API_URL}${link.path}`, relative, for the `HEAD` probe
  and the navigation.
- Kept on purpose: `credentials: 'omit'` on the verification and admission calls (P9-U).
- A rule for later, written into auth.md: the web app never has a page or route handler under
  `/api`. Caddy sends that path to the API, so such a page could never be reached.

### C2. Development and Playwright: a Next rewrite

```ts
// next.config.ts. Development, Playwright and the perf builds: /api/* goes to the API on this
// machine, as Caddy does in production. Never in the production image: Caddy answers /api there.
async rewrites() {
  if (process.env['NEXT_OUTPUT'] === 'standalone') return [];
  const upstream = process.env['JANTRIK_API_UPSTREAM'] ?? 'http://localhost:4000';
  return [{ source: '/api/:path*', destination: `${upstream}/:path*` }];
},
```

- On in `next dev` and in every `next build` except the production image (`NEXT_OUTPUT=standalone`,
  `next.config.ts:22-32`). The image build refuses `JANTRIK_API_UPSTREAM` with an error.
- `JANTRIK_API_UPSTREAM` is optional. The perf A/B needs it: it serves two builds, each with its
  own API (`perf/measure.mjs:11-15`).
- Ports stay 3000 and 4000. `pnpm dev` and `pnpm e2e` need no Caddy.
- **How Next's rewrite differs from Caddy** (read in Next 16.4.6's source): it replaces `Host` with
  the API's and sends the original as `X-Forwarded-Host`; it gives up on a request after 30 s
  (`experimental.proxyTimeout` raises it); while the API is still starting it answers 500. The web
  treats a 5xx as "unreachable" and retries; only a 401 signs anyone out (auth.md → Web client).
  Development and Playwright therefore set `TRUST_PROXY=loopback` (the rewrite is a proxy on this
  machine), and CI also runs the real Caddyfile (Tests, the proxy run).
- Next re-encodes the path segments it forwards, so a malformed verification code may reach the
  API differently in development than through Caddy. The API's own tests cover malformed codes,
  and the proxy run's `verify` spec covers the real path.
- `verify.spec.ts:135-147` mocks the API's answer with CORS headers; under plan C they are not
  needed and go.

### C3. The cookie paths

- `jantrik_rt`: `Path=/api/auth` (a constant next to `REFRESH_COOKIE`, `auth.controller.ts:37`;
  used at `:149`). `jantrik_ps`: `Path=/api/platform` (`platform.constants.ts:3`).
- Everything else stays: HttpOnly, Secure, SameSite=Strict, **and no `Domain`**. Host-only is now
  what keeps the two cookies apart; a test asserts that neither ever gets a `Domain`.
- Logout clears with the same options (`auth.controller.ts:108`, `platform.module.ts:80`), so the
  new paths.
- Constants, not settings: every environment reaches the API under `/api` (PC-1). PC-8 weighs
  `__Host-` cookies on `/` instead.

### C4. CORS goes away (PC-3)

- `app.setup.ts:28-57`: no `enableCors`. The API sends no `Access-Control-*` header to anyone. A
  script on another origin can neither read an answer nor send `Authorization`, `X-Jantrik-Client`
  or `X-Jantrik-Tenant` (the preflight fails, so the request is never sent).
- `CORS_ORIGINS` (`env.ts:62-71`), `isAllowedOrigin` (`dev-lan.ts:37-40`), the production rules
  `production-env.ts:263-269` and "every platform origin in `CORS_ORIGINS`" (`:276-289`) go.
  `PLATFORM_ORIGINS` stays: the guard uses it.
- `DEV_LAN` keeps its other two parts: the cookie without Secure on plain http, and the platform's
  LAN rule. A `CORS_ORIGINS` left in a developer's `.env` is ignored.
- If a site of someone else's ever needs the API (an admission form embedded elsewhere), it gets a
  narrow CORS of its own, through a plan.

### C5. The platform's origin rule (PC-4)

`platform-origin.ts` and `platform-auth.guard.ts:62-70`. A `/platform/*` request passes when **the
request's host is the host of a `PLATFORM_ORIGINS` entry, and**:

1. its `Origin` is in `PLATFORM_ORIGINS` (browsers send `Origin` on same-origin POSTs), or
2. it has **no** `Origin` and `Sec-Fetch-Site: same-origin` (same-origin GETs).

Development with `DEV_LAN` only: a private-LAN host on port 3000 with its own `Origin`, or with
neither header (plain http carries no Fetch Metadata). Everything else gets 403
`PLATFORM_ORIGIN_REFUSED`, as today, and `X-Jantrik-Client: platform` is still required after it.

- **The request's host** is Express 5's `req.host`: `X-Forwarded-Host` when `trust proxy` trusts
  the sender, else `Host`. Behind Caddy with `TRUST_PROXY=1` that is Caddy's `X-Forwarded-Host`,
  which Caddy sets from the browser's `Host` and does not take from a client. Through Next's
  rewrite it works the same with `TRUST_PROXY=loopback` (C2). Browsers cannot set `Host`, `Origin`
  or `Sec-Fetch-*`.
- **`Origin: null` is refused.** A platform page with `Referrer-Policy: no-referrer` would send it
  on every POST. platform.md says so: those pages keep the browsers' default policy.
- **Clients that send neither header** (no `Origin` on a GET, no Fetch Metadata) are refused: Chrome
  and Edge 76+, Firefox 90+ and Safari 16.4+ send `Sec-Fetch-Site`. Platform admins are a handful of
  Jantrik staff on current browsers. The platform's error screen says "use a current browser".
  Institute users are never affected by this rule.
- The API tests send `X-Forwarded-Host` (their `TRUST_PROXY` is already `true`).

### C6. Fetch Metadata on `/auth/*` and `/platform/*` (PC-5)

- A guard, before the rate limits and the database, answers 403 `CROSS_SITE_REFUSED` when
  `Sec-Fetch-Site` is `cross-site` or `same-site` on any `/auth/*` or `/platform/*` route.
- No header passes (the mobile app, servers, old browsers, plain http on the LAN); so do
  `same-origin` and `none`.
- **Why only now:** today the app's calls to `api.<domain>` are `same-site`, so this rule would
  refuse them. Under plan C every real browser call is `same-origin`.
- **What it closes:** a script on `platform.` calling `app.<domain>/api/auth/*` and the reverse
  (both `same-site`); and a page elsewhere posting a plain form to `/api/auth/otp/request` (an SMS
  that costs Jantrik, sent from each visitor's own address, past the per-address limit, which is
  generous because of CGNAT). It probably also closes login CSRF (a form posting someone else's
  password to `/api/auth/login` with `client=web`): SameSite limits when a cookie is sent, and the
  build checks whether Chrome lets a cross-site form's answer set it.

### C7. `API_PUBLIC_URL` and SSLCommerz (SG-3)

- `API_PUBLIC_URL` may be an origin followed by `/api`, normalised (lower-case host, no trailing
  slash). Any other path, a query or a fragment is refused, in every environment (`env.ts:226-231`,
  `:343-355`; `production-env.ts:291-299`). In production it must also be `WEB_PUBLIC_URL`'s origin
  plus `/api`, so it cannot name a host Caddy does not serve.
- Compose: `API_PUBLIC_URL: https://${APP_DOMAIN}/api`. No line in `.env.prod`.
- SSLCommerz's addresses become `https://app.<domain>/api/public/payments/sslcommerz/<slug>/…`
  (`payments.config.ts:41-51` unchanged). An owner pastes the new IPN address, which Setup →
  Online payments shows. Only sandbox stores exist (staging and development).
- **Payments started before a cut-over** keep the addresses fixed at checkout
  (`checkout.service.ts:477-481`). If the old host is gone, the payer's return page fails, but the
  reconciliation (P7b: +5 min, +30 min, +2 h, +25 h, and a sweep every 10 minutes) still settles
  them. Nothing real is paid yet.
- Development: payments.md's tunnel points at the web's port, with `/api`.

### C8. Caddy

A sketch. The exact file is proven by the proxy run (Tests) before it is merged:

```caddy
# The institute app, and its API under /api.
{$APP_DOMAIN} {
	import common
	# The platform's API never answers on this host. The API refuses it too (C5), and the
	# platform's cookie is never sent here (host-only on the platform's host).
	handle /api/platform* {
		respond 404
	}
	# The API without its /api prefix: it sees the same paths as on api.<domain> before.
	handle_path /api/* {
		reverse_proxy api:4000
	}
	handle {
		@platform path /platform /platform/*
		redir @platform https://{$PLATFORM_DOMAIN}{uri}
		reverse_proxy web:3000
	}
}

# Jantrik's own admins: the /platform pages and the platform's API only.
{$PLATFORM_DOMAIN} {
	import common
	redir / /platform 302
	# Only /api is removed: the API sees /platform/...
	handle /api/platform/* {
		uri strip_prefix /api
		reverse_proxy api:4000
	}
	@platform path /platform /platform/* /_next/* /favicon.ico
	handle @platform {
		reverse_proxy web:3000
	}
	handle {
		respond 404
	}
}
```

- No `api.` site (PC-6). Its `@platformFromElsewhere` rule (D9) is replaced by the app site's 404
  and the platform site's short list.
- Unchanged: HSTS and compression (`common`); Caddy replaces `X-Forwarded-For` (so `TRUST_PROXY=1`
  stays right) and sets `X-Forwarded-Host`; no access log (verification codes and export tokens are
  in paths: keep it that way).
- Another proxy (deploy.md § 10): the same two sites, strip `/api`, overwrite `X-Forwarded-For` and
  `X-Forwarded-Host`.

### C9. Compose, Dockerfile, the example files, CI

- `deploy/docker-compose.prod.yml`: `CORS_ORIGINS` (`:32`) goes; `API_PUBLIC_URL` from `APP_DOMAIN`
  (`:46`); the web's build argument (`:232`) and caddy's `API_DOMAIN` (`:254`) go.
  `PLATFORM_ORIGINS`, `TRUST_PROXY` and `COOKIE_SECURE` stay.
- `Dockerfile:52-61`: the `NEXT_PUBLIC_API_URL` argument and its check go.
- `deploy/.env.prod.example:11`: `API_DOMAIN` goes.
- `.env.example`: `NEXT_PUBLIC_API_URL` (`:176`) becomes a commented `JANTRIK_API_UPSTREAM`;
  `CORS_ORIGINS` (`:62`) goes; `TRUST_PROXY` (`:67`) becomes `loopback` with a comment; the
  `API_PUBLIC_URL` example (`:130`) becomes `http://localhost:3000/api`.
- `ci.yml:48` goes; the Playwright job gets the proxy run (Tests).

### C10. Docs

- auth.md: the refresh cookie, Web client (no LAN rule), CORS gone, the Fetch Metadata rule, the
  configuration table, the platform section, "never a web route under `/api`".
- platform.md: the cookie, the origin rule, the browsers it needs, the referrer-policy note.
- deploy.md: DNS (no `api.`), § 3 SSLCommerz addresses, § 5 (no `API_DOMAIN`), § 6 table, § 7
  and § 15 health address (`https://app.<domain>/api/health`), § 10 rewritten, § 11 an upgrade
  note, the checklist.
- staging-deploy.md: Step 0 points here; Step 6 drops `API_DOMAIN` and "plan C's new lines" (there
  are none); Step 7 adds the two gate exceptions.
- payments.md (the IPN address, the env table), decisions-pending.md (D9, deployment requirement 1),
  step-12-auth.md (C built). CLAUDE.md needs no change.

## Security

| #   | Threat                                                         | Today                                                                                                                                                                        | Under plan C                                                                                                                                                                                                                    |
| --- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Another site uses the refresh cookie (CSRF)                    | SameSite=Strict, plus `X-Jantrik-Client: web`, which needs a preflight CORS refuses                                                                                          | the same, plus no CORS at all and the Fetch Metadata rule                                                                                                                                                                       |
| 2   | A script injected into `app.` uses an admin's platform session | the cookie lives on `api.`, shared by both callers; stopped by the `Origin` check and Caddy's rule                                                                           | the cookie lives on `platform.` and is never sent with `app.`'s requests; a call to `platform.` needs a preflight that fails, then meets the `Origin`, host and Fetch Metadata rules; `app.` answers 404 for `/api/platform*`   |
| 3   | A script injected into `platform.` uses an institute session   | **possible** when the admin's browser is also signed in to the app: CORS allows the platform's origin with credentials, and the refresh cookie on `api.` is sent (same site) | **closed:** the cookie is host-only on `app.`; no CORS; `same-site` refused on `/auth/*`                                                                                                                                        |
| 4   | A script injected into `app.` uses the institute session       | it can call the refresh (CORS allows its origin)                                                                                                                             | no change: the token is in memory and the refresh is one same-origin call away                                                                                                                                                  |
| 5   | A sibling host plants a cookie named like ours                 | possible for any host under `<domain>`                                                                                                                                       | unchanged (PC-8)                                                                                                                                                                                                                |
| 6   | An API answer runs as a page of the app                        | an answer would run on `api.`, which holds the refresh cookie                                                                                                                | it would run on `app.`. Today's guards hold: JSON with `nosniff` and helmet's CSP on every answer, files as attachments, images only with a token. A new test asserts `nosniff` everywhere and `attachment` on every file route |
| 7   | `Path` taken for a boundary                                    | `/auth` keeps the token out of other requests' logs, not away from scripts                                                                                                   | the same with `/api/auth`: never sent to pages (Next) or other routes                                                                                                                                                           |
| 8   | Client addresses forged (rate limits)                          | Caddy replaces `X-Forwarded-For`, `TRUST_PROXY=1`                                                                                                                            | unchanged. `X-Forwarded-Host` is read now too, and Caddy overwrites it as well                                                                                                                                                  |
| 9   | A page elsewhere posts forms to the auth routes (SMS, login)   | not stopped: a plain form needs no preflight                                                                                                                                 | refused by the Fetch Metadata rule in current browsers (C6); in every browser since the JSON-only rule (415 `JSON_REQUIRED`, `fix/auth-json-only`)                                                                              |
| 10  | Caddy misconfigured (the platform's API reachable on `app.`)   | n/a                                                                                                                                                                          | the API holds alone: host rule (C5) and host-only cookie. The proxy run probes it                                                                                                                                               |

Institute users on old phones and in-app browsers lose nothing: every new rule passes a request
that carries no Fetch Metadata. Only platform admins need a current browser (C5).

## Development and CI

- **Development:** `pnpm dev` as today; the browser calls `localhost:3000/api`, and Next forwards
  to 4000. A phone on the Wi-Fi (`DEV_LAN`) uses `http://<PC's address>:3000` and needs no CORS.
  The platform runs on `localhost:3000/platform` as today; in development the app and the platform
  share one origin, as now.
- **Playwright (every PR):** the whole suite runs same-origin through the rewrite, so every spec
  exercises `/api`, the cookie paths and the guard's same-origin rule. The API keeps port 4000 for
  its health check and for the specs' direct setup calls.
- **The proxy run (PC-7, every PR with code):** after the main suite, the same job starts Caddy
  (`caddy:2-alpine` on the host network, `web` and `api` pointed at 127.0.0.1) with the real
  `deploy/Caddyfile`, `APP_DOMAIN=app.localhost` and `PLATFORM_DOMAIN=platform.localhost`. Caddy
  serves `*.localhost` over https with its own local CA, so the cookies are Secure as in production.
  Then a few specs and a probe script run against it (Tests). About 2–3 minutes more.

## Tests

**API unit:** the platform rule's matrix (listed `Origin`; other, `null` and LAN origins; no
`Origin` with `same-origin`, `same-site`, `cross-site`, `none` and no `Sec-Fetch-Site`; a platform
host and the app's host; `DEV_LAN` on plain http); the Fetch Metadata guard; `API_PUBLIC_URL`'s
forms (`/api`, `/api/`, upper case, another path, a query) in development and production, and
production's "same origin as `WEB_PUBLIC_URL`"; the CORS rules removed from `production-env.spec.ts`
and `dev-lan.spec.ts`.

**API e2e:** `refresh.e2e-spec.ts` (`Path=/api/auth`, no `Domain`, still no cookie without
`X-Jantrik-Client`); `platform-auth.e2e-spec.ts` (`Path=/api/platform`, no `Domain`; a same-origin
GET passes; the same GET with the app's host, without Fetch Metadata, or `same-site` gets 403);
`cors.e2e-spec.ts` becomes "no CORS": an `OPTIONS` and a `GET` from any origin get no
`Access-Control-*` header; Fetch Metadata on `/auth/refresh`, `/auth/login`, `/auth/otp/request`
(403 for `cross-site` and `same-site`, normal answers without the header); the IPN address with
`/api` (`payments-account`); `nosniff` on every answer and `attachment` on the file routes.

**Web unit:** `auth-client.test.ts` and `boot-refresh.test.ts` with `/api` (the LAN cases go);
the export link keeps `/api`; the rewrite helper (on outside the image, refused in it).

**Playwright:** `API_URL` becomes `http://localhost:3000/api`; `boot-refresh.spec.ts:187` uses
`/api/auth`; `payments.spec.ts:53` expects the IPN under `/api`. A new `same-origin.spec.ts`
records every request while an owner signs in, opens the dashboard, the students list with photos
and the export page, and a platform admin opens the platform: **no `OPTIONS`, and no request to
another origin** except Turnstile and the fake SSLCommerz.

**The proxy run (Caddy):** `auth`, `session`, `boot-refresh`, `platform`, `verify` and
`institute-export` against `https://app.localhost` and `https://platform.localhost`, plus probes:

- `app.`: `/api/health` 200; `/api/platform/auth/me` 404, and the same with `/api/PLATFORM/…`,
  `/api//platform/…`, `/api/./platform/…` and `/api/%70latform/…` never 200; `/platform/login`
  redirects to `platform.`; `/login` is the web app.
- `platform.`: `/api/platform/auth/me` 401 (it reaches the API); `/api/auth/refresh`, `/api/health`
  and `/api/students` 404; `/` redirects to `/platform`.
- An `OPTIONS` with `Origin: https://evil.example` gets no `Access-Control-*` header.
- The login's `Set-Cookie`: `Path=/api/auth`, Secure, no `Domain`; the platform's:
  `Path=/api/platform`.
- HSTS on `/api` answers.

## `.env` lines (names only)

| Line                   | Where                                                 | Change                                                                                        |
| ---------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `JANTRIK_API_UPSTREAM` | `.env.example` (web), CI, perf builds                 | **new, optional**: where the rewrite sends `/api` outside the image (default the API on 4000) |
| `NEXT_PUBLIC_API_URL`  | `.env.example`, CI, Dockerfile, compose               | **removed**                                                                                   |
| `CORS_ORIGINS`         | `.env.example`, `env.ts`, compose, Playwright, Vitest | **removed**                                                                                   |
| `API_DOMAIN`           | `deploy/.env.prod.example`, compose                   | **removed**                                                                                   |
| `API_PUBLIC_URL`       | `.env.example`, compose                               | may end in `/api`; compose sets it from `APP_DOMAIN`                                          |
| `TRUST_PROXY`          | `.env.example`, Playwright                            | development value `loopback` (production keeps `1`)                                           |

Production's `deploy/.env.prod` gets **no new line** and loses `API_DOMAIN`.

## Rollout and rollback

1. **The owner approves this plan** and answers PC-1 to PC-8.
2. **One Tier C PR**, a draft: C1–C10 together, because the cookie paths and the web's address
   must change in the same merge (between them, every reload would sign people out). Two review
   rounds (the CTO review), CI green with the proxy run. The owner merges.
3. **After the merge, on the owner's PC:** in `.env`, remove `NEXT_PUBLIC_API_URL` and
   `CORS_ORIGINS` and set `TRUST_PROXY=loopback`; `pnpm build` before `pnpm e2e`; sign in once more
   in the browser. No migration, no reseed.
4. **Staging** ([staging-deploy.md](staging-deploy.md)): Step 0 is then done. Steps 1–8 with A
   records for `app.staging.` and `platform.staging.` only, `.env.prod` without `API_DOMAIN`, and
   four gate exceptions: `/api/health`, `/api/public/payments/*`, `/api/public/verify/*` and
   `/api/public/admission/*`. The last two are public by design, with limits of their own. Check:
   - a demo owner signs in; a reload keeps the session; two tabs; logout in one signs out the other;
   - the browser's network panel shows no `OPTIONS` and no other host (but SSLCommerz, Turnstile);
   - `jantrik_rt` has `Path=/api/auth` and no `Domain`; `jantrik_ps` has `Path=/api/platform`;
   - the first platform admin signs in and opens every platform page;
     `https://app.staging.<domain>/api/platform/auth/me` is 404,
     `https://platform.staging.<domain>/api/auth/refresh` is 404, `/platform` on `app.` redirects;
   - the verification page, an export download, a sandbox payment (its return and its IPN), and the
     uptime monitor on `/api/health`.
5. **Measure.** An interleaved A/B of `main` against the plan C build on the six budget pages,
   as design.md → Performance budget says. On localhost it shows the preflights only: the second
   connection's DNS and TLS cost nothing there. So also time the first `/api/auth/refresh` on
   staging from a phone on Dhaka mobile data.
6. **Production** later takes the same files. No sessions to carry: nothing runs there yet.

**Sessions that exist at the cut-over.** Browsers keep the old cookies (on `api.<domain>` with
`Path=/auth` and `/platform`; in development on `localhost` with `Path=/auth`). They are never sent
to `/api/…` and expire by themselves (30 days, 8 hours). The hint cookie makes the first page load
try a refresh; it gets 401, and the person lands on the sign-in page once, with no error screen.
Their old session rows simply expire. Carrying sessions over would need the refresh token in a
place scripts can read, or a cross-origin bridge: not worth it before launch (PC-6).

**Rollback.** Revert the merge, deploy the previous `IMAGE_TAG` with the previous Caddyfile (both
in git at that commit), put the `api.` A record and `API_DOMAIN` back. Everyone signs in once more.
No migration and no Redis change, so no data step. Payments started meanwhile settle through the
reconciliation.

## Why Tier C

Auth and sessions (cookie paths, everyone signs in once, CORS, the Fetch Metadata rule); the
platform super-admin (its guard); deploy files (Caddyfile, compose, Dockerfile); CI (the workflow's
environment and the proxy run); `.env` lines removed and one added.

## Risks

| Risk                                                                                   | Cover                                                                                              |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A wrong cookie path: the cookie never reaches the refresh, every reload signs out      | the whole Playwright suite runs through `/api`; the proxy run with real https; staging's checklist |
| A Caddy ordering mistake exposes the platform's API on `app.`                          | the API refuses it alone (C5) and the cookie is not there; the proxy run's probes                  |
| A platform admin's browser sends no Fetch Metadata                                     | a clear 403 and message; the browsers listed in platform.md; PC-4's alternative                    |
| A platform page later gets `Referrer-Policy: no-referrer` (`Origin: null` on POSTs)    | the note in platform.md; the platform specs would fail                                             |
| Next's rewrite hides a difference from Caddy (Host, 30 s, encoding)                    | `TRUST_PROXY=loopback`; the proxy run uses the real Caddyfile; long downloads are checked there    |
| An API route someday serves user content inline, now on the app's origin               | `nosniff` and `attachment` tests; reviewers check new file routes                                  |
| A web page or route handler added under `/api` is never reached                        | the rule in auth.md; Caddy's routing makes it fail visibly in the proxy run                        |
| The owner's `.env` keeps `TRUST_PROXY=false`: platform pages answer 403 in development | the after-merge list (Rollout, step 3)                                                             |
| No configuration-only way back (PC-1)                                                  | a revert is one merge with no data step; nothing in production yet                                 |
| Payments in flight at a cut-over                                                       | the reconciliation settles them; only sandbox stores exist                                         |

## Effort

About 4–5 working days for one agent, plus the review rounds:

- the API (cookies, guard, CORS removed, Fetch Metadata, `API_PUBLIC_URL`) with tests: 1–1.5 days;
- the web (C1, C2) with unit tests: half a day;
- Playwright changes and `same-origin.spec.ts`: half a day;
- Caddyfile, compose, Dockerfile, examples and the CI proxy run: 1 day;
- docs: half a day; the perf A/B: half a day.

The owner or the CTO: the staging checklist above, about an hour.

## Decisions for the owner

**Owner's answers (7 Dec 2026): the recommended option for every row.** One shape everywhere
(PC-1); strip `/api` in Caddy (PC-2); CORS off (PC-3); refuse platform requests with neither
`Origin` nor `Sec-Fetch-Site` (PC-4); Fetch Metadata on `/auth/*` and `/platform/*` (PC-5); remove
`api.` at once, everyone signs in again (PC-6); the Caddy proxy run in CI (PC-7); the same cookie
names with `Path=/api/auth` and `/api/platform`, host-only (PC-8).

| #    | Decision                                                     | Recommended                                                                                                                                                                                                                        | Alternative                                                                                                                                                                                      |
| ---- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PC-1 | One shape or two                                             | **One shape everywhere:** the browser always reaches the API at its own origin's `/api` (Caddy on servers, Next's rewrite in development and Playwright). Constant cookie paths, no `NEXT_PUBLIC_API_URL`, no setting to get wrong | A setting (`API_BASE_PATH`; empty = two origins as today). Keeps SG-2's alternative and a configuration-only rollback, but two modes to test forever and one more line production must get right |
| PC-2 | Where `/api` is removed                                      | **In Caddy** (`handle_path`, `uri strip_prefix`): the API's routes, its path-mounted readers, health checks, tests and the receiver stay as they are                                                                               | Nest's `setGlobalPrefix('api')`: the API knows its prefix, but every route, test, health check and hand-mounted path changes                                                                     |
| PC-3 | CORS                                                         | **Off entirely:** no browser needs it; it closes threat 3; a test proves no `Access-Control-*` header                                                                                                                              | Keep today's allowlist of our two origins: harmless for them, but a script on `platform.` could still call the app's API with credentials                                                        |
| PC-4 | Platform requests with neither `Origin` nor `Sec-Fetch-Site` | **Refused** (fail closed); admins need Chrome or Edge 76+, Firefox 90+ or Safari 16.4+                                                                                                                                             | Accept such a GET on the platform's host when it carries `X-Jantrik-Client: platform`: safe only while CORS is off (PC-3), since no other origin can send that header                            |
| PC-5 | Fetch Metadata on `/auth/*` and `/platform/*`                | **Yes:** refuse `cross-site` and `same-site`; no header passes                                                                                                                                                                     | No: rely on SameSite=Strict and `X-Jantrik-Client` as today; leaves form posts to the code and login routes open                                                                                 |
| PC-6 | The `api.` host and existing sessions                        | **Remove `api.` at once**; everyone signs in again once (nothing in production yet; SG-3 as recommended)                                                                                                                           | Keep a reduced `api.` for 2 days (only `/public/payments/*` and `/health`, 404 elsewhere so old cookies are useless): needed only if plan C lands after real payments exist                      |
| PC-7 | Proof through a real proxy in CI                             | **A Caddy run in the Playwright job** (the real Caddyfile on `*.localhost`, a few specs and probes, about 2–3 minutes)                                                                                                             | Build the production images and run the compose stack in CI (most faithful, also covers the image builds CI skips today, about 10–15 minutes more); or none (staging is the first real test)     |
| PC-8 | Cookie names and paths                                       | **Same names, `Path=/api/auth` and `/api/platform`, host-only:** the refresh token travels only to the auth routes, never with page loads                                                                                          | `__Host-jantrik_rt` on `Path=/`: no sibling host can plant a cookie with that name, but the token goes with every request to the origin, pages included                                          |

## Open questions

- Does any platform admin use a browser older than the ones in PC-4 (for example an old iPhone
  stuck on iOS 15)? **Owner (7 Dec 2026): no; the platform admins all use current browsers.**
- Is an admission form embedded on another site (a school's own website) planned? It would need a
  narrow CORS for `/api/public/admission/*` (C4). **Owner (7 Dec 2026): not for now; schools link
  to the hosted form. If it is ever needed, it gets its own plan.**
- Login CSRF (C6): the build checks whether a cross-site form's answer can set the refresh cookie
  today. If it can, that is a finding about today's code too, reported on its own. **Owner (7 Dec
  2026): report any problem found to the owner separately and at once.** **Closed (7 Dec 2026):**
  it could (the API parsed urlencoded bodies, `client` defaulted to `web`, and the answer set
  `jantrik_rt`); C6 closes it in browsers that send Fetch Metadata, and the follow-up PR
  `fix/auth-json-only` ("JSON-only sign-in routes", the owner's decision) in every browser:
  `/auth/*` and `/platform/*` accept only `application/json` (415 `JSON_REQUIRED`;
  [auth.md](../auth.md) → Requests from other sites).
- The production domain itself is not chosen yet; nothing here depends on it.
