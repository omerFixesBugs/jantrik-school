# Attendance devices and staff attendance

ZKTeco fingerprint, card and face machines send their punches to Jantrik over the internet. A
student's punches give their arrival time, the day's register at the cutoff and optional entry
and exit SMS; a staff member's give their in and out times. Module `ATTENDANCE` (no separate
module). Built in step 11; the approved plan is [plans/step-11.md](plans/step-11.md), open
decisions are [decisions-pending.md](decisions-pending.md) #39 onwards, later work is in
[backlog.md](backlog.md). Hikvision face and card terminals post their access events to the same
receiver (phase 2 item 10a, below, "Hikvision terminals").

No real device has been tested yet: everything was built against the simulator. See
"Verify on the real device" at the end.

Which devices work, and what to check before buying one: [devices-supported.md](devices-supported.md).

## How it fits together

```
ZKTeco device ──HTTP (plain)──▶ device receiver :4080   (apps/api/src/ingest, login jantrik_ingest_app)
                                  │ serial number → device and institute, only inside the ingest_* functions
                                  │ ATTLOG lines parsed; every other upload drained and dropped
                                  ▼
                           device_punches (raw, immutable)  +  BullMQ job "process-punches" {tenantId}
                                                                      │
API devices worker ── TenantJobRunner.run(tenantId) ◀─────────────────┘
   ├─ each punch's outcome; students: entry/exit SMS, today's DEVICE register kept up to date
   ├─ staff: staff_attendance_days (in, out, late, early)
   ├─ every minute ("devices-tick"): leftover punches, then the cutoff → registers + absent SMS
   └─ 00:40 daily ("expire-punches"): punches and commands past retention
```

- The receiver is a separate Nest application: its own port, its own process in production, its
  own database login. It has no JWT, guards, CORS, cookies or tenant context, and never touches
  the API's `PrismaService` or `Db`.
- The institute in a job comes from the database's answer for the serial number, never from the
  request.
- Admins manage devices, device IDs, reviews and staff days through the normal API (OWNER/ADMIN,
  module ATTENDANCE).
- A device without ADMS (no serial number) never talks to the receiver: its log file is uploaded
  instead, and stored by one database function under the admin's signed request context (below,
  "Importing a log file").
- A card kiosk (a device of kind KIOSK, no serial number) never talks to the receiver either: its
  page sends the taps to the API, which stores them as the kiosk's punches under the operator's
  signed request context and queues the same job (below, "Card kiosk").
- A Hikvision terminal (no serial number) posts each event to `/hik/<key>` on the receiver, with
  digest authentication; the key's hash takes the serial number's place in the database's
  answer, and the same job follows (below, "Hikvision terminals").

## Where the code lives

- **The receiver** (protocol, limits, startup check):
  [`apps/api/src/ingest`](../apps/api/src/ingest), started by
  [`ingest-main.ts`](../apps/api/src/ingest-main.ts) in production or by the API's
  [`api.bootstrap.ts`](../apps/api/src/api.bootstrap.ts) in development. The API loads the
  receiver's code only when it runs it (`INGEST_IN_PROCESS`): importing it validates the
  receiver's environment, which a production API does not have. Hikvision terminals:
  `hik.controller.ts`, `hik.service.ts`, `hik-digest.ts` (the digest header and challenge),
  `hik-body.ts` (the body stream and its parts).
- **Devices, the punch feed, reviews, alerts, device IDs, processing, the cutoff, retention, the
  card kiosk's API:** [`apps/api/src/devices`](../apps/api/src/devices). Arrivals from punches (take screen, today
  report, cutoff):
  [`device-arrivals.service.ts`](../apps/api/src/attendance/device-arrivals.service.ts).
