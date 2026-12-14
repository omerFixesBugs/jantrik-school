import { randomUUID } from 'node:crypto';
import {
  formatDateInput,
  toBanglaDigits,
  type AssessmentSchemeView,
  type ExamDetail,
  type MarkSheetView,
  type SetupAcademicYear,
  type SetupClassLevel,
  type SetupSection,
  type SetupSubject,
} from '@jantrik/shared';
import { expect, test } from '@playwright/test';
import { E2E_TODAY } from '../playwright.config';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';

// Flexible assessment, the happy path end to end (FA1-FA3, docs/exams.md): in the demo coaching
// centre (no other spec gives it a scheme), Mathematics of SSC Batch A gets "class tests 20 + exam
// 80" and its own annual exam (set up through the API, as the setup screens have their own spec).
// On a phone the office adds a class test and enters 15 of 20 for every student; the exam's marks
// (60 %) are entered and locked; at 1366 px the office publishes with no blocker, and the report
// card shows how the marks were made. Of the subject's full marks F (50 in the seed): class tests
// 15/20, worth 15 % of F; the exam 60 % of F, worth 48 % of F; the final 63 % of F.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1366, height: 900 } };
const BATCH = 'SSC Batch A (Sat-Mon-Wed)';

test('a scheme, a class test on a phone, the exam, publish: the report card shows the breakdown', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(180_000);
  // A retry makes its own exam and column, so names never clash with the first try's.
  const n = ['১', '২', '৩'][testInfo.retry] ?? '৪';
  const owner = await apiLogin(DEMO.aloOwner);
  const year = (await api<SetupAcademicYear[]>(owner, '/setup/academic-years')).find(
    (y) => y.isCurrent,
  )!;
  const class10 = (await api<SetupClassLevel[]>(owner, '/setup/class-levels')).find(
    (c) => c.code === 'CLASS_10',
  )!;
  const math = (
    await api<SetupSubject[]>(owner, `/setup/subjects?classLevelId=${class10.id}`)
  ).find((s) => s.code === 'MATH')!;
  const batch = (
    await api<SetupSection[]>(owner, `/setup/sections?academicYearId=${year.id}`)
  ).find((s) => s.classLevelId === class10.id && s.name === BATCH)!;

  // The scheme (one term, "annual": class tests 20 from 4 planned, averaged; the exam 80). A
  // retry keeps the first try's: once an exam is published with it, it is locked.
  const assigned = await api<{ assignments: { subjectId: string | null }[] }>(
    owner,
    `/assessment/assignments?academicYearId=${year.id}`,
  );
  if (!assigned.assignments.some((x) => x.subjectId === math.id)) {
    const scheme = await api<AssessmentSchemeView>(owner, '/assessment/schemes', {
      method: 'POST',
      json: { presetKey: 'ct20-exam80' },
    });
    await api(owner, '/assessment/assignments', {
      method: 'PUT',
      json: {
        academicYearId: year.id,
        classLevelId: class10.id,
        subjectId: math.id,
        schemeId: scheme.id,
      },
    });
  }
  // Its annual exam: Mathematics only, bound to the scheme's term.
  const created = await api<ExamDetail>(owner, '/exams', {
    method: 'POST',
    json: {
      academicYearId: year.id,
      kind: 'ANNUAL',
      nameBn: `বার্ষিক মূল্যায়ন ${n}`,
      nameEn: `Annual assessment ${n}`,
      startsOn: E2E_TODAY,
      endsOn: E2E_TODAY,
      resultMode: 'MARKS',
    },
  });
  const withClass = await api<ExamDetail>(owner, `/exams/${created.id}/classes`, {
    method: 'PUT',
    json: { classLevelIds: [class10.id] },
  });
  const examClassId = withClass.classes[0]!.id;
  await api(owner, `/exams/${created.id}/classes/${examClassId}/subjects`, {
    method: 'PUT',
    json: { subjectIds: [math.id] },
  });
  const exam = await api<ExamDetail>(owner, `/exams/${created.id}/open`, { method: 'POST' });
  await api(owner, `/exams/${exam.id}/classes/${examClassId}/assessment-term`, {
    method: 'PUT',
    json: { termKey: 'annual' },
  });

  // ── The office on a phone: a class test, 15 of 20 for everyone ──
  const phone = await (
    await browser.newContext({ ...PHONE, baseURL, locale: 'bn-BD', timezoneId: 'Asia/Dhaka' })
  ).newPage();
  await passwordLogin(phone, DEMO.aloOwner);
  await expect(phone).toHaveURL(/\/dashboard$/);
  await phone.goto(`/exams/assessments?section=${batch.id}&subject=${math.id}`);
  const grid = phone.getByTestId('assessment-grid');
  await grid.getByTestId('assessment-new-column').click();
  const dialog = phone.getByTestId('assessment-column-dialog');
  const title = `শ্রেণি পরীক্ষা ${n}`;
  await dialog.locator('#assessment-title').fill(title);
  await dialog.locator('#assessment-held-on').fill(formatDateInput(E2E_TODAY, 'bn'));
  await expect(dialog.locator('#assessment-full-marks')).toHaveValue('২০');
  await dialog.getByTestId('assessment-column-save').click();
  await expect(dialog).toHaveCount(0);
  await grid.getByTestId('assessment-column').filter({ hasText: title }).click();
  const entry = phone.getByTestId('column-entry');
  const inputs = entry.getByTestId('column-input');
  await expect(inputs.first()).toBeVisible();
  const students = await inputs.count();
  expect(students).toBeGreaterThan(0);
  for (let i = 0; i < students; i += 1) await inputs.nth(i).fill('১৫');
  await entry.getByTestId('column-save').click();
  await expect(entry.getByTestId('sync-state')).toHaveAttribute('data-sync', 'saved', {
    timeout: 15_000,
  });
  await phone.context().close();

  // ── The exam's marks: 60 of 100 for everyone, submitted and locked (the exams spec covers the
  // screens of mark entry) ──
  const examSubject = exam.classes[0]!.subjects.find((s) => s.subject.id === math.id)!;
  const examSubjectId = examSubject.id;
  const F = examSubject.fullMarks;
  const sheet = await api<MarkSheetView>(
    owner,
    `/exams/sheets?examSubjectId=${examSubjectId}&sectionId=${batch.id}`,
  );
  expect(sheet.students).toHaveLength(students);
  await api(owner, '/exams/sheets', {
    method: 'PUT',
    json: {
      examSubjectId,
      sectionId: batch.id,
      submissionId: randomUUID(),
      baseVersion: sheet.sheet.version,
      action: 'SUBMIT',
      entries: sheet.students.flatMap((st) =>
        sheet.examSubject.components.map((c) => ({
          studentId: st.studentId,
          key: c.key,
          value: String((c.fullMarks * 3) / 5),
        })),
      ),
    },
  });
  await api(owner, `/exams/${exam.id}/classes/${examClassId}/lock-all`, { method: 'POST' });

  // ── The office at 1366 px: no blocker, publish, the report card's breakdown ──
  const desk = await (
    await browser.newContext({ ...DESK, baseURL, locale: 'bn-BD', timezoneId: 'Asia/Dhaka' })
  ).newPage();
  await passwordLogin(desk, DEMO.aloOwner);
  await expect(desk).toHaveURL(/\/dashboard$/);
  await desk.goto(`/exams/${exam.id}?tab=results`);
  await expect(desk.getByTestId('publish-CLASS_10')).toBeVisible();
  await expect(desk.getByTestId('blockers-CLASS_10')).toHaveCount(0);
  await desk.getByTestId('publish-CLASS_10').click();
  await desk.getByTestId('publish-confirm').click();
  await expect(desk.getByTestId('publish-CLASS_10')).toContainText('আবার প্রকাশ');

  await desk.getByTestId(`report-cards-CLASS_10-${BATCH}`).click();
  const cards = desk.getByTestId('report-card');
  await expect(cards).toHaveCount(students);
  const breakdown = desk.getByTestId('scheme-breakdowns').first();
  await expect(breakdown).toBeVisible();
  const bn = (n: number) => toBanglaDigits(String(n));
  await expect(breakdown).toContainText('১৫/২০');
  // The exam: 60 % of F, worth 80 % of it (48 % of F); the final 63 % of F.
  await expect(breakdown).toContainText(`${bn((F * 3) / 5)}/${bn(F)}`);
  await expect(breakdown).toContainText(`${bn((F * 48) / 100)}/${bn((F * 4) / 5)}`);
  await expect(breakdown).toContainText(`${bn((F * 63) / 100)}/${bn(F)}`);
  await desk.context().close();
});
