# Documents: templates, presets and printing (sprint 1 P8)

An owner or admin prints the institute's student ID cards from a ready design, on a card printer
(CR80) or on A4 sheets with crop marks, front and back. The same templates will carry admit cards,
transfer certificates, testimonials and the marksheet's header and footer, which P9 issues. The
plan with decisions P8-A to P8-P is [plans/sprint-1-p8-documents.md](plans/sprint-1-p8-documents.md);
P8a (this) is the model, the presets, the templates API and ID card printing; P8b adds the designer
and uploaded artwork.

Module CORE (S3, one constant in `apps/api/src/documents/documents.module.ts`), OWNER and ADMIN
only (P8-E). Admit cards and marksheets also need EXAMS (422 `MODULE_DISABLED`; their presets and
templates are not listed without it).

## A template is data, never markup

A template has a kind (`ID_CARD`, `ADMIT_CARD`, `TC`, `TESTIMONIAL`, `MARKSHEET`), a language
(`bn` or `en`: its digits and dates follow it, P8-N), a page (`CR80` 54 × 85.6 mm, `A5`, `A4`) and
an orientation, an optional A4 sheet, and one or two sides. A side (`Layout`,
`packages/shared/src/documents/layout.ts`) is a list of positioned elements:

| Element | What it holds                                                                                                               |
| ------- | --------------------------------------------------------------------------------------------------------------------------- |
| `text`  | 1–40 segments, each static text or a field (`{ s }` / `{ f }`); one of four faces; size; colour                             |
| `image` | `student.photo`, `institute.logo`, `institute.signature`, `institute.seal` or the template's own artwork (`{ asset }`, P8b) |
| `qr`    | the verification QR: an issued document's address (P9a); a document not issued yet prints the box empty (P8-A)              |
| `rect`  | a fill and a stroke                                                                                                         |
| `line`  | a line across its box (rotate 90° for a vertical one)                                                                       |
| `block` | `exam_routine`, the admit card's routine (P9 fills it)                                                                      |

- **Units:** every number is an integer: positions and sizes in 0.1 mm, font sizes in 0.1 pt.
  The screen scales; print is exact.