- **Staff attendance API:** [`apps/api/src/staff-attendance`](../apps/api/src/staff-attendance).
- **Pure rules, unit-tested:** [`devices.ts`](../packages/shared/src/devices.ts) (protocol, time,
  flags, IDs, arrival, cutoff, SMS text),
  [`device-people.ts`](../packages/shared/src/device-people.ts) (default IDs, CSV import),
  [`kiosk.ts`](../packages/shared/src/kiosk.ts) (the kiosk's direction, repeat and tap time),
  [`device-log.ts`](../packages/shared/src/device-log.ts) (reading a device log file, its rows'
  groups),
  [`person-cards.ts`](../packages/shared/src/person-cards.ts) (card numbers, the cards CSV),
  [`staff-attendance.ts`](../packages/shared/src/staff-attendance.ts) (staff day and month),
  [`hikvision.ts`](../packages/shared/src/hikvision.ts) (a Hikvision event: which count, the
  ID, the time, the verify mode and the direction).
  Request and response shapes:
  [`devices-api.ts`](../packages/shared/src/devices-api.ts),
  [`staff-attendance-api.ts`](../packages/shared/src/staff-attendance-api.ts).
- **The simulator:** [`packages/device-sim`](../packages/device-sim) (a Hikvision terminal:
  `src/hikvision.ts`).
- **Tables, roles, the ingest functions:** migrations `20261029000000_devices` to
  `20261029020000_staff_attendance` in
  [`packages/db/prisma/migrations`](../packages/db/prisma/migrations), and
  `20261227103847_device_brand_hikvision` and `20261227104000_hikvision_receiver` for Hikvision
  terminals; described in
  [database.md](database.md) → Devices and Staff attendance.
- **Screens:** [`/attendance/devices`](<../apps/web/src/app/(app)/attendance/devices>) (devices,
  setup guide, live feed, alerts, addresses), its `people` page (device IDs) and its `import`
  page (a device log file),
  [`/attendance/cards`](<../apps/web/src/app/(app)/attendance/cards>) (RFID cards, below),
  [`/attendance/staff`](<../apps/web/src/app/(app)/attendance/staff>), device cards in the
  attendance settings, the today page, the take screen and a dashboard alert. Components:
  [`components/devices`](../apps/web/src/components/devices),
  [`components/staff-attendance`](../apps/web/src/components/staff-attendance).
- **Demo data:** [`demo-devices.ts`](../packages/db/src/seed/demo-devices.ts);
  [demo-accounts.md](demo-accounts.md) → Devices.

## The protocol

The receiver speaks ZKTeco's push protocol (ADMS / iclock), version 2.x, over plain HTTP. It was
written from ZKTeco's documents, ZKTeco's own iclock server and Java demo, and open-source servers
tested on hardware (sources below). The 3.x access-control firmware (`/iclock/registry`,
`/iclock/push`, `rtlog`) is not supported; the handshake records the `pushver` a device sends, so
we can see which one it speaks.

**Sources:**

- ZKTeco, "Attendance PUSH Communication Protocol", Doc V3.7 (2020-03-25, push 2.4.1):
  [archived copy](http://web.archive.org/web/20260211090505/https://www.scribd.com/document/604032067/Attendance-PUSH-Communication-Protocol-20200325).
- ZKTeco, "PUSH SDK Communication Protocol" Ver 2.0.1 (2011):
  [archived copy](http://web.archive.org/web/20260504083947/https://www.scribd.com/document/695654988/PUSH-SDK-Communication-Protocol-V2-0-1).
- ZKTeco's early Django iclock/ADMS server:
  [yongming/iclock-python](https://github.com/yongming/iclock-python) (`mysite/iclock/devview.py`,
  `models.py`).
- ZKTeco's PushSDK Java demo: [ftorino/attendance_java](https://github.com/ftorino/attendance_java)
  (`pushsdk/process/UploadProcess.java`, `DownloadProcess.java`, `PushCommServlet.java`).
- A transcription of the 2.x document:
  [docs.nufaza.com, archived](http://web.archive.org/web/20240913213844/https://docs.nufaza.com/docs/devices/zkteco_attendance/push_protocol/).
- Implementations tested on hardware: [s0x90/zkteco-adms](https://github.com/s0x90/zkteco-adms),
  [misaalanshori/admsjs `PROTOCOL.md`](https://github.com/misaalanshori/admsjs/blob/main/PROTOCOL.md).

| Request                                                                                                                        | Answer                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /iclock/cdata?SN=…&options=all&pushver=…` (handshake)                                                                     | `GET OPTION FROM: <SN>`, `ATTLOGStamp=<last stored, or None>`, `OPERLOGStamp=9999`, `ATTPHOTOStamp=9999`, `ErrorDelay=60`, `Delay=30`, `TransTimes=00:00;14:05`, `TransInterval=1`, `TransFlag=TransData AttLog`, `TimeZone=<the institute's offset>`, `Realtime=1`, `Encrypt=None`. Without `pushver`: the old names `Stamp`, `OpStamp`, `PhotoStamp` |
| `GET /iclock/cdata` without `options=all`                                                                                      | `OK`                                                                                                                                                                                                                                                                                                                                                   |
| `POST /iclock/cdata?SN=…&table=ATTLOG&Stamp=…`                                                                                 | Lines `PIN⇥time⇥state⇥verify⇥…` parsed and stored, then `OK: <non-blank lines received>` (duplicates and rejected lines included, so the device moves on). The `Stamp` is stored for the next handshake                                                                                                                                                |
| `POST /iclock/cdata` with any other `table` (OPERLOG, BIODATA, ATTPHOTO, IDCARD, ERRORLOG…) or `FPImage`; `POST /iclock/fdata` | Read off the socket without being parsed, stored, queued or logged, then `200 OK`: any other status makes a device send it again forever                                                                                                                                                                                                               |
| `GET /iclock/getrequest?SN=…&INFO=…` (every 30 s)                                                                              | Up to 20 waiting commands, one per line, `C:<seq>:DATA UPDATE USERINFO PIN=<id>⇥Name=<name>` or `C:<seq>:DATA DELETE USERINFO PIN=<id>`, or `OK`. Only to an address the device trusts. From `INFO` only the firmware and the user count are kept                                                                                                      |
| `POST /iclock/devicecmd?SN=…`                                                                                                  | Lines `ID=<seq>&Return=<code>&CMD=…`: 0 is done, anything else failed with its code (e.g. −1002 "not supported"); then `OK`. Only from an address the device trusts; from any other address the body is drained unread (up to 64 KB, then the connection is closed)                                                                                    |
| `GET /iclock/ping`                                                                                                             | `OK`                                                                                                                                                                                                                                                                                                                                                   |
| Any other path, and any method but GET and POST                                                                                | `404 Not Found` (a HEAD on getrequest would otherwise mark commands sent that never left)                                                                                                                                                                                                                                                              |

- **Every answer** is `text/plain; charset=utf-8` with a `Content-Length` (no chunking),
  `Cache-Control: no-store` and the `Date` header in GMT, which the protocol requires (devices set
  their clock from it). No ETag, no `X-Powered-By`.
- **Refusals:** `400 ERROR` for a serial number that is not `^[A-Za-z0-9]{6,32}$`, `403 ERROR`
  for a refused serial, `429 ERROR` with `Retry-After` over a limit, `413 ERROR` for an ATTLOG
  upload too large, `500 ERROR` for anything else. An answer given before the request's body has
  fully arrived closes the connection, so nobody can make the server read a huge body.
- **The handshake's stamp** is sent only when it is a positive whole number; otherwise `None`.
  Never `0`, which asks the device for its whole history again. `TimeZone` is in hours (minutes
  for a zone that is not on the hour).
- **The handshake asks for attendance only** (`TransFlag=TransData AttLog`): no users,
  fingerprints, faces or photos. Devices that send them anyway are drained, as the table says.
- **Commands** carry only `PIN` and `Name`, never card, password or privilege fields, so a push
  can never wipe a card or demote a device admin. The name is the person's English name in
  printable ASCII, at most 24 characters (devices cannot draw Bangla), else the student code, else
  the ID; a tab or line break can never reach a device, so a name cannot add a field or a second
  command (`deviceDisplayName`, and a CHECK on `device_commands.payload`).
- **A command's life:** PENDING → SENT (by getrequest; sent again if unanswered for 5 minutes, at
  most 5 times, then FAILED) → DONE or FAILED by the device's answer. Only that device's own
  commands can be answered.

## Security model

### What a serial number proves

The protocol identifies a device only by its serial number, sent in clear over plain HTTP. Anyone
who learns a registered serial number can post punches as that device. So:

- every punch is checked as it arrives and may be flagged (below); a flagged punch never sends an
  SMS;
- only device IDs mapped to a person count; at most one entry and one exit SMS per student per
  day, only for real-time punches, inside 90 % of the daily SMS cap;
- no register is closed by the device while more than half of a section's active students are
  missing;
- commands, which carry names, go only to an address the device trusts.

Nothing secret travels on the link: no tokens, and no names except the ones on the device's own
screen. Hikvision terminals can use HTTPS on 443 through Caddy (below, "HTTPS through Caddy");
ZKTeco devices speak plain HTTP to the receiver's port.

### What a Hikvision key and password prove

A Hikvision terminal is named by a secret instead of a serial number (P2-10.3, P2-10.14): the key
in its URL (`/hik/<key>`, 128 random bits) picks the device, and HTTP Digest (MD5, `qop="auth"`,
realm `Jantrik`) with a user name and password Jantrik made proves the caller knows the password
without sending it. Details: below, "Hikvision terminals".

- **The key alone, or the password alone, gives nothing:** every request needs both. Someone who
  has both (from the terminal's own web page, say) can post as the terminal from anywhere; then
  the serial number's defences above apply (`NEW_IP`, no SMS from an untrusted address, the
  limits), and "new key" replaces all three at once.
- **Stored: only hashes.** The key's SHA-256 (a 128-bit random key cannot be guessed back) and
  HA1 = MD5(user:Jantrik:password), which answers any challenge as the password would, so it is
  kept like one: the app's login cannot read either column, the Prisma client omits them, the
  exit export leaves them out, no log or audit carries them, and only the receiver's two definer
  functions read them, checking the response with Postgres `md5()`, so HA1 never leaves the
  database ([database.md](database.md) → Devices). The password is 16 random letters and digits,
  far beyond an offline search of a captured response.
- **No replay.** A nonce lives 2 minutes, is bound to the key it was issued for, and each use must
  raise its `nc` (Redis, no `.env` secret). A captured request cannot be sent again. The `nc`
  moves only once the database has accepted the response, so someone reading the traffic cannot
  push it up with a made-up response and lock the terminal out of its nonce; a replay gets a
  fresh nonce and is not counted, so a terminal that reuses an `nc` never gets its address (and
  the institute's other devices behind it) braked.
- **Not covered: the body.** `qop="auth"` signs the method and path, not the body: over plain HTTP
  (port 4080) someone on the network path who holds back the terminal's request can send its
  authorization once with another body. HTTPS on 443 (10b) closes this; the source-address trust
  still applies either way.
- **An outsider learns nothing from the answers:** a wrong key and a wrong password get the same
  401, after the same drain and one database call each (P2-10.16); only the log line tells them
  apart. A key's form that cannot be one gets 404, as an unknown path.

### The receiver, its process and its database login

- **Own process.** `node apps/api/dist/ingest-main.js` in production; inside the API process in
  development (`INGEST_IN_PROCESS`, on by default outside production). Port `INGEST_PORT` (4080).
  No JSON body parser: the controller reads each body itself, within the limits below.
- **Own variables.** The receiver validates only its own environment
  ([`ingest-env.ts`](../apps/api/src/config/ingest-env.ts)): `NODE_ENV`, `DATABASE_INGEST_URL`
  (required), `REDIS_URL`, `QUEUE_PREFIX`, `INGEST_PORT`, `INGEST_TRUST_PROXY` and the limits.
  In production give it only these: never the API's logins or secrets (`DATABASE_URL`,
  `DATABASE_PLATFORM_URL`, `DATABASE_LOGIN_URL`, `JWT_ACCESS_SECRET`, `OTP_PEPPER`,
  `PLATFORM_TOTP_KEY`), so code run
  in the receiver finds no login that can choose an institute and no key that signs sessions
  ([decisions-pending.md](decisions-pending.md) → Deployment requirements). The setup guide's
  `INGEST_PUBLIC_HOST` and `INGEST_PUBLIC_PORT` belong to the API, which refuses to start in
  production without the host (or with localhost or 0.0.0.0).
- **Own login.** `DATABASE_INGEST_URL` logs in as `jantrik_ingest_app`, which can read no table
  and run only six `SECURITY DEFINER` functions owned by `jantrik_ingest`: `ingest_resolve`,
  `ingest_store_punches`, `ingest_take_commands`, `ingest_command_results`, and for Hikvision
  terminals `ingest_hik_resolve` and `ingest_hik_store_events`. None takes a tenant or device
  id: each takes the serial number (a Hikvision one: the key's hash and the digest's fields),
  finds and locks the device itself, and scopes every query by that device. Details:
  [database.md](database.md) → Devices.
- **Own Redis user.** In production the receiver logs in to Redis as `jantrik_ingest` (and
  refuses any other user): its own keys (`ingest:*`, `rl:ingest-*`) and the `devices` queue only,
  no Pub/Sub, no dangerous, SCRIPT or FUNCTION commands and no listing of the keyspace, so code run
  in it cannot queue a job the worker trusts on another queue
  ([deploy.md](deploy.md) → Redis users).
- **Startup check.** The receiver refuses to start unless its login can run `ingest_resolve`,
  cannot read `students` or `device_punches` (so `DATABASE_URL` pasted by mistake fails), runs
  with the 5 s statement limit, and is not a superuser, BYPASSRLS, REPLICATION or CREATEROLE, nor
  able to become such a role
  (the same check as the API's logins, [database.md](database.md) → Database roles): a check
  that answers otherwise stops the start at once. A check that fails (the database not reachable
  yet, or not migrated yet, e.g. 42501: the e2e run starts the API before its global setup
  migrates the e2e database) is asked again after 1, 2, 4 and 8 s, then every 15 s, about 3
  minutes in all, with one log line each naming the error's codes; still failing, the start
  fails. Each check has 10 s to answer: a database that accepts the connection and never answers
  counts as a failed check (`StartupCheckTimeout`), so the start fails within about 6 minutes
  instead of hanging. The receiver's pool (at most 10 connections) also gives up getting a
  connection after 10 s: opening one, and waiting for a free one, so with more than 10 device
  calls in flight a request that waits longer fails with 500 and the device sends it again. TCP
  keep-alive probes an idle connection after 30 s. Every statement stops after 5 s (decision #79,
  `statement_timeout` sent by the pool and set on the role): the largest upload (10 000 lines)
  takes about 2 s to store, and one cut by the limit stores nothing (one statement, rolled back),
  so the device's resend stores each punch once. Inside the API (development, e2e) the API is already listening meanwhile and
  the receiver comes up once the check passes; a receiver that finally refuses stops the API too.
- **Code scan.** [`ingest-isolation.spec.ts`](../apps/api/src/ingest/ingest-isolation.spec.ts)
  fails if receiver code imports the API's database access, or if anything outside the receiver
  provides its login; the receiver's e2e test checks that the running receiver has none of the
  API's database access.
- **Logs** carry the serial number (once validated), the address, a refusal's reason and error
  names and codes. Never a body, a query string, headers or an error's message (a CHECK's
  message repeats the row).

### Biometric data never lands anywhere

The owner's rule: fingerprint templates, face data, photos and user info (passwords, cards) from a
device are never stored, queued or logged.

- Only `table=ATTLOG` is parsed, and only four fields of each line are kept: the device user id,
  the time, the in/out state and the verify type. Work codes, temperature, mask and any other
  field are dropped.
- Every other upload is read off the socket and thrown away unseen (and the handshake asks the
  device not to send them).
- The test "biometric data never lands anywhere" in
  [`devices-ingest.e2e-spec.ts`](../apps/api/test/devices-ingest.e2e-spec.ts) sends fingerprint,
  face, photo and user-info payloads (and extra ATTLOG fields) carrying a sentinel string, then
  searches every text, json and bytea column of the database (as the owner role, with and
  without the institute's context), every Redis key (BullMQ jobs included) and everything logged
  (Nest logger and `console`, Buffers included), in plain, base64 and hex. Planted leaks prove the
  search works.
- A Hikvision event: only the person's ID, the time, the event codes and `attendanceStatus` are
  read; names, card numbers, temperatures, picture URLs and pictures are never read (a picture
  part is drained unseen). The same test in
  [`devices-ingest-hik.e2e-spec.ts`](../apps/api/test/devices-ingest-hik.e2e-spec.ts) posts them
  with a sentinel, in JSON, XML and multipart with a picture, and also looks for the terminal's
  key and password everywhere (the shared search: `test/support/leaks.ts`).

### Limits

Every request passes the first five checks in this order, and the first that fails answers; the
body limits follow. Counts are per minute unless shown, kept in Redis, and configurable.

| Check                                                                                              | Default                            | Variable                          |
| -------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------- |
| Requests from one address                                                                          | 1200                               | `INGEST_PER_IP_PER_MIN`           |
| An address that sent refused serials: 429 with no database call                                    | 30 refusals per 10 min             | `INGEST_REFUSED_PER_IP_PER_10MIN` |
| The serial number's form (400, no database call)                                                   | `^[A-Za-z0-9]{6,32}$`, upper-cased |                                   |
| One serial number from one address                                                                 | 300                                | `INGEST_PER_DEVICE_PER_MIN`       |
| One serial number from all the addresses it does not trust, together (checked before the database) | 1200                               | `INGEST_PER_DEVICE_ALL_PER_MIN`   |
| ATTLOG body (413)                                                                                  | 512 KB and 10 000 lines            | `INGEST_MAX_ATTLOG_BYTES`         |
| Other uploads drained, then the connection is closed                                               | 2 MB                               | `INGEST_MAX_DRAIN_BYTES`          |
| A devicecmd body (413)                                                                             | 64 KB                              |                                   |
| A devicecmd body from an address the device does not trust: drained, then the connection is closed | 64 KB                              |                                   |
| Server: headers / whole request / idle connection / connections at once                            | 10 s / 30 s / 5 s / 1000           |                                   |

- **"An address"** is an IPv4 address, or an IPv6 address's /64 (one home or host usually holds
  a whole /64, so single addresses would be trivial to rotate). The full address still goes to
  the database and the logs. IPv4-mapped IPv6 (`::ffff:a.b.c.d`) counts as plain IPv4.
- **The per-address share** means requests from elsewhere can never use up the real device's
  share.
- **The untrusted budget** stops an attacker from multiplying shares by rotating addresses. It is
  charged only for addresses the device does not trust, after `ingest_resolve` answers, so
  outsiders can never starve a trusted device. Once it is spent, an address is refused before
  any database call unless Redis remembers it as trusted (`ingest:trusted:<SN>:<address>`, set
  when the database said so, renewed on each request, 7 days). So a flood records no addresses
  and touches no device. The one case this refuses a trusted device: it has not called for 7 days
  and comes back while others keep the budget spent; it gets through in the first minute they
  pause. Whether an address is trusted is always the database's answer; the Redis mark only
  skips the early check. Revoking an address does not clear its mark, so for up to 7 days after
  its last trusted request a revoked address (an IPv6 one: its whole /64) still skips the early
  check; after `ingest_resolve` it is charged to the budget like any untrusted one, refused once
  the untrusted budget is spent, and it gets no commands.
- **Behind a proxy**, `INGEST_TRUST_PROXY` decides which address is the client's (Express
  `trust proxy`). Use the proxy's exact address (production: Caddy's, "HTTPS through Caddy"
  below). In production the receiver refuses anything but `false` or exact addresses: with
  `true`, a hop count or a range, a direct caller could claim any address, including a
  school's trusted one. The default `false` is right when devices connect directly.
- **Hikvision terminals** share the first two checks (one count per address and one refusal
  brake for both brands), then have the same limits per key instead of per serial number, with
  the digest's checks between them (below, "Hikvision terminals → The endpoint"); a body is
  capped at `INGEST_MAX_DRAIN_BYTES` (413 past it), its event part at 64 KB.

### Source addresses and trust

Every request records the address it came from against the device (`device_source_ips`).

- **The first address** a device ever calls from is trusted automatically only if that first
  contact comes within **24 hours of the device's registration** and the device has no trusted
  address yet. Otherwise it is recorded untrusted, like every later new address, and an admin
  trusts it: from the setup guide ("Is this your institute's internet connection? Yes, trust
  it"), the alert or the device's address list. This narrows the race where someone who knows a
  serial number connects before the real device.
- **Trusting** an address (`POST /attendance/devices/:id/ips/:ipId/trust`, audited) lets commands
  go to it and marks its unreviewed `NEW_IP` punches OK. **Revoking** (`…/revoke`, audited) stops
  commands and flags its new punches `NEW_IP` again; past punches keep their review. (The Redis
  trusted mark is not cleared: it only skips the early budget check, see Limits; trust and
  command delivery are decided by the database on every request.) The list
  shows each address with first and last seen, punch count, and who trusted it (or
  "automatically").
- **Commands and their results go only through a trusted address**, enforced in the database:
  `ingest_take_commands` returns nothing and `ingest_command_results` changes nothing for any
  other address. Knowing a serial number is not enough to read a device's names or to fake its
  answers. After an ISP changes a school's address, commands and entry SMS wait until an admin
  trusts the new one; the alert says so.
- **Untrusted addresses are capped at 50 per device.** A new one evicts the least recently seen
  untrusted one, so nobody can fill the list and stop the school's real new address from being
  recorded. Trusted addresses are never deleted.
- **Known limit:** the real device re-records its address on every poll (every 30 s), so only a
  sustained flood of 50 or more new addresses per poll interval keeps it out of the list. While
  that lasts, the admin cannot trust the school's new address, and sees the NEW_IP alerts. The
  escape: switch the device off and register its serial number again (a new device row starts
  with no addresses and a fresh 24-hour window). The new row trusts its first caller
  automatically, and while the flood lasts that could be the attacker: check the address list
  afterwards and revoke anything that isn't the institute's. Protecting some rows from eviction
  was rejected: an attacker could pin 50 rows and recreate the "can never be recorded" problem.

### HTTPS through Caddy (Hikvision terminals)

In production Caddy serves the device host (`DEVICE_HOST`) on 443 with a Let's Encrypt
certificate and sends only `/hik/*` on to the receiver, its path as sent (the digest is checked
against it); anything else there, ZKTeco's `/iclock/*` included, is Caddy's own 404
([deploy.md](deploy.md) → Attendance devices). ZKTeco devices, and terminals that cannot do
HTTPS, keep plain HTTP on 4080, straight to the receiver: the only HTTP port for terminals (port 80
only redirects to HTTPS).

- **The source address** a request records, and that trust, the brake and the limits count, is
  the terminal's own, from Caddy's `X-Forwarded-For`: Caddy replaces any the terminal sent, and
  the receiver believes the header only on a connection from Caddy's fixed address on their own
  network (`INGEST_TRUST_PROXY=172.29.80.2`). On 4080 the header is never believed, so a direct
  caller cannot claim a school's trusted address.
- **What HTTPS adds:** the key, the digest and the body are encrypted on the way, so nobody on the
  path reads the key or swaps the body (`qop="auth"` does not sign the body). The certificate is a
  public one, so a terminal that checks certificates accepts it.
- Caddy refuses bodies over 4 MB; the receiver's own limits follow (above). No HSTS on that host,
  and Caddy logs no path and no request header ([deploy.md](deploy.md) → HTTPS).

### Punch flags and review

`device_punches.flags` (CHECK: a subset of these):

| Flag              | When                                                                                          | Effect                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `NEW_IP`          | uploaded from an address the device does not trust (the address is kept in `source_ip`)       | counts, no SMS, alert                                                                  |
| `OUTSIDE_HOURS`   | punch time outside the institute's device hours (setting, default 05:00–20:00, end inclusive) | counts, no SMS                                                                         |
| `BURST`           | more than N punches of this device stamped in the same minute (setting, default 60, 10–240)   | **held**: does not count until an admin accepts it; no SMS even then                   |
| (dropped)         | beyond 5 × N in that minute                                                                   | not stored; counted on the device (`last_flood_at`, `last_flood_dropped`), FLOOD alert |
| `CLOCK_CORRECTED` | the device's measured clock error was subtracted                                              | none                                                                                   |
| `CLOCK_FUTURE`    | more than 5 minutes ahead of when it arrived, even after correction                           | time set to arrival, no SMS                                                            |
| `STALE`           | its day is more than 7 days before the day it arrived                                         | shown only, never applied                                                              |

- A punch already stored (same device, ID and device time) is a duplicate: counted, not stored
  again, and not counted against the per-minute cap twice.
- **Review** in the live feed (`POST /attendance/devices/punches/:id/review`, audited as
  `device_punch`): **OK** ("looks right", clears it from review), **ACCEPT** (only a `BURST`
  punch: it counts from now), **REJECT** (it stops counting). Any punch may be reviewed again;
  the last decision wins.
- A review that changes whether a punch counts rebuilds that person's day at once: a staff day
  unless it is MANUAL (no punch left: a DEVICE day becomes ABSENT); with auto-mark on, a
  student's DEVICE record on today's DEVICE register (left ABSENT: the absent SMS through the
  usual pipeline, once by its dedupe key). A review never sends an entry or exit SMS. Before the
  cutoff nothing is stored yet: the arrivals are computed from the punches that count, so the
  review shows at once.
- The "flagged" filter and the NEW_IP and HELD alerts look back **7 days**.

### Alerts

On the devices screen and the owner's and admin's dashboard, for active devices
(`GET /attendance/devices/alerts`; ADMS devices, a Hikvision terminal for all but OFFLINE, and a
card kiosk for FLOOD and HELD only):

- **OFFLINE:** not seen (or never connected) for more than 10 minutes, on a working day, from an
  hour before the earliest start (any active shift's, or "school starts at") until the staff
  office end. Never for a card kiosk (it is closed after the gate hours), nor for a Hikvision
  terminal until we know it sends heartbeats in listening mode (P2-10.21): a quiet one is not
  necessarily off, so its pill says "No event lately" (grey) rather than "Offline".
- **NEW_IP:** an untrusted address that sent punches in the last 7 days, with "trust".
- **FLOOD:** punches dropped in the last 24 hours.
- **HELD:** unreviewed `BURST` punches of the last 7 days.
- **CLOCK:** the device's clock is 2 minutes or more off.

### Serial numbers

- A serial number can be **active in one institute only** (a partial unique index across
  institutes). Adding one that is taken anywhere answers 409 `SERIAL_TAKEN` "This serial number
  can't be added; contact Jantrik", never saying where.
- A device is switched off, never deleted (its punches stay). The serial number of a device that
  has ever connected cannot be changed (409 `SERIAL_LOCKED`): add the new hardware as another
  device.
- **Squatting:** someone could register another school's serial number first. The real school
  then sees "contact Jantrik", and support resolves it (no platform screen yet: the latest 500
  refusals are in the Redis list `ingest:refused`). Jantrik never removes people from a device on
  its own; a squatter could only do so on purpose, and only once the device's address is trusted
  on their record.
- **Unknown or refused serials** (no such device, switched off, institute not ACTIVE or TRIAL,
  ATTENDANCE off) get 403 and nothing is written to the database. Each is logged once per serial
  number per 10 minutes and pushed to `ingest:refused`; an address with 30 refusals in 10 minutes
  gets 429 without any database call.

## Time

- **Devices send local wall-clock time without a zone.** It is read in the institute's timezone
  (`tenants.timezone`). The handshake's `TimeZone` and the `Date` header let a connected device
  keep its own clock right.
- Each punch keeps `device_time` (as sent, the dedupe key), `received_at` (our clock),
  `punched_at` (the time every rule uses) and `local_date`.
- **Clock error.** While a device is online (it called within the last 2 minutes) it uploads in
  real time, so each upload's newest punch gives a sample: device time minus our clock (samples
  over 6 hours are ignored). When the last 3 samples agree within 90 s, their median becomes the
  device's offset. An offset of 2 minutes or more is subtracted from every later punch
  (`CLOCK_CORRECTED`) and shown on the devices screen ("clock 7 minutes fast").
- **Future punches:** more than 5 minutes after their arrival (after correction) they get
  `punched_at = received_at` and `CLOCK_FUTURE`.
- **Old punches:** a punch dated before the day the device was registered is not stored at all
  (a device's first upload may be its whole history). One dated more than 7 days before it
  arrived is stored with `STALE`: shown, never applied.

## Device IDs

- **One ID per person** (`device_people`), the same on every device of the institute: digits
  only, 3 to 9 digits, no leading zero (`^[1-9][0-9]{2,8}$`; devices drop leading zeros, and IDs
  under 100 are left to the device's own admin users).
- **Unique across students and staff in the database:** one unique index on
  `(tenant_id, device_user_id)` covers both, whatever the screen or a CSV does.
- **Defaults** ("assign default IDs", a dry run first): a student gets the digits of their code
  (`SHS-2026-0042` → `20260042`, `ALO-26-001` → `26001`); none when the code has no usable
  digits or more than 9. Staff get the next free number from the staff range start (setting
  `staff_device_id_start`, default 9001), in the order they were added, skipping every number in
  use and every number a current student's code would give, mapped or not. The settings form shows
  how many student codes fall within the next 1000 numbers of a start.
- **Collisions** are reported, never resolved silently: a default someone else holds, two
  unmapped students whose codes give the same number, CSV rows that clash with each other or the
  database. Each gets "set an ID".
- **Who can hold an ID:** a student who exists (inactive too, so IDs can be prepared ahead) or a
  staff member with an active staff role and a profile. Lists, defaults and the CSV export cover
  this year's active students and active staff.
- **Who goes on the devices:** students ACTIVE and not deleted, staff with an active staff role.
  A new ID is sent (USER_UPSERT) to every active device after the change. **Send to devices** /
  **Send people to this device** queue everyone, skipping an identical command still waiting.
- **People are never removed from a device automatically:** that would delete their enrolled
  fingerprints. Clearing an ID sends nothing. People who are no longer active, or whose ID was
  changed or cleared, are listed under "IDs still on the devices"
  (`GET /attendance/device-people/stale`) with an explicit **Remove from devices** (USER_DELETE on
  every active device; refused with `PERSON_ACTIVE` for an active person). It also takes IDs
  nobody holds, e.g. one enrolled on the device outside Jantrik.
- **An ID still on a device stays reserved** (`ID_STILL_ON_DEVICE`). When an ID's last confirmed
  command on an active device was an add for someone else, giving it to another person is refused
  (409 on PUT, an error row in the CSV, a conflict in the defaults) until every such device
  confirms removing it. Otherwise the old person's finger would punch as the new holder. Giving
  the ID back to that same person is fine (no re-enrolment needed). Clearing an ID sends nothing,
  so who a device still holds under an ID nobody holds is read from the audit entries
  (`device_person`, `device_people_batch`), kept 7 years for that ([exit.md](exit.md) → Retention).
- **Known limit: a device switched off, then on again.** The "still on a device" rule reads
  active devices only. If a device is switched off while an ID it holds is given to someone else
  (the other devices confirm removing it), then switched on again, it still has the old person's
  fingerprints under that ID, and their finger punches as the new holder (sending people only
  changes the name). Before switching a device back on, check whether an ID was given to someone
  else meanwhile; if so, delete that user on the device itself and enrol the new holder again. The
  fix, counting inactive devices too, is in [backlog.md](backlog.md).
- **Changing someone's ID** asks for re-enrolment: their fingerprints stay on the device under
  the old ID. Punches are matched to people by their ID now, so punches made under an old ID no
  longer count for anyone.
- **The sync state** per person: on the devices once every active device confirmed the add,
  sending while one is waiting, not sent when one failed or never got it.
- **CSV:** export everyone with their ID or suggested default (`student_code`, `staff_phone`,
  `device_id`, then name, class, section, role and status; UTF-8 with a BOM, ASCII digits).
  Import finds `student_code`, `staff_phone` and `device_id` by their header names, in any order
  and case, and ignores other columns; it needs `device_id` and at least one of the other two
  (422 `MISSING_COLUMNS`). A preview with an error per row, then apply, which checks again under
  the institute's device-people lock and writes only the OK rows (swaps in one file work). At most
  5000 rows and 1 MB.

## Cards

RFID cards that students and staff tap on a USB card reader (phase 2 item 9b-1; the plan is
[plans/phase2.md](plans/phase2.md) → Item 9, decisions P2-9.2 to P2-9.5 and P2-9.16). This part
keeps who holds which card; the kiosk that turns a tap into a punch is below ("Card kiosk").
Owners and admins only, module `ATTENDANCE`; card numbers are never shown to other roles.

- **A card belongs to one person** (`person_cards`): a student or a staff member (one of the two,
  a CHECK), its normalised number, an optional one-line note (at most 200 characters), who added
  it and when, and, once ended, when, by whom and why (LOST, REPLACED, RETURNED, MISTAKE, OTHER).
  Ending keeps the row, so who held a number on a day stays answerable: the app role cannot delete
  a card and may update only the ending columns ([database.md](database.md) → RFID cards).
- **The number** goes through `normalizeCardNo(raw, format)`
  ([`person-cards.ts`](../packages/shared/src/person-cards.ts)) everywhere: the panel, the page's
  search, the CSV and the Test reader, and the API again (422 `CARD_FORMAT`). Bangla digits become
  ASCII; spaces, `-` and `:` are dropped; with the institute's format DECIMAL only digits are
  allowed, with HEX only hexadecimal characters (0–9, A–F; at most 17 after leading zeros, so
  every stored number reads back), turned into decimal; leading zeros are dropped; the result is 3
  to 20 digits (`^[1-9][0-9]{2,19}$`, a CHECK too). The format is **Attendance → Settings → Card
  readers → Card number format** (`kiosk_card_format`), and it must say how the readers type.
  Change it only together with the readers' own mode, and check a card with Test reader first: a
  reader still typing decimal under HEX (or hex under DECIMAL) reads every card as a different
  number, so taps match nobody and new cards get wrong numbers. Stored numbers are decimal, so
  when reader and setting change together the cards already given keep their numbers.
- **One active holder per number** in an institute (partial unique index
  `person_cards_active_no`; 409 `CARD_TAKEN` names the holder, maybe the same person) and **at
  most 3 active cards a person** (409 `CARD_LIMIT`). Both are checked under the institute's
  device-people lock, so two adds at once cannot both pass. Another institute may use the same
  number.
- **Who can hold a card:** a student who is not deleted and has a device ID or is on this year's
  roster (active and enrolled this year; otherwise 409 `NOT_IN_ROSTER`: make them active and
  enrol them first); a staff member with an active staff role and a profile (another institute's
  staff: 422 `NOT_STAFF`). Others' panels show their cards and say why there is no add (deleted,
  not in this year's roster, not staff).
- **A card needs a device ID** (the kiosk will punch under it). Adding the first card to someone
  without one gives them their default ID (as "assign default IDs" would, above), audited as one
  `device_people_batch` with source `DEFAULTS` and sent to every active device. When there is
  no default to give (someone holds it, it is still on a device, another student's code gives
  the same number, or the student's code has no usable digits), the add is 409
  `DEVICE_ID_NEEDED`: set an ID on the people page first.
- **Ending** a card needs a reason and the card's `updatedAt`: an older copy is 409 `STALE`, an
  ended card 409 `CARD_ENDED`. Its number is free again at once.

**Screens.**

- **The Cards panel** on a student's page (loaded on its own when shown; a note with "Try again"
  if it cannot load) and, as staff have no page, in a dialog from the card icon on a staff
  member's card in the staff list: the active cards with their note and who added them, an add
  form, the ended cards. **Adding with a reader:** click the number field and tap the card on a
  reader plugged into that computer; it types the number and presses Enter, which adds it. The
  number as it will be saved shows while typing (leading zeros dropped, hex turned into decimal).
- **`/attendance/cards`** (the attendance tabs' "Cards"): find a card number, a name or a student
  code (click the search and tap a card to see who holds it), active, ended or all, students or
  staff, 50 a page, newest first. A student's card links to their page, and an active card can be
  ended from the list. The filters stay in the URL.
- **Test reader** (P2-9.4), on the same page: tap a card, type the number printed on it, and see
  whether they agree as this institute reads numbers. Readers and prints often disagree (byte
  order, 8 hex digits or 10 decimal ones): a CSV of printed numbers is only safe when they agree;
  otherwise add those cards by tapping. Nothing is sent to the server.
- **Tap to assign** on the card kiosk (phase 2 item 9b-2, below): a section or the staff, one
  person after another.

**CSV** (P2-9.16). The download lists this year's active students, then active staff, then other
students who are not deleted and hold an active card: a row per active card, or one row with an
empty card number (`student_code`, `staff_phone`, the card column, then name, class, section, role
and since; UTF-8 with a BOM, ASCII digits, Bangla or English names). The card column is named by the
format and written as the readers type it: `card_no` under DECIMAL (the stored number),
`card_no_hex` under HEX (upper-case hex, no leading zeros), so a file just downloaded uploads with
every row unchanged. A file of the other format (downloaded before the format changed) is refused
whole, 422 `CARD_FORMAT_MISMATCH` (`fileFormat`, `format`): read in the new format, every held
number would be a new, wrong card; download a new file. Cards of deleted students and former staff
are left out: they can hold no card, so their rows could only come back as errors. In Excel, import
the file with the card column as Text (Data → From Text/CSV): as a number, Excel drops leading
zeros, rounds numbers of 16 digits or more, and reads hex such as `1E10` as `1E+10`. An upload needs
the card column of the institute's format and `student_code` or `staff_phone` (found by header, any
order and case; 422 `MISSING_COLUMNS` names the card column), at most 5000 rows and 1 MB. Each row
adds a card; nothing is ever ended. An empty card number, or a card the person already holds (even
on several rows), is unchanged. Row errors: `NO_PERSON_KEY`, `BOTH_KEYS`, `UNKNOWN_STUDENT`,
`UNKNOWN_STAFF`, `CARD_FORMAT`, `DUPLICATE_CARD` (a new number on two rows), `CARD_TAKEN`,
`NOT_IN_ROSTER`, `DEVICE_ID_NEEDED`, `CARD_LIMIT`. The preview shows each row; apply checks again
under the lock and adds the OK rows, giving default device IDs where needed (one
`device_people_batch`, sent to the devices).

**API** (OWNER/ADMIN, module `ATTENDANCE`;
[`person-cards.service.ts`](../apps/api/src/devices/person-cards.service.ts),
[`person-cards-csv.service.ts`](../apps/api/src/devices/person-cards-csv.service.ts)):

| Route                                   | What                                                          |
| --------------------------------------- | ------------------------------------------------------------- |
| `GET /attendance/cards`                 | `q`, `status` (ACTIVE, ENDED, ALL), `kind`, `page`: 50 a page |
| `GET /attendance/cards/person`          | `studentId` or `staffUserId`: active and ended cards          |
| `POST /attendance/cards`                | `{studentId \| staffUserId, cardNo, note?}`                   |
| `POST /attendance/cards/:id/end`        | `{reason, updatedAt}`                                         |
| `GET /attendance/cards/assign-list`     | `sectionId` or `staff=true`: tap to assign's list (below)     |
| `GET /attendance/cards.csv`             | `locale` bn or en                                             |
| `POST /attendance/cards/import/preview` | multipart `file`: what each row would do                      |
| `POST /attendance/cards/import/apply`   | the same file: adds the OK rows                               |

**Audit:** `person_card` (CREATE on add, UPDATE on end) and `person_cards_batch` (a CSV apply, with
every card it added); both NOT_YET_LISTED, so kept 7 years ([exit.md](exit.md) → Retention). The
table's exit class is INSTITUTE (exported with the institute, as `device_people`).

**Demo:** Shapla's first ten students with a device ID (by code) hold cards `3510000101` to
`3510000110`, and its first two staff who are not the owner the next two
([`demo-devices.ts`](../packages/db/src/seed/demo-devices.ts)); the demo kiosk (below) reads
them.

## Students: registers from punches

DAILY mode only, when **auto-mark** is on (setting, off by default). Coaching centres
(PER_SESSION) get punches, the live feed, arrival times, entry and exit SMS and staff attendance,
but no automatic registers.

**Only ACTIVE students count** wherever the device decides or reports: only they are sent to the
devices. A section's arrivals, its "enrolled" count, the missing half and `NOT_ON_DEVICE` are all
about its active students. An inactive student still enrolled gets no arrival (processing ignores
their punches); the register still lists them, ABSENT, and the device sends them no absent SMS. A
section with no active student gets no device view and no register from the device: take it by
hand.

- **Arrival** is an active student's first IN punch of the day that counts (not rejected, not a
  held `BURST`, not `STALE`). **LATE** when it is strictly after the shift's start + grace
  (setting, default 10 minutes): with a 08:00 start, 08:10:00 is PRESENT and 08:10:01 LATE. A
  section without a shift uses "school starts at" (setting, default 08:00).
- **In and out on a BOTH device** come from the state code the device sends (0, 3, 4, 9 → IN;
  1, 2, 5, 8 → OUT; anything else IN); the setup guide tells the admin to switch on the device's
  automatic state by time. An IN or OUT device decides by itself.
- **Before the cutoff** nothing is written. On working days with auto-mark on, the today page
  shows "punched in 28/35" per section (active students) with the late count and the cutoff. The
  take screen shows each active student's arrival time (late marked) in any mode, and with
  auto-mark on a register not taken yet starts from the device's view (arrived: PRESENT or LATE,
  the other active students ABSENT; a student not active gets no suggestion and starts as in a
  register taken by hand, PRESENT).
- **The cutoff** is per shift: its start + cutoff minutes (setting, default 60, 15–300). Every
  minute `devices-tick` looks at the current-year sections with no register today whose cutoff
  has passed, each in its own transaction, and writes the register (`closeDecision`) unless it
  holds it back:

  | State              | Why                                                                                                                                                                                                                                                        |
  | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `DEVICE_OFFLINE`   | no active device called in the last 15 minutes                                                                                                                                                                                                             |
  | `NOT_ON_DEVICE`    | an active student of the section cannot punch: no ID, or no add for their ID confirmed on any active device, no active card while an active kiosk exists (below, "Card kiosk"), and no recent punch on a Hikvision terminal (below, "Hikvision terminals") |
  | `TOO_MANY_MISSING` | more than half of the section's active students have no arrival                                                                                                                                                                                            |
  | `AUTO_CLOSE_ENDED` | an hour or more has passed since the cutoff: from then on it waits for a person (no surprise absent SMS at noon)                                                                                                                                           |

  While held back, the today page says why (with the count for `NOT_ON_DEVICE`); it rechecks
  every minute until an hour after the cutoff. Before the cutoff it shows `BEFORE_CUTOFF`, and
  `CLOSED` once the day has a register (the device's or a person's).

- **The register written** has `source = DEVICE` and no taker: every student on the roster,
  arrived PRESENT or LATE, the others (inactive ones included) ABSENT, each record DEVICE; audited
  as `attendance_session`. Then the absent SMS for the ABSENT students who are ACTIVE, through the
  same service as a submit (absent SMS setting, dedupe, cap, correction delay, relevance check).
  That service sends absent SMS only to ACTIVE students (not deleted) on every path, so a
  teacher's submit marking an inactive student absent sends their guardian nothing either.
- **Close from device:** an owner or admin can write a held-back section's register from the
  today page after a confirm that shows the counts, the students not on a device and the SMS rule
  (`POST /attendance/sections/:id/close-from-device`). The safety checks and the hour do not
  apply; the cutoff does (409 `BEFORE_CUTOFF`). DAILY mode is required, auto-mark is not. 409
  `REGISTER_EXISTS`, 422 `NON_WORKING_DAY`, `NO_STUDENTS`, `WRONG_PERIOD_FOR_MODE`. Same register
  as the cutoff's; the admin is the audit's actor; still no taker.
- **A teacher's register wins.** A register a teacher submitted before the cutoff is left as it
  is; if a submit and the cutoff race, the first one stands and the other gets nothing (the
  cutoff) or a conflict naming the device (the teacher). The take screen settles that conflict
  silently when the two agree on every student.
- **Manual wins.** A teacher's change to a record makes it MANUAL; the device never changes a
  MANUAL record. Records the teacher did not touch stay DEVICE; the register stays DEVICE and
  gets the teacher as its updater.
- **Late punches after the cutoff** (today only, with auto-mark on): a student still ABSENT on a
  DEVICE record who punches in becomes LATE (or PRESENT, when a delayed upload shows they came on
  time): version bump, audited with `source: DEVICE`. The register keeps its updater, so a
  teacher who edited it stays named on the today page ("edited by"), and it carries the device's
  submission id (`DEVICE_SUBMISSION_ID`), so the take screen names the device as its last change
  and a draft older than it gets a conflict that names the device. A pending absent SMS is then
  cancelled by the relevance check; one already sent cannot be taken back (the entry SMS follows
  it). With auto-mark off, punches and reviews never change a register, not even one an admin
  wrote with "close from device".
- **No marking** on weekly off days and holidays, in PER_SESSION mode or with auto-mark off.

### Entry and exit SMS

Two settings, off by default (they cost the institute money), in any mode:

- **Entry** for a student's first IN of the day that counts, **exit** for the first OUT that
  counts after it. A flagged punch that counts still takes the place, so a later one sends
  nothing either.
- **Only for real-time, unflagged punches** (`sendsSms`): received within 10 minutes of the punch
  (a device that uploads yesterday's backlog sends nothing), and no `NEW_IP`, `OUTSIDE_HOURS`,
  `STALE`, `CLOCK_FUTURE` or `BURST` flag (an accepted burst punch counts but sends none).
- Only on working days, only for active students, to the primary guardian; at most one per
  student per day and direction (dedupe keys `entry:<student>:<date>`, `exit:<student>:<date>`).
- **Never over 90 % of the daily SMS cap.** Past it they are skipped (no `sms_logs` row), never
  held, so the last 10 % stays for absent alerts and fee receipts.
- Fixed Bangla text, e.g. "তাসনিম প্রবেশ করেছে সকাল ৭:৪৫ — শাপলা উচ্চ বিদ্যালয়" / "… বের হয়েছে
  …", at most 2 SMS: when longer, the institute's name is dropped first, then the student's name
  is shortened. Sent at once; once queued they stay wanted (the punch happened).

## Processing punches

- After storing new punches the receiver queues `process-punches {tenantId}` (job id
  `punches-<tenant>`, 1 s delay, so a burst of uploads is one job). The API's devices worker
  lists the institute (below), then, while ATTENDANCE is on, processes its unprocessed punches,
  100 per transaction (the slowest kind takes about 45 ms each; the job transaction's limit is
  15 s).
- While such a job waits, runs or is kept as failed, no new one can be queued for the institute,
  so `devices-tick` also processes every listed institute's leftovers each minute (institutes in
  the Redis set `devices:tenants`, with ATTENDANCE on). One institute failing stops none of the
  rest; it is logged by the error name only.
- **How an institute gets listed.** The tick and retention visit only the institutes in
  `devices:tenants`; no query crosses institutes to find them. An institute is listed again,
  after commit, on every path that needs it visited: a device added, changed (switched off or on
  too) or sent people ("Send people to this device"), the attendance settings saved with auto-mark
  on, and each `process-punches` job (its punches are already stored). Nothing removes it. A
  fresh seed (`pnpm db:seed` gives the demo institutes new ids and adds their devices as rows) or
  a Redis that lost the set relies on these paths: until one of them runs, the institute gets no
  cutoff, no leftover sweep and no retention. The demo walkthrough lists Shapla on its first step
  ([demo-accounts.md](demo-accounts.md) → Devices).
- **Each punch's outcome**, in this order: `STALE`; `IGNORED` (rejected); `HELD` (`BURST` not
  accepted); `UNMAPPED` (nobody has the ID); `IGNORED` (a student deleted, not ACTIVE or not
  enrolled this year; staff without an active staff role or whose attendance is not kept);
  otherwise `APPLIED`.
- **Applied:** with auto-mark on (DAILY), a student's DEVICE record on today's DEVICE register is
  rebuilt (registers themselves are written only at the cutoff); a staff day up to 7 days back is
  rebuilt; entry and exit SMS.
- **Locks.** Processing, reviews, the cutoff, close from device and manual staff days take the
  institute's advisory punch lock first (`device-punches:<tenant>`), then punch rows, then
  registers and staff days, then the SMS lock. Trusting an address locks the device row before
  the punch lock; nothing takes a device row after it. Inside, every lock wait is limited to 5
  seconds: a request that runs out (review, trust, manual staff day, close from device) answers
  **409 `BUSY` with `Retry-After: 2`** and changes nothing, and the web says "the system is busy
  right now, try again"; a job is retried by the next tick. Only such a lock wait (Postgres
  55P03) is `BUSY`: a transaction past its own time limit stays a logged 500.

## Staff attendance

OWNER/ADMIN, under Attendance → Staff (`/attendance/staff`).

- **Who is tracked:** everyone with an active staff role, except people whose only role is OWNER.
  Each person has a switch (`PUT /staff-attendance/:userId/tracked`, `true`, `false` or `null` for
  the default; audited). Untracked people show nothing (`NONE`). Switching someone on does not
  re-apply punches already ignored.
- **A day from punches** (`staffDay`): direction is ignored; the first punch that counts is the
  in, the last is the out if it is at least 30 minutes after the in. **Late** when the in is
  strictly after office start + late grace, counted in minutes from office start; **early leave**
  when the out is strictly before office end − early grace, counted to office end. Office hours
  are settings (default 08:00–16:00, 10 minutes' grace each way). Punches up to 7 days old rebuild
  their day.
- **Each day keeps the office hours it was judged by** (`office_start`, `office_end`), so
  changing the hours later never rewrites a past month. A day rebuilt by a new punch or a review
  is judged by the hours at that time.
- **Days without a row** are computed, never stored: ABSENT on a past working day (and today
  after office end) for a tracked person who was already staff (since their profile was made);
  not yet today before office end; OFF on a non-working day; NONE before they were staff.
- **Manual entries** (`PUT /staff-attendance/:userId/:date`): PRESENT (in time required, out
  optional), ABSENT or LEAVE, with a reason of 3–200 characters, based on the version the admin
  saw (409 `VERSION_CONFLICT` with the current day). The day becomes MANUAL with the admin as its
  updater, and punches never change it again. Typed times (Bangla digits accepted) are kept as
  typed, with no 30-minute rule; an out before the in is 422 `OUT_BEFORE_IN`, a future date 422
  `FUTURE_DATE`, someone not active staff here 422 `NOT_STAFF`. Audited as
  `staff_attendance_day`.
- **The month** (`GET /staff-attendance/month?month=`): people × days with the codes
  উ / দে / আ / দেআ / অ / ছু (P / L / E / LE / A / LV), off days hatched, totals (present, late,
  early, absent, leave days, late and early minutes), a person's days beside it, print on A4
  landscape, and two CSVs (`month/csv?kind=grid|days`: UTF-8 with a BOM, ASCII digits, CRLF), all
  from `staffMonth`.
- The device never writes LEAVE; it writes PRESENT, and ABSENT only when a review rejected every
  punch of an existing device day.
- **Approved leave** (build program item 10a, [staff-leave.md](staff-leave.md), SL-12): an
  approved leave's working days are LEAVE in the day and the month (the pill, the ছু cells, the
  totals, the print and both CSVs: the days CSV adds a row per leave day, source "ছুটির
  আবেদন"), never absent or late. Nothing is stored for them: the views read the approved leaves.
  A day entered by hand stands over a leave (no leave day there in the grid, the panel or either
  CSV); a device's day under a leave gives way to it (the day view keeps its punches and says a
  device recorded the person). A leave day still to come (or before the person was staff) shows
  as ছু but is counted in the totals only once it has passed. The day view names the
  leave's type and days; the month's person panel lists the month's leave. A person with leave
  days is listed in the month even when their attendance is not kept (SL-20).

## Retention

- **Raw punches** are kept for the institute's `punch_retention_days` (setting, default 730,
  30–3650). The daily `expire-punches` job (00:40 Asia/Dhaka) visits every institute in
  `devices:tenants`, attendance on or not, each in its own transactions, and deletes punches whose
  day is before today − that setting, oldest first, 5000 per transaction. An institute that no
  longer exists is taken off `devices:tenants` instead (a warning names it).
- **The database floor:** the app can never delete a punch from the last 30 days (restrictive
  policy `retention_only`, by the database's own date, so it can be a day behind the institute's).
  Raw columns can never be updated.
- **Commands** (they carry names) unchanged for 90 days, counted from the latest of `updated_at`,
  `sent_at` and `done_at`, are deleted when FAILED or CANCELLED, or when DONE with a later DONE for
  the same device and ID. Each ID's latest DONE command per device is kept however old (it is what
  the device has, and the "still on a device" rule reads it), and so are PENDING and SENT ones.
  An old FAILED add that was the latest is deleted too; the person's sync state then shows "not
  sent".
