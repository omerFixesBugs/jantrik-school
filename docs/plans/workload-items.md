# Workload items that add tables: one-page plans (13 Dec 2026)

The second program's STEP 3 (the owner's list, 13 Dec 2026). These four items add tables, and item 2 also adds money. CLAUDE.md asks for an approved plan before any database change, so they wait here for the owner. The items that need no new table are built meanwhile: 1, 3, 4, 5, 7 and 10's marks import. Item 11 is built from its existing plan, [homework-diary.md](homework-diary.md) (HW2–HW4). Item 6 exists already (PY-19, the bank advice letter and its CSV).

Each item has a decisions table with defaults. **Approving a plan means its defaults, unless you change a row.**

## Item 2: TC and testimonial requests online, with the fee (Tier C: money)

**What exists:**
- The office issues TCs (a wizard: leaving, the dues check, then issue) and testimonials (board details typed at issue), OWNER/ADMIN only.
- Guardians pay dues online through the institute's own SSLCommerz, or at the counter.
- No due can be charged to one student by hand: dues come from fee heads by class.

**New:**
- **`document_requests` table:** tenant, student, kind (TC or TESTIMONIAL), status, requested by, details JSON (≤ 4 KB), the reject reason, the fee due, the issued document, and who decided and when. It gets the full RLS checklist and an exit classification.
- **Statuses:** REQUESTED → APPROVED (the fee charged, if any) → ISSUED. It may also become REJECTED (with a reason) or CANCELLED (by the guardian, while still REQUESTED). There is at most one open request per student and kind.
- **The guardian's side:** on the child's page, "Request a TC / testimonial". A TC asks for the reason and the new institute. A testimonial asks for the exam, the year, the roll and the registration number, which prefill the office's form. The guardian sees the status, the fee to pay (paid through the existing dues page), and "ready: collect from the office".
- **The office's side:** a "Requests" tab under Documents. Approve or reject. "Issue" opens the existing TC wizard or testimonial form, prefilled; issuing marks the request ISSUED.
- **The fee (the Tier C part):**
  - **Setting:** a fee per kind in the documents settings, with its fee head (an existing head, kind OTHER).
  - **Charging:** on approval, the fees module charges that one student once, through a new `FeeDuesService.chargeOnce`, with the period key `DOC:<request id>`. Dues generation, the ledger, receipts and voids treat it like any due.
  - **Rejection:** a rejected or withdrawn request cancels its unpaid due.
  - **The TC's own dues check:** unchanged, so the TC's fee is part of the balance it checks.

**PRs:**
- **DR-A:** requests without a fee. Tier B, review subagent.
- **DR-B:** the fee. Tier C, a draft for you.

| #    | Decision                                    | Default                                                                                     |
| ---- | ------------------------------------------- | ------------------------------------------------------------------------------------------- |
| DR-1 | Who may request                             | Any linked guardian of the student; staff never request for a family                         |
| DR-2 | How the paper reaches the family            | Printed, signed and collected at the office; no download for the guardian                    |
| DR-3 | When the fee is charged                     | At approval, so a rejected request never charges                                             |
| DR-4 | The fee when none is set                    | Free (0): a request is approved with nothing to pay                                          |
| DR-5 | Must the fee be paid before issue?          | Yes, but OWNER/ADMIN may issue anyway with a reason, as the TC dues override already works   |
| DR-6 | SMS on a status change                      | Off (in-app status only); an institute may turn it on later with the usual cost preview     |
| DR-7 | A TC request for a student still ACTIVE     | Allowed; the existing wizard records the leaving when the TC is issued                       |

## Item 8: Substitute teachers (Tier B)

**What exists:**
- Staff leave (applications, approval) and the class routine (versions, periods, entries per section, weekday and teacher).
- Teachers see their routine.

**New:**
- **`routine_substitutions` table:** tenant, date, routine entry, the absent teacher, the substitute, a note, and who assigned it. There is one substitute per entry and date.
- **The office's "Substitutes" page** (OWNER/ADMIN), for a chosen date:
  - **The list:** every period whose teacher is on approved leave that day.
  - **Suggestions:** free teachers, meaning those with no class in that period, not on leave, and with an active staff membership. They are ranked by fewest periods that day, then those who teach the same subject.
  - **Assigning:** one tap assigns.
- **The substitute's side:** the period appears on their "my day" (item 7) and their routine for that date, marked "substitute for …".
- **The absent teacher's side:** the period shows as covered.

| #    | Decision                               | Default                                                                                   |
| ---- | -------------------------------------- | ----------------------------------------------------------------------------------------- |
| SB-1 | Which absences count                   | Approved leave only (a pending leave shows as "pending", without suggestions)               |
| SB-2 | Notify the substitute                  | In-app only (their "my day" and a notice), no SMS                                            |
| SB-3 | Leave cancelled after an assignment    | The substitution stays and shows "teacher back"; the office removes it                      |
| SB-4 | A substitute's load                    | A count shown per teacher (the week's substitutions); no hard limit                          |

## Item 9: Exam invigilation roster (Tier B)

**What exists:**
- Exam rooms (benches and seats), the seat plan (candidates per room), and each paper's date and start time.
- Staff leave and teachers' memberships.

**New:**
- **`exam_invigilations` table:** tenant, exam, date, start time, room, teacher, and a role (CHIEF or ASSISTANT). A teacher sits in one room per sitting.
- **Generate:**
  - **Sittings:** the exam's distinct dates and start times, crossed with the rooms that hold candidates.
  - **Teachers per room:** the institute's choice, 1 or 2 by default.
  - **Assignment:** teachers on leave that day are left out; the rest are assigned round-robin, so the duties even out.
  - **Rules:** a teacher is never put in the room where the paper is their own subject. That is a soft rule, used when enough teachers are free.
- **Editing and printing:** swap or replace any duty, then print the roster (A4, by date, and one slip per teacher). The roster appears on the teacher's "my day".

| #    | Decision                                    | Default                                                       |
| ---- | ------------------------------------------- | ------------------------------------------------------------- |
| IV-1 | Invigilators per room                       | 2 for a room of more than 40 seats, otherwise 1; editable    |
| IV-2 | A teacher's own subject's paper             | Avoided when possible (soft)                                  |
| IV-3 | Regenerating after edits                    | Asks first; it replaces only the duties not edited by hand    |

## Item 10a: Report card comment bank (Tier B)

**What exists:** the class teacher's remarks per candidate (`exam_candidates.remarks`), typed in full.

**New:**
- **`exam_remark_snippets` table:** tenant, text, sort order and an active flag. It starts with ten defaults per language at first use. They are editable data, not code.
- **Using them:** the remarks field gets a quick-insert list. One tap inserts the text; it can be edited afterwards.

| #    | Decision           | Default                                                                   |
| ---- | ------------------ | ------------------------------------------------------------------------- |
| CB-1 | Who edits the bank | OWNER/ADMIN; teachers only use it                                         |
| CB-2 | Personal snippets  | Not now (the institute's bank only)                                       |

## Order once approved

1. DR-A.
2. DR-B (Tier C draft).
3. Item 8, then item 9: they share the "free teacher" query.
4. Item 10a.

Each item gets one review subagent.
