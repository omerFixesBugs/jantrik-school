# Phase 2 queue (plan)

**Status:** the owner's queue of 18 Dec 2026. The owner pre-approved every item with the defaults
written in its section. Each item adds its section here (screens, API, tables with the RLS
checklist, tier, decisions with defaults) in the same PR that builds it, so this file grows one
section per PR.

**Scope note:** the owner asked for item 5 (transport) on 18 Dec 2026 and approved it on 20 Dec
2026; CLAUDE.md no longer lists transport as "do not build yet" (#172).

| #   | Item                                                                      | Tier             |
| --- | ------------------------------------------------------------------------- | ---------------- |
| 1   | Self-serve UX: setup checklist, trial banner, locked-module page          | B                |
| 2   | Exam tools part 1: question bank and paper builder                        | B                |
| 3   | Admission CRM: leads, sources, stages, follow-ups, convert                | B                |
| 4   | Library: books with barcodes, members, issue and return, overdue list     | B                |
| 5   | Transport: vehicles, routes, stops, students per route, driver contact    | B (see the note) |
| 6   | Asset register: QR labels, location, condition, maintenance notes         | B                |
| 7a  | Recycle bin with a 30-day restore                                         | C (draft)        |
| 7b  | Support tickets from an institute to the platform                         | C (draft)        |
| 7c  | Balance sheet and cash flow from the existing ledger                      | C (draft)        |
| 8a  | Plan only: SMS recharge and voice SMS (the build: C, a small B part)      | A                |
| 8b  | Plan only: government reports, BANBEIS, EMIS, stipend (the build: B)      | A                |
| 8c  | Plan only: institute website builder (the build: B, then C)               | A                |
| 9   | Plan only: card-punch kiosk with a USB reader (the build: B, 9a and 9c C) | A                |
| 10  | Plan only: Hikvision terminals by ISAPI event push (the build: C)         | A                |

## Rules every item follows

- **Tables:** the tenant-table checklist (docs/database.md: `tenant_id`, RLS enabled and forced,
  the `tenant_isolation` policy, composite foreign keys, grants, an isolation test) and a class in
  `EXIT_TABLES` (`packages/db/src/exit/tables.ts`, docs/exit.md).
- **Gating:** every route and page belongs to a module (`@RequireModule`); a new module is free
  until the S3 billing change, like the modules before it.
- **Writes are audited;** every string is a translation key (bn, en); screens use the v3 kit;
  Bangla digits through the shared formatters, ASCII for ids, barcodes and phone numbers.
- **No money** in items 1 to 6 (no fines, no fees link, no asset values), and no real SMS.
- **No new BullMQ queue** without the owner: a new queue must join `DROPPED_QUEUES` under
  `apps/api/src/exits`, which is Tier C.
- **Decision ids** are `P2-<item>.<n>` (for example P2-4.2), so they never clash with older
  plans.

## Item 1. Self-serve UX: setup checklist, trial banner, locked-module page

**Tier B, size S–M.** Reuses the setup wizard (`/onboarding`), the dashboard's "Getting started"
card and `tenant_subscriptions.trial_ends_on` (docs/plans/self-serve-saas.md, part 1 built; its
trial lifecycle, prices and `/billing` stay unbuilt). No money, no SMS, no platform code.

**Screens:** the dashboard's "Getting started" card ("x of n done", the next step's link, Hide for
an owner); a trial banner on the dashboard; a locked-module page wherever a module's page is
opened without the module; a new page `/plan` ("Plan and modules", OWNER/ADMIN): the trial, every
module (on, or not in the plan with "Request a trial"), the checklist's dashboard switch.

**API** (all `@RequireModule('CORE')`): `GET /setup/checklist` (OWNER, ADMIN), `PUT
/setup/checklist {hidden}` (OWNER); `GET /plan/trial` (OWNER, ADMIN); `GET /plan/module-requests`
(OWNER, ADMIN), `POST /plan/module-requests {module}` (OWNER).

**Tables** (one migration; no policy, grant or function of an existing table changes):

- `setup_checklist_states`: one row per institute, `hidden_at`. RLS checklist: `tenant_id` NOT
  NULL, RLS enabled and forced, wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`; grants
  `SELECT, INSERT`, `UPDATE (hidden_at, updated_at)`, no DELETE; exit class `WORKING`.
- `module_trial_requests`: `module_key` (CHECK not CORE), `status` (OPEN, CLOSED),
  `requested_by_id` (users; the API takes the signed-in owner), `module_off_since` (P2-1.7). One
  OPEN row per module and off-period (partial unique). RLS checklist as above; grants `SELECT, INSERT` only; exit class `INSTITUTE`.
- Both: isolation test `packages/db/test/self-serve-rls.test.ts`; audit entities
  `setup_checklist` and `module_trial_request` (NOT_YET_LISTED).

**Decisions** (pre-approved defaults; refinements say why):

- **P2-1.1 Checklist steps.** Default: worked out on every read, never stored as ticks: profile
  (an address and a phone), the current year, a section in it, an active subject, someone besides
  the owners (invited or active), a student; with ATTENDANCE the first register and absent SMS on;
  with FEES a fee head; with EXAMS the first exam. One existence check per step in the setup
  module, one request (the card made five). Refined: "a grading scheme" became "the first exam",
  because every institute gets its type's grading scheme when it is created (always done); and
  the checks are read-only queries under RLS, as `/me/context` reads several modules, not calls to
  each module's list (a full query for a yes or no). No institute-type checks.
- **P2-1.2 Hiding.** Default: an OWNER hides it for the whole institute (admins too); it comes
  back from `/plan`. Audited. ADMIN reads it, cannot hide it. It also goes once every step is done.
- **P2-1.3 Trial banner.** Default: for OWNER and ADMIN while `tenants.status` is TRIAL and
  `trial_ends_on` is set: "N days left" in the institute's calendar (0 = the last day; after it,
  "ended on <date>", since a trial past its end stays in trial, decision 6); a warning in the last
  7 days. No price, no pay button. It reads `tenant_subscriptions` with the SELECT grant and RLS
  that exist (as the student limit does): no new grant, policy or function.
- **P2-1.4 Request a trial.** Default: OWNER only; one open request per module; none for a module
  that is on (409); audited; the owner then sees "requested on <date>". It only records the
  request: nothing changes the institute's modules, and the institute cannot edit or withdraw it.
- **P2-1.5 Locked-module page.** Default: a page whose module is off, for someone whose role could
  open it, shows the module's name, what it does, "Not in your plan", the owner's request button
  (others: "ask the owner") and a link to `/plan`. Refined: the sidebar does not list each locked
  module (an NCTB school would see seven, Hifz among them, and rule 2 forbids hiding them by type);
  one "Plan and modules" entry lists them all.
- **P2-1.6 Plan page.** Default: `/plan` for OWNER and ADMIN, module CORE.
- **P2-1.7 The platform's side.** Default: not built (Tier C, the platform super-admin). The
  platform's inbox of these requests (a grant and policy for `jantrik_platform`, a list, closing a
  request) comes with the support-tickets draft, queue item 7b. Until then Jantrik reads them from
  the database, and nothing closes a request. Refined (review round 1): a request no longer counts
  once its module has been switched since it was made, so after a trial on and off the owner may
  ask again. `tenant_modules.enabled_at` is cleared when a module goes off, so the rule uses the
  row's `updated_at`, which only `platform_set_module` changes, and only on a real switch: a request
  is made only while the module is off, so a later switch means it was switched on. Each request
  keeps the module's `updated_at` from when it was made (`module_off_since`; the institute's
  `created_at` for a module without a row). The one-open index includes it, so the old OPEN row
  does not block a new one, and nothing needs an UPDATE grant. The old row stays OPEN in the table
  until the platform's inbox (7b) closes it.

## Item 2. Exam tools part 1: question bank and paper builder

**Tier B, size L, two PRs one after the other.** The design is exam-tools.md part 1, decided by
the owner on 17 Dec 2026 (ET-1 to ET-8); this section adds only the split, the refinements and
the build's own decisions. Module EXAMS; no money, no SMS, no queue.

- **2a (this PR): chapters and the question bank.** Screen `/exams/questions` (a tab of the exams
  area): pick the class and subject, its chapters with counts, the questions with filters, and an
  editor for MCQ and CQ with a live preview in the print style. API (all `@RequireModule('EXAMS')`,
  OWNER, ADMIN, TEACHER; the service narrows teachers to their subjects): `GET
/question-bank/subjects`, `GET/PUT /question-bank/chapters?subjectId=`, `GET/POST/PATCH/DELETE
/question-bank/questions` (filters: subject, chapter, kind, difficulty, tag, text, archived),
  `POST …/questions/:id/archive` and `/unarchive`, `GET/PUT/DELETE …/questions/:id/picture`.
- **2b (next PR, from main after 2a):** `question_papers`, `question_paper_items` (its key to
  `questions` is RESTRICT, so a used question can only be archived), `question_paper_sets`; the
  paper builder, sets ক–ঘ, the OWNER/ADMIN lock before printing (ET-4) and the audited print.

**Tables (2a; one migration for the file kind alone, one for the tables):**

- `question_chapters`: subject (composite key to `subjects`), name (1–100, unique per subject),
  `sort_order`. RLS checklist: `tenant_id` NOT NULL, RLS enabled and forced, wrapped
  `tenant_isolation`, `UNIQUE (tenant_id, id)`, indexes leading with `tenant_id`; grants `SELECT,
INSERT, DELETE`, `UPDATE (name, sort_order, updated_at)`; exit class `INSTITUTE`; audit entity
  `question_chapter` (NOT_YET_LISTED).
- `questions`: subject, chapter (optional; composite key `(tenant_id, chapter_id, subject_id)`, so
  a chapter is always of the question's subject), kind (MCQ, CQ), language, stem, statements,
  options, answer, explanation, CQ template and parts, picture (kind-bound key to a
  `QUESTION_IMAGE` stored file), difficulty, tags, creator, archived, version. CHECKs for each
  kind's shape. Same RLS checklist; grants `SELECT, INSERT, DELETE` and UPDATE of the editable
  columns only (never the subject, kind or creator); exit class `INSTITUTE`; audit entity
  `question` (NOT_YET_LISTED).
- `stored_file_kind` gains `QUESTION_IMAGE`; the `stored_files_mime` and `stored_files_size`
  CHECKs are re-made with it, every other kind word for word. Isolation test
  `packages/db/test/question-bank-rls.test.ts`.

**Decisions** (pre-approved defaults; refinements say why):

- **P2-2.1 Who writes.** Default: a subject's teachers (`section_subject_teachers` in any section
  of its class) and OWNER/ADMIN for every subject. Refined: sections of the **current** year, so a
  teacher moved to another class no longer edits last year's subject. Another subject's teacher
  gets 403 on that subject and never sees its questions in a list.
- **P2-2.2 Shared within the subject.** Default: a teacher's questions are seen and edited by
  every teacher of that subject in the institute; never by another institute (ET-1). Each edit
  sends the version it started from (409 `STALE` otherwise), so nobody overwrites another silently.
- **P2-2.3 Plain text.** Default: stem, options and parts are plain text with line breaks, not
  rich text; no math or LaTeX editor; one optional picture per question (a diagram) through the
  file store's checks: PNG or JPEG, at most 1600 px and 250 KB.
- **P2-2.4 MCQ.** Default: exactly four options (ক খ গ ঘ) and one right answer, an optional
  explanation; the multiple-completion form is 2–5 numbered statements (i, ii, iii) before the
  same four options.
- **P2-2.5 CQ.** Default: per question (ET-2, no institute-type check) either the NCTB template,
  exactly four parts of 1-2-3-4 marks (knowledge, comprehension, application, higher ability), or
  free parts: 1–10 parts of 1–20 marks each. In code the template's key is `FOUR_LEVELS` (the
  institute-type scan forbids type words in code, CLAUDE.md rule 2); the screen says NCTB.
- **P2-2.6 Language.** Default: each question is Bangla, English or Arabic; Arabic shows
  right-to-left.
- **P2-2.7 Chapters.** Default: typed per subject by its teachers (no template list), saved as
  one ordered list; a chapter with questions cannot be removed (409); a question may have no
  chapter yet.
- **P2-2.8 Delete or archive.** Default: a question is deleted only while no paper uses it (in 2a,
  always; 2b's RESTRICT key refuses a used one, 409); archived questions leave the list (a filter
  shows them) and will leave 2b's picker.
- **P2-2.9 Tags.** Default: difficulty easy, medium (default) or hard; up to 10 free tags of up to
  40 characters, the board exam year among them ("ঢা. বো. ২০২৩").
- **P2-2.10 No bulk import in 2a.** Default: questions are typed one at a time; an import can come
  later.
- **P2-2.11 Staff only.** Default: no guardian or student route reads the bank.
- **P2-2.12 Only this year's assignments.** Default: keep that P2-2.1 counts only the current
  year's sections, so a teacher assigned only to next year's sections writes that subject's
  questions after the year switch, not before (an OWNER or ADMIN can write them meanwhile).

### 2b: question papers, sets, the lock and the print

**Screens:** a new exams tab "প্রশ্নপত্র" (`/exams/papers`): an exam, its classes and subjects (a
teacher's own), each with its papers and "New paper"; the builder (`/exams/[id]/papers/[paperId]`):
the bank with its filters and "random N from chapters x to y" on the left, the paper (MCQ and CQ
in order, each item's marks, the totals and what is missing) on the right, two steps on a phone;
lock, unlock, delete and edit details; the print (`…/[paperId]/print?set=`).

**API** (module EXAMS, OWNER/ADMIN/TEACHER, the service narrows teachers): `GET /exams/papers` (the
tab's list); `GET/POST /exams/:id/subjects/:examSubjectId/papers`; `GET/PATCH/DELETE
…/papers/:paperId`; `PUT …/items` (the whole list with the version, 409 `STALE`); `POST
…/draw` (random questions, nothing saved); `POST …/lock` and `…/unlock` (OWNER/ADMIN); `GET
…/print?set=`; `GET …/items/:itemId/picture`. Every write and every print audited (`question_paper`,
`question_paper_print`).

**Tables** (one migration; besides them only two unique indexes on existing tables, for the
composite keys: `questions (tenant_id, id, subject_id, kind)` and `exam_subjects (tenant_id, id,
exam_id, subject_id)`; no policy, grant or function of an existing table changes):

- `question_papers`: exam subject (key with its exam and subject), title, language, MCQ and CQ
  minutes, instructions, the CQ choice ("any K"), the parts it covers, set count, status DRAFT or
  LOCKED, locked at and by, version. RLS checklist: `tenant_id` NOT NULL, RLS enabled and forced,
  wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`, indexes leading with `tenant_id`; grants
  `SELECT, INSERT, DELETE` and UPDATE of the editable columns; exit class `INSTITUTE`.
- `question_paper_items`: paper, question (RESTRICT, so a used question is only archived; the key
  also holds the subject and kind, so it is always the paper's subject and its section's kind),
  section MCQ or CQ, order, marks, the question as locked (`content`). Same checklist; grants
  `SELECT, INSERT, DELETE`, UPDATE of `content`, `marks`; exit `INSTITUTE`.
- `question_paper_sets`: paper, set code ক–ঘ, the MCQs' order, each one's option order, the key.
  Same checklist; grants `SELECT, INSERT, DELETE`; exit `INSTITUTE`. Isolation test
  `packages/db/test/question-papers-rls.test.ts`.

