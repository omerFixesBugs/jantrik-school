import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { DEFAULT_ACCOUNTS } from '../src/reference-data/accounts-chart.js';
import { appClient } from './helpers.js';
import {
  addAdvance,
  addEmployee,
  addPayslip,
  addRun,
  addStructure,
  approve,
  payrollInstitute,
  type PayrollInstitute,
} from './payroll-support.js';

/**
 * Payroll 4c (build program item 4, docs/accounts.md → Posting) as jantrik_app: which fund pays
 * it (a person's fund, a payslip's chosen fund frozen once issued, a restricted fund only with
 * "pays salaries" on, never another institute's fund) and payroll's posting maps (their shapes,
 * one each, the component fixed). The posting itself is tested through the API
 * (payroll-posting.e2e-spec.ts).
 */
describe('payroll posting: funds and maps as jantrik_app', () => {
  let app: PrismaClient;
  let other: PayrollInstitute;
  let otherFund: string;

  const as =
    (s: PayrollInstitute) =>
    <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> =>
      withTenant(app, s.tenantId, fn);
  const fund = (tx: TenantTx, s: PayrollInstitute, nameBn: string, restricted = false) =>
    tx.accountFund.create({ data: { tenantId: s.tenantId, nameBn, restricted } }).then((f) => f.id);
  const account = (
    tx: TenantTx,
    s: PayrollInstitute,
    code: string,
    kind: 'EXPENSE' | 'LIABILITY' | 'INCOME',
  ) =>
    tx.account
      .create({ data: { tenantId: s.tenantId, code, nameBn: `হিসাব ${code}`, kind } })
      .then((a) => a.id);

  beforeAll(async () => {
    app = appClient();
    other = await payrollInstitute(app);
    otherFund = await as(other)((tx) => fund(tx, other, 'অন্য প্রতিষ্ঠানের তহবিল'));
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('the default chart has salaries payable 2002 and salary deductions 4302', () => {
    expect(DEFAULT_ACCOUNTS.find((a) => a.systemKey === 'SALARIES_PAYABLE')).toMatchObject({
      code: '2002',
      kind: 'LIABILITY',
      group: 'PAYABLES',
    });
    expect(DEFAULT_ACCOUNTS.find((a) => a.systemKey === 'SALARY_DEDUCTIONS')).toMatchObject({
      code: '4302',
      kind: 'INCOME',
      group: 'OTHER_INCOME',
    });
  });

  it('a person’s fund: open, unrestricted or saying it pays salaries; never another institute’s', async () => {
    const s = await payrollInstitute(app);
    const { emp, zakat, closed } = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const open = await fund(tx, s, 'মাদরাসা তহবিল');
      await tx.payrollEmployee.update({ where: { id: emp }, data: { payingFundId: open } });
      const closed = await fund(tx, s, 'বন্ধ তহবিল');
      await tx.accountFund.update({ where: { id: closed }, data: { isActive: false } });
      return { emp, zakat: await fund(tx, s, 'যাকাত তহবিল', true), closed };
    });
    const setFund = (payingFundId: string) =>
      as(s)((tx) => tx.payrollEmployee.update({ where: { id: emp }, data: { payingFundId } }));
    await expect(setFund(zakat)).rejects.toThrow(/PAYROLL_FUND_RESTRICTED/);
    await expect(setFund(closed)).rejects.toThrow(/PAYROLL_FUND_CLOSED/);
    await expect(setFund(otherFund)).rejects.toThrow();
    // "Pays salaries" on (a column of its own: the grant), then the restricted fund may.
    await as(s)((tx) =>
      tx.accountFund.update({ where: { id: zakat }, data: { paysSalaries: true } }),
    );
    await setFund(zakat);
  });

  it('a payslip’s fund: chosen on a draft (the same rule), never chosen without one, frozen once issued', async () => {
    const s = await payrollInstitute(app);
    const { slip, run, zakat, open } = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      await addStructure(tx, s, emp, 1_000_000);
      const run = await addRun(tx, s);
      const slip = await addPayslip(tx, s, run, emp, 1_000_000);
      return {
        slip,
        run,
        zakat: await fund(tx, s, 'যাকাত তহবিল', true),
        open: await fund(tx, s, 'মাদরাসা তহবিল'),
      };
    });
    await expect(
      as(s)((tx) =>
        tx.payrollPayslip.update({
          where: { id: slip },
          data: { fundId: zakat, fundChosen: true },
        }),
      ),
    ).rejects.toThrow(/PAYROLL_FUND_RESTRICTED/);
    await expect(
      as(s)((tx) => tx.payrollPayslip.update({ where: { id: slip }, data: { fundChosen: true } })),
    ).rejects.toThrow(/payroll_payslips_fund_chosen/);
    await expect(
      as(s)((tx) =>
        tx.payrollPayslip.update({
          where: { id: slip },
          data: { fundId: otherFund, fundChosen: true },
        }),
      ),
    ).rejects.toThrow();
    await as(s)(async (tx) => {
      await tx.payrollPayslip.update({
        where: { id: slip },
        data: { fundId: open, fundChosen: true },
      });
      await approve(tx, run, s.owner);
    });
    await expect(
      as(s)((tx) =>
        tx.payrollPayslip.update({
          where: { id: slip },
          data: { fundId: null, fundChosen: false },
        }),
      ),
    ).rejects.toThrow(/PAYROLL_PAYSLIP_FROZEN/);
    const frozen = await as(s)((tx) =>
      tx.payrollPayslip.findUniqueOrThrow({ where: { id: slip } }),
    );
    expect(frozen).toMatchObject({ status: 'ISSUED', fundId: open, fundChosen: true });
  });

  it('payroll’s maps: a component’s expense (the component only), one account each; the component never changes', async () => {
    const s = await payrollInstitute(app);
    await as(s)(async (tx) => {
      const expense = await account(tx, s, '5011', 'EXPENSE');
      const payable = await account(tx, s, '2012', 'LIABILITY');
      const map = await tx.accountsPostingMap.create({
        data: {
          tenantId: s.tenantId,
          kind: 'PAYROLL_COMPONENT',
          componentId: s.basic,
          accountId: expense,
        },
      });
      await tx.accountsPostingMap.create({
        data: { tenantId: s.tenantId, kind: 'PAYROLL_PAYABLE', accountId: payable },
      });
      await tx.accountsPostingMap.update({ where: { id: map.id }, data: { accountId: payable } });
    });
    const write = (data: object) =>
      as(s)((tx) =>
        tx.accountsPostingMap.create({
          data: { tenantId: s.tenantId, ...data } as never,
        }),
      );
    const someAccount = await as(s)((tx) =>
      tx.account.findFirstOrThrow({ where: { code: '2012' } }).then((a) => a.id),
    );
    // Shapes.
    await expect(write({ kind: 'PAYROLL_COMPONENT', accountId: someAccount })).rejects.toThrow(
      /accounts_posting_maps_shape/,
    );
    await expect(
      write({ kind: 'PAYROLL_DEDUCTIONS', componentId: s.basic, accountId: someAccount }),
    ).rejects.toThrow(/accounts_posting_maps_shape/);
    // One each.
    await expect(write({ kind: 'PAYROLL_PAYABLE', accountId: someAccount })).rejects.toThrow(
      /Unique constraint|accounts_posting_maps_payroll_account/,
    );
    await expect(
      write({ kind: 'PAYROLL_COMPONENT', componentId: s.basic, accountId: someAccount }),
    ).rejects.toThrow(/Unique constraint|accounts_posting_maps_payroll_component/);
    // Another institute's component is never the target.
    const theirs = await as(other)((tx) =>
      tx.payrollComponent.findFirstOrThrow().then((c) => c.id),
    );
    await expect(
      write({ kind: 'PAYROLL_COMPONENT', componentId: theirs, accountId: someAccount }),
    ).rejects.toThrow();
    // The component never changes.
    await expect(
      as(s)(async (tx) => {
        const map = await tx.accountsPostingMap.findFirstOrThrow({
          where: { kind: 'PAYROLL_COMPONENT' },
        });
        await tx.accountsPostingMap.update({
          where: { id: map.id },
          data: { componentId: s.houseRent },
        });
      }),
    ).rejects.toThrow(/permission denied|POSTING_MAP_FIXED/);
  });

  // Review round 1 of #84: a fund holding a donation fund's money pays salaries only when it says
  // so (PB-68); an advance's fund is checked when it is given (PB-72).
  it('a donation fund’s books fund pays salaries only with "pays salaries" on; an advance’s fund is checked when given', async () => {
    const s = await payrollInstitute(app);
    const { emp, building, closed, zakat } = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const closed = await fund(tx, s, 'বন্ধ তহবিল');
      await tx.accountFund.update({ where: { id: closed }, data: { isActive: false } });
      return {
        emp,
        building: await fund(tx, s, 'ভবন তহবিল'),
        closed,
        zakat: await fund(tx, s, 'যাকাত তহবিল', true),
      };
    });
    const setFund = (payingFundId: string | null) =>
      as(s)((tx) => tx.payrollEmployee.update({ where: { id: emp }, data: { payingFundId } }));
    const advance = (fundId: string) =>
      as(s)((tx) => addAdvance(tx, s, emp, 10_000, { fundId, payout: false }));
    // An unrestricted fund pays salaries, until a donation fund's money goes into it.
    await setFund(building);
    await setFund(null);
    await as(s)(async (tx) => {
      const df = await tx.donationFund.create({
        data: {
          tenantId: s.tenantId,
          kind: 'CONSTRUCTION',
          nameBn: 'ভবন নির্মাণ',
          receiptPrefix: 'BN',
          restricted: false,
          createdById: s.owner,
        },
      });
      await tx.accountsPostingMap.create({
        data: {
          tenantId: s.tenantId,
          kind: 'DONATION_FUND',
          donationFundId: df.id,
          accountId: await account(tx, s, '4901', 'INCOME'),
          payoutAccountId: await account(tx, s, '5991', 'EXPENSE'),
          fundId: building,
        },
      });
    });
    await expect(setFund(building)).rejects.toThrow(/PAYROLL_FUND_DONATION/);
    await expect(advance(building)).rejects.toThrow(/PAYROLL_FUND_DONATION/);
    await expect(advance(zakat)).rejects.toThrow(/PAYROLL_FUND_RESTRICTED/);
    await expect(advance(closed)).rejects.toThrow(/PAYROLL_FUND_CLOSED/);
    await expect(advance(otherFund)).rejects.toThrow();
    // "Pays salaries" on: it may.
    await as(s)((tx) =>
      tx.accountFund.update({ where: { id: building }, data: { paysSalaries: true } }),
    );
    await setFund(building);
    await advance(building);
  });
});
