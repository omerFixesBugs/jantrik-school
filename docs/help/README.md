# Help pages (user guide)

Short Bangla help pages, one per screen or group of screens: what staff and guardians read on a
screen, and the only knowledge of the AI assistant's "explain this screen" part. The plan, with
the owner's decisions, is [docs/plans/user-guide.md](../plans/user-guide.md).

**Status (17 Dec 2026):** the first 17 pages and the glossary were written from the code and the
app's Bangla text, and a script checked every quoted name, route and link against current main.
Unlike the plan's rule, they have not yet been walked through in the running app (bn, 390 px,
the demo school). The help button (23 Dec 2026) shows them with the draft label until each is
walked through and marked `verified`.

## Rules (short)

- **Files:** `bn/<page>.md` (English later in `en/`), plus `bn/glossary.md`.
- **Front matter:** `title`, `routes` (the screens the page covers; quote a route with brackets, `'/students/[id]'`), `roles`, `module`, `updated`, and `verified` once checked (below).
- **`verified: YYYY-MM-DD`** (optional): the day a person walked the page through in the running
  app (bn, 390 px, the demo school) and found every step true. Without it the page is a draft, and
  the app shows "খসড়া — এখনও যাচাই করা হয়নি" above it. When a screen's steps change, the PR that
  updates the page removes the field until the page is walked through again.
- **Five parts, in this order** (leave out a part with nothing to say): `## এই পাতায় কী করা যায়`,
  `## কারা দেখতে পান`, `## ধাপে ধাপে` (at most three tasks, at most seven steps each),
  `## সমস্যা হলে`, `## আরও দেখুন`.
- **At most about 400 words**: two or three scrolls on a phone.
- **Plain spoken Bangla**, "আপনি", one action per step.
- **Names in “quotes” exactly as on the screen** (from `apps/web/messages/**/*.bn.json`).
- **Digits as the app shows them:** Bangla digits for counts, dates and money; ASCII for phone
  numbers, roll numbers, student codes and other ids.
- **Words that differ by institute** (শাখা or ব্যাচ): the default word, with the note "(আপনার
  প্রতিষ্ঠানে নাম আলাদা হতে পারে, যেমন ‘ব্যাচ’)" once per page. Never "if you are a madrasa…";
  say "if the module is on".
- **Only what the screen does today.** No plans, no "coming soon", no screenshots.
- **Examples use the demo school** (শাপলা উচ্চ বিদ্যালয়) and its made-up names.
- **When a screen changes,** the PR that changes its steps updates its page and the `updated`
  date.

## In the app (the "?" button)

- **Where:** a "?" in the top bar, right after the screen's title, on every screen whose route is
  in a page's `routes` (accessible name "সাহায্য" / "Help"). Under 390 px it leaves the bar (the
  title keeps its room) and the user menu's "সাহায্য" opens it instead. It opens the page in a
  sheet: full height and width on a phone, a 512 px panel on a desk, with a close button and Escape.
- **Routes are screens:** each route in `routes` must be a screen of the app, written as its folder
  is (`'/students/[id]'`, a `page.tsx` under `apps/web/src/app`); any other stops the build.
- **Build step:** `apps/web/scripts/build-help.mjs` runs before `next dev` and `next build`
  (`predev`, `prebuild`; by hand: `pnpm --filter @jantrik/web help:build`). It writes each page as
  `apps/web/public/help/bn/<page>.json` and a route index, `index.json`: each route in `routes` →
  its page, and each other screen that such a route would also match (`/students/import` beside
  `/students/[id]`) → no page, so that screen shows no "?" rather than the wrong page. Both are
  git-ignored. A page it cannot read (no front matter or title, a bad date, a route on two pages or
  on no screen, the name `index`) stops `next build`; before `next dev` it is reported and left
  out, and the other pages are written. In `pnpm dev`, run it again (or restart) after editing a
  page.
- **What it understands:** `##` and `###` headings, paragraphs, numbered and bulleted lists,
  `**bold**`, a link to another help page (`[শব্দের মানে](glossary.md)`, opened in the sheet with
  "আগের পাতা" to go back) and a link to a screen (`[হাজিরা](/attendance)`, which goes there and
  closes the sheet; plain path segments only, the rule in `apps/web/src/lib/help/screen-link.mjs`).
  Everything else is shown as plain text: HTML (never run), tables, quotes, code, `#` or `####`
  headings, nested lists (flattened), and any other link (a website, `javascript:`, `/.//x`). The unit test over these pages (`apps/web/scripts/help-markdown.test.mjs`) fails
  on any of them, so a page with one fails CI.
