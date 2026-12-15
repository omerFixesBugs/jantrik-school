import { expect, test, type Page } from '@playwright/test';
import type { MeContext, MySectionsResponse, MySheet, MyTeaching } from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

/*
 * The teacher's home (docs/plans/phase1-workload.md, item b), on a phone: Nasrin, class teacher of
 * 6 ক, who teaches its Bangla and Maths. Her class with its students and today's register, each
 * subject with its diary (and its marks when a sheet is open), and the day's buttons. Earlier
 * specs take registers and enter marks, so what is expected is read through the API first.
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

test("a teacher's home at 390 px: my class, my subjects and the day's buttons", async ({
  page,
}) => {
  const token = await apiLogin(DEMO.shaplaTeacher);
  const [me, mine, sections, sheets] = await Promise.all([
    api<MeContext>(token, '/me/context'),
    api<MyTeaching>(token, '/staff/me/teaching'),
    api<MySectionsResponse>(token, '/attendance/my-sections'),
    api<MySheet[]>(token, '/exams/my-sheets'),
  ]);
  expect(mine.classTeacherOf).toHaveLength(1);
  expect(mine.subjects.length).toBeGreaterThanOrEqual(2);
  const myClass = mine.classTeacherOf[0]!;
  const register = sections.sections.find((s) => s.id === myClass.section.id)!;
  const taken = register.sessions.length > 0;
  const open = sheets.filter((s) => s.status === 'DRAFT' && s.total > 0);
  // The diary is its own module (DIARY): its buttons show only where it is on.
  const diaryOn = me.modules.includes('DIARY');

  await page.setViewportSize({ width: 390, height: 844 });
  await passwordLogin(page, DEMO.shaplaTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);
  const card = page.getByTestId('teacher-home');
  await expect(card.getByRole('heading', { name: 'আমার পাঠদান' })).toBeVisible();

  // My class: 6 ক, its students and today's register (one a day in DAILY mode).
  const cls = card.getByTestId('teacher-class');
  await expect(cls).toHaveCount(1);
  await expect(cls).toContainText('ক');
  if (sections.mode === 'DAILY') {
    await expect(cls.getByTestId('teacher-class-register')).toHaveText(
      taken ? 'নেওয়া হয়েছে' : sections.nonWorkingDay ? 'ছুটির দিন' : 'নেওয়া হয়নি',
    );
  } else {
    await expect(cls.getByTestId('teacher-class-register')).toHaveCount(0);
  }

  // My subjects: each with its diary, and its marks only when a sheet is open.
  await expect(card.getByTestId('teacher-subject')).toHaveCount(mine.subjects.length);
  if (diaryOn) {
    await expect(card.getByTestId('teacher-subject-diary').first()).toHaveAttribute(
      'href',
      `/diary?section=${mine.subjects[0]!.section.id}`,
    );
  } else {
    await expect(card.getByTestId('teacher-subject-diary')).toHaveCount(0);
  }
  const withSheet = mine.subjects.filter((x) =>
    open.some((s) => s.section.id === x.section.id && s.subject.id === x.subject.id),
  );
  await expect(card.getByTestId('teacher-subject-marks')).toHaveCount(withSheet.length);

  // The day's buttons: marks (the one open sheet, else the list), the diary, and guardians
  // through the class's diary (TH-1).
  await expect(card.getByTestId('teacher-enter-marks')).toHaveAttribute(
    'href',
    open.length === 1
      ? `/exams/${open[0]!.exam.id}/sheet?subject=${open[0]!.examSubjectId}&section=${open[0]!.section.id}`
      : '/exams#my-sheets',
  );
  if (diaryOn) {
    await expect(card.getByTestId('teacher-diary')).toHaveAttribute('href', '/diary');
    await expect(card.getByTestId('teacher-message-guardians')).toHaveAttribute(
      'href',
      `/diary?section=${myClass.section.id}`,
    );
  } else {
    await expect(card.getByTestId('teacher-diary')).toHaveCount(0);
    await expect(card.getByTestId('teacher-message-guardians')).toHaveCount(0);
  }

  // The whole teacher dashboard on a phone, and on a narrow one with the longer English words.
  await expectClean(page, 'teacher dashboard bn 390');
  await page.setViewportSize({ width: 320, height: 780 });
  await expectClean(page, 'teacher dashboard bn 320');
  await page.context().addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: page.url() }]);
  await page.reload();
  await expect(card.getByRole('heading', { name: 'My teaching' })).toBeVisible();
  await expectClean(page, 'teacher dashboard en 320');
  await page.context().addCookies([{ name: 'NEXT_LOCALE', value: 'bn', url: page.url() }]);
  await page.reload();
  await expect(card.getByRole('heading', { name: 'আমার পাঠদান' })).toBeVisible();

  // Taking attendance (or opening today's register) leads to the class's register; on a day off
  // a register not taken is blocked for a teacher, so there is no button.
  const button = cls.getByTestId('teacher-take-attendance');
  if (taken || !sections.nonWorkingDay) {
    await button.click();
    await expect(page).toHaveURL(new RegExp(`/attendance\\?section=${myClass.section.id}`));
  } else {
    await expect(button).toHaveCount(0);
  }
});
