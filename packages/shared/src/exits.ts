import type { IsoDate } from './dates.js';

// An institute leaves (docs/exit.md → The exit lifecycle; decisions X-A, X-L, X-M). The request
// bodies are in exits-schema.ts (zod), so the browser can use these without loading zod.

/** X-L: the owners may export for at least this many days after access ends. */
export const EXIT_EXPORT_DAYS = 30;

/**
 * Who recorded an exit (self-serve step 4a, SS-4a.3; `exit_kind`): a platform admin, or the
 * system when a self-serve trial lapsed (or, from step 5, an invoice stayed unpaid). A system exit
 * has no requester: the pages say "the system".
 */
export const EXIT_KINDS = ['ADMIN', 'TRIAL_LAPSED', 'UNPAID'] as const;
export type ExitKind = (typeof EXIT_KINDS)[number];

/** One exit of an institute, as the platform sees it (GET /platform/institutes/:id/exits). */
export interface PlatformInstituteExit {
  id: string;
  kind: ExitKind;
  requestedAt: string;
  /** The platform admin who recorded it (their name); null for a system exit (`kind`). */
  requestedBy: string | null;
  reason: string;
  /** From this day the institute is read-only (ARCHIVED): only its owners sign in, to export. */
  accessEndsOn: IsoDate;
  /** The owners may export until this day. */
  exportUntil: IsoDate;
  /** The purge may run only after this day (by a platform admin's command, X2b). */
  deleteAfter: IsoDate;
  /** When read-only started, and the status it returns to if the exit is cancelled. */
  archivedAt: string | null;
  previousStatus: 'TRIAL' | 'ACTIVE' | 'SUSPENDED' | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  deletedAt: string | null;
}

/**
 * GET /me/exit-notice (the institute's owners): the institute's open exit, or null. `readOnly`:
 * access has ended (the institute is ARCHIVED); only reading and the export are left.
 */
export interface ExitNotice {
  exit: {
    /**
     * TRIAL_LAPSED: the free trial ended (the wording says so); UNPAID: an invoice was not paid in
     * time, and paying it opens the institute again (self-serve step 5c, SS-5c.11); ADMIN: Jantrik
     * closes access.
     */
    kind: ExitKind;
    accessEndsOn: IsoDate;
    exportUntil: IsoDate;
    deleteAfter: IsoDate;
    readOnly: boolean;
  } | null;
}

/** 403 code of a write in a read-only (ARCHIVED) institute. */
export const INSTITUTE_READ_ONLY = 'INSTITUTE_READ_ONLY';