**Decisions** (pre-approved defaults; continuing 2a's numbering):

- **P2-2.13 Who builds and sees.** Default: the subject's teachers (a section of the exam's own
  year) and OWNER/ADMIN, before and after the exam's start alike (marking); never a guardian or a
  student (no route; the routes' roles refuse them). A teacher may build for an exam still in setup.
- **P2-2.14 Parts covered.** Default: a paper covers some of its exam subject's MCQ, CQ and WRITTEN
  parts (all by default), so a subject with 1st and 2nd paper parts gets a paper each; MCQs count
  against MCQ parts, CQs against CQ and WRITTEN parts. Two locked papers never cover one part.
- **P2-2.15 Marks check.** Default: MCQ marks must equal the MCQ parts' full marks (one mark each by
  default); with "answer any K", every CQ carries the same marks and K × marks equals the CQ parts;
  without, the CQs' sum does. A paper locks only when it fits. An item's marks start from the
  question's (MCQ 1, CQ its parts' sum); an MCQ's may be changed (1–100), a CQ's stay its parts'
  sum (review of #162: the print shows each part's marks, so a CQ worth other marks is flagged,
  `CQ_MARKS_NOT_PARTS`, and does not lock). A locked paper's covered parts keep their kind and
  full marks (the exam setup's edit is 409 `PAPER_LOCKED`); one that no longer fits them anyway
  does not print (409 `PARTS_CHANGED`).
- **P2-2.16 Sets.** Default: four sets (one to four per paper); set ক keeps the builder's order,
  খ গ ঘ shuffle the MCQs and their four options (a multiple-completion's statements stay in order);
  CQs keep one order. The shuffle is a pure function of a stored seed (`packages/shared`); the
  seed is kept on the paper with its MCQ list and audited with the lock (review of #162).
- **P2-2.17 Lock.** Default: OWNER/ADMIN lock a draft that fits, from the version they reviewed
  (409 `STALE` otherwise); locking copies each question into its item (a later bank edit changes
  only new papers) and makes the sets. A locked paper is not edited or deleted (409).
- **P2-2.18 Unlock.** Default: OWNER/ADMIN only, with a reason, audited, and only before the exam's
  first day (`starts_on`, the institute's calendar); the sets go with it. A re-lock of the same
  MCQs (the same questions in the same order) reuses the paper's seed, so every set and key comes
  back as printed; other MCQs get a new seed, and the unlock dialog warns that printed copies then
  no longer match (review of #162). Default: reuse; the head can ask for new sets when locking (a
  "new sets" choice, off by default, audited), for example after a leak.
- **P2-2.19 Pictures.** Default: a question's picture is not copied; while a locked paper of an
  exam not yet over holds the question, its picture cannot be replaced or removed (409).
- **P2-2.20 Print.** Default: only a locked paper, by OWNER/ADMIN and the subject's teachers (a
  locked paper's view shows no answer, so the keys of sets খ–ঘ are read only through the audited
  print; set ক is the builder's order with each question's options as written, so its key is
  known to the subject's teachers by design, as they can rebuild it from the bank); A4
  portrait, the institute's logo, name and address from its profile (the documents module's data),
  MCQs in two columns, each CQ in one block, the answer key on its own page (it can be left off);
  each opening of a set's print is audited (who, which set, when).
- **P2-2.21 Deleting.** Default: a draft paper may be deleted by whoever may edit it; a paper keeps
  its exam subject, so dropping it from the exam (or deleting the exam) is refused while it has
  papers (409).

**As built** (docs/exams.md → Question papers): the builder and the print carry the exam subject
in the query (`?subject=`), since the API's paths name it. The paper's language (bn or en) only
words its own headings; each question prints in its own. The demo seeds Shapla's class 6 Maths
bank (no paper), which `apps/web/e2e/question-papers.spec.ts` builds, locks and prints.

## Item 3. Admission CRM: leads, sources, stages, follow-ups, convert

> Superseded by [P2-MK](#module-keys-admission-crm-library-transport-assets) (20 Dec 2026):
> where this section says module CORE, read module `ADMISSION_CRM`.

**Tier B, size M.** An enquiry before an application ("lead"): who asked, for which class, from
where, who follows it up and when, until it becomes an application through the existing walk-in
form (docs/admission.md). Module CORE, like admission; no SMS, no money, no queue; no table,
policy, grant or function of admission changes (the link lives on the lead).

**Screens** (v3 kit, bn and en; reached from ভর্তি): `/admission/leads` (the list: filters by
stage, source, counselor and follow-up, search by name or phone with Bangla digits, CSV, and the
report by source and stage); `/admission/leads/new` (quick, phone-first);
`/admission/leads/[id]` (details, the timeline, add a contact, stage and follow-up, assign,
convert); `/admission/follow-ups` (today's and overdue, tap-to-call); the sources' list on the
leads page; convert opens `/admission/applications/new?lead=<id>`, pre-filled.

**API** (all `@RequireModule('CORE')`): staff roles (the service narrows a non-admin to the leads
assigned to them, others 404): `GET /admission/leads`, `GET …/follow-ups`, `GET …/:id`, `POST
…/:id/contacts`, `POST …/:id/progress {stage?, lostReason?, nextFollowUpOn?}`, `GET
/admission/lead-sources`. OWNER/ADMIN: `POST /admission/leads`, `PATCH …/:id` (details and the
counselor), `POST …/:id/convert` (the walk-in body), `GET /admission/leads/export.csv`, `GET
…/report?from&to`, `GET …/counselors`, `POST`/`PATCH /admission/lead-sources[/:id]`.

**Tables** (one migration; enums `admission_lead_stage`, `admission_lead_activity_kind`):

- `admission_lead_sources`: name (bn, en), order, active. RLS checklist: `tenant_id` NOT NULL, RLS
  enabled and forced, wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`, indexes leading with
  `tenant_id`; grants `SELECT, INSERT, UPDATE` (names, order, active), no DELETE; exit `INSTITUTE`.
- `admission_leads`: child's name and its key, guardian's name, phone (E.164 CHECK), class level
  and optional cycle (composite keys), source (composite), stage, lost reason, next follow-up
  date, counselor (composite to `staff_profiles (tenant_id, user_id)`), note, the application
  (composite, unique), applied at, creator, last contact. CHECKs: APPLIED exactly with an
  application; a reason exactly when LOST; no follow-up once APPLIED or LOST. Partial unique
  `(tenant_id, phone, name_key)` while live. Same checklist; grants `SELECT, INSERT` and UPDATE of
  the changing columns, no DELETE; exit `INSTITUTE` (`name_key` reviewed).
- `admission_lead_activities`: the lead (composite), kind, when, who, note, stage before and after,
  the follow-up set. Same checklist; grants `SELECT, INSERT` only (append-only); exit `INSTITUTE`.
- Isolation test `packages/db/test/admission-leads-rls.test.ts`; audit entities `admission_lead`
  and `admission_lead_source` (NOT_YET_LISTED).

**Decisions** (pre-approved defaults; refinements say why):

- **P2-3.1 A lead.** Default: the child's name (one field), the guardian's name (optional) and
  phone (`normalizeBdPhone`), the class level asked about and optionally a cycle, the source, the
  stage, the next follow-up date (a Dhaka calendar date), the counselor and a free note. Refined:
  the guardian's name is optional, as a phone enquiry often gives only the phone.
- **P2-3.2 Sources.** Default: a per-institute list, OWNER/ADMIN add, rename, reorder and turn off
  (never delete: a lead keeps its source); seeded on first use with walk-in, phone call, Facebook,
  website, referral, poster/leaflet and other (the comment bank's pattern; not for a read-only
  institute). No institute-type checks.
- **P2-3.3 Stages.** Default: fixed NEW, CONTACTED, VISITED, APPLIED (only by converting; 422
  otherwise), LOST (a reason required, 422). Back from LOST is allowed, audited, and runs the
  duplicate check again. An APPLIED lead is closed (409 `LEAD_APPLIED`): the application carries
  on.
- **P2-3.4 Timeline.** Default: append-only (no UPDATE or DELETE grant). A contact records when
  (now, or earlier within 30 days), who, how (call, visit, message, other), an outcome note and the
  next follow-up; it sets the lead's stage (as chosen; else NEW moves to CONTACTED, or VISITED for
  a visit, and CONTACTED to VISITED for a visit) and follow-up. Refined: a stage or follow-up
  changed by hand, and the conversion, are timeline rows too (kinds CHANGE and CONVERTED), so the
  lead's whole story reads in one place.
- **P2-3.5 Follow-ups.** Default: a follow-up date is today or later when set (422 otherwise);
  LOST and APPLIED clear it. Filters: overdue (before today), today, this week (today and the
  next six days), none. "Today" is the institute's calendar (`todayIn`).
- **P2-3.6 Duplicates.** Default: a new lead (or an edit, or a lead back from LOST) with the phone
  and child name key (the applications' key) of a live lead (not LOST, not APPLIED) is 409
  `LEAD_DUPLICATE` with its id; the form offers to open it. A per-phone lock and a partial unique
  index back it.
- **P2-3.7 Convert.** Default: OWNER/ADMIN, for an OPEN cycle's open class of the lead's class
  (and of its cycle, when it names one); 409 `CYCLE_NOT_OPEN`, `CLASS_CLOSED`, 422
  `LEAD_CLASS_MISMATCH`. The walk-in form opens pre-filled; submitting runs the existing
  `AdmissionApplicationsService.create` unchanged (duplicate check, phone cap, numbering, audit) in
  the same transaction, then the lead becomes APPLIED with the link. One lead, one application
  (row lock plus a unique link).
- **P2-3.8 Who.** Default: OWNER/ADMIN see and manage everything. A counselor (any active staff
  role) sees the leads assigned to them and their follow-ups, adds contacts and changes stage and
  follow-up on those only; another's lead is 404; no create, edit, reassign, convert, CSV or
  report. A counselor must be an ACTIVE staff member here with a staff profile (422
  `COUNSELOR_NOT_STAFF`; the composite key backs the profile).
- **P2-3.9 Report.** Default: leads made in a date range (default the last 30 days, at most 366),
  per source: the count, the count per current stage, and the conversion rate (APPLIED ÷ all).
- **P2-3.10 Nav.** Default: the admission page links to the leads; a sidebar entry "ভর্তি ফলো-আপ"
  for every staff role (like "my payslips"), empty for someone with no leads.
- **P2-3.11 Kept.** Default: a lead is never deleted (LOST instead); the CSV has a BOM and ASCII
  digits, at most 10 000 rows. No reminder SMS: the follow-up list is the reminder.

## Item 4. Library: books with barcodes, members, issue and return, overdue list

> Superseded by [P2-MK](#module-keys-admission-crm-library-transport-assets) (20 Dec 2026):
> where this section says module CORE, read module `LIBRARY`.

**Tier B, size M–L.** A school library's catalogue (titles and their physical copies, each with an
accession number that is its barcode), lending to students and staff, returns, renewals, the
overdue list, labels to print and a home with counts. Module CORE; no fines (money), no SMS, no
queue; no table, policy, grant or function of an existing table changes.

**Screens** (v3 kit, bn and en; one sidebar item "লাইব্রেরি" for every staff role):
`/library` (counts, quick actions, recent activity, most borrowed); `/library/catalogue` (search
by title, author, ISBN or accession number; category filter), `…/new` (a title with N copies),
`…/[id]` (details, copies and their states, add copies, labels); `/library/labels` (A4 sheets of
Code 128 labels); `/library/issue` and `/library/return` (a typed or scanned accession number,
Enter submits); `/library/overdue` (filters, CSV, print); `/library/members` (find a student or
staff member) and `…/student/[id]`, `…/staff/[id]` (current loans and history);
`/library/settings` (loan rules, keepers, categories).

**API** (all `@RequireModule('CORE')`, every staff role; the service narrows): every staff role:
`GET /library/access`, `GET /library/titles`, `GET …/titles/:id`, `GET /library/categories`.
OWNER/ADMIN and keepers: `GET /library/summary`, `GET …/most-borrowed`, `GET /library/copies/lookup`,
`POST …/titles/:id/copies`, `POST …/copies/:id/state`, `GET /library/labels`, `GET /library/members`,
`GET …/members/students/:id`, `GET …/members/staff/:userId`, `POST /library/loans` (issue),
`POST …/loans/return` (by accession number), `POST …/loans/:id/return`, `POST …/loans/:id/renew`,
`GET /library/overdue`, `GET …/overdue.csv`, `GET /library/settings`. OWNER/ADMIN:
`POST|PATCH /library/titles[/:id]`, `PUT /library/settings`, `GET|POST /library/keepers`,
`GET …/keepers/candidates`, `POST …/keepers/:userId/remove`, `POST|PATCH /library/categories[/:id]`,
`PUT …/categories/order`.

**Tables** (one migration; enums `library_copy_state`, `library_loan_end`). Each: `tenant_id` NOT
NULL, RLS enabled and forced, wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`, indexes leading
with `tenant_id`, composite keys, no DELETE grant (nothing in the library is deleted), exit class
`INSTITUTE` (as `attendance_records`, the student-linked history tables are), isolation test
`packages/db/test/library-rls.test.ts`, listed in `schema-safety.test.ts`:

- `library_settings`: one row per institute (unique `tenant_id`): loan days and most at once per
  member kind, renewals, the accession prefix and its counter (`last_accession_no`). Grants
  `SELECT, INSERT`, UPDATE of those columns.
- `library_categories`: names (bn, en), order, on or off. Grants `SELECT, INSERT`, UPDATE (names,
  order, on, `updated_at`).
- `library_keepers`: the staff member (composite to `staff_profiles (tenant_id, user_id)`), who
  added them, `removed_at` and by whom (a removal is a column, not a DELETE). Grants `SELECT,
INSERT`, UPDATE of the adding and removing columns.
- `library_titles`: title, authors, publisher, edition, year, ISBN, category (composite), language,
  shelf, note, creator. Grants `SELECT, INSERT`, UPDATE of the editable columns (never the creator).
- `library_copies`: the title (composite), `accession_no` (unique per institute, ASCII CHECK), state,
  the state's note and time, creator. Grants `SELECT, INSERT`, UPDATE (state, its note and time).
- `library_loans`: the copy with its title (composite `(tenant_id, copy_id, title_id)`), exactly one
  of a student (composite) or a staff member (composite to `staff_profiles`; CHECK), issue date and
  time, due date, issuer, renewals, the closing columns (when, the day, who, RETURNED or LOST, a
  note; all or none, CHECK). Partial unique `library_loans_open_copy (tenant_id, copy_id) WHERE
closed_at IS NULL`. Grants `SELECT, INSERT`, UPDATE of the due date, the renewals and the closing
  columns only: history.
- Audit entities `library_title`, `library_copy`, `library_loan`, `library_settings`,
  `library_keeper`, `library_category` (NOT_YET_LISTED).

**Decisions** (pre-approved defaults; refinements say why):

- **P2-4.1 Module.** Default: the routes and pages are under module CORE. A LIBRARY module key
  would be a `module_key` value and the platform's switch: Tier C (as DIARY was added, 0f59b353),
  so moving the library to its own module later is the owner's. Superseded by P2-MK: module
  `LIBRARY`.
- **P2-4.2 Who.** Default: OWNER/ADMIN manage everything (catalogue, settings, keepers,
  circulation). They name keepers: any ACTIVE staff member with a staff profile (422
  `KEEPER_NOT_STAFF`, the counselor check of the leads). Keepers issue, return and renew, see the
  catalogue and the overdue list, add copies and mark a copy lost or damaged; not settings,
  keepers, titles or withdrawing (403). Other staff search the catalogue read-only. No guardian or
  student screens (left).
- **P2-4.3 Catalogue.** Default: a title (one field, Bangla or English), authors, publisher,
  edition, year, ISBN (optional; ISBN-10 or 13 with its checksum, stored as ASCII digits, an
  ISBN-10's last `X` kept), category (a per-institute list like the lead sources: add, rename,
  reorder, turn off, never delete; seeded on first read with ten general categories), language
  (bn, en, ar, other), shelf, note. Each physical copy is its own row.
- **P2-4.4 Barcodes.** Default: the accession number is ASCII (upper case, digits, `-`, `.`,
  `/`, at most 30), unique per institute; auto-numbered `<prefix>-<6 digits>` (prefix `L`, e.g.
  `L-000123`) from the settings' counter, skipping numbers already typed in; or typed in for
  libraries with labels. Labels: Code 128 (own encoder in `packages/shared`, code sets B and C, unit
  tests, no dependency), the title shortened and the number in text, A4 sheets of 3 × 8. Scanning:
  a USB scanner types into the focused field; Enter submits; Bangla digits and lower case are
  normalised (`toAsciiDigits`, upper case).
- **P2-4.5 Copy states.** Default: AVAILABLE, ON_LOAN (only through a loan), LOST, DAMAGED,
  WITHDRAWN; never deleted (withdrawing is the way out); every change audited. "Mark lost" on a
  copy out on loan closes the loan as LOST. No money, no fine. Refined: a copy on loan changes only
  by its return or "lost" (409 `COPY_ON_LOAN`); withdrawing and bringing a withdrawn copy back are
  OWNER/ADMIN's.
- **P2-4.6 Members.** Default: every ACTIVE student with a current-year enrolment and every ACTIVE
  staff member with a staff profile; no sign-up. A loan points at exactly one (composite keys and a
  CHECK); staff are checked in the service for an ACTIVE membership. Found by name, student number
  or class, section and roll (Bangla digits accepted). A member's page shows current loans and
  history.
- **P2-4.7 Settings.** Default: one row per institute, created with defaults on first write
  (reads fall back to the defaults): loan days student 14, staff 30; most at once student 2, staff
  5; renewals 2; prefix `L`. Over the limit is 409 `LOAN_LIMIT`; a member with an overdue book
  cannot borrow (409 `MEMBER_OVERDUE`), unless OWNER/ADMIN override, audited. Refined: the override
  covers the limit too, so a head can lend one more book for a project without changing everyone's
  limit.
- **P2-4.8 Issue, return, renew.** Default: issue an AVAILABLE copy (else 409
  `COPY_NOT_AVAILABLE` with its state); one open loan per copy (the partial unique index and a row
  lock on the copy). The issue date is today (`todayIn`) or up to 60 days earlier (a paper
  register carried over), never later (422 `ISSUE_DATE`); due is the issue date plus the loan days,
  or a later date (422 `DUE_DATE`). Return closes the loan with an optional note; "damaged" makes
  the copy DAMAGED. Renew: due (or today, when an OWNER/ADMIN renews an overdue one) plus the loan
  days, at most the renewals allowed (409 `RENEWAL_LIMIT`), not when overdue (409 `LOAN_OVERDUE`)
  unless OWNER/ADMIN override. Row locks on the copy and the loan make stale or concurrent writes
  safe (409 `LOAN_CLOSED`, `NOT_ON_LOAN`).
- **P2-4.9 Overdue list.** Default: open loans past due (Dhaka date) with days overdue, the member
  (class, section and roll, or staff role), the primary guardian's phone (tap to call), the book and
  accession number; filters class, section, member kind; a CSV (BOM, formula-safe `toCsv`) and a
  print view. No fines and no SMS (left: fines are money, Tier C later; SMS needs the owner).
- **P2-4.10 Home and reports.** Default: counts (titles, copies by state, on loan, overdue, due
  today), the recent issues and returns, and the most borrowed titles in a range (default 30
  days, at most 366).
- **P2-4.11 Bulk entry.** Default: a new title (or "add copies") takes N copies at once (at most
  200), each auto-numbered. CSV catalogue import is left.

## Item 5. Transport: vehicles, routes, stops, students per route, driver contact

> Superseded by [P2-MK](#module-keys-admission-crm-library-transport-assets) (20 Dec 2026):
> where this section says module CORE, read module `TRANSPORT`.

**In scope:** the owner approved transport on 20 Dec 2026 (CLAUDE.md, #172).

**Tier B, size M.** The institute's vehicles with their drivers' contacts, routes of ordered stops
with pickup and drop times, which student rides which stop (history kept), capacity, the route's
roster with a print for the driver and a CSV, the route on the student's page, and a card for the
guardian. Module CORE; no fees link (money), no SMS, no queue; no table, policy, grant or function
of an existing table changes.

**Screens** (v3 kit, bn and en; one sidebar item "পরিবহন" for every staff role): `/transport`
(routes with their vehicle, stops, riders and seats); `/transport/vehicles` (vehicles, drivers
tap-to-call); `/transport/routes/[id]` (stops in order with their students and counts; add, edit,
reorder and turn off stops; move or remove a student; students who left, to close); `…/assign`
(several students to one stop from a class and section picker, in the institute's own words);
`…/print` (A4 for the driver); a card on the student's page; a line on the guardian's child card.

**API** (all `@RequireModule('CORE')`; every staff role reads, OWNER/ADMIN write): `GET
/transport/vehicles`, `GET /transport/routes`, `GET …/routes/:id`, `GET /transport/students/:id`.
OWNER/ADMIN: `POST|PATCH /transport/vehicles[/:id]`, `POST|PATCH /transport/routes[/:id]`, `POST
…/routes/:id/stops`, `PUT …/routes/:id/stops/order`, `PATCH /transport/stops/:id`, `GET
…/routes/:id/roster.csv`, `GET /transport/classes`, `GET /transport/candidates`, `POST
/transport/assignments`, `POST …/assignments/:id/end`. Guardian: `GET /me/children/:id/transport`.

**Tables** (one migration; enums `transport_vehicle_kind`, `transport_assignment_end`). Each:
`tenant_id` NOT NULL, RLS enabled and forced, wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`,
indexes leading with `tenant_id`, composite keys, no DELETE grant (nothing is deleted), exit class
`INSTITUTE`, isolation test `packages/db/test/transport-rls.test.ts`, listed in
`schema-safety.test.ts`:

- `transport_vehicles`: registration number and its match key (unique per institute), kind,
  seats (1–100), driver name and phone (E.164 CHECK), optional helper name and phone, note,
  active, creator. Grants `SELECT, INSERT`, UPDATE of the details and `is_active`.
- `transport_routes`: name (partial unique among active routes), code, vehicle (composite,
  optional), note, active, creator. Grants `SELECT, INSERT`, UPDATE of those.
- `transport_stops`: route (composite), name, landmark, pickup and drop time (`HH:MM` CHECKs),
  order, active; `UNIQUE (tenant_id, id, route_id)`. Grants `SELECT, INSERT`, UPDATE of all but
  the route.
- `transport_assignments`: student (composite), the stop with its route (composite `(tenant_id,
stop_id, route_id)`), from date, who; the closing columns (to date, when, who, MOVED or
  REMOVED; all or none). Partial unique `(tenant_id, student_id) WHERE ended_at IS NULL`. Grants
  `SELECT, INSERT`, UPDATE of the closing columns only: history.
- Audit entities `transport_vehicle`, `transport_route`, `transport_stop`, `transport_assignment`
  (NOT_YET_LISTED).

**Decisions** (pre-approved defaults; refinements say why):

- **P2-5.1 Module.** Default: CORE. A TRANSPORT module key (CLAUDE.md lists transport as a
  separately billed module) is a `module_key` value and the platform's switch: Tier C, the
  owner's decision. Superseded by P2-MK: module `TRANSPORT`.
- **P2-5.2 Who.** Default: OWNER/ADMIN manage everything; every staff role reads routes, stops,
  rosters and vehicles (a teacher needs to know which bus a child takes); a guardian sees their
  own child's route, stop, times, vehicle number and the driver's and helper's name and phone
  (tap-to-call) on the child's card, read-only; students see nothing new. Refined: the
  guardian's phone on a roster, its print and its CSV are OWNER/ADMIN's, as guardians' phones
  elsewhere (the student profile, the library's overdue list) are not every staff member's.
- **P2-5.3 Vehicles.** Default: registration number (trimmed, unique per institute,
  case-insensitive), kind (BUS, MINIBUS, MICROBUS, VAN, CNG, OTHER), seats 1–100, driver name and
  phone (`normalizeBdPhone`), optional helper name and phone, a note, active. Never deleted
  (turned off); the driver is contact data, not an account. Refined: the duplicate check also
  ignores spaces, hyphens and dots and reads Bangla digits as ASCII (`registration_key`), as one
  plate is typed many ways (409 `VEHICLE_DUPLICATE`); a vehicle on an active route is not turned
  off (409 `VEHICLE_IN_USE`).
- **P2-5.4 Routes and stops.** Default: a route's name is unique among active routes (409
  `ROUTE_DUPLICATE`), optional code and vehicle (one vehicle may serve several routes), a note;
  stops ordered, with name, landmark, pickup and drop time (each optional); reordered; turned
  off, never deleted; a stop with students is not turned off (409 `STOP_IN_USE` with the count).
  Refined: a route with students is not turned off either (409 `ROUTE_IN_USE`), and only an
  active vehicle is given to a route (422 `VEHICLE_INACTIVE`).
- **P2-5.5 Students per route.** Default: an assignment links a student to a stop from a date
  (today in Dhaka, or up to 30 days back; 422 `START_DATE`); one open assignment per student (the
  partial unique index and the student's advisory lock); a move closes the old one and opens
  another; "remove from transport" closes it; history only grows. Only a student with a current
  enrolment (ACTIVE, enrolled this year) is assigned (422 `NOT_ENROLLED` with the ids). Rosters
  list those; open assignments of students who left are listed apart, to close. Several students
  (at most 100) to one stop at once from a class and section picker, in `useLabel()` words.
  Refined: an assignment runs from its date to `to_date`, the day before the change's date, so a
  change never starts before the open one's start (422 `START_DATE`); a student already on that
  stop is left as is.
- **P2-5.6 Capacity.** Default: open assignments on a vehicle's active routes against its seats;
  over is 409 `VEHICLE_FULL` (seats, riders, adding) unless OWNER/ADMIN confirm, audited; a route
  without a vehicle has no limit and says so. Checked on assigning, on giving a route a vehicle
  or opening it again, and on lowering seats, under the vehicle's advisory lock. Students who
  left count until their assignment is closed.
- **P2-5.7 Rosters and print.** Default: the route page lists stops in order with their students
  (name, class, section and roll in the institute's words, the guardian's phone) and counts; a
  print for the driver (A4, stop by stop, times and phones); a CSV (BOM, ASCII digits,
  formula-safe `toCsv`).
- **P2-5.8 The student's page.** Default: shows the current route and stop (and earlier ones),
  with a link to the route.
- **P2-5.9 Left.** Default: the fees link (money), GPS or live tracking, SMS to guardians, bus
  attendance, trips with dates, fuel and maintenance (money), driver accounts.

## Item 6. Asset register: QR labels, location, condition, maintenance notes

> Superseded by [P2-MK](#module-keys-admission-crm-library-transport-assets) (20 Dec 2026):
> where this section says module CORE, read module `ASSETS`.

**Tier B, size M.** The institute's furniture, equipment and other things it owns: each asset with
a tag code printed as a QR label, where it is, its condition and status, who looks after it, and
a log of notes, problems and service. Module CORE; no money (no price, no costs, no depreciation),
no SMS, no queue; no table, policy, grant or function of an existing table changes.

**Screens** (v3 kit, bn and en; one sidebar item "সম্পদ" / "Assets", module CORE, every staff role):
`/assets` (the register: filters by category, location, condition, status and custodian, search
by tag, name or serial with Bangla digits, CSV, select for labels); `/assets/new` (OWNER/ADMIN: one
asset or N alike); `/assets/[id]` (details, the log, add a note or problem, edit, close a
problem); `/assets/tag/[code]` (what a scanned QR opens: the asset, or "not in this institute");
`/assets/labels?ids=` (A4 sheets of QR labels); `/assets/summary` (counts, with links to
`/assets/service` and `/assets/problems`); `/assets/locations/[id]` (a room's inventory and its
print); `/assets/settings` (OWNER/ADMIN: the tag prefix, categories, locations).

**API** (all `@RequireModule('CORE')`, every staff role; the service narrows): every staff role:
`GET /assets/access`, `GET /assets` (filters, at most 500 rows with `truncated`), `GET
/assets/:id`, `GET /assets/tag/:code`, `GET /assets/summary`, `GET /assets/service-due`, `GET
/assets/problems`, `GET /assets/categories`, `GET /assets/locations`, `GET /assets/custodians`,
`POST /assets/:id/log` (NOTE or PROBLEM; OWNER/ADMIN also INSPECTION, SERVICE, REPAIR).
OWNER/ADMIN: `POST /assets` (with `count` or a typed `tagCode`), `PATCH /assets/:id`, `GET
/assets/export.csv`, `POST /assets/problems/:entryId/close`, `GET|PUT /assets/settings`,
`POST|PATCH /assets/categories[/:id]`, `PUT …/categories/order`, the same for `locations`.

**Tables** (one migration; enums `asset_condition`, `asset_status`, `asset_log_kind`). Each:
`tenant_id` NOT NULL, RLS enabled and forced, wrapped `tenant_isolation`, `UNIQUE (tenant_id,
id)`, indexes leading with `tenant_id`, composite keys, no DELETE grant (nothing is deleted), exit
class `INSTITUTE`, isolation test `packages/db/test/assets-rls.test.ts`, listed in
`schema-safety.test.ts`:

- `asset_settings`: one row per institute: `tag_prefix` and the counter `last_tag_no`. Grants
  `SELECT, INSERT`, UPDATE of those, `updated_by_id`, `updated_at`.
- `asset_categories`, `asset_locations`: names (bn, en), order, on or off; `UNIQUE (tenant_id,
name_bn)`. Grants `SELECT, INSERT`, UPDATE (names, order, on, `updated_at`).
- `assets`: `tag_code` (unique per institute, ASCII CHECK), name, category and location
  (composite), brand or model, serial (ASCII), acquired on, custodian (composite to
  `staff_profiles (tenant_id, user_id)`), note, condition, status, next service date, creator.
  Grants `SELECT, INSERT`, UPDATE of the editable columns (never the tag or the creator).
- `asset_log_entries`: the asset (composite), kind, the day, who, note, `changes` (CHANGE only),
  the problem it closes (RESOLVED only; composite with the asset), and a problem's `closed_at`,
  `closed_by_id`. Grants `SELECT, INSERT`, `UPDATE (closed_at, closed_by_id, updated_at)` only.
- Audit entities `asset`, `asset_log_entry`, `asset_settings`, `asset_category`,
  `asset_location` (NOT_YET_LISTED).

**Decisions** (pre-approved defaults; refinements say why):

- **P2-6.1 Module.** Default: CORE. An ASSETS module key would be a `module_key` value and the
  platform's switch: Tier C, so moving the register to its own module later is the owner's.
  Superseded by P2-MK: module `ASSETS`.
- **P2-6.2 Who.** Default: OWNER/ADMIN manage everything. Every other staff role finds and views
  assets (search, the list, the summary, a location's page, the asset page a scanned QR opens)
  and adds a NOTE or a PROBLEM to an asset's log (a teacher scanning a broken projector); not
  INSPECTION, SERVICE or REPAIR, edits, labels or the CSV (403 `ASSETS_ADMIN_ONLY`). Guardians and
  students see nothing (the routes' roles refuse them).
- **P2-6.3 An asset.** Default: a tag code (the label), name, category (a per-institute list like
  the library's: add, rename, reorder, turn off, never delete; seeded on OWNER/ADMIN's first read
  or change with furniture, electronics, lab equipment, sports, other), location (a per-institute
  list of rooms and places, managed the same way, not seeded), brand or model, serial number
  (ASCII), acquired on (optional, no price), a custodian (optional; an ACTIVE staff member with a
  staff profile, 422 `CUSTODIAN_NOT_STAFF`, as the library's keepers), a note. Condition GOOD,
  FAIR, POOR or BROKEN; status IN_USE, IN_STORE, IN_REPAIR, LOST or DISPOSED. Nothing is deleted
  (deleting data is Tier C); every change is audited. Every edit sends only the fields changed and
  the `updatedAt` it opened on (409 `STALE`).
- **P2-6.4 Tags and QR labels.** Default: ASCII, unique per institute, auto-numbered
  `<prefix>-<6 digits>` (prefix `A`, `A-000123`) from the settings' counter under its row lock,
  skipping codes already typed in; or an existing code typed in, at most 18 characters, unique
  (409 `TAG_TAKEN`). The QR holds the app's own address `/assets/tag/<code>`, no tenant id and no
  secret; the page resolves it in the signed-in institute. Labels: the QR, the code in text, the
  name shortened and the institute's short name, on A4 sheets (the library's print CSS). Refined:
  a tag has no `/` (it sits in the QR's path; upper-case letters, digits, `-` and `.`), and it
  never changes once printed (as a library copy's number).
- **P2-6.5 Bulk add.** Default: a new asset may be N alike at once (1–200), each with its own auto
  tag (40 chairs); a typed tag is for one. CSV import is left.
- **P2-6.6 Maintenance log.** Default: append-only. An entry has a day (today by default, up to 60
  days back, the institute's calendar), a kind (NOTE, PROBLEM, INSPECTION, SERVICE, REPAIR), the
  person and a note. A change of location, condition, status or custodian writes a CHANGE entry
  (from → to). The optional next service date feeds "service due" (within 7 days or overdue, not
  for LOST or DISPOSED); "problems" lists open PROBLEM entries. OWNER/ADMIN close a problem with a
  note: a RESOLVED entry pointing at it, and the problem's own `closed_at`, `closed_by_id` (the only
  UPDATE grant; 409 `PROBLEM_CLOSED` when already closed, under the row lock). No costs.
- **P2-6.7 Lists and reports.** Default: the list's filters and search (Bangla digits), at most
  500 rows on screen and 5000 in the CSV (BOM, formula-safe `toCsv`), each saying when it was
  cut. The summary counts assets on hand (not LOST or DISPOSED) by category, location and
  condition, every asset by status, plus service due and open problems. Each location's page is
  its room inventory, with a print view.
- **P2-6.8 Left.** Default: purchase price and depreciation (money, Tier C), CSV import,
  check-out or lending of assets, photos of assets, stock of consumables.

## Item 7a. Recycle bin: deleted work kept 30 days, then purged

**Tier C (draft; the owner merges), size L.** Tier C because it is **deleting data** (the purge,
and a restrictive DELETE policy that decides when a row may go), it adds a step to the **log
retention job** (X3, docs/exit.md → Retention) and it sets how the bin behaves in **read-only and
the exit's purge** (X2.2, X2b), all written into **docs/exit.md**. No auth, money, platform, `.env`
or new queue; the exams and routine deletes it changes are ordinary module code.

**What deletes today** (read on 19 Dec 2026): `jantrik_app` has DELETE on 71 tables. Most of it is
no person's "delete" click: lists rewritten by an edit (section and subject teachers, notice and
broadcast targets, subject choices, components, pass groups, routine cells), retention (device
punches and commands; the SMS and audit logs through X3's functions), memberships (roles and
invitations: auth), replaced files, recomputed rows (exam results, assessment uses), promotion
undo. The 36 `@Delete` routes are hard deletes of institute data, each already guarded: setup rows
(years, classes, sections, subjects, shifts, departments, study groups) and chart accounts only
while unused (409 `IN_USE`); an exam only in SETUP; an assessment column only without marks; a
routine version only before it starts; a question only while no paper uses it; a draft paper;
holidays, rooms, substitutes, invigilation duties, meal absences, payslip lines, fee terms, board
years and candidates, a student's photo or guardian link. **Soft delete exists once:**
`students.deleted_at`, set by "Deactivate" (with INACTIVE, the current rolls released), which has
no way back today. Elsewhere history is kept by state (archived, void, `removed_at`, withdrawn).

**First scope** (deletes that lose more than a minute of typing and come back cleanly):

| Kind              | The snapshot holds                                | Deleted by (unchanged)    |
| ----------------- | ------------------------------------------------- | ------------------------- |
| `QUESTION`        | the question; its picture's file held             | its teachers, OWNER/ADMIN |
| `QUESTION_PAPER`  | a draft paper and its items                       | its editors (P2-2.21)     |
| `ROUTINE_VERSION` | a version not in force yet, its periods and cells | OWNER/ADMIN               |

**Out of scope, and why:** money (accounts and groups, fee terms and amounts, payslips and lines,
document request fees, meal absences, which make dues: Tier C and the books' own rules); history
and system rows (device retention, recomputed results, promotion runs and their undo, lists
rewritten by an edit); auth (memberships; a guardian's link to a child, whose restore re-grants
access); files alone (photos, logos, diary pictures: uploaded again); setup rows deletable only
while unused (one line to type again); exams in setup, assessment columns, board registrations,
holidays and rooms (a second step once this has run: an exam's delete cascades through several
tables); students (P2-7a.8); anything the exits code deletes (X2b's purge, X3's logs).

**Screens** (v3 kit, bn and en): `/recycle-bin` ("রিসাইকেল বিন", OWNER/ADMIN, module CORE, the
sidebar's admin group): the items newest first with kind, name (a question's first line, a paper's
title, a routine's start date), who deleted it and when, "can be restored until <date>"; a filter by
kind; a preview (counts and first lines, never raw JSON); Restore, answered with a link to the
restored item or the conflict in words. The three delete dialogs say "It stays in the recycle bin
for 30 days; an owner or admin can restore it".

**API** (`@RequireModule('CORE')`, `@Roles('OWNER', 'ADMIN')`): `GET /recycle-bin?kind&before`
(keyset, 50 a page), `GET /recycle-bin/:id` (the preview), `POST /recycle-bin/:id/restore`. The
three DELETE routes keep their paths, roles and guards; each writes its bin item first, in the same
transaction, and its module's DELETE audit entry gains `binItemId`.

**Table** (one migration; enum `recycle_bin_kind`):

- `recycle_bin_items`: kind, `entity_id` (the deleted root row), `label`, `summary` (the list's
  counts), `snapshot` (jsonb: each table's rows as `to_jsonb`, parents first, with each table's
  column list), `held_file_ids` (uuid[]), `deleted_by_id`, `deleted_at`, `purge_after` (CHECK:
  `deleted_at` + 30 days), `restored_at`, `restored_by_id` (both or neither, CHECK). Partial unique
  `(tenant_id, kind, entity_id) WHERE restored_at IS NULL`; index `(tenant_id, purge_after)`. RLS
  checklist: `tenant_id` NOT NULL, RLS enabled and forced, wrapped `tenant_isolation`,
  `UNIQUE (tenant_id, id)`, indexes leading with `tenant_id`; grants `SELECT, INSERT`,
  `UPDATE (restored_at, restored_by_id)` and DELETE, held by the restrictive policy
  `recycle_bin_purge_only` (`purge_after <= now()`, or the institute DELETED, for X2b); exit class
  `INSTITUTE` (the owners' deleted work is still theirs for 30 days); isolation test
  `packages/db/test/recycle-bin-rls.test.ts`; listed in `schema-safety.test.ts`; audit entity
  `recycle_bin_item` (NOT_YET_LISTED).

**Decisions** (defaults; the owner confirms them with the draft):

- **P2-7a.1 Mechanism.** Default: one snapshot table, not `deleted_at` columns. Each delete in scope
  is already a guarded hard delete in one service transaction. A `deleted_at` on questions, papers,
  routine versions and their child tables would need every read in exams and the routine (lists,
  counts, the paper builder, "the routine in force", the export) to filter it, and unique keys such
  as a routine's `(year, valid_from)` to become partial: one missed filter shows deleted work. The
  snapshot leaves those reads alone and frees the unique key at once (the work can be made again).
  Each module owns its kind's adapter (`snapshot(tx, id)`, `restore(tx, snapshot)`), registered with
  the bin, so no module reads another's tables (rule 4).
- **P2-7a.2 Nothing lost silently.** Default: a DB test lists every foreign key that cascades or
  sets NULL from a table in scope and fails unless that kind's snapshot holds the child table, so a
  table added later cannot vanish on restore; another fails if a snapshot table has a column that
  `EXIT_TABLES` excludes from the export (the bin is exported).
- **P2-7a.3 Restore.** Default: OWNER/ADMIN, one transaction under the item's row lock: every row
  back under its own id with every column as it was (`updated_at` now), parents first, held files
  linked again, the item marked restored; audited (`recycle_bin_item` UPDATE, and the entity's own
  CREATE with `restoredFrom`). Refused with nothing changed: 409 `RESTORE_TAKEN` (a unique key now
  used: another routine from that day), `RESTORE_PARENT_GONE` naming it (a subject, chapter, exam
  subject, section, room; a question a paper needs that is itself in the bin says "restore it
  first"), `RESTORE_TOO_LATE` (a routine version whose start day has come: it would rewrite days
  already past), `RESTORE_SCHEMA_CHANGED` (a table's columns changed since the delete),
  `ALREADY_RESTORED`; 403 while the kind's module is off (EXAMS for questions and papers). A paper
  comes back as a DRAFT under the checks of making a new one in that exam subject.
- **P2-7a.4 The 30 days.** Default: `purge_after` is the database's time of the delete plus 30
  days; the list shows the last day in Dhaka. No "delete forever" and no "empty the bin": the policy
  lets no item go earlier, so any delete can be undone for 30 days. A restored item stays listed,
  marked restored, until its day.
- **P2-7a.5 The purge, without a new queue.** Default: a step of the daily log retention job (queue
  `log-retention`, job `expire-logs`, 01:00 Dhaka, already in `KEPT_QUEUES`): per institute in its
  own signed context, items past `purge_after` in batches of 500; each item's held files deleted
  through the file store (the institute's total kept in step) unless it was restored, then the item;
  one audit entry per item (no actor, `purged: true`); counted in the run's log line. Read-only
  institutes are skipped (X2.2: nothing is deleted in read-only, and the bin is in their export);
  deleted ones are never listed.
- **P2-7a.6 Files.** Default: a deleted question's picture stays in `stored_files`, held by the
  item, and goes at the purge. It still counts in the institute's total, so for 30 days a bin of
  pictures can bring the upload cap nearer.
- **P2-7a.7 Exits and logs.** Default: restore in read-only is refused like every write (403
  `INSTITUTE_READ_ONLY`); X2b's purge deletes the bin by its class (the policy lets a DELETED
  institute's rows go). The snapshot is never copied into the audit log, so log retention needs no
  change for it; after the purge only the audit entries remain (who deleted what, when, the label),
  kept for their entities' periods.
- **P2-7a.8 Students.** Default: not in the bin. "Deactivate" says "Nothing is deleted": it is a
  state, and bringing a student back is a students-module change (rolls, dues again, the student
  limit), asked below.
- **P2-7a.9 Who.** Default: deleting stays as each module has it; only OWNER/ADMIN see the bin and
  restore.

**Tests:** the isolation test (grants, the policy at 29 and 31 days on rows made old, X3-g's way),
the two tests of P2-7a.2, API e2e per kind (delete, list, restore equal to the row before, every
409, roles, module off, read-only, the purge with its file, a restored item's file kept), one
Playwright spec (a question deleted and restored).

**Open questions for the owner:**

- May a teacher see and restore the questions and papers they deleted themselves? Default: no,
  OWNER/ADMIN only.
- Should a deactivated student get "Activate again" (the students module: rolls, dues, the student
  limit), and for how long after?

## Item 7b. Support tickets: an institute asks, Jantrik answers

**Tier C (draft; the owner merges), size L.** Tier C because of the **platform super-admin**
(`apps/api/src/platform`, new `platform_*` definer functions, `/platform` pages), **grants and RLS
policies for a database role** (`jantrik_platform` on the new tables, and on the existing
`module_trial_requests`) and the exits' **read-only allow-list** (P2-7b.7, docs/exit.md). No money,
no SMS, no `.env`, no queue.

**How the platform reads today** (docs/platform.md → Database access): the platform module connects
as `jantrik_platform_app`, which may only run `platform_*` functions. They are `SECURITY DEFINER`,
owned by `jantrik_platform` (NOLOGIN, NOBYPASSRLS), each calls `app_current_platform_admin_id()`,
and they read tenant tables through `platform_read` policies (`USING (true)`) and column grants:
metadata and counts, never a student's name or an SMS text. P2-1.7 left the trial-request inbox to
this item: `module_trial_requests` has no grant or policy for `jantrik_platform`, and nothing
closes a request.

**Screens.** Institute (v3 kit, bn and en; OWNER/ADMIN; sidebar "সহায়তা" / "Support", admin group,
module CORE): `/support` (the institute's tickets: number, subject, category, status, last reply, a
"new reply" mark; "New ticket"); `/support/new` (subject, category, message); `/support/[id]` (the
thread, reply, close); a dashboard notice while a Jantrik reply is unread (the billing notice's
pattern). Platform: `/platform/support` (every institute's tickets; filters status, category,
institute; waiting longest first; a count on the platform nav), `/platform/support/[id]` (the
institute and its status, the thread, reply with a status, change the status),
`/platform/trial-requests` (open requests with institute, module, who asked and when, "module
switched since" flagged; close with a note; a link to the institute page's module switch).

**API.** Institute (`@RequireModule('CORE')`, OWNER/ADMIN): `GET /support/tickets?status`,
`POST /support/tickets {subject, category, body}`, `GET /support/tickets/:id` (marks replies seen),
`POST /support/tickets/:id/messages {body}`, `POST /support/tickets/:id/close`,
`GET /support/unread`. Platform (the platform guard; one function each):
`GET /platform/support/tickets?status&category&institute&before`,
`GET /platform/support/tickets/:id`, `POST /platform/support/tickets/:id/messages {body, status}`,
`POST /platform/support/tickets/:id/status {status}`, `GET /platform/trial-requests?status`,
`POST /platform/trial-requests/:id/close {note}`.

**Tables** (one migration; enums `support_ticket_category`, `support_ticket_status`,
`support_message_author`):

- `support_tickets`: `number` (per institute from 1, under the institute's advisory lock; unique),
  subject (3–150), category (QUESTION, PROBLEM, DATA_FIX, BILLING, IDEA, OTHER), status,
  `opened_by_id` (the signed-in person), `last_message_at`, `last_message_by` (INSTITUTE or
  PLATFORM), `institute_seen_at`, `closed_at`. RLS checklist: `tenant_id` NOT NULL, RLS enabled and
  forced, wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`, indexes leading with `tenant_id`;
  `jantrik_app`: `SELECT, INSERT`, UPDATE of status and the last-message, seen and closed columns,
  no DELETE; `jantrik_platform`: `platform_read`, `platform_update` with UPDATE of status and the
  last-message and closed columns; exit class `INSTITUTE`.
- `support_ticket_messages`: the ticket (composite), author INSTITUTE (`author_user_id`) or
  PLATFORM (`platform_admin_id`; CHECK exactly one), body (1–5000), `created_at`. Same checklist;
  append-only: `jantrik_app` `SELECT, INSERT` with a policy holding its rows to INSTITUTE,
  `jantrik_platform` `platform_read` and `platform_insert` held to PLATFORM, no UPDATE or DELETE for
  anyone; exit class `INSTITUTE`, `platform_admin_id` excluded (Jantrik's staff, not the
  institute's data).
- `module_trial_requests` (existing): `platform_read` and `platform_update` policies, SELECT of its
  columns and `UPDATE (status, updated_at)` for `jantrik_platform`. No new column: who closed it and
  the note are in both audit logs.
- Isolation test `packages/db/test/support-rls.test.ts` (two institutes; `jantrik_platform_app`
  reads no table, only the functions); `schema-safety.test.ts` (each new function calls
  `app_current_platform_admin_id()`); `platform-institutes.test.ts` (what the platform may read);
  audit entities `support_ticket`, `support_message` (NOT_YET_LISTED); platform audit actions
  `SUPPORT_REPLY`, `SUPPORT_STATUS`, `TRIAL_REQUEST_CLOSED`, each written on both sides.

**Decisions** (defaults; the owner confirms them with the draft):

- **P2-7b.1 Where the tables live.** Default: tenant tables (the institute's own record: RLS, its
  export) with a platform read path, not platform tables the institute reaches through functions.
  The institute side is then ordinary module code under RLS; only the platform side is definer
  functions.
- **P2-7b.2 Reading across institutes.** Default: new `platform_*` definer functions owned by
  `jantrik_platform` (list and get tickets, reply, set a status, list and close trial requests),
  each calling `app_current_platform_admin_id()`, keyset paging; the platform module still never
  opens an institute's context (`platform-isolation.spec.ts`). That is Tier C three ways: definer
  functions, grants and policies for a role, the platform super-admin.
- **P2-7b.3 What the platform may read now.** Default: a ticket's subject and messages, which the
  institute wrote to Jantrik on purpose; docs/platform.md's "never a student's name" becomes "never
  one the institute did not write in a ticket". Nothing else widens.
- **P2-7b.4 Status.** Default: OPEN (new, or the institute replied: Jantrik's turn), WAITING
  (Jantrik replied: the institute's turn), RESOLVED (Jantrik says done; an institute reply reopens
  it to OPEN), CLOSED (by either side; final: a reply is 409 `TICKET_CLOSED`, open a new ticket).
  Jantrik's reply sets WAITING unless it chooses RESOLVED. Nothing closes a ticket by itself (no
  job).
- **P2-7b.5 Who.** Default: the institute's OWNER and ADMIN open, read and reply to all its tickets
  (one shared thread, each message with its writer's name); no other role. Jantrik's messages say
  "Jantrik support", never the admin's name. At most 10 new tickets per institute a day (429
  `TICKET_LIMIT`).
- **P2-7b.6 Notifications.** Default: in-app only, no SMS or email: the institute's dashboard notice
  and "new reply" mark (`last_message_by` PLATFORM after `institute_seen_at`); the platform nav's
  count of OPEN tickets.
- **P2-7b.7 Read-only and suspended.** Default: the owners of a read-only institute (exit, X2.2) may
  still open and reply (`@AllowedWhenReadOnly()` on those two routes, added to docs/exit.md's
  allowed writes: the export window is when they most need help); a suspended institute reaches no
  route at all, so Jantrik calls it.
- **P2-7b.8 Trial requests.** Default: the inbox lists OPEN requests (closed ones under a filter);
  closing takes a note and is audited on both sides; it never switches the module (the institute
  page's switch stays the way, audited as today). A closed request frees its module for a new one
  (the one-open index); `/plan` shows open requests only, as today.

**Tests:** the isolation test (both roles, both directions, the author policies), API e2e (the
institute's routes, roles, the limit, read-only; the platform's routes through a platform session,
status rules, both audit logs, closing a trial request), one Playwright spec (an owner opens a
ticket, a platform admin replies, the owner sees the reply).

**Open question for the owner:**

- Attachments (screenshots)? The files module fits (a new file kind and its CHECKs), but the
  platform would then read an institute's files, which it never does today, and a screenshot of a
  list shows students' names. Default: none in the draft; the institute writes what it sees.

## Item 7c. Balance sheet and cash flow from the books

**Tier C (draft; the owner merges), size M.** Tier C because it is **money**: two reports of the
books (module ACCOUNTS) and one new column on the existing `accounts` table with its UPDATE grant.
Otherwise read-only: no voucher, posting, fund rule or existing report changes. The balance sheet
alone needs no schema change; only cash flow's classification does.

**What the books carry** (docs/accounts.md, `apps/api/src/accounts`): accounts of five kinds (ASSET,
LIABILITY, EQUITY "funds and opening balances", INCOME, EXPENSE), each in an optional group of its
kind; `book` (CASH or BANK, mobile money included) marks the money accounts; `system_key` names the
default chart's 26 (`packages/db/src/reference-data/accounts-chart.ts`: no fixed assets or loans,
"later" in plans/accounts.md). Every line names a fund and every voucher balances per fund (a
database trigger), so each fund's books stand alone. No year-end closing (a July–June year is later
work, AC-5): income and expense add up from the books' start. Reports today: ledger with the cash
and bank books, day book, trial balance (as of, one fund or all), income and expense (a column per
fund), fund statement, overview; each runs the short posting first and carries the posting banner.

**Screens** (v3 kit, bn and en; in the reports list; print and CSV like the others):
`/accounts/reports/balance-sheet?asOf[&fund]` and `/accounts/reports/cash-flow?from&to[&fund]`.
The chart in setup gains a "Cash flow" choice on each account without a book (OWNER/ADMIN):
"Default (…)", Operating, Investing, Financing.

**API** (`@RequireModule('ACCOUNTS')`, OWNER/ADMIN/ACCOUNTANT as every report, the posting-first
guard): `GET /accounts/reports/balance-sheet?asOf[&fundId]` and its `/csv`,
`GET /accounts/reports/cash-flow?from&to[&fundId]` and its `/csv`; `PATCH /accounts/chart/:id`
(OWNER/ADMIN, as today) takes `cashFlowClass` (a class, or null for the default), audited
(`account`).

**Table change** (one migration): `accounts.cash_flow_class` (enum `cash_flow_class`: OPERATING,
INVESTING, FINANCING; NULL is the default rule), CHECK NULL for a book account and for the opening
balance and fund transfers accounts; `GRANT UPDATE (cash_flow_class) ON accounts TO jantrik_app`.
RLS, policies and every other grant unchanged; exported with its table (already `INSTITUTE`; the
name trips no secret check). `accounts-rls.test.ts`: the CHECK and the grant.

**Decisions** (defaults; the owner confirms them with the draft):

- **P2-7c.1 Balance sheet.** Default: as of a day from the books' start to today, each account's
  balance on live vouchers to that day, the opening journal included. **Assets** (ASSET, debit
  balances, by group, cash and bank first); **liabilities** (LIABILITY, credit balances); **funds**
  (EQUITY: opening balances, fund transfers, any other) plus the **surplus (deficit) to date**
  (INCOME less EXPENSE from the books' start, linked to the income and expense report). Assets =
  liabilities + funds + surplus, in total and in each fund: a column per fund and the total, as
  income and expense does; one fund with `fundId`.
- **P2-7c.2 Odd balances.** Default: each account stays where its kind puts it, never moved or
  hidden: an asset with a credit balance (an overdrawn bank, AC-27) or a liability with a debit
  balance shows negative and marked; an account with no group sits under "Other assets" ("Other
  liabilities", …); zero balances are left out (a closed asset, liability or equity account is
  always zero). If the two sides ever differ, the report shows the difference in red and the API
  logs an error: never a balancing figure.
- **P2-7c.3 Cash flow.** Default: for a period of at most 366 days (as the others): opening cash
  (the book accounts before `from`, the opening journal folded in), the flows, closing cash.
  Direct, by counter-account: in each live voucher with cash lines, each non-cash line's amount,
  sign reversed, is cash in or out for that line's account, so a voucher's flows add up exactly to
  its cash change. A contra (cash to bank) and the opening journal are no flow; a fund transfer
  nets to zero in total and shows as "transfers between funds" in one fund's view. Flows by class,
  then by account.
- **P2-7c.4 Classification.** Default for NULL: INCOME and EXPENSE operating; the default chart's
  ADVANCES and PAYABLES groups (staff advances, payables, salaries payable) operating; any other
  ASSET without a book (land, building, furniture, a fixed deposit) investing; any other LIABILITY
  (a loan) and EQUITY financing. The chart cannot tell these apart by itself (a furniture account
  and a receivable are both an ASSET without a book), hence the column, set per account by
  OWNER/ADMIN. The report marks a non-operating line classified by default, so a wrong default
  shows.
- **P2-7c.5 Format.** Default: OWNER, ADMIN and ACCOUNTANT read both; Bangla digits, dates and taka
  through the shared formatters (`formatTaka`, `formatDate`); A4 print with the income and expense
  report's signature lines; CSV with BOM, taka with two decimals, formula-safe `toCsv`.
- **P2-7c.6 The proofs.** Default: pure functions in `packages/shared` (`balanceSheet`, `cashFlow`)
  with unit tests and the existing property test extended (random balanced vouchers: the sheet
  balances in total and per fund; opening cash + flows = closing cash, in total and per fund; a
  contra and the opening journal give no flow); `accounts.e2e-spec.ts` with both reports' numbers
  typed for its known data set, the CSVs, roles (TEACHER 403) and the module off; on the demo
  madrasa's books (opening balances, receipts, payments, a contra, salaries owed) the Playwright
  accounts spec sees the sheet balance and the cash flow's closing equal the cash and bank books'.

**Open questions for the owner:**

- Direct method (the default: receipts and payments by account, what a committee reads), or the
  indirect one (the surplus adjusted for changes in advances and payables) that an auditor's format
  may ask for, or both?
- The surplus as one line from the books' start (the default), or split at a financial year
  (July–June, or the academic year), which needs a year-end the books do not have yet?

## Item 8a. SMS recharge and voice SMS

**Plan only (this PR is Tier A). The build is Tier C, size L (recharge M, voice L), with a small
Tier B part.** Recharge waits for the real SMS gateway (already the go-live blocker,
plans/self-serve-saas.md); voice waits for a provider.

- **Tier C, recharge (all of it):** money (a prepaid balance, top-ups, charges); the platform
  super-admin (recording top-ups: `platform_*` definer functions, grants and policies for
  `jantrik_platform`, `/platform` pages); a grant on an existing table (`platform_settings`: the
  app reads the new list prices); and `TenantSmsService`, which every module's SMS goes through.
- **Tier C, voice sending:** the provider's contract and its new `.env` lines, a public status
  webhook (an unauthenticated route, as the gateway signals are) and a call log under log
  retention (X3, docs/exit.md).
- **Tier B, voice preparation:** the recordings library and the guardians' voice consent list (new
  tables, a new file kind), built only once the provider's audio rules are known.

**How SMS works today** (read on 20 Dec 2026): every institute SMS is a `sms_logs` row (purpose,
segments, status) put on the `sms` queue after commit. A per-institute advisory lock guards the
dedupe key and the daily cap: the institute's own (attendance settings; by default 2 × active
students), never above the platform's ceiling `tenant_subscriptions.sms_daily_cap`. Over the cap an
SMS is held (`HELD_OVER_LIMIT`: the dashboard banner, "Send held SMS", expired at the day's end);
fee reminders are held the same way, result SMS that do not fit are skipped (sent another day),
and broadcasts and the evening diary SMS go whole or not at all (`OVER_CAP`). Providers:
`console`, `memory`, `outbox`, `demo-inbox`, `none` (production has no gateway yet). When sent,
`cost_paisa` = segments × `platform_settings.sms_cost_per_segment_paisa` (Jantrik's cost, ৳0.30),
read by `/platform/usage`. **SMS is not billed today:** `invoice_line_kind` has only modules, the
flat price and the discount; SMS is Jantrik's cost, bounded by the ceiling. Login codes are
Jantrik's own (`platform_sms_logs`).

**Screens.** Institute (v3 kit, bn and en, module CORE): `/sms-balance` ("এসএমএস ব্যালান্স",
OWNER/ADMIN): the balance in taka and about how many Bangla SMS it buys, today's use, the statement
(top-ups, adjustments, each day's use), the low-balance level (OWNER), and for the OWNER how to
recharge (Jantrik's bKash number, the reference to write); "balance after" on every SMS preview
(broadcasts, result SMS, fee reminders); the dashboard's held-SMS banner also for SMS held for
balance, with "Recharge". Platform: an "SMS balance" card on the institute page (mode, price, record
a top-up or an adjustment), the list prices on `/platform/settings`, charged beside cost on
`/platform/usage`. Voice (after the provider): `/voice/recordings`, a voice choice in the broadcast
composer, voice consent on the guardian's page, each voice broadcast's call report.

**API.** Institute: `GET /sms-wallet`, `GET /sms-wallet/entries?before` (OWNER, ADMIN), `PUT
/sms-wallet/low-balance` (OWNER). Platform (one function each): `POST
/platform/institutes/:id/sms-wallet/top-ups {amountPaisa, method, reference, paidOn}`, `POST
…/adjustments {amountPaisa, reason}`, `PUT …/sms-billing {mode, pricePerSegmentPaisa?}`; `PUT
/platform/settings` gains the list prices. Voice: `GET|POST|PATCH /voice/recordings[/:id]`, `PUT
/voice/consents/:phone {on}`, the broadcast routes with `channel: VOICE`, and the provider's `POST
/public/voice/status`.

**Tables** (recharge in one migration):

- `sms_wallets`: one row per institute (unique `tenant_id`): `balance_paisa`, `low_balance_paisa`,
  `low_noticed_at`. RLS checklist: `tenant_id` NOT NULL, RLS enabled and forced, wrapped
  `tenant_isolation`, `UNIQUE (tenant_id, id)`; `jantrik_app` `SELECT` and UPDATE of the balance,
  the level, `low_noticed_at` and `updated_at`; `jantrik_platform` `platform_read`,
  `platform_insert`, `platform_update`; no DELETE; exit class `JANTRIK_ACCOUNTS` (as the invoices).
- `sms_wallet_entries`: append-only. Kind TOP_UP (method, reference, paid on, the platform admin),
  ADJUSTMENT (a reason) or DAY_USAGE (the local date, SMS, segments, voice calls, the net charge);
  `amount_paisa` (CHECK its sign per kind) and `balance_after_paisa`. Same checklist; `jantrik_app`
  `SELECT, INSERT` with a policy holding its rows to DAY_USAGE; `jantrik_platform` `platform_read`
  and `platform_insert` held to TOP_UP and ADJUSTMENT; no UPDATE or DELETE for anyone; exit class
  `JANTRIK_ACCOUNTS`, the platform admin's id excluded.
- Existing tables: `sms_logs.charge_paisa` (set on insert, so no new UPDATE grant); `sms_status`
  gains `HELD_NO_BALANCE`; `tenant_subscriptions` gains `sms_billing` (INCLUDED, PREPAID) and the
  institute's own prices (NULL: the list's); `platform_settings` gains the list prices, with the
  app's read grant on them. Isolation test `packages/db/test/sms-wallet-rls.test.ts`.
- Voice: `voice_recordings` and `voice_consents` (Tier B; the checklist above, exit class
  `INSTITUTE`), `voice_call_logs` (Tier C; the shape of `sms_logs`, kept 13 months under X3);
  `stored_file_kind` gains `VOICE_AUDIO`.

**Decisions** (defaults; the owner confirms them with the draft):

- **P2-8a.1 Prepaid, beside the invoice.** Default: SMS is paid in advance from a balance, and the
  monthly invoice stays as it is (modules only). Each institute has a mode: INCLUDED (today: no
  balance, Jantrik pays, the ceiling limits) or PREPAID. Existing institutes stay INCLUDED until the
  platform switches them. Self-serve institutes become PREPAID when they activate; a trial stays
  INCLUDED at SS-8's 30 a day.
- **P2-8a.2 The ledger.** Default: paisa (CLAUDE.md rule 8), one balance for SMS and voice. Every
  charge and refund moves `sms_wallets.balance_paisa` under the institute's SMS advisory lock (the
  one `queue()` takes), so two sends cannot spend the same taka. The append-only entries explain
  the balance: top-ups and adjustments when they happen, and each day's use once (DAY_USAGE, written
  for the day before by the 00:05 run that already expires held SMS, for the institutes that were
  charged that day, kept in a Redis set like the held one). The same run checks that the last
  balance plus the new entries equals the balance; a difference logs an error, never a correcting
  entry. Not one entry per SMS: an SMS row goes after 13 months (X3), while a money entry is kept
  for the legal period.
- **P2-8a.3 Price and charge.** Default: the price per segment (and per voice call) is the list's
  or the institute's own, copied onto the SMS as `charge_paisa`. It is taken when the SMS is queued
  (a held one when it is released) and given back when it fails, is cancelled or expires.
  `cost_paisa` stays Jantrik's cost, as today. Login and admission codes are never charged (an
  applicant cannot wait for a recharge); they keep their own ceilings.
- **P2-8a.4 At zero.** Default: a single SMS the balance cannot pay is stored `HELD_NO_BALANCE`,
  shown on the dashboard banner with "Recharge", sent after a top-up by "Send held SMS" (relevance,
  cap and balance checked again) and expired at the day's end, like the cap's. Each sender treats
  the balance as it treats the cap: fee reminders are held, result SMS skipped, and a broadcast or
  the evening diary SMS that does not fit is refused whole (422 `NO_BALANCE` with what it needs
  and what is left). The balance never goes below zero.
- **P2-8a.5 The cap stays.** Default: the daily cap and the ceiling still guard against a runaway
  (a wrong broadcast cannot empty a month's balance in a day); the balance is a second check after
  the cap.
- **P2-8a.6 Low balance.** Default: the OWNER sets the level (default ৳200); below it, a dashboard
  notice to OWNER and ADMIN until a top-up. In the app only, no SMS.
- **P2-8a.7 Buying.** Default: the OWNER pays Jantrik by bKash or bank, with the institute's link
  name as the reference, and tells Jantrik; a platform admin checks the statement and records the
  top-up (method, reference, paid on), audited on both sides. Once self-serve 4d's bKash claims are
  built, the owner types the TrxID there instead. A balance never expires; money goes back only as a
  platform adjustment made by hand.
- **P2-8a.8 Voice: what is sent.** Default: a recording made by the institute (MP3 or WAV, at most
  60 s and 1 MB, stored through the files module as `VOICE_AUDIO`, never served publicly). No
  recording in the browser in the first build: that needs transcoding in the API's image, a deploy
  change. It is called only to guardians who consented (recorded by staff on the guardian's page,
  per phone number; opt-out by asking the institute, or by a key press if the provider supports it).
  First use: voice broadcasts (a notice to chosen guardians, with the SMS broadcast's recipient
  rules, a preview with the cost, all or nothing). Then one fixed recording each for absent and for
  fees due, sent instead of the SMS to consenting guardians. A fixed recording cannot name the
  child, so a guardian of two absent children hears it twice.
- **P2-8a.9 Voice: hours, retries, report.** Default: calls only 09:00–19:00 Dhaka (outside, they
  wait, like broadcasts in quiet hours); no answer or busy: two more tries, 30 minutes apart, inside
  those hours; a voice daily cap of its own (default 0, off until the owner sets it). Each call's
  state (queued, ringing, answered with its seconds, no answer, busy, failed) comes from the
  provider's report; a broadcast shows the counts. The calls are `voice-call` jobs on the existing
  `sms` queue (already in `DROPPED_QUEUES`), so no new queue.

**Open questions for the owner:**

- Prices: the list price per SMS segment (a Bangla SMS is one segment up to 70 characters, then one
  per 67) and per voice call, and whether a plan includes some free SMS each month.
- Voice, what to get from a provider: who (none is chosen); the price per call or per minute and
  its pulse, and whether an unanswered call is charged; the caller number guardians see; what BTRC
  requires (registering the number or the content, calling hours); the audio format and length;
  whether each recording needs the provider's approval; how call status is reported (a webhook or
  polling); a test account.

## Item 8b. Government reports: BANBEIS, EMIS, stipend

**Plan only (this PR is Tier A). The build is Tier B, size S–M per report, and starts only when the
owner hands over real samples.** No money, no auth, no platform. Nothing submits to a government
system: there is no official API to submit to. New fields are ordinary migrations with the RLS
checklist and an exit class.

**Already built** (workload item 4, docs/students.md): `/students/exports` ("সরকারি তালিকা",
OWNER/ADMIN, CORE) downloads three `.xlsx` drafts from `GET /roster-exports/:kind`:
`board-registration`, `stipend` (one class: names, gender, birth date, birth registration, parents,
the primary guardian's name and mobile, the year's attendance %, address) and `banbeis` (per class:
sections, boys, girls, other, each religion). The columns live in
`packages/shared/src/roster-exports.ts`; every file opens on a README sheet that says "draft:
verify against a real sample". This item turns those drafts into the real forms.

**Real samples needed.** For each report the owner collects: the blank form or upload template as
the institute gets it (Excel, CSV, PDF, or screenshots of the portal's entry screens); one filled
copy with personal data blacked out; the channel (a portal upload, typed into a portal, Excel by
email, paper to the upazila office); the deadline and cycle; which institute types file it; who
files it at the institute today; and any rule the institute checks first (stipend eligibility).
What public pages say is unverified until a sample confirms it:

- **BANBEIS Education Institution Annual Survey** (শিক্ষা প্রতিষ্ঠান বার্ষিক জরিপ). Believed: one
  questionnaire per institute kind, yearly, among them school (form 1), madrasah (form 2),
  technical and vocational (form 5) and English medium (form 9); the institute is known by its
  EIIN. Filed by general schools, Aliya madrasas, English-medium and technical institutes. To
  confirm with the sample: this year's form for each kind we serve, the date its counts are taken
  on, online or paper, the deadline.
- **BANBEIS IEIMS student data (the student unique ID).** Believed: entered per student on
  BANBEIS's server, the head signing in with the EIIN; birth registration number and date of birth
  first. To confirm: the entry screens or the paper form, any bulk upload template, which classes
  this year, whether Aliya madrasas use it too.
- **DSHE EMIS / IMS.** Believed: the directorate's institution, teacher and student data, and the
  institute's website address. Filed by secondary and higher secondary institutions (Aliya
  madrasas: possibly the madrasa directorate's own system). To confirm: which screens the institute
  fills itself, any Excel template, the cycle.
- **Secondary stipend** (the Prime Minister's Education Assistance Trust, HSP-MIS). Believed:
  classes 6–10 and equivalent; students apply online with the head's certificate; paid by mobile
  money (Nagad); the 2026 window ran around June. Filed by general schools and Aliya madrasas. To
  confirm: the institute's own HSP-MIS screens or template, the head's certificate, the eligibility
  rules, the next window.
- **Primary stipend** (DPE). Believed: pre-primary and primary; birth registration, a guardian's
  mobile and NID; paid by mobile money. Mostly government primary schools, probably not Jantrik's
  customers. To confirm: whether any customer files it (a school's primary section, a
  kindergarten).
- **Nothing to file, probably:** coaching centres; Qawmi and Hifz madrasas (not government; their
  boards' registration is the board-registration list, already built).

**What Jantrik already holds** (`schema.prisma`):

- **Institute:** names bn and en, EIIN (6 digits), address, phone, email, website, the head's name
  and title, year established (`institute_profiles`); its type; each year's classes, sections,
  groups and shifts.
- **Students:** names bn and en, date of birth, gender (male, female, other), religion (five), the
  17-digit birth registration number (unique per institute), parents' names bn and en, blood
  group, present and permanent address (free text), status with the day and reason of leaving
  (dropouts, transfers), each year's class, section, group and roll (repeaters: two years'
  enrolments in one class).
- **Guardians:** name, mobile, relation, occupation, address; the primary one. **Attendance** per
  day; **results** per published exam; **board registrations**.
- **Staff:** name and login phone (`staff_profiles`), roles; with PAYROLL, designation, joining day
  and pay account (`payroll_employees`).

**Likely gaps** (each a sensitive personal field; only the samples decide which are needed): a
student's disability (health data) and ethnic group; the stipend's mobile-money number and whose it
is; a parent's NID number; the address as division, district, upazila and union codes (needed, not
sensitive); for teachers, gender, date of birth, qualifications, training, subject, MPO index and
NID.

**The build once samples arrive:**

- **8b-1 (Tier B), read-only:** each report a new `roster-exports` kind made from its sample (its
  sheet, column order, headers and code lists); BANBEIS's count tables on screen as well; a "missing
  data" list per report (students without a birth registration number, say), each linking to the
  student. No table changes.
- **8b-2 (Tier B), new fields:** what the samples need, in `student_gov_details` and
  `staff_gov_details` (one row per person; composite keys to `students` and to `staff_profiles
(tenant_id, user_id)`), not as columns on `students`, so no grant of an existing table changes.
  RLS checklist: `tenant_id` NOT NULL, RLS enabled and forced, wrapped `tenant_isolation`,
  `UNIQUE (tenant_id, id)`, unique per person; grants `SELECT, INSERT`, UPDATE of the fields, no
  DELETE; exit class `INSTITUTE`; isolation test `packages/db/test/gov-details-rls.test.ts`; audit
  entities `student_gov_details`, `staff_gov_details` (NOT_YET_LISTED).
- **Out of scope:** submitting to a portal, filling one by script, keeping a portal password,
  paying stipends through Jantrik.

**Decisions** (defaults; refinements come with the samples):

- **P2-8b.1 Samples first.** Default: no report changes without its sample. A sample becomes a
  mapping in `packages/shared` with a unit test that rebuilds the sample's header row exactly.
- **P2-8b.2 A form per year.** Default: forms change yearly, so a kind carries its year
  (`banbeis-school-2026`); last year's stays downloadable for late filing, and the README sheet
  names the sample it follows.
- **P2-8b.3 Sensitive fields.** Default: in the separate tables above, read and written by OWNER
  and ADMIN only (never teachers; never guardians through the app); never in SMS, notices, report
  cards or anything the platform reads; masked in lists (an NID's or a wallet number's last 4
  digits); every change audited without the value.
- **P2-8b.4 Code lists from the sample.** Default: disability kinds, ethnic groups and address
  codes are the sample's own lists, stored as its codes; none is made up in advance.
- **P2-8b.5 Downloads audited.** Default: each download writes an audit entry (kind, year, class,
  row count; never the rows), the three existing lists included, since a stipend list carries
  birth registration numbers and phones.
- **P2-8b.6 Counts on the form's date.** Default: BANBEIS's counts are taken on the reference date
  the form names (the students on the register that day), not today.
- **P2-8b.7 Module and who.** Default: CORE, OWNER and ADMIN, as the existing lists.

**Open question for the owner:**

- Should Jantrik hold stipend mobile-money numbers and parents' NID numbers at all, or leave those
  columns blank in the sheet for the office to fill in by hand? Default: hold them only if a sample
  requires them, under P2-8b.3.

## Item 8c. Institute website builder

**Plan only (this PR is Tier A). The build is Tier B, then Tier C, size L.** Phase 1 of the build
(the editor and an in-app preview, nothing public), the later phases and P2-8c.13 to P2-8c.20:
[website-builder.md](website-builder.md).

- **Tier B, the editor:** OWNER/ADMIN write the site inside the app (pages, public notices,
  people, a gallery, settings), from templates kept as data, with a preview in the app. Tenant
  tables with the full RLS checklist and exit classes, and a new image kind. Nothing is public.
- **Tier C, going public:** an unauthenticated read of tenant data (a new NOLOGIN role and definer
  functions, as `jantrik_admission` and `jantrik_verify` have); the first file ever served without
  a login; the sites' hostnames and TLS (DNS, Caddy, new `.env` lines: deploy files); caching; a
  WEBSITE module key (the platform's switch); and docs/exit.md (a site goes offline when access
  ends).

**What is public today** (read on 20 Dec 2026): `/apply/<slug>` and its status page (online
admission: three definer functions owned by `jantrik_admission`, no institute context), `/v/<code>`
(document verification, `document_verify`), `/demo`, the login, `GET /health`, the payment
gateways' signals and the full export's download (by its token). No notice, result, teacher list
or page is public. The files module serves no file without a login (entity routes only,
`Cache-Control: private`) and holds only images. Public pages render in the browser (client
components); the app reaches the API on its own origin under `/api` (Caddy). Institute links are
slugs of 3–40 characters; the reserved names do not yet include the deploy's `device` host, `demo`
or `staging`. DSHE reportedly asked secondary institutions in
July 2025 to publish on their websites: profile, recognition, students by class and gender,
sections, the routine with teachers' names, syllabus, notices, MPO details, contacts, the
information and complaints officers, the head, teachers and staff, and the managing committee
(unverified; a copy of the circular confirms it).

**Screens** (Tier B; v3 kit, bn and en; sidebar "ওয়েবসাইট", OWNER/ADMIN, the admin group):
`/website` (off, draft changes, or published on a date at its address; publish, take offline);
`/website/pages` and `…/[id]` (home, about, admission, notices, teachers and staff, gallery,
contact, and up to 10 pages of the institute's own; each a list of blocks with bn and en side by
side); `/website/posts` (notices for the public, "copy from a notice"); `/website/people` (teachers,
staff, committee: name, designation, photo, order; "add from staff"); `/website/gallery` (albums);
`/website/settings` (template, theme, menu, contact, a map link, social links, the search
description); `/website/preview` (the draft at 390 px and on a desktop, as the public will see it).
Tier C: the public site at `https://<slug>.<domain>/` (`/`, `/about`, `/admission`,
`/notices[/<id>]`, `/people`, `/gallery`, `/contact`, `/p/<page>`, `?lang=en`, `sitemap.xml`,
`robots.txt`).

**API.** Tier B (`@RequireModule('CORE')`, OWNER/ADMIN; publishing OWNER): `GET|PUT
/website/settings`; `GET|POST|PATCH|DELETE /website/pages[/:id]`, the same for `posts`, `people` and
`gallery`; `PUT|DELETE /website/images[/:id]`; `GET /website/preview` (the draft as one snapshot);
`POST /website/publish {version}`, `POST /website/unpublish`, `GET /website/publications`. Tier C:
`GET /public/website/:slug` (the published snapshot) and `GET /public/website/:slug/images/:id`,
rate-limited like `/public/verify`.

**Tables** (Tier B, one migration). Each: `tenant_id` NOT NULL, RLS enabled and forced, wrapped
`tenant_isolation`, `UNIQUE (tenant_id, id)`, indexes leading with `tenant_id`, composite keys, exit
class `INSTITUTE`, audit entities (NOT_YET_LISTED), isolation test
`packages/db/test/website-rls.test.ts`, listed in `schema-safety.test.ts`:

- `website_settings`: one row per institute: template, theme, menu, contact overrides, the search
  description, `published_version`, `published_at`, `offline_at`. Grants `SELECT, INSERT`, UPDATE
  of those.
- `website_pages`: kind (a fixed page or OWN), path (ASCII, unique), titles, `blocks` (jsonb,
  checked by a zod schema: heading, text, image, list, link, contact, posts, people, gallery),
  order, in the menu. Grants `SELECT, INSERT, DELETE` (own pages only, in the service), UPDATE of
  the editable columns.
- `website_posts` (title and body bn and en, the day, pinned, the notice it was copied from: a
  composite key), `website_people` (group TEACHER, STAFF or COMMITTEE; names, designation, photo,
  order, an optional staff link), `website_gallery_items` (album, image, caption, order). Grants
  `SELECT, INSERT, DELETE`, UPDATE of the editable columns.
- `website_publications`: append-only: version, the snapshot (jsonb: every page, post, person and
  picture id, and the profile's name, address, phone and logo as they were at publish), who and
  when. Grants `SELECT, INSERT` only.
- `stored_file_kind` gains `WEBSITE_IMAGE` (JPEG or WebP, 1600 px, 250 KB); the files CHECKs are
  re-made, as item 2a did.
- Tier C adds the role `jantrik_website` (NOLOGIN) with `website_public(slug)` and
  `website_public_image(slug, id)`: they read only the latest publication of an ACTIVE or TRIAL
  institute and the `WEBSITE_IMAGE` files it names (policies `TO jantrik_website`, column grants,
  pinned in `schema-safety.test.ts`).

**Decisions** (defaults; the owner confirms them with the draft):

- **P2-8c.1 Address.** Default: `<slug>.<Jantrik's domain>` first. Refined: the reserved names gain
  the deploy's hosts (`device`, `demo`, `staging`), checked against existing slugs first. One
  wildcard certificate by DNS challenge (the DNS provider's token is an `.env` line; Caddy needs
  that DNS module: a deploy change). Custom domains later: a `website_domains` row proved by a TXT
  record, then Caddy's on-demand TLS asking the API whether a name is a proved domain.
- **P2-8c.2 Published on purpose.** Default: nothing is public until the OWNER presses Publish.
  Publishing copies the draft into a new publication, and the public reads only that; later edits
  stay a draft until the next publish; "take offline" hides the site at once. Past publications are
  kept (restoring one comes later). Audited.
- **P2-8c.3 No personal data by default.** Default: a student's personal data appears only where
  the institute writes it into a page on purpose. No student list, result or photo is pulled from
  the app; teachers and staff appear only as added to `website_people` (photo optional, never their
  phones: the office's number only). "Students by class and gender" is an opt-in block of counts,
  made at publish. The editor reminds that children's photos need their guardians' consent.
  Results by roll: not in the first build (asked below).
- **P2-8c.4 Content is data, not HTML.** Default: blocks of plain text with line breaks, pictures
  and links (clickable only to http and https); no HTML, scripts, embeds or custom CSS, so a site
  never carries script and needs no sanitiser. A map is a link.
- **P2-8c.5 Templates as data.** Default: two or three layouts in `packages/shared` (the pages and
  blocks to start with, texts in bn and en), chosen by the owner, never by institute type; the
  general school's follows the DSHE list once confirmed. Words like class or batch come from
  `tenant_labels`; colours from the institute's v3 theme.
- **P2-8c.6 Language.** Default: bn first, en as a switch (`?lang=en`, `hreflang` alternates); an
  English text left empty shows the Bangla one, marked `lang="bn"`.
- **P2-8c.7 Fast and found.** Default: the web app renders each page on the server from the
  snapshot (the site chosen by host in `proxy.ts`), cached until the next publish (revalidated on
  publish; `Cache-Control: public`); almost no JavaScript (a menu toggle); WebP images with sizes;
  light-first (follows the visitor's system, light by default, never forced dark). Each page has a
  title, a description and the logo as its preview image; `sitemap.xml`, `robots.txt` and
  canonical links. Budget: ≤ 3 s to interactive on a 390 px phone, 4× CPU, slow 4G, measured with
  `apps/web/perf/measure.mjs`. Rendering on the server needs the API's internal address, an `.env`
  line (Tier C). No CDN at first.
- **P2-8c.8 Admission.** Default: the admission page is the institute's text and a button to
  `/apply/<slug>`, which already says whether applications are open.
- **P2-8c.9 Who.** Default: OWNER and ADMIN edit; only the OWNER publishes and takes the site
  offline.
- **P2-8c.10 Off with the institute.** Default: served only while the institute is ACTIVE or
  TRIAL; suspended or read-only, a plain "not available" page; deleted, 404. The website tables are
  in the export (`INSTITUTE`).
- **P2-8c.11 Module.** Default: the editor under CORE (Tier B); a WEBSITE module key, with its
  price, comes with the public part (Tier C), so a site goes live only where the platform switches
  it on.
- **P2-8c.12 Pictures.** Default: `WEBSITE_IMAGE` through the files module, counted in the
  institute's total, at most 300 per site; public only through `website_public_image`, and only
  while the latest publication names it.

**Open questions for the owner:**

- Sites on Jantrik's own domain (the default), or on a separate one (as github.io beside
  github.com), which keeps institutes' pages away from the app's address, cookies and reputation?
- Results by roll on the public site, as the boards publish them (roll and GPA, no name)? Default:
  no; results stay in the guardian app.

## Item 9. Card-punch kiosk (USB RFID reader)

**Plan only (this PR is Tier A). The build: 9a Tier C (small; a draft, the owner merges it
first), 9b Tier B in two parts (9b-1 the cards now, 9b-2 the kiosk once 9a is on main), 9c Tier C
(a draft after 9b-2; the owner asked for it on 20 Dec).** An institute without a ZKTeco device
records arrivals and departures with RFID cards: a cheap USB reader on an office PC or a 10"
tablet, and a full-screen Jantrik page. A tap shows the person's name, photo and class or role,
and is stored as a punch that goes through the same processing as a device's: the arrival and
LATE, the register at the cutoff, the entry, exit and absent SMS, staff in and out times, the live
feed and review. Module `ATTENDANCE`. The reader facts and what to buy:
[devices-supported.md → The USB reader for the card kiosk](../devices-supported.md#the-usb-reader-for-the-card-kiosk).

```
USB reader ──types "2785713557" + Enter──▶ kiosk page (full screen, focus kept, reader-speed check)
                                              │ POST /attendance/kiosk/:deviceId/taps
                                              ▼
API, the operator's session ── normalise → person_cards (active) → device_people (device ID)
   │  the same person and direction within N minutes? → REPEAT, nothing stored
   │  kiosk_store_punches(device, now, rows)          (definer function, 9a)
   ▼
device_punches (verify 4 = card)  +  the existing job "process-punches" {tenantId}
   └─ the same rules as a ZKTeco punch (devices.md → Processing punches)
```

**What is there today** (read on 21 Dec 2026): every attendance rule reads `device_punches` by
device ID: `PunchProcessingService` (outcomes, entry and exit SMS), `DeviceAttendanceService` (a
student's and a staff member's day, under the punch lock), `DeviceArrivalsService` (arrivals,
`devicesSeenRecently`, the people `closeDecision` counts) and the feed and review screens.
`jantrik_app` has no INSERT on `device_punches`: the receiver writes through the `ingest_*`
functions, the log import through `import_store_punches` (owned by `jantrik_ingest`, EXECUTE to
`jantrik_app` only, the institute and user from the signed context). An imported punch never sends
SMS (`importId` set) and each call writes a batch row, so the import function cannot carry live
taps. `attendance_devices.serial_no` NULL means a file-import device; `device_brand` has only
ZKTECO. No card number reaches Jantrik from a ZKTeco device (commands carry the ID and the name;
other uploads are drained and dropped).

**9a (Tier C, small): the way in.** One migration and its tests:

- `attendance_devices.kind` (new enum `device_kind`: TERMINAL, KIOSK; NOT NULL, default TERMINAL;
  CHECK `kind <> 'KIOSK' OR serial_no IS NULL`), set at INSERT only (no UPDATE grant).
- `kiosk_store_punches(p_device_id uuid, p_now timestamptz, p_rows jsonb)`, returning per row
  `(u, t, stored, flags)`: SECURITY DEFINER, owned by `jantrik_ingest`, `search_path` pinned,
  EXECUTE to `jantrik_app` only. The institute and user come from the signed context (else 42501);
  the device must be an active KIOSK device of that institute, locked `FOR NO KEY UPDATE` as the
  receiver locks one (another institute's is "not found"); `p_now` at most a minute ahead of the
  database's clock. At most 50 rows `[{u, t, d}]`: `u` a device ID held in `device_people` (else
  the whole call is refused), `t` the wall-clock time in the institute's zone (seconds) from
  `p_now` − 12 hours to `p_now` + 1 minute, `d` IN or OUT. The function sets `verify_type` 4
  (card), `state` 0 or 1, `received_at` = `p_now`, `punched_at` and `local_date` from the zone,
  `OUTSIDE_HOURS` from the settings' device hours and the per-minute cap (`BURST` held, dropped
  over 5×) as `ingest_store_punches` does, and the device's `last_punch_at` and `last_seen_at`;
  `ON CONFLICT` on the dedupe key does nothing.
- `kiosk_seen(p_device_id uuid, p_now timestamptz)`: the page's heartbeat; sets `last_seen_at` of
  an active KIOSK device of the context's institute.
- `import_store_punches` refuses a KIOSK device.
- Tests `packages/db/test/kiosk-punches.test.ts`; `schema-safety.test.ts` pins the functions'
  owner, grants and `search_path`.

**9b (Tier B): the rest, in two parts.** **9b-1, now (needs nothing from 9a):** the cards
(`person_cards`, the normalising, assigning on the student's and staff member's pages by typing or
by tapping into the field, the CSV import) and the settings columns. **9b-2, after 9a is on main:**
the kiosk page, its API (taps, heartbeat, config, the tapped person's panel), "tap to assign" on
the kiosk, the cutoff change, demo data and the rest of the tests below. **9c (Tier C, a draft
after 9b-2; the owner asked for it on 20 Dec):** a kiosk login without a person (P2-9.12).

**Screens** (v3 kit, bn and en): the new-device form gains "How it connects: Card kiosk (USB
reader on a PC or tablet)" (name, gate, direction; no serial number); `/attendance/kiosk` (pick an
active kiosk); `/attendance/kiosk/[deviceId]` (the kiosk: full screen, no sidebar or header, as
`AppFrame` skips the shell for this route); `/attendance/kiosk/[deviceId]/assign` (tap to assign,
with the **Test reader** box); a **Cards** panel on the student and staff pages;
`/attendance/cards` (find a card number, list, CSV import and export); the attendance settings
gain the kiosk's three fields.

**API** (all `@RequireModule('ATTENDANCE')`). OWNER, ADMIN, STAFF: `GET /attendance/kiosks`,
`GET /attendance/kiosk/:deviceId/config` (name, direction, the settings, the server's time, the
labels), `POST …/taps` (`{taps: [{id, cardNo, at?}]}`, at most 50), `POST …/seen`,
`GET …/photo/:ticket`. OWNER/ADMIN: `GET /attendance/cards` (search, filters, paged),
`GET /attendance/cards/person` (`?studentId` or `?staffUserId`), `POST /attendance/cards`,
`POST /attendance/cards/:id/end`, `GET /attendance/cards/assign-list` (a section in roll order,
or the staff, with their cards), `GET /attendance/cards.csv`,
`POST /attendance/cards/import/preview`, `POST …/import/apply`.

**Tables** (9b, one migration):

- `person_cards`: `id`, `tenant_id` NOT NULL; exactly one of `student_id` (composite to
  `students (tenant_id, id)`) and `staff_user_id` (composite to
  `staff_profiles (tenant_id, user_id)`; CHECK); `card_no` (the normalised number, CHECK
  `^[1-9][0-9]{2,19}$`); `note` (≤ 200); `created_by_id`, `created_at`, `updated_at`; the ending
  columns `ended_at`, `ended_by_id`, `end_reason` (new enum `card_end_reason`: LOST, REPLACED,
  RETURNED, MISTAKE, OTHER; all or none, CHECK). RLS enabled and forced, wrapped
  `tenant_isolation`, `UNIQUE (tenant_id, id)`, partial unique
  `person_cards_active_no (tenant_id, card_no) WHERE ended_at IS NULL` (one holder per number per
  institute; another institute may use the same number), indexes leading with `tenant_id`
  (`(tenant_id, student_id)`, `(tenant_id, staff_user_id)`). Grants `SELECT, INSERT`, UPDATE of
  the ending columns and `updated_at` only; no DELETE (who held a card on a day stays answerable).
  Exit class `INSTITUTE` (as `device_people`). Isolation test
  `packages/db/test/person-cards-rls.test.ts`, listed in `schema-safety.test.ts`. Audit entities
  `person_card` and `person_cards_batch` (a CSV apply; NOT_YET_LISTED).
- `attendance_settings` gains `kiosk_repeat_minutes` (SMALLINT NOT NULL DEFAULT 5, CHECK 1–60),
  `kiosk_out_from` (TIME NOT NULL DEFAULT '12:00') and `kiosk_card_format` (new enum
  `kiosk_card_format`: DECIMAL, HEX; default DECIMAL): plain columns under the table's existing
  grants, as `20261215090000_attention_attendance_percent` added one.

**Decisions** (defaults; the owner confirms them with 9a):

- **P2-9.1 Recording path: a kiosk is a device.** Default: each kiosk is an `attendance_devices`
  row of kind KIOSK; a tap is a row in `device_punches` stored by `kiosk_store_punches` (9a), then
  the existing `process-punches` job (no new queue). Why: the arrival, LATE, the cutoff and its
  hold-backs, the entry, exit and absent SMS, staff days, the feed, review, retention and the export
  all read `device_punches` by device ID; a direct call into the attendance services would need a
  second copy of each rule and would leave taps out of the feed and review. Why a new function:
  `jantrik_app` cannot insert punches, and the import function marks punches imported (no SMS, a
  batch per call). The cost: 9a is Tier C, although the rest is B (asked below).
- **P2-9.2 Cards belong to people.** Default: `person_cards` (above). A person holds up to 3 active
  cards (409 `CARD_LIMIT`: a spare, or a replacement before the old one is found); a card number
  has one active holder per institute (409 `CARD_TAKEN`, naming the holder). Ending a card keeps
  its row. Assigning a card to someone with no device ID gives them the default ID through the
  device-people service and its lock (devices.md → Device IDs); a collision is 409
  `DEVICE_ID_NEEDED` with "set an ID". Who can hold a card: as a device ID (any existing student;
  staff with an active staff role and a profile). Card numbers are shown to OWNER/ADMIN only.
- **P2-9.3 Normalising a number.** Default: `normalizeCardNo(raw, format)` in `packages/shared`,
  used by the page, the API and the CSV: trim; Bangla digits to ASCII; drop spaces, `-` and `:`;
  DECIMAL: digits only; HEX: `0-9`, `a-f` up to 17 (P2-9.16), turned into decimal (BigInt);
  leading zeros dropped (some readers pad to 10 digits, others do not); then 3 to 20 digits.
  Anything else is refused (`CARD_FORMAT`), for example the Wiegand-26 print form `078,22016`
  (facility, card). `kiosk_card_format` applies to every kiosk of the institute: DECIMAL, or HEX
  for a reader set to hex.
- **P2-9.4 Which number is stored.** Default: the number the kiosk's own reader types, normalised.
  There is no standard way to turn a card into a number (sources in devices-supported.md), so a
  ZKTeco device, a USB reader and the print on the card may disagree, and so may readers of
  different makes (byte order, 8 hex digits or 10 decimal ones, part of an EM card's 40 bits or all
  of them). Hence: assign by tapping (P2-9.5); import a CSV of printed numbers only after the
  **Test reader** box (tap a card, see the number read beside what is printed) shows they agree;
  one reader model per institute is advised. EM 125 kHz and Mifare 13.56 MHz cards each need a
  reader of their type (or a dual-frequency one). Jantrik never receives a ZKTeco device's card
  numbers, so nothing has to match between a device and a kiosk.
- **P2-9.5 Assigning.** Default: three ways, OWNER/ADMIN only, audited. (1) The **Cards** panel on
  a student's or staff member's page: type the number, or tap the card on a reader plugged into
  that computer; end a card with a reason. (2) **CSV** (`student_code` or `staff_phone`, and
  `card_no`), like the device ID CSV: a preview with an error per row, then apply under the
  device-people lock; at most 5000 rows and 1 MB; the export lists everyone with their active
  cards (UTF-8 with a BOM, ASCII digits). (3) **Tap to assign** on the kiosk: pick a section (roll
  order) or the staff list; the page says "tap Rahim's card (roll 3)", a tap assigns and moves on;
  skip, and undo the last (ends it as MISTAKE). A card already held shows its holder and is never
  moved silently: end it there first.
- **P2-9.6 The page.** Default: a **Start** button (full screen and sound need a user gesture),
  then full screen with no navigation, the screen kept on (a wake lock), and the focus kept on a
  hidden input (refocused on blur and every second). **Readers only:** a number counts when all
  its characters arrive within 500 ms of the first and end with Enter (a keyboard-type reader types
  the whole number at once); slower typing is dropped silently, so nobody types a friend's number;
  the 500 ms is checked on the first real reader. Each tap shows a large panel: the photo (a student's, when
  there is one; initials otherwise), the name, the class and section in the institute's words
  (`tenant_labels`) and the roll, or the staff role; IN or OUT with the time, or "already recorded
  at 07:52", "card not assigned (…3557)", "not active: see the office"; colour, icon and words
  together (never colour alone). A Web Audio tone per outcome, made in code (no sound files):
  rising for IN, falling for OUT, one short note for a repeat, a low double note for unknown or
  refused, three quick notes for "saved, will send". The last 3 taps stay listed for 10 seconds,
  then clear. bn and en (a switch on the page). Laid out for 1366 × 768 and a 10" tablet (1280 ×
  800 and 800 × 1280). Leaving: hold a corner for 3 seconds, then confirm.
- **P2-9.7 Repeat taps.** Default: a tap within `kiosk_repeat_minutes` (default 5, 1–60) of the
  same person's last counted punch in the same direction, on any device of the institute, is
  REPEAT: shown, not stored. Then the function's dedupe (the same second) and the per-minute cap
  apply as for a device. Two racing reads store at most one row per second, and processing takes
  the first IN anyway (`firstCountingIn`).
- **P2-9.8 In or out.** Default: an IN kiosk records IN, an OUT kiosk OUT; a BOTH kiosk records IN
  before `kiosk_out_from` (default 12:00) and OUT from then on, as a device's automatic state by
  time does. No LATE label on the kiosk (the register and the today page show it).
- **P2-9.9 Offline.** Default: queue, as a teacher's register draft does
  ([attendance.md → Drafts on the phone](../attendance.md#drafts-on-the-phone-never-lose-a-teachers-work)).
  A tap that cannot be sent is kept in `localStorage` (`jantrik.kiosk:<user>:<tenant>:<device>`:
  the normalised number, the tap's time and the page's own id; never names or photos), shown as
  "saved, will send" with the last 4 digits and its own tone, and sent in order with backoff, on
  `online` and when the tab is visible. Its time is a monotonic clock corrected by the server
  time of the last answer (a step of the PC's clock cannot move it). The server takes `at` only in the past and up to 12 hours (older taps
  are dropped and counted on the page; at most 500 kept). A tap sent more than 10 minutes late gets
  no entry or exit SMS (the real-time rule, `sendsSms`) but still makes an arrival, and turns a
  device-written ABSENT into LATE (devices.md → Students: registers from punches). The page calls
  `…/seen` every 60 seconds, so while no kiosk or device calls in, the cutoff holds the registers
  back (`DEVICE_OFFLINE`). Refusing taps while offline was rejected: a gate cannot stop for the
  network. Known limit: with a ZKTeco device online and the kiosk offline at the cutoff, the
  register closes without the kiosk's taps and absent SMS go; the late taps then make those
  students LATE (an absent SMS already sent cannot be taken back).
- **P2-9.10 Who runs it (Tier B).** Default: a normal session of OWNER, ADMIN or STAFF; a
  dedicated STAFF account for each kiosk is advised (it sees little if someone leaves the page).
  The lock is on the screen only and is not a security boundary: the browser holds that session.
  Tap to assign is OWNER/ADMIN; TEACHER, ACCOUNTANT and GUARDIAN get 403. Sessions slide 30 days
  (auth.md → Session), so a kiosk used daily stays signed in. The setup notes describe a
  browser's own kiosk mode (Chrome's `--kiosk`, Android's screen pinning).
- **P2-9.11 A tap's answer.** Default: per tap `{id, outcome, at, person?}`, the outcome one of
  IN, OUT, REPEAT, UNKNOWN_CARD, NOT_ACTIVE (a student not ACTIVE or deleted, staff without an
  active role: nothing stored) and REFUSED (`CARD_FORMAT`, no device ID). `person` holds only what
  the panel shows (name, class, section and roll or the role, a photo ticket). The photo comes
  through `GET …/photo/:ticket` (a Redis ticket for that one person, 120 seconds, bound to the user
  and the institute), since STAFF cannot read `GET /students/:id/photo`.
- **P2-9.12 A kiosk login without a person (9c, Tier C, a draft after 9b-2: the owner asked for
  it on 20 Dec).** Default spec:
  `kiosk_credentials` (a tenant table: the kiosk device, composite; `token_hash` (SHA-256); a
  name; who made it; `last_used_at`, `last_ip`; `revoked_at`, `revoked_by_id`; exit class
  `WORKING`, the hash never exported). OWNER/ADMIN make a pairing code on the kiosk's device page
  (8 digits, 10 minutes, one use, 5 tries; kept in Redis as an HMAC) and type it at `/kiosk/pair`
  on the tablet, which gets a 256-bit token in an HttpOnly, Secure, SameSite=Strict, host-only
  cookie `jantrik_kiosk` with `Path=/api/kiosk`. The token reaches only the kiosk's own routes
  (config, taps, seen, photo) through its own guard; the context carries the institute and the
  credential and no user, so `kiosk_store_punches` is amended for it. It reads nothing but the
  config and the tapped person's panel. Limits: 60 taps a minute and 600 an hour; 30 unknown cards
  in 10 minutes lock it for 10 minutes and tell OWNER/ADMIN. Revoked at once from the device page
  (a Redis list, as sessions are); deactivating the kiosk device revokes its credentials. A stolen
  tablet can post taps for the cards its holder has and see those people's panels, nothing more,
  until revoked. (The owner's answers of 23 Dec, P2-9.18: the code is 12 characters, not 8
  digits; a login unused for 30 days stops working, enforced in the database too; revoking warns
  that the tablet's waiting taps may be lost and need entering by hand.)
- **P2-9.13 Limits and audit.** Default: `POST …/taps` 120 requests a minute per kiosk; 30 unknown
  cards in 10 minutes pause the kiosk for 2 minutes (429 `KIOSK_SLOW_DOWN`), so names cannot be
  fished out by guessing numbers; the per-user limit stays. Audited: cards (`person_card`,
  `person_cards_batch`), creating and changing a kiosk (`attendance_device`) and the settings.
  Taps are punches, not audit entries.
- **P2-9.14 The cutoff, alerts and screens with kiosks.** Default: `NOT_ON_DEVICE` also counts a
  student as able to punch when they have an active card and a device ID and an active kiosk
  exists (besides an add confirmed on an active device). `devicesSeenRecently` needs no change (a
  kiosk's heartbeat sets `last_seen_at`). A kiosk has no commands, sync state, clock samples or
  OFFLINE alert (it is closed after the gate hours; asked below). Code that reads "no serial
  number" as "file import" (the setup guide, the people screen's sync column, the import's device
  list, `activeDeviceIds`) reads `kind` instead.
- **P2-9.15 Demo, tests and budget.** Default: the demo gets a BOTH kiosk "Office card kiosk" and
  cards for ten Shapla students and two staff. Tests: shared unit (`normalizeCardNo`, the reader
  timing, direction by time, repeat); db (9a's function: no context, another institute, a
  non-kiosk device, the window, an unknown ID, dedupe, the cap, `last_seen_at`, the import refusing
  a kiosk; `person-cards-rls.test.ts`); API e2e `kiosk.e2e-spec.ts` (a tap to IN, processing to an
  arrival and an entry SMS in the fake provider, repeat, unknown, inactive, another institute's
  card, a queued tap 15 minutes late without SMS, roles, limits, cards and the CSV); Playwright
  `kiosk.spec.ts` (sign in once; a simulated reader: `keyboard.type` with a 10 ms delay, then
  Enter; slow typing ignored; offline and back with `context.setOffline`; tap to assign). Budget:
  no new dependency; the kiosk route's own JavaScript at most 30 KB gzipped; ≤ 3 s to interactive
  at 390 px, 4× CPU, slow 4G (`apps/web/perf/measure.mjs`); light first.
- **P2-9.16 Building 9b-1 (details the defaults above leave open).** Default:
  - One number rule everywhere: the panel, the API, the CSV, the search and the **Test reader**
    box all normalise with the institute's `kiosk_card_format`, so the box shows exactly what a
    CSV of printed numbers would store beside what the reader gives.
  - There is no staff member page, so the staff member's **Cards** panel opens from their card
    on the staff list (OWNER/ADMIN, module ATTENDANCE); the student's is a card on their page.
  - The settings PUT stays a whole object without a version (as today); the three kiosk fields
    are optional there (left out = unchanged, as the attention percent), so older clients save.
  - `GET /attendance/cards`: 50 a page, newest first; `q` finds a card number (its digits), a
    name or a student code; filters `status` (ACTIVE, ENDED, ALL) and `kind` (STUDENT, STAFF).
  - The CSV export lists the device-ID roster (this year's active students, then active staff) and
    other students (not deleted) holding an active card: a row per active card, or one row with an
    empty card number for someone without a card, so the file can be filled in and uploaded. The
    card column is named by the format, `card_no` (DECIMAL) or `card_no_hex` (HEX: upper-case hex),
    so a file just downloaded uploads unchanged, and a file of the other format (downloaded before
    the format changed) is refused whole with 422 `CARD_FORMAT_MISMATCH` rather than read as new,
    wrong numbers; deleted students' and former staff's cards are left out (they can hold none). An
    upload row adds a card (it never ends one); an empty card number or a card the person already
    holds (on any number of rows) is UNCHANGED; errors per row: `NO_PERSON_KEY`, `BOTH_KEYS`,
    `UNKNOWN_STUDENT`, `UNKNOWN_STAFF`, `CARD_FORMAT`, `DUPLICATE_CARD` (a new number on two rows),
    `CARD_TAKEN`, `NOT_IN_ROSTER`, `DEVICE_ID_NEEDED`, `CARD_LIMIT` (rows past a person's third
    active card).
  - HEX reads up to 17 significant hex digits (after leading zeros), not 16: every stored number
    of up to 20 decimal digits (up to 99999999999999999999, `56BC75E2D630FFFFF`) must read back
    from a downloaded file.
  - A student can hold a card when not deleted and with a device ID or on this year's roster;
    otherwise 409 `NOT_IN_ROSTER` ("enrol them first"), which the panel shows.
  - Changing `kiosk_card_format` keeps the stored numbers right only when the readers' own mode
    changes with it; the settings hint says so and points to **Test reader**.
  - Default device IDs given while assigning cards are audited as one `device_people_batch`
    (source `DEFAULTS`), as the "assign default IDs" button does, and sent to the active devices.
  - An ended card is 409 `CARD_ENDED`; a stale `updatedAt` is 409 `STALE`.

**Building 9b-2 (22 Dec).** 9a is on main as built: `kiosk_store_punches` checks a tap's `u`
only for its shape, not against `device_people` (no new grant); the API sends only the device ID
of the card's holder, found through `person_cards` and `device_people`. 9b-2 is two Tier B PRs.
**9b-2a, the API side:** a device of kind KIOSK (the new-device form's "Card kiosk"; every place
that read "no serial number" as "file import" reads `kind`), the kiosk API (kiosks, config, taps,
seen, photo, with the limits of P2-9.13), the cutoff change of P2-9.14, the API tests and
devices.md → Card kiosk. **9b-2b, the pages:** the kiosk page, the `/attendance/kiosk` picker,
tap to assign, Playwright `kiosk.spec.ts` and the demo kiosk. 9c (Tier C) follows.

- **P2-9.17 Building 9b-2b (details the defaults above leave open).** Default:
  - **Where it is:** a sidebar entry **Card kiosk** (`/attendance/kiosk`, module ATTENDANCE;
    OWNER, ADMIN and STAFF, since STAFF has no attendance pages), and on the devices page a
    kiosk's menu offers "Open the kiosk" and "Tap to assign". Only the kiosk itself drops the
    shell; the picker and tap to assign keep it.
  - **The reader check** counts the Enter too: a number is read when every character and the
    Enter come within 500 ms of the first; a gap of more than 500 ms starts a new number. A read
    that is not a card number in the institute's format is shown at once as refused, never sent.
  - **Write first, then send:** every read goes into the queue in `localStorage` before it is
    sent, so a closed tab loses nothing. With nothing queued before it but taps in flight and
    the browser online, a tap is sent at once (or right after the request in flight) and its
    answer fills the panel while it is the tap shown; an earlier tap's answer only updates its
    row. Anything that waits is shown as "saved, will send" and sent later. Every tap carries
    `at`, its read time by the corrected clock in whole seconds, the same on every retry, so a
    retry after a lost answer is the same punch (REPEAT, nothing stored twice). Answers to taps
    sent from the queue later only update the counts on the page, not the panel. The page normalises a
    read once and queues that decimal; it sends it with `format: 'DECIMAL'` (a tap's optional
    format, else the institute's), so a HEX institute never reads the decimal again as hex.
  - **The queue's limits:** a tap older than 12 hours by the corrected clock, or refused
    `TOO_OLD`, `FUTURE` or `DROPPED`, is dropped and counted; past 500 queued taps a new tap is not kept ("queue full",
    counted), so the oldest, the morning's arrivals, are the ones sent. A chunk refused with 400
    is dropped and counted, so one bad entry cannot hold the queue for ever.
  - **Language:** the bn/en switch is the usual one (saved for the operator); it is disabled
    while offline, as switching reloads the page's texts from the server.
  - **Tap to assign:** `GET /attendance/cards/assign-list?sectionId=` (this year's active
    students of the section in roll order) or `?staff=true` (active staff, as the people page
    lists them), each with their device ID and active cards, plus this year's sections for the
    picker; OWNER/ADMIN, module ATTENDANCE. The page starts at the first person without an active
    card and, after each card, moves to the next one without; anyone can be chosen from the list.

**Building 9c (22 Dec).** One Tier C draft (the owner merges it): a kiosk login without a person
(P2-9.12), on top of 9b-2. **The Tier C areas it touches, and no others:** (1) the new table
`kiosk_credentials` and its migrations, with its guard trigger `kiosk_credentials_guard`; (2) the
two 9a functions, `kiosk_store_punches` and `kiosk_seen`, redefined; (3) a request context with
the institute and no person, for a kiosk login's requests. After the security review of the draft
(#185) that context is its own signed **kind**: the signed value becomes
`v2:<kind>:<institute>:<person>:<kiosk login>:…` (person, job or kiosk; v1 refused),
`app_verified_context()` returns the kind and the login, two accessors join
(`app_current_kiosk_credential_id()`, `app_current_is_job()`), and the eight functions that let
"no person" pass as a job now require the job kind, word for word otherwise:
`app_student_import_creator`, `app_sms_broadcast_scheduler`, `app_sms_broadcast_target_scheduler`,
`app_payment_signal_review_decider`, `payment_intents_resolution_guard`, `payroll_own_pay_check`,
`payroll_runs_guard` and `payroll_settings_guard`; (4) the kiosk guard and its routes under
`/kiosk`, with `/kiosk` joining the Fetch Metadata and JSON-only rules of `/auth`; (5) the cookie
`jantrik_kiosk`. The pages, the devices screen's dialog, the alert, the tests and the docs ride
with it.

- **P2-9.18 Building 9c (details P2-9.12 leaves open).** Default:
  - **The cookie names the institute:** `jantrik_kiosk=<institute id>.<token>` (32 random bytes,
    base64url). The guard looks the token's SHA-256 up through RLS in that institute's signed
    context, so no new definer function reads a token before any context exists (each is a hole
    in RLS, database.md). The institute's id is no secret (every access token carries it).
    `jantrik_app` may therefore read `token_hash`, a hash of 256 random bits that opens nothing.
  - **The database's own check:** a login's request runs in a signed context of the kiosk kind
    (the institute and the login, no person). `kiosk_store_punches` and `kiosk_seen` keep 9a's
    arguments and take the login from that context (the first draft's `p_credential_id` and the
    old overloads dropped): with a person, as 9b-2; in a kiosk context, the login must be an
    active one of that kiosk in the context's institute; else (a job's context included) 42501
    `KIOSK_NO_CONTEXT`. `jantrik_ingest` (their owner) may read six columns of the new table
    (never the hash).
    The guard first finds the login by its token in a job context (one fixed query, read-only),
    then runs the request in the login's own context, which reads the row again by id and token,
    and, after the handler, reads the login again on every request and writes its use when due
    (review round 2: the kiosk's row is always locked before the login's, so a revoke racing a
    tablet's request cannot deadlock; a login revoked meanwhile fails the request, 401, and
    nothing of it is kept).
  - **The table's guard trigger:** a login is made only in a person's context, by an active OWNER
    or ADMIN, naming them as its maker, unused and unrevoked; once revoked it stays revoked;
    `revoked_by_id` is the signed person (an active OWNER or ADMIN, review round 2), or none in a
    job's context or the login's own (a tablet paired again); `last_used_at` and `last_ip` are
    written only by the login itself or a job.
  - **Pairing:** `POST /attendance/devices/:id/kiosk-pairing` (OWNER/ADMIN, a name for the tablet)
    answers a code, its expiry and the pairing's id; a new code replaces the kiosk's last one.
    **The code is 12 characters of Crockford base32** (about 60 bits; upper case, no I, L, O or
    U; shown and typed as three groups of four, in any case, hyphens and spaces ignored, I and L
    read as 1 and O as 0), a deviation from P2-9.12's "8 digits" (review of 9c, round 3): 8 digits
    need either a cap on wrong codes for everyone, which locks every institute out, or ending
    codes after wrong tries, which anyone can aim at one institute; 60 bits need neither. Redis
    keeps only HMAC-SHA256(OTP_PEPPER, `kiosk-pair:<code>`), as the admission form keeps its codes
    (no new `.env` line), for 10 minutes. Making a code is audited (`kiosk_pairing`: who, which
    kiosk, never the code). `POST /kiosk/pair {code}` takes it once; the login is
    made in the institute's context signed as the admin who made the code, checking again their
    role, the institute, the module and the kiosk; audited (`kiosk_credential`). A tablet paired
    again with an older login's cookie gives that login up (revoked, by no one). Once the login is
    committed, a Redis error marking the code used is logged, not fatal: the tablet still gets its
    cookie (the code cannot be used twice: it was taken at the start). The devices
    screen asks `GET …/kiosk-pairing/:pairingId` (kept a day) whether the code is pending, used
    (when, and by which login), expired unused, or ended (a newer code, the kiosk switched off, or
    refused when used).
  - **Wrong codes are only throttled per address**, never counted against a code or an institute:
    10 in 10 minutes for an IPv4 address or an IPv6 /64, 30 for an IPv6 /56 and 100 for a /48,
    then 429 `KIOSK_PAIR_WAIT` until its window ends. The limit check, the code's lookup and the
    counts are one Redis script, so guesses sent at once count one by one. A full counter refuses
    a right code too (it is not spent). No counter for everyone: guessing a live code stays near 1
    in 10^16 for a /48's whole window.
  - **A switched-off kiosk's code ends:** switching a kiosk off drops its pending code after the
    commit, and a code names the kiosk's `updated_at` when made: a kiosk changed since (switched off
    and on again, or renamed) refuses it (403 `KIOSK_PAIR_REFUSED`), even if Redis lost the drop.
  - **At most five active logins per kiosk** (409 `KIOSK_LOGIN_LIMIT`: revoke one first); an
    expired login takes no room.
  - **Routes:** `GET /kiosk/config`, `POST /kiosk/taps`, `POST /kiosk/seen` and
    `GET /kiosk/photo/:ticket`, 9b-2's service with the kiosk taken from the login, each request
    with `X-Jantrik-Client: kiosk`. Limits: 300 requests a minute per address before the lookup
    (instead of the per-user limit), the kiosk's 120 requests a minute, and the login's 60 taps a
    minute and 600 an hour (each tap counts).
  - **The lock:** 30 unknown cards in 10 minutes lock the login for 10 minutes (429
    `KIOSK_SLOW_DOWN`), and the devices screen and the dashboard show a `KIOSK_LOCKED` alert for
    24 hours (kept in Redis: the refused request's transaction rolls back; no queue, no SMS).
  - **Revoking:** on the devices screen, or every login of a kiosk when it is switched off
    (switched on again, they stay revoked: pair again); audited. Revoking one login takes the
    kiosk's row lock first, as switching it off and pairing do. The database refuses a revoked
    login from the next request on; a Redis deny-list refuses it before any database work. The
    confirm, for revoking a tablet and for switching its kiosk off, says that taps still waiting
    on the tablet will not be sent, may be lost, and need entering by hand (the owner's answer of
    23 Dec).
  - **`last_used_at` and `last_ip`:** written at most once every 5 minutes per login.
  - **The cookie** lives 400 days (browsers' limit) and is set again by every config and
    heartbeat, so a kiosk in use stays paired; a login does not expire while it is used.
  - **Unused for 30 days, a login stops working** (the owner's answer of 23 Dec 2026): its last
    use is `last_used_at`, or `created_at` if never used; it is refused as a revoked one (401, the
    page asks to pair again). One database rule decides it, `kiosk_credential_active()` of the
    three dates (migration `20261224090000_kiosk_login_idle`), in `kiosk_store_punches`,
    `kiosk_seen` and every read of the API; `kiosk_credentials_guard` refuses a use recorded on an
    ended login (`KIOSK_LOGIN_ENDED`), so nothing brings it back. `KIOSK_LOGIN_IDLE_DAYS = 30` in
    shared, tied to the SQL by a test. The heartbeat's use (every 5 minutes at most) moves the 30
    days on, so a tablet in use never expires. No job marks it: the state is computed. The devices
    screen shows "Expired (not used for 30 days)"; revoking it still works and is audited.
  - **Web:** `/kiosk/pair` (the 12 characters; the link `/kiosk/pair#<code>`, also as a QR for a
    tablet with a camera, fills them in: a fragment never reaches a server or its logs) and
    `/kiosk`, the 9b-2 screen with its API switched to `/api/kiosk/*`: no shell, no user menu, its
    queue
    `jantrik.kiosk:login-<login>:login:<kiosk>`. A revoked login stops the page ("pair this
    tablet again"). The kiosk's menu on the devices screen gains **Tablet logins**: Pair a tablet
    (the code, large, with its countdown, the link and its QR, then when it was used or that it
    expired unused) and the logins (name, who paired it and when, last used and from where) with
    Revoke.

**Open questions for the owner:**

- 9c (answered by the owner on 23 Dec 2026, as built unless said):
  - **The cookie has no MAC of its own, and no new `.env` line**: as built (256 random bits, only
    the SHA-256 kept).
  - **The pairing code is 12 characters of Crockford base32**, not P2-9.12's 8 digits: as built.
  - **`jantrik_app` may read the token hashes** (the token is found through RLS in the institute
    the cookie names): as built, no definer lookup.
  - **A 30-day idle expiry, enforced in the database too**: added (above, "Unused for 30 days").
  - **The tablet's routes count an IPv6 address by its /64 only**: as built.
  - **A revoked tablet's waiting taps are not sent**: as built, and the admin's confirm on revoking
    (and on switching the kiosk off) now says those taps may be lost and need entering by hand.
  - **Any change to the kiosk voids its open codes**: as built (the code names the kiosk's
    `updated_at`).
  - **Archiving an institute revokes its kiosk logins**: in its own Tier C PR in the exits code,
    stacked on 9c (`draft/exit-kiosk-logins`, merged after 9c): the X-O step revokes every
    unrevoked login, naming no one, audited with the exit.
- 9c: the signed context's format changes (v2), and the database refuses the older one, so the
  API and the migration must be deployed together. Default: as built (one deploy, as every
  migration with its API).
- The queue called the kiosk Tier B, but storing a punch needs a definer function (`jantrik_app`
  has no INSERT on `device_punches`), so 9a is Tier C. Default: the owner reviews and merges 9a
  (small) first, then 9b is Tier B. The only all-B way, a second set of attendance rules beside
  `device_punches`, is not advised. (Answered on 22 Dec: 9a merged as built; an ID nobody holds
  stays "unmatched", as an imported file's does.)
- Teachers as kiosk operators? Default: no. (Answered on 22 Dec: no; OWNER, ADMIN and STAFF only,
  as P2-9.10.)
- An OFFLINE alert for kiosks, as devices have? Default: no; the page's own banner and the
  cutoff's hold-back. (Answered on 22 Dec: no OFFLINE alert for kiosks.)
- Settings per kiosk (repeat minutes, out-from, card format) instead of per institute? Default:
  per institute. (Answered on 22 Dec: per institute, as built in 9b-1.)
- (Answered on 20 Dec: the owner asked for 9c as a Tier C draft; it follows 9b-2, since it
  guards 9b-2's routes.)

## Item 10. Hikvision access-control terminals (ISAPI event push)

**Plan only (this PR is Tier A). The build: Tier C (the receiver), size M–L; the device screens'
small changes ride with it.** Hikvision face and card terminals can post each access event to a
server over HTTP. Jantrik would receive them as it receives ZKTeco punches, keep only who, when
and how, and store them in `device_punches`, so every rule after that is unchanged. Nothing is
built and no Hikvision terminal has been tested. Sources are listed at the end of this item;
"third party" marks software written by others, useful but not proof.

**Building 10a, 27 Dec 2026** (Tier C draft, the owner merges): the receiver with digest
authentication, the database functions, the simulator's Hikvision mode and the device screens,
with the owner's answers of 22 Dec and the decisions P2-10.14 onwards below. 10b, HTTPS on 443
through Caddy (a deploy change), follows as its own PR.

**What the sources say:**

- **Two ways to get events.** Arming: the server opens
  `GET /ISAPI/Event/notification/alertStream` to the device and keeps it open. Listening: the
  device posts each event to a "listening host" (`PUT /ISAPI/Event/notification/httpHosts` sets
  it, `POST …/httpHosts/<ID>/test` tests it, events arrive as `POST http://ipAddress:portNo/url`).
  The host's fields include `url`, `protocolType` (HTTP, HTTPS, EHome), `parameterFormatType`
  (XML, JSON), `addressingFormatType` (ipaddress, hostname), `portNo`, `httpAuthenticationMethod`
  (MD5digest, none) and `uploadImagesDataType` (URL, or binary, the default); one capability
  example allows a URL of 64 characters [ISAPI guide, §12 and 16.2.156–157].
- **Pictures ride along.** An event with a picture arrives as `multipart/form-data`: an event part
  (`text/xml` in the guide's sample) and a picture part (`image/pjpeg`) [ISAPI guide, §12.2].
- **The access event** (JSON): `"eventType": "AccessControllerEvent"`,
  `"dateTime": "2016-12-12T17:30:08+08:00"` and an `AccessControllerEvent` object with `cardNo`,
  `doorNo`, `employeeNo`, `employeeNoString`, `attendanceStatus`, `pictureURL` and more. Past
  events can be searched with `POST /ISAPI/AccessControl/AcsEvent?format=json` (`major`, `minor`,
  `time`, `employeeNoString`, `attendanceStatus`) [Hikvision T&A]. For software that connects to
  the terminals, "Each MinMoe should have a static IP address" [Hikvision T&A].
- **Heartbeats.** The guide describes a heartbeat every 30 s by default on the arming connection,
  marked by `eventState` "inactive" [ISAPI guide, §15.3]. Third party: heartbeats come as
  `heartBeat`, or `videoloss` with `eventState: inactive` [Titosoft].
- **One terminal's manual** (DS-K1T341A, V3.3): "Supports ISAPI and ISUP5.0 protocols";
  Configuration → Network → Network Service → HTTP(S) → **HTTP Listening**: "The device can send
  alarm information to the event alarm IP address or domain name via HTTP protocol/HTTPS protocol.
  Edit the event alarm IP address or domain name, URL, port, and protocol."; time zone, NTP and
  DST under Configuration → System → System Settings → Time Settings; six attendance statuses
  (check in, check out, break in, break out, overtime in, overtime out); an employee ID "should be
  less than 32 characters" of letters and digits, and on the fingerprint page "should not start
  with 0"; 3,000 faces, cards and fingerprints and 150,000 events; events exported to a USB stick
  [DS-K1T341A manual].
- **Models.** Hikvision's T&A slides list DS-K1T671, DS-K1T671T, DS-K1T673, DS-K1T341A,
  DS-K1T341B, DS-K1T343 and DS-K1A340 face terminals (and the DS-K1T981, iris) [Hikvision T&A].
  Third parties report integrations with a DS-K1T342MFWX [vvpich] and a DS-K1T344MX-E1 [Titosoft],
  both by arming.
- **Event codes** (third party): major type 5 is access events. On a DS-K1T342MFWX a card was
  5/1, while 5/38 (card), 5/75 (face), 5/76 (face failed) and 5/113 (fingerprint) come from
  Hikvision's guide and were not seen there; "the codes differ noticeably between firmware
  versions" (translated from Russian) [vvpich]. 5/75 face authorised, 5/21 and 5/22 the relay,
  5/37 the doorbell, and a `currentVerifyMode` field [Titosoft].

**Decisions** (defaults; the owner confirms them with the receiver's draft):

- **P2-10.1 Listening, not arming or ISUP.** Default: the terminal posts to Jantrik (HTTP
  Listening), as a ZKTeco device does with ADMS: no static IP and no open port at the institute.
  Arming needs Jantrik to reach every terminal (a static IP or a tunnel). ISUP 5.0 is Hikvision's
  own platform protocol (an account and a key on the terminal), larger to build; not first.
- **P2-10.2 The address.** Default: the receiver application (`apps/api/src/ingest`: its own
  process, port 4080, login `jantrik_ingest_app`) gains `POST /hik/<key>`. The same isolation as
  for ZKTeco: no JWT, cookies, CORS or tenant context, only definer functions. HTTPS where the
  terminal accepts it (Caddy serving `device.<domain>` on 443 as well: a deploy change); plain
  HTTP on 4080 otherwise, as ZKTeco devices use today.
- **P2-10.3 Which terminal is calling.** Default: each Hikvision device gets a random 128-bit key
  (22 characters, base64url), shown once in Jantrik's setup guide and typed into the terminal's URL
  (`/hik/<key>`, 27 characters). Only its SHA-256 is stored (`attendance_devices.hik_key_hash`,
  unique, read only inside the functions); "new key" replaces it. It plays the part of a ZKTeco
  serial number, but secret and random. Over plain HTTP the key can be read on the network path,
  as a serial number can; the source-address trust (the `NEW_IP` flag, devices.md → Source
  addresses and trust) applies as for ZKTeco. Digest authentication (`MD5digest`) is not used
  first: Jantrik would have to keep the password or its digest, a secret that opens the endpoint
  as the key does (asked below).
- **P2-10.4 What is kept.** Default: only `employeeNoString` (else `employeeNo`) as the device ID,
  which must be a Jantrik device ID (`^[1-9][0-9]{2,8}$`; anything else is counted and dropped);
  `dateTime`; the verify mode, mapped to the codes Jantrik already shows (fingerprint 1, password 3,
  card 4, face 15; anything else none) once its values are seen on a terminal; and
  `attendanceStatus` for the direction on a BOTH device (checkIn, breakIn, overtimeIn → IN;
  checkOut, breakOut, overtimeOut → OUT; none or missing → IN, as an unknown ZKTeco state is).
  Never stored or logged: names, card numbers, pictures, picture URLs, temperatures, masks, and
  any face or fingerprint data (devices.md → Biometric data never lands anywhere).
- **P2-10.5 Pictures are drained, not read.** Default: the body is read as a stream with caps: the
  first part that is XML or JSON is kept (at most 64 KB); every other part is read and thrown away;
  the whole body at most 2 MB (else 413 and the connection closed, as `INGEST_MAX_DRAIN_BYTES`);
  nothing of a body is logged. The setup guide asks for picture upload off, or
  `uploadImagesDataType` URL where offered, so most pictures never leave the terminal. The answer
  is a quick 200.
- **P2-10.6 Which events count.** Default: an event is a punch when its major type is 5, it names
  an employee, and its minor type is in an allow-list in `packages/shared` that starts as 1, 38, 75
  and 113 (the card, card, face and fingerprint codes the third parties report) and is confirmed
  on the first terminal. Other events (doors, relays, failures, the doorbell) are counted per code
  on the device's page and dropped; heartbeats only mark the terminal seen.
  **As built (10a, review round 1):** the allow-list is 1 (card), 38 (fingerprint) and 75 (face).
  In HCNetSDK's minor table, the one that matches the relay (21, 22) and doorbell (37) codes above,
  38 (0x26) is a fingerprint compare pass, not a card; 113 (0x71) is no known pass code and may be
  a failure or blacklist event that still carries an `employeeNo`, so it is not a punch (it is
  counted as `5/113` like any other code). The sources disagree: the first terminal confirms.
- **P2-10.7 Time.** Default: a `dateTime` with an offset is an exact instant; without one it is
  read in the institute's zone; `device_time` (the dedupe key) is its wall-clock time in that zone.
  The setup sets the terminal to GMT+6 with NTP on. The rules of devices.md → Time apply
  (`CLOCK_FUTURE`, `STALE`, the per-minute cap, `OUTSIDE_HOURS`).
  **As built (10a, review rounds 1 and 2):** a clock sample only from an event newer than the
  start of the terminal's current online run (its first accepted call after more than 2 minutes
  without one, kept in Redis as `ingest:hik-online:<keyId>`), from a call at most 2 minutes after
  the previous one. A terminal posts one event per request, so a backlog after a time offline
  arrives seconds apart, each event older than the run's start: such samples would agree on an
  offset of hours and `CLOCK_CORRECTED` the rest of the backlog and the live punches after it. A
  clock X minutes slow is measured once the run is longer than X minutes (round 1 compared with
  the previous call, so a clock 2 minutes or more slow was never measured; nothing else catches a
  slow clock, `CLOCK_FUTURE` being for fast ones). A backlog after a gap of under 2 minutes, inside
  a run, gives samples under 2 minutes, below what is corrected. Correction is kept, as for ZKTeco.
  The offset in `dateTime` is the terminal's time zone, not its clock's accuracy: NTP (a setup
  step) keeps the clock right, the samples show when it is not.
- **P2-10.8 Into the same pipeline.** Default: `device_brand` gains HIKVISION; a Hikvision device
  is an `attendance_devices` row (direction, gate) with no serial number and the key's hash. New
  functions `hik_resolve` and `hik_store_events`, like the `ingest_*` ones (owned by
  `jantrik_ingest`, EXECUTE to the receiver's login only), write `device_punches` with the dedupe
  key and queue `process-punches`. Everything after that is unchanged.
- **P2-10.9 People on the terminal.** Default: the terminal's **Employee ID** is the person's
  Jantrik device ID (3–9 digits, no leading zero: within the terminal's rules above). The first
  build sends nothing to a terminal (ISAPI's `PUT /ISAPI/AccessControl/UserInfo/SetUp` needs
  Jantrik to reach it); people are added on the terminal or with Hikvision's software, using the
  IDs from Jantrik's people screen (its CSV export). For `NOT_ON_DEVICE`, a person counts as on a
  Hikvision terminal once it sent an event with their ID in the last 60 days.
  **As built (10a):** a received punch (not a log file's) on an active Hikvision terminal; not one
  rejected in review, nor one flagged `NEW_IP` that review has not cleared (OK or ACCEPTED);
  `STALE` and `BURST` ones count (a late or repeated event still shows the ID is on it).
- **P2-10.10 Limits.** Default: as the ZKTeco receiver (devices.md → Limits): per address and per
  key, refused keys counted per address (30 in 10 minutes → 429 with no database call), bodies
  capped (P2-10.5).
- **P2-10.11 Events missed while offline.** Default: a terminal keeps its events (150,000 on a
  DS-K1T341A); whether it posts them later in listening mode is checked on the first terminal. If
  it does not, the gap is filled by the file import when the terminal's USB export or Hikvision's
  software gives a CSV or Excel file with the ID and the time, else by hand.
- **P2-10.12 Setup** (the guide's steps, confirmed on the first terminal): (1) in Jantrik, add the
  device as "Hikvision terminal" (name, gate, direction) and copy the address, port and URL with
  the key; (2) on the terminal's web page, Configuration → Network → Network Service → HTTP(S) →
  HTTP Listening: the event alarm domain `device.<domain>`, the URL `/hik/<key>`, port 443 with
  HTTPS or 4080 with HTTP, JSON where offered; picture upload off; (3) Configuration → System →
  System Settings → Time Settings: time zone GMT+6, NTP on; (4) attendance status by time on a
  BOTH device; (5) add people with Employee ID = the Jantrik device ID; (6) punch once: Jantrik's
  device page shows it seen and the feed shows the punch.
- **P2-10.13 Before buying** (goes into devices-supported.md once built): HTTP Listening in the
  terminal's web menu, with JSON or XML events; the firmware version on the invoice; the card
  type, if cards are used; capacity above the institute's numbers; an Employee ID field that takes
  digits; time zone and NTP settings.

Decisions of the build (10a, 27 Dec 2026), after the owner's answers of 22 Dec:

- **P2-10.14 Digest on top of the key** (the owner's answer, replacing P2-10.3's "not used").
  Default: realm `Jantrik` (fixed); a user name `jt` and 8 random lower-case letters and digits,
  and a password of 16 random letters and digits (at least one upper-case, one lower-case, one
  digit), made by Jantrik for each Hikvision device and shown once with the key. Only
  HA1 = MD5(user:realm:password) is kept, in `attendance_devices.hik_digest_ha1`, beside the key's
  SHA-256 (`hik_key_hash`): the app login may not read either column (column grants and the
  client's omit, as `users.password_hash`); only the receiver's definer functions read them and
  check the response with Postgres `md5()`, so HA1 never leaves the database. `qop="auth"` and
  MD5 only; the digest's `uri` must be the request's own path.
- **P2-10.15 Nonces.** Default: 128 random bits from the receiver with each 401, kept in Redis
  (`ingest:hik-nonce:<nonce>`, 2 minutes), bound to the key they were issued for. A nonce may
  serve several requests in that time, each with a strictly greater `nc` (Redis `ZADD XX GT`, no
  script). An unknown, expired or other key's nonce gets 401 with `stale=true`; a repeated or
  lower `nc` gets 401 and counts as a refusal. No `.env` secret.
  **As built (review round 1):** the `nc` is only read before the database call and raised once
  the database accepted the response, so a forged `nc` with a made-up response moves nothing; a
  repeated or lower `nc` gets 401 with a fresh nonce and `stale=true` and is **not** counted (a
  terminal that reuses an `nc` must not brake its address, and the institute's ZKTeco devices
  behind the same NAT with it). Each (nonce, `nc`, response) is reserved in Redis (`SET NX`, its
  hash only, 2 minutes) just before the database call, so two copies of one request sent at once
  reach the database (and its recording) once; the copy gets the same stale 401. A request that
  passes the reservation but loses the raise is charged to the untrusted budget.
- **P2-10.16 The order of checks** (the first that fails answers): (1) requests per address and
  (2) the brake on addresses with 30 refusals in 10 minutes (429, no database call), both shared
  with ZKTeco; (3) the key's form (22 base64url characters; else 404); (4) one key from one
  address (300 a minute); (5) no `Authorization: Digest`: the body drained, 401, not counted; a
  malformed one (realm, qop, algorithm, uri, user name or nonce form): drained, 401, counted; (6)
  the nonce (P2-10.15); (7) the untrusted budget's early check; (8) the database: an unknown key
  and a wrong password get the same drained 401 with a fresh nonce, one database call each, and
  both count as a refusal; a switched-off device, an institute not active or attendance off
  (with the right password) get 403 and count; (9) the untrusted budget; (10) the body. So an
  outsider learns less than from ZKTeco, where an unknown serial gets 403 at once.
- **P2-10.17 New key.** Default: "new key" replaces the key, the user name and the password
  together, shown once; the old key stops at once (its nonces are bound to it). The device keeps
  its row, addresses, punches and counts. Created and replaced keys are audited without the
  secrets or their hashes.
- **P2-10.18 Terminals without digest.** Default: not supported; the setup guide asks for
  MD5digest, and a terminal set to "none" only ever gets 401.
- **P2-10.19 Dropped events.** Default: counted per code on the device row
  (`hik_dropped`, `{code: count}` since the device was added, at most 64 codes, more under
  `OTHER`): `<major>/<minor>` for an access event not in the allow-list, `BAD_ID` (an allowed
  code without a Jantrik device ID), `BAD_TIME`, `UNREADABLE` (no JSON or XML event in the body)
  and `event:<type>` for other event types. Heartbeats and empty bodies only mark the device seen.
  **As built (review round 1):** `<type>` only from a fixed list of ISAPI types
  (`HIK_EVENT_TYPES`), else `event:other`, so a sender cannot write its own words into the page.
- **P2-10.20 Verify mode.** Default: from the minor code (1 card → 4, 38 fingerprint → 1, 75 face
  → 15; review round 1, see P2-10.6) until `currentVerifyMode`'s values are seen on a terminal.
- **P2-10.21 Alerts and commands.** Default: a Hikvision terminal gets the NEW_IP, FLOOD, HELD and
  CLOCK alerts, not OFFLINE until heartbeats in listening mode are seen on a terminal; no commands
  (P2-10.9), and "send people" is not offered.
- **P2-10.22 Answers.** Default: `200 OK` as plain text, like ZKTeco's; 401 with
  `WWW-Authenticate: Digest realm="Jantrik", qop="auth", nonce="…", algorithm=MD5` (and
  `stale=true`); 413 past 2 MB, the connection closed; 429 with `Retry-After`. GET and POST are
  both accepted at `/hik/<key>` (a GET has no body: it only marks the device seen).
- **P2-10.23 The guide's ports.** Default: HTTPS on 443 shown as a fixed port (the API has no
  setting for it; 10b serves it), HTTP on `INGEST_PUBLIC_PORT`; the host is `INGEST_PUBLIC_HOST`.

**Verify on the first terminal:** JSON or XML in listening mode; whether heartbeats come in
listening mode; the minor codes for face, card and fingerprint; the `attendanceStatus` and verify
mode values; whether HTTPS with a public certificate works; whether events missed offline are
posted later; picture upload off; the URL length limit; and, since the build: the user name and
password lengths its HTTP Listening page takes, whether it answers our digest challenge (and
reuses a nonce with a growing `nc`), and what it makes of our `200 OK`.

**Open questions for the owner:**

- Digest authentication on top of the key? Default: no (P2-10.3). **Answered 22 Dec: yes**, digest
  on top of the URL key (see "The owner's decisions of 22 Dec 2026").
- HTTPS on 443 through Caddy (a deploy change) or only plain HTTP on 4080 like ZKTeco? Default:
  both; HTTPS advised where the terminal accepts the certificate. **Answered 22 Dec:** HTTPS on 443
  preferred; HTTP on 4080 allowed for terminals that cannot do HTTPS.
- The same host as ZKTeco (`device.<domain>`) or its own? Default: the same. **Answered 22 Dec:**
  the same host.
- Sending people to terminals (ISAPI user setup, or ISUP) needs Jantrik to reach them or a second
  protocol. Default: not planned.

**10b, HTTPS on 443 (27 Dec 2026; Tier C draft, the owner merges; with or before 10a):** deploy
files, docs and tests only, no receiver code (docs/deploy.md → Attendance devices).

- **P2-10b.1 The site.** Default: Caddy serves `DEVICE_HOST` on 443 with the same Let's Encrypt
  setup and sends only `/hik/*` to the receiver, its path unchanged (10a checks the digest's `uri`
  against it); anything else there is Caddy's own 404, so ZKTeco stays on HTTP 4080. Not
  `(common)`: no HSTS (a browser would apply it to every port of the host, 4080 included) and no
  compression (terminals post small bodies). A 4 MB body limit, above the receiver's own 2 MB (it
  answers 413 itself). No access log (the key is in the path).
- **P2-10b.2 The client's address.** Default: Caddy reaches the receiver over a network of their
  own (`device-proxy`, internal, `172.29.80.0/29`) from a fixed address (`.2`), and
  `INGEST_TRUST_PROXY` is exactly that address. Never a hop count, a preset or a range: port 4080
  stays open to direct callers, whose `X-Forwarded-For` is their own words and who can appear
  with a bridge gateway's address (Docker's userland proxy). Docker hands other containers `.4`
  to `.6` only, so the receiver never holds `.2`; Caddy dials it by a name that exists on that
  network only (`device-receiver`), so never from its address on the default network.
- **P2-10b.3 The override.** Default: `DEVICE_PROXY_NET` (optional, the first three numbers,
  default `172.29.80`) moves the network when it clashes with one on the server; no new required
  line.
- **P2-10b.4 CI.** Default: the proxy run's Caddy serves `device.localhost:8443` too, its receiver
  listens on 4080 as in production, and a probe checks that `/hik/…` is the receiver's answer and
  everything else Caddy's own 404 (true before and after 10a). A unit test pins the compose file's
  trust to Caddy's address.
- **P2-10b.5 Logs** (from the security review). Default: no access log, and Caddy's own lines (an
  upstream down, a timeout) drop the request's URI and all its headers on every site (a global
  `log default` filter): paths hold the terminals' keys, verification codes and export tokens;
  headers the admission status token and other paths. Checked with `caddy:2-alpine` 2.11.9.

**Sources** (fetched 20–21 Dec 2026):

- **Hikvision T&A:** Hikvision, "Hikvision T&A integrate solution", HIK-League training, 26 May
  2022:
  [hikvisioneurope.com (PDF)](http://www.hikvisioneurope.com/za/portal/portal/02-Technical%20Materials/04-Training%20materials/03-HIK-League%202022/Technical%28Thursday%29/20220526%20Hikvision%20T&A%20integrate%20solution/20220526%20Hikvision%20T&A%20integrate%20solution.pdf).
- **ISAPI guide:** Hikvision, "Intelligent Security API (General Application) Developer Guide",
  2019, a copy kept in a third party's repository:
  [github.com/loozhengyuan/hikvision-sdk (PDF)](https://raw.githubusercontent.com/loozhengyuan/hikvision-sdk/master/resources/isapi.pdf).
- **DS-K1T341A manual:** Hikvision, DS-K1T341A Series Face Recognition Terminal user manual V3.3,
  2023:
  [assets.hikvision.com (PDF)](https://assets.hikvision.com/prd/public/all/doc/m000039711/UD17594B-E_Baseline_DS-K1T341A-Series-Face-Recognition-Terminal_User-Manual_V3.3_20230802.pdf).
- **vvpich**, third party: [github.com/vvpich/hikvision-acs](https://github.com/vvpich/hikvision-acs).
- **Titosoft**, third party:
  [github.com/Titosoft/hikvision-access-control](https://github.com/Titosoft/hikvision-access-control).

## The owner's decisions of 20 Dec 2026

These answer the open questions above. Where a decision differs from a default, the decision wins;
the drafts and later builds follow it.

- **Transport (item 5):** approved. CLAUDE.md drops transport from its "do not build yet" line
  (a Tier C PR the owner merges); #165 merges after it.
- **Module keys:** admission CRM, library, transport and assets each get their own module key in
  place of CORE (the `module_key` enum and the platform's switch: a Tier C draft).
- **Exit tables:** adding a new table's class to `EXIT_TABLES` is Tier B; any change to the exit
  or deletion logic stays Tier C.
- **7a, recycle bin:** a teacher may see and restore only the items they deleted themselves,
  within the 30 days (replaces P2-7a.9's OWNER/ADMIN only). Students join the bin: a deactivated
  student is restored by OWNER/ADMIN only, back to the status they had before (replaces P2-7a.8).
- **7b, support tickets:** up to 3 screenshots a ticket, images only, 5 MB each, in private
  storage (replaces "no attachments"). The platform admin's id stays in the institute's audit log.
- **7c, balance sheet and cash flow:** the direct method stays. The surplus is split by financial
  year, July–June by default (replaces one line from the books' start). Every report's CSV keeps
  negative numbers as numbers. The chart's account edit gets an optimistic version check, so two
  admins cannot overwrite each other (a separate Tier B PR).
- **8a, SMS:** no free SMS in any plan. Institutes buy SMS packs in the app, priced at Jantrik's
  cost plus a margin the owner sets (P2-8a.3 and P2-8a.7 follow this). Voice SMS waits until the
  SMS provider is chosen.
- **8b, government reports:** nothing is built until the owner sends the real forms (P2-8b.1).
  Stipend mobile numbers and parents' NID numbers: off by default, an opt-in per institute,
  encrypted, OWNER/ADMIN only, every view logged (P2-8b.3).
- **8c, website builder:** a free subdomain on the product domain; a custom domain is paid
  (P2-8c.1). Public results by roll: off by default; when an institute turns them on, a visitor
  gives the roll and the date of birth or the registration number (P2-8c.3).
- **Flaky tests:** fix the three: the admission bulk-approve count, the exam-routine 2.5 s limit
  and the admission-leads 10 000-row cap.

## Module keys: admission CRM, library, transport, assets

**Tier C draft (the owner merges), size S–M.** The owner's decision of 20 Dec 2026 (above): the
admission CRM (item 3), the library (item 4), transport (item 5) and the asset register (item 6)
each get their own module key in place of CORE. DIARY's pattern (0f59b353): a key, the
platform's switch, free until the S3 billing change. Tier C because it changes the `module_key`
enum, the `platform_set_module` definer function and the module gating of existing features. No
table, policy, grant, role, `.env`, auth, money or exit change.

**What changes:**

- **Database:** one migration adds `ADMISSION_CRM`, `LIBRARY`, `TRANSPORT` and `ASSETS` to
  `module_key` and nothing else (a new value cannot be used in the transaction that adds it);
  a second redefines `platform_set_module` from its latest definition (DIARY's,
  `20261207900200`) with the four added to its list, its body otherwise word for word
  (`CREATE OR REPLACE` as `jantrik_platform`, which keeps its owner and grants).
- **API:** the leads and lead sources (`/admission/leads*`, `/admission/lead-sources*`) move to
  `@RequireModule('ADMISSION_CRM')`, `/library/*` to `LIBRARY`, `/assets/*` to `ASSETS`. The usual
  refusal when off: 403 "Module not enabled".
- **Web:** the follow-ups (`admissionFollowUps`), library and assets nav items move to their
  modules, so the sidebar hides them when off and their pages show the locked-module page
  (item 1); the CRM's OWNER/ADMIN pages (new, report, sources) too. The admission page hides its
  Enquiries link, and the walk-in form's `?lead=` shows the locked page, when the CRM is off.
  `/plan` lists the three and an owner may ask for a trial of each.
- **Platform:** four more switches on the institute page and the new-institute form, "free for
  now" (`UNPRICED_MODULES`); the platform's words for them in bn and en.
- **Seeds:** the demo institutes (and so the e2e seed) get all four on, so the demo and the
  Playwright specs see what they saw under CORE.

**Tables:** none. The RLS checklist does not apply (an enum value and a function redefinition).

**Decisions** (pre-approved defaults):

- **P2-MK.1 Keys.** Default: `ADMISSION_CRM`, `LIBRARY`, `TRANSPORT`, `ASSETS`. Admission itself
  (cycles, applications, approval, the public form) stays CORE: the S3 backlog's ADMISSION key is
  a separate change.
- **P2-MK.2 Price.** Default: free until the S3 billing change (`UNPRICED_MODULES`; never on an
  invoice, `platform_generate_invoices` unchanged).
- **P2-MK.3 Who has them.** Default (superseded for existing institutes by the owner's answer
  below): a new institute has them off unless the platform ticks them when it creates the
  institute (as DIARY). No backfill for institutes that exist when this merges: the platform
  switches a module on, and `platform_set_module` upserts the row. Open question for the owner:
  backfill them ON instead?
  - Owner, 22 Dec 2026: new institutes start with the four off (built: the new-institute form
    starts with `['ATTENDANCE']`; `provisionTenant()` writes an off row for each key not chosen).
  - Owner, 22 Dec 2026: existing institutes (all demo or pilot today) get them on, so demos keep
    working. Built: `20261222064700_module_keys_on_for_existing` runs once at deploy, as
    `jantrik_platform`: every institute not DELETED gets a row ON for each of the four it has no
    row for (a row already there, on or off, is kept), audited in `platform_audit_logs` (actor CLI)
    and the institute's `audit_logs`.
- **P2-MK.4 Off is not deleted.** Default: switching a module off hides it and refuses its routes;
  its data stays and returns when it is on again. What keeps working when off: a class level's
  usage count of its leads (setup: a class level that leads name cannot be deleted), the
  applications made from leads (CORE), the institute's full export (every table).
- **P2-MK.5 Transport.** Default: the key and its switch now; its routes and pages are in #165
  (not merged), so the swap to `@RequireModule('TRANSPORT')` comes with whichever of the two
  merges second. Until its pages exist, TRANSPORT is not on `/plan`, has no locked page and takes
  no trial request (400), so nobody asks for a module they cannot open. Resolved 21 Dec 2026:
  #165 merged first, so this PR carries the swap. Both transport controllers (the guardian's card
  too) require TRANSPORT; the nav item is TRANSPORT's, so its pages show the locked-module page
  while it is off; TRANSPORT is in `LOCKABLE_MODULES` (on `/plan`, an owner may ask for a trial);
  a student's page shows its transport card, and a guardian's child card its line, only while it
  is on.
- **P2-MK.6 Nav.** Default: as every switchable module: off hides the sidebar item; a page
  opened by a link shows the locked-module page to a role that could open it.

## The owner's decisions of 22 Dec 2026

These answer the open questions of the drafts and plans above. Where a decision differs from a
default, the decision wins.

- **9a, kiosk punch store (#179, merged):** a tap's device ID is checked for its shape only, not
  against `device_people`; an unknown ID stays unmatched, as an imported file's does (no new grant
  to `jantrik_ingest`).
- **Kiosk defaults (item 9):** approved: no teachers as kiosk operators, no OFFLINE alert for
  kiosks, the kiosk settings per institute.
- **Module keys (#176):** a new institute starts with the admission CRM, library, transport and
  assets off; institutes that exist when it merges (all demo or pilot today) get the four on, so
  nothing they use disappears.
- **7a, recycle bin (#168):** the 30-day limit holds for owners and admins too. Restoring a
  student checks the section's capacity: a warning that OWNER/ADMIN may override. "Add to year"
  moves to its own later PR (built 27 Dec 2026: the student profile's "Add to <year>",
  docs/recycle-bin.md).
- **7b, support tickets (#169):** the platform admin's narrow read of stored screenshots is
  approved. Only the re-encoded copy of a screenshot is kept, never the original.
- **7c, balance sheet and cash flow (#170):** the settings are audited only when they change.
  Year-end closing comes later as its own plan (financial year July–June).
- **Retention list:** adding a new audit entity to `retention.ts` (marked `NOT_YET_LISTED`) is
  Tier B, the same rule as the exit list; changing a retention period or the purge logic stays
  Tier C.
- **Item 10, Hikvision:** digest authentication on top of the URL key (replaces P2-10.3's "not
  used"); HTTPS on 443 preferred (a deploy change through Caddy, Tier C when built), HTTP on 4080
  allowed for terminals that cannot do HTTPS; the same host as ZKTeco (`device.<domain>`).
- **A flaky test:** `payments-settle.e2e-spec.ts` takes "today" from the same clock as the server,
  so a CI run that crosses Dhaka midnight (18:00 UTC) no longer fails it (Tier A).

## The owner's decisions of 27 Dec 2026

- **8c, website builder:** phase 2 is approved as built: P2-8c.17 and P2-8c.21 to P2-8c.34,
  including own pages in their own table, publishing as append-only rows, and no past
  publications in the export (website-builder.md). The "students by class and gender" block comes
  with phase 3, which waits for the domain.
- **Next:** the remaining open items in plan order. Tier A and B merge on green CI with no
  must-fix; Tier C goes to the owner as a draft.

## The owner's decisions of 28 Dec 2026

- **Item 10, Hikvision:** 10a (#203) and 10b (#204) are merged by the owner (27 Dec 2026).
  - **Event codes as built** (P2-10.6): 1, 38 and 75 count as punches. 113 is dropped and counted
    (`5/113`) until a real terminal shows what it means.
  - **Holding the register is fine.** When an institute's only device is a quiet Hikvision
    terminal, the cutoff may hold the register back (`DEVICE_OFFLINE`) and leave it to a person
    (devices.md → Known limit).
  - **The receiver-side guard** for a misconfigured proxy trust comes with the first real
    Hikvision test (devices.md → Verify on the first terminal).
- **`deploy/.env.prod.example`:** the outdated device host comments are fixed in a Tier C draft,
  #205, for the owner.
- **Self-serve sign-up:** the owner's brief is planned in
  [self-serve-saas.md](self-serve-saas.md), updated 28 Dec 2026. An institute signs up from the
  website, picks its type and modules, gets a 15-day trial, then pays monthly. Nothing is built
  until the owner says so; every build step is Tier C.
