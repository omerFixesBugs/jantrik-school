# User guide: a short Bangla help page per screen (plan)

**Status:** decided by the owner on 17 Dec 2026: every default approved (UG-1 to UG-7). The help
pages themselves are docs (Tier A); the in-app help
button is a small Tier B UI change.

**Why:** staff learn a screen from a page they can open on that screen, in Bangla, in a minute.
The same pages are the only knowledge of the AI assistant's "explain this screen" part
(docs/plans/jantrik-ai.md, 1a), so what the guide says is what the assistant says.

| Part                          | What it gives                                                         | Tier | Size                       |
| ----------------------------- | --------------------------------------------------------------------- | ---- | -------------------------- |
| 1. The pages (writing)        | one Markdown page per screen or group of screens, Bangla first        | A    | L (in batches of about 10) |
| 2. The checks                 | every screen has a page; quoted button names exist in the app's text  | A    | S                          |
| 3. The help button in the app | "?" on each screen opens its page in a sheet, loaded only when opened | B    | M                          |

## Where the pages live and how each looks

- **Files:** `docs/help/bn/<page>.md` (English later in `docs/help/en/`, UG-2), plus
  `docs/help/bn/glossary.md` and `docs/help/README.md` (these rules, short).
- **Front matter** names the screens a page covers, so the checks and the app can find it:

  ```markdown
  ---
  title: শিক্ষার্থীর প্রোফাইল
  routes: ['/students/[id]']
  roles: [OWNER, ADMIN, TEACHER, ACCOUNTANT]
  module: CORE
  updated: 2026-12-15
  ---
  ```

- **The same five parts on every page**, in this order (a part with nothing to say is left out):
  1. `## এই পাতায় কী করা যায়`: one to three sentences.
  2. `## কারা দেখতে পান`: the roles, what each sees differently, and the module it needs.
  3. `## ধাপে ধাপে`: one `###` per main task (at most three tasks), numbered steps, at most seven
     steps each.
  4. `## সমস্যা হলে`: the questions people really ask, each with a short answer ("“জমা দিন” বোতাম
     কাজ করছে না" → why, and what to do).
  5. `## আরও দেখুন`: links to related help pages.
- **Length:** at most about 400 words, so a page reads on a phone in two or three scrolls and
  costs the assistant about 1,500 tokens.

## Writing rules

- **Plain spoken Bangla** (চলিত), "আপনি", short sentences, one action per step.
- **Button, tab and field names exactly as on the screen**, in “quotes” (from
  `apps/web/messages/bn.json`, which the check in part 2 compares against).
- **Digits as the app shows them:** Bangla digits for counts, dates, times and money; ASCII for
  phone numbers, roll numbers, student codes and other ids (CLAUDE.md conventions).
- **Labels that differ by institute** (শাখা or ব্যাচ, শ্রেণি or কোর্স): write the default word and
  add once per page "(আপনার প্রতিষ্ঠানে নাম আলাদা হতে পারে, যেমন ‘ব্যাচ’)". Never "if you are a
  madrasa…": say "if the Hifz module is on" instead (rule 2: no institute-type logic, here in
  words).
- **Only what the screen does today.** The writer opens the screen in the app (bn, 390 px, the
  demo school) and follows every step before the page is merged. No plans, no "coming soon".
- **Examples use the demo school** (শাপলা উচ্চ বিদ্যালয়, its classes and its made-up names),
  never real people.
- **No screenshots** in the first version (UG-3): they go stale with every design change and
  double the work; the steps name what to tap instead.
- **When a screen changes,** the PR that changes its steps updates its help page and the
  `updated` date (written into `docs/help/README.md`; the check in part 2 catches new screens,
  not changed steps).

## The glossary

`docs/help/bn/glossary.md`: one line per word staff meet in the app, with what it means in Jantrik:
শিক্ষাবর্ষ, শ্রেণি, শাখা, রোল, স্টুডেন্ট কোড, অভিভাবক, খসড়া, জমা, লক, প্রকাশ, বকেয়া, ছাড়,
জরিমানা, রসিদ, ফি খাত, পরীক্ষার অংশ (CQ, MCQ, ব্যবহারিক), গ্রেড, জিপিএ, টেবুলেশন, প্রমোশন, মডিউল,
and so on. The assistant always gets the glossary with the page.

