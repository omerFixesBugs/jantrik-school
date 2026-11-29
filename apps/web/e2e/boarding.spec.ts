import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Madrasa pack 2b: the demo madrasa's boarding (nur-madrasa, docs/demo-accounts.md → Boarding).
// The suite's day is 21 Oct 2026 (E2E_TODAY); the seat rent and meal heads are due on the 10th.
// Seven boarders on full board (the seventh joined on 16 Oct). The owner signs in once for the
// whole file (password, no OTP); the English desk view reuses the session.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1366, height: 900 } };
// Not a boarder in the seed (the boarders are the first seven students).
const NEW_BOARDER = 'তানভীর আহমদ';

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test.describe.serial('boarding: seats, their monthly dues, the kitchen count', () => {
  test.describe.configure({ timeout: 120_000 });
  let state: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;

  test('bn at 390 px: give a seat from 1 Oct, see October charged; end it on 5 Oct, see it cancelled', async ({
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

    await page.goto('/boarding');
    const big = page.locator('[data-testid="boarding-room"][data-room-name="হুজরা ১"]');
    await expect(big.getByTestId('boarding-occupant')).toHaveCount(6);
    // Counts in Bangla digits; seat labels are identifiers (ASCII).
    await expect(page.getByTestId('boarding-totals')).toContainText('১০');
    await expect(big).toContainText('A-1');
    await expectClean(page, 'rooms 390');

    await page.getByTestId('boarding-allot').click();
    const form = page.getByTestId('boarding-allot-form');
    await form.getByRole('textbox', { name: 'ছাত্রের নাম বা আইডি লিখে খুঁজুন' }).fill('তানভীর');
    await form.getByTestId('allot-student-option').filter({ hasText: NEW_BOARDER }).click();
    await form.getByRole('combobox', { name: 'কক্ষ' }).selectOption({ index: 2 });
    await form.getByRole('textbox', { name: 'সিট নম্বর' }).fill('b-২');
    const from = page.locator('#allot-from');
    await from.fill('০১/১০/২০২৬');
    await from.blur();
    await expectClean(page, 'allot 390');
    await form.getByTestId('boarding-allot-submit').click();
    const small = page.locator('[data-testid="boarding-room"][data-room-name="হুজরা ২"]');
    const occupant = small.getByTestId('boarding-occupant').filter({ hasText: NEW_BOARDER });
    await expect(occupant).toContainText('B-2');

    // The student's boarding page: October's seat rent is charged (held on 10 Oct), as a fee due.
    await occupant.getByRole('link', { name: NEW_BOARDER }).click();
    await expect(page).toHaveURL(/\/boarding\/students\//);
    const boarderUrl = page.url();
    const charge = page.locator('[data-testid="boarder-charge"][data-period="2026-10"]');
    await expect(charge).toHaveCount(1);
    await expect(charge).toContainText('সিট ভাড়া');
    await expect(charge).toHaveAttribute('data-status', 'OPEN');
    await expectClean(page, 'boarder 390');

    // End the seat on 5 October: the seat was not held on the 10th, so October's unpaid due is
    // cancelled by the fees module (MB-7).
    await page.goto('/boarding');
    const again = page
      .locator('[data-testid="boarding-room"][data-room-name="হুজরা ২"]')
      .getByTestId('boarding-occupant')
      .filter({ hasText: NEW_BOARDER });
    await again.getByTestId('boarding-end').click();
    const end = again.getByTestId('boarding-end-form');
    const to = end.locator('input[id^="end-to-"]');
    await to.fill('০৫/১০/২০২৬');
    await to.blur();
    await end.getByRole('textbox', { name: 'কারণ' }).fill('বাড়ি চলে গেছে');
    // Before confirming, the end says which unpaid fee it cancels (review round 1 of #55).
    await expect(end.getByTestId('end-preview')).toContainText('সিট ভাড়া');
    await end.getByTestId('boarding-end-submit').click();
    await expect(
      page
        .locator('[data-testid="boarding-room"][data-room-name="হুজরা ২"]')
        .getByTestId('boarding-occupant')
        .filter({ hasText: NEW_BOARDER }),
    ).toHaveCount(0);
    await page.goto(boarderUrl);
    await expect(
      page.locator('[data-testid="boarder-charge"][data-period="2026-10"]'),
    ).toHaveAttribute('data-status', 'CANCELLED');
    await expect(page.getByTestId('boarder-seats')).toContainText('বাড়ি চলে গেছে');
    state = await context.storageState();
    await context.close();
  });

  test('bn at 390 px: the kitchen count, and one absence lowers it', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
      storageState: state,
    });
    const page = await context.newPage();
    await page.goto('/boarding/meals');
    // Seven boarders on full board, nobody marked absent: seven eat each meal.
    const breakfast = page.locator('[data-testid="kitchen-meal"][data-meal="BREAKFAST"]');
    await expect(breakfast.getByTestId('kitchen-count')).toHaveText('৭');
    await expect(page.getByTestId('sheet-member')).toHaveCount(7);
    // Mark one boarder absent for dinner: the count drops to six.
    await page
      .getByTestId('sheet-member')
      .first()
      .getByRole('button', { name: 'রাতের খাবার' })
      .click();
    await expect(
      page.locator('[data-testid="kitchen-meal"][data-meal="DINNER"]').getByTestId('kitchen-count'),
    ).toHaveText('৬');
    await expectClean(page, 'meals 390');
    await context.close();
  });

  test('en at 1366 px: setup lists the rooms and the full-board plan; layout', async ({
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
    await page.goto('/boarding/setup');
    await expect(page.getByTestId('boarding-setup-rooms')).toContainText('হুজরা ১');
    await expect(page.getByTestId('meal-plan-row').first()).toContainText('Full board');
    await expectClean(page, 'setup 1366');
    await page.goto('/boarding');
    await expectClean(page, 'rooms 1366');
    await context.close();
  });
});
