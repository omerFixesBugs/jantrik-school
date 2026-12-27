# The recycle bin (phase 2 item 7a)

**Tier C** (deleting data, a restrictive DELETE policy, a step of the log retention job, the
read-only and exit rules): the owner merges. Module `CORE`. Plan and decisions P2-7a.1 to P2-7a.9:
[plans/phase2.md](plans/phase2.md) → "Item 7a. Recycle bin"; P2-7a.8 and P2-7a.9 answered by the
owner's decision 4 of 20 Dec 2026 ("The owner's decisions of 20 Dec 2026": teachers restore their
own items within 30 days; a deactivated student is in the bin, restored by OWNER/ADMIN only). API:
[`apps/api/src/recycle-bin`](../apps/api/src/recycle-bin) and each kind's adapter in its own
module. Web: [`apps/web/src/app/(app)/recycle-bin`](<../apps/web/src/app/(app)/recycle-bin>) and
[`apps/web/src/lib/recycle-bin.ts`](../apps/web/src/lib/recycle-bin.ts). Views and the list query:
[`packages/shared/src/recycle-bin.ts`](../packages/shared/src/recycle-bin.ts). The table, its
grants and its policy: [database.md](database.md) → "The recycle bin". Read-only, the purge and the
exit: [exit.md](exit.md).

## What goes in

Three deletes, each already a guarded hard delete in one transaction, now keep the work first, in
that same transaction (a refused delete keeps nothing), and a student's deactivation keeps what it
changed:

| Kind              | Kept                                                                                | Deleted by (unchanged)    | Its adapter                                   |
| ----------------- | ----------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------- |
| `QUESTION`        | the `questions` row; its picture's file held (P2-7a.6)                              | its teachers, OWNER/ADMIN | `exams/question-bank/question-bin.adapter.ts` |
| `QUESTION_PAPER`  | a draft's `question_papers`, `_items` and `_sets` rows                              | its editors (P2-2.21)     | `exams/question-papers/paper-bin.adapter.ts`  |
| `ROUTINE_VERSION` | a version not in force yet, its `routine_periods` and cells                         | OWNER/ADMIN               | `routine/routine-bin.adapter.ts`              |
| `STUDENT`         | no rows: what "Deactivate" changed (the status before, its `deleted_at`, the rolls) | OWNER/ADMIN               | `students/student-bin.adapter.ts`             |

Nothing else is kept (money, history rows, auth, files alone, setup rows deletable only while
unused: the plan's "Out of scope"). The DELETE routes keep their paths, roles and guards; each
module's DELETE audit entry gains `binItemId`. The question and paper delete dialogs say "It stays
in the recycle bin for 30 days; you, or an owner or admin, can restore it"; the routine's (OWNER/ADMIN
only) "an owner or admin can restore it"; the student's deactivate dialog "you can undo this from
the recycle bin within 30 days".

**Students** (the owner, 20 Dec 2026). "Deleting a student" is `POST /students/:id/deactivate`
(OWNER/ADMIN, `students/student-admin.service.ts`): the one way a student leaves the lists without a
reason, and the only student write with no way back until now. It deletes nothing: it sets
`deleted_at` and INACTIVE and releases the current year's rolls (`roll` NULL, so another student
can take the number); the section, the guardians, the fees and every history row stay. The bin
item is written in its transaction, under the student's row lock (two deactivations at once: one
item, the second 409 `DEACTIVATED`), and holds only the undo (`snapshot.tables` empty,
`snapshot.undo`: `statusBefore`, `deletedAt`, `rolls` [{enrolmentId, sectionId, roll}]), never a
copy of the student's rows: the row stays where it is. Its summary: the name, code, the class,
section and roll of the current year (else the latest enrolment), the status before. Promotion,
leaving (transferred, dropped out), TCs, graduation and their undo change a status and keep the
history; they delete nothing and put nothing in the bin (a leaver later deactivated comes back as
the leaver they were).

