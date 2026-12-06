import {
  formatDateInput,
  hijriAcademicYearName,
  proposeHijriYear,
  type CalendarSettings,
  type SetupAcademicYear,
  type SetupClassLevel,
  type SetupDepartment,
} from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { API_URL, DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Build program item 1: the demo Qawmi madrasa (nur-madrasa, docs/demo-accounts.md) has the
// template's four departments (Nurani/Maktab, Nazera, Hifz, Kitab) with their jamaats. The owner
// adds a department and a jamaat placed in it, sees the jamaats grouped by department, and the
// next year proposed by the Hijri calendar. One password sign-in for the file; what the test adds
// is removed before and after it, so a retry and the later specs see the seeded madrasa.

const DEPARTMENT = 'TAKHASSUS';
const CLASS = 'IFTA';

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

/** DELETE answers 204 without a body, which `api` would try to read. */
async function remove(token: string, path: string) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status, `DELETE ${path}`).toBe(204);
}

async function removeAdded() {
  const token = await apiLogin(DEMO.madrasaOwner);
  const classes = await api<SetupClassLevel[]>(token, '/setup/class-levels');
  const added = classes.find((c) => c.code === CLASS);
  if (added) await remove(token, `/setup/class-levels/${added.id}`);
  const departments = await api<SetupDepartment[]>(token, '/setup/departments');
  const department = departments.find((d) => d.code === DEPARTMENT);
  if (department) await remove(token, `/setup/departments/${department.id}`);
}

test.beforeAll(removeAdded);
test.afterAll(removeAdded);

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('a department, a jamaat placed in it, and the next year by the Hijri calendar', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await passwordLogin(page, DEMO.madrasaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // The template's departments, in order.
  await page.goto('/setup/departments');
  const list = page.getByTestId('department-list');
  const rows = list.getByTestId('department-row');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText('নূরানী / মক্তব');
  await expect(rows.nth(1)).toContainText('নাযেরা');
  await expect(rows.nth(2)).toContainText('হিফযুল কুরআন');
  await expect(rows.nth(3)).toContainText('কিতাব');

  // A new department (the code is typed in small letters).
  await page.getByTestId('add-department').click();
  const dialog = page.getByTestId('code-name-dialog');
  await dialog.getByLabel('নাম (বাংলায়)').fill('তাখাসসুস');
  await dialog.getByLabel('নাম (ইংরেজিতে)').fill('Takhassus');
  await dialog.getByLabel('কোড').fill('takhassus');
  await dialog.getByRole('button', { name: 'সংরক্ষণ করুন' }).click();
  const row = rows.filter({ hasText: 'তাখাসসুস' });
  await expect(row).toContainText(DEPARTMENT);
  await expect(row).toContainText('০টি জামাত');
  await expectClean(page, 'departments 390');

  // A jamaat placed in it, from the class dialog.
  await page.getByRole('link', { name: 'জামাত ও শাখা' }).click();
  await page.getByTestId('add-class').click();
  const classDialog = page.getByTestId('code-name-dialog');
  await classDialog.getByLabel('নাম (বাংলায়)').fill('ইফতা');
  await classDialog.getByLabel('নাম (ইংরেজিতে)').fill('Ifta');
  await classDialog.getByLabel('কোড').fill('ifta');
  await classDialog.getByLabel('বিভাগ', { exact: true }).selectOption({ label: 'তাখাসসুস' });
  await classDialog.getByRole('button', { name: 'সংরক্ষণ করুন' }).click();
  await expect(classDialog).toBeHidden();

  // The jamaats are listed under their departments: the new one under its own, and the Hifz
  // jamaat (not "Hifz" in the class's place) under the Hifz department.
  const group = (name: string) =>
    page
      .getByTestId('department-group')
      .filter({ has: page.getByTestId('department-heading').filter({ hasText: name }) });
  await expect(group('তাখাসসুস').getByTestId('class-row')).toHaveCount(1);
  await expect(group('তাখাসসুস').getByTestId('class-row')).toContainText('ইফতা');
  await expect(group('হিফযুল কুরআন').getByTestId('class-row')).toHaveCount(1);
  await expect(group('হিফযুল কুরআন').getByTestId('class-row')).toContainText('হিফয জামাত');
  await expect(group('কিতাব').getByTestId('class-row').filter({ hasText: 'মীযান' })).toHaveCount(1);
  await expectClean(page, 'jamaats by department 390');

  // The department counts it now.
  await page.getByRole('link', { name: 'বিভাগ', exact: true }).click();
  await expect(row).toContainText('১টি জামাত');

  // The next year: 1 Shawwal to the last day of Shaban, named by its Hijri years.
  const token = await apiLogin(DEMO.madrasaOwner);
  const [latest] = await api<SetupAcademicYear[]>(token, '/setup/academic-years');
  const calendar = await api<CalendarSettings>(token, '/setup/calendar');
  expect(calendar.academicYearCalendar).toBe('HIJRI');
  const expected = proposeHijriYear({ after: latest! }, calendar.hijriAdjustDays)!;
  await page.goto('/setup');
  await page.getByTestId('next-year').click();
  const year = page.getByTestId('year-dialog');
  // Stored as every year's name: ASCII digits, the institute's era word (QS-7).
  await expect(year.locator('#year-name')).toHaveValue(
    hijriAcademicYearName(expected.hijriYear, 'bn'),
  );
  await expect(year.locator('#year-name')).toHaveValue(/^\d{4}–\d{4} হিজরি$/);
  // The date fields show the day as typed in Bangla (dd/mm/yyyy).
  await expect(year.locator('#year-start')).toHaveValue(formatDateInput(expected.startDate, 'bn'));
  await expect(year.locator('#year-end')).toHaveValue(formatDateInput(expected.endDate, 'bn'));
  await expect(year).toContainText('১ শাওয়াল থেকে শাবানের শেষ দিন');
  await expectClean(page, 'next Hijri year 390');
  await year.getByRole('button', { name: 'বাতিল', exact: true }).click();
  await expect(year).toBeHidden();
});
