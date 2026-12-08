# Build program item 10a: staff leave

Branch `feature/staff-leave`. **Tier B:** two new tenant tables with the full checklist, new
routes and screens in module CORE, the staff attendance day and month reading approved leaves
(reads of the new tables; no grant, policy, definer function or request context on an existing
table changes). No new module, role, money or auth. Decisions SL-1 to SL-n in
[decisions-pending.md](../decisions-pending.md) → "Build program item 10a: staff leave", decided
alone (8 Dec 2026), for the owner to confirm.

## The owner's words

"Homework/diary and staff leave." This is the staff leave part, the matrix's Program-10 row of
[research/competitor-matrix.md](../research/competitor-matrix.md) → "7. Staff, salary and leave":
**staff leave applications and approval** (backlog.md → "Staff: … a leave register"). Homework
and the diary come after it as their own PR.

Not here: half days, carry-forward and encashment, leave counted for pay (payroll is still the
Tier C draft chain #81 to #84: "unpaid leave days for payroll" is a follow-up once it merges),
substitutions.

## How it works

- **Leave types** (per institute): a name in Bangla (and English), a yearly allowance in days or
  none (no limit), paid or unpaid (information for payroll later). OWNER/ADMIN add, rename, change
  the allowance, and retire or bring back a type; a type is never deleted (SL-4). "Add the usual
  types" makes casual 10, sick 14 and unpaid (no limit) when the institute has none (SL-3).
- **The leave year** is the calendar year (SL-2). Days are **working days**: the range's days
  that are neither a weekly off day nor a holiday on the attendance calendar as it is now (SL-6).
- **Applying** (any staff member with a login, on a phone): the type, from and to (whole days),
  a reason; OWNER/ADMIN may enter one for someone else (a paper application). The form shows the
  working days and what is left of the type's allowance, and warns when it goes over (never
  blocks). Idempotent per `clientRequestId`.
- **Deciding** (OWNER/ADMIN, never their own): approve (note optional) or refuse (note
  required). An approved leave can be withdrawn with a reason. Going over the allowance warns.
- **Cancelling:** the applicant (or whoever entered it) cancels a pending application; the
  applicant asks to cancel an approved one before it starts, and a decider accepts (cancelled) or
  declines it with a note.
- **Attendance:** the staff day view and the staff month (grid, totals, side panel, print, both
  CSVs) show an approved leave's working days as LEAVE, never absent, late or early (SL-12).
