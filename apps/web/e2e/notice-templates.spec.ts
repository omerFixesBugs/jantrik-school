import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Workload item 5 (docs/notices.md → Templates): ready texts for a holiday, an exam, the month's
// fees and a guardians' meeting. In the SMS composer the text lands after the institute's name and
// stays editable (the preview, cost and cap are broadcasts.spec.ts's); in a new notice it fills
// the title and the text. Nothing is saved or sent here. bn at 1366 and 390 px.

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test('a holiday SMS and a meeting notice from the ready texts', async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1366, height: 900 });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goto('/broadcasts/new');
  await page.getByTestId('template-holiday').click();
  await expect(page.getByTestId('template-use')).toBeDisabled();
  await page.locator('#template-from').fill('2026-12-16');
  await page.locator('#template-reason').fill('বিজয় দিবস');
  await expect(page.getByTestId('template-text')).toHaveText(
    'বিজয় দিবস উপলক্ষে ১৬ ডিসেম্বর, ২০২৬ প্রতিষ্ঠান বন্ধ থাকবে।',
  );
  await expectClean(page, 'broadcast templates bn 1366');
  await page.getByTestId('template-use').click();
  await expect(page.locator('#broadcast-body')).toHaveValue(
    `${DEMO.shaplaName}: বিজয় দিবস উপলক্ষে ১৬ ডিসেম্বর, ২০২৬ প্রতিষ্ঠান বন্ধ থাকবে।`,
  );
  await expect(page.getByTestId('template-blanks')).toHaveCount(0);
  await expect(page.getByTestId('broadcast-counter')).toContainText('এসএমএস');

  // English is cheaper: the same holiday in English fits fewer SMS.
  await page.getByTestId('template-holiday').click();
  await page.locator('#template-from').fill('2026-12-16');
  await page.locator('#template-language').selectOption('en');
  await expect(page.getByTestId('template-text')).toHaveText(
    'The institute will be closed on 16 December 2026.',
  );

  // A notice: the meeting's title and text, on a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/notices/manage/new');
  await page.getByTestId('template-meeting').click();
  await page.locator('#template-from').fill('2027-01-09');
  await page.locator('#template-time').fill('10:30');
  await expectClean(page, 'notice templates bn 390');
  await page.screenshot({ path: test.info().outputPath('notice-templates-bn-390.png') });
  await page.getByTestId('template-use').click();
  await expect(page.locator('#notice-title')).toHaveValue('অভিভাবক সভা');
  await expect(page.locator('#notice-body')).toHaveValue(
    /^৯ জানুয়ার[িী], ২০২৭ .+১০:৩০-এ অভিভাবক সভা।/,
  );
});
