// The routine generator's limits (exam tools part 4), apart from exam-routine-schema.ts (its request
// schemas) so the browser never loads zod (see dates-schema.ts).

/** The most start times (shifts) a day can have. */
export const EXAM_ROUTINE_MAX_START_TIMES = 3;
/** The most papers one student sits in a day. */
export const EXAM_ROUTINE_MAX_PAPERS_PER_DAY = 3;
/** The most free days a gap rule asks for before a paper. */
export const EXAM_ROUTINE_MAX_GAP_DAYS = 3;
/** The start time when none is given. */
export const EXAM_ROUTINE_DEFAULT_START_TIME = '10:00';
/**
 * The longest exam window the generator drafts for, in days from the first day to the last (a
 * mistyped year would otherwise keep the server busy for seconds); longer: 422 WINDOW_TOO_LONG.
 */
export const EXAM_ROUTINE_MAX_WINDOW_DAYS = 120;