**How it is kept** (P2-7a.1): one row in `recycle_bin_items` with the rows as `to_jsonb` gives them,
parents first, with each table's columns and their types at the delete. The tables a kind keeps
are `RECYCLE_BIN_TABLES` (`packages/db/src/recycle-bin/tables.ts`); the service refuses a
snapshot of any other list (500), and a restore of an item kept under another list (409
`RESTORE_SCHEMA_CHANGED`). Each module reads and writes back only its own tables through its
adapter, registered with `RecycleBinRegistry` at start (rule 4). The reads of exams and the
routine are unchanged: no `deleted_at` filter anywhere, and a deleted routine's date is free at
once. A column added, renamed or dropped on one of these tables since makes the kind's items in
the bin unrestorable (409 `RESTORE_SCHEMA_CHANGED`) until their purge: plan such a migration, or
add a snapshot upgrader with it ([database.md](database.md) → Other conventions).

**Nothing lost silently** (P2-7a.2, `packages/db/test/recycle-bin-rls.test.ts`): every foreign key
that cascades or sets NULL from a snapshot table must come from a table of that kind's list, so a
table added later fails the test until it is kept too; each list is parents first; every snapshot
table is `INSTITUTE` without excluded or file columns (the bin is exported).

## The 30 days (P2-7a.4)

`deleted_at` and `purge_after` are the database's (column defaults the app has no INSERT grant for),
`purge_after` exactly `deleted_at + 30 days` (CHECK). The list shows the last whole day it can
surely be restored on, in the institute's zone (`lastDay`, `recycleBinLastDay` in
`@jantrik/shared`): the day before the nightly run that first finds it due (01:00 in Dhaka, reaching
every institute within the hour), so an item due between 00:00 and 02:00 in Dhaka shows the day
before (review round 1 of #168, N1). The purge keeps that promise whatever time it runs (review
round 2): it takes only items due by the run's time and by the start of its window (the latest 01:00
in Dhaka) plus the hour (`recycleBinPurgeCutoff`, the sweep's start by the database's clock), so a
late run (the worker down at 01:00, the job run at 09:00) or a long sweep never takes an item on its
last day; the next night's run does. No "delete forever" and no "empty the bin": the restrictive
policy `recycle_bin_purge_only` lets no item go before its day, whoever deletes. A restored item
stays listed, marked restored, until its day, and stays restored: the app's one update of an item is
its restore, and a restored item never changes (the trigger `recycle_bin_items_update_guard`).
Deleting the same row again makes a new item (one live item per row: `recycle_bin_items_one_live`).

## Teachers (the owner, 20 Dec 2026)

`GET /recycle-bin`, `GET /recycle-bin/:id` and `POST /recycle-bin/:id/restore` let in TEACHER too
(ACCOUNTANT, STAFF, GUARDIAN: 403). A teacher's list holds only the items they deleted
(`deleted_by_id`, in the query, so the keyset pages are the same); another person's item is 404
for them on the preview and the restore, never 403 (its existence is not theirs to learn). They
restore questions and papers (`RECYCLE_BIN_TEACHER_KINDS`); an item of another kind they deleted
(an admin since made a teacher) is 403 `RESTORE_ADMIN_ONLY`, a student's always. The module's own
rule for them is checked again by the adapter: a question's subject they still teach in an active
section of the current year, a paper's in a section of its exam's year (403 `NOT_ASSIGNED`, as for
making one; `exams/question-bank/question-teachers.ts`, `exams/question-papers/paper-teachers.ts`,
shared with the services), for the preview too (review round 3 of #168): a teacher taken off the
subject neither restores nor reads their own deleted question or paper of it. A teacher never
learns of another person's item through their own: a paper's question in someone else's item is
counted (`inBinNotYours` in the preview and in the 409), never named or linked, and "an owner or
admin must restore it first"; their own items are named with their ids, as for an admin
(`RecycleBinService.liveItems` takes the caller). OWNER/ADMIN see and restore everyone's.

## Restore (P2-7a.3)

`POST /recycle-bin/:id/restore` (an optional body `{ overrideCapacity: true }`, below), OWNER/ADMIN
and a teacher for their own, one transaction under the
item's row lock (a second restore waits, then gets 409 `ALREADY_RESTORED`; the purge waits too),
taken with the teacher's filter so an item not theirs is never locked. In order: 404 (not theirs),
403 `RESTORE_ADMIN_ONLY` (a kind they do not restore), 409 `ALREADY_RESTORED`, 409
`RESTORE_TOO_LATE` with `lastDay` once the last day the list shows is over (for everyone, by the
database's clock: "within 30 days"; such an item waits only for its purge), 403 `MODULE_OFF` (EXAMS
for questions and papers), the snapshot's tables, then the adapter. The adapter checks what the
work belongs to, then every row comes back under its own id with every column as it was but
`updated_at`, in one `INSERT … SELECT FROM jsonb_populate_recordset`, after the table's columns and
types are compared with the snapshot's. Audited: the item's `recycle_bin_item` UPDATE (`restored:
true`) and the entity's own CREATE with `restoredFrom` (a question's: its text's length, never its
text). The answer is the item with `rollsLeftOut` and `notEnrolledIn` (`RecycleBinRestored`; empty
and null but for a student).

