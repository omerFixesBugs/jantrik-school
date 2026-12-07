import {
  formatBoardExamYear,
  formatTaka,
  type BoardListResponse,
  type BoardYearResponse,
  type ExamBoardsResponse,
} from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { api, API_URL, apiLogin, DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Build program item 7: board registration in the demo madrasa (docs/plans/board-registration.md).
// The seed gives the madrasa Befaq with six marhalas and no Ilhaq number or exam year. Its owner,
// on a 390 px phone, gives Befaq the madrasa's Ilhaq number, a seventh marhala and the 1448 exam
// year; gives মুতাওয়াসসিতা's list (usually হেদায়াতুন্নাহু's students) its markaz and fees;
// registers the jamaat's two students (Imran, roll 1, and Tanvir, roll 2), writes their Arabic
// names and fathers' names and Imran's board registration number; prints the forms for a serial
// range (Tanvir's alone) and the candidate list with the fee total; then looks at the list and
// its print at 1366 px. One password sign-in. Befaq's years are this spec's alone: a retry first
// undoes what an earlier attempt did, through the API.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const A4_PORTRAIT = /\/MediaBox\s*\[\s*0\s+0\s+(594|595)(\.\d+)?\s+(841|842)(\.\d+)?\s*\]/;
const A4_LANDSCAPE = /\/MediaBox\s*\[\s*0\s+0\s+(841|842)(\.\d+)?\s+(594|595)(\.\d+)?\s*\]/;

/** The seeded board (packages/db/src/seed/demo-boards.ts). */
const BOARD = {
  nameBn: 'বেফাকুল মাদারিসিল আরাবিয়া বাংলাদেশ',
  nameAr: 'وفاق المدارس العربية بنغلاديش',
  nameEn: 'Befaqul Madarisil Arabia Bangladesh',
};
const TAJWID = 'ইলমুত তাজবীদ ওয়াল কিরাআত';
const IMRAN = 'ইমরান হোসাইন';
const TANVIR = 'তানভীর আহমদ';
const IMRAN_AR = 'عمران حسين';
const TANVIR_AR = 'تنوير أحمد';
const TANVIR_FATHER = 'আব্দুল হক';
const TANVIR_FATHER_AR = 'عبد الحق';
const YEAR_TEXT = formatBoardExamYear(1448, 2027, 'bn');
/** ৳৩০০ registration and ৳৯৫০ exam fee: ৳১,২৫০ a candidate, ৳২,৫০০ for two. */
const PER_CANDIDATE = formatTaka(125_000, 'bn');
const TOTAL = formatTaka(250_000, 'bn');

/** Nothing clipped or overlapping; on the phone also every control at least 44 px. */
async function expectClean(page: Page, where: string, targets = true) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  if (!targets) return;
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

/** A DELETE straight to the API (it answers 204 or the removed row). */
async function remove(token: string, path: string) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.ok, `DELETE ${path} → ${res.status}`).toBe(true);
}

/** Befaq as seeded again: an earlier attempt's years, candidates, marhala and number gone. */
async function undoEarlierAttempts() {
  const token = await apiLogin(DEMO.madrasaOwner);
  const { boards } = await api<ExamBoardsResponse>(token, '/exam-boards');
  const befaq = boards.find((b) => b.nameEn === BOARD.nameEn);
  if (!befaq) throw new Error('The demo seed has no Befaq');
  for (const year of befaq.years) {
    const { lists } = await api<BoardYearResponse>(token, `/exam-boards/years/${year.id}`);
    for (const list of lists.filter((l) => l.candidateCount > 0)) {
      const path = `/exam-boards/years/${year.id}/marhalas/${list.marhala.id}`;
      if (list.finalizedAt) await api(token, `${path}/reopen`, { method: 'POST' });
      const { candidates } = await api<BoardListResponse>(token, path);
      for (const c of candidates) await remove(token, `/exam-boards/candidates/${c.id}`);
    }
    await remove(token, `/exam-boards/years/${year.id}`);
  }
  for (const m of befaq.marhalas.filter((x) => x.nameBn === TAJWID)) {
    await remove(token, `/exam-boards/marhalas/${m.id}`);
  }
  if (befaq.ilhaqNo) {
    await api(token, `/exam-boards/${befaq.id}`, { method: 'PATCH', json: { ilhaqNo: null } });
  }
}

