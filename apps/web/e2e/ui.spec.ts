import { expect, test, type Page, type Route } from '@playwright/test';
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

/**
 * The user menu's code loads after the first screen (app-shell.tsx → UserMenu, lib/on-demand.ts).
 * Its chunk (the one with the menu's items) can be made to fail, or held back until the test lets
 * it through.
 */
async function menuChunk(page: Page) {
  let mode: 'pass' | 'fail' | 'hold' = 'pass';
  let held = Promise.resolve();
  let release = () => {};
  const answer = async (route: Route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (!body.includes('menu-password')) return route.fulfill({ response, body });
    if (mode === 'fail') return route.abort('internetdisconnected');
    await held;
    return route.fulfill({ response, body });
  };
  // A reload drops the chunks still on their way: their routes have nothing left to answer.
  await page.route(/\/_next\/static\/chunks\/.*\.js/, (route) => answer(route).catch(() => {}));
  return {
    fail: () => {
      mode = 'fail';
    },
    hold: () => {
      mode = 'hold';
      held = new Promise((resolve) => (release = resolve));
    },
    release: () => release(),
  };
}

/**
 * A reload while the menu's chunk is held back: not waiting for the load event, which the chunk
 * delays when the browser fetches it (idle) before the page has loaded.
 */
const reloadHeld = (page: Page) => page.reload({ waitUntil: 'domcontentloaded' });

/** Until its code is here the button is a stand-in, without the id Base UI gives the menu's. */
const userMenu = (page: Page) => ({
  standIn: page.locator('[data-testid="user-menu"]:not([id])'),
  button: page.locator('[data-testid="user-menu"][id]'),
  logout: page.getByTestId('logout'),
});

/**
 * Where the focus is once the menu opens, as on the menu's own button: on the menu itself after
 * a pointer, on its first item (the compact layout) after Enter, Space or ArrowDown.
 */
const ON_MENU = 'menu';
const ON_FIRST_ITEM = 'menuitemradio density-compact';
async function expectMenuFocus(page: Page, where: string) {
  await expect(page.getByTestId('logout')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const at = document.activeElement;
        return `${at?.getAttribute('role')} ${at?.getAttribute('data-testid') ?? ''}`.trim();
      }),
    )
    .toBe(where);
}

/** Two frames: long enough for a menu that would open (Base UI opens on the next frame). */
const twoFrames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