## Part 2. The checks (Tier A, size S)

A script, `scripts/check-help.mjs`, run in CI with the other checks:

- **Every screen has a page:** each `page.tsx` route under `apps/web/src/app` appears in exactly
  one page's `routes`, except the exempt list: redirects (`/`, `/sections`) and the platform admin's
  screens (UG-5). Print pages are listed in their parent's page.
- **Quoted names exist:** each “…” in a page is a value somewhere in `bn.json` (or is listed in the
  page's `allowQuotes` front matter for the rare quoted example that is not a label).
- **Links work:** every link to another help page or `/route` exists.
- Until the pages are written, the first check runs in report mode (it lists missing pages and
  passes); it becomes strict once the P1 and P2 pages exist (UG-6).

## Part 3. The help button in the app (Tier B, size M)

- A "?" button in each screen's header opens a sheet with that screen's page (the route → page
  map comes from the front matter). On a phone the sheet is full height with a close button.
- **No cost to the page's size:** a build step turns the Markdown into small JSON files under
  `apps/web/public/help/bn/` (a restricted Markdown: headings, lists, bold, links), and the sheet
  fetches the one it needs when opened. Nothing is added to any screen's bundle (the dashboard
  budget stays as it is).
- The sheet's footer: "এই পাতা কাজে লাগেনি?" opens the AI assistant (when that exists) or shows
  the institute's support contact.
- English: the sheet shows the Bangla page with a note until the English page exists (UG-2).
- **Tests:** a unit test of the converter; one Playwright check that "?" on `/attendance/today`
  opens its page at 390 px.
- **Owner's decision (23 Dec 2026):** the "?" button shows on each screen that has a page and
  opens its Bangla page from `docs/help/bn`. Until the page is marked verified, the sheet shows a
  visible label "খসড়া — এখনও যাচাই করা হয়নি" ("Draft — not yet checked"). A page is marked
  verified by an optional front-matter field, `verified: YYYY-MM-DD`: the day a person walked the
  page through in the running app (bn, 390 px, the demo school). No field means draft. The footer
  above waits until the assistant exists.
- **As built (#187):** the shell grows by 1.2 KB gzip (the button, the menu item and the route
  matcher); the sheet's code and each page's content stay on demand.

## As the AI assistant's knowledge

- For "explain this screen" the assistant gets: the current screen's page, the glossary, and the
  pages under its `আরও দেখুন`. Nothing else: no code, no data (jantrik-ai.md 1a).
- The pages are the same for every institute, so they are the cached part of each request (cheap
  to send again); the user's question comes after them.
- Answers cite the page's section ("ধাপে ধাপে → নম্বর জমা দেওয়া"), so a wrong answer is traced to
  a page to fix.

## The screens

202 routes today (`page.tsx` under `apps/web/src/app`, the blank marks sheet included). Priority:
**P1** most used, written first; **P2** used every week or every term; **P3** occasional or only
with a module most institutes do not use. Print screens are in their parent's page.

### Sign-in and start (11 routes, 6 pages)

| Route(s)                                | Help page             | Who                     | P   |
| --------------------------------------- | --------------------- | ----------------------- | --- |
| `/login`, `/select-institute`           | `sign-in.md`          | everyone                | P1  |
| `/account/password`                     | `account-password.md` | staff                   | P2  |
| `/setup/welcome`                        | `setup-welcome.md`    | owner (first run)       | P1  |
| `/apply/[slug]`, `/apply/[slug]/status` | `admission-apply.md`  | guardians (public form) | P2  |
| `/v`, `/v/[code]`                       | `document-verify.md`  | anyone (QR check)       | P3  |
| `/demo`, `/demo/inbox`                  | `demo.md`             | demo visitors           | P3  |

### Dashboard (1 route, 1 page)

| Route        | Help page      | Who                                           | P   |
| ------------ | -------------- | --------------------------------------------- | --- |
| `/dashboard` | `dashboard.md` | everyone (office, teacher and guardian views) | P1  |

### Students and staff (7 routes, 7 pages)