test.describe.serial('board registration: Befaq in the demo madrasa', () => {
  test.describe.configure({ timeout: 240_000 });
  test.beforeAll(async () => undoEarlierAttempts());

  test('the owner sets Befaq up, registers a jamaat with Arabic names and prints forms and the list', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...PHONE,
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
    await passwordLogin(page, DEMO.madrasaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);

    // Exams → Board registration (owners and admins).
    await page.goto('/exams');
    await page.getByTestId('exams-tab-boards').click();
    await expect(page).toHaveURL(/\/exams\/boards$/);

    // Befaq as seeded: names in Bangla and Arabic, six marhalas, no Ilhaq number yet.
    const card = page.getByTestId('board-card').filter({ hasText: BOARD.nameBn });
    await expect(card).toHaveCount(1);
    await expect(card.locator('bdi[lang="ar"]').first()).toHaveText(BOARD.nameAr);
    await expect(card.getByTestId('board-ilhaq')).toHaveText('নেই');
    const marhalas = card.getByTestId('marhala-row');
    await expect(marhalas).toHaveCount(6);
    await expect(marhalas.filter({ hasText: 'মুতাওয়াসসিতা' })).toContainText(
      'সাধারণত হেদায়াতুন্নাহু থেকে',
    );

    // The madrasa's Ilhaq number, typed with Bangla digits and kept in ASCII.
    await card.getByRole('button', { name: `${BOARD.nameBn}: আরও কাজ` }).click();
    await page.getByRole('menuitem', { name: 'সম্পাদনা' }).click();
    const boardDialog = page.getByTestId('board-dialog');
    await expect(boardDialog.locator('#board-name-ar')).toHaveValue(BOARD.nameAr);
    await page.getByTestId('board-ilhaq-input').fill('DHK-১২৩৪');
    await expectClean(page, 'the board dialog, 390');
    await boardDialog.getByRole('button', { name: 'সংরক্ষণ করুন' }).click();
    await expect(boardDialog).toBeHidden();
    await expect(card.getByTestId('board-ilhaq')).toHaveText('DHK-1234');

    // A seventh marhala, in Bangla and Arabic, with no usual jamaat.
    await card.getByTestId('marhala-add').click();
    const marhalaDialog = page.getByTestId('marhala-dialog');
    await marhalaDialog.locator('#marhala-name-bn').fill(TAJWID);
    await marhalaDialog.locator('#marhala-name-ar').fill('علم التجويد والقراءات');
    await marhalaDialog.getByRole('button', { name: 'সংরক্ষণ করুন' }).click();
    await expect(marhalaDialog).toBeHidden();
    await expect(marhalas).toHaveCount(7);
    await expect(marhalas.filter({ hasText: TAJWID })).toContainText('علم التجويد والقراءات');

    // The exam year, Hijri beside Gregorian, typed with Bangla digits.
    await card.getByTestId('year-add').click();
    const yearDialog = page.getByTestId('year-dialog');
    await yearDialog.locator('#year-hijri').fill('১৪৪৮');
    await yearDialog.locator('#year-gregorian').fill('২০২৭');
    await expect(page.getByTestId('year-preview')).toHaveText(YEAR_TEXT);
    await yearDialog.getByRole('button', { name: 'সংরক্ষণ করুন' }).click();
    await expect(yearDialog).toBeHidden();
    await expectClean(page, 'the boards screen, 390');

    // The year: one list per marhala; the marhala's list.
    await card.getByTestId('year-link').click();
    await expect(page).toHaveURL(/\/exams\/boards\/years\/[^/]+$/);
    await expect(page.getByTestId('year-title')).toHaveText(YEAR_TEXT);
    await page.getByTestId('year-list-link').filter({ hasText: 'মুতাওয়াসসিতা' }).click();
    await expect(page).toHaveURL(/\/exams\/boards\/years\/[^/]+\/[^/]+$/);
    const listPath = new URL(page.url()).pathname;

    // The markaz and the board's fees (information only: never a student's dues).
    const settings = page.getByTestId('list-settings');
    await settings.getByTestId('markaz-name').fill('জামিয়া রাহমানিয়া আরাবিয়া, মোহাম্মদপুর');
    await settings.locator('#markaz-name-ar').fill('الجامعة الرحمانية العربية');
    await settings.locator('#markaz-code').fill('১০৭');
    await settings.getByTestId('fee-registration').fill('৩০০');
    await settings.getByTestId('fee-exam').fill('৯৫০');
    await settings.getByTestId('list-settings-save').click();
    await expect(page.getByTestId('list-total')).toHaveText(
      `প্রতি পরীক্ষার্থী ${PER_CANDIDATE} · ০ জন · মোট ${formatTaka(0, 'bn')}`,
    );

    // Registering the jamaat: both students, in roll order.
    await page.getByTestId('register-open').click();
    const register = page.getByTestId('register-dialog');
    await expect(register.locator('#register-class')).toHaveValue(/.+/);
    await expect(register.getByTestId('register-student')).toHaveCount(2);
    await register.getByTestId('register-all').check();
    await expectClean(page, 'the register dialog, 390');
    await page.getByTestId('register-submit').click();
    await expect(register).toBeHidden();
    const rows = page.getByTestId('candidate-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByTestId('candidate-serial')).toHaveText('১');
    await expect(rows.nth(0).getByTestId('candidate-name')).toHaveText(IMRAN);
    await expect(rows.nth(1).getByTestId('candidate-serial')).toHaveText('২');
    await expect(rows.nth(1).getByTestId('candidate-name')).toHaveText(TANVIR);
    await expect(page.getByTestId('list-total')).toHaveText(
      `প্রতি পরীক্ষার্থী ${PER_CANDIDATE} · ২ জন · মোট ${TOTAL}`,
    );

    // Arabic names (and Imran's registration number, typed in lower case with Bangla digits).
    await rows.nth(0).getByTestId('candidate-edit').click();
    let dialog = page.getByTestId('candidate-dialog');
    await dialog.getByTestId('cand-nameAr').fill(IMRAN_AR);
    await dialog.getByTestId('cand-reg-no').fill('bf-২০২৭-০০১');
    await expectClean(page, 'the candidate dialog, 390');
    await page.getByTestId('candidate-save').click();
    await expect(dialog).toBeHidden();
    await expect(rows.nth(0).getByTestId('candidate-name-ar')).toHaveText(IMRAN_AR);
    await expect(rows.nth(0).getByTestId('candidate-reg-no')).toHaveText('BF-2027-001');

    await rows.nth(1).getByTestId('candidate-edit').click();
    dialog = page.getByTestId('candidate-dialog');
    await dialog.getByTestId('cand-nameAr').fill(TANVIR_AR);
    await dialog.locator('#cand-fatherNameBn').fill(TANVIR_FATHER);
    await dialog.getByTestId('cand-fatherNameAr').fill(TANVIR_FATHER_AR);
    await page.getByTestId('candidate-save').click();
    await expect(dialog).toBeHidden();
    await expect(rows.nth(1).getByTestId('candidate-name-ar')).toHaveText(TANVIR_AR);
    await expect(rows.nth(1)).toContainText(`পিতা: ${TANVIR_FATHER}`);
    await expectClean(page, 'the list, 390');

    // The forms for a serial range: ২ to ২, Tanvir's alone, on A4 portrait.
    await page.getByTestId('print-open').click();
    const print = page.getByTestId('print-dialog');
    await expect(page.getByTestId('print-verify-note')).toContainText(
      '(verify against a real Befaq form)',
    );
    await page.getByTestId('print-kind-forms').check();
    await page.getByTestId('print-pick-range').check();
    await page.getByTestId('print-from').fill('২');
    await page.getByTestId('print-to').fill('২');
    await expectClean(page, 'the print dialog, 390');
    await page.getByTestId('print-submit').click();
    await expect(print).toBeHidden();
    await expect(page).toHaveURL(/\/exams\/boards\/print\?/);
    const forms = page.getByTestId('board-form');
    await expect(forms).toHaveCount(1);
    await expect(page.getByTestId('board-print-count')).toHaveText('১টি ফরম');
    await expect(forms.getByTestId('board-form-serial')).toHaveText('২');
    await expect(forms).toContainText(TANVIR);
    await expect(forms.getByTestId('board-form-ar').first()).toHaveText(TANVIR_AR);
    await expect(forms.getByTestId('board-form-ar').nth(1)).toHaveText(TANVIR_FATHER_AR);
    await expect(forms).toContainText('DHK-1234');
    await expect(forms).not.toContainText(IMRAN);
    await expect(page.getByTestId('board-print-board').first()).toHaveText(BOARD.nameBn);
    await expect(page.getByTestId('board-print-year').first()).toHaveText(YEAR_TEXT);
    // The note is for the screen that sets up the print, never on the paper.
    await expect(page.getByText('(verify against a real Befaq form)')).toHaveCount(0);
    await expectClean(page, 'the forms, 390');
    await page.getByTestId('board-print-button').click();
    await expect.poll(() => printed(page)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    await expect(forms.getByTestId('board-form-ar').first()).toBeVisible();
    expect((await page.pdf({ preferCSSPageSize: true })).toString('latin1')).toMatch(A4_PORTRAIT);
    await page.emulateMedia({ media: 'screen' });

    // The candidate list with the fee total, all of them, on A4 landscape.
    await page.goto(listPath);
    await page.getByTestId('print-open').click();
    await page.getByTestId('print-kind-list').check();
    await page.getByTestId('print-pick-all').check();
    await page.getByTestId('print-submit').click();
    await expect(page).toHaveURL(/\/exams\/boards\/print\?/);
    const listRows = page.getByTestId('board-list-row');
    await expect(listRows).toHaveCount(2);
    await expect(listRows.nth(0)).toContainText(IMRAN);
    await expect(listRows.nth(0)).toContainText(IMRAN_AR);
    await expect(listRows.nth(0)).toContainText('BF-2027-001');
    await expect(listRows.nth(1)).toContainText(TANVIR_AR);
    await expect(page.getByTestId('board-list-total-label')).toHaveText(
      `মোট ২ জন পরীক্ষার্থী × ${PER_CANDIDATE}`,
    );
    await expect(page.getByTestId('board-list-total')).toHaveText(TOTAL);
    await expect(page.getByTestId('board-list')).toContainText('জামিয়া রাহমানিয়া আরাবিয়া');
    await expect(page.getByTestId('board-list')).toContainText('(107)');
    await expectClean(page, 'the list print, 390');
    await page.getByTestId('board-print-button').click();
    await expect.poll(() => printed(page)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByTestId('board-list-total')).toBeVisible();
    expect((await page.pdf({ preferCSSPageSize: true })).toString('latin1')).toMatch(A4_LANDSCAPE);
    await page.emulateMedia({ media: 'screen' });

    // A desk: the list and its print at 1366 px.
    await page.setViewportSize({ width: 1366, height: 900 });
    await expectClean(page, 'the list print, 1366', false);
    await page.goto(listPath);
    await expect(page.getByTestId('candidate-row')).toHaveCount(2);
    await expectClean(page, 'the list, 1366', false);
    await context.close();
  });
});
