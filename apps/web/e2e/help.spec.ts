import { expect, test } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

/*
 * The in-app help (docs/help/README.md → In the app), on a phone: the top bar's "?" on
 * /attendance/today opens that screen's Bangla page in a sheet that fills the screen, with the
 * draft label (no page has been checked in the app yet). A link to another help page opens it in
 * the sheet and "Back" returns; Escape and the close button shut it. A screen without a page has
 * no "?", nor a fixed screen beside an [id] one. Back with the sheet open closes it, and it never
 * opens by itself on a later screen. Under 390 px the user menu opens it. The route
 * index is the institute app's alone (not the login page's), and without the pages (its 404) the
 * screen just has no "?" and goes quiet as any other. One sign-in.
 */

const INDEX = '/help/bn/index.json';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('the "?" opens the screen\'s help page at 390 px', async ({ page }) => {
  test.setTimeout(60_000); // a long walk, with one sign-in
  // Where each request for the route index came from.
  const index: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === INDEX) index.push(new URL(page.url()).pathname);
  });
  await page.goto('/login');
  await expect(page.getByRole('tab', { name: 'পাসওয়ার্ড' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(index).toEqual([]);

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goto('/attendance/today');
  await expect(page.getByTestId('today-section').first()).toBeVisible();
  const help = page.getByTestId('help-button');
  await expect(help).toBeVisible();
  await expect(help).toHaveAccessibleName('সাহায্য');
  // The top bar still fits, and every control in it is a 44 px target.
  await page.waitForLoadState('networkidle');
  expect(await findLayoutProblems(page)).toEqual([]);
  expect(await findSmallTargets(page)).toEqual([]);

  await help.tap();
  const sheet = page.getByTestId('help-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'আজকের হাজিরা' })).toBeVisible();
  await expect(sheet.getByTestId('help-draft')).toHaveText('খসড়া — এখনও যাচাই করা হয়নি');
  await expect(sheet.getByRole('heading', { name: 'এই পাতায় কী করা যায়' })).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'বাকি হাজিরা নেওয়া' })).toBeVisible();
  // The whole phone screen.
  const box = await sheet.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(390);
  expect(Math.round(box!.height)).toBe(844);

  // Another help page opens in the sheet; "Back" returns to this screen's page.
  await sheet.getByRole('button', { name: 'শব্দের মানে' }).tap();
  await expect(page.getByRole('dialog', { name: 'শব্দের মানে' })).toBeVisible();
  await sheet.getByTestId('help-back').tap();
  await expect(page.getByRole('dialog', { name: 'আজকের হাজিরা' })).toBeVisible();

  // Escape closes it, the close button too.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await help.tap();
  await expect(page.getByRole('dialog', { name: 'আজকের হাজিরা' })).toBeVisible();
  await sheet.getByRole('button', { name: 'বন্ধ করুন' }).tap();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('today-section').first()).toBeVisible();

  // A screen without a page: no "?".
  await page.goto('/attendance/settings');
  await expect(page.getByTestId('settings-teachers')).toBeVisible();
  await page.waitForLoadState('networkidle'); // the route index is in
  await expect(page.getByTestId('help-button')).toHaveCount(0);
  // Nor a fixed screen beside an [id] one: /students/import is not a student's profile.
  await page.goto('/students/import');
  await expect(page.getByTestId('import-page')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('help-button')).toHaveCount(0);

  // The sheet belongs to the screen it was opened on. The phone's Back while it is open (a
  // client-side navigation) closes it, and it never opens by itself on a later screen.
  await page.goto('/attendance/settings'); // no page; this load starts the history
  await expect(page.getByTestId('settings-teachers')).toBeVisible();
  const viaDrawer = async (name: string) => {
    await page.getByRole('button', { name: 'মেনু খুলুন' }).tap();
    await page.getByRole('dialog').getByRole('link', { name, exact: true }).tap();
  };
  await viaDrawer('হাজিরা');
  await expect(page).toHaveURL(/\/attendance$/);
  await help.tap();
  await expect(page.getByRole('dialog', { name: 'হাজিরা নেওয়া' })).toBeVisible();
  await page.goBack(); // a screen without a page
  await expect(page).toHaveURL(/\/attendance\/settings$/);
  await expect(sheet).toBeHidden();
  await page.goForward(); // back on a screen with a page: the sheet stays shut
  await expect(page).toHaveURL(/\/attendance$/);
  await expect(help).toBeVisible();
  await expect(sheet).toBeHidden();
  await viaDrawer('ড্যাশবোর্ড');
  await expect(page).toHaveURL(/\/dashboard$/);
  await help.tap();
  await expect(page.getByRole('dialog', { name: 'ড্যাশবোর্ড' })).toBeVisible();
  await page.goBack(); // from one screen with a page to another: not left open over it
  await expect(page).toHaveURL(/\/attendance$/);
  await expect(help).toBeVisible();
  await expect(sheet).toBeHidden();

  // Under 390 px the title keeps the bar: "?" moves into the user menu, which opens the sheet,
  // and focus goes back to the menu's button when it closes.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/attendance/today');
  await expect(page.getByTestId('today-section').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('help-button')).toBeHidden();
  expect(await findLayoutProblems(page)).toEqual([]);
  await page.getByTestId('user-menu').tap();
  await page.getByTestId('menu-help').tap();
  await expect(page.getByRole('dialog', { name: 'আজকের হাজিরা' })).toBeVisible();
  await expect(sheet.getByTestId('help-draft')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('user-menu')).toBeFocused();

  // Without the pages (a server with no public/help, as the production image is today): the
  // index is a 404, asked for once and not again; no "?", no menu item, and the page goes
  // quiet like any other (an unread 404 body would keep its request open, networkidle never).
  await page.route(`**${INDEX}`, (route) =>
    route.continue({ url: new URL('/help/bn/no-such-file.json', route.request().url()).href }),
  );
  index.length = 0;
  const missing = page.waitForResponse((r) =>
    ['/help/bn/no-such-file.json', INDEX].includes(new URL(r.url()).pathname),
  );
  await page.reload();
  expect((await missing).status()).toBe(404);
  await expect(page.getByTestId('today-section').first()).toBeVisible();
  await page.waitForLoadState('networkidle', { timeout: 10_000 });
  expect(index).toEqual(['/attendance/today']);
  await expect(page.getByTestId('help-button')).toHaveCount(0);
  await page.getByTestId('user-menu').tap();
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByTestId('menu-help')).toHaveCount(0);
});
