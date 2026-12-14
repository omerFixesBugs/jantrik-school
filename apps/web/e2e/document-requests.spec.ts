import { expect, test, type Page } from '@playwright/test';
import { DEMO, otpLoginWithBanglaDigits, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Workload item 2, DR-A (docs/documents.md → Requests from guardians): Sumaiya's guardian (Shapla,
// 6 ক roll 3; exams.spec signs in as them twice, this once) asks for a TC from a 390 px phone;
// the owner sees it in Documents → Guardians' requests and approves it.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  expect(await findLayoutProblems(page), where).toEqual([]);
}

test.describe.serial('TC and testimonial requests: a guardian asks, the office approves', () => {
  test('bn at 390 px: the guardian asks for a TC from the child card', async ({ browser }) => {
    const context = await browser.newContext({ ...PHONE, locale: 'bn-BD' });
    const page = await context.newPage();
    await otpLoginWithBanglaDigits(page, DEMO.sumaiyaGuardian);
    const line = page.getByTestId('child-documents-line').first();
    await expect(line).toBeVisible();
    await line.getByRole('link').click();
    await expect(page).toHaveURL(/\/children\/[^/]+\/documents$/);
    await expect(page.getByText('এখনো কোনো আবেদন নেই।')).toBeVisible();

    await page.getByLabel('কারণ').fill('বাবার বদলি হয়েছে');
    await page.getByLabel('নতুন প্রতিষ্ঠান').fill('চট্টগ্রাম সরকারি স্কুল');
    await page.getByTestId('request-send').click();
    const request = page.getByTestId('child-request').first();
    await expect(request).toContainText('ছাড়পত্র (টিসি)');
    await expect(request).toContainText('আবেদন করা হয়েছে');
    await expect(request).toContainText('চট্টগ্রাম সরকারি স্কুল');
    // One open TC request: the form says so instead of asking again.
    await expect(page.getByText('এই ধরনের একটি আবেদন খোলা আছে।', { exact: false })).toBeVisible();
    await expectClean(page, 'the guardian requests page, 390');
    await context.close();
  });

  test('bn at 1366 px: the owner sees it and approves it', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1366, height: 900 },
      locale: 'bn-BD',
    });
    const page = await context.newPage();
    await passwordLogin(page, DEMO.shaplaOwner);
    // Signed in before moving on: on a slow runner the next goto can beat the session cookie.
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/documents');
    await page.getByTestId('documents-requests-link').click();
    await expect(page).toHaveURL(/\/documents\/requests$/);
    const row = page.getByTestId('office-request').filter({ hasText: 'বাবার বদলি হয়েছে' });
    await expect(row).toContainText('আবেদন করা হয়েছে');
    await expectClean(page, 'the office requests page, 1366');
    await row.getByTestId('request-approve').click();
    await expect(row).toContainText('অনুমোদিত');
    // Issuing goes through the TC wizard for that student.
    await expect(row.getByRole('link', { name: 'কাগজ তৈরি করুন' })).toHaveAttribute(
      'href',
      /\/documents\/tc\/new\?studentId=/,
    );
    await context.close();
  });
});
