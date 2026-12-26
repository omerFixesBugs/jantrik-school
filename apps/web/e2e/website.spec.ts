import { expect, test } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Phase 2 item 8c (the website builder, docs/website.md), on a 390 px phone: the owner edits the
// about page (a new text block; a javascript: link is refused in the editor), adds a notice for
// the website, and opens the preview, where both show, the notice under its own address too.
// Nothing here is public: the overview and the preview say so. One sign-in (the Shapla owner).

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('website: edit the about page → add a notice → both in the 390 px preview', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now() % 100_000;
  const about = `আমাদের বিদ্যালয়ের পাঠাগারে নতুন বই এসেছে ${stamp}`;
  const title = `বার্ষিক ক্রীড়া প্রতিযোগিতা ${stamp}`;
  const body = `সকাল ৯টায় স্কুল মাঠে।\n<script>alert(1)</script>`;

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // The overview: the pages (made from the template on the first read), and "not public yet".
  await page.goto('/website');
  await expect(page.getByTestId('website-not-public')).toBeVisible();
  await expect(page.getByTestId('website-page-ABOUT')).toBeVisible();
  expect(await findLayoutProblems(page)).toEqual([]);

  // The about page: a link that is not http(s) is marked and not sent; a text block is saved.
  await page.getByTestId('website-page-ABOUT').click();
  await expect(page).toHaveURL(/\/website\/pages\/ABOUT$/);
  await expect(page.getByTestId('website-blocks')).toBeVisible();
  const blocks = page.getByTestId('website-blocks').locator(':scope > li');
  const before = await blocks.count();
  expect(before).toBeGreaterThan(0);

  await page.locator('#website-new-block').selectOption('link');
  await page.getByTestId('website-add-block').click();
  const link = blocks.last();
  await expect(link).toHaveAttribute('data-type', 'link');
  await link.getByLabel('লিংকের লেখা (বাংলা)', { exact: true }).fill('এখানে চাপুন');
  await link.getByLabel('ঠিকানা', { exact: true }).fill('javascript:alert(1)');
  await expect(
    link.getByText('শুধু http:// বা https:// দিয়ে শুরু পুরো ঠিকানা দিন।'),
  ).toBeVisible();
  await page.getByTestId('website-page-save').click();
  await expect(link.getByText('এই অংশে কিছু ঠিক নেই', { exact: false })).toBeVisible();
  await link.getByRole('button', { name: 'অংশটি সরান' }).click();
  await expect(blocks).toHaveCount(before);

  await page.locator('#website-new-block').selectOption('text');
  await page.getByTestId('website-add-block').click();
  await expect(blocks).toHaveCount(before + 1);
  await blocks.last().getByLabel('লেখা (বাংলা)', { exact: true }).fill(about);
  await expect(page.getByTestId('website-unsaved')).toBeVisible();
  // The page's size shows as one types, against its budget (৯০ KB).
  await expect(page.getByTestId('website-page-size')).toContainText('৯০ KB');
  expect(await findLayoutProblems(page)).toEqual([]);
  await page.getByTestId('website-page-save').click();
  await expect(page.getByText('সংরক্ষণ হয়েছে')).toBeVisible();
  await expect(page.getByTestId('website-unsaved')).toHaveCount(0);

  // A notice for the website.
  await page.goto('/website/posts');
  await page.getByTestId('website-post-new').click();
  const dialog = page.getByTestId('website-post-dialog');
  await dialog.getByLabel('শিরোনাম (বাংলা)', { exact: true }).fill(title);
  await dialog.getByLabel('লেখা (বাংলা)', { exact: true }).fill(body);
  await dialog.getByRole('button', { name: 'যোগ করুন' }).click();
  await expect(page.getByText('নোটিশ যোগ হয়েছে')).toBeVisible();
  await expect(page.getByTestId('website-post-list')).toContainText(title);

  // The preview at 390 px: the about page's new text, then the notices page and the notice.
  await page.goto('/website/preview/about?view=phone');
  const site = page.getByTestId('website-site');
  await expect(page.getByTestId('website-not-public')).toBeVisible();
  await expect(page.getByTestId('website-frame')).toHaveAttribute('data-view', 'phone');
  await expect(site.getByRole('heading', { level: 1 })).toHaveText('আমাদের কথা');
  await expect(site.getByText(about)).toBeVisible();
  expect(await findLayoutProblems(page)).toEqual([]);
  expect(await findSmallTargets(page)).toEqual([]);

  // The phone menu is a <details>: open it, go to the notices.
  await site.locator('summary').click();
  await site.getByRole('link', { name: 'নোটিশ', exact: true }).click();
  await expect(page).toHaveURL(/\/website\/preview\/notices\?view=phone$/);
  const posts = site.getByTestId('website-posts');
  await expect(posts).toContainText(title);
  await posts.getByRole('link', { name: title }).click();
  await expect(page).toHaveURL(/\/website\/preview\/notices\/[0-9a-f-]{36}\?view=phone$/);
  await expect(site.getByRole('heading', { level: 1 })).toHaveText(title);
  // The body's "<script>" is shown as text, never run.
  await expect(site.getByText('<script>alert(1)</script>', { exact: false })).toBeVisible();

  // English: the Bangla text stands in for the empty English, marked lang="bn".
  await site.getByRole('link', { name: 'English' }).click();
  await expect(page).toHaveURL(/lang=en/);
  await expect(site).toHaveAttribute('lang', 'en');
  await expect(site.getByRole('heading', { level: 1 })).toHaveAttribute('lang', 'bn');
});
