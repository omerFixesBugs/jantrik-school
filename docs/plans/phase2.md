# Phase 2 queue (plan)

**Status:** the owner's queue of 18 Dec 2026. The owner pre-approved every item with the defaults
written in its section. Each item adds its section here (screens, API, tables with the RLS
checklist, tier, decisions with defaults) in the same PR that builds it, so this file grows one
section per PR.

**Scope note:** CLAUDE.md still names Phase 1 as the current phase and says "Do NOT build
transport … yet". The owner asked for item 5 (transport) on 18 Dec 2026. Its PR is built, but it
merges only after the owner confirms that transport is in scope. Updating CLAUDE.md is the
owner's (Tier C).

| #   | Item                                                                        | Tier             |
| --- | --------------------------------------------------------------------------- | ---------------- |
| 1   | Self-serve UX: setup checklist, trial banner, locked-module page            | B                |
| 2   | Exam tools part 1: question bank and paper builder                          | B                |
| 3   | Admission CRM: leads, sources, stages, follow-ups, convert                  | B                |
| 4   | Library: books with barcodes, members, issue and return, overdue list       | B                |
| 5   | Transport: vehicles, routes, stops, students per route, driver contact      | B (see the note) |
| 6   | Asset register: QR labels, location, condition, maintenance notes           | B                |
| 7a  | Recycle bin with a 30-day restore                                           | C (draft)        |
| 7b  | Support tickets from an institute to the platform                           | C (draft)        |
| 7c  | Balance sheet and cash flow from the existing ledger                        | C (draft)        |
| 8   | Plans only: SMS recharge and voice SMS; government reports; website builder | A                |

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
