# Documents: templates, presets and printing (sprint 1 P8)

An owner or admin prints the institute's student ID cards from a ready design, on a card printer
(CR80) or on A4 sheets with crop marks, front and back. The same templates will carry admit cards,
transfer certificates, testimonials and the marksheet's header and footer, which P9 issues. The
plan with decisions P8-A to P8-P is [plans/sprint-1-p8-documents.md](plans/sprint-1-p8-documents.md);
P8a (this) is the model, the presets, the templates API and ID card printing; P8b adds the designer
and uploaded artwork.

Module `DOCUMENTS` (CORE until self-serve step 2a, S3; one constant, `DOCUMENTS_MODULE` in
`apps/api/src/documents/documents.constants.ts`; [plans/self-serve-saas.md](plans/self-serve-saas.md)
→ SS-2a), OWNER and ADMIN only (P8-E). Admit cards and marksheets also need EXAMS (422
`MODULE_DISABLED`; their presets and templates are not listed without it).

**While `DOCUMENTS` is off:** every route here answers 403 "Module not enabled", the guardian's
requests (`/me/children/:id/document-requests`) included; the sidebar has no Documents item, the
pages show the locked-module page, a student's page has no documents card and a guardian's child
card no documents line. Three things keep working:

- the print photos (`POST /documents/photos`, CORE, as exams' admit cards and report cards load
  them);
- the public verification (`/v/<code>`): an issued paper stays verifiable;
- issuing an exam's marksheets, which needs EXAMS only (the owner's decision of 28 Dec 2026,
  MK-1 to MK-5 in [plans/self-serve-saas.md](plans/self-serve-saas.md); Marksheets below). The
  marksheets print with the institute's design, or the standard one; changing the design and the
  register (its list, revoke and reissue) stay DOCUMENTS', so "replace" on the issue page is how a
  marksheet is issued again.

Nothing is deleted.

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
| `block` | `exam_routine`, the admit card's routine: the student's own papers (date, time, subject), P9b                               |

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
| `student`   | names, father's and mother's names (bn/en), code; `name` (the template's language, else the other, P9b)     | all (parents' names optional on ID cards: no preset prints them, P8-x13) |
| `student`   | date_of_birth, blood_group                                                                                  | ID card, TC, testimonial                                                 |
| `student`   | gender, religion, birth_registration_no, present/permanent address, child_relation_en, pronoun_en           | TC, testimonial (P8-M)                                                   |
| `enrolment` | year, class (bn/en), section, group (bn/en), shift, roll                                                    | all                                                                      |
| `guardian`  | phone (the primary guardian)                                                                                | ID card (P8-M)                                                           |
| `document`  | issue_date (today), valid_until (the academic year's end, P8-L)                                             | all / ID card                                                            |
| `document`  | serial, verify_code (P9), duplicate_mark (P9)                                                               | registered kinds / leaving papers, marksheet                             |
| `exam`      | name (bn/en), starts_on, ends_on (P9b)                                                                      | admit card, marksheet                                                    |
| `seat`      | room, number (a count, the template's digits), place ("কক্ষ ১০১, আসন ৭"; nothing without a seat) (P9b)      | admit card                                                               |

`tc.*` (TC), `board.*` and `testimonial.*` (testimonial) are P9b's (Transfer certificates,
Testimonials); `exam.*` and `seat.*` are the admit card's and the marksheet's (Admit cards, Marksheets). `resolveText` turns a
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
| `admit-card-bn`, `admit-card-en`               | every type     | admit card      | A5 landscape, 1 × 2 on A4 (P9b's card)  |
| `marksheet-header-bn`, `marksheet-header-en`   | every type     | marksheet       | A4 portrait, header 45 mm, footer 35 mm |
| `tc-bn`, `testimonial-bn`                      | NCTB_SCHOOL_BN | TC, testimonial | A4 portrait                             |
| `tc-en`, `testimonial-en`                      | NCTB_SCHOOL_EN | TC, testimonial | A4 portrait                             |

- An ID card's front: logo, institute, photo, "শিক্ষার্থী পরিচয়পত্র", name, class, section,
  roll, code, blood group, valid until, the QR box (16 mm). Its back: "if found, please return
  to", the institute's address and phone, the guardian's phone, the seal, the head's signature
  and title.
- **The TC and testimonial wordings are drafts (P8-P)**, to be checked with the owner and one real
  school's papers before release; P9b put its fields (date and reason of leaving, the board
  result) where the blank lines were (Testimonials → The presets stay drafts). Each institute
  edits its own copy.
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
  the public page only VALID or REVOKED. A marksheet whose class was published again (or
  unpublished) since its issue is also shown as **changed since issue** (`changedSinceIssue`,
  computed, P9-O): it stays valid, and a reprint shows the marks it was issued with.

| Route (DOCUMENTS, OWNER/ADMIN, P9-B)                                 | Does                                                                                                                                                                                                                                                   |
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

## Transfer certificates (sprint 1 P9b)

A transfer certificate (ছাড়পত্র, `TC-2026-0007`) is issued to a leaver through the register,
with its serial and the verification QR, from the institute's TC template (the school presets are
drafts, P8-P). Plan: [plans/sprint-1-p9-documents-register.md](plans/sprint-1-p9-documents-register.md),
Tasks 10–12 and 15; S25, P9-M, P9-N; what was decided alone: [decisions-pending.md](decisions-pending.md)
→ Sprint 1, P9b. Admit cards and marksheets (Tasks 13 and 14) are below (Admit cards, Marksheets).