- **Never deleted by this job:** registers and their records, staff days, SMS logs and the audit
  log (the SMS and audit logs have periods of their own: [exit.md](exit.md) → Retention).
  Attendance made from deleted punches stays as it was.
- What each institute lost is logged as counts. One institute failing is logged (error name only)
  and visited again the next night.
- A deleted punch takes its dedupe row with it. A device that sends old punches again (e.g. after
  a stamp reset) gets them stored again; they are `STALE`, never count, and go again the next
  night.

## Setting up a device

The devices screen's setup guide (Bangla, per device) walks the admin through it:

1. Connect the device to power and the internet (cable or Wi-Fi).
2. Menu (`M/OK`) → **Comm.** → **Cloud Server Setting** (**ADMS** on some models).
3. **Server Address** and **Server Port**: the receiver's public host and port
   (`INGEST_PUBLIC_HOST`, required in production, and `INGEST_PUBLIC_PORT`), with copy buttons.
4. **Enable Domain Name** off for an IP address, on for a domain name.
5. **HTTPS** off, **Proxy Server** off.
6. **System → Date Time:** time zone GMT+6; check the date and time.
7. A BOTH device: **Personalize → Punch State Options**, the automatic state by time (e.g.
   Check-In until 12 noon, then Check-Out).
8. **System Info → Device Info:** the serial number must match exactly.
9. Save, then switch the device off and on once.

