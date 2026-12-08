import {
  addDays,
  formatDateInput,
  type StaffLeaveApplicationView,
  type StaffLeavePerson,
  type StaffLeaveTypeView,
} from '@jantrik/shared';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { E2E_TODAY } from '../playwright.config';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Build program item 10a: staff leave in Shapla (docs/staff-leave.md; the seed gives it the usual
// types, Sharmin's approved sick leave and Shahana's waiting casual leave, both after E2E_TODAY).
// Nasrin applies on a 390 px phone for casual leave on Monday 19 and Tuesday 20 October (days the
// devices recorded her present); Rafiqul, the admin, approves it at a desk; the staff day and
// month show those days as leave, never present or absent; Nasrin sees the approval. Each person
// signs in once, in their own browser context.

const ADMIN = '01711000003';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1366, height: 900 } };
/** Monday and Tuesday before E2E_TODAY (Wednesday 21 October; Fridays are off). */
const FROM = addDays(E2E_TODAY, -2);
const TO = addDays(E2E_TODAY, -1);
const REASON = 'পারিবারিক কাজে দুই দিন বাড়িতে থাকতে হবে';

/** Nothing clipped or overlapping; every control at least 44 px. */
async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

/** A day's code in the staff month grid: the person's row, the day's column. */
const cell = (grid: Locator, name: string, date: string) =>
  grid
    .getByTestId('staff-month-row')
    .filter({ hasText: name })
    .locator('td')
    .nth(Number(date.slice(8)) - 1)
    .locator('span');

