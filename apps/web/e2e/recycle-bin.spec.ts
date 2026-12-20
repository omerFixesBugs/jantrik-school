import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Phase 2 item 7a (the recycle bin, docs/recycle-bin.md): the Shapla owner, on a 390 px phone,
// adds a Maths question, deletes it (the dialog says it stays in the bin for 30 days), finds it in
// the recycle bin with who deleted it and its last day, previews it, restores it and follows the
// link back to it in the bank. One sign-in, by password. A retry adds its own question.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

/** Nothing clipped or overlapping, and every control at least 44 px on the phone. */
async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

test('a question deleted on a phone is found in the recycle bin, previewed and restored', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(150_000);
  const tryMark = ['', ' (২)', ' (৩)', ' (৪)'][testInfo.retry] ?? ' (৫)';
  const stem = `কোন সংখ্যাটি জোড়?${tryMark}`;

  const context = await browser.newContext({
    ...PHONE,
    baseURL,
    locale: 'bn-BD',
    timezoneId: 'Asia/Dhaka',
  });
  const page = await context.newPage();
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // A Maths question of class 6.
  await page.goto('/exams/questions');
  const classSelect = page.locator('#question-bank-class');
  const subjectSelect = page.locator('#question-bank-subject');
  // Each subject with its question count ("গণিত (৪০)"); class 6 has one Maths. The subject list
  // follows the class just chosen a moment later, so the pick is retried until both hold.
  let maths = '';
  await expect(async () => {
    await classSelect.selectOption({ label: 'ষষ্ঠ শ্রেণি' }, { timeout: 2_000 });
    maths = (await subjectSelect
      .locator('option', { hasText: 'গণিত' })
      .first()
      .getAttribute('value', { timeout: 2_000 }))!;
    await subjectSelect.selectOption(maths, { timeout: 2_000 });
    await expect(page).toHaveURL(new RegExp(`subject=${maths}`), { timeout: 2_000 });
    await expect(classSelect.locator('option:checked')).toHaveText('ষষ্ঠ শ্রেণি', {
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId('question-add').click();
  const editor = page.getByTestId('question-editor');
  await editor.locator('#question-stem').fill(stem);
  const options = editor.getByTestId('question-option');
  for (const [i, text] of ['৩', '৫', '৮', '৯'].entries()) await options.nth(i).fill(text);
  await editor.getByTestId('question-answer').nth(2).check();
  await editor.getByTestId('question-save').click();
  await expect(editor).toBeHidden();

  // Deleted: the dialog says where it goes.
  const question = page.getByTestId('question').filter({ hasText: stem });
  await question.getByTestId('question-delete').click();
  const dialog = page.getByTestId('question-delete-dialog');
  await expect(dialog).toContainText('৩০ দিন রিসাইকেল বিনে থাকবে');
  await dialog.getByTestId('question-delete-confirm').click();
  await expect(dialog).toBeHidden();
  await expect(question).toHaveCount(0);

  // In the recycle bin (the sidebar's admin group), newest first.
  await page.goto('/recycle-bin');
  const item = page.getByTestId('bin-item').filter({ hasText: stem }).first();
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('data-kind', 'QUESTION');
  await expect(item.getByTestId('bin-label')).toHaveText(stem);
  await expect(item).toContainText('গণিত');
  await expect(item).toContainText('পর্যন্ত ফিরিয়ে আনা যাবে');
  await expectClean(page, 'the recycle bin, 390');

  // The filter: papers only hides it; questions shows it again.
  const filter = page.getByTestId('bin-filter');
  await filter.getByRole('radio', { name: 'প্রশ্নপত্র' }).click();
  await expect(page.getByTestId('bin-item').filter({ hasText: stem })).toHaveCount(0);
  await filter.getByRole('radio', { name: 'প্রশ্ন', exact: true }).click();
  await expect(item).toBeVisible();

  // The preview: the question as it was, in words.
  await item.getByTestId('bin-view').click();
  const preview = page.getByTestId('bin-preview');
  await expect(preview).toContainText(stem);
  await expect(preview).toContainText('৮');
  await expectClean(page, 'the preview, 390');

  // Restored from the preview: a link back to it in the bank.
  await preview.getByTestId('bin-preview-restore').click();
  await expect(preview).toBeHidden();
  const restored = page.locator(`[data-testid="bin-item"][data-restored="true"]`, {
    hasText: stem,
  });
  await expect(restored.first()).toBeVisible();
  await expect(restored.first().getByTestId('bin-restore')).toHaveCount(0);
  const outcome = page.getByTestId('bin-outcome');
  await expect(outcome).toContainText('আগের মতো ফিরে এসেছে');
  await outcome.getByTestId('bin-open').click();
  await expect(page).toHaveURL(new RegExp(`/exams/questions\\?subject=${maths}`));
  await expect(page.getByTestId('question').filter({ hasText: stem })).toHaveCount(1);

  await context.close();
});

// The owner's decision of 20 Dec 2026: a teacher restores what they deleted themselves. Nasrin
// (Maths in ৬ষ্ঠ ক) deletes her own question on a 390 px phone; the dialog says she can restore
// it; her recycle bin is "Items you deleted", with only her kinds to filter by; she restores it.
test('a teacher finds the question she deleted in "Items you deleted" and restores it', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(150_000);
  const tryMark = ['', ' (২)', ' (৩)', ' (৪)'][testInfo.retry] ?? ' (৫)';
  const stem = `কোন সংখ্যাটি বিজোড়?${tryMark}`;

  const context = await browser.newContext({
    ...PHONE,
    baseURL,
    locale: 'bn-BD',
    timezoneId: 'Asia/Dhaka',
  });
  const page = await context.newPage();
  await passwordLogin(page, DEMO.shaplaTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goto('/exams/questions');
  const subjectSelect = page.locator('#question-bank-subject');
  const maths = await subjectSelect.locator('option', { hasText: 'গণিত' }).getAttribute('value');
  await subjectSelect.selectOption(maths!);
  await expect(page).toHaveURL(new RegExp(`subject=${maths}`));
  await page.getByTestId('question-add').click();
  const editor = page.getByTestId('question-editor');
  await editor.locator('#question-stem').fill(stem);
  const options = editor.getByTestId('question-option');
  for (const [i, text] of ['২', '৪', '৭', '৮'].entries()) await options.nth(i).fill(text);
  await editor.getByTestId('question-answer').nth(2).check();
  await editor.getByTestId('question-save').click();
  await expect(editor).toBeHidden();

  // Deleted: she, or an owner or admin, can restore it.
  const question = page.getByTestId('question').filter({ hasText: stem });
  await question.getByTestId('question-delete').click();
  const dialog = page.getByTestId('question-delete-dialog');
  await expect(dialog).toContainText('৩০ দিন রিসাইকেল বিনে থাকবে; আপনি');
  await dialog.getByTestId('question-delete-confirm').click();
  await expect(dialog).toBeHidden();
  await expect(question).toHaveCount(0);

  // Her recycle bin: titled for her, her kinds only, her question with its restore button.
  await page.goto('/recycle-bin');
  await expect(page.getByRole('heading', { name: 'আপনার মুছে ফেলা জিনিস' })).toBeVisible();
  await expect(page.getByText('আপনার মুছে ফেলা প্রশ্ন ও খসড়া প্রশ্নপত্র')).toBeVisible();
  await expect(page.getByTestId('bin-filter').getByRole('radio')).toHaveText([
    'সব',
    'প্রশ্ন',
    'প্রশ্নপত্র',
  ]);
  const item = page.getByTestId('bin-item').filter({ hasText: stem }).first();
  await expect(item).toHaveAttribute('data-kind', 'QUESTION');
  await expectClean(page, "a teacher's recycle bin, 390");

  await item.getByTestId('bin-restore').click();
  const outcome = item.getByTestId('bin-outcome');
  await expect(outcome).toContainText('আগের মতো ফিরে এসেছে');
  await outcome.getByTestId('bin-open').click();
  await expect(page).toHaveURL(new RegExp(`/exams/questions\\?subject=${maths}`));
  await expect(page.getByTestId('question').filter({ hasText: stem })).toHaveCount(1);

  await context.close();
});
