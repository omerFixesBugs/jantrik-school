import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Workload item 4 (docs/students.md → Excel lists for government forms): from the student list,
// the owner opens the government lists, sees that every layout is a draft, picks a class and
// downloads the board registration list and the BANBEIS counts as real .xlsx files. bn at 1366
// and 390 px.

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

/** An .xlsx is a zip: it starts with "PK". */
async function isXlsx(path: string): Promise<boolean> {
  const bytes = await readFile(path);
  return bytes.length > 100 && bytes.subarray(0, 2).toString('latin1') === 'PK';
}

test('the owner downloads the board registration list and the BANBEIS counts', async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1366, height: 900 });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/students');
  await page.getByTestId('government-lists').click();
  await expect(page).toHaveURL(/\/students\/exports$/);
  await expect(page.getByTestId('roster-draft')).toBeVisible();

  // The stipend list takes one class at a time; a class narrows the board's list too.
  await expect(page.getByTestId('roster-download-stipend')).toBeDisabled();
  // Shapla's students are in class six (sections ক and খ) and class nine.
  await expect(page.locator('#roster-class option', { hasText: 'ষষ্ঠ শ্রেণি' })).toBeAttached();
  await page.locator('#roster-class').selectOption({ label: 'ষষ্ঠ শ্রেণি' });
  await expect(page.locator('#roster-section option', { hasText: 'ক' })).toHaveCount(1);
  await expect(page.getByTestId('roster-download-stipend')).toBeEnabled();
  await expect(page.locator('#roster-section')).toBeEnabled();
  await expectClean(page, 'exports bn 1366');
  await page.screenshot({ path: test.info().outputPath('roster-exports-bn-1366.png') });

  const board = page.waitForEvent('download');
  await page.getByTestId('roster-download-board-registration').click();
  const boardFile = await board;
  expect(boardFile.suggestedFilename()).toMatch(/^board-registration-.+\.xlsx$/);
  expect(await isXlsx(await boardFile.path())).toBe(true);

  const banbeis = page.waitForEvent('download');
  await page.getByTestId('roster-download-banbeis').click();
  const banbeisFile = await banbeis;
  expect(banbeisFile.suggestedFilename()).toMatch(/^banbeis-.+\.xlsx$/);
  expect(await isXlsx(await banbeisFile.path())).toBe(true);

  // On a phone the three lists stack.
  await page.setViewportSize({ width: 390, height: 844 });
  await expectClean(page, 'exports bn 390');
  await page.screenshot({
    path: test.info().outputPath('roster-exports-bn-390.png'),
    fullPage: true,
  });
});