test('a teacher applies on a phone, the admin approves, the staff month shows leave, she sees it', async ({
  browser,
}) => {
  test.slow();
  // An earlier run's application over these days goes first (refused or withdrawn by the API).
  const token = await apiLogin(ADMIN);
  const types = await api<StaffLeaveTypeView[]>(token, '/staff-leave/types');
  expect(types.map((t) => t.nameBn)).toContain('নৈমিত্তিক ছুটি');
  const people = await api<StaffLeavePerson[]>(token, '/staff-leave/people');
  const nasrin = people.find((p) => p.name === 'Nasrin Akter')!;
  expect(nasrin).toBeTruthy();
  const earlier = await api<StaffLeaveApplicationView[]>(
    token,
    `/staff-leave/applications?userId=${nasrin.userId}&year=${FROM.slice(0, 4)}`,
  );
  for (const a of earlier.filter((x) => x.from <= TO && x.to >= FROM)) {
    if (a.status === 'PENDING') {
      await api(token, `/staff-leave/applications/${a.id}/refuse`, {
        method: 'POST',
        json: { note: 'আগের পরীক্ষার আবেদন' },
      });
    } else if (a.status === 'APPROVED') {
      await api(token, `/staff-leave/applications/${a.id}/withdraw`, {
        method: 'POST',
        json: { reason: 'আগের পরীক্ষার ছুটি' },
      });
    }
  }

  // ── Nasrin applies on her phone ──
  const teacherContext = await browser.newContext(PHONE);
  const teacher = await teacherContext.newPage();
  await passwordLogin(teacher, DEMO.shaplaTeacher);
  await expect(teacher).toHaveURL(/\/dashboard$/);
  await teacher.goto('/leave');
  const mine = teacher.getByTestId('leave-mine');
  await expect(
    mine.getByTestId('leave-balance').filter({ hasText: 'নৈমিত্তিক ছুটি' }),
  ).toContainText('১০ দিনের মধ্যে ১০ দিন বাকি');
  // Not a decider: no tabs to the requests, the register or the types.
  await expect(teacher.getByTestId('leave-tab-requests')).toHaveCount(0);
  await expectClean(teacher, 'my leave 390');

  await mine.getByTestId('leave-apply').tap();
  await expect(teacher).toHaveURL(/\/leave\/apply$/);
  const form = teacher.getByTestId('leave-apply-form');
  // Nothing goes without a type, the days and a reason.
  await form.getByTestId('leave-submit').tap();
  await expect(form).toContainText('ছুটির ধরন বেছে নিন।');
  await form.getByLabel('ছুটির ধরন').selectOption({ label: 'নৈমিত্তিক ছুটি' });
  await form.getByTestId('leave-from').fill(formatDateInput(FROM, 'bn'));
  await form.getByTestId('leave-from').press('Tab');
  await form.getByTestId('leave-to').fill(formatDateInput(TO, 'bn'));
  await form.getByTestId('leave-to').press('Tab');
  // The working days and the allowance after them, before sending.
  await expect(form.getByTestId('leave-preview-days')).toHaveText('২ কর্মদিবস');
  await expect(form.getByTestId('leave-preview')).toContainText(
    '২০২৬ সালে এই ছুটির পর ৮ দিন বাকি থাকবে।',
  );
  await form.getByTestId('leave-reason').fill(REASON);
  await expectClean(teacher, 'leave apply 390');
  await form.getByTestId('leave-submit').tap();
  await expect(teacher).toHaveURL(/\/leave$/);
  const applied = mine.getByTestId('leave-application').filter({ hasText: REASON });
  await expect(applied).toHaveAttribute('data-status', 'PENDING');
  await expect(applied).toContainText('অপেক্ষায়');
  await expect(applied).toContainText('২ কর্মদিবস');
  // She may take it back while it waits; she never decides it.
  await expect(applied.getByTestId('leave-action-cancel')).toBeVisible();
  await expect(applied.getByTestId('leave-action-decide')).toHaveCount(0);

  // ── Rafiqul approves it at a desk ──
  const adminContext = await browser.newContext(DESK);
  const admin = await adminContext.newPage();
  await passwordLogin(admin, ADMIN);
  await expect(admin).toHaveURL(/\/dashboard$/);
  // What waits for him is counted beside "ছুটি" in the sidebar, and on the dashboard's card.
  await expect(admin.getByTestId('leave-count')).toBeVisible();
  await expect(admin.getByTestId('leave-card-waiting')).toBeVisible();
  await admin.goto('/leave/requests');
  const request = admin
    .getByTestId('leave-request')
    .filter({ hasText: 'নাসরিন আক্তার' })
    .filter({ hasText: REASON });
  await expect(request).toHaveAttribute('data-status', 'PENDING');
  await request.getByTestId('leave-action-decide').click();
  const dialog = admin.getByTestId('leave-dialog-decide');
  await expect(dialog.getByTestId('leave-decision-allowance')).toContainText('৮ দিন বাকি');
  await dialog.getByTestId('leave-dialog-confirm').click();
  await expect(dialog).toBeHidden();
  await expect(admin.getByText('ছুটি অনুমোদন হয়েছে।')).toBeVisible();
  await expect(request).toHaveCount(0);

  // The staff day: leave, never present, though a device recorded her.
  await admin.goto(`/attendance/staff?date=${TO}`);
  const row = admin.getByTestId('staff-day-row').filter({ hasText: 'নাসরিন আক্তার' });
  await expect(row).toContainText('ছুটি');
  await expect(row).not.toContainText('উপস্থিত');
  await expect(row).not.toContainText('অনুপস্থিত');
  await expect(row.getByTestId('staff-leave-line')).toContainText('নৈমিত্তিক ছুটি');
  const summary = admin.getByTestId('staff-summary').getByRole('listitem');
  await expect(summary.filter({ hasText: /^ছুটি/ })).not.toHaveText('ছুটি ০');

  // The month: both days are leave (ছু), and her month lists the leave.
  await admin.getByTestId('staff-view').getByRole('radio', { name: 'মাস' }).click();
  await expect(admin).toHaveURL(/view=month/);
  const grid = admin.getByTestId('staff-month-table');
  await expect(cell(grid, 'নাসরিন আক্তার', FROM)).toHaveText('ছু');
  await expect(cell(grid, 'নাসরিন আক্তার', TO)).toHaveText('ছু');
  await grid.getByRole('button', { name: 'নাসরিন আক্তার-এর এই মাস' }).click();
  await expect(admin.getByTestId('staff-peek-leave')).toContainText('নৈমিত্তিক ছুটি');

  // ── Nasrin sees it approved ──
  await teacher.goto('/leave');
  const approved = teacher.getByTestId('leave-application').filter({ hasText: REASON });
  await expect(approved).toHaveAttribute('data-status', 'APPROVED');
  await expect(approved).toContainText('অনুমোদিত');
  await expect(approved).toContainText('রফিকুল ইসলাম অনুমোদন করেছেন');
  await expect(approved).toContainText('নতুন');
  await expect(
    teacher.getByTestId('leave-balance').filter({ hasText: 'নৈমিত্তিক ছুটি' }),
  ).toContainText('১০ দিনের মধ্যে ৮ দিন বাকি');
  // The leave has started: she can no longer ask to cancel it.
  await expect(approved.getByTestId('leave-action-requestCancel')).toHaveCount(0);
  await expectClean(teacher, 'my leave approved 390');

  await teacherContext.close();
  await adminContext.close();
});