| Route                 | Help page               | Who          | P   |
| --------------------- | ----------------------- | ------------ | --- |
| `/students`           | `students.md`           | staff        | P1  |
| `/students/[id]`      | `students-profile.md`   | staff        | P1  |
| `/students/new`       | `students-new.md`       | owner, admin | P1  |
| `/students/import`    | `students-import.md`    | owner, admin | P2  |
| `/students/exports`   | `students-exports.md`   | owner, admin | P2  |
| `/students/attention` | `students-attention.md` | owner, admin | P2  |
| `/staff`              | `staff.md`              | owner, admin | P2  |

### Attendance (9 routes, 7 pages)

| Route                                                                             | Help page                | Who              | P   |
| --------------------------------------------------------------------------------- | ------------------------ | ---------------- | --- |
| `/attendance`                                                                     | `attendance-take.md`     | teachers, office | P1  |
| `/attendance/today`                                                               | `attendance-today.md`    | office, head     | P1  |
| `/attendance/register`                                                            | `attendance-register.md` | office, teachers | P1  |
| `/attendance/students/[id]`                                                       | `attendance-student.md`  | staff            | P2  |
| `/attendance/settings`                                                            | `attendance-settings.md` | owner, admin     | P2  |
| `/attendance/staff`                                                               | `attendance-staff.md`    | owner, admin     | P2  |
| `/attendance/devices`, `/attendance/devices/import`, `/attendance/devices/people` | `attendance-devices.md`  | owner, admin     | P3  |

### Fees (22 routes, 13 pages)

| Route(s)                                                  | Help page                 | Who                      | P   |
| --------------------------------------------------------- | ------------------------- | ------------------------ | --- |
| `/fees`, `/fees/receipts/[id]`                            | `fees-collect.md`         | accountant, office       | P1  |
| `/fees/students/[id]`                                     | `fees-student.md`         | accountant, office       | P1  |
| `/fees/reports`                                           | `fees-reports.md`         | owner, admin, accountant | P1  |
| `/fees/reminders`                                         | `fees-reminders.md`       | owner, admin, accountant | P2  |
| `/fees/closing`                                           | `fees-closing.md`         | accountant, collectors   | P2  |
| `/fees/submissions`                                       | `fees-submissions.md`     | owner, accountant        | P2  |
| `/fees/online-payments`, `/fees/online-payments/review`   | `fees-online-payments.md` | owner, accountant        | P2  |
| `/fees/setup`, `/fees/setup/heads`, `/fees/setup/amounts` | `fees-setup.md`           | owner, admin             | P2  |
| `/fees/setup/terms`                                       | `fees-setup-terms.md`     | owner, admin             | P2  |
| `/fees/setup/concessions`, `/fees/setup/siblings`         | `fees-concessions.md`     | owner, admin             | P2  |
| `/fees/setup/collectors`                                  | `fees-collectors.md`      | owner                    | P2  |
| `/fees/setup/numbers`                                     | `fees-receipt-numbers.md` | owner                    | P3  |
| `/fees/setup/online-payments`                             | `fees-setup-online.md`    | owner                    | P3  |

### Exams and results (19 routes, 14 pages)

| Route(s)                                                                                                   | Help page               | Who                         | P   |
| ---------------------------------------------------------------------------------------------------------- | ----------------------- | --------------------------- | --- |
| `/exams`                                                                                                   | `exams.md`              | staff                       | P1  |
| `/exams/[id]`                                                                                              | `exams-exam.md`         | owner, admin, teachers      | P1  |
| `/exams/[id]/sheet`, `/exams/[id]/sheet/blank`                                                             | `exams-marks-entry.md`  | teachers                    | P1  |
| `/exams/[id]/tabulation`                                                                                   | `exams-tabulation.md`   | owner, admin, class teacher | P1  |
| `/exams/[id]/report-cards`                                                                                 | `exams-report-cards.md` | owner, admin, class teacher | P1  |
| `/exams/[id]/marksheets`                                                                                   | `exams-marksheets.md`   | owner, admin                | P2  |
| `/exams/[id]/remarks`                                                                                      | `exams-remarks.md`      | class teachers              | P2  |
| `/exams/[id]/admit-cards`                                                                                  | `exams-admit-cards.md`  | owner, admin                | P2  |
| `/exams/[id]/seats`                                                                                        | `exams-seats.md`        | owner, admin                | P2  |
| `/exams/[id]/invigilation`                                                                                 | `exams-invigilation.md` | owner, admin                | P3  |
| `/exams/setup`                                                                                             | `exams-setup.md`        | owner, admin                | P2  |
| `/exams/assessments`                                                                                       | `exams-assessments.md`  | teachers                    | P2  |
| `/exams/boards`, `/exams/boards/print`, `/exams/boards/years/[id]`, `/exams/boards/years/[id]/[marhalaId]` | `exams-boards.md`       | owner, admin                | P3  |
| `/children/[id]/results`, `/children/[id]/results/[ecId]`                                                  | `guardian-results.md`   | guardians                   | P1  |