- **One schema** (`layoutSchema(kind, page, orientation)`, `layout-schema.ts`, zod, every object
  strict) is checked by the API on every save (422 `LAYOUT_INVALID {issues: [{path, code}]}`) and
  by `document-presets.test.ts` for every preset. It refuses: an unknown key anywhere (`style`,
  `html`, `src`, `url`), an unknown element type, a colour other than `#rrggbb`, a face other than
  the four, a fractional or out-of-range number, an element off the page (a 90° or 270° turn
  covers its turned box) or within 5 mm of an A4 or A5 edge (a CR80 card may go to its edge), an
  element under 1 mm (lines excepted), duplicate ids, more than 80 elements, more than 500 static
  characters in a text, a side over 64 KB as PostgreSQL stores it (`jsonbTextBytes`), a field the
  kind may not print, more than one QR or a QR on a kind P9 does not register (ID card, TC,
  testimonial, marksheet), a QR under 12 mm or not square (or 4 mm taller with its code), a block
  outside an admit card, and on a marksheet an element outside its header and footer bands (the
  body is the report card's own table, S29).
- **Text that looks like markup is just text**: `<img src=x onerror=alert(1)>` is saved and
  printed literally.
- **The database backs it** (`document_templates_front` and the like): each side a JSON object of
  at most 64 KB, a sheet of at most 2 KB and only on a page smaller than A4.

### Fields (`fields.ts`)

One registry: each key, the kinds that may print it and its format. **The format decides the
digits, never the template:** identifiers (student code, roll, EIIN, blood group, serial,
verification code) and phones are ASCII in both languages; dates and years are in the template's
digits (Bangla digits in a `bn` template); labels are the institute's own words (`tenant_labels`:
a coaching centre's "কোর্স" and "আইডি"). A field without a value prints nothing.

| Group       | Keys                                                                                                        | Kinds                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `institute` | names, short name, addresses, e-mail, website, head's title and name (bn/en), phone, EIIN, established year | all                                                                      |
| `label`     | class_level, section, roll, student, study_group, academic_year, shift                                      | all                                                                      |
| `student`   | names, father's and mother's names (bn/en), code                                                            | all (parents' names optional on ID cards: no preset prints them, P8-x13) |
| `student`   | date_of_birth, blood_group                                                                                  | ID card, TC, testimonial                                                 |
| `student`   | gender, religion, birth_registration_no, present/permanent address, child_relation_en, pronoun_en           | TC, testimonial (P8-M)                                                   |
| `enrolment` | year, class (bn/en), section, group (bn/en), shift, roll                                                    | all                                                                      |
| `guardian`  | phone (the primary guardian)                                                                                | ID card (P8-M)                                                           |
| `document`  | issue_date (today), valid_until (the academic year's end, P8-L)                                             | all / ID card                                                            |
| `document`  | serial, verify_code (P9), duplicate_mark (P9)                                                               | registered kinds / leaving papers, marksheet                             |

`tc.*`, `board.*`, `exam.*` and `seat.*` are P9's and refused until then. `resolveText` turns a
text's segments into the printed string, for the print page and the designer's preview alike.

## Presets per institute type

`packages/db/src/reference-data/document-presets.ts`, seeded by `seedTemplates()` (upsert by key,
an unchanged preset untouched, a key that left the list deleted). Global, read-only for the app
(`document_template_presets`). Keyed by `institute_types.key` (null: every type); no code names a
type (`apps/api/src/documents/no-type-keys.spec.ts` scans every documents folder).

| Preset                                         | Type           | Kind            | Page, sheet                             |
| ---------------------------------------------- | -------------- | --------------- | --------------------------------------- |
| `id-card-landscape-bn`, `id-card-landscape-en` | every type     | ID card         | CR80 landscape, 2 × 5 on A4, two sides  |
| `id-card-portrait-bn`, `id-card-portrait-en`   | every type     | ID card         | CR80 portrait, 3 × 3 on A4, two sides   |
| `admit-card-bn`, `admit-card-en`               | every type     | admit card      | A5 landscape, 1 × 2 on A4               |
| `marksheet-header-bn`, `marksheet-header-en`   | every type     | marksheet       | A4 portrait, header 45 mm, footer 35 mm |
| `tc-bn`, `testimonial-bn`                      | NCTB_SCHOOL_BN | TC, testimonial | A4 portrait                             |
| `tc-en`, `testimonial-en`                      | NCTB_SCHOOL_EN | TC, testimonial | A4 portrait                             |

- An ID card's front: logo, institute, photo, "শিক্ষার্থী পরিচয়পত্র", name, class, section,
  roll, code, blood group, valid until, the QR box (16 mm). Its back: "if found, please return
  to", the institute's address and phone, the guardian's phone, the seal, the head's signature
  and title.
- **The TC and testimonial wordings are drafts (P8-P)**, to be checked with the owner and one real
  school's papers before release; P9's fields (date and reason of leaving, the board result) are
  blank lines until then. Each institute edits its own copy.
- Coaching centres get no TC or testimonial; madrasa presets (Sprint 2, M1) are new rows in the
  same file.

An institute copies a preset into its own `document_templates` row ("Add this" on `/documents`,
P8-F: no copy at provisioning, no backfill); the copy keeps the preset's key
(`source_preset_key`).

## Templates, versions, artwork (the tables)

[database.md](database.md) → Documents. In short: `document_templates` (tenant, archived never
deleted, `kind` and `source_preset_key` fixed, one live default per kind), its immutable
`document_template_versions` (every create and save writes the next one in the same transaction,
P8-B: P9's documents point at the exact layout they were printed with) and
`document_template_assets` (P8-C: a kind-bound foreign key to this institute's `DOCUMENT_ASSET`
file, used in one place, never deleted while its template exists; at most 8 per template; the
upload route is P8b's).

## The API

| Route                                                                 | Does                                                                                                                                                                                                                        |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /documents/presets?kind`                                         | presets for the institute's type (from its tenant row) and every type, its language's first                                                                                                                                 |
| `GET /documents/templates?kind&archived`                              | the institute's live (or archived) templates                                                                                                                                                                                |
| `POST /documents/templates`                                           | `{presetKey}`, `{copyOf, name}` (artwork copied into new files) or `{kind, page, orientation, name}`; version 1                                                                                                             |
| `GET /documents/templates/:id`                                        | the template with its artwork's ids                                                                                                                                                                                         |
| `PUT /documents/templates/:id`                                        | the whole template with `expectedVersion`; 409 `TEMPLATE_CHANGED`, 422 `LAYOUT_INVALID`, 409 `TEMPLATE_ARCHIVED`                                                                                                            |
| `POST /documents/templates/:id/default`, `/archive`, `/restore`       | the kind's default (the old one cleared), archive (a default stops being one), restore                                                                                                                                      |
| `GET /documents/templates/:id/versions?page&pageSize`, `/versions/:v` | who saved which version, newest first, 50 a page (at most 100) / one version's layout                                                                                                                                       |
| `GET /documents/preview-data?kind&studentId`                          | one student's values (the designer's preview, P8b)                                                                                                                                                                          |
| `POST /documents/id-cards/print-data`                                 | `{templateId, sectionId, part?}` (the section's active students) or `{templateId, studentIds}` (422 `NOT_ACTIVE` with the ids of any not active): at most 100 students (422 `TOO_MANY` with the count); 422 `KIND_MISMATCH` |
| `POST /documents/photos`                                              | `{studentIds}` (at most 20): one `multipart/form-data` part per student with a photo; 30 a minute per person (429 past that)                                                                                                |

- **A save** takes the template's row `FOR UPDATE`, compares the version, validates every side, the
  sheet (`sheetFits`) and the artwork (only this template's own assets, `unknown_asset`), writes
  the template and its next version, and audits `document_template` `UPDATE` with
  `{fromVersion, toVersion}` (never the layout). **A save that changes nothing writes nothing**
  (the same version, no version row, no audit), so saving again and again does not grow the
  history. One person may create 30 templates and save 120 times in 10 minutes (429 with
  `Retry-After` past that, P8-x12). Create, default, archive and restore are audited too. Making a default takes the kind's lock (an advisory lock on the institute and the kind) before any
  row's, so two at once take turns.
- **Document data** (`DocumentDataService`) comes from CORE rows in the request transaction: the
  institute profile (`InstituteProfileService`, its registered name standing in for a profile
  not filled in), the labels, today in the institute's time zone and the year's end, and per
  student the record, this year's enrolment, the primary guardian's phone and the photo's id and
  hash. **Each student carries only the fields the kind may show (P8-M):** an ID card's data never
  holds the birth registration number, the addresses, the gender or the religion. Deactivated
  students are absent (404 for one); leavers are not (P9's TC needs them).
- **A section's print** is its active students of the current year in roll order, in parts of 100
  (P8-J): `total`, `part` and `parts` come back with the data. Another institute's section is 404;
  its students are simply absent from a list of ids.
- **Photos come 20 a request** in one multipart answer (`Cache-Control: private, no-store`): a class
  of 100 is 5 requests, within the per-person limit of 300 a minute, where one request per photo
  would not be, and the page keeps every image it fetched (the shared image cache keeps 100).
  The photo route reads through `FileStore` (`get`; `metaMany` for a print's hashes).
- **The JSON body of a save is at most 100 KB** (the API's body limit): both sides together stay
  under it, the 64 KB CHECK is per side.

## Printing (`/documents/id-cards`, decision P8-D)

The browser prints, as report cards and receipts do: the person prints or saves as PDF; the API
sends data, never PDFs.

- **Choose** (`/documents/id-cards`): the class and section, the design (the kind's main design
  first), the paper (the template's A4 sheet or a card printer, one card per page), the sides
  (both, fronts only, backs only for printers without duplex) and the printer's flip (long edge,
  short edge, not mirrored). A section over 100 prints in parts: the print page offers them ("১–১০০",
  "১০১–১৬০") from the API's own count of the active students it prints.
- **The print page** (`/documents/id-cards/print`): `PrintPages`
  (`apps/web/src/components/documents/print-sheet.tsx`) lays out exact pages on named `@page`
  rules in `globals.css` (`doc-cr80-l` 85.6 × 54 mm … `doc-a4-l`, margin 0), with the receipt's
  isolation (only the print area stays in the flow). Page sizes come from this fixed set, never
  from template data.
- **Sheets** (`packages/shared/src/documents/geometry.ts`, pure, tested): `sheetPositions` centres
  CR80 cards on A4 (landscape 2 × 5 at 19.4 × 13.5 mm, portrait 3 × 3 at 24 × 20.1 mm, at least
  5 mm of paper around), A5 pages from the corner; a back sheet mirrors each slot for the flip
  (long edge: x ↦ 210 mm − x − w); `cropMarks` draws 3 mm marks 2 mm outside the cards at both ends
  of every cut line (0.1 mm wide, fronts only); `printOrder` gives front, back, next front… (or
  fronts only, backs only).
- **Ready before print:** the Print button stays disabled ("ছবি প্রস্তুত হচ্ছে: …") until every
  face and weight the template uses has loaded (and the Latin face, which draws the ASCII digits
  on a Bangla card) and every image has decoded. Photos are scaled in the browser to the size they
  print at (300 dpi, covering the photo's box), so 100 cards hold about 100 small bitmaps; every
  object URL lives in the page's own image cache until the page closes. **Each part is its own
  print:** switching part starts over (nothing loaded, no fonts waited for, no overflow counted),
  while photos already decoded for another part are reused, so going back fetches nothing. A 429
  from the photo throttle is waited out once (its `Retry-After`, at most 30 s) before the page
  prints without the missing photos.
- **Shrink to fit (P8-I):** a text with `fit: shrink` takes the largest size on the 0.5 pt grid
  that fits (a binary search), at least 6 pt; still too long, the screen outlines it in red, the print clips it, and the page says how
  many cards have text that does not fit.
- **The QR** (P9a): an issued card prints its QR (and its snapshot, see The register); a student
  without a live card prints with the QR box empty, and the page counts both. "Issue cards for the
  N without one" and "Issue new cards for everyone" are on this page.
- **The test page** (a 100 mm ruler and a CR80 outline) checks the printer's scale. Print at 100 %
  ("Fit to page" off); a card printer needs its driver's CR80 paper. There is no bleed: cards
  butt, so a coloured background to the edge can show a hairline after a slightly off cut (the
  presets use light backgrounds).
- **Bangla in print:** the faces are the app's own (P8-G: Noto Sans Bengali, Anek Bangla 600,
  Plus Jakarta Sans, Noto Naskh Arabic); Chrome shapes conjuncts and embeds the subset faces in
  "Save as PDF".

## The register (sprint 1 P9a)

Every issued ID card (and, with P9b, transfer certificate, testimonial and marksheet) is one row of
`issued_documents` ([database.md](database.md) → Documents): its kind, student, the exact template
version it prints with (P8-B), a gap-free serial, a snapshot of everything printed (`data`), the
public fields copied at issue (the student's names and class, S32) and the SHA-256 of its
verification code. Admit cards are printed, never registered (P9-F). Plan and decisions P9-A to
P9-V: [plans/sprint-1-p9-documents-register.md](plans/sprint-1-p9-documents-register.md); what was
decided alone: [decisions-pending.md](decisions-pending.md) → Sprint 1, P9a.

- **Two numbers, two jobs.** The **serial** (`ID-2026-0412`, `TC-2026-0007`, `TM-…`, `MS-…`,
  `formatDocumentSerial`) is for people: per institute, kind and the calendar year of the issue
  date, gap-free (`document_serial_counters`, reserved in one statement in the issuing
  transaction, so a rolled-back issue gives its numbers back), ASCII always. The **verification
  code** is for the QR: 128 bits, `HMAC-SHA256(DOCUMENT_CODE_KEY, "jantrik/doc-code/v1:" + id)`
  truncated, as 26 Crockford base32 characters (`code-text.ts`; typed input is normalised: case,
  spaces, dashes, `O` → `0`, `I`/`L` → `1`). The public page never takes a serial.
- **The code is never stored, logged, audited or put in Redis or a job.** The row keeps
  `SHA-256(code bytes)` and `code_key_fp` (8 hex of the key's HMAC fingerprint); the API derives
  the code again for each print (`DocumentCodes`), so a reprint carries the same QR. A reprint
  after `DOCUMENT_CODE_KEY` changed is refused (409 `CODE_KEY_CHANGED`: reissue instead);
  verification never needs the key. A test scans every text, jsonb and bytea column, the audit
  log, the captured logs and every Redis key and value for the code.
- **The QR** holds `WEB_PUBLIC_URL/v/<code>` (P9-D), byte mode, ECC M: for a base of up to 40
  characters at most version 5 (37 × 37 modules). The renderer draws it as an SVG of
  `QRCode.create`'s module matrix (`components/documents/qr-code.tsx`), with a 2-module quiet zone;
  with `showCode` the code prints under it in groups of four (P9-R; off on the ID card presets).
- **Issued means immutable.** `jantrik_app` may only INSERT and UPDATE the printing counters and
  the one-way revocation (column grants); a revoked row never changes again (the restrictive
  policy `issued_documents_frozen_when_revoked`); no DELETE. Editing the student, the profile or
  the template never changes what an issued document shows; images print only while they are the
  same file they were at issue (P9-J).
- **Validity is computed, not copied** (P9-I, `state.ts` and the database's `document_validity`,
  tested to agree): a revoked document is REVOKED; a deactivated student's documents are not
  valid; a live ID card is valid only while its student is ACTIVE (a leaver's card: not valid,
  "the student left"); a live TC only once the student has left ("came back" otherwise);
  testimonials and marksheets stay valid. The register shows VALID, REVOKED or NOT_VALID with why;
  the public page only VALID or REVOKED.

| Route (CORE, OWNER/ADMIN, P9-B)                                      | Does                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /documents/issued?kind&year&state&q&studentId&page`             | the register, newest first, 50 a page: serial, kind, student, class at issue, issued on and by, state, prints; `q` is a serial (`id-2026-0412`), a student code or part of a name (Bangla digits accepted)                                             |
| `GET /documents/issued/:id`                                          | the row, its snapshot, its template version, the chain (`reissueOf`, `reissuedAs`)                                                                                                                                                                     |
| `POST /documents/issued/:id/print`                                   | one more print of exactly what was issued: the version's layout, the snapshot with the serial and code, `verifyUrl`, `duplicate` (after the issue day), which images are `unchanged`; 409 `DOCUMENT_REVOKED`, `DOCUMENT_NOT_VALID`, `CODE_KEY_CHANGED` |
| `POST /documents/issued/:id/revoke` `{reason, note?}`                | LOST, DAMAGED, WRONG_DATA, CANCELLED or OTHER, a note of at most 500 (REPLACED is a reissue's); 409 `ALREADY_REVOKED` (two at once: one wins)                                                                                                          |
| `POST /documents/issued/:id/reissue` `{reason, note?}`               | ID cards (P9a): revokes it with the reason and issues a new one from current data (a new serial and code, `reissue_of`); two at once give one new card                                                                                                 |
| `POST /documents/id-cards/issue` `{templateId, studentIds, replace}` | at most 100: a card for each active student without a live one (`alreadyIssued` otherwise); with `replace`, the live ones are revoked as REPLACED and new ones issued; leavers and deactivated students are `skipped`                                  |
| `POST /documents/id-cards/print-data` (P8's, extended)               | each student with a live card carries it (`card`: its snapshot, serial, `verifyUrl`, version, unchanged images) and counts a print; `versions` holds older layouts of the template; cards of another design: `elsewhere`                               |

- **Issuing** reserves the serials in one statement, makes each row's id (UUIDv7) and code in the
  API, inserts the rows and audits each (`issued_document` CREATE: kind, serial, student, template
  version, reissue of). Revocations and prints are audited too (UPDATE: the reason; the print
  count); never the code, never the snapshot. The students' rows are locked first, so two issues
  for one student take turns; the partial unique index (one live ID card and one live TC per
  student, one live marksheet per student and exam) stands behind it.
- **The web:** `/documents/register` (filters, search, a side panel with the facts, the chain,
  Print again, Revoke, Reissue); the ID card print page issues cards for the students without one
  or new cards for everyone, and prints each issued card with its QR; the student page has a
  "Documents" card (OWNER/ADMIN).

## Public verification (sprint 1 P9a)

`GET /public/verify/:code` (`apps/api/src/documents/public/`) is `@Public()`, opens no
institute's transaction (a code scan keeps `Db`, `TenantJobRunner` and `AuditService` out of the
folder) and answers exactly the S32 fields:
`{institute: {name}, kind, serial, student: {nameBn, nameEn}, classAtIssue: {bn, en}, issuedOn,
status: 'VALID' | 'REVOKED'}`. Never a photo, a date of birth, a phone, the snapshot or why it was
revoked.

- **In order:** the address's limits (30 a minute and 300 an hour, `rl:verify-min:` and
  `rl:verify-hour:`, counted only when both have room) before any database call; then the
  address's not-found budget, read only (`rl:verify-miss:`, 50 an hour); then the code's text
  (malformed: a miss, no database); then `public.document_verify(sha256)` in a transaction with no
  institute and no person. A found document never spends the not-found budget, **and once the
  budget is spent a found document is still answered**: only guesses (unknown or malformed codes)
  get 429 for the rest of that hour, so nobody sharing an address (a school's Wi-Fi, a carrier's
  NAT) can lock verification out (P9-Q as changed after the review of #56). No budget is shared
  between addresses: an IPv6 address counts by its /64, an IPv4-mapped one (`::ffff:a.b.c.d`) as
  its IPv4 address. The API's own limit of 600 unauthenticated requests a minute per address
  applies as well. Variables: `DOCUMENT_VERIFY_PER_ADDRESS_PER_MIN`,
  `DOCUMENT_VERIFY_PER_ADDRESS_PER_HOUR`, `DOCUMENT_VERIFY_MISSES_PER_HOUR`.
- **At most 8 lookups at once per API process** (`VERIFY_LOOKUPS_AT_ONCE`): each holds a
  transaction on the API's shared pool, so a flood of well-formed codes never takes the
  institutes' connections; past it, 503 `BUSY` with `Retry-After: 1`.
- **A malformed and an unknown code answer byte for byte alike:** 404 `DOCUMENT_NOT_FOUND`. A path
  Express cannot decode (a broken percent escape) is the same counted 404, never a 400 that echoes
  it (`verify-paths.ts`, mounted before the guards). Every answer, errors and the API's own 429
  too, carries `Cache-Control: no-store`. An error logs the hash's first 8 hex characters, never
  the code.
- **What the institute typed is shown as text only:** the names and class copied at issue lose
  bidi and other hidden format characters (`publicDocumentText`; ZWNJ and ZWJ stay for Bangla),
  and the page isolates them in `<bdi>`.
- **`WEB_PUBLIC_URL` must be an https origin in production** (no path, query, fragment or login,
  not a local host): the API refuses to start otherwise, and `DocumentCodes` checks it again.
- **The institute shown is Jantrik's registered name** (`tenants.name`, which an institute cannot
  change, P9-G), so an impostor cannot borrow a famous school's name through its profile. Papers
  of TRIAL, ACTIVE and SUSPENDED institutes verify; an ARCHIVED institute's answer "not found"
  (P9-H).
- **The function and its role:** `document_verify` is owned by the NOLOGIN `jantrik_verify`,
  which reads only the register's public columns, the tenant's name and status and the student's
  status and deactivation ([database.md](database.md) → Documents). An SQL injection running as
  `jantrik_app` can call it with any hash: it learns no more than the public page.
- **The page** `/v/<code>` (what the QR opens) and `/v` (type the code): `(public)` group, no
  session restored, fetched from the browser with no credentials (P3-U), bn by default with the
  language switch; `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`,
  `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` (`next.config.ts`);
  one card: VALID (success) or not valid (destructive) or "no document has this code", then the
  registered institute as its heading, the kind, the serial, the student, the class at issue and
  the date, and "check that the name and class match the paper in your hand" (the page proves a
  document exists, not that the paper in hand is unaltered). Size budget: the login page's.

## Template safety (review focus 1)

Nothing a template holds reaches the page as markup, CSS or an address:

- the schema above refuses every shape outside the whitelist on save;
- the renderer (`apps/web/src/components/documents/document-side.tsx`) builds every style itself
  from numbers (mm, pt), checks each colour again as `#rrggbb`, maps the four faces to the app's
  own CSS variables, renders text as React children (escaped), and gives an `<img>` only an
  object URL the page made (`isObjectUrl`);
- ESLint's `react/no-danger` is an error in the documents folders, and
  `template-safety.test.ts` fails on `dangerouslySetInnerHTML`, other HTML sinks, a style string,
  any href but a fixed in-app path, or an image src not from the renderer's checked URL;
- there is no Content-Security-Policy header, so none of this relies on one.

## What comes next

- **P8b:** the designer (drag, resize, 0.5 mm snap, properties, undo and redo, live preview with a
  real student, version history) at ≥ 1024 px with a read-only preview on phones; uploaded
  artwork (`PUT /documents/templates/:id/assets` through the image pipeline, at most 8); a blank
  template from the documents page (today `POST /documents/templates {kind, page, orientation,
name}` exists, but without the designer there is nothing to put on it); a student search on
  the ID card page (`print-data` already takes chosen `studentIds`).
- **P9b:** the TC, testimonial, admit card and marksheet issued from these templates with their
  own fields (`tc.*`, `board.*`, `exam.*`, `seat.*`) and the exam routine block, through the
  register above.
