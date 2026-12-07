import { formatHijriMonthSpan } from '@jantrik/shared';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { api, apiLogin, DEMO, otpLoginWithBanglaDigits, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Build program item 5: the Hifz register in the demo madrasa (docs/hifz.md, "The register").
// The halaqa's ustad, on a 360 px phone, hears Muaz's sabaq with its lokma and writes his tilawat
// with a remark, saves the week's shabina, opens the day's paper form (blank, then filled) and
// prints Muaz's monthly report; Muaz's father reads the report on a 390 px phone; the madrasa's
// owner switches the guardian view off, and the father's pages say so (the API answers 403).
// Muaz (roll 3) and his father are this spec's alone: hifz.spec hears Anas and Zubayer. Each
// person signs in once. This file runs before hifz.spec, so it always turns the view back on.
// The suite's day is Wednesday 21 Oct 2026; the seed's shabina weeks for Muaz (2 paras set, 2
// and 1 recited) start on Saturday 3 and 10 Oct.

const USTAD_PHONE = { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true };
const GUARDIAN_PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

const MUAZ = 'মুআয ইবনে জাবাল';
const REMARK = 'মাশাআল্লাহ, আজ মাখরাজ স্পষ্ট ছিল';
const SHABINA_REMARK = 'দুই পারাই শুনিয়েছে';
const A4_PORTRAIT = /\/MediaBox\s*\[\s*0\s+0\s+(594|595)(\.\d+)?\s+(841|842)(\.\d+)?\s*\]/;

/** Nothing clipped or overlapping; on the Hifz screens also every control at least 44 px. */
async function expectClean(page: Page, where: string, targets = true) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  if (!targets) return;
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

/** A student's card on the day screen, by name. */
const card = (page: Page, name: string) =>
  page.locator('[data-testid^="hifz-student-"]').filter({ hasText: name });

/** Clicks a save button; a retry may find the first attempt's work saved, nothing to send. */
async function save(button: Locator) {
  if (test.info().retry > 0 && !(await button.isEnabled())) return;
  await button.click();
}

/** The madrasa's guardian view, through the API as its owner (a password sign-in, no OTP). */
async function setGuardianView(guardianView: boolean) {
  const owner = await apiLogin(DEMO.madrasaOwner);
  await api(owner, '/hifz/settings', { method: 'PUT', json: { guardianView } });
}

test.describe.serial('the Hifz register: the ustad, a guardian, the switch', () => {
  test.describe.configure({ timeout: 180_000 });
  let guardian: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;
  let monthPath = '';

  // On at the start (a retry after the switch test) and at the end (hifz.spec's guardian).
  test.beforeAll(async () => setGuardianView(true));
  test.afterAll(async () => setGuardianView(true));

  test('the ustad writes lokma and tilawat, the shabina, the forms and the monthly report at 360 px', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...USTAD_PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    // The print dialog is the browser's: count the calls instead.
    await context.addInitScript(() => {
      const w = window as unknown as { printed: number };
      w.printed = 0;
      window.print = () => {
        w.printed += 1;
      };
    });
    const printed = (page: Page) =>
      page.evaluate(() => (window as unknown as { printed: number }).printed);
    const page = await context.newPage();
    await passwordLogin(page, DEMO.madrasaUstad);
    await expect(page).toHaveURL(/\/dashboard$/);

    // Muaz's sabaq: heard well, with two lokma (typed with Bangla digits).
    await page.goto('/hifz');
    await expect(page.getByTestId('hifz-day')).toBeVisible();
    const muaz = card(page, MUAZ);
    const sabaq = muaz.locator('[data-testid$="-SABAQ"]');
    await sabaq.locator('button[aria-expanded]').click();
    // The chip (a saved lesson's closed line says its quality too).
    await sabaq.getByRole('group').getByText('ভালো', { exact: true }).click();
    const lokma = sabaq.locator('[data-testid$="-SABAQ-lokma"] input');
    await lokma.fill('২');
    await lokma.blur();
    await expect(lokma).toHaveValue('২');

    // His tilawat, from where the last one ended, and the ustad's remark.
    const tilawat = muaz.locator('[data-testid$="-TILAWAT"]');
    await tilawat.locator('button[aria-expanded]').click();
    await tilawat.getByRole('switch', { name: 'আজ তিলাওয়াত করেছে' }).check();
    await expect(tilawat.locator('[data-testid$="-TILAWAT-para-from"]')).toBeVisible();
    await tilawat.locator('textarea').fill(REMARK);
    await expectClean(page, 'the day with lokma and tilawat open, 360');
    await save(muaz.locator('[data-testid^="hifz-save-"]'));
    await expect(page.getByTestId('hifz-unsent')).toHaveCount(0);

    // Saved on the server: a reload shows the lokma and the remark.
    await page.reload();
    const again = card(page, MUAZ);
    await expect(again.locator('[data-testid$="-SABAQ"]')).toContainText('ভালো');
    await expect(again.locator('[data-testid$="-TILAWAT"]')).toContainText(REMARK);
    await again.locator('[data-testid$="-SABAQ"] button[aria-expanded]').click();
    await expect(again.locator('[data-testid$="-SABAQ-lokma"] input')).toHaveValue('২');

    // The day's paper form: blank by default, then filled with what was saved, signed by the
    // ustad.
    await page.getByRole('link', { name: 'দিনের ফরম' }).click();
    await expect(page).toHaveURL(/\/hifz\/print\/day\?/);
    await expect(page.getByTestId('hifz-print-day')).toBeVisible();
    await expect(page.getByTestId('hifz-print-row')).toHaveCount(5);
    const muazRow = page.getByTestId('hifz-print-row').filter({ hasText: MUAZ });
    await expect(muazRow).not.toContainText(REMARK);
    await page.getByTestId('hifz-print-filled').click();
    await expect(page).toHaveURL(/filled=1/);
    await expect(muazRow).toContainText(REMARK);
    await expect(page.getByTestId('hifz-print-signature')).toHaveCount(1);
    await expect(page.getByTestId('hifz-print-signature')).toContainText('উস্তাদ');
    await expect(page.getByTestId('hifz-print-signature')).toContainText('হাফেজ ইউসুফ আলী');
    await page.getByTestId('hifz-print-button').click();
    await expect.poll(() => printed(page)).toBe(1);
    await expectClean(page, 'the day form, 360');

    // The week (Saturday 17 to Friday 23 Oct): Muaz's shabina.
    await page.goto('/hifz');
    await page.getByTestId('hifz-week-link').click();
    await expect(page).toHaveURL(/\/hifz\/week\?/);
    await expect(page.getByTestId('hifz-week-range')).toContainText('১৭ অক্টো');
    const week = page.locator('[data-testid^="hifz-week-student-"]').filter({ hasText: MUAZ });
    const shabina = (what: string) => week.locator(`[data-testid$="-${what}"] input`);
    await shabina('set').fill('২');
    await shabina('recited').fill('২');
    await shabina('lokma').fill('১');
    await shabina('mistakes').fill('৩');
    await week.locator('textarea').fill(SHABINA_REMARK);
    await expectClean(page, 'the week, 360');
    await save(week.locator('[data-testid$="-save"]'));
    await expect(week.getByRole('status')).toHaveText('সংরক্ষিত');
    await page.reload();
    await expect(shabina('set')).toHaveValue('২');
    await expect(shabina('lokma')).toHaveValue('১');
    await expect(week.locator('textarea')).toHaveValue(SHABINA_REMARK);

    // Muaz's monthly report: October with its Hijri months, the lokma of the lessons heard before
    // it was counted "not recorded", the remark, three shabina weeks (those ending in October).
    await page.goto('/hifz');
    await card(page, MUAZ).getByRole('link', { name: 'অগ্রগতি' }).click();
    await expect(page).toHaveURL(/\/hifz\/students\/[^/]+$/);
    await page.getByTestId('hifz-month-link').click();
    await expect(page).toHaveURL(/\/hifz\/students\/[^/]+\/month$/);
    const report = page.getByTestId('hifz-month-report');
    await expect(report).toBeVisible();
    await expect(page.getByTestId('hifz-month-month')).toContainText('অক্টোবর ২০২৬');
    await expect(page.getByTestId('hifz-month-hijri')).toContainText(
      formatHijriMonthSpan('2026-10', 0, 'bn')!,
    );
    await expect(page.getByTestId('hifz-month-lokma')).toContainText('লোকমা লেখা হয়নি');
    await expect(report).toContainText(REMARK);
    await expect(page.getByTestId('hifz-month-shabina')).toContainText(
      '৩ সপ্তাহ: নির্ধারিত ৬ পারা, শোনানো ৫ পারা, লোকমা ৫, ভুল ১৪',
    );
    await expectClean(page, 'the monthly report, 360');

    // Printed: the ustad's and the head's signature lines appear on paper only, on A4 portrait.
    await expect(page.getByTestId('hifz-print-signature').first()).toBeHidden();
    await page.getByTestId('hifz-month-print').click();
    await expect.poll(() => printed(page)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    const signatures = page.getByTestId('hifz-print-signature');
    await expect(signatures).toHaveCount(2);
    await expect(signatures.first()).toBeVisible();
    await expect(signatures.first()).toContainText('উস্তাদ');
    await expect(signatures.nth(1)).toContainText('প্রতিষ্ঠান প্রধান');
    const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
    expect(pdf).toMatch(A4_PORTRAIT);
    await page.emulateMedia({ media: 'screen' });
    await context.close();
  });

  test("Muaz's father reads the monthly report at 390 px", async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      ...GUARDIAN_PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await otpLoginWithBanglaDigits(page, DEMO.muazGuardian);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('child-hifz-today')).toContainText('আজ সবক: ৪ পারা');

    await page.getByRole('link', { name: 'হিফযের অগ্রগতি দেখুন' }).click();
    await expect(page).toHaveURL(/\/children\/[^/]+\/hifz$/);
    await page.getByTestId('hifz-month-link').click();
    await expect(page).toHaveURL(/\/children\/[^/]+\/hifz\/month$/);
    const report = page.getByTestId('hifz-month-report');
    await expect(report).toContainText(REMARK);
    await expect(page.getByTestId('hifz-month-shabina')).toContainText('৩ সপ্তাহ');
    // Read only: nothing to edit or save.
    await expect(report.locator('input, textarea')).toHaveCount(0);
    await expectClean(page, "the child's monthly report, 390");
    monthPath = new URL(page.url()).pathname;
    guardian = await context.storageState();
    await context.close();
  });

  test('the owner switches the guardian view off on the Hifz settings', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...GUARDIAN_PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, DEMO.madrasaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/setup/hifz');
    const view = page.getByRole('switch', { name: 'অভিভাবকদের হিফয দেখান' });
    await expect(view).toBeChecked();
    await expectClean(page, 'the Hifz settings, 390', false);
    await view.click();
    await expect(page.getByText('সংরক্ষিত').first()).toBeVisible();
    await expect(view).not.toBeChecked();
    await page.reload();
    await expect(page.getByRole('switch', { name: 'অভিভাবকদের হিফয দেখান' })).not.toBeChecked();
    await context.close();
  });

  test("then Muaz's father sees no Hifz: the API refuses", async ({ browser, baseURL }) => {
    expect(guardian, 'the guardian test signed in first').toBeDefined();
    expect(monthPath).toMatch(/\/hifz\/month$/);
    const context = await browser.newContext({
      ...GUARDIAN_PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
      storageState: guardian,
    });
    const page = await context.newPage();

    const month = page.waitForResponse((r) =>
      /\/api\/me\/children\/[^/]+\/hifz\/month/.test(r.url()),
    );
    await page.goto(monthPath);
    expect((await month).status()).toBe(403);
    await expect(page.getByTestId('child-hifz-unavailable')).toHaveText(
      'এই প্রতিষ্ঠান অভিভাবকদের হিফযের তথ্য দেখায় না।',
    );
    await expect(page.getByTestId('hifz-month-report')).toHaveCount(0);

    // The dashboard: the child's card has no Hifz line.
    const line = page.waitForResponse((r) =>
      /\/api\/me\/children\/[^/]+\/hifz(\?|$)/.test(r.url()),
    );
    await page.goto('/dashboard');
    expect((await line).status()).toBe(403);
    await expect(page.getByTestId('children')).toBeVisible();
    await expect(page.getByTestId('child-hifz-line')).toHaveCount(0);
    await context.close();
  });
});
