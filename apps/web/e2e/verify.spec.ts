import { expect, test } from '@playwright/test';
import type {
  DocumentTemplateDetail,
  IdCardIssueResult,
  IssuedDocumentDetail,
  IssuedDocumentPrint,
  SetupSection,
  StudentsPage,
} from '@jantrik/shared';
import { DEMO, api, apiLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// The public document verification page (sprint 1 P9a), on a phone, in Bangla, with no sign-in:
// a valid card's QR address shows VALID with the institute's registered name, a Bangla-digit date
// and the ASCII serial; a revoked one REVOKED; a made-up code "not found"; /v takes the code typed
// in lower case with spaces; the language switch; no-referrer and noindex; no session restored;
// no photo, date of birth or phone anywhere on the page. The owner's token (one sign-in) only
// prepares the cards through the API.

test('anyone checks a document by its QR code, and sees only what proves it', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const token = await apiLogin(DEMO.aloOwner);
  const template = await api<DocumentTemplateDetail>(token, '/documents/templates', {
    method: 'POST',
    json: { presetKey: 'id-card-portrait-bn' },
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const me = await api<{ academicYear: { id: string } }>(token, '/me/context');
    const sections = await api<SetupSection[]>(
      token,
      `/setup/sections?academicYearId=${me.academicYear.id}`,
    );
    const batch = sections.find((s) => s.name.startsWith('HSC Batch'))!;
    const students = await api<StudentsPage>(token, `/students?sectionId=${batch.id}`);
    const [a, b] = students.items;
    const issued = await api<IdCardIssueResult>(token, '/documents/id-cards/issue', {
      method: 'POST',
      json: { templateId: template.id, studentIds: [a!.id, b!.id], replace: true },
    });
    const print = (documentId: string) =>
      api<IssuedDocumentPrint>(token, `/documents/issued/${documentId}/print`, { method: 'POST' });
    const valid = await print(issued.issued[0]!.documentId);
    const toRevoke = await print(issued.issued[1]!.documentId);
    await api<IssuedDocumentDetail>(token, `/documents/issued/${toRevoke.id}/revoke`, {
      method: 'POST',
      json: { reason: 'LOST', note: 'গোপন মন্তব্য' },
    });
    const path = (url: string) => new URL(url).pathname;

    const page = await context.newPage();
    const refreshes: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/auth/refresh')) refreshes.push(r.url());
    });

    // ── A valid card ──
    const response = await page.goto(path(valid.verifyUrl));
    expect(response!.headers()['referrer-policy']).toBe('no-referrer');
    expect(response!.headers()['x-robots-tag']).toMatch(/noindex/);
    // Never framed by another site (review of #56, 8).
    expect(response!.headers()['x-frame-options']).toBe('DENY');
    expect(response!.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    const result = page.getByTestId('verify-result');
    await expect(result).toHaveAttribute('data-status', 'VALID');
    await expect(page.getByTestId('verify-status')).toHaveText('বৈধ');
    await expect(result).toContainText(DEMO.aloName);
    await expect(result).toContainText(valid.serial);
    expect(valid.serial).toMatch(/^ID-2026-\d{4}$/);
    // The issue date in Bangla digits (E2E_TODAY: 21 October 2026).
    await expect(result).toContainText('২১ অক্টোবর, ২০২৬');
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/\+?880|01[3-9]\d{8}|2014|জন্ম/);
    await expect(page.locator('main img')).toHaveCount(0);
    await expect(page.getByText('গোপন মন্তব্য')).toHaveCount(0);
    expect(await findLayoutProblems(page)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath('verify-bn-390.png'), fullPage: true });

    // The language switch.
    await page.getByTestId('language-toggle').click();
    await expect(page.getByTestId('verify-status')).toHaveText('Valid');
    await page.getByTestId('language-toggle').click();
    await expect(page.getByTestId('verify-status')).toHaveText('বৈধ');

    // ── A revoked card ──
    await page.goto(path(toRevoke.verifyUrl));
    await expect(page.getByTestId('verify-result')).toHaveAttribute('data-status', 'REVOKED');
    await expect(page.getByTestId('verify-status')).toHaveText('বৈধ নয়');
    await expect(page.getByText('গোপন মন্তব্য')).toHaveCount(0);
    await expect(page.getByText('হারিয়ে গেছে')).toHaveCount(0);

    // ── A made-up code ──
    await page.goto('/v/7KQ2M9XD4HTP0ZRAC1VWE8N3FB');
    await expect(page.getByTestId('verify-not-found')).toBeVisible();

    // ── Typed at /v: lower case, in groups ──
    await page.goto('/v');
    const code = path(valid.verifyUrl).split('/v/')[1]!;
    const typed = code
      .toLowerCase()
      .replace(/(.{4})/g, '$1 ')
      .trim();
    await page.locator('#verify-code').fill(typed);
    await page.getByTestId('verify-submit').click();
    await expect(page).toHaveURL(new RegExp(`/v/${code}$`));
    await expect(page.getByTestId('verify-result')).toHaveAttribute('data-status', 'VALID');
    // Something that is not a code is answered on the page.
    await page.goto('/v');
    await page.locator('#verify-code').fill('not-a-code');
    await page.getByTestId('verify-submit').click();
    await expect(page.getByTestId('verify-bad-code')).toBeVisible();

    expect(refreshes).toEqual([]);
  } finally {
    await api(token, `/documents/templates/${template.id}/archive`, { method: 'POST' });
    await context.close();
  }
});

