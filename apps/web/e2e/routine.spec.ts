import { expect, test, type Page } from '@playwright/test';
import type { RoutineCellInput, RoutineEditor, RoutineVersionsResponse } from '@jantrik/shared';
import { API_URL, DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Build program item 9: the class routine in Shapla (docs/demo-accounts.md; the seed gives it a
// version from the year's start, a bell for both shifts and the weeks of ৬ষ্ঠ ক, ৬ষ্ঠ খ and ৯ম ক).
// The owner makes a version from 1 November copying the one in force, adds a period to its bell,
// puts Nasrin Akter into নবম ক's Saturday first period (she teaches ষষ্ঠ ক then): the editor
// explains the clash in Bangla and will not save, and the API refuses the same week. Abdul Karim
// takes the period instead, the week is saved and printed. Then Nasrin opens her own routine on a
// 390 px phone. Each person signs in once.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
/** After E2E_TODAY (21 Oct 2026), so the version is still to come and may be deleted. */
const NEXT_FROM = '2026-11-01';

/** Nothing clipped or overlapping; every control at least 44 px. */
async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

test.describe
  .serial('class routine: the bell, a section week with a clash refused, the print', () => {
  test.describe.configure({ timeout: 180_000 });

  test('the owner sets the bell, builds নবম ক, a clash is refused in Bangla, and prints it', async ({
    page,
  }) => {
    const token = await apiLogin(DEMO.shaplaOwner);
    // An earlier run's version from 1 November goes first (the delete is the API's own).
    const before = await api<RoutineVersionsResponse>(token, '/routine/versions');
    for (const v of before.versions.filter((x) => x.validFrom === NEXT_FROM)) {
      const res = await fetch(`${API_URL}/routine/versions/${v.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(204);
    }
    const nine = before.sections.find((s) => s.classLevel.nameEn === 'Class 9' && s.name === 'ক')!;
    expect(nine).toBeTruthy();

    await passwordLogin(page, DEMO.shaplaOwner);
    await expect(page).toHaveURL(/\/dashboard$/);

    // A new version from 1 November, copying the bell and the cells of the one in force.
    await page.goto('/routine/setup');
    const form = page.getByTestId('routine-new-version');
    await form.locator('#routine-new-from').fill('০১/১১/২০২৬');
    await form.locator('#routine-new-from').press('Tab');
    await expect(form.locator('#routine-new-copy')).not.toHaveValue('');
    await form.getByTestId('routine-new-version-submit').click();
    await expect(page.getByText('রুটিনের সংস্করণ তৈরি হয়েছে।')).toBeVisible();
    await expect(page).toHaveURL(/version=/);
    const versionId = new URL(page.url()).searchParams.get('version')!;

    // Its bell (the new version is the one chosen): the copied periods, and a seventh morning
    // period after the last one.
    await expect(
      page
        .getByTestId('routine-version-row')
        .filter({ hasText: 'আসছে' })
        .getByTestId('routine-version-bell'),
    ).toHaveAttribute('aria-pressed', 'true');
    const bell = page.getByTestId('routine-bell');
    const rows = bell.getByTestId('routine-bell-row');
    await expect(rows.first()).toBeVisible();
    const copied = await rows.count();
    expect(copied).toBeGreaterThan(0);
    await bell.getByTestId('routine-bell-add').click();
    await expect(rows).toHaveCount(copied + 1);
    const added = rows.last();
    await added.getByTestId('routine-bell-shift').selectOption({ label: 'প্রভাতী' });
    await added.getByTestId('routine-bell-start').fill('১১:৫০');
    await added.getByTestId('routine-bell-end').fill('১২:৩০');
    await page.getByTestId('routine-bell-save').click();
    await expect(page.getByText('বেল সংরক্ষণ হয়েছে।')).toBeVisible();
    await expect(rows).toHaveCount(copied + 1);

    // নবম ক's week in the new version: Nasrin Akter on Saturday's first period clashes with
    // ষষ্ঠ ক, which she teaches then. The dialog says so as soon as she is picked.
    await page.goto(
      `/routine/edit?${new URLSearchParams({ version: versionId, section: nine.id })}`,
    );
    await expect(page.getByTestId('routine-editor-section')).toContainText('নবম শ্রেণি, ক');
    await page.getByTestId('routine-cell-6-1').click();
    const dialog = page.getByTestId('routine-cell-dialog');
    await dialog.getByTestId('routine-cell-teacher').selectOption({ label: 'নাসরিন আক্তার' });
    const clash = dialog.getByTestId('routine-cell-clash');
    await expect(clash).toContainText('এই সময়ে নাসরিন আক্তার অন্য ক্লাস নিচ্ছেন: ষষ্ঠ শ্রেণি, ক');
    await dialog.getByTestId('routine-cell-apply').click();
    await expect(dialog).toBeHidden();
    // The week lists the clash in words and will not save.
    await expect(page.getByTestId('routine-conflicts')).toContainText(
      'শনিবার, ১ম পিরিয়ড: এই সময়ে নাসরিন আক্তার অন্য ক্লাস নিচ্ছেন: ষষ্ঠ শ্রেণি, ক',
    );
    await expect(page.getByTestId('routine-cell-6-1')).toHaveAttribute('data-clash', 'true');
    await expect(page.getByTestId('routine-save')).toBeDisabled();

    // The API refuses the same week (the database's teacher key behind it).
    const editor = await api<RoutineEditor>(
      token,
      `/routine/versions/${versionId}/editor?sectionId=${nine.id}`,
    );
    const nasrin = editor.staff.find((p) => p.name === 'Nasrin Akter')!;
    const first = editor.periods.find((p) => p.kind === 'CLASS')!;
    const cells: RoutineCellInput[] = editor.cells.map((c) =>
      c.weekday === 6 && c.periodId === first.id ? { ...c, teacherId: nasrin.id } : c,
    );
    const refused = await fetch(`${API_URL}/routine/versions/${versionId}/sections/${nine.id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: editor.revision, cells }),
    });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe('ROUTINE_CONFLICT');

    // Abdul Karim is free then: the clash is gone and the week is saved.
    await page.getByTestId('routine-cell-6-1').click();
    await dialog.getByTestId('routine-cell-teacher').selectOption({ label: 'আব্দুল করিম' });
    await expect(dialog.getByTestId('routine-cell-clash')).toHaveCount(0);
    await dialog.getByTestId('routine-cell-apply').click();
    await expect(page.getByTestId('routine-conflicts')).toHaveCount(0);
    await page.getByTestId('routine-save').click();
    await expect(page.getByText('রুটিন সংরক্ষণ হয়েছে।')).toBeVisible();
    await expect(page.getByTestId('routine-save')).toBeDisabled();
    await expect(page.getByTestId('routine-cell-6-1')).toContainText('আব্দুল করিম');

    // The section's week, printed: the institute's header, the class and section, Saturday's
    // first period with Abdul Karim, the class teacher's and the head's signature lines.
    await page.goto(
      `/routine?${new URLSearchParams({ view: 'section', id: nine.id, version: versionId })}`,
    );
    await expect(page.getByTestId('routine-week-table')).toBeVisible();
    await page.getByTestId('routine-print-link').click();
    await expect(page).toHaveURL(/\/routine\/print\?/);
    const paper = page.getByTestId('routine-print');
    await expect(page.getByTestId('routine-print-institute')).toContainText(DEMO.shaplaName);
    await expect(paper).toContainText('নবম শ্রেণি');
    await expect(paper).toContainText('আব্দুল করিম');
    const signatures = paper.getByTestId('routine-print-signature');
    await expect(signatures).toHaveCount(2);
    await expect(signatures.first()).toContainText('শ্রেণি শিক্ষক');
    await expect(signatures.first()).toContainText('শারমিন সুলতানা');
  });

  test('Nasrin Akter opens her own routine on a 390 px phone: today first', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...PHONE,
      baseURL,
      locale: 'bn-BD',
      timezoneId: 'Asia/Dhaka',
    });
    const page = await context.newPage();
    await passwordLogin(page, DEMO.shaplaTeacher);
    await expect(page).toHaveURL(/\/dashboard$/);
    // The dashboard lists today's classes (21 Oct 2026 is a Wednesday, a working day).
    await expect(page.getByTestId('routine-today')).toBeVisible();
    await expect(page.getByTestId('routine-today-row').first()).toBeVisible();
    // Her day (workload item 7): her own section's classes lead to its register; Shapla has no
    // DIARY module, so no diary button.
    const sixA = page.getByTestId('routine-today-row').filter({ hasText: 'ষষ্ঠ শ্রেণি, ক' });
    await expect(sixA.first().getByTestId('routine-today-attendance')).toHaveAttribute(
      'href',
      /^\/attendance\?section=[0-9a-f-]{36}$/,
    );
    await expect(page.getByTestId('routine-today-diary')).toHaveCount(0);
    await expectClean(page, 'my day, 390');

    await page.goto('/routine');
    await expect(
      page.getByTestId('routine-views').getByRole('radio', { name: 'আমার রুটিন' }),
    ).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('routine-week-phone')).toBeVisible();
    await expect(page.getByTestId('routine-day-3')).toHaveAttribute('aria-checked', 'true');
    const day = page.getByTestId('routine-day-list');
    await expect(day).toContainText('ষষ্ঠ শ্রেণি, ক');
    await expect(day).toContainText('১০১');
    await expectClean(page, 'my routine, 390');

    // Another day by its tab.
    await page.getByTestId('routine-day-6').click();
    await expect(page.getByTestId('routine-day-6')).toHaveAttribute('aria-checked', 'true');
    await expect(day).toContainText('ষষ্ঠ শ্রেণি');
    await context.close();
  });
});
