import { expect, test, type Page } from '@playwright/test';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Build program item 4a (docs/payroll.md): the demo madrasa (nur-madrasa, PAYROLL on, no payroll
// data in the seed). Through the API (a password sign-in, no OTP): the usual components, the
// ustad and the kitab teacher on payroll with structures from two months back, last month's run.
// Then the owner, at 390 px in Bangla: checks the run, adds a line by hand with a reason,
// approves it with the token the screen showed, and sees numbered payslips, the salary sheet and
// a printable payslip (one with a deduction the pay did not cover); from 4b records a payout
// (recorded only) and sees it paid; from 4c sees payroll's accounts in the books' posting maps.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

interface Employee {
  id: string;
  userId: string;
  employeeCode: string;
}

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

test.describe.serial('payroll: a month prepared, checked and approved', () => {
  test.describe.configure({ timeout: 120_000 });
  let page: Page;
  let runId: string;
  let token: string;

  test.beforeAll(async ({ browser, baseURL }) => {
    token = await apiLogin(DEMO.madrasaOwner);
    const setup = await api<{
      today: string;
      components: { id: string; systemKey: string | null; nameEn: string | null }[];
    }>(token, '/payroll/setup');
    if (setup.components.length === 0) {
      await api(token, '/payroll/components/defaults', { method: 'POST' });
    }
    const { components } = await api<{
      components: { id: string; systemKey: string | null; nameEn: string | null }[];
    }>(token, '/payroll/setup');
    const basic = components.find((c) => c.systemKey === 'BASIC')!;
    const rent = components.find((c) => c.nameEn === 'House rent')!;
    const month = setup.today.slice(0, 7);
    const prev = addMonths(month, -1);

    // A re-run (a retried worker) finds them on payroll already.
    let employees = await api<Employee[]>(token, '/payroll/employees');
    if (employees.length < 2) {
      const staff = await api<{ userId: string; name: string }[]>(token, '/payroll/staff');
      const people = staff.filter((s) => s.name !== 'Mufti Abdur Rahman').slice(0, 2);
      for (const [i, p] of people.entries()) {
        const e = await api<Employee>(token, '/payroll/employees', {
          method: 'POST',
          json: {
            userId: p.userId,
            employeeCode: `E2E-${i + 1}`,
            designationBn: 'শিক্ষক',
            joinedOn: '2020-01-01',
            payoutMethod: i === 0 ? 'BKASH' : 'CASH',
            walletNo: i === 0 ? '01712345678' : undefined,
          },
        });
        await api(token, `/payroll/employees/${e.id}/structures`, {
          method: 'POST',
          json: {
            month: addMonths(month, -2),
            lines: [
              { componentId: basic.id, amountPaisa: 1_500_000 + i * 200_000 },
              { componentId: rent.id, basisPoints: 4000 },
            ],
          },
        });
      }
      employees = await api<Employee[]>(token, '/payroll/employees');
    }
    const runs = await api<{ id: string; month: string; kind: string; status: string }[]>(
      token,
      '/payroll/runs',
    );
    const live = runs.find(
      (r) => r.month === prev && r.kind === 'MONTHLY' && r.status !== 'CANCELLED',
    );
    runId =
      live?.id ??
      (
        await api<{ id: string }>(token, '/payroll/runs', {
          method: 'POST',
          json: { kind: 'MONTHLY', month: prev },
        })
      ).id;
    // E2E-1 owes more than a month's pay: the deduction is cut to what there is (and moves in
    // place when a line is added below), and the payslip says what was not deducted (PB-45).
    const draft = await api<{
      status: string;
      payslipList: { id: string; employeeCode: string; lines: { source: string }[] }[];
    }>(token, `/payroll/runs/${runId}`);
    const first = draft.payslipList.find((p) => p.employeeCode === 'E2E-1');
    if (draft.status === 'DRAFT' && first && !first.lines.some((l) => l.source === 'MANUAL')) {
      await api(token, `/payroll/payslips/${first.id}/lines`, {
        method: 'POST',
        json: {
          kind: 'DEDUCTION',
          labelBn: 'অগ্রিম সমন্বয়',
          amountPaisa: 3_000_000,
          reason: 'আগের মাসের অগ্রিম',
        },
      });
    }

    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.setDefaultNavigationTimeout(30_000);
    page.on('pageerror', (e) => console.log(`[payroll.spec] page error: ${e.message}`));
    page.on('response', (r) => {
      if (r.status() >= 400)
        console.log(`[payroll.spec] ${r.status()} ${r.request().method()} ${r.url()}`);
    });
    await passwordLogin(page, DEMO.madrasaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test.afterAll(async () => {
    await page.context().close();
  });

  test('the runs and the employees', async () => {
    await page.goto('/payroll');
    await expect(page.getByTestId('payroll-run-list')).toBeVisible();
    await expect(page.getByTestId('payroll-run-list')).toHaveText(/[০-৯]/);
    await expectClean(page, 'runs 390');
    await page.goto('/payroll/employees');
    // Employee codes are identifiers: ASCII.
    await expect(page.getByTestId('payroll-employee-E2E-1')).toBeVisible();
    await expectClean(page, 'employees 390');
  });

  test('a draft checked: flags, a line by hand with its reason; then approved', async () => {
    await page.goto(`/payroll/runs/${runId}`);
    const run = page.getByTestId('payroll-run');
    test.skip((await run.getAttribute('data-status')) !== 'DRAFT', 'approved by an earlier try');
    await expect(page.getByTestId('payroll-flags')).toContainText('প্রথম স্লিপ');
    await page.getByTestId('payroll-payslip-E2E-1').locator('summary').click();
    await page.getByTestId('payroll-add-line-E2E-1').click();
    await page.getByRole('textbox', { name: 'বিবরণ (বাংলা)' }).fill('পরীক্ষার দায়িত্ব ভাতা');
    await page.getByTestId('payroll-line-amount').fill('৫০০');
    await page.getByTestId('payroll-line-reason').fill('বার্ষিক পরীক্ষার দায়িত্ব');
    await page.getByTestId('payroll-line-confirm').click();
    await expect(page.getByTestId('payroll-payslip-E2E-1')).toContainText(
      'বার্ষিক পরীক্ষার দায়িত্ব',
    );
    await expectClean(page, 'run draft 390');

    await page.getByTestId('payroll-run-approve').click();
    await page.getByTestId('payroll-approve-confirm').click();
    await expect(run).toHaveAttribute('data-status', 'APPROVED');
  });

  test('numbered payslips, the salary sheet and a payslip on paper', async () => {
    await page.goto(`/payroll/runs/${runId}`);
    const slip = page.getByTestId('payroll-payslip-E2E-1');
    await expect(slip).toHaveAttribute('data-status', 'ISSUED');
    // Payslip numbers are identifiers: ASCII, PS-YYYY-NNNNNN.
    await expect(slip).toContainText(/PS-\d{4}-\d{6}/);

    await page.getByTestId('payroll-run-sheet').click();
    await expect(page.getByTestId('payroll-sheet-table')).toContainText('E2E-1');
    await expect(page.getByTestId('payroll-sheet-net')).toHaveText(/[০-৯]/);
    await expectClean(page, 'sheet 390');

    await page.goto(`/payroll/runs/${runId}`);
    await page.getByTestId('payroll-payslip-E2E-1').locator('summary').click();
    await page.getByTestId('payroll-print-E2E-1').click();
    await expect(page.getByTestId('payslip-number')).toHaveText(/^PS-\d{4}-\d{6}$/);
    await expect(page.getByTestId('payslip')).toContainText('••••5678');
    // A deduction the pay did not cover: what was due, and what was not deducted.
    await expect(page.getByTestId('payslip-net')).toHaveText(/০/);
    await expect(page.getByTestId('payslip-line-cut')).toContainText('কাটা যায়নি');
    await expect(page.getByTestId('payslip-shortfall')).toBeVisible();
    await expectClean(page, 'payslip 390');
  });

  // 4b: a payout recorded after the money was paid (Jantrik sends nothing anywhere).
  test('a payout recorded: the payslip is paid; the advances and payouts pages', async () => {
    // Every try pays through the screen (review round 1 of #82): a payout an earlier try (a
    // retried worker) recorded is voided first, so E2E-2 always starts unpaid.
    const before = await api<{ payouts: { id: string; employeeCode: string; status: string }[] }>(
      token,
      `/payroll/runs/${runId}/payments`,
    );
    for (const x of before.payouts) {
      if (x.employeeCode === 'E2E-2' && x.status === 'ACTIVE') {
        await api(token, `/payroll/payouts/${x.id}/void`, {
          method: 'POST',
          json: { reason: 'আগের চেষ্টার পরিশোধ' },
        });
      }
    }
    await page.goto(`/payroll/runs/${runId}`);
    const row = page.getByTestId('payroll-pay-row-E2E-2');
    await expect(row).toHaveAttribute('data-state', 'UNPAID');
    await page.getByTestId('payroll-pay-E2E-2').click();
    await expect(page.getByTestId('payroll-payout-dialog')).toBeVisible();
    await expectClean(page, 'payout dialog 390');
    await page.getByTestId('payroll-payout-confirm').click();
    await expect(row).toHaveAttribute('data-state', 'PAID');
    // E2E-1's deductions took the whole month (net 0): nothing to pay, counted as paid.
    const first = page.getByTestId('payroll-pay-row-E2E-1');
    await expect(first).toHaveAttribute('data-state', 'NOTHING_DUE');
    await expect(first).toContainText('দেওয়ার কিছু নেই');
    await expect(page.getByTestId('payroll-payments-totals')).toContainText('২ জনের ২ জন');
    await expect(page.getByTestId('payroll-payout-list')).toContainText('E2E-2');
    await expectClean(page, 'payments 390');
    await page.goto('/payroll/payouts');
    await expect(page.getByTestId('payroll-payouts')).toBeVisible();
    await expectClean(page, 'payouts 390');
    await page.goto('/payroll/advances');
    await expect(page.getByTestId('payroll-advances')).toBeVisible();
    await expectClean(page, 'advances 390');
  });

  // 4c: payroll posts into the books; its accounts are in the books' posting maps.
  test('the books: payroll’s accounts and each earning’s expense in the posting maps', async () => {
    await page.goto('/accounts/setup');
    const payroll = page.getByTestId('posting-payroll');
    await expect(payroll).toBeVisible();
    await expect(page.locator('#posting-PAYROLL_PAYABLE')).toBeVisible();
    await expectClean(page, 'payroll maps 390');
  });

  test('my payslips: my advances that fail to load say so, with a retry (review round 2 of #82)', async () => {
    const mine = '**/me/payslips/advances';
    await page.route(mine, (route) =>
      route.fulfill({ status: 500, json: { statusCode: 500, message: 'Internal server error' } }),
    );
    try {
      await page.goto('/me/payslips');
      const advances = page.getByTestId('my-advances');
      await expect(advances.getByRole('alert')).toBeVisible();
      await expect(advances.getByRole('button')).toBeVisible();
      await expectClean(page, 'my advances load error 390');
    } finally {
      await page.unroute(mine);
    }
  });
});
