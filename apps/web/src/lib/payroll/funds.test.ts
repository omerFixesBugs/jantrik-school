import type { PayrollFundOption } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { employeeFundChoices, fundById, fundMark, payslipFundChoices } from './funds';

/**
 * Payroll 4c, review round 1 of #84: which funds the run screen and the employee form offer, and
 * how a fund that can no longer pay salaries shows (as itself, marked; never as General).
 */
const fund = (id: string, over: Partial<PayrollFundOption> = {}): PayrollFundOption => ({
  id,
  nameBn: id,
  nameEn: null,
  isGeneral: false,
  restricted: false,
  isActive: true,
  canPaySalaries: true,
  ...over,
});
const general = fund('general', { isGeneral: true });
const zakat = fund('zakat', { restricted: true });
const zakatOff = fund('zakat', { restricted: true, canPaySalaries: false });
const closed = fund('closed', { isActive: false, canPaySalaries: false });
const ids = (choices: { id: string }[] | undefined) => choices?.map((c) => c.id);

describe('a fund’s mark and name', () => {
  it('closed, no longer paying salaries, or none; null names the General fund', () => {
    expect(fundMark(zakat)).toBeNull();
    expect(fundMark(zakatOff)).toBe('NOT_PAYING');
    expect(fundMark(closed)).toBe('CLOSED');
    expect(fundById([general, zakat], null)).toBe(general);
    expect(fundById([general, zakat], 'zakat')).toBe(zakat);
    expect(fundById([general, zakat], 'gone')).toBeUndefined();
  });
});

describe('the run screen’s fund on a draft payslip', () => {
  it('hidden when only General may pay and the payslip is General’s', () => {
    expect(payslipFundChoices([general], { fundId: null, fundChosen: false })).toBeNull();
    expect(payslipFundChoices([general, zakatOff], { fundId: null, fundChosen: false })).toBeNull();
  });

  it('a person paid from zakat may be paid from General for one month (General offered)', () => {
    const c = payslipFundChoices([general, zakat], { fundId: 'zakat', fundChosen: false })!;
    expect(c.own).toMatchObject({ id: 'zakat', mark: null });
    expect(ids(c.options)).toEqual(['general']);
  });

  it('a person paid from General: the other funds that may pay', () => {
    const c = payslipFundChoices([general, zakat], { fundId: null, fundChosen: false })!;
    expect(c.own).toMatchObject({ id: 'general' });
    expect(ids(c.options)).toEqual(['zakat']);
  });

  it('a chosen fund: every fund that may pay (choosing the person’s own sets it back)', () => {
    const c = payslipFundChoices([general, zakat], { fundId: 'zakat', fundChosen: true })!;
    expect(c.own).toBeNull();
    expect(ids(c.options)).toEqual(['general', 'zakat']);
  });

  it('the person’s fund no longer pays salaries: shown as itself, marked; General offered', () => {
    const c = payslipFundChoices([general, zakatOff], { fundId: 'zakat', fundChosen: false })!;
    expect(c.own).toMatchObject({ id: 'zakat', mark: 'NOT_PAYING' });
    expect(ids(c.options)).toEqual(['general']);
    const gone = payslipFundChoices([general, closed], { fundId: 'closed', fundChosen: false })!;
    expect(gone.own).toMatchObject({ id: 'closed', mark: 'CLOSED' });
  });

  it('a chosen fund that no longer pays stays in the list, marked, so it shows as itself', () => {
    const c = payslipFundChoices([general, zakatOff], { fundId: 'zakat', fundChosen: true })!;
    expect(c.options.map((o) => [o.id, o.mark])).toEqual([
      ['zakat', 'NOT_PAYING'],
      ['general', null],
    ]);
  });
});

describe('the employee form’s paying fund', () => {
  it('the funds other than General that may pay (General is the empty choice)', () => {
    expect(ids(employeeFundChoices([general, zakat, zakatOff], null) ?? undefined)).toEqual([
      'zakat',
    ]);
    expect(employeeFundChoices([general], null)).toBeNull();
    expect(employeeFundChoices([general], 'general')).toBeNull();
  });

  it('a person on a fund that no longer pays: shown as itself, marked, even with no other fund', () => {
    expect(employeeFundChoices([general, zakatOff], 'zakat')!.map((o) => [o.id, o.mark])).toEqual([
      ['zakat', 'NOT_PAYING'],
    ]);
    expect(
      employeeFundChoices([general, zakat, closed], 'closed')!.map((o) => [o.id, o.mark]),
    ).toEqual([
      ['closed', 'CLOSED'],
      ['zakat', null],
    ]);
  });
});