- **Register:** each person's year (by type: allowance, taken, pending, left) and the institute's
  (everyone's year, who is on leave today and this month), A4 print and CSV.
- **Told in the app** (no SMS): the "ছুটি" menu item carries a count (deciders: what waits for
  them; applicants: decisions they have not opened yet), and the dashboard has a leave card
  (deciders: on leave today and waiting; staff: their own coming leave and new decisions).

## Tables (migration `20261207800000_staff_leave`, band `20261207800000`–`…809999`)

Enum `staff_leave_status`: `PENDING`, `APPROVED`, `REFUSED`, `CANCELLED`, `WITHDRAWN`.

1. **`staff_leave_types`**: `name_bn` (1–40 after trimming), `name_en` (NULL or 1–40),
   `yearly_days` (NULL = no limit, else 0–366), `paid` (default true), `sort_order` (0–999),
   `is_active`, timestamps. `UNIQUE (tenant_id, id)`, `UNIQUE (tenant_id, name_bn)`. Hidden
   characters refused (the shared rule). Grants `SELECT, INSERT` and `UPDATE (name_bn, name_en,
yearly_days, paid, sort_order, is_active, updated_at)`; **no DELETE**.
2. **`staff_leave_applications`**: `user_id` (the person on leave; composite → `staff_profiles
(tenant_id, user_id)`), `leave_type_id` (composite → `staff_leave_types (tenant_id, id)`),
   `from_date`, `to_date`, `reason` (3–500), `applied_by_id` → users (who entered it),
   `client_request_id` (unique per institute), `status`, the decision (`decided_by_id` → users,
   `decided_at`, `decision_note` 1–500), the cancel request (`cancel_requested_at`,
   `cancel_request_reason` 1–500, `cancel_declined_at`, `cancel_declined_by_id` → users,
   `cancel_decline_note` 3–500), the end (`closed_by_id` → users, `closed_at`, `close_reason`
   3–500: cancelled or withdrawn), `decision_seen_at` (the applicant opened their leave after the
   last decision), timestamps. Every key `ON DELETE RESTRICT ON UPDATE RESTRICT`.
   - CHECKs: `from_date <= to_date`, at most 366 days; each status's columns (pending: nothing
     decided or closed; approved: decided, not closed; refused: decided with a note; cancelled:
     closed; withdrawn: decided and closed with a reason); a cancel request only on a decided
     application, its answer only after it; **nobody decides their own**: the decider, the person
     withdrawing, the person accepting a cancel request and the person declining it are never the
     applicant (`decided_by_id <> user_id`, and so on).
   - Trigger `staff_leave_applications_insert_guard` (invoker, pinned `search_path`): created
     PENDING with nothing decided, requested or closed.
   - Trigger `staff_leave_applications_update_guard`: the status moves only PENDING → APPROVED,
     REFUSED or CANCELLED and APPROVED → WITHDRAWN or CANCELLED; a decision, a decline and an end
     are written once; on approval, under the person's advisory lock
     (`staff-leave:<tenant>:<user>`), **no other approved leave of theirs overlaps**
     (`STAFF_LEAVE_OVERLAP`). No btree_gist (MB-4's reason): the lock serialises two approvals.
   - Grants `SELECT, INSERT` and `UPDATE` of the decision, cancel-request, end and seen columns
     and `updated_at`; the person, type, dates, reason, who entered it and the request id never
     change; **no DELETE**.
   - Indexes `(tenant_id, user_id, from_date)`, `(tenant_id, from_date)`, `(tenant_id, status)`.
3. Both forced RLS with the wrapped `tenant_isolation` policy. Exit: both `INSTITUTE`. Audit
   entities `staff_leave_type` and `staff_leave_application`, `NOT_YET_LISTED` (7 years; SL-14).

No column, grant, policy or function of `staff_attendance_days` or any other existing table
changes: the new foreign key to `staff_profiles` and the `Tenant`/`StaffProfile`/`User`
back-relations are on the new table only.

## Shared (`packages/shared/src/staff-leave.ts`, `staff-leave-schema.ts`, `staff-leave-api.ts`)

- `leaveWorkingDates({ from, to, weeklyOffDays, holidays })`: the working dates of a range.
- `leaveYearOf(date)`, `leaveYearBounds(year)`; `splitByYear(dates)`.
- `leaveBalances({ types, applications, year })`: per type allowance, taken (approved), pending,
  left (`null` without a limit), over (how far past the allowance).
- `staffLeaveEligible({ tracked, activeStaffRoles })` (SL-5).
- `staffLeaveDateProblem({ from, to, today })`: order, span, how far back and ahead (SL-6).
- `leaveDecisionProblem(...)` style helpers for what each person may do with an application
  (cancel, ask to cancel, decide, withdraw), shared by the API and the screens.
- The staff attendance rules gain the leave: `staffDayState` takes `onLeave`, `staffMonth` takes
  the leave dates and each row's source (MANUAL day > approved leave > DEVICE day > computed).
- zod schemas for every route; Bangla digits accepted where numbers are typed.

## API (module CORE, `apps/api/src/staff-leave`)

| Route                                                          | Who                                    |
| -------------------------------------------------------------- | -------------------------------------- |
| `GET /staff-leave/types`                                       | staff (active types; admins all)       |
| `POST /staff-leave/types`, `PATCH /staff-leave/types/:id`      | OWNER, ADMIN                           |
| `POST /staff-leave/types/defaults`                             | OWNER, ADMIN (only with no types)      |
| `GET /staff-leave/me?year=`                                    | staff: own balances and applications   |
| `GET /staff-leave/preview?typeId&from&to[&userId]`             | staff (self), OWNER/ADMIN (anyone)     |
| `GET /staff-leave/people`                                      | OWNER, ADMIN: who may have leave       |
| `POST /staff-leave/applications`                               | staff (self), OWNER/ADMIN (anyone)     |
| `GET /staff-leave/applications?status&userId&year`             | OWNER, ADMIN (all); staff (own)        |
| `GET /staff-leave/applications/:id`                            | the applicant, OWNER, ADMIN (else 404) |
| `POST …/:id/approve`, `…/refuse`, `…/withdraw`                 | OWNER, ADMIN, not the applicant        |
| `POST …/:id/cancel`                                            | the applicant or whoever entered it    |
| `POST …/:id/cancel-request`                                    | the applicant                          |
| `POST …/:id/cancel-request/accept`, `…/cancel-request/decline` | OWNER, ADMIN, not the applicant        |
| `POST /staff-leave/me/seen`                                    | staff: decisions opened                |
| `GET /staff-leave/summary`                                     | staff: the badge and dashboard card    |
| `GET /staff-leave/register?year=`, `…/register/csv`            | OWNER, ADMIN                           |
| `GET /staff-leave/register/:userId?year=`                      | OWNER, ADMIN, or the person            |
| `GET /staff-leave/overview?month=`                             | OWNER, ADMIN: today and the month      |

- Errors: 422 `NOT_ELIGIBLE`, `UNKNOWN_TYPE`, `TYPE_RETIRED`, `NO_WORKING_DAYS`, `DATE_ORDER`,
  `TOO_LONG`, `TOO_OLD`, `TOO_FAR`, `IDEMPOTENCY_MISMATCH`; 409 `OVERLAP` (with the overlapping
  application), `NOT_PENDING`, `NOT_APPROVED`, `LEAVE_STARTED`, `NO_CANCEL_REQUEST`,
  `CANCEL_REQUEST_OPEN`, `TYPES_EXIST`, `NAME_TAKEN`; 403 `OWN_APPLICATION`,
  `ON_BEHALF_NOT_ALLOWED`, `NOT_ALLOWED` (cancelling someone else's application, asking to cancel
  another's leave); 404 for another person's application (never 403, so an id says nothing). A
  missing or short note or reason is the validation's 400 (no `NOTE_REQUIRED` code). As built.
- Every write is audited (`staff_leave_type`, `staff_leave_application`) with old and new values;
  the reason's text is kept (it is the application).
- Locks: an application's row `FOR UPDATE` before a change; approval takes the person's advisory
  lock first (the trigger takes it again).
- **Staff attendance** (`StaffAttendanceService.day`, `StaffAttendanceMonthService`) read the
  approved leaves through `StaffLeaveCalendar` (exported by the leave module, not its tables):
  the day gets `leave` per person, the month `leaveDays` per person and LEAVE cells. The device
  job is unchanged: it never writes ABSENT for a day without punches (those are computed), and
  the views put the leave above a DEVICE day, so an approved leave is never absent or late.

## Screens (v3 kit; light first; 390 px)

- `/leave` (every staff member): my year (a card per type: left of the allowance, taken,
  pending), my applications (status pills with icon and word, the decision note, cancel / ask to
  cancel), "আবেদন করুন". Deciders also see what waits for them and links to the requests, the
  register and the types.
- `/leave/apply`: the phone form: the type (a native select, as built; what is left shows in the
  preview below it), from and to (the Bangla-friendly date field), the working days and the allowance after it (a warning when over),
  the reason; OWNER/ADMIN pick the person ("on behalf of"). A save whose answer was lost keeps
  the request id (BZ-15's rule).
- `/leave/requests` (OWNER/ADMIN): waiting (applications and cancel requests) first, then the
  rest by status; the person's balance for the type in the approve dialog (as built); approve / refuse / withdraw /
  accept or decline a cancel in dialogs with the note.
- `/leave/register` (OWNER/ADMIN): the year (people × types: taken / allowance, left), on leave
  today and this month; a person's year at `/leave/register/[userId]`; CSV (per type taken and
  left, the total, waiting, and the days over the allowance as their own column); print.
- `/leave/print?year=[&userId=]`: A4 (the institute: landscape, people × types; a person:
  portrait, their applications and balances), institute header, `print-area`.
- `/leave/types` (OWNER/ADMIN): the list, add, edit, retire / bring back, the usual types.
- Staff attendance: the day view's pill says "ছুটি" with the type (and "came in on leave" with
  the punches when a device day clashes); the month grid's ছু cells, totals and side panel
  include leave days.
- Sidebar "ছুটি" (overview group, every staff role, module CORE) with the count; a dashboard card.

## Tests

- **DB** (`packages/db/test/staff-leave-rls.test.ts`): no context, two institutes (read,
  update, insert with another's tenant, composite keys to another's profile and type), every
  grant (no DELETE, the immutable columns), the CHECKs (date order, span, texts, each status's
  columns, nobody decides their own), the triggers (created pending, the transitions, written
  once, overlapping approvals refused, two concurrent overlapping approvals: one wins);
  `schema-safety.test.ts` lists both tables; the exit classification.
- **Shared unit:** working dates with weekends and holidays (a range that is all off days, across
  a year end), the balances on hand-made cases (no limit, over, pending, a leave across 31 Dec,
  retired type), eligibility, the date problems, the staff day and month with leave (MANUAL wins,
  DEVICE under leave is LEAVE, never late/absent).
- **API e2e** (`apps/api/test/staff-leave.e2e-spec.ts`): each route; roles (guardian 403, a
  teacher sees only their own, another's application 404); another institute refused; apply
  (idempotent, overlap, no working days, retired type, on behalf), approve / refuse / withdraw /
  cancel / cancel request accept and decline; nobody decides their own (API 403 and the database
  CHECK); over the allowance warns; audit rows; the register and its CSV; the summary counts;
  **the staff month shows LEAVE and never ABSENT for an approved day** (and the day view, and a
  device day under leave not late).
- **Web unit:** the apply form's rules (working-day text, over-allowance warning, the locked
  retry), what actions each person sees.
- **Playwright** (CI only, `apps/web/e2e/staff-leave.spec.ts`): a teacher applies on a phone
  (390 px), the admin approves, the teacher sees it approved, and the staff month shows LEAVE.

## Docs

`docs/staff-leave.md` (the rules), `database.md` (the tables), `exit.md` (classified),
`devices.md` → Staff attendance (leave days), `demo-accounts.md` (demo leave), `backlog.md` (the
leave register done; follow-ups), `reports/build-program.md` (item 10a).
