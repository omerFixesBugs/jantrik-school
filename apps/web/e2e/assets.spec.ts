import { expect, test } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Phase 2 item 6 (the asset register, docs/assets.md): the office adds three alike assets at once
// and lands on their QR labels, opens one by its tag's address (what a phone's camera opens from
// the label), reports a problem with it and moves it to another room, sees both in its log, and
// finds the problem on the open problems list. One sign-in (the Shapla owner).

test('assets: three at once → QR labels → open by tag → a problem and a move in the log → the problems list', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const name = `বেঞ্চ ${Date.now() % 100_000}`;
  const problem = `একটি পায়া ভাঙা ${Date.now() % 1000}`;

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // The register: the demo seed's assets.
  await page.goto('/assets');
  await expect(page.getByTestId('asset-list')).toBeVisible();
  expect(await findLayoutProblems(page)).toEqual([]);

  // Three alike, each with the next tag from the counter, in the computer lab.
  await page.getByTestId('new-asset').click();
  await page.locator('#asset-name').fill(name);
  await page.locator('#asset-location').selectOption({ label: 'কম্পিউটার ল্যাব' });
  await page.locator('#asset-count').fill('৩');
  await page.getByTestId('save-asset').click();

  // Their labels open next: a QR each, holding the tag's address.
  await expect(page).toHaveURL(/\/assets\/labels\?ids=/);
  const labels = page.getByTestId('label');
  await expect(labels).toHaveCount(3);
  const tags = await labels.evaluateAll((els) => els.map((e) => e.getAttribute('data-tag') ?? ''));
  for (const tag of tags) expect(tag).toMatch(/^A-\d{6}$/);
  const tag = tags[0]!;
  const qr = labels.first().locator('[data-doc-qr-svg]');
  await expect(qr).toBeVisible();
  expect(await qr.getAttribute('data-value')).toMatch(new RegExp(`/assets/tag/${tag}$`));
  await expect(page.getByTestId('labels-print')).toBeEnabled();

  // A scanned label: the tag's address opens the asset.
  await page.goto(`/assets/tag/${tag.toLowerCase()}`);
  await expect(page).toHaveURL(/\/assets\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('asset-name')).toHaveText(name);
  await expect(page.getByTestId('asset-tag')).toHaveText(tag);

  // A problem reported.
  await page.getByTestId('add-log').click();
  const logDialog = page.getByTestId('add-log-dialog');
  await logDialog.locator('#log-kind').selectOption('PROBLEM');
  await logDialog.locator('#log-note').fill(problem);
  await logDialog.locator('button[type="submit"]').click();
  await expect(logDialog).toBeHidden();
  await expect(page.getByTestId('open-problem')).toContainText(problem);

  // Moved to the science lab: the edit sends the location only.
  await page.getByTestId('edit-asset').click();
  const editDialog = page.getByTestId('edit-asset-dialog');
  await editDialog.locator('#asset-location').selectOption({ label: 'বিজ্ঞান ল্যাব' });
  await editDialog.locator('button[type="submit"]').click();
  await expect(editDialog).toBeHidden();
  await expect(page.getByTestId('asset-location')).toHaveText('বিজ্ঞান ল্যাব');

  // Both in the log, newest first.
  const log = page.getByTestId('log-entry');
  await expect(log.first()).toHaveAttribute('data-kind', 'CHANGE');
  const move = log.first().locator('[data-testid="log-change"][data-field="location"]');
  await expect(move).toContainText('কম্পিউটার ল্যাব');
  await expect(move).toContainText('বিজ্ঞান ল্যাব');
  await expect(page.locator('[data-testid="log-entry"][data-kind="PROBLEM"]')).toContainText(
    problem,
  );
  expect(await findLayoutProblems(page)).toEqual([]);

  // On the open problems list.
  await page.goto('/assets/problems');
  await expect(page.locator(`[data-testid="problem-row"][data-tag="${tag}"]`)).toContainText(
    problem,
  );
  expect(await findLayoutProblems(page)).toEqual([]);
});
