import { expect, test, type Page } from '@playwright/test';
import { type ExamListItem, type ExamSheetsGrid } from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

/*
 * Blank sheets to print (queue item 2): the month register with every cell empty, and a blank
 * marks sheet of one subject and section; both on a desktop and on a phone.
 */

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

async function bothWidths(page: Page, where: string) {
  await expectClean(page, `${where} at 1366 px`);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectClean(page, `${where} at 390 px`);
  await page.setViewportSize({ width: 1366, height: 900 });
}

test('a blank register and a blank marks sheet, ready to print', async ({ page }) => {
  const token = await apiLogin(DEMO.shaplaOwner);
  const annual = (await api<ExamListItem[]>(token, '/exams')).find(
    (e) => e.nameEn === 'Annual exam 2026',
  )!;
  const grid = await api<ExamSheetsGrid>(token, `/exams/${annual.id}/sheets`);
  const cell = grid.classes.flatMap((c) => c.cells).find((c) => c.total > 0)!;

  await page.setViewportSize({ width: 1366, height: 900 });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // The register, filled; then blank: no mark, no count, the CSV off, next month reachable.
  await page.goto('/attendance/register');
  const table = page.getByTestId('register-table');
  await expect(table.locator('tbody tr').first()).toBeVisible();
  const rows = await table.locator('tbody tr').count();
  const month = await page.getByTestId('register-month').innerText();
  // Filled, the class's % is shown (a number or a dash); blank, it is empty.
  await expect(table.locator('tfoot td').last()).not.toHaveText('');
  await page.getByTestId('register-blank').click();
  await expect(page).toHaveURL(/blank=1/);
  await expect(page.getByTestId('register-blank')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('register-note')).toContainText('ফাঁকা শিট');
  await expect(table.locator('tbody tr')).toHaveCount(rows);
  await expect(table.locator('tbody td span')).toHaveCount(0);
  await expect(table.locator('tfoot td').last()).toHaveText('');
  await expect(page.getByTestId('register-csv')).toBeDisabled();
  await bothWidths(page, 'blank register');
  await page.getByRole('button', { name: 'পরের মাস' }).click();
  await expect(page.getByTestId('register-month')).not.toHaveText(month);
  await expect(table.locator('tbody tr').first()).toBeVisible();
  // Back to the filled register: the month comes back to this one, the CSV is on again.
  await page.getByTestId('register-blank').click();
  await expect(page).not.toHaveURL(/blank=1/);
  await expect(page.getByTestId('register-month')).toHaveText(month);
  await expect(page.getByTestId('register-csv')).toBeEnabled();

  // A blank marks sheet from marks entry: every student who sits it, a column per part.
  await page.goto(
    `/exams/${annual.id}/sheet?subject=${cell.examSubjectId}&section=${cell.sectionId}`,
  );
  await page.getByTestId('blank-sheet-link').click();
  await expect(page).toHaveURL(new RegExp(`/exams/${annual.id}/sheet/blank\\?subject=`));
  const sheet = page.getByTestId('blank-sheet');
  await expect(sheet.getByTestId('blank-sheet-row')).toHaveCount(cell.total);
  await expect(sheet).toContainText('পরীক্ষকের স্বাক্ষর');
  await expect(page.getByTestId('blank-sheet-print')).toBeEnabled();
  await bothWidths(page, 'blank marks sheet');
  // On paper only the sheet is left.
  await page.emulateMedia({ media: 'print' });
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('blank-sheet-print')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
});