### Guardian's child pages (10 routes, 7 pages; results above)

| Route(s)                                                                                                | Help page                 | Who       | P   |
| ------------------------------------------------------------------------------------------------------- | ------------------------- | --------- | --- |
| `/children/[id]/fees`, `/children/[id]/fees/pay/[intentId]`, `/children/[id]/fees/receipts/[paymentId]` | `guardian-fees.md`        | guardians | P1  |
| `/children/[id]/diary`                                                                                  | `guardian-diary.md`       | guardians | P2  |
| `/children/[id]/routine`                                                                                | `guardian-routine.md`     | guardians | P2  |
| `/children/[id]/documents`                                                                              | `guardian-documents.md`   | guardians | P3  |
| `/children/[id]/hifz`, `/children/[id]/hifz/month`                                                      | `guardian-hifz.md`        | guardians | P3  |
| `/children/[id]/lesson-eval`                                                                            | `guardian-lesson-eval.md` | guardians | P3  |
| `/me/payslips`, `/me/payslips/[id]`                                                                     | `my-payslips.md`          | staff     | P3  |

### Diary and routine (9 routes, 6 pages)

| Route(s)                          | Help page                | Who               | P   |
| --------------------------------- | ------------------------ | ----------------- | --- |
| `/diary`, `/diary/week`           | `diary.md`               | teachers          | P2  |
| `/diary/overview`                 | `diary-overview.md`      | owner, admin      | P2  |
| `/diary/check/[id]`               | `diary-check.md`         | teachers          | P3  |
| `/routine`, `/routine/print`      | `routine.md`             | everyone on staff | P2  |
| `/routine/edit`, `/routine/setup` | `routine-edit.md`        | owner, admin      | P2  |
| `/routine/substitutes`            | `routine-substitutes.md` | owner, admin      | P2  |

### Notices and messages (8 routes, 3 pages)

| Route(s)                                                         | Help page           | Who          | P   |
| ---------------------------------------------------------------- | ------------------- | ------------ | --- |
| `/notices`, `/notices/[id]`                                      | `notices.md`        | everyone     | P2  |
| `/notices/manage`, `/notices/manage/new`, `/notices/manage/[id]` | `notices-manage.md` | owner, admin | P2  |
| `/broadcasts`, `/broadcasts/new`, `/broadcasts/[id]`             | `broadcasts.md`     | owner, admin | P2  |

### Admission (6 routes, 4 pages)

| Route(s)                                                  | Help page                   | Who          | P   |
| --------------------------------------------------------- | --------------------------- | ------------ | --- |
| `/admission`, `/admission/cycles/[id]`                    | `admission.md`              | owner, admin | P2  |
| `/admission/applications`, `/admission/applications/[id]` | `admission-applications.md` | owner, admin | P2  |
| `/admission/applications/new`                             | `admission-new.md`          | owner, admin | P2  |
| `/admission/cycle-classes/[id]/test`                      | `admission-test.md`         | owner, admin | P3  |

### Documents (9 routes, 6 pages)

| Route(s)                                                       | Help page                   | Who          | P   |
| -------------------------------------------------------------- | --------------------------- | ------------ | --- |
| `/documents`                                                   | `documents.md`              | owner, admin | P2  |
| `/documents/tc/new`                                            | `documents-tc.md`           | owner, admin | P2  |
| `/documents/testimonials/new`, `/documents/testimonials/batch` | `documents-testimonials.md` | owner, admin | P2  |
| `/documents/id-cards`, `/documents/id-cards/print`             | `documents-id-cards.md`     | owner, admin | P2  |
| `/documents/register`, `/documents/register/print`             | `documents-register.md`     | owner, admin | P3  |
| `/documents/requests`                                          | `documents-requests.md`     | owner, admin | P3  |

### Staff leave (7 routes, 4 pages)

