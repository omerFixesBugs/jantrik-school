import { expect, test, type Page } from '@playwright/test';
import type {
  DocumentTemplateDetail,
  DocumentTemplateItem,
  ExamCandidateView,
  ExamDetail,
  ExamListItem,
  IssuedDocumentPage,
} from '@jantrik/shared';
import QRCode from 'qrcode';
import { API_URL, DEMO, api, apiLogin, passwordLogin } from './helpers';

// Sprint 1 P9b, Tasks 13 and 14 (docs/documents.md → Admit cards, Marksheets), in Bangla at the
// coaching centre (the school's exams stay as the exams spec expects them): admit cards print two
// per A4 sheet through the institute's own ADMIT_CARD design (a moved logo shows), with the
// student's routine, and no QR; the owner issues a batch's marksheets from the results tab,
// prints them (one A4 page each, a serial and a QR drawing exactly its address), the QR verifies
// on the public page, and one prints again from the register. One sign-in. The designs it adds
// are archived and its marksheets revoked afterwards, and before a retry.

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

const pages = (pdf: string) => pdf.match(/\/Type\s*\/Page[^s]/g)?.length ?? 0;
const A4_PORTRAIT = /\/MediaBox\s*\[\s*0\s+0\s+(594|595)(\.\d+)?\s+(841|842)(\.\d+)?\s*\]/;

async function printPdf(page: Page): Promise<string> {
  await page.emulateMedia({ media: 'print' });
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
  await page.emulateMedia({ media: 'screen' });
  return pdf;
}

