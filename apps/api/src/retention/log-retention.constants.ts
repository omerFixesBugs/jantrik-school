// Log retention (institute exit X3, docs/exit.md → Retention): names only, so the exits' queue
// lists (exit-queues.ts) can name this queue without importing the module.

/** The daily retention job's queue. Its one job carries no institute (it visits every one). */
export const RETENTION_QUEUE = 'log-retention';
export const RETENTION_JOB = 'expire-logs';

/** Rows a retention function removes per call, each call its own transaction. */
export const RETENTION_BATCH = 5000;

/** The database functions, one step each (in this order: rows deleted before texts replaced). */
export type RetentionStep =
  'retention_sms_delete' | 'retention_sms_redact' | 'retention_audit_delete';
