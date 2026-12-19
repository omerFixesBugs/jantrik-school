import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@jantrik/db';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { databaseError } from '../common/startup-check.js';

/** The platform request's transaction (app.platform_session set by PlatformContextInterceptor). */
@Injectable()
export class PlatformDb {
  constructor(private readonly context: RequestContext) {}

  get tx(): TenantTx {
    this.context.requirePlatform();
    const tx = this.context.tx;
    if (!tx) throw new Error('No platform transaction');
    return tx;
  }
}

/** What the platform functions raise (`RAISE EXCEPTION 'PLATFORM_…'`), as API errors. */
const KNOWN: Record<string, [status: number, code: string, message: string, field?: string]> = {
  PLATFORM_BAD_STATUS: [409, 'BAD_STATUS', 'Not possible in the institute’s current status'],
  PLATFORM_REASON_REQUIRED: [422, 'REASON_REQUIRED', 'A reason is required', 'reason'],
  PLATFORM_CORE_REQUIRED: [422, 'CORE_REQUIRED', 'The core module is always on'],
  PLATFORM_ALREADY_REGISTERED: [409, 'ALREADY_REGISTERED', 'The institute already has a plan'],
  PLATFORM_BAD_AMOUNT: [422, 'BAD_AMOUNT', 'More than is left to pay', 'amountPaisa'],
  PLATFORM_BAD_DATE: [422, 'BAD_DATE', 'The date is in the future or too far back'],
  PLATFORM_BAD_MONTH: [422, 'BAD_MONTH', 'At most next month can be invoiced'],
  PLATFORM_BAD_RATE: [
    422,
    'BAD_RATE',
    'The rate must be from ৳0 to ৳100',
    'smsCostPerSegmentPaisa',
  ],
  PLATFORM_INVOICE_CLOSED: [409, 'INVOICE_CLOSED', 'The invoice is already paid or void'],
  PLATFORM_INVOICE_HAS_PAYMENTS: [409, 'HAS_PAYMENTS', 'An invoice with payments cannot be voided'],
  PLATFORM_AMOUNT_TOO_LARGE: [422, 'AMOUNT_TOO_LARGE', 'The invoice amount is too large'],
  PLATFORM_EXPORT_IN_PROGRESS: [409, 'EXPORT_IN_PROGRESS', 'An export is already being made'],
  PLATFORM_EXPORT_DAILY_LIMIT: [409, 'EXPORT_DAILY_LIMIT', 'One export a day: try again tomorrow'],
  // An institute's exit (docs/exit.md → The exit lifecycle).
  PLATFORM_SLUG_MISMATCH: [
    422,
    'SLUG_MISMATCH',
    'Type the institute’s link name exactly to confirm',
    'confirmSlug',
  ],
  PLATFORM_EXIT_OPEN: [409, 'EXIT_OPEN', 'The institute already has an exit'],
  PLATFORM_EXIT_ACCESS_DATE: [
    422,
    'EXIT_ACCESS_DATE',
    'Access must end today or later, within a year',
    'accessEndsOn',
  ],
  PLATFORM_EXIT_EXPORT_DATE: [
    422,
    'EXIT_EXPORT_DATE',
    'The export window must last at least 30 days after access ends, at most a year',
    'exportUntil',
  ],
  PLATFORM_EXIT_DELETE_DATE: [
    422,
    'EXIT_DELETE_DATE',
    'Deletion must come after the export window, within a year of its end',
    'deleteAfter',
  ],
  PLATFORM_NO_OPEN_EXIT: [409, 'NO_OPEN_EXIT', 'The institute has no exit to cancel'],
  PLATFORM_EXIT_PURGED: [409, 'EXIT_PURGED', 'The institute’s data was already deleted'],
  // Support tickets and the trial-request inbox (phase 2 item 7b).
  PLATFORM_TICKET_CLOSED: [409, 'TICKET_CLOSED', 'This ticket is closed'],
  PLATFORM_BAD_TICKET_STATUS: [422, 'BAD_TICKET_STATUS', 'Not a status for this', 'status'],
  PLATFORM_BODY_REQUIRED: [422, 'BODY_REQUIRED', 'Write a message', 'body'],
  PLATFORM_NOTE_REQUIRED: [422, 'NOTE_REQUIRED', 'A note of 3 to 500 characters', 'note'],
  PLATFORM_TRIAL_REQUEST_CLOSED: [409, 'TRIAL_REQUEST_CLOSED', 'The request is already closed'],
  PLATFORM_STALE: [409, 'STALE', 'Someone changed this meanwhile: reload and try again'],
};

/**
 * Input the database refused as a value: a CHECK (23514), a character text cannot hold (22021, a
 * NUL) or an untranslatable one (22P05). The request schemas refuse these first; this keeps a gap
 * a 400 rather than a 500. The message is never echoed (a CHECK's detail repeats the row).
 */
const BAD_INPUT = new Set(['23514', '22021', '22P05']);

export function platformDbError(error: unknown): never {
  const message = error instanceof Error ? error.message : '';
  if (/PLATFORM_NOT_FOUND/.test(message)) throw new NotFoundException('Not found');
  const key = /PLATFORM_[A-Z_]+/.exec(message)?.[0];
  const known = key ? KNOWN[key] : undefined;
  if (known) {
    const [status, code, text, field] = known;
    throw apiError(status, code, text, field ? { field } : undefined);
  }
  const code = databaseError(error)?.code;
  if (typeof code === 'string' && BAD_INPUT.has(code)) {
    throw new BadRequestException({ statusCode: 400, message: 'Validation failed', errors: [] });
  }
  throw error;
}