test('admit cards and marksheets print through the institute’s designs', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  await passwordLogin(page, DEMO.aloOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  const token = await apiLogin(DEMO.aloOwner);

  /** This spec's marksheets revoked and its designs archived: the seed as other specs know it. */
  const cleanup = async () => {
    const live = await api<IssuedDocumentPage>(
      token,
      '/documents/issued?kind=MARKSHEET&state=VALID',
    );
    for (const d of live.items) {
      await api(token, `/documents/issued/${d.id}/revoke`, {
        method: 'POST',
        json: { reason: 'CANCELLED' },
      });
    }
    for (const kind of ['ADMIT_CARD', 'MARKSHEET']) {
      for (const t of await api<DocumentTemplateItem[]>(
        token,
        `/documents/templates?kind=${kind}`,
      )) {
        await api(token, `/documents/templates/${t.id}/archive`, { method: 'POST' });
      }
    }
  };
  await cleanup();
  try {
    const exams = await api<ExamListItem[]>(token, '/exams');
    const annual = exams.find((e) => e.kind === 'ANNUAL')!;
    const detail = await api<ExamDetail>(token, `/exams/${annual.id}`);
    const examClass = detail.classes[0]!;
    const roster = await api<ExamCandidateView[]>(token, `/exams/${annual.id}/candidates`);
    const section = roster.find((c) => c.classLevelId === examClass.classLevel.id)!.section;

    // ── Admit cards through the institute's own design: a logo moved 20 mm ──
    const admit = await api<DocumentTemplateDetail>(token, '/documents/templates', {
      method: 'POST',
      json: { presetKey: 'admit-card-bn' },
    });
    const logo = admit.front.elements.find((e) => e.id === 'logo')!;
    await api(token, `/documents/templates/${admit.id}`, {
      method: 'PUT',
      json: {
        expectedVersion: admit.version,
        name: admit.name,
        locale: admit.locale,
        page: admit.page,
        orientation: admit.orientation,
        sheet: admit.sheet,
        front: {
          ...admit.front,
          elements: admit.front.elements.map((e) => (e.id === 'logo' ? { ...e, x: e.x + 200 } : e)),
        },
        back: null,
      },
    });
    await api(token, `/documents/templates/${admit.id}/default`, { method: 'POST' });

    await page.goto(`/exams/${annual.id}/admit-cards?section=${section.id}`);
    const cards = page.getByTestId('admit-card');
    await expect(cards.first()).toBeVisible();
    await expect(page.getByTestId('print')).toBeEnabled({ timeout: 30_000 });
    const count = await cards.count();
    expect(count).toBe(
      roster.filter((c) => c.section.id === section.id && c.status === 'ENROLLED').length,
    );
    const first = cards.first();
    // The student's name and roll, the exam, and the routine: one row per paper.
    await expect(first).toContainText(annual.nameBn);
    const routine = first.locator('[data-doc-block="exam_routine"] [data-doc-routine-row]');
    await expect(routine.first()).toBeVisible();
    expect(await routine.count()).toBeLessThanOrEqual(examClass.subjects.length);
    for (const c of roster.filter((r) => r.section.id === section.id && r.status === 'ENROLLED')) {
      const card = page.locator(`[data-testid="admit-card"][data-student="${c.student.id}"]`);
      await expect(card).toContainText(c.student.nameBn ?? c.student.nameEn ?? '');
      if (c.roll !== null) await expect(card).toContainText(String(c.roll));
    }
    // The moved logo, where the design puts it.
    const left = await first
      .locator('[data-doc-image="institute.logo"]')
      .evaluate((el) => (el as HTMLElement).style.left);
    expect(left).toBe(`${(logo.x + 200) / 10}mm`);
    // Never registered: no QR on an admit card (P9-F).
    await expect(page.locator('[data-doc-qr]')).toHaveCount(0);
    // Two to an A4 sheet.
    await expect(page.getByTestId('doc-page')).toHaveCount(Math.ceil(count / 2));
    await page.screenshot({ path: test.info().outputPath('admit-cards-bn-1366.png') });
    const admitPdf = await printPdf(page);
    expect(pages(admitPdf)).toBe(Math.ceil(count / 2));
    expect(admitPdf).toMatch(A4_PORTRAIT);

    // ── Marksheets: issued from the results tab, printed, verified ──
    const design = await api<DocumentTemplateDetail>(token, '/documents/templates', {
      method: 'POST',
      json: { presetKey: 'marksheet-header-bn' },
    });
    await api(token, `/documents/templates/${design.id}/default`, { method: 'POST' });
    await page.goto(`/exams/${annual.id}?tab=results`);
    await page.getByTestId(`marksheets-${examClass.classLevel.code}-${section.name}`).click();
    await expect(page.getByTestId('marksheet-issue-for')).toBeVisible();
    await page.getByTestId('marksheet-issue-submit').click();
    await expect(page.getByTestId('marksheet-issued-count')).toBeVisible();
    const sheets = page.getByTestId('report-card');
    await expect(sheets.first()).toBeVisible();
    await expect(page.getByTestId('print')).toBeEnabled({ timeout: 30_000 });
    const n = await sheets.count();
    expect(n).toBe(count);
    for (let i = 0; i < n; i++) {
      await expect(sheets.nth(i)).toHaveAttribute('data-serial', /^MS-2026-\d{4}$/);
    }
    // Each QR draws exactly its own address's module matrix.
    const svg = sheets.first().locator('[data-doc-qr-svg]');
    const url = (await svg.getAttribute('data-value'))!;
    expect(url).toMatch(/^http:\/\/localhost:3000\/v\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(await svg.locator('path').getAttribute('d')).toBe(expectedPath(url));
    // The design's header and footer around the card's own body.
    await expect(sheets.first().getByTestId('marksheet-header')).toBeVisible();
    await expect(sheets.first().getByTestId('marksheet-footer')).toBeVisible();
    await expect(sheets.first().getByTestId('report-card-subjects')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('marksheets-bn-1366.png') });
    const msPdf = await printPdf(page);
    expect(pages(msPdf)).toBe(n);
    expect(msPdf).toMatch(A4_PORTRAIT);

    // The QR verifies: a valid marksheet, and only the public page's seven fields.
    const code = url.split('/v/')[1]!;
    const answer = await fetch(`${API_URL}/public/verify/${code}`);
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ['classAtIssue', 'institute', 'issuedOn', 'kind', 'serial', 'status', 'student'].sort(),
    );
    expect(body).toMatchObject({ kind: 'MARKSHEET', status: 'VALID' });
    const serial = body['serial'] as string;
    await page.goto(`/v/${code}`);
    await expect(page.getByTestId('verify-result')).toHaveAttribute('data-status', 'VALID');
    await expect(page.getByTestId('verify-result')).toContainText(serial);

    // Printed again from the register: the same serial and QR.
    await page.goto('/documents/register');
    await page.locator('#register-kind').selectOption('MARKSHEET');
    await page.locator('#register-search').fill(serial);
    await expect(page.getByTestId('register-row')).toHaveCount(1);
    await page.getByTestId('register-row').click();
    await page.getByTestId('register-panel').getByTestId('register-print').click();
    await expect(page).toHaveURL(/\/documents\/register\/print\?id=/);
    const again = page.getByTestId('report-card');
    await expect(again).toHaveAttribute('data-serial', serial);
    await expect(again.locator('[data-doc-qr-svg]')).toHaveAttribute('data-value', url);

    // A phone shows the marksheet with its header as a strip above the body.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(again.getByTestId('marksheet-header')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('marksheet-bn-390.png'), fullPage: true });
  } finally {
    await cleanup();
    await context.close();
  }
});
