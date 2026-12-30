import { describe, expect, it } from 'vitest';
import { estimateStartsOn, nextInvoiceOn } from './billing.module.js';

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