The guide then waits for the device and turns "connected" by itself. Then it shows where the
device called from, from its address list:

- **An address is trusted:** that address (the one seen last, if several), with when it was first
  and last seen, its punch count and "No, it isn't ours" (revoke).
- **None is trusted yet** (e.g. the device first called more than 24 hours after it was added):
  every address it called from, in the order they first called, each with when it was first and
  last seen, its punch count and its own "Trust" button, and the advice to trust only the one that
  is the institute's internet connection. No commands go to the device until one is trusted.

The guide never picks an address for the admin to trust: the latest caller (`last_ip`) can be
anyone who knows the serial number. Then give people IDs (People and device IDs), **Send to
devices**, and enrol each person's finger, card or face on the device under their ID. Enrolment
happens on the device itself; Jantrik never keeps the biometric data (above). Names show in
English on the device.

## Importing a log file

For a device without ADMS, or the days an ADMS device's punches did not arrive (it was offline
too long, its stamp was reset): the office exports the attendance log from the device and uploads
it on **Devices → Import a log file** (`/attendance/devices/import`, OWNER and ADMIN, module
ATTENDANCE, like the other devices screens). Decisions DI-1 to DI-10 in
[decisions-pending.md](decisions-pending.md) → Device log import.

**A device without ADMS.** The device form's "How it connects" offers **No ADMS (file import
only)**: a terminal (kind TERMINAL) with no serial number (`serial_no` NULL). The receiver finds devices only by
serial number, so it can never reach one; it gets no commands (sync is 409 `NO_ADMS`), no alerts
(it would always look offline), and is not counted in the people's sync states. Switching a
device to file import cancels its commands still waiting (PENDING or SENT), and the sync states
count only ADMS devices. Its row says "file import only" and links to the import. A device that has not connected yet may switch between
ADMS and file import; one that has connected keeps its serial number, as before. Any active
terminal of the institute can take a file, ADMS or not; a card kiosk cannot (it has no log, and
the import's device list leaves it out).

**The file.**

- ZKTeco's USB export `attlog.dat` (tab-separated: ID, date-time, verify, state, …), found by its
  shape.
- Otherwise a table: CSV (comma, semicolon or tab) or `.xlsx` (first sheet). `.xls` is refused
  ("save as .xlsx"). Text is UTF-8 (a BOM is dropped) or UTF-16. At most 8 MB, 200,000 lines
  (blank lines not counted; more is 422 `TOO_MANY_ROWS`), and 30,000 punches stored by one import.
- The line limit is kept while reading: rows are counted as they are read (blank ones, or ones of
  spaces or separators only, not at all) and reading stops at the first row over it, so a file is
  refused, never cut off, and never held whole first. An `.xlsx` is measured while it is unpacked,
  before it is read, since the reader builds the sheet's whole grid (a row for every row number up
  to the last, each as wide as the rightmost cell with a value): a sheet going past row 200,001 is
  422 `TOO_MANY_ROWS`, and one of more than 200,001 × 16 cells (its rows × its widest row) 422
  `FILE_INVALID`. The measure is strict, so it cannot read a number differently from the reader:
  a row or cell number not written as Excel writes it (`A1`, `200001`: no lowercase, `$`,
  entity or leading zero), a cell without one, a row or cell tag with odd attributes (not plain
  `name="value"` pairs, a name twice, or `<`, `>`, a quote or `&` in a value) or not read whole
  (every row and cell tag start is counted on its own), or a document type is 422
  `FILE_INVALID`.
