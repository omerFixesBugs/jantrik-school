import { formatHijriDate, type MeContext } from '@jantrik/shared';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { E2E_TODAY } from '../playwright.config';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Madrasa pack 1c (docs/calendar.md): the Hijri date beside the English and Bangla dates. The
// demo madrasa (a QAWMI institute) shows it from its type's default; its owner moves it a day
// forward on the calendar settings and the dashboard follows, then back. An NCTB school shows none
// by default. The madrasa owner signs in once for the file (a password sign-in; no OTP), and the
// English desk view reuses that session.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1366, height: 900 } };

// The suite's fixed day (21 Oct 2026): 9 Jamadiul Awal 1448 in Bangladesh.
const hijri = (adjust: number, locale: 'bn' | 'en') => formatHijriDate(E2E_TODAY, adjust, locale)!;

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test.describe.serial('Hijri dates', () => {
  test.describe.configure({ timeout: 120_000 });
  let state: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;

  test.beforeAll(async () => {
    // A retry starts from the madrasa's default day, whatever a failed attempt saved.
    const owner = await apiLogin(DEMO.madrasaOwner);
    await api(owner, '/setup/calendar', {
      method: 'PUT',
      json: { showHijri: true, hijriAdjustDays: 0 },
    });
  });

  test('bn at 390 px: a madrasa shows the Hijri date and moves it a day forward', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, DEMO.madrasaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);

    // The dashboard: the Hijri date beside the others, in Bangla digits.
    const onDashboard = page.getByTestId('dashboard-hero').getByTestId('hijri-date');
    expect(hijri(0, 'bn')).toBe('৯ জমাদিউল আউয়াল ১৪৪৮ হিজরি');
    await expect(onDashboard).toHaveText(hijri(0, 'bn'));

    // The settings: on (the type's default), no adjustment, today's preview.
    await page.goto('/setup/calendar');
    await expect(page.getByRole('link', { name: 'হিজরি তারিখ', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('switch', { name: 'হিজরি তারিখ দেখান' })).toBeChecked();
    await expect(page.getByRole('radio', { name: 'বদল নেই' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // The help is the day choice's description, so a screen reader reads it with the choice.
    await expect(
      page.getByRole('radiogroup', { name: 'চাঁদ দেখা অনুযায়ী দিন' }),
    ).toHaveAccessibleDescription(/আপনার এলাকার ঘোষণার সঙ্গে না মিললে/);
    const preview = page.getByTestId('hijri-preview-date');
    await expect(preview).toHaveText(hijri(0, 'bn'));
    await expectClean(page, 'calendar settings 390');

    // A day forward: the preview moves at once, the dashboard after the save.
    await page.getByRole('radio', { name: '+১ দিন' }).click();
    await expect(preview).toHaveText(hijri(1, 'bn'));
    await page.getByRole('button', { name: 'সংরক্ষণ করুন' }).click();
    await expect(page.getByText('হিজরি তারিখের সেটিং সংরক্ষণ হয়েছে।')).toBeVisible();

    await page.goto('/dashboard');
    await expect(onDashboard).toHaveText(hijri(1, 'bn'));
    expect(hijri(1, 'bn')).toBe('১০ জমাদিউল আউয়াল ১৪৪৮ হিজরি');
    await expectClean(page, 'dashboard 390');
    // Taken last: every page load rotates the refresh token, so only the newest one signs in
    // again (an older one is a reused token and ends the session).
    state = await context.storageState();
    await context.close();
  });

  test('en at 1366 px: the same date in English, then back to the Bangladesh day', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...DESK,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
      storageState: state,
    });
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: baseURL! }]);
    const page = await context.newPage();
    await page.goto('/dashboard');
    const onDashboard = page.getByTestId('dashboard-hero').getByTestId('hijri-date');
    await expect(onDashboard).toHaveText(hijri(1, 'en'));
    expect(hijri(1, 'en')).toBe('10 Jamadiul Awal 1448 AH');

    await page.goto('/setup/calendar');
    await page.getByRole('radio', { name: 'No change' }).click();
    await expect(page.getByTestId('hijri-preview-date')).toHaveText(hijri(0, 'en'));
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Hijri date setting saved.')).toBeVisible();
    await expectClean(page, 'calendar settings 1366');

    await page.goto('/dashboard');
    await expect(onDashboard).toHaveText(hijri(0, 'en'));
    await context.close();
  });

  test('an NCTB school shows no Hijri date by default', async ({ browser, baseURL }) => {
    const token = await apiLogin(DEMO.shaplaOwner);
    const me = await api<MeContext>(token, '/me/context');
    // New years by the Gregorian calendar, as every type but QAWMI (build program item 1).
    expect(me.calendar).toEqual({
      showHijri: false,
      hijriAdjustDays: 0,
      academicYearCalendar: 'GREGORIAN',
    });

    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, DEMO.shaplaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('dashboard-hero')).toBeVisible();
    await expect(page.getByTestId('hijri-date')).toHaveCount(0);
    await context.close();
  });
});
