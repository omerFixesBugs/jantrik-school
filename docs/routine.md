# The class routine

The routine itself (versions, the bell, the cells, the weeks and prints) is described in its plan,
[plans/class-routine.md](plans/class-routine.md) (decisions RT-1 to RT-12). This page covers what
was added to it later.

## Substitutes (workload item 8)

The plan and its decisions SB-1 to SB-4 are in [plans/workload-items.md](plans/workload-items.md) →
Item 8.

- **Who:** OWNER and ADMIN open Routine → "Substitutes" (`/routine/substitutes`; `GET`/`PUT
/routine/substitutes`, `DELETE /routine/substitutes/:id`).
- **The day:** for a date (default today), every cell of the routine in force on that weekday
  whose teacher is on leave that day.
  - **SB-1, approved leave:** the cell gets suggestions.
  - **SB-1, pending leave:** shown as "pending", with no suggestions, and cannot be assigned
    (409 `NOT_ON_LEAVE`).
  - **Off days:** a weekly off day or a holiday has nothing to cover.
- **Suggestions:** active teachers (TEACHER, ADMIN or OWNER) who meet all of these:
  - not on approved or pending leave that day;
  - no class in that period;
  - not already substituting at that time.

  They are ranked by fewest periods that day (their routine plus substitutions), then by whether
  they teach the subject somewhere in the routine. Each shows how many substitutions they took in
  the last 7 days (SB-4: shown, no limit). One tap assigns, and a second tap on someone else
  replaces the substitute.

- **Checks when assigning:**
  - the cell is in that date's routine (404);
  - its teacher has approved leave that day (409 `NOT_ON_LEAVE`);
  - the substitute is an active teacher (422 `NOT_STAFF`) and is not the absent teacher (422
    `SAME_TEACHER`);
  - the substitute has no approved leave that day (409 `SUBSTITUTE_AWAY`);
  - the substitute has no class or other substitution in that period (409 `SUBSTITUTE_BUSY`).

  Assignments of one date take turns (an advisory lock per institute and date). Every assignment,
  change and removal is audited (`routine_substitution`).

- **The teachers' side (SB-2, in-app only, no SMS):** a teacher's week (`/routine/my-week`, and the
  office's view of a teacher) carries `cover`, the substitutions from today for 7 days:
  - **COVERING:** periods they take for someone away;
  - **COVERED:** their own periods someone else takes.

  The dashboard's "today" card lists today's substitute periods and marks the teacher's own
  periods that are covered. Routine → My week lists the week's substitutions under the grid. No
  notice is posted: the "my day" card is how the substitute learns of it.

- **SB-3, and what can go stale:** the substitution moves under "To check" for the office to
  remove when any of these happens:
  - the leave is cancelled ("teacher back");
  - a routine edit removes the cell, gives it to another teacher, or moves its period's times
    ("routine changed");
  - the day becomes a holiday;
  - the substitute later gets approved leave or a class at that time.

  Such a row leaves the teachers' weeks, and the same cell can't be given out again until it is
  removed (409 `ROUTINE_CHANGED`). The "busy" checks compare times, not period ids, so a moved
  bell can't put a substitute in two rooms.

  A substitution keeps the cell's id without a foreign key, because routine edits delete cells.
  It keeps its section and the period's times, which is how a moved period or a new teacher is
  noticed.

- **Table:** `routine_substitutions` ([database.md](database.md)).
