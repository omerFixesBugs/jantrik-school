import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Phase 2 item 2b: question papers (docs/exams.md → Question papers). Nasrin (Shapla) builds the
// annual exam's class 6 Maths paper on a 390 px phone from the seeded bank: 30 MCQs and 8 NCTB
// creative questions drawn at random, "answer any 7", saved when it fits. The head (Abdul Karim,
// the owner) locks it at 1366 px and prints set খ, which has its own answer key. Each signs in
// once, by password. A retry names its paper after the try and first unlocks an earlier try's.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1366, height: 900 } };
const TITLE = 'বার্ষিক পরীক্ষা — গণিত';

/** Nothing clipped or overlapping; on the phone every control at least 44 px too. */
async function expectClean(page: Page, where: string, phone = true) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  if (!phone) return;
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

test('a teacher builds a paper, the head locks it, the print shows set খ with its key', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(180_000);
  const marks = ['', ' (২)', ' (৩)', ' (৪)'];
  const title = `${TITLE}${marks[testInfo.retry] ?? ' (৫)'}`;
  const options = { baseURL, locale: 'bn-BD', timezoneId: 'Asia/Dhaka' };

  // ── Nasrin, on a phone: her subjects of the annual exam, a new Maths paper ──
  const teacher = await browser.newContext({ ...PHONE, ...options });
  const page = await teacher.newPage();
  await passwordLogin(page, DEMO.shaplaTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/exams/papers');
  await expect(page.getByTestId('exams-tab-papers')).toHaveAttribute('aria-current', 'page');
  const exam = page.locator('#papers-exam');
  const annual = await exam
    .locator('option', { hasText: 'বার্ষিক পরীক্ষা ২০২৬' })
    .first()
    .getAttribute('value');
  await exam.selectOption(annual!);
  // Her subjects only: Bangla and Maths of ৬ষ্ঠ ক.
  const subjects = page.getByTestId('papers-subject');
  await expect(subjects.filter({ hasText: 'বাংলা' }).first()).toBeVisible();
  const maths = subjects.filter({ hasText: 'গণিত' });
  await expect(maths).toContainText('৭০');
  await expectClean(page, 'the papers tab, 390');
  await maths.getByTestId('papers-new').click();
  const details = page.getByTestId('paper-details-dialog');
  await details.locator('#paper-title').fill(title);
  await expect(details.locator('#paper-mcq-minutes')).toHaveValue('30');
  await details.locator('#paper-cq-minutes').fill('১৫০');
  await details.locator('#paper-answer-count').fill('৭');
  await details.getByTestId('paper-details-save').click();
  await expect(page).toHaveURL(/\/exams\/[^/]+\/papers\/[^/?]+\?subject=/);
  await expect(page.getByTestId('paper-head')).toContainText(title);
  await expect(page.getByTestId('paper-check-problems')).toContainText('এখনো কোনো প্রশ্ন');

  // The bank step: 30 MCQs, then 8 creative questions, at random from every chapter.
  const steps = page.getByTestId('paper-steps');
  await steps.getByRole('radio', { name: 'প্রশ্নব্যাংক' }).click();
  await expect(page.getByTestId('paper-bank-items')).toBeVisible();
  const draw = page.getByTestId('paper-draw');
  await draw.getByTestId('paper-draw-count').fill('৩০');
  await draw.getByTestId('paper-draw-submit').click();
  await expect(steps.getByRole('radio', { name: /^প্রশ্নপত্র/ })).toContainText('৩০');
  await page.getByTestId('paper-bank-kind').getByRole('radio', { name: 'সৃজনশীল' }).click();
  await draw.getByTestId('paper-draw-count').fill('৮');
  await draw.getByTestId('paper-draw-submit').click();
  await expect(steps.getByRole('radio', { name: /^প্রশ্নপত্র/ })).toContainText('৩৮');
  await expectClean(page, 'the bank step, 390');

  // The paper step: it fits (30 of 30, any 7 of 8 for 70); saved, it is ready for the head.
  await steps.getByRole('radio', { name: /^প্রশ্নপত্র/ }).click();
  await expect(page.getByTestId('paper-mcq-items').getByTestId('paper-item')).toHaveCount(30);
  await expect(page.getByTestId('paper-cq-items').getByTestId('paper-item')).toHaveCount(8);
  await expect(page.getByTestId('paper-check-mcq')).toContainText('৩০/৩০');
  await expect(page.getByTestId('paper-check-cq')).toContainText('৭০/৭০');
  await expect(page.getByTestId('paper-check-ready')).toBeVisible();
  await page.getByTestId('paper-save').click();
  await expect(page.getByTestId('paper-ready-teacher')).toBeVisible();
  await expect(page.getByTestId('paper-lock')).toHaveCount(0); // the head locks, not her
  await expectClean(page, 'the paper step, 390');
  const builder = page.url();
  await teacher.close();

  // ── The head, at 1366 px: lock (after unlocking an earlier try's paper), then print set খ ──
  const office = await browser.newContext({ ...DESKTOP, ...options });
  const head = await office.newPage();
  await passwordLogin(head, DEMO.shaplaOwner);
  await expect(head).toHaveURL(/\/dashboard$/);
  for (const earlier of marks.slice(0, testInfo.retry)) {
    await head.goto(`/exams/papers?exam=${annual}`);
    const link = head.getByTestId('papers-paper').filter({ hasText: `${TITLE}${earlier}` });
    if ((await link.count()) === 0) continue;
    await link.first().click();
    const unlock = head.getByTestId('paper-unlock');
    if ((await unlock.count()) === 0) continue;
    await unlock.click();
    await head.getByTestId('paper-unlock-reason').fill('আগের চেষ্টার প্রশ্নপত্র');
    await head.getByTestId('paper-unlock-confirm').click();
    await expect(head.getByTestId('paper-lock')).toBeVisible();
  }
  await head.goto(builder);
  await expect(head.getByTestId('paper-check-ready')).toBeVisible();
  await head.getByTestId('paper-lock').click();
  const lock = head.getByTestId('paper-lock-dialog');
  await expect(lock).toContainText('ক, খ, গ, ঘ');
  await head.getByTestId('paper-lock-confirm').click();
  await expect(head.getByTestId('paper-locked-line')).toContainText('ক, খ, গ, ঘ');
  await expect(head.getByTestId('paper-details')).toHaveCount(0); // a locked paper is not edited
  await expect(head.getByTestId('paper-unlock')).toBeVisible(); // the exam starts on 1 November
  await expectClean(head, 'the locked paper, 1366', false);

  await head.getByTestId('paper-print-link').click();
  await expect(head).toHaveURL(/\/print\?subject=/);
  await expect(head.getByTestId('paper-print-setcode').first()).toHaveText('সেট: ক');
  await head.getByTestId('paper-print-set').getByRole('radio', { name: 'সেট খ' }).click();
  await expect(head).toHaveURL(/set=/);
  await expect(head.getByTestId('paper-print-setcode').first()).toHaveText('সেট: খ');
  await expect(head.getByTestId('paper-print-institute').first()).toContainText('শাপলা');
  await expect(head.getByTestId('paper-print-mcq')).toHaveCount(30);
  await expect(head.getByTestId('paper-print-cq')).toHaveCount(8);
  await expect(head.getByTestId('paper-sheet-cq')).toContainText('যেকোনো ৭টি');
  const key = head.getByTestId('paper-sheet-key');
  await expect(key).toContainText('উত্তরমালা · সেট খ');
  await expect(key.getByTestId('paper-key-row')).toHaveCount(30);
  // The key's first answer is one of ক–ঘ; the key can be left off.
  await expect(key.getByTestId('paper-key-row').first()).toHaveText(/^১\.\s*[কখগঘ]$/);
  await head.getByLabel('উত্তরমালা ছাপুন').click();
  await expect(key).toHaveCount(0);
  await expectClean(head, 'the print, 1366', false);
  await office.close();
});
