import { expect, test, type Page } from '@playwright/test';
import { DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Exam tools part 3a: OMR sheets (docs/exams.md → OMR sheets). Nasrin (Shapla) on a 390 px phone
// opens the annual exam's class 6 Bangla from the papers tab, types set ক's key (30 questions),
// types the second student's answers (2 wrong of 30: marks 28), confirms (two answers are lost on
// the way back: an edited save is written, the same save sent again says it was saved before),
// and finds 28 in the MCQ part of her marks sheet. The print at 100 questions is one A4 page per sheet. Then she changes
// the key's first answer: the keys tab says one mark was worked out with the earlier key, the
// results row says so too, and the re-score makes it 29. She signs in once.
// The seed leaves 6 ক Bangla empty for exams.spec, which fills only the cells still empty and
// marks the last student absent, so the second student's MCQ mark set here is left alone.
// Retry-safe: a retry types the first key again (one mark to re-score, which the typed answers
// then write over: 28), and changes it again (29).

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
/** Set ক's key: ক খ গ ঘ over and over, 30 questions. */
const KEY = 'কখগঘ'.repeat(8).slice(0, 30);
/** The student's answers: questions 1 and 2 wrong. */
const ANSWERS = `খক${KEY.slice(2)}`;
/** A slip while typing them: question 3 wrong too. */
const SLIP = `খকক${KEY.slice(3)}`;
/** The key changed later: question 1's answer is খ (the student's). */
const CHANGED_KEY = `খ${KEY.slice(1)}`;

/** Nothing clipped or overlapping, every control at least 44 px. */
async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

test('a teacher types a key and one student’s answers; the mark reaches the marks sheet', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    ...PHONE,
    baseURL,
    locale: 'bn-BD',
    timezoneId: 'Asia/Dhaka',
  });
  const page = await context.newPage();
  await passwordLogin(page, DEMO.shaplaTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);

  // ── The papers tab: the annual exam's Bangla, its OMR sheets ──
  await page.goto('/exams/papers');
  const exam = page.locator('#papers-exam');
  const annual = await exam
    .locator('option', { hasText: 'বার্ষিক পরীক্ষা ২০২৬' })
    .first()
    .getAttribute('value');
  await exam.selectOption(annual!);
  const bangla = page.getByTestId('papers-subject').filter({ hasText: 'বাংলা' }).first();
  await bangla.getByTestId('papers-omr').click();
  await expect(page).toHaveURL(/\/exams\/[^/]+\/omr\?subject=/);
  const subject = new URL(page.url()).searchParams.get('subject')!;
  await expect(page.getByTestId('omr-title')).toHaveText('ওএমআর শিট');
  await expect(page.getByTestId('exams-tab-papers')).toHaveAttribute('aria-current', 'page');

  // ── Set ক's key, typed as one line; the pad shows each answer ──
  await page.getByTestId('omr-key-edit-A').click();
  const editor = page.getByTestId('omr-key-editor-A');
  await expect(editor.getByTestId('omr-key-count')).toHaveValue('30');
  await editor.getByTestId('omr-key-pad-A-line').fill(KEY);
  await expect(editor.getByTestId('omr-key-pad-A-q').nth(2)).toContainText('গ');
  await expectClean(page, 'the key editor, 390');
  await editor.getByTestId('omr-key-save').click();
  await expect(page.getByTestId('omr-key-editor-A')).toHaveCount(0);
  await expect(page.getByTestId('omr-key-A')).toContainText('৩০টি প্রশ্ন · টাইপ করা');

  // ── Results: the second student's answers, scored as they are typed ──
  await page.getByTestId('omr-tabs').getByRole('radio', { name: 'ফলাফল' }).click();
  const student = page.getByTestId('omr-student').nth(1);
  await student.getByTestId('omr-student-enter').click();
  const answers = student.getByTestId('omr-answers');
  await answers.getByTestId('omr-answers-pad-line').fill(ANSWERS);
  await expect(answers.getByTestId('omr-answers-score')).toContainText('নম্বর ২৮');
  await expect(answers.getByTestId('omr-answers-score')).toContainText('২৮টি সঠিক, ২টি ভুল');
  await expectClean(page, 'a student’s answers, 390');
  // Two saves are written but their answers are lost on the way back (a 500). The first has a
  // slip (27); the corrected answers are a new submission, so they are written (28), not taken
  // for the first save; the same save sent again says it was saved before, writing nothing.
  const confirm = /\/omr\/results\/confirm$/;
  let lost = 0;
  await page.route(confirm, async (route) => {
    if (route.request().method() !== 'POST' || lost >= 2) return route.fallback();
    lost++;
    const saved = await route.fetch();
    expect(saved.ok()).toBe(true);
    await route.fulfill({
      response: saved,
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ statusCode: 500, message: 'Internal server error' }),
    });
  });
  const save = answers.getByTestId('omr-answers-save');
  await answers.getByTestId('omr-answers-pad-line').fill(SLIP);
  await expect(answers.getByTestId('omr-answers-score')).toContainText('নম্বর ২৭');
  await save.click();
  await expect.poll(() => lost).toBe(1);
  await expect(student.getByTestId('omr-student-mark')).toContainText('বহুনির্বাচনি নম্বর ২৭');
  await answers.getByTestId('omr-answers-pad-line').fill(ANSWERS);
  await expect(answers.getByTestId('omr-answers-score')).toContainText('নম্বর ২৮');
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => lost).toBe(2);
  await expect(student.getByTestId('omr-student-mark')).toContainText('বহুনির্বাচনি নম্বর ২৮');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('আগেই সংরক্ষিত').first()).toBeVisible();
  await page.unroute(confirm);
  await expect(student.getByTestId('omr-answers')).toHaveCount(0);
  await expect(student.getByTestId('omr-student-mark')).toContainText('বহুনির্বাচনি নম্বর ২৮');

  // ── The marks sheet: 28 in the MCQ part of the same student ──
  await page.goto('/exams');
  await page.locator(`a[data-testid="my-sheet"][href*="subject=${subject}"]`).first().click();
  const rows = page.getByTestId('sheet-row');
  await expect(rows.first()).toBeVisible();
  const parts = page.getByTestId('sheet-parts');
  if (await parts.isVisible()) await parts.getByRole('radio', { name: /বহুনির্বাচনি/ }).click();
  await expect(rows.nth(1).getByTestId('mark-input-MCQ')).toHaveValue('২৮');

  // ── The print: 100 questions still fit one A4 page per sheet ──
  const url = new URL(page.url());
  const examId = url.pathname.split('/')[2]!;
  const section = url.searchParams.get('section')!;
  await page.goto(
    `/exams/${examId}/omr/print?subject=${subject}&section=${section}&part=MCQ&count=100&blank=1`,
  );
  const sheets = page.locator('[data-testid="omr-sheet"], [data-testid="omr-sheet-blank"]');
  await expect(page.getByTestId('omr-sheet').first()).toBeVisible();
  const count = await sheets.count();
  expect(count).toBeGreaterThan(1);
  await expect(page.getByTestId('omr-sheet-blank')).toHaveCount(1);
  await expect(page.getByTestId('omr-sheet-qr').first()).toBeVisible();
  await expect(page.getByTestId('omr-sheet-code').first()).toHaveText(/^[A-Z0-9-]+$/);
  const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString(
    'latin1',
  );
  expect(pdf.match(/\/Type\s*\/Page[^s]/g)?.length).toBe(count);
  expect(pdf).toMatch(/\/MediaBox\s*\[\s*0\s+0\s+(594|595)(\.\d+)?\s+(841|842)(\.\d+)?\s*\]/);

  // ── The key changes after the confirm: said, flagged, re-scored ──
  await page.goto(`/exams/${examId}/omr?${new URLSearchParams({ subject, tab: 'keys' })}`);
  await page.getByTestId('omr-key-edit-A').click();
  await page.getByTestId('omr-key-editor-A').getByTestId('omr-key-pad-A-line').fill(CHANGED_KEY);
  await page.getByTestId('omr-key-save').click();
  await expect(page.getByTestId('omr-key-editor-A')).toHaveCount(0);
  const banner = page.getByTestId('omr-rescore-A');
  await expect(banner).toContainText('১টি');
  await expectClean(page, 'the keys with a re-score, 390');
  await page.getByTestId('omr-tabs').getByRole('radio', { name: 'ফলাফল' }).click();
  await expect(
    page.getByTestId('omr-student').nth(1).getByTestId('omr-student-state'),
  ).toContainText('২৯');
  await page.getByTestId('omr-rescore-A').getByTestId('omr-rescore').click();
  await expect(page.getByTestId('omr-rescore-A')).toHaveCount(0);
  await expect(
    page.getByTestId('omr-student').nth(1).getByTestId('omr-student-mark'),
  ).toContainText('বহুনির্বাচনি নম্বর ২৯');
  await expect(page.getByTestId('omr-student').nth(1).getByTestId('omr-student-state')).toHaveCount(
    0,
  );
  await context.close();
});
