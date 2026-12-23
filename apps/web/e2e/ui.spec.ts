import { expect, test } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';

test('language toggle switches to English and is remembered for the user', async ({ page }) => {
  await passwordLogin(page, DEMO.shaplaTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);
  const html = page.locator('html');
  // The language is saved on the shared demo user; a run that failed midway may have left it
  // in English. Start from Bangla either way.
  if ((await html.getAttribute('lang')) === 'en') {
    await page.getByTestId('language-toggle').click();
    await expect(html).toHaveAttribute('lang', 'bn');
  }
  await expect(page.getByRole('link', { name: 'শিক্ষার্থী তালিকা' })).toBeVisible();
  const greeting = page.getByRole('heading', { level: 2, name: /,/ });
  await expect(greeting).toContainText('নাসরিন আক্তার'); // name_bn in Bangla

  try {
    await page.getByTestId('language-toggle').click();
    await expect(page.getByRole('link', { name: 'Student list' })).toBeVisible();
    await expect(html).toHaveAttribute('lang', 'en');
    await expect(greeting).toContainText('Nasrin Akter'); // name in English
    await expect(page.getByTestId('academic-year')).toContainText('2026'); // ASCII in English
    // Tenant labels are lowercased mid-sentence in English ("Class" → "class").
    await expect(page.getByRole('link', { name: /^Total students/ })).toContainText(
      'Across every class',
    );

    await page.reload();
    await expect(page.getByRole('link', { name: 'Student list' })).toBeVisible();
  } finally {
    // Back to Bangla so the shared demo user stays in its default language.
    if ((await html.getAttribute('lang')) === 'en') {
      await page.getByTestId('language-toggle').click();
    }
  }
  await expect(page.getByRole('link', { name: 'শিক্ষার্থী তালিকা' })).toBeVisible();
});

test('the user menu loads after the first screen: a tap before or as it arrives opens it', async ({
  page,
}) => {
  // The menu's code is the chunk with its items (app-shell.tsx → UserMenu, lib/on-demand.ts):
  // first it cannot load, then it is held back until the test lets it through.
  let menuChunk: 'fail' | Promise<void> = 'fail';
  let menuUrl = '';
  let release = () => {};
  const holdMenuChunk = () => {
    menuChunk = new Promise<void>((resolve) => (release = resolve));
  };
  await page.route(/\/_next\/static\/chunks\/.*\.js/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (!body.includes('menu-password')) return route.fulfill({ response, body });
    menuUrl = route.request().url();
    if (menuChunk === 'fail') return route.abort('internetdisconnected');
    await menuChunk;
    return route.fulfill({ response, body });
  });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  const button = page.getByTestId('user-menu');
  const logout = page.getByTestId('logout');

  // No code: the tap says so, and nothing opens.
  await button.click();
  await expect(page.getByText('মেনুটি আনা গেল না।')).toBeVisible();
  await expect(logout).toHaveCount(0);

  // The next tap tries again; the menu opens once its code is here, with the focus in it.
  holdMenuChunk();
  await button.click();
  await page.waitForTimeout(300);
  await expect(logout).toHaveCount(0);
  release();
  await expect(logout).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest('[role="menu"]') !== null))
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(logout).toBeHidden();
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');

  // The code arrives while the button is pressed: the press still ends in an open menu.
  holdMenuChunk();
  menuUrl = '';
  await page.reload();
  await expect(button).toHaveAttribute('aria-haspopup', 'menu');
  await expect.poll(() => menuUrl).not.toBe(''); // the idle load asked for it
  await button.hover();
  await page.mouse.down();
  release();
  await expect
    .poll(() => page.evaluate((url) => performance.getEntriesByName(url).length, menuUrl))
    .toBe(1);
  await page.waitForTimeout(200);
  await page.mouse.up();
  await expect(logout).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(logout).toBeHidden();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the sidebar is a drawer and students show as cards', async ({ page }) => {
    await passwordLogin(page, DEMO.aloOwner);
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.getByRole('button', { name: 'মেনু খুলুন' }).click();
    await page.getByRole('dialog').getByRole('link', { name: 'শিক্ষার্থী তালিকা' }).click();
    await expect(page).toHaveURL(/\/students$/);
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByTestId('students-cards')).toContainText('ALO-26-001');
    await expect(page.getByTestId('students-table')).toBeHidden();
  });

  test('if the app never starts, the page says so in Bangla instead of looking dead', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      (window as { __jantrikBootTimeoutMs?: number }).__jantrikBootTimeoutMs = 1500;
    });
    // A normal start: React hydrates, the watchdog stays quiet.
    await page.goto('/login');
    await page.getByRole('tab', { name: 'পাসওয়ার্ড' }).tap();
    await expect(page.getByRole('tab', { name: 'পাসওয়ার্ড' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.waitForTimeout(2500);
    await expect(page.getByTestId('boot-failure')).toHaveCount(0);

    // The app's JavaScript can't load (as when the dev server refused the phone's origin).
    await page.route(/\/_next\/static\/chunks\/.*\.js/, (route) => route.abort('blockedbyclient'));
    await page.reload();
    const banner = page.getByTestId('boot-failure');
    await expect(banner).toContainText('পাতাটি ঠিকমতো চালু হয়নি।');
    await expect(banner.getByRole('button', { name: 'আবার লোড করুন' })).toBeVisible();
  });
});
