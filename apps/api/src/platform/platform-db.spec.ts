import { BadRequestException, HttpException, Logger, NotFoundException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { platformDbError, supportDbError } from './platform-db.js';

// How a platform function's failure reaches the admin. `platformDbError` (every platform route)
// maps the functions' own `PLATFORM_…` refusals and passes anything else on (a logged 500).
// `supportDbError` (the support and trial-request routes only, phase 2 item 7b) also answers a
// value the database refused as such with a 400, logged at warn, and the closed-ticket trigger
// with 409 TICKET_CLOSED.

/** An error as Prisma's driver adapter raises it for a failed raw query. */
const dbError = (code: string, message: string) =>
  Object.assign(new Error(`Raw query failed. Code: \`${code}\`. Message: \`${message}\``), {
    name: 'PrismaClientKnownRequestError',
    code: 'P2010',
    meta: { driverAdapterError: { cause: { originalCode: code, originalMessage: message } } },
  });

const caught = (map: (e: unknown) => never, error: unknown): unknown => {
  try {
    map(error);
  } catch (e) {
    return e;
  }
  throw new Error('the mapper returned');
};
const answer = (e: unknown) =>
  e instanceof HttpException ? [e.getStatus(), e.getResponse()] : ['passed on', e];

afterEach(() => vi.restoreAllMocks());

describe('platformDbError (every platform route)', () => {
  it("maps the functions' own refusals", () => {
    expect(answer(caught(platformDbError, dbError('P0001', 'PLATFORM_STALE')))).toEqual([
      409,
      expect.objectContaining({ code: 'STALE' }),
    ]);
    expect(caught(platformDbError, dbError('P0001', 'PLATFORM_NOT_FOUND'))).toBeInstanceOf(
      NotFoundException,
    );
  });

  // Self-serve step 5b (SS-5b.1, SS-5b.8, SS-5b.9): a decided claim, a bKash reference already
  // used by either path, a number that is not a Bangladeshi mobile.
  it('maps the bKash claims’ refusals', () => {
    for (const [marker, status, code] of [
      ['PLATFORM_CLAIM_DECIDED', 409, 'CLAIM_DECIDED'],
      ['PLATFORM_BKASH_REFERENCE_USED', 409, 'BKASH_REFERENCE_USED'],
      // The security review of b32a06a1 (b): a self-serve institute's bKash payment needs a TrxID.
      ['PLATFORM_BKASH_REFERENCE_SHAPE', 422, 'BKASH_REFERENCE_SHAPE'],
      ['PLATFORM_BAD_BKASH_NUMBER', 422, 'BAD_BKASH_NUMBER'],
    ] as const) {
      expect(answer(caught(platformDbError, dbError('P0001', marker)))).toEqual([
        status,
        expect.objectContaining({ code }),
      ]);
    }
  });

  // SS-5a4.5 (the review of #221, round 2; default, owner to confirm, 31 Dec 2026): a void while
  // the owner's bKash claim on the invoice waits; the void's other refusals as before.
  it('maps the void’s refusals: a bKash claim waiting, payments, closed', () => {
    expect(
      answer(caught(platformDbError, dbError('P0001', 'PLATFORM_INVOICE_HAS_PENDING_CLAIM'))),
    ).toEqual([
      409,
      expect.objectContaining({
        code: 'HAS_PENDING_CLAIM',
        message:
          'This invoice has a bKash claim waiting. Reject the claim to void the invoice; once a claim is approved, the invoice has a payment and cannot be voided.',
      }),
    ]);
    for (const [marker, code] of [
      ['PLATFORM_INVOICE_HAS_PAYMENTS', 'HAS_PAYMENTS'],
      ['PLATFORM_INVOICE_CLOSED', 'INVOICE_CLOSED'],
    ] as const) {
      expect(answer(caught(platformDbError, dbError('P0001', marker)))).toEqual([
        409,
        expect.objectContaining({ code }),
      ]);
    }
  });

  // Review round 2 of #212: the billing helper's isolation guard is a server fault (the API's
  // transactions are READ COMMITTED), so it stays the database's error: a logged 500, never a 4xx.
  it('passes the billing’s READ COMMITTED refusal on unchanged (a logged 500, never a 4xx)', () => {
    const error = dbError(
      'P0001',
      'PLATFORM_READ_COMMITTED: invoices are generated under READ COMMITTED only',
    );
    expect(caught(platformDbError, error)).toBe(error);
  });

  it('passes a CHECK failure, a NUL or a bad time on unchanged (a 500, as on main)', () => {
    for (const code of ['23514', '22021', '22P05', '22007', '22008', '22009']) {
      const error = dbError(code, 'new row violates check constraint');
      expect(caught(platformDbError, error)).toBe(error);
    }
  });
});

describe('supportDbError (support and trial-request routes)', () => {
  it("maps the functions' own refusals first", () => {
    expect(answer(caught(supportDbError, dbError('P0001', 'PLATFORM_TICKET_CLOSED')))).toEqual([
      409,
      expect.objectContaining({ code: 'TICKET_CLOSED' }),
    ]);
    expect(answer(caught(supportDbError, dbError('P0001', 'PLATFORM_STALE')))).toEqual([
      409,
      expect.objectContaining({ code: 'STALE' }),
    ]);
  });

  it('the closed-ticket trigger is a 409 TICKET_CLOSED, not a 400', () => {
    const error = dbError('23514', 'SUPPORT_TICKET_CLOSED: a closed ticket is final');
    expect(answer(caught(supportDbError, error))).toEqual([
      409,
      expect.objectContaining({ code: 'TICKET_CLOSED' }),
    ]);
  });

  it('a value the database refused is a 400, logged at warn by its codes only', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    for (const code of ['23514', '22021', '22P05', '22007', '22008', '22009']) {
      const e = caught(supportDbError, dbError(code, 'row (tenant 1234) failed'));
      expect(e).toBeInstanceOf(BadRequestException);
      expect(answer(e)).toEqual([
        400,
        { statusCode: 400, message: 'Validation failed', errors: [] },
      ]);
    }
    expect(warn).toHaveBeenCalledTimes(6);
    const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('23514');
    expect(logged).not.toContain('tenant 1234');
  });

  it('anything else is passed on (a logged 500)', () => {
    for (const error of [dbError('42883', 'function does not exist'), new Error('boom')]) {
      expect(caught(supportDbError, error)).toBe(error);
    }
  });
});
