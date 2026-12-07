# Build program item 8: the boarding bazar ledger

Branch `feature/bazar-ledger`. **Tier B:** two new tenant tables with the full checklist, a new
stored-file kind, new routes and screens in module BOARDING, new print and CSV. No grant, policy,
definer function or request context on an existing table changes; no new module, role, auth, and
**no posting into the books** (BZ-1). Decisions BZ-1 to BZ-n in
[decisions-pending.md](../decisions-pending.md) → "Build program item 8: the boarding bazar
ledger", decided alone (7 Dec 2026), for the owner to confirm.

## The owner's words

"Boarding bazar ledger with memo photo (Tier C if it posts money into the books)." The scope is
the matrix's Program-8 row of [research/competitor-matrix.md](../research/competitor-matrix.md) →
"8. Boarding": **daily bazar and expense entries with a photo of the memo**. Not here: the meal
rate from the month's expenses divided by meals ("later"), the health register ("later"),
inventory, kitchen stock or purchasing (MB-1: boarding is kept light).

## The books (BZ-1)

This is the boarding kitchen's **own ledger**. It does not post into the books (accounts, item 3:
still an unmerged Tier C draft); posting would make this PR Tier C and stack it on that chain.

- **Meanwhile:** an accountant who keeps the books enters the month's bazar total (the ledger's
  month page and print give it, by category) as one payment voucher by hand.
- **The follow-up (a small Tier C PR, after item 3b):** a read-only money-events interface in this
  module, as fees and donations have (`FeeMoneyEvents`, `DonationMoneyEvents`):
  `BazarMoneyEvents.count / list / get`, each event keyed `bazar-entry:<id>` (a PAYMENT voucher
  from the kitchen's cash, bank or mobile-money account, dated the entry's day, debiting a kitchen
  expense account by category) and `bazar-entry-void:<id>` (its reversal, dated the day the void
  was made). The tables below already carry everything it needs, so it changes none of them: a
  stable id, the day (`spent_on`), the amount in paisa, the method, the category, the status and
  the void's time (`voided_at`).

## Tables (migrations in the band `20261207600000`–`20261207609999`)

`20261207600000_stored_file_kind_bazar_memo` (alone: a new enum value cannot be used in the
transaction that adds it): `ALTER TYPE stored_file_kind ADD VALUE 'BAZAR_MEMO'`.

`20261207600100_bazar_ledger`:

1. **`bazar_entries`** (one purchase or expense): `spent_on` date, `category` (`bazar_category`:
   `BAZAR`, `FUEL`, `STAFF`, `UTENSILS`, `OTHER`), `items` (text 1–500: what was bought, as
   typed), `amount_paisa` (1 – 100 000 000: ৳10 lakh, `parseTaka`'s limit), `method`
   (`bazar_payment_method`: `CASH`, `BKASH`, `NAGAD`, `BANK`, `OTHER`), `reference` (optional,
   `^[A-Z0-9-]{3,30}$`, never for cash), the buyer (`buyer_user_id` → users, or `buyer_name` 1–100:
   exactly one), `shop_name` (optional, 1–100), `note` (optional, 1–300), `recorded_by_id` →
   users, `recorded_on` (the API's today when written; `spent_on` inside its window by a CHECK:
   review round 1, BZ-16), `client_request_id` (unique per institute), `status`
   (`bazar_entry_status`: `ACTIVE`,
   `VOID`), `voided_at`, `voided_by_id` → users, `void_reason` (3–500; the void fields set exactly
   when VOID). No hidden characters in any text (the donations' CHECK). Index
   `(tenant_id, spent_on)`.
   - Grants `SELECT, INSERT, UPDATE (status, voided_at, voided_by_id, void_reason, updated_at)`;
     **no DELETE**.
   - Trigger `bazar_entries_insert_guard` (invoker, pinned `search_path`): created live; never
     dated or recorded after the institute's today (`tenants.timezone`, the database's clock) or
     dated before 2000.
   - Trigger `bazar_entries_void_only`: ACTIVE → VOID once, every other column unchanged
     (compared as jsonb), for every role.
2. **`bazar_entry_photos`** (a memo photo of an entry): `entry_id` (composite key →
   `bazar_entries`), `file_id` + `file_kind` (composite key → `stored_files (tenant_id, id, kind)`,
   `file_kind` fixed `BAZAR_MEMO` by a CHECK, `file_id` unique: a file in one place), `position`
   (1–4, unique per entry: at most four photos), `added_by_id` → users, `client_request_id`
   (unique per institute), `created_at`.
   - Grants `SELECT, INSERT` only: a photo is never changed or removed (BZ-10), so its file can
     never be deleted while the row exists (the key is `ON DELETE RESTRICT`).
   - Trigger `bazar_entry_photos_insert_guard`: the entry is live (its row locked `FOR SHARE`, so a
     void and a photo never cross).
3. **`stored_files`** (the only existing table touched, and only its kind list): the enum value
   above, and its two CHECKs `stored_files_mime` and `stored_files_size` re-made with
   `BAZAR_MEMO` (JPEG only, at most 262 144 bytes); every other kind's rule is unchanged, word for
   word. No grant, policy, trigger or function changes.

All forced RLS with the wrapped `tenant_isolation` policy, composite keys `ON DELETE RESTRICT ON
UPDATE RESTRICT`, `UNIQUE (tenant_id, id)`, an index leading with `tenant_id`. Users are global, so
the service checks that the buyer holds an active staff membership here (the add-tenant-table
rule for `users` keys).

Exit: both tables `INSTITUTE` (`src/exit/tables.ts`); the photos are stored files and go under
`files/bazar-memo/` with the other images (the export reads every stored file through
`FileStore.exportPage`). Audit (`src/exit/retention.ts`): `bazar_entry` `MONEY_MARKS` (money, 7
years).

## The stored file kind `BAZAR_MEMO` (BZ-10)

Through the existing pipeline ([files.md](../files.md)): magic bytes JPEG/PNG/WebP only, the
50-megapixel limit before decoding, EXIF orientation applied and every metadata block (EXIF with
GPS, ICC, XMP) dropped, re-encoded as JPEG (quality 80 → 40, then smaller) into a **1600 × 1600
box** (a memo's handwriting stays readable) under a **256 KB cap**. The browser shrinks a chosen
photo to 1600 px first (`image-shrink.ts`). Uploads keep every existing limit (5 MB, 60 per person
per 10 minutes, 2 in flight per person, the institute's storage cap). A memo a day is about 70–90
MB a year of the institute's 1 GB.

## Rules in shared (`packages/shared/src/bazar.ts`, unit tested)

- `bazarWindow(today)`: the days an entry may be dated: from the 1st of the previous month to
  today (BZ-3), in the institute's calendar (Asia/Dhaka, the server's `todayAt`).
- `bazarDateProblem(date, today)`: `FUTURE_DATE` or `TOO_OLD` or null.
- `bazarVoidProblem({ entry, today, me, manages })` (who may void or add a photo, BZ-2, BZ-9):
  `ALREADY_VOID`; OWNER/ADMIN any live entry dated inside the window (`ENTRY_CLOSED` outside);
  an accountant only their own, on the day they recorded it (`NOT_OWN_ENTRY`, `ENTRY_CLOSED`).
- `bazarTotals(entries)`: live entries only: the total, the count, by category (in the fixed
  order), and the number voided.
- `bazarMonthDays(month, entries)`: every day of the month with its live total and count.
- `monthMealCount(...)`: the kitchen count (`kitchenCount`) summed over the month's days up to
  today (BZ-13).
- Schemas (`bazar-api.ts`): the create (amount as integer paisa; the form parses taka with
  `parseTaka`), the void, the queries.

## Routes (module BOARDING, `@Roles('OWNER', 'ADMIN', 'ACCOUNTANT')` on every one)

| Route                                                | Does                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /boarding/bazar/day?date=`                      | the day's entries (voided ones marked), its total and categories, window |
| `GET /boarding/bazar/month?month=`                   | by day, by category, the total, the entries, the meals count, the header |
| `GET /boarding/bazar/month/csv?month=&locale=`       | the month's entries as CSV (BOM, ASCII digits, formula-safe)             |
| `GET /boarding/bazar/buyers`                         | the institute's active staff (id and name) for the buyer field           |
| `GET /boarding/bazar/entries/:id`                    | one entry with its photos and what the caller may do                     |
| `POST /boarding/bazar/entries`                       | a new entry, idempotent per `clientRequestId` (`replayed: true`)         |
| `POST /boarding/bazar/entries/:id/void`              | void with a reason (BZ-9)                                                |
| `POST /boarding/bazar/entries/:id/photos?requestId=` | one memo photo (multipart `file`, `@OwnTransaction`), idempotent         |
| `GET /boarding/bazar/entries/:id/photos/:photoId`    | the photo (JPEG, ETag, `private, no-cache`)                              |

Errors: 422 `FUTURE_DATE`, `TOO_OLD`, `BUYER_NOT_STAFF`, `IDEMPOTENCY_MISMATCH`; 409
`ALREADY_VOID`, `ENTRY_CLOSED`, `TOO_MANY_PHOTOS`; 403 `NOT_OWN_ENTRY`; the files errors (400
`FILE_REQUIRED`, 422 `IMAGE_*`, 413, 429, 503 `IMAGE_BUSY`). Teachers and guardians 403 (no
boarding route, MB-13); BOARDING off 403; another institute's entry or photo 404.

## Screens (v3 kit; the boarding tabs gain one pill, "বাজার খরচ")

- **The day (`/boarding/bazar?date=`, phone first):** the date with ‹ › (never past today, never
  before the window), the day's total and its categories as pills, the entries as cards (category,
  amount, items, shop, buyer, method; a camera mark with the photo count; voided ones struck
  through with the reason), and **নতুন খরচ** (new entry).
- **New entry (`/boarding/bazar/new`):** date (today; the window's days), category (five
  pills), amount (taka, Bangla digits accepted), items, shop, buyer (a staff member from a list,
  or a typed name), method (cash first) and the reference when not cash, note, and **memo photos**
  (the phone camera, `capture="environment"`, or the gallery; up to four, previews). Save stores
  the entry, then sends each photo; a photo that fails stays on screen with "try again" (the entry
  is saved).
- **One entry (`/boarding/bazar/entries/[id]`):** every field, the photos large (tap to open),
  who recorded it and when, **Add photo** and **Void** (with the reason) when allowed.
- **The month (`/boarding/bazar/month?month=`):** the total, the meals count beside it as
  information, by category (a bar list), by day (a table on a desk, cards on a phone; a day opens
  the day page), CSV and Print.
- **Print (`/boarding/bazar/print?month=`):** A4 portrait: the institute header (logo, name,
  address, phone), the month, the entries by day (date, category, items, shop, buyer, method with
  its reference, amount; each day's subtotal; voided entries left out and counted in a note),
  totals by category
  and the month's total, signature lines (prepared by; the accountant; the head of the institute
  by the profile's title, e.g. মুহতামিম), the day printed.

## Tests

- **Shared:** the window in Asia/Dhaka (month starts, January back to December, a leap February,
  just after midnight in Dhaka while UTC is still the day before), the date problems, the void
  rules for each role, month totals by day and category on hand-computed numbers (voided entries
  left out), the meals count, the schemas.
- **Database (`packages/db/test/bazar-rls.test.ts`):** forced RLS (another institute cannot read,
  write or point a key at A's rows or files), grants (no DELETE; UPDATE only of the void columns;
  photos insert-only), every CHECK, the triggers (created live, a future date refused, the void
  once and nothing else, a photo on a voided entry refused), at most four photos, the photo's
  kind fixed, a file in use not deleted, the new kind's cap and format; `schema-safety` lists
  both tables; `exit-classification` passes.
- **API (`apps/api/test/bazar.e2e-spec.ts`):** each route; the roles (OWNER, ADMIN, ACCOUNTANT,
  TEACHER, GUARDIAN); module off; another institute; the window; idempotency (a replay, a
  mismatch, two at once); voids (admin, the accountant's own the same day, closed outside the
  window); photos (stored as a JPEG without EXIF inside the box, a non-image refused, over 5 MB
  413, a fifth refused, a replay stores nothing twice, read by the accountant, refused to a
  teacher, 404 to another institute); the day and month figures on a known set; the CSV; audit.
- **Web unit (`apps/web/src/lib/bazar.test.ts`):** the day's and month's ‹ ›, the category bars,
  the form's problems and payload, the save attempt (its request id kept, and the fields locked,
  only while no answer came: BZ-15), the default buyer, which entries take a photo, and the photos
  sent one by one (a failure kept for a retry with its request id).
- **Playwright (CI only, `apps/web/e2e/bazar.spec.ts`):** on a 390 px phone the owner (the demo
  madrasa has no admin) enters a day's bazar with a memo photo, voids one with a reason, and
  prints the month's ledger; the accountant enters last month's expense (bought by them by
  default) and voids it the same day under the suite's fixed day (BZ-16).

## Demo (`packages/db/src/seed`)

`nur-madrasa` gets a few entries over this month and the last (rice and vegetables, gas, the
cook's wage), one voided; no photos (no image in the seed). Docs: demo-accounts.md → Boarding.
