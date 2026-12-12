import { expect, test } from '@playwright/test';
import type {
  DocumentTemplateDetail,
  IssuedDocumentPage,
  SetupClassLevel,
  SetupSection,
  StudentsPage,
} from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Workload item 3 (13 Dec 2026): testimonials for a whole section at once. The owner picks the
// section, types the exam once, pastes the board's columns (roll, registration, GPA) into the
// grid from a spreadsheet, unticks one student, issues, and prints every paper with one button.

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

  /** The serials this run issued, revoked at the end. */
  let serials: string[] = [];
  try {
    await page.setViewportSize({ width: 1366, height: 900 });
    await passwordLogin(page, DEMO.shaplaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/documents');
    await page.getByTestId('documents-batch-testimonials').click();
    await expect(page).toHaveURL(/\/documents\/testimonials\/batch$/);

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
    // A paste of three columns for every student into the first row's roll.
    const sheet = students.map((_, i) => `${700100 + i}\t${9100000 + i}\t৫.০০`).join('\r\n');
    await rows
      .first()
      .getByTestId('batch-roll')
      .evaluate((el, text) => {
        const data = new DataTransfer();
        data.setData('text/plain', text);
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
      }, sheet);
    await expect(rows.last().getByTestId('batch-roll')).toHaveValue(
      String(700100 + students.length - 1),
    );
    await expect(rows.nth(1).getByTestId('batch-gpa')).toHaveValue('৫.০০');
    // One student needs none.
    await rows.last().getByTestId('batch-include').uncheck();
    expect(await findLayoutProblems(page)).toEqual([]);
    await page.screenshot({
      path: test.info().outputPath('batch-grid-bn-1366.png'),
      fullPage: true,
    });

    await page.getByTestId('batch-issue').click();
    await expect(page.getByTestId('batch-issued')).toBeVisible();
    const issued = students.length - 1;
    const cards = page.locator('[data-testid="doc-card"][data-side="front"]');
    await expect(cards).toHaveCount(issued);
    await expect(cards.first()).toHaveAttribute('data-serial', /^TM-\d{4}-\d{4}$/);
    serials = await cards.evaluateAll((els) => els.map((el) => el.getAttribute('data-serial')!));
    await expect(page.getByTestId('print')).toBeEnabled({ timeout: 30_000 });

    // At 390 px the grid's rows stack; the issued view prints the same.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await findLayoutProblems(page)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath('batch-issued-bn-390.png') });
  } finally {
    // Leave none of this run's testimonials live for the other specs.
    for (const serial of serials) {
      const live = await api<IssuedDocumentPage>(
        owner,
        `/documents/issued?kind=TESTIMONIAL&state=VALID&q=${serial}`,
      );
      for (const d of live.items) {
        await api(owner, `/documents/issued/${d.id}/revoke`, {
          method: 'POST',
          json: { reason: 'CANCELLED' },
        });
      }
    }
    await api(owner, `/documents/templates/${template.id}/archive`, { method: 'POST' });
  }
});
