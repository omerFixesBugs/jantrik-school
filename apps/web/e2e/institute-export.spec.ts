import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Institute exit X1 (docs/exit.md): the owner's full data export from Setup → Data export, on a
// phone. The password again, the export made in the background, a one-time download the browser
// saves itself, and the SHA-256 on the page is the file's. Alo's owner signs in once (a password:
// no sign-in code). One export a day: a retry of this spec finds the first one and downloads it.

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test.describe('the institute export on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the owner starts an export with the password again and downloads it', async ({ page }) => {
    test.setTimeout(150_000);
    await passwordLogin(page, DEMO.aloOwner);
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/setup/export');
    await expect(page.getByTestId('export-start')).toContainText('প্রতিষ্ঠানের সব তথ্য এক ফাইলে');
    await expect(page.getByRole('link', { name: 'তথ্য এক্সপোর্ট' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const password = page.getByLabel('আপনার পাসওয়ার্ড');
    // The form appears once the list has loaded (disabled when today's export exists).
    await expect(password).toBeVisible();

    if (await password.isEnabled()) {
      // A wrong password is refused and starts nothing.
      await password.fill('not-the-password-0');
      await page.getByTestId('export-start-button').tap();
      await expect(page.getByTestId('export-problem')).toContainText('পাসওয়ার্ড মেলেনি।');
      await password.fill(DEMO.password);
      await page.getByTestId('export-start-button').tap();
      await expect(page.getByText('এক্সপোর্ট তৈরি হচ্ছে।').first()).toBeVisible();
      // One a day: the form says so once the export exists.
      await expect(password).toBeDisabled();
    }

    // Made in the background; the page looks again every few seconds.
    const ready = page.locator('[data-testid="export-row"][data-status="READY"]').first();
    await expect(ready).toBeVisible({ timeout: 90_000 });
    await expect(ready).toContainText('তৈরি');
    await expectClean(page, 'export');
    const sha = (await ready.locator('code').innerText()).trim();
    expect(sha).toMatch(/^[0-9a-f]{64}$/);

    // Every download asks the password again (review round 1 of #58).
    await ready.getByTestId('export-download').tap();
    const dialog = page.getByTestId('export-download-dialog');
    await dialog.getByLabel('আপনার পাসওয়ার্ড').fill('not-the-password-0');
    await dialog.getByRole('button', { name: 'ডাউনলোড' }).tap();
    await expect(dialog.getByTestId('export-download-problem')).toContainText('পাসওয়ার্ড মেলেনি।');
    await dialog.getByLabel('আপনার পাসওয়ার্ড').fill(DEMO.password);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'ডাউনলোড' }).tap(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^jantrik-alo-[a-z0-9-]*-\d{4}-\d{2}-\d{2}\.zip$/);
    const file = await readFile((await download.path())!);
    // A ZIP, and exactly the file the page vouches for.
    expect(file.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
    expect(createHash('sha256').update(file).digest('hex')).toBe(sha);
    // The page is still the export page (the browser saved the file, it did not navigate).
    await expect(page).toHaveURL(/\/setup\/export$/);
  });
});