// After an institute is gone the page says neutrally that it left, never "revoked" (the owner's
// request of 6 Dec 2026). Proposed (decisions-pending.md → Issued papers during and after an exit,
// VX-b and VX-h; review round 1 of #73, SF1): a card built like the not-found one, never "not
// valid" and never green or red, with the registered name. The e2e seed has no
// deleted institute, so the API's answer is mocked; the page is public (no sign-in).
test('a paper of an institute that left Jantrik: a neutral card with its registered name', async ({
  browser,
}) => {
  const name = 'শাপলা উচ্চ বিদ্যালয়';
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    let answered = 0;
    await page.route('**/public/verify/**', async (route) => {
      answered++;
      // Cross-origin (the API's own origin): allowed as the API allows the web app's origin. The
      // page fetches with no credentials, so the origin alone is enough.
      const origin = route.request().headers()['origin'] ?? '*';
      await route.fulfill({
        status: 200,
        headers: {
          'access-control-allow-origin': origin,
          'cache-control': 'no-store',
          vary: 'Origin',
        },
        json: { status: 'INSTITUTE_LEFT', institute: { name } },
      });
    });
    await page.goto('/v/7KQ2M9XD4HTP0ZRAC1VWE8N3FB');

    const card = page.getByTestId('verify-left');
    const neutral = async (heading: string, forbidden: RegExp) => {
      await expect(card).toBeVisible();
      await expect(card.getByRole('heading', { level: 2 })).toHaveText(heading);
      await expect(card.getByTestId('verify-institute')).toHaveText(name);
      await expect(page.getByTestId('verify-status')).toHaveCount(0);
      await expect(page.getByTestId('verify-result')).toHaveCount(0);
      await expect(page.getByTestId('verify-not-found')).toHaveCount(0);
      // Neither the valid card's green nor the revoked card's red (text-destructive,
      // bg-destructive/10, bg-success-soft, text-success), on the card or inside it.
      await expect(card).not.toHaveClass(/destructive|success/);
      await expect(card.locator('[class*="destructive"], [class*="success"]')).toHaveCount(0);
      expect(await page.locator('main').innerText()).not.toMatch(forbidden);
    };

    // Bangla (the default).
    await neutral('এই প্রতিষ্ঠান এখন আর জান্ত্রিক ব্যবহার করে না', /বৈধ নয়|বাতিল|জাল/);
    await expect(card).toContainText('সরাসরি প্রতিষ্ঠানে যোগাযোগ করুন');
    expect(await findLayoutProblems(page)).toEqual([]);
    await page.screenshot({
      path: test.info().outputPath('verify-left-bn-390.png'),
      fullPage: true,
    });

    // English.
    await page.getByTestId('language-toggle').click();
    await neutral('This institute no longer uses Jantrik', /not valid|revoked|invalid|fake/i);
    await expect(card).toContainText('contact the institute directly');
    expect(answered).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
});
