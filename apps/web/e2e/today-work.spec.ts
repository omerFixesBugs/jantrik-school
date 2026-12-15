import { expect, test, type Page } from '@playwright/test';
import {
  todayWork,
  type AdmissionApplicationsSummary,
  type AttendanceTodayReport,
  type ExamsSummary,
  type FeeSummary,
  type MeContext,
  type SmsDailyStatus,
  type StaffLeaveSummary,
  type StudentBirthdays,
  type TodayWorkRow,
} from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';

/*
 * The office's "Today's work" card (docs/plans/phase1-workload.md, item a): the owner sees a row
 * for each kind of pending work the modules' own summaries report, each with its link, at a
 * phone's width and a desk's. Earlier specs change the day's state (registers, dues), so what is
 * expected comes from the same summaries, read through the API.
 */

/** The rows the card should show now, from the API, as the card computes them. */
async function expectedRows(token: string): Promise<TodayWorkRow[]> {
  const me = await api<MeContext>(token, '/me/context');
  const [report, fees, exams, leave, admissions, birthdays, sms] = await Promise.all([
    api<AttendanceTodayReport>(token, '/attendance/reports/today'),
    api<FeeSummary>(token, '/fees/summary'),
    api<ExamsSummary>(token, '/exams/summary'),
    api<StaffLeaveSummary>(token, '/staff-leave/summary'),
    api<AdmissionApplicationsSummary>(token, '/admission/applications/summary'),
    api<StudentBirthdays>(token, `/students/birthdays?date=${me.today}`),
    api<SmsDailyStatus>(token, '/attendance/sms/today'),
  ]);
  return todayWork({
    roles: me.roles,
    today: me.today,
    notTaken: report.nonWorkingDay
      ? []
      : report.sections.filter((s) => !s.register).map((s) => s.section.id),
    overdue: fees.overdue,
    exam: exams.current,
    leaveWaiting: leave.waiting,
    admissions,
    birthdays: birthdays.items.length,
    sms,
  });
}

async function expectCard(page: Page, rows: TodayWorkRow[]) {
  const card = page.getByTestId('today-work');
  await expect(card.getByRole('heading', { name: 'আজকের কাজ' })).toBeVisible();
  for (const row of rows) {
    const item = card.getByTestId(`today-work-${row.kind}`);
    await expect(item).toBeVisible();
    if (row.href) await expect(item).toHaveAttribute('href', row.href);
  }
  // Nothing else: a row with nothing pending is hidden.
  await expect(
    card.locator('[data-testid^="today-work-"]:not([data-testid="today-work-reminder"])'),
  ).toHaveCount(rows.length);
}

test("the owner's Today's work: every pending kind with its link, at 390 and 1366 px", async ({
  page,
}) => {
  const token = await apiLogin(DEMO.shaplaOwner);
  const rows = await expectedRows(token);
  // The demo school always has some: dues past their date, registers not yet taken.
  expect(rows.length).toBeGreaterThan(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expectCard(page, rows);
  const dues = rows.find((r) => r.kind === 'dues');
  if (dues) {
    await expect(page.getByTestId('today-work-reminder')).toHaveAttribute(
      'href',
      '/fees/reminders',
    );
  }

  await page.setViewportSize({ width: 1366, height: 900 });
  await expectCard(page, rows);

  // Following a row: the register list opens at the first section not taken (else the dues).
  const attendance = rows.find((r) => r.kind === 'attendance');
  if (attendance) {
    await page.getByTestId('today-work-attendance').click();
    await expect(page).toHaveURL(/\/attendance\/today#section-[0-9a-f-]{36}$/);
    const id = attendance.href.split('#')[1]!;
    await expect(page.locator(`#${id}`)).toBeInViewport();
  } else {
    await page.getByTestId(`today-work-${rows[0]!.kind}`).click();
    await expect(page).not.toHaveURL(/\/dashboard$/);
  }
});
