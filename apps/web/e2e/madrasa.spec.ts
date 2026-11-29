import type { ExamDetail, ExamListItem, SetupSection } from '@jantrik/shared';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Madrasa pack 1a: the demo Qawmi madrasa (nur-madrasa, docs/demo-accounts.md). Its classes are
// jamaats with Arabic names, its subjects are kitabs, and its published annual is in DIVISION
// mode: Mumtaz … Rasib (one Rasib by a failed kitab). The owner signs in once for the whole file
// (a password sign-in; no OTP), and the English desk view reuses that session.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1366, height: 900 } };

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test.describe.serial('a Qawmi madrasa: jamaats, kitabs and Befaq-style results', () => {
  test.describe.configure({ timeout: 120_000 });
  let state: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;
  let examPath = '';
  let examClassId = '';
  let sectionId = '';

  test.beforeAll(async () => {
    // The published annual of the Mizan jamaat, read through the API as the owner.
    const owner = await apiLogin(DEMO.madrasaOwner);
    const exams = await api<ExamListItem[]>(owner, '/exams');
    const annual = exams.find((e) => e.kind === 'ANNUAL')!;
    const detail = await api<ExamDetail>(owner, `/exams/${annual.id}`);
    const examClass = detail.classes.find((c) => c.classLevel.code === 'MIZAN')!;
    const sections = await api<SetupSection[]>(
      owner,
      `/setup/sections?academicYearId=${annual.academicYearId}`,
    );
    examPath = `/exams/${annual.id}`;
    examClassId = examClass.id;
    sectionId = sections.find((s) => s.classLevelId === examClass.classLevel.id)!.id;
  });

  test('bn at 390 px: jamaats and kitabs with Arabic names, divisions on the results', async ({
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

    // Classes are jamaats, each with its Arabic name beside it.
    await page.goto('/setup/classes');
    await expect(page.getByRole('link', { name: 'জামাত ও শাখা' })).toBeVisible();
    const mizan = page.getByTestId('class-row').filter({ hasText: 'মীযান' });
    await expect(mizan.getByTestId('arabic-name')).toHaveText('الميزان');
    await expect(mizan.getByTestId('arabic-name')).toHaveAttribute('dir', 'rtl');
    await expectClean(page, 'jamaats 390');

    // Subjects are kitabs.
    await page.goto('/setup/subjects');
    await page.getByLabel('জামাত', { exact: true }).selectOption({ label: 'মীযান' });
    const list = page.getByTestId('subject-list');
    await expect(list).toContainText('মীযানুস সরফ');
    await expect(list.getByTestId('arabic-name').first()).toHaveText('ميزان الصرف');
    await expect(page.getByTestId('add-subject')).toHaveText('নতুন কিতাব');
    await expectClean(page, 'kitabs 390');

    // The published tabulation: every division, by its Bangla name.
    await page.goto(`${examPath}/tabulation?class=${examClassId}`);
    const divisions = page.getByTestId('tabulation-division');
    await expect(divisions).toHaveCount(8);
    await expect(divisions.first()).toHaveText('মুমতায');
    await expect(
      page.getByTestId('tabulation-row').filter({ hasText: 'নাজমুল হুদা' }),
    ).toContainText('রাসিব');
    for (const name of ['জায়্যিদ জিদ্দান', 'জায়্যিদ', 'মাকবুল']) {
      await expect(divisions.filter({ hasText: name }).first()).toBeVisible();
    }

    // A report card: the division, the kitabs' Arabic names and the division key, no GPA.
    await page.goto(`${examPath}/report-cards?section=${sectionId}`);
    const card = page.getByTestId('report-card').first();
    await expect(card.getByTestId('report-card-division')).toHaveText('মুমতায');
    await expect(card).toContainText('ميزان الصرف');
    await expect(card).toContainText('ممتاز');
    await expect(card).not.toContainText('জিপিএ');
    await expectClean(page, 'report card 390');
    // Taken last: every page load rotates the refresh token, so only the newest one signs in
    // again (an older one is a reused token and ends the session).
    state = await context.storageState();
    await context.close();
  });

  test('en at 1366 px: the same results in English', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      ...DESK,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
      storageState: state,
    });
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: baseURL! }]);
    const page = await context.newPage();
    await page.goto(`${examPath}/tabulation?class=${examClassId}`);
    const divisions = page.getByTestId('tabulation-division');
    await expect(divisions.first()).toHaveText('Mumtaz');
    await expect(divisions.filter({ hasText: 'Jayyid Jiddan' }).first()).toBeVisible();
    await expect(divisions.filter({ hasText: 'Rasib' })).toHaveCount(1);
    await expectClean(page, 'tabulation 1366');

    await page.goto('/setup/subjects');
    await expect(page.getByRole('link', { name: 'Kitabs', exact: true })).toBeVisible();
    await context.close();
  });
});
