import { PAYROLL_PAY_MANY_MAX } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { payManyChoice, payManyTooMany } from './pay-many';

const rows = (n: number, method = 'CASH') =>
  Array.from({ length: n }, (_, i) => ({ payslipId: `p${i}`, payoutMethod: method }));

describe('pay many (review round 2 of #82: at most PAYROLL_PAY_MANY_MAX at once)', () => {
  it('starts with the payslips paid that way, at most the cap: the rest in a second batch', () => {
    const mixed = [...rows(2), { payslipId: 'b1', payoutMethod: 'BANK' }];
    expect([...payManyChoice(mixed, 'CASH')]).toEqual(['p0', 'p1']);
    expect([...payManyChoice(mixed, 'BANK')]).toEqual(['b1']);
    expect([...payManyChoice(mixed, 'CHEQUE')]).toEqual([]);
    const chosen = payManyChoice(rows(PAYROLL_PAY_MANY_MAX + 5), 'CASH');
    expect(chosen.size).toBe(PAYROLL_PAY_MANY_MAX);
    expect(chosen.has(`p${PAYROLL_PAY_MANY_MAX}`)).toBe(false);
  });

  it('more than the cap chosen by hand is too many to send', () => {
    expect(payManyTooMany(PAYROLL_PAY_MANY_MAX)).toBe(false);
    expect(payManyTooMany(PAYROLL_PAY_MANY_MAX + 1)).toBe(true);
  });
});
