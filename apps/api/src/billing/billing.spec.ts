import { describe, expect, it } from 'vitest';
import { nextInvoiceOn } from './billing.module.js';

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
