import { expect, test, type Page } from '@playwright/test';
import { addDays, formatDateInput, todayIn, toBanglaDigits } from '@jantrik/shared';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Phase 2 item 4 (the library, docs/library.md): the office adds a title with two copies and opens
// its labels, issues one copy by typing its accession number (Enter, as a scanner does) to a
// student, issues the other as from a paper register 20 days back and finds it on the overdue
// list, takes both back by two quick scans and sees the home page's counts move. One sign-in (the
// Shapla owner).

const count = async (page: Page, testId: string): Promise<number> =>
  Number(await page.getByTestId(testId).getAttribute('data-value'));

test('library: a new title with two copies → labels → issue by number → late issue on the overdue list → two quick returns', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const today = todayIn('Asia/Dhaka');
  const title = `পদ্মা নদীর মাঝি ${Date.now() % 100_000}`;

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // The home page: the counts as they are now (the demo seed lends a few books, one late).
  await page.goto('/library');
  await expect(page.getByTestId('library-counts')).toBeVisible();
  const onLoan = await count(page, 'count-on-loan');
  const overdue = await count(page, 'count-overdue');
  expect(overdue).toBeGreaterThanOrEqual(1);
  expect(await findLayoutProblems(page)).toEqual([]);

  // A new title with two copies, numbered by the counter.
  await page.getByTestId('library-catalogue').click();
  await page.getByTestId('new-title').click();
  await page.locator('#title-title').fill(title);
  await page.locator('#title-authors').fill('মানিক বন্দ্যোপাধ্যায়');
  await page.locator('#title-copies-count').fill('২');
  await page.getByTestId('save-title').click();
  await expect(page.getByTestId('title-name')).toHaveText(title);
  const numbers = await page.getByTestId('copy-accession').allTextContents();
  expect(numbers).toHaveLength(2);
  for (const n of numbers) expect(n).toMatch(/^L-\d{6}$/);
  const [first, second] = numbers as [string, string];

  // Its labels: one per copy, a barcode and the number in text.
  await page.getByTestId('print-labels').click();
  await expect(page.getByTestId('label')).toHaveCount(2);
  await expect(page.getByRole('img', { name: first })).toBeVisible();
  await expect(page.getByTestId('labels-print')).toBeEnabled();

  // Issue the first copy: its number typed as a scanner would (lower case, Enter), then the
  // student found by name.
  await page.goto('/library/issue');
  await page.locator('#issue-accession').fill(first.toLowerCase());
  await page.locator('#issue-accession').press('Enter');
  await expect(page.getByTestId('issue-copy')).toContainText(title);
  await page.locator('#issue-member-search').fill('অর্পিতা');
  await page.getByTestId('member-hit').filter({ hasText: 'অর্পিতা দাস' }).click();
  await expect(page.getByTestId('issue-member-chosen')).toContainText('অর্পিতা দাস');
  await page.getByTestId('issue-submit').click();
  await expect(page.getByTestId('issue-done-list')).toContainText(first);
  expect(await findLayoutProblems(page)).toEqual([]);

  // The second copy to the same student, as from the paper register: issued 20 days ago, so
  // it was due 6 days ago (14 days' loan) and is late at once.
  await page.locator('#issue-accession').fill(second);
  await page.locator('#issue-accession').press('Enter');
  await expect(page.getByTestId('issue-copy')).toContainText(second);
  await page.locator('#issue-issued-on').fill(formatDateInput(addDays(today, -20), 'bn'));
  await page.getByTestId('issue-submit').click();
  await expect(page.getByTestId('issue-done-list')).toContainText(second);
  await expect(page.getByTestId('issue-done-list').getByTestId('loan-late')).toContainText(
    toBanglaDigits('6'),
  );

  // On the overdue list, with how late it is.
  await page.goto('/library/overdue');
  const row = page.locator(`[data-testid="overdue-row"][data-accession="${second}"]`);
  await expect(row).toContainText('অর্পিতা দাস');
  await expect(row.getByTestId('overdue-days')).toContainText(toBanglaDigits('6'));

  await page.goto('/library');
  await expect(page.getByTestId('count-overdue')).toHaveAttribute(
    'data-value',
    String(overdue + 1),
  );
  await expect(page.getByTestId('count-on-loan')).toHaveAttribute('data-value', String(onLoan + 2));

  // Both back by their numbers, scanned one right after the other (the second while the first
  // may still be on its way): neither is lost or glued to the other. The late one says how late;
  // the counts move back.
  await page.getByTestId('library-return').click();
  const scan = page.locator('#return-accession');
  await scan.fill(second);
  await scan.press('Enter');
  await scan.fill(first);
  await scan.press('Enter');
  await expect(page.getByTestId('return-done-list')).toContainText(second);
  await expect(page.getByTestId('return-done-list')).toContainText(first);
  await expect(scan).toHaveValue('');
  await expect(page.getByTestId('returned-late')).toHaveCount(1);
  await expect(page.getByTestId('returned-late')).toContainText(toBanglaDigits('6'));

  await page.goto('/library');
  await expect(page.getByTestId('count-overdue')).toHaveAttribute('data-value', String(overdue));
  await expect(page.getByTestId('count-on-loan')).toHaveAttribute('data-value', String(onLoan));
});
