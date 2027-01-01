import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@jantrik/db';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { databaseError, errorLabel } from '../common/startup-check.js';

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
  // A platform-made institute's billing starts on the 1st of a month (self-serve step 5a, SS-5a.6:
  // only a self-serve subscriber's may start on another day).
  PLATFORM_BAD_BILLING_START: [
    422,
    'BAD_BILLING_START',
    'Billing starts on the 1st of a month',
    'billingStartsOn',
  ],
  PLATFORM_BAD_MONTH: [422, 'BAD_MONTH', 'At most next month can be invoiced'],
  PLATFORM_BAD_RATE: [
    422,
    'BAD_RATE',
    'The rate must be from ৳0 to ৳100',
    'smsCostPerSegmentPaisa',
  ],
  // Self-serve step 2b (SS-2b): a price for every module, each and the minimum ৳0 to ৳10,00,000.
  // The request schemas refuse these first.
  PLATFORM_BAD_PRICES: [422, 'BAD_PRICES', 'Each price must be from ৳0 to ৳10,00,000'],
  // Self-serve step 2c (SS-2c.2, SS-2c.4): a package's names, modules or bands, or a plan's
  // package (none for PACKAGE, or one off sale). The request schemas refuse most of these first.
  PLATFORM_BAD_PACKAGE: [422, 'BAD_PACKAGE', 'Check the package: its names, modules and bands'],
  PLATFORM_BAD_BILLING_MODELS: [
    422,
    'BAD_BILLING_MODELS',
    'Modules, packages or both',
    'billingModels',
  ],
  // Self-serve step 4a (SS-4a.2): a trial of 7 to 60 days, 0 to 100 SMS a day. The request
  // schema refuses these first.
  PLATFORM_BAD_TRIAL_SETTINGS: [
    422,
    'BAD_TRIAL_SETTINGS',
    'A trial lasts 7 to 60 days, with 0 to 100 SMS a day',
  ],
  PLATFORM_SETTINGS_MISSING: [500, 'SETTINGS_MISSING', 'The platform settings row is missing'],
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
  // Self-serve step 5b (SS-5b.1, SS-5b.8, SS-5b.9): Jantrik's bKash number, a claim already
  // decided (two approvals at once: one payment, the other this), a bKash reference already on a
  // payment (either path). The request schemas refuse a bad number first.
  PLATFORM_BAD_BKASH_NUMBER: [
    422,
    'BAD_BKASH_NUMBER',
    'A Bangladeshi mobile number, such as 01712345678',
    'bkashNumber',
  ],
  PLATFORM_CLAIM_DECIDED: [409, 'CLAIM_DECIDED', 'This claim was already approved or rejected'],
  PLATFORM_BKASH_REFERENCE_USED: [
    409,
    'BKASH_REFERENCE_USED',
    'A bKash payment with this TrxID is already recorded',
    'reference',
  ],
  // The security review of b32a06a1: a self-serve institute's bKash payment needs its TrxID.
  PLATFORM_BKASH_REFERENCE_SHAPE: [
    422,
    'BKASH_REFERENCE_SHAPE',
    'Enter the bKash TrxID alone: 8 to 12 letters and digits',
    'reference',
  ],
  // Self-serve step 6c (SS-6c.1, SS-6c.4, SS-6c.6, SS-6c.7): sign-up's settings (the request
  // schema refuses them first); a request no longer waiting (two admins at once: one decides, the
  // other this); the link name taken since the request was made, or the admin's pick taken or not
  // a link name; the type no longer offered; another trial only for a completed request, once.
  PLATFORM_BAD_SIGNUP_SETTINGS: [
    422,
    'BAD_SIGNUP_SETTINGS',
    'Open, needs approval or closed, with 0 to 1,000 sign-ups a day',
  ],
  PLATFORM_SIGNUP_NOT_WAITING: [
    409,
    'SIGNUP_NOT_WAITING',
    'This request was already approved or rejected',
  ],
  PLATFORM_SLUG_TAKEN: [
    409,
    'SLUG_TAKEN',
    'Another institute or sign-up has this link name: pick another, or reject the request',
    'slug',
  ],
  PLATFORM_BAD_SLUG: [422, 'BAD_SLUG', 'Not a link name that can be used', 'slug'],
  PLATFORM_SIGNUP_TYPE_GONE: [
    409,
    'SIGNUP_TYPE_GONE',
    'This institute type is no longer offered: reject the request',
  ],
  PLATFORM_SIGNUP_NOT_RELEASABLE: [
    409,
    'SIGNUP_NOT_RELEASABLE',
    'Another trial can be granted only once, for a completed sign-up',
  ],
};

export function platformDbError(error: unknown): never {
  const message = error instanceof Error ? error.message : '';
  if (/PLATFORM_NOT_FOUND/.test(message)) throw new NotFoundException('Not found');
  const key = /PLATFORM_[A-Z_]+/.exec(message)?.[0];
  const known = key ? KNOWN[key] : undefined;
  if (known) {
    const [status, code, text, field] = known;
    throw apiError(status, code, text, field ? { field } : undefined);
  }
  throw error;
}

/**
 * A value the database refused as such: a CHECK (23514), a character text cannot hold (22021, a
 * NUL), an untranslatable one (22P05), or a time it cannot take (22007, 22008, 22009). The request
 * schemas refuse these first.
 */
const BAD_INPUT = new Set(['23514', '22021', '22P05', '22007', '22008', '22009']);
const supportLog = new Logger('PlatformSupport');

/**
 * `platformDbError` for the support and trial-request routes only (phase 2 item 7b); every other
 * platform route keeps `platformDbError` alone, where such a failure is a logged 500. The closed-
 * ticket trigger (`SUPPORT_TICKET_CLOSED`) is 409 TICKET_CLOSED. A value the database refused that
 * the request schema let through is a 400, logged at warn by its codes only (a CHECK's message
 * repeats the row, so it is never logged or echoed).
 */
export function supportDbError(error: unknown): never {
  const message = error instanceof Error ? error.message : '';
  if (/PLATFORM_[A-Z_]+/.test(message)) platformDbError(error);
  if (/SUPPORT_TICKET_CLOSED/.test(message)) {
    throw apiError(409, 'TICKET_CLOSED', 'This ticket is closed');
  }
  const code = databaseError(error)?.code;
  if (typeof code === 'string' && BAD_INPUT.has(code)) {
    supportLog.warn(`A value the database refused, answered 400: ${errorLabel(error)}`);
    throw new BadRequestException({ statusCode: 400, message: 'Validation failed', errors: [] });
  }
  throw error;
}
