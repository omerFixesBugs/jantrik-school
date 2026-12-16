import { addDays } from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { E2E_TODAY } from '../playwright.config';
import { DEMO, passwordLogin } from './helpers';

// Bangla numerals must be unmistakable (docs/PRODUCT.md, principle 1). v1's body face, Hind
// Siliguri, drew ১ wrongly at weights 400–600 ("২১" read as "২৬") and had no tabular figures.
// These checks fail on any face that does either, on the screens that are mostly numbers.

const BODY_FACE = 'Noto Sans Bengali';
// The Bangla faces carry only their Bangla subset (decision P2), so an element's ASCII punctuation
// and digits (the colon in ১০:৩০, the slash in ২১/২৪) are drawn by the Latin face. It has no Bangla
// glyphs, so it can never draw a Bangla digit; any other face can.
const LATIN_FACE = 'Plus Jakarta Sans';
const DIGITS = '০১২৩৪৫৬৭৮৯';

/** Every element whose own text has a Bangla digit, and the fonts Chromium drew it with. */
async function digitFonts(page: Page): Promise<{ text: string; fonts: string[] }[]> {
  await page.evaluate(() => document.fonts.ready);
  // One probe per element (an element may hold several digit text nodes, e.g. `{a}/{b}`).
  const texts = await page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || el.hasAttribute('data-digit-probe') || !/[০-৯]/.test(n.textContent ?? ''))
        continue;
      const box = el.getBoundingClientRect();
      if (box.width < 1 || box.height < 1 || getComputedStyle(el).visibility === 'hidden') continue;
      el.setAttribute('data-digit-probe', String(out.length));
      out.push((el.textContent ?? '').trim().slice(0, 40));
    }
    return out;
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const result: { text: string; fonts: string[] }[] = [];
    for (let i = 0; i < texts.length; i++) {
      const { nodeId } = await cdp.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: `[data-digit-probe="${i}"]`,
      });
      if (!nodeId) continue; // re-rendered away since the walk
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      result.push({ text: texts[i]!, fonts: fonts.map((f) => f.familyName) });
    }
    return result;
  } finally {
    await cdp.detach().catch(() => undefined);
    await page.evaluate(() =>
      document
        .querySelectorAll('[data-digit-probe]')
        .forEach((el) => el.removeAttribute('data-digit-probe')),
    );
  }
}

async function expectBodyFaceDigits(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const found = await digitFonts(page);
  expect(found.length, `${where}: no Bangla digits on the page`).toBeGreaterThan(0);
  const wrong = found.filter(
    (f) =>
      !f.fonts.includes(BODY_FACE) ||
      f.fonts.some((name) => name !== BODY_FACE && name !== LATIN_FACE),
  );
  expect(wrong, `${where}: digits drawn by another font`).toEqual([]);
}

test('Bangla digits are drawn by the body face on the number-heavy screens', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('module-card-attendance')).toBeVisible();
  await expectBodyFaceDigits(page, 'dashboard');

  await page.goto('/attendance/register');
  await expect(page.getByTestId('register-list').or(page.getByRole('table')).first()).toBeVisible();
  await expectBodyFaceDigits(page, 'register');

  await page.goto('/students/new');
  await expect(page.locator('#st-birth-reg')).toBeVisible();
  await expectBodyFaceDigits(page, 'admission form');

  // The published half-yearly's tabulation sheet: marks, percentages, GPAs and places.
  await page.goto('/exams');
  await page.getByTestId('exam-card').filter({ hasText: 'অর্ধবার্ষিক' }).click();
  // By name: the tabs' order changes as tabs are added (workload item c added two).
  await page.getByTestId('exam-tabs').getByRole('radio', { name: 'ফলাফল', exact: true }).click();
  await page.getByTestId('tabulation-CLASS_9').click();
  await expect(page.getByTestId('tabulation-row').first()).toBeVisible();
  await expectBodyFaceDigits(page, 'tabulation');
});

