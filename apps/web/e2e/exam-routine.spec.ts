import { expect, test, type Page } from '@playwright/test';
import {
  formatCount,
  formatDate,
  formatWallClock,
  isoWeekday,
  type AttendanceSettings,
  type ExamDetail,
  type ExamListItem,
  type ExamRoutinePreview,
  type IsoDate,
  type SetupAcademicYear,
  type SetupClassLevel,
} from '@jantrik/shared';
import { E2E_TODAY } from '../playwright.config';
import { API_URL, DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Exam tools part 4 (docs/exams.md → Routine generator): Shapla's owner makes the date sheet of a
// test exam in setup (Classes 6 and 9, made here through the API and deleted afterwards, so the
// specs after this one see the demo's exams only). On a 390 px phone they add a 2 pm sitting and
// two papers a day, preview the draft and apply it. The draft is read through the API first with
// the same rules (the same exam and rules always give the same draft), so nothing here depends on
// the demo's class sizes. The owner signs in once.

// December of the suite's year (the demo's holidays include Victory Day, 16 December).
const YEAR = E2E_TODAY.slice(0, 4);
const NAME_EN = 'Test exam (routine spec)';
const START = `${YEAR}-12-01` as IsoDate;
const END = `${YEAR}-12-24` as IsoDate;
const VICTORY_DAY = `${YEAR}-12-16` as IsoDate;
const RULES = { startTimes: ['10:00', '14:00'], papersPerDay: 2 };

/** Nothing clipped or overlapping; every control at least 44 px. */
async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

/** A DELETE straight to the API (it answers 204). */
async function remove(token: string, path: string) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.ok, `DELETE ${path} → ${res.status}`).toBe(true);
}

// A phone: touch targets are checked as a phone sizes them (pointer: coarse).
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

let token: string;
let examId: string | undefined;

test.beforeAll(async () => {
  token = await apiLogin(DEMO.shaplaOwner);
  // An earlier attempt's exam, if that run stopped before its clean-up.
  for (const e of await api<ExamListItem[]>(token, '/exams')) {
    if (e.nameEn === NAME_EN && e.status === 'SETUP') await remove(token, `/exams/${e.id}`);
  }
});

test.afterAll(async () => {
  if (examId) await remove(token, `/exams/${examId}`);
});

test('the owner drafts the date sheet from rules, previews it and applies it', async ({ page }) => {
  test.setTimeout(120_000);
  const year = (await api<SetupAcademicYear[]>(token, '/setup/academic-years')).find(
    (y) => y.startDate <= START && y.endDate >= END,
  )!;
  const levels = await api<SetupClassLevel[]>(token, '/setup/class-levels');
  const classLevelIds = ['CLASS_6', 'CLASS_9'].map((c) => levels.find((l) => l.code === c)!.id);
  const created = await api<ExamDetail>(token, '/exams', {
    method: 'POST',
    json: {
      academicYearId: year.id,
      kind: 'TEST',
      nameBn: 'টেস্ট পরীক্ষা (রুটিন)',
      nameEn: NAME_EN,
      startsOn: START,
      endsOn: END,
      resultMode: 'GPA',
    },
  });
  examId = created.id;
  const exam = await api<ExamDetail>(token, `/exams/${examId}/classes`, {
    method: 'PUT',
    json: { classLevelIds },
  });
  const papers = exam.classes.flatMap((c) => c.subjects);
  expect(papers.length).toBeGreaterThan(0);
  const expected = await api<ExamRoutinePreview>(token, `/exams/${examId}/routine/preview`, {
    method: 'POST',
    json: RULES,
  });
  expect(expected.unplaced).toEqual([]);
  expect(expected.slots).toHaveLength(papers.length);
  expect(expected.examDays).not.toContain(VICTORY_DAY);

  // ── The setup tab: no paper has a date yet ──
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto(`/exams/${examId}?tab=setup`);
  const card = page.getByTestId('exam-routine');
  await expect(card.getByTestId('routine-unscheduled')).toContainText(
    formatCount(papers.length, 'bn'),
  );
  await expectClean(page, 'the setup tab at 390 px');

  // ── The rules: a second sitting at 2 pm, two papers a day ──
  await card.getByTestId('routine-generate').click();
  const sheet = page.getByTestId('routine-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByTestId('routine-add-time').click();
  await sheet.locator('#routine-time-1').fill('14:00');
  await sheet.locator('#routine-per-day').selectOption('2');
  await expectClean(page, 'the rules at 390 px');

  // ── The preview: every paper placed, each class's date sheet in order ──
  await sheet.getByTestId('routine-preview').click();
  await expect(sheet.getByTestId('routine-summary')).toHaveText(
    `${formatCount(expected.examDays.length, 'bn')}টি পরীক্ষার দিনে ` +
      `${formatCount(papers.length, 'bn')}টির মধ্যে ` +
      `${formatCount(expected.slots.length, 'bn')}টি বিষয় বসেছে।`,
  );
  await expect(sheet.getByTestId('routine-unplaced')).toHaveCount(0);
  await expect(sheet.getByTestId('routine-row')).toHaveCount(expected.slots.length);
  const blocks = sheet.getByTestId('routine-class');
  await expect(blocks).toHaveCount(exam.classes.length);
  for (const [i, c] of exam.classes.entries()) {
    const first = expected.slots.find((s) => c.subjects.some((x) => x.id === s.paperId))!;
    const row = blocks.nth(i).getByTestId('routine-row').first();
    await expect(row).toContainText(formatDate(first.date, 'bn', 'full'));
    await expect(row).toContainText(formatWallClock(first.startTime, 'bn'));
    await expect(row).toContainText(c.subjects.find((x) => x.id === first.paperId)!.subject.nameBn);
  }
  await expectClean(page, 'the preview at 390 px');

  // ── Apply: the sheet closes, and the routine has nothing to flag ──
  await sheet.getByTestId('routine-apply').click();
  await expect(sheet).toHaveCount(0);
  await expect(card.getByTestId('routine-clear')).toBeVisible();
  await expectClean(page, 'the routine set at 390 px');

  // Saved as previewed: no paper on Victory Day or on a weekly off day.
  const settings = await api<AttendanceSettings>(token, '/attendance/settings');
  const saved = await api<ExamDetail>(token, `/exams/${examId}`);
  const slots = new Map(expected.slots.map((s) => [s.paperId, s]));
  for (const p of saved.classes.flatMap((c) => c.subjects)) {
    const slot = slots.get(p.id)!;
    expect({ date: p.examDate, time: p.startTime }).toEqual({
      date: slot.date,
      time: slot.startTime,
    });
    expect(p.examDate).not.toBe(VICTORY_DAY);
    expect(settings.weeklyOffDays).not.toContain(isoWeekday(p.examDate!));
  }
});
