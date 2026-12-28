# The asset register (phase 2 item 6)

Module `ASSETS` (its own key since the owner's decision of 20 Dec 2026, which replaced P2-6.1's
CORE: [plans/phase2.md](plans/phase2.md) → Module keys; switched on by the platform, priced in its plan).
Plan and decisions P2-6.1 to P2-6.8: [plans/phase2.md](plans/phase2.md) → "Item 6. Asset register". API:
[`apps/api/src/assets`](../apps/api/src/assets). Web:
[`apps/web/src/app/(app)/assets`](<../apps/web/src/app/(app)/assets>),
[`apps/web/src/components/assets`](../apps/web/src/components/assets) and
[`apps/web/src/lib/assets.ts`](../apps/web/src/lib/assets.ts). Rules, views and request schemas:
[`packages/shared/src/assets.ts`](../packages/shared/src/assets.ts) and `assets-schema.ts`.
Tables and RLS: [database.md](database.md) → "The asset register".

The owner's words (phase 2, item 6): "Asset register (Tier B): assets with QR label, location,
condition, maintenance notes. No money yet."

## Terms and model

- **Asset**: one thing the institute owns, with a **tag code** (its label), a name, a category, a
  location, brand and model, a serial number (ASCII), the day it came (no price), a **custodian**
  (an active staff member with a staff profile who looks after it), a note, a **condition**
  (GOOD, FAIR, POOR, BROKEN) and a **status** (IN_USE, IN_STORE, IN_REPAIR, LOST, DISPOSED), and an
  optional **next service** day. Nothing is deleted: a thing gone is LOST or DISPOSED.
- **On hand**: not LOST or DISPOSED. The summary's counts by condition, category and location and
  the service-due list count only these.
- **Categories and locations**: per-institute lists (names in Bangla and English, an order, on or
  off), managed like the library's categories: added, renamed, reordered, turned off, never
  deleted. Categories are seeded with six general ones (`DEFAULT_ASSET_CATEGORIES`) on
  OWNER/ADMIN's first read or change; locations start empty. An asset keeps a category or
  location turned off since; a new choice must be on (422 `CATEGORY_OFF`, `LOCATION_OFF`).
