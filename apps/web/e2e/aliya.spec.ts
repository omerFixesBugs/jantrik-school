import {
  formatHijriDate,
  type ExamDetail,
  type ExamListItem,
  type SetupSection,
} from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { E2E_TODAY } from '../playwright.config';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Aliya madrasa support (docs/aliya.md): the demo Aliya madrasa (aliya-madrasa,
// docs/demo-accounts.md) comes from the ALIYA template, which is data only. Its classes run from
// Ibtedayi to Alim with Arabic names, it shows the Hijri date from its type, and দশম শ্রেণি's
// half-yearly is published in GPA mode: Arabic's 1st and 2nd paper as one subject, the 4th
// subject, a capped 5.00. The owner signs in once for the file (a password sign-in; no OTP).

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test('an Aliya madrasa in bn at 390 px: classes to Alim, a Dakhil GPA report card', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  // The published half-yearly of দশম শ্রেণি and its section, read through the API as the owner.
  const owner = await apiLogin(DEMO.aliyaOwner);
  const exams = await api<ExamListItem[]>(owner, '/exams');
  const half = exams.find((e) => e.kind === 'HALF_YEARLY')!;
  const detail = await api<ExamDetail>(owner, `/exams/${half.id}`);
  const examClass = detail.classes.find((c) => c.classLevel.code === 'CLASS_10')!;
  const sections = await api<SetupSection[]>(
    owner,
    `/setup/sections?academicYearId=${half.academicYearId}`,
  );
  const sectionId = sections.find((s) => s.classLevelId === examClass.classLevel.id)!.id;

  const context = await browser.newContext({
    ...PHONE,
    baseURL,
    locale: 'bn-BD',
    timezoneId: 'Asia/Dhaka',
  });
  const page = await context.newPage();
  await passwordLogin(page, DEMO.aliyaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  // The Hijri date from the type's default (no calendar setting saved).
  await expect(page.getByTestId('dashboard-hero').getByTestId('hijri-date')).toHaveText(
    formatHijriDate(E2E_TODAY, 0, 'bn')!,
  );

  // Ibtedayi 1–5, Dakhil 6–10 and Alim 1st and 2nd year, each with its Arabic name.
  await page.goto('/setup/classes');
  await expect(page.getByTestId('class-row')).toHaveCount(12);
  const alim = page.getByTestId('class-row').filter({ hasText: 'আলিম ১ম বর্ষ' });
  await expect(alim.getByTestId('arabic-name')).toHaveText('العالم - السنة الأولى');
  await expect(alim.getByTestId('arabic-name')).toHaveAttribute('dir', 'rtl');
  await expectClean(page, 'classes 390');

  // Roll 1's report card: Arabic with its Arabic name and both papers, the 4th subject, GPA 5.00.
  await page.goto(`/exams/${half.id}/report-cards?section=${sectionId}`);
  const card = page.getByTestId('report-card').filter({ hasText: 'ফাতেমা তুজ জোহরা' });
  const row = (subject: string) =>
    card.getByTestId('report-card-subjects').getByRole('row').filter({ hasText: subject });
  const arabic = row('আরবি');
  await expect(arabic.getByTestId('arabic-name')).toHaveText('اللغة العربية');
  await expect(arabic).toContainText('১ম পত্র');
  await expect(arabic).toContainText('২য় পত্র');
  // Higher Maths is her 4th subject.
  await expect(row('উচ্চতর গণিত')).toContainText('৪র্থ বিষয়');
  await expect(card.getByTestId('report-card-summary')).toContainText('৫.০০ (A+)');
  await expectClean(page, 'report card 390');
  await context.close();
});
