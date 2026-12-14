import { addDays, formatDate } from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { E2E_TODAY } from '../playwright.config';
import { DEMO, TINY_PNG, otpLoginWithBanglaDigits, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Build program item 10b: the class diary (docs/diary.md) in the demo Aliya madrasa
// (aliya-madrasa, docs/demo-accounts.md; DIARY on, no entries seeded). দশম শ্রেণি ক's class
// teacher posts homework from a 390 px phone, the save made while offline: kept on the phone,
// sent once the network is back. Then Fatema's guardian (roll 1) sees it on the dashboard and on
// her diary page. Each person signs in once (the teacher by password, the guardian by OTP), with
// phones no other spec uses. Diary item 11 on the same path: the teacher adds a photo and checks
// the homework (everyone did it); the guardian's card counts it as new until the diary is opened,
// and the diary shows the photo and "দেখা হয়েছে: করেছে".

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

/** The homework's text. A retry of the file posts it again with a word more, so it is a change. */
const HOMEWORK = 'বাংলা বই পৃষ্ঠা ৪৫ থেকে ৪৮ পড়ে আসবে, সঙ্গে জ্যামিতি বক্স।';
const homework = (retry: number) => (retry === 0 ? HOMEWORK : `${HOMEWORK} আবার।`);
/** Due the next working day: 21 Oct 2026 is a Wednesday, Friday the only weekly off day. */
const DUE = addDays(E2E_TODAY, 1);

/** Nothing clipped or overlapping; on the diary's own pages also every control at least 44 px. */
async function expectClean(page: Page, where: string, targets = true) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  if (!targets) return;
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

test.describe.serial('the class diary: a teacher on a phone, then a guardian', () => {
  test.describe.configure({ timeout: 120_000 });

  test('the class teacher posts homework at 390 px, the save made offline', async ({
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
    await passwordLogin(page, DEMO.aliyaTeacher);
    await expect(page).toHaveURL(/\/dashboard$/);

    // One section to write for: its card, nothing posted today yet.
    await page.goto('/diary');
    const card = page.getByTestId('diary-section');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('দশম শ্রেণি, ক');
    await expectClean(page, 'the section list, 390');

    // The day: today, the general note and every subject of the section (the class teacher).
    await card.getByRole('link', { name: 'লিখুন' }).click();
    await expect(page.getByTestId('diary-day')).toBeVisible();
    await expect(page.getByTestId('diary-day-date')).toContainText('আজ');
    const general = page.locator('[data-testid="diary-pair"][data-subject="general"]');
    await general.locator('button[aria-expanded]').click();
    const status = general.getByTestId('diary-status');

    // Typed: kept on this phone at once, not sent until Save.
    await general.getByTestId('diary-body').fill(homework(test.info().retry));
    await expect(status).toHaveAttribute('data-status', 'draft');
    await expect(page.getByTestId('diary-unsent')).toBeVisible();
    // Nothing to send now: a draft goes only on its Save.
    await expect(page.getByTestId('diary-send-now')).toHaveCount(0);
    await general.getByRole('button', { name: /^পরের কর্মদিবস/ }).click();
    await expect(general.getByRole('button', { name: /^পরের কর্মদিবস/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expectClean(page, 'the day with the general note open, 390');

    // Saved with the network gone: kept, then sent by itself once it is back.
    await context.setOffline(true);
    await general.getByTestId('diary-save').click();
    await expect(status).toHaveAttribute('data-status', 'retrying');
    await expect(page.getByTestId('diary-unsent')).toBeVisible();
    await expect(page.getByTestId('diary-send-now')).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByTestId('diary-unsent')).toHaveCount(0, { timeout: 30_000 });
    await expect(status).toHaveAttribute('data-status', 'idle');
    await expect(status).toContainText('সংরক্ষিত');

    // On the server: a reload shows it posted, with its due day.
    await page.reload();
    const again = page.locator('[data-testid="diary-pair"][data-subject="general"]');
    await expect(again.locator('button[aria-expanded]')).toContainText('বাড়ির কাজ');
    await again.locator('button[aria-expanded]').click();
    await expect(again.getByTestId('diary-body')).toHaveValue(homework(test.info().retry));
    await expect(again.getByRole('button', { name: /^পরের কর্মদিবস/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Item 11 (DI-1): a photo on the posted entry (a retry adds another to the first try's).
    await again.getByTestId('diary-photo-choose-input').setInputFiles({
      name: 'homework.png',
      mimeType: 'image/png',
      buffer: TINY_PNG,
    });
    await expect(again.getByTestId('diary-photo')).toHaveCount(test.info().retry + 1, {
      timeout: 30_000,
    });
    await expect(again.getByTestId('diary-photo-waiting')).toHaveCount(0);

    // Item 11 (DI-2): the homework checked, everyone did it.
    await again.getByTestId('diary-check-link').getByRole('link').click();
    await expect(page).toHaveURL(/\/diary\/check\//);
    await page.getByRole('button', { name: 'সবাই করেছে' }).click();
    await page.getByTestId('diary-check-save').click();
    await expect(page.getByTestId('diary-check-state')).toContainText('দেখেছেন', {
      timeout: 30_000,
    });
    await expectClean(page, 'the homework check, 390');
    await context.close();
  });

  test("a guardian sees it on the dashboard and on the child's diary, read only, at 390 px", async ({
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
    await otpLoginWithBanglaDigits(page, DEMO.aliyaGuardian);
    await expect(page).toHaveURL(/\/dashboard$/);
    const line = page.getByTestId('child-diary-line');
    await expect(line).toContainText('বাড়ির কাজ ১টি');
    // Item 11 (DI-3c): new until the guardian opens the diary (a retry finds it read already).
    const firstTry = test.info().retry === 0;
    if (firstTry) await expect(line.getByTestId('child-diary-unread')).toContainText('নতুন ১টি');
    // The whole dashboard (other modules' parts too): text only; the diary page checks targets.
    await expectClean(page, 'the guardian dashboard, 390', false);

    await line.getByRole('link', { name: 'ডায়েরি দেখুন' }).click();
    await expect(page).toHaveURL(/\/children\/[^/]+\/diary$/);
    const due = page.getByTestId('child-diary-due');
    await expect(due).toContainText(HOMEWORK);
    await expect(due).toContainText(`জমা ${formatDate(DUE, 'bn', 'full')}`);
    const today = page.getByTestId('child-diary-day').first();
    await expect(today).toContainText('আজ');
    const entry = today.getByTestId('child-diary-entry');
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText('সাধারণ নোট');
    await expect(entry).toContainText(HOMEWORK);
    // Item 11: its photo, and the teacher's check.
    await expect(entry.getByTestId('diary-photo').first()).toBeVisible();
    await expect(entry.getByTestId('child-diary-check')).toContainText('করেছে');
    // Read only: nothing to type in, nothing to withdraw.
    const diary = page.getByTestId('child-diary');
    await expect(diary.getByRole('textbox')).toHaveCount(0);
    await expect(diary.getByRole('button', { name: 'তুলে নিন' })).toHaveCount(0);
    await expectClean(page, "the child's diary, 390");

    // Opened: back on the dashboard the entry is no longer new.
    await page.goto('/dashboard');
    await expect(page.getByTestId('child-diary-line')).toContainText('বাড়ির কাজ ১টি');
    await expect(page.getByTestId('child-diary-unread')).toHaveCount(0);
    await context.close();
  });
});
