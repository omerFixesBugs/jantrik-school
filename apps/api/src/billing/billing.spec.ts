import { HttpException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import { describe, expect, it } from 'vitest';
import { claimRefusal, estimateStartsOn, nextInvoiceOn } from './billing.module.js';

// What /billing says comes next (the review of #215, round 1): never the next 1st while the
// first invoice is still to come on the billing start's own day.
describe('nextInvoiceOn', () => {
  const at = (billingStartsOn: string | null, firstInvoiced = false, state = 'active' as const) =>
    nextInvoiceOn({ state, billingStartsOn, today: '2027-01-15', firstInvoiced });

  it('a billing start ahead: that day', () => {
    expect(at('2027-02-01')).toBe('2027-02-01');
    expect(at('2027-01-16')).toBe('2027-01-16');
  });

  it('billing starts today and its first invoice is not there yet: today', () => {
    expect(at('2027-01-15')).toBe('2027-01-15');
  });

  it('the first invoice issued (or voided), or billing started before today: the next 1st', () => {
    expect(at('2027-01-15', true)).toBe('2027-02-01');
    expect(at('2027-01-01')).toBe('2027-02-01');
    expect(at('2026-12-20', true)).toBe('2027-02-01');
    expect(
      nextInvoiceOn({
        state: 'active',
        billingStartsOn: '2026-12-01',
        today: '2026-12-31',
        firstInvoiced: true,
      }),
    ).toBe('2027-01-01');
  });

  it('nothing while nothing is chosen, a lapsed trial waits, or the plan is custom', () => {
    expect(at(null)).toBeNull();
    for (const state of ['trial', 'lapsed', 'waiting', 'custom', 'closed'] as const) {
      expect(
        nextInvoiceOn({
          state,
          billingStartsOn: '2027-01-15',
          today: '2027-01-15',
          firstInvoiced: false,
        }),
      ).toBeNull();
    }
  });
});

// Self-serve step 5a-2 (SS-5a2.7): the count /billing shows is the one the next invoice will bill,
// the average daily count over the month before its first day; this is that day, as the database
// will set it.
describe('estimateStartsOn', () => {
  const from = (
    state: 'trial' | 'lapsed' | 'active' | 'waiting' | 'custom' | 'closed',
    o: { trialEndsOn?: string | null; nextInvoiceOn?: string | null } = {},
  ) =>
    estimateStartsOn({
      state,
      today: '2027-01-15',
      trialEndsOn: o.trialEndsOn ?? null,
      nextInvoiceOn: o.nextInvoiceOn ?? null,
    });

  it('a trial: the day after it ends, or today once it has ended (as billing_apply_subscription)', () => {
    expect(from('trial', { trialEndsOn: '2027-01-20' })).toBe('2027-01-21');
    expect(from('trial', { trialEndsOn: '2027-01-15' })).toBe('2027-01-16');
    expect(from('trial', { trialEndsOn: '2027-01-14' })).toBe('2027-01-15');
    expect(from('trial', { trialEndsOn: '2027-01-31' })).toBe('2027-02-01');
    expect(from('trial')).toBe('2027-01-15');
  });

  it('a lapsed trial: today', () => {
    expect(from('lapsed', { trialEndsOn: '2027-01-01' })).toBe('2027-01-15');
  });

  it('a subscriber: its next invoice; with none, and every other state, the next 1st', () => {
    expect(from('active', { nextInvoiceOn: '2027-01-15' })).toBe('2027-01-15');
    expect(from('active', { nextInvoiceOn: '2027-02-01' })).toBe('2027-02-01');
    expect(from('active')).toBe('2027-02-01');
    for (const state of ['waiting', 'custom', 'closed'] as const) {
      expect(from(state, { nextInvoiceOn: '2027-01-20' })).toBe('2027-02-01');
    }
  });
});

// Self-serve step 5b (SS-5b.3 to SS-5b.6): the database's refusals of a claim the API's own checks
// let through (a race, or what only the database knows), as the owner's page reads them.
describe('claimRefusal', () => {
  /** As Prisma's pg adapter raises a raw query's failure. */
  const failed = (code: string, message: string, index?: string) =>
    new Prisma.PrismaClientKnownRequestError(`Raw query failed. Message: \`${message}\``, {
      code: code === '23505' ? 'P2002' : 'P2010',
      clientVersion: 'test',
      meta: {
        driverAdapterError: {
          cause: {
            originalCode: code,
            originalMessage: message,
            ...(index ? { constraint: { index } } : {}),
          },
        },
      },
    });
  const answer = (error: unknown) => {
    const e = claimRefusal(error);
    return e instanceof HttpException ? [e.getStatus(), e.getResponse()] : e;
  };

  it('maps the guard’s refusals', () => {
    for (const [marker, status, code] of [
      ['CLAIM_NOT_OWNER', 403, 'CLAIM_NOT_OWNER'],
      ['CLAIM_NOT_OPEN', 409, 'CLAIM_NOT_OPEN'],
      ['CLAIM_CLOSED', 409, 'CLAIM_CLOSED'],
      ['CLAIM_INVOICE_CLOSED', 409, 'CLAIM_INVOICE_CLOSED'],
      ['CLAIM_BAD_AMOUNT', 422, 'CLAIM_BAD_AMOUNT'],
    ] as const) {
      expect(answer(failed('P0001', `${marker}: refused`)), marker).toEqual([
        status,
        expect.objectContaining({ code }),
      ]);
    }
    // Not found under row-level security.
    expect(answer(failed('P0001', 'CLAIM_NOT_FOUND: no such invoice'))).toEqual([
      404,
      expect.objectContaining({ code: 'NOT_FOUND' }),
    ]);
  });

  it('maps the two unique indexes, by name, with or without the adapter’s detail', () => {
    expect(answer(failed('23505', 'duplicate key', 'platform_payment_claims_trx_once'))).toEqual([
      409,
      expect.objectContaining({ code: 'CLAIM_TRX_TAKEN' }),
    ]);
    expect(
      answer(failed('23505', 'duplicate key value violates "platform_payment_claims_one_waiting"')),
    ).toEqual([409, expect.objectContaining({ code: 'CLAIM_WAITING' })]);
  });

  it('passes anything else on (a logged 500)', () => {
    expect(claimRefusal(failed('23505', 'duplicate key', 'another_index'))).toBeNull();
    expect(claimRefusal(failed('P0001', 'BILLING_CLOSED'))).toBeNull();
    expect(claimRefusal(new Error('CLAIM_CLOSED'))).toBeNull();
  });
});
