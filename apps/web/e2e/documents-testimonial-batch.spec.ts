import { expect, test } from '@playwright/test';
import type {
  DocumentTemplateDetail,
  SetupClassLevel,
  SetupSection,
  StudentsPage,
  TestimonialBatchResult,
} from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Workload item 3 (13 Dec 2026): testimonials for a whole section at once. The owner picks the
// section, types the exam once, pastes the board's columns (roll, registration, GPA) into the
// grid from a spreadsheet (skipping a student unticked first), issues, and prints every paper
// with one button.

const EXAM_YEAR = '2031'; // a year no other spec issues a testimonial for

test('a section’s testimonials: paste the results, issue all, print all', async ({ page }) => {
  test.slow();
  const owner = await apiLogin(DEMO.shaplaOwner);
  const me = await api<{ academicYear: { id: string } }>(owner, '/me/context');
  const levels = await api<SetupClassLevel[]>(owner, '/setup/class-levels');
  const sections = await api<SetupSection[]>(
    owner,
    `/setup/sections?academicYearId=${me.academicYear.id}`,
  );
  const six = levels.find((l) => l.code === 'CLASS_6')!;
  const section = sections.find((s) => s.classLevelId === six.id && s.isActive)!;
  const students = (
    await api<StudentsPage>(owner, `/students?sectionId=${section.id}&sort=roll&pageSize=100`)
  ).items;
  expect(students.length).toBeGreaterThan(2);
  const template = await api<DocumentTemplateDetail>(owner, '/documents/templates', {
    method: 'POST',
    json: { presetKey: 'testimonial-bn' },
  });

  /** The documents this run issued, revoked at the end. */
  let issuedIds: string[] = [];
  try {
    await page.setViewportSize({ width: 1366, height: 900 });
    await passwordLogin(page, DEMO.shaplaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/documents');
    await page.getByTestId('documents-batch-testimonials').click();
    await expect(page).toHaveURL(/\/documents\/testimonials\/batch$/);

    // The form is up (templates, years and classes loaded) before the picker is looked for.
    await expect(page.locator('#batch-section')).toBeVisible();
    if (await page.locator('#leaving-template').count()) {
      await page.locator('#leaving-template').selectOption(template.id);
    }
    await page.locator('#batch-section').selectOption(section.id);
    await page.locator('#batch-exam-name').fill('মাধ্যমিক স্কুল সার্টিফিকেট (এসএসসি)');
    await page.locator('#batch-board').fill('ঢাকা');
    await page.locator('#batch-session').fill('২০২৯-২০৩০');
    await page.locator('#batch-exam-year').fill(EXAM_YEAR);
    await page.locator('#batch-conduct').fill('ভালো');

    const rows = page.getByTestId('batch-row');
    await expect(rows).toHaveCount(students.length);
    // The second student needs none; the board's sheet has one line fewer, and the paste of its
    // three columns into the first row's roll skips the unticked row.
    await rows.nth(1).getByTestId('batch-include').uncheck();
    const issued = students.length - 1;
    const sheet = Array.from(
      { length: issued },
      (_, i) => `${700100 + i}\t${9100000 + i}\t৫.০০`,
    ).join('\r\n');
    await rows
      .first()
      .getByTestId('batch-roll')
      .evaluate((el, text) => {
        const data = new DataTransfer();
        data.setData('text/plain', text);
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
      }, sheet);
    await expect(rows.last().getByTestId('batch-roll')).toHaveValue(String(700100 + issued - 1));
    await expect(rows.nth(1).getByTestId('batch-roll')).toHaveValue('');
    await expect(rows.nth(2).getByTestId('batch-roll')).toHaveValue('700101');
    await expect(rows.nth(2).getByTestId('batch-gpa')).toHaveValue('৫.০০');
    await expect(page.getByTestId('batch-paste-left')).toHaveCount(0);
    await expect(page.getByTestId('batch-problems')).toHaveCount(0);
    expect(await findLayoutProblems(page)).toEqual([]);
    await page.screenshot({
      path: test.info().outputPath('batch-grid-bn-1366.png'),
      fullPage: true,
    });
    // At 390 px the grid's rows stack.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await findLayoutProblems(page)).toEqual([]);
    await page.screenshot({
      path: test.info().outputPath('batch-grid-bn-390.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1366, height: 900 });

    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/documents/testimonials/batch') && r.request().method() === 'POST',
      ),
      page.getByTestId('batch-issue').click(),
    ]);
    if (response.ok()) {
      issuedIds = ((await response.json()) as TestimonialBatchResult).issued.map((d) => d.id);
    }
    expect(response.status()).toBe(200);
    expect(issuedIds).toHaveLength(issued);
    await expect(page.getByTestId('batch-issued')).toBeVisible();
    const cards = page.locator('[data-testid="doc-card"][data-side="front"]');
    await expect(cards).toHaveCount(issued);
    await expect(cards.first()).toHaveAttribute('data-serial', /^TM-\d{4}-\d{4}$/);
    await expect(page.getByTestId('print')).toBeEnabled({ timeout: 30_000 });

    // The papers are previews at their printed size, so a phone shows them scaled, not checked
    // (as documents-leaving.spec.ts does for one testimonial).
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: test.info().outputPath('batch-issued-bn-390.png') });
  } finally {
    // Leave none of this run's testimonials live for the other specs.
    for (const id of issuedIds) {
      await api(owner, `/documents/issued/${id}/revoke`, {
        method: 'POST',
        json: { reason: 'CANCELLED' },
      });
    }
    await api(owner, `/documents/templates/${template.id}/archive`, { method: 'POST' });
  }
});
