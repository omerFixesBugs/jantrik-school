import {
  formatDateInput,
  type AssessmentGridView,
  type AssessmentSchemeView,
  type SetupAcademicYear,
  type SetupClassLevel,
  type SetupSubject,
} from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { E2E_TODAY } from '../playwright.config';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Flexible assessment FA2b (docs/exams.md): in the demo madrasa (nur-madrasa) the office gives the
// Urdu kitab of মীযান its own "class tests 20 + exam 80" scheme; its teacher, on a 390 px phone,
// adds a class test and enters it: Bangla digits, an absent student, a mark over the full marks
// held back until fixed. It saves on its own and is there after a reload. (Another school than
// the setup screen's spec, which expects to be its school's only user of schemes.)

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

test('the Urdu teacher adds a class test and enters its marks on a phone', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  // A retry finds the first try's scheme and column: it adds its own (review of #116).
  const first = testInfo.retry === 0;
  const title = `শ্রেণি পরীক্ষা ${['১', '২', '৩'][testInfo.retry] ?? '৪'}`;
  const owner = await apiLogin(DEMO.madrasaOwner);
  const years = await api<SetupAcademicYear[]>(owner, '/setup/academic-years');
  const yearId = years.find((y) => y.isCurrent)!.id;
  const classes = await api<SetupClassLevel[]>(owner, '/setup/class-levels');
  const mizan = classes.find((c) => c.code === 'MIZAN')!;
  const subjects = await api<SetupSubject[]>(owner, `/setup/subjects?classLevelId=${mizan.id}`);
  const urdu = subjects.find((s) => s.code === 'URDU')!;
  const assigned = await api<{ assignments: { subjectId: string | null }[] }>(
    owner,
    `/assessment/assignments?academicYearId=${yearId}`,
  );
  if (!assigned.assignments.some((x) => x.subjectId === urdu.id)) {
    const scheme = await api<AssessmentSchemeView>(owner, '/assessment/schemes', {
      method: 'POST',
      json: { presetKey: 'ct20-exam80' },
    });
    await api(owner, '/assessment/assignments', {
      method: 'PUT',
      json: {
        academicYearId: yearId,
        classLevelId: mizan.id,
        subjectId: urdu.id,
        schemeId: scheme.id,
      },
    });
  }

  const context = await browser.newContext({
    ...PHONE,
    baseURL,
    locale: 'bn-BD',
    timezoneId: 'Asia/Dhaka',
  });
  const page = await context.newPage();
  await passwordLogin(page, DEMO.lessonEvalTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);

  // Their one subject with a scheme.
  await page.goto('/exams/assessments');
  const mine = page.getByTestId('my-assessment');
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText('মীযান ক');
  if (first) await expect(mine).toContainText('০টি মূল্যায়ন');
  await expectClean(page, 'the list at 390 px');
  await mine.click();

  // A new class test (the part's full marks, 20, filled in).
  const grid = page.getByTestId('assessment-grid');
  await expect(grid.getByTestId('assessment-part')).toHaveCount(1);
  await grid.getByTestId('assessment-new-column').click();
  const dialog = page.getByTestId('assessment-column-dialog');
  await dialog.locator('#assessment-title').fill(title);
  await dialog.locator('#assessment-held-on').fill(formatDateInput(E2E_TODAY, 'bn'));
  await expect(dialog.locator('#assessment-full-marks')).toHaveValue('২০');
  await expectClean(page, 'the new column at 390 px');
  await dialog.getByTestId('assessment-column-save').click();
  await expect(dialog).toHaveCount(0);
  const column = grid.getByTestId('assessment-column').filter({ hasText: title });
  await expect(column).toHaveCount(1);
  await expect(column).toContainText('পূর্ণ ২০');
  await column.click();

  // Its marks: Bangla digits, an absent student, 25 of 20 held back until fixed.
  const entry = page.getByTestId('column-entry');
  await expect(entry).toBeVisible();
  const inputs = entry.getByTestId('column-input');
  const count = await inputs.count();
  expect(count).toBeGreaterThan(2);
  await inputs.nth(0).fill('১৮');
  await inputs.nth(1).fill('২৫');
  await expect(entry.getByRole('alert')).toContainText('২০');
  await expect(entry.getByTestId('column-save')).toBeDisabled();
  await inputs.nth(1).fill('১২.৫');
  await entry.getByTestId('column-absent').nth(2).click();
  await expect(inputs.nth(2)).toHaveValue('অ');
  await expect(entry.getByTestId('column-progress')).toContainText(`৩/`);
  await expectClean(page, 'the marks at 390 px');
  // Saved on its own after a pause (or at once from the button).
  await expect(entry.getByTestId('sync-state')).toHaveAttribute('data-sync', 'saved', {
    timeout: 15_000,
  });

  const saved = await api<AssessmentGridView>(
    owner,
    `/assessment/grid?sectionId=${await mineSection(owner, urdu.id)}&subjectId=${urdu.id}`,
  );
  const ct = saved.assessments.find((a) => a.title === title)!;
  // Each blur and the pause after typing save the column: its version is how many saves changed it.
  expect(ct).toMatchObject({ heldOn: E2E_TODAY, fullMarks: 20, version: expect.any(Number) });
  const three = saved.students.slice(0, 3).map((s) => s.studentId);
  const marks = saved.marks.filter((m) => m.assessmentId === ct.id);
  expect(three.map((id) => marks.find((m) => m.studentId === id))).toEqual([
    expect.objectContaining({ scoreH: 1800, absent: false }),
    expect.objectContaining({ scoreH: 1250, absent: false }),
    expect.objectContaining({ scoreH: null, absent: true }),
  ]);

  // After a reload the server's marks are shown (nothing left on the phone).
  await page.reload();
  await expect(page.getByTestId('column-input').nth(0)).toHaveValue('১৮');
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'saved');
  // Back on the grid: every mark in the table.
  await page.getByTestId('assessments-back').click();
  await expect(page.getByTestId('assessment-marks')).toContainText('১২.৫');
  // Each student's class tests so far, by the scheme's rule (the average of those taken).
  await expect(page.getByTestId('assessment-aggregate').first()).toHaveText('১৮/২০');
  await expectClean(page, 'the grid at 390 px');
  await context.close();
});

/** মীযান ক, as the office's list of class tests names it. */
async function mineSection(token: string, subjectId: string): Promise<string> {
  const mine = await api<{ section: { id: string; name: string }; subject: { id: string } }[]>(
    token,
    '/assessment/mine',
  );
  return mine.find((x) => x.subject.id === subjectId && x.section.name === 'ক')!.section.id;
}
