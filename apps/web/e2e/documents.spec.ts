import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type {
  DocumentTemplateDetail,
  IdCardPrintData,
  SetupClassLevel,
  SetupSection,
  StudentsPage,
} from '@jantrik/shared';
import { DEMO, api, apiLogin, apiUploadPhoto, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Documents (sprint 1 P8a), in Bangla: the owner adds the landscape ID card preset and prints
// class 6 section ক on A4 sheets and on CR80 cards. Exact sizes in print emulation, fronts and
// backs interleaved with the backs mirrored, crop marks, the Print button waiting for photos, a
// template's markup printed as text, Bangla digits in dates and ASCII in identifiers, the Bangla
// face. A teacher has no documents. One sign-in per phone (the owner's page is resized for 390 px).

const PX_PER_MM = 96 / 25.4;
const MARKUP = '<img src=x onerror=alert(1)>';

async function expectClean(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
}

/** The fonts Chromium drew an element's text with (CDP), as numerals.spec.ts does. */
async function fontsOf(page: Page, selector: string): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    return fonts.map((f) => f.familyName);
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

test('the owner prints ID cards from a preset: exact CR80 pages or A4 sheets, front and back', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const dialogs: string[] = [];
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  const token = await apiLogin(DEMO.shaplaOwner);
  const cleanups: (() => Promise<unknown>)[] = [];

  try {
    // ── Add the preset ──
    await page.goto('/documents');
    const preset = page.getByTestId('document-preset-id-card-landscape-bn');
    await expect(preset).toBeVisible();
    // The coaching-only and every-type presets of a Bangla school: its TC and testimonial too.
    await expect(page.getByTestId('document-preset-tc-bn')).toBeVisible();
    await expect(page.getByTestId('document-preset-tc-en')).toHaveCount(0);
    const before = await page.getByTestId('document-template-row').count();
    await preset.getByTestId('document-use-preset').click();
    await expect(page.getByTestId('document-template-row')).toHaveCount(before + 1);
    await expectClean(page, 'documents (1366)');
    await page.screenshot({
      path: test.info().outputPath('documents-bn-1366.png'),
      fullPage: true,
    });

    // The newest ID card template; its title is made markup (saved through the API).
    const templates = await api<{ id: string; kind: string; createdAt?: string }[]>(
      token,
      '/documents/templates?kind=ID_CARD',
    );
    const detailOf = (id: string) =>
      api<DocumentTemplateDetail>(token, `/documents/templates/${id}`);
    const all = await Promise.all(templates.map((x) => detailOf(x.id)));
    const template = all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!;
    cleanups.push(() =>
      api(token, `/documents/templates/${template.id}/archive`, { method: 'POST' }),
    );
    await api(token, `/documents/templates/${template.id}`, {
      method: 'PUT',
      json: {
        expectedVersion: template.version,
        name: template.name,
        locale: template.locale,
        page: template.page,
        orientation: template.orientation,
        sheet: template.sheet,
        front: {
          ...template.front,
          elements: template.front.elements.map((e) =>
            e.id === 'title' ? { ...e, content: [{ s: MARKUP }] } : e,
          ),
        },
        back: template.back,
      },
    });
    await api(token, `/documents/templates/${template.id}/default`, { method: 'POST' });

    // Class 6 section ক, one student with a photo.
    const classes = await api<SetupClassLevel[]>(token, '/setup/class-levels');
    const six = classes.find((c) => c.code === 'CLASS_6')!;
    const me = await api<{ academicYear: { id: string } }>(token, '/me/context');
    const sections = await api<SetupSection[]>(
      token,
      `/setup/sections?academicYearId=${me.academicYear.id}`,
    );
    const section = sections.find((s) => s.classLevelId === six.id && s.name === 'ক')!;
    const withPhoto = (await api<StudentsPage>(token, '/students?q=Tasnim')).items[0]!.id;
    await apiUploadPhoto(token, withPhoto);
    cleanups.push(() => api(token, `/students/${withPhoto}/photo`, { method: 'DELETE' }));
    const data = await api<IdCardPrintData>(token, '/documents/id-cards/print-data', {
      method: 'POST',
      json: { templateId: template.id, sectionId: section.id },
    });
    const n = data.students.length;
    expect(n).toBeGreaterThan(1);
    const sheets = Math.ceil(n / 10);

    // ── Choose and prepare, the photos held back until the button is seen waiting ──
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    await page.route('**/documents/photos', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto('/documents/id-cards');
    // The class and section are named by the institute's labels (শ্রেণি, শাখা).
    await expect(page.getByText('শ্রেণি').first()).toBeVisible();
    await page.locator('#id-cards-class').selectOption({ label: six.nameBn });
    await page.locator('#id-cards-section').selectOption({ label: 'ক' });
    await expect(page.locator('#id-cards-template')).toHaveValue(template.id);
    await expectClean(page, 'id cards (1366)');
    await page.screenshot({ path: test.info().outputPath('id-cards-bn-1366.png') });
    await page.getByTestId('id-cards-prepare').click();
    await expect(page).toHaveURL(/\/documents\/id-cards\/print\?/);
    await expect(page.getByTestId('doc-print-status')).toContainText('ছবি প্রস্তুত হচ্ছে');
    await expect(page.getByTestId('print')).toBeDisabled();
    release();
    await expect(page.getByTestId('print')).toBeEnabled({ timeout: 30_000 });
    await page.unroute('**/documents/photos');
    await page.screenshot({ path: test.info().outputPath('id-cards-print-bn-1366.png') });

    // The markup is text on the card; nothing ran.
    await expect(page.getByText(MARKUP).first()).toBeVisible();
    expect(await page.locator('.doc-print img[src="x"]').count()).toBe(0);
    // The photo is on its card, as an object URL.
    const photo = page.locator(`[data-side="front"][data-student="${withPhoto}"] img`);
    await expect(photo).toHaveAttribute('src', /^blob:/);
    // Bangla digits in a date, ASCII in the roll and the code; the Bangla name in Noto.
    const first = page.locator('[data-testid="doc-card"][data-side="front"]').first();
    await expect(first.locator('[data-doc-text="valid"]')).toContainText(/[০-৯]{4}/);
    await expect(first.locator('[data-doc-text="roll"]')).toContainText(/: \d+$/);
    await expect(first.locator('[data-doc-text="code"]')).toContainText(/[A-Z]+-\d{4}-\d{4}/);
    expect(
      await fontsOf(
        page,
        '[data-testid="doc-card"][data-side="front"] [data-doc-text="name"] span',
      ),
    ).toContain('Noto Sans Bengali');

    // ── On paper: A4 sheets ──
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByTestId('print')).toBeHidden();
    const pages = page.getByTestId('doc-page');
    await expect(pages).toHaveCount(sheets * 2);
    const order = await pages.evaluateAll((els) => els.map((e) => e.getAttribute('data-side')));
    expect(order).toEqual(Array.from({ length: sheets * 2 }, (_, i) => (i % 2 ? 'back' : 'front')));
    const boxes = await page
      .getByTestId('doc-card')
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
    for (const b of boxes) {
      expect(Math.abs(b.width / PX_PER_MM - 85.6)).toBeLessThan(0.2);
      expect(Math.abs(b.height / PX_PER_MM - 54)).toBeLessThan(0.2);
    }
    // The first card's back sits in the other column, mirrored for a long-edge flip.
    const offset = async (side: 'front' | 'back') =>
      page.evaluate((s) => {
        const pageEl = document.querySelector(`[data-testid="doc-page"][data-side="${s}"]`)!;
        const card = pageEl.querySelector('[data-testid="doc-card"]')!;
        return card.getBoundingClientRect().left - pageEl.getBoundingClientRect().left;
      }, side);
    expect(Math.abs((await offset('front')) / PX_PER_MM - 19.4)).toBeLessThan(0.2);
    expect(Math.abs((await offset('back')) / PX_PER_MM - 105)).toBeLessThan(0.2);
    await expect(page.getByTestId('doc-crop-marks').first()).toBeAttached();
    expect(await page.locator('[data-testid="doc-crop-marks"] line').count()).toBeGreaterThan(0);
    const sheetPdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
    expect(sheetPdf.match(/\/Type\s*\/Page[^s]/g)?.length).toBe(sheets * 2);
    expect(sheetPdf).toMatch(
      /\/MediaBox\s*\[\s*0\s+0\s+(594|595)(\.\d+)?\s+(841|842)(\.\d+)?\s*\]/,
    );
    await page.emulateMedia({ media: 'screen' });

    // ── On a card printer: one card per page of 85.6 × 54 mm ──
    const url = new URL(page.url());
    url.searchParams.set('paper', 'card');
    await page.goto(url.toString());
    await expect(page.getByTestId('print')).toBeEnabled({ timeout: 30_000 });
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByTestId('doc-page')).toHaveCount(n * 2);
    const card = await page
      .getByTestId('doc-page')
      .first()
      .evaluate((e) => e.getBoundingClientRect().toJSON() as DOMRect);
    expect(Math.abs(card.width / PX_PER_MM - 85.6)).toBeLessThan(0.2);
    expect(Math.abs(card.height / PX_PER_MM - 54)).toBeLessThan(0.2);
    const cardPdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
    expect(cardPdf.match(/\/Type\s*\/Page[^s]/g)?.length).toBe(n * 2);
    // 85.6 × 54 mm is 242.6 × 153.1 pt.
    expect(cardPdf).toMatch(/\/MediaBox\s*\[\s*0\s+0\s+24[23](\.\d+)?\s+15[23](\.\d+)?\s*\]/);
    await page.emulateMedia({ media: 'screen' });

    // ── Parts (review round 2 of #41): another part starts over ──
    // The print data is answered as part 1 or 2 of a section of 160. Part 2 holds other
    // students (ids no real student has, each with a photo of its own); their photo request is
    // held, and Print must wait for it instead of carrying part 1's "ready" over.
    const partTwoIds = new Set<string>();
    await page.route('**/documents/id-cards/print-data', async (route) => {
      const asked = route.request().postDataJSON() as { part?: number };
      const response = await route.fetch({ postData: JSON.stringify({ ...asked, part: 1 }) });
      const real = (await response.json()) as IdCardPrintData;
      const part = asked.part ?? 1;
      const students =
        part === 1
          ? real.students
          : real.students.map((p) => {
              const id = randomUUID();
              partTwoIds.add(id);
              // A photo the page has not decoded yet (the page keeps part 1's for going back).
              const photo = { fileId: randomUUID(), sha256: id.replace(/-/g, '').padEnd(64, '0') };
              return { ...p, student: { ...p.student, id }, photo };
            });
      await route.fulfill({ response, json: { ...real, students, total: 160, part, parts: 2 } });
    });
    let releasePartTwo: () => void = () => undefined;
    const partTwoHeld = new Promise<void>((r) => (releasePartTwo = r));
    let photoRequests = 0;
    await page.route('**/documents/photos', async (route) => {
      photoRequests++;
      const { studentIds } = route.request().postDataJSON() as { studentIds: string[] };
      if (studentIds.some((id) => partTwoIds.has(id))) await partTwoHeld;
      await route.continue();
    });
    await page.goto(url.toString());
    await expect(page.getByTestId('print')).toBeEnabled({ timeout: 30_000 });
    const parts = page.getByTestId('doc-print-parts');
    await expect(parts).toBeVisible();
    await parts.getByRole('button', { name: '১০১–১৬০' }).click();
    await expect(page).toHaveURL(/[?&]part=2(&|$)/);
    await expect(page.getByTestId('doc-print-status')).toContainText('ছবি প্রস্তুত হচ্ছে');
    await expect(page.getByTestId('print')).toBeDisabled();
    releasePartTwo();
    await expect(page.getByTestId('print')).toBeEnabled({ timeout: 30_000 });
    // Back to part 1: its photos are the page's already, so nothing is fetched again.
    const asked = photoRequests;
    await parts.getByRole('button', { name: '১–১০০' }).click();
    await expect(page).toHaveURL(/[?&]part=1(&|$)/);
    await expect(page.getByTestId('print')).toBeEnabled({ timeout: 30_000 });
    await expect(
      page.locator(`[data-side="front"][data-student="${withPhoto}"] img`),
    ).toHaveAttribute('src', /^blob:/);
    expect(photoRequests).toBe(asked);
    await page.unroute('**/documents/id-cards/print-data');
    await page.unroute('**/documents/photos');

    // ── The test page ──
    await page.getByTestId('doc-test-page-toggle').click();
    const outline = await page
      .getByTestId('doc-test-cr80')
      .evaluate((e) => e.getBoundingClientRect().toJSON() as DOMRect);
    expect(Math.abs(outline.width / PX_PER_MM - 85.6)).toBeLessThan(0.2);

    // ── 390 px ──
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/documents');
    await expect(page.getByTestId('document-preset-id-card-landscape-bn')).toBeVisible();
    await expectClean(page, 'documents (390)');
    await page.screenshot({ path: test.info().outputPath('documents-bn-390.png'), fullPage: true });
    await page.goto('/documents/id-cards');
    await expect(page.getByTestId('id-cards-prepare')).toBeVisible();
    await expectClean(page, 'id cards (390)');
    await page.screenshot({ path: test.info().outputPath('id-cards-bn-390.png'), fullPage: true });

    expect(dialogs).toEqual([]);
  } finally {
    for (const c of cleanups.reverse()) await c().catch(() => undefined);
    await context.close();
  }
});

test('a teacher has no documents: no menu item, and the page is not available', async ({
  browser,
}) => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  await passwordLogin(page, DEMO.shaplaTeacher);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator('a[href="/documents"]')).toHaveCount(0);
  await page.goto('/documents');
  await expect(page.getByText('দেখা যাচ্ছে না')).toBeVisible();
  await expect(page.getByTestId('document-presets')).toHaveCount(0);
  await page.close();
});
