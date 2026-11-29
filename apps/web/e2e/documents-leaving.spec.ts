import { expect, test, type Page } from '@playwright/test';
import {
  formatTaka,
  type DocumentTemplateItem,
  type IssuedDocumentPage,
  type PublicVerification,
  type SetupClassLevel,
  type TcCheck,
} from '@jantrik/shared';
import { API_URL, DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Transfer certificates and testimonials (sprint 1 P9b, Task 15), in Bangla, at the Bangla school
// (its own TC and testimonial presets, drafts). A student of its own is admitted for this run
// (class 9, so the institute's fees give them dues; nobody else's numbers change): the owner
// issues the TC from the student page; the dues step shows the balance in Bangla digits and
// refuses to go on without a reason; with one, the TC prints with its ASCII serial and the QR,
// which verifies; the student page shows them as left. A testimonial typed with Bangla digits
// prints the GPA as ৫.০০. One browser sign-in (password) and one API token for the owner.

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

/** A mobile no other run has (the guardian of this run's student). */
const phone = () => `0179${String(Date.now()).slice(-7)}`;

test('the owner issues a TC with dues and a testimonial, and prints them', async ({ browser }) => {
  test.setTimeout(180_000);
  const token = await apiLogin(DEMO.shaplaOwner);

  // The school's TC and testimonial designs (drafts, from the presets), once.
  for (const [kind, presetKey] of [
    ['TC', 'tc-bn'],
    ['TESTIMONIAL', 'testimonial-bn'],
  ] as const) {
    const have = await api<DocumentTemplateItem[]>(token, `/documents/templates?kind=${kind}`);
    if (have.length === 0) {
      await api(token, '/documents/templates', { method: 'POST', json: { presetKey } });
    }
  }

  // This run's student: class 9, admitted today (the tuition and the admission fee fall due).
  const me = await api<{ academicYear: { id: string } }>(token, '/me/context');
  const nine = (await api<SetupClassLevel[]>(token, '/setup/class-levels')).find(
    (c) => c.code === 'CLASS_9',
  )!;
  const student = await api<{ id: string; studentCode: string }>(token, '/students', {
    method: 'POST',
    json: {
      nameBn: 'ছাড়পত্র পরীক্ষার্থী',
      nameEn: 'Leaving Test',
      guardians: [{ phone: phone(), relation: 'FATHER', isPrimary: true, nameBn: 'অভিভাবক' }],
      enrolment: { academicYearId: me.academicYear.id, classLevelId: nine.id },
    },
  });
  const check = await api<TcCheck>(token, `/documents/tc/check?studentId=${student.id}`);
  expect(check.balance?.paisa ?? 0).toBeGreaterThan(0);
  const owed = check.balance!.paisa;

  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  try {
    // ── The TC, from the student page ──
    await page.goto(`/students/${student.id}`);
    await page.getByTestId('profile-issue-tc').click();
    await expect(page).toHaveURL(/\/documents\/tc\/new\?studentId=/);
    await expect(page.getByTestId('leaving-draft')).toBeVisible();

    // Leaving: transferred today (the default), with a reason.
    await expect(page.getByTestId('tc-step-leaving')).toBeVisible();
    await page.locator('#tc-reason').fill('অভিভাবকের বদলি');
    await page.getByTestId('tc-next').click();

    // Details: the last class is filled in from the enrolment.
    await expect(page.getByTestId('tc-step-details')).toBeVisible();
    await expect(page.locator('#tc-last-class')).toHaveValue('নবম শ্রেণি');
    await page.locator('#tc-conduct').fill('সন্তোষজনক');
    await page.getByTestId('tc-next').click();

    // Dues: the balance in Bangla digits; no going on without a reason of 10 characters.
    await expect(page.getByTestId('tc-step-dues')).toBeVisible();
    await expect(page.getByTestId('tc-dues-balance')).toContainText(formatTaka(owed, 'bn'));
    await expect(page.getByTestId('tc-dues-balance')).not.toContainText(/[0-9]/);
    await expect(page.getByTestId('tc-dues-warning')).toBeVisible();
    await expectClean(page, 'TC dues (1366)');
    const next = page.getByTestId('tc-next');
    await expect(next).toBeDisabled();
    await page.locator('#tc-dues-reason').fill('পরে দেবে');
    await expect(next).toBeDisabled();
    await page.locator('#tc-dues-reason').fill('অভিভাবক লিখিতভাবে পরে পরিশোধের অঙ্গীকার করেছেন');
    await expect(next).toBeEnabled();
    await next.click();

    // Preview, then issue: the paper with its ASCII serial and the QR.
    await expect(page.getByTestId('tc-step-preview')).toBeVisible();
    await expect(page.locator('[data-doc-qr-svg]')).toHaveCount(0);
    await page.getByTestId('tc-issue').click();
    await expect(page.getByTestId('leaving-issued')).toBeVisible();
    const card = page.getByTestId('doc-card').first();
    await expect(card).toHaveAttribute('data-serial', /^TC-2026-\d{4}$/);
    const serial = (await card.getAttribute('data-serial'))!;
    await expect(card).toContainText(serial);
    // The paper does not claim the dues were paid.
    await expect(card).not.toContainText('সকল পাওনা পরিশোধিত');
    const qr = card.locator('[data-doc-qr-svg]');
    await expect(qr).toBeVisible();
    const url = (await qr.getAttribute('data-value'))!;
    expect(url).toMatch(/\/v\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    await expect(page.getByTestId('print')).toBeEnabled();
    await page.screenshot({ path: test.info().outputPath('tc-bn-1366.png'), fullPage: true });

    // The QR verifies as VALID (the student has left).
    const res = await fetch(`${API_URL}/public/verify/${url.split('/v/')[1]}`);
    expect(res.status).toBe(200);
    const answer = (await res.json()) as PublicVerification;
    expect(answer).toMatchObject({ kind: 'TC', serial, status: 'VALID' });

    // The student page shows them as left, with the TC in their documents.
    await page.goto(`/students/${student.id}`);
    await expect(page.getByTestId('left-notice')).toContainText('বদলি');
    await expect(page.getByTestId('profile-documents-list')).toContainText(serial);

    // ── A testimonial typed with Bangla digits, at 390 px ──
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('profile-issue-testimonial').click();
    await expect(page).toHaveURL(/\/documents\/testimonials\/new\?studentId=/);
    await page.locator('#tm-exam').fill('মাধ্যমিক স্কুল সার্টিফিকেট');
    await page.locator('#tm-board').fill('ঢাকা');
    await page.locator('#tm-roll').fill('১২৩৪৫৬');
    await page.locator('#tm-registration').fill('২০২৪১২৩৪৫৬');
    await page.locator('#tm-session').fill('২০২৪-২০২৫');
    await page.locator('#tm-year').fill('২০২৬');
    await page.locator('#tm-gpa').fill('৫.০০');
    await page.locator('#tm-conduct').fill('ভালো');
    await expectClean(page, 'testimonial form (390)');
    await page.screenshot({
      path: test.info().outputPath('testimonial-bn-390.png'),
      fullPage: true,
    });
    await page.getByTestId('tm-next').click();
    await page.getByTestId('tm-issue').click();
    await expect(page.getByTestId('leaving-issued')).toBeVisible();
    const paper = page.getByTestId('doc-card').first();
    await expect(paper).toHaveAttribute('data-serial', /^TM-2026-\d{4}$/);
    await expect(paper).toContainText('জিপিএ ৫.০০');
    await expect(paper).toContainText('২০২৬ সালে');
    await expect(paper.locator('[data-doc-qr-svg]')).toBeVisible();

    // ── Print the TC again from the register (counted, the same QR) ──
    const listed = await api<IssuedDocumentPage>(token, `/documents/issued?q=${serial}`);
    await page.goto('/documents/register');
    await page.locator('#register-search').fill(serial);
    await expect(page.getByTestId('register-row')).toHaveCount(1);
    await page.getByTestId('register-row').click();
    await page.getByTestId('register-print').click();
    await expect(page).toHaveURL(/\/documents\/register\/print\?id=/);
    const again = page.getByTestId('doc-card').first();
    await expect(again).toHaveAttribute('data-serial', serial);
    await expect(again.locator('[data-doc-qr-svg]')).toHaveAttribute('data-value', url);
    await page.screenshot({ path: test.info().outputPath('tc-bn-390.png'), fullPage: true });
    const after = await api<IssuedDocumentPage>(token, `/documents/issued?q=${serial}`);
    expect(after.items[0]!.printCount).toBe(listed.items[0]!.printCount + 1);
  } finally {
    await context.close();
  }
});
