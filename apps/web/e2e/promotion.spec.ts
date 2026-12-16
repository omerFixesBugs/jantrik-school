import { toBanglaDigits } from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test.use({ viewport: { width: 1366, height: 900 } });

// The new year is made and class 6 promoted into it, but the current year is never switched:
// the specs after this one live in 2026.
test('new year: create it, copy terms, promote class 6, apply, number the rolls, the switch check (P5)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/setup');
  await page.getByTestId('new-year-wizard').click();
  await expect(page).toHaveURL(/\/setup\/new-year$/);

  // 1. The year, sections copied.
  await page.getByTestId('create-next-year').click();
  const dialog = page.getByTestId('year-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#year-copy')).toBeChecked();
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog).toHaveCount(0);

  // 2. Fees: the terms, one year later.
  const fees = page.getByTestId('new-year-fees');
  await expect(fees).toBeVisible();
  await page.getByTestId('copy-terms').click();
  await expect(fees.getByRole('status')).toBeVisible();
  await expectClean(page, 'wizard');

  // 3. Class 6's run.
  await page
    .getByTestId('promotion-classes')
    .getByRole('listitem')
    .filter({ hasText: 'ষষ্ঠ শ্রেণি' })
    .getByRole('button')
    .click();
  const run = page.getByTestId('promotion-run');
  await expect(run).toBeVisible();
  await expect(page.getByTestId('run-row').first()).toBeVisible();

  // The grid on a phone: each row stacks, nothing overflows.
  await page.setViewportSize({ width: 390, height: 844 });
  await expectClean(page, 'run grid at 390 px');
  await page.setViewportSize({ width: 1366, height: 900 });

  // One student repeats.
  const first = page.getByTestId('run-row').first();
  await first.locator('select[id^="decision-"]').selectOption('REPEAT');
  await page.getByTestId('save-rows').click();
  await expect(page.getByTestId('save-rows')).toBeDisabled();
  await expect(first.locator('select[id^="decision-"]')).toHaveValue('REPEAT');

  // Apply: in the background, then done.
  await page.getByTestId('apply-run').click();
  await expect(page.getByTestId('run-applied')).toBeVisible({ timeout: 30_000 });

  // 4. Rolls of class 6 in the new year (the repeater, in 6 ক: class 7 has no sections in the
  // demo, so the promoted are enrolled without one); the roll typed by hand in Bangla digits.
  await page.goto('/setup/new-year');
  await page.locator('#rolls-class').selectOption({ label: 'ষষ্ঠ শ্রেণি' });
  const preview = page.getByTestId('rolls-preview');
  await expect(preview).toBeVisible();
  await preview.getByTestId('rolls-row').first().locator('input').fill('১২');
  await page.getByTestId('save-rolls').click();
  // Saved as ASCII, and kept from now on.
  await expect(page.getByTestId('save-rolls')).toHaveCount(0);
  await expect(preview).toContainText('12');

  // 5. The switch check names what is not done; the switch waits for the tick.
  await expect(page.getByTestId('switch-warnings')).toBeVisible();
  await expect(page.getByTestId('switch-year')).toBeDisabled();
  await page.locator('#switch-understand').check();
  await expect(page.getByTestId('switch-year')).toBeEnabled();

  // 6. Undo class 6's run (workload item e, the owner): nothing in the new year depends on it
  // yet, so it goes back to a draft; then it is applied again (the roll numbered above goes with
  // the undone enrolment). A class with a run has a link to it.
  await page
    .getByTestId('promotion-classes')
    .getByRole('listitem')
    .filter({ hasText: 'ষষ্ঠ শ্রেণি' })
    .getByRole('link')
    .click();
  await expect(page.getByTestId('run-applied')).toBeVisible();
  await page.getByTestId('undo-run').click();
  const undo = page.getByTestId('undo-run-dialog');
  await expect(undo.getByTestId('undo-counts')).toBeVisible();
  await expect(undo.getByTestId('undo-blocked')).toHaveCount(0);
  await expect(undo.getByTestId('undo-run-confirm')).toBeDisabled();
  await expectClean(page, 'undo dialog');
  await page.setViewportSize({ width: 390, height: 844 });
  await expectClean(page, 'undo dialog at 390 px');
  await page.setViewportSize({ width: 1366, height: 900 });
  // The new year's name, typed in Bangla digits.
  const name = (await undo.locator('label[for="undo-confirm"]').innerText()).split(': ').pop()!;
  await undo.locator('#undo-confirm').fill(toBanglaDigits(name.trim()));
  await undo.getByTestId('undo-run-confirm').click();
  await expect(undo).toHaveCount(0);
  await expect(page.getByTestId('run-undone')).toBeVisible();
  await expect(
    page.getByTestId('run-row').first().locator('select[id^="decision-"]'),
  ).toBeEnabled();
  await page.getByTestId('apply-run').click();
  await expect(page.getByTestId('run-applied')).toBeVisible({ timeout: 30_000 });
});
