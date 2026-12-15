import { expect, test } from '@playwright/test';
import {
  formatCount,
  type ExamListItem,
  type ExamResultsSummary,
  type ExamSheetsGrid,
  type MyTeaching,
} from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

/*
 * Marks progress and the results summary (docs/plans/phase1-workload.md, item c), on the demo
 * school's exams: the annual exam still has sheets to fill (progress), the half-yearly is published
 * with a student failing Maths and one absent from Science (summary). Earlier specs enter marks, so
 * what is expected is read through the API first.
 */

const stageOf = (c: ExamSheetsGrid['classes'][number]['cells'][number]) =>
  c.status === 'DRAFT' && (c.sheetId === null || c.entered === 0) ? 'NOT_STARTED' : c.status;

async function demoExams(token: string) {
  const list = await api<ExamListItem[]>(token, '/exams');
  const annual = list.find((e) => e.nameEn === 'Annual exam 2026')!;
  const half = list.find((e) => e.nameEn === 'Half-yearly exam 2026')!;
  return { annual, half };
}

test('the office: marks progress by class and status, and the fail list, at 1366 px', async ({
  page,
}) => {
  const token = await apiLogin(DEMO.shaplaOwner);
  const { annual, half } = await demoExams(token);
  const grid = await api<ExamSheetsGrid>(token, `/exams/${annual.id}/sheets`);
  const cells = grid.classes.flatMap((c) => c.cells.filter((x) => x.total > 0));
  const notStarted = cells.filter((c) => stageOf(c) === 'NOT_STARTED').length;
  const summary = await api<ExamResultsSummary>(token, `/exams/${half.id}/results-summary`);

  await page.setViewportSize({ width: 1366, height: 900 });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto(`/exams/${annual.id}?tab=progress`);
  const progress = page.getByTestId('exam-progress');
  await expect(progress).toBeVisible();
  await expect(page.getByTestId('progress-count-NOT_STARTED')).toHaveText(
    `শুরু হয়নি: ${formatCount(notStarted, 'bn')}`,
  );
  // By class: every sheet once; then only the ones not started.
  await page.getByTestId('progress-group').getByRole('radio', { name: 'শ্রেণি অনুযায়ী' }).click();
  await expect(progress.getByTestId('progress-row')).toHaveCount(cells.length);
  await page.getByLabel('দেখান').selectOption('NOT_STARTED');
  await expect(progress.getByTestId('progress-row')).toHaveCount(notStarted);
  if (notStarted > 0) {
    await expect(progress.getByTestId('progress-row').first()).toHaveAttribute(
      'href',
      new RegExp(`^/exams/${annual.id}/sheet\\?subject=`),
    );
  }

  // The published half-yearly: each class's fail list, from the snapshot.
  await page.goto(`/exams/${half.id}?tab=summary`);
  const blocks = page.getByTestId('summary-class');
  await expect(blocks).toHaveCount(summary.classes.length);
  for (const [i, c] of summary.classes.entries()) {
    expect(c.source).toBe('PUBLISHED');
    await expect(blocks.nth(i).getByTestId('failing-row')).toHaveCount(c.failing.length);
  }
  expect(summary.classes.some((c) => c.failing.length > 0)).toBe(true);
});

test("a class teacher: their own section's summary on a phone", async ({ page }) => {
  const token = await apiLogin(DEMO.shaplaTeacher);
  const { half } = await demoExams(token);
  const mine = await api<MyTeaching>(token, '/staff/me/teaching');
  const section = mine.classTeacherOf[0]!.section;
  const summary = await api<ExamResultsSummary>(
    token,
    `/exams/${half.id}/results-summary?sectionId=${section.id}`,
  );
  expect(summary.classes).toHaveLength(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await passwordLogin(page, DEMO.shaplaTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto(`/exams/${half.id}?tab=summary`);
  const block = page.getByTestId('summary-class');
  await expect(block).toHaveCount(1);
  await expect(block.getByTestId('summary-sections').locator('tbody tr')).toHaveCount(1);
  await expect(block.getByTestId('failing-row')).toHaveCount(summary.classes[0]!.failing.length);
  // Wide tables scroll sideways inside the card; nothing else runs off the phone.
  await page.waitForLoadState('networkidle');
  expect(await findLayoutProblems(page)).toEqual([]);
});