- **Tag code**: upper-case ASCII letters, digits, `-` and `.`, at most 18, no `/` (it sits in the
  QR's path); unique in the institute; never changes once printed. New tags come from the
  settings' counter as `<prefix>-<6 digits>` (`A-000123`; just the digits with no prefix); a tag
  already on a thing can be typed in for one asset (409 `TAG_TAKEN` if another asset has it).
  The counter skips tags typed in. A new prefix numbers new assets only.
- **Log**: append-only entries, newest first: NOTE, PROBLEM, INSPECTION, SERVICE, REPAIR (written
  by people, with a day: today or up to 60 days back, never ahead, 422 `LOG_DATE`), CHANGE
  (written by an edit of the location, condition, status or custodian: `{ field: { from, to } }`
  as ids and codes, shown with the names as they are now) and RESOLVED (closing a PROBLEM, with
  what was done). A PROBLEM is **open** until closed; it carries `closed_at` and `closed_by_id`
  then.
- **Service due**: on hand, the next service past (overdue) or within 7 days.

## Who may do what

| Who                               | May                                                                                                                                           |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| OWNER, ADMIN                      | everything: add (one or 1–200 alike), edit, labels, CSV, write any kind, close problems, settings, categories and locations                   |
| TEACHER, ACCOUNTANT, STAFF        | find and view: the list, an asset (a scanned label's page), the summary, service due, open problems, a room's list; write a NOTE or a PROBLEM |
| Guardians, students, other people | nothing (the routes' roles)                                                                                                                   |

Anything else is 403 `ASSETS_ADMIN_ONLY`. A read by read-only staff writes nothing: the categories
are seeded only for OWNER/ADMIN. `GET /assets/access` says `manage` and the institute's day.

## The rules

- **Counter and tags**: every write that numbers or types a tag first takes the settings row's
  lock (created on first use), so two batches at once never share a tag and a typed tag cannot
  race an auto one. A batch is 1–200 (`count`); a typed tag is for one.
- **Lists**: a category or location write takes the list's advisory lock: names are unique per
  list (409 `DUPLICATE`), a list holds at most 50 categories or 300 locations (409 `LIST_FULL`),
  the order names every item once (422 `ORDER_MISMATCH`).
- **Edits** send only the fields changed and the `updatedAt` the screen opened on, compared under
  the row lock (409 `STALE`); the edit dialog keeps the copy it opened on. A custodian must be
  active staff with a staff profile (422 `CUSTODIAN_NOT_STAFF`; one who left stays shown until
  changed). The day it came is not ahead of today (422 `ACQUIRED_DATE`).
- **Dates inside the CHECKs**: the day it came is on or after 1900-01-01 and the next service
  from 2000-01-01 to 2100-12-31 (`ASSET_LIMITS`); the schema refuses others (400 naming the
  field, `date_range`) and the form says so, so a typed year like 0202 or 2150 is never a 500.
- **Closing a problem** takes the problem's row lock: closed once (409 `PROBLEM_CLOSED`), backed by
  a partial unique index on the RESOLVED entries.
- **Audit**: every write (`asset`, `asset_log_entry`, `asset_settings`, `asset_category`,
  `asset_location`), with only the fields changed.

## Screens

One sidebar item, **সম্পদ / Assets** (group admin, module ASSETS, every staff role). While the module
is off the sidebar has no item, and every page (a scanned label's `/assets/tag/<tag>` included)
shows the locked-module page to a staff role (phase 2 item 1).

- `/assets`: the register. Search by tag, name or serial (Bangla digits too; a scanner's typing
  of a label's tag finds it), filters by category, location, condition, status and custodian, all
  in the page's address. At most 500 rows, saying when cut. OWNER/ADMIN: "Add assets", labels for
  the filter or for the rows ticked (up to 200), the CSV (at most 5000 rows; the page says when the
  filter matches more).
- `/assets/new`: the details once, then "New tags" with how many (1–200; several open their label
  page next) or "A label it already has" with its tag.
- `/assets/[id]`: tag, name, pills (condition, status, service, open problems), details, every
  open problem (the oldest first, from the API apart from the log, so a busy asset's old problem
  is listed too; OWNER/ADMIN close each with what was done), the log (newest 200, saying when
  cut). Every
  staff member: "Add a note or a problem". OWNER/ADMIN: edit, the label.
- `/assets/tag/[code]`: what a scanned QR opens. It looks the tag up in the signed-in institute
  and replaces itself with the asset's page; otherwise "no asset of this institute has the tag".
- `/assets/labels?ids=…` (or the list's filters): A4 sheets of 3 × 8 labels (70 × 37 mm, the
  library's sheet): the QR, the institute's short name, the name shortened, the tag in text; places
  already used on the first sheet can be skipped. At most 480 labels, saying when cut.
- `/assets/summary`: totals, open problems and service due (links), by status, by condition, by
  category and by location (on hand); a location links to its page.
- `/assets/service` (the earliest service first) and `/assets/problems` (a repair queue: the
  oldest problem first, by the day reported): at most 500 rows each, saying when cut.
- `/assets/locations/[id]`: a room's list (tag, name, custodian, condition, status) and its print
  (A4).
- `/assets/settings` (OWNER/ADMIN): the tag prefix (the next tag shown), locations, categories.

The QR holds `<the site's address>/assets/tag/<tag>`: no institute id and no secret. It is drawn
as SVG from its matrix (`components/documents/qr-code.tsx`, error correction M): a 40-odd
character address is a version 3 or 4 symbol, about 0.8 mm a module on a 27 mm label QR.

## API

All under `@RequireModule('ASSETS')` (403 "Module not enabled" while it is off) and every staff
role; the services narrow (above).

`GET /assets/access`, `GET|POST /assets`, `GET /assets/summary`, `GET /assets/service-due`,
`GET /assets/problems`, `POST /assets/problems/:entryId/close`, `GET /assets/labels?ids=|filters`,
`GET /assets/export.csv?locale=&filters` (`X-Rows-Truncated: true` when cut),
`GET|PUT /assets/settings`, `GET /assets/custodians`, `GET /assets/tag/:code`,
`GET|POST /assets/categories`, `PUT /assets/categories/order`, `PATCH /assets/categories/:id`, the
same for `locations`, `GET|PATCH /assets/:id`, `POST /assets/:id/log`.

The list's query: `q`, `categoryId`, `locationId`, `condition`, `status`, `custodianUserId`, or
`ids` (up to 200). The CSV is UTF-8 with a BOM, ASCII digits and every cell formula-safe
(`toCsv`), with the headers and condition and status words in the chosen language.

## Demo data

Shapla (`packages/db/src/seed/demo-assets.ts`): the six categories, four locations (office,
computer lab, science lab, store room), 21 assets `A-000001` … `A-000021` (the counter at 21) with
custodians, a service, an inspection, a note, a change (a fan to the store, broken), a projector's
problem closed with what was done, one open problem (lab computer `A-000009`), and the office
printer's service due within the week.

## Tests

- `packages/shared/src/assets.test.ts`: tags, serials, log days, service state, changes, the
  request schemas (only the keys sent stay, null clears).
- `packages/db/test/assets-rls.test.ts`: isolation, composite keys, grants (no DELETE; the tag,
  creator and log columns closed), the one-resolution index, every CHECK.
- `apps/api/test/assets.e2e-spec.ts`: who may do what (no writes by read-only staff), lists
  (stale, duplicate, order, a race), custodians (one who left), tags (counter, typed, prefix, two
  batches at once, a typed tag against a batch), references, edit and its CHANGE entry, stale
  edits at once, log kinds and days, closing a problem (twice at once), search and filters, tag
  lookup across institutes, labels, the CSV (formula-safe, cut), the 500-row cut, the summary and
  service due.
- `apps/web/src/lib/assets.test.ts`: the list query from the address, label sheets, typed counts,
  the form (only what changed; problems).
- `apps/web/e2e/assets.spec.ts`: three at once → their QR labels → open one by its tag's address →
  a problem and a move → both in the log → the problems list.

## Kept as they are

- **Last writer wins** on the tag prefix: two OWNER/ADMINs saving at once do not see each other's
  change (the save is under the counter's lock; no `STALE`). Rare, and the audit log shows both.
- **The labels of a filter** follow the list's filters, not its 500-row cut: up to 480 labels.

## Left for later

- **Purchase price, depreciation, costs** (money): Tier C, the owner's.
- **CSV import**, **lending assets out**, **photos**, **stock of consumables** (P2-6.8).