- **Drawn safely:** the sheet builds React elements from the JSON tree; no page text is ever
  inserted as HTML (`react/no-danger` is an error in the help code).
- **Cost:** the shell grows by about 1.2 KB compressed (the button, the menu item and the
  matcher). The route index (about 1 KB, 0.35 KB compressed) is fetched once per page load, by the
  institute app's frame only (never on the login, platform or institute picker pages), and never
  retried: any failure is final and quiet, the screen just has no "?". A failed answer's body is
  cancelled, not left unread (an unread body keeps its request open in Chromium, and the e2e
  suite's `networkidle` with it: the not-found page of a server without the pages). The
  sheet's code and a page's JSON (5 to 13 KB, a few KB compressed) load only when "?" is pressed
  (the code also when a pointer or focus reaches it).
- **English:** the sheet shows the Bangla page with a note that the English page is not written
  yet (UG-2).
- **Not yet:** the footer "এই পাতা কাজে লাগেনি?" waits for the AI assistant. The production image
  does not carry the pages yet: its build leaves `docs/` out of the Docker context and its web
  stage does not copy `apps/web/public` (both Tier C files); until they change, the index there is
  a 404 and no screen shows the "?" (as in CI's proxy run; `e2e/help.spec.ts` covers that path).

## Pages

| Page                                              | Screens                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [মাসিক রেজিস্টার](bn/attendance-register.md)      | `/attendance/register`                                                                                  |
| [হাজিরা নেওয়া](bn/attendance-take.md)            | `/attendance`                                                                                           |
| [আজকের হাজিরা](bn/attendance-today.md)            | `/attendance/today`                                                                                     |
| [ড্যাশবোর্ড](bn/dashboard.md)                     | `/dashboard`                                                                                            |
| [ওএমআর শিট](bn/exam-omr.md)                       | `/exams/[id]/omr`, `/exams/[id]/omr/print`                                                              |
| [একটি পরীক্ষা](bn/exams-exam.md)                  | `/exams/[id]`                                                                                           |
| [নম্বর দেওয়া](bn/exams-marks-entry.md)           | `/exams/[id]/sheet`, `/exams/[id]/sheet/blank`                                                          |
| [রিপোর্ট কার্ড](bn/exams-report-cards.md)         | `/exams/[id]/report-cards`                                                                              |
| [টেবুলেশন শিট](bn/exams-tabulation.md)            | `/exams/[id]/tabulation`                                                                                |
| [পরীক্ষা ও ফলাফল](bn/exams.md)                    | `/exams`                                                                                                |
| [ফি আদায় ও রসিদ](bn/fees-collect.md)             | `/fees`, `/fees/receipts/[id]`                                                                          |
| [ফি-র রিপোর্ট](bn/fees-reports.md)                | `/fees/reports`                                                                                         |
| [শিক্ষার্থীর ফি-র হিসাব](bn/fees-student.md)      | `/fees/students/[id]`                                                                                   |
| [শব্দের মানে](bn/glossary.md)                     | (all screens)                                                                                           |
| [সন্তানের ফি ও বেতন](bn/guardian-fees.md)         | `/children/[id]/fees`, `/children/[id]/fees/pay/[intentId]`, `/children/[id]/fees/receipts/[paymentId]` |
| [সন্তানের পরীক্ষার ফলাফল](bn/guardian-results.md) | `/children/[id]/results`, `/children/[id]/results/[ecId]`                                               |
| [নতুন শিক্ষার্থী ভর্তি](bn/students-new.md)       | `/students/new`                                                                                         |
| [শিক্ষার্থীর প্রোফাইল](bn/students-profile.md)    | `/students/[id]`                                                                                        |
| [শিক্ষার্থীর তালিকা](bn/students.md)              | `/students`                                                                                             |
| [ওয়েবসাইট](bn/website.md)                        | `/website`, `/website/pages/[kind]`, `/website/posts`, `/website/gallery`, `/website/settings`          |
