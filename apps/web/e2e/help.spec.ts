import { expect, test } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

/*
 * The in-app help (docs/help/README.md → In the app), on a phone: the top bar's "?" on
 * /attendance/today opens that screen's Bangla page in a sheet that fills the screen, with the
 * draft label (no page has been checked in the app yet). A link to another help page opens it in
 * the sheet and "Back" returns; Escape and the close button shut it. A screen without a page has
 * no "?", nor a fixed screen beside an [id] one. Under 390 px the user menu opens it. One sign-in.
 */

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('the "?" opens the screen\'s help page at 390 px', async ({ page }) => {
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goto('/attendance/today');
  await expect(page.getByTestId('today-section').first()).toBeVisible();
  const help = page.getByTestId('help-button');
  await expect(help).toBeVisible();
  await expect(help).toHaveAccessibleName('সাহায্য');
  // The top bar still fits, and every control in it is a 44 px target.
  await page.waitForLoadState('networkidle');
  expect(await findLayoutProblems(page)).toEqual([]);
  expect(await findSmallTargets(page)).toEqual([]);

  await help.tap();
  const sheet = page.getByTestId('help-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'আজকের হাজিরা' })).toBeVisible();
  await expect(sheet.getByTestId('help-draft')).toHaveText('খসড়া — এখনও যাচাই করা হয়নি');
  await expect(sheet.getByRole('heading', { name: 'এই পাতায় কী করা যায়' })).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'বাকি হাজিরা নেওয়া' })).toBeVisible();
  // The whole phone screen.
  const box = await sheet.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(390);
  expect(Math.round(box!.height)).toBe(844);

  // Another help page opens in the sheet; "Back" returns to this screen's page.
  await sheet.getByRole('button', { name: 'শব্দের মানে' }).tap();
  await expect(page.getByRole('dialog', { name: 'শব্দের মানে' })).toBeVisible();
  await sheet.getByTestId('help-back').tap();
  await expect(page.getByRole('dialog', { name: 'আজকের হাজিরা' })).toBeVisible();

  // Escape closes it, the close button too.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await help.tap();
  await expect(page.getByRole('dialog', { name: 'আজকের হাজিরা' })).toBeVisible();
  await sheet.getByRole('button', { name: 'বন্ধ করুন' }).tap();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('today-section').first()).toBeVisible();

  // A screen without a page: no "?".
  await page.goto('/attendance/settings');
  await expect(page.getByTestId('settings-teachers')).toBeVisible();
  await page.waitForLoadState('networkidle'); // the route index is in
  await expect(page.getByTestId('help-button')).toHaveCount(0);
  // Nor a fixed screen beside an [id] one: /students/import is not a student's profile.
  await page.goto('/students/import');
  await expect(page.getByTestId('import-page')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('help-button')).toHaveCount(0);

  // Under 390 px the title keeps the bar: "?" moves into the user menu, which opens the sheet,
  // and focus goes back to the menu's button when it closes.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/attendance/today');
  await expect(page.getByTestId('today-section').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('help-button')).toBeHidden();
  expect(await findLayoutProblems(page)).toEqual([]);
  await page.getByTestId('user-menu').tap();
  await page.getByTestId('menu-help').tap();
  await expect(page.getByRole('dialog', { name: 'আজকের হাজিরা' })).toBeVisible();
  await expect(sheet.getByTestId('help-draft')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('user-menu')).toBeFocused();
});
