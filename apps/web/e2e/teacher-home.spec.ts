import { expect, test } from '@playwright/test';
import type { MySectionsResponse, MySheet, MyTeaching } from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';

/*
 * The teacher's home (docs/plans/phase1-workload.md, item b), on a phone: Nasrin, class teacher of
 * 6 ক, who teaches its Bangla and Maths. Her class with its students and today's register, each
 * subject with its diary (and its marks when a sheet is open), and the day's buttons. Earlier
 * specs take registers and enter marks, so what is expected is read through the API first.
 */

test("a teacher's home at 390 px: my class, my subjects and the day's buttons", async ({
  page,
}) => {
  const token = await apiLogin(DEMO.shaplaTeacher);
  const [mine, sections, sheets] = await Promise.all([
    api<MyTeaching>(token, '/staff/me/teaching'),
    api<MySectionsResponse>(token, '/attendance/my-sections'),
    api<MySheet[]>(token, '/exams/my-sheets'),
  ]);
  expect(mine.classTeacherOf).toHaveLength(1);
  expect(mine.subjects.length).toBeGreaterThanOrEqual(2);
  const myClass = mine.classTeacherOf[0]!;
  const register = sections.sections.find((s) => s.id === myClass.section.id)!;
  const open = sheets.filter((s) => s.status === 'DRAFT' && s.total > 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await passwordLogin(page, DEMO.shaplaTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);
  const card = page.getByTestId('teacher-home');
  await expect(card.getByRole('heading', { name: 'আমার পাঠদান' })).toBeVisible();

  // My class: 6 ক, its students and today's register.
  const cls = card.getByTestId('teacher-class');
  await expect(cls).toHaveCount(1);
  await expect(cls).toContainText('ক');
  await expect(cls.getByTestId('teacher-class-register')).toHaveText(
    register.sessions.length > 0
      ? 'নেওয়া হয়েছে'
      : sections.nonWorkingDay
        ? 'ছুটির দিন'
        : 'নেওয়া হয়নি',
  );

  // My subjects: each with its diary, and its marks only when a sheet is open.
  await expect(card.getByTestId('teacher-subject')).toHaveCount(mine.subjects.length);
  await expect(card.getByTestId('teacher-subject-diary').first()).toHaveAttribute(
    'href',
    `/diary?section=${mine.subjects[0]!.section.id}`,
  );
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
  await expect(card.getByTestId('teacher-diary')).toHaveAttribute('href', '/diary');
  await expect(card.getByTestId('teacher-message-guardians')).toHaveAttribute(
    'href',
    `/diary?section=${myClass.section.id}`,
  );

  // Taking attendance opens the class's register.
  await cls.getByTestId('teacher-take-attendance').click();
  await expect(page).toHaveURL(new RegExp(`/attendance\\?section=${myClass.section.id}`));
});
