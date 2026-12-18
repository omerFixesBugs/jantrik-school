import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Phase 2 item 2a: the question bank (docs/exams.md → The question bank). Nasrin (Shapla) teaches
// Bangla and Maths in ৬ষ্ঠ ক; on a 390 px phone she adds a chapter to Maths, an MCQ and an NCTB
// creative question in it, and finds each again by the list's filters. She signs in once, by
// password. A retry of the file adds its own chapter and questions (their names carry the try).

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

/** Nothing clipped or overlapping, and every control at least 44 px on the phone. */
async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

test('a teacher adds a chapter, an MCQ and an NCTB CQ on a phone and finds them by filter', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  const tryMark = ['', ' (২)', ' (৩)', ' (৪)'][testInfo.retry] ?? ' (৫)';
  const chapterName = `স্বাভাবিক সংখ্যা${tryMark}`;
  const mcqStem = `কোনটি মৌলিক সংখ্যা?${tryMark}`;
  const cqStem = `রহিমের বাগানের দৈর্ঘ্য ২০ মিটার ও প্রস্থ ১৫ মিটার।${tryMark}`;
  const tag = 'ঢা. বো. ২০২৩';

  const context = await browser.newContext({
    ...PHONE,
    baseURL,
    locale: 'bn-BD',
    timezoneId: 'Asia/Dhaka',
  });
  const page = await context.newPage();
  await passwordLogin(page, DEMO.shaplaTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);

  // Her classes and subjects only: ৬ষ্ঠ শ্রেণি, Bangla and Maths.
  await page.goto('/exams/questions');
  await expect(page.getByTestId('exams-tab-questions')).toHaveAttribute('aria-current', 'page');
  const classSelect = page.locator('#question-bank-class');
  await expect(classSelect.locator('option')).toHaveCount(1);
  await expect(classSelect.locator('option')).toHaveText('ষষ্ঠ শ্রেণি');
  const subjectSelect = page.locator('#question-bank-subject');
  await expect(subjectSelect.locator('option')).toHaveCount(2);
  const maths = await subjectSelect.locator('option', { hasText: 'গণিত' }).getAttribute('value');
  await subjectSelect.selectOption(maths!);
  await expect(page).toHaveURL(new RegExp(`subject=${maths}`));
  await expect(
    page.getByTestId('question-items').or(page.getByTestId('question-list-empty')),
  ).toBeVisible();
  await expectClean(page, 'the question bank, 390');

  // A chapter, added in the chapters dialog.
  await page.getByTestId('chapters-edit').click();
  const chaptersDialog = page.getByTestId('chapters-dialog');
  await chaptersDialog.getByTestId('chapter-add').click();
  await chaptersDialog.getByTestId('chapter-name').last().fill(chapterName);
  await chaptersDialog.getByTestId('chapters-save').click();
  await expect(chaptersDialog).toBeHidden();
  const chapter = page.getByTestId('question-chapter').filter({ hasText: chapterName });
  await expect(chapter).toContainText('০');
  await chapter.click();
  await expect(chapter).toHaveAttribute('aria-pressed', 'true');

  // An MCQ in that chapter (the one the list shows), its preview as printed.
  await page.getByTestId('question-add').click();
  const editor = page.getByTestId('question-editor');
  await expect(editor.locator('#question-chapter')).toHaveValue(/.+/);
  // Arabic text is written right to left; back to Bangla.
  await editor.getByTestId('question-language').getByRole('radio', { name: 'العربية' }).click();
  await expect(editor.locator('#question-stem')).toHaveAttribute('dir', 'rtl');
  await editor.getByTestId('question-language').getByRole('radio', { name: 'বাংলা' }).click();
  await expect(editor.locator('#question-stem')).toHaveAttribute('dir', 'ltr');
  await editor.locator('#question-stem').fill(mcqStem);
  const options = editor.getByTestId('question-option');
  for (const [i, text] of ['৪', '৬', '৭', '৯'].entries()) await options.nth(i).fill(text);
  // Saving with no right option chosen is held back, and says why.
  await editor.getByTestId('question-save').click();
  await expect(editor.getByText('সঠিক উত্তরটি বেছে নিন')).toBeVisible();
  await editor.getByTestId('question-answer').nth(2).check();
  await editor.locator('#question-tags').fill(tag);
  const preview = editor.getByTestId('question-preview');
  await expect(preview).toContainText(mcqStem);
  await expect(preview.locator('[data-answer]')).toHaveText('গ');
  await expect(preview.getByTestId('question-preview-answer')).toContainText('উত্তর: গ');
  await expectClean(page, 'the MCQ editor, 390');
  await editor.getByTestId('question-save').click();
  await expect(editor).toBeHidden();

  // An NCTB creative question: four parts of 1, 2, 3 and 4 marks, 10 in all.
  await page.getByTestId('question-add').click();
  await editor.getByTestId('question-kind').getByRole('radio', { name: 'সৃজনশীল (CQ)' }).click();
  await editor.locator('#question-stem').fill(cqStem);
  const parts = editor.getByTestId('question-part-text');
  await expect(parts).toHaveCount(4);
  const texts = [
    'আয়তক্ষেত্র কাকে বলে?',
    'বাগানের পরিসীমা কীভাবে বের করা হয়, বুঝিয়ে লেখ।',
    'বাগানের ক্ষেত্রফল নির্ণয় কর।',
    'বাগানের চারপাশে ২ মিটার চওড়া রাস্তা থাকলে রাস্তার ক্ষেত্রফল নির্ণয় কর।',
  ];
  for (const [i, text] of texts.entries()) await parts.nth(i).fill(text);
  await editor.getByTestId('question-difficulty').getByRole('radio', { name: 'কঠিন' }).click();
  await expect(preview).toContainText('১০');
  await expect(preview).toContainText(texts[3]!);
  await expectClean(page, 'the CQ editor, 390');
  await editor.getByTestId('question-save').click();
  await expect(editor).toBeHidden();

  // Both are in the chapter now; each found again by the filters.
  await expect(chapter).toContainText('২');
  const items = page.getByTestId('question');
  const stems = page.getByTestId('question-stem');
  await expect(stems).toHaveText([cqStem, mcqStem]);

  const kind = page.getByTestId('question-filter-kind');
  await kind.getByRole('radio', { name: 'বহুনির্বাচনি (MCQ)' }).click();
  await expect(stems).toHaveText([mcqStem]);
  await kind.getByRole('radio', { name: 'সৃজনশীল (CQ)' }).click();
  await expect(stems).toHaveText([cqStem]);
  await expect(items.first()).toContainText('নম্বর ১০');
  await kind.getByRole('radio', { name: 'সব' }).click();

  await page.getByTestId('question-filter-difficulty').selectOption('HARD');
  await expect(stems).toHaveText([cqStem]);
  await page.getByTestId('question-filter-difficulty').selectOption('');

  await page.getByTestId('question-search').fill('মৌলিক');
  await expect(stems).toHaveText([mcqStem]);
  // Clearing the filters shows every chapter again; back to hers.
  await page.getByTestId('question-filter-clear').click();
  await expect(page.getByTestId('question-search')).toHaveValue('');
  await chapter.click();
  await expect(stems).toHaveText([cqStem, mcqStem]);

  // A tag in the list filters by it.
  await items
    .filter({ hasText: mcqStem })
    .getByRole('button', { name: new RegExp(tag) })
    .click();
  await expect(page.getByTestId('question-filter-tag')).toHaveValue(tag);
  await expect(stems).toHaveText([mcqStem]);
  await expectClean(page, 'the list filtered by a tag, 390');

  await context.close();
});