- **Who and when.** OWNER and ADMIN (P9-B), module DOCUMENTS. A student who has left (graduated,
  transferred, dropped out, inactive) gets one as they are; a student still ACTIVE leaves in the
  TC's own transaction (the wizard's first step: status, date, reason, through P5's
  `StudentAdminService.leave`, audited there). A deactivated student gets none (409
  `DEACTIVATED`). **One live TC per student** (the register's partial unique index, and the
  student's row lock before it): a second is 409 `TC_EXISTS {serial}`; corrections are a reissue
  (`POST /documents/tc/:id/reissue`: the live TC is revoked with the reason given, the corrected one
  gets a new serial and QR, `reissue_of` links them, the dues are checked again).
- **The transaction, in order:** the student's row `FOR NO KEY UPDATE` (not `FOR UPDATE`: a fee
  payment holding the fee locks inserts rows pointing at the student, a key-share check that
  `FOR UPDATE` would block while the TC waits for those fee locks: a deadlock); a live TC; the
  template (`KIND_MISMATCH`, `TEMPLATE_ARCHIVED`); the leaving rule (ACTIVE without `leaving`: 422
  `LEAVING_REQUIRED`; a leaver with one: 422 `ALREADY_LEFT`); the dues; the leaving; the issue.
  **Any refusal rolls back all of it, the leaving included.**
- **The dues (S25, P9-M)** come from the fees module's own `FeeBalanceReader.owedToday` (the
  ledger's answer, after generating the student's dues as the ledger does; [fees.md](fees.md) →
  Transfer certificates). The balance the person saw (`expectedBalancePaisa`, null without FEES)
  must still be the balance, or 409 `DUES_CHANGED {balancePaisa}` (the wizard shows the dues step
  again). Above zero a reason of 10–500 characters is required, or 409
  `TC_DUES_UNPAID {balancePaisa}`. The balance and the reason are kept in the snapshot; the audit
  row (`issued_document` CREATE) adds `duesOverridden` and `balancePaisa` (never the reason's text,
  never the code). Without FEES there is no check and no claim.
