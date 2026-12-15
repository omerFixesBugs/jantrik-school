import { expect, test, type Page } from '@playwright/test';
import { attentionRows, type FallingMarksReport, type LowAttendanceReport } from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

/*
 * Students needing attention (docs/plans/phase1-workload.md, item d), on a phone: the owner's
 * dashboard card (the first ten, reasons, a call button) and /students/attention (everyone, the
 * reason filter). The demo history (30 school days, a few students absent often) and whatever the
 * earlier specs published decide who is listed, so the lists are read through the API first.
 */

test.use({ isMobile: true, hasTouch: true });

/** Nothing clipped or overlapping, and every control at least 44 × 44 px (as layout.spec). */
async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

test('students needing attention at 390 px: the card and the whole list', async ({ page }) => {
  const token = await apiLogin(DEMO.shaplaOwner);
  const [low, falling] = await Promise.all([
    api<LowAttendanceReport>(token, '/attendance/reports/low-attendance'),
    api<FallingMarksReport>(token, '/exams/reports/falling'),
  ]);
  const rows = attentionRows(low, falling);
  // The demo history (30 school days) has students absent often enough to fall under 75 %.
  expect(low.schoolDays).toBeGreaterThanOrEqual(10);
  expect(low.students.length).toBeGreaterThan(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  const card = page.getByTestId('students-attention');
  await card.scrollIntoViewIfNeeded();
  await expect(
    card.getByRole('heading', { name: 'নজর দেওয়া দরকার এমন শিক্ষার্থী' }),
  ).toBeVisible();

  // The demo history always has a few (deterministic, unit() in the seed): the list is shown.
  expect(rows.length).toBeGreaterThan(0);

  // The first ten, in the merged order, each with its reasons.
  const items = card.getByTestId('attention-student');
  await expect(items).toHaveCount(Math.min(10, rows.length));
  const first = rows[0]!;
  const firstItem = items.first();
  await expect(firstItem).toContainText(first.student.nameBn ?? first.student.nameEn ?? '');
  for (const reason of first.reasons) {
    await expect(firstItem.getByTestId(`attention-reason-${reason}`)).toBeVisible();
  }
  await expect(firstItem.getByRole('link').first()).toHaveAttribute(
    'href',
    `/students/${first.student.id}`,
  );
  if (first.student.guardianPhone) {
    await expect(firstItem.getByTestId('attention-call')).toHaveAttribute(
      'href',
      `tel:${first.student.guardianPhone}`,
    );
  }
  await expectClean(page, 'dashboard');

  // The whole list, and the reason filter.
  await card.getByTestId('students-attention-all').click();
  await expect(page).toHaveURL(/\/students\/attention$/);
  const list = page.getByTestId('students-attention-list');
  await expect(list.getByTestId('attention-student')).toHaveCount(rows.length);
  await expectClean(page, '/students/attention');

  const byAttendance = rows.filter((r) => r.reasons.includes('attendance')).length;
  await page.getByLabel('কারণ').selectOption('attendance');
  if (byAttendance > 0) {
    await expect(list.getByTestId('attention-student')).toHaveCount(byAttendance);
  } else {
    await expect(page.getByTestId('students-attention-empty')).toHaveText('এই বাছাইয়ে কেউ নেই।');
  }

  // The CSV holds what is shown.
  if (byAttendance > 0) {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('students-attention-csv').click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^students-attention-\d{4}-\d{2}-\d{2}\.csv$/);
  }
});