**"Within 30 days" binds owners and admins too** (a change made with the owner's decision of 20 Dec
2026, approved as built on 22 Dec 2026; before it an OWNER/ADMIN could restore an item until the
nightly purge took it). So an item
whose last day passed while the purge was late or failing, or while the institute was read-only
(the purge skips it then, and a restore is 403), can no longer be restored once the institute is
back; it waits for the next night's purge. The screen shows no Restore button after the last day.

**A student** comes back under the student's row lock only if still as the deactivation left them
(INACTIVE with its `deleted_at`), else 409 `STUDENT_CHANGED` (nothing else can change a deactivated
student today; the check keeps it so). Back to ACTIVE counts against the plan's limit, as a return
does (422 `STUDENT_LIMIT`, `students/student-limit.ts`, the same lock), and takes a seat of the
section of their current year's class (below). The status before comes back and `deleted_at` is
cleared. Each
released roll comes back where its enrolment is still in that section without a roll and no other
student holds the number; else it is left out, and the answer (`rollsLeftOut`: year, section,
roll), the preview (`free: false`) and the audit say so: the deactivation told the user the roll
could be given to someone else, and the student is not kept out for it (a 409 would leave them no
way back). A roll taken by a write committing at that moment is 409 `RESTORE_TAKEN` (`taken:
'roll'`) with nothing changed; a retry leaves it out. Audited as the student's UPDATE
(`oldValues` INACTIVE and `deletedAt`, `newValues` the status, `softDeleted: false`, the rolls back
and left out, `notEnrolledIn`, `restoredFrom`, and an override's `capacityOverridden`). Fees:
nothing changes; an ACTIVE student is billed
as any other, as after a return. The restore makes no enrolment and marks no attendance: the days
while deactivated stay unmarked in the registers. **A student deactivated before a new year began**
(review round 3 of #168): the promotion's apply skipped them (`SKIPPED_DEACTIVATED`), so they come
back with no enrolment in the current year, which puts them in no register, device roster or due
list of it (the dues need an enrolment), and their released roll goes back on the year it was
taken from (now last year's). The preview and the answer name that year (`notEnrolledIn`, when they
come back ACTIVE without a class in it), and the profile's "Add to <year>" (`POST
/students/:id/enrolments`, OWNER/ADMIN, the admission's checks) puts them in a class of it, with a
section and roll if chosen: from then on they are in its dues again, and in its registers once they
have a section. Nothing is chosen to start with (their latest class is last year's), and it is not
offered in a read-only institute.

**Section capacity** (the owner's decision of 22 Dec 2026). A student coming back ACTIVE takes a
seat again in the section of their enrolment in the current year (the restore changes no
enrolment; a leaver coming back as a leaver takes none, and a student with no section, or no class,
in the current year is not checked). That section is checked as an admission or a transfer checks
it: its row locked first (`FOR UPDATE`, as `checkEnrolment` does), then its seats counted by the
same rule (`students/section-seats.ts`: enrolments of students ACTIVE and not deactivated; the one
restored is not counted yet). At or over its `capacity`, the restore is refused with 409
`SECTION_FULL` and `sectionId`, `sectionName`, `capacity` and `enrolled`, nothing changed. With
`overrideCapacity: true` an OWNER or ADMIN restores anyway, and the student's audit row adds
`capacityOverridden: true` with `sectionId`, `capacity` and `enrolled` (an override sent while the
section has room is not recorded as one). A section with no capacity set is never full. A teacher
never reaches it: a student's item is an owner's or admin's to restore (404 when not theirs, 403
`RESTORE_ADMIN_ONLY` when they deactivated it as an admin), and the service passes the override on
only for OWNER/ADMIN. The order of locks (the student's row, the plan's limit, the section) is an
admission's (the limit, then the section), so the two never wait on each other in a cycle; two
restores into one free seat take it one at a time (the race test). The screen asks first (below).

Refused with nothing changed (409, each with what the screen needs to say it):

| Code                     | When                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALREADY_RESTORED`       | the item was restored                                                                                                                                                                                                                                                                                                                                                                                                  |
| `RESTORE_TAKEN`          | its id is used again (`taken: 'id'`), or another routine version of its year starts that day (`taken: 'validFrom'`); any unique key hit                                                                                                                                                                                                                                                                                |
| `RESTORE_PARENT_GONE`    | `parent`: `subject`, `chapter` (with its name), `picture`, `examSubject`, `part` (a part the paper covers), `question` (with `missing`, `inBin`: those in the bin the caller may restore, "restore them first", and `inBinNotYours`: how many are another person's, for an owner or admin), `academicYear`, `shift`, `section`, `subject`, `room` (with `missing`); `null` from a foreign key the adapter did not name |
| `RESTORE_TOO_LATE`       | its last day is over (`lastDay`, any kind); a routine version whose start day has come (it would rewrite days past), by the institute's today (`validFrom`)                                                                                                                                                                                                                                                            |
| `STUDENT_CHANGED`        | a student no longer as the deactivation left them                                                                                                                                                                                                                                                                                                                                                                      |
| `SECTION_FULL`           | a student back ACTIVE into a section of the current year already at or over its capacity, without `overrideCapacity` (`sectionId`, `sectionName`, `capacity`, `enrolled`)                                                                                                                                                                                                                                              |
| `OUTSIDE_YEAR`           | a routine version whose start day is no longer in its academic year (the year's dates edited since; the create's rule), with `validFrom`, `startDate`, `endDate`                                                                                                                                                                                                                                                       |
| `RESTORE_SCHEMA_CHANGED` | a table's columns or types differ from the snapshot's, a row's keys from its columns, or the kind's table list changed; checked for every table before the kind's own checks, and for a preview (`GET /recycle-bin/:id`) too                                                                                                                                                                                           |
| `ARCHIVED`               | a paper whose exam is archived                                                                                                                                                                                                                                                                                                                                                                                         |

A paper comes back as the DRAFT it was, under the checks of making a new one in that exam subject.
A question's picture is still in `stored_files` (held), so it simply points at it again.

## Screens

`/recycle-bin` ("রিসাইকেল বিন", the sidebar's admin group, OWNER/ADMIN and TEACHER, module CORE; a
teacher's is titled "আপনার মুছে ফেলা জিনিস" / "Items you deleted", with their kinds to filter by and
the restore button only on kinds they restore, else "only an owner or admin can restore this"): the items
newest first (keyset by UUIDv7 id, 50 a page, "Show more"), filtered by kind; each with its kind,
its name (a question's first line, a paper's title, a routine's start date), its subject, exam or
year with counts, a student's code, class, section, roll and status before, who deleted it and
when, and "Can be restored until <day>" (or who restored it; after the last day, in the
institute's today, no Restore button but "it can no longer be restored"). "View" opens the preview:
the question with its options or parts, a paper's title, instructions and first ten questions'
first lines (a question in the bin is marked; to a teacher, one in another person's item has no
line and says only an owner or admin restores it), a routine's bell and how many sections have
classes, a student's status to come back as, each roll given back or not, a warning when changed
since and when they would have no class in the current year. Never the kept rows. "Restore"
answers under the item: a link to the restored work (a question: its subject's bank; a paper: its
builder; a routine: the routine setup; a student: the profile, with each roll left out and the
missing class of the current year in words), or the refusal in words. A student's restore into a
full section asks first: "<section> <name> is full: <enrolled> of <capacity>" (Bangla digits, the
institute's word for section), with "Restore anyway" (sends `overrideCapacity: true`) and Cancel.
The intros say a deactivated student is not removed after the 30 days (they stay deactivated); a
teacher's speaks of anything they deleted (a former admin may have a routine or a student there).

## The purge (P2-7a.5, P2-7a.6)

A step of the daily log retention job (`log-retention`, `expire-logs`, 01:00 Dhaka; no new queue),
for each institute before its logs: items past `purge_after` and the run's cutoff (their last day
over, above), 200 a transaction, their held files deleted through the file store unless the item
was restored (`deleteMany`: one statement and one update of the total for all of them, no query per
file, so a night of many fits the job's 15 s), then the items, one audit entry each (no actor,
`purged: true`). A student's item holds no rows and no files: its purge removes the item only, never
the student, who stays deactivated with every history row. Read-only institutes are skipped. Its
log lines and checks:
[exit.md](exit.md) → Retention, [deploy.md](deploy.md) → Monitoring. A held picture still counts in
the institute's file total until the purge.

## Read-only and the exit (P2-7a.7)

Read-only: the owners list and preview; a restore is 403 `INSTITUTE_READ_ONLY`; the purge skips
the institute. The exit's purge (X2b, not built) deletes the bin by its class; the policy lets a
`DELETED` institute's items go at once. The snapshot is never copied into the audit log.

## Tests

`packages/db/test/recycle-bin-rls.test.ts` (the table, grants, policy, CHECKs, P2-7a.2),
`packages/shared/src/recycle-bin.test.ts` (the label rule), `apps/api/test/recycle-bin.e2e-spec.ts`
(each kind deleted, listed, previewed and restored equal to the rows before; every 409; roles;
module off; read-only; another institute; two restores at once; the purge with its file, a
restored item's file kept; the sweep's line), `apps/api/test/recycle-bin-people.e2e-spec.ts` (the
owner's decisions of 20 Dec 2026: a teacher's own items only, 404 for another's, `NOT_ASSIGNED` on
the preview and the restore, a teacher's paper with their own and an admin's question in the bin
(only their own named), `RESTORE_TOO_LATE` at 31 days for a teacher and an admin; a student
deactivated, previewed and restored with the roll, one with no class in the current year
(`notEnrolledIn`), a leaver back as a leaver, a roll given away left out, `STUDENT_CHANGED`, two
deactivations at once, `STUDENT_LIMIT`, a teacher's 403/404, the purge leaving the student,
read-only; the owner's decision of 22 Dec 2026: a full section's 409 `SECTION_FULL` with its
numbers, over capacity too, the override restored and audited, a section with room or no capacity
not asked, a teacher's override refused, two restores into one free seat),
`apps/web/src/lib/recycle-bin.test.ts` (the links, the role helpers, no Restore after the last day,
the `SECTION_FULL` numbers), `apps/web/src/lib/student-enrol.test.ts` (the profile's "Add to
<year>"),
`apps/web/e2e/recycle-bin.spec.ts` (a question deleted and restored on a phone by the owner and by
a teacher in "Items you deleted"), `apps/web/e2e/students.spec.ts` (a student deactivated and
restored with the roll).
