# Jantrik AI: assistant, teacher tools, student tutor, photo to data (plan)

**Status:** decided by the owner on 17 Dec 2026: every default approved, except AI-3, which the
owner changed (Claude Opus 5.5 for the eval only; see "Decisions for the owner"). No code yet.
CLAUDE.md keeps the AI tutor out of Phase 1, so under AI-0 nothing here is built before Phase 1
launches, except part 0 and the eval set, which may start earlier with no institute using them.

**What it is:** one paid add-on module, `AI`, billed per active student per month, with a trial
and usage caps. The help part (explaining a screen) is free for every institute, with a small cap.

Sizes: **S** about a day (one small PR), **M** two to three days (one or two PRs), **L** four days
or more (two or three PRs, a review round each).

| Part                         | What it gives                                                                           | Tier                                 | Size | New tables |
| ---------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------ | ---- | ---------- |
| 0. The AI gateway and meter  | the only code that calls the model; caps, usage, kill switches                          | C (new `.env` line, a sub-processor) | M    | 3          |
| 1a. Explain this screen      | step-by-step help from the user guide (free, small cap)                                 | B                                    | M    | none       |
| 1b. Questions about our data | answers from the institute's data, within the user's own permissions                    | C (runs requests as the user)        | L    | none       |
| 1c. Tasks with a preview     | the assistant proposes, the user sees a preview and confirms, then it runs; all audited | C (writes as the user)               | L    | 1          |
| 2. Teacher AI                | MCQ/CQ by chapter, lesson plan and diary drafts, feedback on writing                    | B                                    | L    | 1          |
| 3. Student tutor             | teacher-made practice spaces, hints not answers, teacher monitoring, guardian-visible   | C (children's data, consent)         | L    | 4          |
| 4. Photo to data             | handwritten mark sheets, admission forms, student lists into the existing entry screens | B                                    | L    | none       |

Every new table follows the tenant-table checklist (docs/database.md: `tenant_id`, RLS forced,
the `tenant_isolation` policy, composite foreign keys, grants) and gets its class in
`EXIT_TABLES` (`packages/db/src/exit/tables.ts`). Every screen uses the v3 kit; every string is
a translation key (bn, en). Every route is gated by `@RequireModule('AI')`, except 1a, which is
CORE with its own cap.

## How it works (all parts)

- **One gateway, one provider.** A new API module, `apps/api/src/ai`, with an `AiGateway` service:
  the only code that calls the model (like `FileStore` for files; a test fails the build if other
  code imports the SDK). It uses the official Anthropic TypeScript SDK (`@anthropic-ai/sdk`) and
  the Messages API. The key is a new `.env` line, `ANTHROPIC_API_KEY` (so part 0 is Tier C).
- **We run the loop ourselves** (a manual tool loop on the Messages API), not a hosted agent
  service. Reasons: the tools are our own API under our own permission checks; actions must stop
  for a person's confirmation (the manual loop is the documented way to do that); and nothing is
  kept at the provider beyond its standard API retention.
- **Before every call:** the module is on, the user's role may use the feature, the institute's
  monthly allowance and the user's daily limit are not used up (part 0). Otherwise the screen says
  why, in Bangla, and nothing is sent.
- **After every call:** tokens and cost go into the meter (`ai_usage_monthly`), whatever the
  outcome.
- **Slow work goes to the queue (rule 5):** photo reading, a set of questions, a class set of
  feedback. Chat answers stream to the screen (the person is waiting for them).
- **Refusals and failures:** a refused or failed call shows "could not answer, try again or ask
  differently", costs the user nothing against their daily limit, and is logged.
- **Bangla first:** prompts, answers and every preview are in the user's language (bn or en);
  numbers in answers use the shared formatters when our UI renders them.

## Part 0. The AI gateway, the meter and the switches

- **The allowance:** each institute gets a monthly pool of model cost = active students ×
  the per-student allowance (a platform setting, AI-7). Every call's real cost is taken from the
  pool. At 80 % the owner gets a dashboard notice; at 100 % paid features stop until the 1st
  (Dhaka) or until the owner buys a top-up (AI-8). The pool is shown to the owner as a percentage,
  never in dollars.
- **Per-user daily limits** (Redis counters, like the OTP limits): so one person cannot spend the
  pool (defaults in AI-7).
- **Switches:** the owner turns the module's parts on or off and picks which roles may use each
  (`/settings/ai`). A platform admin has a per-institute and a platform-wide off switch.
- **Provider-side backstop:** a monthly spend limit on Jantrik's Anthropic organisation, below
  what Jantrik can afford to lose in one month.
- **Screens:** `/settings/ai` (OWNER): switches, roles, the pool meter, the trial's end.
  `/platform/ai` (platform admin): usage and cost per institute, the switches.
- **API:** `GET /ai/usage`, `PATCH /ai/settings` (OWNER); `GET /platform/ai/usage`,
  `PATCH /platform/ai/switch` (platform admin, under the platform's existing rules).
- **Tables:** `ai_settings` (one row per institute: parts on, roles, a custom allowance);
  `ai_usage_monthly` (institute, month, feature: uses, input and output tokens, cost in
  micro-dollars as `bigint`; SELECT, INSERT, UPDATE, no DELETE); `ai_conversations` (who, which
  feature, which screen, started, expires; the messages themselves in `ai_messages`, kept 30 days
  then deleted by the retention job, AI-9).
- **Tier C** (a new `.env` line; a new sub-processor; the platform switch). **Size M.**

## Part 1. The in-app assistant

A "সহায়ক" (assistant) button in the app header opens a side sheet (a bottom sheet on phones).
It always knows which screen it was opened from.

### 1a. Explain this screen (free, small cap)

- **First the guide page, free and unlimited:** the screen's Bangla help page (docs/plans/
  user-guide.md) opens at once, without the model. The "Ask" box below it is the AI part.
- **The AI answer** uses the screen's help page and the glossary as its only knowledge (no data
  tools): "how do I fix a wrong mark after submit?" gets the steps for that screen, with links to
  the help sections it used.
