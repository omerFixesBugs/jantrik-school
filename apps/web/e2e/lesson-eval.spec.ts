import { expect, test, type Page } from '@playwright/test';
import { DEMO, otpLoginWithBanglaDigits, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Build program item 2: daily lesson evaluation in the demo madrasa (nur-madrasa,
// docs/demo-accounts.md). The Urdu kitab's teacher of মীযান ক marks today on a 390 px phone (the
// seed leaves today empty) and opens the month's print (legend and signature lines); then the
// guardian of roll 1 sees it. Each person signs in once, with phones no other spec uses.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const STUDENT = 'আব্দুল্লাহ আল মামুন';
const BOOK = 'উর্দু কী পহেলী';

/** Nothing clipped or overlapping; on the lesson screens also every control at least 44 px. */
async function expectClean(page: Page, where: string, targets = true) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  if (!targets) return;
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

const row = (page: Page, name: string) =>
  page.getByTestId('lesson-day-row').filter({ hasText: name });

test.describe.serial('daily lesson evaluation: a teacher on a phone, the print, a guardian', () => {
  test.describe.configure({ timeout: 120_000 });

  test('the Urdu teacher marks today at 390 px, and the print has the legend and signatures', async ({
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
    await passwordLogin(page, DEMO.lessonEvalTeacher);
    await expect(page).toHaveURL(/\/dashboard$/);

    // One section and one kitab (Urdu, a subject teacher's): both taken by themselves; Urdu has
    // two books, so the sheet waits for one.
    await page.goto('/lesson-eval');
    await expect(page.getByTestId('lesson-picker')).toBeVisible();
    await expect(page.locator('#lesson-section')).toContainText('মীযান, ক');
    await expect(page.locator('#lesson-subject')).toContainText('উর্দু');
    await page.locator('#lesson-book').selectOption({ label: BOOK });

    // A phone opens today's day: a row per student by roll, four marks of 44 px each.
    await expect(page.getByTestId('lesson-day')).toBeVisible();
    await expect(page.getByTestId('lesson-day-date')).toContainText('আজ');
    await expect(page.getByTestId('lesson-day-row')).toHaveCount(8);
    const good = row(page, STUDENT).getByTestId('lesson-day-GOOD');
    await expect(good).toHaveAttribute('aria-pressed', 'false');
    await good.click();
    await expect(good).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('lesson-unsent')).toHaveCount(0, { timeout: 30_000 });
    await expectClean(page, 'the day, 390');

    // Saved on the server: a reload shows it.
    await page.reload();
    await expect(row(page, STUDENT).getByTestId('lesson-day-GOOD')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // The month's print: the institute, the month, the legend with the institute's words, the
    // short marks, and the signature lines for the class teacher and the head.
    await page.getByTestId('lesson-print-link').click();
    await expect(page).toHaveURL(/\/lesson-eval\/print\?/);
    const paper = page.getByTestId('lesson-print');
    await expect(paper).toContainText('দৈনিক পাঠ মূল্যায়ন');
    await expect(paper).toContainText(BOOK);
    await expect(page.getByTestId('lesson-print-hijri')).toContainText('হিজরি');
    const legend = paper.getByTestId('lesson-legend');
    for (const word of ['ভালো', 'মোটামুটি', 'দুর্বল', 'অনুপস্থিত']) {
      await expect(legend).toContainText(word);
    }
    await expect(paper.getByTestId('lesson-print-row').first()).toContainText(STUDENT);
    await expect(paper.getByTestId('lesson-print-row').first()).toContainText('ভা');
    const signatures = paper.getByTestId('lesson-print-signature');
    await expect(signatures).toHaveCount(2);
    await expect(signatures.first()).toContainText('শ্রেণি শিক্ষক');
    await expect(signatures.first()).toContainText('হাফেজ ইউসুফ আলী');
    await context.close();
  });

  test("the guardian sees this month's marks on the child's card and the details, at 390 px", async ({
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
    await otpLoginWithBanglaDigits(page, DEMO.lessonEvalGuardian);
    await expect(page).toHaveURL(/\/dashboard$/);
    const line = page.getByTestId('child-lesson-line');
    await expect(line).toBeVisible();
    await expect(page.getByTestId('child-lesson-month')).toContainText('ভালো');

    await line.getByRole('link', { name: 'বিস্তারিত দেখুন' }).click();
    await expect(page).toHaveURL(/\/children\/[^/]+\/lesson-eval$/);
    const urdu = page.getByTestId('child-lesson-subject').filter({ hasText: BOOK });
    await expect(urdu).toBeVisible();
    await expect(urdu).toContainText('ভালো');
    await expect(page.getByTestId('child-lesson-year-totals')).toBeVisible();
    // Read only: nothing to mark here.
    await expect(page.getByTestId('lesson-day-GOOD')).toHaveCount(0);
    await expectClean(page, "the child's lessons, 390");
    await context.close();
  });
});
