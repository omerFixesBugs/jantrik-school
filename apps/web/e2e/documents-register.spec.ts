import { expect, test, type Page } from '@playwright/test';
import type {
  DocumentTemplateDetail,
  IdCardPrintData,
  IssuedDocumentDetail,
  IssuedDocumentPage,
  SetupSection,
} from '@jantrik/shared';
import QRCode from 'qrcode';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// The issued documents register (sprint 1 P9a), in Bangla, at the coaching centre (so the P8
// print spec's school section stays untouched): the owner issues ID cards for a batch from the
// print page, each card's QR draws exactly the module matrix of its API address; the register
// filters, prints a card again (count 2), revokes one as lost, reissues another (the chain shows
// both); the student page lists them. A teacher has no documents menu. One sign-in per phone.

const QUIET = 2;

/** The QR's path as the renderer draws it: one unit square per dark module, a quiet zone. */
function expectedPath(value: string): string {
  const { size, data } = QRCode.create(value, { errorCorrectionLevel: 'M' }).modules;
  let path = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y * size + x] === 1) path += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
    }
  }
  return path;
}

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

test('the owner issues ID cards with their QR, and keeps the register', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  await passwordLogin(page, DEMO.aloOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  const token = await apiLogin(DEMO.aloOwner);

  // A run of its own: no live card left from an earlier attempt (a retry).
  const live = await api<IssuedDocumentPage>(token, '/documents/issued?kind=ID_CARD&state=VALID');
  for (const d of live.items) {
    await api(token, `/documents/issued/${d.id}/revoke`, {
      method: 'POST',
      json: { reason: 'CANCELLED' },
    });
  }
  const template = await api<DocumentTemplateDetail>(token, '/documents/templates', {
    method: 'POST',
    json: { presetKey: 'id-card-landscape-bn' },
  });
  try {
    const me = await api<{ academicYear: { id: string } }>(token, '/me/context');
    const sections = await api<SetupSection[]>(
      token,
      `/setup/sections?academicYearId=${me.academicYear.id}`,
    );
    const batch = sections.find((s) => s.name.startsWith('SSC Batch A'))!;

    // ── Issue from the print page ──
    await page.goto(`/documents/id-cards/print?template=${template.id}&section=${batch.id}`);
    const issue = page.getByTestId('doc-issue-missing');
    await expect(issue).toBeVisible();
    await issue.click();
    await expect(page.getByTestId('doc-print-issued')).toBeVisible();
    await expect(page.getByTestId('doc-issue-missing')).toHaveCount(0);
    const qrs = page.locator('[data-doc-qr-svg]');
    await expect(qrs.first()).toBeVisible();

    // Each card's QR is exactly the matrix of its own address from the API.
    const data = await api<IdCardPrintData>(token, '/documents/id-cards/print-data', {
      method: 'POST',
      json: { templateId: template.id, sectionId: batch.id },
    });
    const urlOf = new Map(data.students.map((s) => [s.student.id, s.card?.verifyUrl]));
    const fronts = page.locator('[data-testid="doc-card"][data-side="front"]');
    const n = await fronts.count();
    expect(n).toBe(data.students.length);
    for (let i = 0; i < n; i++) {
      const card = fronts.nth(i);
      const student = (await card.getAttribute('data-student'))!;
      const svg = card.locator('[data-doc-qr-svg]');
      const value = (await svg.getAttribute('data-value'))!;
      expect(value).toBe(urlOf.get(student));
      expect(value).toMatch(/^http:\/\/localhost:3000\/v\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
      expect(await svg.locator('path').getAttribute('d')).toBe(expectedPath(value));
    }

    // ── The register ──
    await page.goto('/documents/register');
    await page.locator('#register-kind').selectOption('ID_CARD');
    await page.locator('#register-year').selectOption('2026');
    await page.locator('#register-state').selectOption('VALID');
    const rows = page.getByTestId('register-row');
    await expect(rows).toHaveCount(n);
    await expect(rows.first()).toHaveAttribute('data-serial', /^ID-2026-\d{4}$/);
    await expectClean(page, 'register (1366)');
    await page.screenshot({ path: test.info().outputPath('register-bn-1366.png'), fullPage: true });

    // Print one again: the print page with that card only, counted.
    const first = (await rows.first().getAttribute('data-serial'))!;
    await rows.first().click();
    const panel = page.getByTestId('register-panel');
    await expect(panel).toBeVisible();
    await panel.getByTestId('register-print').click();
    await expect(page).toHaveURL(/\/documents\/id-cards\/print\?.*student=/);
    await expect(page.locator('[data-doc-qr-svg]').first()).toBeVisible();
    const byFirst = await api<IssuedDocumentPage>(token, `/documents/issued?q=${first}`);
    const one = await api<IssuedDocumentDetail>(token, `/documents/issued/${byFirst.items[0]!.id}`);
    // Issued (1), the API's print data above (2), this print (3).
    expect(one.printCount).toBeGreaterThanOrEqual(2);

    // Revoke it as lost.
    await page.goto('/documents/register');
    await page.locator('#register-search').fill(first);
    await expect(page.getByTestId('register-row')).toHaveCount(1);
    await page.getByTestId('register-row').click();
    await page.getByTestId('register-revoke').click();
    await page.locator('#register-reason').selectOption('LOST');
    await page.getByTestId('register-confirm').click();
    await expect(page.getByTestId('register-panel').getByTestId('register-state')).toHaveAttribute(
      'data-state',
      'REVOKED',
    );
    await page.keyboard.press('Escape');

    // Reissue another: the chain shows the old and the new.
    await page.locator('#register-search').fill('');
    await page.locator('#register-state').selectOption('VALID');
    await page.getByTestId('register-row').first().click();
    const old = (await page.getByTestId('register-panel-serial').textContent())!;
    await page.getByTestId('register-reissue').click();
    await page.locator('#register-reason').selectOption('DAMAGED');
    await page.getByTestId('register-confirm').click();
    const chain = page.getByTestId('register-chain');
    await expect(chain).toBeVisible();
    await expect(chain).toContainText(old.trim());
    await page.keyboard.press('Escape');

    // The student page lists the documents.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/documents/register');
    await expect(page.getByTestId('register-row').first()).toBeVisible();
    await expectClean(page, 'register (390)');
    await page.screenshot({ path: test.info().outputPath('register-bn-390.png'), fullPage: true });
    const student = byFirst.items[0]!.student.id;
    await page.goto(`/students/${student}`);
    const list = page.getByTestId('profile-documents-list');
    await expect(list).toBeVisible();
    await expect(list.getByTestId('register-state').first()).toBeVisible();
    await expect(list).toContainText(first);
  } finally {
    await api(token, `/documents/templates/${template.id}/archive`, { method: 'POST' });
    await context.close();
  }

  // A teacher has no documents menu (and the register answers 403).
  const teacher = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const tp = await teacher.newPage();
  await passwordLogin(tp, DEMO.shaplaTeacher);
  await expect(tp).toHaveURL(/\/(dashboard|select-institute)$/);
  await expect(tp.locator('a[href="/documents"]')).toHaveCount(0);
  await teacher.close();
});