- **Free cap (AI-2):** 100 AI answers per institute per month without the `AI` module; unlimited
  (within the pool) with it. The help pages never count.
- **API:** `POST /ai/help` (streamed answer; body: the screen key and the question).
- **Cost control:** the system prompt and the screen's help page are the same for every
  institute, so they are cached at the provider (prompt caching: the stable part first, the
  question last, nothing institute-specific before the cache point).
- **Tier B** (once part 0 exists). **Size M.**

### 1b. Questions about the institute's data

- **What it answers:** "কোন সেকশনে আজ হাজিরা নেওয়া হয়নি?", "৬ষ্ঠ ক-তে গণিতে কে কে ফেল করেছে?",
  "রহিমের এ মাসের বকেয়া কত?". The answer shows the numbers and a link to the screen that has them.
- **Only read tools, and only as the user:** the model gets a short list of tools, each a thin
  wrapper over an **existing** GET endpoint (search students, a student's summary, attendance
  today, a section's attendance in a month, dues summary, a student's dues, an exam's results
  summary (phase-1 item c), today's routine, notices). The gateway calls each one as an ordinary
  HTTP request to our own API **with the user's own access token** (AI-4), so the same role
  guards, module gates, RLS tenant context and rate limits apply. The model never writes SQL and
  never sees a tool the user's roles could not use (the tool list is built per user).
- **Less data out:** tool results are trimmed to what answers questions (no guardian phone
  numbers, addresses, birth registration numbers or photos). The UI turns ids in the answer into
  links and call buttons itself, so a phone number never goes to the model.
- **Untrusted text:** names, notes, homework text and photos are data, never instructions. Read
  tools change nothing, so the worst a planted instruction can do here is give a wrong answer;
  writes go through 1c.
- **API:** `POST /ai/assistant/messages` (streamed), `GET /ai/assistant/conversations`.
- **Tier C** (it runs requests as the user; the CTO reviews the token handling). **Size L.**

### 1c. Tasks only after a preview and the user's confirmation

- **How:** the model may propose an action (a write tool call). The gateway never runs it. It checks
  the input with the endpoint's own zod schema, builds a **preview from our data, not from the
  model's words** ("৬ষ্ঠ ক, ১৫ ডিসেম্বর: ৩ জন অনুপস্থিত: …", "নোটিশ খসড়া: শিরোনাম …"), and stores a
  proposal. The user sees the preview card with **Confirm** and **Cancel**. Only on Confirm does the
  gateway call the normal endpoint as the user; the endpoint writes its usual audit log, and the
  proposal row records who confirmed and what happened.
- **First release actions (AI-5):** only drafts and easy-to-undo writes: a notice draft (not
  sent), a homework or class-diary entry, an attendance register as a draft, a student's note,
  a leave request. Never: money (fees, payments, voids, refunds), deleting anything, users,
  roles or passwords, promotion, publishing results, the platform. Sending SMS waits for a later
  release, and then needs a second confirm that shows the exact text, the number of guardians and
  the SMS count.
- **Expiry:** an unconfirmed proposal expires after 10 minutes; a confirm re-checks the preview
  against current data and asks again if it changed.
- **The AI activity list:** `/ai/activity` (OWNER, ADMIN): every proposal, who asked, what the
  preview said, who confirmed or cancelled, the result.
- **API:** `POST /ai/actions/:id/confirm`, `POST /ai/actions/:id/cancel`, `GET /ai/actions`.
- **Table:** `ai_actions` (institute, conversation, user, action kind, input `jsonb`, preview
  `jsonb`, status PROPOSED / CONFIRMED / CANCELLED / EXPIRED / DONE / FAILED, decided by, decided
  at, result; SELECT, INSERT, UPDATE, no DELETE: it is an audit trail).
- **Tier C** (writes as the user). **Size L.**

## Part 2. Teacher AI

- **Questions by chapter:** the teacher picks the class, subject and chapter, then pastes the
  chapter text or photographs its pages, and asks for "১০টি MCQ, ২টি সৃজনশীল" at a difficulty. The
  answer comes back as structured data (a fixed JSON schema): MCQ with four options, the key and
  an explanation; CQ with the stimulus and four parts (knowledge, comprehension, application,
  higher ability) and marks. Every question lands in the question bank (docs/plans/exam-tools.md,
  part 1) as a **draft** marked "AI"; a teacher edits and approves each one before it can go in a
  paper. Without the question bank built, the questions open in an editable list with copy and
  print.
- **Lesson plan and diary drafts:** from the routine's period (class, subject, date) and the
  teacher's topic: a lesson plan (objectives, steps, activity, homework) and a diary entry draft,
  opened in the existing diary form (docs/diary.md) for the teacher to edit and post. Nothing
  posts by itself.
- **Feedback on writing:** the teacher photographs or types a student's essay (Bangla or
  English) and picks a rubric (content, organisation, language, spelling); the feedback is a
  short list per rubric line, a suggested mark the teacher can change, and two sentences for the
  student. A class set goes in one job and is ready later the same day (half price at the
  provider, see the cost notes).
