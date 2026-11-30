import { expect, test, type Page } from '@playwright/test';
import { DEMO, otpLoginWithBanglaDigits, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Madrasa pack 1b: the Hifz tracker in the demo madrasa (nur-madrasa, docs/demo-accounts.md).
// The halaqa's ustad hears today's lessons on a 360 px phone (the seed leaves today empty), one
// of them while offline; then a guardian follows the child on a 390 px phone. Each person signs
// in once for the whole file (the ustad by password, the guardian by OTP), with phones no other
// spec uses.

const USTAD_PHONE = { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true };
const GUARDIAN_PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

/** Nothing clipped or overlapping; on the Hifz screens also every control at least 44 px. */
async function expectClean(page: Page, where: string, targets = true) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  if (!targets) return;
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

/** A student's card on the day screen, by name. */
const card = (page: Page, name: string) =>
  page.locator('[data-testid^="hifz-student-"]').filter({ hasText: name });

test.describe.serial('the Hifz tracker: the ustad on a phone, then a guardian', () => {
  test.describe.configure({ timeout: 120_000 });

  test('the ustad hears sabaq and sabqi at 360 px, offline too, and opens the para map', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...USTAD_PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, DEMO.madrasaUstad);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('module-card-hifz')).toBeVisible();

    // One halaqa: the day opens at once, a card per student by roll.
    await page.goto('/hifz');
    await expect(page.getByTestId('hifz-day')).toBeVisible();
    await expect(page.getByTestId('hifz-date')).toHaveText('আজ');
    await expect(page.locator('[data-testid^="hifz-student-"]')).toHaveCount(5);

    // Anas's sabaq: yesterday's place is shown, the sabaq goes on from it.
    const anas = card(page, 'আনাস বিন মালেক');
    const sabaq = anas.locator('[data-testid$="-SABAQ"]');
    await expect(sabaq).toContainText('আগের বার: ১২ পারা');
    await sabaq.locator('button[aria-expanded]').click();
    await sabaq.getByText('ভালো', { exact: true }).click();
    await expect(anas).toContainText('এই ফোনে রাখা আছে');
    await expect(page.getByTestId('hifz-unsent')).toBeVisible();
    await expectClean(page, 'the day with a lesson open, 360');
    await anas.locator('[data-testid^="hifz-save-"]').click();
    await expect(page.getByTestId('hifz-unsent')).toHaveCount(0);
    await expect(anas).not.toContainText('এই ফোনে রাখা আছে');

    // Zubayer's sabqi, heard while the phone is offline: kept, then sent once it is back.
    const zubayer = card(page, 'যুবায়ের হাসান');
    const sabqi = zubayer.locator('[data-testid$="-SABQI"]');
    await sabqi.locator('button[aria-expanded]').click();
    await sabqi.getByText('মোটামুটি', { exact: true }).click();
    await context.setOffline(true);
    await zubayer.locator('[data-testid^="hifz-save-"]').click();
    await expect(zubayer).toContainText('পাঠানো যায়নি');
    await expect(page.getByTestId('hifz-unsent')).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByTestId('hifz-unsent')).toHaveCount(0, { timeout: 30_000 });
    await expect(zubayer).not.toContainText('পাঠানো যায়নি');

    // Saved on the server: a reload shows both lessons heard.
    await page.reload();
    await expect(card(page, 'আনাস বিন মালেক').locator('[data-testid$="-SABAQ"]')).toContainText(
      'ভালো',
    );
    await expect(card(page, 'যুবায়ের হাসান').locator('[data-testid$="-SABQI"]')).toContainText(
      'মোটামুটি',
    );

    // Anas's para map: 12 paras memorised (para 30 among them), para 12 in progress.
    await card(page, 'আনাস বিন মালেক').getByRole('link', { name: 'অগ্রগতি' }).click();
    await expect(page).toHaveURL(/\/hifz\/students\//);
    const map = page.getByTestId('hifz-para-map');
    await expect(map.locator('li')).toHaveCount(30);
    await expect(map.locator('li[data-state="MEMORIZED"]')).toHaveCount(12);
    await expect(map.locator('li').nth(11)).toHaveAttribute('data-state', 'IN_PROGRESS');
    await expect(page.getByTestId('hifz-recent')).toContainText('সবক');
    await expect(page.getByTestId('hifz-pace')).toContainText('সপ্তাহে');
    await expectClean(page, 'the para map, 360');
    await context.close();
  });

  test("a guardian sees today's sabaq on the child's card and the para map, read only, at 390 px", async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...GUARDIAN_PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await otpLoginWithBanglaDigits(page, DEMO.anasGuardian);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('child-hifz-today')).toContainText('আজ সবক: ১২ পারা');
    // The whole dashboard (other modules' parts too): text only; the Hifz pages check targets.
    await expectClean(page, 'the guardian dashboard, 390', false);

    await page.getByRole('link', { name: 'হিফযের অগ্রগতি দেখুন' }).click();
    await expect(page).toHaveURL(/\/children\/[^/]+\/hifz$/);
    const map = page.getByTestId('hifz-para-map');
    await expect(map.locator('li')).toHaveCount(30);
    await expect(map.locator('li[data-state="MEMORIZED"]')).toHaveCount(12);
    // Read only: no para can be changed, no lesson voided.
    await expect(map.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'বাতিল করুন' })).toHaveCount(0);
    await expectClean(page, "the child's para map, 390");
    await context.close();
  });
});
