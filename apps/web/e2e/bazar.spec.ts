import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Build program item 8: the boarding bazar ledger in the demo madrasa (docs/boarding.md → The
// bazar ledger). The suite's day is Wednesday 21 Oct 2026 (E2E_TODAY). The seed wrote two
// entries today (rice and oil ৳৪,৮৫০, gas ৳১,৪৫০: ৳৬,৩০০), two yesterday (fish ৳২,৩৬০.৫০ and a
// voided chicken), the cook's wage ৳৮,০০০ on 1 Oct and two in September. On a 390 px phone the
// owner (password, no OTP) writes today's fish with a memo photo, voids it with a reason, and
// prints October's ledger on A4 portrait; then the accountant (password) writes a September
// expense, bought by themself by default, and voids it the same day: the day it was recorded is
// the API's (fixed) day, not the database's clock (BZ-16). One sign-in each. A retry writes its
// own entries (the items carry the attempt) and checks the totals only on the first attempt.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const ACCOUNTANT = '01331000003';
const A4_PORTRAIT = /\/MediaBox\s*\[\s*0\s+0\s+(594|595)(\.\d+)?\s+(841|842)(\.\d+)?\s*\]/;

/** A 1 × 1 PNG: the server re-encodes it as the memo's JPEG like any photo. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test.describe.serial('the bazar ledger', () => {
  test.describe.configure({ timeout: 120_000 });

  test('bn at 390 px: the day’s bazar with a memo photo, a void with its reason, the month printed', async ({
    browser,
    baseURL,
  }) => {
    const first = test.info().retry === 0;
    const items = `রুই মাছ ৬ কেজি #${test.info().retry + 1}`;
    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    // The print dialog is the browser's: count the calls instead.
    await context.addInitScript(() => {
      const w = window as unknown as { printed: number };
      w.printed = 0;
      window.print = () => {
        w.printed += 1;
      };
    });
    const page = await context.newPage();
    const printed = () => page.evaluate(() => (window as unknown as { printed: number }).printed);
    await passwordLogin(page, DEMO.madrasaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);

    // The day: today's two seeded entries and their total.
    await page.goto('/boarding');
    await page.getByTestId('boarding-tab-bazar').click();
    await expect(page).toHaveURL(/\/boarding\/bazar$/);
    const entries = page.getByTestId('bazar-entry');
    await expect(entries.filter({ hasText: 'গ্যাস সিলিন্ডার ১টি' })).toHaveCount(1);
    if (first) await expect(page.getByTestId('bazar-total')).toHaveText('৳৬,৩০০');
    await expectClean(page, 'the day 390');

    // A new expense: what, how much, who, the shop, and the memo photographed.
    await page.getByTestId('bazar-new').click();
    await expect(page).toHaveURL(/\/boarding\/bazar\/new\?date=2026-10-21$/);
    const form = page.getByTestId('bazar-form');
    // The owner is staff: the buyer is them unless a name is typed (BZ-8).
    await expect(form.locator('#bazar-buyer-staff')).not.toHaveValue('');
    await form.locator('#bazar-items').fill(items);
    await form.getByTestId('bazar-amount').fill('১২৩৪.৫০');
    await form.getByRole('radio', { name: 'নাম লিখে' }).check();
    await form.locator('#bazar-buyer-name').fill('বাবুর্চি করিম');
    await form.locator('#bazar-shop').fill('মাছ বাজার');
    await form
      .getByTestId('bazar-take-photo-input')
      .setInputFiles({ name: 'memo.png', mimeType: 'image/png', buffer: PNG });
    await expect(form.getByTestId('bazar-form-photos').locator('img')).toHaveCount(1);
    await expectClean(page, 'the new expense 390');
    await form.getByTestId('bazar-save').click();

    // Back on the day: the entry with its memo, in the total.
    await expect(page).toHaveURL(/\/boarding\/bazar\?date=2026-10-21$/);
    const fish = entries.filter({ hasText: items });
    await expect(fish).toHaveCount(1);
    await expect(fish).toHaveAttribute('data-status', 'ACTIVE');
    await expect(fish.getByTestId('bazar-entry-amount')).toHaveText('৳১,২৩৪.৫০');
    await expect(fish).toContainText('১টি মেমো');
    if (first) await expect(page.getByTestId('bazar-total')).toHaveText('৳৭,৫৩৪.৫০');

    // The entry: the memo photo (an authenticated image), then a void with its reason.
    await fish.click();
    await expect(page).toHaveURL(/\/boarding\/bazar\/entries\//);
    const memos = page.getByTestId('bazar-memos-list');
    await expect(memos.locator('img[src^="blob:"]')).toHaveCount(1);
    await expectClean(page, 'the entry 390');
    await page.getByTestId('bazar-void').click();
    const dialog = page.getByTestId('bazar-void-dialog');
    await dialog.getByTestId('bazar-void-reason').fill('ভুল দোকানের মেমো');
    await dialog.getByTestId('bazar-void-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('bazar-void-note')).toContainText('ভুল দোকানের মেমো');
    await expect(page.getByTestId('bazar-void')).toHaveCount(0);

    // The day keeps it, marked void, out of the total.
    await page.goto('/boarding/bazar?date=2026-10-21');
    await expect(fish).toHaveAttribute('data-status', 'VOID');
    if (first) await expect(page.getByTestId('bazar-total')).toHaveText('৳৬,৩০০');

    // The month: October's live entries (৳৮,০০০ + ৳২,৩৬০.৫০ + ৳৪,৮৫০ + ৳১,৪৫০) and the kitchen
    // count's planned meals beside them, no cost per meal (BZ-13); then its ledger on A4 portrait.
    await page.getByTestId('bazar-open-month').click();
    await expect(page).toHaveURL(/\/boarding\/bazar\/month\?month=2026-10$/);
    await expect(page.getByTestId('bazar-month-total')).toContainText('৳১৬,৬৬০.৫০');
    await expect(page.getByTestId('bazar-month-entries')).toContainText('এন্ট্রি');
    await expect(page.getByTestId('bazar-month-entries')).not.toContainText('টি এন্ট্রি');
    await expect(page.getByTestId('bazar-month-meals')).toContainText('পরিকল্পিত');
    await expect(page.getByTestId('bazar-per-meal')).toHaveCount(0);
    await expect(page.getByTestId('bazar-category-row')).toHaveCount(5);
    await expectClean(page, 'the month 390');

    await page.getByTestId('bazar-open-print').click();
    await expect(page).toHaveURL(/\/boarding\/bazar\/print\?month=2026-10$/);
    const sheet = page.getByTestId('bazar-print-page');
    await expect(sheet.getByTestId('bazar-print-institute')).toContainText('নূরুল উলূম');
    await expect(sheet.getByTestId('bazar-print-total')).toHaveText('৳১৬,৬৬০.৫০');
    await expect(sheet.getByTestId('bazar-print-day')).toHaveCount(3);
    await expect(sheet).not.toContainText(items);
    await expect(sheet.getByTestId('bazar-print-void-note')).toBeVisible();
    await expect(sheet.getByTestId('bazar-print-signature')).toHaveCount(3);
    // Each entry says how it was paid; the gas went by bKash with its TrxID.
    await expect(sheet.getByTestId('bazar-print-method').first()).toBeVisible();
    await expect(sheet).toContainText('BK7XQ2M9');
    await page.getByTestId('bazar-print').click();
    expect(await printed()).toBe(1);
    const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
    expect(pdf).toMatch(A4_PORTRAIT);
    await context.close();
  });

  test('bn at 390 px: the accountant writes last month’s expense and voids it the same day', async ({
    browser,
    baseURL,
  }) => {
    const items = `লাকড়ি ২ মণ #${test.info().retry + 1}`;
    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, ACCOUNTANT);
    await expect(page).toHaveURL(/\/dashboard$/);

    // 30 September (last month: inside the window), so October's figures above stay as they are.
    await page.goto('/boarding/bazar/new?date=2026-09-30');
    const form = page.getByTestId('bazar-form');
    await expect(form.locator('#bazar-date')).toHaveValue('৩০/০৯/২০২৬');
    // The calendar offers the window's days only: the 1st of last month to today.
    const picker = form.locator('input[type="date"]');
    await expect(picker).toHaveAttribute('min', '2026-09-01');
    await expect(picker).toHaveAttribute('max', '2026-10-21');
    // The accountant is staff: they are the buyer by default, first in the list (BZ-8).
    const buyer = form.locator('#bazar-buyer-staff');
    const first = await buyer.locator('option').nth(1).getAttribute('value');
    expect(first).toBeTruthy();
    await expect(buyer).toHaveValue(first!);
    await form.getByRole('radio', { name: 'জ্বালানি' }).check();
    await form.locator('#bazar-items').fill(items);
    await form.getByTestId('bazar-amount').fill('৬৫০');
    await form.getByTestId('bazar-save').click();

    await expect(page).toHaveURL(/\/boarding\/bazar\?date=2026-09-30$/);
    const wood = page.getByTestId('bazar-entry').filter({ hasText: items });
    await expect(wood).toHaveCount(1);
    await wood.click();
    await expect(page).toHaveURL(/\/boarding\/bazar\/entries\//);
    await expectClean(page, 'the accountant’s entry 390');
    // Recorded today (the suite's day): the accountant may still void it.
    await page.getByTestId('bazar-void').click();
    const dialog = page.getByTestId('bazar-void-dialog');
    await dialog.getByTestId('bazar-void-reason').fill('ভুল দিনের খরচ');
    await dialog.getByTestId('bazar-void-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('bazar-void-note')).toContainText('ভুল দিনের খরচ');
    await context.close();
  });
});
