import type { KioskLoginList, KioskView } from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';

// A kiosk's own login (phase 2 item 9c; docs/devices.md → Kiosk login): the owner makes a pairing
// code on the devices screen (Tablet logins), a second browser (the tablet) opens the code's link
// (`/kiosk/pair#<code>`: the page is filled in), pairs, starts the kiosk without any account and
// taps a card; the owner's dialog says when the code was used and lists the tablet; revoking it
// stops the tablet's page at its next tap. One sign-in for the whole file; the demo kiosk records
// entries only while it runs, and every tablet the test paired is revoked at the end.

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1366, height: 768 } });

/** The demo's first card (packages/db/src/seed/demo-devices.ts). */
const FIRST = '3510000101';
/** This run's tablet, new on every run. */
const TABLET = `Gate tablet ${Date.now().toString().slice(-6)}`;

/** A USB reader: the whole number well within the reader check's half second, then Enter. */
async function tap(page: Page, cardNo: string) {
  await page.keyboard.type(cardNo, { delay: 2 });
  await page.keyboard.press('Enter');
}

async function demoKiosk(owner: string): Promise<KioskView> {
  const kiosks = await api<KioskView[]>(owner, '/attendance/kiosks');
  const kiosk = kiosks.find((k) => k.name === 'অফিসের কার্ড কিয়স্ক');
  if (!kiosk) throw new Error('The demo kiosk is missing');
  return kiosk;
}

const setDirection = (owner: string, id: string, direction: 'IN' | 'BOTH') =>
  api(owner, `/attendance/devices/${id}`, { method: 'PATCH', json: { direction } });

test.afterAll(async () => {
  const owner = await apiLogin(DEMO.shaplaOwner);
  const kiosk = await demoKiosk(owner);
  try {
    await setDirection(owner, kiosk.id, 'BOTH');
  } finally {
    const { logins } = await api<KioskLoginList>(
      owner,
      `/attendance/devices/${kiosk.id}/kiosk-logins`,
    );
    for (const login of logins.filter((l) => l.name === TABLET && l.revokedAt === null)) {
      await api(owner, `/attendance/devices/${kiosk.id}/kiosk-logins/${login.id}/revoke`, {
        method: 'POST',
      });
    }
  }
});

test('a tablet pairs by the link, runs the kiosk without an account, and stops when revoked', async ({
  page,
  browser,
}) => {
  test.slow();
  const owner = await apiLogin(DEMO.shaplaOwner);
  const kiosk = await demoKiosk(owner);
  await setDirection(owner, kiosk.id, 'IN');

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  const dialog = page.getByTestId('kiosk-logins');
  const code = await test.step('the owner makes a code under Tablet logins', async () => {
    await page.goto('/attendance/devices');
    const row = page.getByTestId('devices-table').getByRole('row').filter({ hasText: kiosk.name });
    await row.getByTestId('device-actions').click();
    await page.getByTestId('device-kiosk-logins').click();
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('kiosk-login-name').fill(TABLET);
    await dialog.getByTestId('kiosk-pair-make').click();
    const shown = dialog.getByTestId('kiosk-pairing-code');
    await expect(shown).toHaveAttribute('data-state', 'PENDING');
    // Three groups of four; the QR carries the link.
    const text = (await shown.getByTestId('kiosk-pairing-value').textContent())!.trim();
    expect(text).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    await expect(shown.locator('svg[data-value]')).toHaveAttribute(
      'data-value',
      new RegExp(`/kiosk/pair#${text.replace(/-/g, '')}$`),
    );
    return text.replace(/-/g, '');
  });

  // The tablet: a browser with nobody signed in.
  const tablet = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const screen = await tablet.newPage();
  try {
    await test.step('the link fills the pairing page in, and leaves the address bar', async () => {
      await screen.goto(`/kiosk/pair#${code}`);
      await expect(screen.getByTestId('kiosk-pair-from-link')).toBeVisible();
      expect(new URL(screen.url()).hash).toBe('');
      await expect(screen.getByTestId('kiosk-pair-submit')).toBeEnabled();
      await screen.getByTestId('kiosk-pair-submit').click();
      await expect(screen).toHaveURL(/\/kiosk$/);
    });

    await test.step('the tablet starts the kiosk as itself and a tap records an entry', async () => {
      await expect(screen.getByTestId('kiosk-login-name')).toContainText(TABLET);
      await expect(screen.getByTestId('kiosk-start')).toContainText(kiosk.name);
      await expect(screen.getByRole('navigation')).toHaveCount(0);
      await screen.getByTestId('kiosk-start-button').click();
      const panel = screen.getByTestId('kiosk-panel');
      await expect(panel).toHaveAttribute('data-kind', 'WAITING');
      await tap(screen, FIRST);
      // kiosk.spec.ts may have tapped this card within the repeat minutes: a repeat then.
      await expect(panel).toHaveAttribute('data-kind', /^(IN|REPEAT)$/);
      await expect(panel.getByTestId('kiosk-name')).not.toBeEmpty();
    });

    await test.step('the owner sees the code used and the tablet in the list', async () => {
      await expect(dialog.getByTestId('kiosk-pairing-used')).toBeVisible();
      const item = dialog.getByTestId('kiosk-login').filter({ hasText: TABLET });
      await expect(item).toBeVisible();
      await item.getByTestId('kiosk-login-revoke').click();
      await page
        .getByTestId('confirm-dialog')
        .getByRole('button', { name: 'লগইন তুলে নিন', exact: true })
        .click();
      await expect(item.getByTestId('kiosk-login-revoke')).toBeHidden();
    });

    await test.step('revoked: the tablet stops at its next tap', async () => {
      await tap(screen, FIRST);
      await expect(screen.getByTestId('kiosk-stopped')).toBeVisible();
    });
  } finally {
    await tablet.close();
  }
});