- The file name is read as UTF-8 (a Bangla name stays as it is) and kept without its folder and
  control characters, at most 200 characters.
- The columns: the ID, and the date and time in one column or two, and an optional in/out state.
  They are found by their headers (English and Bangla names, e.g. "AC-No.", "User ID", "Time",
  "তারিখ") and then by their values. Found by headers with 80 % of the rows readable is "sure";
  otherwise the preview shows the guess, or (nothing found, 422 `MAPPING_NEEDED`) asks, with a
  mapping step over the file's first rows.
- Dates: `YYYY-MM-DD` (or `/`, `.`), and day-first slash dates (`11/12/2026` is 11 December)
  unless the file shows month-first (a first number over 12 never appears, a second one does).
  Times with or without seconds, 12-hour with AM/PM. Bangla digits are read. Times are the
  institute's wall clock (Asia/Dhaka), as the device's own.
- IDs as the device keeps them: leading zeros dropped. The state: 0–255 as the device writes it,
  or words ("C/In", "Check Out", "প্রবেশ").

**Preview (nothing stored).** Every row goes into one group, with totals and up to 5 rows of each
(the person each ID belongs to, from People and device IDs):

| Group              | Meaning                                                                          |
| ------------------ | -------------------------------------------------------------------------------- |
| `NEW`              | Stored on confirm                                                                |
| `DUPLICATE_STORED` | The device's punch with this ID and time is stored already (sent or imported)    |
| `UNKNOWN_ID`       | Nobody here has this ID: skipped (give them the ID, upload the file again)       |
| `DUPLICATE_FILE`   | The same ID and time on an earlier line: skipped                                 |
| `FUTURE`           | Later than now + 5 minutes: skipped                                              |
| `OUTSIDE_WINDOW`   | Before the last 30 days (today − 29, the institute's date by the clock): skipped |
| `INVALID`          | No ID or time could be read: skipped                                             |

A row gets the first group that applies, in the order `INVALID`, `FUTURE`, `OUTSIDE_WINDOW`,
`DUPLICATE_FILE`, `UNKNOWN_ID`, `DUPLICATE_STORED`, `NEW`. The preview is not kept: confirm sends
the same file again, and the server reads and groups it again. The preview also says when the
file's first day is before the academic year's first day (`yearStart`: those student days are
skipped), and warns when the same file (its SHA-256) was already imported for another device
(`sameFileElsewhere`): it would store every punch again under this one.

**Confirm: the one write path.** `POST /attendance/device-imports` calls
`import_store_punches(device, file name, sha256, now, rows, rows total, skipped)`, a `SECURITY
DEFINER` function owned by `jantrik_ingest` with a pinned `search_path`, EXECUTE granted to
`jantrik_app` only:

- The institute and the user come only from the signed request context
  (`app_current_tenant_id()`, `app_current_user_id()`); without both it refuses (42501).
- The device must be an active device of that institute (locked for the import), else
  `IMPORT_DEVICE_NOT_FOUND` (a 404, as for any other institute's id).
- "Now" may not be more than a minute ahead of the database clock (`IMPORT_BAD_NOW`; not bounded
  below, as the API's tests run on a fixed clock).
- Every row is checked again: an ID the device could hold (`^[1-9][0-9]{2,8}$`), its day in the
  window and not after now + 5 minutes, a direction, only the `OUTSIDE_HOURS` flag, no ID and time
  twice; the counts must add up. A row or count it refuses is 422 `IMPORT_INVALID` (the API
  checked the same, so it means a fault), more than 30,000 rows 422 `TOO_MANY_ROWS`.
- It writes the batch row (`device_log_imports`: who, when, file name and hash, device, the rows,
  stored, already there and skipped, the first and last day) and the punches with `import_id`,
  `received_at` = now, `ON CONFLICT DO NOTHING` on the same dedupe key as received punches
  (`tenant_id, device_id, device_user_id, device_time`). It counts under the device's lock, which
  the receiver takes too, so a punch the device sends meanwhile is counted as already there. If the
  stored count still does not add up, the whole import is undone (409 `IMPORT_CHANGED`, check
  again): a defensive guard, not an expected outcome.
- `jantrik_app` still has no INSERT on `device_punches`, and none on `device_log_imports` (only
  SELECT); `import_id` is not in its column UPDATE grant. So a batch's who and counts are the
  function's, never the app's.

The same file again stores nothing (every punch is `DUPLICATE_STORED`); a confirm with nothing new
still records a batch with 0 stored. The import is audited (`device_log_import`, CREATE, with the
counts) and, when something was stored, queues the same `process-punches` job.

**Processing an imported punch.** As a received punch (its outcome, the review flags, the person
on that day), except:

- Its time is taken as written: no clock correction, no `STALE` (the window is the limit), no
  "nothing before the device was added" rule (the admin chose the file); the dedupe key is the
  device's own time, so a punch it also sends later is never stored twice.
- No entry or exit SMS, and no absent SMS for a past day: it did not happen now.
- Staff days are rebuilt within the window, the last 30 days (7 for received punches).
- Students (DAILY mode with auto-mark on): today as for received punches; a past day in the window
  updates the student's record on that day's DEVICE register, and a section with no register that
  day (a working day) gets its DEVICE register from its punches, unless more than half of its
  active students have no arrival (the file probably does not cover it: a person takes it). A
  past day before the current academic year's first day is skipped (registers and enrolments are
  this year's).
- A day or record set by hand (MANUAL) is never changed, as for received punches.

**The batch list.** The screen lists the latest 50 imports (when, device, file, who, days, stored,
already there, skipped; `GET /attendance/device-imports`). `device_log_imports` is an institute
table (exit export inventory: [exit.md](exit.md)), kept for the institute's life; deleting the
punches at retention leaves the batch rows. Its audit entity is not on the two-year list yet
(`NOT_YET_LISTED`: 7 years).

## Card kiosk

A card kiosk is a full-screen Jantrik page on a PC or tablet with a USB card reader: a student or
staff member taps their RFID card ([Cards](#cards)) and the tap becomes a punch of the kiosk's own
device, processed like any received punch (arrival, entry SMS, the DEVICE register, staff days).
Phase 2 item 9 ([plans/phase2.md](plans/phase2.md) → Item 9, P2-9.6 to P2-9.14): 9a stores the
punches (below, "Kiosk punches"), 9b-2a is the API and the kiosk device, 9b-2b the page, the
picker, tap to assign and the demo kiosk; 9c a kiosk login without a person (below, "Kiosk
login").

**The kiosk device.** The new-device form's "How it connects" offers **Card kiosk (USB reader on a
PC or tablet)**: name, gate, direction; no brand and no serial number
(`POST /attendance/devices` with `kind: 'KIOSK'`; one with a serial number or a brand is 400, and
a PATCH giving one a serial number 422 `KIOSK_NO_SERIAL`; its row keeps the brand column's
default, ZKTECO, which means nothing for a kiosk). The kiosk route ids are taken in lower case,
as the database returns them, so limit keys and photo tickets never depend on how an id is
spelt. The kind is set when the device is added and never changes, so the
form offers the kiosk only when adding. The kind, not a missing serial number, tells a kiosk from
a file-import terminal (`deviceConnection` in
[`devices.ts`](../packages/shared/src/devices.ts): ADMS, FILE or KIOSK). A kiosk gets no commands
(sync is 409 `NO_ADMS`; setting an ID queues nothing for it), no sync states, no setup guide, no
addresses, no clock samples and no log file (the import refuses it). Its list row shows "Card
kiosk" and its state from the page's heartbeat, never offline in red: "Not open now" or "Not
opened yet", neutral (`deviceStateShown` in
[`lib/devices/state.ts`](../apps/web/src/lib/devices/state.ts)). Of the alerts it gets only FLOOD
and HELD (its taps go through the same per-minute cap), never OFFLINE (it is closed after the
gate hours).

**The API** ([`kiosk.service.ts`](../apps/api/src/devices/kiosk.service.ts); module ATTENDANCE;
OWNER, ADMIN and STAFF, so a dedicated STAFF account can run a kiosk; TEACHER, ACCOUNTANT and
GUARDIAN 403). A kiosk that is switched off, a terminal or another institute's is 404.

| Route                                           | What                                                                                                                                                       |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /attendance/kiosks`                        | the active kiosks, by name: id, name, gate, direction, last seen                                                                                           |
| `GET /attendance/kiosk/:deviceId/config`        | the kiosk, the three kiosk settings (repeat minutes, out from, card format), the server's time, the institute's words for class, section and roll (bn, en) |
| `POST /attendance/kiosk/:deviceId/taps`         | `{taps: [{id, cardNo, format?, at?}]}`, 1 to 50; each answered in the order sent, plus the server's time                                                   |
| `POST /attendance/kiosk/:deviceId/seen`         | the page's heartbeat (every 60 s): `kiosk_seen`, so the cutoff counts the kiosk as a device seen recently; answers the server's time and the card format   |
| `GET /attendance/kiosk/:deviceId/photo/:ticket` | the tapped student's photo, by a ticket from a tap's answer                                                                                                |

**A tap**, decided in time order (a queued batch may arrive in any order), under the kiosk's row
lock, so one kiosk's requests never interleave:

1. **The time:** `at` (the kiosk page sends it on every tap, ISO with an offset) or the server's
   now; not more than 12
   hours old (REFUSED `TOO_OLD`); up to a minute ahead (a drifting browser clock) taken as now,
   further ahead REFUSED `FUTURE`; kept to the second.
2. **The number:** `normalizeCardNo` with the tap's `format` (`DECIMAL` or `HEX`), else the
   institute's card format (REFUSED `CARD_FORMAT`). The kiosk page normalises a read once, queues
   that decimal (so a format changed while taps wait cannot change them) and sends it with
   `format: 'DECIMAL'`: sent without it, a HEX institute would read the decimal again as hex,
   another number or someone else's card. A tap without `format` is a number as a reader types it.
3. **The holder:** the active card with that number in this institute (`UNKNOWN_CARD`
   otherwise; another institute's card is unknown here). A student who is deleted, not ACTIVE or
   not enrolled this year, or a staff member with no active staff role, is `NOT_ACTIVE`, as
   processing decides. A holder without a device ID is REFUSED `NO_DEVICE_ID`. The punch's ID is
   always the holder's own from `device_people`, so a kiosk can never punch for an ID no card
   leads to.
4. **The direction** (P2-9.8): an IN kiosk records IN, an OUT kiosk OUT; a BOTH kiosk IN before
   `kiosk_out_from` (default 12:00) and OUT from then on, by the institute's wall clock
   (`kioskDirection`).
5. **Repeat** (P2-9.7): a punch of the same person in the same direction that counts (not
   rejected), on any device or kiosk, within `kiosk_repeat_minutes` (default 5) before the tap is
   `REPEAT` with that punch's time; nothing is stored. Taps of the same request count too, so a
   double read stores one punch (`kioskRepeatOf`). A punch already stored at the same second is a
   REPEAT as well.
6. **Stored** with `kiosk_store_punches` in one call: `IN` or `OUT`. A row over five times the
   per-minute cap is dropped: REFUSED `DROPPED`. Then, after the commit, the institute's
   `process-punches` job (the receiver's; no new queue) and the minute tick's list.

Each answer is `{id, outcome, at, person?, reason?}`. `person` (for every outcome but
UNKNOWN_CARD) is what the panel shows: a student's name in both languages, class, section and
roll (current year) and, when they have a photo and the tap was IN, OUT or REPEAT, a **photo
ticket**: 32 random bytes kept in Redis for 120 seconds with the institute, the user, the kiosk
and the student. `GET …/photo/:ticket` answers the image only to that user of that institute on
that kiosk within the 120 seconds; anything else is 404, as for a ticket that never was. STAFF
cannot read `/students/:id/photo`; the ticket is how the kiosk shows one photo at a time. A staff
member's answer has their name and active staff roles.

**Late taps and SMS.** A queued tap is stored with its own time and `received_at` = now, so the
existing rule decides (`sendsSms`): received more than 10 minutes after it was made, it makes the
arrival but sends no entry SMS. Punches outside the device hours are flagged `OUTSIDE_HOURS` as a
device's are.

**Limits** (P2-9.13; Redis, keys per institute and the kiosk's or the operator's id; no new
setting). Checked under the kiosk's row lock, so a request that waited for another sees the pause
that one set:

| Check                                                                                    | Answer                                                                  |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `POST …/taps`: 120 requests a minute per kiosk                                           | 429 with `Retry-After`                                                  |
| A paused kiosk, or a paused operator (on any kiosk)                                      | 429 `KIOSK_SLOW_DOWN`, with `Retry-After` and `retryAfter`              |
| A request whose unknown cards would pass 30 in 10 minutes, the kiosk's or the operator's | refused whole: 429 `KIOSK_SLOW_DOWN`, and that one pauses for 2 minutes |
| The per-user limit (`RATE_LIMIT_USER_PER_MIN`)                                           | as on every route                                                       |

- **Unknown cards are reserved before anything is stored or anyone named:** once a request's
  unknown cards are known, one Lua script counts them in the kiosk's 10-minute window and the
  operator's (the same 30 across every kiosk of the institute, so one account cannot multiply
  the budget; 9c keys a kiosk login's on its credential). If either would pass 30, that window is
  spent to 30 for the rest of its 10 minutes (a new one runs its full length), it pauses, and the
  whole request is refused; the transaction rolls back, so none of its taps is stored and no
  person is shown. So at most 30 unknown numbers are answered in 10 minutes, whether they come one
  by one, in a batch of 50 or in requests at the same time. A window reaching 30 pauses its owner
  too; a pause does not reset the window.
- **A refusal is not free:** a 429 says the request's numbers are nobody's, so it spends the rest
  of the window. Until the window ends, any request with an unknown card is refused; requests
  with only known cards pass once the 2-minute pause is over. At most about 31 unassigned numbers
  are learnt per window, besides the 30 answered.
- Counted before the commit: a request that then fails (409 `BUSY`, say) counts its unknown cards
  again when retried, which errs on the safe side.
- The Redis calls run while the kiosk's row lock is held: a hung Redis holds that kiosk's requests
  until the 15-second transaction timeout; other kiosks are unaffected.
- **For the kiosk page (9b-2b):** during a full window any request with an unknown card is refused
  whole, and one with more than 30 can never be answered. So the page sends queued taps in small
  chunks (say 5); on a 429 it keeps the chunk queued and retries after `Retry-After`. A live tap
  that gets a 429 shows "slow down" and stays queued.
- Another kiosk is not paused by this one, but the operator who passed 30 is, on every kiosk.

**The cutoff with a kiosk** (P2-9.14). `NOT_ON_DEVICE` counts a student as able to punch when an
add for their ID is confirmed on an active device, or when they have an active card and a device
ID while the institute has an active kiosk. `DEVICE_OFFLINE` needs no change: the kiosk's
heartbeat and taps set its `last_seen_at`, so an open kiosk is a device seen recently. Known
limit: with a ZKTeco device online and the kiosk closed at the cutoff, the register closes
without the kiosk's taps (and absent SMS go); taps sent later are late punches (above, "Late
punches after the cutoff").

### The kiosk page

`/attendance/kiosk/<id>` ([`kiosk-screen.tsx`](../apps/web/src/components/kiosk/kiosk-screen.tsx),
the rules in [`lib/kiosk`](../apps/web/src/lib/kiosk), P2-9.6 and P2-9.17). Reached from the
sidebar's **Card kiosk** (`/attendance/kiosk`: the active kiosks, OWNER, ADMIN and STAFF, module
ATTENDANCE) or a kiosk's menu on the devices page ("Open the kiosk").

- **Full screen, no shell.** Only this route drops the sidebar and top bar (`isBarePath`;
  `AppShell bare` keeps the person's look). Once it has the institute's context it keeps running
  when a refetch fails, so it works through a dropped network. **Start** is a gesture, so the page
  can go full screen and make sound; then a wake lock keeps the screen on (taken again when the
  tab is shown), and focus stays on a hidden input (`inputMode="none"`: no on-screen keyboard).
  The Start screen shows the taps waiting on this computer, and, as a count only, those another
  account left for this kiosk in this browser (only that account can send them: sign in as it).
- **The reader check.** A USB reader is a keyboard that types the number and presses Enter. Every
  key on the page goes through `CardReader`: a number counts only when every character and the
  Enter come within 500 ms of the first; slower typing is dropped silently (nobody types a
  friend's number), and a gap of more than 500 ms starts a new number. A reader's keys never type
  into or press anything else, so a tap during the leave dialog cannot confirm it. A read that is
  not a card number in the institute's format is refused on the spot, never sent.
- **The panel** for each tap, for 10 seconds: colour, icon and words together, never colour
  alone, and a tone made with Web Audio (no sound files): rising for IN, falling for OUT, one
  note for a repeat, a low double note for unknown, not active or refused, three quick notes for
  "saved, will send". A person shows with their photo (by the answer's ticket) or initials, their
  name, and class, section and roll in the institute's words (its labels), or a staff member's
  roles. IN and OUT show the time; a repeat the time it repeats; unknown the card's last four
  digits; refused why. The last three taps are listed beside it (below it on a portrait screen),
  each for 10 seconds. Layouts: 1366×768, 1280×800 and 800×1280 (Playwright checks all three).
- **The top bar:** the kiosk's name, gate and direction; online or offline, taps waiting, taps
  given up (with OK), a pause after too many unknown cards; the clock; bn/en (the usual switch,
  disabled offline: switching reloads the page's texts).
- **Leaving:** hold the corner button for three seconds (a ring fills), then confirm. A quick
  touch does nothing. A kiosk switched off (404), an operator who may no longer run it (403), or
  a session that ended or moved to another institute stops taking and sending taps and says so;
  its taps stay queued.
- **One tab per kiosk.** Two tabs of the same kiosk and account each keep the queue in memory and
  write it whole, so the last write wins: a tap waiting in one tab can leave the stored queue
  while that tab still sends it (lost only if that tab closes first). A page closed or left
  behind never writes the queue again.

### Offline

P2-9.9 ([`queue.ts`](../apps/web/src/lib/kiosk/queue.ts),
[`controller.ts`](../apps/web/src/lib/kiosk/controller.ts)). Every read is written to
`localStorage` first (`jantrik.kiosk:<user>:<institute>:<kiosk>`: the normalised number, the
tap's time and the page's own id; never a name or a photo), then sent, so a closed tab loses
nothing.

- **Live or queued.** With nothing waiting before it but other live taps (a request in flight)
  and the browser online, a tap is live: sent at once, or right after the request in flight, and
  its answer fills the panel while it is the tap shown; an answer to an earlier tap (a busy gate,
  two students a second apart) only updates that tap's row under the panel. Otherwise a tap is
  shown as "saved, will send" (with the card's last four digits and its own tone) and sent later,
  in order, five to a request, with backoff (2 s up to 60 s), on `online` and when the tab is
  shown again. Answers to queued taps only update the counts.
- **`at` on every tap:** the read time by the corrected clock, in whole seconds, the same on every
  retry. A live tap whose answer is lost (the network drops after the server stored it) is sent
  again as the same punch: the server answers REPEAT ("already recorded") and stores nothing, and
  its direction does not change if `kiosk_out_from` has passed meanwhile. **Known limit (very
  rare):** with the corrected clock slightly ahead of the server's and a tap just before
  `kiosk_out_from` on a BOTH kiosk, the first try's `at` (a little ahead) is taken as the server's
  now and decided IN, while a retry after a lost answer is decided by its `at`, now past
  `kiosk_out_from`: OUT. Two punches are stored a second apart, one IN and one OUT.
- **The number** is normalised once, with the institute's card format as last heard (the config,
  then every `…/seen`, so a page left open for days follows a change within a minute), and queued
  as the decimal the API stores; the page sends it with `format: 'DECIMAL'` (above, "A tap"), so a
  format changed while taps wait cannot change them.
- **The clock:** a tap's time is a monotonic clock (`performance.timeOrigin + performance.now()`)
  plus the offset to the server's time measured at the last answer (the config, every tap request
  and the 60-second `…/seen`). A wrong PC clock does not move taps, nor does a step of it between
  two answers (Windows time sync after a dead CMOS battery): `Date.now()` would carry the whole
  step into the next live taps (more than a minute ahead: refused FUTURE; behind: the wrong time,
  IN instead of OUT).
- **A hung request:** a tap request or `…/seen` with no answer in 15 s is aborted and counts as
  offline; the taps stay queued and go again (the same `at`, so one the server did store is a
  repeat).
- **429 `KIOSK_SLOW_DOWN`:** the chunk stays queued and is sent again after the pause it names
  (an `online` event does not cut the pause short); a live tap shows "slow down".
- **Limits:** at most 500 taps wait; past that a new tap is not kept ("queue full", counted), so the
  oldest (the morning's arrivals) are the ones sent. A tap older than 12 hours by the corrected
  clock, or refused `TOO_OLD`, `FUTURE` or `DROPPED`, is dropped and counted; a chunk refused with
  400 is dropped and counted, so one bad entry cannot hold the queue for ever. The page shows the
  count until OK.
- **A reload while offline** waits for the network to restore the session (the "connecting"
  screen); the queued taps stay and are sent once the kiosk is started again.

### Tap to assign

`/attendance/kiosk/<id>/assign`
([`assign-screen.tsx`](../apps/web/src/components/kiosk/assign-screen.tsx); OWNER and ADMIN; a
kiosk's "Tap to assign" on the picker or the devices page). Choose a section (this year's active
students in roll order) or the staff; the page starts at the first person without an active card
and asks "Tap <name>'s card (roll 3)". A tap (or a number typed and Enter) adds the card through
`POST /attendance/cards` and moves on to the next person without one; **Skip** moves on;
**Undo the last** ends the last card given here as `MISTAKE`. A card someone holds names them
and is never moved; anyone can be chosen from the list. The Test reader box is beside it.

`GET /attendance/cards/assign-list` (OWNER/ADMIN, module ATTENDANCE): `?sectionId=` (404 for a
section that is not this year's or not active) or `?staff=true` (active staff in the people
page's order, with their roles), or neither for the sections alone; each person with their
device ID and active cards, plus this year's sections, the card format and the card limit.

### Setting up a kiosk

- Add it on the devices page (Add a device, then Card kiosk), plug a USB card reader into the PC
  or tablet, open the kiosk and press Start. Check the reader first with Test reader on the Cards
  page.
- **A tablet login** (below, "Kiosk login") runs a kiosk without any account. Run by a person
  instead, **a dedicated STAFF account per kiosk** is advised: it can run the kiosk and nothing of
  the attendance pages, and a kiosk's limits count per operator.
- **PC:** start Chrome in kiosk mode on that page, e.g.
  `chrome --kiosk https://<your Jantrik address>/attendance/kiosk/<id>`, so nothing else shows if
  someone leaves the page. **Android tablet:** use screen pinning (Settings → Security → App
  pinning) on the browser with the kiosk open. Keep the device on power: the page keeps the screen
  on while it runs.
- **Demo:** Shapla has a BOTH kiosk "Office card kiosk" (অফিসের কার্ড কিয়স্ক, gate অফিস), never
  opened ([demo-accounts.md](demo-accounts.md) → Devices).

### Kiosk login

9c (Tier C, a draft the owner merges; [plans/phase2.md](plans/phase2.md) → P2-9.12 and P2-9.18):
a tablet at the gate runs the kiosk with its **own login**, not anyone's account. The kiosk's menu
on the devices page has **Tablet logins** (OWNER and ADMIN).

- **Pairing.** Pair a tablet: a name for it (one plain line, up to 60), then a code of **12
  characters of Crockford base32** (about 60 bits: digits and upper-case letters without I, L, O
  and U), shown large as three groups of four (`ABCD-EFGH-JKMN`) with its countdown, its link
  `/kiosk/pair#<code>` and that link as a QR. It works **once**, for **10 minutes**; a new code
  replaces the kiosk's last. On the tablet, open the link (or scan the QR), or open `/kiosk/pair`
  and type the code: any case, hyphens and spaces ignored, Bangla digits read as digits, I and L
  as 1, O as 0. The link carries the code in its fragment, which never reaches a server or its
  logs, and the page takes it out of the address bar at once. The dialog then says when the code
  was used and by which tablet, or that it expired unused, or that it ended (a newer code, the
  kiosk switched off, or refused when used). At most **5 active logins** a kiosk (409
  `KIOSK_LOGIN_LIMIT`: revoke one first); an expired login (below) takes no room. **Any change to
  the kiosk** (switched off, renamed) voids its open codes (the owner's answer of 23 Dec).
- **Why 12 characters, not 8 digits** (review of 9c, round 3; a deviation from P2-9.12): a code
  typed on a tablet names no institute, so 8 digits would need either a cap on wrong codes for
  everyone (one stranger locks every institute out) or ending a code after wrong tries (anyone can
  aim that at one institute). 60 bits need neither: wrong codes are **only throttled per
  address**, 10 in 10 minutes for an IPv4 address or an IPv6 /64, 30 for a /56 and 100 for a /48
  (429 `KIOSK_PAIR_WAIT`, a right code included, which is then not spent). The limit check, the
  code's lookup and the counts are one Redis script, so guesses sent at once count one by one. A
  wrong code never ends or refuses a pending one.
- **Using a code** (`POST /api/kiosk/pair {code}`, no session): the login is made in the code's
  institute, signed as the admin who made the code, who must still be an active OWNER or ADMIN
  there; the institute open (ACTIVE or TRIAL) with ATTENDANCE on; the kiosk active, **unchanged
  since the code was made** (its `updated_at`: switched off and on again, or renamed, refuses the
  code even if Redis lost the switch-off's cleanup) and with room for another login. Otherwise 403
  `KIOSK_PAIR_REFUSED` (the code is spent: make a new one). Audited as `kiosk_credential` CREATE
  by the code's maker, with the tablet's address. Making the code is audited too
  (`kiosk_pairing`: who, which kiosk, until when; never the code). A tablet paired again sends
  its old cookie: that login is given up at once (revoked by itself, shown as "revoked
  automatically", audited `PAIRED_AGAIN`). If Redis fails after the login is made, the tablet
  still gets its cookie (the dialog may then not show the code as used).
- **The tablet's login** is a random 256-bit token in the cookie `jantrik_kiosk` (HttpOnly,
  Secure, SameSite=Strict, host-only, `Path=/api/kiosk`, 400 days, set again by every config and
  heartbeat), `<institute id>.<token>`; only the token's SHA-256 is stored. It reaches only the
  kiosk's routes below ([auth.md](auth.md) → Kiosk logins).
- **Its routes**, the 9b-2 service with the kiosk taken from the login, each request with
  `X-Jantrik-Client: kiosk`: `GET /kiosk/config` (the kiosk's config and the login's id and
  name), `POST /kiosk/taps`, `POST /kiosk/seen`, `GET /kiosk/photo/:ticket`. Limits: 300 requests
  a minute per address (an IPv6 one by its /64) before any lookup; the kiosk's 120 requests a
  minute; the login's 60 taps a minute and 600 an hour (each tap counts; 429
  `KIOSK_TOO_MANY_TAPS`).
- **Unused for 30 days, a login stops working** (the owner's answer of 23 Dec 2026): its last use
  is `last_used_at`, or when it was paired if it was never used. To the tablet it looks exactly
  like a revoked one (401: "pair this tablet again"). A tablet in use never expires: its use is
  written at most every 5 minutes, and each write moves the 30 days on. The edge is inclusive:
  exactly 30 days after its last use a login still works, one second later it does not (`>=` in
  `kiosk_credential_active`; `kiosk-login-idle.test.ts` pins it). The database enforces it
  on its own: `kiosk_credential_active(revoked_at, last_used_at, created_at)` is the one rule, in
  `kiosk_store_punches`, `kiosk_seen` and the API's every read of the login, and an expired login
  records no use, so nothing brings it back ([database.md](database.md) → kiosk_credentials).
  `KIOSK_LOGIN_IDLE_DAYS` (shared) says the same number. The state is computed: no job marks
  anything. The dialog shows such a login as **"Expired (not used for 30 days)"**, never active;
  revoking it still works and is audited. Once the kiosk has a login paired after it expired (the
  tablet paired again), the list leaves the expired one out (the owner's answer of 24 Dec 2026):
  only the list, in the API's `KioskLoginService.list`: nothing is revoked or audited, the limit
  is unchanged, and a revoked login is always listed.
- **The lock**: 30 unknown cards from one login in 10 minutes pause that login for 10 minutes
  (429 `KIOSK_SLOW_DOWN`), and the devices page and the dashboard show a `KIOSK_LOCKED` alert
  ("tablet paused after many unknown cards") for 24 hours, while the login is active: kept in
  Redis (the refused request rolls back), no queue, no SMS.
- **Revoking**: on the dialog, at once (the database refuses the login from its next request, and
  a Redis list refuses it before any database work), audited. It waits for a batch of taps in
  flight on the kiosk (the kiosk's row lock), so none is stored after it. **Switching the kiosk off revokes
  all its logins** and ends its pending code; switched on again, they stay revoked (pair again).
  **Archiving an institute** (its exit's read-only day) revokes all its logins too, naming no one
  ([exit.md](exit.md) → Read-only).
  A revoked tablet's page stops: "pair this tablet again". Taps still waiting on it are **not
  sent**, not even after it is paired again (its queue is the old login's): a revoked tablet may
  be a stolen one (the owner's answer of 23 Dec). So the confirm, for revoking a tablet and for
  switching its kiosk off, says that taps still waiting on it will not be sent, may be lost, and
  need entering by hand. `last_used_at` and `last_ip` are written at most every 5 minutes. A tablet's
  requests are signed in the database as that kiosk login, never as a job of ours, so no check
  that trusts our jobs trusts a tablet ([database.md](database.md) → The request context).
- **The pages**: `/kiosk/pair` and `/kiosk` ([`kiosk-pair-screen.tsx`](../apps/web/src/components/kiosk/kiosk-pair-screen.tsx),
  [`kiosk-login-screen.tsx`](../apps/web/src/components/kiosk/kiosk-login-screen.tsx)): no app
  shell, no account, no user menu; `/kiosk` is the 9b-2 screen (Start, the panel, the last taps,
  offline taps) with its API under `/api/kiosk` and its queue
  `jantrik.kiosk:login-<login>:login:<kiosk>`. Never indexed.
- **Setting up a tablet**: add the kiosk, open Tablet logins, Pair a tablet, then open the link or
  scan the QR on the tablet (or type the code at `/kiosk/pair`), press Pair, then Start. Pin the
  browser as for any kiosk (above). No staff account is needed on the tablet.
- **What a stolen tablet can do** until revoked: post taps for the cards its holder has and see
  those people's panels (the name, class and photo the kiosk shows), nothing more.
- Tests: `apps/api/test/kiosk-login.e2e-spec.ts`, `packages/db/test/kiosk-credentials-rls.test.ts`,
  `kiosk-punches.test.ts` ("a kiosk login (9c)"), `kiosk-login-idle.test.ts` (30 days unused),
  `packages/shared/src/kiosk-login.test.ts`,
  `apps/web/src/components/kiosk/kiosk-pair-screen.test.ts`, `lib/kiosk/controller.test.ts`,
  `lib/devices/kiosk-login-state.test.ts` and Playwright `kiosk-login.spec.ts`.

### Kiosk punches

9a (Tier C, migration `20261221073803_kiosk_punch_store`) is the database's way in for the
kiosk's taps.

- A kiosk is a device of kind `KIOSK` with no serial number (a CHECK), so neither the receiver nor
  the log import can reach it.
- The API stores taps with `kiosk_store_punches(device, now, rows)` in the operator's request
  (the institute and the person from the signed context) and queues `process-punches`;
  `kiosk_seen(device, now)` is the page's heartbeat. The function checks an ID's shape only: the
  API sends only IDs it found through an active card and `device_people` (an ID nobody holds
  would stay unmatched, as an imported file's). A kiosk punch has no `import_id`, and processing
  never reads the kind, so it is processed as a received punch (`devices-processing.e2e-spec.ts`).

Rules, refusals and tests: [database.md](database.md) → Devices → Card-punch kiosk.

## Hikvision terminals

Phase 2 item 10a (the plan and its decisions P2-10.1 to P2-10.23:
[plans/phase2.md → Item 10](plans/phase2.md#item-10-hikvision-access-control-terminals-isapi-event-push)).
A Hikvision face or card terminal posts each access event to the receiver (ISAPI "HTTP
Listening"); Jantrik keeps who, when and how as a punch of that device in `device_punches`, so
everything after storing (processing, SMS, registers, staff days, reviews, retention) is the
ZKTeco path, unchanged. **Not yet tried on a real terminal:** built from Hikvision's ISAPI guide,
one terminal's manual and third-party reports, against the simulator's Hikvision mode. HTTPS on
443 comes with 10b (Caddy, a deploy change); until it is deployed, terminals use plain HTTP on
the receiver's port.

### The device and its secrets

- **Added** on the devices screen as "Hikvision terminal" (`POST /attendance/devices` with
  `kind: TERMINAL`, `brand: HIKVISION`): a name, gate and direction, never a serial number (400
  when one is sent; a later edit that adds one: 422 `HIK_NO_SERIAL`).
- **Three secrets, shown once** (P2-10.3, P2-10.14): the key in the URL (`/hik/<key>`: 128 random
  bits, 22 base64url characters), a digest user name (`jt` and 8 lower-case letters and digits)
  and a password (16 letters and digits, at least one of each case and one digit). The create
  answer carries them as `hik` (`Cache-Control: no-store`); the setup guide shows them with copy
  buttons and a "copy these now" warning until it closes. Only the key's SHA-256, the user name
  and HA1 are kept (above, "What a Hikvision key and password prove").
- **New key** (`POST /attendance/devices/:id/hik-key`, OWNER or ADMIN, `no-store`; 409
  `NOT_HIKVISION` for any other device), from the guide's "New key" button with a confirmation:
  a new key, user name and password together, shown once (P2-10.17). The old key stops at once.
  The device keeps its row, addresses, punches and counts.
- **Audited** as the device's CREATE with `{hikKey: 'issued'}` and UPDATE with
  `{hikKey: 'replaced'}`; never the secrets or their hashes.
- **No commands** (P2-10.9, P2-10.21): "send to devices" answers 409 `NO_ADMS` ("A Hikvision
  terminal gets no commands") and the people screen does not offer it. People are added on the
  terminal (or with Hikvision's software) with **Employee ID** = their Jantrik device ID (the
  people screen's CSV has them all).

### The endpoint

`POST /hik/<key>` on the receiver (port `INGEST_PORT`); `GET /hik/<key>` too, which has no body
and only marks the terminal seen. Digest per RFC 7616: realm `Jantrik`, `qop="auth"`, MD5 only,
and the digest's `uri` must be the request's own path. The order of checks (P2-10.16; the first
that fails answers):

1. requests from the address (429), shared with ZKTeco (above, "Limits");
2. the brake on an address with 30 refusals in 10 minutes (429, no database call), shared too;
3. the key's form (22 base64url characters), else 404, not counted;
4. one key from one address (`INGEST_PER_DEVICE_PER_MIN`, 429);
5. no `Authorization: Digest`: the body drained, then 401 with a challenge, not counted (every
   exchange starts so, and a terminal set to no authentication never gets further: P2-10.18); a
   malformed one (realm, qop, algorithm, uri, user name or nonce form): the same, counted as a
   refusal (`AUTH_MALFORMED`);
6. the nonce: unknown, expired or issued for another key, or an `nc` not above the last one
   accepted with it (a replay) → 401 with a fresh nonce and `stale=true`, not counted (read
   only: the `nc` moves at 8); the same for a (nonce, `nc`, response) already seen: each is
   reserved just before the database call (`ingest:hik-use:<hash>`, 2 minutes, only a hash of
   the three), so two copies of one request sent at once reach the database once, and a forged
   response with the same nonce and `nc` (another tuple) cannot block the real one;
7. the untrusted budget's early check (as ZKTeco's, by key: `INGEST_PER_DEVICE_ALL_PER_MIN`);
8. `ingest_hik_resolve`: an unknown key (`UNKNOWN`) and a wrong user name or response
   (`DIGEST`) get the same drained 401 with a fresh nonce; only a response it accepted raises
   the nonce's `nc` (a request that lost the race for that `nc` is a replay, as at 6, and is
   charged to the untrusted budget like any call from an untrusted address); the right
   password but the device switched off, the institute not active or attendance off get 403;
   all are counted;
9. the untrusted budget, charged for an address the device does not trust;
10. the body (below).

**Nonces** (P2-10.15): 128 random bits with each 401, kept 2 minutes in Redis as a sorted set
`ingest:hik-nonce:<nonce>` with `k:<keyId>` (the key it was issued for) and `nc` (the highest
`nc` accepted with it). A nonce may serve several requests, each with a strictly greater `nc`:
checked by reading before the database call, raised only after the database accepted the
response (`ZADD XX GT CH`: no script; `XX` never brings an expired nonce back).

**Answers** (P2-10.22), plain text as ZKTeco's: `200 OK`; 401 with
`WWW-Authenticate: Digest realm="Jantrik", qop="auth", nonce="…", algorithm=MD5` (and
`stale=true`); 403; 404; 413; 429 with `Retry-After`. A 401 comes after the body is drained, so
the terminal can answer on the same connection; 403, 404 and 429 are sent before the body is
read and close the connection, and so does a 413.

**In Redis and the logs** a key is named by `keyId`, the first 16 hex digits of its SHA-256,
never by the key: `rl:ingest-hik:<keyId>:<address>`, `rl:ingest-hik:<keyId>:untrusted`,
`ingest:trusted:hik-<keyId>:<address>`, `ingest:refused-log:hik-<keyId>` (one log line per key
per 10 minutes, `device refused: hik <keyId> (<reason>) from <address>`) and the shared list
`ingest:refused` (`{hik, reason, ip, at}`). The receiver's Redis user needs no change: its key
patterns already cover these. Nothing of a refusal is written to the database.

### The body

- **Read as a stream** (P2-10.5): the event (JSON or XML; in a `multipart/form-data` post the
  first part that is JSON or XML, wherever the picture is) is kept, at most 64 KB; every other
  part, pictures included, is read and thrown away unseen. The whole body is capped at
  `INGEST_MAX_DRAIN_BYTES` (2 MB): past it, 413 and the connection closed, the rest unread. The
  setup guide asks for picture upload off.
- **What is a punch** (P2-10.6): an access event (major type 5) whose minor code is in the
  allow-list (`HIK_PUNCH_MINORS`: 1 card, 38 fingerprint and 75 face passes), with a Jantrik
  device ID in `employeeNoString` (else `employeeNo`) and a `dateTime`. Only these, the codes and
  `attendanceStatus` are read. The sources disagree on the codes (HCNetSDK's minor table makes 38
  a fingerprint pass, one third party a card; 113, once read as a fingerprint, is no known pass
  code and may be a failure that still names the person, so it is dropped): the first terminal
  confirms them, its other codes showing in the dropped table.
- **Heartbeats** (`heartBeat`, or `videoloss` with `eventState` inactive), empty bodies and GETs
  only mark the terminal seen.
- **Time** (P2-10.7): a `dateTime` with an offset is an exact instant, its wall clock in the
  institute's zone the `device_time` (the dedupe key); without one it is read in that zone. Then
  the ZKTeco rules (above, "Time", and "Punch flags and review"): an event before the registration
  day is skipped; `CLOCK_FUTURE`, `STALE`, `OUTSIDE_HOURS`, the per-minute cap and the clock
  estimate as for a ZKTeco punch. A clock sample comes only from an event of a terminal seen in
  the last 2 minutes **and newer than the start of its current online run** (its first call
  after more than 2 minutes without one; Redis `ingest:hik-online:<keyId>`): a terminal posts
  one event per request, so a backlog sent after a time offline comes seconds apart, each event
  older than the run, and would otherwise agree on an offset of hours and "correct" every punch
  after it. A clock X minutes slow is measured once the terminal has been online longer than X
  minutes (then the CLOCK alert, and correction as for ZKTeco). A backlog after a gap of under
  2 minutes gives samples under 2 minutes, below what is corrected. The offset in `dateTime` is
  the terminal's time zone, not its clock's accuracy: NTP, a setup step, keeps the clock right.
- **Verify mode** (P2-10.20) from the minor code: card 4, face 15, fingerprint 1.
  **Direction** on a BOTH device from `attendanceStatus` (P2-10.4): check in, break in and
  overtime in → IN; check out, break out and overtime out → OUT; none → IN.
- **Dropped events** (P2-10.19) are counted per code on the device (`hik_dropped`):
  `<major>/<minor>` for an access event not in the allow-list, `BAD_ID` (an allowed code
  without a Jantrik device ID), `BAD_TIME`, `UNREADABLE` (no JSON or XML event) and
  `event:<type>` for other event types (only a known type, `HIK_EVENT_TYPES`, in ISAPI's
  spelling; any other is `event:other`, so a sender cannot write its own words into what admins
  see); at most 64 codes, a new one past 48 under `OTHER`. The
  device list shows their total, and the setup guide a table per code (`DeviceView.hikDropped`,
  null for other devices), so the first terminal's codes can be read off the screen.
- **Stored** by `ingest_hik_store_events` as `ingest_store_punches` stores (dedupe, `NEW_IP`,
  the cap, the clock), then the same `process-punches` job `{tenantId}`: no new queue.

### People, the cutoff and the guide

- **`NOT_ON_DEVICE`** (P2-10.9): a terminal's people cannot be read back, so a person counts as
  on a Hikvision terminal once it sent a received punch (not a log file's) with their ID in the
  last 60 days (`HIK_ON_DEVICE_DAYS`) on an active Hikvision terminal; not one rejected in
  review, nor one flagged `NEW_IP` that review has not cleared (OK or ACCEPTED); `STALE` and
  `BURST` ones count (a late or repeated event still shows the ID is on it). `idsSeenOnHikvision`
  in [`device-users.ts`](../apps/api/src/devices/device-users.ts).
- **Known limit, `DEVICE_OFFLINE`:** the cutoff waits unless an active device called in the last
  15 minutes. A Hikvision terminal calls only when someone punches (until heartbeats in listening
  mode are seen), so an institute whose only device is a quiet Hikvision terminal may see the
  register held back at the cutoff; it then waits for a person, as any hold-back does (no wrong
  absent SMS).
- **The setup guide** (P2-10.12, Bangla and English, from the device's card): the address (the
  receiver's host), HTTPS port 443 (fixed, P2-10.23; it works once 10b is deployed; shown only when
  the host is a domain name, since an IP address gets no public certificate) and the HTTP port
  (`INGEST_PUBLIC_PORT`), and while the secrets are shown, the URL, user name and password,
  each with a copy button; then the steps on the terminal's web page:
  1. Connect the terminal to power and the institute's network, open its web page and sign in.
  2. **Configuration → Network → Network Service → HTTP(S) → HTTP Listening** (on some firmware
     **Network → Advanced → HTTP Listening**).
  3. The host as the event alarm IP address or domain name, and the URL.
  4. Port 443 with HTTPS where offered, else the HTTP port with HTTP (for an IP host: HTTP only).
  5. Authentication **MD5digest** with the user name and password; **JSON** where offered (XML
     works too).
  6. Picture upload off (or pictures as URL where offered).
  7. **Configuration → System → System Settings → Time Settings:** GMT+06:00, NTP on.
  8. A BOTH device: the attendance status by time (Check In until 12 noon, then Check Out).
  9. People with **Employee ID** = their Jantrik device ID.
  10. Save and punch once: the guide turns "connected" and the punch shows in the live feed.

  It then shows the addresses as for a ZKTeco device (trust only the institute's own), and the
  dropped events per code.

- **The simulator:** `pnpm device:sim hik-punch …` (below, "The simulator").

### Verify on the first terminal

Nothing above has met a Hikvision terminal. When the first one arrives, check (the plan's list,
phase2.md → Item 10, "Verify on the first terminal"):

- the menu path to HTTP Listening, and whether it offers JSON or only XML;
- whether it answers our digest challenge with MD5 and `qop="auth"`, reuses a nonce with a
  growing `nc`, and how long a user name and password its page takes (ours: 10 and 16);
- the longest URL it takes (ours: 27 characters) and whether HTTPS with a public certificate
  works (after 10b);
- the minor codes it sends for face, card and fingerprint (the dropped table shows any we do not
  take), `attendanceStatus` and `currentVerifyMode` values, and whether `employeeNoString` is
  sent;
- whether heartbeats come in listening mode (then OFFLINE alerts can be turned on), and whether
  events missed while offline are posted later (else the file import fills the gap, P2-10.11);
- that picture upload can be turned off, and what a post looks like when it cannot;
- what it makes of our `200 OK`, 401, 413 and 429 (with `Retry-After`), and of a closed
  connection.

**Built with that test** (the owner, 28 Dec 2026): a receiver-side guard for a misconfigured proxy
trust. If `INGEST_TRUST_PROXY` ever lost Caddy's address, every terminal on 443 would appear as
Caddy's address. They would share one rate-limit and refusal bucket, and the new-address check
(`NEW_IP`) would mean nothing for them. Until the guard exists, the check after a deploy
([deploy.md](deploy.md) → Attendance devices: a terminal or `pnpm device:sim` must show its own
public address, never `172.29.80.2`) catches it.

## Development

`pnpm dev` starts the receiver inside the API on port 4080 (`INGEST_IN_PROCESS` is on outside
production) and needs `DATABASE_INGEST_URL` in `.env`; the login comes from the init script, or
from the one-off commands in [database.md](database.md) on an older volume.

### The simulator

[`packages/device-sim`](../packages/device-sim) plays a device: handshake, polling, applying
commands to its own user list and acknowledging them, punches, backlogs, a skewed clock, and
biometric payloads with a sentinel. The API tests use it as a library; `pnpm device:sim` is its
command line (it talks to `http://localhost:4080` unless `--url` says otherwise; the e2e receiver
is on 4280, and on 4080 behind Caddy's device host in CI's proxy run). A fresh checkout needs `@jantrik/shared` built first: `pnpm build`, or start
`pnpm dev` once.

```sh
pnpm device:sim handshake --sn DEMO00000001           # print the options the server sends
pnpm device:sim listen --sn DEMO00000001              # poll for commands every 30 s, apply, acknowledge (Ctrl+C stops)
pnpm device:sim listen --sn DEMO00000001 --interval 5 # quicker (20 commands per poll)
pnpm device:sim punch --sn DEMO00000001 --pin 20260102 --at 07:45   # one punch; --out for an out
pnpm device:sim morning --sn DEMO00000001 --pins 20260102-20260127 --from 07:30 --minutes 40
pnpm device:sim --help                                # every command and option
```

- `--at` takes `HH:MM` (today) or `YYYY-MM-DD HH:MM:SS`; punches in the past are fine for
  arrivals but send no entry SMS (not real time).
- `--skew <seconds>` runs the device's clock fast or slow; `--legacy` handshakes without
  `pushver`; `--ip <address>` sends `X-Forwarded-For`, which the receiver believes only when
  `INGEST_TRUST_PROXY` is set (a hop count, `loopback` or the proxy's address; the e2e tests use
  `true`, safe only on this machine and never in production; see the limits above).
- Demo devices and IDs: [demo-accounts.md](demo-accounts.md) → Devices.
- **A Hikvision terminal** (`HikTerminalSimulator`): add one on the devices screen and copy its
  key, user name and password from the guide; it answers the digest challenge itself (a fresh
  nonce, then a growing `nc`).

```sh
pnpm device:sim hik-punch --key <key> --user <user> --password <password> --pin 20260102 --at 07:45
pnpm device:sim hik-punch --key <key> --user <user> --password <password> --pin 20260102 --xml --picture
pnpm device:sim hik-heartbeat --key <key> --user <user> --password <password>   # only marks it seen
pnpm device:sim hik-door --key <key> --user <user> --password <password> --minor 21  # counted, dropped
```

`--out` sends check out (a BOTH device's exit); `--xml` sends XML instead of JSON;
`--picture` posts the event multipart with a small fake JPEG, as terminals do.

### Tests

Only the affected ones during work (the full API suite takes about 11 minutes):

```sh
pnpm --filter @jantrik/shared exec vitest run devices device-people staff-attendance kiosk hikvision
pnpm --filter @jantrik/device-sim test
pnpm --filter @jantrik/db exec vitest run devices-rls ingest-functions hik-functions staff-attendance-rls attendance-rls demo-devices schema-safety
pnpm --filter @jantrik/api exec vitest run ingest devices- staff-attendance kiosk person-cards redis-acl
```

- The API specs import the built simulator: run `pnpm build` first (or
  `pnpm --filter @jantrik/device-sim build`). `pnpm test` builds what it needs.
- `pnpm --filter @jantrik/api test -- <names>` passes the `--` on to Vitest, which then runs the
  whole suite: use `exec vitest run <names>`.
- The API specs share `jantrik_test` and the BullMQ prefix `jantrik-test`: run them from one
  terminal at a time.

| Spec (`apps/api/test`)           | Covers                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `devices-ingest.e2e-spec.ts`     | the protocol, refusals, limits, addresses and trust, the per-minute cap, clock correction, commands, the biometric test                                                                                                                                                                                                                                                                                        |
| `devices-ingest-env.e2e-spec.ts` | the stand-alone receiver starts in production from its own variables only and refuses (exits) without `DATABASE_INGEST_URL`; the API starts without it when the receiver is its own process                                                                                                                                                                                                                    |
| `devices-ingest-hik.e2e-spec.ts` | Hikvision terminals: the digest and its nonces, JSON, XML and multipart, dropped codes, heartbeats, refusals answered alike, 403, a new key, `NEW_IP`, the limits, 413, the biometric test                                                                                                                                                                                                                     |
| `devices-api.e2e-spec.ts`        | devices, sync, the feed, reviews, trust and revoke, alerts, roles, a Hikvision terminal (secrets once, new key, audits)                                                                                                                                                                                                                                                                                        |
| `devices-people.e2e-spec.ts`     | IDs, defaults, collisions, CSV, sync states, IDs still on a device, removal                                                                                                                                                                                                                                                                                                                                    |
| `devices-processing.e2e-spec.ts` | outcomes, entry and exit SMS, the DEVICE register, staff days, the minute sweep                                                                                                                                                                                                                                                                                                                                |
| `devices-review.e2e-spec.ts`     | what accept, reject and OK do                                                                                                                                                                                                                                                                                                                                                                                  |
| `devices-attendance.e2e-spec.ts` | the cutoff, hold-backs, close from device, races with a teacher, BUSY, the take screen, `NOT_ON_DEVICE` with a Hikvision terminal                                                                                                                                                                                                                                                                              |
| `devices-retention.e2e-spec.ts`  | what retention deletes and keeps                                                                                                                                                                                                                                                                                                                                                                               |
| `devices-simulator.e2e-spec.ts`  | the simulator against the receiver, end to end, to the register and the SMS                                                                                                                                                                                                                                                                                                                                    |
| `kiosk.e2e-spec.ts`              | the kiosk device (added, listed, no serial, no commands or OFFLINE alert, no import), roles, taps to IN and OUT, processing and the entry SMS, repeat, unknown, not active, no ID, `at`, a queued late tap without SMS, HELD and FLOOD, the photo ticket, the limits (per kiosk and per operator, batches, requests at once, under the lock, the id's case), the cutoff with a kiosk, a tap's own format (HEX) |
| `staff-attendance.e2e-spec.ts`   | staff days, manual entries, the tracked switch, the day view, the month and its CSVs                                                                                                                                                                                                                                                                                                                           |

## Verify on the real device

Nothing here has met real hardware (the protocol comes from the sources under "The protocol").
When the first device arrives, check (a Hikvision terminal: above, "Hikvision terminals → Verify
on the first terminal"):

- the `pushver` it sends (2.x expected; the 3.x access-control firmware is not supported), and
  the menu path and fields for the server (the setup guide's steps);
- whether `TransFlag=TransData AttLog` really stops OPERLOG, BIODATA and photo uploads (we drop
  them either way);
- what it does with `ATTLOGStamp=None` on first contact (it may send its whole history: anything
  before the registration day is skipped, older than 7 days is `STALE`), and what its `Stamp`
  values look like (only a positive whole number of up to 19 digits is echoed back; anything else
  makes the next handshake say `None`);
- that `DATA UPDATE USERINFO` with only `PIN` and `Name` keeps the person's card and
  fingerprints, and that `DATA DELETE USERINFO` works (the old `DATA USER` form if not); what it
  answers in `Return`;
- the state codes it sends on a BOTH device with the automatic state by time, and which verify
  numbering it uses (old: 0 password, 1 fingerprint, 2 card; newer: 1 fingerprint, 3 password,
  4 card, 15 face; until we know, only 1, 3, 4 and 15 get a name);
- that its clock follows our `Date` header and that it accepts our `TimeZone` value;
- how many records it sends per upload, whether it ever sends CRLF, and that `Realtime=1` uploads
  each punch at once (entry SMS and the clock estimate need it);
- the PIN length it accepts and how much of the name it shows;
- that its polls, uploads and command answers come from one public address (commands go only to
  a trusted address; a connection that balances over two lines would make them wait);
- how it behaves on our 403, 413, 429 (with `Retry-After`) and 500 answers, and with
  `Connection: close`;
- what `INFO` carries on getrequest (we keep the first field as the firmware, the second as the
  user count), and that the user count matches after "send to devices";
- whether it offers HTTPS, and whether it sends a `pushcommkey` (the protocol says it binds
  device and server but does not document how it is made; worth supporting once we can see one).