test('Bangla digits are drawn by the body face on the devices and staff attendance screens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // Punch times in the live feed, the device list's counts and times.
  await page.goto('/attendance/devices');
  await expect(page.getByTestId('feed-table')).toBeVisible();
  await expectBodyFaceDigits(page, 'devices');

  await page.goto('/attendance/devices/people');
  await expect(page.getByTestId('people-table')).toBeVisible();
  await expectBodyFaceDigits(page, 'device people');

  // A seeded day's in and out times (today's own state follows the real clock).
  await page.goto(`/attendance/staff?date=${addDays(E2E_TODAY, -1)}`);
  await expect(page.getByTestId('staff-day-row').first()).toBeVisible();
  await expectBodyFaceDigits(page, 'staff day');

  // The month: day numbers, totals and minutes.
  await page.goto('/attendance/staff?view=month');
  await expect(page.getByTestId('staff-month-row').first()).toBeVisible();
  await expectBodyFaceDigits(page, 'staff month');
});

test('every text style has one width per digit, and ১ is drawn whole', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/login');
  await page.evaluate(() => document.fonts.ready);
  const report = await page.evaluate(async (digits) => {
    // The styles numbers appear in: body, label, emphasis, a number in a heading, and the KPI
    // figure (big and light).
    const styles = [
      '',
      'font-medium',
      'font-semibold',
      'text-3xl font-semibold font-numeric',
      'text-[2.5rem] font-light font-numeric',
    ];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const widths: Record<string, number[]> = {};
    for (const cls of styles) {
      widths[cls || 'body'] = [];
      for (const d of digits) {
        // One digit per probe, large: its advance alone (no kerning between neighbours) and big
        // enough that a platform rounding glyph advances to whole pixels (Linux CI) can't matter.
        const span = document.createElement('span');
        span.className = cls;
        span.style.whiteSpace = 'pre';
        span.style.fontSize = '100px';
        span.textContent = d;
        host.appendChild(span);
        widths[cls || 'body']!.push(span.getBoundingClientRect().width);
        span.remove();
      }
    }
    // Ink height of ১ against ৬ in the body face, at each weight the UI uses.
    const family = getComputedStyle(document.body).fontFamily;
    // Load the real Bangla face by its CSS family, next/font's name in --font-body, not the whole
    // stack (English pages put the Latin face first; next/font's "… Fallback" faces are local
    // fonts a Linux runner doesn't have, and a failed face makes fonts.load() reject).
    const face = getComputedStyle(document.documentElement).getPropertyValue('--font-body').trim();
    if (!face) throw new Error('--font-body is not set');
    const shapes: Record<number, { one: number; six: number; same: boolean }> = {};
    for (const weight of [300, 400, 500, 600]) {
      await document.fonts.load(`${weight} 100px ${face}`, '১৬');
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = `${weight} 100px ${family}`;
      const ink = (s: string) => {
        const m = ctx.measureText(s);
        return m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
      };
      const draw = (s: string) => {
        const c = document.createElement('canvas');
        c.width = 120;
        c.height = 140;
        const g = c.getContext('2d')!;
        g.font = ctx.font;
        g.fillText(s, 10, 110);
        return c.toDataURL();
      };
      shapes[weight] = { one: ink('১'), six: ink('৬'), same: draw('১') === draw('৬') };
    }
    host.remove();
    return { widths, shapes };
  }, DIGITS);

  for (const [style, ws] of Object.entries(report.widths)) {
    const spread = Math.max(...ws) - Math.min(...ws);
    // At 100 px: Noto's digits are all 59.2 px (Linux rounds boxes to whole pixels: 59 or 60);
    // Hind Siliguri's ranged from 48.7 to 68.7.
    expect(spread, `${style}: digit widths ${ws.map((w) => w.toFixed(1)).join(', ')}`).toBeLessThan(
      2,
    );
  }
  for (const [weight, s] of Object.entries(report.shapes)) {
    expect(s.same, `weight ${weight}: ১ and ৬ drawn the same`).toBe(false);
    // A whole ১ stands at least as tall as ৬ (Noto: 1.07×); Hind's broken one was 0.69–0.86×.
    expect(s.one / s.six, `weight ${weight}: ১ is ${s.one}px tall, ৬ ${s.six}px`).toBeGreaterThan(
      0.98,
    );
  }
});
