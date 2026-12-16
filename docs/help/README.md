# Help pages (user guide)

Short Bangla help pages, one per screen or group of screens: what staff and guardians read on a
screen, and the only knowledge of the AI assistant's "explain this screen" part. The plan, with
the owner's decisions, is [docs/plans/user-guide.md](../plans/user-guide.md).

**Status (17 Dec 2026):** the first 17 pages and the glossary were written from the code and the
app's Bangla text, and a script checked every quoted name, route and link against current main.
Unlike the plan's rule, they have not yet been walked through in the running app (bn, 390 px,
the demo school); do that before the help button shows them.

## Rules (short)

- **Files:** `bn/<page>.md` (English later in `en/`), plus `bn/glossary.md`.
- **Front matter:** `title`, `routes` (the screens the page covers; quote a route with brackets, `'/students/[id]'`), `roles`, `module`, `updated`.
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

## Pages

| Page                                              | Screens                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [মাসিক রেজিস্টার](bn/attendance-register.md)      | `/attendance/register`                                                                                  |
| [হাজিরা নেওয়া](bn/attendance-take.md)            | `/attendance`                                                                                           |
| [আজকের হাজিরা](bn/attendance-today.md)            | `/attendance/today`                                                                                     |
| [ড্যাশবোর্ড](bn/dashboard.md)                     | `/dashboard`                                                                                            |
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
