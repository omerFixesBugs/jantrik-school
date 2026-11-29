import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Madrasa pack 2a: the demo madrasa's donations (nur-madrasa, docs/demo-accounts.md → Donations):
// zakat (Z), lillah (L) and Qurbani hides (H) are restricted, general (G) is not. The owner and
// the donations accountant each sign in once for the whole file (password sign-ins; no OTP); the
// English desk view reuses the owner's session. Only this spec signs in as the accountant.

const ACCOUNTANT = '01331000003';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1366, height: 900 } };

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test.describe.serial('donations: zakat and lillah kept apart from everything else', () => {
  test.describe.configure({ timeout: 120_000 });
  let state: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;
  let receiptNumber = '';

  test('bn at 390 px: a zakat donation from a new donor gets a zakat receipt', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, DEMO.madrasaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.goto('/donations');
    const zakat = page.getByTestId('fund-card-Z');
    await expect(zakat).toContainText('যাকাত তহবিল');
    await expect(zakat.getByTestId('fund-restricted')).toBeVisible();
    await expect(page.getByTestId('fund-card-G').getByTestId('fund-restricted')).toHaveCount(0);
    // Bangla digits for amounts in the bn UI.
    await expect(zakat.getByTestId('fund-balance')).toHaveText(/[০-৯]/);
    await expectClean(page, 'funds 390');

    await page.getByTestId('donations-receive').click();
    await expect(page).toHaveURL(/\/donations\/receive/);
    await page
      .getByRole('combobox', { name: 'তহবিল', exact: true })
      .selectOption({ label: 'যাকাত তহবিল' });
    await page.getByTestId('donation-amount').fill('১২৫০');
    await page.getByRole('radio', { name: 'নতুন দাতা' }).check();
    await page.getByRole('textbox', { name: 'নাম', exact: true }).fill('মোঃ সাইফুল্লাহ');
    await page.getByRole('textbox', { name: 'মোবাইল নম্বর (ঐচ্ছিক)' }).fill('01731000299');
    await expectClean(page, 'receive 390');
    await page.getByTestId('donation-submit').click();

    await expect(page).toHaveURL(/\/donations\/receipts\//);
    const receipt = page.getByTestId('donation-receipt');
    await expect(receipt.getByTestId('receipt-fund')).toContainText('যাকাত তহবিল');
    // The receipt number is an identifier: ASCII, the fund's own series.
    await expect(receipt.getByTestId('receipt-number')).toHaveText(/^Z-\d{4}-\d{6}$/);
    receiptNumber = (await receipt.getByTestId('receipt-number').innerText()).trim();
    await expect(receipt.getByTestId('receipt-donor')).toHaveText('মোঃ সাইফুল্লাহ');
    await expect(receipt.getByTestId('receipt-amount')).toContainText('১,২৫০');
    await expect(receipt.getByTestId('receipt-in-words')).toContainText('টাকা মাত্র');
    // Never the donor's phone on a receipt (MD-9).
    await expect(receipt).not.toContainText('299');
    await expectClean(page, 'receipt 390');

    // Moving money: only unrestricted funds are offered as the source (review focus 1).
    await page.goto('/donations/transfer');
    const from = page.getByRole('combobox', { name: 'যে তহবিল থেকে' });
    await expect(from.locator('option', { hasText: 'সাধারণ দান' })).toHaveCount(1);
    await expect(from.locator('option', { hasText: 'যাকাত' })).toHaveCount(0);
    await expect(from.locator('option', { hasText: 'লিল্লাহ' })).toHaveCount(0);
    await expect(from.locator('option', { hasText: 'কুরবানির চামড়া' })).toHaveCount(0);
    await expectClean(page, 'transfer 390');

    // The zakat statement lists the new receipt; its closing is the fund's balance.
    await page.goto('/donations');
    await page.getByTestId('fund-statement-Z').click();
    await expect(page.getByTestId('statement-entries')).toContainText(receiptNumber);
    await expect(page.getByTestId('statement-closing')).toHaveText(
      (await page.getByTestId('statement-balance').innerText()).trim(),
    );
    await expectClean(page, 'statement 390');

    state = await context.storageState();
    await context.close();
  });

  test('en at 1366 px: the lillah statement with money in, out and moved in', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...DESK,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
      storageState: state,
    });
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: baseURL! }]);
    const page = await context.newPage();
    await page.goto('/donations');
    await page.getByTestId('fund-statement-L').click();
    await expect(page.getByRole('heading', { name: /Lillah fund: statement/ })).toBeVisible();
    const entries = page.getByTestId('statement-entries');
    await expect(entries.locator('[data-kind="TRANSFER_IN"]')).toHaveCount(1);
    await expect(entries.locator('[data-kind="DISBURSEMENT"]')).toContainText('লিল্লাহ বোর্ডিং');
    await expect(entries.locator('[data-kind="DONATION"]').first()).toBeVisible();
    await expectClean(page, 'statement 1366 en');
    await context.close();
  });

  test('the accountant receives and prints, but cannot void, pay out or move money', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, ACCOUNTANT);
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/donations');
    await expect(page.getByTestId('donations-receive')).toBeVisible();
    await expect(page.getByTestId('donations-transfer')).toHaveCount(0);
    await expect(page.getByTestId('donations-tab-setup')).toHaveCount(0);
    await page.getByTestId('donations-today').getByRole('link').first().click();
    await expect(page.getByTestId('donation-receipt')).toBeVisible();
    await expect(page.getByTestId('donation-print')).toBeVisible();
    await expect(page.getByTestId('donation-void-open')).toHaveCount(0);
    // Donor phones are masked for an accountant (decision #19's rule, MD-9).
    await page.goto('/donations/donors');
    await expect(page.getByTestId('donors-list')).toContainText('017•••••201');
    await expect(page.getByTestId('donors-list')).not.toContainText('01731000201');
    await expectClean(page, 'donors 390 accountant');
    await context.close();
  });
});