- **What it records** (the snapshot's `tc`): the leaving date, status and reason, conduct, last
  class (prefilled with the last enrolment's class in the template's language), last exam (typed,
  or picked from the student's published exams of their last year through `ExamDocumentsReader`),
  remarks, the balance and the reason. A leaving paper's data carries the student's **last
  enrolment**: the latest one whose year had started by the leaving date (or today), so a leaver
  of an earlier year prints their class and a promotion already applied into a year that has not
  begun does not count; the latest of all only when no year had started. A TC's "class at issue"
  (the register and the public page) is the last class it prints.
- **Fields** (TC only): `tc.left_on` (a date in the template's digits), `tc.leave_status`,
  `tc.leave_reason` (the reason typed, else the status in words), `tc.conduct`, `tc.last_class`,
  `tc.last_exam`, `tc.remarks`, and `tc.dues_note`: "সকল পাওনা পরিশোধিত।" / "All dues paid."
  **only at a zero balance**, nothing with dues owed or without FEES (the paper never claims what
  is not true).
- **Validity** (P9-I): a live TC is VALID while the student has left. **A student who comes back
  (P5's return) has their live TC revoked in the return's transaction** (CANCELLED, with a note;
  `StudentReturnHooks`), so leaving again never makes the old paper valid again; a new leaving
  gets a new TC.
- **An older design** (a copy of the draft made before P9b, which prints "has paid all dues" as
  static text) is refused while the balance is not zero or unknown: 422 `TEMPLATE_OUTDATED` (add
  the TC design again). Copies are not migrated (P9b-x16).
- **A reissue corrects the leaving too:** for a leaver, a reissue may send a `leaving`; P5's
  `correctLeaving` changes the status, date and reason (audited with the old values; the student
  stays a leaver, so no dues are generated). A first TC for a leaver still answers `ALREADY_LEFT`.
- **The check** also shows payments still being checked (`pending`: dues an online payment in
  progress names, bKash/Nagad submissions waiting) and lists published exams only with EXAMS on.

| Route (DOCUMENTS, OWNER/ADMIN)             | Does                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /documents/tc/check?studentId`        | the student and their leaving, the last enrolment, its year's published exams, `balance {paisa, asOf}` or null, the live TC       |
| `POST /documents/tc`                       | `{studentId, templateId, leaving?, conduct, lastClass, lastExam?, remarks?, expectedBalancePaisa, duesReason?}`: issue, the paper |
| `POST /documents/tc/:id/reissue`           | `{reason, note?, …the same fields}`: revoke the live TC, issue the corrected one                                                  |
| `POST /documents/testimonials`             | `{studentId, templateId, board, conduct, remarks?}`: issue, the paper                                                             |
| `POST /documents/testimonials/:id/reissue` | `{reason, note?, …the same fields}`                                                                                               |

Each issue answers with the paper to print at once (`IssuedDocumentPrint`: the version's layout,
the snapshot with the serial and the code's text, `verifyUrl`); the issue is its first print
(`print_count` 1). Printing it again is the register's `POST /documents/issued/:id/print`.

## Testimonials (sprint 1 P9b)

A testimonial (প্রশংসাপত্র, `TM-2026-0003`) speaks of a public exam the student sat; its board
details are typed at issue and kept in the snapshot (P9-P), so a later change to the student never
changes it.

- **Any student who is not deactivated**, still studying or left. Several per student, **one live
  per exam and year** (the exam's names compared without case, spaces or punctuation, S.S.C., SSC
  and এসএসসি alike, or the same registration number in that year; checked under the student's
  row lock, since the exam is in the snapshot): a second is 409
  `TESTIMONIAL_EXISTS {serial}`; another exam or year is issued. Corrections by reissue.
- **The board details** (`boardDetailsSchema`): exam and board (1–120 characters), roll (1–20)
  and registration number (1–30) as identifiers (stored ASCII, upper case: digits, letters, `/`
  and `-`), the session (`2024`, `2024-25` or `2024-2025`, consecutive years), the year (1950–2100,
  alumni too), and **a GPA or
  the result in words**: a GPA typed as `৫.০০`, `5` or `4.5` (0.00–5.00, at most two decimals) is
  stored in hundredths (`gpaH` 500); a division or "Passed" goes in `resultText` (Sprint 2's
  madrasa DIVISION results). Bangla digits are accepted everywhere; a bad body is 400 with the
  paths.
- **Fields** (testimonial only): `board.exam`, `board.board`, `board.roll`,
  `board.registration_no` (ASCII always), `board.session` and `board.year` (the template's
  digits), `board.gpa` (`৫.০০` / `5.00`), `board.result` ("জিপিএ ৫.০০" / "GPA 5.00", else the result
  in words), `testimonial.conduct`, `testimonial.remarks`. The audit adds the exam and its year.
- **Validity:** VALID until revoked, or until the student is deactivated.
- **A whole batch (workload item 3, 13 Dec 2026):** `POST /documents/testimonials/batch`
  (OWNER/ADMIN) takes a template, the shared conduct and remarks, and up to 100 rows (each a
  student and their full board details). One transaction:
  - It locks the students in id order (`FOR NO KEY UPDATE`, as one testimonial does).
  - It leaves out anyone already holding a live testimonial for that exam and year, listed in
    `alreadyIssued` with the serial.
  - It leaves out a deactivated student or one of another institute, listed in `skipped`.
  - It issues the rest with consecutive serials, one audit row each (`batch: true`).
  - It answers with the papers to print, in the order asked.

  A student appears once, and no two rows share a registration number, or a roll in the same
  exam, of one year (a spreadsheet filled down by mistake); one bad row is a 400 for the whole
  batch.

  **The page** (`/documents/testimonials/batch`, from the Documents page): pick a year and a
  section (last year's class ten for the SSC passers). The student list's `academicYearId`
  filter makes the class, section and roll speak of that year (a year not this institute's names
  nobody). Type the exam once. The grid takes a paste from the board's spreadsheet: several
  cells pasted into one cell fill down and across (roll, registration, GPA, result), skipping
  unticked rows, and the page says when lines or cells did not fit. It marks a missing, malformed
  or repeated board number before the issue. Untick who needs none, issue, then print every
  paper with one button.

### The presets stay drafts (P8-P)

The owner keeps the TC and testimonial wordings as drafts until real samples arrive. P9b changed
only what its fields need: the blank lines became the fields (the leaving date and reason; the
exam's year, name, board and result), the TC's "has paid all dues" became `tc.dues_note` (so it
prints only when true), and the TC's class became `tc.last_class`. The conduct, last exam,
remarks, roll, registration number and session are fields an institute may place; the drafts do
not print them. Presets are copied on "Add this": a copy made before P9b keeps its blank lines.

### The pages

- **The TC wizard** (`/documents/tc/new?studentId=`, from the student page's Documents card):
  leaving (an ACTIVE student) → details → dues (the balance in the UI's digits; with dues a
  warning and the reason, and Next stays off until it has 10 characters as the API counts them;
  payments still being checked are shown; no step without FEES; the TC sends only the balance
  acknowledged there, and a balance that moved since brings the step back) →
  a preview of the paper (no serial, the QR box empty) → issue → the paper with its serial and QR,
  and Print.
- **The testimonial form** (`/documents/testimonials/new?studentId=`): the board details →
  preview → issue → print.
- Both say the wording is a draft. `?reissue=<id>` (the register's Reissue for these kinds) opens
  the same form filled from the old paper, with the reason it is withdrawn.
- **Print again** (`/documents/register/print?id=`, the register's button for these kinds): the
  paper exactly as issued, counted on every visit (nothing cached once the page closes), with the
  duplicate mark after the issue day.
- **Every typed text** follows P8's rule: no control character but line breaks and tabs, no lone
  surrogate, no bidi control (400, never a 500 from the database).
- One A4 paper renders through `PaperPrint` (`components/documents/paper-print.tsx`): the template
  version's layout and the snapshot, the QR, an image only while it is the same file it was at
  issue; Print waits for the faces and the images.

## Requests from guardians (workload item 2, DR-A)

A guardian asks online for a child's TC or testimonial; the office decides and issues the paper
as before. The plan and its decisions DR-1 to DR-7: [plans/workload-items.md](plans/workload-items.md)
→ Item 2. The fee (DR-B, Tier C) is below.

- **Who:** any linked guardian of the child (`/me/children/:id/document-requests`, 404 for anyone
  else's child); OWNER and ADMIN decide (`/documents/requests`). Staff never ask for a family.
- **What the guardian types:** a TC: the reason (required) and the new institute; a testimonial:
  the exam and the year (required), the roll and the registration number. Bangla digits are
  accepted; identifiers are stored in ASCII. These prefill the testimonial form
  (`/documents/testimonials/new?studentId=…&requestId=…`).
- **Statuses:** REQUESTED → APPROVED → ISSUED; REJECTED with a reason (before or after approval,
  never once issued); CANCELLED by the guardian while REQUESTED. One open request (REQUESTED or
  APPROVED) per student and kind (409 `OPEN_EXISTS`); no TC request while a live TC exists (409
  `TC_EXISTS`); a decided request answers 409 `NOT_OPEN`.
- **Issuing closes it:** the TC wizard, the testimonial form and the batch issue close the
  student's open request of that kind in the issue's own transaction (ISSUED, with the paper's
  serial). A testimonial closes the request it was opened from (`requestId`; 409
  `REQUEST_NOT_OPEN` if that request is no longer open), or else only a request for the same exam
  and year (`sameBoardExam`), so a JSC paper never answers an SSC request. A request for an exam
  and year the student already holds live is refused (409 `TESTIMONIAL_EXISTS`). Issuing without
  approving first counts as the decision. A guardian sees neither the asker's phone (a child's
  other guardian) nor who decided. The paper is printed, signed and
  collected at the office (DR-2); no SMS (DR-6).
- **Screens:** the guardian's child card has a "Certificates" line to `/children/:id/documents`
  (ask, follow, withdraw); Documents → "Guardians' requests" (`/documents/requests`) lists the
  open ones oldest first and the closed ones newest first, with Approve, Issue and Refuse.
- **Table:** `document_requests` ([database.md](database.md)). Every step is audited
  (`document_request`, the details included).
- **The fee (DR-B, Tier C):** OWNER/ADMIN set a fee per kind under an active "Other" fee head for
  every student (never a boarding or meal head, whose dues follow a seat or a plan)
  (`GET`/`PUT /documents/requests/fees`, the card on the requests page; blank is free, DR-4; 409
  `FEES_OFF` without the fees module, 422 `HEAD_NOT_USABLE`). Approving charges it once as a
  one-off due ([fees.md](fees.md#one-off-charges)) in the same transaction, so the guardian pays
  it with the school fees, at the counter or online. Refusing cancels it while unpaid (409
  `FEE_PAID` once anything is paid, 409 `PAYMENT_PENDING` while an online or bKash/Nagad payment of
  it is being checked); a deactivated student's request can still be refused. Issuing waits for it (DR-5): 409 `REQUEST_FEE_UNPAID` unless
  the issuer gives a reason (10–500 characters; the TC's dues reason counts, since the TC already
  checks every due), kept on the request as `fee_override_reason`; the batch issue skips such a
  student (`REQUEST_FEE_UNPAID`). The testimonial form asks for the reason when the API refuses
  (a reissue, or a paper not opened from the request). Without the fees module the fee no longer
  holds the paper back. Issuing a request still REQUESTED charges nothing: approving is the
  decision that charges. The due is tied to the request's own student by a composite key. The guardian and the office see the fee, what is owed, or that it was
  cancelled.

## Admit cards (sprint 1 P9b, Task 13)

Exam admit cards print through the document designer (P9-V): the institute's default
`ADMIT_CARD` template at its current version, or, without one, the preset in the institute's
language (`admit-card-bn` / `admit-card-en`), which reproduces the old card: the institute, the
exam, "প্রবেশপত্র", the photo, the name, class, section, roll, ID, group, year, the seat, the
student's routine, a note, the student's and the head's signature lines. **Admit cards are printed,
never registered (P9-F):** no serial, no QR, no row in the register; a QR is refused on their
layouts.

- **The API** (`GET /exams/:id/admit-cards?sectionId|classLevelId`, module EXAMS, OWNER/ADMIN, as
  before) adds `layout` (`DocumentLayout`: the template's id and version, or the preset's key;
  page, sheet and sides), `common` (the profile's fields, the labels, today, the logo, signature and
  seal ids and hashes; `DocumentDataService.commonFor`) and per card the student's id, the photo's
  id and hash and `exam.academicYear`. The exams module reads the layout through `DocumentLayouts`
  (`apps/api/src/documents/document-layouts.service.ts`), exported with `DocumentDataService` by the
  documents' own `DocumentDataModule`, which imports nothing from exams (the documents module
  imports the exams module's readers, so neither imports the other's whole module).
- **The values** (`admitCardData`, `packages/shared/src/documents/admit-card-data.ts`, tested): the
  student and the class they sit the exam in (the roster's section, roll and group, the exam's
  year: never today's enrolment), the exam (`exam.*`), the seat (`seat.*`: nothing without one, a
  blank to fill by hand) and the routine. No guardian, no personal details.
- **The routine block** (`exam_routine`) draws the student's papers as a table in the template's
  language: date and time in its digits ("—" when not set), the subject's name in it (else the
  other); its type follows the rows (6–9 pt) so the routine fills the block; rows past the box are
  clipped.
- **The page** (`/exams/[id]/admit-cards?section=`) prints with the ID card print's renderer
  (`PrintPages`): two A5 landscape cards to an A4 sheet (the template's sheet), `data-testid`
  `admit-card` on each; Print waits for the faces and the photos (`POST /documents/photos`), says
  which design prints and how many cards have text that does not fit.

## Marksheets (sprint 1 P9b, Task 14)

A marksheet is the published report card with the institute's `MARKSHEET` header, footer and
watermark around it (S29: the body stays the report card's own data-driven table). Every report
card print gets the layout; OWNER/ADMIN may also **issue** a class's marksheets through the
register (P9-O): `MS-2026-0001` and the verification QR.

- **Report cards** (`GET /exams/:id/report-cards`, the guardian's
  `GET /me/children/:id/results/:examClassId`) add `layout` (the default `MARKSHEET` template at
  its current version when it is A4 portrait, the report card's page; null prints today's header),
  `common` and `academicYear`. **The head's signature and the seal only for OWNER/ADMIN (F1):** a
  teacher's or a guardian's answer has them null (their image routes are OWNER/ADMIN only too); the
  logo comes to everyone.
- **On paper** (`report-card.tsx`): one exact A4 page with no margin (the named page `doc-a4-p`),
  the header and footer bands at their size, the card's body between them, the watermark behind it;
  with a layout the body leaves out the institute's name and the signature lines (the bands carry
  them). A body too long for the space moves the footer to a second page rather than being cut. On
  screen (a guardian's phone) the bands are strips scaled to the card's width above and below the
  phone's body. An unissued card prints its QR box empty.
- **The designs** (`GET /exams/marksheets/designs`, module EXAMS only, OWNER/ADMIN, read only;
  MK-2): the live `MARKSHEET` templates on A4 portrait, the default first, through
  `TemplatesService.list`. Two segments, because `GET /exams/:id`, which the exams module
  registers first, would take `/exams/marksheet-designs` for an exam's id.
- **Issue** (`POST /exams/:id/classes/:examClassId/marksheets` `{sectionId?, templateId?,
replace}`, module EXAMS only since the owner's decision of 28 Dec 2026 (MK-1), OWNER/ADMIN,
  served by the documents module, `MarksheetIssueService`), in one transaction:
  1. the exam FOR SHARE, then its class FOR SHARE (`ExamDocumentsReader.lockPublishedClass`, the
     exams module's lock order: publish and unpublish take the class FOR UPDATE, so an issue and a
     publish take turns and an issue never mixes two versions); 404 for another exam's or
     institute's class; 422 `NOT_PUBLISHED`;
  2. the class's (or section's) published cards through `ExamDocumentsReader.publishedCards`; more
     than 100 is 422 `TOO_MANY {count, max}`, before any template is read, so an issue refused for
     its size saves no design and spends no slot of the create throttle;
  3. the template: a live `MARKSHEET` one (422 `KIND_MISMATCH`, 409 `TEMPLATE_ARCHIVED`) on A4
     portrait (422 `TEMPLATE_PAGE`). Without `templateId` (MK-3), under the institute's advisory
     lock (`marksheet-design:<tenant>`, so two issues at once take turns): the default design if
     it fits, else the first that fits (the designs' order); with none, the standard preset in the
     institute's language (`marksheet-header-bn` or `-en`) is saved as its design through
     `TemplatesService.create` (version 1, the audit and the create throttle as for any), made
     the default (`makeDefault`, audited), and used. The report cards then print with it too;
  4. the students' rows FOR NO KEY UPDATE in id order (the TC's lock, P9b-x1), so two issues for
     one student take turns; deactivated students are `skipped`;
  5. the live marksheets of this exam (the register's partial unique index): `alreadyIssued`, or,
     with `replace`, revoked as REPLACED and issued anew (`reissue_of` links them);
  6. the issue: each snapshot (`data.marksheet`: the exam class, its published version, what the
     class's cards share and the card itself) with the student, the class the exam was sat in
     (the register's "class at issue"), the exam and the photo's hash; audited with
     `examClassId` and `publishedVersion`.

  It answers `issued`, `alreadyIssued`, `replaced`, `skipped`, the template version and the
  papers to print at once (`MarksheetIssueResult`).

- **Changed since issue** (P9-O, computed): the register compares each marksheet's snapshot (its
  exam class and published version, read out of `data` alone) with the class's publication now,
  through `ExamDocumentsReader.publications`; republished or unpublished means changed. Validity is
  untouched (a marksheet stays VALID), and a reprint (`POST /documents/issued/:id/print`) prints
  the snapshot: the marks as issued.
- **The public page** shows for a marksheet exactly its seven fields, as for every kind: the
  status, the registered institute, the kind, the serial, the student's names, the class at issue
  and the issue date; never marks, GPA, phone, photo, address or money (`document_verify` is
  unchanged: it reads only the register's public columns).
- **The pages:** "নম্বরপত্র ইস্যু" on a published class's results and on each of its sections, with
  EXAMS alone (`/exams/[id]/marksheets?class=&section=`, gated on the exams item: the design, the
  default first, from `GET /exams/marksheets/designs`; with none saved, a hint that they print
  with the standard header and footer, and, with DOCUMENTS on, that the design can be changed on
  the Documents page; Issue then sends no `templateId`; "also issue new ones to those who already
  have one"; the result, whose link to the register shows only with DOCUMENTS on; the papers with
  their serials and QR, Print waiting for the faces); the register's Print again prints a
  marksheet as issued (`/documents/register/print?id=`); its panel and list mark one changed
  since issue. Marksheets are corrected by issuing again with "replace", not by the register's
  Reissue.

## Public verification (sprint 1 P9a)

`GET /public/verify/:code` (`apps/api/src/documents/public/`) is `@Public()`, opens no
institute's transaction (a code scan keeps `Db`, `TenantJobRunner` and `AuditService` out of the
folder) and answers exactly the S32 fields:
`{institute: {name}, kind, serial, student: {nameBn, nameEn}, classAtIssue: {bn, en}, issuedOn,
status: 'VALID' | 'REVOKED'}`, or, for a paper of an institute that has left Jantrik, exactly
`{status: 'INSTITUTE_LEFT', institute: {name}}` (below). Never a photo, a date of birth, a phone,
the snapshot or why it was revoked. The shared type `PublicVerification` is the union of the two
(`PublicDocumentVerification`, `PublicInstituteLeftVerification`), told apart by `status`.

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
  change, P9-G), so an impostor cannot borrow a famous school's name through its profile.
- **Which institutes' papers verify (P9-H, changed by the owner on 6 Dec 2026):** "Issued papers
  must keep verifying while an institute is read-only (a student's TC must not show as revoked
  because the school is leaving). After the institute is fully gone, the public page should say
  neutrally that the institute no longer uses Jantrik and to contact it, never 'revoked'." The
  first bullet follows from those words; the DELETED answer's shape and the kept hashes are
  proposed, decided alone for the owner to confirm (decisions-pending.md → VX-b, VX-c, VX-d):
  - **TRIAL, ACTIVE, SUSPENDED and read-only (ARCHIVED, an exit's export window):** the S32
    answer with the usual validity rule (P9-I). A TC of a student who left stays VALID, a revoked
    paper stays REVOKED, a leaver's ID card is not valid, exactly as before the exit. (Until 6 Dec
    2026 an ARCHIVED institute's papers answered "not found".)
  - **DELETED** (the purge's tombstone, X2b, [exit.md](exit.md)): only
    `{status: 'INSTITUTE_LEFT', institute: {name}}` with the registered name; no kind, serial,
    student, class or date, since Jantrik can no longer check the paper. A found code: 200, never
    spends the not-found budget, `Cache-Control: no-store` like every answer.
  - **After the purge** the register row is gone; the purge's first step keeps each code's hash and
    the institute in `exit_document_codes` (the hash and the institute only), so the same answer
    comes from there: for a DELETED institute, and for an ARCHIVED one whose purge is under way
    (rows partly deleted). A kept hash of an institute in any other status answers "not found"
    (a cancelled exit). How long the hashes are kept is for the owner (decisions-pending.md →
    Issued papers during and after an exit).
- **The function and its role:** `document_verify` is owned by the NOLOGIN `jantrik_verify`,
  which reads only the register's public columns, the tenant's name and status, the student's
  status and deactivation, and the kept hashes with their institute (`exit_document_codes`)
  ([database.md](database.md) → Documents). An SQL injection running as `jantrik_app` can call it
  with any hash: it learns no more than the public page.
- **The page** `/v/<code>` (what the QR opens) and `/v` (type the code): `(public)` group, no
  session restored, fetched from the browser with no credentials (P3-U), bn by default with the
  language switch; `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`,
  `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` (`next.config.ts`);
  one card: VALID (success) or not valid (destructive) or "no document has this code", then the
  registered institute as its heading, the kind, the serial, the student, the class at issue and
  the date, and "check that the name and class match the paper in your hand" (the page proves a
  document exists, not that the paper in hand is unaltered). An institute that left gets a neutral
  card built like the not-found one (a muted icon, "This institute no longer uses Jantrik", "Jantrik
  can no longer check this paper. To confirm it, contact the institute directly.") and the
  registered name as the found card shows it; never green or red, never "revoked". Size budget:
  the login page's.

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
- **Marksheets, later:** issuing a whole exam in one go (today a class or a section, at most
  100), a print of a section's live marksheets in one page (today the issue prints the new ones and
  the register prints one at a time), and a student photo in the bands.