| Route(s)                                                      | Help page           | Who          | P   |
| ------------------------------------------------------------- | ------------------- | ------------ | --- |
| `/leave`, `/leave/apply`                                      | `leave.md`          | staff        | P2  |
| `/leave/requests`                                             | `leave-requests.md` | owner, admin | P2  |
| `/leave/register`, `/leave/register/[userId]`, `/leave/print` | `leave-register.md` | owner, admin | P3  |
| `/leave/types`                                                | `leave-types.md`    | owner        | P3  |

### Setup and the new year (18 routes, 13 pages)

| Route(s)                                     | Help page               | Who          | P   |
| -------------------------------------------- | ----------------------- | ------------ | --- |
| `/setup`, `/setup/profile`                   | `setup.md`              | owner, admin | P2  |
| `/setup/classes`                             | `setup-classes.md`      | owner, admin | P2  |
| `/setup/subjects`                            | `setup-subjects.md`     | owner, admin | P2  |
| `/setup/calendar`                            | `setup-calendar.md`     | owner, admin | P2  |
| `/setup/new-year`, `/setup/new-year/[runId]` | `setup-new-year.md`     | owner, admin | P2  |
| `/setup/shifts`                              | `setup-shifts.md`       | owner, admin | P3  |
| `/setup/departments`                         | `setup-departments.md`  | owner, admin | P3  |
| `/setup/groups`                              | `setup-groups.md`       | owner, admin | P3  |
| `/setup/labels`                              | `setup-labels.md`       | owner        | P3  |
| `/setup/student-code`                        | `setup-student-code.md` | owner        | P3  |
| `/setup/appearance`                          | `setup-appearance.md`   | owner        | P3  |
| `/setup/export`                              | `setup-export.md`       | owner        | P3  |
| `/setup/books`, `/setup/hifz`                | `setup-madrasa.md`      | owner, admin | P3  |

### Payroll (15 routes, 5 pages)

| Route(s)                                                                                                     | Help page              | Who               | P   |
| ------------------------------------------------------------------------------------------------------------ | ---------------------- | ----------------- | --- |
| `/payroll`, `/payroll/setup`                                                                                 | `payroll.md`           | owner, accountant | P3  |
| `/payroll/employees`, `/payroll/employees/[id]`                                                              | `payroll-employees.md` | owner, accountant | P3  |
| `/payroll/runs/[id]`, `/payroll/runs/[id]/sheet`, `/payroll/runs/[id]/print`, `/payroll/payslips/[id]/print` | `payroll-runs.md`      | owner, accountant | P3  |
| `/payroll/runs/[id]/bank-advice`, `/payroll/runs/[id]/wallet-list`, `/payroll/payouts`                       | `payroll-payouts.md`   | owner, accountant | P3  |
| `/payroll/advances`, `/payroll/advances/[id]`                                                                | `payroll-advances.md`  | owner, accountant | P3  |

### Accounts (13 routes, 5 pages)

| Route(s)                                                                                         | Help page                | Who               | P   |
| ------------------------------------------------------------------------------------------------ | ------------------------ | ----------------- | --- |
| `/accounts`, `/accounts/setup`, `/accounts/setup/opening`                                        | `accounts.md`            | owner, accountant | P3  |
| `/accounts/vouchers`, `/accounts/vouchers/new`, `/accounts/vouchers/[id]`                        | `accounts-vouchers.md`   | owner, accountant | P3  |
| `/accounts/transfer`                                                                             | `accounts-transfer.md`   | owner, accountant | P3  |
| `/accounts/reports`, `/accounts/reports/day-book`, `/accounts/reports/ledger`                    | `accounts-books.md`      | owner, accountant | P3  |
| `/accounts/reports/trial-balance`, `/accounts/reports/income-expense`, `/accounts/reports/funds` | `accounts-statements.md` | owner, accountant | P3  |

### Donations (17 routes, 6 pages)