- **Screens:** `/ai/teacher` with three tabs (questions, lesson plan, writing); results in a
  "my AI work" list.
- **API:** `POST /ai/jobs` (kind, input), `GET /ai/jobs`, `GET /ai/jobs/:id`.
- **Table:** `ai_jobs` (institute, user, kind, status QUEUED / RUNNING / DONE / FAILED, input
  reference, output `jsonb`, the provider's batch id, cost, created, finished).
- **Copyright (AI-11):** a teacher may use the institute's own material and NCTB textbooks for
  teaching; whether pasting textbook text into an AI service is allowed is for the lawyer
  [to verify].
- **Tier B** (once part 0 exists). **Size L.**

## Part 3. The student tutor

- **Practice spaces (teacher-made):** a teacher opens a space for a section and subject: the title,
  the material (text, or photographed pages), the goals ("solve linear equations"), the help level
  (hints only; or hints and a worked example of a _different_ problem), the dates it is open and
  a daily turn limit per student. Nothing outside the material is in scope; off-topic questions
  get a polite "ask your teacher".
- **Hints, not answers:** the tutor asks what the student tried, points to the step that went
  wrong and gives the next small hint. It does not give the final answer to a question that looks
  like homework or an exam item. A teacher's instruction cannot raise the help level above the
  space's setting.
- **Who opens it (AI-12):** the guardian's account, choosing the child (as the diary does today:
  HW-12, no student logins). The guardian sees every conversation of their child.
