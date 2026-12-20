import { randomUUID } from 'node:crypto';
import type { AccountsOverview, CashFlowReport } from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Build program item 3a: the demo madrasa's books (nur-madrasa, docs/demo-accounts.md → Accounts):
// started on the year's first day, with opening balances and a few vouchers. The owner signs in
// once for the whole file (a password sign-in; no OTP) at 390 px in Bangla, enters a receipt and a
// payment, and sees them in the cash book and a balanced trial balance.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test.describe.serial('accounts: vouchers, the cash book and the trial balance', () => {
  test.describe.configure({ timeout: 120_000 });
  let page: Page;

  test.beforeAll(async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    page = await context.newPage();
    // A step that cannot finish says where it stopped (an own context has no action timeout), and
    // the browser's errors and refused requests are in the job's log even if it is cut short.
    page.setDefaultTimeout(20_000);
    page.setDefaultNavigationTimeout(30_000);
    page.on('pageerror', (e) => console.log(`[accounts.spec] page error: ${e.message}`));
    page.on('response', (r) => {
      if (r.status() >= 400)
        console.log(`[accounts.spec] ${r.status()} ${r.request().method()} ${r.url()}`);
    });
    await passwordLogin(page, DEMO.madrasaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test.afterAll(async () => {
    await page.context().close();
  });

  test('the overview: each fund’s money, cash and bank', async () => {
    await page.goto('/accounts');
    const funds = page.getByTestId('accounts-funds');
    await expect(funds).toContainText('সাধারণ তহবিল');
    await expect(funds).toContainText('যাকাত তহবিল');
    // Bangla digits for amounts in the bn UI.
    await expect(funds).toHaveText(/[০-৯]/);
    await expect(page.getByTestId('accounts-books')).toContainText('1001 · হাতে নগদ');
    await expectClean(page, 'overview 390');
  });

  test('a receipt and a payment', async () => {
    await page.getByTestId('accounts-new-receipt').click();
    await expect(page).toHaveURL(/\/accounts\/vouchers\/new\?type=RECEIPT/);
    await page.getByRole('textbox', { name: 'বিবরণ', exact: true }).fill('পুরনো বই বিক্রি');
    await page
      .getByRole('combobox', { name: 'কী বাবদ এল', exact: true })
      .selectOption({ label: '4301 · অন্যান্য আয়' });
    await page.getByTestId('voucher-amount').fill('৭৫০');
    await expectClean(page, 'receipt 390');
    await page.getByTestId('voucher-submit').click();
    await expect(page).toHaveURL(/\/accounts\/vouchers\/[0-9a-f-]{36}$/);
    // The voucher number is an identifier: ASCII.
    await expect(page.getByTestId('voucher-number')).toHaveText(/^RV-\d{4}-\d{6}$/);
    await expect(page.getByTestId('voucher-lines')).toContainText('৭৫০');

    await page.goto('/accounts/vouchers/new?type=PAYMENT');
    await page.getByRole('textbox', { name: 'বিবরণ', exact: true }).fill('খাতা ও কলম কেনা');
    await page
      .getByRole('combobox', { name: 'কী বাবদ গেল', exact: true })
      .selectOption({ label: '5204 · স্টেশনারি ও ছাপা' });
    await page.getByTestId('voucher-amount').fill('২২০');
    await page.getByTestId('voucher-submit').click();
    await expect(page.getByTestId('voucher-number')).toHaveText(/^PV-\d{4}-\d{6}$/);
  });

  test('the cash book shows both, with a balance after each line', async () => {
    await page.goto('/accounts/reports');
    await page.getByTestId('report-link-cashBook').click();
    const table = page.getByTestId('ledger-table');
    await expect(table).toContainText('পুরনো বই বিক্রি');
    await expect(table).toContainText('খাতা ও কলম কেনা');
    await expect(page.getByTestId('ledger-closing')).toHaveText(/[০-৯]/);
    await expect(page.getByTestId('ledger-days')).toBeVisible();
    await expectClean(page, 'cash book 390');
  });

  test('the trial balance: debits equal credits', async () => {
    await page.goto('/accounts/reports/trial-balance');
    const total = page.getByTestId('trial-balance-total');
    await expect(total).toBeVisible();
    const cells = await total.locator('td').allInnerTexts();
    expect(cells).toHaveLength(3);
    expect(cells[1]!.trim()).toBe(cells[2]!.trim());
    await expect(page.getByTestId('trial-balance-table')).toContainText('3001 · প্রারম্ভিক স্থিতি');
    await expectClean(page, 'trial balance 390');
  });

  // Build program item 3b: a donation (made through the API, a password sign-in: no OTP) is in
  // the day book once posted; the setup shows where the fees' and donations' money goes.
  test('a donation posts into the day book; the posting maps in setup', async () => {
    const token = await apiLogin(DEMO.madrasaOwner);
    const { funds } = await api<{
      funds: { id: string; receiptPrefix: string; restricted: boolean; isActive: boolean }[];
    }>(token, '/donations/funds');
    const fund = funds.find((f) => f.isActive && !f.restricted)!;
    const receipt = await api<{ receiptNumber: string }>(token, '/donations/receipts', {
      method: 'POST',
      json: { fundId: fund.id, amountPaisa: 12_300, method: 'CASH', clientRequestId: randomUUID() },
    });
    // Everything the demo's fees and donations left waiting, then this one ("post now").
    for (let i = 0; i < 30; i += 1) {
      const run = await api<{ waiting: number }>(token, '/accounts/postings/sync', {
        method: 'POST',
      });
      if (run.waiting === 0) break;
    }
    await page.goto('/accounts/reports/day-book');
    await expect(page.getByTestId('day-book-table')).toContainText(receipt.receiptNumber);
    await expectClean(page, 'day book 390');

    await page.goto('/accounts/setup');
    const maps = page.getByTestId('posting-maps');
    await expect(maps).toBeVisible();
    await expect(maps).toContainText('বিকাশ');
    await expectClean(page, 'setup 390');
  });

  // Phase 2 item 7c: the balance sheet balances, in total and in one fund; the cash flow from the
  // books' start ends at the cash and bank books' money today (all posted by the test above).
  test('the balance sheet balances; the cash flow ends at the books’ money', async () => {
    const sameCells = async () => {
      const assets = await page.getByTestId('bs-assets-line').locator('td').allInnerTexts();
      const claims = await page.getByTestId('bs-claims-line').locator('td').allInnerTexts();
      expect(assets.length).toBeGreaterThan(1);
      expect(claims.slice(1).map((c) => c.trim())).toEqual(assets.slice(1).map((c) => c.trim()));
      await expect(page.getByTestId('bs-difference')).toHaveCount(0);
      await expect(page.getByTestId('bs-balanced')).toBeVisible();
    };
    await page.goto('/accounts/reports');
    await page.getByTestId('report-link-balanceSheet').click();
    await expect(page).toHaveURL(/\/accounts\/reports\/balance-sheet$/);
    await expect(page.getByTestId('balance-sheet-table')).toContainText('1001 · হাতে নগদ');
    await expect(page.getByTestId('bs-surplus')).toHaveText(/[০-৯]/);
    // The surplus by financial year (the owner, 20 Dec 2026): July–June by default, so on
    // 21 October 2026 the year's line is 2026–27's, in Bangla digits.
    await expect(page.getByTestId('bs-surplus')).toContainText('অর্থবছর ২০২৬–২৭');
    await sameCells();
    await expectClean(page, 'balance sheet 390');
    await page
      .getByRole('combobox', { name: 'তহবিল', exact: true })
      .selectOption({ label: 'যাকাত তহবিল' });
    // One fund: its own column only (the fund is the screen's choice, as in the trial balance).
    await expect(page.getByTestId('balance-sheet-table').locator('thead th')).toHaveText([
      'হিসাব',
      'যাকাত তহবিল',
    ]);
    await sameCells();

    const token = await apiLogin(DEMO.madrasaOwner);
    const overview = await api<AccountsOverview>(token, '/accounts/overview');
    const from = overview.settings!.booksStartDate;
    const to = overview.today;
    const flow = await api<CashFlowReport>(
      token,
      `/accounts/reports/cash-flow?from=${from}&to=${to}`,
    );
    expect(flow.differencePaisa).toBe(0);
    expect(flow.closingPaisa).toBe(overview.books.reduce((s, b) => s + b.balancePaisa, 0));
    expect(flow.netPaisa).toBe(flow.closingPaisa - flow.openingPaisa);

    await page.goto('/accounts/reports');
    await page.getByTestId('report-link-cashFlow').click();
    await expect(page).toHaveURL(/\/accounts\/reports\/cash-flow$/);
    await page.goto(`/accounts/reports/cash-flow?from=${from}&to=${to}`);
    await expect(page.getByTestId('cf-operating').getByTestId('cf-row').first()).toBeVisible();
    await expect(page.getByTestId('cf-closing')).toHaveText(/[০-৯]/);
    await expect(page.getByTestId('cf-difference')).toHaveCount(0);
    await expectClean(page, 'cash flow 390');

    // The start month in setup: January makes it the calendar year; then back to July.
    await page.goto('/accounts/setup');
    const fyStart = page.locator('#accounts-fy-start');
    await expect(fyStart).toHaveValue('7');
    await fyStart.selectOption('1');
    await expect(page.getByTestId('accounts-fy-now')).toContainText('২০২৬,');
    await page.goto('/accounts/reports/balance-sheet');
    await expect(page.getByTestId('bs-surplus')).toContainText('অর্থবছর ২০২৬-এর');
    await sameCells();
    await page.goto('/accounts/setup');
    await page.locator('#accounts-fy-start').selectOption('7');
    await expect(page.getByTestId('accounts-fy-now')).toContainText('২০২৬–২৭');
    // The lock date's Save and Remove carry the settings' updatedAt too (review round 2 of #170).
    await page.locator('#accounts-lock-date').fill('2026-10-01');
    await page.getByTestId('accounts-lock-save').click();
    await expect(page.getByTestId('accounts-lock-remove')).toBeVisible();
    await page.getByTestId('accounts-lock-remove').click();
    await expect(page.getByTestId('accounts-lock-remove')).toHaveCount(0);
    await expect(page.locator('#accounts-lock-date')).toHaveValue('');
    await expect(page.getByTestId('accounts-settings-stale')).toHaveCount(0);

    // A malformed day in the URL opens the default, never a broken page (review round 1 of #170).
    await page.goto('/accounts/reports/balance-sheet?asOf=x');
    await expect(page.getByTestId('bs-balanced')).toBeVisible();
    await page.goto('/accounts/reports/cash-flow?from=x&to=2026-13-01');
    await expect(page.getByTestId('cf-closing')).toHaveText(/[০-৯]/);
  });
});