test('the user menu loads after the first screen; a press before it arrives opens it as it would have', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const chunk = await menuChunk(page);
  const { standIn, button, logout } = userMenu(page);
  chunk.fail();
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // No code: a tap says so and nothing opens. From the second failure in a row the message
  // offers a reload (a release may have removed the old code).
  const reload = page.getByRole('button', { name: 'আবার লোড করুন', exact: true });
  await standIn.click();
  await expect(page.getByText('মেনুটি খোলা গেল না।')).toBeVisible();
  await expect(reload).toHaveCount(0);
  await expect(standIn).not.toHaveAttribute('aria-busy');
  await standIn.click();
  await expect(reload).toBeVisible();
  await expect(logout).toHaveCount(0);
  chunk.hold();
  await Promise.all([page.waitForEvent('domcontentloaded'), reload.click()]); // as reloadHeld

  // A tap while the code is on its way: the wait shows (nothing moves), and the menu opens once
  // the code is here, as a tap on the menu's own button opens it (the focus on the menu itself).
  await standIn.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined)); // the name's width
  const box = await standIn.boundingBox();
  await standIn.click();
  await expect(standIn).toHaveAttribute('aria-busy', 'true');
  await expect
    .poll(() => standIn.evaluate((b) => getComputedStyle(b, '::after').opacity))
    .toBe('1'); // the ring shows after 300 ms
  expect(await standIn.boundingBox()).toEqual(box);
  await expect(logout).toHaveCount(0);
  chunk.release();
  await expectMenuFocus(page, ON_MENU);
  await page.keyboard.press('Escape');
  await expect(logout).toBeHidden();
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.click();
  await expectMenuFocus(page, ON_MENU);
  await page.keyboard.press('Escape');

  // Enter, and ArrowDown, before the code is here: the menu opens as those keys open it on the
  // menu's own button (an item focused).
  for (const key of ['Enter', 'ArrowDown']) {
    chunk.hold();
    await reloadHeld(page);
    await standIn.focus();
    await page.keyboard.press(key);
    await expect(standIn).toHaveAttribute('aria-busy', 'true');
    chunk.release();
    await expectMenuFocus(page, ON_FIRST_ITEM);
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
    await page.keyboard.press(key);
    await expectMenuFocus(page, ON_FIRST_ITEM);
    await page.keyboard.press('Escape');
    await expect(logout).toBeHidden();
  }

  // The code arrives while Space, or a pointer, is still down: the button is not swapped under
  // the press, and the press opens the menu when it ends.
  chunk.hold();
  await reloadHeld(page);
  await standIn.focus();
  await page.keyboard.down('Space');
  chunk.release();
  await expect(standIn).toHaveAttribute('data-ready', '');
  await page.keyboard.up('Space');
  await expectMenuFocus(page, ON_FIRST_ITEM);
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  await page.keyboard.press('Space');
  await expectMenuFocus(page, ON_FIRST_ITEM);
  await page.keyboard.press('Escape');

  // A pointer held down on it, without the focus (taken away mid-press): the press alone keeps it.
  chunk.hold();
  await reloadHeld(page);
  await standIn.hover();
  await page.mouse.down();
  await standIn.evaluate((b) => b.blur());
  chunk.release();
  await expect(standIn).toHaveAttribute('data-ready', '');
  await expect(button).toHaveCount(0);
  await page.mouse.up();
  await expectMenuFocus(page, ON_MENU);
  await page.keyboard.press('Escape');
  await expect(logout).toBeHidden();
});

test('a press on the user menu stops waiting for its code on Escape, a press elsewhere or after 3 s', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const chunk = await menuChunk(page);
  const { standIn, button, logout } = userMenu(page);
  chunk.hold();
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // A press elsewhere: the person moved on, so the code that comes later opens nothing.
  await standIn.click();
  await expect(standIn).toHaveAttribute('aria-busy', 'true');
  await page.getByRole('heading', { level: 1, name: 'ড্যাশবোর্ড' }).click(); // not a control
  await expect(standIn).not.toHaveAttribute('aria-busy');
  chunk.release();
  await expect(button).toBeAttached();
  await twoFrames(page);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(logout).toHaveCount(0);

  // After 3 s, too. The stand-in keeps the focus, so it stays until the focus leaves.
  chunk.hold();
  await reloadHeld(page);
  await standIn.click();
  await expect(standIn).toHaveAttribute('aria-busy', 'true');
  await expect(standIn).not.toHaveAttribute('aria-busy');
  chunk.release();
  await expect(standIn).toHaveAttribute('data-ready', '');
  await expect(logout).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(button).toBeAttached();
  await twoFrames(page);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(logout).toHaveCount(0);

  // Escape on it, as on the open menu: nothing opens.
  chunk.hold();
  await reloadHeld(page);
  await standIn.focus();
  await page.keyboard.press('Enter');
  await expect(standIn).toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Escape');
  await expect(standIn).not.toHaveAttribute('aria-busy');
  chunk.release();
  await expect(standIn).toHaveAttribute('data-ready', '');
  await expect(logout).toHaveCount(0);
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

  test('the user menu opens from a tap before its code is here as from a tap after', async ({
    page,
  }) => {
    const chunk = await menuChunk(page);
    const { standIn, button, logout } = userMenu(page);
    chunk.hold();
    await passwordLogin(page, DEMO.aloOwner);
    await expect(page).toHaveURL(/\/dashboard$/);
    await standIn.tap();
    await expect(standIn).toHaveAttribute('aria-busy', 'true');
    chunk.release();
    await expectMenuFocus(page, ON_MENU);
    await page.keyboard.press('Escape');
    await expect(logout).toBeHidden();
    await button.tap();
    await expectMenuFocus(page, ON_MENU);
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
