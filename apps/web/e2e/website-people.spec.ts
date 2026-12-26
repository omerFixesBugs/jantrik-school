import { expect, test } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Website phase 2a (docs/website.md), on a 390 px phone: the owner adds a teacher to the people
// page, makes a page of their own with a text block, puts it in the menu, and opens the preview,
// where the teacher shows on the people page and the own page opens at /p/<path> from the menu.
// "Add from staff" lists the active staff, names and designations only. One sign-in.

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('website: add a teacher → make an own page → in the menu → both in the 390 px preview', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now() % 100_000;
  const teacher = `রহিমা খাতুন ${stamp}`;
  const path = `fees-${stamp}`;
  const pageTitle = `বেতন ও ফি ${stamp}`;
  const text = `ষষ্ঠ শ্রেণির মাসিক বেতন ৫০০ টাকা ${stamp}`;

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // The overview links both new parts (no new sidebar entry).
  await page.goto('/website');
  await expect(page.getByTestId('website-people-card')).toBeVisible();
  await expect(page.getByTestId('website-own-pages-card')).toBeVisible();

  // The people page: the consent reminder first; a teacher by hand.
  await page.getByTestId('website-people-card').click();
  await expect(page).toHaveURL(/\/website\/people$/);
  await expect(page.getByTestId('website-people-consent')).toBeVisible();
  await page.getByTestId('website-person-new').click();
  const dialog = page.getByTestId('website-person-dialog');
  await dialog.getByLabel('নাম (বাংলা)', { exact: true }).fill(teacher);
  await dialog.getByLabel('পদবি (বাংলা)', { exact: true }).fill('সহকারী শিক্ষক');
  await dialog.getByRole('button', { name: 'যোগ করুন' }).click();
  await expect(page.getByText('নাম যোগ হয়েছে', { exact: true })).toBeVisible();
  await expect(page.getByTestId('website-group-TEACHER')).toContainText(teacher);
  expect(await findLayoutProblems(page)).toEqual([]);

  // "Add from staff" lists the active staff: names and designations, never a phone.
  await page.getByTestId('website-person-from-staff').click();
  const staff = page.getByTestId('website-staff-dialog');
  await expect(staff.getByTestId('website-staff-option').first()).toBeVisible();
  await expect(staff).not.toContainText('০১৭');
  await expect(staff).not.toContainText('017');
  await page.keyboard.press('Escape');
  await expect(staff).toHaveCount(0);

  // An own page: its address and name, then a text block.
  await page.goto('/website/own-pages');
  await page.getByTestId('website-own-new').click();
  const create = page.getByTestId('website-own-dialog');
  await create.getByLabel('ঠিকানা', { exact: true }).fill(path.toUpperCase());
  await create.getByLabel('পাতার নাম (বাংলা)', { exact: true }).fill(pageTitle);
  await create.getByRole('button', { name: 'তৈরি করুন' }).click();
  await expect(page).toHaveURL(/\/website\/own-pages\/[0-9a-f-]{36}$/);
  // Typed in capitals, kept in small letters.
  await expect(page.getByLabel('ঠিকানা', { exact: true })).toHaveValue(path);
  await page.locator('#website-new-block').selectOption('text');
  await page.getByTestId('website-add-block').click();
  const blocks = page.getByTestId('website-blocks').locator(':scope > li');
  await expect(blocks).toHaveCount(1);
  await blocks.last().getByLabel('লেখা (বাংলা)', { exact: true }).fill(text);
  expect(await findLayoutProblems(page)).toEqual([]);
  await page.getByTestId('website-page-save').click();
  await expect(page.getByText('সংরক্ষণ হয়েছে', { exact: true })).toBeVisible();
  await expect(page.getByTestId('website-unsaved')).toHaveCount(0);

  // A new own page starts out of the menu: the settings show it.
  await page.goto('/website/settings');
  const entry = page.getByTestId(`website-menu-p-${path}`);
  await expect(entry).toContainText(pageTitle);
  await expect(page.locator(`#website-menu-p-${path}-shown`)).not.toBeChecked();
  await page.locator(`#website-menu-p-${path}-shown`).check();
  await page.getByTestId('website-settings-save').click();
  await expect(page.getByText('সেটিংস সংরক্ষণ হয়েছে', { exact: true })).toBeVisible();

  // The preview at 390 px: the teacher on the people page.
  await page.goto('/website/preview/people?view=phone');
  const site = page.getByTestId('website-site');
  await expect(page.getByTestId('website-not-public')).toBeVisible();
  await expect(site.getByTestId('website-people').first()).toBeVisible();
  await expect(site.getByText(teacher)).toBeVisible();
  await expect(site.getByText('সহকারী শিক্ষক').first()).toBeVisible();
  expect(await findLayoutProblems(page)).toEqual([]);
  expect(await findSmallTargets(page)).toEqual([]);

  // The own page from the phone menu, at /p/<path>.
  await site.locator('summary').click();
  await site.getByRole('link', { name: pageTitle, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/website/preview/p/${path}\\?view=phone$`));
  await expect(site.getByRole('heading', { level: 1 })).toHaveText(pageTitle);
  await expect(site.getByText(text)).toBeVisible();
  await expect(page.getByTestId('website-preview-edit')).toHaveAttribute(
    'href',
    /\/website\/own-pages\/[0-9a-f-]{36}$/,
  );
  expect(await findLayoutProblems(page)).toEqual([]);
});
