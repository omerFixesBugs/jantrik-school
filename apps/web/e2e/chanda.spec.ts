import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Build program item 6, monthly chanda in the demo madrasa (nur-madrasa, docs/demo-accounts.md →
// Donations). The owner and the donations accountant each sign in once (password sign-ins; no
// OTP). E2E_TODAY is 2026-10-21, so the current month is October 2026. The spec makes its own
// collector, book and regular donor; their names carry this run's mark, so a retry starts afresh.

const ACCOUNTANT = '01331000003';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1366, height: 900 } };
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const DONOR = `চাঁদা দাতা ${RUN}`;
const COLLECTOR = `আদায়কারী ${RUN}`;
// Its own series (DC-26: books of one series never share a leaf number), whatever ran before.
const BOOK = `B-${RUN}-1`;
const GENERAL = 'সাধারণ দান';

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test.describe
  .serial('monthly chanda: pledges, paper leaves, the month list, receipts together', () => {
  test.describe.configure({ timeout: 150_000 });
  let pledgePath = '';

  test('an admin adds a collector, a receipt book and a regular donor with a pledge', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...DESK,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, DEMO.madrasaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);

    // A field collector without an account (setup).
    await page.goto('/donations/setup');
    await page.locator('#collector-name').fill(COLLECTOR);
    await page.getByTestId('collector-add').click();
    await expect(page.getByTestId('collectors-list')).toContainText(COLLECTOR);

    // A paper receipt book of 50 leaves for the general fund, issued to the collector.
    await page.goto('/donations/books');
    await page.locator('#book-no').fill(BOOK.toLowerCase());
    await page.locator('#book-first').fill('১');
    await page.locator('#book-last').fill('৫০');
    await page.locator('#book-fund').selectOption({ label: GENERAL });
    await page.getByTestId('book-submit').click();
    await expect(page).toHaveURL(/\/donations\/books\/[0-9a-f-]{36}$/);
    // The number is an identifier: ASCII capitals, as typed in any case.
    await expect(page.getByTestId('book-no')).toHaveText(BOOK);
    await page.locator('#book-issue-collector').selectOption({ label: COLLECTOR });
    await page.getByTestId('book-issue').click();
    await expect(page.getByTestId('book-state')).toHaveAttribute('data-state', 'ISSUED');
    await expect(page.getByTestId('book-unused')).toHaveText('৫০');

    // A regular donor: ৳300 a month from August, collected by the field collector.
    await page.goto('/donations/chanda/new');
    await page.getByRole('radio', { name: 'নতুন দাতা' }).check();
    await page.locator('#pledge-donor-name').fill(DONOR);
    await page.locator('#pledge-fund').selectOption({ label: GENERAL });
    await page.getByTestId('pledge-amount').fill('৩০০');
    await page.locator('#pledge-first-month').selectOption('2026-08');
    await page.locator('#pledge-collector').selectOption({ label: COLLECTOR });
    await page.getByTestId('pledge-submit').click();
    await expect(page).toHaveURL(/\/donations\/chanda\/[0-9a-f-]{36}$/);
    pledgePath = new URL(page.url()).pathname;
    // August, September and October ask ৳300 each: ৳900 due, a reminder only.
    await expect(page.getByTestId('pledge-dues')).toHaveText('৳৯০০');
    await expect(page.getByTestId('pledge-status')).toHaveAttribute('data-status', 'ACTIVE');
    await expectClean(page, 'pledge desk');
    await context.close();
  });

  test('bn at 390 px: an accountant records two months from a paper leaf, prints the list and the receipts together, and sees the dues', async ({
    browser,
    baseURL,
  }) => {
    expect(pledgePath).not.toBe('');
    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, ACCOUNTANT);
    await expect(page).toHaveURL(/\/dashboard$/);

    // The month's list: the donor owes ৳900 (October's ৳300 and ৳600 from before).
    await page.goto('/donations/chanda');
    const row = page.getByTestId('chanda-row').filter({ hasText: DONOR });
    await expect(row).toContainText('৳৯০০');
    await expectClean(page, 'chanda month 390');
    await row.getByRole('link', { name: DONOR }).click();
    await expect(page).toHaveURL(new RegExp(`${pledgePath}$`));
    // An accountant collects, never changes the pledge.
    await expect(page.getByTestId('pledge-manage')).toHaveCount(0);

    // ৳600 written on leaf 7 of the book: August and September, oldest first.
    await page.getByTestId('chanda-amount').fill('৬০০');
    const preview = page.getByTestId('chanda-preview');
    await expect(preview).toContainText('আগস্ট ২০২৬');
    await expect(preview).toContainText('সেপ্টেম্বর ২০২৬');
    await expect(preview).not.toContainText('অক্টোবর');
    await page.getByTestId('chanda-on-leaf').check();
    await page.locator('#chanda-book').selectOption({ label: `${BOOK} (পাতা 1–50)` });
    await page.locator('#chanda-leaf').fill('৭');
    await expectClean(page, 'collect 390');
    await page.getByTestId('chanda-submit').click();
    await expect(page).toHaveURL(/\/donations\/receipts\/[0-9a-f-]{36}$/);
    const receipt = page.getByTestId('donation-receipt');
    await expect(receipt.getByTestId('receipt-number')).toHaveText(/^G-\d{4}-\d{6}$/);
    await expect(receipt.getByTestId('receipt-chanda')).toContainText('আগস্ট ২০২৬');
    await expect(receipt.getByTestId('receipt-chanda')).toContainText('সেপ্টেম্বর ২০২৬');
    // Book and leaf numbers are identifiers: ASCII.
    await expect(receipt.getByTestId('receipt-leaf')).toContainText(`বই ${BOOK}, পাতা 7`);
    await expectClean(page, 'chanda receipt 390');

    // The same leaf again is refused: a leaf is recorded once.
    await page.goto(pledgePath);
    await page.getByTestId('chanda-amount').fill('১০০');
    await page.getByTestId('chanda-on-leaf').check();
    await page.locator('#chanda-book').selectOption({ label: `${BOOK} (পাতা 1–50)` });
    await page.locator('#chanda-leaf').fill('7');
    await page.getByTestId('chanda-submit').click();
    await expect(page.getByTestId('chanda-error')).toContainText('এই পাতা আগেই রসিদ');
    // Leaf 8 then: a part payment of October.
    await page.locator('#chanda-leaf').fill('8');
    await page.getByTestId('chanda-submit').click();
    await expect(page).toHaveURL(/\/donations\/receipts\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('receipt-chanda')).toContainText('অক্টোবর ২০২৬');

    // The month's list now asks ৳200, and prints as a table on A4.
    await page.goto('/donations/chanda');
    await expect(page.getByTestId('chanda-row').filter({ hasText: DONOR })).toContainText('৳২০০');
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByTestId('chanda-table-row').filter({ hasText: DONOR })).toBeVisible();
    await page.emulateMedia({ media: 'screen' });
    await expect(page.getByTestId('chanda-print')).toBeVisible();

    // The day's receipts of this collector, printed together.
    await page.goto('/donations/receipts');
    await page.locator('#batch-collector').selectOption({ label: COLLECTOR });
    await expect(page.getByTestId('batch-choose')).toHaveCount(2);
    await page.getByTestId('batch-all').check();
    await expectClean(page, 'receipts 390');
    await page.getByTestId('batch-print-chosen').click();
    await expect(page).toHaveURL(/\/donations\/receipts\/print\?ids=/);
    const batch = page.getByTestId('receipt-batch');
    await expect(batch.getByTestId('donation-receipt')).toHaveCount(2);
    await expect(page.getByTestId('batch-print')).toBeEnabled();
    await page.emulateMedia({ media: 'print' });
    await expect(batch.getByTestId('donation-receipt').nth(1)).toBeVisible();
    await page.emulateMedia({ media: 'screen' });

    // The donor-wise report: asked ৳900 from August to October, paid ৳700, ৳200 due.
    await page.goto(pledgePath);
    await page.getByTestId('pledge-report').click();
    await expect(page).toHaveURL(/\/donations\/report\?donor=/);
    const card = page.getByTestId('report-card').filter({ hasText: DONOR });
    await expect(card.getByTestId('report-card-pledge')).toContainText('চাওয়া ৳৯০০');
    await expect(card.getByTestId('report-card-pledge')).toContainText('পরিশোধ ৳৭০০');
    await expect(card.getByTestId('report-card-pledge')).toContainText('বাকি ৳২০০');
    await expectClean(page, 'report 390');
    await context.close();
  });
});
