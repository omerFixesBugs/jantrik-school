# The recycle bin (phase 2 item 7a)

**Tier C** (deleting data, a restrictive DELETE policy, a step of the log retention job, the
read-only and exit rules): the owner merges. Module `CORE`. Plan and decisions P2-7a.1 to P2-7a.9:
[plans/phase2.md](plans/phase2.md) → "Item 7a. Recycle bin". API:
[`apps/api/src/recycle-bin`](../apps/api/src/recycle-bin) and each kind's adapter in its own
module. Web: [`apps/web/src/app/(app)/recycle-bin`](<../apps/web/src/app/(app)/recycle-bin>) and
[`apps/web/src/lib/recycle-bin.ts`](../apps/web/src/lib/recycle-bin.ts). Views and the list query:
[`packages/shared/src/recycle-bin.ts`](../packages/shared/src/recycle-bin.ts). The table, its
grants and its policy: [database.md](database.md) → "The recycle bin". Read-only, the purge and the
exit: [exit.md](exit.md).

## What goes in

Three deletes, each already a guarded hard delete in one transaction, now keep the work first, in
that same transaction (a refused delete keeps nothing):

| Kind              | Kept                                                        | Deleted by (unchanged)    | Its adapter                                   |
| ----------------- | ----------------------------------------------------------- | ------------------------- | --------------------------------------------- |
| `QUESTION`        | the `questions` row; its picture's file held (P2-7a.6)      | its teachers, OWNER/ADMIN | `exams/question-bank/question-bin.adapter.ts` |
| `QUESTION_PAPER`  | a draft's `question_papers`, `_items` and `_sets` rows      | its editors (P2-2.21)     | `exams/question-papers/paper-bin.adapter.ts`  |
| `ROUTINE_VERSION` | a version not in force yet, its `routine_periods` and cells | OWNER/ADMIN               | `routine/routine-bin.adapter.ts`              |

Nothing else is kept (money, history rows, auth, files alone, setup rows deletable only while
unused, students: the plan's "Out of scope"). The DELETE routes keep their paths, roles and
guards; each module's DELETE audit entry gains `binItemId`. The three delete dialogs say "It stays
in the recycle bin for 30 days; an owner or admin can restore it".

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

## Restore (P2-7a.3)

`POST /recycle-bin/:id/restore`, OWNER/ADMIN, one transaction under the item's row lock (a second
restore waits, then gets 409 `ALREADY_RESTORED`; the purge waits too). The kind's module must be
on (EXAMS for questions and papers): 403 `MODULE_OFF`. The adapter checks what the work belongs
to, then every row comes back under its own id with every column as it was but `updated_at`, in
one `INSERT … SELECT FROM jsonb_populate_recordset`, after the table's columns and types are
compared with the snapshot's. Audited: the item's `recycle_bin_item` UPDATE (`restored: true`) and
the entity's own CREATE with `restoredFrom` (a question's: its text's length, never its text).

Refused with nothing changed (409, each with what the screen needs to say it):

| Code                     | When                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALREADY_RESTORED`       | the item was restored                                                                                                                                                                                                                                                                                                   |
| `RESTORE_TAKEN`          | its id is used again (`taken: 'id'`), or another routine version of its year starts that day (`taken: 'validFrom'`); any unique key hit                                                                                                                                                                                 |
| `RESTORE_PARENT_GONE`    | `parent`: `subject`, `chapter` (with its name), `picture`, `examSubject`, `part` (a part the paper covers), `question` (with `missing` and `inBin`: those in the bin, "restore them first"), `academicYear`, `shift`, `section`, `subject`, `room` (with `missing`); `null` from a foreign key the adapter did not name |
| `RESTORE_TOO_LATE`       | a routine version whose start day has come (it would rewrite days past), by the institute's today                                                                                                                                                                                                                       |
| `OUTSIDE_YEAR`           | a routine version whose start day is no longer in its academic year (the year's dates edited since; the create's rule), with `validFrom`, `startDate`, `endDate`                                                                                                                                                        |
| `RESTORE_SCHEMA_CHANGED` | a table's columns or types differ from the snapshot's, a row's keys from its columns, or the kind's table list changed; checked for every table before the kind's own checks                                                                                                                                            |
| `ARCHIVED`               | a paper whose exam is archived                                                                                                                                                                                                                                                                                          |

A paper comes back as the DRAFT it was, under the checks of making a new one in that exam subject.
A question's picture is still in `stored_files` (held), so it simply points at it again.

## Screens

`/recycle-bin` ("রিসাইকেল বিন", the sidebar's admin group, OWNER/ADMIN, module CORE): the items
newest first (keyset by UUIDv7 id, 50 a page, "Show more"), filtered by kind; each with its kind,
its name (a question's first line, a paper's title, a routine's start date), its subject, exam or
year with counts, who deleted it and when, and "Can be restored until <day>" (or who restored it).
"View" opens the preview: the question with its options or parts, a paper's title, instructions
and first ten questions' first lines (a question in the bin is marked), a routine's bell and how
many sections have classes. Never the kept rows. "Restore" answers under the item: a link to the
restored work (a question: its subject's bank; a paper: its builder; a routine: the routine
setup), or the refusal in words.

## The purge (P2-7a.5, P2-7a.6)

A step of the daily log retention job (`log-retention`, `expire-logs`, 01:00 Dhaka; no new queue),
for each institute before its logs: items past `purge_after` and the run's cutoff (their last day
over, above), 200 a transaction, their held files deleted through the file store unless the item
was restored (`deleteMany`: one statement and one update of the total for all of them, no query per
file, so a night of many fits the job's 15 s), then the items, one audit entry each (no actor,
`purged: true`). Read-only institutes are skipped. Its log lines and checks:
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
restored item's file kept; the sweep's line), `apps/web/src/lib/recycle-bin.test.ts` (the links),
`apps/web/e2e/recycle-bin.spec.ts` (a question deleted and restored on a phone).
