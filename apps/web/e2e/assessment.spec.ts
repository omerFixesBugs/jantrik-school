import { expect, test, type Page } from '@playwright/test';
import {
  findAssessmentPreset,
  type AssessmentAssignmentsResponse,
  type AssessmentSchemesResponse,
  type SetupAcademicYear,
} from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Flexible assessment FA1 (docs/plans/flexible-assessment.md): Shapla's owner copies the
// "class tests 20 + exam 80" preset, sees why a half-made term cannot be saved, saves the scheme,
// and gives it to the first class this year. The results do not use it yet (FA3). The editor and
// the class list are checked on a 390 px phone. The owner signs in once.

const PRESET = findAssessmentPreset('ct20-exam80')!;

/** Nothing clipped or overlapping; every control at least 44 px. */
async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

// A phone: touch targets are checked as a phone sizes them (pointer: coarse).
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('the owner copies a preset, fixes a half-made term, saves it and gives it to a class', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const token = await apiLogin(DEMO.shaplaOwner);
  const years = await api<SetupAcademicYear[]>(token, '/setup/academic-years');
  const yearId = years.find((y) => y.isCurrent)!.id;

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/exams/setup?tab=assessment');
  const schemes = page.getByTestId('assessment-schemes');
  await expect(schemes.getByRole('heading', { name: 'মূল্যায়ন পদ্ধতি' })).toBeVisible();

  // Copy the preset: the editor opens on the institute's own copy.
  await page.getByTestId('assessment-copy-preset').click();
  const presets = page.getByTestId('assessment-preset-dialog');
  await presets.locator(`input[value="${PRESET.key}"]`).check();
  await presets.getByRole('button', { name: 'কপি করুন', exact: true }).click();
  const editor = page.getByTestId('assessment-editor');
  await expect(editor).toBeVisible();
  await expect(editor.locator('#assessment-name-bn')).toHaveValue(PRESET.name.bn);
  await expectClean(page, 'the editor at 390 px');

  // A second term with nothing in it: the save waits, and the reasons are in Bangla.
  await editor.getByRole('button', { name: 'পর্ব যোগ করুন' }).click();
  const problems = editor.getByTestId('assessment-problems');
  await expect(problems).toContainText('পর্ব ২: কোনো অংশ নেই।');
  await expect(problems).toContainText('প্রতিটি নাম বাংলা ও ইংরেজি দুই ভাষাতেই লিখুন');
  // With its share typed, the shares no longer add up to 100.
  await editor.locator('#assessment-term-1-weight').fill('২০');
  await expect(problems).toContainText('পর্বগুলোর ভাগ মিলে ১০০% হতে হবে।');
  await expect(editor.getByTestId('assessment-editor-save')).toBeDisabled();
  await editor.getByRole('button', { name: 'পর্ব ২ সরান' }).click();
  await expect(problems).toHaveCount(0);

  // The class tests now count 30 of the term's 110: allowed (scaled to the subject's marks).
  await editor.locator('#assessment-0-0-weight').fill('৩০');
  await editor.getByTestId('assessment-editor-save').click();
  await expect(page.getByText('সংরক্ষিত হয়েছে').first()).toBeVisible();
  await expect(editor).toHaveCount(0);
  const saved = await api<AssessmentSchemesResponse>(token, '/assessment/schemes');
  const scheme = saved.schemes.find((s) => s.nameBn === PRESET.name.bn)!;
  expect(scheme.version).toBe(2);
  expect(scheme.content.terms[0]!.components[0]!.weight).toBe(30);

  // The first class uses it this year; the scheme now shows it is in use.
  const firstClass = page.getByTestId('assessment-class').first();
  await firstClass.locator('select').selectOption({ label: PRESET.name.bn });
  await expect(schemes.getByText('১টি শ্রেণি বা বিষয়ে ব্যবহৃত')).toBeVisible();
  const assigned = await api<AssessmentAssignmentsResponse>(
    token,
    `/assessment/assignments?academicYearId=${yearId}`,
  );
  expect(assigned.assignments).toEqual([
    expect.objectContaining({ subjectId: null, schemeId: scheme.id }),
  ]);
  await firstClass.getByRole('button', { name: /বিষয়/ }).click();
  await expect(firstClass.locator('select')).not.toHaveCount(1);
  await expectClean(page, 'the classes at 390 px');
});
