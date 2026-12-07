# Staff leave (build program item 10a)

Module `CORE` (no new module). Plan: [plans/staff-leave.md](plans/staff-leave.md). API:
[`apps/api/src/staff-leave`](../apps/api/src/staff-leave). Web:
[`apps/web/src/app/(app)/leave`](<../apps/web/src/app/(app)/leave>),
[`apps/web/src/components/staff-leave`](../apps/web/src/components/staff-leave) and
[`apps/web/src/lib/staff-leave.ts`](../apps/web/src/lib/staff-leave.ts). Rules:
[`packages/shared/src/staff-leave.ts`](../packages/shared/src/staff-leave.ts). Tables and RLS:
[database.md](database.md) → "Staff leave". Decisions SL-1 to SL-21 in
[decisions-pending.md](decisions-pending.md), decided alone (8 Dec 2026), for the owner to confirm.

The owner's words (build program item 10, 7 Dec 2026): "Homework/diary and staff leave." This is
the staff leave part; homework and the diary come as their own PR.

## Terms and model

- **A leave type** (`staff_leave_types`) per institute: a Bangla name (and an English one), a
  yearly allowance in **working days** or none (no limit), paid or not (information only for now,
  SL-16), an order, active or retired. **Never deleted** (no DELETE grant): a retired type keeps
  its applications and its register column; new applications cannot use it (SL-4).
- **The usual types** (SL-3) are one tap on the types screen (only while the institute has none):
  নৈমিত্তিক ছুটি / Casual leave 10 days, অসুস্থতাজনিত ছুটি / Sick leave 14 days, বিনা বেতনে ছুটি /
  Unpaid leave with no limit. **The numbers are a starting point to verify** against the
  institute's own rules (and the government's for MPO staff); the screen says so.
- **An application** (`staff_leave_applications`): a person, a type, from and to (whole days,
  from ≤ to, at most 366 days, from no earlier than 90 days ago and to no later than a year
  ahead, SL-6), a reason (3–500 characters), who entered it (the person, or an owner or admin for
  them: a paper application, SL-4), a client request id (SL-17), and its status.
- **Working days** are the days of the range that are not the institute's weekly off days or
  its holidays (the attendance calendar, as the staff attendance views count them). An
  application with none is refused (`NO_WORKING_DAYS`).
- **The leave year is the calendar year** (SL-2). A leave across 31 December counts its days in
  each year.

## Who may do what

| What                                          | Who                                                              |
| --------------------------------------------- | ---------------------------------------------------------------- |
| Apply for oneself                             | anyone with an active staff role here and a staff profile        |
| Apply for someone else (a paper application)  | OWNER, ADMIN                                                     |
| Approve, refuse (a note), withdraw (a reason) | OWNER, ADMIN, **never on their own application** (API and DB)    |
| Cancel a pending application                  | the applicant, or whoever entered it                             |
| Ask to cancel an approved leave               | the applicant, before it starts                                  |
| Accept or decline (a note) a cancel request   | OWNER, ADMIN, not the applicant; accepting only before it starts |
| The types, the register, the requests         | OWNER, ADMIN                                                     |
| One's own leave and year                      | every staff member (another's application is a 404)              |

- **Nobody decides their own application** (SL-9): an admin's goes to the owner or another
  admin; a CHECK in the database refuses it too.
- **The allowance warns, never blocks** (SL-8): taken = approved working days of the type in the
  year; the form and the approve dialog say what is left after it, or how far over, before
  sending.
- **No overlaps** (SL-7): a person's pending and approved applications never cover the same day
  (the API, under the person's advisory lock; the trigger refuses an overlapping approval too).
- **Statuses:** PENDING → APPROVED or REFUSED or CANCELLED; APPROVED → WITHDRAWN (a decider,
  with a reason) or CANCELLED (an accepted cancel request). Refused, cancelled and withdrawn are
  final; what was applied for never changes (the triggers).
- **Every write is audited** (`staff_leave_type`, `staff_leave_application`, SL-14).

## Attendance

An approved leave's working days are **LEAVE** in the staff day and month views, their totals,
CSVs and print, never absent or late (SL-12). Attendance reads the approved leaves
(`StaffLeaveCalendar`); it writes no staff days for them. A day entered by hand stands (it is a
person's decision, and no leave day in the month's grid, side panel or CSVs); a device's day
under an approved leave gives way to it (the day view says a device recorded the person, and that
the day counts as leave). A leave day still to come shows as leave in the month but is counted in
its totals only once it has passed, like present and absent (and never before the person was
staff). The month lists a person with a leave day even when their attendance is not kept (SL-20). See [devices.md](devices.md) → Staff
attendance.

## Screens

- **ছুটি** in the sidebar (overview group, every staff role) with a count: for an owner or
  admin what waits for their decision, plus anyone's own decisions not opened yet (SL-13; in the
  app only, no SMS).
- `/leave`: one's year (a card per type: what is left of the allowance, taken, waiting), one's
  applications with their decisions and buttons; this year's page also lists what is still to
  come and every application with a decision not seen yet, whatever its year or state, and
  opening it marks them seen.
- `/leave/apply`: the phone form (type, first and last day, reason), the working days and the
  allowance after them before sending; owners and admins may pick someone else. A save whose
  answer was lost keeps its request id and its fields locked, so "send again" can never make a
  second application (SL-17).
- `/leave/requests` (owner, admin): what waits first (pending applications and open cancel
  requests, the earliest leave first), or a year's every application; each action in a dialog
  with its note (refuse, withdraw and decline need one).
- `/leave/register` (owner, admin): who is on leave today and this month; the year's register
  (each person × type: taken and what is left or over, the total, waiting); a person's year at
  `/leave/register/[userId]`; the CSV (per type taken and left, the total, waiting, the days over
  the allowance); the print.
- `/leave/print?year=[&userId=]`: A4 landscape for the institute, A4 portrait for a person, the
  institute's name, signature lines.
- `/leave/types` (owner, admin): add, change, retire, use again; the usual types.
- The dashboard's leave card (staff): who is on leave today and what waits (owner, admin), one's
  own coming leave and new decisions.

## Open for the owner

- **Back early** (SL-10, SL-11): there is no "end early". Today a decider withdraws the leave
  (its past days go back to their stored days, or absent) and the person applies again for the
  days taken; a cancel request still open when the leave starts can only be declined. Options:
  (a) an "end early" step for OWNER/ADMIN; (b) withdrawal only before the leave's last day.

## Not done (out of scope, SL list)

Half days, carry-forward, encashment, pay, substitutions, SMS. Leave counting toward pay waits
for payroll (SL-16).
