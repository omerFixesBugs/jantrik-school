import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Website phase 2b, publishing (docs/website.md), on a 390 px phone: the owner publishes and sees
// "published", edits a page and sees "changes not yet published" (the preview's published version
// still shows the old text), then takes the site offline. The overview says plainly that there is
// no public address yet. One sign-in (the Shapla owner).

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

/** The about page's English name, saved (a change a visitor would see). */
async function nameAbout(page: Page, en: string) {
  await page.goto('/website/pages/ABOUT');
  await page.locator('#website-page-title-field-en').fill(en);
  await page.getByTestId('website-page-save').click();
  await expect(page.getByText('সংরক্ষণ হয়েছে', { exact: true })).toBeVisible();
}

test('website: publish → edit → "changes not yet published" → take offline, at 390 px', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now() % 100_000;
  const first = `About us ${stamp}`;
  const second = `About our school ${stamp}`;

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // A change first, so the draft differs from anything an earlier (retried) run published.
  await nameAbout(page, first);

  // The overview: no public address yet, and the publishing card.
  await page.goto('/website');
  await expect(page.getByTestId('website-not-public')).toContainText(
    'এখনো কোনো সর্বজনীন ঠিকানা নেই',
  );
  const state = page.getByTestId('website-publishing-state');
  await expect(state).toBeVisible();
  await expect(page.getByTestId('website-publish-size')).toContainText('MB');
  expect(await findLayoutProblems(page)).toEqual([]);

  // Publish, after a confirm.
  const confirm = page.getByTestId('confirm-dialog');
  await page.getByTestId('website-publish').click();
  await expect(confirm).toContainText('ওয়েবসাইট প্রকাশ করবেন?');
  await confirm.getByRole('button', { name: 'প্রকাশ করুন', exact: true }).click();
  await expect(page.getByText('ওয়েবসাইট প্রকাশ হয়েছে', { exact: true })).toBeVisible();
  await expect(state).toHaveAttribute('data-state', 'PUBLISHED');
  await expect(page.getByTestId('website-publishing-pill')).toHaveText('প্রকাশিত');
  await expect(page.getByTestId('website-draft-same')).toBeVisible();
  await expect(page.getByTestId('website-draft-changed')).toHaveCount(0);
  // Nothing new to publish now.
  await expect(page.getByTestId('website-publish')).toBeDisabled();
  await expect(page.getByTestId('website-publications').locator('li').first()).toContainText(
    'প্রকাশ',
  );
  expect(await findLayoutProblems(page)).toEqual([]);
  expect(await findSmallTargets(page)).toEqual([]);

  // An edit: the draft has changes not yet published.
  await nameAbout(page, second);
  await page.goto('/website');
  await expect(page.getByTestId('website-draft-changed')).toHaveText(
    'খসড়ায় এমন পরিবর্তন আছে যা এখনো প্রকাশ হয়নি',
  );
  await expect(page.getByTestId('website-publish')).toBeEnabled();
  expect(await findLayoutProblems(page)).toEqual([]);

  // The preview's switch: the published version keeps the old name, the draft has the new one.
  await page.goto('/website/preview/about?view=phone&lang=en&version=published');
  const site = page.getByTestId('website-site');
  await expect(page.getByTestId('website-frame')).toHaveAttribute('data-version', 'published');
  await expect(site.getByRole('heading', { level: 1 })).toHaveText(first);
  await page.getByTestId('website-preview-version').getByText('খসড়া', { exact: true }).click();
  await expect(page.getByTestId('website-frame')).toHaveAttribute('data-version', 'draft');
  await expect(site.getByRole('heading', { level: 1 })).toHaveText(second);
  expect(await findLayoutProblems(page)).toEqual([]);

  // Take the site offline, after a confirm.
  await page.goto('/website');
  await page.getByTestId('website-take-offline').click();
  await expect(confirm).toContainText('ওয়েবসাইট বন্ধ রাখবেন?');
  await confirm.getByRole('button', { name: 'বন্ধ রাখুন', exact: true }).click();
  await expect(page.getByText('ওয়েবসাইট বন্ধ রাখা হয়েছে', { exact: true })).toBeVisible();
  await expect(state).toHaveAttribute('data-state', 'OFFLINE');
  await expect(page.getByTestId('website-publishing-pill')).toHaveText('বন্ধ');
  await expect(page.getByTestId('website-take-offline')).toHaveCount(0);
  // Offline, the draft can be published again (that puts the site back): the button is on.
  await expect(page.getByTestId('website-publish')).toBeEnabled();
  expect(await findLayoutProblems(page)).toEqual([]);
});