- **Teacher monitoring:** per space, who used it, how many turns, the topics that needed most
  hints, and each conversation in full. A safety flag (bullying, self-harm words, personal data
  shared) shows the conversation to the class teacher at once; the tutor answers such messages
  with a fixed safe message and the institute's contact, not with advice.
- **Consent:** a guardian turns the tutor on per child once, after a short Bangla explanation
  (what is sent, to whom, how long it is kept). No consent, no tutor. No profiling, ranking or
  advertising of children from tutor data (the data protection law's rule for minors; AI-10).
- **Screens:** `/ai/tutor/spaces` (TEACHER: create, monitor), the tutor on the guardian's child page
  (`/children/[id]/tutor`), the consent sheet.
- **API:** spaces CRUD (TEACHER of that section and subject, OWNER, ADMIN),
  `POST /me/children/:studentId/tutor/:spaceId/messages` (streamed; the guardian must be linked to
  the child and the child enrolled in the space's section), monitoring reads.
- **Tables:** `tutor_spaces`, `tutor_sessions` (space, student, the guardian who opened it),
  `tutor_messages` (kept to the end of the academic year, then deleted, AI-9), `tutor_consents`
  (student, guardian, given at, withdrawn at; no DELETE).
- **Tier C** (children's data and consent; the CTO reviews the guardian-child checks). **Size L.**

## Part 4. Photo to data

The model reads the photo; **people check before anything is saved**. Every result opens in a
screen that already exists, so the normal validation, permission checks and audit log apply.

- **Handwritten mark sheets:** on a marks sheet (`/exams/sheet?...`), "ছবি থেকে" takes one or two
  photos of the paper list. The job returns roll → marks per part, with an "unsure" flag per
  cell. The grid fills those cells in a highlighted colour with the photo beside it; the server
  also flags rolls not on the sheet, duplicates and marks above the part's full marks. The
  teacher checks and saves with the existing save; nothing is saved by the job.
- **Admission forms:** a photo of a filled paper form opens the existing admission application
  form pre-filled (names in Bangla and English, parents, date of birth, phone, birth registration
  number, previous school); the office checks and submits.
- **Student lists:** a photo or PDF of a register becomes rows in the existing student import
  preview (`apps/api/src/imports`), with the same checks as a spreadsheet import.
- **Photos:** go through the existing image checks (`ImageService`: type, size, EXIF removed) and
  are kept 7 days for the person to compare, then deleted (AI-9): a new `stored_files` kind,
  `AI_SCAN`.
- **API:** `POST /ai/jobs` with kind `SCAN_MARKS` / `SCAN_ADMISSION` / `SCAN_STUDENTS`.
- **Tables:** none beyond part 2's `ai_jobs` (and the new file kind's CHECK).
- **Quality first:** before release, an eval set of real (anonymised) sheets from pilot schools:
  handwritten Bangla digits, cut and crossed-out numbers, phone photos in poor light. The release
  bar (AI-6): at least 98 % of cells right, and every wrong cell either flagged unsure or caught
  by the server checks.
- **Tier B** (once part 0 exists). **Size L.**

## Models and cost notes

**Prices** (Anthropic's list prices in US$ per million tokens, as of November 2026; recheck before
setting Jantrik's price):

| Model                                   | Input | Output | Cached input read |
| --------------------------------------- | ----- | ------ | ----------------- |
| Claude Opus 5.5 (`claude-opus-5-5`)     | 4.00  | 20.00  | 0.20              |
| Claude Sonnet 5.5 (`claude-sonnet-5-5`) | 2.00  | 10.00  | 0.10              |
| Claude Haiku 5.5 (`claude-haiku-5-5`)   | 0.10  | 0.50   | about 0.01        |

- **Batch jobs are half price** (results within 24 hours, usually much sooner): question sets,
  a class set of feedback, many scanned sheets. Chat and single items run at once at full price.
- **Prompt caching:** the fixed part of each request (instructions, tool list, the help page, a
  tutor space's material) is cached; a cached read costs 5 % of normal input on Opus and Sonnet.
  The fixed part must come first and contain nothing institute-specific.
- **Bangla costs more tokens** than the same text in English. The estimates below assume Bangla;
  measure with the token-counting endpoint on real samples before setting a price.
- **Thinking:** Opus 5.5 always thinks a little (it cannot be switched off); low effort for chat
  and help, medium for questions and photos. Thinking is billed as output and is in the estimates.

**Cost of one use**, estimated, in taka (at ৳120 = US$1 [to verify]):

| Use                                       | Assumed tokens (in / out)        | Opus 5.5 | Sonnet 5.5 | Haiku 5.5 |
| ----------------------------------------- | -------------------------------- | -------- | ---------- | --------- |
| Help answer (1a)                          | 5,000 cached + 1,000 / 500       | ৳1.80    | ৳0.90      | ৳0.05     |
| Data question or action (1b, 1c; 3 turns) | 3 × (6,000 cached + 2,000 / 400) | ৳6.20    | ৳3.10      | ৳0.17     |
| 10 MCQ + 2 CQ from a chapter (2)          | 7,500 / 6,000                    | ৳18      | ৳9         | ৳0.48     |
| Lesson plan or diary draft (2)            | 2,000 / 1,500                    | ৳4.60    | ৳2.30      | ৳0.12     |
| Feedback on one essay photo (2; batch)    | 2,600 / 800, half price          | ৳1.55    | ৳0.80      | ৳0.04     |
| One tutor turn (3)                        | 4,000 cached + 1,500 / 300       | ৳1.50    | ৳0.77      | ৳0.04     |
| One mark-sheet photo, 40 rows (4)         | 5,700 / 2,000                    | ৳7.60    | ৳3.70      | ৳0.19     |

**Per student per month**, an example school: 500 students, 25 teachers, 5 office staff, a busy
month (office: 6 data questions or actions a day each; each teacher: 2 question sets, 15 drafts,
30 essays; 30 % of students use the tutor, 40 turns each; 60 mark-sheet photos):

| Part             | Opus 5.5 | Sonnet 5.5 | Haiku 5.5 |
| ---------------- | -------- | ---------- | --------- |
| Office assistant | ৳4,100   | ৳2,050     | ৳110      |
| Teacher AI       | ৳3,800   | ৳1,900     | ৳100      |
| Student tutor    | ৳9,000   | ৳4,600     | ৳240      |
| Photo to data    | ৳460     | ৳220       | ৳11       |
| **Total**        | ৳17,400  | ৳8,800     | ৳460      |
| **Per student**  | **৳35**  | **৳18**    | **৳1**    |

The tutor is half the cost; its daily turn limit is the main lever. The free help cap (100
answers) costs Jantrik at most about ৳180 per institute per month on Opus 5.5, ৳5 on Haiku 5.5.
Which model each part uses is the owner's call after the eval (AI-3); the price follows from it
(AI-7).

## Data protection

- **A new sub-processor:** Anthropic (the model provider) goes into Annex B of the data custody
  agreement (docs/legal/school-data-custody-agreement.md): what it handles (questions, the data
  tools return, photos, tutor conversations), where (outside Bangladesh), and its retention under
  its commercial terms [to verify with the lawyer, with the current terms: no training on API
  data, the retention period]. An institute turns AI on only after its owner accepts that annex
  change.
- **Children:** the tutor needs the guardian's consent per child (part 3). Photo to data and
  teacher feedback handle children's names and marks for the institute's own purpose (as the rest
  of Jantrik does); the lawyer confirms whether that needs more than the existing agreement.
- **Less out:** trimmed tool results (1b), no phone numbers or ids that are not needed, photos
  deleted after 7 days, conversations after 30 days (AI-9).
- **The privacy policy** and the help pages say plainly which features send data to the AI
  service.

## Build order (default)

0 (gateway and meter, with the eval set) → 1a (explain this screen, free) → 4 (photo to data,
mark sheets first: the clearest time saved) → 2 (teacher AI) → 1b → 1c → 3 (the tutor, last: the
most care and the most cost). The user guide (docs/plans/user-guide.md) must have its pages for
the most used screens before 1a ships.

## Decisions for the owner (decided 17 Dec 2026)

Every default below was approved on 17 Dec 2026, except AI-3, which the owner changed; AI-3 is
written as decided.

- **AI-0. When.** Default: after Phase 1 launches (CLAUDE.md keeps the AI tutor out of Phase 1);
  part 0 and the eval set may start earlier, with no institute using it.
- **AI-1. One module.** Default: one paid module `AI` for parts 1b, 1c, 2, 3 and 4; part 1a is
  free in CORE with a cap.
- **AI-2. Free help cap.** Default: 100 AI answers per institute per month; help pages unlimited.
- **AI-3. Which model.** Decided (changed from the default): Claude Opus 5.5 is used only for
  the eval. The trial and production use, for each part, the cheapest model (Haiku 5.5, Sonnet
  5.5 or Opus 5.5) that passes that part's eval on Bangla samples, and a part goes live on a model
  only with the owner's sign-off for that part. (The default was Opus 5.5 for every part during
  the trial too.)
- **AI-4. Running tools as the user.** Default: each tool is an ordinary HTTP request to our own
  API with the user's own access token, so every existing check applies unchanged (no new
  permission code).
- **AI-5. First actions.** Default: drafts and easy-to-undo writes only (notice draft, diary
  entry, attendance draft, a note, a leave request). Never money, deleting, users and roles,
  promotion, publishing or SMS in the first release.
- **AI-6. Photo quality bar.** Default: 98 % of cells right on the eval set, every miss flagged or
  caught by the checks.
- **AI-7. Allowance and limits.** Default: the per-student monthly allowance and the price are set
  by the owner after the eval (the build ships at price 0, nothing on sale, pilot institutes only,
  as the self-serve plan does for modules); per-user daily limits: staff 50 data questions,
  teachers 20 jobs, a student 30 tutor turns.
- **AI-8. When the pool runs out.** Default: paid features stop until the 1st; a top-up the owner
  buys comes later.
- **AI-9. Keeping data.** Default: assistant conversations 30 days; scan photos 7 days; tutor
  conversations to the end of the academic year; usage and the action list for good.
- **AI-10. Tutor rules.** Default: hints only, no final answers to homework-like questions, no
  profiling or ranking of children, safety words alert the class teacher.
- **AI-11. Textbook text.** Default: teachers may paste or photograph chapters for their own
  classes, pending the lawyer's answer [to verify].
- **AI-12. Who opens the tutor.** Default: the guardian's account with the child picker (no
  student logins, as HW-12); student logins only if the owner asks later (an auth change, Tier C).
- **AI-13. Trial.** Default: 30 days, once per institute, with a quarter of the normal allowance,
  turned on by a platform admin or, after the self-serve plan's billing ships, by the owner on
  `/billing`.