| Route(s)                                                                                             | Help page               | Who               | P   |
| ---------------------------------------------------------------------------------------------------- | ----------------------- | ----------------- | --- |
| `/donations`, `/donations/setup`, `/donations/funds/[id]`                                            | `donations.md`          | owner, accountant | P3  |
| `/donations/receive`, `/donations/receipts`, `/donations/receipts/[id]`, `/donations/receipts/print` | `donations-receive.md`  | owner, accountant | P3  |
| `/donations/donors`, `/donations/books`, `/donations/books/[id]`                                     | `donations-donors.md`   | owner, accountant | P3  |
| `/donations/chanda`, `/donations/chanda/new`, `/donations/chanda/[id]`                               | `donations-chanda.md`   | owner, accountant | P3  |
| `/donations/disburse`, `/donations/transfer`                                                         | `donations-disburse.md` | owner, accountant | P3  |
| `/donations/closing`, `/donations/report`                                                            | `donations-report.md`   | owner, accountant | P3  |

### Boarding (9 routes, 3 pages)

| Route(s)                                                                                                                   | Help page           | Who          | P   |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------ | --- |
| `/boarding`, `/boarding/setup`, `/boarding/students/[id]`                                                                  | `boarding.md`       | owner, admin | P3  |
| `/boarding/meals`                                                                                                          | `boarding-meals.md` | owner, admin | P3  |
| `/boarding/bazar`, `/boarding/bazar/new`, `/boarding/bazar/month`, `/boarding/bazar/entries/[id]`, `/boarding/bazar/print` | `boarding-bazar.md` | owner, admin | P3  |

### Hifz and daily lessons (9 routes, 3 pages)

| Route(s)                                                             | Help page          | Who                    | P   |
| -------------------------------------------------------------------- | ------------------ | ---------------------- | --- |
| `/hifz`, `/hifz/week`, `/hifz/print/day`, `/hifz/print/week`         | `hifz.md`          | teachers               | P3  |
| `/hifz/overview`, `/hifz/students/[id]`, `/hifz/students/[id]/month` | `hifz-progress.md` | owner, admin, teachers | P3  |
| `/lesson-eval`, `/lesson-eval/print`                                 | `lesson-eval.md`   | teachers               | P3  |

### Not in the user guide (11 routes)

- `/` and `/sections`: they only redirect (to `/dashboard` and `/setup/classes`).
- The platform admin's 9 screens (`/platform/login`, `/platform`, `/platform/institutes`,
  `/platform/institutes/new`, `/platform/institutes/[id]`, `/platform/billing`,
  `/platform/usage`, `/platform/audit`, `/platform/settings`): Jantrik's own staff; they get an
  internal runbook instead (UG-5).

**Totals:** 189 routes in 112 help pages: 19 P1, 46 P2, 47 P3.

## Order and size

1. **P1 pages (19)** with the glossary and `docs/help/README.md`, first (dashboard, students,
   attendance, fees, exams and marks, results, sign-in). Tier A, about two PRs.
2. **Part 2 (the checks)** in report mode. Tier A, size S.
3. **Part 3 (the help button).** Tier B, size M.
4. **P2 pages (47)**, then the check becomes strict for P1 and P2 (UG-6). Tier A, in batches.
5. **P3 pages (47)** as their modules are sold. Tier A.

Writing takes about a day per 8 to 10 pages including checking each in the app: about two weeks
of work for all 113, spread over the coming months.

## Cost notes

- No paid service. The pages are text in the repo (about 113 × 3 KB); the app serves them as
  static files fetched on demand.
- For the AI assistant: a page with the glossary is about 3,000 to 5,000 tokens, sent as the
  cached part of each request (jantrik-ai.md cost notes).

## Decisions for the owner (decided 17 Dec 2026)

Every default below was approved on 17 Dec 2026.

- **UG-1. Where the pages live.** Default: `docs/help/bn/` in the repo (reviewed like code, used
  by both the app and the assistant), not a separate website or CMS.
- **UG-2. English.** Default: Bangla first; English pages after all P1 and P2 Bangla pages; until
  then the English app shows the Bangla page with a note.
- **UG-3. Screenshots.** Default: none in the first version.
- **UG-4. Who reviews.** Default: Claude writes and checks each page in the app; the owner (or a
  pilot school's office staff) reads the P1 pages once; the rest merge as Tier A after CI.
- **UG-5. The platform admin's screens.** Default: not in the user guide; an internal runbook in
  `docs/platform.md` instead.
- **UG-6. When the "every screen has a page" check becomes strict.** Default: once the P1 and P2
  pages exist; from then a new screen fails CI until its page (or an exemption) is added.
- **UG-7. Videos.** Default: none now; short screen recordings for the P1 tasks could come later
  if institutes ask.
