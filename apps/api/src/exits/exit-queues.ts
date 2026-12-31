// Institute exit X2.2 (docs/exit.md → Read-only; decision X-N): the queues and keys of the move to
// read-only. Names only (no imports of the modules), so this file never joins an import cycle;
// exit-queues.spec.ts checks the lists against every @Processor in the source.

/** The exits' own queue: the daily sweep. */
export const EXITS_QUEUE = 'institute-exits';
export const EXIT_SWEEP_JOB = 'archive-due';
/**
 * After a move: the institute's queued jobs dropped, off the request path (`{ tenantId,
 * archivedAt }`, one per move; nothing is dropped once the move is cancelled).
 */
export const EXIT_DROP_JOB = 'drop-queued';

/**
 * Every queue whose jobs act for one institute (`job.data.tenantId`): its waiting and delayed jobs
 * are dropped when the institute becomes read-only, and the job runner refuses any that still
 * runs. (The SMS queue's login codes carry no institute and are kept.)
 */
export const DROPPED_QUEUES = [
  'sms',
  'student-import',
  'fees',
  'exams',
  'devices',
  'notices',
  'payments',
  'promotions',
  'admission',
  'admission-sms',
  'admission-results',
  // Build program item 3b: posting the fees' and donations' money into the books (its nightly
  // job carries no institute and stays).
  'accounts-posting',
  // Diary DI-3b: its one nightly job (the evening SMS) carries no institute and stays; the runner
  // refuses a read-only institute and the run takes it off the evening list.
  'diary',
] as const;

/**
 * Kept on purpose: the export (what a read-only institute's owners are left with), this, the
 * daily log retention (its one job carries no institute; it runs for read-only institutes too),
 * the platform's daily trial job (self-serve step 4a: its one job names no institute; it makes
 * the lapsed trials read-only through this module), the platform's monthly invoice job
 * (step 5a: its one job names no institute) and the sign-up's nightly job (step 6a: its one job
 * names no institute; it finishes sign-ups and deletes old requests).
 */
export const KEPT_QUEUES = [
  'institute-exports',
  EXITS_QUEUE,
  'log-retention',
  'platform-trials',
  'platform-billing',
  'platform-signups',
] as const;

/**
 * Institutes with an exit not yet read-only (a sorted set of lower-case ids, scored by the time
 * they were listed): what the daily sweep visits, so it never queries across institutes.
 */
export const EXITS_OPEN_KEY = 'exits:open-institutes';
